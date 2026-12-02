import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync, copyFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACTIVITY_LEDGER_ACTION_CHUNKS_PATH,
  ACTIVITY_LEDGER_ACTION_FLUSH_THRESHOLD,
  ACTIVITY_LEDGER_BATCH_PATH,
  ACTIVITY_LEDGER_DEDUPE_WINDOW_MS,
  ACTIVITY_LEDGER_FLUSH_INTERVAL_MS,
  ACTIVITY_LEDGER_FLUSH_THRESHOLD,
  ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES,
  ACTIVITY_LEDGER_MAX_ACTION_REQUEST_BYTES,
  ACTIVITY_LEDGER_MAX_BATCH_SIZE,
  ACTIVITY_LEDGER_MAX_QUEUE_SIZE,
  ACTIVITY_LEDGER_MAX_QUEUE_BYTES,
  ACTIVITY_LEDGER_POLICY_PATH,
  ActivityLedgerClient,
  computeActionChunkContentHash,
  goCompatibleJsonByteLength,
  sanitizePlainText,
  type ActivityActionChunk,
  type ActivityLedgerEvent,
  type ActivityLedgerPolicy,
  type ActivityLedgerRuntime,
} from '../../src/services/activity-ledger-client.js'
import { ArkmePluginError } from '../../src/services/service-error.js'
import type { ArkmeSessionCredentials } from '../../src/keychain-store.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { dispatchArkmeHostOperation } from '../../src/host-api.js'

interface SentBatch {
  path: string
  events: ActivityLedgerEvent[]
  userId: number
  accessToken: string
  write: boolean
}

function makeSession(userId: number, accessToken = `tok-${userId}`): ArkmeSessionCredentials {
  return {
    userId,
    accessToken,
    refreshToken: `ref-${userId}`,
  }
}

function createFakeRuntime(options: {
  initialSession?: ArkmeSessionCredentials | undefined
  postImpl?: (path: string, body: Record<string, unknown>, session: ArkmeSessionCredentials) => Promise<Record<string, unknown>>
  getImpl?: (path: string, session: ArkmeSessionCredentials) => Promise<Record<string, unknown>>
} = {}) {
  let currentSession: ArkmeSessionCredentials | undefined = 'initialSession' in options
    ? options.initialSession
    : makeSession(1001)
  const sent: SentBatch[] = []
  const sentChunks: Array<{ path: string; chunks: ActivityActionChunk[]; userId: number; write: boolean }> = []
  const policyGets: Array<{ path: string; userId: number }> = []
  const scopeListeners = new Set<() => void>()

  const getFn = vi.fn(async <T>(
    reqPath: string,
    session?: ArkmeSessionCredentials,
  ): Promise<T> => {
    const active = session ?? currentSession
    if (!active) {
      throw new ArkmePluginError('login-required', '请先登录', false, 401)
    }
    policyGets.push({ path: reqPath, userId: active.userId })
    if (options.getImpl) {
      return await options.getImpl(reqPath, active) as T
    }
    return {
      policy_epoch: 0,
      paused: false,
      disabled_domains: [],
      disabled_targets: [],
      delete_fences_count: 0,
      updated_at: 1_700_000_000_000,
    } as T
  })

  const postFn = vi.fn(async <T>(
    reqPath: string,
    body: Record<string, unknown>,
    session?: ArkmeSessionCredentials,
    _signal?: AbortSignal,
    write = false,
  ): Promise<T> => {
    const active = session ?? currentSession
    if (!active) {
      throw new ArkmePluginError('login-required', '请先登录', false, 401)
    }
    if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
      const chunks = (body.chunks as ActivityActionChunk[]) ?? []
      if (options.postImpl) {
        const res = await options.postImpl(reqPath, body, active)
        sentChunks.push({ path: reqPath, chunks, userId: active.userId, write })
        return res as T
      }
      sentChunks.push({ path: reqPath, chunks, userId: active.userId, write })
      const acceptedActions = chunks.reduce((sum, c) => sum + c.actions.length, 0)
      return {
        accepted_chunks: chunks.length,
        deduplicated_chunks: 0,
        rejected_chunks: 0,
        accepted_actions: acceptedActions,
        daily_actions_used: acceptedActions,
        daily_actions_limit: 20_000,
        policy_epoch: 0,
      } as T
    }
    const events = (body.events as ActivityLedgerEvent[]) ?? []
    if (options.postImpl) {
      const res = await options.postImpl(reqPath, body, active)
      sent.push({ path: reqPath, events, userId: active.userId, accessToken: active.accessToken, write })
      return res as T
    }
    sent.push({ path: reqPath, events, userId: active.userId, accessToken: active.accessToken, write })
    return {
      accepted: events.length,
      deduplicated: 0,
      rejected: 0,
      daily_used: events.length,
      daily_limit: 2000,
    } as T
  })

  const runtime: ActivityLedgerRuntime = {
    accountScopedSession: vi.fn(async () => currentSession),
    requireSession: vi.fn(async () => {
      if (!currentSession) {
        throw new ArkmePluginError('login-required', '请先登录', false, 401)
      }
      return currentSession
    }),
    authenticatedMemoryCoreGet: getFn,
    authenticatedMemoryCorePost: postFn,
    subscribeAccountScope: (listener: () => void) => {
      scopeListeners.add(listener)
      // Mirrors ArkmeAccountSessionOwner.subscribe synchronous initial notification.
      listener()
      return () => { scopeListeners.delete(listener) }
    },
  }

  return {
    runtime,
    sent,
    sentChunks,
    policyGets,
    postFn,
    getFn,
    setSession(next: ArkmeSessionCredentials | undefined, notify = true) {
      currentSession = next
      if (notify) {
        for (const listener of scopeListeners) listener()
      }
    },
    listenerCount: () => scopeListeners.size,
  }
}

