import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../../src/arkme-service.js'
import { ChatService } from '../../src/services/chat-service.js'
import { ArkmeUpstreamResponseError } from '../../src/services/service.js'

const config = {
  environment: 'test' as const,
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

function signedActionRef(input: Partial<Record<string, unknown>> = {}): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    sourceKind: 'chat_relation',
    userId: 42,
    sourceOwnerRef: 'chat-group-1',
    chatSessionUid: 'chat-group-1',
    relationUid: 'rel-parent-1',
    recordOwnerUserId: 42,
    recordUid: 'record-parent-1',
    senderUserId: 42,
    senderName: '我',
    title: '',
    textContent: '刚发的群消息',
    sendAtMillis: 1_786_000_003_000,
    sourceSequence: 9,
    templateKind: 1,
    displayKind: 0,
    imageCount: 0,
    voiceCount: 0,
    fileCount: 0,
    fileNames: [],
    ...input,
  })).toString('base64url')
  const signature = createHmac('sha256', 'pending-parent-test-key').update(payload).digest('base64url')
  return `arkme-message-action-v1.${payload}.${signature}`
}

function parentAuditPendingError() {
  return new ArkmeUpstreamResponseError(
    'arkme-code-2005',
    '原消息正在审核中，请稍后重试',
    false,
    502,
    { reason: 'parent_audit_pending' },
  )
}

function createChatFixture(chatPost: ReturnType<typeof vi.fn>, sessionRef?: { current: { userId: number; accessToken: string; refreshToken: string } }) {
  const sessionHolder = sessionRef ?? { current: { userId: 42, accessToken: 'access-1', refreshToken: 'refresh-1' } }
  const runtime = {
    config,
    stateStore: { uniqueCode: vi.fn(async () => 'pending-parent-test-key') },
    requireSession: vi.fn(async () => sessionHolder.current),
    authenticatedChatPost: chatPost,
  }
  const source = {
    openSourceRef: vi.fn(async () => ({
      version: 1, userId: 42, kind: 'group_chat', ownerRef: 'chat-group-1', displayName: '测试群',
    })),
    invalidateSourceListCache: vi.fn(),
  }
  const profile = {
    refreshProfile: vi.fn(async () => ({
      profile: {
        userId: 42, displayName: '我', nickname: '我', avatarRef: '',
        arkmeId: 'me', accountType: 1, createdAt: 1,
        bindings: { apple: false, wechat: true, google: false },
        contact: { phoneMasked: '138****0000' },
      },
      cachedAtMillis: 1,
      revision: 1,
    })),
    sealProfileImageRef: vi.fn(async () => undefined),
  }
  const media = {
    recordMediaUnavailable: () => false,
    richContentBlocks: vi.fn(() => []),
    hydrateRecordMediaPage: vi.fn(async () => new Map()),
  }
  const realtime = {
    nextChatClientRevision: vi.fn(() => 1),
    emitChatClientEvent: vi.fn(),
    scheduleChatSessionProjection: vi.fn(),
  }
  const chat = new ChatService(
    runtime as never, source as never, profile as never, media as never, {} as never,
    {} as never, {} as never, {} as never, realtime as never,
  )
  return { chat, runtime, sessionHolder }
}

