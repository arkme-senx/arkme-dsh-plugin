import type { DshNativeTransport } from '../src/dsh-remote/native-transport.js'
import { adaptSessionPersistence } from '../src/dsh-remote/session-persistence.js'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSecureValueStore } from '../src/keychain-store.js'
import { DshApiProxyAdapter, type DshPublicApiProxyLike } from '../src/dsh-remote/api-proxy-adapter.js'
import { DshRemoteCommandLedger } from '../src/dsh-remote/command-ledger.js'
import type { DshRemoteHistoryEntry } from '../src/dsh-remote/dsh-event-contract.js'
import { DshRemoteError } from '../src/dsh-remote/errors.js'
import {
  ArkmeRemoteRealtimeHost,
  type DshRemoteSessionPersistenceLike,
} from '../src/dsh-remote/host.js'
import { DshRemoteRuntimeStore } from '../src/dsh-remote/runtime-store.js'
import { DshRemoteRuntimeSecretBroker } from '../src/dsh-remote/runtime-secret-broker.js'
import { DshRemoteSessionOwnershipStore } from '../src/dsh-remote/session-ownership-store.js'
import type { DshRemoteTurnUploadOutbox } from '../src/dsh-remote/turn-upload-outbox.js'
import type {
  DshRemoteControlPlane,
  DshRemoteRealtimePayload,
  DshRemoteRealtimeTransport,
  DshRemoteRuntimeProjection,
  DshRemoteTrustedEventMetadata,
} from '../src/dsh-remote/types.js'

class MemorySecrets implements ArkmeSecureValueStore {
  private readonly values = new Map<string, string>()
  async read(account: string): Promise<string | undefined> { return this.values.get(account) }
  async write(account: string, value: string): Promise<void> { this.values.set(account, value) }
  async delete(account: string): Promise<void> { this.values.delete(account) }
}

class FakeRealtime implements DshRemoteRealtimeTransport {
  revalidate(): void {}
  readonly calls: string[] = []
  readonly published: Record<string, unknown>[] = []
  connectWaiter: Promise<void> | undefined
  private readonly listeners = new Map<boolean, Parameters<DshRemoteRealtimeTransport['subscribe']>[0]['onEvent']>()
  onEvent = (payload: DshRemoteRealtimePayload, metadata: DshRemoteTrustedEventMetadata) => {
    this.listeners.get(String((payload as Record<string, unknown>).kind).startsWith('session.'))?.(payload, metadata)
  }
  private disconnectListener: ((error: Error) => void) | undefined
  subscribeDisconnect(listener: (error: Error) => void): () => void {
    this.disconnectListener = listener
    return () => { this.disconnectListener = undefined }
  }
  async connect(): Promise<void> { this.calls.push('connect'); await this.connectWaiter }
  async disconnect(): Promise<void> { this.calls.push('disconnect') }
  async registerHost(): Promise<{ serviceLeaseGeneration: number }> { this.calls.push('register'); return { serviceLeaseGeneration: 9 } }
  async unregisterHost(): Promise<void> { this.calls.push('unregister') }
  async subscribe(input: Parameters<DshRemoteRealtimeTransport['subscribe']>[0]): Promise<() => void> {
    this.calls.push(`subscribe:${input.target.hostLeaseGeneration}`)
    this.listeners.set(input.target.sessionChannel === true, input.onEvent)
    return () => { this.calls.push('unsubscribe'); this.listeners.delete(input.target.sessionChannel === true) }
  }
  async publish(input: Parameters<DshRemoteRealtimeTransport['publish']>[0]): Promise<{ sequence: number }> { this.calls.push('publish'); this.published.push(input.payload as Record<string, unknown>); return { sequence: 1 } }
  emitDisconnect(error: Error): void { this.disconnectListener?.(error) }
}

function apiProxy(): DshApiProxyAdapter {
  const api: DshPublicApiProxyLike = {
    workspace: { list: async request => ({
      rpcId: request.rpcId,
      result: { ok: true, value: { items: [{ workspaceId: 'workspace-01', path: '/repo', title: 'Repo', sessionIds: ['session-01'] }] } },
    }) },
    sessions: { list: async request => ({
      rpcId: request.rpcId,
      result: { ok: true, value: { items: [{ sessionId: 'session-01', updatedAt: 1_000, running: false, blank: false, cwd: '/repo' }] } },
    }) },
  }
  return new DshApiProxyAdapter(api)
}

async function fixture(input: {
  sessionChannel?: ConstructorParameters<typeof ArkmeRemoteRealtimeHost>[0]['sessionChannel']
  nativeTransport?: DshNativeTransport
  featureEnabled?: boolean
  session?: () => { userId: number; clientId: number } | undefined
  now?: () => number
  turnUploadForAccount?: (
    accountId: string,
    key: Buffer,
    maxObjectBytes: number,
    callbacks: { onError: (error: unknown, sessionRef?: string) => void; onFinalized: (sessionRef: string) => void },
  ) => DshRemoteTurnUploadOutbox
  turnObjectCapabilities?: () => Promise<Record<string, unknown>>
  knownHistorySessions?: (input: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>
  sessionPersistence?: DshRemoteSessionPersistenceLike
  yieldToEventLoop?: () => Promise<void>
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-remote-host-'))
  const realtime = new FakeRealtime()
  const controlCalls: Array<{ name: string; value: Record<string, unknown> }> = []
  const controlPlane: DshRemoteControlPlane = {
    registerDesktop: async value => { controlCalls.push({ name: 'desktop', value }); return { desktop_ref: 'desktop-01' } },
    registerRuntime: async (_desktopRef, value) => { controlCalls.push({ name: 'runtime', value }); return { runtime_ref: 'runtime-01', host_generation: 1 } },
    syncWorkspaces: async value => { controlCalls.push({ name: 'workspaces', value }); return {} },
    syncSessions: async value => { controlCalls.push({ name: 'sessions', value }); return {} },
    completeProjectionSnapshot: async value => { controlCalls.push({ name: 'complete', value }); return {} },
    appendSessionEvents: async value => { controlCalls.push({ name: 'events', value }); return {} },
    sessionEventSyncStatuses: async value => {
      controlCalls.push({ name: 'event-status', value })
      return { items: [] }
    },
    completeSessionEventHistory: async value => {
      controlCalls.push({ name: 'event-complete', value })
      return {}
    },
    turnObjectUploadCapabilities: input.turnObjectCapabilities ?? (async () => input.turnUploadForAccount === undefined
      ? { available: false }
      : {
          available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
          content_encoding: 'gzip', max_object_bytes: 1024,
        }),
    ...(input.knownHistorySessions === undefined ? {} : { knownHistorySessions: input.knownHistorySessions }),
  }
  const adapter = apiProxy()
  const diagnostics = vi.fn()
  const sessionOwnership = new DshRemoteSessionOwnershipStore(directory, 'web')
  const host = new ArkmeRemoteRealtimeHost({
    featureEnabled: input.featureEnabled ?? true,
    profileRef: 'web', hostClientRef: 'host-client-01', displayName: 'My Mac',
    readSession: async () => input.session === undefined ? { userId: 42, clientId: 9 } : input.session(),
    secretBroker: new DshRemoteRuntimeSecretBroker(new MemorySecrets()),
    runtimeStore: new DshRemoteRuntimeStore(directory),
    sessionOwnership,
    onDiagnostic: diagnostics,
    controlPlane, realtime, apiProxy: adapter, ...(input.nativeTransport ? { nativeTransport: input.nativeTransport } : {}),
    ...(input.sessionChannel ? { sessionChannel: input.sessionChannel } : {}),
    ledgerForAccount: (_accountId, key) => new DshRemoteCommandLedger(join(directory, 'ledger'), key),
    ...(input.turnUploadForAccount === undefined ? {} : { turnUploadForAccount: input.turnUploadForAccount }),
    ...(input.sessionPersistence === undefined ? {} : { sessionPersistence: input.sessionPersistence }),
    ...(input.yieldToEventLoop === undefined ? {} : { yieldToEventLoop: input.yieldToEventLoop }),
    now: input.now ?? (() => 2_000),
  })
  return { host, realtime, controlCalls, controlPlane, adapter, sessionOwnership, diagnostics }
}

function historyEvent(type: string, seq: number): DshRemoteHistoryEntry['event'] {
  return { type, seq, time: seq, data: type === 'turn/end' ? { reason: { kind: 'completed' } } : {} }
}

function historyOutbox() {
  const revisions = new Map<string, string>()
  return {
    activate: vi.fn(async () => undefined),
    resumePublishedSessions: vi.fn(() => false),
    close: vi.fn(async () => undefined),
    capture: vi.fn(async () => undefined),
    isReconcilingSourceBindings: vi.fn(() => false),
    reconcileSourceBindings: vi.fn(async () => false),
    historyResumeSeq: vi.fn((_sessionRef: string) => 0),
    restoreHistoryReceipts: vi.fn(async () => undefined),
    historyUncoveredFrom: vi.fn((_sessionRef: string, _startSeq: number, endSeq: number) => endSeq + 1),
    needsHistoryRevision: vi.fn((sessionRef: string, revision: string) => revisions.get(sessionRef) !== revision),
    queueHistoryFinalization: vi.fn((sessionRef: string, revision: string) => { revisions.set(sessionRef, revision) }),
  }
}

async function journalBackfillFixture(events: DshRemoteHistoryEntry['event'][], now?: () => number) {
  const outbox = historyOutbox()
  const readFrom = vi.fn(async (id: string, from: number) => ({ meta: { id }, events: events.filter(event => event.seq >= from) }))
  const value = await fixture({
    now,
    turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
    turnObjectCapabilities: async () => ({
      available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
      backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
    }),
    knownHistorySessions: async () => ({ session_refs: ['session-01'] }),
    sessionPersistence: {
      listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'revision-1' }], readFrom,
    },
    yieldToEventLoop: async () => undefined,
  })
  await value.host.start()
  await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
  const internal = value.host as unknown as {
    runtime: DshRemoteRuntimeProjection
    backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
  }
  return { ...value, outbox, readFrom, backfill: (signal = new AbortController().signal) => internal.backfillOneHistorySession('42', internal.runtime, signal) }
}

afterEach(() => { vi.useRealTimers() })

