import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeMessageReadReceiptSummary, ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({
  entry: undefined as undefined | { status: string; summary?: ArkmeMessageReadReceiptSummary },
  auth: { auth: { status: 'authenticated' as const, userId: 42, environment: 'prod' as const } },
  callArkme: vi.fn(),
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

vi.mock('../src/client/api.js', async original => ({
  ...(await original<typeof import('../src/client/api.js')>()),
  callArkme: mocks.callArkme,
}))

vi.mock('../src/client/ArkmeLongArticleEditor.js', () => ({
  ArkmeLongArticleEditor: () => null,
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

import { ArkmeLongArticleDialog } from '../src/client/ArkmeLongArticleDialog.js'
import {
  ArkmeMessageAuditStatus,
  ArkmeMessageReadReceipt,
  ArkmeMessageReadReceiptLine,
} from '../src/client/ArkmeMessageReadReceipt.js'
import { ArkmeConversationMessageMergeOwner } from '../src/client/conversation-message-merge.js'
import { fileTaskTimelineItem } from '../src/client/file-send-tasks.js'
import type { ArkmeFileSendTask } from '../src/file-transfer-contract.js'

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
  vi.unstubAllGlobals()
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

  it.each([
    { label: 'pending (1)', auditStatus: 1, expectedState: 'pending', expectedText: '已发送，待审核' },
    { label: 'rejected (3)', auditStatus: 3, expectedState: 'rejected', expectedText: '审核未通过，仅自己可见' },
  ])('propagates fileTaskTimelineItem auditStatus=$auditStatus into UI & receipt gate, then clears on omitted authoritative pass ($label)', async ({ auditStatus, expectedState, expectedText }) => {
    const task: ArkmeFileSendTask = {
      taskRef: 'task-audit-1',
      sourceRef: 'source-group',
      recordUid: 'rec-task-1',
      relationUid: 'rel-task-1',
      content: { textContent: '附件消息', sendAtMillis: 200 },
      fileRefs: ['file-1'],
      files: [],
      createdAtMillis: 200,
      state: 'sent',
      result: {
        sourceRef: 'source-group',
        itemUid: 'rec-task-1',
        status: 1,
        auditStatus,
        sequence: 21,
        localState: 'synced',
      },
    }
    const projected = fileTaskTimelineItem(task)
    expect(projected.status).toBe(1)
    expect(projected.auditStatus).toBe(auditStatus)

    await act(async () => {
      renderer = create(
        <>
          <ArkmeMessageReadReceiptLine source={groupSource()} item={projected} defaultUnread>
            <span>附件气泡</span>
          </ArkmeMessageReadReceiptLine>
          <ArkmeMessageAuditStatus source={groupSource()} item={projected} />
        </>,
      )
    })
    expect(mocks.store.register).not.toHaveBeenCalled()
    expect(renderer!.root.findByProps({ 'data-arkme-message-audit-status': expectedState }).props.children).toBe(expectedText)

    // Authoritative timeline arrives after pass and omits audit_status
    const owner = new ArkmeConversationMessageMergeOwner()
    const authoritativePassed: ArkmeTimelineItem = {
      ...projected,
      auditStatus: undefined,
      timelineEventId: 'ev:rel-task-1',
      messageActionRef: 'act:rel-task-1',
    }
    delete authoritativePassed.auditStatus
    const converged = owner.merge('key-group', [authoritativePassed], Date.now(), [projected])
    expect(converged[0]?.auditStatus).toBeUndefined()

    mocks.entry = {
      status: 'ready',
      summary: { itemUid: 'rec-task-1', sequence: 21, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'all_read' },
    }
    await act(async () => {
      renderer!.update(
        <>
          <ArkmeMessageReadReceiptLine source={groupSource()} item={converged[0]!} defaultUnread>
            <span>附件气泡</span>
          </ArkmeMessageReadReceiptLine>
          <ArkmeMessageAuditStatus source={groupSource()} item={converged[0]!} />
        </>,
      )
    })
    expect(mocks.store.register).toHaveBeenCalled()
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息审核状态' })).toHaveLength(0)
  })

  it.each([
    { label: 'pending (1) detail fallback', auditStatus: 1, resultActionRef: undefined as string | undefined, detailActionItem: undefined as ArkmeTimelineItem | undefined, expectedAuditStatus: 1 as number | undefined, expectedState: 'pending' as string | undefined },
    { label: 'pending (1) record detail without chat actionRef keeps receipt auditStatus', auditStatus: 1, resultActionRef: undefined as string | undefined, detailActionItem: { itemUid: 'art-1', senderName: '我', isMe: true, sendAtMillis: 300, title: '长文', textContent: '长文正文', status: 1 } as ArkmeTimelineItem, expectedAuditStatus: 1 as number | undefined, expectedState: 'pending' as string | undefined },
    { label: 'rejected (3) detail fallback', auditStatus: 3, resultActionRef: undefined as string | undefined, detailActionItem: undefined as ArkmeTimelineItem | undefined, expectedAuditStatus: 3 as number | undefined, expectedState: 'rejected' as string | undefined },
    { label: 'authoritative chat detail omits auditStatus (passed)', auditStatus: 1, resultActionRef: 'act:art-1' as string | undefined, detailActionItem: { itemUid: 'art-1', senderName: '我', isMe: true, sendAtMillis: 300, title: '长文', textContent: '长文正文', status: 1, sequence: 31, messageActionRef: 'act:art-1' } as ArkmeTimelineItem, expectedAuditStatus: undefined as number | undefined, expectedState: undefined as string | undefined },
  ])('projects ArkmeLongArticleDialog publish receipt auditStatus accurately ($label)', async ({ auditStatus, resultActionRef, detailActionItem, expectedAuditStatus, expectedState }) => {
    vi.stubGlobal('window', { confirm: () => true, addEventListener: vi.fn(), removeEventListener: vi.fn(), setInterval, clearInterval })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'provider.capabilities') return { features: { markdownLongArticles: false } }
      if (operation === 'source.send-rich') {
        return {
          sourceRef: 'source-group', itemUid: 'art-1', status: 1, auditStatus, sequence: 31, localState: 'synced',
          ...(resultActionRef === undefined ? {} : { messageActionRef: resultActionRef }),
        }
      }
      if (operation === 'source.long-article.detail') {
        if (detailActionItem === undefined) throw new Error('detail unavailable')
        return {
          sourceRef: 'source-group', itemUid: 'art-1', title: '长文', textContent: '长文正文', textFormat: 'plain',
          sendAtMillis: 300, updateAtMillis: 300, version: 1, editable: true,
          recordDurationMillis: 0, editDurationMillis: 0, thinkingDurationMillis: 0,
          actionItem: detailActionItem,
        }
      }
      return undefined
    })

    let createdItem: ArkmeTimelineItem | undefined
    await act(async () => {
      renderer = create(
        <ArkmeLongArticleDialog
          sourceRef="source-group"
          sendOnConfirm
          onClose={() => {}}
          onCreated={item => { createdItem = item }}
        />,
      )
    })
    const titleInput = renderer!.root.findByType('input')
    const textarea = renderer!.root.findByType('textarea')
    await act(async () => {
      titleInput.props.onChange({ target: { value: '长文标题' } })
      textarea.props.onChange({ target: { value: '长文正文' } })
    })
    const publishBtn = renderer!.root.findAllByType('button').find(btn => btn.props.children === '发布')!
    await act(async () => {
      publishBtn.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createdItem).toBeDefined()
    expect(createdItem!.status).toBe(1)
    expect(createdItem!.auditStatus).toBe(expectedAuditStatus)

    await act(async () => {
      renderer!.update(
        <>
          <ArkmeMessageReadReceiptLine source={groupSource()} item={createdItem!} defaultUnread>
            <span>长文气泡</span>
          </ArkmeMessageReadReceiptLine>
          <ArkmeMessageAuditStatus source={groupSource()} item={createdItem!} />
        </>,
      )
    })
    if (expectedState !== undefined) {
      expect(mocks.store.register).not.toHaveBeenCalled()
      expect(renderer!.root.findByProps({ 'data-arkme-message-audit-status': expectedState })).toBeDefined()
    } else {
      expect(mocks.store.register).toHaveBeenCalled()
      expect(renderer!.root.findAllByProps({ 'aria-label': '消息审核状态' })).toHaveLength(0)
    }
  })
})