describe('chat extension pending parent short-backoff retry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries children/create once after 400ms with identical child IDs and succeeds when parent passes audit', async () => {
    vi.useFakeTimers()
    const childRecordUid = '11111111-1111-4111-8111-111111111111'
    const childRelationUid = '22222222-2222-4222-8222-222222222222'
    const chatPost = vi.fn()
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({
        chat_session_uid: 'chat-group-1',
        parent_record_owner_user_id: 42,
        parent_record_uid: 'record-parent-1',
        child_record_uid: childRecordUid,
        child_rel_uid: childRelationUid,
        root_record_owner_user_id: 42,
        root_record_uid: 'record-parent-1',
        seq: 10,
      })
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '马上补一句', childRecordUid, [],
      { relationUid: childRelationUid, sendAtMillis: 1_786_000_005_000 },
    )
    await vi.advanceTimersByTimeAsync(399)
    expect(chatPost).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    const result = await promise

    expect(result).toMatchObject({ recordUid: childRecordUid, relationUid: childRelationUid, sequence: 10, localState: 'synced' })
    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(chatPost.mock.calls[0]?.[1]).toEqual(chatPost.mock.calls[1]?.[1])
  })

  it('caps children/create retry at 1 and throws a definite pre-write pending error when still pending', async () => {
    vi.useFakeTimers()
    const childRecordUid = '11111111-1111-4111-8111-111111111112'
    const chatPost = vi.fn().mockRejectedValue(parentAuditPendingError())
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage('opaque-source', signedActionRef(), '补一句', childRecordUid, [])
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(500)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(error).toMatchObject({
      code: 'source-message-parent-audit-pending',
      message: '原消息正在审核中，请稍后重试',
      retryable: false,
      httpStatus: 409,
    })
  })

  it('does not retry non-pending 2001 not-found errors on children/create', async () => {
    vi.useFakeTimers()
    const chatPost = vi.fn().mockRejectedValue(new ArkmeUpstreamResponseError('arkme-code-2001', '资源不存在', false, 502, null))
    const { chat } = createChatFixture(chatPost)

    await expect(chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '补一句', '11111111-1111-4111-8111-111111111113', [],
    )).rejects.toMatchObject({ code: 'arkme-code-2001' })
    expect(chatPost).toHaveBeenCalledTimes(1)
  })

  it('cancels the pending backoff immediately on AbortSignal without issuing attempt 2', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const chatPost = vi.fn().mockRejectedValue(parentAuditPendingError())
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '补一句', '11111111-1111-4111-8111-111111111114', [],
      { signal: controller.signal },
    )
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    const error = await caught
    await vi.advanceTimersByTimeAsync(500)

    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(error).toMatchObject({ name: 'AbortError' })
  })

  it('aborts retry when active account changes during the 400ms backoff', async () => {
    vi.useFakeTimers()
    const sessionHolder = { current: { userId: 42, accessToken: 'access-1', refreshToken: 'refresh-1' } }
    const chatPost = vi.fn().mockRejectedValue(parentAuditPendingError())
    const { chat } = createChatFixture(chatPost, sessionHolder)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '补一句', '11111111-1111-4111-8111-111111111115', [],
    )
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(200)
    sessionHolder.current = { userId: 99, accessToken: 'access-2', refreshToken: 'refresh-2' }
    await vi.advanceTimersByTimeAsync(250)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(error).toMatchObject({ code: 'source-read-account-changed', httpStatus: 409 })
  })

  it('retries first page of extensions/tree/page once with cache bypass when parent is audit pending', async () => {
    vi.useFakeTimers()
    const chatPost = vi.fn()
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0 })
    const { chat } = createChatFixture(chatPost)

    const promise = chat.sourceMessageExtensionContext('opaque-source', signedActionRef())
    await vi.advanceTimersByTimeAsync(400)
    const context = await promise

    expect(context).toMatchObject({ parentRecordUid: 'record-parent-1', extensionCount: 0, extensions: [] })
    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(chatPost.mock.calls[1]?.[4]).toEqual({ bypassCache: true, cacheMs: 0 })
  })

  it('does not retry extensions/tree/page when page 2 fails with parent_audit_pending', async () => {
    vi.useFakeTimers()
    const chatPost = vi.fn()
      .mockResolvedValueOnce({
        total: 2,
        children: [],
        has_more: true,
        next_after_cursor: { created_at: 100, child_record_owner_user_id: 42, child_record_uid: 'c-1' },
        private_thought_reply_protocol: 0,
      })
      .mockRejectedValueOnce(parentAuditPendingError())
    const { chat } = createChatFixture(chatPost)

    await expect(chat.sourceMessageExtensionContext('opaque-source', signedActionRef()))
      .rejects.toMatchObject({ code: 'arkme-code-2005' })
    expect(chatPost).toHaveBeenCalledTimes(2)
  })

  it('skips redundant sourceMessageExtensionContext precheck on root text-only replies in ArkmeService', async () => {
    const service = new ArkmeService(
      config as never,
      { read: async () => undefined, write: async () => undefined, delete: async () => undefined } as never,
      { uniqueCode: async () => 'pending-parent-test-key' } as never,
    )
    const sourceMessageExtensionContext = vi.fn(async () => ({ parentRecordUid: 'record-root', extensionCount: 0, extensions: [] }))
    const extendSourceMessage = vi.fn(async () => ({ recordUid: '11111111-1111-4111-8111-111111111116', localState: 'synced' }))
    Object.assign(service as unknown as Record<string, unknown>, {
      chat: { sourceMessageExtensionContext, extendSourceMessage },
    })

    await service.extendSourceMessage(
      'opaque-source', 'signed-action', '纯文本直接回复', '11111111-1111-4111-8111-111111111116', [],
    )
    expect(sourceMessageExtensionContext).not.toHaveBeenCalled()
    expect(extendSourceMessage).toHaveBeenCalledTimes(1)
    service.dispose()
  })
})
