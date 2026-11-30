import { describe, expect, it, vi } from 'vitest'
import { ArkmeConversationMessageMergeOwner } from '../../src/client/conversation-message-merge.js'
import { ChatService } from '../../src/services/chat-service.js'
import type { ArkmeSourceSendResult, ArkmeTimelineItem } from '../../src/types.js'

const session = { userId: 42, accessToken: 'tok', refreshToken: 'ref' }

function makeChatService(authenticatedChatPost: ReturnType<typeof vi.fn>) {
  const runtime = {
    requireSession: vi.fn(async () => session),
    authenticatedChatPost,
    authenticatedChatPostRaw: vi.fn(),
    authenticatedPost: vi.fn(),
    sealRef: vi.fn(async () => 'signed-ref'),
    openRef: vi.fn(),
    signingKey: vi.fn(async () => 'audit-separation-test-key'),
    config: { maxTextLength: 20_000 },
  }
  const source = {
    openSourceRef: vi.fn(async () => ({
      kind: 'group_chat' as const,
      ownerRef: 'chat-group-1',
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
  return { service, runtime, realtime }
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

  it('preserves status=1 and updates auditStatus through merge convergence', () => {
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

    const canonicalPassed: ArkmeTimelineItem = {
      ...optimistic,
      status: 1,
      auditStatus: 2,
      sequence: 11,
      timelineEventId: 'ev:rel-1',
      timelineOrderTie: 'rel-1',
      messageActionRef: 'act:1',
    }
    const converged = owner.merge(sourceKey, [canonicalPassed], Date.now(), afterAck)
    expect(converged).toHaveLength(1)
    expect(converged[0]?.status).toBe(1)
    expect(converged[0]?.auditStatus).toBe(2)
  })
})