describe('Host login-only registration lifecycle', () => {
  it('releases a closed ledger after a permission failure and reopens durable commands on restart', async () => {
    const { host, controlPlane } = await fixture()
    await host.start()
    const internal = host as unknown as { ledger: DshRemoteCommandLedger | undefined }
    const ledger = internal.ledger!
    const identity = {
      accountId: '42', runtimeRef: 'runtime-01', requestRef: 'close-recovery',
      operation: 'session.prompt' as const, arguments: { text: 'keep this command' },
      executeBeforeMillis: Date.now() + 60_000,
    }
    ledger.begin(identity)
    ledger.complete(identity, { accepted: true })
    const close = ledger.close.bind(ledger)
    const denied = new Error('icacls: access denied after database close')
    vi.spyOn(ledger, 'close').mockImplementationOnce(() => { close(); throw denied })
    try {
      await expect(host.suspend()).rejects.toThrow(denied)
      expect(host.getStatus()).toMatchObject({ enabled: false, connected: false })
      expect(internal.ledger).toBeUndefined()
      controlPlane.registerRuntime = async () => ({ runtime_ref: 'runtime-01', host_generation: 2 })
      await host.start()
      expect(host.getStatus().connected).toBe(true)
      expect(internal.ledger?.begin(identity)).toMatchObject({
        duplicate: true, entry: { state: 'completed', payload: { result: { accepted: true } } },
      })
    } finally { await host.stop() }
  })

  it('retains the ledger if SQLite itself failed to close', async () => {
    const { host } = await fixture()
    await host.start()
    const internal = host as unknown as { ledger: DshRemoteCommandLedger | undefined }
    const ledger = internal.ledger!
    const failed = new Error('SQLite close failed')
    const close = vi.spyOn(ledger, 'close').mockImplementationOnce(() => { throw failed })
    try {
      await expect(host.suspend()).rejects.toThrow(failed)
      expect(internal.ledger).toBe(ledger)
      expect(() => ledger.pending('42')).not.toThrow()
    } finally {
      close.mockRestore()
      await host.start()
      await host.stop()
    }
  })

  it('backfills a previously sealed short Turn tail before recording a full-journal checkpoint', async () => {
    const events = ['session/start', 'turn/start', 'assistant/message', 'assistant/message', 'turn/end', 'session/title'].map(historyEvent)
    const f = await journalBackfillFixture(events)
    f.outbox.historyUncoveredFrom.mockReturnValue(3)
    try {
      expect(await f.backfill()).toBe(true)
      expect(f.controlCalls.filter(call => call.name === 'events').map(call => call.value.entries)).toEqual([
        [0, 3, 4, 5].map(seq => ({ event: events[seq] })),
      ])
      expect(f.outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-1', 5)
    } finally { await f.host.stop() }
  })

  it('uploads the native journal prefix, between-turn records and suffix without duplicating Turn bodies', async () => {
    const events = ['session/start', 'turn/start', 'assistant/message', 'turn/end', 'user/message',
      'turn/start', 'assistant/message', 'turn/end', 'session/title', 'session/config'].map(historyEvent)
    const f = await journalBackfillFixture(events)
    try {
      expect(await f.backfill()).toBe(true)
      const uploaded = f.controlCalls.filter(call => call.name === 'events')
      expect(uploaded).toHaveLength(1)
      expect(uploaded[0]!.value).toMatchObject({ runtime_ref: 'runtime-01', host_generation: 1, session_ref: 'session-01' })
      expect(uploaded[0]!.value.entries).toEqual([0, 4, 8, 9].map(seq => ({ event: events[seq] })))
      const turns = f.outbox.capture.mock.calls.flatMap(call => call[1])
      expect(turns.map(entry => entry.event.seq)).toEqual([1, 2, 3, 5, 6, 7])
      const combined = [...turns, ...uploaded[0]!.value.entries as DshRemoteHistoryEntry[]].sort((a, b) => a.event.seq - b.event.seq)
      expect(combined).toEqual(events.map(event => ({ event })))
      expect(f.outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-1', 9)
    } finally { await f.host.stop() }
  })

  it('retries a failed gap upload from the source journal and never checkpoints the failed attempt', async () => {
    let now = 1_000
    const f = await journalBackfillFixture(['session/start', 'turn/start', 'turn/end', 'session/title'].map(historyEvent), () => now)
    const append = vi.spyOn(f.controlPlane, 'appendSessionEvents').mockRejectedValueOnce(new Error('offline'))
    try {
      expect(await f.backfill()).toBe(false)
      expect(f.outbox.queueHistoryFinalization).not.toHaveBeenCalled()
      expect(await f.backfill()).toBe(false)
      expect(append).toHaveBeenCalledOnce()
      now += 30_001
      expect(await f.backfill()).toBe(true)
      expect(append).toHaveBeenCalledTimes(2)
      expect(append.mock.calls[0]![0]).toEqual(append.mock.calls[1]![0])
      expect(f.outbox.queueHistoryFinalization).toHaveBeenCalledOnce()
    } finally { await f.host.stop() }
  })

  it('reads only the immutable suffix after a full-journal checkpoint', async () => {
    const events = ['session/start', 'turn/start', 'turn/end', 'session/title', 'user/message', 'turn/start', 'turn/end'].map(historyEvent)
    const f = await journalBackfillFixture(events)
    f.outbox.historyResumeSeq.mockReturnValue(4)
    try {
      expect(await f.backfill()).toBe(true)
      expect(f.readFrom).toHaveBeenCalledWith('session-01', 4, expect.any(AbortSignal))
      expect(f.controlCalls.filter(call => call.name === 'events').map(call => call.value.entries)).toEqual([[{ event: events[4] }]])
      expect(f.outbox.capture.mock.calls.flatMap(call => call[1].map(entry => entry.event.seq))).toEqual([5, 6])
      expect(f.outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-1', 6)
    } finally { await f.host.stop() }
  })

  it('retains unfinished Turns on the source and does not checkpoint them as uploaded history', async () => {
    const f = await journalBackfillFixture(['session/start', 'turn/start', 'turn/end', 'user/message', 'turn/start', 'assistant/chunk'].map(historyEvent))
    try {
      expect(await f.backfill()).toBe(false)
      expect(f.outbox.queueHistoryFinalization).not.toHaveBeenCalled()
      expect(f.outbox.capture.mock.calls.flatMap(call => call[1].map(entry => entry.event.seq))).toEqual([1, 2])
      expect(f.controlCalls.filter(call => call.name === 'events').map(call => call.value.entries)).toEqual([[
        { event: historyEvent('session/start', 0) }, { event: historyEvent('user/message', 3) },
      ]])
    } finally { await f.host.stop() }
  })

  it.each([['count', 101, 0], ['bytes', 9, 500 * 1024]] as const)('bounds raw journal batches by %s', async (_kind, count, size) => {
    const events = Array.from({ length: count }, (_, seq) => ({ ...historyEvent('session/config', seq), data: { text: 'x'.repeat(size) } }))
    const f = await journalBackfillFixture(events)
    try {
      expect(await f.backfill()).toBe(true)
      const batches = f.controlCalls.filter(call => call.name === 'events').map(call => call.value.entries as DshRemoteHistoryEntry[])
      expect(batches).toHaveLength(2)
      expect(batches.flat()).toEqual(events.map(event => ({ event })))
      expect(batches.every(batch => batch.length <= 100 && Buffer.byteLength(JSON.stringify(batch)) < 4 * 1024 * 1024)).toBe(true)
    } finally { await f.host.stop() }
  })

  it('keeps oversized raw records pending instead of dropping or declaring them complete', async () => {
    const f = await journalBackfillFixture([{ ...historyEvent('session/config', 0), data: { text: 'x'.repeat(512 * 1024) } }])
    try {
      expect(await f.backfill()).toBe(false)
      expect(f.controlCalls.filter(call => call.name === 'events')).toEqual([])
      expect(f.outbox.queueHistoryFinalization).not.toHaveBeenCalled()
      expect(f.host.getStatus().historySyncWarning).toContain('单条大小上限')
    } finally { await f.host.stop() }
  })

  it('does not checkpoint an upload that completes after cancellation', async () => {
    const f = await journalBackfillFixture([historyEvent('session/start', 0)])
    const controller = new AbortController()
    vi.spyOn(f.controlPlane, 'appendSessionEvents').mockImplementationOnce(async () => { controller.abort(); return {} })
    try {
      await expect(f.backfill(controller.signal)).rejects.toBeDefined()
      expect(f.outbox.queueHistoryFinalization).not.toHaveBeenCalled()
    } finally { await f.host.stop() }
  })

  it('correlates registration, failed projection stage and confirmed recovery without session content', async () => {
    const { host, controlPlane, diagnostics } = await fixture()
    const failure = new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'private server content', true)
    vi.spyOn(controlPlane, 'syncSessions').mockRejectedValueOnce(failure)
    const internal = host as unknown as { backgroundProjectionFlight?: Promise<void>; syncProjectionSnapshotSafely(force?: boolean): Promise<void> }
    try {
      await host.start()
      await internal.backgroundProjectionFlight
      expect(diagnostics).toHaveBeenCalledWith('registration_response_received', expect.objectContaining({ user_id: '42', stage: 'runtime' }))
      expect(diagnostics).toHaveBeenCalledWith('projection_sync_failed', expect.objectContaining({
        user_id: '42', runtime_ref: 'runtime-01', snapshot_ref: 'snap_1_2000', stage: 'upload_sessions',
        workspace_count: 1, session_count: 1, workspace_items_acked: 1, session_items_acked: 0,
        server_completed: false, error_code: failure.code, retryable: true,
      }))
      expect(diagnostics.mock.calls.some(([phase]) => phase === 'projection_sync_completed')).toBe(false)
      await internal.syncProjectionSnapshotSafely(true)
      expect(diagnostics).toHaveBeenCalledWith('projection_sync_completed', expect.objectContaining({
        snapshot_ref: 'snap_1_2001', stage: 'save_inventory', session_items_acked: 1, server_completed: true,
      }))
      expect(JSON.stringify(diagnostics.mock.calls)).not.toMatch(/private server content|\/repo|My Mac/)
      diagnostics.mockImplementation(() => { throw new Error('logger unavailable') })
      await expect(internal.syncProjectionSnapshotSafely(true)).resolves.toBeUndefined()
      expect(host.getStatus().projectionWarning).toBeUndefined()
    } finally { await host.stop() }
  })

  it('does not call an uploaded page a completed snapshot when completion is rejected', async () => {
    const { host, controlPlane, diagnostics, realtime } = await fixture({ sessionChannel: { epoch: () => undefined, native: vi.fn() } })
    vi.spyOn(controlPlane, 'completeProjectionSnapshot').mockRejectedValueOnce(new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'count mismatch'))
    try {
      await host.start()
      await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
      expect(diagnostics).toHaveBeenCalledWith('projection_sync_failed', expect.objectContaining({
        stage: 'complete_snapshot', session_items_acked: 1, server_completed: false, error_code: 'REMOTE_PROJECTION_CONFLICT',
      }))
      expect(diagnostics.mock.calls.some(([phase]) => phase === 'projection_sync_completed')).toBe(false)
      expect(realtime.published.some(p => p.directoryChanged)).toBe(false)
      await (host as unknown as { syncProjectionSnapshotSafely(force: boolean): Promise<void> }).syncProjectionSnapshotSafely(true)
      expect(realtime.published.filter(p => p.directoryChanged)).toHaveLength(1)
    } finally { await host.stop() }
  })

  it('pushes selection changes once, clears on leaving Harness and exposes the latest version for reconnect', async () => {
    const { host, realtime } = await fixture({ sessionChannel: { epoch: () => undefined, native: vi.fn(), canonicalRuntime: () => 'canonical-origin' } })
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    const flush = async () => { await (host as unknown as { desktopSelectionFlight?: Promise<void> }).desktopSelectionFlight }
    await flush()
    const selections = () => realtime.published.map(p => (p.envelope ?? p) as Record<string, unknown>).filter(p => p.operation === 'session.current')
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' })
    await flush()
    expect(selections().at(-1)?.body).toMatchObject({ selectionRevision: 1,
      session: { sessionRef: 'session-01', runtimeRef: 'canonical-origin', workspaceRef: 'workspace-01', running: false } })
    const count = selections().length
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 2, sessionRef: 'session-01' })
    await flush()
    expect(selections()).toHaveLength(count)
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 3, sessionRef: null })
    await flush()
    expect(selections().at(-1)?.body).toEqual({ session: null, selectionRevision: 2, selectedAt: null })
    expect(realtime.calls.slice(0, 4)).toEqual(['connect', 'subscribe:0', 'subscribe:0', 'register'])
    expect(realtime.calls).not.toContain('unsubscribe')
    await host.stop()
    expect(realtime.calls.filter(call => call === 'unsubscribe')).toHaveLength(2)
    expect((host as unknown as { desktopSelectionTimer?: unknown }).desktopSelectionTimer).toBeUndefined()
  })

  it('keeps a locally known canonical selection after peer takeover without publishing every presence heartbeat', async () => {
    const { host, adapter, realtime, sessionOwnership } = await fixture({ sessionChannel: {
      epoch: () => -4, native: vi.fn(), canonicalRuntime: id => id === 'session-01' ? 'canonical-origin' : undefined,
    } })
    try {
      await host.start()
      await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
      const flush = async () => { await (host as unknown as { desktopSelectionFlight?: Promise<void> }).desktopSelectionFlight }
      await flush()
      const owned = vi.spyOn(sessionOwnership, 'listOwned').mockResolvedValue(new Set())
      const claim = vi.spyOn(sessionOwnership, 'claimUnownedAndListOwned')
      const reads = vi.spyOn(adapter, 'sessions')
      const selections = () => realtime.published.map(p => (p.envelope ?? p) as Record<string, unknown>).filter(p => p.operation === 'session.current')
      host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' })
      await flush()
      expect(selections().at(-1)?.body).toMatchObject({ session: { sessionRef: 'session-01', runtimeRef: 'canonical-origin', workspaceRef: 'workspace-01' } })
      const count = selections().length, lookups = reads.mock.calls.length
      for (const revision of [2, 3, 4]) {
        host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision, sessionRef: 'session-01' })
        await flush()
      }
      expect(selections()).toHaveLength(count)
      expect(reads).toHaveBeenCalledTimes(lookups)
      expect(owned).not.toHaveBeenCalled()
      expect(claim).not.toHaveBeenCalled()
      host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 5, sessionRef: 'unknown' })
      await expect(host.currentSession()).resolves.toEqual({ session: null })
      expect(owned).toHaveBeenCalled()
    } finally { await host.stop() }
  })

  it('reads only owned non-archived desktop selection and invalidates it on account shutdown', async () => {
    const { host, adapter } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    const report = { accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' }
    host.reportCurrentSession(report)
    expect(host.getStatus().capabilities).toContain('session.current')
    await expect(host.currentSession()).resolves.toMatchObject({ session: { sessionRef: 'session-01', workspaceRef: 'workspace-01', running: false } })
    expect(() => host.reportCurrentSession({ ...report, accountId: '84', revision: 2 })).toThrow()
    const original = adapter.sessions.bind(adapter)
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => ({ ...await original(input), items: [] }))
    await expect(host.currentSession()).resolves.toEqual({ session: null })
    await host.stop()
    await expect(host.currentSession()).resolves.toEqual({ session: null })
  })

  it('does not follow a Browser selection that changes during the authoritative lookup', async () => {
    const { host, adapter } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' })
    const original = adapter.sessions.bind(adapter)
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 2, sessionRef: null })
      return await original(input)
    })
    await expect(host.currentSession()).resolves.toEqual({ session: null })
    await host.stop()
  })

  it('current-session reads never claim an unowned session or rewrite ownership', async () => {
    const { host, sessionOwnership } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    const claim = vi.spyOn(sessionOwnership, 'claimUnownedAndListOwned')
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'unowned' })
    await expect(host.currentSession()).resolves.toEqual({ session: null })
    await expect(sessionOwnership.ownerAccountId('unowned')).resolves.toBeUndefined()
    expect(claim).not.toHaveBeenCalled()
    await host.stop()
  })

  it.each([{ archived: true }, { origin: 'subagent' }])('does not follow excluded sessions: %j', async excluded => {
    const { host, adapter } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' })
    const original = adapter.sessions.bind(adapter)
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      const page = await original(input)
      return { ...page, items: page.items.map(item => ({ ...item, ...excluded })) }
    })
    await expect(host.currentSession()).resolves.toEqual({ session: null })
    await host.stop()
  })

  it('an A-to-B-to-A lifecycle cannot accept a lookup from the old account generation', async () => {
    let userId = 42
    const { host, adapter } = await fixture({ session: () => ({ userId, clientId: 9 }) })
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    host.reportCurrentSession({ accountId: '42', windowRef: 'window', revision: 1, sessionRef: 'session-01' })
    const original = adapter.sessions.bind(adapter)
    const entered = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof adapter.sessions>>>()
    vi.spyOn(adapter, 'sessions').mockImplementationOnce(() => { entered.resolve(); return pending.promise })
    const reading = host.currentSession()
    await entered.promise
    await host.suspend()
    userId = 84
    await host.start()
    await host.suspend()
    userId = 42
    await host.start()
    host.reportCurrentSession({ accountId: '42', windowRef: 'window-new', revision: 1, sessionRef: 'session-01' })
    pending.resolve(await original({ sessionId: 'session-01' }))
    await expect(reading).resolves.toEqual({ session: null })
    await host.stop()
  })

  it('does nothing when the rollout feature is disabled', async () => {
    const { host, realtime, controlCalls } = await fixture({ featureEnabled: false })
    await host.start()
    expect(host.getStatus()).toMatchObject({ available: false, enabled: false, connected: false })
    expect(controlCalls).toEqual([])
    expect(realtime.calls).toEqual([])
    await host.stop()
  })

  it('registers Backend projections, subscribes before Host lease, and uses no authorization control plane', async () => {
    const { host, realtime, controlCalls, sessionOwnership } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    await expect(sessionOwnership.ownerAccountId('session-01')).resolves.toBe('42')
    expect(controlCalls.map(call => call.name)).toEqual(['desktop', 'runtime', 'workspaces', 'sessions', 'complete'])
    expect(controlCalls[1]!.value).toMatchObject({
      profile_ref: 'web', host_client_ref: 'host-client-01', protocol: 'dsh.remote', protocol_major: 1,
    })
    expect(controlCalls[2]!.value).toMatchObject({
      runtime_ref: 'runtime-01', host_generation: 1,
      snapshot_ref: 'snap_1_2000',
      items: [{ workspace_ref: 'workspace-01', projection_at: 2_000, order_index: 0 }],
    })
    expect(controlCalls[3]!.value).toMatchObject({
      runtime_ref: 'runtime-01', host_generation: 1,
      snapshot_ref: 'snap_1_2000',
      items: [{ session_ref: 'session-01', workspace_ref: 'workspace-01', projection_at: 2_000, order_index: 0, archived: false }],
    })
    expect(controlCalls[4]!.value).toEqual({
      runtime_ref: 'runtime-01', host_generation: 1, snapshot_ref: 'snap_1_2000',
      workspace_count: 1, session_count: 1,
    })
    expect(realtime.calls.slice(0, 3)).toEqual(['connect', 'subscribe:0', 'register'])
    expect(host.getStatus()).toMatchObject({ enabled: true, connected: true, accountId: '42', runtimeRef: 'runtime-01' })
    expect(JSON.stringify(controlCalls)).not.toMatch(/pairing|binding|credential|grant/)
    await host.stop()
  })

  it('does not project or transfer a Session that belongs to another Arkme account', async () => {
    const { host, controlCalls, sessionOwnership } = await fixture({
      session: () => ({ userId: 84, clientId: 10 }),
    })
    await sessionOwnership.claimUnownedAndListOwned({
      accountId: '42',
      sessionRefs: ['session-01'],
      origin: 'existing-at-login',
      nowMillis: 1_000,
    })

    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight

    expect(controlCalls.find(call => call.name === 'sessions')?.value).toMatchObject({ items: [] })
    await expect(sessionOwnership.ownerAccountId('session-01')).resolves.toBe('42')
    await host.stop()
  })

  it('unregisters the Host lease before unsubscribing and disconnecting', async () => {
    const { host, realtime } = await fixture()
    await host.start()
    await host.stop()
    const tail = realtime.calls.slice(-3)
    expect(tail).toEqual(['unregister', 'unsubscribe', 'disconnect'])
  })

  it('closes the old account Turn outbox before activating a new account scope', async () => {
    let current = { userId: 42, clientId: 9 }
    const outboxes: Array<{ activate: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = []
    const { host } = await fixture({
      session: () => current,
      turnUploadForAccount: () => {
        const value = { activate: vi.fn(), close: vi.fn(async () => undefined) }
        outboxes.push(value)
        return value as unknown as DshRemoteTurnUploadOutbox
      },
    })
    await host.start()
    await vi.waitFor(() => { expect(outboxes).toHaveLength(1) })
    let releaseTail!: () => void
    const tail = new Promise<void>(resolve => { releaseTail = resolve })
    Object.assign(host, { liveProjectionTails: new Map([['session-01', tail]]) })
    current = { userId: 43, clientId: 10 }
    const switching = (host as unknown as { syncSession(): Promise<void> }).syncSession()
    await Promise.resolve()
    expect(outboxes[0]!.close).not.toHaveBeenCalled()
    releaseTail()
    await switching

    await vi.waitFor(() => { expect(outboxes).toHaveLength(2) })
    expect(outboxes[0]!.close).toHaveBeenCalledOnce()
    expect(outboxes[0]!.close.mock.invocationCallOrder[0]).toBeLessThan(
      outboxes[1]!.activate.mock.invocationCallOrder[0]!,
    )
    await host.stop()
  })

  it('does not gate realtime startup on Turn object capability discovery', async () => {
    let resolveCapabilities!: (value: Record<string, unknown>) => void
    const capabilities = new Promise<Record<string, unknown>>(resolve => { resolveCapabilities = resolve })
    const factory = vi.fn(() => ({
      activate: vi.fn(),
      close: vi.fn(async () => undefined),
    }) as unknown as DshRemoteTurnUploadOutbox)
    const { host } = await fixture({
      turnUploadForAccount: factory,
      turnObjectCapabilities: async () => await capabilities,
    })

    await host.start()
    expect(host.getStatus().connected).toBe(true)
    expect(factory).not.toHaveBeenCalled()

    resolveCapabilities({
      available: true, storage_version: 'oss_turn_v1',
      coverage: 'live_completed_turns', content_encoding: 'gzip', max_object_bytes: 2048,
    })
    await vi.waitFor(() => {
      expect(factory).toHaveBeenCalledWith('42', expect.any(Buffer), 2048, expect.objectContaining({
        onError: expect.any(Function), onFinalized: expect.any(Function),
      }))
    })
    await host.stop()
  })

  it('retries a transient Turn object capability failure without reconnecting the account', async () => {
    let now = 2_000
    const capabilities = vi.fn(async () => {
      if (capabilities.mock.calls.length === 1) throw new TypeError('temporary network failure')
      return {
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        content_encoding: 'gzip', max_object_bytes: 2048,
      }
    })
    const outbox = historyOutbox()
    const factory = vi.fn(() => outbox as unknown as DshRemoteTurnUploadOutbox)
    const { host } = await fixture({
      now: () => now,
      turnUploadForAccount: factory,
      turnObjectCapabilities: capabilities,
    })
    await host.start()
    expect(host.getStatus().connected).toBe(true)
    await vi.waitFor(() => { expect(capabilities).toHaveBeenCalledOnce() })
    expect(factory).not.toHaveBeenCalled()

    now += 30_001
    await (host as unknown as { syncSession(): Promise<void> }).syncSession()
    await vi.waitFor(() => { expect(factory).toHaveBeenCalledOnce() })
    expect(outbox.activate).toHaveBeenCalledOnce()
    await host.stop()
  })

  it('closes a failed Outbox activation and keeps the legacy path available', async () => {
    const close = vi.fn(async () => undefined)
    const { host } = await fixture({
      turnUploadForAccount: () => ({
        activate: vi.fn(async () => { throw new Error('corrupt local spool') }),
        close,
      }) as unknown as DshRemoteTurnUploadOutbox,
    })

    await host.start()
    expect(host.getStatus().connected).toBe(true)
    await vi.waitFor(() => { expect(close).toHaveBeenCalledOnce() })
    expect((host as unknown as { turnUpload?: unknown }).turnUpload).toBeUndefined()
    await host.stop()
  })

  it.each([false, true])('retains absent sessions during observation (force=%s)', async force => {
    const { host, controlCalls, adapter } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    // A native list can lose a session during same-computer handoff. Absence
    // is not a user deletion, in either periodic snapshots or metadata deltas.
    vi.spyOn(adapter, 'sessions').mockResolvedValue({ items: [] })
    controlCalls.splice(0)
    await (host as unknown as {
      syncProjectionSnapshot(force: boolean): Promise<void>
    }).syncProjectionSnapshot(force)
    expect(controlCalls.filter(call => call.name === 'sessions').at(-1)!.value)
      .toMatchObject({ items: [] })
    expect(controlCalls.flatMap(call => call.value.items ?? [])).not.toContainEqual(expect.objectContaining({ deleted: true }))
    await host.stop()
  })

  it('retains absent workspaces during full observation', async () => {
    const { host, controlCalls, adapter } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    vi.spyOn(adapter, 'workspaceInventory').mockResolvedValue({ items: [], archivedSessionIds: [] })
    vi.spyOn(adapter, 'sessions').mockResolvedValue({ items: [] })
    controlCalls.splice(0)
    await (host as unknown as { syncProjectionSnapshot(force: boolean): Promise<void> }).syncProjectionSnapshot(true)
    expect(controlCalls.filter(call => call.name === 'workspaces').at(-1)!.value).toMatchObject({ items: [] })
    await host.stop()
  })

  it('serializes full snapshots so completion cannot overtake another page chain', async () => {
    const { host, controlCalls } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    controlCalls.splice(0)
    const internal = host as unknown as {
      syncProjectionSnapshot(force: boolean): Promise<void>
    }
    await Promise.all([
      internal.syncProjectionSnapshot(false),
      internal.syncProjectionSnapshot(false),
    ])
    expect(controlCalls.map(call => call.name)).toEqual([
      'workspaces', 'sessions', 'complete',
      'workspaces', 'sessions', 'complete',
    ])
    const snapshotRefs = controlCalls.map(call => call.value.snapshot_ref)
    expect(new Set(snapshotRefs.slice(0, 3)).size).toBe(1)
    expect(new Set(snapshotRefs.slice(3)).size).toBe(1)
    expect(snapshotRefs[0]).not.toBe(snapshotRefs[3])
    await host.stop()
  })

  it('coalesces metadata deltas without repeating workspace snapshots and notifies only after commit', async () => {
    const { host, realtime, adapter, controlPlane, controlCalls } = await fixture({ sessionChannel: { epoch: () => undefined, native: vi.fn() } })
    await host.start()
    const internal = host as unknown as {
      backgroundProjectionFlight?: Promise<void>
      publishProjectionEvent(event: unknown): Promise<void>
      flushPendingSessionEventBatches(): Promise<void>
    }
    await internal.backgroundProjectionFlight
    const original = adapter.sessions.bind(adapter)
    let title = 'First title'
    let seq = 1
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      const page = await original(input)
      return { ...page, items: page.items.map(item => ({ ...item, title, projectionAsOfSeq: seq })) }
    })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const sync = vi.spyOn(controlPlane, 'syncSessions').mockImplementationOnce(async () => { await blocked; return {} })
    controlCalls.splice(0)
    realtime.published.splice(0)
    const emit = async (type: string) => {
      await internal.publishProjectionEvent({ kind: 'session-event', sessionId: 'session-01', entry: { event: historyEvent(type, seq++) } })
      await internal.flushPendingSessionEventBatches()
    }
    try {
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      await emit('turn/start')
      const metadata = () => realtime.published.map(p => (p.envelope ?? p) as Record<string, unknown>).filter(p => p.operation === 'snapshot.get' && (p.body as Record<string, unknown>).sessions)
      expect(metadata().at(-1)?.body).toMatchObject({ sessions: [{ sessionId: 'session-01', title: 'First title', blank: false }] })
      await vi.waitFor(() => { expect(sync).toHaveBeenCalledOnce() })
      expect(controlCalls.some(call => call.name === 'workspaces' || call.name === 'complete')).toBe(false)
      expect(realtime.published.some(p => p.directoryChanged)).toBe(false)
      title = 'Final title'
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      expect(metadata().at(-1)?.body).toMatchObject({ sessions: [{ title: 'Final title' }] })
      for (let i = 0; i < 20; i++) await emit('assistant/chunk')
      expect(metadata()).toHaveLength(2)
      expect(sync).toHaveBeenCalledOnce()
      release()
      await vi.waitFor(() => { expect(sync).toHaveBeenCalledTimes(2) })
      await internal.backgroundProjectionFlight
      expect(controlCalls.filter(call => call.name === 'sessions').at(-1)?.value).toMatchObject({ snapshot_ref: '', items: [{ title: 'Final title' }] })
      expect(controlCalls.some(call => call.name === 'workspaces' || call.name === 'complete')).toBe(false)
      expect(realtime.published.filter(p => p.directoryChanged)).toHaveLength(2)
      const inventory = await adapter.workspaceInventory()
      vi.spyOn(adapter, 'workspaceInventory').mockResolvedValue({ ...inventory,
        items: inventory.items.map(item => ({ ...item, title: 'Renamed workspace' })) })
      controlCalls.splice(0)
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      await internal.backgroundProjectionFlight
      expect(controlCalls.map(call => call.name)).toEqual(['workspaces', 'sessions', 'complete'])
    } finally {
      release()
      await host.stop()
    }
  })

  it('notifies with committed canonical deltas only after sync and falls back for an old server', async () => {
    const { host, realtime, adapter, controlPlane } = await fixture({ sessionChannel: { epoch: () => undefined, native: vi.fn() } })
    await host.start()
    const internal = host as unknown as { backgroundProjectionFlight?: Promise<void>; publishProjectionEvent(event: unknown): Promise<void> }
    await internal.backgroundProjectionFlight
    const original = adapter.sessions.bind(adapter)
    let title = 'Attempted title'
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      const page = await original(input)
      return { ...page, items: page.items.map(item => ({ ...item, title })) }
    })
    const pending = Promise.withResolvers<void>()
    const sync = vi.spyOn(controlPlane, 'syncSessions').mockImplementationOnce(async input => {
      await pending.promise
      return { sessions: (input.items as Record<string, unknown>[]).map(item => ({ ...item,
        runtime_ref: 'canonical-origin', workspace_ref: 'canonical-workspace', host_generation: 2, projection_at: 1, title: 'Stored title',
      })) }
    })
    realtime.published.splice(0)
    try {
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce())
      expect(realtime.published.filter(p => p.directoryChanged)).toHaveLength(0)
      pending.resolve(); await internal.backgroundProjectionFlight
      expect(realtime.published.find(p => p.directoryChanged)).toMatchObject({ directoryDelta: { version: 1, sessions: [{
        runtime_ref: 'canonical-origin', workspace_ref: 'canonical-workspace', title: 'Stored title', host_generation: 2, projection_at: 1,
      }] } })
      title = 'Changed on old server'
      realtime.published.splice(0)
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      await internal.backgroundProjectionFlight
      expect(realtime.published.find(p => p.directoryChanged)).not.toHaveProperty('directoryDelta')
      title = 'Alias display revision'
      sync.mockImplementationOnce(async input => ({ directory_refresh_required: true,
        sessions: (input.items as Record<string, unknown>[]).map(item => ({ ...item, runtime_ref: 'canonical-origin', host_generation: 2 })),
      }))
      realtime.published.splice(0)
      await internal.publishProjectionEvent({ kind: 'session-metadata', sessionId: 'session-01' })
      await internal.backgroundProjectionFlight
      expect(realtime.published.find(p => p.directoryChanged)).not.toHaveProperty('directoryDelta')
    } finally { pending.resolve(); await host.stop() }
  })

  it.each([false, true])('fully invalidates after a committed delta notification fails (new row=%s)', async newRow => {
    const { host, realtime, adapter, controlPlane, controlCalls } = await fixture({ sessionChannel: { epoch: () => undefined, native: vi.fn() } })
    await host.start()
    const internal = host as unknown as { backgroundProjectionFlight?: Promise<void>; syncProjectionSnapshotSafely(force: boolean): Promise<void> }
    await internal.backgroundProjectionFlight
    const original = adapter.sessions.bind(adapter)
    let second = false
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      const page = await original(input)
      const items = page.items.map(item => ({ ...item, title: 'Committed before notification' }))
      if (second && newRow) items.push({ ...items[0]!, sessionId: 'session-02', title: 'Another change' })
      return { ...page, items }
    })
    vi.spyOn(controlPlane, 'syncSessions').mockImplementation(async input => ({
      // Managed sync has cached the first write. A retry only returns new rows.
      sessions: (second ? (newRow ? (input.items as unknown[]).slice(1) : []) : input.items as unknown[])
        .map(raw => ({ ...(raw as Record<string, unknown>), runtime_ref: 'runtime-01', host_generation: 1 })),
    }))
    const publish = realtime.publish.bind(realtime)
    let fail = true
    vi.spyOn(realtime, 'publish').mockImplementation(async input => {
      if ((input.payload as Record<string, unknown>).directoryChanged && fail) { fail = false; throw new Error('notification lost') }
      return publish(input)
    })
    realtime.published.splice(0)
    try {
      await internal.syncProjectionSnapshotSafely(true)
      expect(realtime.published.some(p => p.directoryChanged)).toBe(false)
      second = true; controlCalls.splice(0)
      await internal.syncProjectionSnapshotSafely(true)
      expect(controlCalls.map(call => call.name)).toEqual(['workspaces', 'complete'])
      const notification = realtime.published.find(p => p.directoryChanged)
      expect(notification).toBeDefined()
      expect(notification).not.toHaveProperty('directoryDelta')
    } finally { await host.stop() }
  })

  it('does not repeat a complete Backend projection inside the 30 second metadata interval', async () => {
    let now = 2_000
    const { host, controlCalls } = await fixture({ now: () => now })
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    controlCalls.splice(0)
    const internal = host as unknown as {
      syncProjectionSnapshotSafely(force?: boolean): Promise<void>
    }

    now = 20_000
    await internal.syncProjectionSnapshotSafely()
    expect(controlCalls).toEqual([])

    now = 32_001
    await internal.syncProjectionSnapshotSafely()
    expect(controlCalls.map(call => call.name)).toEqual([
      'workspaces', 'sessions', 'complete',
    ])
    await host.stop()
  })

  it('uploads only the changed session and still performs periodic full repair during continuous metadata traffic', async () => {
    let now = 2000
    const { host, adapter, controlCalls } = await fixture({ now: () => now })
    const baseInventory = await adapter.sessionInventory()
    const inventory = vi.spyOn(adapter, 'sessionInventory').mockResolvedValue([
      ...baseInventory, { ...baseInventory[0]!, sessionId: 'session-02' },
    ])
    const internal = host as unknown as {
      backgroundProjectionFlight?: Promise<void>
      syncProjectionSnapshotSafely(force?: boolean, refs?: readonly string[]): Promise<void>
      historySyncError?: DshRemoteError; historySyncErrorSessionRef?: string
    }
    try {
      await host.start(); await internal.backgroundProjectionFlight
      controlCalls.splice(0); inventory.mockClear()
      internal.historySyncError = new DshRemoteError('REMOTE_NOT_FOUND', 'unrelated session needs history repair')
      internal.historySyncErrorSessionRef = 'session-02'
      for (now = 12000; now <= 32000; now += 10000) {
        await internal.syncProjectionSnapshotSafely(true, ['session-01'])
      }
      expect(inventory).toHaveBeenCalledTimes(3)
      expect(controlCalls.map(call => call.name)).toEqual(['sessions', 'sessions', 'sessions'])
      expect(controlCalls.every(call => JSON.stringify(call.value).includes('session-02'))).toBe(false)
      expect(internal.historySyncErrorSessionRef).toBe('session-02')
      controlCalls.splice(0)
      await internal.syncProjectionSnapshotSafely()
      expect(controlCalls.map(call => call.name)).toEqual(['workspaces', 'sessions', 'complete'])
      expect((controlCalls.find(call => call.name === 'sessions')!.value.items as unknown[])).toHaveLength(2)
    } finally { await host.stop() }
  })

  it('keeps authoritative periodic uploads but only pushes changed catalog content', async () => {
    let now = 2000
    const { host, realtime, adapter, controlCalls } = await fixture({ now: () => now,
      sessionChannel: { epoch: () => undefined, native: vi.fn() } })
    const internal = host as unknown as { backgroundProjectionFlight?: Promise<void>; syncProjectionSnapshotSafely(force?: boolean): Promise<void> }
    const original = adapter.sessions.bind(adapter)
    let title = 'One', running = false, added = false, removed = false, workspace = 'workspace-01'
    vi.spyOn(adapter, 'sessions').mockImplementation(async input => {
      const page = await original(input)
      const items = page.items.map(item => ({ ...item, title, running, workspaceId: workspace }))
      return { ...page, items: removed ? [] : added ? [...items, { ...items[0]!, sessionId: 'session-added' }] : items }
    })
    const count = () => realtime.published.filter(frame => frame.directoryChanged).length
    try {
      await host.start(); await internal.backgroundProjectionFlight
      expect(count()).toBe(1)
      controlCalls.splice(0); now = 32_001
      await internal.syncProjectionSnapshotSafely()
      expect(controlCalls.map(call => call.name)).toEqual(['workspaces', 'sessions', 'complete'])
      expect(count()).toBe(1)
      for (const change of [() => { title = 'Two' }, () => { running = true },
        () => { workspace = 'workspace-other' }, () => { added = true }, () => { removed = true }]) {
        const before = count(); change(); await internal.syncProjectionSnapshotSafely(true)
        expect(count()).toBe(before + 1)
        await internal.syncProjectionSnapshotSafely(true)
        expect(count()).toBe(before + 1)
      }
    } finally { await host.stop() }
  })

  it('activates after login and tears down immediately after logout', async () => {
    vi.useFakeTimers()
    let current: { userId: number; clientId: number } | undefined
    const { host, realtime } = await fixture({ session: () => current })
    await host.start()
    expect(host.getStatus().connected).toBe(false)
    current = { userId: 42, clientId: 9 }
    await (host as unknown as { syncSession(): Promise<void> }).syncSession()
    expect(host.getStatus().connected).toBe(true)
    current = undefined
    await (host as unknown as { syncSession(): Promise<void> }).syncSession()
    expect(host.getStatus()).toMatchObject({ enabled: false, connected: false })
    expect(realtime.calls).toContain('unregister')
    await host.stop()
  })

  it('keeps session polling behind one reconnect flight', async () => {
    vi.useFakeTimers()
    const { host, realtime } = await fixture()
    await host.start()
    const reconnect = Promise.withResolvers<void>()
    realtime.connectWaiter = reconnect.promise

    realtime.emitDisconnect(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'offline', true))
    await (host as unknown as { syncSession(): Promise<void> }).syncSession()
    expect(realtime.calls.filter(call => call === 'connect')).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(30_000)
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(realtime.calls.filter(call => call === 'connect')).toHaveLength(2)
    })

    const firstPoll = (host as unknown as { syncSession(): Promise<void> }).syncSession()
    const secondPoll = (host as unknown as { syncSession(): Promise<void> }).syncSession()
    await Promise.resolve()
    expect(realtime.calls.filter(call => call === 'connect')).toHaveLength(2)
    reconnect.resolve()
    await Promise.all([firstPoll, secondPoll])
    expect(host.getStatus().connected).toBe(true)
    await host.stop()
  })

  it('reconnects when the socket closes as the Host registration is acknowledged', async () => {
    vi.useFakeTimers()
    const { host, realtime, diagnostics } = await fixture()
    const register = vi.spyOn(realtime, 'registerHost').mockImplementationOnce(async () => {
      realtime.emitDisconnect(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'socket closed', true))
      return { serviceLeaseGeneration: 9 }
    })
    try {
      await host.start()
      expect(host.getStatus().connected).toBe(false)
      expect(diagnostics.mock.calls.filter(([phase]) => phase === 'host_registered')).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(1_000)
      vi.useRealTimers()
      await vi.waitFor(() => { expect(host.getStatus().connected).toBe(true) })
      expect(register).toHaveBeenCalledTimes(2)
      expect(diagnostics.mock.calls.filter(([phase]) => phase === 'host_registered')).toHaveLength(1)
    } finally { await host.stop() }
  })

  it('keeps the new session channel when an aborted registration finishes late', async () => {
    vi.useFakeTimers()
    const { host, realtime, diagnostics } = await fixture({ sessionChannel: { epoch: () => 1, native: vi.fn() } })
    const registering = Promise.withResolvers<AbortSignal>()
    const lateAck = Promise.withResolvers<{ serviceLeaseGeneration: number }>()
    const register = vi.spyOn(realtime, 'registerHost').mockImplementationOnce(async input => {
      registering.resolve(input.signal)
      return lateAck.promise
    })
    const internal = host as unknown as { sessionChannel?: object }
    const start = host.start()
    try {
      const oldSignal = await registering.promise
      realtime.emitDisconnect(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'socket closed', true))
      expect(oldSignal.aborted).toBe(true)
      await start

      await vi.advanceTimersByTimeAsync(1_000)
      vi.useRealTimers()
      await vi.waitFor(() => { expect(host.getStatus().connected).toBe(true) })
      const currentChannel = internal.sessionChannel
      expect(currentChannel).toBeDefined()

      lateAck.resolve({ serviceLeaseGeneration: 8 })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(internal.sessionChannel).toBe(currentChannel)
      expect(host.getStatus().connected).toBe(true)
      expect(register).toHaveBeenCalledTimes(2)
      expect(diagnostics.mock.calls.filter(([phase]) => phase === 'host_registered')).toHaveLength(1)
    } finally {
      lateAck.resolve({ serviceLeaseGeneration: 8 })
      await start
      await host.stop()
    }
  })

  it('does not reconnect a non-retryable transport failure', async () => {
    vi.useFakeTimers()
    const { host, realtime } = await fixture()
    await host.start()
    realtime.emitDisconnect(new DshRemoteError('REMOTE_PROTOCOL_UNSUPPORTED', 'upgrade required', false))
    await (host as unknown as { syncSession(): Promise<void> }).syncSession()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(realtime.calls.filter(call => call === 'connect')).toHaveLength(1)
    await host.stop()
  })

  it('does not register a stale Host lease when stopped during reconnect', async () => {
    vi.useFakeTimers()
    const { host, realtime } = await fixture()
    await host.start()
    const reconnect = Promise.withResolvers<void>()
    realtime.connectWaiter = reconnect.promise
    realtime.emitDisconnect(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'offline', true))

    await vi.advanceTimersByTimeAsync(30_000)
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(realtime.calls.filter(call => call === 'connect')).toHaveLength(2)
    })

    const connectionFlight = (host as unknown as { connectionFlight?: Promise<void> }).connectionFlight
    await host.stop()
    reconnect.resolve()
    await connectionFlight?.catch(() => undefined)
    expect(host.getStatus().connected).toBe(false)
    expect(realtime.calls.filter(call => call === 'register')).toHaveLength(1)
  })

  it('reports history synchronization separately from connection availability', async () => {
    const { host } = await fixture()
    await host.start()
    const internal = host as unknown as {
      connectionError?: DshRemoteError
      historySyncError?: DshRemoteError
      projectionError?: DshRemoteError
    }
    internal.historySyncError = new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'history unavailable', true)
    internal.projectionError = new DshRemoteError('CAPABILITY_UNSUPPORTED', 'projection unavailable', false)
    expect(host.getStatus()).toMatchObject({
      connected: true,
      historySyncWarning: 'history unavailable',
      projectionWarning: 'projection unavailable',
    })
    expect(host.getStatus().unavailableReason).toBeUndefined()

    internal.connectionError = new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'connection unavailable', true)
    expect(host.getStatus()).toMatchObject({
      unavailableReason: 'connection unavailable',
      historySyncWarning: 'history unavailable',
      projectionWarning: 'projection unavailable',
    })
    await host.stop()
  })

  it('projects background finalization failure and recovery without changing Host connection health', async () => {
    const outbox = historyOutbox()
    let callbacks: { onError: (error: unknown, sessionRef?: string) => void; onFinalized: (sessionRef: string) => void } | undefined
    const { host } = await fixture({
      turnUploadForAccount: (_accountId, _key, _maxObjectBytes, value) => {
        callbacks = value
        return outbox as unknown as DshRemoteTurnUploadOutbox
      },
    })
    await host.start()
    await vi.waitFor(() => { expect(callbacks).toBeDefined() })

    callbacks!.onError(new DshRemoteError('REMOTE_NETWORK_UNAVAILABLE', 'finalization unavailable', true), 'session-01')
    expect(host.getStatus()).toMatchObject({ connected: true, historySyncWarning: 'finalization unavailable' })
    expect(host.getStatus().unavailableReason).toBeUndefined()

    callbacks!.onFinalized('session-02')
    expect(host.getStatus().historySyncWarning).toBe('finalization unavailable')
    callbacks!.onFinalized('session-01')
    expect(host.getStatus().historySyncWarning).toBeUndefined()
    expect(host.getStatus().connected).toBe(true)
    await host.stop()
  })

  it.each(['legacy', 'handles'])('requeues only Backend-known cold sessions and checkpoints the stable DSH revision (%s)', async api => {
    const outbox = historyOutbox()
    const readFrom = vi.fn(async (sessionRef: string, _offset: number, _signal: AbortSignal) => ({
      meta: { id: sessionRef },
      events: [
        historyEvent('session/start', 0),
        historyEvent('turn/start', 1), historyEvent('assistant/message', 2), historyEvent('turn/end', 3),
        historyEvent('turn/start', 4), historyEvent('turn/end', 5),
      ],
    }))
    const snapshots = [
      { header: { id: 'session-01' }, revision: 'revision-1' },
      { header: { id: 'session-from-another-account' }, revision: 'revision-x' },
    ]
    const close = vi.fn(async () => {})
    const persistence = api === 'legacy' ? { listSnapshots: async () => snapshots, readFrom } : {
      list: async () => snapshots,
      open: async (id: string) => ({
        header: { id },
        read: async (offset: number, _length: unknown, options: { signal: AbortSignal }) =>
          readFrom(id, offset, options.signal),
        close,
      }),
    }
    const knownHistorySessions = vi.fn(async () => ({ session_refs: ['session-01'] }))
    const { host, controlCalls } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions,
      sessionPersistence: adaptSessionPersistence(persistence)!,
      yieldToEventLoop: async () => undefined,
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(knownHistorySessions).toHaveBeenCalledWith({
      session_refs: ['session-01'],
    }, expect.any(AbortSignal))
    expect(readFrom).toHaveBeenCalledOnce()
    expect(readFrom).toHaveBeenCalledWith('session-01', 0, expect.any(AbortSignal))
    expect(outbox.capture.mock.calls.map(call => call[1].map(entry => entry.event.seq))).toEqual([
      [1, 2, 3], [4, 5],
    ])
    expect(controlCalls.filter(call => call.name === 'events').map(call => call.value.entries)).toEqual([
      [{ event: historyEvent('session/start', 0) }],
    ])
    expect(outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-1', 5)

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(false)
    expect(readFrom).toHaveBeenCalledOnce()
    if (api === 'handles') expect(close).toHaveBeenCalledOnce()
    await host.stop()
  })

  it('uses the public raw-storage decoder only for legacy message-shape failures', async () => {
    const outbox = historyOutbox()
    const legacyEvents = [
      historyEvent('turn/start', 1),
      {
        type: 'tool/result', seq: 2, time: 2, surfaceOp: 'append' as const,
        data: {
          message: {
            id: 'legacy-result', role: 'user', source: { kind: 'tool', callId: '' },
            content: [{ type: 'tool-result', toolCallId: '', content: [] }],
          },
        },
      },
      historyEvent('turn/end', 3),
    ]
    const readFrom = vi.fn(async () => {
      throw new Error('session event at seq 2 message must have tool source')
    })
    const loadStored = vi.fn(async () => ({ meta: { id: 'session-01' }, events: legacyEvents }))
    const { host } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions: async () => ({ session_refs: ['session-01'] }),
      sessionPersistence: {
        listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'revision-legacy' }],
        readFrom,
        loadStored,
      },
      yieldToEventLoop: async () => undefined,
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(readFrom).toHaveBeenCalledOnce()
    expect(loadStored).toHaveBeenCalledOnce()
    expect(outbox.capture).toHaveBeenCalledWith('session-01', legacyEvents.map(event => ({ event })), 1)
    await host.stop()
  })

  it.each(['corrupt', 'unfinished'])('continues past one %s session to the next session', async kind => {
    const outbox = historyOutbox()
    const readFrom = vi.fn(async (sessionRef: string) => {
      if (sessionRef === 'session-bad') {
        if (kind === 'corrupt') throw new Error('corrupt session log')
        return { meta: { id: sessionRef }, events: [historyEvent('turn/start', 0)] }
      }
      return {
        meta: { id: sessionRef },
        events: [historyEvent('turn/start', 1), historyEvent('turn/end', 2)],
      }
    })
    const snapshots = [
      { header: { id: 'session-bad' }, revision: 'revision-bad' },
      { header: { id: 'session-good' }, revision: 'revision-good' },
    ]
    const { host, sessionOwnership } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions: async () => ({ session_refs: ['session-bad', 'session-good'] }),
      sessionPersistence: { listSnapshots: async () => snapshots, readFrom },
      yieldToEventLoop: async () => undefined,
    })
    await sessionOwnership.claimUnownedAndListOwned({
      accountId: '42', sessionRefs: ['session-bad', 'session-good'],
      origin: 'observed-while-active', nowMillis: 2_000, canClaim: () => true,
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(readFrom.mock.calls.map(call => call[0])).toEqual(['session-bad', 'session-good'])
    expect(outbox.capture).toHaveBeenCalledWith('session-good', expect.any(Array), 1)
    expect(host.getStatus().historySyncWarning).toBe(kind === 'corrupt' ? 'corrupt session log' : undefined)

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(false)
    expect(readFrom.mock.calls.map(call => call[0])).toEqual(kind === 'corrupt'
      ? ['session-bad', 'session-good'] : ['session-bad', 'session-good', 'session-bad'])
    await host.stop()
  })

  it('does not checkpoint a session whose persistence revision changes during the read', async () => {
    const outbox = historyOutbox()
    let snapshotCall = 0
    const readFrom = vi.fn(async () => ({
      meta: { id: 'session-01' },
      events: [historyEvent('turn/start', 1), historyEvent('turn/end', 2)],
    }))
    const { host } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions: async () => ({ session_refs: ['session-01'] }),
      sessionPersistence: {
        listSnapshots: async () => [{
          header: { id: 'session-01' },
          revision: snapshotCall++ === 0 ? 'revision-1' : 'revision-2',
        }],
        readFrom,
      },
      yieldToEventLoop: async () => undefined,
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(outbox.queueHistoryFinalization).not.toHaveBeenCalled()
    await host.stop()
  })

  it('backfills a completed Turn from the current Session after delayed Outbox activation', async () => {
    const outbox = historyOutbox()
    const readFrom = vi.fn(async () => ({
      meta: { id: 'session-01' },
      events: [historyEvent('turn/start', 1), historyEvent('assistant/message', 2), historyEvent('turn/end', 3)],
    }))
    const knownHistorySessions = vi.fn(async () => ({ session_refs: ['session-01'] }))
    const { host } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions,
      sessionPersistence: {
        listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'revision-1' }],
        readFrom,
      },
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(knownHistorySessions).toHaveBeenCalledOnce()
    expect(readFrom).toHaveBeenCalledOnce()
    expect(outbox.capture).toHaveBeenCalledWith('session-01', [
      { event: historyEvent('turn/start', 1) },
      { event: historyEvent('assistant/message', 2) },
      { event: historyEvent('turn/end', 3) },
    ], 1)
    expect(outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-1', 3)
    await host.stop()
  })

  it('aborts a cold history read when realtime user work arrives', async () => {
    const outbox = historyOutbox()
    let readStarted!: () => void
    const started = new Promise<void>(resolve => { readStarted = resolve })
    const readFrom = vi.fn(async (_sessionRef: string, _fromSeq: number, signal?: AbortSignal) => {
      readStarted()
      return await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(signal.reason) }, { once: true })
      })
    })
    const { host } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions: async () => ({ session_refs: ['session-01'] }),
      sessionPersistence: {
        listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'revision-1' }],
        readFrom,
      },
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const controller = new AbortController()
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      historyObjectBackfillController?: AbortController
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
      publishProjectionEvent(event: unknown): Promise<void>
    }
    internal.historyObjectBackfillController = controller
    const backfill = internal.backfillOneHistorySession('42', internal.runtime, controller.signal)
    await started
    Object.assign(host, { connected: false })
    await internal.publishProjectionEvent({
      kind: 'session-event', sessionId: 'session-01',
      entry: { event: historyEvent('turn/start', 10) },
    })

    await expect(backfill).rejects.toBeDefined()
    expect(controller.signal.aborted).toBe(true)
    await vi.waitFor(() => { expect(outbox.capture).toHaveBeenCalledWith('session-01', [{ event: historyEvent('turn/start', 10) }]) })
    await host.stop()
  })

  it('feeds a 100k-event historical Turn to the durable outbox in bounded chunks', async () => {
    const outbox = historyOutbox()
    const events = [historyEvent('turn/start', 1)]
    for (let seq = 2; seq <= 100_001; seq += 1) events.push(historyEvent('assistant/chunk', seq))
    events.push(historyEvent('turn/end', 100_002))
    const { host } = await fixture({
      turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox,
      turnObjectCapabilities: async () => ({
        available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns',
        backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024,
      }),
      knownHistorySessions: async () => ({ session_refs: ['session-01'] }),
      sessionPersistence: {
        listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'revision-large' }],
        readFrom: async () => ({ meta: { id: 'session-01' }, events }),
      },
      yieldToEventLoop: async () => undefined,
    })
    await host.start()
    await vi.waitFor(() => { expect(outbox.activate).toHaveBeenCalledOnce() })
    const internal = host as unknown as {
      runtime: { runtimeRef: string }
      backfillOneHistorySession(accountId: string, runtime: unknown, signal: AbortSignal): Promise<boolean>
    }

    await expect(internal.backfillOneHistorySession('42', internal.runtime, new AbortController().signal))
      .resolves.toBe(true)
    expect(outbox.capture).toHaveBeenCalledTimes(Math.ceil(events.length / 50))
    expect(outbox.capture.mock.calls.every(call => call[1].length <= 50)).toBe(true)
    expect(outbox.queueHistoryFinalization).toHaveBeenCalledWith('session-01', 'revision-large', 100_002)
    await host.stop()
  })
})


