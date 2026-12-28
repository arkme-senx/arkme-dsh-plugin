import { describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../src/arkme-service.js'
import { CallPresenceStore } from '../src/client/call-presence-store.js'
import { ARKME_PRESENCE_TTL_MS } from '../src/presence.js'
import type { ArkmeConfig } from '../src/config.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import type { ArkmeStateStore } from '../src/state-store.js'
import { createHash, createHmac } from 'node:crypto'

const config: ArkmeConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  chatBaseUrl: 'https://chat.test',
  recordBaseUrl: 'https://record.test',
  dataBaseUrl: 'https://data.test',
  fileBaseUrl: 'https://file.test',
  audioBaseUrl: 'https://audio.test',
  webrtcBaseUrl: 'https://webrtc.test',
  intelligentBaseUrl: 'https://intelligent.test',
  worldBaseUrl: 'https://world.test',
  teamBaseUrl: 'https://team.test',
  extensionPublishBaseUrl: 'https://extension.test',
  dshBaseUrl: 'https://dsh.test',
  camelliaBaseUrl: 'https://camellia.test',
  docsBaseUrl: 'https://docs.test',
  requestTimeoutMs: 5000,
} as unknown as ArkmeConfig

class MemorySessionStore implements ArkmeSessionStore {
  session: ArkmeSessionCredentials | null = null
  async read(): Promise<ArkmeSessionCredentials | null> { return this.session }
  async write(session: ArkmeSessionCredentials): Promise<void> { this.session = session }
  async clear(): Promise<void> { this.session = null }
}

class MemoryStateStore implements ArkmeStateStore {
  private values = new Map<string, string>()
  private profile: unknown = null
  private revisionValue = 0
  async uniqueCode(): Promise<string> { return 'dsh-device-1' }
  async revision(): Promise<number> { return this.revisionValue }
  async cacheProfile(_userId: number, profile: unknown) {
    this.profile = profile
    this.revisionValue += 1
    return { profile, cachedAtMillis: 1, revision: this.revisionValue }
  }
  async cachedProfile() {
    return { profile: this.profile, cachedAtMillis: this.profile === null ? 0 : 1, revision: this.revisionValue }
  }
  async clearProfile(): Promise<void> { this.profile = null }
  async read<T>(key: string): Promise<T | null> {
    const raw = this.values.get(key)
    return raw === undefined ? null : JSON.parse(raw) as T
  }
  async write<T>(key: string, value: T): Promise<void> {
    this.values.set(key, JSON.stringify(value))
  }
  async delete(key: string): Promise<void> {
    this.values.delete(key)
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sourceRefFor(
  kind: 'private_chat',
  ownerRef: string,
  displayName: string,
  userId = 10001,
): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    userId,
    kind,
    ownerRef,
    displayName,
  }), 'utf8').toString('base64url')
  const signature = createHmac('sha256', 'dsh-device-1').update(payload).digest('base64url')
  return `arkme-source-v1.${payload}.${signature}`
}

