import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { connect as tcpConnect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { AccountResetRegistry } from '../src/account-reset-registry.js'
import { ArkmeService } from '../src/arkme-service.js'
import { registerDSHAgentInputRecordSync } from '../src/dsh-agent-input-sync.js'
import { createDefaultDshRemoteSocket } from '../src/dsh-remote/default-socket-factory.js'
import { ArkmeRemoteRealtimeTransport } from '../src/dsh-remote/realtime-transport.js'
import { DshRemoteRuntimeSecretBroker } from '../src/dsh-remote/runtime-secret-broker.js'
import type { ArkmeSecureValueStore, ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { ManagedTurnFunding, turnOperationId } from '../src/managed-ai/operation.js'
import { ManagedAiTransport, type ManagedModelCapability } from '../src/managed-ai/transport.js'
import { ArkoService } from '../src/services/arko-service.js'
import {
  CHAT_SESSION_CONVERSATION_LIST_ENTITY,
  ConversationListPreferenceService,
} from '../src/services/conversation-list-preference-service.js'
import { ConversationLocationService } from '../src/services/conversation-location-service.js'
import { NativeAnnotationsService } from '../src/services/native-annotations-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { RecordingService } from '../src/services/recording-service.js'
import { SearchService } from '../src/services/search-service.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig } from '../src/services/service.js'
import { WechatService } from '../src/services/wechat-service.js'
import { WorldService } from '../src/services/world-service.js'
import { proxyHttpRequest, proxyUpgradeRequest } from '../src/standalone-core.js'
import { ArkmeStateStore } from '../src/state-store.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function makeStateStore(): ArkmeStateStore {
  const dir = mkdtempSync(join(tmpdir(), 'w2-s1-host-'))
  tempDirs.push(dir)
  return new ArkmeStateStore(dir)
}

const baseConfig: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api',
  audioBaseUrl: 'https://audio.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test-id-1234567890',
  interwovenMomentsEnabled: true,
}

