import { createHmac } from 'node:crypto'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import {
  ArkmeConversationMessageMergeOwner,
  conversationMessageAuditDisposition,
  conversationMessageDefaultUnread,
  isConversationMessagePubliclyVisible,
  mergeConversationMessages,
} from '../../src/client/conversation-message-merge.js'
import { ChatService } from '../../src/services/chat-service.js'
import { createArkmeFileTransfers } from '../../src/file-transfer-owner.js'
import { ArkmeMessageActionGateway } from '../../src/services/message-action-infrastructure.js'
import type { ArkmeSourceSendResult, ArkmeTimelineItem } from '../../src/types.js'

const session = { userId: 42, accessToken: 'tok', refreshToken: 'ref' }
const signingKey = 'audit-separation-test-key'

function makeActionRef(): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    sourceKind: 'chat_relation',
    userId: 42,
    sourceOwnerRef: 'chat-group-1',
    chatSessionUid: 'chat-group-1',
    relationUid: 'rel-source-1',
    recordOwnerUserId: 42,
    recordUid: 'rec-source-1',
    senderUserId: 42,
    senderName: '我',
    title: '',
    textContent: '待转发原文',
    sendAtMillis: 1_796_000_000_000,
    sourceSequence: 5,
    templateKind: 1,
    displayKind: 0,
    imageCount: 0,
    voiceCount: 0,
    fileCount: 0,
    fileNames: [],
  })).toString('base64url')
  const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
  return `arkme-message-action-v1.${payload}.${signature}`
}

function makeChatService(authenticatedChatPost: ReturnType<typeof vi.fn>) {
  const runtime = {
    requireSession: vi.fn(async () => session),
    authenticatedChatPost,
    authenticatedChatPostRaw: vi.fn(),
    authenticatedPost: vi.fn(),
    sealRef: vi.fn(async () => 'signed-ref'),
    openRef: vi.fn(),
    signingKey: vi.fn(async () => signingKey),
    stateStore: { uniqueCode: vi.fn(async () => signingKey) },
    config: { maxTextLength: 20_000 },
  }
  const source = {
    openSourceRef: vi.fn(async (ref: string) => ({
      kind: 'group_chat' as const,
      ownerRef: ref === 'source:group-target' ? 'chat-group-2' : 'chat-group-1',
      title: '测试群',
    })),
  }
  const realtime = {
    scheduleChatSessionProjection: vi.fn(),
  }
  const profile = {
    refreshProfile: vi.fn(async () => ({ profile: { userId: 42, nickname: '我', displayName: '我', avatarRef: '' } })),
    sealProfileImageRef: vi.fn(async () => 'avatar-ref'),
  }
  const service = new ChatService(
    runtime as never,
    source as never,
    profile as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { sendGroupSourceTextWithAiPolish: vi.fn() } as never,
    realtime as never,
  )
  return { service, runtime, source, realtime }
}