describe('Arko call start & Call Hub presence', () => {
  it('blocks prepareOutgoingCall before create-room when precheck returns can_call=false', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    const calledUrls: string[] = []
    const service = new ArkmeService(config, sessions, state, async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.endsWith('/api/v1/chats/detail')) return json({
        code: 200,
        data: {
          session: { chat_session_uid: 'chat-private-1', session_kind: 1 },
          private_counterpart: { user_id: 20002, display_name_snapshot: '小林' },
          private_supplement: { remark: '小林' },
        },
      })
      if (url.endsWith('/api/v1/auth/get-user-info')) return json({
        code: 200,
        data: { user_id: 10001, nick_name: '我', head_img: '' },
      })
      if (url.endsWith('/api/v1/auth/get-public-users-by-ids')) return json({
        code: 200,
        data: { items: [{ user_id: 20002, nick_name: '小林', head_img: '' }] },
      })
      if (url.endsWith('/api/v1/trtc/credentials')) return json({
        code: 200,
        data: { sdk_app_id: 1400001, user_id: 'me__c1', user_sig: 'sig' },
      })
      if (url.endsWith('/api/v1/trtc/create-room/precheck')) return json({
        code: 200,
        data: { items: [{ user_id: 20002, can_call: false, message: '对方暂未开通通话能力' }] },
      })
      if (url.endsWith('/api/v1/trtc/create-room')) {
        throw new Error('create-room must NOT be called after precheck rejection')
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const sourceRef = sourceRefFor('private_chat', 'chat-private-1', '小林', 10001)
    await expect(service.prepareOutgoingCall({
      sourceRef,
      mediaType: 'audio',
      callRequestId: 'req-precheck-block',
    })).rejects.toThrow('对方暂未开通通话能力')
    expect(calledUrls.some(url => url.endsWith('/api/v1/trtc/create-room'))).toBe(false)
  })

  it('executeArkoCallStartPolicy enforces schema, privacy lock, and direct-chat boundaries before dialing', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    let detailPayload: Record<string, unknown> = {}
    const submittedResults: Array<Record<string, unknown>> = []

    const service = new ArkmeService(config, sessions, state, async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/detail')) return json({ code: 200, data: detailPayload })
      if (url.endsWith('/api/v1/agent/runs/client-action/result')) {
        submittedResults.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        return json({ code: 200, data: { ok: true } })
      }
      throw new Error(`unexpected URL ${url}`)
    })

    // 1. Privacy locked chat is rejected with status=privacy_locked
    detailPayload = {
      session: { chat_session_uid: 'chat-locked-1', session_kind: 1 },
      policy: { privacy_state: 2 },
      privacy_locked: true,
      private_counterpart: { user_id: 20002, display_name_snapshot: '张三' },
    }
    const lockedRes = await service.arkoStartCallAction({
      sessionId: 1,
      assistantMsgId: 2,
      runUid: 'run-1',
      actionUid: 'act-locked-1',
      toolCallId: 'tc-1',
      toolName: 'start_call',
      clientActionKind: 'client.call.start.v1',
      policy: { schema: 'arkme.call_start.v1', chat_session_uid: 'chat-locked-1', media_type: 'audio', target_name: '张三' },
    })
    expect(lockedRes).toEqual({ ok: true, status: 'privacy_locked' })
    expect(submittedResults.at(-1)?.client_result).toMatchObject({
      status: 'privacy_locked',
      chat_session_uid: 'chat-locked-1',
      media_type: 'audio',
    })

    // 2. Group chat (session_kind=2) is rejected as invalid_target
    detailPayload = {
      session: { chat_session_uid: 'group-1', session_kind: 2 },
      policy: { privacy_state: 0 },
    }
    const groupRes = await service.arkoStartCallAction({
      sessionId: 1,
      assistantMsgId: 3,
      runUid: 'run-2',
      actionUid: 'act-group-1',
      toolCallId: 'tc-2',
      toolName: 'start_call',
      clientActionKind: 'client.call.start.v1',
      policy: { schema: 'arkme.call_start.v1', chat_session_uid: 'group-1', media_type: 'video', target_name: '项目群' },
    })
    expect(groupRes).toEqual({ ok: true, status: 'failed' })
    expect(submittedResults.at(-1)?.client_result).toMatchObject({
      status: 'failed',
      code: 'invalid_target',
      chat_session_uid: 'group-1',
    })

    // 3. Duplicate actionUid is deduped without re-executing
    const dupRes = await service.arkoStartCallAction({
      sessionId: 1,
      assistantMsgId: 3,
      runUid: 'run-2',
      actionUid: 'act-group-1',
      toolCallId: 'tc-2',
      toolName: 'start_call',
      clientActionKind: 'client.call.start.v1',
      policy: { schema: 'arkme.call_start.v1', chat_session_uid: 'group-1', media_type: 'video', target_name: '项目群' },
    })
    expect(dupRes).toEqual({ ok: true, status: 'deduped' })
  })

  it('callsPresenceBatch resolves sealed presenceRefs, rejects raw/foreign refs, and respects display_mode=off', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    let displayMode = 'full'
    const batchBodies: Array<Record<string, unknown>> = []

    const service = new ArkmeService(config, sessions, state, async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/presence/batch-get')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        batchBodies.push(body)
        if (displayMode === 'off') {
          return json({ code: 200, data: { display_mode: 'off', items: {} } })
        }
        return json({
          code: 200,
          data: {
            display_mode: 'full',
            items: [
              { user_id: 20002, tier: 'online', activity_bucket: 'now' },
              { user_id: 20003, tier: 'push_reachable', activity_bucket: 'today' },
              { user_id: 20004, tier: 'uncertain', activity_bucket: 'none' },
            ],
          },
        })
      }
      if (url.endsWith('/api/v1/call/history-aggregate') || url.endsWith('/api/v1/calls/history') || url.includes('/api/v1/trtc/call-history')) {
        return json({
          code: 200,
          data: {
            items: [
              {
                room_id: 'r1',
                peer_user_id: 20002,
                peer_display_name: '张三',
                call_media_type: 0,
                started_at: 1730000000000,
                duration_seconds: 30,
              },
            ],
            recent_contacts: [
              { user_id: 20002, display_name: '张三' },
              { user_id: 20003, display_name: '李四' },
              { user_id: 20004, display_name: '王五' },
            ],
            has_more: false,
          },
        })
      }
      if (url.endsWith('/api/v1/trtc/recent-contacts')) {
        return json({ code: 200, data: { contact_user_ids: [20002, 20003, 20004] } })
      }
      if (url.endsWith('/api/v1/auth/get-public-users-by-ids')) {
        return json({ code: 200, data: { items: [] } })
      }
      if (url.endsWith('/api/v1/chats/list')) {
        return json({ code: 200, data: { items: [], has_more: false } })
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const page = await service.listCallHistory({ limit: 20, includeRecentContacts: true })
    const refs = (page.recentContacts ?? []).map(c => c.presenceRef).filter((v): v is string => Boolean(v))
    expect(refs).toHaveLength(3)
    expect(page.items[0]?.peerPresenceRef).toMatch(/^arkme-call-presence-v1\./)

    const batch = await service.callsPresenceBatch(refs)
    expect(batch.displayMode).toBe('full')
    expect(batch.items[refs[0]!]).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(batch.items[refs[1]!]).toEqual({ tier: 'push_reachable', activityBucket: 'today' })
    expect(batch.items[refs[2]!]).toBeUndefined()
    expect(batchBodies[0]).toEqual({ user_ids: [20002, 20003, 20004] })

    // Raw unsealed user_id must be rejected
    await expect(service.callsPresenceBatch(['20002'])).rejects.toThrow()

    // display_mode=off returns empty items
    displayMode = 'off'
    const offBatch = await service.callsPresenceBatch(refs)
    expect(offBatch.displayMode).toBe('off')
    expect(offBatch.items).toEqual({})

    // Cross-account sealed ref must be rejected
    sessions.session = { userId: 99999, accessToken: 'access2', refreshToken: 'refresh2' }
    await expect(service.callsPresenceBatch([refs[0]!])).rejects.toThrow()
  })

  it('CallPresenceStore enforces 60s TTL, background/account clearing, and authoritative override over fallback', async () => {
    let now = 1_000_000
    let mode = 'full'
    let serverItems: Record<string, { tier: 'online' | 'push_reachable' | 'uncertain'; activityBucket: 'now' | 'today' | 'none' }> = {
      'ref-a': { tier: 'online', activityBucket: 'now' },
      'ref-b': { tier: 'push_reachable', activityBucket: 'today' },
    }
    const fetchBatch = vi.fn(async () => ({
      displayMode: mode,
      items: mode === 'off' ? {} : serverItems,
      failedRefs: [],
    }))
    const store = new CallPresenceStore({ fetchBatch, now: () => now })
    const fallbackOnline = { tier: 'online' as const, activityBucket: 'now' as const }

    store.setTargets('test:11', ['ref-a', 'ref-b', 'ref-c'], true)
    await Promise.resolve()
    await Promise.resolve()

    expect(store.resolve('test:11', 'ref-a', undefined)).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(store.resolve('test:11', 'ref-b', undefined)).toEqual({ tier: 'push_reachable', activityBucket: 'today' })
    // ref-c was authoritatively absent from server batch -> must NOT fall back to stale fallbackOnline!
    expect(store.resolve('test:11', 'ref-c', fallbackOnline)).toBeUndefined()
    // Unknown ref not yet polled uses fallback
    expect(store.resolve('test:11', 'ref-unpolled', fallbackOnline)).toEqual(fallbackOnline)

    // After 60s TTL, cached entry expires
    now += ARKME_PRESENCE_TTL_MS + 1
    expect(store.get('test:11', 'ref-a')).toBeUndefined()

    // display_mode=off clears cache and overrides fallback
    mode = 'off'
    store.setTargets('test:11', ['ref-a'], true)
    await Promise.resolve()
    await Promise.resolve()
    expect(store.isDisabled('test:11')).toBe(true)
    expect(store.resolve('test:11', 'ref-unpolled', fallbackOnline)).toBeUndefined()

    // Account switch resets disabled flag and clears prior account state
    mode = 'full'
    serverItems = { 'ref-x': { tier: 'online', activityBucket: 'now' } }
    store.setTargets('test:22', ['ref-x'], true)
    await Promise.resolve()
    await Promise.resolve()
    expect(store.isDisabled('test:22')).toBe(false)
    expect(store.resolve('test:22', 'ref-x', undefined)).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(store.resolve('test:11', 'ref-a', undefined)).toBeUndefined()

    // Background immediately clears cache, and returning to foreground immediately restores polling
    store.setForeground(false)
    expect(store.resolve('test:22', 'ref-x', fallbackOnline, now)).toBeUndefined()
    const callsBeforeForeground = fetchBatch.mock.calls.length
    store.setForeground(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchBatch.mock.calls.length).toBeGreaterThan(callsBeforeForeground)
    expect(store.resolve('test:22', 'ref-x', undefined)).toEqual({ tier: 'online', activityBucket: 'now' })

    // Authoritatively absent ref NEVER resurrects stale fallback even after 60s TTL expires
    const absentStore = new CallPresenceStore({
      fetchBatch: vi.fn(async () => ({ displayMode: 'full', items: {}, failedRefs: [] })),
      now: () => now,
    })
    absentStore.setTargets('test:33', ['ref-absent'], true)
    await Promise.resolve()
    await Promise.resolve()
    now += ARKME_PRESENCE_TTL_MS + 5_000
    expect(absentStore.resolve('test:33', 'ref-absent', fallbackOnline, now)).toBeUndefined()

    // Deactivate during an in-flight fetch never wedges inFlight on reactivate, and new refs while in-flight trigger pendingRefresh
    let releaseFirst!: () => void
    let fetchCalls = 0
    const asyncStore = new CallPresenceStore({
      fetchBatch: vi.fn(async (refs) => {
        fetchCalls += 1
        if (fetchCalls === 1) {
          await new Promise<void>(resolve => { releaseFirst = resolve })
        }
        return {
          displayMode: 'full',
          items: Object.fromEntries(refs.map(r => [r, { tier: 'online' as const, activityBucket: 'now' as const }])),
          failedRefs: [],
        }
      }),
      now: () => now,
    })
    const c1 = Symbol('c1')
    const c2 = Symbol('c2')
    asyncStore.registerConsumer('test:44', c1, ['ref-1'])
    expect(fetchCalls).toBe(1)
    // Deactivate while fetch #1 is still in-flight, then reactivate -> must trigger fetch #2 immediately!
    asyncStore.unregisterConsumer(c1)
    releaseFirst()
    await Promise.resolve()
    await Promise.resolve()
    asyncStore.registerConsumer('test:44', c2, ['ref-2'])
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchCalls).toBe(2)
    expect(asyncStore.resolve('test:44', 'ref-2', undefined)).toEqual({ tier: 'online', activityBucket: 'now' })
    asyncStore.unregisterConsumer(c2)
    expect(createHash('sha256').update('ok').digest('hex')).toBeTruthy()
  })

  it('arkoStartCallAction never re-executes policy when client-action report fails and replays exact resultUid', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    let chatDetailCalls = 0
    let submitCalls = 0
    const seenResultUids: string[] = []
    let failSubmit = true

    const service = new ArkmeService(config, sessions, state, async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/detail')) {
        chatDetailCalls += 1
        return json({
          code: 200,
          data: {
            session: { chat_session_uid: 'chat-locked-replay', session_kind: 1 },
            policy: { privacy_state: 2 },
            privacy_locked: true,
          },
        })
      }
      if (url.endsWith('/api/v1/agent/runs/client-action/result')) {
        submitCalls += 1
        const body = JSON.parse(String(init?.body ?? '{}')) as { result_uid?: string }
        if (body.result_uid) seenResultUids.push(body.result_uid)
        if (failSubmit) return json({ code: 500, msg: 'transient' }, 500)
        return json({ code: 200, data: { ok: true } })
      }
      throw new Error(`unexpected URL ${url}`)
    })

    // First attempt: policy executes once, 1st submit fails, abort before retries to stay fast
    const ac = new AbortController()
    const firstPromise = service.arkoStartCallAction({
      sessionId: 1,
      assistantMsgId: 2,
      runUid: 'run-replay',
      actionUid: 'act-replay-1',
      toolCallId: 'tc-replay',
      toolName: 'start_call',
      clientActionKind: 'client.call.start.v1',
      policy: { schema: 'arkme.call_start.v1', chat_session_uid: 'chat-locked-replay', media_type: 'audio' },
    }, ac.signal)
    // Let first submit fail and abort retry backoff quickly
    await new Promise(resolve => setTimeout(resolve, 40))
    ac.abort()
    const first = await firstPromise
    expect(first).toEqual({ ok: false, status: 'privacy_locked' })
    expect(chatDetailCalls).toBe(1)
    expect(submitCalls).toBe(1)

    // Second attempt after network recovers: MUST NOT re-call chats/detail, MUST replay exact result_uid
    failSubmit = false
    const second = await service.arkoStartCallAction({
      sessionId: 1,
      assistantMsgId: 2,
      runUid: 'run-replay',
      actionUid: 'act-replay-1',
      toolCallId: 'tc-replay',
      toolName: 'start_call',
      clientActionKind: 'client.call.start.v1',
      policy: { schema: 'arkme.call_start.v1', chat_session_uid: 'chat-locked-replay', media_type: 'audio' },
    })
    expect(second).toEqual({ ok: true, status: 'privacy_locked' })
    expect(chatDetailCalls).toBe(1)
    expect(seenResultUids).toHaveLength(2)
    expect(seenResultUids[0]).toBe(seenResultUids[1])
  })

  it('callsPresenceBatch chunks >100 unique refs and isolates partial chunk failures', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    const chunkSizes: number[] = []
    let batchIndex = 0
    const recentContacts = Array.from({ length: 105 }, (_, i) => ({ user_id: 30001 + i, display_name: `用户${i}` }))

    const service = new ArkmeService(config, sessions, state, async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/v1/call/history-aggregate')) {
        return json({ code: 200, data: { items: [], recent_contacts: recentContacts, has_more: false } })
      }
      if (url.endsWith('/api/v1/auth/get-public-users-by-ids')) {
        return json({ code: 200, data: { items: [] } })
      }
      if (url.endsWith('/api/v1/chats/list')) {
        return json({ code: 200, data: { items: [], has_more: false } })
      }
      if (url.endsWith('/api/v1/chats/presence/batch-get')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { user_ids: number[] }
        chunkSizes.push(body.user_ids.length)
        batchIndex += 1
        if (batchIndex === 1) {
          return json({ code: 500, msg: 'first chunk error' }, 500)
        }
        return json({
          code: 200,
          data: {
            display_mode: 'full',
            items: body.user_ids.map(uid => ({ user_id: uid, tier: 'online', activity_bucket: 'now' })),
          },
        })
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const page = await service.listCallHistory({ limit: 10, includeRecentContacts: true })
    const refs = (page.recentContacts ?? []).map(c => c.presenceRef).filter((v): v is string => Boolean(v))
    expect(refs).toHaveLength(105)

    const result = await service.callsPresenceBatch(refs)
    expect(chunkSizes).toEqual([100, 5])
    expect(result.failedRefs).toHaveLength(100)
    expect(Object.keys(result.items)).toHaveLength(5)

    // Mixed valid + single invalid ref isolates the bad ref into failedRefs without failing the whole batch
    const freshService = new ArkmeService(config, sessions, state, async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/presence/batch-get')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { user_ids: number[] }
        return json({
          code: 200,
          data: {
            display_mode: 'full',
            items: body.user_ids.map(uid => ({ user_id: uid, tier: 'online', activity_bucket: 'now' })),
          },
        })
      }
      throw new Error(`unexpected URL ${url}`)
    })
    const mixed = await freshService.callsPresenceBatch([refs[0]!, 'bad-unsealed-ref'])
    expect(mixed.items[refs[0]!]).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(mixed.failedRefs).toEqual(['bad-unsealed-ref'])
  })

  it('prepareOutgoingCall falls back cleanly to create-room when precheck returns transient 5xx', async () => {
    const sessions = new MemorySessionStore()
    sessions.session = { userId: 10001, accessToken: 'access', refreshToken: 'refresh' }
    const state = new MemoryStateStore()
    const service = new ArkmeService(config, sessions, state, async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/chats/detail')) return json({
        code: 200,
        data: {
          session: { chat_session_uid: 'chat-private-1', session_kind: 1 },
          private_counterpart: { user_id: 20002, display_name_snapshot: '小林' },
        },
      })
      if (url.endsWith('/api/v1/auth/get-user-info')) return json({ code: 200, data: { user_id: 10001, nick_name: '我', head_img: '' } })
      if (url.endsWith('/api/v1/auth/get-public-users-by-ids')) return json({ code: 200, data: { items: [{ user_id: 20002, nick_name: '小林', head_img: '' }] } })
      if (url.endsWith('/api/v1/trtc/credentials')) return json({ code: 200, data: { sdk_app_id: 1400001, user_id: 'me__c1', user_sig: 'sig' } })
      if (url.endsWith('/api/v1/trtc/create-room/precheck')) return json({ code: 500, msg: 'gateway timeout' }, 500)
      if (url.endsWith('/api/v1/trtc/create-room')) return json({
        code: 200,
        data: { room_id: 'room-fallback-1', shared_topic_id: 1, callee_accounts: ['peer__c2'] },
      })
      throw new Error(`unexpected URL ${url}`)
    })
    const res = await service.prepareOutgoingCall({
      sourceRef: sourceRefFor('private_chat', 'chat-private-1', '小林', 10001),
      mediaType: 'audio',
      callRequestId: 'req-precheck-5xx',
    })
    expect(res.call.roomId).toBe('room-fallback-1')
  })
})
