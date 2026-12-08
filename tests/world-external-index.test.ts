import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { arkmeChatConversationPreview } from '../src/message-preview.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import { WorldService } from '../src/services/world-service.js'

const runtimes: ServiceRuntime[] = []
afterEach(() => { runtimes.splice(0).forEach(runtime => runtime.dispose()) })

function createFixture() {
  let userId = 42
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  let settingResponse: Record<string, unknown> = { allow_external_index: true }
  let policyResponse: Record<string, unknown> | undefined
  let batchPolicyResponse: (() => Response) | Record<string, unknown> = {
    allow_external_index: true,
    policies: {},
  }
  let myListItems: Record<string, unknown>[] = [
    { record_uid: 'own-post-1', user_id: 42, nick_name: '我', text_content: '我的公开动态', images: [], videos: [], voices: [], external_index_policy: 'deny' },
    { record_uid: 'own-post-2', user_id: 42, nick_name: '我', text_content: '默认继承动态', images: [], videos: [], voices: [] },
  ]
  let feedItems: Record<string, unknown>[] = [
    { record_uid: 'other-post-1', principal: { kind: 'person', user_id: 99, name: '他人' }, text_content: '他人的动态', images: [], videos: [], voices: [] },
    { record_uid: 'team-post-1', principal: { kind: 'team', team_id: 7, jotmo_id: 'team_7', name: '团队' }, text_content: '团队的动态', images: [], videos: [], voices: [] },
  ]
  let userListItemsByUserId: Record<number, Record<string, unknown>[]> = {
    42: [
      { record_uid: 'own-post-1', user_id: 42, nick_name: '我', text_content: '主页我的动态', images: [], videos: [], voices: [] },
    ],
    99: [
      { record_uid: 'other-post-1', user_id: 99, nick_name: '他人', text_content: '主页他人动态', images: [], videos: [], voices: [] },
    ],
  }
  let readResponseByUid: Record<string, Record<string, unknown>> = {
    'own-post-1': { record_uid: 'own-post-1', principal: { kind: 'person', user_id: 42, name: '我' }, text_content: '我的公开动态', images: [], videos: [], voices: [] },
    'other-post-1': { record_uid: 'other-post-1', principal: { kind: 'person', user_id: 99, name: '他人' }, text_content: '他人的动态', images: [], videos: [], voices: [] },
  }
  let threadItems: Record<string, unknown>[] = [
    { record_uid: 'own-post-1', principal: { kind: 'person', user_id: 42, name: '我' }, text_content: '我的公开动态', images: [], videos: [], voices: [] },
    { record_uid: 'reply-1', parent_record_uid: 'own-post-1', principal: { kind: 'person', user_id: 99, name: '他人' }, text_content: '回复我的动态', images: [], videos: [], voices: [] },
  ]
  const config = {
    environment: 'test',
    worldBaseUrl: 'https://world.test',
    authBaseUrl: 'https://auth.test',
    subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test',
    chatBaseUrl: 'https://chat.test',
    botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test',
    webrtcBaseUrl: 'https://webrtc.test',
    relationBaseUrl: 'https://relation.test',
    intelligentBaseUrl: 'https://intelligent.test',
    audioBaseUrl: 'https://audio.test',
    shareWebsite: 'https://app-test.arkme.ai',
    requestTimeoutMs: 5_000,
    maxTextLength: 20_000,
  } as ArkmeServiceConfig
  let beforeResponse: (() => void) | undefined
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ path, body })
    beforeResponse?.()
    if (path === '/api/v1/public-record/external-index-setting/get') {
      return new Response(JSON.stringify({ code: 200, data: settingResponse }))
    }
    if (path === '/api/v1/public-record/external-index-setting/set') {
      settingResponse = { allow_external_index: body.allow_external_index === true }
      return new Response(JSON.stringify({ code: 200, data: settingResponse }))
    }
    if (path === '/api/v1/public-record/set-external-index-policy') {
      const data = policyResponse ?? {
        record_uid: body.record_uid,
        policy: body.policy,
        allow_external_index: body.policy !== 'deny',
      }
      return new Response(JSON.stringify({ code: 200, data }))
    }
    if (path === '/api/v1/public-record/external-index-policy/get') {
      if (typeof batchPolicyResponse === 'function') return batchPolicyResponse()
      return new Response(JSON.stringify({ code: 200, data: batchPolicyResponse }))
    }
    if (path === '/api/v1/public-record/my-list') {
      return new Response(JSON.stringify({ code: 200, data: { list: myListItems, total: myListItems.length } }))
    }
    if (path === '/api/public/v1/world/query') {
      return new Response(JSON.stringify({ code: 200, data: { items: feedItems, has_more: false } }))
    }
    if (path === '/api/public/v1/public-record/user-list') {
      const targetUserId = Number(body.user_id)
      const list = userListItemsByUserId[targetUserId] ?? []
      return new Response(JSON.stringify({ code: 200, data: { list, total: list.length } }))
    }
    if (path === '/api/public/v1/world/read') {
      const raw = readResponseByUid[String(body.record_uid)]
      if (!raw) return new Response(JSON.stringify({ code: 404, message: 'not found' }), { status: 404 })
      return new Response(JSON.stringify({ code: 200, data: raw }))
    }
    if (path === '/api/public/v1/world/thread') {
      return new Response(JSON.stringify({ code: 200, data: { items: threadItems } }))
    }
    throw new Error(`unexpected path: ${path}`)
  })
  const runtime = new ServiceRuntime(
    config,
    {
      async read() { return { userId, accessToken: 'access', refreshToken: `refresh-${userId}` } },
      async write() {},
      async delete() {},
    },
    { async uniqueCode() { return 'external-index-test-secret' } } as StateStore,
    fetcher,
  )
  runtimes.push(runtime)
  const world = new WorldService(runtime, {} as never, {} as never, {} as never)
  return {
    world,
    calls,
    fetcher,
    setSettingResponse(next: Record<string, unknown>) { settingResponse = next },
    setPolicyResponse(next: Record<string, unknown> | undefined) { policyResponse = next },
    setBatchPolicyResponse(next: (() => Response) | Record<string, unknown>) { batchPolicyResponse = next },
    setMyListItems(next: Record<string, unknown>[]) { myListItems = next },
    setFeedItems(next: Record<string, unknown>[]) { feedItems = next },
    setUserListItems(targetUserId: number, next: Record<string, unknown>[]) { userListItemsByUserId[targetUserId] = next },
    setReadResponse(uid: string, next: Record<string, unknown>) { readResponseByUid[uid] = next },
    setThreadItems(next: Record<string, unknown>[]) { threadItems = next },
    setBeforeResponse(fn: (() => void) | undefined) { beforeResponse = fn },
    changeAccount(next = 99) { userId = next },
  }
}

