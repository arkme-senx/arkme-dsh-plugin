import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSourceItem } from '../src/types.js'
import type { ReactionNotification } from '../src/reaction-contract.js'
import { ArkmeRootChatPreview } from '../src/client/ArkmeVirtualWorkspace.js'
import { ArkmeReactionNotificationPreview } from '../src/client/ArkmeReactionNotification.js'
import { arkmeComposerDraftStore as drafts, arkmeSourceComposerDraftKey } from '../src/client/composer-draft-store.js'
import { ConversationActionFeedbackContext } from '../src/client/use-conversation-action-feedback.js'

const { open, begin, seen, rows, storeState } = vi.hoisted(() => ({
 open: vi.fn(),
 begin: vi.fn(),
 seen: vi.fn(),
 rows: [] as ReactionNotification[],
 storeState: { hasMore: false, uiListeners: new Set<() => void>(), uiView: { mode: 'source', selectedSource: { sourceKey: 'chat', sourceRef: 'signed' } as { sourceKey?: string; sourceRef?: string } | undefined } },
}))
vi.mock('../src/client/auth-store.js', () => {
 const state = { auth: { status: 'authenticated', environment: 'test', userId: 42 } }
 return { arkmeAuthStore: { subscribe: () => () => {}, getSnapshot: () => state } }
})
vi.mock('../src/client/reaction-notifications.js', () => ({ reactionNotifications: {
 subscribe: () => () => {}, getSnapshot: () => 0, startHighlights: vi.fn(), highlights: () => undefined,
 forSource: (_scope: string, key: string) => rows.filter(row => row.sourceKey === key),
 forAccount: () => [...rows],
 hasMoreForScope: () => storeState.hasMore,
 get hasMore() { return storeState.hasMore },
 beginViewing: begin,
 seen,
} }))
vi.mock('../src/client/ui-controller.js', () => ({ arkmeUi: {
 showConversationTarget: open,
 subscribe: (fn: () => void) => { storeState.uiListeners.add(fn); return () => { storeState.uiListeners.delete(fn) } },
 getViewSnapshot: () => storeState.uiView,
} }))
const source: ArkmeSourceItem = { sourceKey: 'chat', sourceRef: 'signed', kind: 'private_chat', peerUserId: 2, displayName: '备注名', activeAtMillis: 200, latestPreview: '最新普通消息', unreadCount: 0 }
const notice = (id: string, itemUid = id, at = 100, sourceKey = 'chat'): ReactionNotification => ({
 id, itemUid, sourceKey, revision: 1, actorUserId: 2, actorName: '昵称', recordOwnerUserId: 42, sendAtMillis: 10, text: `原消息 ${itemUid}`,
 selections: [{ key: id, expression: { emoji: 'surprised_face', hand: 'thumb_up', text: '稳了' }, at }],
})
let ui: ReactTestRenderer | undefined
const marker = () => ui!.root.findByProps({ 'data-arkme-reaction-notice': true })
const html = () => JSON.stringify(ui!.toJSON())
beforeEach(() => {
 rows.push(notice('old'))
 storeState.hasMore = false
 storeState.uiView = { mode: 'source', selectedSource: { sourceKey: 'chat', sourceRef: 'signed' } }
 storeState.uiListeners.clear()
 open.mockClear()
 begin.mockClear()
 seen.mockReset()
 seen.mockImplementation(async (_scope: string, items: readonly ReactionNotification[]) => ({ acknowledged: items.length, failed: 0 }))
})
afterEach(() => { act(() => { ui?.unmount(); drafts.clearAccount(42) }); ui = undefined; rows.splice(0); vi.useRealTimers() })