function makeSessionStore(initial: ArkmeSessionCredentials): {
  store: ArkmeSessionStore
  set: (next: ArkmeSessionCredentials | undefined) => void
} {
  let current: ArkmeSessionCredentials | undefined = initial
  return {
    store: {
      async read() { return current },
      async write(next) { current = next },
      async delete() { current = undefined },
    },
    set(next) { current = next },
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const wsFixture = vi.hoisted(() => ({ endpoint: '' }))
vi.mock('ws', async importOriginal => {
  const actual = await importOriginal<typeof import('ws')>()
  return {
    ...actual,
    default: class extends actual.default {
      constructor(url: string, options: WebSocket.ClientOptions) {
        super(wsFixture.endpoint || url, options)
      }
    },
  }
})

describe('W2-S1 AccountResetRegistry and Host account-reset gaps', () => {
  it('isolates handler errors and supports idempotent dispose', () => {
    const errors: string[] = []
    const registry = new AccountResetRegistry(name => { errors.push(name) })
    const calls: string[] = []
    const disposeFirst = registry.register('first', () => { calls.push('first') })
    registry.register('boom', () => { calls.push('boom'); throw new Error('cleaner failed') })
    registry.register('last', ids => { calls.push(`last:${ids.join(',')}`) })

    const failures = registry.resetAll([1, 2])
    expect(calls).toEqual(['first', 'boom', 'last:1,2'])
    expect(errors).toEqual(['boom'])
    expect(failures).toHaveLength(1)
    expect(failures[0]?.name).toBe('boom')

    disposeFirst()
    disposeFirst()
    calls.length = 0
    registry.resetAll([3])
    expect(calls).toEqual(['boom', 'last:3'])
    registry.clear()
    expect(registry.size).toBe(0)
  })

  it('clears WechatService uiGroupMembersCache and blocks stale in-flight lookup writeback', async () => {
    const sessions = makeSessionStore({ userId: 11, accessToken: 't1', refreshToken: 'r1' })
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore())
    const wechat = new WechatService(runtime)
    const convRef = await (wechat as unknown as {
      sealWechatConversationRef(userId: number, key: string): Promise<string>
    }).sealWechatConversationRef(11, 'group-1')

    const gate = deferred<Record<string, unknown>>()
    let callCount = 0
    runtime.authenticatedRelationPost = vi.fn(async () => {
      callCount += 1
      if (callCount === 1) return { members: [{ name: 'Alice', is_owner: true }], inactive_speakers: [] }
      if (callCount === 2) return await gate.promise
      return { members: [{ name: 'Bob', is_owner: false }], inactive_speakers: [] }
    }) as never

    await wechat.queryUi({ op: 'groupMembers', conversationRef: convRef, limit: 10 })
    const cache = (wechat as unknown as { uiGroupMembersCache: Map<string, unknown> }).uiGroupMembersCache
    expect(cache.size).toBe(1)

    wechat.clearAccountState()
    expect(cache.size).toBe(0)

    const staleRead = wechat.queryUi({ op: 'groupMembers', conversationRef: convRef, limit: 10 })
    await vi.waitFor(() => expect(callCount).toBe(2))
    wechat.clearAccountState()
    gate.resolve({ members: [{ name: 'StaleUser', is_owner: false }], inactive_speakers: [] })
    await staleRead
    expect(cache.size).toBe(0)

    const fresh = await wechat.queryUi({ op: 'groupMembers', conversationRef: convRef, limit: 10 })
    expect(fresh).toMatchObject({ members: [{ name: 'Bob' }] })
  })

  it('clears ConversationListPreferenceService revisionOwnerUserId and revisionHints', async () => {
    const sessions = makeSessionStore({ userId: 21, accessToken: 't21', refreshToken: 'r21' })
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore())
    runtime.authenticatedChatPost = vi.fn(async () => ({
      items: [{
        entity_kind: CHAT_SESSION_CONVERSATION_LIST_ENTITY,
        entity_uid: 'chat-1',
        visibility_state: 1,
        dismissed_through_seq: 0,
        dismissed_through_activity_at: 0,
        revision: 7,
        updated_at: 1000,
      }],
    })) as never
    const pref = new ConversationListPreferenceService(runtime)
    await pref.query([{ entityKind: CHAT_SESSION_CONVERSATION_LIST_ENTITY, entityUid: 'chat-1' }], { ownerUserId: 21 })

    const internal = pref as unknown as { revisionOwnerUserId?: number; revisionHints: Map<string, number> }
    expect(internal.revisionOwnerUserId).toBe(21)
    expect(internal.revisionHints.size).toBe(1)

    pref.clearAccountState()
    expect(internal.revisionOwnerUserId).toBeUndefined()
    expect(internal.revisionHints.size).toBe(0)
  })

  it('clears NativeAnnotationsService contexts/flights and rejects stale in-flight context writeback', async () => {
    const sessions = makeSessionStore({ userId: 31, accessToken: 't31', refreshToken: 'r31' })
    const stateStore = makeStateStore()
    const runtime = new ServiceRuntime(baseConfig, sessions.store, stateStore)
    const service = new NativeAnnotationsService(runtime)
    const gate = deferred<{ items: Record<string, unknown>[] }>()
    runtime.authenticatedDshRemotePost = vi.fn(async () => await gate.promise) as never

    const pending = service.execute({
      action: 'contexts',
      targets: [{ runtimeRef: 'rt_1', sessionRef: 'sess_1', eventSeq: 1, role: 'user' }],
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    service.clearAccountState()
    gate.resolve({
      items: [{
        projection: 'dsh-selection-v1',
        runtime_ref: 'rt_1',
        session_ref: 'sess_1',
        event_seq: 1,
        role: 'user',
        message_ref: `dsha_${'a'.repeat(64)}`,
        canonical_text: 'hello',
        source_digest: 'b'.repeat(64),
      }],
    })

    await expect(pending).rejects.toMatchObject({ code: 'native-annotation-account-changed' })
    const internal = service as unknown as { contexts: Map<string, unknown>; flights: Map<string, unknown> }
    expect(internal.contexts.size).toBe(0)
    expect(internal.flights.size).toBe(0)
  })

  it('clears ConversationLocationService cursors through SearchService.clearAccountState', async () => {
    const sessions = makeSessionStore({ userId: 41, accessToken: 't41', refreshToken: 'r41' })
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore())
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self' as const, ownerRef: 'self' })),
      sourceScopeKey: vi.fn(async () => 'self'),
      sourceItem: vi.fn(async () => ({ sourceRef: 's1', kind: 'send_to_self', displayName: 'Self' })),
    }
    const privacy = { lockedRecordUids: vi.fn(async () => new Set<string>()) }
    runtime.authenticatedPost = vi.fn(async () => ({
      items: [],
      has_more: true,
      next_cursor_send_at: 100,
      next_cursor_record_uid: 'rec-1',
    })) as never
    const locationService = new ConversationLocationService(
      runtime,
      source as never,
      privacy as never,
      async () => ({}),
    )
    const search = new SearchService(runtime, {} as never, {} as never, source as never, privacy as never)
    ;(search as unknown as { conversationLocations: ConversationLocationService }).conversationLocations = locationService

    const page = await locationService.page({ sourceRef: 's1' })
    expect(page.hasMore).toBe(true)
    expect(page.nextCursor).toBeTruthy()

    search.clearAccountState()
    await expect(locationService.page({ sourceRef: 's1', cursor: page.nextCursor! }))
      .rejects.toMatchObject({ code: 'conversation-location-cursor-invalid', httpStatus: 409 })
  })

  it('bounds synced keys and prevents stale retries after dsh-agent-input-sync account switch', async () => {
    vi.useFakeTimers()
    let listener: ((session: unknown, event: unknown) => void) | undefined
    let accountListener: (() => void) | undefined
    const ctx = {
      logger: { warn: vi.fn() },
      on(_name: string, next: (session: unknown, event: unknown) => void) {
        listener = next
        return () => { listener = undefined }
      },
      effect(register: () => () => void) { return register() },
    } as unknown as Context

    const firstDeferred = deferred<{ recordUid: string; status: number }>()
    const createDSHAgentInputText = vi.fn()
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockResolvedValue({ recordUid: 'ok', status: 1 })

    const handle = registerDSHAgentInputRecordSync(ctx, { createDSHAgentInputText }, {
      maxSyncedKeys: 2,
      maxAttempts: 2,
      retryDelayMillis: 50,
      onAccountChange(cb) {
        accountListener = cb
        return () => { accountListener = undefined }
      },
    })

    const emit = (seq: number) => listener?.({ id: 'sess' }, {
      type: 'user/message',
      seq,
      time: 1000 + seq,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: `msg-${seq}` }] },
    })

    emit(1)
    accountListener?.()
    firstDeferred.reject(new Error('old account transient'))
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(100)
    expect(createDSHAgentInputText).toHaveBeenCalledTimes(1)

    emit(2)
    await Promise.resolve()
    emit(3)
    await Promise.resolve()
    emit(4)
    await Promise.resolve()
    // Key 2 was evicted when maxSyncedKeys=2 stored keys 3 and 4.
    emit(2)
    await Promise.resolve()
    expect(createDSHAgentInputText).toHaveBeenCalledTimes(5)

    handle.clearAccountState()
    emit(4)
    await Promise.resolve()
    expect(createDSHAgentInputText).toHaveBeenCalledTimes(6)
  })

  it('aborts stale listMyWorldFeed after WorldService.dispose() epoch bump', async () => {
    const sessions = makeSessionStore({ userId: 51, accessToken: 't51', refreshToken: 'r51' })
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore())
    const world = new WorldService(runtime, { refreshProfile: async () => undefined as never }, {} as never, {} as never)
    const gate = deferred<Record<string, unknown>>()
    runtime.authenticatedWorldPost = vi.fn(async () => await gate.promise) as never

    const pending = world.listMyWorldFeed({ limit: 10, offset: 0 })
    await new Promise(resolve => setTimeout(resolve, 10))
    world.dispose()
    gate.resolve({ list: [], total: 0 })

    await expect(pending).rejects.toMatchObject({ code: 'world-account-changed', httpStatus: 409 })
  })

  it('bounds and clears RecordingService importRetryAttempts on completion and account switch', () => {
    const sessions = makeSessionStore({ userId: 61, accessToken: 't61', refreshToken: 'r61' })
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore())
    const service = new RecordingService(runtime, {
      recordingImportGateway: {} as never,
      recordingImportOwnerGateway: {} as never,
      recordingImportSource: {} as never,
      forwardGateway: {} as never,
    })
    const internal = service as unknown as {
      importRetryAttempts: Map<string, number>
      scheduleRecordingImportRetry(job: { jobId: string; userId: number; revision: number; phase: string; retryable?: boolean }): void
    }
    for (let i = 0; i < 520; i += 1) {
      internal.scheduleRecordingImportRetry({ jobId: `job-${i}`, userId: 61, revision: 1, phase: 'failed', retryable: true })
    }
    expect(internal.importRetryAttempts.size).toBe(512)
    expect(internal.importRetryAttempts.has('job-0')).toBe(false)
    expect(internal.importRetryAttempts.has('job-519')).toBe(true)

    internal.scheduleRecordingImportRetry({ jobId: 'job-519', userId: 61, revision: 2, phase: 'accepted' })
    expect(internal.importRetryAttempts.has('job-519')).toBe(false)

    service.clearAccountState()
    expect(internal.importRetryAttempts.size).toBe(0)
    service.dispose()
  })

  it('evicts DshRemoteRuntimeSecretBroker inFlight entries once settled', async () => {
    const values = new Map<string, string>()
    const store: ArkmeSecureValueStore = {
      read: vi.fn(async key => values.get(key)),
      write: vi.fn(async (key, value) => { values.set(key, value) }),
      delete: vi.fn(async key => { values.delete(key) }),
    }
    const broker = new DshRemoteRuntimeSecretBroker(store)
    const [k1, k2] = await Promise.all([broker.ledgerKey('42'), broker.ledgerKey('42')])
    expect(k1).toEqual(k2)
    const inFlight = (broker as unknown as { inFlight: Map<string, Promise<unknown>> }).inFlight
    expect(inFlight.size).toBe(0)
    expect(store.read).toHaveBeenCalledTimes(1)

    const k3 = await broker.ledgerKey('42')
    expect(k3).toEqual(k1)
    expect(inFlight.size).toBe(0)
    expect(store.read).toHaveBeenCalledTimes(2)
  })

  it('triggers AccountResetRegistry once on direct switch, refresh invalidation, and logout, never on access-token renewal', async () => {
    const sessions = makeSessionStore({ userId: 101, accessToken: 'a-1', refreshToken: 'r-101' })
    const service = new ArkmeService(baseConfig, sessions.store, makeStateStore())
    const resetCalls: number[][] = []
    const registry = (service as unknown as { accountResetRegistry: AccountResetRegistry }).accountResetRegistry
    registry.register('spy', ids => { resetCalls.push([...ids]) })
    try {
      await service.accountScope.start()
      expect(await service.accountScope.scopedSession()).toMatchObject({ userId: 101 })
      expect(resetCalls).toEqual([])

      // Normal same-account access token renewal must NOT reset account state.
      await service.accountScope.updateAccessToken({ userId: 101, accessToken: 'a-1', refreshToken: 'r-101' }, 'a-2')
      expect(resetCalls).toEqual([])

      // Direct login replacement A -> B triggers exactly one reset for A.
      await service.accountScope.write({ userId: 202, accessToken: 'b-1', refreshToken: 'r-202' })
      expect(resetCalls).toEqual([[101]])

      // Refresh-token invalidation (deleteIfCurrent -> guest) triggers exactly one reset for B.
      await service.accountScope.deleteIfCurrent({ userId: 202, accessToken: 'b-1', refreshToken: 'r-202' })
      expect(resetCalls).toEqual([[101], [202]])

      // Explicit logout after logging in C triggers exactly one reset (deduped against scope listener).
      await service.accountScope.write({ userId: 303, accessToken: 'c-1', refreshToken: 'r-303' })
      const auth = (service as unknown as { auth: { logout(): Promise<unknown> } }).auth
      await auth.logout()
      expect(resetCalls).toEqual([[101], [202], [303]])
    } finally {
      service.dispose()
    }
  })
})