describe('World external index settings and per-record policy', () => {
  it('reads account external-index setting with default true when omitted', async () => {
    const f = createFixture()
    await expect(f.world.getExternalIndexSetting()).resolves.toEqual({ allow_external_index: true })
    expect(f.calls.at(-1)).toEqual({ path: '/api/v1/public-record/external-index-setting/get', body: {} })

    f.setSettingResponse({ allow_external_index: false })
    await expect(f.world.getExternalIndexSetting()).resolves.toEqual({ allow_external_index: false })

    f.setSettingResponse({})
    await expect(f.world.getExternalIndexSetting()).resolves.toEqual({ allow_external_index: true })
  })

  it('updates account external-index setting via POST /api/v1/public-record/external-index-setting/set', async () => {
    const f = createFixture()
    await expect(f.world.setExternalIndexSetting(false)).resolves.toEqual({ allow_external_index: false })
    expect(f.calls.at(-1)).toEqual({
      path: '/api/v1/public-record/external-index-setting/set',
      body: { allow_external_index: false },
    })

    await expect(f.world.setExternalIndexSetting(true)).resolves.toEqual({ allow_external_index: true })
    expect(f.calls.at(-1)).toEqual({
      path: '/api/v1/public-record/external-index-setting/set',
      body: { allow_external_index: true },
    })
  })

  it('rejects account mismatches and mid-flight account switches on external-index operations', async () => {
    const f = createFixture()
    await expect(f.world.getExternalIndexSetting({ expectedUserId: 99 })).rejects.toMatchObject({ code: 'world-account-changed' })
    await expect(f.world.setExternalIndexSetting(false, { expectedUserId: 99 })).rejects.toMatchObject({ code: 'world-account-changed' })
    await expect(f.world.setRecordExternalIndexPolicy('own-post-1', 'deny', { expectedUserId: 99 })).rejects.toMatchObject({ code: 'world-account-changed' })
    expect(f.calls).toHaveLength(0)

    f.setBeforeResponse(() => { f.changeAccount(99) })
    await expect(f.world.setExternalIndexSetting(false)).rejects.toMatchObject({ code: 'world-account-changed' })
  })

  it('sets per-record external-index policy for deny, allow, and inherit and rejects invalid inputs', async () => {
    const f = createFixture()
    for (const policy of ['deny', 'allow', 'inherit'] as const) {
      f.setPolicyResponse({ record_uid: 'rec-42', policy, allow_external_index: policy !== 'deny' })
      await expect(f.world.setRecordExternalIndexPolicy('rec-42', policy)).resolves.toEqual({
        record_uid: 'rec-42',
        policy,
        allow_external_index: policy !== 'deny',
      })
      expect(f.calls.at(-1)).toEqual({
        path: '/api/v1/public-record/set-external-index-policy',
        body: { record_uid: 'rec-42', policy },
      })
    }

    f.calls.length = 0
    await expect(f.world.setRecordExternalIndexPolicy('', 'deny')).rejects.toMatchObject({ code: 'world-external-index-record-invalid' })
    await expect(f.world.setRecordExternalIndexPolicy('../bad', 'deny')).rejects.toMatchObject({ code: 'world-external-index-record-invalid' })
    await expect(f.world.setRecordExternalIndexPolicy('rec-42', 'invalid' as never)).rejects.toMatchObject({ code: 'world-external-index-policy-invalid' })
    expect(f.calls).toHaveLength(0)
  })

  it('projects isSelf and external_index_policy on my-list and enforces ownership on ref-based mutations', async () => {
    const f = createFixture()
    const mine = await f.world.listMyWorldFeed()
    expect(mine.items[0]).toMatchObject({ isSelf: true, externalIndexPolicy: 'deny' })
    expect(mine.items[1]).toMatchObject({ isSelf: true, externalIndexPolicy: 'inherit' })

    f.setPolicyResponse({ record_uid: 'own-post-1', policy: 'inherit', allow_external_index: false })
    const updated = await f.world.setWorldRecordExternalIndexPolicy(mine.items[0]!.recordRef, 'inherit', { expectedUserId: 42 })
    expect(updated).toEqual({
      recordRef: mine.items[0]!.recordRef,
      policy: 'inherit',
      allow_external_index: false,
    })
    expect(updated).not.toHaveProperty('record_uid')
    expect(f.calls.at(-1)).toEqual({
      path: '/api/v1/public-record/set-external-index-policy',
      body: { record_uid: 'own-post-1', policy: 'inherit' },
    })

    const feed = await f.world.listWorldFeed()
    expect(feed.items[0]?.isSelf).toBeUndefined()
    expect(feed.items[1]?.isSelf).toBeUndefined()
    f.calls.length = 0
    await expect(f.world.setWorldRecordExternalIndexPolicy(feed.items[0]!.recordRef, 'deny')).rejects.toMatchObject({ code: 'world-external-index-forbidden', httpStatus: 403 })
    await expect(f.world.setWorldRecordExternalIndexPolicy(feed.items[1]!.recordRef, 'deny')).rejects.toMatchObject({ code: 'world-external-index-forbidden', httpStatus: 403 })
    expect(f.calls).toHaveLength(0)
  })

  it('dispatches the three external-index operations through host-api with strict validation', async () => {
    const service = {
      worldExternalIndexSetting: vi.fn(async () => ({ allow_external_index: true })),
      setWorldExternalIndexSetting: vi.fn(async () => ({ allow_external_index: false })),
      setWorldRecordExternalIndexPolicy: vi.fn(async () => ({ recordRef: 'ref-1', policy: 'deny', allow_external_index: false })),
    }
    await expect(dispatchArkmeHostOperation(service as never, 'world.external-index-setting.get', { expectedUserId: 42 }))
      .resolves.toEqual({ allow_external_index: true })
    expect(service.worldExternalIndexSetting).toHaveBeenCalledWith(42, undefined)

    await expect(dispatchArkmeHostOperation(service as never, 'world.external-index-setting.set', { allowExternalIndex: false, expectedUserId: 42 }))
      .resolves.toEqual({ allow_external_index: false })
    expect(service.setWorldExternalIndexSetting).toHaveBeenCalledWith(false, 42, undefined)
    await expect(dispatchArkmeHostOperation(service as never, 'world.external-index-setting.set', { allowExternalIndex: 'false' }))
      .rejects.toMatchObject({ code: 'world-external-index-setting-invalid' })

    await expect(dispatchArkmeHostOperation(service as never, 'world.record.external-index-policy.set', { recordRef: 'ref-1', policy: 'deny', expectedUserId: 42 }))
      .resolves.toEqual({ recordRef: 'ref-1', policy: 'deny', allow_external_index: false })
    expect(service.setWorldRecordExternalIndexPolicy).toHaveBeenCalledWith('ref-1', 'deny', 42, undefined)
    await expect(dispatchArkmeHostOperation(service as never, 'world.record.external-index-policy.set', { recordRef: 'ref-1', policy: 'bogus' }))
      .rejects.toMatchObject({ code: 'world-external-index-policy-invalid' })
  })

  it('hydrates own posts externalIndexPolicy and accountAllowExternalIndex across feed, user, detail, and notification reads', async () => {
    const f = createFixture()
    f.setFeedItems([
      { record_uid: 'own-post-1', principal: { kind: 'person', user_id: 42, name: '我' }, text_content: '我的动态 1', images: [], videos: [], voices: [] },
      { record_uid: 'own-post-2', principal: { kind: 'person', user_id: 42, name: '我' }, text_content: '我的动态 2', images: [], videos: [], voices: [] },
      { record_uid: 'other-post-1', principal: { kind: 'person', user_id: 99, name: '他人' }, text_content: '他人动态', images: [], videos: [], voices: [] },
      { record_uid: 'team-post-1', principal: { kind: 'team', team_id: 7, jotmo_id: 'team_7', name: '团队' }, text_content: '团队动态', images: [], videos: [], voices: [] },
    ])
    f.setBatchPolicyResponse({
      allow_external_index: false,
      policies: { 'own-post-1': 'deny', 'own-post-2': 'allow' },
    })

    // 1. All feed tab cold start
    const feed = await f.world.listWorldFeed()
    expect(feed.items[0]).toMatchObject({ isSelf: true, externalIndexPolicy: 'deny', accountAllowExternalIndex: false })
    expect(feed.items[1]).toMatchObject({ isSelf: true, externalIndexPolicy: 'allow', accountAllowExternalIndex: false })
    expect(feed.items[2]).not.toHaveProperty('externalIndexPolicy')
    expect(feed.items[2]).not.toHaveProperty('accountAllowExternalIndex')
    expect(feed.items[3]).not.toHaveProperty('externalIndexPolicy')
    expect(f.calls.at(-1)).toEqual({
      path: '/api/v1/public-record/external-index-policy/get',
      body: { record_uids: ['own-post-1', 'own-post-2'] },
    })

    // 2. Own user tab vs other user tab
    f.calls.length = 0
    const ownUserPage = await f.world.listUserWorldFeed(42)
    expect(ownUserPage.items[0]).toMatchObject({ isSelf: true, externalIndexPolicy: 'deny', accountAllowExternalIndex: false })
    expect(f.calls.map(call => call.path)).toEqual([
      '/api/public/v1/public-record/user-list',
      '/api/v1/public-record/external-index-policy/get',
    ])

    f.calls.length = 0
    const otherUserPage = await f.world.listUserWorldFeed(99)
    expect(otherUserPage.items[0]).not.toHaveProperty('externalIndexPolicy')
    expect(f.calls.map(call => call.path)).toEqual(['/api/public/v1/public-record/user-list'])

    // 3. Detail read (own post vs other post)
    f.calls.length = 0
    const detail = await f.world.readWorldRecord(feed.items[0]!.recordRef)
    expect(detail).toMatchObject({ isSelf: true, externalIndexPolicy: 'deny', accountAllowExternalIndex: false })
    expect(f.calls.map(call => call.path)).toEqual([
      '/api/public/v1/world/read',
      '/api/v1/public-record/external-index-policy/get',
    ])

    f.calls.length = 0
    const otherDetail = await f.world.readWorldRecord(feed.items[2]!.recordRef)
    expect(otherDetail).not.toHaveProperty('externalIndexPolicy')
    expect(f.calls.map(call => call.path)).toEqual(['/api/public/v1/world/read'])

    // 4. Notification target (own root post)
    f.calls.length = 0
    const replyRef = await f.world.publicationReference('reply-1')
    const notification = await f.world.worldNotificationTarget(replyRef)
    expect(notification.root).toMatchObject({ isSelf: true, externalIndexPolicy: 'deny', accountAllowExternalIndex: false })
    expect(f.calls.map(call => call.path)).toEqual([
      '/api/public/v1/world/thread',
      '/api/v1/public-record/external-index-policy/get',
    ])
  })

  it('validates batch external-index-policy/get inputs and gracefully degrades during rolling rollout 404/500', async () => {
    const f = createFixture()
    await expect(f.world.getWorldRecordExternalIndexPolicies([])).rejects.toMatchObject({ code: 'world-external-index-record-invalid' })
    await expect(f.world.getWorldRecordExternalIndexPolicies(['../bad'])).rejects.toMatchObject({ code: 'world-external-index-record-invalid' })
    await expect(f.world.getWorldRecordExternalIndexPolicies(Array.from({ length: 51 }, (_, i) => `rec-${i}`)))
      .rejects.toMatchObject({ code: 'world-external-index-record-invalid' })
    await expect(f.world.getWorldRecordExternalIndexPolicies(['own-post-1'], { expectedUserId: 99 }))
      .rejects.toMatchObject({ code: 'world-account-changed' })
    expect(f.calls).toHaveLength(0)

    f.setBatchPolicyResponse({ allow_external_index: false, policies: { 'own-post-1': 'deny' } })
    await expect(f.world.getWorldRecordExternalIndexPolicies(['own-post-1', 'own-post-1', 'own-post-2'])).resolves.toEqual({
      allow_external_index: false,
      policies: { 'own-post-1': 'deny', 'own-post-2': 'inherit' },
    })

    // Rolling rollout: endpoint returns 404 -> feeds/details/notifications still succeed cleanly.
    f.setFeedItems([
      { record_uid: 'own-post-1', principal: { kind: 'person', user_id: 42, name: '我' }, text_content: '我的动态', images: [], videos: [], voices: [] },
    ])
    f.setBatchPolicyResponse(() => new Response(JSON.stringify({ code: 404, message: 'not found' }), { status: 404 }))
    const feed = await f.world.listWorldFeed()
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0]?.isSelf).toBe(true)
    expect(feed.items[0]?.externalIndexPolicy).toBeUndefined()

    const detail = await f.world.readWorldRecord(feed.items[0]!.recordRef)
    expect(detail.isSelf).toBe(true)
    expect(detail.externalIndexPolicy).toBeUndefined()
  })

  it('classifies permanent /p/{uid}, /world, and legacy world URLs in message previews', () => {
    expect(arkmeChatConversationPreview({ text_content: 'https://jiwo.cc/p/rec-123' })).toBe('[公开快记]')
    expect(arkmeChatConversationPreview({ text_content: 'https://jiwo.cc/p/7%3Aimported-record' })).toBe('[公开快记]')
    expect(arkmeChatConversationPreview({ text_content: 'https://jiwo.cc/world' })).toBe('[世界]')
    expect(arkmeChatConversationPreview({ text_content: 'https://jiwo.cc/shijie/tison/record/rec-123' })).toBe('[公开快记]')
    expect(arkmeChatConversationPreview({ text_content: 'https://jiwo.cc/tison/record/rec-123' })).toBe('[公开快记]')
  })
})