describe('independent conversation reaction reminder', () => {
 it.each(['private_chat', 'group_chat'] as const)('keeps %s latest messages through unread, read and new reaction transitions', kind => {
  act(() => { ui = create(<ArkmeRootChatPreview source={{ ...source, kind, unreadCount: 1 }} />) })
  expect(html()).toContain('最新普通消息')
  expect(html()).not.toContain('原消息 old')
  expect(marker()).toBeTruthy()
  act(() => ui!.update(<ArkmeRootChatPreview source={{ ...source, kind, unreadCount: 0 }} />))
  expect(html()).toContain('最新普通消息')
  rows.push(notice('new-reaction', 'earlier-message', 400))
  act(() => ui!.update(<ArkmeRootChatPreview source={{ ...source, kind, latestPreview: '我刚发出的新消息', activeAtMillis: 300 }} />))
  expect(html()).toContain('我刚发出的新消息')
  expect(html()).not.toContain('原消息 earlier-message')
  rows.splice(0)
  act(() => ui!.update(<ArkmeRootChatPreview source={{ ...source, kind, latestPreview: '我刚发出的新消息', activeAtMillis: 300 }} />))
  expect(html()).toContain('我刚发出的新消息')
  expect(ui!.root.findAllByProps({ 'data-arkme-reaction-notice': true })).toHaveLength(0)
  expect(begin).not.toHaveBeenCalled()
 })

 it('keeps draft presentation alongside the badge and restores the latest message when cleared', () => {
  const key = arkmeSourceComposerDraftKey(42, source)
  act(() => { drafts.setText(key, '还没写完'); ui = create(<ArkmeRootChatPreview source={source} />) })
  expect(html()).not.toContain('[草稿]')
  act(() => drafts.markConversationLeft(key!, Date.now()))
  expect(html()).toContain('[草稿]'); expect(html()).toContain('还没写完'); expect(marker()).toBeTruthy()
  act(() => drafts.clear(key))
  expect(html()).toContain('最新普通消息'); expect(html()).not.toContain('原消息 old')
 })

 it('does not open on hover or focus, toggles on click without acknowledgement, and locates only the selected original message', () => {
  rows.push(notice('new', 'another', 150))
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={source} />) })
  expect(marker().props.onMouseEnter).toBeUndefined()
  expect(marker().props.onFocus).toBeUndefined()
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  act(() => marker().props.onClick({ stopPropagation() {} }))
  const dialog = ui!.root.findByProps({ role: 'dialog' })
  const jumpButtons = dialog.findAllByProps({ className: 'arkme-conversation-reaction-item' })
  expect(jumpButtons).toHaveLength(2)
  expect(jumpButtons[0]!.props['aria-label']).toContain('备注名')
  expect(jumpButtons[0]!.props['aria-label']).toContain('another')
  // Ensure per-item dismiss buttons are siblings, never nested inside jump buttons.
  for (const jumpButton of jumpButtons) {
   expect(jumpButton.findAllByType('button')).toHaveLength(1)
  }
  expect(dialog.findAllByType('img')).toHaveLength(4)
  expect(begin).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled(); expect(seen).not.toHaveBeenCalled()
  act(() => jumpButtons[1]!.props.onClick())
  expect(begin).toHaveBeenCalledWith('chat', 'old')
  expect(open).toHaveBeenCalledWith(source, 'old', 10, 42, undefined, true)
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
 })

 it('toggles closed on second badge click and closes when active conversation switches', () => {
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={source} />) })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
  act(() => {
   storeState.uiView = { mode: 'source', selectedSource: { sourceKey: 'other', sourceRef: 'other-ref' } }
   for (const fn of storeState.uiListeners) fn()
  })
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
 })

 it('supports single-item dismissal without closing popover and per-conversation dismiss all with honest hasMore label', async () => {
  const feedback = vi.fn()
  const second = notice('new', 'another', 150)
  rows.push(second)
  act(() => {
   ui = create(<ConversationActionFeedbackContext.Provider value={feedback}>
    <ArkmeReactionNotificationPreview source={source} />
   </ConversationActionFeedbackContext.Provider>)
  })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  const dismissSingle = ui!.root.findByProps({ 'data-arkme-reaction-dismiss-item': 'new' })
  await act(async () => { dismissSingle.props.onClick({ stopPropagation() {} }) })
  expect(seen).toHaveBeenCalledWith('test:42', [second])
  expect(begin).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  // Popover stays open after single-item dismiss while items remain.
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)

  const dismissAll = ui!.root.findByProps({ 'data-arkme-reaction-dismiss-all': true })
  expect(dismissAll.children.join('')).toBe('全部已读')
  await act(async () => { dismissAll.props.onClick() })
  expect(seen).toHaveBeenLastCalledWith('test:42', [second, rows[0]])
  expect(feedback).toHaveBeenCalledWith('已将当前会话表态标为已读')
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)

  storeState.hasMore = true
  act(() => {
   ui!.update(<ConversationActionFeedbackContext.Provider value={feedback}>
    <ArkmeReactionNotificationPreview source={source} />
   </ConversationActionFeedbackContext.Provider>)
  })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(ui!.root.findByProps({ 'data-arkme-reaction-dismiss-all': true }).children.join('')).toBe('已读当前 2 条')
 })

 it('shows cross-conversation clear footer only when multiple chats have unread reactions and requires inline confirmation', async () => {
  const feedback = vi.fn()
  act(() => {
   ui = create(<ConversationActionFeedbackContext.Provider value={feedback}>
    <ArkmeReactionNotificationPreview source={source} />
   </ConversationActionFeedbackContext.Provider>)
  })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(ui!.root.findAllByProps({ 'data-arkme-reaction-dismiss-account': true })).toHaveLength(0)

  const otherChatNotice = notice('other-chat-1', 'msg-9', 300, 'chat-2')
  rows.push(otherChatNotice)
  act(() => {
   ui!.update(<ConversationActionFeedbackContext.Provider value={feedback}>
    <ArkmeReactionNotificationPreview source={source} />
   </ConversationActionFeedbackContext.Provider>)
  })
  const clearAllTrigger = ui!.root.findByProps({ 'data-arkme-reaction-dismiss-account': true })
  expect(clearAllTrigger.children.join('')).toBe('清空所有会话表态（共 2 条）')
  act(() => clearAllTrigger.props.onClick())
  expect(seen).not.toHaveBeenCalled()
  act(() => ui!.root.findByProps({ 'data-arkme-reaction-cancel-clear-all': true }).props.onClick())
  expect(seen).not.toHaveBeenCalled()
  act(() => ui!.root.findByProps({ 'data-arkme-reaction-dismiss-account': true }).props.onClick())
  await act(async () => { ui!.root.findByProps({ 'data-arkme-reaction-confirm-clear-all': true }).props.onClick() })
  expect(seen).toHaveBeenCalledWith('test:42', [rows[0], otherChatNotice])
  expect(feedback).toHaveBeenCalledWith('已清空 2 条表态提醒')
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
 })

 it('surfaces inline alert error when dismissal fails', async () => {
  seen.mockResolvedValueOnce({ acknowledged: 0, failed: 1, error: '网络超时，请重试' })
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={source} />) })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  await act(async () => { ui!.root.findByProps({ 'data-arkme-reaction-dismiss-all': true }).props.onClick() })
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1)
  expect(ui!.root.findByProps({ role: 'alert' }).children.join('')).toContain('网络超时，请重试')
 })

 it('counts distinct original messages, displays each actor and uses reaction time rather than original message time', () => {
  rows.splice(0, rows.length, notice('a', 'same', 1000), { ...notice('b', 'same', 2000), actorUserId: 3, actorName: '另一位同事' }, notice('c', 'other', 3000))
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={{ ...source, kind: 'group_chat' }} />) })
  expect(marker().props['aria-label']).toBe('2 条消息收到新表态')
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(html()).toContain('另一位同事')
  expect(ui!.root.findAllByType('time').map(time => time.props.dateTime)).toEqual([3000, 2000, 1000].map(at => new Date(at).toISOString()))
 })

 it('does not open when disabled and closes an open popup when removal starts or source changes', () => {
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={source} />) })
  act(() => marker().props.onClick({ stopPropagation() {} }))
  act(() => ui!.update(<ArkmeReactionNotificationPreview source={source} disabled />))
  act(() => marker().props.onClick({ stopPropagation() {} }))
  expect(marker().props.disabled).toBe(true)
  expect(ui!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  expect(open).not.toHaveBeenCalled()
  act(() => ui!.update(<ArkmeReactionNotificationPreview source={source} />))
  act(() => marker().props.onClick({ stopPropagation() {} }))
  act(() => ui!.update(<ArkmeReactionNotificationPreview source={{ ...source, sourceKey: 'other' }} />))
  expect(ui!.toJSON()).toBeNull()
 })

 it('ignores read and withdrawn reactions', () => {
  rows.splice(0, rows.length, { ...notice('read'), unread: false }, { ...notice('withdrawn'), selections: [] })
  act(() => { ui = create(<ArkmeReactionNotificationPreview source={source} />) })
  expect(ui!.toJSON()).toBeNull()
 })
})