describe('W2-S1 SSE/WS 401 refresh and Arko SSE line cap', () => {
  const capability: ManagedModelCapability = {
    contractVersion: 'text-chat-v1',
    inputModalities: ['text'],
    outputModalities: ['text'],
  }

  it('refreshes ManagedAiTransport bearer once on 401 and prevents retry loops', async () => {
    const authHeaders: string[] = []
    let cancelledFirstBody = false
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get('authorization') ?? '')
      if (authHeaders.length === 1) {
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode('{"error":{"message":"expired"}}')) },
          cancel() { cancelledFirstBody = true },
        }), { status: 401, headers: { 'Content-Type': 'application/json' } })
      }
      const payload = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
      return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    const refreshBearer = vi.fn(async () => 'fresh-token')
    const transport = new ManagedAiTransport({
      baseUrl: 'https://ai.test/api/v1/managed-ai',
      resolveAttachmentReader: () => undefined,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveBearer: async () => 'stale-token',
      resolveBearerSession: async () => ({ bearer: 'stale-token', sessionKey: 'test:1:refA' }),
      refreshBearer,
      resolveAnonymousUserId: () => 'anon-1' as never,
    })

    const chunks = []
    for await (const chunk of transport.stream({
      provider: 'arkme-managed',
      model: 'deepseek-v4-flash',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    }, capability)) {
      chunks.push(chunk)
    }
    expect(authHeaders).toEqual(['Bearer stale-token', 'Bearer fresh-token'])
    expect(refreshBearer).toHaveBeenCalledTimes(1)
    expect(refreshBearer).toHaveBeenCalledWith(expect.objectContaining({
      staleBearer: 'stale-token',
      sessionKey: 'test:1:refA',
    }))
    expect(chunks.some(c => c.type === 'text-delta' && c.text === 'ok')).toBe(true)
    expect(cancelledFirstBody).toBe(true)

    // Same token returned => must fail with original AUTH without retrying.
    const loopFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 401 }))
    const noLoopTransport = new ManagedAiTransport({
      baseUrl: 'https://ai.test/api/v1/managed-ai',
      resolveAttachmentReader: () => undefined,
      fetchImpl: loopFetch as unknown as typeof fetch,
      resolveBearer: async () => 'same-token',
      refreshBearer: async () => 'same-token',
      resolveAnonymousUserId: () => 'anon-1' as never,
    })
    await expect((async () => {
      for await (const _ of noLoopTransport.stream({
        provider: 'arkme-managed',
        model: 'deepseek-v4-flash',
        messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
      }, capability)) { /* noop */ }
    })()).rejects.toMatchObject({ code: 'AUTH', failure: expect.objectContaining({ status: 401 }) })
    expect(loopFetch).toHaveBeenCalledTimes(1)

    // Distinct token returned, but second request also 401 => must stop after single retry.
    const twiceFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 401 }))
    const twiceRefresh = vi.fn(async () => 'different-token')
    const singleRetryTransport = new ManagedAiTransport({
      baseUrl: 'https://ai.test/api/v1/managed-ai',
      resolveAttachmentReader: () => undefined,
      fetchImpl: twiceFetch as unknown as typeof fetch,
      resolveBearer: async () => 'initial-token',
      refreshBearer: twiceRefresh,
      resolveAnonymousUserId: () => 'anon-1' as never,
    })
    await expect((async () => {
      for await (const _ of singleRetryTransport.stream({
        provider: 'arkme-managed',
        model: 'deepseek-v4-flash',
        messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
      }, capability)) { /* noop */ }
    })()).rejects.toMatchObject({ code: 'AUTH', failure: expect.objectContaining({ status: 401 }) })
    expect(twiceFetch).toHaveBeenCalledTimes(2)
    expect(twiceRefresh).toHaveBeenCalledTimes(1)
  })

  it('never replays account A request under account B after mid-flight switch, and updates ManagedTurnFunding bearer on same-session renewal', async () => {
    const sessions = makeSessionStore({ userId: 1, accessToken: 'tok-a-stale', refreshToken: 'ref-a' })
    const service = new ArkmeService(baseConfig, sessions.store, makeStateStore(), async () =>
      new Response(JSON.stringify({ access_token: 'tok-a-fresh' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    try {
      const initialA = await service.resolveManagedAccessSessionCredential()
      // 1. Switch to account B before 401 returns => refresh MUST return undefined and never replay.
      const switchGate = deferred<Response>()
      const crossAccountFetch = vi.fn(async () => await switchGate.promise)
      const crossTransport = new ManagedAiTransport({
        baseUrl: 'https://ai.test/api/v1/managed-ai',
        resolveAttachmentReader: () => undefined,
        fetchImpl: crossAccountFetch as unknown as typeof fetch,
        resolveBearer: async () => initialA.credential.reveal(),
        resolveBearerSession: async () => ({ bearer: initialA.credential.reveal(), sessionKey: initialA.sessionKey }),
        refreshBearer: async ({ staleBearer, sessionKey, signal }) =>
          (await service.refreshManagedAccessSessionCredential(sessionKey!, staleBearer, signal))?.reveal(),
        resolveAnonymousUserId: () => 'anon-1' as never,
      })
      const pendingCross = (async () => {
        for await (const _ of crossTransport.stream({
          provider: 'arkme-managed',
          model: 'deepseek-v4-flash',
          messages: [createUserMessage({ content: [{ type: 'text', text: 'secret from A' }], source: { kind: 'user' } })],
        }, capability)) { /* noop */ }
      })()
      await vi.waitFor(() => expect(crossAccountFetch).toHaveBeenCalledTimes(1))
      sessions.set({ userId: 2, accessToken: 'tok-b', refreshToken: 'ref-b' })
      switchGate.resolve(new Response(JSON.stringify({ error: { message: 'expired' } }), { status: 401 }))
      await expect(pendingCross).rejects.toMatchObject({ code: 'AUTH', failure: expect.objectContaining({ status: 401 }) })
      expect(crossAccountFetch).toHaveBeenCalledTimes(1)

      // 2. Same login session A concurrently rotated => reuses rotated token and updates turn/end bearer.
      sessions.set({ userId: 1, accessToken: 'tok-a-concurrent', refreshToken: 'ref-a' })
      const startEvent = { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } } as SessionEvent<'turn/start'>
      const fakeSession = { id: 'sess-turn-1' } as unknown as Session
      const expectedUid = turnOperationId(fakeSession, startEvent)
      const closeCalls: Array<{ uid: string; bearer: string }> = []
      const funding = new ManagedTurnFunding(
        () => fakeSession,
        async (uid, bearer) => { closeCalls.push({ uid, bearer }) },
        () => {},
      )
      const fundingCredentials = (funding as unknown as { credentials: Map<string, Set<string>> }).credentials
      const sameTurnFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization')
        if (auth === 'Bearer tok-a-stale') {
          return new Response(JSON.stringify({ error: { message: 'expired' } }), { status: 401 })
        }
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })
      })
      const sameTurnTransport = new ManagedAiTransport({
        baseUrl: 'https://ai.test/api/v1/managed-ai',
        resolveAttachmentReader: () => undefined,
        fetchImpl: sameTurnFetch as unknown as typeof fetch,
        resolveBearer: async () => initialA.credential.reveal(),
        resolveBearerSession: async () => ({ bearer: initialA.credential.reveal(), sessionKey: initialA.sessionKey }),
        prepareOperation: (_req, bearer) => {
          fundingCredentials.set(expectedUid, new Set([bearer]))
          return expectedUid
        },
        updateOperationBearer: (uid, stale, next) => funding.updateOperationBearer(uid, stale, next),
        refreshBearer: async ({ staleBearer, sessionKey, signal }) =>
          (await service.refreshManagedAccessSessionCredential(sessionKey!, staleBearer, signal))?.reveal(),
        resolveAnonymousUserId: () => 'anon-1' as never,
      })
      for await (const _ of sameTurnTransport.stream({
        provider: 'arkme-managed',
        model: 'deepseek-v4-flash',
        sessionId: 'sess-turn-1' as never,
        messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
      }, capability)) { /* noop */ }
      expect(sameTurnFetch).toHaveBeenCalledTimes(2)
      expect([...(fundingCredentials.get(expectedUid) ?? [])]).toEqual(['tok-a-concurrent'])
      expect(closeCalls).toEqual([])
    } finally {
      service.dispose()
    }
  })

  it('rejects oversized Arko SSE lines and cancels the underlying stream', async () => {
    const sessions = makeSessionStore({ userId: 71, accessToken: 'tok', refreshToken: 'ref' })
    let cancelled = false
    const oversizedChunk = 'x'.repeat((4 << 20) + 1024)
    const runtime = new ServiceRuntime(baseConfig, sessions.store, makeStateStore(), async () => {
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${oversizedChunk}`))
        },
        cancel() {
          cancelled = true
        },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    const arko = new ArkoService(runtime, new ProfileService(runtime))
    await expect((arko as unknown as {
      readIntelligentSseEvents(path: string, query: Record<string, string | number>, bearer: string, waitMs: number): Promise<unknown>
    }).readIntelligentSseEvents('/stream', {}, 'tok', 5_000))
      .rejects.toMatchObject({ code: 'arko-stream-too-large', httpStatus: 502 })
    expect(cancelled).toBe(true)
  })

  it('refreshes WS handshake once on HTTP 401 and stops on repeated 401', async () => {
    const seenAuth: string[] = []
    const wss = new WebSocketServer({ noServer: true })
    const server = createServer()
    server.on('upgrade', (req, socket, head) => {
      const auth = String(req.headers.authorization ?? '')
      seenAuth.push(auth)
      if (auth === 'Bearer stale-ws') {
        socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 7\r\n\r\nexpired')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, ws => {
        ws.on('message', () => {
          ws.send(JSON.stringify({ type: 'connection.ready', connection_generation: 3 }))
        })
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as AddressInfo).port
    wsFixture.endpoint = `ws://127.0.0.1:${port}`

    let token = 'stale-ws'
    const refreshAccessToken = vi.fn(async () => {
      if (token === 'stale-ws') {
        token = 'fresh-ws'
        return true
      }
      return false
    })
    const transport = new ArkmeRemoteRealtimeTransport(
      ({ signal }) => createDefaultDshRemoteSocket({
        realtimeBaseUrl: 'https://example.invalid/',
        accessToken: token,
        signal,
      }),
      5_000,
      { refreshAccessToken },
    )
    try {
      await transport.connect({ profileRef: 'p1', clientRef: 'c1', signal: new AbortController().signal })
      expect(seenAuth).toEqual(['Bearer stale-ws', 'Bearer fresh-ws'])
      expect(refreshAccessToken).toHaveBeenCalledTimes(1)
      await transport.disconnect()

      // Repeated 401 must fail with REMOTE_LOGIN_REQUIRED without looping.
      seenAuth.length = 0
      const stuckRefresh = vi.fn(async () => true)
      const failingTransport = new ArkmeRemoteRealtimeTransport(
        ({ signal }) => createDefaultDshRemoteSocket({
          realtimeBaseUrl: 'https://example.invalid/',
          accessToken: 'stale-ws',
          signal,
        }),
        5_000,
        { refreshAccessToken: stuckRefresh },
      )
      await expect(failingTransport.connect({ profileRef: 'p1', clientRef: 'c1', signal: new AbortController().signal }))
        .rejects.toMatchObject({ code: 'REMOTE_LOGIN_REQUIRED', retryable: false })
      expect(stuckRefresh).toHaveBeenCalledTimes(1)
      expect(seenAuth).toEqual(['Bearer stale-ws', 'Bearer stale-ws'])

      // Transient refresh error (503) MUST remain retryable so Host backoff reconnect recovers.
      let attempt = 0
      let transientToken = 'stale-ws'
      const transientTransport = new ArkmeRemoteRealtimeTransport(
        ({ signal }) => createDefaultDshRemoteSocket({
          realtimeBaseUrl: 'https://example.invalid/',
          accessToken: transientToken,
          signal,
        }),
        5_000,
        {
          refreshAccessToken: async () => {
            attempt += 1
            if (attempt === 1) throw new ArkmePluginError('arkme-http-error', 'service unavailable', true, 503)
            transientToken = 'fresh-ws'
            return true
          },
        },
      )
      await expect(transientTransport.connect({ profileRef: 'p1', clientRef: 'c1', signal: new AbortController().signal }))
        .rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_FAILED', retryable: true })
      await transientTransport.connect({ profileRef: 'p1', clientRef: 'c1', signal: new AbortController().signal })
      await transientTransport.disconnect()

      // Definitive refresh failure (login-expired) stays non-retryable REMOTE_LOGIN_REQUIRED.
      const expiredTransport = new ArkmeRemoteRealtimeTransport(
        ({ signal }) => createDefaultDshRemoteSocket({
          realtimeBaseUrl: 'https://example.invalid/',
          accessToken: 'stale-ws',
          signal,
        }),
        5_000,
        {
          refreshAccessToken: async () => {
            throw new ArkmePluginError('login-expired', 'Arkme 登录已失效', false, 401)
          },
        },
      )
      await expect(expiredTransport.connect({ profileRef: 'p1', clientRef: 'c1', signal: new AbortController().signal }))
        .rejects.toMatchObject({ code: 'REMOTE_LOGIN_REQUIRED', retryable: false })
    } finally {
      wsFixture.endpoint = ''
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('W2-S1 standalone-core proxy timeouts and teardown', () => {
  it('leaves default DSH RPC forwarding free of a 30s header cutoff while keeping explicit timeouts and client abort intact', async () => {
    const upstreamSockets = new Set<Socket>()
    const cancelledOnClientDrop = deferred<void>()
    const upstreamServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.url === '/hang') {
        req.socket.on('close', () => { /* observed */ })
        return
      }
      if (req.url === '/cancel-me') {
        req.on('close', () => cancelledOnClientDrop.resolve())
        return
      }
      if (req.url === '/sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        res.write(': open\n\n')
        const timer = setTimeout(() => {
          res.write('data: alive\n\n')
          res.end()
        }, 120)
        res.on('close', () => clearTimeout(timer))
        return
      }
      if (req.url === '/long-rpc') {
        const timer = setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, op: req.headers['x-op'] }))
        }, 100)
        res.on('close', () => clearTimeout(timer))
      }
    })
    upstreamServer.on('connection', sock => {
      upstreamSockets.add(sock)
      sock.on('close', () => upstreamSockets.delete(sock))
    })
    upstreamServer.listen(0, '127.0.0.1')
    await once(upstreamServer, 'listening')
    const upstreamPort = (upstreamServer.address() as AddressInfo).port

    const proxyServer = createServer((req, res) => {
      const explicitTimeout = req.url === '/hang' ? 50 : undefined
      proxyHttpRequest(req, res, { origin: `http://127.0.0.1:${upstreamPort}` }, undefined, undefined, undefined, undefined, explicitTimeout)
    })
    proxyServer.listen(0, '127.0.0.1')
    await once(proxyServer, 'listening')
    const proxyPort = (proxyServer.address() as AddressInfo).port

    try {
      const hangRes = await fetch(`http://127.0.0.1:${proxyPort}/hang`)
      expect(hangRes.status).toBe(504)
      expect(await hangRes.json()).toMatchObject({ ok: false, error: { code: 'dsh-engine-timeout' } })

      // Long-running RPCs (import-manifest.run, extensions.publish.resume) complete without 30s header cutoff.
      const importRes = await fetch(`http://127.0.0.1:${proxyPort}/long-rpc`, { headers: { 'x-op': 'records.import-manifest.run' } })
      expect(importRes.status).toBe(200)
      expect(await importRes.json()).toEqual({ ok: true, op: 'records.import-manifest.run' })

      const publishRes = await fetch(`http://127.0.0.1:${proxyPort}/long-rpc`, { headers: { 'x-op': 'extensions.publish.resume' } })
      expect(publishRes.status).toBe(200)
      expect(await publishRes.json()).toEqual({ ok: true, op: 'extensions.publish.resume' })

      const sseRes = await fetch(`http://127.0.0.1:${proxyPort}/sse`)
      expect(sseRes.status).toBe(200)
      expect(await sseRes.text()).toContain('data: alive')

      // Client disconnect still cancels upstream immediately.
      const abortController = new AbortController()
      const cancelPromise = fetch(`http://127.0.0.1:${proxyPort}/cancel-me`, { signal: abortController.signal }).catch(() => undefined)
      await new Promise(resolve => setTimeout(resolve, 25))
      abortController.abort()
      await cancelPromise
      await cancelledOnClientDrop.promise
    } finally {
      for (const s of upstreamSockets) s.destroy()
      proxyServer.closeAllConnections?.()
      upstreamServer.closeAllConnections?.()
      await new Promise<void>(resolve => proxyServer.close(() => resolve()))
      await new Promise<void>(resolve => upstreamServer.close(() => resolve()))
    }
  })

  async function withUpgradeServers(
    onUpgrade: (req: IncomingMessage, socket: Duplex) => void,
    run: (proxyPort: number) => Promise<void>,
  ) {
    const upstreamSockets = new Set<Duplex>()
    const upstreamServer = createServer()
    upstreamServer.on('upgrade', (req, socket) => {
      upstreamSockets.add(socket)
      socket.on('close', () => upstreamSockets.delete(socket))
      socket.on('end', () => { if (!socket.destroyed) socket.destroy() })
      onUpgrade(req, socket)
    })
    upstreamServer.listen(0, '127.0.0.1')
    await once(upstreamServer, 'listening')
    const upstreamPort = (upstreamServer.address() as AddressInfo).port

    const proxyServer = createServer()
    proxyServer.on('upgrade', (req, socket, head) => {
      proxyUpgradeRequest(req, socket, head, { origin: `http://127.0.0.1:${upstreamPort}` }, 80)
    })
    proxyServer.listen(0, '127.0.0.1')
    await once(proxyServer, 'listening')
    const proxyPort = (proxyServer.address() as AddressInfo).port
    try {
      await run(proxyPort)
    } finally {
      for (const s of upstreamSockets) s.destroy()
      proxyServer.closeAllConnections?.()
      upstreamServer.closeAllConnections?.()
      await new Promise<void>(resolve => proxyServer.close(() => resolve()))
      await new Promise<void>(resolve => upstreamServer.close(() => resolve()))
    }
  }

  function sendRawUpgrade(proxyPort: number, path: string) {
    const sock = tcpConnect(proxyPort, '127.0.0.1')
    sock.on('error', () => undefined)
    sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${proxyPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`)
    return sock
  }

  it('returns 504 on upgrade handshake timeout and destroys upstream socket', async () => {
    const upstreamClosed = deferred<void>()
    await withUpgradeServers((_req, socket) => {
      socket.on('close', () => upstreamClosed.resolve())
    }, async proxyPort => {
      const client = sendRawUpgrade(proxyPort, '/hang')
      try {
        const [buf] = await once(client, 'data')
        expect(String(buf)).toContain('504 Gateway Timeout')
        await upstreamClosed.promise
      } finally {
        client.destroy()
      }
    })
  }, 2_000)

  it('relays non-101 upgrade response and destroys upstream response', async () => {
    const upstreamClosed = deferred<void>()
    await withUpgradeServers((_req, socket) => {
      socket.on('close', () => upstreamClosed.resolve())
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden')
    }, async proxyPort => {
      const client = sendRawUpgrade(proxyPort, '/reject')
      try {
        const [buf] = await once(client, 'data')
        expect(String(buf)).toContain('403')
        await upstreamClosed.promise
      } finally {
        client.destroy()
      }
    })
  }, 2_000)

  it('destroys upstream socket when client disconnects before upgrade completes', async () => {
    const upstreamOpened = deferred<void>()
    const upstreamClosed = deferred<void>()
    await withUpgradeServers((_req, socket) => {
      upstreamOpened.resolve()
      socket.on('close', () => upstreamClosed.resolve())
    }, async proxyPort => {
      const client = sendRawUpgrade(proxyPort, '/preclose')
      await upstreamOpened.promise
      client.destroy()
      await upstreamClosed.promise
    })
  }, 2_000)

  it('bidirectionally destroys peer socket after upgrade tunnel closes', async () => {
    const upstreamClosed = deferred<void>()
    let upstreamSocket: Duplex | undefined
    await withUpgradeServers((_req, socket) => {
      upstreamSocket = socket
      socket.on('close', () => upstreamClosed.resolve())
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    }, async proxyPort => {
      const client = sendRawUpgrade(proxyPort, '/tunnel')
      try {
        const [buf] = await once(client, 'data')
        expect(String(buf)).toContain('101 Switching Protocols')
        client.destroy()
        await upstreamClosed.promise
        expect(upstreamSocket?.destroyed).toBe(true)
      } finally {
        client.destroy()
      }
    })
  }, 2_000)

  it('absorbs async downstream socket errors during timeout and non-101 writes without uncaughtException', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => { uncaught.push(error) }
    process.on('uncaughtException', onUncaught)
    try {
      for (const mode of ['timeout', 'non101'] as const) {
        const upstreamClosed = deferred<void>()
        const upstreamServer = createServer()
        upstreamServer.on('upgrade', (_req, socket) => {
          socket.on('close', () => upstreamClosed.resolve())
          socket.on('end', () => { if (!socket.destroyed) socket.destroy() })
          if (mode === 'non101') {
            socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden')
          }
        })
        upstreamServer.listen(0, '127.0.0.1')
        await once(upstreamServer, 'listening')
        const upstreamPort = (upstreamServer.address() as AddressInfo).port

        const fakeClientSocket = new Duplex({
          read() {},
          write(_chunk, _enc, cb) {
            queueMicrotask(() => { fakeClientSocket.emit('error', new Error('EPIPE')) })
            cb()
          },
        })
        proxyUpgradeRequest(
          { url: `/${mode}`, method: 'GET', headers: { upgrade: 'websocket', connection: 'Upgrade' } } as IncomingMessage,
          fakeClientSocket,
          Buffer.alloc(0),
          { origin: `http://127.0.0.1:${upstreamPort}` },
          mode === 'timeout' ? 40 : 5_000,
        )
        await upstreamClosed.promise
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(fakeClientSocket.destroyed).toBe(true)
        await new Promise<void>(resolve => upstreamServer.close(() => resolve()))
      }
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  }, 3_000)
})
