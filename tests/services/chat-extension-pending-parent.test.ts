import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../../src/arkme-service.js'
import { createArkmeHostApi } from '../../src/host-api.js'
import { ChatService } from '../../src/services/chat-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError } from '../../src/services/service.js'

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

function treeChildWire(recordUid: string, parentRecordUid = 'record-parent-1', ownerUserId = 42, sequence = 11) {
  return {
    edge: {
      parent_record_owner_user_id: ownerUserId,
      parent_record_uid: parentRecordUid,
      child_record_owner_user_id: ownerUserId,
      child_record_uid: recordUid,
      root_record_owner_user_id: ownerUserId,
      root_record_uid: parentRecordUid,
      created_at: 1_786_000_004_000,
    },
    item: {
      relation: {
        rel_uid: `rel-${recordUid}`,
        seq: sequence,
        record_uid: recordUid,
        display_name_snapshot: '我',
      },
      record: {
        payload: {
          record_uid: recordUid,
          text_content: '刚发的一级回复',
          nick_name: '我',
        },
      },
    },
  }
}

function createChatFixture(
  chatPost: ReturnType<typeof vi.fn>,
  sessionRef?: { current: { userId: number; accessToken: string; refreshToken: string } },
  sourceOverrides: Record<string, unknown> = {},
) {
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
      ...sourceOverrides,
    })),
    sourceScopeKey: vi.fn(async () => 'team-scope-1'),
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

  it('translates pre-write parent_not_found 2001 after audit backoff into source-message-extension-target-invalid', async () => {
    vi.useFakeTimers()
    const chatPost = vi.fn()
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2001', '资源不存在', false, 502, { reason: 'parent_not_found' }))
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '补一句', '11111111-1111-4111-8111-111111111117', [],
    )
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(450)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(error).toMatchObject({ code: 'source-message-extension-target-invalid', retryable: false, httpStatus: 409 })
  })

  it('preserves bare post-write 2001 from children/create without misclassifying it as pre-write target-invalid', async () => {
    vi.useFakeTimers()
    const chatPost = vi.fn()
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2001', '资源不存在', false, 502, null))
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '补一句', '11111111-1111-4111-8111-111111111119', [],
    )
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(450)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(error).toMatchObject({ code: 'arkme-code-2001', retryable: false })
  })

  it('probes a missing nested parent on audit_pending_protocol=1, waits 400ms, and succeeds once public', async () => {
    vi.useFakeTimers()
    const nestedChildUid = '33333333-3333-4333-8333-333333333331'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({
        total: 1,
        children: [treeChildWire(nestedChildUid)],
        has_more: false,
        private_thought_reply_protocol: 0,
        audit_pending_protocol: 1,
      })
    const { chat } = createChatFixture(chatPost)

    const promise = chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid })
    await vi.advanceTimersByTimeAsync(399)
    expect(chatPost).toHaveBeenCalledTimes(2)
    expect(chatPost.mock.calls[1]?.[1]).toEqual({
      chat_session_uid: 'chat-group-1',
      parent_record_owner_user_id: 42,
      parent_record_uid: nestedChildUid,
      expected_root_record_owner_user_id: 42,
      expected_root_record_uid: 'record-parent-1',
      limit: 1,
    })
    await vi.advanceTimersByTimeAsync(1)
    const context = await promise

    expect(chatPost).toHaveBeenCalledTimes(3)
    expect(chatPost.mock.calls[2]?.[4]).toEqual({ bypassCache: true, cacheMs: 0 })
    expect(context.extensions.map(item => item.recordUid)).toEqual([nestedChildUid])
  })

  it('refreshes root tree immediately when nested parent becomes public between root read and probe', async () => {
    const nestedChildUid = '33333333-3333-4333-8333-333333333336'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockResolvedValueOnce({
        total: 1,
        children: [treeChildWire(nestedChildUid)],
        has_more: false,
        private_thought_reply_protocol: 0,
        audit_pending_protocol: 1,
      })
    const { chat } = createChatFixture(chatPost)

    const context = await chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid })

    expect(chatPost).toHaveBeenCalledTimes(3)
    expect(context.extensions.map(item => item.recordUid)).toEqual([nestedChildUid])
  })

  it('throws source-message-parent-audit-pending when nested parent stays pending after 400ms', async () => {
    vi.useFakeTimers()
    const nestedChildUid = '33333333-3333-4333-8333-333333333332'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(parentAuditPendingError())
    const { chat } = createChatFixture(chatPost)

    const promise = chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid })
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(450)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(4)
    expect(error).toMatchObject({
      code: 'source-message-parent-audit-pending',
      message: '原消息正在审核中，请稍后重试',
      retryable: false,
      httpStatus: 409,
    })
  })

  it('falls back to missing target when nested parent is rejected during the 400ms backoff', async () => {
    vi.useFakeTimers()
    const nestedChildUid = '33333333-3333-4333-8333-333333333333'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2001', '资源不存在', false, 502, null))
    const { chat } = createChatFixture(chatPost)

    const promise = chat.extendSourceMessage(
      'opaque-source', signedActionRef(), '回复二级消息', '11111111-1111-4111-8111-111111111118', [],
      { parentRecordUid: nestedChildUid },
    )
    const caught = promise.catch(error => error)
    await vi.advanceTimersByTimeAsync(450)
    const error = await caught

    expect(chatPost).toHaveBeenCalledTimes(4)
    expect(error).toMatchObject({ code: 'source-message-extension-target-invalid', httpStatus: 409 })
  })

  it('never probes nested parent when server does not advertise audit_pending_protocol=1', async () => {
    const nestedChildUid = '33333333-3333-4333-8333-333333333334'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0 })
    const { chat } = createChatFixture(chatPost)

    const context = await chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid })

    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(context.extensions).toEqual([])
  })

  it('never probes nested parent in delegated team-group contexts', async () => {
    const nestedChildUid = '33333333-3333-4333-8333-333333333335'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
    const { chat } = createChatFixture(chatPost, undefined, {
      groupDelegation: { accessRef: 'team-access-ref-1', teamId: 'team-1' },
    })

    const context = await chat.sourceMessageExtensionContext(
      'opaque-source', signedActionRef({ audienceKey: 'team-scope-1' }), { parentRecordUid: nestedChildUid },
    )

    expect(chatPost).toHaveBeenCalledTimes(1)
    expect(context.extensions).toEqual([])
  })

  it('immediately refreshes root tree without a second 400ms wait when second nested probe returns ready', async () => {
    vi.useFakeTimers()
    const nestedChildUid = '33333333-3333-4333-8333-333333333337'
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(parentAuditPendingError())
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockResolvedValueOnce({
        total: 1,
        children: [treeChildWire(nestedChildUid)],
        has_more: false,
        private_thought_reply_protocol: 0,
        audit_pending_protocol: 1,
      })
    const { chat } = createChatFixture(chatPost)

    const promise = chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid })
    await vi.advanceTimersByTimeAsync(399)
    expect(chatPost).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    const context = await promise

    expect(chatPost).toHaveBeenCalledTimes(5)
    expect(chatPost.mock.calls[4]?.[4]).toEqual({ bypassCache: true, cacheMs: 0 })
    expect(context.extensions.map(item => item.recordUid)).toEqual([nestedChildUid])
  })

  it('rethrows technical probe errors instead of turning them into target-invalid', async () => {
    const nestedChildUid = '33333333-3333-4333-8333-333333333338'
    const busyError = new ArkmeUpstreamResponseError('arkme-code-1002', '服务繁忙，请稍后重试', true, 503, null)
    const chatPost = vi.fn()
      .mockResolvedValueOnce({ total: 0, children: [], has_more: false, private_thought_reply_protocol: 0, audit_pending_protocol: 1 })
      .mockRejectedValueOnce(busyError)
    const { chat } = createChatFixture(chatPost)

    await expect(
      chat.sourceMessageExtensionContext('opaque-source', signedActionRef(), { parentRecordUid: nestedChildUid }),
    ).rejects.toBe(busyError)
    expect(chatPost).toHaveBeenCalledTimes(2)
  })

  it('keeps sourceMessageExtensionContext precheck on root text-only replies in ArkmeService', async () => {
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
    expect(sourceMessageExtensionContext).toHaveBeenCalledTimes(1)
    expect(extendSourceMessage).toHaveBeenCalledTimes(1)
    service.dispose()
  })

  it('translates read-only tree/page 2001 during ArkmeService precheck into pre-write target-invalid', async () => {
    const service = new ArkmeService(
      config as never,
      { read: async () => undefined, write: async () => undefined, delete: async () => undefined } as never,
      { uniqueCode: async () => 'pending-parent-test-key' } as never,
    )
    const sourceMessageExtensionContext = vi.fn(async () => {
      throw new ArkmeUpstreamResponseError('arkme-code-2001', '资源不存在', false, 502, null)
    })
    const extendSourceMessage = vi.fn()
    const uploadRefs = vi.fn(async () => [])
    Object.assign(service as unknown as Record<string, unknown>, {
      chat: { sourceMessageExtensionContext, extendSourceMessage },
      fileTransfers: { uploadRefs, cancelActive: vi.fn(), dispose: vi.fn() },
    })

    await expect(service.extendSourceMessage(
      'opaque-source', 'signed-action', '纯文本直接回复', '11111111-1111-4111-8111-111111111120', ['file-ref-1'],
    )).rejects.toMatchObject({ code: 'source-message-extension-target-invalid', retryable: false, httpStatus: 409 })
    expect(uploadRefs).not.toHaveBeenCalled()
    expect(extendSourceMessage).not.toHaveBeenCalled()
    service.dispose()
  })

  it('transports writeOutcomeUnknown=true across the real Host API HTTP error boundary', async () => {
    const service = {
      extendSourceMessage: vi.fn()
        .mockRejectedValueOnce(new ArkmePluginError('message-quote-receipt-missing', '结果待核对', true, 502, { writeOutcomeUnknown: true }))
        .mockRejectedValueOnce(new ArkmePluginError('source-message-parent-audit-pending', '原消息正在审核中，请稍后重试', false, 409)),
    }
    const options = { expectedPort: 0, allowNonLoopback: false }
    const server = createServer(createArkmeHostApi(service as never, options))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing loopback server address')
    options.expectedPort = address.port
    const url = `http://127.0.0.1:${address.port}/arkme-self/api`
    const payload = JSON.stringify({
      operation: 'source.message-extension.extend',
      params: {
        sourceRef: 'opaque-source',
        messageActionRef: 'signed-action',
        textContent: '补一句',
        recordUid: '11111111-1111-4111-8111-111111111121',
        fileRefs: [],
      },
    })
    try {
      const unknownRes = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
      expect(unknownRes.status).toBe(502)
      expect(await unknownRes.json()).toMatchObject({
        ok: false,
        error: { code: 'message-quote-receipt-missing', writeOutcomeUnknown: true },
      })

      const preWriteRes = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
      expect(preWriteRes.status).toBe(409)
      const preWriteBody = await preWriteRes.json() as { ok: boolean; error: Record<string, unknown> }
      expect(preWriteBody).toMatchObject({
        ok: false,
        error: { code: 'source-message-parent-audit-pending', retryable: false },
      })
      expect(preWriteBody.error.writeOutcomeUnknown).toBeUndefined()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('marks ArkmeService pre-write context and upload timeouts as writeOutcome=not_written across Host API', async () => {
    const service = new ArkmeService(
      config as never,
      { read: async () => undefined, write: async () => undefined, delete: async () => undefined } as never,
      { uniqueCode: async () => 'pending-parent-test-key' } as never,
    )
    const sourceMessageExtensionContext = vi.fn()
      .mockRejectedValueOnce(new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504))
      .mockResolvedValueOnce({ parentRecordUid: 'record-root', extensionCount: 0, extensions: [] })
    const extendSourceMessage = vi.fn()
    const uploadRefs = vi.fn().mockRejectedValueOnce(
      new ArkmePluginError('arkme-timeout', '附件上传超时', true, 504, { writeOutcomeUnknown: true }),
    )
    Object.assign(service as unknown as Record<string, unknown>, {
      chat: { sourceMessageExtensionContext, extendSourceMessage },
      fileTransfers: { uploadRefs, cancelActive: vi.fn(), dispose: vi.fn() },
    })

    const options = { expectedPort: 0, allowNonLoopback: false }
    const server = createServer(createArkmeHostApi(service, options))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing loopback server address')
    options.expectedPort = address.port
    const url = `http://127.0.0.1:${address.port}/arkme-self/api`
    try {
      const ctxRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'source.message-extension.extend',
          params: {
            sourceRef: 'opaque-source',
            messageActionRef: 'signed-action',
            textContent: '上下文读取超时',
            recordUid: '11111111-1111-4111-8111-111111111122',
            fileRefs: [],
          },
        }),
      })
      expect(ctxRes.status).toBe(504)
      const ctxBody = await ctxRes.json() as { ok: boolean; error: Record<string, unknown> }
      expect(ctxBody).toMatchObject({ ok: false, error: { code: 'arkme-timeout', writeOutcome: 'not_written' } })
      expect(ctxBody.error.writeOutcomeUnknown).toBeUndefined()

      const uploadRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'source.message-extension.extend',
          params: {
            sourceRef: 'opaque-source',
            messageActionRef: 'signed-action',
            textContent: '附件上传超时',
            recordUid: '11111111-1111-4111-8111-111111111123',
            fileRefs: ['arkme-file-v1.11111111-1111-4111-8111-111111111124'],
          },
        }),
      })
      expect(uploadRes.status).toBe(504)
      const uploadBody = await uploadRes.json() as { ok: boolean; error: Record<string, unknown> }
      expect(uploadBody).toMatchObject({ ok: false, error: { code: 'arkme-timeout', writeOutcome: 'not_written' } })
      expect(uploadBody.error.writeOutcomeUnknown).toBeUndefined()
      expect(extendSourceMessage).not.toHaveBeenCalled()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      service.dispose()
    }
  })
})