describe('Host bounded recovery', () => {
  it('registers before a blocked initial metadata snapshot finishes', async () => {
    const { host, realtime, adapter } = await fixture()
    const snapshot = Promise.withResolvers<{ items: []; archivedSessionIds: [] }>()
    const inventory = adapter.workspaceInventory.bind(adapter)
    vi.spyOn(adapter, 'workspaceInventory').mockImplementationOnce(inventory).mockReturnValue(snapshot.promise)
    await host.start()
    expect(host.getStatus().connected).toBe(true)
    expect(realtime.calls).toContain('register')
    snapshot.resolve({ items: [], archivedSessionIds: [] })
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    await host.stop()
  })

  it('expires a stuck connect flight and rejects late registration', async () => {
    const { host, realtime } = await fixture()
    await host.start()
    await (host as unknown as { backgroundProjectionFlight?: Promise<void> }).backgroundProjectionFlight
    vi.useFakeTimers()
    const stuck = Promise.withResolvers<void>()
    realtime.connectWaiter = stuck.promise
    realtime.emitDisconnect(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'offline', true))
    await vi.advanceTimersByTimeAsync(1_000)
    // Runtime persistence uses real IO; wait for the fake transport boundary.
    await vi.waitFor(() => { expect(realtime.calls.filter(x => x === 'connect')).toHaveLength(2) })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(host.getStatus().connected).toBe(false)
    await host.stop()
    stuck.resolve()
    await Promise.resolve()
    expect(realtime.calls.filter(x => x === 'register')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('aborts an old account snapshot and never completes it after scope teardown', async () => {
  const { host, controlCalls } = await fixture()
  const internal = host as unknown as {
    options: { controlPlane: DshRemoteControlPlane }
    backgroundProjectionFlight?: Promise<void>
  }
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let snapshotSignal: AbortSignal | undefined
  vi.spyOn(internal.options.controlPlane, 'syncWorkspaces').mockImplementation(async (_body, signal) => {
    snapshotSignal = signal
    entered.resolve()
    await release.promise
    return {}
  })
  await host.start()
  await entered.promise
  const oldSnapshot = internal.backgroundProjectionFlight
  await host.suspend()
  expect(snapshotSignal?.aborted).toBe(true)
  release.resolve()
  await oldSnapshot
  expect(controlCalls.some(call => call.name === 'complete' || call.name === 'sessions')).toBe(false)
  expect(host.getStatus().connected).toBe(false)
})


it('publishes Host readiness before dispatching a request buffered during service registration', async () => {
  const { host, realtime } = await fixture()
  const result = Promise.withResolvers<Awaited<ReturnType<typeof host.dispatchAuthorizedRequest>>>()
  const dispatch = vi.spyOn(host, 'dispatchAuthorizedRequest').mockImplementation(async () => {
    expect(host.getStatus().connected).toBe(true)
    return result.promise
  })
  vi.spyOn(realtime, 'registerHost').mockImplementation(async () => {
    realtime.onEvent?.({ kind: 'request' }, { senderRole: 'controller', runtimeRef: 'runtime-01', acceptedAtMillis: 2000, targetHostLeaseGeneration: 9 })
    return { serviceLeaseGeneration: 9 }
  })
  await host.start()
  expect(dispatch).toHaveBeenCalledOnce()
  expect(host.getStatus().connected).toBe(true)
  await host.suspend()
  result.reject(new DshRemoteError('RUNTIME_OFFLINE', 'scope closed', true))
})


it('a logged-in Host with zero conversations registers without opening a desktop conversation', async () => {
  const { host, realtime, adapter } = await fixture()
  vi.spyOn(adapter, 'workspaceInventory').mockResolvedValue({ items: [], archivedSessionIds: [] })
  vi.spyOn(adapter, 'sessions').mockResolvedValue({ items: [] })
  await host.start()
  expect(host.getStatus().connected).toBe(true)
  expect(realtime.calls).toContain('register')
  await host.suspend()
})

it('keeps the native carrier usable after the connection attempt completes, deduplicates writes and closes on stop', async () => {
  let signal: AbortSignal | undefined
  const request = vi.fn(async (_body, scope) => { signal = scope.signal; expect(await scope.owned(['session-01', 'foreign'])).toEqual(new Set(['session-01'])); return { ok: true, value: { accepted: true } } })
  const close = vi.fn()
  const { host } = await fixture({ nativeTransport: { request, close } as unknown as DshNativeTransport })
  await host.start()
  expect(host.getStatus().capabilities).toContain('session.native')
  const envelope = { protocol: 'dsh.remote', protocol_major: 1, kind: 'request', request_ref: 'native-request-01', host_generation: 1, issued_at: 2000, execute_before: 5000, operation: 'session.native', body: { mode: 'call', endpoint: 'session/prompt', payload: { args: { request: { sessionId: 'session-01' } } } } }
  const context = { serviceLeaseGeneration: 9, metadata: { senderRole: 'controller' as const, runtimeRef: 'runtime-01', acceptedAtMillis: 2000, targetHostLeaseGeneration: 9 } }
  expect(await host.dispatchAuthorizedRequest(envelope, context)).toMatchObject({ status: 'completed', result: { ok: true } })
  expect(await host.dispatchAuthorizedRequest(envelope, context)).toMatchObject({ status: 'duplicate' })
  expect(request).toHaveBeenCalledOnce()
  expect(signal?.aborted).toBe(false)
  await host.stop()
  expect(signal?.aborted).toBe(true)
  expect(close).toHaveBeenCalled()
})


it('uploads fresh sessions beside a rejected retired source without falsely completing the snapshot', async () => {
 const f = await fixture({ sessionChannel: { epoch: () => 1, native: vi.fn() } })
 vi.spyOn(f.adapter, 'sessions').mockResolvedValue({ items: [
   { sessionId: 'session-01', title: 'old', updatedAt: 1000, running: false, blank: false, workspaceId: 'workspace-01' },
   { sessionId: 'fresh', title: 'new', updatedAt: 2000, running: false, blank: false, workspaceId: 'workspace-01' },
 ] })
 const send = vi.spyOn(f.controlPlane, 'syncSessions').mockImplementation(async value => {
   return { accepted_session_refs: ['fresh'], rejected_session_refs: ['session-01'] }
 })
 const complete = vi.spyOn(f.controlPlane, 'completeProjectionSnapshot')
 try {
   await f.host.start(); await (f.host as unknown as { backgroundProjectionFlight: Promise<void> }).backgroundProjectionFlight
   expect(send).toHaveBeenCalledOnce()
   expect(send).toHaveBeenCalledWith(expect.objectContaining({ report_conflicts: true, items: expect.arrayContaining([expect.objectContaining({ session_ref: 'fresh' })]) }), expect.any(AbortSignal))
   expect(complete).not.toHaveBeenCalled()
   expect(f.diagnostics).toHaveBeenCalledWith('projection_sync_failed', expect.objectContaining({ session_items_acked: 1, server_completed: false, error_code: 'REMOTE_PROJECTION_CONFLICT' }))
   const notices = () => f.realtime.published.filter(p => p.directoryChanged)
   expect(notices()).toHaveLength(1)
   expect(notices()[0]).not.toHaveProperty('directoryDelta')
   expect(f.realtime.published.some(p => p.ready && p.sessionRef)).toBe(false)
   await (f.host as unknown as { syncProjectionSnapshotSafely(force: boolean): Promise<void> }).syncProjectionSnapshotSafely(true)
   expect(notices()).toHaveLength(1)
 } finally { await f.host.stop() }
})

it('requests a deduplicated catalog read after a source-group failure without claiming unconfirmed writes', async () => {
 const f = await fixture({ sessionChannel: { epoch: () => 1, native: vi.fn() } })
 const inventory = vi.spyOn(f.adapter, 'sessions').mockResolvedValue({ items: [
   { sessionId: 'fresh', title: 'first', updatedAt: 2000, running: false, blank: false, workspaceId: 'workspace-01' },
 ] })
 vi.spyOn(f.controlPlane, 'syncSessions').mockRejectedValue(new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'later source group rejected'))
 const complete = vi.spyOn(f.controlPlane, 'completeProjectionSnapshot')
 const sync = () => (f.host as unknown as { syncProjectionSnapshotSafely(force: boolean): Promise<void> }).syncProjectionSnapshotSafely(true)
 try {
   await f.host.start(); await (f.host as unknown as { backgroundProjectionFlight: Promise<void> }).backgroundProjectionFlight
   await sync()
   expect(f.realtime.published.filter(p => p.directoryChanged)).toHaveLength(1)
   inventory.mockResolvedValue({ items: [
     { sessionId: 'fresh', title: 'changed', updatedAt: 3000, running: false, blank: false, workspaceId: 'workspace-01' },
   ] })
   await sync()
   const notices = f.realtime.published.filter(p => p.directoryChanged)
   expect(notices).toHaveLength(2)
   expect(notices.every(p => p.directoryDelta === undefined)).toBe(true)
   expect(f.realtime.published.some(p => p.ready && p.sessionRef)).toBe(false)
   expect(complete).not.toHaveBeenCalled()
 } finally { await f.host.stop() }
})

it('does not delay metadata snapshot completion on background receipt repair', async () => {
  const outbox = historyOutbox()
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  outbox.reconcileSourceBindings.mockImplementation(async () => { await barrier; return false })
  const { host, controlPlane, controlCalls } = await fixture({ turnUploadForAccount: () => outbox as unknown as DshRemoteTurnUploadOutbox })
  try {
    await host.start()
    await vi.waitFor(() => expect(outbox.activate).toHaveBeenCalledOnce())
    controlPlane.syncSessions = async value => {
      const items = value.items as Array<{ session_ref: string }>
      return { accepted_session_refs: items.map(i => i.session_ref), rejected_session_refs: [], source_bindings: { 'session-01': 'a'.repeat(64) } }
    }
    const before = controlCalls.filter(x => x.name === 'complete').length
    await (host as unknown as { syncProjectionSnapshot(force: boolean): Promise<void> }).syncProjectionSnapshot(true)
    expect(outbox.reconcileSourceBindings).toHaveBeenCalled()
    expect(controlCalls.filter(x => x.name === 'complete').length).toBeGreaterThan(before)
  } finally { release(); await host.stop() }
})

it('clears a recovered discovery error without hiding a session-specific upload failure', async () => {
  vi.useFakeTimers()
  const outbox = historyOutbox()
  const known = vi.fn().mockRejectedValueOnce(new Error('stale account generation')).mockResolvedValue({ session_refs: [] })
  let callbacks: { onError(error: unknown, sessionRef?: string): void } | undefined
  const { host } = await fixture({
    turnUploadForAccount: (_account, _key, _max, value) => { callbacks = value; return outbox as unknown as DshRemoteTurnUploadOutbox },
    turnObjectCapabilities: async () => ({ available: true, storage_version: 'oss_turn_v1', coverage: 'live_completed_turns', backfill_mode: 'local_persistence_v1', content_encoding: 'gzip', max_object_bytes: 1024 }),
    knownHistorySessions: known,
    sessionPersistence: { listSnapshots: async () => [{ header: { id: 'session-01' }, revision: 'r1' }], readFrom: async () => { throw new Error('must not read unknown history') } },
  })
  try {
    await host.start()
    await vi.waitFor(() => expect(outbox.activate).toHaveBeenCalled())
    callbacks!.onError(new Error('previous upload failed'), 'session-01')
    await vi.advanceTimersByTimeAsync(5_001)
    expect(host.getStatus().historySyncWarning).toBe('stale account generation')
    await vi.advanceTimersByTimeAsync(30_001)
    expect(host.getStatus().historySyncWarning).toBeUndefined()
    callbacks!.onError(new Error('upload failed'), 'session-01')
    ;(host as unknown as { scheduleHistoryObjectBackfill(delay: number): void }).scheduleHistoryObjectBackfill(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(host.getStatus().historySyncWarning).toBe('upload failed')
  } finally { await host.stop() }
})

it('resumes missing history only after canonical publication and keeps its warning until finalization', async () => {
  const outbox = historyOutbox()
  let callbacks: { onError(error: unknown, sessionRef?: string): void; onFinalized(sessionRef: string): void } | undefined
  const { host, controlPlane } = await fixture({ turnUploadForAccount: (_a, _k, _m, value) => {
    callbacks = value; return outbox as unknown as DshRemoteTurnUploadOutbox
  } })
  const internal = host as unknown as {
    syncProjectionSnapshot(force: boolean): Promise<void>
    scheduleHistoryObjectBackfill(delay: number): void
    backgroundProjectionFlight?: Promise<void>
  }
  try {
    await host.start(); await vi.waitFor(() => expect(callbacks).toBeDefined())
    await internal.backgroundProjectionFlight
    outbox.resumePublishedSessions.mockClear()
    const schedule = vi.spyOn(internal, 'scheduleHistoryObjectBackfill').mockImplementation(() => {})
    callbacks!.onError(new DshRemoteError('REMOTE_NOT_FOUND', 'canonical missing'), 'session-01')
    const sync = vi.spyOn(controlPlane, 'syncSessions').mockRejectedValueOnce(new DshRemoteError('REMOTE_NOT_FOUND', 'still missing'))
    await expect(internal.syncProjectionSnapshot(true)).rejects.toMatchObject({ code: 'REMOTE_NOT_FOUND' })
    expect(outbox.resumePublishedSessions).not.toHaveBeenCalled()
    sync.mockResolvedValue({})
    outbox.resumePublishedSessions.mockReturnValueOnce(true)
    await internal.syncProjectionSnapshot(true)
    expect(outbox.resumePublishedSessions).toHaveBeenCalledWith(['session-01'])
    expect(schedule).toHaveBeenCalledWith(0)
    expect(host.getStatus().historySyncWarning).toBe('canonical missing')
    callbacks!.onFinalized('session-01')
    expect(host.getStatus().historySyncWarning).toBeUndefined()
  } finally { await host.stop() }
})

it('retires the previous owner warning only after a successful owned-session inventory', async () => {
  const outbox = historyOutbox()
  let callbacks: { onError(error: unknown, sessionRef?: string): void } | undefined
  const { host, sessionOwnership } = await fixture({ turnUploadForAccount: (_a, _k, _m, value) => {
    callbacks = value; return outbox as unknown as DshRemoteTurnUploadOutbox
  } })
  try {
    await host.start(); await vi.waitFor(() => expect(callbacks).toBeDefined())
    callbacks!.onError(new Error('previous attempt failed'), 'session-01')
    const internal = host as unknown as { syncProjectionSnapshot(force: boolean): Promise<void> }
    await internal.syncProjectionSnapshot(true)
    expect(host.getStatus().historySyncWarning).toBe('previous attempt failed')
    vi.spyOn(sessionOwnership, 'claimUnownedAndListOwned').mockResolvedValue(new Set())
    await internal.syncProjectionSnapshot(true)
    expect(host.getStatus().historySyncWarning).toBeUndefined()
  } finally { await host.stop() }
})


it('dispatches mobile typed reads with stale generation on the stable channel', async () => {
  const shared = await mkdtemp(join(tmpdir(), 'dsh-stable-host-'))
  const f = await fixture({ now: Date.now, sessionChannel: {
    epoch: () => 1, native: async () => undefined,
    ledgerForAccount: (_account, key) => new DshRemoteCommandLedger(shared, key),
  } })
  try {
    await f.host.start()
    expect(f.host.getStatus().capabilities).toContain('session.commands.channel')
    f.realtime.onEvent?.({ kind: 'session.command', runtimeRef: 'runtime-01', envelope: {
      protocol: 'dsh.remote', protocol_major: 1, kind: 'request', request_ref: 'mobile-stale-read', host_generation: 999,
      issued_at: Date.now(), execute_before: Date.now() + 30_000, operation: 'capabilities.get', body: {},
    } }, { senderRole: 'controller', runtimeRef: 'sessions_v1', targetHostLeaseGeneration: 0, acceptedAtMillis: Date.now() })
    await vi.waitFor(() => expect(f.realtime.published).toContainEqual(expect.objectContaining({
      kind: 'session.response', runtimeRef: 'runtime-01', envelope: expect.objectContaining({ request_ref: 'mobile-stale-read', status: 'completed' }),
    })))
    expect(f.realtime.calls.filter(value => value === 'connect')).toHaveLength(1)
  } finally { await f.host.stop() }
})

for (const dshRejected of [false, true]) {
  it(`preserves model rejection evidence on the stable session channel: ${dshRejected}`, async () => {
    const shared = await mkdtemp(join(tmpdir(), 'dsh-model-rejection-'))
    const f = await fixture({ now: Date.now, sessionChannel: {
      epoch: () => 1, native: async () => undefined,
      ledgerForAccount: (_account, key) => new DshRemoteCommandLedger(shared, key),
    } })
    vi.spyOn(f.adapter, 'capabilities').mockReturnValue([...f.adapter.capabilities(), 'session.model.select'])
    vi.spyOn(f.sessionOwnership, 'listOwned').mockResolvedValue(new Set(['session-01']))
    const select = vi.spyOn(f.adapter, 'selectSessionModel').mockRejectedValue(
      new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'selection failed', true, dshRejected ? { dshRejected: true } : {}),
    )
    try {
      await f.host.start()
      f.realtime.onEvent?.({ kind: 'session.command', runtimeRef: 'runtime-01', envelope: {
        protocol: 'dsh.remote', protocol_major: 1, kind: 'request', request_ref: 'model-rejection', host_generation: 999,
        issued_at: Date.now(), execute_before: Date.now() + 30_000, operation: 'session.model.select',
        body: { session_ref: 'session-01', model_provider: 'provider', model_id: 'model' },
      } }, { senderRole: 'controller', runtimeRef: 'sessions_v1', targetHostLeaseGeneration: 0, acceptedAtMillis: Date.now() })
      await vi.waitFor(() => expect(f.realtime.published).toContainEqual(expect.objectContaining({
        kind: 'session.response', envelope: expect.objectContaining({ request_ref: 'model-rejection', status: 'rejected' }),
      })))
      const reply = f.realtime.published.map(value => value.envelope as { request_ref?: string; error?: { code: string; dsh_rejected?: boolean; command_settled?: boolean } })
        .find(value => value?.request_ref === 'model-rejection')!
      expect(reply.error?.code).toBe('REMOTE_TRANSPORT_FAILED')
      expect(reply.error?.dsh_rejected).toBe(dshRejected ? true : undefined)
      expect(reply.error?.command_settled).toBe(dshRejected ? true : undefined)
      expect(select).toHaveBeenCalledTimes(1)
    } finally { await f.host.stop() }
  })
}

it('retries the command ledger before registering a partially initialized account', async () => {
  const getKey = vi.spyOn(DshRemoteRuntimeSecretBroker.prototype, 'ledgerKey')
    .mockRejectedValueOnce(new Error('simulated temporary Keychain read failure'))
  const { host, realtime, adapter } = await fixture()
  const prompt = vi.spyOn(adapter, 'prompt').mockResolvedValue({ accepted: true })
  const capabilities = adapter.capabilities()
  vi.spyOn(adapter, 'capabilities').mockReturnValue([...capabilities, 'session.prompt'])
  const internal = host as unknown as { ledger?: DshRemoteCommandLedger; syncSession(): Promise<void> }
  try {
    await host.start()
    expect(host.getStatus()).toMatchObject({ connected: false, unavailableReason: 'simulated temporary Keychain read failure' })
    expect(realtime.calls).not.toContain('register')
    await internal.syncSession()
    expect(realtime.calls).toContain('register')
    expect(host.getStatus().connected).toBe(true)
    expect(internal.ledger?.isOpen).toBe(true)
    const reply = await host.dispatchAuthorizedRequest({
      protocol: 'dsh.remote', protocol_major: 1, kind: 'request', request_ref: 'analysis-prompt',
      host_generation: 1, issued_at: 2_000, execute_before: 12_000,
      operation: 'session.prompt', body: { session_ref: 'session-01', mode: 'queue', content: { type: 'text', text: 'test' } },
    }, {
      serviceLeaseGeneration: 9, metadata: { senderRole: 'controller', runtimeRef: 'runtime-01', targetHostLeaseGeneration: 9, acceptedAtMillis: 2_000 },
    })
    expect(reply).toMatchObject({ status: 'completed', result: { accepted: true } })
    expect(prompt).toHaveBeenCalledOnce()
  } finally {
    getKey.mockRestore()
    await host.stop()
  }
})