const activeClients: ActivityLedgerClient[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []
const tempDirs: string[] = []

function trackClient(client: ActivityLedgerClient): ActivityLedgerClient {
  activeClients.push(client)
  return client
}

afterEach(async () => {
  while (activeClients.length > 0) {
    activeClients.pop()!.dispose()
  }
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ActivityLedgerClient', () => {
  it('restores offline events on cold start and flushes without another user action', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-durable-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'private', 'test.json')
    const offline = createFakeRuntime({ postImpl: async () => { throw new Error('offline') } })
    const first = trackClient(new ActivityLedgerClient(offline.runtime, { stateFilePath }))
    first.recordMiniAppOpen({ extensionId: 'mp-offline', sessionId: 'visit-offline', userId: 1001 })
    await first.persistPending()
    first.dispose()
    await first.persistPending()
    const snapshot = readFileSync(stateFilePath, 'utf8')
    expect(JSON.parse(snapshot).items).toHaveLength(1)
    expect(snapshot).not.toContain('tok-')
    expect(snapshot).not.toContain('ref-')
    if (process.platform !== 'win32') expect(statSync(stateFilePath).mode & 0o777).toBe(0o600)

    const online = createFakeRuntime()
    const restored = trackClient(new ActivityLedgerClient(online.runtime, { stateFilePath }))
    await vi.waitFor(() => expect(online.sent).toHaveLength(1))
    await restored.persistPending()
    expect(online.sent[0]!.events[0]).toMatchObject({ target_id: 'mp-offline', session_id: 'visit-offline' })
    expect(JSON.parse(readFileSync(stateFilePath, 'utf8')).items).toEqual([])
  })

  it('keeps a request in durable storage until acknowledged and replays the same event identity', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-inflight-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'test.json')
    let complete!: (data: Record<string, unknown>) => void
    const slow = createFakeRuntime({ postImpl: async () => await new Promise(resolve => { complete = resolve }) })
    const first = trackClient(new ActivityLedgerClient(slow.runtime, { stateFilePath }))
    first.recordMiniAppOpen({ extensionId: 'mp-inflight', sessionId: 'visit-inflight', userId: 1001 })
    const flushing = first.flush()
    await vi.waitFor(() => expect(slow.postFn).toHaveBeenCalledTimes(1))
    const stored = JSON.parse(readFileSync(stateFilePath, 'utf8'))
    expect(stored.items).toHaveLength(1)
    const restartFile = path.join(dir, 'crash-copy.json')
    copyFileSync(stateFilePath, restartFile)
    const online = createFakeRuntime()
    trackClient(new ActivityLedgerClient(online.runtime, { stateFilePath: restartFile }))
    await vi.waitFor(() => expect(online.sent).toHaveLength(1))
    expect(online.sent[0]!.events[0]!.event_id).toBe(stored.items[0].event.event_id)
    complete({ accepted: 1 })
    await flushing
    expect(JSON.parse(readFileSync(stateFilePath, 'utf8')).items).toEqual([])
  })

  it('never restores a previous account and clears durable events on logout', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-account-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'test.json')
    writeFileSync(stateFilePath, JSON.stringify({ version: 1, userId: 101, items: [{ ownerUserId: 101,
      event: { event_id: 'old-event', platform: 'dsh', occurred_at: Date.now(), domain: 'miniapp', kind: 'miniapp.open', target_id: 'mp-old' },
    }] }))
    const fake = createFakeRuntime({ initialSession: makeSession(202), postImpl: async () => { throw new Error('offline') } })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, { stateFilePath }))
    await client.persistPending()
    expect(fake.sent).toEqual([])
    expect(client.pendingCount()).toBe(0)
    client.recordMiniAppOpen({ extensionId: 'mp-new', userId: 202 })
    await client.persistPending()
    expect(JSON.parse(readFileSync(stateFilePath, 'utf8')).items[0].ownerUserId).toBe(202)
    fake.setSession(undefined)
    await client.persistPending()
    expect(JSON.parse(readFileSync(stateFilePath, 'utf8')).items).toEqual([])
  })

  it('bounds persisted bytes and survives startup account attestation without dropping offline events', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-startup-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'test.json')
    const event = { event_id: 'saved-event', platform: 'dsh', occurred_at: Date.now(), domain: 'miniapp', kind: 'miniapp.open', target_id: 'mp-saved' }
    writeFileSync(stateFilePath, JSON.stringify({ version: 1, userId: 1001, items: [{ ownerUserId: 1001, event }] }))
    const fake = createFakeRuntime()
    let notify!: () => void
    let firstScope = true
    fake.runtime.subscribeAccountScope = listener => { notify = listener; listener(); return () => {} }
    fake.runtime.accountScopedSession = async () => {
      if (firstScope) { firstScope = false; notify() }
      return makeSession(1001)
    }
    trackClient(new ActivityLedgerClient(fake.runtime, { stateFilePath }))
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1))
    expect(fake.sent[0]!.events[0]!.event_id).toBe('saved-event')
    expect(statSync(stateFilePath).size).toBeLessThanOrEqual(ACTIVITY_LEDGER_MAX_QUEUE_BYTES)
  })

  it('evicts oldest offline events when the byte budget is reached before the count limit', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-byte-budget-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'test.json')
    const fake = createFakeRuntime({ postImpl: async () => { throw new Error('offline') } })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, { stateFilePath, flushThreshold: 10_000 }))
    await client.persistPending()
    for (let i = 0; i < 500; i += 1) {
      expect(client.enqueue({ domain: 'miniapp', kind: 'miniapp.close', event_id: `budget-${i}`,
        target_id: `mp-budget-${i}`, target_name: '名'.repeat(120), summary: '好'.repeat(240),
        metrics: Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`metric_${n}`, 'x'.repeat(120)])),
      }, { userId: 1001 })).toBe(true)
    }
    await client.persistPending()
    const stored = JSON.parse(readFileSync(stateFilePath, 'utf8'))
    expect(statSync(stateFilePath).size).toBeLessThanOrEqual(ACTIVITY_LEDGER_MAX_QUEUE_BYTES)
    expect(stored.items.length).toBeGreaterThan(0)
    expect(stored.items.length).toBeLessThan(500)
    expect(stored.items[0].event.event_id).not.toBe('budget-0')
    expect(stored.items.at(-1).event.event_id).toBe('budget-499')
  }, 15_000)

  it('emits exact OpenSpec JSON schema for MiniApp and Music convenience methods and strips forbidden/nested metrics', async () => {
    const fake = createFakeRuntime()
    let seq = 0
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      now: () => 1_764_300_000_000,
      idGenerator: () => `evt-${++seq}`,
    }))

    expect(client.recordMiniAppOpen({
      extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      targetName: '喝水提醒 Pro',
      sessionId: 'sess-open-1',
      launchSource: 'notification',
      version: '1.2.0',
      sourceKind: 'cloud',
      tags: ['health', 'health', '  daily \n'],
      metrics: {
        launch_tab: 'inbox',
        password: 'leaked',
        access_token: 'secret-jwt',
        authorization: 'Bearer xyz',
        cookie: 'sid=1',
        nested_obj: { a: 1 },
        nested_arr: [1, 2],
        good_bool: true,
        good_num: 3,
      },
    })).toBe(true)

    expect(client.recordMiniAppClose({
      extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      targetName: '喝水提醒 Pro',
      sessionId: 'sess-open-1',
      durationMs: 42_345.6,
      launchSource: 'notification',
      version: '1.2.0',
      sourceKind: 'cloud',
    })).toBe(true)

    expect(client.recordMusicPlay({
      workId: 'mw_song_01',
      targetName: '雨夜爵士',
      sessionId: 'play-1',
      playedMs: 5_000,
      totalMs: 180_000,
      author: 'Arko 作曲家',
      source: 'world_feed',
    })).toBe(true)

    expect(client.recordMusicComplete({
      workId: 'mw_song_01',
      targetName: '雨夜爵士',
      sessionId: 'play-1',
      playedMs: 180_000,
      totalMs: 180_000,
      author: 'Arko 作曲家',
    })).toBe(true)

    expect(client.recordMusicSkip({
      workId: 'mw_song_02',
      targetName: '晨跑电子',
      sessionId: 'play-2',
      playedMs: 45_000,
      totalMs: 180_000,
      author: '电音诗人',
    })).toBe(true)

    const result = await client.flush()
    expect(result).toEqual({ ok: true, sent: 5, dropped: 0, remaining: 0, retryScheduled: false })
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.path).toBe(ACTIVITY_LEDGER_BATCH_PATH)
    expect(fake.sent[0]!.write).toBe(true)
    expect(fake.sent[0]!.accessToken).toBe('tok-1001')

    const [openEvt, closeEvt, playEvt, completeEvt, skipEvt] = fake.sent[0]!.events

    expect(openEvt).toEqual({
      event_id: 'evt-1',
      occurred_at: 1_764_300_000_000,
      platform: 'dsh',
      domain: 'miniapp',
      target_id: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      target_name: '喝水提醒 Pro',
      session_id: 'sess-open-1',
      launch_source: 'notification',
      kind: 'miniapp.open',
      summary: '打开小程序「喝水提醒 Pro」',
      metrics: {
        launch_tab: 'inbox',
        good_bool: true,
        good_num: 3,
        launch_source: 'notification',
        version: '1.2.0',
        source_kind: 'cloud',
      },
      tags: ['health', 'daily'],
      dedupe_key: 'miniapp.open:mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:sess-open-1',
    })

    expect(closeEvt).toEqual({
      event_id: 'evt-2',
      occurred_at: 1_764_300_000_000,
      platform: 'dsh',
      domain: 'miniapp',
      target_id: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      target_name: '喝水提醒 Pro',
      session_id: 'sess-open-1',
      launch_source: 'notification',
      kind: 'miniapp.close',
      summary: '关闭小程序「喝水提醒 Pro」',
      duration_ms: 42_346,
      metrics: {
        launch_source: 'notification',
        version: '1.2.0',
        source_kind: 'cloud',
      },
      dedupe_key: 'miniapp.close:mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:sess-open-1',
    })

    expect(playEvt).toEqual({
      event_id: 'evt-3',
      occurred_at: 1_764_300_000_000,
      platform: 'dsh',
      domain: 'music',
      target_id: 'mw_song_01',
      target_name: '雨夜爵士',
      session_id: 'play-1',
      kind: 'music.play',
      summary: '播放音乐「雨夜爵士」',
      duration_ms: 0,
      metrics: {
        played_ms: 5_000,
        total_ms: 180_000,
        completion_ratio: 0.0278,
        author: 'Arko 作曲家',
        source: 'world_feed',
      },
      dedupe_key: 'music.play:mw_song_01:play-1',
    })

    expect(completeEvt).toEqual({
      event_id: 'evt-4',
      occurred_at: 1_764_300_000_000,
      platform: 'dsh',
      domain: 'music',
      target_id: 'mw_song_01',
      target_name: '雨夜爵士',
      session_id: 'play-1',
      kind: 'music.complete',
      summary: '听完音乐「雨夜爵士」',
      duration_ms: 180_000,
      metrics: {
        played_ms: 180_000,
        total_ms: 180_000,
        completion_ratio: 1,
        author: 'Arko 作曲家',
      },
      dedupe_key: 'music.complete:mw_song_01:play-1',
    })

    expect(skipEvt).toEqual({
      event_id: 'evt-5',
      occurred_at: 1_764_300_000_000,
      platform: 'dsh',
      domain: 'music',
      target_id: 'mw_song_02',
      target_name: '晨跑电子',
      session_id: 'play-2',
      kind: 'music.skip',
      summary: '跳过音乐「晨跑电子」',
      duration_ms: 45_000,
      metrics: {
        played_ms: 45_000,
        total_ms: 180_000,
        completion_ratio: 0.25,
        author: '电音诗人',
      },
      dedupe_key: 'music.skip:mw_song_02:play-2',
    })
  })

  it('auto-flushes at 20 events, auto-flushes on 60s interval, splits >50 batches, and caps queue at 500 events', async () => {
    vi.useFakeTimers()
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime))

    // 1. Auto-flush on 20 events
    for (let i = 0; i < ACTIVITY_LEDGER_FLUSH_THRESHOLD - 1; i += 1) {
      client.recordMiniAppOpen({ extensionId: `mp-auto-${i}`, targetName: `App ${i}` })
    }
    expect(client.pendingCount()).toBe(19)
    expect(fake.sent).toHaveLength(0)

    client.recordMiniAppOpen({ extensionId: 'mp-auto-19', targetName: 'App 19' })
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.events).toHaveLength(20)
    expect(client.pendingCount()).toBe(0)

    // 2. Auto-flush on 60s interval
    client.recordMusicPlay({ workId: 'mw-timer-1', targetName: 'Timer Track' })
    expect(client.pendingCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(ACTIVITY_LEDGER_FLUSH_INTERVAL_MS - 1)
    expect(fake.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.sent).toHaveLength(2)
    expect(fake.sent[1]!.events).toHaveLength(1)
    expect(fake.sent[1]!.events[0]!.target_id).toBe('mw-timer-1')

    // 3. Cap queue at 500 events (evicts oldest) and flush in <=50 chunks
    const batchFake = createFakeRuntime()
    const cappedClient = trackClient(new ActivityLedgerClient(batchFake.runtime, {
      flushThreshold: 1000, // keep buffered until explicit flush
    }))
    for (let i = 0; i < ACTIVITY_LEDGER_MAX_QUEUE_SIZE + 25; i += 1) {
      cappedClient.enqueue({
        domain: 'app',
        target_id: `target-${i}`,
        kind: 'app.action',
      })
    }
    expect(cappedClient.pendingCount()).toBe(ACTIVITY_LEDGER_MAX_QUEUE_SIZE)
    const pending = cappedClient.peekPending()
    expect(pending[0]!.target_id).toBe('target-25')
    expect(pending[pending.length - 1]!.target_id).toBe('target-524')

    const flushRes = await cappedClient.flush()
    expect(flushRes).toEqual({
      ok: true,
      sent: ACTIVITY_LEDGER_MAX_QUEUE_SIZE,
      dropped: 0,
      remaining: 0,
      retryScheduled: false,
    })
    expect(batchFake.sent).toHaveLength(ACTIVITY_LEDGER_MAX_QUEUE_SIZE / ACTIVITY_LEDGER_MAX_BATCH_SIZE)
    for (const chunk of batchFake.sent) {
      expect(chunk.events.length).toBeLessThanOrEqual(ACTIVITY_LEDGER_MAX_BATCH_SIZE)
    }
  })

  it('deduplicates identical events within the 30s window and allows them again after 30s', async () => {
    let nowMs = 1_764_300_000_000
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      now: () => nowMs,
      dedupeWindowMs: ACTIVITY_LEDGER_DEDUPE_WINDOW_MS,
    }))

    expect(client.recordMiniAppOpen({ extensionId: 'mp-1', targetName: 'App 1' })).toBe(true)
    nowMs += 10_000
    expect(client.recordMiniAppOpen({ extensionId: 'mp-1', targetName: 'App 1' })).toBe(false)
    // Different kind on same target_id is NOT deduped
    expect(client.recordMiniAppClose({ extensionId: 'mp-1', targetName: 'App 1', durationMs: 10_000 })).toBe(true)

    // Explicit dedupe_key blocks duplicates across different target_ids within 30s
    expect(client.enqueue({ domain: 'notification', target_id: 'n-1', kind: 'notification.tap', dedupe_key: 'custom-k' })).toBe(true)
    expect(client.enqueue({ domain: 'notification', target_id: 'n-2', kind: 'notification.tap', dedupe_key: 'custom-k' })).toBe(false)

    // After 30s window passes, both become eligible again
    nowMs += ACTIVITY_LEDGER_DEDUPE_WINDOW_MS
    expect(client.recordMiniAppOpen({ extensionId: 'mp-1', targetName: 'App 1' })).toBe(true)
    expect(client.enqueue({ domain: 'notification', target_id: 'n-3', kind: 'notification.tap', dedupe_key: 'custom-k' })).toBe(true)

    const res = await client.flush()
    expect(res.sent).toBe(5)
  })

  it('retries silently with exponential backoff on 5xx and network failures without losing events', async () => {
    vi.useFakeTimers()
    let attempt = 0
    const fake = createFakeRuntime({
      postImpl: async (_path, body) => {
        attempt += 1
        if (attempt === 1) {
          throw new ArkmePluginError('arkme-http-error', 'HTTP 503', true, 502, { upstreamStatus: 503 })
        }
        if (attempt === 2) {
          throw new TypeError('fetch failed')
        }
        return { accepted: (body.events as unknown[]).length }
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      baseBackoffMs: 5_000,
      maxBackoffMs: 60_000,
    }))

    client.recordMiniAppOpen({ extensionId: 'mp-retry-1', targetName: 'Retry App', sessionId: 's1' })

    // Attempt 1 -> 503: silent failure, event preserved, 5s backoff scheduled
    const r1 = await client.flush()
    expect(r1).toEqual({ ok: false, sent: 0, dropped: 0, remaining: 1, retryScheduled: true })
    expect(client.pendingCount()).toBe(1)
    expect(fake.sent).toHaveLength(0)

    // Auto-retry after 5s -> attempt 2 network error -> 10s backoff scheduled
    await vi.advanceTimersByTimeAsync(5_000)
    expect(attempt).toBe(2)
    expect(client.pendingCount()).toBe(1)

    // Still in backoff at +9.999s
    await vi.advanceTimersByTimeAsync(9_999)
    expect(attempt).toBe(2)

    // Auto-retry at +10s -> attempt 3 succeeds!
    await vi.advanceTimersByTimeAsync(1)
    expect(attempt).toBe(3)
    expect(client.pendingCount()).toBe(0)
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.events[0]!.target_id).toBe('mp-retry-1')
  })

  it('drops rejected batches silently on 4xx without scheduling retries', async () => {
    vi.useFakeTimers()
    let calls = 0
    const fake = createFakeRuntime({
      postImpl: async () => {
        calls += 1
        throw new ArkmePluginError('arkme-http-error', 'HTTP 400 Bad Request', false, 502, { upstreamStatus: 400 })
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime))

    client.recordMiniAppOpen({ extensionId: 'mp-bad-400', targetName: 'Bad Payload' })
    const res = await client.flush()
    expect(res).toEqual({ ok: false, sent: 0, dropped: 1, remaining: 0, retryScheduled: false })
    expect(client.pendingCount()).toBe(0)

    // No background retries fire later
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toBe(1)
  })

  it('isolates users strictly across account switch, logout, and in-flight flush races', async () => {
    // 1. Account switch via subscribeAccountScope immediately clears User A queue & dedupe cache
    const fake1 = createFakeRuntime({ initialSession: makeSession(101) })
    const client1 = trackClient(new ActivityLedgerClient(fake1.runtime))

    client1.recordMiniAppOpen({ extensionId: 'mp-shared', targetName: 'Shared App', userId: 101 })
    expect(client1.pendingCount()).toBe(1)

    fake1.setSession(makeSession(202), true)
    expect(client1.pendingCount()).toBe(0)

    // Dedupe state was also cleared, so User B can immediately record the same MiniApp
    expect(client1.recordMiniAppOpen({ extensionId: 'mp-shared', targetName: 'Shared App', userId: 202 })).toBe(true)
    await client1.flush()
    expect(fake1.sent).toHaveLength(1)
    expect(fake1.sent[0]!.userId).toBe(202)
    expect(fake1.sent[0]!.events).toHaveLength(1)

    // 2. Session change detected inside flush() even without scope notification drops stale User A events
    const fake2 = createFakeRuntime({ initialSession: makeSession(101) })
    const client2 = trackClient(new ActivityLedgerClient(fake2.runtime))
    client2.recordMiniAppOpen({ extensionId: 'mp-a-only', targetName: 'User A App', userId: 101 })
    fake2.setSession(makeSession(202), false)
    const mismatchRes = await client2.flush()
    expect(mismatchRes).toEqual({ ok: false, sent: 0, dropped: 1, remaining: 0, retryScheduled: false })
    expect(fake2.sent).toHaveLength(0)

    // 3. Account switch while a 5xx flush is in-flight does NOT re-queue User A events into User B's queue
    let rejectInFlight!: (error: unknown) => void
    let markPostStarted!: () => void
    const postStarted = new Promise<void>(resolve => { markPostStarted = resolve })
    const fake3 = createFakeRuntime({
      initialSession: makeSession(101),
      postImpl: () => new Promise((_resolve, reject) => {
        rejectInFlight = reject
        markPostStarted()
      }),
    })
    const client3 = trackClient(new ActivityLedgerClient(fake3.runtime))
    client3.recordMiniAppOpen({ extensionId: 'mp-race', targetName: 'Race App', userId: 101 })
    const flushPromise = client3.flush()
    await postStarted
    // Switch account to User 202 while User 101's HTTP request is still in-flight
    fake3.setSession(makeSession(202), true)
    rejectInFlight(new ArkmePluginError('arkme-http-error', 'HTTP 500', true, 502, { upstreamStatus: 500 }))
    await flushPromise
    expect(client3.pendingCount()).toBe(0)

    // 4. Logout immediately clears buffered events and sends nothing
    client3.recordMiniAppOpen({ extensionId: 'mp-logout', targetName: 'Logout App', userId: 202 })
    expect(client3.pendingCount()).toBe(1)
    fake3.setSession(undefined, true)
    expect(client3.pendingCount()).toBe(0)
    await client3.flush()
    expect(fake3.sent).toHaveLength(0)

    // 5. Unsubscribes cleanly on dispose
    client1.dispose()
    expect(fake1.listenerCount()).toBe(0)
  })

  it('wires into ArkmeDesktopMiniAppRuntime open/close and flushes miniapp.close promptly without double-reporting', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-mp-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '专注番茄钟',
      version: '2.0.1',
      min_bridge_version: '1.0.0',
      description: '番茄工作法小程序',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Pomodoro</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const fake = createFakeRuntime({ initialSession: makeSession(777) })
    const ledger = trackClient(new ActivityLedgerClient(fake.runtime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 777,
      webPort: 34567,
      activityLedger: ledger,
    })
    activeRuntimes.push(runtime)

    const extId = 'mp-1234567890abcdef1234567890abcdef'
    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: extId,
      launchSource: 'desktop',
    })

    // Preview preparation alone (registerSession) must NOT emit miniapp.open before modal mount
    expect(ledger.pendingCount()).toBe(0)

    // Mounting ArkmeMiniAppPlayerModal dispatches miniapps.desktop.visit-open with a unique visitId
    const visitId = `${session.sessionId}:visit-1`
    const openRes = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.visit-open',
      { sessionId: session.sessionId, visitId },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    )
    expect(openRes).toEqual({ opened: true, visitId })

    // Open event is buffered non-blockingly
    expect(ledger.pendingCount()).toBe(1)
    expect(ledger.peekPending()[0]).toMatchObject({
      platform: 'dsh',
      domain: 'miniapp',
      target_id: extId,
      target_name: '专注番茄钟',
      session_id: visitId,
      kind: 'miniapp.open',
      metrics: {
        launch_source: 'desktop',
        version: '2.0.1',
        source_kind: 'local',
      },
    })

    // Host operation miniapps.desktop.close emits miniapp.close and flushes both open + close immediately
    const closeRes = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.close',
      { sessionId: session.sessionId, visitId, durationMs: 12_500 },
      undefined, // updateManager
      undefined, // extensionManager
      undefined, // extensionInstallTasks
      undefined, // ownedExtensionInventory
      undefined, // requestSignal
      undefined, // remoteHost
      undefined, // desktopQuarantine
      undefined, // openApiMcpController
      undefined, // teamService
      undefined, // remoteUnavailableReason
      undefined, // accountSessions
      undefined, // teamCodex
      undefined, // migrationManager
      runtime, // miniAppDesktopRuntime
    )
    expect(closeRes).toEqual({ closed: true, durationMs: 12_500, visitId })

    // Allow microtasks for immediate flush triggered by close
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(ledger.pendingCount()).toBe(0)
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.events.map(e => e.kind)).toEqual(['miniapp.open', 'miniapp.close'])
    expect(fake.sent[0]!.events[1]).toMatchObject({
      target_id: extId,
      target_name: '专注番茄钟',
      session_id: visitId,
      duration_ms: 12_500,
    })

    // Second close for the same visitId is idempotent and latest session stays reopenable
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId })).toEqual({ closed: false })
    expect(runtime.getLatestSession()?.sessionId).toBe(session.sessionId)
    expect(ledger.pendingCount()).toBe(0)
  })

  it('F1: drops late events from an old account without wiping the active user queue and drops events while signed out', async () => {
    const fake = createFakeRuntime({ initialSession: makeSession(202) })
    const client = trackClient(new ActivityLedgerClient(fake.runtime))
    client.setActiveUser(202)

    // User B enqueues an event
    expect(client.recordMiniAppOpen({
      extensionId: 'mp-user-b-app',
      targetName: 'User B App',
      sessionId: 'sess-b-1',
      userId: 202,
    })).toBe(true)
    expect(client.pendingCount()).toBe(1)

    // Stale closeSession carrying old User A's userId arrives -> silently dropped, User B queue intact
    expect(client.recordMiniAppClose({
      extensionId: 'mp-user-a-stale',
      targetName: 'Old User A App',
      sessionId: 'sess-a-stale',
      durationMs: 9_000,
      userId: 101,
    })).toBe(false)
    expect(client.pendingCount()).toBe(1)
    expect(client.peekPending()[0]!.target_id).toBe('mp-user-b-app')

    const flushRes = await client.flush()
    expect(flushRes).toEqual({ ok: true, sent: 1, dropped: 0, remaining: 0, retryScheduled: false })
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.userId).toBe(202)
    expect(fake.sent[0]!.events.map(e => e.target_id)).toEqual(['mp-user-b-app'])

    // Explicit sign-out rejects subsequent enqueues until a new account binds
    client.setActiveUser(undefined)
    expect(client.recordMiniAppOpen({
      extensionId: 'mp-after-logout',
      targetName: 'After Logout',
      userId: 202,
    })).toBe(false)
    expect(client.pendingCount()).toBe(0)
  })

  it('F2: reopening a cached desktop MiniApp session emits distinct open/close pairs with unique usage session IDs', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-reopen-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '每日打卡',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '重开测试小程序',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Checkin</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const fake = createFakeRuntime({ initialSession: makeSession(888) })
    const ledger = trackClient(new ActivityLedgerClient(fake.runtime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 888,
      webPort: 34567,
      activityLedger: ledger,
    })
    activeRuntimes.push(runtime)

    const extId = 'mp-abcdef1234567890abcdef1234567890'
    // 1. Preparing preview session emits 0 events until modal mounts
    const session = await runtime.openLocal({ distDir: dir, extensionId: extId })
    expect(ledger.pendingCount()).toBe(0)

    // 2. Visit 1 mounts via miniapps.desktop.visit-open
    const visit1 = await dispatchArkmeHostOperation(
      {} as never, 'miniapps.desktop.visit-open', { sessionId: session.sessionId, visitId: 'visit-1' },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    )
    expect(visit1).toEqual({ opened: true, visitId: 'visit-1' })
    // Duplicate visit-open for same visitId is idempotent
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'visit-1' })).toEqual({ opened: false, visitId: 'visit-1' })
    expect(ledger.pendingCount()).toBe(1)

    // 3. Close visit 1
    const close1 = runtime.closeSession({ sessionId: session.sessionId, visitId: 'visit-1', durationMs: 3_000 })
    expect(close1).toEqual({ closed: true, durationMs: 3_000, visitId: 'visit-1' })
    await ledger.flush()

    // 4. Reopen the SAME cached runtime session (quick bar reuse) -> fresh visitId & miniapp.open
    const visit2 = await dispatchArkmeHostOperation(
      {} as never, 'miniapps.desktop.visit-open', { sessionId: session.sessionId, visitId: 'visit-2' },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    ) as { opened: boolean; visitId?: string }
    expect(visit2).toEqual({ opened: true, visitId: 'visit-2' })

    // 5. Close visit 2
    const close2 = runtime.closeSession({ sessionId: session.sessionId, visitId: 'visit-2', durationMs: 7_500 })
    expect(close2).toEqual({ closed: true, durationMs: 7_500, visitId: 'visit-2' })
    await ledger.flush()

    const allEvents = fake.sent.flatMap(batch => batch.events)
    expect(allEvents.map(e => e.kind)).toEqual(['miniapp.open', 'miniapp.close', 'miniapp.open', 'miniapp.close'])
    expect(allEvents[0]!.session_id).toBe('visit-1')
    expect(allEvents[1]!.session_id).toBe('visit-1')
    expect(allEvents[1]!.duration_ms).toBe(3_000)
    expect(allEvents[2]!.session_id).toBe('visit-2')
    expect(allEvents[3]!.session_id).toBe('visit-2')
    expect(allEvents[3]!.duration_ms).toBe(7_500)
    expect(allEvents[0]!.dedupe_key).not.toBe(allEvents[2]!.dedupe_key)
    expect(allEvents[1]!.dedupe_key).not.toBe(allEvents[3]!.dedupe_key)
  })

  it('R2-F1: preview preparation without mounting the modal emits 0 events even on host close()', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-prep-only-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '仅准备预览小程序',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '用户未打开弹窗不应上报',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>PreviewOnly</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const fake = createFakeRuntime({ initialSession: makeSession(701) })
    const ledger = trackClient(new ActivityLedgerClient(fake.runtime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 701,
      webPort: 34567,
      activityLedger: ledger,
    })
    activeRuntimes.push(runtime)

    await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-11111111111111111111111111111111',
    })
    expect(ledger.pendingCount()).toBe(0)

    // Host shutdown without any modal mount emits 0 open and 0 close events
    await runtime.close()
    await ledger.flush()
    expect(ledger.pendingCount()).toBe(0)
    expect(fake.sent).toHaveLength(0)
  })

  it('R2-F2: handles out-of-order delayed close(V1) after immediate visit-open(V2) without clobbering V2', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-visit-race-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '快速重开竞态测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '跨挂载乱序关闭测试',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Race</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const fake = createFakeRuntime({ initialSession: makeSession(702) })
    const ledger = trackClient(new ActivityLedgerClient(fake.runtime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 702,
      webPort: 34567,
      activityLedger: ledger,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-22222222222222222222222222222222',
    })

    // V1 opens -> V2 opens BEFORE delayed close(V1) arrives -> close(V1) -> close(V2)
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V1' })).toEqual({ opened: true, visitId: 'V1' })
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V2' })).toEqual({ opened: true, visitId: 'V2' })
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'V1', durationMs: 4_100 })).toEqual({
      closed: true,
      durationMs: 4_100,
      visitId: 'V1',
    })
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'V2', durationMs: 9_200 })).toEqual({
      closed: true,
      durationMs: 9_200,
      visitId: 'V2',
    })

    await ledger.flush()
    const allEvents = fake.sent.flatMap(batch => batch.events)
    expect(allEvents.map(e => `${e.kind}:${e.session_id}`)).toEqual([
      'miniapp.open:V1',
      'miniapp.open:V2',
      'miniapp.close:V1',
      'miniapp.close:V2',
    ])
    expect(allEvents[2]!.duration_ms).toBe(4_100)
    expect(allEvents[3]!.duration_ms).toBe(9_200)
  })

  it('R3-F1: reconciles same-visit out-of-order close(V1) arriving before openUsageSession(V1) and preserves idempotency', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-early-close-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '闪开闪关竞态测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '同 visitId close 先于 visit-open 到达',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>EarlyClose</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const fake = createFakeRuntime({ initialSession: makeSession(703) })
    const ledger = trackClient(new ActivityLedgerClient(fake.runtime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 703,
      webPort: 34567,
      activityLedger: ledger,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-33333333333333333333333333333333',
    })

    // 1. Out-of-order close(V1) with explicit duration arrives BEFORE openUsageSession(V1)
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'early-v1', durationMs: 320 })).toEqual({
      closed: true,
      durationMs: 320,
      visitId: 'early-v1',
    })
    // Duplicate early close for V1 is ignored
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'early-v1', durationMs: 999 })).toEqual({
      closed: false,
    })
    expect(ledger.pendingCount()).toBe(0)

    // 2. openUsageSession(V1) arrives later -> reconciles pendingEarlyClose, emits BOTH open and close
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'early-v1' })).toEqual({
      opened: true,
      visitId: 'early-v1',
    })

    // 3. Subsequent duplicate open/close for V1 are strictly idempotent (0 extra events)
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'early-v1' })).toEqual({
      opened: false,
      visitId: 'early-v1',
    })
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'early-v1', durationMs: 500 })).toEqual({
      closed: false,
    })

    // 4. Out-of-order close(V2) WITHOUT explicit durationMs reconciles with duration_ms = 0
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'early-v2' })).toEqual({
      closed: true,
      visitId: 'early-v2',
    })
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'early-v2' })).toEqual({
      opened: true,
      visitId: 'early-v2',
    })

    await ledger.flush()
    const allEvents = fake.sent.flatMap(batch => batch.events)
    expect(allEvents.map(e => `${e.kind}:${e.session_id}`)).toEqual([
      'miniapp.open:early-v1',
      'miniapp.close:early-v1',
      'miniapp.open:early-v2',
      'miniapp.close:early-v2',
    ])
    expect(allEvents[1]!.duration_ms).toBe(320)
    expect(allEvents[3]!.duration_ms).toBe(0)
  })

  it('F3: awaits miniAppDesktopRuntime.close() flush before service.dispose() without parallel dispose race', async () => {
    // Structural guard on src/index.ts: single ordered async dispose, no detached void miniAppDesktopRuntime.close()
    const indexPath = fileURLToPath(new URL('../../src/index.ts', import.meta.url))
    const indexSource = readFileSync(indexPath, 'utf8')
    expect(indexSource).not.toContain('void miniAppDesktopRuntime.close()')
    const closeIdx = indexSource.indexOf('await miniAppDesktopRuntime.close()')
    const disposeIdx = indexSource.indexOf('service.dispose()', closeIdx)
    expect(closeIdx).toBeGreaterThan(-1)
    expect(disposeIdx).toBeGreaterThan(closeIdx)

    // Behavioral test: slow async session lookup + slow HTTP POST still complete before ledger.dispose()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-ledger-dispose-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '退出刷盘测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证关闭前等待刷盘',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Dispose</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    let runtimeDisposed = false
    const delivered: ActivityLedgerEvent[] = []
    const slowRuntime: ActivityLedgerRuntime = {
      accountScopedSession: async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        if (runtimeDisposed) throw new Error('service disposed early')
        return makeSession(909)
      },
      requireSession: async () => makeSession(909),
      authenticatedMemoryCorePost: async <T>(_path: string, body: Record<string, unknown>) => {
        await new Promise(resolve => setTimeout(resolve, 25))
        if (runtimeDisposed) throw new Error('service disposed before POST completed')
        delivered.push(...((body.events as ActivityLedgerEvent[]) ?? []))
        return { accepted: delivered.length } as T
      },
    }

    const ledger = trackClient(new ActivityLedgerClient(slowRuntime))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 909,
      webPort: 34567,
      activityLedger: ledger,
      shutdownFlushTimeoutMs: 1_500,
    })
    activeRuntimes.push(runtime)

    const disposeSession = await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-99999999999999999999999999999999',
    })
    runtime.openUsageSession({ sessionId: disposeSession.sessionId, visitId: 'dispose-visit-1' })

    // Mirrors unified Cordis dispose sequence in src/index.ts
    await runtime.close()
    runtimeDisposed = true
    ledger.dispose()

    expect(delivered.map(e => e.kind)).toEqual(['miniapp.open', 'miniapp.close'])
  })

  it('R2-F3: enforces the 1536-byte UTF-8 JSON limit on multi-byte CJK metrics', async () => {
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime))

    const oversizedMetrics: Record<string, unknown> = {}
    for (let i = 0; i < 16; i += 1) {
      oversizedMetrics[`cjk_metric_${i}`] = '测'.repeat(128) // 128 CJK runes = 384 UTF-8 bytes each
    }

    expect(client.enqueue({
      domain: 'app',
      target_id: 'cjk-metrics-target',
      kind: 'app.metrics_test',
      metrics: oversizedMetrics,
    })).toBe(true)

    await client.flush()
    expect(fake.sent).toHaveLength(1)
    const sanitized = fake.sent[0]!.events[0]!.metrics
    expect(sanitized).toBeDefined()
    const byteLen = Buffer.byteLength(JSON.stringify(sanitized), 'utf8')
    expect(byteLen).toBeGreaterThan(0)
    expect(byteLen).toBeLessThanOrEqual(1536)
    expect(Object.keys(sanitized!).length).toBeLessThan(16)
  })

  it('F4: checks forbidden secret metric keys on the full raw key before length checks and rejects >64 char keys', async () => {
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime))

    const longSecretKey = `${'a'.repeat(64)}_token`
    const longBenignKey = 'b'.repeat(65)
    const validKey = 'c'.repeat(64)

    expect(client.enqueue({
      domain: 'app',
      target_id: 'settings',
      kind: 'app.action',
      metrics: {
        [longSecretKey]: 'should-be-dropped',
        [longBenignKey]: 'too-long-should-be-dropped',
        [validKey]: 'exact-64-ok',
        my_private_key_val: 'secret-dropped',
        'bad key!': 'invalid-pattern-dropped',
      },
    })).toBe(true)

    await client.flush()
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]!.events[0]!.metrics).toEqual({
      [validKey]: 'exact-64-ok',
    })
  })

  it('F5: enforces a true sliding 30s local dedupe window across clock bucket boundaries', async () => {
    let nowMs = 29_999
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      now: () => nowMs,
      dedupeWindowMs: 30_000,
    }))

    // Event 1 at t = 29_999 (bucket 0)
    expect(client.recordMiniAppOpen({ extensionId: 'mp-boundary', targetName: 'Boundary App' })).toBe(true)

    // Event 2 at t = 30_001 (bucket 1, only 2ms later!) MUST be locally deduped despite crossing the 30s tick
    nowMs = 30_001
    expect(client.recordMiniAppOpen({ extensionId: 'mp-boundary', targetName: 'Boundary App' })).toBe(false)

    // Event 3 at t = 59_999 (exactly 30,000ms after Event 1) MUST be accepted with a fresh wire bucket dedupe_key
    nowMs = 59_999
    expect(client.recordMiniAppOpen({ extensionId: 'mp-boundary', targetName: 'Boundary App' })).toBe(true)

    await client.flush()
    expect(fake.sent).toHaveLength(1)
    const events = fake.sent[0]!.events
    expect(events).toHaveLength(2)
    expect(events[0]!.occurred_at).toBe(29_999)
    expect(events[0]!.dedupe_key).toBe('miniapp.open:mp-boundary:0')
    expect(events[1]!.occurred_at).toBe(59_999)
    expect(events[1]!.dedupe_key).toBe('miniapp.open:mp-boundary:1')
  })

  it('Wave A: carries v2 envelope fields and downgrades forbidden platform_confirmed authority', async () => {
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime, { now: () => 1_796_100_000_000 }))

    expect(client.enqueue({
      schema_version: 2,
      module: 'miniapp',
      domain: 'miniapp',
      target_id: 'mp-jump',
      target_name: '跳一跳',
      kind: 'game.round',
      activity_id: 'act_001',
      parent_activity_id: 'act_parent_001',
      operation_id: 'op_round_1',
      sequence: 1,
      origin: 'user',
      authority: 'platform_confirmed',
      app_version: '3.0.90',
      manifest_version: '1.2.0',
      event_spec_version: 1,
      policy_epoch: 4,
      action_stream_ref: { total_actions: 12, max_seq: 12, chunk_count: 1, status: 'complete' },
      metrics: { score: 24, user_token: 'secret-must-drop' },
      metric_agg: { score: 'max', user_token: 'last' },
    })).toBe(true)

    await client.flush()
    expect(fake.sent).toHaveLength(1)
    const evt = fake.sent[0]!.events[0]!
    expect(evt).toMatchObject({
      schema_version: 2,
      module: 'miniapp',
      activity_id: 'act_001',
      parent_activity_id: 'act_parent_001',
      operation_id: 'op_round_1',
      sequence: 1,
      origin: 'user',
      authority: 'client_confirmed',
      app_version: '3.0.90',
      manifest_version: '1.2.0',
      event_spec_version: 1,
      policy_epoch: 4,
      action_stream_ref: { total_actions: 12, max_seq: 12, chunk_count: 1, status: 'complete' },
      metrics: { score: 24 },
      metric_agg: { score: 'max' },
    })
  })

  it('Wave A: computes canonical SHA-256 content_hash, persists action chunks offline, and restores on cold start with strict user isolation', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ledger-chunks-'))
    tempDirs.push(dir)
    const stateFilePath = path.join(dir, 'private', 'state.json')
    const chunksFilePath = path.join(dir, 'private', 'state.action-chunks.json')

    const hashA = computeActionChunkContentHash([{ seq: 1, kind: 'game.jump', occurred_at: 1000, metrics: { b: 2, a: 1 } }])
    const hashB = computeActionChunkContentHash([{ seq: 1, kind: 'game.jump', occurred_at: 1000, metrics: { a: 1, b: 2 } }])
    expect(hashA).toMatch(/^[a-f0-9]{64}$/)
    expect(hashA).toBe(hashB)

    const offline = createFakeRuntime({
      initialSession: makeSession(2001),
      postImpl: async () => { throw new Error('network down') },
    })
    const first = trackClient(new ActivityLedgerClient(offline.runtime, { stateFilePath, now: () => 1_796_100_001_000 }))
    expect(first.recordMiniAppActivityAction({
      extensionId: 'mp-jump',
      targetName: '跳一跳',
      activityId: 'act_jump_1',
      activityKind: 'game.round',
      seq: 1,
      actionKey: 'r1:jump:1',
      kind: 'game.jump.resolved',
      summary: '第1跳得分+2',
      metrics: { hold_ms: 820, score_delta: 2, secret_token: 'drop-me' },
      manifestVersion: '1.0.0',
      eventSpecVersion: 1,
      userId: 2001,
    })).toBe(true)
    await first.flushActivityActions('act_jump_1')
    expect(first.pendingActionCount()).toBe(1)
    await first.persistPending()
    const persistedRaw = readFileSync(chunksFilePath, 'utf8')
    expect(persistedRaw).not.toContain('tok-')
    expect(persistedRaw).not.toContain('secret_token')
    const originalChunk = first.peekPendingActionChunks()[0]!
    first.dispose()

    // Different user MUST NOT restore or transmit user 2001's action chunks
    const otherUser = createFakeRuntime({ initialSession: makeSession(2002) })
    const wrongClient = trackClient(new ActivityLedgerClient(otherUser.runtime, { stateFilePath }))
    await wrongClient.flushActivityActions()
    expect(otherUser.sentChunks).toHaveLength(0)
    wrongClient.dispose()

    // Same user restores and automatically flushes with identical chunk_id & content_hash
    const online = createFakeRuntime({ initialSession: makeSession(2001) })
    const restored = trackClient(new ActivityLedgerClient(online.runtime, { stateFilePath }))
    await vi.waitFor(() => expect(online.sentChunks).toHaveLength(1))
    const delivered = online.sentChunks[0]!.chunks[0]!
    expect(delivered.chunk_id).toBe(originalChunk.chunk_id)
    expect(delivered.content_hash).toBe(originalChunk.content_hash)
    expect(delivered.actions[0]!.metrics).toEqual({ hold_ms: 820, score_delta: 2 })
    expect(restored.pendingActionCount()).toBe(0)
  })

  it('Wave A: keeps immutable chunk_id/content_hash across 5xx retries (ACK-only dequeue), flushes on 40-action threshold and 15s timer', async () => {
    vi.useFakeTimers()
    let failOnce = true
    const seenChunkIds: string[] = []
    const seenHashes: string[] = []
    const fake = createFakeRuntime({
      postImpl: async (reqPath, body) => {
        if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
          const chunks = body.chunks as ActivityActionChunk[]
          seenChunkIds.push(chunks[0]!.chunk_id)
          seenHashes.push(chunks[0]!.content_hash)
          if (failOnce) {
            failOnce = false
            throw new ArkmePluginError('upstream-503', 'temporary', true, 503, undefined, 503)
          }
          return { accepted_chunks: chunks.length, accepted_actions: chunks.reduce((s, c) => s + c.actions.length, 0) }
        }
        return { accepted: 0 }
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      actionFlushThreshold: ACTIVITY_LEDGER_ACTION_FLUSH_THRESHOLD,
      actionFlushIntervalMs: 15_000,
      baseBackoffMs: 1_000,
    }))

    // 1. Trigger 40-action threshold flush -> fails once with 503, then retries with IDENTICAL chunk_id & content_hash
    for (let i = 1; i <= 40; i += 1) {
      expect(client.recordMiniAppActivityAction({
        extensionId: 'mp-arcade',
        activityId: 'act_threshold',
        activityKind: 'game.round',
        seq: i,
        kind: 'game.step',
        metrics: { step: i },
      })).toBe(true)
    }
    await vi.advanceTimersByTimeAsync(1_200)
    expect(seenChunkIds).toHaveLength(2)
    expect(seenChunkIds[0]).toBe(seenChunkIds[1])
    expect(seenHashes[0]).toBe(seenHashes[1])
    expect(client.pendingActionCount()).toBe(0)

    // 2. Single action flushes automatically on 15s interval
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-arcade',
      activityId: 'act_timer',
      activityKind: 'game.round',
      seq: 1,
      kind: 'game.step',
    })).toBe(true)
    expect(client.pendingActionCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(15_100)
    expect(client.pendingActionCount()).toBe(0)
    expect(fake.sentChunks.some(b => b.chunks.some(c => c.activity_id === 'act_timer'))).toBe(true)
  })

  it('Wave A: drops stale_deleted_fence action chunks cleanly without retry and refreshes policy', async () => {
    const policyState: ActivityLedgerPolicy = {
      policy_epoch: 5,
      paused: false,
      disabled_domains: [],
      disabled_targets: [],
      delete_fences_count: 1,
      updated_at: 1_796_200_000_000,
    }
    const fake = createFakeRuntime({
      getImpl: async () => ({ ...policyState }),
      postImpl: async (reqPath, body) => {
        if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
          const chunks = body.chunks as ActivityActionChunk[]
          return {
            accepted_chunks: 0,
            deduplicated_chunks: 0,
            rejected_chunks: chunks.length,
            accepted_actions: 0,
            policy_epoch: 5,
            rejected_details: chunks.map((c, idx) => ({
              index: idx,
              chunk_id: c.chunk_id,
              activity_id: c.activity_id,
              reason: 'stale_deleted_fence',
            })),
          }
        }
        return { accepted: 0 }
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime))
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-deleted',
      activityId: 'act_deleted_1',
      activityKind: 'game.round',
      seq: 1,
      kind: 'game.step',
    })).toBe(true)

    const res = await client.flushActivityActions('act_deleted_1')
    expect(res).toEqual({ ok: true, sent: 0, dropped: 1, remaining: 0, retryScheduled: false })
    expect(client.pendingActionCount()).toBe(0)
    await vi.waitFor(() => expect(fake.policyGets.length).toBeGreaterThanOrEqual(1))
    expect(fake.policyGets[0]!.path).toBe(ACTIVITY_LEDGER_POLICY_PATH)
    expect(client.getPolicy().policy_epoch).toBe(5)
  })

  it('Wave A: syncs policy (paused / disabled_domains / disabled_targets), enforces isRecordingAllowed, and resets on account switch', async () => {
    let remotePolicy: ActivityLedgerPolicy = {
      policy_epoch: 2,
      paused: false,
      disabled_domains: ['music'],
      disabled_targets: ['mp-blocked'],
      delete_fences_count: 0,
      updated_at: 1_796_200_000_000,
    }
    const fake = createFakeRuntime({
      initialSession: makeSession(3001),
      getImpl: async () => ({ ...remotePolicy }),
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime))

    // Default enabled before sync
    expect(client.getPolicy().paused).toBe(false)
    expect(client.isRecordingAllowed('miniapp', 'mp-blocked')).toBe(true)

    await client.syncPolicy({ force: true })
    expect(client.getPolicy().policy_epoch).toBe(2)
    expect(client.isRecordingAllowed('music', 'song-1')).toBe(false)
    expect(client.isRecordingAllowed('miniapp', 'mp-blocked')).toBe(false)
    expect(client.isRecordingAllowed('miniapp', 'mp-allowed')).toBe(true)
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-blocked',
      activityId: 'act_1',
      activityKind: 'game.round',
      seq: 1,
      kind: 'game.step',
    })).toBe(false)

    // Global pause blocks everything
    remotePolicy = { ...remotePolicy, policy_epoch: 3, paused: true }
    await client.syncPolicy({ force: true })
    expect(client.isRecordingAllowed('miniapp', 'mp-allowed')).toBe(false)
    expect(client.recordMiniAppActivitySummary({
      extensionId: 'mp-allowed',
      activityId: 'act_2',
      kind: 'game.round',
    })).toBe(false)

    // Account switch resets cached paused policy so User 3002 is NOT blocked by User 3001's pause
    fake.setSession(makeSession(3002))
    expect(client.getPolicy().paused).toBe(false)
    expect(client.getPolicy().policy_epoch).toBe(0)
    expect(client.isRecordingAllowed('miniapp', 'mp-allowed')).toBe(true)
  })

  it('Codex R1-F1: aligns sanitizePlainText and computeActionChunkContentHash 1:1 with Go golden vector', async () => {
    expect(sanitizePlainText('<b>jump</b> <script>x</script>  ok', 240)).toBe('jump ok')
    expect(sanitizePlainText('<i>hi</i> <style>body{}</style> <!--c--> a&b>c', 128)).toBe('hi a&b>c')
    expect(sanitizePlainText('a\u0000b\uFFFDc\t\n  d', 128)).toBe('abc d')
    // Rune-based truncation (surrogate-pair emojis count as 1 rune each, matching Go utf8.RuneCountInString)
    expect(sanitizePlainText('🚀'.repeat(5), 3)).toBe('🚀'.repeat(3))

    // Exact cross-language golden hash verified against Go `activityledger.ComputeActionChunkContentHash`
    // over canonical JSON:
    // [{"kind":"game.jump","metrics":{"a_num":42,"m_bool":true,"z_str":"hi a&b>c"},"occurred_at":1796100001000,"seq":1,"summary":"jump ok","tags":["tag1","a&b"]},{"action_key":"r1:2","duration_ms":250,"kind":"game.score","occurred_at":1796100002000,"seq":2}]
    const GO_GOLDEN_SHA256 = '4873932f3df231dcc4c2f22acdffd7ee3672d2d99a010408f76eb01caff922c9'
    const directHash = computeActionChunkContentHash([
      {
        seq: 1,
        action_key: '',
        kind: 'game.jump',
        occurred_at: 1_796_100_001_000,
        duration_ms: 0,
        summary: '<b>jump</b> <script>x</script>  ok',
        metrics: {
          z_str: '<i>hi</i> <style>body{}</style> <!--c--> a&b>c',
          a_num: 42,
          m_bool: true,
        },
        tags: ['<b>tag1</b>', '  ', 'tag1', 'a&b'],
      },
      {
        seq: 2,
        action_key: 'r1:2',
        kind: 'game.score',
        occurred_at: 1_796_100_002_000,
        duration_ms: 250,
        summary: '',
        metrics: {},
        tags: [],
      },
    ])
    expect(directHash).toBe(GO_GOLDEN_SHA256)

    // Lexicographical key sorting for numeric-like keys ("10" < "2", matching Go encoding/json map sort)
    expect(computeActionChunkContentHash([
      { seq: 1, kind: 'k', occurred_at: 1, metrics: { '2': 2, '10': 10 } },
    ])).toBe(computeActionChunkContentHash([
      { seq: 1, kind: 'k', occurred_at: 1, metrics: { '10': 10, '2': 2 } },
    ]))

    // End-to-end recordMiniAppActivityAction omits duration_ms: 0, sanitizes HTML, and emits the exact Go golden hash
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime))
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-golden',
      activityId: 'act_golden',
      activityKind: 'game.round',
      seq: 1,
      actionKey: '',
      kind: 'game.jump',
      occurredAt: 1_796_100_001_000,
      durationMs: 0,
      summary: '<b>jump</b> <script>x</script>  ok',
      metrics: {
        z_str: '<i>hi</i> <style>body{}</style> <!--c--> a&b>c',
        a_num: 42,
        m_bool: true,
      },
      tags: ['<b>tag1</b>', '  ', 'tag1', 'a&b'],
    })).toBe(true)
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-golden',
      activityId: 'act_golden',
      activityKind: 'game.round',
      seq: 2,
      actionKey: 'r1:2',
      kind: 'game.score',
      occurredAt: 1_796_100_002_000,
      durationMs: 250,
      summary: '',
      metrics: {},
      tags: [],
    })).toBe(true)

    await client.flushActivityActions('act_golden')
    expect(fake.sentChunks).toHaveLength(1)
    const deliveredChunk = fake.sentChunks[0]!.chunks[0]!
    expect(deliveredChunk.content_hash).toBe(GO_GOLDEN_SHA256)
    expect(Object.prototype.hasOwnProperty.call(deliveredChunk.actions[0]!, 'duration_ms')).toBe(false)
    expect(deliveredChunk.actions[0]!.summary).toBe('jump ok')
    expect(deliveredChunk.actions[0]!.metrics).toEqual({
      z_str: 'hi a&b>c',
      a_num: 42,
      m_bool: true,
    })
    expect(deliveredChunk.actions[0]!.tags).toEqual(['tag1', 'a&b'])
    expect(deliveredChunk.actions[1]!.duration_ms).toBe(250)
  })

  it('Codex R1-F2: caps POST /action-chunks request body <= 256 KiB and split-retries multi-chunk batches on 413 preserving chunk_id/content_hash', async () => {
    // Part 1: 6 large chunks (240 actions totaling ~345 KiB) MUST split into multiple HTTP requests each <= 256 KiB with 0 drops
    const requestByteSizes: number[] = []
    const fake = createFakeRuntime({
      postImpl: async (reqPath, body) => {
        if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
          const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8')
          requestByteSizes.push(bytes)
          if (bytes > 256 * 1024) {
            throw new ArkmePluginError('arkme-http-error', 'HTTP 413 Payload Too Large', false, 502, { upstreamStatus: 413 })
          }
          const chunks = body.chunks as ActivityActionChunk[]
          return {
            accepted_chunks: chunks.length,
            accepted_actions: chunks.reduce((sum, c) => sum + c.actions.length, 0),
          }
        }
        return { accepted: 0 }
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      actionFlushThreshold: 10_000, // buffer locally until explicit flush
    }))
    const heavyMetrics: Record<string, string> = {}
    for (let k = 0; k < 11; k += 1) {
      heavyMetrics[`metric_field_${k}`] = 'v'.repeat(100)
    }
    // 6 activities * 40 actions each = 240 actions (~57 KiB per chunk, ~345 KiB total)
    for (let c = 0; c < 6; c += 1) {
      for (let seq = 1; seq <= 40; seq += 1) {
        expect(client.recordMiniAppActivityAction({
          extensionId: 'mp-heavy',
          activityId: `act_heavy_${c}`,
          activityKind: 'game.round',
          seq,
          actionKey: `c${c}:s${seq}`,
          kind: 'game.move',
          summary: `chunk ${c} step ${seq}`,
          metrics: heavyMetrics,
        })).toBe(true)
      }
    }

    const res = await client.flushActivityActions()
    expect(res).toEqual({ ok: true, sent: 240, dropped: 0, remaining: 0, retryScheduled: false })
    expect(requestByteSizes.length).toBeGreaterThanOrEqual(2)
    const totalPayloadBytes = requestByteSizes.reduce((s, n) => s + n, 0)
    expect(totalPayloadBytes).toBeGreaterThan(256 * 1024)
    for (const bytes of requestByteSizes) {
      expect(bytes).toBeLessThanOrEqual(ACTIVITY_LEDGER_MAX_ACTION_REQUEST_BYTES)
      expect(bytes).toBeLessThanOrEqual(256 * 1024)
    }
    const deliveredActions = fake.sentChunks.flatMap(b => b.chunks).reduce((s, c) => s + c.actions.length, 0)
    expect(deliveredActions).toBe(240)

    // Part 2: Upstream 413 on a multi-chunk batch MUST split-retry while preserving original immutable chunk_id & content_hash
    const initialByActivity = new Map<string, { chunk_id: string; content_hash: string }>()
    let rejectedMultiCount = 0
    const splitFake = createFakeRuntime({
      postImpl: async (reqPath, body) => {
        if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
          const chunks = body.chunks as ActivityActionChunk[]
          for (const chunk of chunks) {
            const prev = initialByActivity.get(chunk.activity_id)
            if (prev) {
              expect(chunk.chunk_id).toBe(prev.chunk_id)
              expect(chunk.content_hash).toBe(prev.content_hash)
            } else {
              initialByActivity.set(chunk.activity_id, {
                chunk_id: chunk.chunk_id,
                content_hash: chunk.content_hash,
              })
            }
          }
          if (chunks.length > 1) {
            rejectedMultiCount += 1
            throw new ArkmePluginError('arkme-http-error', 'HTTP 413 Payload Too Large', false, 502, { upstreamStatus: 413 })
          }
          return { accepted_chunks: 1, accepted_actions: chunks[0]!.actions.length }
        }
        return { accepted: 0 }
      },
    })
    const splitClient = trackClient(new ActivityLedgerClient(splitFake.runtime, { actionFlushThreshold: 100 }))
    for (let i = 0; i < 4; i += 1) {
      expect(splitClient.recordMiniAppActivityAction({
        extensionId: 'mp-split',
        activityId: `act_split_${i}`,
        activityKind: 'game.round',
        seq: 1,
        kind: 'game.step',
      })).toBe(true)
    }
    const splitRes = await splitClient.flushActivityActions()
    expect(splitRes).toEqual({ ok: true, sent: 4, dropped: 0, remaining: 0, retryScheduled: false })
    expect(rejectedMultiCount).toBeGreaterThanOrEqual(2)
    expect(splitFake.sentChunks).toHaveLength(4)
  })

  it('Codex R1-F3: refreshes policy after TTL expiry even while paused or target-disabled and resumes recording', async () => {
    let remotePolicy: ActivityLedgerPolicy = {
      policy_epoch: 1,
      paused: true,
      disabled_domains: [],
      disabled_targets: [],
      delete_fences_count: 0,
      updated_at: 1_796_200_000_000,
    }
    const fake = createFakeRuntime({
      initialSession: makeSession(3101),
      getImpl: async () => ({ ...remotePolicy }),
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, { policyTtlMs: 0 }))

    // Cache paused=true
    await client.syncPolicy({ force: true })
    expect(client.getPolicy().paused).toBe(true)
    expect(client.isRecordingAllowed('miniapp', 'mp-resume')).toBe(false)
    const callsBeforeFlip = fake.policyGets.length
    expect(callsBeforeFlip).toBeGreaterThanOrEqual(1)

    // Unpause remotely while client is currently paused -> checking/recording triggers refresh and resumes!
    remotePolicy = { ...remotePolicy, policy_epoch: 2, paused: false }
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-resume',
      activityId: 'act_blocked_while_stale',
      activityKind: 'game.round',
      seq: 1,
      kind: 'game.step',
    })).toBe(false)

    await vi.waitFor(() => expect(client.getPolicy().paused).toBe(false))
    expect(fake.policyGets.length).toBeGreaterThanOrEqual(callsBeforeFlip + 1)
    expect(client.getPolicy().policy_epoch).toBe(2)
    expect(client.isRecordingAllowed('miniapp', 'mp-resume')).toBe(true)
    expect(client.recordMiniAppActivityAction({
      extensionId: 'mp-resume',
      activityId: 'act_resumed',
      activityKind: 'game.round',
      seq: 1,
      kind: 'game.step',
    })).toBe(true)
    expect(client.recordMiniAppActivitySummary({
      extensionId: 'mp-resume',
      activityId: 'act_resumed',
      kind: 'game.round',
    })).toBe(true)

    // Same recovery from disabled_targets -> enabled
    remotePolicy = { ...remotePolicy, policy_epoch: 3, disabled_targets: ['mp-resume'] }
    await client.syncPolicy({ force: true })
    expect(client.isRecordingAllowed('miniapp', 'mp-resume')).toBe(false)
    remotePolicy = { ...remotePolicy, policy_epoch: 4, disabled_targets: [] }
    expect(client.isRecordingAllowed('miniapp', 'mp-resume')).toBe(false)
    await vi.waitFor(() => expect(client.getPolicy().disabled_targets).toEqual([]))
    expect(client.isRecordingAllowed('miniapp', 'mp-resume')).toBe(true)
  })

  it('Codex R2-F2: splits &-heavy action chunks early to stay <= 64 KiB under Go json.Marshal HTML escaping while keeping unescaped content_hash', async () => {
    const fake = createFakeRuntime()
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      actionFlushThreshold: 10_000, // isolate chunk-byte splitting from count threshold
    }))

    // Each action has ~660 bytes in plain JS JSON, but ~2,150 bytes in Go `json.Marshal`
    // because `&` escapes to 6-byte `\u0026` (+5 bytes each). 45 actions are ~30 KiB in JS
    // (< 64 KiB), yet ~97 KiB in Go (> 64 KiB) — MUST split into >= 2 chunks automatically!
    const ampSummary = 's&'.repeat(120) // 240 runes, 120 `&`
    const ampMetrics = {
      m1: 'a&'.repeat(40),
      m2: 'b&'.repeat(40),
      m3: 'c&'.repeat(40),
      m4: 'd&'.repeat(40),
    }
    for (let seq = 1; seq <= 45; seq += 1) {
      expect(client.recordMiniAppActivityAction({
        extensionId: 'mp-amp-escape',
        activityId: 'act_amp_1',
        activityKind: 'game.round',
        seq,
        kind: 'game.move',
        summary: ampSummary,
        metrics: ampMetrics,
      })).toBe(true)
    }

    const res = await client.flushActivityActions('act_amp_1')
    expect(res).toEqual({ ok: true, sent: 45, dropped: 0, remaining: 0, retryScheduled: false })
    const allChunks = fake.sentChunks.flatMap(b => b.chunks)
    expect(allChunks.length).toBeGreaterThanOrEqual(2)

    let totalActions = 0
    for (const chunk of allChunks) {
      totalActions += chunk.actions.length
      // Every chunk fits within Go's 64 KiB json.Marshal limit (HTML-escaped `&`, `<`, `>`, `\u2028`, `\u2029`)
      expect(goCompatibleJsonByteLength(chunk)).toBeLessThanOrEqual(ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES)
      // Content hash remains unescaped per Go SetEscapeHTML(false)
      expect(chunk.content_hash).toBe(computeActionChunkContentHash(chunk.actions))
    }
    expect(totalActions).toBe(45)
    // Verify the combined 45 actions WOULD have exceeded Go's 64 KiB budget if unsplit
    const unsplitCombined = { ...allChunks[0]!, actions: allChunks.flatMap(c => c.actions) }
    expect(Buffer.byteLength(JSON.stringify(unsplitCombined), 'utf8')).toBeLessThan(ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES)
    expect(goCompatibleJsonByteLength(unsplitCombined)).toBeGreaterThan(ACTIVITY_LEDGER_MAX_ACTION_CHUNK_BYTES)
  })

  it('Codex R2-F3: respects policy sync TTL after initial GET /policy failure and refreshes on TTL expiry or account switch', async () => {
    let nowMs = 1_796_300_000_000
    let shouldFail = true
    const fake = createFakeRuntime({
      initialSession: makeSession(4101),
      getImpl: async (_path, session) => {
        if (shouldFail) {
          throw new ArkmePluginError('arkme-http-error', 'HTTP 503', true, 502, { upstreamStatus: 503 })
        }
        return {
          policy_epoch: session.userId === 4102 ? 7 : 2,
          paused: false,
          disabled_domains: [],
          disabled_targets: [],
          delete_fences_count: 0,
          updated_at: nowMs,
        }
      },
    })
    const client = trackClient(new ActivityLedgerClient(fake.runtime, {
      policyTtlMs: 60_000,
      now: () => nowMs,
    }))

    // Cold initialization & account scope setup with an empty queue MUST NOT fire unsolicited GET /policy requests.
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.policyGets).toHaveLength(0)

    // First isRecordingAllowed() lazily initiates GET /policy (which fails cleanly with 503).
    expect(client.isRecordingAllowed('miniapp', 'mp-init')).toBe(true)
    await vi.waitFor(() => expect(fake.policyGets).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.policyGets).toHaveLength(1)

    // 6 rapid isRecordingAllowed() calls within the 60s TTL MUST NOT trigger extra GET /policy calls!
    for (let i = 0; i < 6; i += 1) {
      nowMs += 1_000
      expect(client.isRecordingAllowed('miniapp', `mp-rapid-${i}`)).toBe(true)
      await Promise.resolve()
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.policyGets).toHaveLength(1)

    // Once TTL elapses, next isRecordingAllowed() retries GET /policy and succeeds!
    shouldFail = false
    nowMs += 60_000
    expect(client.isRecordingAllowed('miniapp', 'mp-after-ttl')).toBe(true)
    await vi.waitFor(() => expect(fake.policyGets).toHaveLength(2))
    await vi.waitFor(() => expect(client.getPolicy().policy_epoch).toBe(2))

    // Switching account resets policy without unsolicited network traffic; next recording check immediately bypasses TTL.
    fake.setSession(makeSession(4102))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.policyGets).toHaveLength(2)
    expect(client.isRecordingAllowed('miniapp', 'mp-new-user')).toBe(true)
    await vi.waitFor(() => expect(fake.policyGets).toHaveLength(3))
    await vi.waitFor(() => expect(client.getPolicy().policy_epoch).toBe(7))
  })
})
