import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeMessageReadReceiptSummary, ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({
  entry: undefined as undefined | { status: string; summary?: ArkmeMessageReadReceiptSummary },
  auth: { auth: { status: 'authenticated' as const, userId: 42, environment: 'prod' as const } },
  store: {
    subscribe: () => () => undefined,
    getSnapshot: () => 1,
    getAccountGeneration: () => 0,
    register: vi.fn(() => ({ setVisible: vi.fn(), dispose: vi.fn() })),
    get: () => mocks.entry,
    retry: vi.fn(),
    observeDetail: vi.fn(() => () => undefined),
    detail: vi.fn(async () => ({ items: [{ memberRef: 'member-2', readStatus: 'read' as const }] })),
  },
}))

vi.mock('../src/client/message-read-receipt-store.js', () => ({
  arkmeMessageReadReceipts: mocks.store,
}))

vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    subscribe: () => () => undefined,
    getSnapshot: () => mocks.auth,
  },
}))

import {
  ArkmeMessageAuditStatus,
  ArkmeMessageReadReceipt,
  ArkmeMessageReadReceiptLine,
} from '../src/client/ArkmeMessageReadReceipt.js'

function groupSource(): ArkmeSourceItem {
  return {
    sourceRef: 'source-group',
    sourceKey: 'key-group',
    kind: 'group_chat',
    displayName: '测试群',
    activeAtMillis: 1,
    unreadCount: 0,
  }
}

function chatMessage(overrides: Partial<ArkmeTimelineItem> = {}): ArkmeTimelineItem {
  return {
    itemUid: 'item-audit-1',
    sequence: 15,
    senderName: '我',
    isMe: true,
    sendAtMillis: 100,
    title: '',
    textContent: '@成员 测试消息',
    status: 1,
    displayKind: 0,
    mentions: [{ kind: 'member', memberRef: 'member-2', displayName: '成员' }],
    ...overrides,
  }
}

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => { renderer?.unmount() })
  renderer = undefined
  mocks.entry = undefined
  vi.clearAllMocks()
})

describe('chat auditStatus UI presentation and read-receipt / mention-read gates', () => {
  it.each([
    { label: 'pending (1)', auditStatus: 1, expectedState: 'pending', expectedText: '已发送，待审核' },
    { label: 'rejected (3)', auditStatus: 3, expectedState: 'rejected', expectedText: '审核未通过，仅自己可见' },
  ])('blocks read receipts & mention-read queries and shows clear moderation status for $label', async ({ auditStatus, expectedState, expectedText }) => {
    const item = chatMessage({ auditStatus })
    await act(async () => {
      renderer = create(
        <>
          <ArkmeMessageReadReceiptLine source={groupSource()} item={item} defaultUnread>
            <span data-test-bubble="true">内容</span>
          </ArkmeMessageReadReceiptLine>
          <ArkmeMessageAuditStatus source={groupSource()} item={item} />
        </>,
      )
    })

    expect(mocks.store.register).not.toHaveBeenCalled()
    expect(mocks.store.detail).not.toHaveBeenCalled()
    expect(renderer!.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(0)

    const statusEl = renderer!.root.findByProps({ 'data-arkme-message-audit-status': expectedState })
    expect(statusEl.props.children).toBe(expectedText)
  })

  it.each([
    { label: 'omitted (server pass)', auditStatus: undefined },
    { label: 'private default (0)', auditStatus: 0 },
    { label: 'explicit pass (2)', auditStatus: 2 },
  ])('allows read receipts & mention-read queries and hides moderation warning for $label', async ({ auditStatus }) => {
    mocks.entry = {
      status: 'ready',
      summary: {
        itemUid: 'item-audit-1',
        sequence: 15,
        readCount: 1,
        unreadCount: 1,
        totalMemberCount: 2,
        status: 'partially_read',
      },
    }
    const item = chatMessage(auditStatus === undefined ? {} : { auditStatus })
    await act(async () => {
      renderer = create(
        <>
          <ArkmeMessageReadReceiptLine source={groupSource()} item={item} defaultUnread>
            <span data-test-bubble="true">内容</span>
          </ArkmeMessageReadReceiptLine>
          <ArkmeMessageAuditStatus source={groupSource()} item={item} />
        </>,
      )
    })

    expect(mocks.store.register).toHaveBeenCalled()
    expect(mocks.store.detail).toHaveBeenCalledOnce()
    expect(renderer!.root.findByProps({ 'data-arkme-read-receipt-indicator': 'partial-read' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息审核状态' })).toHaveLength(0)
  })

  it('distinguishes sending status=0 from moderation status=1/auditStatus=1', () => {
    const sendingItem = chatMessage({ status: 0, auditStatus: 1, sequence: undefined })
    act(() => {
      renderer = create(
        <>
          <ArkmeMessageReadReceipt source={groupSource()} item={sendingItem} defaultUnread />
          <ArkmeMessageAuditStatus source={groupSource()} item={sendingItem} />
        </>,
      )
    })
    expect(mocks.store.register).not.toHaveBeenCalled()
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息审核状态' })).toHaveLength(0)
  })
})