describe('chat send/read status vs auditStatus orthogonal separation', () => {
  it.each([
    { label: 'pass (2)', auditStatus: 2 },
    { label: 'private default pass (0)', auditStatus: 0 },
    { label: 'pending (1)', auditStatus: 1 },
    { label: 'rejected (3)', auditStatus: 3 },
  ])('keeps confirmed delivery status=1 and preserves auditStatus=$auditStatus on sendSourceRich & confirmSourceSend ($label)', async ({ auditStatus }) => {
    const authenticatedChatPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/chats/records/send') {
        return {
          record_uid: body.record_uid,
          rel_uid: body.rel_uid,
          seq: 11,
          audit_status: auditStatus,
        }
      }
      if (path === '/api/v1/chats/records/receipt/get') {
        return {
          accepted: true,
          seq: 11,
          audit_status: auditStatus,
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const { service } = makeChatService(authenticatedChatPost)

    const sendRes = await service.sendSourceRich(
      'source:group-1',
      {
        textContent: '测试正文',
        recordUid: 'rec-audit-1',
        relationUid: 'rel-audit-1',
        sendAtMillis: 1_796_000_000_000,
      },
      { allowPlainText: true },
    )
    expect(sendRes.status).toBe(1)
    expect(sendRes.auditStatus).toBe(auditStatus)
    expect(sendRes.sequence).toBe(11)

    const receiptRes = await service.confirmSourceSend({
      sourceRef: 'source:group-1',
      recordUid: 'rec-audit-1',
      relationUid: 'rel-audit-1',
      fileRefs: [],
      content: { textContent: '测试正文' },
    })
    expect(receiptRes && typeof receiptRes === 'object' ? receiptRes.status : undefined).toBe(1)
    expect(receiptRes && typeof receiptRes === 'object' ? receiptRes.auditStatus : undefined).toBe(auditStatus)
  })

  it.each([
    { label: 'pass (2)', wireAuditStatus: 2 as number | undefined, expectedAuditStatus: 2 as number | undefined },
    { label: 'pending (1)', wireAuditStatus: 1 as number | undefined, expectedAuditStatus: 1 as number | undefined },
    { label: 'rejected (3)', wireAuditStatus: 3 as number | undefined, expectedAuditStatus: 3 as number | undefined },
    { label: 'omitted (public)', wireAuditStatus: undefined as number | undefined, expectedAuditStatus: undefined as number | undefined },
  ])('returns status=1 and separate auditStatus on both ChatService.forwardSourceMessages and ArkmeMessageActionGateway.forwardToChat ($label)', async ({ wireAuditStatus, expectedAuditStatus }) => {
    const authenticatedChatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/records/forward') {
        return {
          record_uid: 'rec-forwarded-1',
          seq: 21,
          ...(wireAuditStatus === undefined ? {} : { audit_status: wireAuditStatus }),
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const { service, runtime, source } = makeChatService(authenticatedChatPost)

    const chatForwardRes = await service.forwardSourceMessages(
      'source:group-1',
      [makeActionRef()],
      { targetSourceRef: 'source:group-target', sendAtMillis: 1_796_000_000_500 },
    )
    expect(chatForwardRes.status).toBe(1)
    expect(chatForwardRes.auditStatus).toBe(expectedAuditStatus)
    expect(chatForwardRes.sequence).toBe(21)

    const gateway = new ArkmeMessageActionGateway(runtime as never, source as never)
    const gatewayForwardRes = await gateway.forwardToChat({
      targetSourceRef: 'source:group-target',
      target: { kind: 'group_chat', ownerRef: 'chat-group-2' },
      requestId: 'req-forward-1',
      references: [{
        sourceKind: 'agent_message',
        agentSessionId: 88,
        agentMessageId: 101,
        senderName: 'Agent',
        textContent: '待转发正文',
        sendAtMillis: 1_796_000_000_100,
      }],
      commentText: '',
      sendAtMillis: 1_796_000_000_600,
      session,
    })
    expect(gatewayForwardRes.status).toBe(1)
    expect(gatewayForwardRes.auditStatus).toBe(expectedAuditStatus)
    expect(gatewayForwardRes.sequence).toBe(21)
  })

  it('clears pending (1) and rejected (3) auditStatus when authoritative timeline omits audit_status', () => {
    const owner = new ArkmeConversationMessageMergeOwner()
    const sourceKey = 'chat:group-1'
    const optimistic: ArkmeTimelineItem = {
      itemUid: 'rec-1',
      isMe: true,
      senderName: '我',
      textContent: '测试消息',
      sendAtMillis: 100,
      status: 0,
    }
    const local = owner.begin(sourceKey, optimistic, 'rel-1')
    const ack: ArkmeSourceSendResult = {
      sourceRef: sourceKey,
      itemUid: 'rec-1',
      status: 1,
      auditStatus: 1,
      sequence: 11,
      localState: 'synced',
    }
    const afterAck = owner.confirm(sourceKey, 'rec-1', ack, local, [local])
    expect(afterAck[0]?.status).toBe(1)
    expect(afterAck[0]?.auditStatus).toBe(1)
    expect(isConversationMessagePubliclyVisible(afterAck[0]!)).toBe(false)
    expect(conversationMessageDefaultUnread(afterAck[0]!)).toBe(false)

    // Server timeline omits audit_status once message passes audit (jotmo-chat/gin/api/chat_api_helpers.go:339-343)
    const canonicalPassedOmitted: ArkmeTimelineItem = {
      ...optimistic,
      status: 1,
      sequence: 11,
      timelineEventId: 'ev:rel-1',
      timelineOrderTie: 'rel-1',
      messageActionRef: 'act:1',
    }
    const convergedAfterPending = owner.merge(sourceKey, [canonicalPassedOmitted], Date.now(), afterAck)
    expect(convergedAfterPending).toHaveLength(1)
    expect(convergedAfterPending[0]?.status).toBe(1)
    expect(convergedAfterPending[0]?.auditStatus).toBeUndefined()
    expect(conversationMessageAuditDisposition(convergedAfterPending[0]!)).toBe('public')
    expect(isConversationMessagePubliclyVisible(convergedAfterPending[0]!)).toBe(true)

    // Rejected -> manual pass restoring publicity (omits audit_status on authoritative timeline read)
    const canonicalRejected: ArkmeTimelineItem = {
      ...canonicalPassedOmitted,
      auditStatus: 3,
    }
    const afterReject = owner.merge(sourceKey, [canonicalRejected], Date.now(), convergedAfterPending)
    expect(afterReject[0]?.auditStatus).toBe(3)
    expect(conversationMessageAuditDisposition(afterReject[0]!)).toBe('rejected')

    const restoredPublic = owner.merge(sourceKey, [canonicalPassedOmitted], Date.now(), afterReject)
    expect(restoredPublic[0]?.status).toBe(1)
    expect(restoredPublic[0]?.auditStatus).toBeUndefined()
    expect(isConversationMessagePubliclyVisible(restoredPublic[0]!)).toBe(true)
  })

  it('preserves auditStatus across incomplete local updates but lets authoritative canonical win over late ACK', () => {
    const existingPending: ArkmeTimelineItem = {
      itemUid: 'rec-2',
      isMe: true,
      senderName: '我',
      textContent: '待审消息',
      sendAtMillis: 200,
      status: 1,
      auditStatus: 1,
      sequence: 12,
    }
    const incompleteLocalPatch: ArkmeTimelineItem = {
      itemUid: 'rec-2',
      isMe: true,
      senderName: '我',
      textContent: '待审消息',
      sendAtMillis: 200,
      status: 1,
      sequence: 12,
    }
    const afterLocalPatch = mergeConversationMessages([existingPending], [incompleteLocalPatch])
    expect(afterLocalPatch[0]?.auditStatus).toBe(1)

    // Late ACK with auditStatus=1 arriving AFTER authoritative passed timeline (omitting audit_status)
    const owner = new ArkmeConversationMessageMergeOwner()
    const sourceKey = 'chat:group-1'
    const optimistic: ArkmeTimelineItem = {
      itemUid: 'rec-3',
      isMe: true,
      senderName: '我',
      textContent: '先收时间线后收ACK',
      sendAtMillis: 300,
      status: 0,
    }
    const local = owner.begin(sourceKey, optimistic, 'rel-3')
    const canonicalPassedOmitted: ArkmeTimelineItem = {
      ...optimistic,
      status: 1,
      sequence: 13,
      timelineEventId: 'ev:rel-3',
      timelineOrderTie: 'rel-3',
      messageActionRef: 'act:3',
    }
    const afterRead = owner.merge(sourceKey, [canonicalPassedOmitted], Date.now(), [local])
    const latePendingAck: ArkmeSourceSendResult = {
      sourceRef: sourceKey,
      itemUid: 'rec-3',
      status: 1,
      auditStatus: 1,
      sequence: 13,
      localState: 'synced',
    }
    const afterLateAck = owner.confirm(sourceKey, 'rec-3', latePendingAck, local, afterRead)
    expect(afterLateAck[0]?.status).toBe(1)
    expect(afterLateAck[0]?.auditStatus).toBeUndefined()
  })

  it.each([
    { label: 'pending (1)', auditStatus: 1 as number | undefined },
    { label: 'rejected (3)', auditStatus: 3 as number | undefined },
    { label: 'omitted (public)', auditStatus: undefined as number | undefined },
  ])('preserves auditStatus on file-transfer-owner reconcile fallback and longArticleDetail actionItem ($label)', async ({ auditStatus }) => {
    const reconcileChat = {
      confirmSourceSend: vi.fn(async () => null),
      readSource: vi.fn(async () => ({
        items: [{
          itemUid: 'rec-reconcile-1',
          isMe: true,
          senderName: '我',
          textContent: '重查消息',
          sendAtMillis: 100,
          status: 1,
          sequence: 19,
          ...(auditStatus === undefined ? {} : { auditStatus }),
        }],
      })),
      sendSourceRich: vi.fn(),
      saveMessageLocation: vi.fn(),
    }
    const transferOwner = createArkmeFileTransfers({
      directory: tmpdir(),
      maxUploadBytes: undefined,
      runtime: {} as never,
      media: {} as never,
      chat: reconcileChat as never,
      source: {} as never,
    })!
    const reconciled = await (transferOwner as unknown as {
      ports: { reconcile: (input: Record<string, unknown>) => Promise<ArkmeSourceSendResult | null | undefined> }
    }).ports.reconcile({
      sourceRef: 'source:group-1',
      recordUid: 'rec-reconcile-1',
      relationUid: 'rel-reconcile-1',
      fileRefs: [],
      content: { textContent: '重查消息' },
    })
    expect(reconciled?.status).toBe(1)
    expect(reconciled?.auditStatus).toBe(auditStatus)
    expect(reconciled?.sequence).toBe(19)

    const authenticatedChatPost = vi.fn(async (path: string) => {
      if (path === '/api/v1/chats/records/detail') {
        return {
          item: {
            relation: {
              chat_session_uid: 'chat-group-1',
              rel_uid: 'rel-source-1',
              record_uid: 'rec-source-1',
              record_owner_user_id: 42,
              sender_user_id: 42,
              display_name_snapshot: '我',
              seq: 5,
              attach_at: 500,
              ...(auditStatus === undefined ? {} : { audit_status: auditStatus }),
            },
            record: {
              status: 1,
              payload: {
                record_uid: 'rec-source-1',
                owner_user_id: 42,
                creator_user_id: 42,
                title: '长文标题',
                text_content: '长文正文',
                template_kind: 8,
                display_kind: 1,
                status: 1,
                version: 1,
                send_at: 500,
                update_at: 500,
              },
            },
          },
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const runtime = {
      requireSession: vi.fn(async () => session),
      authenticatedChatPost,
      stateStore: { uniqueCode: vi.fn(async () => signingKey) },
      config: { maxTextLength: 20_000 },
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'group_chat' as const, ownerRef: 'chat-group-1', title: '测试群' })),
    }
    const media = { richContentBlocks: vi.fn(() => []) }
    const record = {
      recordTimelineItemFromRaw: vi.fn(() => ({
        itemUid: 'rec-art-1',
        senderName: '我',
        isMe: true,
        sendAtMillis: 500,
        title: '长文标题',
        textContent: '长文正文',
        status: 1,
      })),
    }
    const chat = new ChatService(
      runtime as never,
      source as never,
      {} as never,
      media as never,
      record as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    const detail = await chat.longArticleDetail('source:group-1', 'rec-source-1', undefined, makeActionRef())
    expect(detail.actionItem?.status).toBe(1)
    expect(detail.actionItem?.auditStatus).toBe(auditStatus)
  })
})
