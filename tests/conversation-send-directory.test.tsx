import { ArkmeComposerResourcePicker } from '../src/client/ArkmeComposerResourcePicker.js'
import { detailExtensionSends } from '../src/client/detail-extension-send.js'
import { openLocalSnapshotForward } from '../src/client/local-snapshot-forward.js'
import { selectedTextForwardContent } from '../src/client/selected-text-forward.js'
import { followConversationBottom, isConversationFollowing } from '../src/client/conversation-bottom-follow.js'
import { mentionBotCache } from '../src/client/mention-bot-cache.js'
vi.mock('../src/client/recordings/recording-import-journal.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/recordings/recording-import-journal.js')>(),
  createImportJournal: () => ({ list: async () => [], change: async () => undefined }),
}))
import { ArkmeReadTimeoutError } from '../src/client/read-deadline.js'
import { ArkmeRequestQueueOverflowError } from '../src/request-coordinator.js'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import { ArkmeRecordInputCaptureOwner } from '../src/client/record-input-capture.js'
import { NATIVE_FORWARD_ENTRY, type NativeForwardWindow, type NativeForwardResult } from '../src/client/native-forward-entry.js'
import { ArkmeActionMenu } from '../src/client/ArkmeDshMenu.js'
import { ArkmeArticlePicker } from '../src/client/ArkmeArticlePicker.js'
import { ArkmeLongArticleDialog } from '../src/client/ArkmeLongArticleDialog.js'
import { TeamGroupIdentityPicker } from '../src/client/TeamGroupControls.js'
import { ArkmeSelfRolePicker } from '../src/client/ArkmeSelfRolePicker.js'
import { longArticleWindowBridge } from '../src/client/long-article-window.js'
import { composerArticleKey, composerArticleStore } from '../src/client/composer-article-store.js'
import { ArkmeSelfCalendarPopover } from '../src/client/ArkmeCalendarSurface.js'
import { ArkmeSelfCalendarChip, resetSelfCalendarChipCache } from '../src/client/ArkmeSelfCalendarChip.js'
import { ArkmeCalendarNavigationStatus } from '../src/client/ArkmeCalendarNavigationStatus.js'
import { ArkmeChatCalendar } from '../src/client/ArkmeChatCalendar.js'
import { ArkmeConversationMiniAppStrip } from '../src/client/ArkmeConversationMiniAppStrip.js'
import { ArkmeMiniAppSidebarPanel } from '../src/client/ArkmeMiniAppSidebarPanel.js'
import { ConversationAnalysis } from '../src/client/statistics/ConversationAnalysis.js'
import { arkmeConversationCalendarMiniAppPref } from '../src/client/conversation-calendar-miniapp-config.js'
import { arkmeTagSpaceMiniAppPref } from '../src/client/tag-space-miniapp-config.js'
import { arkmeConversationMembers } from '../src/client/conversation-members-store.js'
import { emojiSample } from './fixtures/emoji.js'
import { Profiler } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arkmeMessagePreparing } from '../src/client/message-preparing-store.js'
import { invalidateDirectMessageAdmission } from '../src/client/direct-message-admission.js'
import { privateChatActions } from '../src/client/private-chat-actions-store.js'
import { resetFileSendPolicy } from '../src/client/file-send-admission.js'
import type {
  ArkmeConversationMemberItem,
  ArkmeMessageCopyLinkSnapshotItem,
  ArkmeSourceItem,
  ArkmeSourceSendResult,
  ArkmeTimelineItem,
  ArkmeTimelinePage,
} from '../src/types.js'

// Shared shells expose consumer props and the computed host style separately.
function renderedComposerStyle(node: import('react-test-renderer').ReactTestInstance) {
  return node.findAll(child => child.type === 'div' && child.props['data-arkme-primary-composer'] === 'true')[0]!.props.style
}

function unifiedFixture(source: ArkmeSourceItem, items: ArkmeTimelineItem[], moments: import('../src/types.js').ArkmeInterwovenMention[] = [], hasMore = false, cursor?: { beforeSequence: number }) {
  const unified: ArkmeUnifiedTimelineWindow = { protocolVersion: 2, events: [
    ...items.map(item => ({ kind: 'message' as const, eventId: item.itemUid, source: 'messages' as const, occurredAtMillis: item.sendAtMillis,
      orderTie: String(item.sequence ?? 0).padStart(12, '0'), contentStatus: 'available' as const, item: { ...item, timelineEventId: item.itemUid } })),
    ...moments.map(item => ({ kind: 'moment' as const, eventId: item.momentId, source: 'interwoven' as const, occurredAtMillis: item.occurredAtMillis,
      orderTie: item.momentId, contentStatus: 'available' as const, item })),
  ].sort((a, b) => a.occurredAtMillis - b.occurredAtMillis),
    sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })), complete: true,
    windowTokens: ['fixture-window'], hasMore, olderHasMore: hasMore, newerHasMore: false,
    ...(cursor ? { olderCursor: `cursor:${cursor.beforeSequence}`, nextCursor: `cursor:${cursor.beforeSequence}` } : {}) }
  return { source, items, unified, hasMore, ...(cursor ? { nextCursor: { unified: { mode: 'older' as const, cursor: `cursor:${cursor.beforeSequence}` } } } : {}) }
}

const mocks = vi.hoisted(() => ({ callArkme: vi.fn(), localTimeline: vi.fn(), mutationOwners: new Map<string, unknown>() }))

// Preserve real mutation state within each case, including source/account switches,
// but do not leak pending intents into the next synthetic account fixture.
// This suite uses the node test renderer; browser selection is covered in its jsdom suite.
// Historical timeline fixtures omit required title/text fields. Supply the DTO defaults
// at the copy boundary; formatting/selection has independent real-DOM coverage.
vi.mock('../src/client/message-copy-text.js', async original => {
  const actual = await original<typeof import('../src/client/message-copy-text.js')>()
  return { arkmeMessageCopyText: (item: ArkmeTimelineItem) => actual.arkmeMessageCopyText({ title: '', textContent: '', ...item }) }
})

// Browser highlight geometry has real-DOM coverage in message-underlines.test.tsx.
// Keep this node-renderer suite focused on conversation state and mutations.
vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('../src/client/record-mutation-feedback.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/record-mutation-feedback.js')>()
  return { ...actual, recordMutationFeedback: (key: string) => {
    if (!mocks.mutationOwners.has(key)) mocks.mutationOwners.set(key, new actual.RecordMutationFeedback())
    return mocks.mutationOwners.get(key)
  } }
})

vi.mock('../src/client/api.js', async () => { const { memberPageFixture, emptyTimelineCacheFixture } = await import('./helpers/member-page-fixture.js')
  const remote = emptyTimelineCacheFixture(memberPageFixture(mocks.callArkme))
  return ({
  callArkme: async (operation: string, ...args: any[]) => {
    if (operation === 'source.timeline' && args[0]?.cursor?.unified?.cacheOnly && mocks.localTimeline.getMockImplementation()) {
      return mocks.localTimeline(...args)
    }
    try { return await remote(operation, ...args) }
    catch (error) {
      // Most of this fixture exercises the existing legacy Host contract.
      if (operation === 'files.capabilities' && (error as Error).message === 'unexpected operation files.capabilities') return { version: 1 }
      throw error
    }
  },
  ArkmeClientError: class ArkmeClientError extends Error {
    constructor(readonly body: {
      code: string
      message: string
      retryable: boolean
      writeOutcome?: 'not_written' | 'unknown'
      writeOutcomeUnknown?: boolean
    }) {
      super(body.message)
    }
  },
}) })

vi.mock('react-dom', () => ({
  createPortal: (children: unknown) => children,
}))
// This suite supplies a partial document stub; real dialog placement is covered
// by self-topic-dialog-layer.test.tsx with React DOM and an inactive workspace.
vi.mock('../src/client/conversation-menu-layer.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/conversation-menu-layer.js')>(),
  conversationMenuLayer: () => document.body,
}))

// React test renderer has no editor DOM. Keep Sidebar/store transitions real;
// the Markdown composer DOM suite exercises Tiptap itself.
vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditor: () => null }
})

import {
  ArkmeConfirmedSendRetentionOwner, ArkmeSurface, ArkmeTimelineMessageHeader, MessageAvatar, arkmeBackgroundSoundCaptureFailureFeedback,
  arkmeCanReeditTimelineMessage, arkmeGroupMentionCandidates, arkmeRealtimeDeltaCoversTimelineGap,
  arkmeTimelineSelfTopicPresentation,
} from '../src/client/ArkmeSidebar.js'
import { ArkmeClientError } from '../src/client/api.js'
import * as memberApi from '../src/client/api.js'
import { ArkmeRichComposerInput } from '../src/client/ArkmeRichComposerInput.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { ArkmeComposerSendButton } from '../src/client/ArkmeComposerSendButton.js'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import { ArkmeSourceBreadcrumb } from '../src/client/ArkmeSourceBreadcrumb.js'
import { ArkmeRecordTopicAssignmentDialog } from '../src/client/ArkmeRecordTopicAssignmentDialog.js'
import { ArkmeTopicCreateDialog } from '../src/client/ArkmeTopicCreateDialog.js'
import { ArkmeTopicDirectoryPopover } from '../src/client/ArkmeTopicDirectoryPopover.js'
import { ArkmeDocumentComposerInput } from '../src/client/ArkmeDocumentComposerInput.js'
import { ArkmeMemberProfileCard } from '../src/client/ArkmeChatMemberActions.js'
import { arkmeResolveBotAvatar } from '../src/client/ArkmeBotAvatarActions.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../src/client/chat-directory-store.js'
import { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../src/client/composer-draft-store.js'
import { arkmeMessageReadReceipts } from '../src/client/message-read-receipt-store.js'
import { arkmeTheme } from '../src/client/arkme-theme.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { invalidateSelfTopicDirectories, resetSelfTopicDirectories, selfTopicDirectory } from '../src/client/self-topic-directory-cache.js'
import { ArkmeConversationMemoryCache } from '../src/client/conversation-memory-cache.js'
import { reactionPreview } from '../src/client/reaction-preview-store.js'

const target: ArkmeSourceItem = {
  sourceRef: 'source-harness', sourceKey: 'chat:harness', kind: 'private_chat', displayName: 'Harness4',
  latestPreview: '@狗才 1', activeAtMillis: 22, unreadCount: 0, latestSequence: 8,
}
const other: ArkmeSourceItem = {
  sourceRef: 'source-other', sourceKey: 'chat:other', kind: 'private_chat', displayName: '其他会话',
  latestPreview: '稍新的消息', activeAtMillis: 40, unreadCount: 1, latestSequence: 4,
}
const group: ArkmeSourceItem = {
  sourceRef: 'source-group', sourceKey: 'chat:group', kind: 'group_chat', displayName: '群聊',
  latestPreview: 'message-784', activeAtMillis: 48, unreadCount: 0, latestSequence: 784,
}
const sendToSelf: ArkmeSourceItem = {
  sourceRef: 'source-self', sourceKey: 'record:self', kind: 'send_to_self', displayName: '发给自己',
  latestPreview: '', activeAtMillis: 48, unreadCount: 0,
}

function activeMembers(count: number): ArkmeConversationMemberItem[] {
  return Array.from({ length: count }, (_, index) => ({
    memberRef: `member-${String(index)}`,
    displayName: `成员${String(index)}`,
    role: 'member',
    status: 'active',
    isSelf: false,
    isOwner: false,
    joinedAtMillis: index + 1,
    recordCount: 0,
    mentionCount: 0,
  }))
}

function deferred<Value>() {
  let resolve!: (value: Value) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function renderedText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(renderedText).join('')
  if (value !== null && typeof value === 'object' && 'children' in value) {
    return renderedText((value as { children?: unknown }).children)
  }
  return ''
}

describe('conversation send directory projection', () => {
  it('exposes group Bot avatar actions on hover and keeps identity matching exact', () => {
    const identity = { itemUid: 'bot-message', name: '助手', directoryKey: 'account-bot-key' }
    const onBotHover = vi.fn()
    const onBotMenu = vi.fn()
    const onBotOpen = vi.fn()
    let avatar: ReactTestRenderer | undefined
    act(() => {
      avatar = create(<MessageAvatar senderKind="bot" bot={identity} profileEnabled={false}
        onOpen={vi.fn()} onContextMenu={vi.fn()} onBotHover={onBotHover} onBotMenu={onBotMenu} onBotOpen={onBotOpen} />)
    })
    const button = avatar!.root.findByProps({ 'data-arkme-bot-avatar': 'bot-message' })
    const anchor = { getBoundingClientRect: () => ({ left: 12, top: 34, right: 56, bottom: 78 }) }
    act(() => { button.props.onPointerEnter({ pointerType: 'mouse', buttons: 0, currentTarget: anchor }) })
    expect(onBotHover).toHaveBeenCalledWith(identity, anchor)
    act(() => { button.props.onClick({ stopPropagation: vi.fn(), currentTarget: anchor }) })
    expect(onBotOpen).toHaveBeenCalledWith(identity)
    expect(onBotMenu).not.toHaveBeenCalled()
    act(() => { button.props.onContextMenu({ stopPropagation: vi.fn(), preventDefault: vi.fn(), currentTarget: anchor }) })
    expect(onBotMenu).toHaveBeenCalledWith(identity, anchor.getBoundingClientRect())
    act(() => { avatar?.unmount() })

    const group = { directoryKey: 'account-bot-key', name: '助手', botRef: 'group-ref' }
    const sameNameOtherBot = { directoryKey: 'other-account-key', name: '助手', botRef: 'wrong-ref' }
    expect(arkmeResolveBotAvatar(identity.directoryKey, [sameNameOtherBot, group] as never, [])).toEqual({ group })
    expect(arkmeResolveBotAvatar(undefined, [group] as never, [])).toEqual({})
  })

  let renderer: ReactTestRenderer | undefined
  let timeline: ArkmeTimelineItem[]
  let aroundTimeline: ArkmeTimelineItem[] | undefined
  let aroundOlderHasMore = false
  let aroundOlderCursor: { beforeSequence: number } | undefined
  let aroundNewerHasMore = false
  let aroundNewerCursor: { afterSequence: number } | undefined
  let newerTimelinePages = new Map<number, {
    items: ArkmeTimelineItem[]
    hasMore: boolean
    nextCursor?: { afterSequence: number }
  }>()
  let olderTimelinePages = new Map<number, {
    items: ArkmeTimelineItem[]
    hasMore: boolean
    nextCursor?: { beforeSequence: number }
  }>()
  let copiedQuickLinkExtensionText = ''
  let copiedQuickLinkItems: ArkmeMessageCopyLinkSnapshotItem[]
  let activeSource = target

  function visibleReadRows(bottom = 560) {
    return renderer?.root.findAll(node => typeof node.type === 'string' && node.props['data-arkme-read-sequence'] !== undefined)
      .map(row => ({ dataset: { arkmeReadSequence: row.props['data-arkme-read-sequence'] },
        getBoundingClientRect: () => ({ top: bottom - 20, bottom }) })) ?? []
  }

  it.each([['background-read', 'private'], ['previous-realtime', 'private'], ['background-read', 'group'], ['previous-realtime', 'group']] as const)('keeps an in-flight send visible through %s in %s chat', async (trigger, kind) => {
    const selected = kind === 'group' ? { ...group, latestSequence: 8 } : target
    activeSource = selected; arkmeUi.selectSource(selected)
    const api = await import('../src/client/api.js')
    const base = mocks.callArkme.getMockImplementation()!
    const pending = deferred<unknown>()
    const old = { itemUid: 'diag-existing', sequence: 8, senderName: 'peer', isMe: false, sendAtMillis: 8, textContent: 'existing', status: 1 }
    let reads = 0
    let sentUid = '', sentRelation = ''
    let revised: ArkmeTimelineItem | undefined
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'files.capabilities') return Promise.resolve({ version: 1 }) as any
      if (operation === 'source.timeline') {
        if ((params as any)?.cursor?.unified?.cacheOnly) return Promise.reject(new ArkmeClientError({code:'chat-timeline-cache-miss',message:'empty',retryable:false}))
        reads++
        const page = unifiedFixture(selected, revised ? [old, revised] : [old])
        if (revised) {
          const event = page.unified.events.find(event => event.kind === 'message' && event.item.itemUid === revised!.itemUid)
          if (event?.kind === 'message') { event.eventId = revised.timelineEventId!; event.orderTie = revised.timelineOrderTie!; event.item = revised }
        }
        return Promise.resolve(page) as any
      }
      if (operation === 'source.read-receipts.summary-list') {
        return Promise.resolve({ sourceRef: selected.sourceRef, conversationKind: kind === 'private' ? 'private_chat' : 'group_chat',
          items: (params as any).items.map((item: any) => ({ ...item, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' })) }) as any
      }
      if (operation === 'source.send-text' || operation === 'source.send-rich') {
        sentUid = (params as any).recordUid
        sentRelation = (params as any).relationUid
        return pending.promise as any
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 1400, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({top:0,bottom:600}),querySelectorAll:()=>[],scrollTo:vi.fn() }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.className === 'arkme-conversation-panel' ? body : null,
    }) })
    act(() => arkmeComposerDraftStore.setText(arkmeSourceComposerDraftKey(42, selected)!, 'in-place send'))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(sentUid).not.toBe('')
    const visible = () => renderer!.root.findAllByProps({'data-arkme-message-item-uid':sentUid}).length
    const originalRow = renderer!.root.findByProps({'data-arkme-message-item-uid':sentUid})
    const originalBubble = originalRow.findByProps({'aria-label':'打开快记详情'})
    const before = visible()
    expect(before).toBe(1)
    act(() => originalBubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const findMenu = () => renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '消息操作')!
    const openMenu = findMenu()
    const menuActions = () => findMenu().props.actions.filter(Boolean)
    expect(menuActions().find((action: any) => action.id === 'link').disabled).toBe(true)
    await act(async () => {
      if (trigger === 'background-read') {
        arkmeChatTimelineDelta.applyTimelineChange({sourceKey:selected.sourceKey!,timelineItemKey:'diag-existing-key',changeKind:'reedited',changeVersion:1,relationTerminal:false,throughSequence:8})
        await new Promise(resolve=>setTimeout(resolve,350))
      } else {
        arkmeChatTimelineDelta.publish([{source:{...selected,latestSequence:9},items:[{...old,itemUid:'previous-arrival',sequence:9,sendAtMillis:9,timelineEventId:'previous-arrival',timelineOrderTie:'9',timelineItemKey:'previous-key'}]}])
      }
    })
    const afterRefresh = visible()
    expect(findMenu()).toBe(openMenu)
    const ownSequence = trigger === 'background-read' ? 9 : 10
    await act(async () => { pending.resolve({sourceRef:selected.sourceRef,itemUid:sentUid,status:1,localState:'synced',sequence:ownSequence}) })
    const afterAck = visible()
    expect(findMenu()).toBe(openMenu)
    const canonical = { ...old, itemUid: sentUid, sequence: ownSequence, sendAtMillis: 48, title: '', textContent: 'in-place send', isMe: true,
      templateKind: 1, recordVersion: 1, timelineEventId: `canonical:${sentUid}`, timelineOrderTie: sentRelation, timelineItemKey: 'diag-new-key', messageActionRef: 'diag-action' }
    await act(async () => { arkmeChatTimelineDelta.publish([{ source: { ...selected, latestSequence: ownSequence }, items: [canonical] }]) })
    const afterLive = visible()
    expect(findMenu()).toBe(openMenu)
    expect(menuActions().find((action: any) => action.id === 'link').disabled).toBe(false)
    expect(openMenu.props.point).toEqual({ x: 120, y: 180 })
    expect(afterAck).toBe(1)
    expect(afterLive).toBe(1)
    expect(renderer!.root.findByProps({'data-arkme-message-item-uid':sentUid})).toBe(originalRow)
    expect(renderer!.root.findByProps({'data-arkme-message-item-uid':sentUid}).findByProps({'aria-label':'打开快记详情'})).toBe(originalBubble)
    expect(afterRefresh).toBe(1)
    expect(menuActions().some((action: any) => action.id === 'edit')).toBe(true)
    await act(async () => {
      arkmeMessageReadReceipts.retry({ sourceRef: selected.sourceRef, sourceKey: selected.sourceKey!,
        conversationKind: kind === 'private' ? 'private_chat' : 'group_chat', itemUid: sentUid, sequence: ownSequence })
      await new Promise(resolve => setTimeout(resolve, 200))
    })
    expect(originalRow.findAllByProps({ 'data-arkme-read-receipt-indicator': 'all-read' })).toHaveLength(1)
    expect(findMenu()).toBe(openMenu)
    revised = { ...canonical, textContent: 'edited in place', hasManualEdit: true, updateAtMillis: 49, editDurationMillis: 100, recordVersion: 2, messageActionRef: 'diag-action-v2' }
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: selected.sourceKey!, timelineItemKey: 'diag-new-key',
        changeKind: 'reedited', changeVersion: 2, relationTerminal: false, throughSequence: ownSequence })
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(findMenu()).toBe(openMenu)
    expect(renderedText(originalRow)).toContain('edited in place')
    await act(async () => { menuActions().find((action: any) => action.id === 'link').onSelect() })
    expect(api.callArkme).toHaveBeenCalledWith('source.message-copy-link', { sourceRef: selected.sourceRef, actionRefs: ['diag-action-v2'] }, expect.any(AbortSignal))
    act(() => originalBubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    expect(findMenu()).toBeDefined()
    await act(async () => {
      if (trigger === 'background-read') arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: selected.sourceKey!, timelineItemKey: 'diag-new-key',
        changeKind: 'deleted', changeVersion: 3, relationTerminal: true, throughSequence: ownSequence })
      else arkmeUi.selectSource(other)
    })
    expect(findMenu()).toBeUndefined()
  })

  it.each(['stale-bottom', 'offline-history', 'timeout-history', 'browser-timeout-history', 'success-bottom'] as const)('drains realtime hints after an in-flight refresh: %s', async mode => {
    const api = await import('../src/client/api.js')
    const { ArkmeClientError } = api
    const base = mocks.callArkme.getMockImplementation()!
    const refresh = deferred<unknown>()
    const old = { itemUid: 'diag-old', sequence: 8, senderName: 'peer', isMe: false, sendAtMillis: 8, textContent: 'old', status: 1 }
    const fresh = { ...old, itemUid: 'diag-new', sequence: 10, sendAtMillis: 10, textContent: 'new' }
    let reads = 0
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if ((params as any)?.cursor?.unified?.cacheOnly) return Promise.reject(new ArkmeClientError({code:'chat-timeline-cache-miss',message:'empty',retryable:false}))
      reads++
      if (reads === 2) return refresh.promise as any
      const page = unifiedFixture(target, reads === 1 ? [old] : [old, fresh])
      page.unified.newerCursor = 'tail'
      return Promise.resolve(page) as any
    })
    const body = { scrollTop: mode.endsWith('history') ? 300 : 1400, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({top:0,bottom:600}),querySelectorAll:()=>[],scrollTo:vi.fn() }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(reads).toBe(1)
    if (mode.endsWith('history')) act(() => {
      // Initial entry intentionally aligns latest. Establish real reading intent
      // afterwards, rather than relying on the node mock's pre-mount scrollTop.
      body.scrollTop = 300
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
    })
    await act(async () => { arkmeChatTimelineDelta.publish([{source:{...target,latestSequence:9},items:[{...fresh,sequence:9}]}]) })
    expect(reads).toBe(2)
    await act(async () => { for (let n = 0; n < 100; n++) arkmeChatTimelineDelta.publish([{source:{...target,latestSequence:10+n},items:[{...fresh,sequence:10+n}]}]) })
    expect(reads).toBe(2)
    const readingTop = body.scrollTop
    await act(async () => {
      if (mode === 'browser-timeout-history') refresh.reject(new ArkmeReadTimeoutError())
      else if (mode === 'success-bottom') refresh.resolve(unifiedFixture(target, [old]))
      else refresh.reject(new ArkmeClientError({ code: mode === 'stale-bottom' ? 'chat-timeline-stale' : mode === 'timeout-history' ? 'arkme-timeout' : 'arkme-network-error', message:'读取暂时失效',retryable:true,recovery:{owner:'host'} } as never))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)) })
    expect(reads).toBe(3)
    expect(renderedText(renderer!.toJSON())).not.toContain('读取暂时失效')
    expect(renderedText(renderer!.toJSON())).not.toContain('读取超时')
    expect(renderer!.root.findAllByProps({'data-arkme-message-item-uid':'diag-new'})).toHaveLength(1)
    expect(body.scrollTop).toBe(mode.endsWith('history') ? readingTop : body.scrollHeight - body.clientHeight)
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)) })
    expect(reads).toBe(3)
  })

  it.each([true, false])('shows an actionable read failure only once (cached: %s)', async cached => {
    const api = await import('../src/client/api.js')
    const base = mocks.callArkme.getMockImplementation()!
    let reads = 0
    const old = { itemUid: 'read-old', sequence: 8, senderName: 'peer', isMe: false, sendAtMillis: 8, textContent: 'cached message', status: 1 }
    const failure = cached ? '此会话已无法访问' : 'Arkme 服务请求超时'
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if ((params as any)?.cursor?.unified?.cacheOnly) return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'empty', retryable: false }))
      reads++
      if (reads === (cached ? 2 : 1)) return Promise.reject(new ArkmeClientError({ code: cached ? 'source-forbidden' : 'arkme-timeout', message: failure, retryable: !cached, recovery: { owner: 'host' } } as never))
      return Promise.resolve(unifiedFixture(target, [old])) as any
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    if (cached) await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: 'changed', changeKind: 'reedited', changeVersion: 1, relationTerminal: false, throughSequence: 8 }) })
    expect(renderedText(renderer!.toJSON()).split(failure)).toHaveLength(2)
    if (!cached) {
      const retry = renderer!.root.findAllByType('button').find(node => renderedText(node.props.children) === '重新加载')!
      await act(async () => { retry.props.onClick() })
      expect(renderedText(renderer!.toJSON())).not.toContain(failure)
      expect(renderedText(renderer!.toJSON())).toContain('cached message')
    }
  })

  it('keeps a background member failure in the member owner instead of the message body', async () => {
    const api = await import('../src/client/api.js')
    const base = api.callArkme
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'source.members.page') return Promise.reject(new ArkmeClientError({ code: 'arkme-timeout', message: 'Arkme 服务请求超时', retryable: true, recovery: { owner: 'host' } } as never))
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(arkmeConversationMembers.get('test:42', target).error).toBe('Arkme 服务请求超时')
    expect(renderedText(renderer!.toJSON())).not.toContain('Arkme 服务请求超时')
  })

  it('does not erase a send failure when a background timeline read succeeds', async () => {
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.send-text') throw new Error('发送结果待确认，不能重复发送')
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('测试失败') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(renderedText(renderer!.toJSON())).toContain('发送结果待确认，不能重复发送')
    await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: 'changed', changeKind: 'reedited', changeVersion: 1, relationTerminal: false, throughSequence: 8 }) })
    expect(renderedText(renderer!.toJSON())).toContain('发送结果待确认，不能重复发送')
  })

  it('updates the mounted row from a committed edit and rejects an older in-flight copy after removal', async () => {
    const api = await import('../src/client/api.js')
    const base = mocks.callArkme.getMockImplementation()!
    const delayed = deferred<unknown>()
    const old = { itemUid: 'sync-old', timelineItemKey: 'sync-occurrence', sequence: 8,
      recordVersion: 1, senderName: '我', isMe: true, sendAtMillis: 8, title: '', textContent: '同步前正文', status: 1 }
    let reads = 0
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if ((params as any)?.cursor?.unified?.cacheOnly) return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'empty', retryable: false }))
      return (++reads === 1 ? Promise.resolve(unifiedFixture(target, [{ ...old, messageActionsV2: true }])) : delayed.promise) as any
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain('同步前正文')
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: old.timelineItemKey,
        changeKind: 'reedited', changeVersion: 2, relationTerminal: false, throughSequence: 8 })
    })
    expect(reads).toBe(2)
    await act(async () => arkmeChatTimelineDelta.applySyncProjections([{ sourceKey: target.sourceKey!, changes: [
      { itemKey: old.timelineItemKey, revision: 2, version: 2, item: { ...old, recordVersion: 2, textContent: '同步后正文' } },
    ] }]))
    expect(renderedText(renderer!.toJSON())).toContain('同步后正文')
    expect(renderedText(renderer!.toJSON())).not.toContain('同步前正文')
    await act(async () => arkmeChatTimelineDelta.applySyncProjections([{ sourceKey: target.sourceKey!, changes: [
      { itemKey: old.timelineItemKey, revision: 3, version: 2 },
    ] }]))
    expect(renderedText(renderer!.toJSON())).not.toContain('同步后正文')
    await act(async () => { delayed.resolve(unifiedFixture(target, [old])) })
    expect(renderedText(renderer!.toJSON())).not.toContain('同步前正文')
    expect(reads).toBe(2)
  })

  it('renders continuous confirmed unified arrivals before refresh completion with stable row identities', async () => {
    const api = await import('../src/client/api.js')
    const base = mocks.callArkme.getMockImplementation()!
    const blocked = deferred<unknown>()
    const old = { itemUid: 'live-old', sequence: 8, senderName: 'peer', isMe: false, sendAtMillis: 8, title: '', textContent: 'old', status: 1 }
    let reads = 0
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if ((params as any)?.cursor?.unified?.cacheOnly) return Promise.reject(new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'empty', retryable: false }))
      return (++reads === 1 ? Promise.resolve(unifiedFixture(target, [old])) : blocked.promise) as any
    })
    const body = { scrollTop: 1400, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }), querySelectorAll: (selector: string) => selector === '[data-arkme-read-sequence]' ? visibleReadRows() : [], scrollTo: vi.fn() }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    await act(async () => { arkmeChatDirectory.upsert({ ...target, conversationRef: target.sourceRef }) })
    const discoveryOperations = ['source.members.page', 'files.send.tasks', 'source.record-reedit.resume']
    const discoveries = () => mocks.callArkme.mock.calls.filter(([op]) => discoveryOperations.includes(op)).length
    const initialDiscoveries = discoveries()
    const received: ArkmeTimelineItem[] = []
    await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: 'old-relation',
      changeKind: 'reedited', changeVersion: 1, relationTerminal: false, throughSequence: 8 }) })
    for (let n = 9; n <= 28; n++) {
      const incoming = { ...old, itemUid: `live-${n}`, sequence: n, sendAtMillis: n, textContent: `live ${n}`,
        timelineEventId: `live-${n}`, timelineOrderTie: String(n), timelineItemKey: `relation-${n}` }
      received.push(incoming)
      await act(async () => {
        arkmeChatDirectory.upsert({ ...target, sourceRef: `rotated-${n}`, conversationRef: target.sourceRef, latestSequence: n, unreadCount: n - 8 })
        arkmeChatTimelineDelta.publish([{ source: { ...target, latestSequence: n }, items: [incoming] }])
      })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-conversation-row': `message:live-${n}` }).length).toBeGreaterThan(0)
      await act(async () => { for (const [frame] of vi.mocked(requestAnimationFrame).mock.calls.splice(0)) frame(0) })
      expect(arkmeChatDirectory.unreadCount(target.sourceRef)).toBe(0)
    }
    expect(discoveries()).toBe(initialDiscoveries)
    expect(reads).toBe(2)
    await act(async () => { blocked.resolve(unifiedFixture(target, [old, ...received])) })
    for (const incoming of received) expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
    expect(body.scrollTop).toBe(1400)
  })

  it.each([target, group])('unified window renders auxiliary-only $kind pages and refreshes the same event identity', async selected => {
    activeSource = selected
    arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    let text = '统一来源初始正文'
    const modes: string[] = []
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        const query = params?.cursor?.unified
        if (query?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'no cache', retryable: false })
        modes.push(query?.mode ?? 'initial')
        const unified: ArkmeUnifiedTimelineWindow = { protocolVersion: 2,
          events: [{ eventId: 'stable-event', source: 'world_public', occurredAtMillis: 100, orderTie: 'stable', contentStatus: 'available', kind: 'external', title: '公开快记', text }],
          sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: source === 'world_public' ? 'ready' : 'not_applicable', itemCount: source === 'world_public' ? 1 : 0 })),
          complete: true, windowTokens: ['opaque-window'], hasMore: false, olderHasMore: false, newerHasMore: false }
        return { source: selected, items: [], unified, hasMore: false }
      }
      if (['source.interwoven-moments', 'source.ai-polish.notices', 'source.member-events'].includes(operation)) throw new Error('legacy structure query')
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain(text)
    text = '同一事件已编辑'
    await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: selected.sourceKey!, timelineItemKey: 'stable', changeKind: 'reedited', changeVersion: 1, relationTerminal: false, throughSequence: 0 }) })
    expect(renderedText(renderer!.toJSON())).toContain(text)
    expect(renderedText(renderer!.toJSON())).not.toContain('统一来源初始正文')
    expect(modes).toContain('refresh')
    const timelineReads = mocks.callArkme.mock.calls.filter(([op, params]) => op === 'source.timeline' && !params?.cursor?.unified?.cacheOnly)
    expect(timelineReads[0]?.[1]?.background).not.toBe(true)
    expect(timelineReads.some(([, params]) => params?.background === true)).toBe(true)
    expect(mocks.callArkme.mock.calls.some(([op]) => ['source.interwoven-moments', 'source.ai-polish.notices', 'source.member-events'].includes(op))).toBe(false)
  })

  it.each([true, false])('consumes an interwoven invalidation once when references rotate (messages: %s)', async withMessages => {
    vi.useFakeTimers()
    try {
      activeSource = target; arkmeUi.selectSource(target)
      const base = mocks.callArkme.getMockImplementation()!
      let reads = 0
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'source.timeline') {
          reads++
          // Bound a broken effect loop so the regression fails instead of hanging.
          if (reads > 4) return await new Promise(() => {})
          return unifiedFixture(target, withMessages ? [{ itemUid: 'message-8', sequence: 8, senderName: '对方', isMe: false, sendAtMillis: 90, textContent: '正文', status: 1 }] : [], [{ momentId: 'stable-moment', momentRef: `opaque-${reads}`,
            occurredAtMillis: 100, groupName: '群', senderName: '对方', senderIsMe: false, summary: '交织', degraded: false }])
        }
        return base(operation, params, signal)
      })
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      const initialReads = reads
      expect(initialReads).toBe(1)
      await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey); await vi.advanceTimersByTimeAsync(300) })
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(reads - initialReads).toBe(1)
      await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey); await vi.advanceTimersByTimeAsync(300) })
      expect(reads - initialReads).toBe(2)
    } finally {
      await act(async () => { renderer?.unmount() })
      renderer = undefined
      vi.useRealTimers()
    }
  })

  it('catches up one interwoven notification received during an in-flight refresh', async () => {
    vi.useFakeTimers()
    const pending = deferred<void>()
    try {
      const base = mocks.callArkme.getMockImplementation()!
      let reads = 0
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'source.timeline') {
          reads++
          if (reads === 2) await pending.promise
          return unifiedFixture(target, [], [{ momentId: 'stable-moment', momentRef: `opaque-${reads}`,
            occurredAtMillis: 100, groupName: '群', senderName: '对方', senderIsMe: false, summary: '交织', degraded: false }])
        }
        return base(operation, params, signal)
      })
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey); await vi.advanceTimersByTimeAsync(300) })
      expect(reads).toBe(2)
      await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey); await vi.advanceTimersByTimeAsync(300) })
      expect(reads).toBe(2)
      await act(async () => { pending.resolve(); await vi.advanceTimersByTimeAsync(3000) })
      expect(reads).toBe(3)
    } finally {
      pending.resolve()
      await act(async () => { renderer?.unmount() })
      renderer = undefined
      vi.useRealTimers()
    }
  })

  it.each([target, group])('reuses $kind conversation names without waiting for actor profiles', async selected => {
    vi.useFakeTimers(); reactionPreview.setScope(undefined)
    activeSource = { ...selected, peerUserId: 99, displayName: '本地私聊备注' }
    arkmeUi.selectSource(activeSource)
    timeline = [{ itemUid: 'local-actor', memberRef: 'actor-member', messageActionRef: 'reaction-ref', sequence: selected.latestSequence,
      senderName: '卡片显示名字', isMe: false, sendAtMillis: 1, textContent: '正文', status: 1 }]
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'reactions' && params?.action === 'query') {
        if (params.actorPresentation !== 'deferred') return await new Promise(() => {})
        return { items: params.targets.map((item: { id: string }) => ({ target_id: item.id,
          mine: { revision: 0, selections: [] }, groups: [{ key: 'received', expression: { text: '收到' }, count: 1,
            actors: [{ userId: 99, memberRef: 'actor-member', displayName: '用户', presentationPending: true }] }],
          has_more: false, actors_visible: true, private: false })) }
      }
      return base(operation, params, signal)
    })
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      await act(async () => { await vi.advanceTimersByTimeAsync(40) })
      expect(renderer!.root.findAllByProps({ 'aria-label': `查看${selected.kind === 'private_chat' ? '本地私聊备注' : '卡片显示名字'}的资料` })).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.filter(([op, params]) => op === 'reactions' && params?.action === 'query').every(([, params]) => params.actorPresentation === 'deferred')).toBe(true)
    } finally {
      await act(async () => { renderer?.unmount() }); renderer = undefined; reactionPreview.setScope(undefined); vi.useRealTimers()
    }
  })

  it('starts passive group settings only after the first message window is ready', async () => {
    activeSource = group
    arkmeUi.selectSource(group)
    const pending = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) =>
      operation === 'source.timeline' ? pending.promise : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.ai-polish.settings')).toHaveLength(0)
    await act(async () => { pending.resolve(unifiedFixture(group, [{
      itemUid: 'group-first-paint', senderName: '同事', isMe: false, sequence: group.latestSequence,
      sendAtMillis: 1, textContent: '正文已准备好', status: 1,
    }])) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'group-first-paint' })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.ai-polish.settings')).toHaveLength(1)
  })

  it.each([target, group])('shows a first unread $kind window without awaiting reaction preparation', async selected => {
    activeSource = selected
    arkmeUi.selectSource(selected)
    const first = { itemUid: 'first-unread-body', messageActionRef: 'reaction-ref', recordOwnerUserId: 7,
      sequence: 12, senderName: '同事', isMe: false, sendAtMillis: 12, textContent: '未读正文先显示', status: 1 }
    const pending = deferred<void>()
    const prepare = vi.spyOn(reactionPreview, 'prepare').mockReturnValue(pending.promise)
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline-around'
      ? Promise.resolve({ ...unifiedFixture(selected, [first]), anchorItemUid: first.itemUid,
        anchorIndex: 0, anchorSequence: 12, olderHasMore: false, newerHasMore: false })
      : base(operation, params, signal))
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      await act(async () => { arkmeUi.showConversationTarget(selected, first.itemUid, 12, 7,
        undefined, false, false, undefined, undefined, true) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': first.itemUid })).toHaveLength(1)
      expect(prepare).not.toHaveBeenCalled()
    } finally { pending.resolve(); prepare.mockRestore() }
  })

  it.each([target, group])('renders reaction-jump $kind window immediately and elevates only the anchor target to interactive reaction read', async selected => {
    activeSource = selected
    arkmeUi.selectSource(selected)
    const neighbor = { itemUid: 'neighbor-body', messageActionRef: 'neighbor-ref', recordOwnerUserId: 7,
      sequence: 11, senderName: '同事A', isMe: false, sendAtMillis: 11, textContent: '邻近消息', status: 1 }
    const anchor = { itemUid: 'reaction-anchor-body', messageActionRef: 'anchor-ref', recordOwnerUserId: 7,
      sequence: 12, senderName: '同事B', isMe: false, sendAtMillis: 12, textContent: '被表态的原消息', status: 1 }
    const pending = deferred<void>()
    const prepare = vi.spyOn(reactionPreview, 'prepare').mockReturnValue(pending.promise)
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline-around'
      ? Promise.resolve({ ...unifiedFixture(selected, [neighbor, anchor]), anchorItemUid: anchor.itemUid,
        anchorIndex: 1, anchorSequence: 12, olderHasMore: false, newerHasMore: false })
      : base(operation, params, signal))
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      await act(async () => { arkmeUi.showConversationTarget(selected, anchor.itemUid, 12, 7, undefined, true) })
      // Message must be rendered immediately even while reaction preparation is still pending.
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': anchor.itemUid })).toHaveLength(1)
      expect(prepare).toHaveBeenCalledTimes(1)
      const [, preparedTargets, , force, options] = prepare.mock.calls[0]!
      expect(preparedTargets.map(item => item.itemUid)).toEqual([anchor.itemUid])
      expect(force).toBe(false)
      expect(options).toEqual({ interactive: true })
    } finally { pending.resolve(); prepare.mockRestore() }
  })

  it.each([target, group])('renders $kind text before a pending reaction read and fills reactions later', async selected => {
    vi.useFakeTimers()
    reactionPreview.setScope(undefined)
    activeSource = selected
    arkmeUi.selectSource(selected)
    timeline = [{ itemUid: 'cold-body', messageActionRef: 'reaction-ref', sequence: selected.latestSequence,
      senderName: '同事', isMe: false, sendAtMillis: 1, textContent: '正文先显示', status: 1 }]
    const pending = deferred<void>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'reactions' && params?.action === 'query') {
        await pending.promise
        return { items: params.targets.map((item: { id: string }) => ({ target_id: item.id,
          mine: { revision: 0, selections: [] }, groups: [{ key: 'received', expression: { text: '收到' }, count: 1, actors: [] }],
          has_more: false, actors_visible: true, private: false })) }
      }
      return base(operation, params, signal)
    })
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'cold-body' })).toHaveLength(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(40) })
      expect(mocks.callArkme.mock.calls.some(([operation, params]) => operation === 'reactions' && params?.action === 'query')).toBe(true)
      expect(renderedText(renderer!.toJSON())).not.toContain('收到')
      await act(async () => { pending.resolve() })
      expect(renderedText(renderer!.toJSON())).toContain('收到')
    } finally {
      await act(async () => { pending.resolve(); renderer?.unmount() })
      renderer = undefined
      reactionPreview.setScope(undefined)
      vi.useRealTimers()
    }
  })

  it.each([target, group].flatMap(selected => [
    { selected, visibilityState: 'hidden', focused: true },
    { selected, visibilityState: 'visible', focused: false },
  ]))('retains $selected.kind deltas without background read acknowledgement ($visibilityState/$focused)', async state => {
    const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: state.visibilityState, hasFocus: () => state.focused })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    activeSource = { ...state.selected, unreadCount: 1 }
    arkmeChatDirectory.publish([activeSource])
    arkmeUi.selectSource(activeSource)
    timeline = [{ itemUid: 'cached-body', sequence: activeSource.latestSequence,
      senderName: '同事', isMe: false, sendAtMillis: 1, textContent: '旧正文', status: 1 }]
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.mark-read'
      ? Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0 }) : base(operation, params, signal))
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }), querySelectorAll: (selector: string) =>
        selector === '[data-arkme-read-sequence]' ? visibleReadRows() : [] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    const readsBefore = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    const incoming = { ...timeline[0]!, itemUid: 'background-body', sequence: activeSource.latestSequence! + 1, textContent: '后台正文' }
    await act(async () => { arkmeChatTimelineDelta.publish([{ source: { ...activeSource, latestSequence: incoming.sequence }, items: [incoming] }]) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.mark-read')).toBe(false)
    doc.visibilityState = 'visible'
    state.focused = true
    await act(async () => { doc.dispatchEvent(new Event('visibilitychange')); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(readsBefore)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.mark-read')).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('source.mark-read', { sourceRef: activeSource.sourceRef, readSequence: incoming.sequence })
  })

  it('keeps incoming messages unread durably until the follow motion actually reaches the visible edge', async () => {
    const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: 'visible', hasFocus: () => true })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    activeSource = { ...target, unreadCount: 1 }
    arkmeChatDirectory.publish([activeSource]); arkmeUi.selectSource(activeSource)
    timeline = [{ itemUid: 'before-motion', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 1, textContent: '原有正文', status: 1 }]
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline'
      ? Promise.resolve(unifiedFixture(activeSource, timeline)) : operation === 'source.mark-read'
      ? Promise.resolve({ effectiveReadSequence: params.readSequence, unreadCount: 0 }) : base(operation, params, signal))
    const view = Object.assign(new EventTarget(), { Event, performance: { now: () => 0 }, requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn(), matchMedia: () => ({ matches: false }) })
    let lowerEdge = 660
    const body = { scrollTop: 0, scrollHeight: 1500, clientHeight: 600,
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: vi.fn(), removeProperty: vi.fn() },
      ownerDocument: Object.assign(doc, { defaultView: view }), addEventListener: vi.fn(), removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }), querySelectorAll: (selector: string) => selector === '[data-arkme-read-sequence]'
        ? visibleReadRows(lowerEdge).filter(row => row.dataset.arkmeReadSequence === 9) : [] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    mocks.callArkme.mockClear()
    const incoming = { ...timeline[0]!, itemUid: 'during-motion', timelineEventId: 'during-motion', timelineOrderTie: '009', sequence: 9, sendAtMillis: 2 }
    // The viewport is still within the old 80px follow tolerance, but the new
    // lower edge has not been presented. The row must be presented before clearing its badge or sending an ACK.
    body.scrollHeight += 60
    await act(async () => {
      arkmeChatDirectory.publish([{ ...activeSource, unreadCount: 1, latestSequence: 9 }])
      arkmeChatTimelineDelta.publish([{ source: { ...activeSource, latestSequence: 9 }, items: [incoming] }])
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
    expect(arkmeChatDirectory.unreadCount(target.sourceRef)).toBe(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    await act(async () => {
      lowerEdge = 600
      body.scrollTop = 960
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
    })
    // The durable owner coalesces ACKs within one second after the initial read.
    await act(async () => { await vi.waitFor(() => {
      expect(mocks.callArkme).toHaveBeenCalledWith('source.mark-read', { sourceRef: target.sourceRef, readSequence: 9 })
    }, { timeout: 2500 }) })
  })

  it.each(['send_to_self', 'default_category', 'topic'] as const)('preserves historical avatars in %s and falls back only when snapshot is missing or local-role-only', async kind => {
    const selected = { ...sendToSelf, kind }
    activeSource = selected
    arkmeUi.selectSource(selected)
    const profileRead = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'user.profile') return profileRead.promise
      return baseCall(operation, params, signal)
    })
    const base: ArkmeTimelineItem = { itemUid: 'self-with-old-avatar', senderName: '我', isMe: true,
      sendAtMillis: 40, textContent: '本我', status: 1, avatarSnapshot: true, avatarRef: 'unavailable-old-avatar' }
    timeline = [
      base,
      { ...base, itemUid: 'other-device-role', avatarRef: 'arkme-self-role-image-v1.other-device' },
      { itemUid: 'self-without-snapshot', senderName: '我', isMe: true, sendAtMillis: 42, textContent: '无头像字段', status: 1 },
      { ...base, itemUid: 'local-role', selfRole: { roleId: 'role-local', name: '理性我', avatarRef: 'local-role-avatar' } },
    ]
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => profileRead.resolve({ profile: {
      userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: 'current-account-avatar', arkmeId: 'doge', accountType: 1,
      createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: {},
    }, revision: 1, cachedAtMillis: 48 }))
    const expectedAvatarByUid: Record<string, string> = {
      'self-with-old-avatar': 'unavailable-old-avatar',
      'other-device-role': 'current-account-avatar',
      'self-without-snapshot': 'current-account-avatar',
      'local-role': 'local-role-avatar',
    }
    for (const item of timeline) {
      const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': item.itemUid })
      expect(row.findByType(MessageAvatar).props.avatarRef).toBe(expectedAvatarByUid[item.itemUid])
    }
    // Rendering does not rewrite the record snapshots needed by future role migration.
    expect(timeline[0]?.avatarRef).toBe('unavailable-old-avatar')
    expect(timeline[1]?.avatarRef).toBe('arkme-self-role-image-v1.other-device')
  })

  it.each(['private_chat', 'group_chat', 'topic'] as const)('supplies the real visible message date to the restricted %s native calendar', async kind => {
    // Native ArkmeChatCalendar / ArkmeSelfCalendarPopover is mounted in top-right strictly for restricted chats/topics (privacyLocked/team_delegation).
    const selected: ArkmeSourceItem = kind === 'private_chat' ? { ...target, privacyLocked: true } : kind === 'group_chat' ? { ...group, accessKind: 'team_delegation' }
      : { ...sendToSelf, kind: 'topic', sourceRef: 'reading-topic', sourceKey: 'topic:reading', privacyLocked: true }
    activeSource = selected
    arkmeUi.selectSource(selected)
    timeline = [
      { itemUid: 'reading-old', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 6, 15, 12).getTime(), textContent: 'old', status: 1, sequence: 1 },
      { itemUid: 'reading-latest', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 8, 18, 12).getTime(), textContent: 'latest', status: 1, sequence: 2 },
    ]
    const body = { scrollTop: 0, scrollHeight: 1000, clientHeight: 600,
      scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => ['reading-old', 'reading-latest'].map((id, index) => ({
        dataset: { arkmeConversationRow: `message:${id}`, arkmeMessageItemUid: id },
        getBoundingClientRect: () => ({ top: index * 500 - body.scrollTop, bottom: index * 500 + 400 - body.scrollTop, height: 400 }),
      })),
    }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    const calendar = () => renderer!.root.findByType(kind === 'private_chat' || kind === 'group_chat' ? ArkmeChatCalendar : ArkmeSelfCalendarPopover)
    body.scrollTop = 0
    expect(calendar().props.getReadingDate()).toBe('2026-07-15')
    body.scrollTop = 400
    expect(calendar().props.getReadingDate()).toBe('2026-09-18')
  })

  it.each(['send_to_self', 'default_category', 'topic'] as const)('replaces top-right native calendar icon with composer top-left N个日期 chip in %s and opens shared conversation-calendar sidebar', async kind => {
    resetSelfCalendarChipCache()
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null,
      body: { hasAttribute: () => false },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      querySelectorAll: () => [],
    })
    const selected: ArkmeSourceItem = kind === 'send_to_self'
      ? sendToSelf
      : kind === 'default_category'
        ? { ...sendToSelf, kind: 'default_category', sourceRef: 'self-cal-default', sourceKey: 'default:self-cal', displayName: '默认分类' }
        : { ...sendToSelf, kind: 'topic', sourceRef: 'self-cal-topic', sourceKey: 'topic:self-cal', displayName: '研发周报' }
    activeSource = selected
    arkmeUi.selectSource(selected)
    timeline = [
      { itemUid: 'reading-old', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 6, 15, 12).getTime(), textContent: 'old', status: 1, sequence: 1 },
      { itemUid: 'reading-latest', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 8, 18, 12).getTime(), textContent: 'latest', status: 1, sequence: 2 },
    ]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'calendar.self-statistics') {
        return {
          scope: kind === 'send_to_self' ? 'send_to_self' : kind === 'default_category' ? 'uncategorized' : 'topic',
          startDate: '2021-12-28',
          endDate: '2026-12-28',
          timezone: 'Asia/Shanghai',
          refreshedAtMillis: Date.now(),
          days: [
            { bucketDate: '2026-07-15', count: 3, hasRecords: true, protectedCount: 0 },
            { bucketDate: '2026-09-18', count: 5, hasRecords: true, protectedCount: 0 },
          ],
          totalDayCount: 2,
        }
      }
      if (operation === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-self-cal-1',
          extensionId: params?.extensionId ?? 'mp-80db86f1f9af4a31b0e0b5effd508996',
          version: '2.0.2',
          name: '对话日历',
          previewUrl: 'http://127.0.0.1:0/index.html',
          grantsConfirmed: true,
          permissions: [
            { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载入口' },
            { scope: 'chat:read', required: true, default_range: 'all', reason: '读取每日统计' },
          ],
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'all' },
          ],
          conversationKind: 'quick_note',
          conversationChatReadAuthorized: true,
        }
      }
      if (operation === 'miniapps.desktop.destroy-session') return { ok: true }
      return baseCall(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 1000, clientHeight: 600,
      scrollTo: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => ['reading-old', 'reading-latest'].map((id, index) => ({
        dataset: { arkmeConversationRow: `message:${id}`, arkmeMessageItemUid: id },
        getBoundingClientRect: () => ({ top: index * 500 - body.scrollTop, bottom: index * 500 + 400 - body.scrollTop, height: 400 }),
      })),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const header = renderer!.root.findByProps({ className: 'arkme-conversation-header' })
    expect(header.findAllByType(ArkmeSelfCalendarPopover)).toHaveLength(0)
    expect(header.findAllByProps({ 'aria-label': '按日期查看发给自己' })).toHaveLength(0)

    const chipComponent = renderer!.root.findByType(ArkmeSelfCalendarChip)
    const chipButton = chipComponent.findByProps({ 'data-arkme-self-calendar-entry': 'true' })
    expect(chipButton.props['data-arkme-self-calendar-day-count']).toBe('2')
    expect(chipButton.findAllByType('span')[0]?.children.join('')).toBe('2个日期')

    body.scrollTop = 0
    await act(async () => { chipButton.props.onClick({ stopPropagation: () => undefined }) })
    const sidebar = renderer!.root.findByType(ArkmeMiniAppSidebarPanel)
    expect(sidebar.props.launchSource).toBe('desktop_quick_note_calendar')
    expect(sidebar.props.readingDate).toBe('2026-07-15')
    expect(sidebar.props.conversationContext).toEqual({
      kind: 'quick_note',
      sourceRef: selected.sourceRef,
      titleHint: selected.displayName,
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({
      launchSource: 'desktop_quick_note_calendar',
      conversationContext: expect.objectContaining({
        kind: 'quick_note',
        sourceRef: selected.sourceRef,
      }),
      readingDate: '2026-07-15',
    }), expect.any(AbortSignal))

    // Uninstalling 对话日历 automatically closes the open self-workspace sidebar and hides the date chip.
    await act(async () => { arkmeConversationCalendarMiniAppPref.setUninstalled('test:42', true) })
    expect(renderer!.root.findAllByType(ArkmeMiniAppSidebarPanel)).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-self-calendar-entry': 'true' })).toHaveLength(0)
    await act(async () => { arkmeConversationCalendarMiniAppPref.setUninstalled('test:42', false) })
  })

  it.each(['private_chat', 'group_chat'] as const)('removes duplicate top-right calendar/stats icons even with legacy disabled pref, renders unified %s composer miniapp strip, and opens sidebar with visible readingDate', async kind => {
    // Regression guard (F2): stale localStorage enabled=0 must NOT resurrect top-right icons or drop strip chips in regular chats.
    arkmeConversationCalendarMiniAppPref.setEnabled('test:42', false)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null,
      body: { hasAttribute: () => false },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      querySelectorAll: () => [],
    })
    const selected: ArkmeSourceItem = kind === 'private_chat' ? target : group
    activeSource = selected
    arkmeUi.selectSource(selected)
    timeline = [
      { itemUid: 'reading-old', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 6, 15, 12).getTime(), textContent: 'old', status: 1, sequence: 1 },
      { itemUid: 'reading-latest', senderName: '我', isMe: true, sendAtMillis: new Date(2026, 8, 18, 12).getTime(), textContent: 'latest', status: 1, sequence: 2 },
    ]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'miniapps.conversation.resolve') {
        return { conversationKind: kind === 'private_chat' ? 'direct' : 'group', items: [] }
      }
      if (operation === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-cal-1',
          extensionId: params?.extensionId ?? 'mp-80db86f1f9af4a31b0e0b5effd508996',
          version: '2.0.0',
          name: '对话日历',
          previewUrl: 'http://127.0.0.1:0/index.html',
          grantsConfirmed: true,
          permissions: [{ scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话记录' }],
          grantedPermissions: [{ scope: 'chat:read', range: 'all' }],
          conversationKind: kind === 'private_chat' ? 'direct' : 'group',
          conversationChatReadAuthorized: true,
        }
      }
      if (operation === 'miniapps.desktop.destroy-session') return { ok: true }
      return baseCall(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 1000, clientHeight: 600,
      scrollTo: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => ['reading-old', 'reading-latest'].map((id, index) => ({
        dataset: { arkmeConversationRow: `message:${id}`, arkmeMessageItemUid: id },
        getBoundingClientRect: () => ({ top: index * 500 - body.scrollTop, bottom: index * 500 + 400 - body.scrollTop, height: 400 }),
      })),
    }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    const header = renderer!.root.findByProps({ className: 'arkme-conversation-header' })
    // Duplicate top-right calendar and statistics icons must be gone for regular private and group chats
    expect(header.findAllByType(ArkmeChatCalendar)).toHaveLength(0)
    expect(header.findAllByType(ConversationAnalysis)).toHaveLength(0)
    expect(header.findAllByProps({ 'aria-label': '对话日历' })).toHaveLength(0)
    expect(header.findAllByProps({ 'aria-label': '对话统计' })).toHaveLength(0)

    const strip = renderer!.root.findByType(ArkmeConversationMiniAppStrip)
    expect(strip.props.kind).toBe(kind === 'private_chat' ? 'direct' : 'group')
    const calChip = strip.findByProps({ 'data-arkme-conversation-calendar-entry': 'true' })
    expect(strip.findByProps({ 'data-arkme-conversation-statistics-entry': 'true' })).toBeDefined()
    if (kind === 'private_chat') {
      expect(strip.findAllByProps({ 'data-arkme-common-groups-entry': 'true' })).toHaveLength(1)
    } else {
      expect(strip.findAllByProps({ 'data-arkme-common-groups-entry': 'true' })).toHaveLength(0)
    }

    body.scrollTop = 0
    await act(async () => { calChip.props.onClick({ stopPropagation: () => undefined }) })
    const sidebar = renderer!.root.findByType(ArkmeMiniAppSidebarPanel)
    expect(sidebar.props.launchSource).toBe('desktop_conversation_calendar')
    expect(sidebar.props.readingDate).toBe('2026-07-15')
    expect(sidebar.props.onFallbackNative).toBeUndefined()
    expect(sidebar.props.conversationContext).toEqual({
      kind: kind === 'private_chat' ? 'direct' : 'group',
      sourceRef: selected.sourceRef,
      titleHint: selected.displayName,
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({
      launchSource: 'desktop_conversation_calendar',
      conversationContext: expect.objectContaining({
        kind: kind === 'private_chat' ? 'direct' : 'group',
        sourceRef: selected.sourceRef,
      }),
      readingDate: '2026-07-15',
    }), expect.any(AbortSignal))

    await act(async () => { sidebar.props.onClose() })
    expect(renderer!.root.findAllByType(ArkmeMiniAppSidebarPanel)).toHaveLength(0)
    expect(renderer!.root.findByProps({ className: 'arkme-conversation-header' }).findAllByType(ArkmeChatCalendar)).toHaveLength(0)
  })

  it('does not issue a stale miniapps.desktop.open when switching from private chat with common-groups sidebar open to a group chat (R2-F2)', async () => {
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null,
      body: { hasAttribute: () => false },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      querySelectorAll: () => [],
    })
    activeSource = target
    arkmeUi.selectSource(target)
    const openCalls: Array<Record<string, unknown>> = []
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'miniapps.conversation.resolve') {
        return { conversationKind: params?.kind ?? 'direct', items: [] }
      }
      if (operation === 'miniapps.desktop.open') {
        openCalls.push((params ?? {}) as Record<string, unknown>)
        return {
          sessionId: `sess-switch-${openCalls.length}`,
          extensionId: String(params?.extensionId ?? ''),
          version: '1.0.0',
          name: '共同群聊',
          previewUrl: 'http://127.0.0.1:0/index.html',
          grantsConfirmed: true,
          permissions: [],
          grantedPermissions: [],
          conversationKind: 'direct',
          conversationChatReadAuthorized: false,
        }
      }
      if (operation === 'miniapps.desktop.destroy-session') return { ok: true }
      return baseCall(operation, params, signal)
    })

    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const strip = renderer!.root.findByType(ArkmeConversationMiniAppStrip)
    const commonGroupsChip = strip.findByProps({ 'data-arkme-common-groups-entry': 'true' })
    await act(async () => { commonGroupsChip.props.onClick({ stopPropagation: () => undefined }) })
    expect(openCalls).toHaveLength(1)
    expect(renderer!.root.findAllByType(ArkmeMiniAppSidebarPanel)).toHaveLength(1)

    // Switch directly from private chat -> group chat: old common-groups sidebar MUST unmount immediately without issuing any open for group
    openCalls.length = 0
    activeSource = group
    await act(async () => { arkmeUi.selectSource(group) })
    expect(renderer!.root.findAllByType(ArkmeMiniAppSidebarPanel)).toHaveLength(0)
    expect(openCalls).toHaveLength(0)
  })

  it.each([
    ['privacyLocked private_chat', () => ({ ...target, privacyLocked: true })],
    ['team_delegation group_chat', () => ({ ...group, accessKind: 'team_delegation' as const })],
  ])('keeps native header calendar/statistics fallback and omits composer miniapp strip for restricted %s', async (_label, buildSource) => {
    const restricted = buildSource()
    activeSource = restricted
    arkmeUi.selectSource(restricted)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const header = renderer!.root.findByProps({ className: 'arkme-conversation-header' })
    expect(header.findAllByType(ArkmeChatCalendar)).toHaveLength(1)
    expect(header.findAllByType(ConversationAnalysis)).toHaveLength(1)
    expect(renderer!.root.findAllByType(ArkmeConversationMiniAppStrip)).toHaveLength(0)
  })

  async function mountBottomControl(history = false, directory = false) {
    const latest: ArkmeTimelineItem = { itemUid: 'bottom-latest', senderName: '同事', isMe: false,
      sendAtMillis: 50, textContent: '最新窗口', status: 1, sequence: 50 }
    timeline = [latest]
    aroundTimeline = [{ ...latest, itemUid: 'bottom-history', sendAtMillis: 11, sequence: 11, textContent: '历史窗口' }]
    aroundNewerHasMore = true
    aroundNewerCursor = { afterSequence: 11 }
    let top = 0
    const body = {
      get scrollTop() { return top },
      set scrollTop(value: number) { top = Math.max(0, Math.min(body.scrollHeight - body.clientHeight, value)) },
      scrollHeight: 1500, clientHeight: 600,
      scrollTo: vi.fn(({ top: value }: { top: number }) => { body.scrollTop = value }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: (selector: string) => selector === '[data-arkme-read-sequence]'
        ? visibleReadRows(1500 - top) : ['bottom-history', 'bottom-latest'].map(itemUid => ({
        dataset: { arkmeConversationRow: `message:${itemUid}`, arkmeMessageItemUid: itemUid },
        getBoundingClientRect: () => ({ top: 300 - top, bottom: 380 - top, height: 80 }),
      })),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={directory} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    if (history) await act(async () => { arkmeUi.showConversationTarget(activeSource, 'bottom-history', 11, 7) })
    await act(async () => {
      body.scrollTop = 200
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
      // This renderer's default RAF stub records callbacks without running them.
      // Deliver the scheduled paint before checking the scroll affordance.
      if (vi.isMockFunction(requestAnimationFrame)) {
        for (const [callback] of vi.mocked(requestAnimationFrame).mock.calls.splice(0)) callback(0)
      }
    })
    return body
  }

  it.each(['complete', 'cancel', 'failure', 'switch'] as const)('keeps calendar navigation visible through real Sidebar history paging: %s', async outcome => {
    // Native ArkmeSelfCalendarPopover is mounted in top-right strictly for restricted/privacyLocked self topics.
    const restrictedTopic: ArkmeSourceItem = {
      ...sendToSelf,
      kind: 'topic',
      sourceRef: 'nav-restricted-topic',
      sourceKey: 'topic:nav-restricted',
      privacyLocked: true,
    }
    activeSource = restrictedTopic
    arkmeUi.selectSource(restrictedTopic)
    const oldPage = deferred<unknown>()
    const latest: ArkmeTimelineItem = { itemUid: 'calendar-latest', senderName: '我', isMe: true,
      sendAtMillis: 100, textContent: '当前记录', status: 1 }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'calendar.records') return { items: [{ recordUid: 'calendar-old', sendAtMillis: 1 }] }
      if (operation === 'source.timeline') return params?.cursor ? oldPage.promise
        : { source: restrictedTopic, items: [latest], hasMore: true, nextCursor: { sendAtMillis: 100, itemUid: latest.itemUid } }
      return baseCall(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 1500, clientHeight: 600,
      scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => ['calendar-latest', 'calendar-old'].map(itemUid => ({
        dataset: { arkmeConversationRow: `message:${itemUid}`, arkmeMessageItemUid: itemUid },
        getBoundingClientRect: () => ({ top: 300, bottom: 380, height: 80 }),
      })),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    await act(async () => renderer!.root.findByType(ArkmeSelfCalendarPopover).props.onSelectDate({
      bucketDate: '2020-01-02', timezone: 'Asia/Shanghai',
    }))
    expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status.phase).toBe('loading')
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'calendar-latest' })).toBeDefined()
    const request = mocks.callArkme.mock.calls.find(([operation, params]) => operation === 'source.timeline' && params?.cursor)!
    expect(request).toBeDefined()
    if (outcome === 'cancel') await act(async () => renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.onCancel())
    if (outcome === 'switch') await act(async () => arkmeUi.selectSource(other))
    if (outcome === 'cancel' || outcome === 'switch') expect(request[2].aborted).toBe(true)
    await act(async () => {
      if (outcome === 'failure') oldPage.reject(new Error('历史查询失败'))
      else oldPage.resolve({ source: restrictedTopic, items: [{ ...latest, itemUid: 'calendar-old', sendAtMillis: 1 }], hasMore: false })
    })
    if (outcome === 'failure') {
      expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status).toMatchObject({ phase: 'error', error: '历史查询失败' })
    } else {
      expect(renderer!.root.findAllByType(ArkmeCalendarNavigationStatus)).toHaveLength(0)
      if (outcome === 'complete') {
        expect(body.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }))
        expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'calendar-old' })).toBeDefined()
      } else expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'calendar-old' })).toHaveLength(0)
    }
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
  })

  it.each(['complete', 'cancel', 'failure', 'switch'] as const)('locates a historical interaction using private context and shared calendar feedback: %s', async outcome => {
    // Native ArkmeChatCalendar is mounted for restricted privacyLocked private chats.
    const restrictedTarget = { ...target, privacyLocked: true }
    activeSource = restrictedTarget
    arkmeUi.selectSource(restrictedTarget)
    const oldPage = deferred<unknown>()
    const latest: ArkmeTimelineItem = { itemUid: 'interaction-latest', senderName: '同事', isMe: false,
      recordOwnerUserId: 71, sequence: 50, sendAtMillis: 100, textContent: '当前私聊', status: 1 }
    const moments = [2, 10, 20, 30].map(time => ({ momentId: `calendar-moment-${time}`, momentRef: `signed-${time}`,
      occurredAtMillis: time, groupName: '相关群聊', senderName: '同事', senderIsMe: false, summary: '群内互动', degraded: false }))
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.interwoven-moments') return { state: 'success', moments, preparedAtMillis: 101 }
      if (operation === 'source.timeline-around') return oldPage.promise
      if (operation === 'source.timeline') return unifiedFixture(activeSource, [latest], moments, true, { beforeSequence: 50 })
      return baseCall(operation, params, signal)
    })
    let contextLoaded = false
    const body = { scrollTop: 0, scrollHeight: 1500, clientHeight: 600,
      scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => (contextLoaded ? ['message:private-context', 'moment:calendar-moment-2'] : ['message:interaction-latest']).map(id => ({
        dataset: { arkmeConversationRow: id, arkmeMessageItemUid: id.startsWith('message:') ? id.slice(8) : undefined },
        getBoundingClientRect: () => ({ top: 300 - body.scrollTop, bottom: 380 - body.scrollTop, height: 80 }),
      })),
    }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(renderer!.root.findByType(ArkmeChatCalendar).props.interactions.moments).toHaveLength(4)
    await act(async () => renderer!.root.findByType(ArkmeChatCalendar).props.onSelect({
      bucketDate: '2020-01-02', timezone: 'Asia/Shanghai', momentAnchor: { momentId: 'calendar-moment-2', occurredAtMillis: 2,
        contextAnchor: { recordUid: 'private-context', recordOwnerUserId: 71, sendAtMillis: 1 } },
    }))
    expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status.phase).toBe('loading')
    const request = mocks.callArkme.mock.calls.find(([operation]) => operation === 'source.timeline-around')!
    expect(request[1]).toMatchObject({ sourceRef: target.sourceRef, itemUid: 'private-context', recordOwnerUserId: 71 })
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'calendar.records')).toBe(false)
    if (outcome === 'cancel') await act(async () => renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.onCancel())
    if (outcome === 'switch') await act(async () => arkmeUi.selectSource(other))
    if (outcome === 'cancel' || outcome === 'switch') expect(request[2].aborted).toBe(true)
    await act(async () => {
      if (outcome === 'failure') oldPage.reject(new Error('私聊上下文不可访问'))
      else {
        contextLoaded = true
        oldPage.resolve({ ...unifiedFixture(target, [{ ...latest, itemUid: 'private-context', sequence: 1, sendAtMillis: 1 }], moments),
          anchorItemUid: 'private-context', anchorSequence: 1, olderHasMore: false, newerHasMore: true, newerCursor: { afterSequence: 1 } })
      }
    })
    if (outcome === 'failure') expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status).toMatchObject({ phase: 'error', error: '私聊上下文不可访问' })
    else expect(renderer!.root.findAllByType(ArkmeCalendarNavigationStatus)).toHaveLength(0)
    if (outcome === 'complete') {
      expect(body.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' })
      expect(renderer!.root.findByProps({ 'data-arkme-conversation-row': 'moment:calendar-moment-2' })).toBeDefined()
      expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(target.sourceRef)
    }
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
  })

  it.each(['private-complete', 'group-complete', 'cancel', 'failure', 'timeout', 'switch'] as const)('locates chat calendar anchors through the real around window: %s', async outcome => {
    // Native ArkmeChatCalendar is mounted for restricted conversations (privacyLocked / team_delegation).
    const selected = outcome === 'group-complete'
      ? { ...group, accessKind: 'team_delegation' as const }
      : { ...target, privacyLocked: true }
    activeSource = selected
    arkmeUi.selectSource(selected)
    const oldPage = deferred<unknown>()
    const latest: ArkmeTimelineItem = { itemUid: 'chat-calendar-latest', senderName: '同事', isMe: false,
      recordOwnerUserId: 71, sequence: 50, sendAtMillis: 100, textContent: '当前消息', status: 1 }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline-around') return oldPage.promise
      if (operation === 'source.timeline') return { source: selected, items: [latest], hasMore: true, nextCursor: { beforeSequence: 50 } }
      return baseCall(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 1500, clientHeight: 600,
      scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => ['chat-calendar-latest', 'chat-calendar-old'].map(itemUid => ({
        dataset: { arkmeConversationRow: `message:${itemUid}`, arkmeMessageItemUid: itemUid },
        getBoundingClientRect: () => ({ top: 300 - body.scrollTop, bottom: 380 - body.scrollTop, height: 80 }),
      })),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    if (outcome === 'timeout') vi.useFakeTimers()
    expect(renderer!.root.findByProps({ className: 'arkme-conversation-header' }).findAllByType(ArkmeChatCalendar)).toHaveLength(1)
    expect(renderer!.root.findByProps({ className: 'arkme-conversation-composer' }).findAllByType(ArkmeChatCalendar)).toHaveLength(0)
    await act(async () => renderer!.root.findByType(ArkmeChatCalendar).props.onSelect({
      bucketDate: '2020-01-02', timezone: 'Asia/Shanghai',
      anchor: { recordUid: 'chat-calendar-old', recordOwnerUserId: 71, sendAtMillis: 1 },
    }))
    expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status.phase).toBe('loading')
    const request = mocks.callArkme.mock.calls.find(([operation]) => operation === 'source.timeline-around')!
    expect(request[1]).toMatchObject({ sourceRef: selected.sourceRef, itemUid: 'chat-calendar-old', recordOwnerUserId: 71 })
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'calendar.records')).toBe(false)
    if (outcome === 'timeout') {
      await act(async () => vi.advanceTimersByTimeAsync(30_001))
      expect(request[2].aborted).toBe(true)
      expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status).toMatchObject({ phase: 'error', error: '读取超时，请重试' })
      vi.useRealTimers()
      return
    }
    if (outcome === 'cancel') await act(async () => renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.onCancel())
    if (outcome === 'switch') await act(async () => arkmeUi.selectSource(other))
    if (outcome === 'cancel' || outcome === 'switch') expect(request[2].aborted).toBe(true)
    await act(async () => {
      if (outcome === 'failure') oldPage.reject(new Error('历史消息不可访问'))
      else oldPage.resolve({ source: selected, items: [{ ...latest, itemUid: 'chat-calendar-old', sequence: 1, sendAtMillis: 1 }],
        olderHasMore: false, newerHasMore: true, newerCursor: { afterSequence: 1 } })
    })
    if (outcome === 'failure') {
      expect(renderer!.root.findByType(ArkmeCalendarNavigationStatus).props.status).toMatchObject({ phase: 'error', error: '历史消息不可访问' })
    } else {
      expect(renderer!.root.findAllByType(ArkmeCalendarNavigationStatus)).toHaveLength(0)
      if (outcome.endsWith('complete')) {
        expect(body.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' })
        expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'chat-calendar-old' })).toBeDefined()
      } else expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'chat-calendar-old' })).toHaveLength(0)
    }
  })

  it.each([false, true])('returns to the latest messages after sending a sticker while reading history (around=%s)', async history => {
    const body = await mountBottomControl(history)
    expect(body.scrollTop).toBe(200)
    await act(async () => { await renderer!.root.findByType(ArkmeEmojiPicker).props.onStickerSent() })
    expect(body.scrollTop).toBe(900)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-latest' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
  })

  it('ignores a sticker send completion from a previous conversation', async () => {
    const body = await mountBottomControl()
    const onStickerSent = renderer!.root.findByType(ArkmeEmojiPicker).props.onStickerSent
    await act(async () => { arkmeUi.selectSource(other) })
    act(() => { body.scrollTop = 300 })
    mocks.callArkme.mockClear()
    await act(async () => { await onStickerSent() })
    expect(body.scrollTop).toBe(300)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(0)
  })

  it('returns to the loaded bottom without new messages or another timeline request', async () => {
    const body = await mountBottomControl()
    const readCount = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    const button = renderer!.root.findByProps({ 'aria-label': '回到底部' })
    await act(async () => { button.props.onClick({ currentTarget: {} }) })
    expect(body.scrollTop).toBe(900)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(readCount)
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
  })

  it('returns from an around window to actual latest data before aligning the viewport', async () => {
    const body = await mountBottomControl(true)
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toBeDefined()
    mocks.callArkme.mockClear()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-latest' })).toBeDefined()
    expect(body.scrollTop).toBe(900)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', { sourceRef: target.sourceRef, limit: 40, deferBotProfiles: true }, expect.any(AbortSignal))
  })

  it('shows a bot message while its display profile is still loading and decorates the same row later', async () => {
    const selected = { ...group, latestSequence: 100 }
    const bot: ArkmeTimelineItem = { itemUid: 'bot-message', senderKind: 'bot', senderName: 'Bot',
      senderBotPresentationRef: 'bot-presentation', timelineItemKey: 'bot-message-key', sequence: 100, isMe: false, sendAtMillis: 100,
      title: '', textContent: '机器人正文已到达', status: 1 }
    const profile = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.bot-senders.presentation') return profile.promise
      if (operation === 'source.timeline') {
        if ((params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined)?.unified?.cacheOnly) {
          throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'empty', retryable: false })
        }
        return unifiedFixture(selected, [bot])
      }
      if (operation === 'sources.list') return { directory: params?.directory ?? 'root', items: [selected], hasMore: false }
      return await baseCall(operation, params, signal)
    })
    activeSource = selected
    arkmeChatDirectory.publish([selected])
    arkmeUi.selectSource(selected)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain('机器人正文已到达')
    expect(mocks.callArkme).toHaveBeenCalledWith('source.bot-senders.presentation',
      { sourceRef: selected.sourceRef, refs: ['bot-presentation'] }, expect.any(AbortSignal))
    const row = () => renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bot-message' })
    expect(row()).toBeDefined()
    expect(renderedText(renderer!.toJSON())).toContain('机器人正文已到达')
    expect(renderedText(renderer!.toJSON())).not.toContain('群机器人昵称')
    await act(async () => { profile.resolve([{ ref: 'bot-presentation', senderName: '群机器人昵称' }]); await profile.promise })
    expect(renderedText(renderer!.toJSON())).toContain('群机器人昵称')
    expect(row()).toBeDefined()
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.bot-senders.presentation')).toHaveLength(1)
  })

  it('cancels an older paged locate when returning to an already loaded latest window', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    const pendingOlder = deferred<unknown>()
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation !== 'source.timeline') return baseCall(operation, ...args)
      if ((args[0] as { cursor?: unknown })?.cursor) return pendingOlder.promise
      return { source: target, items: timeline, hasMore: true, nextCursor: { beforeSequence: 50 } }
    })
    const body = await mountBottomControl()
    await act(async () => { arkmeUi.showConversationTarget(target, 'missing-history', 10) })
    expect(arkmeUi.getSnapshot().conversationTarget).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    await act(async () => { pendingOlder.resolve({ source: target, items: [{ ...timeline[0], itemUid: 'missing-history' }], hasMore: false }) })
    expect(body.scrollTop).toBe(900)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'missing-history' })).toHaveLength(0)
  })

  it('finishes navigation without waiting for read acknowledgement', async () => {
    const body = await mountBottomControl(true)
    vi.spyOn(arkmeChatDirectory, 'hasOptimisticRead').mockReturnValue(true)
    const pendingRead = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.mark-read'
      ? pendingRead.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    await act(async () => { for (const [callback] of vi.mocked(requestAnimationFrame).mock.calls.splice(0)) callback(0) })
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.mark-read')).toBe(true)
    expect(body.scrollTop).toBe(900)
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
    await act(async () => { pendingRead.resolve({ effectiveReadSequence: 50, unreadCount: 0 }) })
  })

  it('does not disable normal drafting or sending while automatic read intent is suspended', async () => {
    await mountBottomControl()
    const { suspendArkmeVisibleReadIntent } = await import('../src/client/read-intent-visibility.js')
    const release = suspendArkmeVisibleReadIntent()
    try {
      await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('正常发送') })
      expect(renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.disabled).toBe(false)
      await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')).toHaveLength(1)
    } finally { await act(async () => release()) }
  })

  it('keeps drafting and sending available while return-to-latest is pending', async () => {
    await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      ? pending.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('回底期间发送') })
    expect(renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.disabled).toBe(false)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')).toHaveLength(1)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('保留下一条草稿') })
    await act(async () => { pending.resolve({ source: target, items: timeline, hasMore: false }) })
    expect(arkmeComposerDraftStore.get(arkmeSourceComposerDraftKey(42, target)!).text).toBe('保留下一条草稿')
  })

  it.each(['same', 'empty'] as const)('completes a return with a %s latest payload', async payload => {
    const body = await mountBottomControl(true)
    timeline = payload === 'same' ? aroundTimeline : []
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(body.scrollTop).toBe(900)
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toHaveLength(payload === 'same' ? 1 : 0)
  })

  it('returns from history to the cached tail without a network read when offline', async () => {
    const body = await mountBottomControl(true)
    vi.stubGlobal('navigator', { onLine: false })
    const base = memberApi.callArkme
    const local = unifiedFixture(target, [{ itemUid: 'offline-tail', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '离线最新消息', status: 1 }])
    const reads: unknown[] = []
    vi.spyOn(memberApi, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      reads.push(params?.cursor)
      return Promise.resolve(local) as never
    })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(reads).toEqual([{ unified: { mode: 'initial', cacheOnly: true } }])
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'offline-tail' })).toHaveLength(1)
    expect(body.scrollTop).toBe(900)
  })

  it('releases the return control on read timeout while preserving history and the draft', async () => {
    const body = await mountBottomControl(true)
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      ? new Promise(() => {}) : baseCall(operation, ...args))
    vi.useFakeTimers()
    try {
      await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('超时保留草稿') })
      await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
      await act(async () => { await vi.advanceTimersByTimeAsync(30_001) })
      expect(renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.disabled).toBe(false)
      expect(renderer!.root.findAllByProps({ 'data-arkme-bottom-error': true })).toHaveLength(1)
      expect(body.scrollTop).toBe(200)
      expect(arkmeComposerDraftStore.get(arkmeSourceComposerDraftKey(42, target)!).text).toBe('超时保留草稿')
    } finally { vi.useRealTimers() }
  })

  it('keeps history and position on return failure, prevents duplicate clicks, and permits retry', async () => {
    const body = await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline' ? pending.promise : baseCall(operation, ...args))
    mocks.callArkme.mockClear()
    const click = renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick
    await act(async () => { click(); click() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(1)
    expect(renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.disabled).toBe(true)
    await act(async () => { pending.reject(new ArkmeClientError({ code: 'forbidden', message: '无权读取', retryable: false })) })
    expect(body.scrollTop).toBe(200)
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-bottom-error': true }).props.role).toBe('alert')
    mocks.callArkme.mockImplementation(baseCall)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(body.scrollTop).toBe(900)
    expect(renderer!.root.findAllByProps({ 'data-arkme-bottom-error': true })).toHaveLength(0)
  })

  it.each(['resolve', 'reject'] as const)('ignores a return request that finishes with %s after leaving the active surface', async outcome => {
    const body = await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline' ? pending.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    const request = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').at(-1)!
    await act(async () => { renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />) })
    expect(request[2]?.aborted).toBe(true)
    await act(async () => {
      if (outcome === 'resolve') pending.resolve({ source: target, items: timeline, hasMore: false })
      else pending.reject(new Error('late inactive failure'))
    })
    expect(body.scrollTop).toBe(200)
    expect(renderer!.root.findAllByProps({ 'data-arkme-bottom-error': true })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
  })

  it('does not apply a late return response after selecting another conversation', async () => {
    const body = await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      && args[0]?.sourceRef === target.sourceRef ? pending.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    await act(async () => { arkmeUi.selectSource(other) })
    act(() => { body.scrollTop = 300 })
    await act(async () => { pending.resolve({ source: target, items: aroundTimeline, hasMore: false }) })
    expect(body.scrollTop).toBe(300)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-bottom-error': true })).toHaveLength(0)
  })

  it('positions a cached context card before releasing its virtual anchor', async () => {
    const page = unifiedFixture(target, [])
    page.unified.events.push({ kind: 'offline-context', eventId: 'context-event', source: 'offline_context',
      occurredAtMillis: 50, orderTie: 'context', contentStatus: 'available', entryRef: 'context-ref', revision: '1', title: '', summary: '' })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline' ? Promise.resolve(page) : baseCall(operation, ...args))
    const body = { scrollTop: 0, scrollHeight: 5000, clientHeight: 600,
      scrollTo: vi.fn(({ top, behavior }: { top: number; behavior: string }) => {
        // A native smooth scroll has not reached the row when React consumes
        // the target and releases the forced virtual chunk.
        if (behavior === 'auto') body.scrollTop = top
      }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'context-event', offlineContextRef: 'context-ref' },
        getBoundingClientRect: () => ({ top: 3000 - body.scrollTop, bottom: 3200 - body.scrollTop, height: 200 }) }],
    }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    body.scrollTop = 0
    await act(async () => { arkmeUi.showConversationTarget(target, 'context-ref', 50, undefined, undefined, false, false, 'context-ref') })
    expect(body.scrollTo).toHaveBeenCalledWith({ top: 2800, behavior: 'auto' })
    expect(body.scrollTop).toBe(2800)
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
  })

  it.each(['cached', 'around'] as const)('positions a %s system event before releasing its virtual anchor', async mode => {
    const page = unifiedFixture(target, [])
    page.unified.events.push({ kind: 'notice', eventId: 'system-event', source: 'group_metadata',
      occurredAtMillis: 50, orderTie: 'system', contentStatus: 'available', text: '群聊已创建' })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      ? Promise.resolve(mode === 'cached' || args[0]?.cursor?.unified?.mode === 'around' ? page : unifiedFixture(target, [])) : baseCall(operation, ...args))
    const body = { scrollTop: 0, scrollHeight: 5000, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { defaultView: Object.assign(new EventTarget(), {
        requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, performance: { now: () => 0 } }) }),
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      addEventListener: () => {}, removeEventListener: () => {},
      scrollTo: vi.fn(({ top, behavior }: { top: number; behavior: string }) => { if (behavior === 'auto') body.scrollTop = top }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'system-event' },
        getBoundingClientRect: () => ({ top: 3000 - body.scrollTop, bottom: 3200 - body.scrollTop, height: 200 }) }],
    }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    body.scrollTop = 0
    followConversationBottom(body as unknown as HTMLElement)
    expect(isConversationFollowing(body as unknown as HTMLElement)).toBe(true)
    await act(async () => { arkmeUi.showConversationTarget(target, 'system-event', 50, undefined, undefined, false, false, undefined, 'opaque-system') })
    expect(body.scrollTo).toHaveBeenCalledWith({ top: 2800, behavior: 'auto' })
    expect(body.scrollTop).toBe(2800)
    expect(isConversationFollowing(body as unknown as HTMLElement)).toBe(false)
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    if (mode === 'around') expect(mocks.callArkme.mock.calls.some(([op, params]) => op === 'source.timeline' && params.cursor?.unified?.systemRef === 'opaque-system')).toBe(true)
  })

  it('lets a newer locate of an already loaded message supersede a pending return', async () => {
    const body = await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline' ? pending.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    await act(async () => { arkmeUi.showConversationTarget(target, 'bottom-history', 11, 7) })
    const locatedTop = body.scrollTop
    await act(async () => { pending.resolve({ source: target, items: timeline, hasMore: false }) })
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toBeDefined()
    expect(body.scrollTop).toBe(locatedTop)
  })

  it('offers a return from a short historical window even at its local bottom', async () => {
    const body = await mountBottomControl(true)
    act(() => {
      body.scrollHeight = 600
      body.scrollTop = 0
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
    })
    expect(renderer!.root.findByProps({ 'aria-label': '回到底部' })).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-latest' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
  })

  it.each([group, sendToSelf])('offers a local return for $kind without changing its data owner', async nextSource => {
    activeSource = nextSource
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'sources.list' && args[0]?.directory === 'send_to_self'
      ? Promise.resolve({ items: [sendToSelf], hasMore: false }) : baseCall(operation, ...args))
    arkmeChatDirectory.publish([nextSource, other])
    arkmeUi.selectSource(nextSource)
    const body = await mountBottomControl()
    const before = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    expect(body.scrollTop).toBe(900)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(before)
  })

  it.each([true, false])('uses one down button for unread navigation without a divider before or after acknowledgement (seek supported=%s)', async seekSupported => {
    activeSource = { ...target, latestSequence: 50 }
    arkmeChatDirectory.publish([activeSource])
    arkmeUi.selectSource(activeSource)
    const body = await mountBottomControl()
    const first = { ...timeline[0]!, itemUid: 'bottom-history', sequence: 11, sendAtMillis: 11, recordOwnerUserId: 7 }
    const unreadSource = { ...target, readSequence: 10, latestSequence: 50, unreadCount: 2 }
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation === 'source.mark-read') return Promise.resolve({ effectiveReadSequence: params.readSequence, latestSequence: 50, unreadCount: 1 })
      if (operation === 'source.timeline' && params.cursor?.afterSequence === 10) {
        if (!seekSupported && params.cursor.firstUnread) throw new ArkmeClientError({ code: 'chat-unread-locate-unsupported', message: '需要按消息分页定位', retryable: false })
        return Promise.resolve({ source: unreadSource, items: [first], hasMore: false })
      }
      return base(operation, params, signal)
    })
    await act(async () => { arkmeChatDirectory.upsert(unreadSource) })
    expect(body.scrollTop).toBe(200)
    expect(renderer!.root.findByProps({ 'data-arkme-unread-badge': true }).children.join('')).toBe('2')
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
    const button = renderer!.root.findByProps({ 'aria-label': '向下浏览未读消息 · 2' })
    await act(async () => { button.props.onClick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', expect.objectContaining({ cursor: { afterSequence: 10, firstUnread: true }, deferBotProfiles: true }), expect.anything())
    if (!seekSupported) expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', expect.objectContaining({ cursor: { afterSequence: 10 }, limit: 20, deferBotProfiles: true }), expect.anything())
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline-around', expect.objectContaining({ itemUid: first.itemUid, recordOwnerUserId: 7 }), expect.anything())
    expect(body.scrollTop).toBe(300)
    expect(renderer!.root.findAllByProps({ 'data-arkme-unread-divider': 'true' })).toHaveLength(0)

    const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: 'visible', hasFocus: () => true })
    vi.stubGlobal('document', doc)
    const query = body.querySelectorAll
    body.querySelectorAll = selector => selector === '[data-arkme-read-sequence]' ? visibleReadRows(480) : query(selector)
    await act(async () => {
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
      if (vi.isMockFunction(requestAnimationFrame)) {
        for (const [callback] of vi.mocked(requestAnimationFrame).mock.calls.splice(0)) callback(0)
      }
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.mark-read', { sourceRef: unreadSource.sourceRef, readSequence: 11 })
    expect(renderer!.root.findByProps({ 'data-arkme-unread-badge': true }).children.join('')).toBe('1')

    await act(async () => { arkmeChatDirectory.updateReadAck(unreadSource.sourceRef, unreadSource.sourceKey, 50, 0, 50) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-unread-badge': true })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-unread-divider': 'true' })).toHaveLength(0)
    expect(body.scrollTop).toBe(300)
  })

  it.each(['seek', 'missing-boundary'] as const)('opens new group messages from the selected directory row (%s)', async mode => {
    activeSource = { ...group, latestSequence: 11 }
    arkmeChatDirectory.publish([activeSource])
    arkmeUi.selectSource(activeSource)
    const body = await mountBottomControl(true, true)
    expect(body.scrollTop).toBe(200)
    const unread = { ...group, latestSequence: 50, unreadCount: 1, ...(mode === 'seek' ? { readSequence: 49 } : {}) }
    const latest = { ...timeline[0]!, recordOwnerUserId: 7 }
    const seek = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation === 'source.timeline' && params.cursor?.firstUnread) {
        return seek.promise
      }
      if (operation === 'source.timeline-around' && params.itemUid === latest.itemUid) {
        return Promise.resolve({ ...unifiedFixture(unread, [latest]), anchorItemUid: latest.itemUid,
          anchorIndex: 0, anchorSequence: 50, olderHasMore: false, newerHasMore: false })
      }
      return base(operation, params, signal)
    })
    await act(async () => { arkmeChatDirectory.upsert(unread) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latest.itemUid })).toHaveLength(0)
    const row = renderer!.root.findByProps({ role: 'treeitem', 'aria-label': `${group.displayName}，1 条未读` })
    await act(async () => { row.props.onClick() })
    if (mode === 'seek') {
      await act(async () => { row.props.onClick() })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.mark-read')).toHaveLength(0)
      await act(async () => { seek.resolve({ source: unread, items: [latest], hasMore: false }) })
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latest.itemUid })).toHaveLength(1)
    expect(body.scrollTop).toBe(mode === 'seek' ? 300 : 900)
    expect(mocks.callArkme.mock.calls.filter(([operation, params]) => operation === 'source.timeline'
      && params.cursor?.firstUnread)).toHaveLength(mode === 'seek' ? 1 : 0)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.mark-read')).toBe(false)
  })

  it('loads the known unread tail from the down button when the cached latest page is behind', async () => {
    const body = await mountBottomControl()
    const active = { ...target, latestSequence: 51, unreadCount: 1 }
    await act(async () => { arkmeChatDirectory.upsert(active) })
    timeline = [{ ...timeline[0]!, itemUid: 'unloaded-latest-message', sequence: 51, sendAtMillis: 51 }]
    mocks.callArkme.mockClear()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '向下浏览未读消息 · 1' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'unloaded-latest-message' })).toHaveLength(1)
    expect(body.scrollTop).toBe(900)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(1)
  })

  it.each([false, true, 'durable-bottom'] as const)('starts at new unread without requesting latest first, including a previous bottom (saved=%s)', async savedBottom => {
    const unreadSource = { ...target, readSequence: 10, latestSequence: 50, unreadCount: 2 }
    const first: ArkmeTimelineItem = { itemUid: 'bottom-history', sequence: 11, recordOwnerUserId: 7, sendAtMillis: 11,
      senderName: '同事', title: '', textContent: '第一条未读', isMe: false, status: 1 }
    activeSource = unreadSource
    arkmeChatDirectory.publish([unreadSource])
    arkmeUi.selectSource(unreadSource)
    if (savedBottom) window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42',
      entries: [[target.sourceKey, savedBottom === 'durable-bottom'
        ? { scrollTop: 200, stickToBottom: false, anchorId: 'message:old-history' }
        : { scrollTop: 900, stickToBottom: true }]] }))
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) =>
      operation === 'conversation.viewport.read' && savedBottom === 'durable-bottom'
        ? Promise.resolve([[target.sourceKey, { scrollTop: 900, stickToBottom: true }]])
        : operation === 'source.timeline' && params.cursor?.afterSequence === 10
        ? Promise.resolve({ source: unreadSource, items: [first], hasMore: false })
        : base(operation, params, signal))
    const body = await mountBottomControl()
    expect(body.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' })
    expect(renderer!.root.findAllByProps({ 'data-arkme-unread-divider': 'true' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([operation, params]) => operation === 'source.timeline'
      && params.cursor?.afterSequence === undefined && params.cursor?.unified?.mode !== 'refresh')).toHaveLength(0)
  })

  it('drops an outgoing unread entry while durable geometry is loading', async () => {
    const unread = { ...target, readSequence: 10, latestSequence: 50, unreadCount: 20 }
    activeSource = unread
    arkmeChatDirectory.publish([unread]); arkmeUi.selectSource(unread)
    const geometry = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'conversation.viewport.read'
      ? geometry.promise : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const outgoingReads = () => mocks.callArkme.mock.calls.filter(([op, params]) => op === 'source.timeline'
      && params.sourceRef === target.sourceRef && params.cursor?.firstUnread)
    // A busy renderer may exhaust the geometry budget before the user switches.
    const startedBeforeSwitch = outgoingReads().length
    await act(async () => { arkmeUi.selectSource(other) })
    await act(async () => { geometry.resolve([]) })
    expect(outgoingReads()).toHaveLength(startedBeforeSwitch)
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(other.sourceRef)
  })

  it.each([target, group])('keeps an explicit $kind jump ahead of saved history and unread after locating', async selected => {
    const unread = { ...selected, readSequence: 10, latestSequence: 50, unreadCount: 20 }
    activeSource = unread
    arkmeChatDirectory.publish([unread])
    arkmeUi.showConversationTarget(unread, 'bottom-history', 11, 7)
    window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42',
      entries: [[selected.sourceKey, { scrollTop: 730, stickToBottom: false, anchorId: 'message:old-history', anchorOffset: 0 }]] }))
    await mountBottomControl()
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-history' })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.timeline-around')).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.timeline')).toHaveLength(0)
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
  })

  it('falls back to the normal latest window when the unread boundary is stale', async () => {
    const unreadSource = { ...target, readSequence: 10, latestSequence: 50, unreadCount: 2 }
    activeSource = unreadSource
    arkmeChatDirectory.publish([unreadSource])
    arkmeUi.selectSource(unreadSource)
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) =>
      operation === 'source.timeline' && params.cursor?.afterSequence === 10
        ? Promise.resolve({ source: unreadSource, items: [], hasMore: false })
        : base(operation, params, signal))
    await mountBottomControl()
    expect(mocks.callArkme.mock.calls.filter(([operation, params]) => operation === 'source.timeline'
      && params.cursor?.afterSequence === 10)).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-latest' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-unread-divider': 'true' })).toHaveLength(0)
  })

  it('does not restore a pending return after logout', async () => {
    const body = await mountBottomControl(true)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline' ? pending.promise : baseCall(operation, ...args))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '回到底部' }).props.onClick() })
    await act(async () => { arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' }) })
    await act(async () => { pending.resolve({ source: target, items: timeline, hasMore: false }) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'bottom-latest' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '回到底部' })).toHaveLength(0)
    expect(body.scrollTop).toBe(200)
  })

  it('shows the author guide only for a loaded empty author chat, preserving drafts and hiding after send', async () => {
    activeSource = { ...target, peerUserId: 11, latestSequence: 0, latestPreview: '', displayName: '作者新昵称' }
    arkmeChatDirectory.publish([activeSource, other])
    arkmeUi.selectSource(activeSource)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const guides = () => renderer!.root.findAllByProps({ 'data-arkme-official-author-guide': 'true' })
    expect(guides()).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-topic-tag': '官方' })).toHaveLength(1)
    act(() => renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('反馈测试'))
    expect(guides()).toHaveLength(1)
    await act(async () => { arkmeUi.selectSource(other) })
    expect(guides()).toHaveLength(0)
    await act(async () => { arkmeUi.selectSource(activeSource) })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('反馈测试')
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(guides()).toHaveLength(0)
  })

  it.each([12, undefined])('does not mark or guide a matching nickname with peer ID %s', async peerUserId => {
    activeSource = { ...target, ...(peerUserId === undefined ? {} : { peerUserId }), latestSequence: 0, displayName: 'Tison@即我' }
    arkmeChatDirectory.publish([activeSource])
    arkmeUi.selectSource(activeSource)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-official-author-guide': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-topic-tag': '官方' })).toHaveLength(0)
  })

  it('does not flash the guide while author history is loading or when history exists', async () => {
    activeSource = { ...target, peerUserId: 11, latestSequence: 0 }
    arkmeChatDirectory.publish([activeSource])
    arkmeUi.selectSource(activeSource)
    let resolveHistory!: (value: unknown) => void
    const pendingHistory = new Promise(resolve => { resolveHistory = resolve })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      ? pendingHistory : baseCall(operation, ...args))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-official-author-guide': 'true' })).toHaveLength(0)
    await act(async () => { resolveHistory({ source: activeSource, items: [{
      itemUid: 'old-feedback', senderName: '我', isMe: true, sendAtMillis: 1,
      title: '', textContent: '已有反馈', status: 1, templateKind: 1,
    }], hasMore: false }) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-official-author-guide': 'true' })).toHaveLength(0)
  })

  it.each([
    ['permission-denied', '未获得麦克风权限'],
    ['start-failed', '录音启动失败'],
    ['stop-failed', '录音结束失败'],
    ['retention-evicted', '切换会话较多，较早草稿的背景音已释放'],
    ['limit-reached', '录音达到上限且未生成可用片段'],
  ] as const)('maps %s background capture failure to visible send feedback', (failure, feedback) => {
    expect(arkmeBackgroundSoundCaptureFailureFeedback(failure)).toBe(feedback)
  })

  it('shows re-edit only for an active supported record owned by the current user', () => {
    const owned: ArkmeTimelineItem = {
      itemUid: 'record-owned', senderName: '我', isMe: true, sendAtMillis: 1,
      title: '', textContent: '原正文', status: 1, templateKind: 1,
    }
    expect(arkmeCanReeditTimelineMessage(owned)).toBe(true)
    expect(arkmeCanReeditTimelineMessage({ ...owned, isMe: false })).toBe(false)
    expect(arkmeCanReeditTimelineMessage({ ...owned, status: 0 })).toBe(false)
    expect(arkmeCanReeditTimelineMessage({ ...owned, forwardRecords: {
      title: '转发', createdAtMillis: 1, summaryLines: [], items: [],
    } })).toBe(false)
    expect(arkmeCanReeditTimelineMessage({ ...owned, templateKind: 1, displayKind: 1 })).toBe(false)
    expect(arkmeCanReeditTimelineMessage({ ...owned, templateKind: 8, displayKind: 0 })).toBe(false)
  })

  it('opens re-edit in the existing composer while preserving the normal draft and supporting mention suggestions', async () => {
    Object.assign(window, { innerHeight: 900 })
    timeline = [{
      itemUid: 'record-reedit-ui', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原正文', status: 1, templateKind: 1, version: 3,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.record-reedit.detail') return {
        sourceRef: 'source-harness', itemUid: 'record-reedit-ui', title: '', textContent: '服务端原正文[jm_emoji:angry_face]',
        sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
        attachmentCount: 0, maxTextLength: 4000,
        draft: { title: '', textContent: '本机重新编辑草稿', updatedAtMillis: 2 },
      }
      return await baseCall(operation, params, signal)
    })
    const normalDraftKey = arkmeSourceComposerDraftKey(42, target)
    arkmeComposerDraftStore.setText(normalDraftKey, '未发送的普通消息')
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const reedit = menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
      .some(span => span.children.includes('重新编辑')))
    expect(reedit).toBeDefined()
    await act(async () => {
      reedit!.props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ role: 'dialog', 'aria-label': '重新编辑快记' })).toHaveLength(0)
    const targetPreview = renderer!.root.findByProps({ 'data-arkme-composer-reedit-target': 'true' })
    expect(targetPreview.props.style).toMatchObject({
      margin: 0,
      borderRadius: '12px 12px 0 0',
      borderBottom: 0,
      background: arkmeTheme.extensionSource,
    })
    expect(targetPreview.findAll(node => node.children.includes('重新编辑:'))).toHaveLength(1)
    expect(targetPreview.findAll(node => node.children.includes('服务端原正文'))).toHaveLength(1)
    expect(targetPreview.findAllByProps({ 'data-arkme-rich-emoji': 'angry_face' })).toHaveLength(1)
    expect(targetPreview.findAllByType('a')).toHaveLength(0)
    const composerSurface = renderer!.root.findByProps({ 'data-arkme-primary-composer': 'true' })
    expect(renderedComposerStyle(composerSurface)).toMatchObject({ borderRadius: '0 0 15px 15px' })
    expect(composerSurface.findByType(ArkmeRichComposerInput).props.value).toBe('本机重新编辑草稿')
    expect(composerSurface.findByType(ArkmeRichComposerInput).props.selectionRequest).toEqual({ atEnd: true })
    expect(composerSurface.findByProps({ 'aria-label': '保存重新编辑' })).toBeDefined()
    expect(arkmeComposerDraftStore.get(normalDraftKey).text).toBe('未发送的普通消息')

    const resizeHandle = composerSurface.findByProps({ 'aria-label': '调整输入框高度' })
    act(() => { resizeHandle.props.onKeyDown({ key: 'ArrowUp', preventDefault: vi.fn() }) })
    expect(composerSurface.findByType(ArkmeRichComposerInput).props.style.height).toBe(58)
    expect(composerSurface.findByType(ArkmeRichComposerInput).props.value).toBe('本机重新编辑草稿')
    expect(arkmeComposerDraftStore.get(normalDraftKey).text).toBe('未发送的普通消息')
    act(() => { resizeHandle.props.onDoubleClick() })
    expect(composerSurface.findByType(ArkmeRichComposerInput).props.style.height).toBeUndefined()

    const reeditComposer = composerSurface.findByType(ArkmeRichComposerInput)
    await act(async () => {
      reeditComposer.props.onTextChange('#o')
      reeditComposer.props.onSelectionChange('#o', 2, 2)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择标签' })).toHaveLength(0)
    await act(async () => {
      reeditComposer.props.onTextChange('@')
      reeditComposer.props.onSelectionChange('@', 1, 1)
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择要 @ 的对象' })).toHaveLength(1)
  })

  it('does not let ordinary attachment preparation disable the independent re-edit input', async () => {
    timeline = [{
      itemUid: 'record-reedit-during-stage', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原正文', status: 1, templateKind: 1, version: 3,
    }]
    const staged = deferred<{ json(): Promise<unknown> }>()
    vi.stubGlobal('fetch', vi.fn(async () => await staged.promise))
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'files.capabilities') return {
        version: 1, maxFileBytes: 10_000, maxImageBytes: 10_000, maxAttachments: 9,
      }
      if (operation === 'source.record-reedit.detail') return {
        sourceRef: 'source-harness', itemUid: 'record-reedit-during-stage', title: '', textContent: '原正文',
        sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
        attachmentCount: 0, maxTextLength: 4000,
      }
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const fileInput = renderer!.root.findAllByType('input').find(input => input.props.type === 'file')!
    act(() => {
      fileInput.props.onChange({
        currentTarget: { files: [{ name: '等待暂存.png', type: 'image/png', size: 1 }], value: 'selected' },
      })
    })
    await act(async () => { await Promise.resolve() })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
      .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
    await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })

    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)

    await act(async () => {
      staged.resolve({
        async json() {
          return { ok: true, value: {
            fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
            fileName: '等待暂存.png', mimeType: 'image/png', size: 1, fileKind: 1,
          } }
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })
  })

  it('persists the first candidate independently when switching re-edit to another record', async () => {
    timeline = [
      {
        itemUid: 'record-reedit-first', messageActionRef: 'opaque-action-first', senderName: '我', isMe: true,
        sendAtMillis: 1, title: '', textContent: '第一条原文', status: 1, templateKind: 1, version: 3,
      },
      {
        itemUid: 'record-reedit-second', messageActionRef: 'opaque-action-second', senderName: '我', isMe: true,
        sendAtMillis: 2, title: '', textContent: '第二条原文', status: 1, templateKind: 1, version: 5,
      },
    ]
    const operations: string[] = []
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.record-reedit.detail') {
        operations.push(`detail:${String(params?.itemUid)}`)
        const second = params?.itemUid === 'record-reedit-second'
        return {
          sourceRef: 'source-harness', itemUid: params?.itemUid, title: '',
          textContent: second ? '第二条原文' : '第一条原文', sendAtMillis: second ? 2 : 1,
          templateKind: 1, displayKind: 0, version: second ? 5 : 3,
          attachmentCount: 0, maxTextLength: 4000,
        }
      }
      if (operation === 'source.record-reedit.draft.put') {
        operations.push(`draft:${String(params?.itemUid)}:${String(params?.newText)}`)
        return { saved: true, draftRevision: 1 }
      }
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const bubbles = renderer!.root.findAll(node => node.type === 'div' && node.props['aria-label'] === '打开快记详情')
    const chooseReedit = async (bubble: (typeof bubbles)[number]) => {
      act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
      const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
        .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
      await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
    }
    await chooseReedit(bubbles[0]!)
    act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('第一条候选') })
    await chooseReedit(bubbles[1]!)

    expect(operations).toHaveLength(3)
    expect(operations).toEqual(expect.arrayContaining([
      'detail:record-reedit-first',
      'detail:record-reedit-second',
      'draft:record-reedit-first:第一条候选',
    ]))
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('第二条原文')
  })

  it.each(['plain', 'markdown'] as const)('saves a changed %s re-edit draft on close and restores the normal composer draft', async textFormat => {
    const nextText = textFormat === 'markdown' ? '    原正文\n' : '未提交的重新编辑'
    timeline = [{
      itemUid: 'record-reedit-close', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原正文', textFormat, status: 1, templateKind: 1, version: 3,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.record-reedit.detail') return {
        sourceRef: 'source-harness', itemUid: 'record-reedit-close', title: '', textContent: '原正文', textFormat,
        sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
        attachmentCount: 0, maxTextLength: 4000,
      }
      if (operation === 'source.record-reedit.draft.put') return { saved: true, draftRevision: 1 }
      return await baseCall(operation, params, signal)
    })
    const normalDraftKey = arkmeSourceComposerDraftKey(42, target)
    const normalMarkdown = {
      document: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '普通消息草稿' }] }] },
      source: '# 普通消息草稿', mentions: [],
    }
    arkmeComposerDraftStore.setMarkdown(normalDraftKey, normalMarkdown, '普通消息草稿', [], [])
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
      .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
    await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
    expect(renderer!.root.findByProps({ 'data-arkme-primary-composer': 'true' }).findAllByType(ArkmeDocumentComposerInput)).toHaveLength(0)
    act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange(nextText) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '关闭重新编辑' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('source.record-reedit.draft.put', {
      sourceRef: 'source-harness', itemUid: 'record-reedit-close', newText: nextText, mentions: [],
      attachments: [], expectedDraftRevision: 0,
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-reedit-target': 'true' })).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('普通消息草稿')
    expect(renderer!.root.findByProps({ 'data-arkme-primary-composer': 'true' }).findByType(ArkmeDocumentComposerInput)).toBeDefined()
    expect(arkmeComposerDraftStore.get(normalDraftKey).markdown).toEqual(normalMarkdown)
  })

  it('keeps an unsaved re-edit candidate in memory when saving during a source switch fails', async () => {
    timeline = [{
      itemUid: 'record-reedit-switch-failure', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原正文', status: 1, templateKind: 1, version: 3,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.record-reedit.detail') return {
        sourceRef: 'source-harness', itemUid: 'record-reedit-switch-failure', title: '', textContent: '原正文',
        sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
        maxTextLength: 4000, preservesAttachments: false,
      }
      if (operation === 'source.record-reedit.draft.put') throw new Error('离线，草稿保存失败')
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
      .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
    await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
    act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('切换前未保存的候选') })

    activeSource = other
    await act(async () => { arkmeUi.selectSource(other); await Promise.resolve(); await Promise.resolve() })
    activeSource = target
    await act(async () => { arkmeUi.selectSource(target); await Promise.resolve(); await Promise.resolve() })

    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('切换前未保存的候选')
    expect(renderer!.root.findByProps({ 'data-arkme-composer-reedit-target': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ role: 'alert' }).children.join('')).toContain('草稿保存失败')
  })

  it.each([
    ['plain', undefined], ['markdown', undefined], ['plain', 1], ['plain', 3],
  ] as const)('commits %s re-edit with topic kind %s through the existing send button and highlights the updated row for three seconds', async (textFormat, topicKind) => {
    if (topicKind !== undefined) {
      activeSource = { ...target, kind: 'topic', sourceKey: 'topic:archive', topicKind, displayName: 'DSH Agent Input' }
      arkmeUi.selectSource(activeSource)
    }
    const nextText = textFormat === 'markdown' ? '    更新后的正文\n' : '更新后的正文'
    vi.useFakeTimers()
    Object.assign(window, {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    })
    try {
      timeline = [{
        itemUid: 'record-reedit-commit', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
        sendAtMillis: 1, title: '', textContent: '原正文', textFormat, status: 1, templateKind: 1, version: 3,
      }]
      const baseCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
        if (operation === 'topic.home-visibility') return { showInHome: false }
        if (operation === 'sources.list' && topicKind !== undefined) return {
          directory: params?.directory ?? 'root',
          items: params?.directory === 'send_to_self' ? [sendToSelf, activeSource] : [other, target],
          hasMore: false,
        }
        if (operation === 'source.record-reedit.detail') return {
          sourceRef: 'source-harness', itemUid: 'record-reedit-commit', title: '', textContent: '原正文', textFormat,
          sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
          attachmentCount: 0, maxTextLength: 4000,
        }
        const receipt = { submissionId: 'submission-commit', state: 'committed', itemUid: 'record-reedit-commit', title: '', textContent: nextText, attachments: [],
          result: { status: 'committed', itemUid: 'record-reedit-commit', version: 4, revisionUid: 'revision-1', projectionState: 'pending' } }
        if (operation === 'source.record-reedit.submissions') return mocks.callArkme.mock.calls.some(([op]) => op === 'source.record-reedit.submit') ? [receipt] : []
        if (operation === 'source.record-reedit.submit') {
          timeline = timeline.map(item => ({ ...item, textContent: nextText, version: 4 }))
          return { ...receipt, state: 'pending', result: undefined }
        }
        return await baseCall(operation, params, signal)
      })
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
        })
        await Promise.resolve()
      })
      expect(renderer!.root.findAllByProps({ 'aria-label': '发送消息' })).toHaveLength(topicKind === 3 ? 0 : 1)
      const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
      act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
      const extensionActions = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
        .filter(button => button.findAllByType('span').some(span => span.children.includes('延展')))
      expect(extensionActions).toHaveLength(topicKind === 3 ? 0 : 1)
      const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
        .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
      await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
      act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange(nextText) })
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '保存重新编辑' }).props.onClick()
        await Promise.resolve(); await Promise.resolve()
      })

      expect(mocks.callArkme).toHaveBeenCalledWith('source.record-reedit.submit', expect.objectContaining({
        sourceRef: 'source-harness', itemUid: 'record-reedit-commit', newText: nextText,
        attachments: [], expectedDraftRevision: 1,
        capture: expect.objectContaining({ completedAtMillis: expect.any(Number), captureContext: expect.any(Object) }),
      }))
      expect(renderer!.root.findAllByProps({ 'data-arkme-composer-reedit-target': 'true' })).toHaveLength(0)
      expect(renderer!.root.findAllByProps({ 'aria-label': '发送消息' })).toHaveLength(topicKind === 3 ? 0 : 1)
      expect(renderer!.root.findAll(node => node.children.some(child => typeof child === 'string' && child.includes('更新后的正文'))).length).toBeGreaterThan(0)
      expect(renderer!.root.findAll(node => node.children.includes('快记已更新'))).toHaveLength(0)
      expect(renderer!.root.findAllByProps({ 'data-arkme-highlight-backdrop': 'true' })).toHaveLength(0)
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(renderer!.root.findByProps({
        'data-arkme-message-item-uid': 'record-reedit-commit',
      }).findByProps({ 'data-arkme-highlight-backdrop': 'true' })).toBeDefined()

      act(() => { vi.advanceTimersByTime(2_999) })
      expect(renderer!.root.findByProps({
        'data-arkme-message-item-uid': 'record-reedit-commit',
      }).findByProps({ 'data-arkme-highlight-backdrop': 'true' })).toBeDefined()

      act(() => { vi.advanceTimersByTime(1) })
      expect(renderer!.root.findByProps({
        'data-arkme-message-item-uid': 'record-reedit-commit',
      }).findAllByProps({ 'data-arkme-highlight-backdrop': 'true' })).toHaveLength(0)
      vi.stubGlobal('HTMLElement', class {})
      vi.stubGlobal('document', {
        activeElement: null,
        body: { style: { overflow: '' } },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        querySelector: vi.fn(() => null),
      })
      const trigger = {}
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '打开快记详情' }).props.onKeyDown({
          key: 'Enter', target: trigger, currentTarget: trigger, preventDefault: vi.fn(),
        })
        await Promise.resolve(); await Promise.resolve()
      })
      expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(1)
      expect(renderer!.root.findAllByProps({ 'aria-label': '发送延展' })).toHaveLength(topicKind === 3 ? 0 : 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for an in-flight draft save before commit and blocks autosave during the write', async () => {
    vi.useFakeTimers()
    Object.assign(window, {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    })
    const draftWrite = deferred<{ saved: true; draftRevision: number }>()
    const recordWrite = deferred<import('../src/record-reedit-contract.js').ArkmeRecordReeditSubmissionView>()
    try {
      timeline = [{
        itemUid: 'record-reedit-serialized', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
        sendAtMillis: 1, title: '', textContent: '原正文', status: 1, templateKind: 1, version: 3,
      }]
      const baseCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
        if (operation === 'source.record-reedit.detail') return {
          sourceRef: 'source-harness', itemUid: 'record-reedit-serialized', title: '', textContent: '原正文',
          sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
          attachmentCount: 0, maxTextLength: 4000,
        }
        if (operation === 'source.record-reedit.draft.put') return await draftWrite.promise
        if (operation === 'source.record-reedit.submit') return await recordWrite.promise
        return await baseCall(operation, params, signal)
      })
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
        })
        await Promise.resolve()
      })
      const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
      act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
      const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
        .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
      await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
      act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('最终正文') })
      await act(async () => { vi.advanceTimersByTime(10_000); await Promise.resolve() })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.draft.put')).toHaveLength(1)

      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '保存重新编辑' }).props.onClick()
        await Promise.resolve()
      })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.submit')).toHaveLength(0)

      await act(async () => {
        draftWrite.resolve({ saved: true, draftRevision: 1 })
        await Promise.resolve(); await Promise.resolve()
      })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.submit')).toHaveLength(1)

      act(() => { vi.advanceTimersByTime(10_000) })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-reedit.draft.put')).toHaveLength(1)

      await act(async () => {
        recordWrite.resolve({
          submissionId: 'serialized', state: 'pending', itemUid: 'record-reedit-serialized', title: '', textContent: '最终正文', attachments: [],
        })
        await Promise.resolve(); await Promise.resolve()
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps composer re-edit content recoverable after a commit conflict', async () => {
    timeline = [{
      itemUid: 'record-reedit-conflict', messageActionRef: 'opaque-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原正文', status: 1, templateKind: 1, version: 3,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.record-reedit.detail') return {
        sourceRef: 'source-harness', itemUid: 'record-reedit-conflict', title: '', textContent: '原正文',
        sendAtMillis: 1, templateKind: 1, displayKind: 0, version: 3,
        attachmentCount: 0, maxTextLength: 4000,
      }
      if (operation === 'source.record-reedit.submit') throw new ArkmeClientError({
        code: 'record-reedit-conflict', message: '快记已在其他位置更新，草稿已保留', retryable: false,
      })
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const reedit = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
      .find(button => button.findAllByType('span').some(span => span.children.includes('重新编辑')))!
    await act(async () => { reedit.props.onClick(); await Promise.resolve(); await Promise.resolve() })
    act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('冲突草稿') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '保存重新编辑' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-reedit-target': 'true' })).toHaveLength(0)
    await act(async () => { for (let index = 0; index < 15; index++) await Promise.resolve() })
    const restore = renderer!.root.findAllByType('button').find(button => button.children.includes('恢复编辑'))!
    expect(restore).toBeDefined()
    await act(async () => { restore.props.onClick({ stopPropagation() {} }); await Promise.resolve() })
    expect(renderer!.root.findByProps({ 'data-arkme-composer-reedit-target': 'true' })).toBeDefined()
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('冲突草稿')
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toContain('快记已在其他位置更新，草稿已保留')
    expect(renderer!.root.findAllByProps({ 'data-arkme-highlight-backdrop': 'true' })).toHaveLength(0)
  })

  it('retires only moved records from confirmed-send retention in the original source', () => {
    const owner = new ArkmeConfirmedSendRetentionOwner()
    const item: ArkmeTimelineItem = { itemUid: 'moved', messageActionRef: 'action', isMe: true,
      senderName: '我', sendAtMillis: 1, title: '', textContent: '', status: 1 }
    owner.retain('topic-old', item, 0)
    owner.retain('self', item, 0)
    owner.forget('topic-old', ['moved'])
    expect(owner.merge('topic-old', [], 1)).toEqual([])
    expect(owner.merge('self', [], 1)).toHaveLength(1)
  })

  it('bounds confirmed-send retention and preserves its action ref through a sparse authoritative row', () => {
    const owner = new ArkmeConfirmedSendRetentionOwner(2)
    const retained = (itemUid: string): ArkmeTimelineItem => ({
      itemUid, messageActionRef: `action-${itemUid}`, senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: itemUid, status: 1,
    })
    owner.retain('self', retained('one'), 0)
    owner.retain('self', retained('two'), 0)
    owner.retain('self', retained('three'), 0)
    expect(owner.merge('self', [], 1).map(item => item.itemUid)).toEqual(['three', 'two'])

    const { messageActionRef: _actionRef, ...sparseAuthoritative } = retained('three')
    const merged = owner.merge('self', [sparseAuthoritative], 2)
    expect(merged.find(item => item.itemUid === 'three')?.messageActionRef).toBe('action-three')
    owner.merge('self', [retained('three')], 3)
    expect(owner.merge('self', [], 4).map(item => item.itemUid)).toEqual(['two'])
    expect(owner.merge('self', [], 60_001)).toEqual([])
  })

  it.each([40, 400, 1000])('isolates input render at %i loaded chat rows', async rowCount => {
    activeSource = {...target, latestSequence: rowCount}; arkmeUi.selectSource(activeSource)
    timeline = Array.from({length: rowCount}, (_, index) => ({itemUid:`audit-${index}`, senderName:'同事', isMe:false, sendAtMillis:index+1, textContent:'用于隔离性能检查的普通消息', status:1, sequence:index+1}))
    let commits = 0; let durations:number[] = []
    await act(async () => { renderer = create(<Profiler id="audit" onRender={(_id,_phase,duration)=>{commits++;durations.push(duration)}}><ArkmeSurface productChrome={false} productNavigation={false}/></Profiler>) })
    const row = renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'audit-0' })[0]!
    const originalChildren = row.props.children
    commits = 0; durations=[]; mocks.callArkme.mockClear()
    for (let i=0;i<20;i++) await act(async () => {renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('测试输入'.repeat(i+1))})
    const mounted=renderer!.root.findAll(node=>typeof node.type==='string' && node.props['data-arkme-message-item-uid']!==undefined).length
    process.stdout.write('INPUT_RENDER_METRICS '+JSON.stringify({rowCount,mounted,keystrokes:20,commits,renderTotalMs:durations.reduce((a,b)=>a+b,0),renderMaxMs:Math.max(...durations),hostCalls:mocks.callArkme.mock.calls.map(x=>x[0])})+'\n')
    expect(row.props.children).toBe(originalChildren); expect(mounted).toBe(rowCount);expect(commits).toBeGreaterThanOrEqual(20)
  })
  it.each([target, group, sendToSelf])('preserves input duration when consuming the $kind composer', async selectedSource => {
    activeSource = selectedSource
    arkmeUi.selectSource(selectedSource)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    vi.mocked(Date.now).mockReturnValue(1_000)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('计时消息') })
    vi.mocked(Date.now).mockReturnValue(4_500)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.send-text', expect.objectContaining({
      sourceRef: selectedSource.sourceRef, textContent: '计时消息', recordDurationMillis: 3_500,
    }))
  })

  it.each([false, true])('preserves the correct duration on send failure with newer draft=%s', async newerDraft => {
    const pending = deferred<never>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.send-text' && attempts++ === 0) return await pending.promise
      return await baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    vi.mocked(Date.now).mockReturnValue(1_000)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('失败的消息') })
    vi.mocked(Date.now).mockReturnValue(4_500)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    if (newerDraft) {
      vi.mocked(Date.now).mockReturnValue(5_000)
      await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条消息') })
    }
    vi.mocked(Date.now).mockReturnValue(6_000)
    await act(async () => { pending.reject(new Error('网络失败')) })
    expect(arkmeComposerDraftStore.get(arkmeSourceComposerDraftKey(42, target)).text)
      .toBe(newerDraft ? '下一条消息' : '')
    if (!newerDraft) {
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      })
      expect(arkmeComposerDraftStore.get(arkmeSourceComposerDraftKey(42, target)).text).toBe('失败的消息')
    }
    vi.mocked(Date.now).mockReturnValue(8_000)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')
      .map(([, params]) => params.recordDurationMillis)).toEqual([3_500, newerDraft ? 3_000 : 7_000])
  })

  it('shows the submitted bubble before context capture finishes and preserves the next draft', async () => {
    const capture = deferred<Awaited<ReturnType<ArkmeRecordInputCaptureOwner['finishForSubmit']>>>()
    vi.spyOn(ArkmeRecordInputCaptureOwner.prototype, 'finishForSubmit').mockReturnValue(capture.promise)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('先显示的消息') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.send-text')).toBe(false)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('下一条') })
    await act(async () => { capture.resolve({schemaVersion:1,captureId:'test',completedAtMillis:48,recordDurationMillis:1,captureContext:{clientName:'test'},backgroundSound:{enabled:false,state:'disabled',segments:[],amplitudes:[]}}) })
    expect(arkmeComposerDraftStore.get(arkmeSourceComposerDraftKey(42,target)).text).toBe('下一条')
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.send-text')).toBe(true)
  })

  beforeEach(() => {
    detailExtensionSends.clear()
    mentionBotCache.clear()
    mocks.mutationOwners.clear()
    resetSelfTopicDirectories()
    timeline = []
    aroundTimeline = undefined
    aroundOlderHasMore = false
    aroundOlderCursor = undefined
    aroundNewerHasMore = false
    aroundNewerCursor = undefined
    newerTimelinePages = new Map()
    olderTimelinePages = new Map()
    copiedQuickLinkExtensionText = ''
    copiedQuickLinkItems = [{
      sourceKind: 'chat_record',
      senderDisplayName: '1D3E',
      senderAvatarUrl: '',
      title: '',
      textContent: 'bot相关接口有点问题，会优化下',
      sendAtMillis: 1_775_399_700_000,
      templateKind: 1,
      displayKind: 0,
      officialMark: 0,
      mediaItems: [],
    }]
    activeSource = target
    vi.spyOn(Date, 'now').mockReturnValue(48)
    const localStorage = new Map<string, string>()
    const sessionStorage = new Map<string, string>()
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(() => true),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
      open: vi.fn(),
      confirm: vi.fn(() => true),
      localStorage: {
        getItem: (key: string) => localStorage.get(key) ?? null,
        setItem: (key: string, value: string) => { localStorage.set(key, value) },
        removeItem: (key: string) => { localStorage.delete(key) },
      },
      sessionStorage: {
        getItem: (key: string) => sessionStorage.get(key) ?? null,
        setItem: (key: string, value: string) => { sessionStorage.set(key, value) },
        removeItem: (key: string) => { sessionStorage.delete(key) },
      },
    })
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('crypto', { randomUUID: vi.fn()
      .mockReturnValueOnce('record-new')
      .mockReturnValueOnce('relation-new') })
    arkmeComposerDraftStore.clearAccount(42)
    arkmeChatDirectory.clear()
    arkmeChatTimelineDelta.publish([])
    arkmeChatDirectory.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount('test:42')
    arkmeChatDirectory.publish([other, target])
    arkmeConversationMembers.activateAccount('test:42')
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeMessageReadReceipts.activateAccount(42)
    arkmeUi.selectSource(target)
    mocks.callArkme.mockReset()
    mocks.localTimeline.mockReset()
    mocks.callArkme.mockImplementation(async (operation: string, params?: {
      sid?: string
      sourceRef?: string
      messageActionRef?: string
      textContent?: string
      recordUid?: string
      fileRefs?: string[]
      targetSourceRef?: string
      directory?: 'root' | 'send_to_self'
      itemUid?: string
      cursor?: { beforeSequence?: number; afterSequence?: number }
    }) => {
      if (operation === 'sources.self-target') return sendToSelf
      if (operation === 'team.app.group.context') return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 9, teams: [] }
      if (operation === 'provider.instance') return { instanceId: 'forward-directory-test' }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.record-reedit.draft.put') return { saved: true, draftRevision: 1 }
      if (operation === 'source.members') return { source: activeSource, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        const beforeSequence = params?.cursor?.beforeSequence
        const olderPage = beforeSequence === undefined ? undefined : olderTimelinePages.get(beforeSequence)
        if (olderPage !== undefined) return { source: target, ...olderPage }
        const afterSequence = params?.cursor?.afterSequence
        const newerPage = afterSequence === undefined ? undefined : newerTimelinePages.get(afterSequence)
        if (newerPage !== undefined) return { source: target, ...newerPage }
        return { source: activeSource, items: timeline, hasMore: false }
      }
      if (operation === 'source.timeline-around' && aroundTimeline !== undefined) return {
        source: activeSource, items: aroundTimeline,
        anchorItemUid: params?.itemUid, anchorSequence: 11, anchorIndex: 1,
        olderHasMore: aroundOlderHasMore, newerHasMore: aroundNewerHasMore,
        ...(aroundOlderCursor === undefined ? {} : { olderCursor: aroundOlderCursor }),
        ...(aroundNewerCursor === undefined ? {} : { newerCursor: aroundNewerCursor }),
      }
      if (operation === 'sources.list') return {
        directory: params?.directory ?? 'root',
        items: params?.directory === 'send_to_self' ? [] : activeSource === group ? [other, target, group] : [other, target],
        hasMore: false,
      }
      if (operation === 'source.interwoven-moments') return {
        state: 'disabled', moments: [], preparedAtMillis: 48,
      }
      if (operation === 'source.related-quick-notes.from-message') return { total: 0, items: [] }
      if (operation === 'source.message-extension.context') return {
        parentRecordUid: 'parent-record', extensionCount: 0, extensions: [],
      }
      if (operation === 'source.message-copy-link.resolve') return {
        sid: params?.sid ?? 'U2HQgn1RhPJZaFmx',
        displayTitle: '1D3E的快记',
        generatedAtMillis: 1_775_400_000_000,
        accessMode: 'normal',
        sourceSessionUid: 'chat-session-1',
        sourceAnchors: [{
          relationUid: 'rel-parent',
          recordUid: 'parent-record',
          recordOwnerUserId: 42,
          sequence: 8,
        }],
        items: copiedQuickLinkItems,
        presentation: [{ kind: 'item', itemIndex: 0 }],
        ...(copiedQuickLinkExtensionText === '' ? {} : {
          recordContext: {
            extensionCount: 1,
            extensions: [{
              recordUid: 'record-new',
              level: 2,
              sourceKind: 'record_extension',
              senderDisplayName: '狗才',
              title: '',
              textContent: copiedQuickLinkExtensionText,
              sendAtMillis: 48,
              templateKind: 1,
              displayKind: 0,
              officialMark: 0,
              mediaItems: [],
            }],
          },
        }),
      }
      if (operation === 'source.send-text') return {
        sourceRef: target.sourceRef, itemUid: params?.recordUid ?? 'record-new', status: 1, sequence: 9, localState: 'synced',
      }
      if (operation === 'source.forward-messages') return {
        sourceRef: params?.targetSourceRef ?? other.sourceRef,
        itemUid: params?.recordUid ?? 'forwarded-record',
        status: 1,
        sequence: 5,
        localState: 'synced',
      }
      if (operation === 'source.message-copy-link.extend') {
        copiedQuickLinkExtensionText = params?.textContent ?? '补充想法'
        return {
          sid: params?.sid ?? 'U2HQgn1RhPJZaFmx',
          recordUid: params?.recordUid ?? 'record-new',
          parentRecordUid: 'parent-record',
          status: 1,
          localState: 'synced',
          extension: {
            recordUid: params?.recordUid ?? 'record-new',
            level: 2,
            sourceKind: 'record_extension',
            senderDisplayName: '狗才',
            title: '',
            textContent: copiedQuickLinkExtensionText,
            sendAtMillis: 48,
            templateKind: 1,
            displayKind: 0,
            officialMark: 0,
            mediaItems: [],
          },
        }
      }
      if (operation === 'source.message-extension.extend') return {
        recordUid: params?.recordUid ?? 'record-new',
        parentRecordUid: 'parent-record',
        status: 1,
        localState: 'synced',
        extension: {
          recordUid: params?.recordUid ?? 'record-new', level: 2, sourceKind: 'record_extension',
          senderDisplayName: '狗才', title: '', textContent: params?.textContent ?? '', sendAtMillis: 48,
          templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [],
        },
      }
      if (operation === 'records.tags.list') return { items: [
        { normalizedTag: 'projectalpha', tagText: 'ProjectAlpha', recordCount: 7, latestRecordUid: '', latestSendAtMillis: 2 },
        { normalizedTag: 'product', tagText: 'Product', recordCount: 3, latestRecordUid: '', latestSendAtMillis: 1 },
        { normalizedTag: 'meeting', tagText: '会议', recordCount: 2, latestRecordUid: '', latestSendAtMillis: 0 },
      ] }
      throw new Error(`unexpected operation ${operation}`)
    })
  })

  it.each([true, false])('keeps the current document picker flow and frozen Team draft with native available=%s', async native => {
    activeSource = group
    arkmeUi.selectSource(group)
    const composition = { draftScope: 'stable-team-7', representation: { teamRef: 'frozen-team-7', membershipKind: 'member', membershipRevision: 3, groupJoinAt: 9 } }
    let nativeTarget: any
    const open = vi.fn(async (target: any) => { nativeTarget = { accountKey: target.accountKey, sourceKey: target.sourceKey, sourceRef: target.sourceRef, displayName: target.displayName }; return true })
    vi.stubGlobal('arkmeLongArticle', native ? { version: 2, open, account: async () => true, context: async () => nativeTarget, onCreated: () => () => {} } : undefined)
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => operation === 'search.scene' ? { items: [], hasMore: false } : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    act(() => renderer!.root.findByType(TeamGroupIdentityPicker).props.onSelect({ team: { key: composition.draftScope, jotmoId: 'team_7', name: '接待' }, selection: composition.representation }))
    act(() => renderer!.root.findByProps({ 'aria-label': '添加内容', 'aria-haspopup': 'menu' }).props.onClick())
    const add = renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '添加内容')!.props.actions.find((action: { id: string }) => action.id === 'article')
    expect(add.label).toBe('即我文档')
    act(() => add.onSelect())
    const picker = renderer!.root.findByType(ArkmeArticlePicker)
    expect(picker.props.composition).toEqual(composition)
    const draftKey = `${arkmeSourceComposerDraftKey(42, group)!}:team:${composition.draftScope}`
    expect(picker.props.draftScope).toBe(`composer:${composerArticleKey('test:42', draftKey)}`)
    expect(picker.props.onCreate).toBeUndefined()
    expect(renderer!.root.findAllByType(ArkmeLongArticleDialog)).toHaveLength(0)
    expect(open).not.toHaveBeenCalled()
  })

  it.each([target, group].flatMap(selectedSource => ['inactive', 'switch'].map(exit => ({ selectedSource, exit, kind: selectedSource.kind }))))('preserves pending articles and text/files in $kind through picker exit via $exit', async ({ selectedSource, exit }) => {
    activeSource = selectedSource
    arkmeUi.selectSource(selectedSource)
    const draftKey = arkmeSourceComposerDraftKey(42, selectedSource)!
    const articleKey = composerArticleKey('test:42', draftKey)!
    composerArticleStore.remove(articleKey)
    arkmeComposerDraftStore.setText(draftKey, '文字先保留')
    arkmeComposerDraftStore.appendAttachments(draftKey, [{ asset: { fileAssetUid: 'original-file', fileName: '原附件.pdf', mimeType: 'application/pdf', size: 10, fileKind: 3 } }])
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'search.scene') return { items: [], hasMore: false }
      if (operation === 'source.forward-messages') return { itemUid: 'sent-article', status: 1 }
      return base(operation, params, signal)
    })
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    act(() => renderer!.root.findByProps({ 'aria-label': '添加内容', 'aria-haspopup': 'menu' }).props.onClick())
    const add = renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '添加内容')!.props.actions.find((action: { id: string }) => action.id === 'article')
    expect(add.label).toBe('即我文档')
    act(() => add.onSelect())
    const picker = renderer!.root.findByType(ArkmeArticlePicker)
    act(() => { picker.props.onSelect({ kind: 'existing', detail: { sourceRef: 'self', itemUid: 'mine', title: '我的长文', textContent: '全文' }, messageActionRef: 'signed' }); picker.props.onClose() })
    expect(renderer!.root.findByProps({ 'data-arkme-pending-article': 'true' })).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.forward-messages')).toBe(false)
    const pendingArticle = composerArticleStore.get(articleKey)
    const pendingDraft = arkmeComposerDraftStore.get(draftKey)
    act(() => add.onSelect())
    expect(renderer!.root.findAllByType(ArkmeArticlePicker)).toHaveLength(1)
    if (exit === 'inactive') {
      await act(async () => { renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />) })
    } else {
      activeSource = other
      await act(async () => { arkmeUi.selectSource(other) })
    }
    expect(renderer!.root.findAllByType(ArkmeArticlePicker)).toHaveLength(0)
    if (exit === 'inactive') {
      await act(async () => { renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active />) })
    } else {
      activeSource = selectedSource
      await act(async () => { arkmeUi.selectSource(selectedSource) })
    }
    expect(renderer!.root.findAllByType(ArkmeArticlePicker)).toHaveLength(0)
    expect(composerArticleStore.get(articleKey)).toBe(pendingArticle)
    expect(arkmeComposerDraftStore.get(draftKey)).toEqual(pendingDraft)
    expect(renderer!.root.findByProps({ 'data-arkme-pending-article': 'true' })).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.forward-messages')).toBe(false)
    await act(async () => { renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === '发送长文')!.props.onClick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.forward-messages', expect.objectContaining({ sourceRef: 'self', targetSourceRef: selectedSource.sourceRef, actionRefs: ['signed'] }))
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('文字先保留')
    expect(arkmeComposerDraftStore.get(draftKey).attachments[0]?.asset?.fileAssetUid).toBe('original-file')
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.send-text' || op === 'source.send-rich' || op === 'files.send')).toBe(false)
    expect(composerArticleStore.get(articleKey)).toBeUndefined()
  })

  it.each(['cold', 'cached-latest', 'cached-around', 'cached-bottom'] as const)('preserves the unified conversation entry intent: %s', async mode => {
    const stored = vi.spyOn(ArkmeConversationMemoryCache.prototype, 'storeTimeline')
    const base = mocks.callArkme.getMockImplementation()!
    const refresh = deferred<void>()
    let fresh = false
    const item = (uid: string): ArkmeTimelineItem => ({ itemUid: uid, sequence: fresh ? 9 : 8, senderName: '同事',
      isMe: false, sendAtMillis: fresh ? 9 : 8, textContent: uid, status: 1 })
    const body = { scrollTop: 200, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }), querySelectorAll: () => [], scrollTo: vi.fn() }
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'empty', retryable: false })
        const selected = params?.sourceRef === other.sourceRef ? other : target
        if (fresh) await refresh.promise
        // Background content updates must respect the position restored on entry.
        body.scrollHeight = fresh ? 2400 : 2000
        const page = unifiedFixture(selected, [item(fresh ? 'refreshed-entry' : 'old-entry')])
        if (fresh && mode === 'cached-around') Object.assign(page.unified, { newerHasMore: true, newerCursor: 'historical-tail' })
        return page
      }
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(body.scrollTop).toBe(body.scrollHeight)
    if (mode === 'cold') return
    body.scrollTop = mode === 'cached-bottom' ? body.scrollHeight - body.clientHeight : 200
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    await act(async () => { arkmeUi.selectSource(other) })
    const cache = stored.mock.contexts[0] as ArkmeConversationMemoryCache
    const cached = cache.getTimeline(target.sourceKey!)!
    cache.storeTimeline(target.sourceKey!, { ...cached, fetchedAtMillis: Date.now() - 20_000 })
    if (mode === 'cached-around') {
      cache.storeTimeline(target.sourceKey!, { ...cached, fetchedAtMillis: Date.now() - 20_000, mode: 'around', newerHasMore: true,
        unified: { ...cached.unified!, newerHasMore: true, newerCursor: 'historical-tail' } })
    }
    fresh = true
    const beforeReturn = mocks.callArkme.mock.calls.length
    await act(async () => { arkmeUi.selectSource(target) })
    expect(body.scrollTop).toBe(mode === 'cached-bottom' ? body.scrollHeight : 200)
    await act(async () => { refresh.resolve() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'refreshed-entry' })).toHaveLength(1)
    expect(body.scrollTop).toBe(mode === 'cached-bottom' ? body.scrollHeight - body.clientHeight : 200)
    const reads = mocks.callArkme.mock.calls.slice(beforeReturn).filter(([op, params]) => op === 'source.timeline' && params?.sourceRef === target.sourceRef)
    expect(reads).toHaveLength(1)
    if (mode === 'cached-bottom') {
      expect(reads[0]?.[1]?.cursor).toBeUndefined()
      expect(reads[0]?.[1]?.limit).toBe(40)
    } else expect(reads[0]?.[1]?.cursor?.unified).toEqual(expect.objectContaining({ mode: 'refresh' }))
    expect(cache.getTimeline(target.sourceKey!)?.mode).toBe(mode === 'cached-around' ? 'around' : 'latest')
  })

  it('renders the network first page when the local reader stalls and reuses it on fresh re-entry', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    const base = memberApi.callArkme
    const networkRead = vi.fn()
    let localSignal: AbortSignal | undefined
    const first = unifiedFixture(target, [{ itemUid: 'network-first-paint', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '可立即阅读的正文', status: 1 }])
    first.unified.newerCursor = 'confirmed-tail'
    const tail = unifiedFixture(target, [{ ...first.items[0]!, itemUid: 'new-tail', sequence: 11, sendAtMillis: 11 }])
    tail.unified.newerCursor = 'next-tail'
    tail.unified.windowTokens = ['tail-window']
    vi.spyOn(memberApi, 'callArkme').mockImplementation(async (operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if (params?.sourceRef !== target.sourceRef) return unifiedFixture(other, []) as never
      const query = (params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined)?.unified
      if (query?.cacheOnly) {
        localSignal = signal
        return await new Promise<never>(() => {})
      }
      networkRead(params)
      if (query?.mode === 'newer') return tail as never
      return first as never
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(networkRead).not.toHaveBeenCalled()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
    expect(localSignal?.aborted).toBe(true)
    expect(networkRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ firstPaint: true }))
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'network-first-paint' })).toHaveLength(1)
    await act(async () => { arkmeUi.selectSource(other) })
    await act(async () => { arkmeUi.selectSource(target) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'network-first-paint' })).toHaveLength(1)
    expect(networkRead).toHaveBeenCalledTimes(1)
    await act(async () => { arkmeUi.selectSource(other) })
    await act(async () => { arkmeUi.selectSource({ ...target, latestSequence: 11 }) })
    expect(networkRead).toHaveBeenCalledTimes(2)
    expect(networkRead).toHaveBeenLastCalledWith(expect.objectContaining({
      background: true, cursor: { unified: { mode: 'newer', cursor: 'confirmed-tail' } },
    }))
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'network-first-paint' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'new-tail' })).toHaveLength(1)
  })

  it.each([false, true])('opens unread group at latest only without a saved reading position (saved=%s)', async saved => {
    const selected = { ...group, unreadCount: 5, latestSequence: 50 }
    activeSource = selected
    arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    if (saved) window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42',
      entries: [[selected.sourceKey, { scrollTop: 730, stickToBottom: false, anchorId: 'message:cached-entry', anchorOffset: 0 }]] }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: 'visible', hasFocus: () => true }))
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    const local = unifiedFixture(selected, [{ itemUid: 'cached-entry', sequence: 10, senderName: '同事', isMe: false,
      sendAtMillis: 10, textContent: '本地历史', status: 1 }])
    Object.assign(local.unified, { newerHasMore: true, newerCursor: 'local-tail' })
    const latest = unifiedFixture(selected, [{ itemUid: 'latest-entry', sequence: 50, senderName: '同事', isMe: false,
      sendAtMillis: 50, textContent: '最新消息', status: 1 }])
    const base = memberApi.callArkme
    const reads: (import('../src/types.js').ArkmeTimelineCursor | undefined)[] = []
    const acknowledgements: number[] = []
    vi.spyOn(memberApi, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'source.timeline') {
        const cursor = params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined
        reads.push(cursor)
        return Promise.resolve(cursor?.unified?.cacheOnly || cursor?.unified?.mode === 'refresh' ? local : latest) as any
      }
      if (operation === 'source.mark-read') {
        acknowledgements.push(Number(params?.readSequence))
        return Promise.resolve({ effectiveReadSequence: params?.readSequence, unreadCount: 0, latestSequence: 50 }) as any
      }
      return base(operation, params, signal)
    })
    let top = 200
    const body = { get scrollTop() { return top }, set scrollTop(value: number) { top = Math.max(0, Math.min(1400, value)) },
      scrollHeight: 2000, clientHeight: 600, scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: (selector: string) => selector === '[data-arkme-read-sequence]' ? visibleReadRows(2000 - top) : [{ dataset: { arkmeConversationRow: 'message:cached-entry' },
        getBoundingClientRect: () => ({ top: 730 - top, bottom: 810 - top }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(reads.filter(cursor => !cursor?.unified?.cacheOnly)).toEqual(saved
      ? [expect.objectContaining({ unified: expect.objectContaining({ mode: 'refresh' }) })] : [undefined])
    expect(body.scrollTop).toBe(saved ? 730 : 1400)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': saved ? 'cached-entry' : 'latest-entry' })).toHaveLength(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(acknowledgements).toEqual(saved ? [] : [50])
  })

  it.each([target, group].flatMap(selected => ['origin', 'durable'].map(storage => ({ selected, storage }))))(
    'restores $selected.kind history ahead of new unread with $storage geometry', async ({ selected, storage }) => {
    const unread = { ...selected, readSequence: 5, latestSequence: 50, unreadCount: 5 }
    activeSource = unread
    arkmeChatDirectory.publish([unread]); arkmeUi.selectSource(unread)
    const saved = { scrollTop: 730, stickToBottom: false, anchorId: 'message:cached-entry', anchorOffset: 0,
      messageAnchor: { itemUid: 'cached-entry', recordOwnerUserId: 7 } }
    if (storage === 'origin') window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42', entries: [[selected.sourceKey, saved]] }))
    const local = unifiedFixture(unread, [{ itemUid: 'cached-entry', sequence: 10, senderName: '同事', isMe: false,
      recordOwnerUserId: 7, sendAtMillis: 10, textContent: '保存的阅读位置', status: 1 }])
    Object.assign(local.unified, { newerHasMore: true, newerCursor: 'local-tail' })
    const base = memberApi.callArkme
    const reads: any[] = []
    vi.spyOn(memberApi, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'conversation.viewport.read' && storage === 'durable') return Promise.resolve([[selected.sourceKey, saved]]) as never
      if (operation === 'source.timeline') {
        reads.push(params)
        return Promise.resolve(local) as never
      }
      return base(operation, params, signal)
    })
    let top = 0
    const body = { get scrollTop() { return top }, set scrollTop(value: number) { top = Math.max(0, Math.min(1400, value)) },
      scrollHeight: 2000, clientHeight: 600, scrollTo: vi.fn(), getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:cached-entry' },
        getBoundingClientRect: () => ({ top: 730 - top, bottom: 810 - top }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(reads.some(params => params.cursor?.firstUnread)).toBe(false)
    expect(reads[0]?.cursor?.unified).toEqual({ mode: 'initial', cacheOnly: true, anchorId: saved.anchorId })
    expect(body.scrollTop).toBe(730)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'cached-entry' })).toHaveLength(1)
    expect(reads.filter(params => !params.cursor?.unified?.cacheOnly)).toHaveLength(1)
    await act(async () => { arkmeUi.selectSource(other) })
    const updated = { ...unread, unreadCount: 6, latestSequence: 51 }
    arkmeChatDirectory.upsert(updated)
    reads.length = 0
    await act(async () => { arkmeUi.selectSource(updated) })
    expect(reads.some(params => params.cursor?.firstUnread)).toBe(false)
    expect(body.scrollTop).toBe(730)
  })

  it.each([target, group])('shows the local chat tail if a saved anchor is no longer cached', async source => {
    activeSource = source
    arkmeChatDirectory.publish([source])
    arkmeUi.selectSource(source)
    window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42',
      entries: [[source.sourceKey, { scrollTop: 730, stickToBottom: false, anchorId: 'message:expired', anchorOffset: 0 }]] }))
    const base = memberApi.callArkme
    const local = unifiedFixture(source, [{ itemUid: 'offline-entry', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '离线历史', status: 1 }])
    const anchors: (string | undefined)[] = []
    let online = false
    vi.stubGlobal('navigator', { get onLine() { return online } })
    let recoveredReads = 0
    let offlineCloudReads = 0
    vi.spyOn(memberApi, 'callArkme').mockImplementation(async (operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      const query = (params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined)?.unified
      if (!query?.cacheOnly) {
        if (!online) {
          offlineCloudReads++
          throw new ArkmeClientError({ code: 'arkme-network-error', message: '离线', retryable: true, recovery: { owner: 'host' } } as never)
        }
        recoveredReads++
        return local as never
      }
      anchors.push(query.anchorId)
      if (query.anchorId) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: '没有该位置的缓存', retryable: false })
      return local as never
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(anchors.slice(0, 2)).toEqual(['message:expired', undefined])
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'offline-entry' })).toHaveLength(1)
    // A checkpoint scheduled after first paint must stay local while the interface is offline.
    await act(async () => {
      for (const [event, listener] of vi.mocked(window.addEventListener).mock.calls) {
        if (event === 'online' && typeof listener === 'function') listener.call(window, new Event('online'))
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(offlineCloudReads).toBe(0)
    online = true
    await act(async () => {
      for (const [event, listener] of vi.mocked(window.addEventListener).mock.calls) {
        if (event === 'online' && typeof listener === 'function') listener.call(window, new Event('online'))
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(recoveredReads).toBe(1)
  })

  it.each([target, group])('restores slow durable $kind history when online status outlives the upstream connection', async selected => {
    activeSource = selected
    arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    vi.stubGlobal('navigator', { onLine: true })
    const local = unifiedFixture(selected, [{ itemUid: 'last-durable', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '已落盘的消息', status: 1 }])
    const base = memberApi.callArkme
    let diskReads = 0
    const cloud = vi.fn()
    vi.spyOn(memberApi, 'callArkme').mockImplementation(async (operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      const query = (params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined)?.unified
      if (query?.cacheOnly) {
        if (++diskReads === 1) return await new Promise<never>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }))
        return local as never
      }
      cloud()
      throw new ArkmeClientError({ code: selected === group ? 'arkme-http-error' : 'arkme-network-error', message: '网络不可达', retryable: true, recovery: { owner: 'host' } } as never)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect(cloud).toHaveBeenCalled()
    expect(diskReads).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'last-durable' })).toHaveLength(1)
  })

  it('removes the restored personal row when the Host rejects its stale privacy snapshot', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const row = { itemUid:'became-locked', senderName:'我', isMe:true, sendAtMillis:12, title:'', textContent:'原正文', status:1 }
    mocks.localTimeline.mockResolvedValue({source:sendToSelf, items:[row], hasMore:false})
    const pending = deferred<ArkmeTimelinePage>()
    const base = mocks.callArkme.getMockImplementation()!
    const task = {sourceRef:sendToSelf.sourceRef, taskRef:'locked-send', recordUid:'locked-draft', relationUid:'relation',
      content:{textContent:'不应保留的任务'}, fileRefs:[], files:[], state:'uncertain', createdAtMillis:10}
    mocks.callArkme.mockImplementation((op,...args) => op === 'source.timeline' ? pending.promise
      : op === 'files.send.tasks' ? Promise.resolve([task]) : base(op,...args))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({'data-arkme-message-item-uid':row.itemUid})).toHaveLength(1)
    expect(renderer!.root.findAllByProps({'data-arkme-message-item-uid':task.recordUid})).toHaveLength(1)
    await act(async () => { pending.reject(new ArkmeClientError({code:'self-feed-read-stale',message:'权限已变化',retryable:true})) })
    expect(renderer!.root.findAllByProps({'data-arkme-message-item-uid':row.itemUid})).toHaveLength(0)
    expect(renderer!.root.findAllByProps({'data-arkme-message-item-uid':task.recordUid})).toHaveLength(0)
  })

  it('pages through already synchronized personal notes offline and keeps the newer page visible', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    vi.stubGlobal('navigator', { onLine: false })
    const row = { itemUid: 'self-head', senderName: '我', isMe: true, sendAtMillis: 10, title: '', textContent: '缓存的新记录', status: 1 }
    const boundary = { itemUid: row.itemUid, sendAtMillis: row.sendAtMillis, unified: { mode: 'older', cacheOnly: true, cursor: '[10,"self-head"]' } }
    mocks.localTimeline.mockImplementation(async params => params.cursor.unified.mode === 'initial'
      ? { source: sendToSelf, items: [row], hasMore: true, nextCursor: boundary }
      : { source: sendToSelf, items: [{ ...row, itemUid: 'self-old', sendAtMillis: 9 }], hasMore: false })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const more = renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息')
    await act(async () => { more.props.onClick() })
    for (const id of ['self-head', 'self-old']) expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': id })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.timeline')).toBe(false)
  })

  it('opens self history offline from pending local records and refreshes on reconnect', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    vi.stubGlobal('navigator', { onLine: false })
    const local = { itemUid: 'self-pending', senderName: '我', isMe: true, sendAtMillis: 10,
      textContent: '离线待发送', status: 1, localState: 'pending', awaitingTimelineProjection: true }
    mocks.localTimeline.mockResolvedValue({ source: sendToSelf, items: [local], hasMore: false })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.timeline'
      ? Promise.resolve({ source: sendToSelf, items: [{ ...local, itemUid: 'self-online', localState: 'synced' }], hasMore: false })
      : base(operation, ...args))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'self-pending' })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.timeline')).toBe(false)
    vi.stubGlobal('navigator', { onLine: true })
    await act(async () => {
      for (const [event, listener] of vi.mocked(window.addEventListener).mock.calls) {
        if (event === 'online' && typeof listener === 'function') listener.call(window, new Event('online'))
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'self-online' })).toHaveLength(1)
  })

  it('shows cached messages while durable reading geometry is stalled', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const base = memberApi.callArkme
    const local = unifiedFixture(target, [{ itemUid: 'offline-without-geometry', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '离线历史', status: 1 }])
    const geometry = deferred<unknown>()
    const network = vi.fn()
    vi.spyOn(memberApi, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'conversation.viewport.read') return geometry.promise as never
      if (operation === 'source.timeline') {
        const query = (params?.cursor as import('../src/types.js').ArkmeTimelineCursor | undefined)?.unified
        if (query?.cacheOnly) return Promise.resolve(local) as never
        network()
      }
      return base(operation, params, signal)
    })
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'offline-without-geometry' })).toHaveLength(1)
      expect(network).not.toHaveBeenCalled()
    } finally {
      await act(async () => geometry.resolve([]))
    }
  })

  it('removes displayed group history after an explicit membership denial marked retryable', async () => {
    activeSource = group
    arkmeChatDirectory.publish([group]); arkmeUi.selectSource(group)
    const item = { itemUid: 'revoked-history', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '成员可读正文', status: 1 }
    mocks.localTimeline.mockResolvedValue(unifiedFixture(group, [item]))
    const remote = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline'
      ? remote.promise : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'revoked-history' })).toHaveLength(1)
    await act(async () => remote.reject(new ArkmeClientError({code: 'arkme-code-2001', message: '会话成员资格已失效',
      retryable: true, recovery: { owner: 'host', attempts: 1, exhausted: true }})))
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'revoked-history' })).toHaveLength(0)
    expect(mocks.localTimeline).toHaveBeenCalledTimes(1)
  })

  it.each([target, group])('keeps cached $kind messages visible when the network checkpoint completes', async selected => {
    activeSource = selected
    arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const local = unifiedFixture(selected, [{ itemUid: 'steady-local-body', sequence: 10, senderName: '同事',
      isMe: false, sendAtMillis: 10, textContent: '已经显示的缓存正文', status: 1 }])
    mocks.localTimeline.mockResolvedValue(local)
    const remote = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline'
      ? remote.promise : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const records = () => renderer!.root.find(node => node.type === 'ul' && node.props['data-arkme-message-selection-scope'])
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'steady-local-body' })).toHaveLength(1)
    expect(records().props.className).not.toContain('records-reveal')
    await act(async () => { remote.resolve(local) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'steady-local-body' })).toHaveLength(1)
    expect(records().props.className).not.toContain('records-reveal')
  })

  it('retains persisted reading geometry until the cold local page has loaded', async () => {
    const saved = { scrollTop: 730, stickToBottom: false, anchorId: 'message:persisted', anchorOffset: -10 }
    window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42', entries: [[target.sourceKey, saved]] }))
    const stored = vi.spyOn(ArkmeConversationMemoryCache.prototype, 'storeViewport')
    const api = await import('../src/client/api.js')
    const base = api.callArkme
    const localRead = deferred<unknown>()
    const remote = deferred<unknown>()
    let loaded = false
    let top = 0
    const body = {
      get scrollTop() { return top },
      set scrollTop(value: number) { top = Math.max(0, Math.min(loaded ? 1400 : 0, value)) },
      get scrollHeight() { return loaded ? 2000 : 600 }, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => loaded ? [{ dataset: { arkmeConversationRow: 'message:persisted' },
        getBoundingClientRect: () => ({ top: 720 - top, bottom: 800 - top }) }] : [], scrollTo: vi.fn(),
    }
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'source.timeline') return ((params as any)?.cursor?.unified?.cacheOnly ? localRead.promise : remote.promise) as any
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    expect(stored.mock.calls.filter(([key]) => key === target.sourceKey)).toHaveLength(0)
    loaded = true
    const local = unifiedFixture(target, [{ itemUid: 'persisted', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 8, textContent: '本地内容', status: 1 }])
    await act(async () => { localRead.resolve(local) })
    expect(body.scrollTop).toBe(730)
    expect(stored).toHaveBeenLastCalledWith(target.sourceKey, saved)
    await act(async () => { remote.resolve(local) })
    expect(body.scrollTop).toBe(730)
  })

  it.each([false, true])('preserves the composer while the first phone check completes without cache (edited=%s)', async edited => {
    const { socialAccessStore } = await import('../src/client/social-access-store.js')
    socialAccessStore.activate(undefined)
    const pending = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation: string, ...args: unknown[]) => operation === 'user.profile' || operation === 'user.profile.refresh' ? pending.promise : base(operation, ...args))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const key = arkmeSourceComposerDraftKey(42, target)!
    act(() => arkmeComposerDraftStore.setText(key, '准备发送的草稿'))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(arkmeComposerDraftStore.get(key).text).toBe('准备发送的草稿')
    if (edited) act(() => arkmeComposerDraftStore.setText(key, '检查过程中修改的内容'))
    await act(async () => { pending.resolve({ profile: { userId: 42, contact: { phoneMasked: edited ? '138****0000' : undefined } } }) })
    expect(mocks.callArkme.mock.calls.some(([operation]) => ['source.send-text', 'source.send-rich', 'files.send'].includes(operation))).toBe(false)
    expect(arkmeComposerDraftStore.get(key).text).toBe(edited ? '检查过程中修改的内容' : '准备发送的草稿')
    socialAccessStore.activate(undefined)
  })

  it('sends from the confirmed phone cache while a background profile request is still pending', async () => {
    const { socialAccessStore } = await import('../src/client/social-access-store.js')
    socialAccessStore.activate(undefined)
    socialAccessStore.confirm('test:42', true)
    const pending = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation: string, ...args: unknown[]) => operation === 'user.profile.refresh' ? pending.promise : base(operation, ...args))
    const refreshing = socialAccessStore.refresh()
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const key = arkmeSourceComposerDraftKey(42, target)!
    act(() => arkmeComposerDraftStore.setText(key, '无需等待资料的消息'))
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.some(([operation]) => ['source.send-text', 'source.send-rich', 'files.send'].includes(operation))).toBe(true)
    expect(arkmeComposerDraftStore.get(key).text).toBe('')
    socialAccessStore.activate(undefined)
    await refreshing
  })

  it('positions the persisted unified page at the bottom before the remote refresh completes', async () => {
    const api = await import('../src/client/api.js')
    const base = api.callArkme
    const remote = deferred<unknown>()
    const body = { scrollTop: 200, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }), querySelectorAll: () => [], scrollTo: vi.fn() }
    const local = unifiedFixture(target, [{ itemUid: 'persisted', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 8, textContent: '本地内容', status: 1 }])
    vi.spyOn(api, 'callArkme').mockImplementation((operation, params, signal) => {
      if (operation === 'source.timeline') return (params as any)?.cursor?.unified?.cacheOnly ? Promise.resolve(local) : remote.promise as any
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'persisted' })).toHaveLength(1)
    expect(body.scrollTop).toBe(2000)
    // A user choosing an older position while the remote read is pending remains
    // authoritative once the first cached page has already been shown.
    body.scrollTop = 300
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    await act(async () => { remote.resolve(unifiedFixture(target, [...local.items, { ...local.items[0]!, itemUid: 'remote', sequence: 9, sendAtMillis: 9 }])) })
    expect(body.scrollTop).toBe(300)
  })

  it('never saves another conversation anchor during repeated timeline switches', async () => {
    const stored = vi.spyOn(ArkmeConversationMemoryCache.prototype, 'storeViewport')
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.timeline') {
        const selected = params?.sourceRef === other.sourceRef ? other : target
        return { source: selected, hasMore: false, items: [{
          itemUid: selected.sourceKey!, senderName: '同事', isMe: false,
          sendAtMillis: 1, textContent: '阅读位置', status: 1,
        }] }
      }
      return baseCall(operation, params, signal)
    })
    const body = {
      scrollTop: 200, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => {
        // toJSON reads committed host instances, including during layout cleanup.
        // TestInstance.root traverses React fibers, which are mid-commit here.
        const rows: Array<{ dataset: { arkmeConversationRow: string }; getBoundingClientRect(): { top: number; bottom: number } }> = []
        const visit = (node: ReturnType<ReactTestRenderer['toJSON']>) => {
          if (node === null) return
          if (Array.isArray(node)) { node.forEach(visit); return }
          if (node.props['data-arkme-conversation-row'] !== undefined) rows.push({
            dataset: { arkmeConversationRow: node.props['data-arkme-conversation-row'] },
            getBoundingClientRect: () => ({ top: 30, bottom: 90 }),
          })
          node.children?.forEach(child => { if (typeof child !== 'string') visit(child) })
        }
        visit(renderer?.toJSON() ?? null)
        return rows
      },
      scrollTo: vi.fn(),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    for (const selected of [other, target, other, target]) {
      body.scrollTop = 200
      act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
      await act(async () => { arkmeUi.selectSource(selected) })
    }
    const anchoredWrites = stored.mock.calls.filter(([, viewport]) => viewport.anchorId !== undefined)
    expect(anchoredWrites.length).toBeGreaterThan(0)
    for (const [key, viewport] of anchoredWrites) expect(viewport.anchorId).toBe(`message:${key}`)
  })

  it('clears the previous account viewport even when the next account selects the same source key', async () => {
    const body = {
      scrollTop: 0, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => [], scrollTo: vi.fn(),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    body.scrollTop = 300
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 43 })
      arkmeUi.selectSource(target)
    })
    expect(body.scrollTop).toBe(2000)
  })

  it('preserves history when an in-flight background timeline finishes while hidden', async () => {
    timeline = [{ itemUid: 'history', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 8, textContent: '历史消息', status: 1 }]
    const refreshed = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    let timelineReads = 0
    let backgroundSignal: AbortSignal | undefined
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && ++timelineReads > 1) {
        backgroundSignal = signal
        return refreshed.promise
      }
      return baseCall(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: body.clientHeight }),
      querySelectorAll: () => [], scrollTo: vi.fn() }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    body.scrollTop = 300
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    await act(async () => { arkmeUi.selectSource({ ...target, latestSequence: 9 }) })
    expect(timelineReads).toBeGreaterThan(1)
    body.clientHeight = 0; body.scrollHeight = 0; body.scrollTop = 0
    await act(async () => { renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />) })
    expect(backgroundSignal?.aborted).toBe(true)
    await act(async () => { refreshed.resolve({ source: target, items: [...timeline,
      { ...timeline[0]!, itemUid: 'new', sequence: 9, sendAtMillis: 9 }], hasMore: false }) })
    body.clientHeight = 600; body.scrollHeight = 2100
    await act(async () => { renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(body.scrollTop).toBe(300)
  })

  it('suppresses an owner read only when retained delta items continuously cover a cached timeline gap', () => {
    const cached = {
      items: [{
        itemUid: 'message-8', sequence: 8, senderName: '联系人', isMe: false,
        sendAtMillis: 8, title: '', textContent: '第八条', status: 1,
      }],
      aiPolishNotices: [], hasMore: false, fetchedAtMillis: 1, latestSequence: 8,
    }
    const message = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `message-${String(sequence)}`, sequence, senderName: '联系人', isMe: false,
      sendAtMillis: sequence, title: '', textContent: `第 ${String(sequence)} 条`, status: 1,
    })

    expect(arkmeRealtimeDeltaCoversTimelineGap(undefined, [message(9)], 9)).toBe(false)
    expect(arkmeRealtimeDeltaCoversTimelineGap(cached, [], 8)).toBe(false)
    expect(arkmeRealtimeDeltaCoversTimelineGap(cached, [message(10)], 10)).toBe(false)
    expect(arkmeRealtimeDeltaCoversTimelineGap(cached, [message(9), message(10)], 10)).toBe(true)
    expect(arkmeRealtimeDeltaCoversTimelineGap({ ...cached, latestSequence: 8, items: [message(9)] }, [message(10)], 10)).toBe(true)
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
    resetFileSendPolicy(undefined)
    privateChatActions.activateAccount(undefined)
    privateChatActions.reset()
    arkmeConversationMembers.activateAccount(undefined)
    arkmeComposerDraftStore.clearAccount(42)
    arkmeChatDirectory.clear()
    arkmeChatTimelineDelta.publish([])
    arkmeMessageReadReceipts.activateAccount(undefined)
    arkmeInterwovenInvalidation.activateAccount(undefined)
    arkmeMessagePreparing.activateAccount(undefined)
    resetSelfTopicDirectories()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([target, sendToSelf])('keeps only the shared menu owner while the conversation surface is suspended ($kind)', async previousSource => {
    arkmeUi.selectSource(previousSource)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-surface-suspended': 'true' })).toHaveLength(1)
    const menus = renderer!.root.findAllByType(ArkmeSourceBreadcrumb)
    expect(menus).toHaveLength(1)
    expect(menus[0]!.props.trigger).toBe('none')
    for (const directory of renderer!.root.findAllByType(ArkmeTopicDirectoryPopover)) {
      expect(directory.props.selectedSource).toBeUndefined()
    }
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(0)
  })

  it.each([target, group])('renders forward cards before same-time comments on load and live updates ($kind)', async source => {
    activeSource = source
    arkmeUi.selectSource(source)
    const card: ArkmeTimelineItem = {
      itemUid: 'forward_record_example', sequence: 7, sendAtMillis: 40,
      senderName: '我', isMe: true, textContent: '转发卡片', status: 1,
    }
    const comment = { ...card, itemUid: 'forward_comment_record_example', sequence: 8, textContent: '附言' }
    timeline = [comment, card]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
    })
    const messageIds = () => renderer!.root.findAll(node => typeof node.type === 'string'
      && node.props['data-arkme-message-item-uid'] !== undefined)
      .map(node => node.props['data-arkme-message-item-uid'])
    expect(messageIds()).toEqual([card.itemUid, comment.itemUid])
    const nextCard = { ...card, itemUid: 'forward_record_next', sequence: 9, sendAtMillis: 41 }
    const nextComment = { ...comment, itemUid: 'forward_comment_record_next', sequence: 10, sendAtMillis: 41 }
    await act(async () => {
      arkmeChatTimelineDelta.publish([{ source: { ...source, latestSequence: 10 }, items: [nextComment, nextCard] }])
    })
    expect(messageIds()).toEqual([card.itemUid, comment.itemUid, nextCard.itemUid, nextComment.itemUid])
  })

  it.each([target, group])('keeps same-time forwarding order across older paging and conversation re-entry ($kind)', async source => {
    const card: ArkmeTimelineItem = { itemUid: 'forward_record_page', sendAtMillis: 40, sequence: 7,
      senderName: '我', isMe: true, textContent: '转发卡片', status: 1 }
    const comment = { ...card, itemUid: 'forward_comment_record_page', sequence: 8, textContent: '附言' }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && params?.sourceRef === source.sourceRef) {
        return { source, items: params.cursor === undefined ? [comment] : [card],
          hasMore: params.cursor === undefined, ...(params.cursor === undefined ? { nextCursor: { beforeSequence: 8 } } : {}) }
      }
      return baseCall(operation, params, signal)
    })
    arkmeChatDirectory.publish([source, other])
    arkmeUi.selectSource(source)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => {
      renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息').props.onClick()
    })
    const messageIds = () => renderer!.root.findAll(node => typeof node.type === 'string'
      && node.props['data-arkme-message-item-uid'] !== undefined).map(node => node.props['data-arkme-message-item-uid'])
    expect(messageIds()).toEqual([card.itemUid, comment.itemUid])
    await act(async () => { arkmeUi.selectSource(other) })
    await act(async () => { arkmeUi.selectSource(source) })
    expect(messageIds()).toEqual([card.itemUid, comment.itemUid])
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', {
      sourceRef: source.sourceRef, limit: 40, cursor: { beforeSequence: 8 }, deferBotProfiles: true,
    }, expect.any(AbortSignal))
  })

  it.each([false, true])('creates and sends into the new topic without losing the previous draft (child=%s)', async child => {
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const uncategorized: ArkmeSourceItem = { ...sendToSelf, sourceRef: 'default', kind: 'default_category', displayName: '未分类' }
    const parent: ArkmeSourceItem = { sourceRef: 'parent', kind: 'topic', topicHierarchyKey: 'parent-key', displayName: '父主题', activeAtMillis: 0, unreadCount: 0 }
    const created: ArkmeSourceItem = { ...parent, sourceRef: 'created', topicHierarchyKey: 'created-key', displayName: '新主题',
      ...(child ? { parentSourceRef: parent.sourceRef, parentTopicHierarchyKey: parent.topicHierarchyKey } : {}) }
    let accepted = false
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return {
        items: [sendToSelf, uncategorized, parent, ...(accepted ? [created] : [])], hasMore: false,
      }
      if (operation === 'topic.create') { accepted = true; return { source: created } }
      if (operation === 'topic.hierarchy.move') {
        created.siblingOrder = 1024
        if (!child) parent.siblingOrder = 2048
        return { sourceRef: created.sourceRef, siblingOrder: 1024 }
      }
      if (operation === 'source.timeline') return {
        source: params?.sourceRef === created.sourceRef ? created : parent, items: [], hasMore: false,
      }
      if (operation === 'source.send-text') return {
        sourceRef: params?.sourceRef, itemUid: params?.recordUid, status: 1, localState: 'synced',
      }
      return await previous(operation, params, signal)
    })
    arkmeUi.selectSource(parent)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('原主题未发送草稿') })
    await act(async () => {
      const breadcrumb = renderer!.root.findByType(ArkmeSourceBreadcrumb)
      if (child) breadcrumb.props.onCreateChildTopic(parent, 1)
      else breadcrumb.props.onCreateTopic()
    })
    await act(async () => { renderer!.root.findByType(ArkmeTopicCreateDialog).props.onConfirm('新主题') })
    expect(arkmeUi.getSnapshot().selectedSource?.topicHierarchyKey).toBe(created.topicHierarchyKey)
    expect(mocks.callArkme).toHaveBeenCalledWith('topic.hierarchy.move', {
      sourceRef: created.sourceRef,
      ...(child ? { currentParentSourceRef: parent.sourceRef, nextParentSourceRef: parent.sourceRef }
        : { insertBeforeSourceRef: parent.sourceRef }),
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('新主题第一条消息') })
    const send = renderer!.root.findByProps({ 'aria-label': '发送消息' })
    expect(send.props.disabled).toBe(false)
    await act(async () => { send.props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')).toEqual([
      ['source.send-text', expect.objectContaining({ sourceRef: created.sourceRef, textContent: '新主题第一条消息' })],
    ])
    expect(arkmeChatDirectory.getSnapshot().sources.some(source => source.kind === 'topic')).toBe(false)
    await act(async () => { arkmeUi.selectSource(parent) })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('原主题未发送草稿')
  })

  // This exercises 21 full refreshes of up to 400 real rows; elapsed wall time
  // is diagnostic, not an SLA. Keep the workload and continuity assertions intact.
  it.each([40, 400])('keeps %i loaded records mounted through repeated and burst record invalidations', async rowCount => {
    // Count the explicit invalidation workload independently of wall-clock background timers.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const uncategorized = { ...sendToSelf, sourceRef: 'default', kind: 'default_category' as const }
      const topic = { ...sendToSelf, sourceRef: 'private-topic', kind: 'topic' as const, recordCount: 7 }
      const page = { items: [sendToSelf, uncategorized, topic], hasMore: false }
      let pending = deferred<unknown>()
      const original = mocks.callArkme.getMockImplementation()!
      let refreshing = false
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'sources.list' && params?.directory === 'send_to_self') {
          return refreshing ? pending.promise : page
        }
        if (refreshing && operation === 'source.timeline') {
          const before = (params?.cursor as { sendAtMillis?: number } | undefined)?.sendAtMillis ?? Infinity
          const remaining = timeline.filter(item => item.sendAtMillis < before).reverse()
          const items = remaining.slice(0, 100)
          const hasMore = remaining.length > items.length
          return { source: sendToSelf, items, hasMore,
            ...(hasMore ? { nextCursor: { sendAtMillis: items.at(-1)!.sendAtMillis, itemUid: items.at(-1)!.itemUid } } : {}) }
        }
        return original(operation, params, signal)
      })
      // Hydrate an already loaded history window; subsequent reads obey the 100-row refresh page limit.
      activeSource = sendToSelf
      timeline = Array.from({ length: rowCount }, (_, index) => ({ itemUid: `existing-record-${index}`,
        senderName: '我', isMe: true, sendAtMillis: index + 1, textContent: '已有消息', status: 1 }))
      arkmeUi.focusSendToSelf()
      let commits = 0, renderMillis = 0
      await act(async () => { renderer = create(<Profiler id="record-refresh" onRender={(_id, _phase, duration) => {
        commits++; renderMillis += duration
      }}><ArkmeSurface productChrome={false} productNavigation={false} /></Profiler>) })
      const composer = renderer!.root.findByType(ArkmeRichComposerInput)
      const body = renderer!.root.findByProps({ className: 'arkme-conversation-body' })
      await act(async () => { composer.props.onTextChange('未发送草稿') })
      refreshing = true
      mocks.callArkme.mockClear()
      commits = 0; renderMillis = 0
      let interruptions = 0
      // Twenty separated notifications, then twenty arriving in one render turn.
      for (const burstSize of [...Array<number>(20).fill(1), 20]) {
        pending = deferred<unknown>()
        let refresh!: Promise<void>
        await act(async () => {
          for (let event = 0; event < burstSize; event++) {
            invalidateSelfTopicDirectories(true)
            arkmeUi.recordChanged()
          }
          refresh = selfTopicDirectory(42, 'test').ensure(true)
        })
        expect(selfTopicDirectory(42, 'test').getSnapshot().sources).toEqual([])
        expect(renderer!.root.findByType(ArkmeSourceBreadcrumb).props.sources).toEqual([])
        if (renderer!.root.findAllByType(ArkmeRichComposerInput)[0] !== composer) interruptions++
        await act(async () => { pending.resolve(page); await refresh })
      }
      const reads = Object.fromEntries(['source.timeline', 'sources.list', 'provider.capabilities'].map(operation =>
        [operation, mocks.callArkme.mock.calls.filter(([called]) => called === operation).length]))
      process.stdout.write(`record-refresh-profile ${JSON.stringify({ rowCount, events: 40, batches: 21,
        interruptions, reads, commits, renderMillis: Math.round(renderMillis) })}\n`)
      expect(interruptions).toBe(0)
      expect(reads['source.timeline']).toBe(21 * Math.ceil(rowCount / 100))
      expect(reads['sources.list']).toBe(21)
      expect(reads['provider.capabilities']).toBe(0)
      expect(renderer!.root.findByType(ArkmeRichComposerInput)).toBe(composer)
      expect(renderer!.root.findByProps({ className: 'arkme-conversation-body' })).toBe(body)
      expect(composer.props.value).toBe('未发送草稿')
      expect(renderer!.root.findAll(node => node.props['data-arkme-message-content-line'] !== undefined)).toHaveLength(rowCount)
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'sources.list' && params?.directory === 'send_to_self') {
          throw Object.assign(new Error('请重新登录'), { body: { code: 'login-required' } })
        }
        return original(operation, params, signal)
      })
      await act(async () => {
        invalidateSelfTopicDirectories(true)
        await selfTopicDirectory(42, 'test').ensure(true)
      })
      expect(renderer!.root.findAllByType(ArkmeRichComposerInput)).toHaveLength(0)
      expect(renderedText(renderer!.toJSON())).toContain('请重新登录')
    } finally {
      await act(async () => { renderer?.unmount() }); renderer = undefined
      resetSelfTopicDirectories()
      vi.useRealTimers()
    }
  }, 90_000)

  it('shows a partial child-creation warning with the directory closed and retains it after an older read finishes', async () => {
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const uncategorized = { ...sendToSelf, sourceRef: 'default', kind: 'default_category' as const, displayName: '未分类' }
    const parent = { ...sendToSelf, sourceRef: 'parent', kind: 'topic' as const, topicHierarchyKey: 'parent-key', displayName: '父主题' }
    const orphan = { ...parent, sourceRef: 'orphan', topicHierarchyKey: 'orphan-key', displayName: '未绑定主题' }
    const warning = '主题已创建，但父子关系添加及自动清理均未完成，请在根主题列表中检查后重试'
    const previous = mocks.callArkme.getMockImplementation()!
    let finishRead: ((value: unknown) => void) | undefined
    let delayed = false
    let created = false
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') {
        if (delayed) return await new Promise(resolve => { finishRead = resolve })
        return { items: [sendToSelf, uncategorized, parent, ...(created ? [orphan] : [])], hasMore: false }
      }
      if (operation === 'topic.create') { created = true; return { source: orphan, warning } }
      if (operation === 'source.timeline') return { source: sendToSelf, items: [], hasMore: false }
      if (operation === 'source.send-text') return {
        sourceRef: params?.sourceRef, itemUid: params?.recordUid, status: 1, localState: 'synced',
      }
      return await previous(operation, params, signal)
    })
    arkmeUi.focusSendToSelf()
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    delayed = true
    await act(async () => { renderer!.root.findByType(ArkmeSourceBreadcrumb).props.onRetry() })
    expect(finishRead).toBeDefined()
    await act(async () => { renderer!.root.findByType(ArkmeSourceBreadcrumb).props.onCreateChildTopic(parent, 1) })
    await act(async () => { renderer!.root.findByType(ArkmeTopicCreateDialog).props.onConfirm('未绑定主题') })
    expect(renderer!.root.findAllByType(ArkmeTopicCreateDialog)).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain(warning)
    expect(arkmeUi.getSnapshot().selectedSource).toBeUndefined()
    delayed = false
    await act(async () => { finishRead!({ items: [sendToSelf, uncategorized, parent], hasMore: false }) })
    expect(JSON.stringify(renderer!.toJSON())).toContain(warning)
    const breadcrumb = renderer!.root.findByType(ArkmeSourceBreadcrumb)
    expect(breadcrumb.props.error).toBeUndefined()
    expect(breadcrumb.props.loading).toBe(false)
    expect(breadcrumb.props.sources).toContainEqual(orphan)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'topic.create')).toHaveLength(1)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('部分创建后继续发送') })
    const send = renderer!.root.findByProps({ 'aria-label': '发送消息' })
    expect(send.props.disabled).toBe(false)
    await act(async () => { send.props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')).toEqual([
      ['source.send-text', expect.objectContaining({ sourceRef: sendToSelf.sourceRef, textContent: '部分创建后继续发送' })],
    ])
  })

  it.each([2, 25])('settles the uncached send-to-self entry while the topic directory has %s pages', async pageCount => {
    vi.useFakeTimers()
    try {
      const uncategorized = { ...sendToSelf, sourceRef: 'source-uncategorized', kind: 'default_category' as const, displayName: '未分类' }
      arkmeUi.focusSendToSelf()
      const previous = mocks.callArkme.getMockImplementation()!
      let directoryReads = 0
      let timelineReads = 0
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'sources.list' && params?.directory === 'send_to_self') {
          directoryReads += 1
          await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')) }
            const timer = setTimeout(() => {
              signal?.removeEventListener('abort', abort)
              resolve()
            }, params.cursor === undefined ? 50 : 200)
            if (signal?.aborted) abort()
            else signal?.addEventListener('abort', abort, { once: true })
          })
          const pageIndex = params.cursor === undefined ? 0 : Number(params.cursor)
          const topics: ArkmeSourceItem[] = Array.from({ length: 100 }, (_, index) => ({
            sourceRef: `topic-${String(pageIndex * 100 + index)}`,
            topicHierarchyKey: `topic-key-${String(pageIndex * 100 + index)}`,
            kind: 'topic', displayName: `主题 ${String(pageIndex * 100 + index)}`, activeAtMillis: 0, unreadCount: 0,
          }))
          return {
            items: [...(pageIndex === 0 ? [sendToSelf, uncategorized] : []), ...topics],
            hasMore: pageIndex + 1 < pageCount,
            ...(pageIndex + 1 < pageCount ? { nextCursor: String(pageIndex + 1) } : {}),
          }
        }
        if (operation === 'source.timeline') {
          timelineReads += 1
          return { source: sendToSelf, items: [], hasMore: false }
        }
        return await previous(operation, params, signal)
      })
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      for (let tick = 0; tick < 100; tick += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      }
      expect(directoryReads).toBeLessThanOrEqual(pageCount + 2)
      expect(timelineReads).toBe(1)
      expect(JSON.stringify(renderer!.toJSON())).not.toContain('正在加载发给自己的内容')
      const breadcrumb = renderer!.root.findByType(ArkmeSourceBreadcrumb)
      expect(breadcrumb.props.loading).toBe(false)
      expect(breadcrumb.props.sources).toHaveLength(pageCount * 100 + 2)
    } finally {
      await act(async () => { renderer?.unmount(); renderer = undefined })
      vi.useRealTimers()
    }
  })

  it.each([target, group])('keeps $kind preparing inside the message viewport after records, without changing records', async chat => {
    activeSource = chat
    arkmeChatDirectory.publish([chat])
    arkmeUi.selectSource(chat)
    timeline = [{ itemUid: 'latest', sequence: 8, senderName: '朋友', isMe: false,
      sendAtMillis: 8, title: '', textContent: '最新消息', status: 1 }]
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const body = renderer!.root.findByProps({ className: 'arkme-conversation-body' })
    const rowsBefore = body.findAll(node => node.props['data-arkme-conversation-row'] !== undefined)
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: chat.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    const indicator = body.findByProps({ 'data-arkme-message-preparing': true })
    const accessory = indicator.parent!.parent!
    expect(accessory.parent).toBe(body)
    const records = body.findByType('ul')
    expect(body.children.indexOf(accessory)).toBeGreaterThan(body.children.indexOf(records))
    expect(body.findAll(node => node.props['data-arkme-conversation-row'] !== undefined)).toEqual(rowsBefore)
    expect(accessory.props.style?.marginTop).not.toBe('auto')
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation.startsWith('source.message-preparing.'))).toBe(false)
  })

  it('bottom-aligns the preparing accessory in an empty conversation and removes it when changing chats', async () => {
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: target.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    const body = renderer!.root.findByProps({ className: 'arkme-conversation-body' })
    expect(body.props.style).toMatchObject({ display: 'flex', flexDirection: 'column' })
    const indicator = body.findByProps({ 'data-arkme-message-preparing': true })
    expect(indicator.parent!.parent!.props.style).toMatchObject({ marginTop: 'auto', flexShrink: 0 })
    expect(body.findAllByType('ul')).toHaveLength(0)
    await act(async () => { arkmeUi.selectSource(other) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(0)
  })

  it.each([target, group])('keeps $kind preparing visible while the initial timeline is still loading', async chat => {
    activeSource = chat
    arkmeChatDirectory.publish([chat])
    arkmeUi.selectSource(chat)
    const pending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) =>
      operation === 'source.timeline' ? await pending.promise : await baseCall(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: chat.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    try {
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)
    } finally {
      await act(async () => { pending.resolve({ source: chat, items: [], hasMore: false }); await pending.promise })
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)
  })

  it.each([target, { ...group, displayName: '测试'.repeat(30) }])('keeps $kind preparing independent of member refresh errors', async chat => {
    activeSource = chat
    arkmeChatDirectory.publish([chat])
    arkmeUi.selectSource(chat)
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) => {
      if (operation === 'source.members') throw new Error('成员刷新失败')
      return await baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: chat.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    expect(renderedText(renderer!.toJSON())).not.toContain('成员刷新失败')
    expect(arkmeConversationMembers.get('test:42', arkmeUi.getSnapshot().selectedSource).error).toBe('成员刷新失败')
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)
  })

  it('does not expose a human mention action without a mention-scoped capability ref', () => {
    const member: ArkmeConversationMemberItem = {
      memberRef: 'member-action-only',
      displayName: '仅成员身份',
      role: 'member', status: 'active', isSelf: false, isOwner: false,
      joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
    }

    const candidates = arkmeGroupMentionCandidates('', [], [member])
    expect(candidates.map(candidate => candidate.kind)).toEqual(['all'])
    expect(candidates.map(candidate => candidate.displayName)).toEqual(['所有人'])
  })

  it('queues the caret after a mention selected from a group avatar context menu', async () => {
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    const member = { ...activeMembers(1)[0]!, memberRef: 'caret-member', mentionRef: 'caret-mention',
      displayName: '私人备注', mentionDisplayName: '张三' }
    timeline = [{ itemUid: 'caret-message', memberRef: member.memberRef, senderName: '张三',
      isMe: false, sendAtMillis: 1, title: '', textContent: '群消息', status: 1 }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.members'
      ? Promise.resolve({ source: group, items: [member], total: 1, activeCount: 1 }) : baseCall(operation, ...args))
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const message = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'caret-message' })
    const avatar = message.findAll(node => node.type === 'button' && node.props.onContextMenu)[0]!
    act(() => avatar.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(),
      currentTarget: { getBoundingClientRect: () => ({ left: 20, bottom: 80 }) } }))
    act(() => renderer!.root.findByProps({ role: 'menuitem', 'aria-label': '@私人备注' }).props.onClick())
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.selectionRequest).toEqual({
      text: '@张三 ', start: 4, end: 4,
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '私人备注 的成员操作' })).toHaveLength(0)
    await act(async () => { activeSource = other; arkmeUi.selectSource(other); await Promise.resolve() })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.selectionRequest).toBeUndefined()
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.send-text')).toBe(false)
  })

  it('highlights visible @ mentions in private conversation bubbles for self and peer messages', async () => {
    timeline = [{
      itemUid: 'received-mention', sequence: 1, senderName: '朋友', isMe: false,
      sendAtMillis: 1, title: '', textContent: '收到 @狗才', status: 1,
    }, {
      itemUid: 'self-mention', sequence: 2, senderName: '狗才', isMe: true,
      sendAtMillis: 2, title: '', textContent: '@🚀助手 我来处理', status: 1,
    }]

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })

    const highlighted = renderer.root.findAll(node =>
      node.type === 'span' && node.props.style?.color === 'var(--dsw-alias-state-business-primary, #3964fe)',
    ).map(node => renderedText(node.children))
    expect(highlighted).toEqual(expect.arrayContaining(['@狗才', '@🚀助手']))
  })

  it('opens Tag Space sidebar by default and falls back to global search dialog without replacing the conversation when a completed hashtag is clicked', async () => {
    timeline = [{
      itemUid: 'tagged-message', sequence: 1, senderName: '朋友', isMe: false,
      sendAtMillis: 1, title: '', textContent: '跟进 ＃项目，明天复盘', status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })

    const tag = renderer.root.findByProps({ role: 'link' })
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    await act(async () => {
      tag.props.onClick({ preventDefault, stopPropagation })
      await Promise.resolve()
    })

    expect(preventDefault).toHaveBeenCalled()
    expect(stopPropagation).toHaveBeenCalled()
    const panels = renderer.root.findAllByType(ArkmeMiniAppSidebarPanel)
    expect(panels).toHaveLength(1)
    expect(panels[0]!.props.launchParams).toEqual({
      tag: '项目',
      is_self: 'false',
      entry_source: 'bubble_hashtag_tap',
    })
    expect(arkmeUi.getSnapshot()).toMatchObject({ mode: 'source' })

    // When Tag Space is disabled, clicking the hashtag falls back to global tag search without replacing the conversation.
    try {
      await act(async () => { arkmeTagSpaceMiniAppPref.setEnabled('test:42', false) })
      await act(async () => {
        tag.props.onClick({ preventDefault, stopPropagation })
        await Promise.resolve()
      })
      expect(arkmeUi.getSnapshot()).toMatchObject({
        mode: 'source', searchTarget: { query: '#项目' },
      })
      expect(renderer.root.findAllByProps({ 'aria-label': '搜索' }).find(node => node.type === 'input')).toBeUndefined()
    } finally {
      arkmeTagSpaceMiniAppPref.setEnabled('test:42', true)
    }
  })

  it.each([target, group])('sends the first text using bootstrap policy without a capability round trip ($kind)', async source => {
    activeSource = source
    arkmeChatDirectory.publish([source]); arkmeUi.selectSource(source)
    const snapshot = arkmeAuthStore.getSnapshot()
    vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({ ...snapshot, config: {
      ...snapshot.config, environment: 'test', fileSendPolicy: { version: 1, textMessagesVersion: 1,
        admissionRecoveryVersion: 1, maxFileBytes: 100, maxImageBytes: 50, maxAttachments: 9 },
    } as import('../src/types.js').ArkmeClientConfig })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.capabilities') throw new Error('sending must not query capabilities')
      if (operation === 'files.send') return { taskRef: 'bootstrap-send', sourceRef: source.sourceRef,
        recordUid: params.recordUid, relationUid: params.relationUid, content: { textContent: params.textContent },
        fileRefs: [], files: [], createdAtMillis: 48, state: 'queued' }
      if (operation === 'files.send.tasks') return []
      return baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    act(() => arkmeComposerDraftStore.setText(arkmeSourceComposerDraftKey(42, source)!, 'first message'))
    await act(async () => renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick())
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send', expect.objectContaining({ textContent: 'first message', fileRefs: [] }))
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'files.capabilities')).toBe(false)
  })

  it.each(['durable', 'legacy', 'unavailable', 'edited'])('resolves a cold Host capability before taking or routing the first draft: %s', async outcome => {
    activeSource = target
    arkmeChatDirectory.publish([target]); arkmeUi.selectSource(target)
    const snapshot = arkmeAuthStore.getSnapshot()
    vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({ ...snapshot, config: { environment: 'test' } as import('../src/types.js').ArkmeClientConfig })
    const baseCall = mocks.callArkme.getMockImplementation()!
    const probe = deferred<{ version: number; textMessagesVersion?: number }>()
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.capabilities') return probe.promise
      if (operation === 'files.send') return { taskRef: 'first-send', sourceRef: target.sourceRef,
        recordUid: params.recordUid, relationUid: params.relationUid, content: { textContent: params.textContent },
        fileRefs: [], files: [], createdAtMillis: 48, state: 'queued' }
      if (operation === 'files.send.tasks') return []
      return baseCall(operation, params, signal)
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    const writes = () => mocks.callArkme.mock.calls.filter(([op]) => ['files.send', 'source.send-text', 'source.send-rich'].includes(op))
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      act(() => arkmeComposerDraftStore.setText(draftKey, 'first offline text'))
      await act(async () => { void renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
      expect(writes()).toHaveLength(0)
      expect(arkmeComposerDraftStore.get(draftKey).text).toBe('first offline text')
      if (outcome === 'edited') act(() => arkmeComposerDraftStore.setText(draftKey, 'new draft'))
      await act(async () => {
        if (outcome === 'unavailable') probe.reject(new Error('本机服务暂时无法连接'))
        else probe.resolve(outcome === 'legacy' ? { version: 1 } : { version: 1, textMessagesVersion: 1 })
      })
      if (outcome === 'unavailable' || outcome === 'edited') {
        expect(writes()).toHaveLength(0)
        expect(arkmeComposerDraftStore.get(draftKey).text).toBe(outcome === 'edited' ? 'new draft' : 'first offline text')
      } else {
        expect(writes()).toEqual([[outcome === 'legacy' ? 'source.send-text' : 'files.send', expect.objectContaining({ textContent: 'first offline text' })]])
      }
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'files.capabilities')).toHaveLength(1)
    } finally { probe.resolve({ version: 1 }); await act(async () => {}) }
  })

  it.each([target, group])('uses the persistent queue for ordinary chat text and restores its failed bubble', async source => {
    activeSource = source
    arkmeChatDirectory.publish([source])
    arkmeUi.selectSource(source)
    const baseCall = mocks.callArkme.getMockImplementation()!
    let task: import('../src/file-transfer-contract.js').ArkmeFileSendTask | undefined
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.capabilities') return { version: 1, textMessagesVersion: 1 }
      if (operation === 'files.send') {
        task = { taskRef: 'offline-chat-task', sourceRef: params.sourceRef, recordUid: params.recordUid,
          relationUid: params.relationUid, content: { textContent: params.textContent },
          fileRefs: [], files: [], createdAtMillis: 48, state: 'failed', error: '连接中断' }
        return task
      }
      if (operation === 'files.send.tasks') return task ? [task] : []
      return baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const draftKey = arkmeSourceComposerDraftKey(42, source)!
    act(() => arkmeComposerDraftStore.setText(draftKey, '待恢复的聊天文字'))
    await act(async () => renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick())
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send', expect.objectContaining({
      sourceRef: source.sourceRef, fileRefs: [], textContent: '待恢复的聊天文字', recordUid: 'record-new', relationUid: 'relation-new',
    }))
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    await act(async () => { renderer!.unmount() })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain('待恢复的聊天文字')
    expect(renderer!.root.findByProps({ 'data-arkme-send-recovery-trigger': true }).props.title).toBe('连接中断')
  })

  it('keeps the 500ms spinner deadline across durable text send handoff at 300ms and 650ms', async () => {
    for (const handoffAtMs of [300, 650]) {
      activeSource = group
      arkmeChatDirectory.publish([group])
      arkmeUi.selectSource(group)
      const baseCall = mocks.callArkme.getMockImplementation()!
      const sendDeferred = deferred<import('../src/file-transfer-contract.js').ArkmeFileSendTask>()
      let queuedTask: import('../src/file-transfer-contract.js').ArkmeFileSendTask | undefined
      let capturedParams: Record<string, unknown> | undefined
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'files.capabilities') return { version: 1, textMessagesVersion: 1 }
        if (operation === 'files.send') {
          capturedParams = params as Record<string, unknown>
          return await sendDeferred.promise
        }
        if (operation === 'files.send.tasks') return queuedTask ? [queuedTask] : []
        return baseCall(operation, params, signal)
      })
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
        await Promise.resolve()
      })
      const draftKey = arkmeSourceComposerDraftKey(42, group)!
      act(() => arkmeComposerDraftStore.setText(draftKey, `持久交接验证-${handoffAtMs}`))
      vi.useFakeTimers()
      const startAt = 300_000 + handoffAtMs * 10
      vi.setSystemTime(startAt)
      try {
        await act(async () => {
          renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
          await vi.advanceTimersByTimeAsync(0)
        })
        expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)

        if (handoffAtMs < 500) {
          await act(async () => { await vi.advanceTimersByTimeAsync(handoffAtMs) })
          expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)
          queuedTask = {
            taskRef: `arkme-send-v1.handoff-${handoffAtMs}`,
            sourceRef: String(capturedParams!.sourceRef),
            recordUid: String(capturedParams!.recordUid),
            relationUid: String(capturedParams!.relationUid),
            content: { textContent: String(capturedParams!.textContent), sendAtMillis: Number(capturedParams!.sendAtMillis) },
            fileRefs: [],
            files: [],
            createdAtMillis: startAt + handoffAtMs,
            state: 'queued',
          }
          await act(async () => {
            sendDeferred.resolve(queuedTask!)
            await vi.advanceTimersByTimeAsync(0)
          })
          await act(async () => { await vi.advanceTimersByTimeAsync(500 - handoffAtMs - 1) })
          expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)
          await act(async () => { await vi.advanceTimersByTimeAsync(1) })
          expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(1)
        } else {
          await act(async () => { await vi.advanceTimersByTimeAsync(500) })
          expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(1)
          await act(async () => { await vi.advanceTimersByTimeAsync(handoffAtMs - 500) })
          queuedTask = {
            taskRef: `arkme-send-v1.handoff-${handoffAtMs}`,
            sourceRef: String(capturedParams!.sourceRef),
            recordUid: String(capturedParams!.recordUid),
            relationUid: String(capturedParams!.relationUid),
            content: { textContent: String(capturedParams!.textContent), sendAtMillis: Number(capturedParams!.sendAtMillis) },
            fileRefs: [],
            files: [],
            createdAtMillis: startAt + handoffAtMs,
            state: 'queued',
          }
          await act(async () => {
            sendDeferred.resolve(queuedTask!)
            await vi.advanceTimersByTimeAsync(0)
          })
          expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(1)
        }
      } finally {
        vi.useRealTimers()
        await act(async () => { renderer!.unmount() })
        renderer = undefined
        mocks.callArkme.mockImplementation(baseCall)
      }
    }
  })

  it.each([target, group])('uses a chat receipt without starting another full-window read ($kind)', async source => {
    activeSource = source
    arkmeChatDirectory.publish([source])
    arkmeUi.selectSource(source)
    const base = mocks.callArkme.getMockImplementation()!
    const existing: ArkmeTimelineItem = { itemUid: 'existing', sequence: 8, sendAtMillis: 8,
      senderName: '成员', isMe: false, status: 1, title: '', textContent: '原有消息' }
    let task: import('../src/file-transfer-contract.js').ArkmeFileSendTask | undefined
    const taskReads: string[] = []
    mocks.callArkme.mockImplementation(async (op, params, signal) => {
      if (op === 'source.timeline') {
        taskReads.push(params?.cursor?.unified?.mode ?? 'initial')
        return unifiedFixture(source, [existing])
      }
      if (op === 'files.capabilities') return { version: 1, textMessagesVersion: 1 }
      if (op === 'files.send.tasks') return task ? [task] : []
      if (op === 'files.send') {
        task = { taskRef: 'accepted-chat-task', sourceRef: source.sourceRef, recordUid: params.recordUid,
          relationUid: params.relationUid, content: {}, fileRefs: [], files: [], createdAtMillis: 48, state: 'sent',
          result: { sourceRef: source.sourceRef, itemUid: params.recordUid, status: 1, sequence: 9, localState: 'synced' } }
        return task
      }
      return base(op, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const reads = taskReads.length
    expect(reads).toBeGreaterThan(0)
    await act(async () => { arkmeComposerDraftStore.setText(arkmeSourceComposerDraftKey(42, source)!, '已确认的聊天文字') })
    await act(async () => renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick())
    expect(renderedText(renderer!.toJSON())).toContain('已确认的聊天文字')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new', 'data-arkme-message-sequence': 9 })).toHaveLength(1)
    expect(taskReads).toHaveLength(reads)
  })

  it.each([
    { auditStatus: 1, expectedState: 'pending', expectedText: '已发送，待审核' },
    { auditStatus: 3, expectedState: 'rejected', expectedText: '审核未通过，仅自己可见' },
  ])('propagates durable text receipt auditStatus=$auditStatus into confirmed bubble, blocks read receipts, and clears on omitted authoritative pass', async ({ auditStatus, expectedState, expectedText }) => {
    activeSource = group
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)
    const base = mocks.callArkme.getMockImplementation()!
    const existing: ArkmeTimelineItem = { itemUid: 'existing', sequence: 8, sendAtMillis: 8,
      senderName: '成员', isMe: false, status: 1, title: '', textContent: '原有消息' }
    let task: import('../src/file-transfer-contract.js').ArkmeFileSendTask | undefined
    let authoritativePassed = false
    const receiptQueries: unknown[] = []
    mocks.callArkme.mockImplementation(async (op, params, signal) => {
      if (op === 'source.timeline') {
        const rows = authoritativePassed
          ? [existing, { itemUid: 'record-new', sequence: 9, sendAtMillis: 48, senderName: '我', isMe: true, status: 1, title: '', textContent: '待审聊天文字', timelineEventId: 'ev:relation-new', timelineOrderTie: 'relation-new', messageActionRef: 'act:relation-new' }]
          : [existing]
        return unifiedFixture(group, rows)
      }
      if (op === 'files.capabilities') return { version: 1, textMessagesVersion: 1 }
      if (op === 'files.send.tasks') return task ? [task] : []
      if (op === 'files.send') {
        task = { taskRef: 'accepted-audit-task', sourceRef: group.sourceRef, recordUid: params.recordUid,
          relationUid: params.relationUid, content: {}, fileRefs: [], files: [], createdAtMillis: 48, state: 'sent',
          result: { sourceRef: group.sourceRef, itemUid: params.recordUid, status: 1, auditStatus, sequence: 9, localState: 'synced' } }
        return task
      }
      if (op === 'source.read-receipts.summary-list') {
        receiptQueries.push(params)
        return { sourceRef: group.sourceRef, conversationKind: 'group_chat', items: [] }
      }
      return base(op, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { arkmeComposerDraftStore.setText(arkmeSourceComposerDraftKey(42, group)!, '待审聊天文字') })
    await act(async () => renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick())

    const auditNode = renderer!.root.findByProps({ 'data-arkme-message-audit-status': expectedState })
    expect(auditNode.props.children).toBe(expectedText)
    expect(renderer!.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(0)
    expect(JSON.stringify(receiptQueries)).not.toContain('record-new')

    // Authoritative timeline delta arrives after audit pass (omits audit_status)
    authoritativePassed = true
    const passedItem: ArkmeTimelineItem = {
      itemUid: 'record-new', sequence: 9, sendAtMillis: 48, senderName: '我', isMe: true,
      status: 1, title: '', textContent: '待审聊天文字',
      timelineEventId: 'ev:relation-new', timelineOrderTie: 'relation-new', messageActionRef: 'act:relation-new',
    }
    await act(async () => { arkmeChatTimelineDelta.publish([{ source: { ...group, latestSequence: 9 }, items: [passedItem] }]) })
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息审核状态' })).toHaveLength(0)
  })

  it('queues a self note and retries its original task from the pending bubble', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const baseCall = mocks.callArkme.getMockImplementation()!
    const enqueuing = deferred<void>()
    let finishChecking!: () => void
    const checking = new Promise<void>(resolve => { finishChecking = resolve })
    let task: import('../src/file-transfer-contract.js').ArkmeFileSendTask | undefined
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.capabilities') return { version: 1, textMessagesVersion: 1 }
      if (operation === 'files.send') {
        await enqueuing.promise
        task = { taskRef: 'original-note-task', sourceRef: params.sourceRef, recordUid: params.recordUid, relationUid: params.relationUid,
          content: { textContent: params.textContent, sendAtMillis: params.sendAtMillis }, fileRefs: [], files: [], createdAtMillis: 48,
          state: 'uncertain', error: '无法连接 Arkme 服务' }
        return task
      }
      if (operation === 'files.send.tasks') return task ? [task] : []
      if (operation === 'files.send.retry') {
        await checking
        task = { ...task!, state: 'sent', content: { sendAtMillis: task!.content.sendAtMillis },
          result: { sourceRef: task!.sourceRef, itemUid: task!.recordUid, status: 1, localState: 'synced' } }
        return task
      }
      return baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const draftKey = arkmeSourceComposerDraftKey(42, sendToSelf)!
    act(() => arkmeComposerDraftStore.setText(draftKey, '待恢复的文字'))
    await act(async () => renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick())
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send', expect.objectContaining({ sourceRef: sendToSelf.sourceRef, fileRefs: [], textContent: '待恢复的文字', recordUid: 'record-new', relationUid: 'relation-new' }))
    try {
      expect(renderedText(renderer!.toJSON())).toContain('待恢复的文字')
      expect(renderer!.root.findAllByProps({ 'aria-label': '消息发送状态' })).toHaveLength(0)
    } finally {
      await act(async () => enqueuing.resolve())
    }
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    const status = renderer!.root.findByProps({ 'aria-label': '消息发送状态' })
    const trigger = status.findByType('button')
    expect(trigger.props['aria-haspopup']).toBe('menu')
    expect(renderedText(renderer!.toJSON())).not.toContain('发送结果待确认')
    const anchor = { getBoundingClientRect: () => ({ right: 80, bottom: 70 }) }
    act(() => trigger.props.onClick({ currentTarget: anchor, stopPropagation: vi.fn() }))
    const menu = renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.label === '消息操作')!
    const [retry, clear] = menu.props.actions.filter(Boolean)
    expect([retry.label, clear.label]).toEqual(['重试发送', '清除本地记录'])
    expect(clear.danger).toBe(true)
    act(() => arkmeComposerDraftStore.setText(draftKey, '后续的新草稿'))
    await act(async () => retry.onSelect())
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息发送状态' })).toHaveLength(0)
    expect(renderedText(renderer!.toJSON())).toContain('待恢复的文字')
    expect(renderedText(renderer!.toJSON())).not.toContain('正在确认…')
    await act(async () => finishChecking())
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send.retry', { taskRef: 'original-note-task' })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'files.send')).toHaveLength(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('后续的新草稿')
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息发送状态' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-send-placeholder': 'confirmed' }).props['aria-label']).toBe('待恢复的文字')
    expect(renderedText(renderer!.toJSON())).not.toContain('正在同步…')
  })

  it.each(['queued', 'sending'] as const)('shows only the message while a self note is %s', async state => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.send.tasks') return [{
        taskRef: 'plain-note-task', sourceRef: sendToSelf.sourceRef, recordUid: 'plain-note', relationUid: 'plain-note-relation',
        content: { textContent: '普通文字快记' }, fileRefs: [], files: [], createdAtMillis: 48, state,
      }]
      return baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain('普通文字快记')
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息发送状态' })).toHaveLength(0)
  })

  it.each([target, group, sendToSelf].flatMap(source => ['queued', 'uploading', 'sending', 'failed', 'uncertain', 'sent'].map(state => ({ source, state }))))('renders $state photo progress and recovery in the $source.kind bubble layout', async ({ source, state }) => {
    activeSource = source
    arkmeUi.selectSource(source)
    const baseCall = mocks.callArkme.getMockImplementation()!
    const task = {
      taskRef: 'task-external-status', sourceRef: source.sourceRef,
      recordUid: 'record-external-status', relationUid: 'relation-status',
      fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000001'],
      content: { textContent: '图文正文' },
      files: [{ fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
        fileName: '图片.png', mimeType: 'image/png', size: 3, fileKind: 1,
        progress: { phase: 'uploading', sentBytes: 1, totalBytes: 3 } }],
      state, createdAtMillis: 48,
      ...(state === 'failed' ? { error: '上传失败' } : state === 'uncertain' ? { error: '发送结果待确认' } : {}),
    }
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.send.tasks') return [task]
      return baseCall(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const statuses = renderer!.root.findAllByProps({ 'aria-label': '附件发送状态' })
    const sending = ['queued', 'uploading', 'sending'].includes(state)
    const line = renderer!.root.findAllByProps({ 'data-arkme-message-content-line': task.recordUid })[0]
    expect(line?.findAllByProps({ role: 'progressbar' }) ?? []).toHaveLength(sending ? 1 : 0)
    expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)
    if (sending) expect(line?.findAll(node => node.props['data-arkme-read-receipt-indicator'] !== undefined)).toHaveLength(0)
    const hasRecovery = state === 'failed' || state === 'uncertain'
    expect(statuses).toHaveLength(hasRecovery ? 1 : 0)
    if (!hasRecovery) return
    const status = statuses[0]!
    expect(status.props.style.color).toBe(arkmeTheme.secondary)
    let ancestor = status.parent
    while (ancestor) {
      expect(ancestor.props['data-arkme-message-direction']).toBeUndefined()
      ancestor = ancestor.parent
    }
    let statusContainer = status.parent!
    while (typeof statusContainer.type !== 'string') statusContainer = statusContainer.parent!
    expect(statusContainer.findAllByProps({ 'data-arkme-message-direction': 'self' })).toHaveLength(1)
    const buttons = status.findAllByType('button')
    expect(buttons).toHaveLength(state === 'failed' || state === 'uncertain' ? 1 : 0)
    if (state === 'failed' || state === 'uncertain') {
      const anchor = { getBoundingClientRect: () => ({ right: 80, bottom: 70 }) }
      act(() => buttons[0]!.props.onClick({ currentTarget: anchor, stopPropagation: vi.fn() }))
      const menu = renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.label === '消息操作')!
      expect(menu.props.actions.filter(Boolean).map((action: {label: string}) => action.label)).toEqual(['重试发送', '清除本地记录'])
    }
  })

  it('does not resurrect an old sent attachment outside the unified window, including after remount', async () => {
    const base = mocks.callArkme.getMockImplementation()!
    const latest: ArkmeTimelineItem = { itemUid: 'latest-1882', sequence: 1882, sendAtMillis: 1882000,
      textContent: 'latest confirmed', senderName: 'peer', isMe: false, status: 1 }
    const task = { taskRef: 'old-sent', sourceRef: target.sourceRef, recordUid: 'old-1834', relationUid: 'rel-old',
      fileRefs: [], files: [], content: { textContent: 'old attachment must stay in history' },
      createdAtMillis: 1834000, state: 'sent',
      result: { sourceRef: target.sourceRef, itemUid: 'old-1834', sequence: 1834, status: 1, localState: 'synced' } }
    mocks.callArkme.mockImplementation(async (op, params, signal) => {
      if (op === 'files.send.tasks') return [task]
      if (op === 'source.timeline') return unifiedFixture(target, [latest], [], true)
      return base(op, params, signal)
    })
    for (let mount = 0; mount < 2; mount++) {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      expect(renderedText(renderer.toJSON())).toContain('latest confirmed')
      expect(renderedText(renderer.toJSON())).not.toContain(task.content.textContent)
      await act(async () => { renderer?.unmount() })
      renderer = undefined
    }
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'files.send.discard' || op === 'files.send.retry')).toBe(false)
  })

  it('catches up a restored receipt ahead of the loaded history without rendering it as history', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('document', Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: 'visible', hasFocus: () => true }))
    const base = mocks.callArkme.getMockImplementation()!
    const existing: ArkmeTimelineItem = { itemUid: 'existing', sequence: 8, sendAtMillis: 8,
      senderName: '成员', isMe: false, status: 1, title: '', textContent: '原有消息' }
    const canonical = { ...existing, itemUid: 'restored-message', sequence: 9, sendAtMillis: 9, textContent: '已同步消息', isMe: true }
    const task = { taskRef: 'restored-receipt', sourceRef: target.sourceRef, recordUid: canonical.itemUid, relationUid: 'restored-relation',
      fileRefs: [], files: [], content: {}, createdAtMillis: 9, state: 'sent',
      result: { sourceRef: target.sourceRef, itemUid: canonical.itemUid, sequence: 9, status: 1, localState: 'synced' } }
    let reads = 0
    mocks.callArkme.mockImplementation(async (op, params, signal) => {
      if (op === 'files.send.tasks') return [task]
      if (op === 'source.timeline') return unifiedFixture(target, ++reads === 1 ? [existing] : [existing, canonical])
      return base(op, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(reads).toBe(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('已同步消息')
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(reads).toBe(2)
    expect(renderedText(renderer!.toJSON())).toContain('已同步消息')
    await act(async () => { await vi.advanceTimersByTimeAsync(7000) })
    expect(reads).toBe(2)
  })

  it('lets the user remove terminal local file tasks without hiding an unknown remote outcome', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    const failedTask = {
      taskRef: 'task-failed-file', sourceRef: target.sourceRef,
      recordUid: 'record-failed-file', relationUid: 'relation-failed-file',
      fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000001'],
      content: { textContent: '@小林 请看' },
      files: [{
        fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
        fileName: '图片.png', mimeType: 'image/png', size: 3, fileKind: 1,
        progress: { phase: 'ready', sentBytes: 3, totalBytes: 3 },
      }],
      state: 'failed', createdAtMillis: 48, error: '媒体载荷不合法',
    }
    let tasks = [failedTask]
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'files.send.tasks') return tasks
      if (operation === 'files.send.discard') {
        tasks = []
        return undefined
      }
      return await baseCall(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const discardFromMenu = async () => {
      const trigger = renderer!.root.findAllByType('button').find(button => button.props['data-arkme-send-recovery-trigger'])!
      const anchor = { getBoundingClientRect: () => ({ right: 80, bottom: 70 }) }
      act(() => trigger.props.onClick({ currentTarget: anchor, stopPropagation: vi.fn() }))
      const menu = renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.label === '消息操作')!
      const discard = menu.props.actions.find((action: { id: string } | false) => action && action.id === 'discard-send')
      await act(async () => discard.onSelect())
    }
    await discardFromMenu()
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send.discard', { taskRef: 'task-failed-file' })

    await act(async () => {
      renderer!.unmount()
    })
    renderer = undefined
    arkmeConversationMembers.activateAccount(undefined)
    tasks = [{
      ...failedTask,
      taskRef: 'task-uncertain-file',
      recordUid: 'record-uncertain-file',
      relationUid: 'relation-uncertain-file',
      state: 'uncertain',
      error: '发送结果待确认',
    }]
    const confirm = vi.mocked(window.confirm)
    confirm.mockReset()
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await discardFromMenu()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme).not.toHaveBeenCalledWith('files.send.discard', { taskRef: 'task-uncertain-file' })

    await discardFromMenu()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send.discard', { taskRef: 'task-uncertain-file' })
  })

  it('opens the report dialog from a peer group-message action menu', async () => {
    activeSource = group
    timeline = [{
      itemUid: 'report-source', messageActionRef: 'opaque-action', messageRef: 'opaque-report-message',
      senderName: '群成员', isMe: false, sendAtMillis: 1, title: '', textContent: '待举报消息', status: 1,
    }]
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    act(() => {
      renderer!.root.findByProps({ 'aria-label': '打开快记详情' }).props.onContextMenu({
        preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180,
      })
    })
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const report = menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
      .some(span => span.children.includes('举报')))
    expect(report).toBeDefined()
    act(() => { report!.props.onClick() })
    expect(renderer!.root.findByProps({ 'aria-labelledby': 'arkme-message-report-title' })).toBeDefined()
    await act(async () => {
      renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />)
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-message-report-title' })).toHaveLength(0)
    await act(async () => {
      renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active />)
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-message-report-title' })).toHaveLength(0)
  })

  it('places refusal in the private menu and its status inside the disabled composer', async () => {
    activeSource = { ...target, directMessageAdmissionApplicable: true }
    arkmeChatDirectory.publish([other, activeSource])
    arkmeUi.selectSource(activeSource)
    const original = mocks.callArkme.getMockImplementation()!
    let refused = true
    mocks.callArkme.mockImplementation(async (operation: string, params: any, ...rest: any[]) => {
      if (operation === 'sources.list') return { directory: 'root', items: [other, activeSource], hasMore: false }
      if (operation === 'chat.direct-message-refusal.set') refused = false
      if (operation.startsWith('chat.direct-message')) return {
        state: refused ? 'refused_by_self' : 'allowed', canSend: !refused,
        refusalCreationEnabled: true, ownRefused: refused, counterpartRefused: false,
        ownRevision: refused ? 1 : 2, counterpartRevision: 0,
      }
      return await original(operation, params, ...rest)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel' || element.props['aria-label'] === '更多私聊操作'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, right: 960, bottom: 40, width: 960, height: 720 }), querySelector: () => null, contains: () => false }
          : null,
      })
    })
    const input = renderer!.root.findByType(ArkmeRichComposerInput)
    expect(input.props.disabled).toBe(true)
    expect(input.props.placeholder).toBe('你已拒收对方的消息')
    expect(renderer!.root.findAll(node => node.type === 'button' && node.children.includes('解除拒收'))).toHaveLength(0)
    await act(async () => {
      renderer!.root.findAllByProps({ 'aria-label': '更多私聊操作' })[0]!.props.onClick()
    })
    const menu = renderer!.root.findByProps({ role: 'menu', 'aria-label': '更多私聊操作' })
    const refusal = menu.findAllByProps({ role: 'menuitem' })
      .find(node => node.findAll(child => child.children.includes('拒收对方消息')).length > 0)!
    expect(refusal).toBeDefined()
    await act(async () => { refusal.props.onClick({ detail: 0 }) })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.disabled).toBe(false)
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'chat.direct-message-refusal.set')).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(call => call[0] === 'source.send-text')).toBe(false)
  })

  it('preserves Markdown drafts and stops preparing across refusal and release', async () => {
    activeSource = { ...target, directMessageAdmissionApplicable: true }
    arkmeChatDirectory.publish([other, activeSource])
    arkmeUi.selectSource(activeSource)
    const original = mocks.callArkme.getMockImplementation()!
    let refused = false
    let counterpartRevision = 0
    mocks.callArkme.mockImplementation(async (operation: string, params: any, ...rest: any[]) => {
      if (operation === 'sources.list') return { directory: 'root', items: [other, activeSource], hasMore: false }
      if (operation.startsWith('source.message-preparing.')) return null
      if (operation === 'chat.direct-message-admission') return {
        state: refused ? 'refused_by_counterpart' : 'allowed', canSend: !refused,
        refusalCreationEnabled: true, ownRefused: false, counterpartRefused: refused,
        ownRevision: 0, counterpartRevision,
      }
      return await original(operation, params, ...rest)
    })
    const key = arkmeSourceComposerDraftKey(42, activeSource)!
    const markdown = {
      document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '未发送草稿' }] }] },
      source: '未发送草稿', mentions: [],
    }
    arkmeComposerDraftStore.setMarkdown(key, markdown, '未发送草稿', [], [])
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    vi.useFakeTimers()
    try {
      const input = () => renderer!.root.findByType(ArkmeRichComposerInput)
      await act(async () => {
        input().props.onFocus()
        input().props.onInputActivity('未发送草稿')
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-preparing.report')).toHaveLength(1)
      await act(async () => { refused = true; counterpartRevision += 1; invalidateDirectMessageAdmission() })
      expect(input().props.disabled).toBe(true)
      expect(input().props.value).toBe('')
      expect(input().props.markdown).toBeUndefined()
      await act(async () => {
        input().props.onTextChange('不应写入')
        input().props.onMarkdownChange(undefined, '', [], [])
        input().props.onInputActivity('不应报告')
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(arkmeComposerDraftStore.get(key).markdown).toEqual(markdown)
      expect(arkmeComposerDraftStore.get(key).text).toBe('未发送草稿')
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-preparing.report')).toHaveLength(1)
      expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.message-preparing.cancel')).toBe(true)
      await act(async () => { refused = false; counterpartRevision += 1; invalidateDirectMessageAdmission() })
      expect(input().props.disabled).toBe(false)
      expect(input().props.value).toBe('未发送草稿')
      expect(input().props.markdown).toEqual(markdown)
      await act(async () => {
        input().props.onFocus()
        input().props.onMarkdownChange(markdown, '恢复输入', [], [])
        input().props.onInputActivity('恢复输入')
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(arkmeComposerDraftStore.get(key).text).toBe('恢复输入')
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-preparing.report')).toHaveLength(2)
      expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.send-text')).toBe(false)
    } finally {
      act(() => { renderer?.unmount() }); renderer = undefined
      vi.useRealTimers()
    }
  })

  it('opens selected text with no selected recipients and keeps preview/comment while choosing destinations', async () => {
    const doc = { body: {}, querySelectorAll: () => [], addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('document', doc); Object.assign(window, { document: doc })
    await act(async () => { renderer = create(<ArkmeSurface active={false} productChrome={false} productNavigation={false} />) })
    const content = selectedTextForwardContent('prod:42', { version: 1, sourceLabel: '群聊 · 产品', senderName: '同事', sourceAtMillis: 1000, text: '只转发这一段' })
    let result!: Promise<NativeForwardResult>
    const controller = new AbortController()
    await act(async () => { result = openLocalSnapshotForward(content, controller.signal) })
    const dialog = renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })
    expect(dialog.findAll(node => node.type === 'button' && node.props['aria-pressed'] === true)).toHaveLength(0)
    expect(dialog.findByProps({ 'aria-label': '发送转发' }).props.disabled).toBe(true)
    expect(dialog.findByType('blockquote').children).toEqual(['只转发这一段'])
    expect(renderedText(dialog)).toContain('仅发送选中文字与附言，原文访问权限不变。')
    const targets = dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')
    expect(renderedText(targets[0]!)).toContain('发给自己')
    act(() => dialog.findByProps({ 'aria-label': '转发附言' }).props.onChange({ currentTarget: { value: '自己的想法' } }))
    await act(async () => { targets[0]!.props.onClick(); targets[1]!.props.onClick() })
    expect(dialog.findByProps({ 'aria-label': '转发附言' }).props.value).toBe('自己的想法')
    expect(dialog.findByProps({ 'aria-label': '发送转发' }).props.disabled).toBe(false)
    expect(dialog.findByType('blockquote').children).toEqual(['只转发这一段'])
    await act(async () => controller.abort())
    await expect(result).resolves.toEqual({ completed: false })
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'selected-text.forward')).toBe(false)
  })

  it('opens DSH content in the original Arkme picker while its conversation surface is inactive', async () => {
    const caller = {} as Window
    const doc = { body: {}, querySelectorAll: () => [{ contentWindow: caller }], addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('document', doc)
    Object.assign(window, { document: doc })
    await act(async () => { renderer = create(<ArkmeSurface active={false} productChrome={false} productNavigation={false} />) })
    const entry = (window as NativeForwardWindow)[NATIVE_FORWARD_ENTRY]!
    const snapshot = { sessionId: 'dsh-session', messages: [{ key: 'a', anchorSeq: 1, role: 'assistant' as const, text: '**DSH 正文**', createdAtMillis: 1 }] }
    const content = { snapshot, userId: 42, delivery: { comment: undefined, send: vi.fn(async () => ({ localState: 'synced' as const, itemUid: 'native-delivered' })) } }
    await expect(entry.open({ ...content, userId: 99 }, new AbortController().signal, caller)).rejects.toThrow('账号')
    await expect(entry.open(content, new AbortController().signal, {} as Window)).rejects.toThrow('DSH')
    let result!: Promise<NativeForwardResult>
    const controller = new AbortController()
    await act(async () => { result = entry.open(content, controller.signal, caller) })
    const dialog = renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })
    expect(dialog.findByProps({ 'aria-label': '转发对象列表' })).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([op, params]) => op === 'sources.list' && params?.directory === 'send_to_self')).toBe(false)
    const targetButton = dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')[0]!
    await act(async () => { await targetButton.props.onClick() })
    expect(renderedText(dialog)).toContain('我和Arko · 本机的快记')
    snapshot.messages[0]!.text = '后续变化不能改快照'
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    await expect(result).resolves.toEqual({ completed: true })
    expect(content.delivery.send).toHaveBeenCalledTimes(1)
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.forward-messages')).toBe(false)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    await act(async () => { result = entry.open(content, controller.signal, caller) })
    await act(async () => { controller.abort() })
    await expect(result).resolves.toEqual({ completed: false })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('keeps only failed native recipients selected and blocks double submission in the original picker', async () => {
    const caller = {} as Window
    const doc = { body: {}, querySelectorAll: () => [{ contentWindow: caller }], addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('document', doc); Object.assign(window, { document: doc })
    await act(async () => { renderer = create(<ArkmeSurface active={false} productChrome={false} productNavigation={false} />) })
    const entry = (window as NativeForwardWindow)[NATIVE_FORWARD_ENTRY]!
    const pending = deferred<{ localState: 'synced'; itemUid: string }>()
    const send = vi.fn().mockResolvedValueOnce({ localState: 'synced', itemUid: 'first' }).mockImplementationOnce(() => pending.promise)
    const content = { userId: 42, snapshot: { sessionId: 'native', messages: [{ key: 'a', anchorSeq: 1, role: 'assistant' as const, text: 'body', createdAtMillis: 1 }] }, delivery: { comment: undefined, send } }
    let result!: Promise<NativeForwardResult>
    await act(async () => { result = entry.open(content, new AbortController().signal, caller) })
    const dialog = renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })
    const targets = dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')
    await act(async () => { await targets[0]!.props.onClick() })
    await act(async () => { await targets[1]!.props.onClick() })
    const submit = dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick
    await act(async () => { submit(); submit() })
    expect(send).toHaveBeenCalledTimes(2)
    await act(async () => { pending.reject(new Error('target unavailable')) })
    expect(dialog.findAll(node => node.type === 'button' && node.props['aria-pressed'] === true)).toHaveLength(1)
    expect(renderedText(dialog)).toContain('1 个失败')
    send.mockResolvedValue({ localState: 'synced', itemUid: 'second' })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    await expect(result).resolves.toEqual({ completed: true })
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[2]![0]).toEqual(send.mock.calls[1]![0])
  })

  async function openForwardPicker(textContent = '待转发快记', body?: unknown, draft?: string) {
    timeline = [{
      itemUid: 'forward-source', messageActionRef: 'opaque-forward-action',
      senderName: '狗才', isMe: true, sendAtMillis: 1, title: '', textContent, status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : element.props.className === 'arkme-conversation-body' ? body ?? null : null,
      })
      await Promise.resolve()
    })
    if (draft !== undefined) act(() => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange(draft) })
    return await openMountedForwardPicker()
  }

  async function openMountedForwardPicker() {
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => {
      bubble.props.onContextMenu({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        clientX: 120,
        clientY: 180,
      })
    })
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    await act(async () => {
      menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
        .some(span => span.children.includes('转发')))!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    return renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })
  }

  async function openMessageContextMenu(item: ArkmeTimelineItem, additionalItems: ArkmeTimelineItem[] = [], body?: unknown, anchor?: HTMLElement) {
    timeline = [item, ...additionalItems]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : element.props.className === 'arkme-conversation-body' ? body ?? null : null,
      })
      await Promise.resolve()
    })
    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': item.itemUid })
    const bubble = row.findByProps({ 'data-arkme-message-direction': item.isMe ? 'self' : 'other' })
    act(() => {
      bubble.props.onContextMenu({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        clientX: 120,
        clientY: 180,
        currentTarget: anchor,
      })
    })
    return renderer!.root.findByProps({ 'aria-label': '消息操作' })
  }

  async function enterMessageSelectMode(item: ArkmeTimelineItem, additionalItems: ArkmeTimelineItem[] = [], body?: unknown, beforeSelect?: () => void) {
    const menu = await openMessageContextMenu(item, additionalItems, body)
    beforeSelect?.()
    act(() => { menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
      .some(span => span.children.includes('多选')))!.props.onClick() })
  }

  async function enterSelfRecordDeletion(item: ArkmeTimelineItem, additional: ArkmeTimelineItem[] = []) {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    await enterMessageSelectMode(item, additional)
  }

  it('keeps the gap around a recall notice when entering and exiting multi-select', async () => {
    const before: ArkmeTimelineItem = { itemUid: 'before-recall', messageActionRef: 'before-ref',
      senderName: '我', isMe: true, sendAtMillis: 1, textContent: '前一条', status: 1 }
    const after: ArkmeTimelineItem = { ...before, itemUid: 'after-recall', messageActionRef: 'after-ref', sendAtMillis: 3, textContent: '后一条' }
    const page = unifiedFixture(target, [before, after])
    page.unified.events.push({ kind: 'notice', eventId: 'recall-notice', source: 'messages',
      occurredAtMillis: 2, orderTie: 'recall', contentStatus: 'available', text: '你撤回了一条消息' })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((op, ...args) => op === 'source.timeline' ? Promise.resolve(page) : base(op, ...args))
    const menu = await openMessageContextMenu(before, [after])
    const gap = (itemUid: string) => {
      const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': itemUid })
      const line = row.children.find(child => typeof child !== 'string' && child.props.style?.marginBottom !== undefined)
      return (row.props.style.marginBottom ?? 0) + (typeof line === 'object' ? line.props.style.marginBottom : 0)
    }
    const notice = renderer!.root.findByProps({ 'data-arkme-conversation-row': 'recall-notice' })
    const beforeSelection = [gap(before.itemUid), notice.props.style.padding, gap(after.itemUid)]
    expect(beforeSelection).toEqual([0, '9px 12px', 0])
    act(() => { menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
      .some(span => span.children.includes('多选')))!.props.onClick() })
    expect([gap(before.itemUid), notice.props.style.padding, gap(after.itemUid)]).toEqual(beforeSelection)
    act(() => { renderer!.root.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
    expect([gap(before.itemUid), notice.props.style.padding, gap(after.itemUid)]).toEqual(beforeSelection)
  })

  it('offers Record deletion only with an authoritative capability and preserves selection on cancel', async () => {
    await enterSelfRecordDeletion({ itemUid: 'delete-own', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Delete me', status: 1 })
    const button = renderer!.root.findByProps({ 'aria-label': '删除' })
    expect(button.props.disabled).toBe(false)
    act(() => { button.props.onClick({ currentTarget: {} }) })
    expect(renderer!.root.findAllByProps({ id: 'arkme-record-delete-title' }).length).toBe(1)
    const cancel = renderer!.root.findAllByType('button').find(node => node.children.includes('取消'))!
    act(() => { cancel.props.onClick() })
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' }).length).toBe(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-delete')).toHaveLength(0)
  })

  it('removes a confirmed Record deletion and exits selection after one owner request', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'source.record-delete') {
        timeline = []
        return { items: [{ recordUid: 'delete-success', version: 4, result: 'deleted' }] }
      }
      return baseCall(operation, ...args)
    })
    await enterSelfRecordDeletion({ itemUid: 'delete-success', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Delete me', status: 1 })
    act(() => { renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }) })
    await act(async () => {
      renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-delete')).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'delete-success' })).toHaveLength(0)
  })

  it('removes a self Record before the response and keeps feedback out of another conversation', async () => {
    const pending = deferred<unknown>(), previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => operation === 'source.record-delete'
      ? pending.promise : previous(operation, ...args))
    await enterSelfRecordDeletion({ itemUid: 'delete-pending', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Delete pending', status: 1 })
    act(() => renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }))
    await act(async () => renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'delete-pending' })).toHaveLength(0)
    expect(renderedText(renderer!.root.findByProps({ 'data-arkme-record-mutation': 'pending' }))).toContain('正在同步')
    await act(async () => { activeSource = other; arkmeUi.selectSource(other) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-record-mutation': 'pending' })).toHaveLength(0)
    await act(async () => pending.resolve({ items: [{ recordUid: 'delete-pending', version: 4, result: 'deleted' }] }))
    expect(renderer!.root.findAllByProps({ 'data-arkme-record-mutation': 'confirmed' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-delete')).toHaveLength(1)
  })

  it('does not resurrect a deleted Record from an older in-flight page', async () => {
    const item: ArkmeTimelineItem = { itemUid: 'delete-race', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Delete me', status: 1 }
    const baseCall = mocks.callArkme.getMockImplementation()!
    let finishPage!: (value: unknown) => void
    mocks.callArkme.mockImplementation(async (operation, input, ...args) => {
      if (operation === 'source.timeline') {
        if (input.cursor) return new Promise(resolve => { finishPage = resolve })
        const page = await baseCall(operation, input, ...args)
        return { ...page, hasMore: true, nextCursor: { beforeSequence: 10 } }
      }
      if (operation === 'source.record-delete') return {
        items: [{ recordUid: item.itemUid, version: 4, result: 'deleted' }] }
      return baseCall(operation, input, ...args)
    })
    await enterSelfRecordDeletion(item)
    await act(async () => {
      renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息').props.onClick()
      await Promise.resolve()
    })
    expect(finishPage).toBeDefined()
    act(() => { renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }) })
    await act(async () => { renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick() })
    await act(async () => { finishPage({ source: sendToSelf, items: [item], hasMore: false }); await Promise.resolve() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': item.itemUid })).toHaveLength(0)
  })

  it('handles failed deletion reconciliation without replaying the write or trapping selection', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let refreshFails = false
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'source.record-delete') { refreshFails = true; throw new Error('结果不明') }
      if (operation === 'source.timeline' && refreshFails) throw new Error('核对读取失败')
      return baseCall(operation, ...args)
    })
    await enterSelfRecordDeletion({ itemUid: 'delete-unknown', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Keep me', status: 1 })
    act(() => { renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }) })
    await act(async () => { renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick() })
    await act(async () => { renderer!.root.findAllByType('button').find(node => node.children.includes('刷新核对'))!.props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-delete')).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    expect(renderedText(renderer!.toJSON())).toContain('结果待核对')
    expect(renderer!.root.findAllByType('button').some(button => button.children.includes('刷新核对'))).toBe(true)
  })

  it.each(['unknown', 'rejected'] as const)('restores unresolved rows, exits selection and shows the %s outcome', async outcome => {
    const first: ArkmeTimelineItem = { itemUid: 'delete-partial-a', messageActionRef: 'select-a',
      recordDeletionRef: 'delete-a', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'First', status: 1 }
    const second = { ...first, itemUid: 'delete-partial-b', messageActionRef: 'select-b', recordDeletionRef: 'delete-b', textContent: 'Second' }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => operation === 'source.record-delete'
      ? { items: [{ recordUid: first.itemUid, version: 4, result: 'deleted' },
          { recordUid: second.itemUid, version: 4, result: outcome, ...(outcome === 'rejected' ? { message: '内容版本已变化，请刷新后重试' } : {}) }] }
      : baseCall(operation, ...args))
    await enterSelfRecordDeletion(first, [second])
    act(() => renderer!.root.findByProps({ 'data-arkme-message-item-uid': second.itemUid }).findByProps({ role: 'checkbox' }).props.onClick({ stopPropagation: vi.fn() }))
    act(() => renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }))
    await act(async () => renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick())
    expect(renderedText(renderer!.toJSON())).toContain(outcome === 'rejected' ? '1 条未删除，已恢复原位置' : '1 条结果待核对')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': first.itemUid })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': second.itemUid })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-delete')).toHaveLength(1)
  })

  it('does not apply a late deletion completion to another conversation', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let finish!: (value: unknown) => void
    mocks.callArkme.mockImplementation(async (operation, ...args) => operation === 'source.record-delete'
      ? new Promise(resolve => { finish = resolve }) : baseCall(operation, ...args))
    await enterSelfRecordDeletion({ itemUid: 'delete-switch', messageActionRef: 'select-ref',
      recordDeletionRef: 'delete-ref', recordVersion: 3, senderName: '我', isMe: true,
      sendAtMillis: 1, textContent: 'Original', status: 1 })
    act(() => renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }))
    await act(async () => renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick())
    await act(async () => { arkmeUi.selectSource(other); await Promise.resolve() })
    await act(async () => finish({ items: [{ recordUid: 'delete-switch', version: 4, result: 'deleted' }] }))
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(other.sourceRef)
    expect(renderedText(renderer!.toJSON())).not.toContain('成功删除')
    expect(renderer!.root.findAllByProps({ id: 'arkme-record-delete-title' })).toHaveLength(0)
  })

  it('disables Record deletion when the selected message lacks owner evidence', async () => {
    await enterSelfRecordDeletion({ itemUid: 'delete-foreign', messageActionRef: 'select-ref',
      senderName: 'Peer', isMe: false, sendAtMillis: 1, textContent: 'Foreign', status: 1 })
    expect(renderer!.root.findByProps({ 'aria-label': '删除' }).props.disabled).toBe(true)
  })

  it.each([target, group])('deletes a received $kind occurrence only after the V2 receipt', async source => {
    activeSource = source
    arkmeUi.selectSource(source)
    const item: ArkmeTimelineItem = {
      itemUid: 'incoming-delete', timelineItemKey: 'incoming-occurrence', messageActionRef: 'incoming-ref',
      messageActionsV2: true, senderName: 'Peer', isMe: false, sendAtMillis: 1, textContent: 'Incoming', status: 1,
    }
    const pending = deferred<unknown>(), previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => operation === 'source.chat-message-action'
      ? pending.promise : previous(operation, ...args))
    await enterMessageSelectMode(item)
    act(() => renderer!.root.findByProps({ 'aria-label': '删除' }).props.onClick({ currentTarget: {} }))
    await act(async () => renderer!.root.findAllByType('button').find(node => node.children.includes('确认删除'))!.props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': item.itemUid })).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledWith('source.chat-message-action', {
      sourceRef: source.sourceRef, actionRef: 'incoming-ref', action: 'delete',
    }, expect.any(AbortSignal))
    await act(async () => pending.resolve({ timelineItemKey: 'incoming-occurrence', changedAtMillis: 2 }))
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': item.itemUid })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.record-delete')).toHaveLength(0)
  })

  it.each([500, 1400])('keeps the clicked message at its viewport offset when entering selection from scrollTop %s', async initialTop => {
    const scrollIntoView = vi.fn()
    let capturing = false
    const body = {
      scrollTop: initialTop, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 100, bottom: 700 }),
      querySelectorAll: () => {
        if (!capturing || renderer === undefined) return []
        const row = renderer.root.findByProps({ 'data-arkme-message-item-uid': 'selected-anchor' })
        const selecting = renderer.root.findAllByProps({ 'aria-label': '退出多选' }).length > 0
        body.scrollHeight = selecting ? 2300 : 2000
        return [{
          dataset: { arkmeConversationRow: row.props['data-arkme-conversation-row'], arkmeMessageItemUid: 'selected-anchor' },
          getBoundingClientRect: () => ({
            top: 220 + (selecting ? 120 : 0) + initialTop - body.scrollTop,
            bottom: 280 + (selecting ? 120 : 0) + initialTop - body.scrollTop,
          }),
          scrollIntoView,
        }]
      },
      scrollTo: vi.fn(),
    }
    await enterMessageSelectMode({ itemUid: 'selected-anchor', messageActionRef: 'select-ref',
      itemType: 'private_chat', senderUid: 'peer', senderName: 'Peer', isMe: false,
      sendAtMillis: 1, textContent: 'Selected message', status: 1 }, [], body, () => {
        capturing = true
        body.scrollTop = initialTop
      })
    expect(body.scrollTop).toBe(initialTop + 120)
    expect(scrollIntoView).not.toHaveBeenCalled()
    act(() => { renderer!.root.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
    expect(body.scrollTop).toBe(initialTop)
    capturing = false
  })

  it.each([
    { selected: target, related: false, focused: false, snapshot: true },
    { selected: target, related: true, focused: true, snapshot: false },
    { selected: group, related: false, focused: true, snapshot: false },
    { selected: group, related: true, focused: false, snapshot: true },
  ])('keeps the desktop composer footprint through selection ($selected.kind, related=$related, focused=$focused)', async ({ selected, related, focused, snapshot }) => {
    activeSource = selected
    arkmeUi.selectSource(selected)
    const previousCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, ...args) => operation === 'arrangements.conversation.recognition.get'
      ? { accountScope: params.expectedAccountScope, enabled: related, version: 0, enabledAt: 0, effectiveEnabled: related, blockedReason: '' }
      : operation === 'arrangements.conversation.list' ? { items: [], hasMore: false, nextCursor: '' }
      : previousCall(operation, params, ...args))
    let before: ReactTestInstance | undefined
    let infoBefore: ReactTestInstance | undefined
    let beforeStyle: unknown
    await enterMessageSelectMode({ itemUid: 'composer-selection', ...(snapshot ? { messageActionRef: 'select-ref' } : {}),
      senderName: 'Peer', isMe: false, sendAtMillis: 1, textContent: 'Select me', status: 1 }, [], undefined, () => {
        before = renderer!.root.findByType(ArkmeRichComposerInput)
        if (focused) act(() => { before!.props.onFocus() })
        infoBefore = renderer!.root.findByProps({ 'data-arkme-composer-info-row': 'true' })
        beforeStyle = renderer!.root.findByProps({ className: 'arkme-conversation-input-slot' }).props.style
        if (focused) act(() => { before!.props.onBlur() })
      })
    const slot = renderer!.root.findByProps({ className: 'arkme-conversation-input-slot' })
    const selectionStyle = slot.props.style
    const toolbar = slot.findByProps({ role: 'toolbar' })
    const notice = slot.findAll(node => node.type === 'div' && node.props.role === 'status'
      && node.children.some(child => typeof child === 'string' && child.includes('选中的消息包含暂不支持')))[0]
    const noticeInToolbar = notice?.parent === toolbar
    expect(slot.findByType(ArkmeRichComposerInput)).toBe(before)
    expect(slot.findByProps({ 'data-arkme-composer-info-row': 'true' })).toBe(infoBefore)
    expect(slot.findAllByProps({ 'aria-label': '相关安排' })).toHaveLength(related ? 1 : 0)
    expect(slot.findByType('footer').props.style.visibility).toBe('hidden')
    expect(slot.findByType('footer').props.inert).toBe('')
    expect(toolbar.props.style).toMatchObject({ position: 'absolute', inset: 0 })
    let statusStyle: unknown = beforeStyle
    if (snapshot) {
      vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelectorAll: () => [] })
      await act(async () => { slot.findByProps({ 'aria-label': '问 DSH' }).props.onClick({ currentTarget: {} }) })
      expect(renderedText(toolbar)).toContain('DSH 尚未就绪')
      statusStyle = slot.props.style
    }
    act(() => { slot.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
    expect(slot.findByType(ArkmeRichComposerInput)).toBe(before)
    expect(slot.findByType('footer').props.style.visibility).toBeUndefined()
    expect(slot.findByType('footer').props.inert).toBeUndefined()
    // The mounted composer, including its contextual info row, is the sole height owner.
    expect(selectionStyle).toEqual(beforeStyle)
    expect(statusStyle).toEqual(beforeStyle)
    expect(slot.props.style).toEqual(beforeStyle)
    if (!snapshot) expect(noticeInToolbar).toBe(true)
  })

  it.each([target, group].flatMap(selected => [false, true].map(restricted => ({ selected, restricted }))))(
    'keeps existing $selected.kind reactions mounted while selecting (restricted=$restricted)', async ({ selected, restricted }) => {
      vi.useFakeTimers()
      reactionPreview.setScope(undefined)
      activeSource = selected
      arkmeUi.selectSource(selected)
      const previousCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation, params, signal) => operation === 'reactions' && params?.action === 'query'
        ? { items: params.targets.map((target: { id: string }) => ({ target_id: target.id,
          mine: { revision: 1, selections: [{ key: 'received', expression: { text: '收到' }, at: 1 }] },
          groups: [{ key: 'received', expression: { text: '收到' }, count: 2, actors: [{ userId: 99, displayName: '表态者' }] }],
          has_more: false, actors_visible: !restricted, private: restricted })) }
        : previousCall(operation, params, signal))
      try {
        const menu = await openMessageContextMenu({ itemUid: 'selected-reactions', messageActionRef: 'reaction-ref',
          senderName: 'Peer', isMe: false, sendAtMillis: 1, textContent: '保留已有表态', status: 1 })
        await act(async () => { await vi.advanceTimersByTimeAsync(40) })
        const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'selected-reactions' })
        const reactions = row.findByProps({ 'data-arkme-message-reactions': true })
        const beforeText = renderedText(reactions)
        const beforeButtons = reactions.findAllByType('button').map(node => ({ node, label: node.props['aria-label'], disabled: node.props.disabled }))
        expect(reactions.findByProps({ 'aria-label': '取消我的收到' }).props.disabled).toBe(restricted)
        expect(reactions.findAllByProps({ 'aria-label': '继续表态' })).toHaveLength(restricted ? 0 : 1)
        expect(beforeText.includes('表态者')).toBe(!restricted)
        act(() => { menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
          .some(span => span.children.includes('多选')))!.props.onClick() })
        expect(row.findByProps({ 'data-arkme-message-reactions': true })).toBe(reactions)
        expect(renderedText(reactions)).toBe(beforeText)
        expect(reactions.findAllByType('button').map(node => ({ node, label: node.props['aria-label'], disabled: node.props.disabled }))).toEqual(beforeButtons)
        expect(row.findAllByProps({ 'aria-label': '表态' })).toHaveLength(0)
        const queryCount = mocks.callArkme.mock.calls.filter(([operation, params]) => operation === 'reactions' && params?.action === 'query').length
        await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
        expect(mocks.callArkme.mock.calls.filter(([operation, params]) => operation === 'reactions' && params?.action === 'query')).toHaveLength(queryCount)
        for (const { node } of beforeButtons) {
          const event = { target: node, preventDefault: vi.fn(), stopPropagation: vi.fn() }
          const wasSelected = row.findByProps({ 'data-arkme-select-check': 'true' }).props['aria-checked']
          act(() => { row.props.onClickCapture(event) })
          expect(event.preventDefault).toHaveBeenCalledOnce()
          expect(event.stopPropagation).toHaveBeenCalledOnce()
          expect(row.findByProps({ 'data-arkme-select-check': 'true' }).props['aria-checked']).toBe(!wasSelected)
        }
        expect(mocks.callArkme.mock.calls.some(([operation, params]) => operation === 'reactions' && params?.action === 'set')).toBe(false)
        act(() => { renderer!.root.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
        expect(row.findByProps({ 'data-arkme-message-reactions': true })).toBe(reactions)
        expect(renderedText(reactions)).toBe(beforeText)
        expect(reactions.findByProps({ 'aria-label': '取消我的收到' }).props.disabled).toBe(restricted)
      } finally {
        await act(async () => { renderer?.unmount() })
        renderer = undefined
        reactionPreview.setScope(undefined)
        vi.useRealTimers()
      }
    })

  it('exits at the newly visible message after scrolling away from the initial selection', async () => {
    let measuring = false
    const body = {
      scrollTop: 500, scrollHeight: 3000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 100, bottom: 700 }),
      querySelectorAll: () => {
        if (!measuring) return []
        const selecting = renderer!.root.findAllByProps({ 'aria-label': '退出多选' }).length > 0
        return ['original', 'reading'].map((id, index) => {
          const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': id })
          const top = 720 + index * 340 + (selecting ? (index + 1) * 120 : 0) - body.scrollTop
          return {
            dataset: { arkmeConversationRow: row.props['data-arkme-conversation-row'] },
            getBoundingClientRect: () => ({ top, bottom: top + 60 }),
          }
        })
      },
      scrollTo: vi.fn(),
    }
    const item = { itemUid: 'original', messageActionRef: 'select-ref', senderName: 'Peer',
      isMe: false, sendAtMillis: 1, textContent: 'Original', status: 1 }
    await enterMessageSelectMode(item, [{ ...item, itemUid: 'reading', sendAtMillis: 2 }], body, () => {
      measuring = true
      body.scrollTop = 500
    })
    body.scrollTop = 920
    const before = body.querySelectorAll()[1]!.getBoundingClientRect().top
    act(() => { renderer!.root.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
    expect(body.scrollTop).toBe(680)
    expect(body.querySelectorAll()[1]!.getBoundingClientRect().top).toBe(before)
    measuring = false
  })

  it('omits the current topic label while keeping an actual child topic visible', () => {
    const current = { ...sendToSelf, kind: 'topic' as const, sourceRef: 'topic-parent',
      topicHierarchyKey: 'topic-parent-key', displayName: '产品' }
    const child = { ...current, sourceRef: 'topic-child', topicHierarchyKey: 'topic-child-key', displayName: '设计' }
    const sameTopicItem = { itemUid: 'same', senderName: '我', isMe: true, sendAtMillis: 1,
      textContent: '无子主题', status: 1, selfTopic: { topicHierarchyKey: current.topicHierarchyKey } }
    const childTopicItem = { ...sameTopicItem, itemUid: 'child', selfTopic: { topicHierarchyKey: child.topicHierarchyKey } }
    expect(arkmeTimelineSelfTopicPresentation(sameTopicItem, current, [current, child])).toBeUndefined()
    expect(arkmeTimelineSelfTopicPresentation(childTopicItem, current, [current, child])?.topic).toBe(child)
    expect(arkmeTimelineSelfTopicPresentation(sameTopicItem, sendToSelf, [current, child])?.topic).toBe(current)
  })

  it.each(['send_to_self', 'default_category', 'topic'] as const)('assigns only the right-clicked record in %s through the shared picker', async kind => {
    activeSource = kind === 'send_to_self' ? sendToSelf : { ...sendToSelf, kind,
      sourceRef: `source-${kind}`, sourceKey: `${kind}:current`,
      ...(kind === 'topic' ? { topicHierarchyKey: 'current-topic-key' } : {}) }
    arkmeUi.selectSource(activeSource)
    const topic = { ...sendToSelf, sourceRef: 'topic-work', sourceKey: 'topic:work', topicHierarchyKey: 'topic-work-key', kind: 'topic' as const, displayName: '工作' }
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf, topic], hasMore: false }
      if (operation === 'source.record-topic.assign') return { movedRecordUids: ['clicked'], projectionRefreshPending: true }
      return await previous(operation, params, signal)
    })
    const anchor = { isConnected: true, focus: vi.fn(), getBoundingClientRect: () => ({ left: 100, top: 140, bottom: 180, width: 200, height: 40 }) } as unknown as HTMLElement
    const item = { itemUid: 'clicked', recordTopicAssignmentRef: 'clicked-assignment',
      // Ownership comes from the assignment capability, not the display author or forwarding capability.
      senderName: '原作者', isMe: false, sendAtMillis: 8, textContent: '内容', status: 1,
      selfTopic: { topicHierarchyKey: 'topic-work-key' }, recordTopicAssignmentTopicKey: 'actual-other-topic' }
    const menu = await openMessageContextMenu(item, [{ ...item, itemUid: 'untouched', recordTopicAssignmentRef: 'untouched-assignment', sendAtMillis: 9 }], undefined, anchor)
    const entries = menu.findAllByProps({ role: 'menuitem' })
    const assignmentIndex = entries.findIndex(button => button.props['aria-label'] === '指定主题')
    expect(entries[assignmentIndex]!.props.disabled).toBe(false)
    expect(entries[assignmentIndex + 1]!.findAllByType('span').some(span => span.children.includes('多选'))).toBe(true)
    await act(async () => { entries[assignmentIndex]!.props.onClick() })
    expect(renderer!.root.findAllByProps({ 'aria-label': '消息操作' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    const picker = renderer!.root.findByType(ArkmeRecordTopicAssignmentDialog)
    expect(picker.props.assignmentRefs).toEqual(['clicked-assignment'])
    expect(picker.props.anchor).toBe(anchor)
    expect(picker.props.currentTopicKey).toBe(kind === 'topic' ? 'current-topic-key' : 'actual-other-topic')
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定到工作' }).props.onClick({ stopPropagation: vi.fn() }) })
    const writes = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-topic.assign')
    expect(writes).toHaveLength(1)
    expect(writes[0]![1]).toEqual({ sourceRef: activeSource.sourceRef, assignmentRefs: ['clicked-assignment'], targetSourceRef: topic.sourceRef })
    expect(renderer!.root.findAllByType(ArkmeRecordTopicAssignmentDialog)).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'untouched' })).toHaveLength(1)
  })

  it('cancels single-record topic assignment without writes or entering multi-select', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const menu = await openMessageContextMenu({ itemUid: 'cancel-single', recordTopicAssignmentRef: 'assignment',
      senderName: '我', isMe: true, sendAtMillis: 8, textContent: '内容', status: 1 })
    await act(async () => { menu.findByProps({ 'aria-label': '指定主题' }).props.onClick() })
    await act(async () => { renderer!.root.findByType(ArkmeRecordTopicAssignmentDialog).props.onCancel() })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-topic.assign')).toHaveLength(0)
    expect(renderer!.root.findAllByType(ArkmeRecordTopicAssignmentDialog)).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'cancel-single' })).toHaveLength(1)
  })

  it('includes the assignment row when placing a self context menu near the bottom edge', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    await openMessageContextMenu({ itemUid: 'bottom-record', recordTopicAssignmentRef: 'assignment',
      senderName: '我', isMe: true, sendAtMillis: 8, templateKind: 1, textContent: '内容', status: 1 })
    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'bottom-record' })
    act(() => { row.findByProps({ 'data-arkme-message-direction': 'self' }).props.onContextMenu({
      preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 950, clientY: 715,
    }) })
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    expect(menu.findAllByProps({ 'aria-label': '指定主题' })).toHaveLength(1)
    const adapter = renderer!.root.findAllByType(ArkmeActionMenu).find(node => node.props.label === '消息操作')!
    expect(adapter.props.point).toEqual({ x: 950, y: 715 })
    // Viewport fitting is owned and verified by the real native Menu DOM tests.
    expect(menu.props.style).toBeUndefined()
  })

  it.each([false, true])('disables single-record assignment without its capability regardless of author: %s', async isMe => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const menu = await openMessageContextMenu({ itemUid: 'missing-capability', messageActionRef: 'forward-only',
      senderName: '用户', isMe, sendAtMillis: 8, textContent: '内容', status: 1 })
    const button = menu.findByProps({ 'aria-label': '指定主题' })
    expect(button.props.disabled).toBe(true)
    // Also guard the handler, so stale/synthetic invocations cannot bypass the capability.
    await act(async () => { button.props.onClick({ currentTarget: {} }) })
    expect(renderer!.root.findAllByType(ArkmeRecordTopicAssignmentDialog)).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-topic.assign')).toHaveLength(0)
  })

  it.each([target, group])('omits personal topic assignment from $kind context menus', async chat => {
    activeSource = chat
    arkmeUi.selectSource(chat)
    const menu = await openMessageContextMenu({ itemUid: 'chat-record', messageActionRef: 'forward-ref',
      senderName: '我', isMe: true, sendAtMillis: 8, textContent: '内容', status: 1 })
    expect(menu.findAllByProps({ 'aria-label': '指定主题' })).toHaveLength(0)
  })

  it.each([false, true])('assigns selected self Records without confusing display and membership: %s', async staleDisplay => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const topic = { ...sendToSelf, sourceRef: 'topic-work', sourceKey: 'topic:work', topicHierarchyKey: 'topic-work-key', kind: 'topic' as const, displayName: '工作' }
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf, topic], hasMore: false }
      if (operation === 'topic.candidates') return { items: [topic], hasMore: false }
      if (operation === 'source.record-topic.assign') return { movedRecordUids: ['selected-self'], projectionRefreshPending: true }
      return await previous(operation, params, signal)
    })
    await enterMessageSelectMode({ itemUid: 'selected-self', messageActionRef: 'forward-ref', recordTopicAssignmentRef: 'assignment-ref',
      ...(staleDisplay ? { selfTopic: { topicHierarchyKey: topic.topicHierarchyKey }, recordTopicAssignmentTopicKey: 'actual-other-topic' } : {}),
      senderName: '我', isMe: true, sendAtMillis: 8, title: '', textContent: '内容', status: 1 })
    const readsBefore = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.timeline').length
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.onClick({ currentTarget: undefined }) })
    expect(renderer!.root.findByProps({ 'aria-labelledby': 'arkme-record-topic-assignment-title' })).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定到工作' }).props.onClick({ stopPropagation: vi.fn() }) })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.record-topic.assign', {
      sourceRef: 'source-self', assignmentRefs: ['assignment-ref'], targetSourceRef: 'topic-work',
    }, expect.any(AbortSignal))
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.forward-messages')).toBe(false)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-record-topic-assignment-title' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.timeline').length).toBeGreaterThan(readsBefore)
  })

  it.each(['same', 'different', 'missing', 'unclassified'])('only treats a complete common membership as current: %s', async scenario => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const topic = { ...sendToSelf, kind: 'topic' as const, sourceRef: 'target-topic', topicHierarchyKey: 'target-key', displayName: '工作' }
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list') return { items: [sendToSelf, topic], hasMore: false }
      if (operation === 'topic.candidates') return { items: [topic], hasMore: false }
      if (operation === 'source.record-topic.assign') return { movedRecordUids: ['second'], projectionRefreshPending: false }
      return await previous(operation, params, signal)
    })
    const item = { itemUid: 'first', recordTopicAssignmentRef: 'first-ref', recordTopicAssignmentTopicKey: 'target-key',
      senderName: '我', isMe: true, sendAtMillis: 8, title: '', textContent: '正文', status: 1 }
    const { recordTopicAssignmentTopicKey: _key, ...second } = { ...item, itemUid: 'second', recordTopicAssignmentRef: 'second-ref' }
    await enterMessageSelectMode(item, [{ ...second,
      ...(scenario === 'same' ? { recordTopicAssignmentTopicKey: 'target-key' } : scenario === 'different' ? { recordTopicAssignmentTopicKey: 'other-key' } : {}),
      ...(scenario === 'missing' ? { selfTopic: { topicHierarchyKey: 'target-key' } } : {}),
    }])
    await act(async () => renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'second' }).findByProps({ role: 'checkbox' }).props.onClick({ stopPropagation: vi.fn() }))
    await act(async () => renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.onClick({ currentTarget: undefined }))
    await act(async () => renderer!.root.findByProps({ 'aria-label': '指定到工作' }).props.onClick({ stopPropagation: vi.fn() }))
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-topic.assign')).toHaveLength(scenario === 'same' ? 0 : 1)
    if (scenario === 'same') expect(JSON.stringify(renderer!.toJSON())).toContain('已在当前主题中！')
  })

  it.each(['single', 'bulk'].flatMap(entry => ['moved', 'same', 'unknown'].map(outcome => [entry, outcome])))('reconciles a just-sent topic record after %s assignment: %s', async (entry, outcome) => {
    const currentTopic = { ...sendToSelf, sourceRef: 'current-topic', sourceKey: 'topic:current',
      topicHierarchyKey: 'current-key', kind: 'topic' as const, displayName: '当前主题' }
    const destination = { ...currentTopic, sourceRef: 'destination', sourceKey: 'topic:destination',
      topicHierarchyKey: 'destination-key', displayName: '目标主题' }
    activeSource = currentTopic
    arkmeUi.selectSource(currentTopic)
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf, currentTopic, destination], hasMore: false }
      if (operation === 'source.timeline') return { source: currentTopic, items: [], hasMore: false }
      if (operation === 'source.send-text') return { sourceRef: currentTopic.sourceRef, itemUid: 'record-new', status: 1,
        localState: 'synced', messageActionRef: 'forward-reference', recordTopicAssignmentRef: 'membership-reference' }
      if (operation === 'topic.candidates') return { items: [currentTopic, destination], hasMore: false }
      if (operation === 'source.record-topic.assign') {
        if (outcome === 'unknown') throw new Error('请求结果暂时无法确认')
        return { movedRecordUids: outcome === 'moved' ? ['record-new'] : [], projectionRefreshPending: outcome === 'moved' }
      }
      return await previous(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
      })
    })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('刚发出的记录') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'record-new' })
    await act(async () => { row.findByProps({ 'data-arkme-message-direction': 'self' }).props.onContextMenu({
      preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180,
    }) })
    if (entry === 'bulk') await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAllByProps({ role: 'menuitem' })
        .find(button => button.findAllByType('span').some(span => span.children.includes('多选')))!.props.onClick()
    })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.onClick({ currentTarget: undefined }) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': `指定到${outcome === 'same' ? '当前主题' : '目标主题'}` }).props.onClick({ stopPropagation: vi.fn() }) })
    if (outcome === 'unknown') {
      const refresh = renderer!.root.findAllByType('button').find(button => button.children.includes('刷新核对'))!
      await act(async () => { refresh.props.onClick() })
      expect(renderer!.root.findAllByProps({ 'aria-label': '退出多选' })).toHaveLength(0)
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(outcome === 'moved' ? 0 : 1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.record-topic.assign')).toHaveLength(outcome === 'same' ? 0 : 1)
  })

  it.each([false, true])('keeps membership and forwarding capabilities separate for mixed selections: %s', async mixed => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf], hasMore: false }
      return await previous(operation, params, signal)
    })
    await enterMessageSelectMode({ itemUid: 'owned', recordTopicAssignmentRef: 'assignment-only',
      senderName: '原作者', isMe: false, sendAtMillis: 8, title: '', textContent: '内容', status: 1 },
    mixed ? [{ itemUid: 'forwardable', messageActionRef: 'forward-ref', recordTopicAssignmentRef: 'assignment-ref',
      senderName: '我', isMe: true, sendAtMillis: 9, title: '', textContent: '可转发内容', status: 1 }] : [])
    if (mixed) await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'forwardable' }).findByProps({ role: 'checkbox' }).props.onClick({ stopPropagation: vi.fn() })
    })
    expect(renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.disabled).toBe(false)
    const toolbar = renderer!.root.findByProps({ role: 'toolbar' })
    for (const label of ['复制链接', '转发']) {
      const button = toolbar.findAllByType('button').find(node => node.findAllByType('span').some(span => span.children.includes(label)))!
      expect(button.props.disabled).toBe(true)
      await act(async () => { button.props.onClick({ currentTarget: {} }) })
    }
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.message-copy-link' || op === 'source.forward-messages')).toBe(false)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it.each(['single', 'bulk'].flatMap(entry => ['source', 'account'].map(change => [entry, change])))('keeps an in-flight %s assignment on source switch but aborts on account switch: %s', async (entry, change) => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const topic = { ...sendToSelf, sourceRef: 'topic-work', sourceKey: 'topic:work', topicHierarchyKey: 'topic-work-key', kind: 'topic' as const, displayName: '工作' }
    const pending = deferred<{ movedRecordUids: string[]; projectionRefreshPending: boolean }>()
    let writeSignal: AbortSignal | undefined
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf, topic], hasMore: false }
      if (operation === 'topic.candidates') return { items: [topic], hasMore: false }
      if (operation === 'source.record-topic.assign') { writeSignal = signal; return await pending.promise }
      return await previous(operation, params, signal)
    })
    await (entry === 'single' ? openMessageContextMenu : enterMessageSelectMode)({ itemUid: 'selected-self', messageActionRef: 'forward-ref', recordTopicAssignmentRef: 'assignment-ref',
      senderName: '我', isMe: true, sendAtMillis: 8, title: '', textContent: '内容', status: 1 })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.onClick({ currentTarget: undefined }) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '指定到工作' }).props.onClick({ stopPropagation: vi.fn() }) })
    await act(async () => {
      if (change === 'account') arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
      else { activeSource = target; arkmeUi.selectSource(target) }
    })
    expect(writeSignal?.aborted).toBe(change === 'account')
    await act(async () => { pending.resolve({ movedRecordUids: ['selected-self'], projectionRefreshPending: false }) })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-record-topic-assignment-title' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('已指定主题')
  })

  it.each([false, true])('disables self assignment for unowned or missing membership evidence: %s', async isMe => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    const previous = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return { items: [sendToSelf], hasMore: false }
      return await previous(operation, params, signal)
    })
    await enterMessageSelectMode({ itemUid: 'selected-self', messageActionRef: 'forward-ref',
      senderName: '用户', isMe, sendAtMillis: 8, title: '', textContent: '内容', status: 1 })
    expect(renderer!.root.findByProps({ 'aria-label': '指定主题' }).props.disabled).toBe(true)
  })

  it('keeps personal topic assignment out of chat multi-select', async () => {
    await enterMessageSelectMode({ itemUid: 'chat-record', messageActionRef: 'forward-ref',
      senderName: '我', isMe: true, sendAtMillis: 8, title: '', textContent: '内容', status: 1 })
    expect(renderer!.root.findAllByProps({ 'aria-label': '指定主题' })).toHaveLength(0)
  })

  it('anchors the themed multi-select control to the avatar top and renders exit as a standard toolbar action', async () => {
    await enterMessageSelectMode({
      itemUid: 'select-source', messageActionRef: 'opaque-select-action',
      senderName: '狗才', isMe: true, sendAtMillis: 1, title: '',
      textContent: '这是一条用于验证多选圆点锚定头像而不是整条长消息中心的长文本。'.repeat(12), status: 1,
    }, [{ itemUid: 'select-source-next', senderName: '狗才', isMe: true, sendAtMillis: 2, textContent: '下一条消息', status: 1 }])

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'select-source' })
    expect(row.props.style).toMatchObject({
      display: 'grid',
      gridTemplateColumns: '32px minmax(0, 1fr)',
      alignItems: 'start',
      marginBottom: 18,
    })
    expect(row.props.style.justifyContent).toBeUndefined()
    const checkbox = row.findByProps({ role: 'checkbox' })
    expect(checkbox.props['data-arkme-selection-anchor']).toBe('avatar')
    expect(checkbox.props.style.position).toBeUndefined()
    expect(checkbox.props.style).toMatchObject({ width: 32, height: 32, marginTop: 1 })
    const avatar = row.findByProps({ 'data-arkme-message-avatar': 'true' })
    expect(checkbox.props.style.marginTop + checkbox.props.style.height / 2).toBe(avatar.props.style.height / 2)
    const circle = checkbox.findByType('span')
    expect(circle.props.style).toMatchObject({
      borderColor: arkmeTheme.accent,
      background: arkmeTheme.accent,
      color: arkmeTheme.foreground,
    })

    const toolbar = renderer!.root.findByProps({ role: 'toolbar' })
    const exit = toolbar.findByProps({ 'aria-label': '退出多选' })
    const exitParts = exit.findAllByType('span')
    expect(exit.props.style).toMatchObject({ flexDirection: 'column', alignItems: 'center' })
    expect(exitParts[0]!.props.style.background).toBe(arkmeTheme.elevated)
    expect(exitParts[1]!.children).toEqual(['退出多选'])
    expect(exit.findByType('svg').props.width).toBe(18)
  })

  it('does not expose preparing during message selection', async () => {
    await enterMessageSelectMode({ itemUid: 'selected', messageActionRef: 'select-ref',
      senderName: '朋友', isMe: false, sendAtMillis: 8, title: '', textContent: '消息', status: 1 })
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: target.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    const accessory = renderer!.root.findByProps({ 'data-arkme-conversation-end-accessory': true })
    expect(accessory.props['aria-hidden']).toBe(true)
    expect(accessory.props.style.visibility).toBe('hidden')
    expect(accessory.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)
    act(() => { renderer!.root.findByProps({ 'aria-label': '退出多选' }).props.onClick({ currentTarget: {} }) })
    expect(accessory.props['aria-hidden']).toBeUndefined()
    expect(accessory.props.style.visibility).toBe('visible')
  })

  it.each([
    {
      label: '自己的短文本',
      item: {
        itemUid: 'select-own-short', messageActionRef: 'opaque-own-short-action',
        senderName: '狗才', isMe: true, sendAtMillis: 1, title: '', textContent: '短消息', status: 1,
      } satisfies ArkmeTimelineItem,
    },
    {
      label: '他人的短文本',
      item: {
        itemUid: 'select-other-short', messageActionRef: 'opaque-other-short-action',
        senderName: '朋友', isMe: false, sendAtMillis: 1, title: '', textContent: '收到', status: 1,
      } satisfies ArkmeTimelineItem,
    },
    {
      label: '自己的图片',
      item: {
        itemUid: 'select-own-image', messageActionRef: 'opaque-own-image-action',
        senderName: '狗才', isMe: true, sendAtMillis: 1, title: '', textContent: '', status: 1,
        contentBlocks: [{
          kind: 'image', mediaRef: 'opaque-image-ref', fileName: '示例图片.png', mimeType: 'image/png', size: 128, sortOrder: 0,
        }],
      } satisfies ArkmeTimelineItem,
    },
  ])('keeps $label on the avatar selection contract', async ({ item }) => {
    await enterMessageSelectMode(item)

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': item.itemUid })
    expect(row.props.style).toMatchObject({
      display: 'grid',
      gridTemplateColumns: '32px minmax(0, 1fr)',
      alignItems: 'start',
    })
    expect(row.findByProps({ role: 'checkbox' }).props['data-arkme-selection-anchor']).toBe('avatar')
    expect(row.findByProps({ 'data-arkme-message-avatar': 'true' })).toBeDefined()
  })

  it('reserves symmetric selection rails so an avatarless shared recording stays centered without overlap', async () => {
    const item: ArkmeTimelineItem = {
      itemUid: 'select-shared-recording', messageActionRef: 'opaque-shared-recording-action',
      senderName: '朋友', isMe: false, sendAtMillis: 1, title: '', textContent: '', status: 1,
      sharedRecording: {
        sourceDigest: 'digest-select', detailRef: 'detail-select', sharedByUserId: 12,
        sharedAtMillis: 1, displayAtMillis: 1, endAtMillis: 60_001,
        timeRangeText: '10:00 - 10:01', title: '项目沟通', summary: '确认了下一步安排。',
        transcriptAvailable: true, participants: [{ refUserId: 12, displayName: '朋友', role: 1 }],
      },
    }
    await enterMessageSelectMode(item, [{ itemUid: 'select-shared-recording-next', senderName: '朋友', isMe: false, sendAtMillis: 2, textContent: '下一条消息', status: 1 }])

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': item.itemUid })
    expect(row.props.style).toMatchObject({
      display: 'grid',
      gridTemplateColumns: '42px minmax(0, 1fr) 42px',
      alignItems: 'center',
      marginBottom: 42,
    })
    expect(row.props.style.position).toBeUndefined()
    expect(row.props.style.justifyContent).toBeUndefined()
    const checkbox = row.findByProps({ role: 'checkbox' })
    expect(checkbox.props['data-arkme-selection-anchor']).toBe('card-center')
    expect(checkbox.props.style).toMatchObject({ justifySelf: 'center', width: 32, height: 32 })
    expect(checkbox.props.style.position).toBeUndefined()
    expect(row.findAllByProps({ 'data-arkme-message-avatar': 'true' })).toHaveLength(0)
    expect(row.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
    const messageLine = row.find(node => node.type === 'div' && node.props.style?.width === 'min(600px, 100%)')
    expect(messageLine.props.style).toMatchObject({
      gridColumn: '2', minWidth: 0, justifySelf: 'center', justifyContent: 'center', marginBottom: 0,
    })
  })

  it('uses the existing recording title row when the card has no personal avatar', async () => {
    activeSource = group
    arkmeUi.selectSource(group)
    timeline = [{ itemUid: 'represented-recording', senderName: '本人', isMe: true,
      sendAtMillis: 1, title: '', textContent: '', status: 1,
      representation: { name: '接待', jotmoId: 'team', teamRef: 'sealed', membershipKind: 'member', membershipRevision: 3, groupJoinAt: 9 },
      sharedRecording: { sourceDigest: 'digest', sharedByUserId: 42, sharedAtMillis: 1,
        displayAtMillis: 1, endAtMillis: 60_001, timeRangeText: '10:00 - 10:01', title: '项目沟通', summary: '摘要',
        transcriptAvailable: true, participants: [] } }]
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'represented-recording' })
    expect(row.findAllByProps({ 'data-arkme-message-avatar': 'true' })).toHaveLength(0)
    expect(row.findAllByProps({ 'data-arkme-team-representation': 'marker' })).toHaveLength(0)
    expect(row.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
    const card = row.findByProps({ 'data-arkme-shared-recording-card': 'true' })
    expect(card.findAllByProps({ 'data-arkme-team-representation': 'label' })).toHaveLength(1)
  })

  it.each([false, true])('keeps accepted Team identity on the existing personal avatar extension=%s', async extension => {
    activeSource = group
    arkmeUi.selectSource(group)
    const representation = { name: '接待团队', jotmoId: 'team', teamRef: 'sealed-team', membershipKind: 'member' as const, membershipRevision: 3, groupJoinAt: 9 }
    timeline = ['接待团队', '设计团队'].map((name, index) => ({
      itemUid: `own-team-${index}`, senderName: '真实本人', isMe: true,
      sendAtMillis: index + 1, title: '', textContent: '代表发言', status: 1,
      representation: { ...representation, name },
      ...(extension ? { extensionParentRecordUid: 'parent', extensionParent: {
        itemUid: 'parent', senderName: '原作者', title: '', textContent: '原消息',
        recordOwnerUserId: 8, sequence: 1, sendAtMillis: 1,
      } } : {}),
    }))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    for (const [index, name] of ['接待团队', '设计团队'].entries()) {
      const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': `own-team-${index}` })
      expect(row.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
      expect(row.findAllByProps({ 'data-arkme-team-representation': 'label' })).toHaveLength(0)
      const markers = row.findAllByProps({ 'data-arkme-team-representation': 'marker' })
      expect(markers).toHaveLength(1)
      expect(markers[0]!.props.title).toContain(name)
      expect(row.findAllByProps({ 'data-arkme-message-avatar': 'true' })).toHaveLength(1)
    }
  })

  it('keeps per-message identity without adding a Team header or grouping rule', async () => {
    activeSource = group
    arkmeUi.selectSource(group)
    const representation = { name: '接待团队', jotmoId: 'team', teamRef: 'sealed-team', membershipKind: 'member' as const, membershipRevision: 3, groupJoinAt: 9 }
    const at = new Date(2026, 10, 2, 10).getTime()
    timeline = [
      { representation }, { representation: { ...representation, teamRef: 'another-randomized-ref' } },
      {}, { representation }, { representation, isMe: false, memberRef: 'other' },
      { representation, isMe: false, memberRef: 'other' },
      { representation, isMe: false, memberRef: 'someone-else' },
      { representation, sendAtMillis: at + 6 * 60_000 },
      { representation: { ...representation, jotmoId: 'design', name: '设计团队' }, sendAtMillis: at + 6 * 60_000 + 1 },
    ].map((extra, i) => ({ itemUid: `grouped-${i}`, senderName: '发言人', isMe: true,
      sendAtMillis: at + i, title: '', textContent: `正文${i}`, status: 1, ...extra }))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    for (const [index, markers] of [1, 1, 0, 1, 1, 1, 1, 1, 1].entries()) {
      const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': `grouped-${index}` })
      expect(row.findAllByProps({ 'data-arkme-team-representation': 'label' })).toHaveLength(0)
      expect(row.findAllByProps({ 'data-arkme-team-representation': 'marker' })).toHaveLength(markers)
      expect(renderedText(row)).toContain(`正文${index}`)
      if (index !== 2) expect(row.props['aria-description']).toContain('代表')
      expect(renderedText(row)).not.toContain('代表 · ')
    }
  })

  it('hides the own sender header but retains the original time inside the message bubble', async () => {
    timeline = [{
      itemUid: 'own-message-without-metadata', senderName: '狗才', isMe: true,
      sendAtMillis: 1, title: '', textContent: '自己的快记', status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'own-message-without-metadata' })
    expect(row.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
    const bubble = row.findByProps({ className: 'arkme-timed-bubble' })
    expect(bubble.findAllByType('time')).toHaveLength(1)
    expect(bubble.findByType('time').props.dateTime).toBe(new Date(1).toISOString())
  })

  it('hides the private-chat sender header but retains the original time inside the message bubble', async () => {
    timeline = [{
      itemUid: 'private-message-without-metadata', senderName: '1D3E', isMe: false,
      sendAtMillis: 1, title: '', textContent: '那我就不管了', status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'private-message-without-metadata' })
    expect(row.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
    const bubble = row.findByProps({ className: 'arkme-timed-bubble' })
    expect(bubble.findAllByType('time')).toHaveLength(1)
    expect(bubble.findByType('time').props.dateTime).toBe(new Date(1).toISOString())
  })

  it.each([0, 500])('preserves long drafts while forwarding with distance %s from bottom', async distance => {
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'files.send.tasks') return []
      return original(operation, params, signal)
    })
    const body = {
      scrollTop: 1400 - distance, scrollHeight: 2000, clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => [], scrollTo: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }
    const draft = '未发送的长草稿\n'.repeat(500)
    const dialog = await openForwardPicker('原始消息', body, draft)
    body.scrollTop = 1400 - distance
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    const search = renderer!.root.findByProps({ 'aria-label': '搜索转发对象' })
    for (let length = 1; length <= 150; length++) {
      act(() => { search.props.onChange({ currentTarget: { value: '1'.repeat(length) } }) })
    }
    act(() => { search.props.onChange({ currentTarget: { value: '' } }) })
    act(() => { dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')[0]!.props.onClick() })
    const comment = renderer!.root.findByProps({ 'aria-label': '转发附言' })
    for (let length = 1; length <= 150; length++) {
      act(() => { comment.props.onChange({ currentTarget: { value: '1'.repeat(length) } }) })
    }
    const note = '1'.repeat(150) + '\n第二行附言'
    act(() => { comment.props.onChange({ currentTarget: { value: note } }) })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe(draft)
    expect(renderer!.root.findByProps({ 'aria-label': '发送转发' }).props.disabled).toBe(false)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.forward-messages')).toHaveLength(0)
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.forward-messages')
    expect(sends).toHaveLength(1)
    expect(sends[0]![1]).toMatchObject({ actionRefs: ['opaque-forward-action'], commentText: note })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe(draft)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    expect(timeline[0]!.textContent).toBe('原始消息')
  })

  it('opens a selectable self target without browsing personal topics', async () => {
    const dialog = await openForwardPicker()
    const row = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('发给自己'))[0]!
    expect(row).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([operation, params]) => operation === 'sources.list' && params?.directory === 'send_to_self')).toBe(false)
    act(() => { row.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.find(([operation]) => operation === 'source.forward-messages')?.[1]).toMatchObject({ targetSourceRef: sendToSelf.sourceRef })
  })

  it('submits only once when send is activated twice before React commits', async () => {
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    const send = dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick
    await act(async () => { send(); send() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(1)
  })

  it('does not block a new account or close its picker when an old forward completes', async () => {
    const pending = deferred<unknown>()
    const nextPending = deferred<unknown>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile.refresh') return { profile: { userId: arkmeAuthStore.getSnapshot().auth?.userId, contact: { phoneMasked: '138****0000' } } }
      if (operation === 'source.forward-messages') return ++attempts === 1 ? pending.promise : nextPending.promise
      return baseCall(operation, params)
    })
    const first = await openForwardPicker()
    act(() => { first.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => { first.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 43 })
      arkmeChatDirectory.activateAccount('test:43')
      arkmeChatDirectory.publish([target, other])
      arkmeUi.selectSource(target)
    })
    const second = await openMountedForwardPicker()
    act(() => { second.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => { second.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(attempts).toBe(2)
    await act(async () => { pending.resolve({ status: 1 }) })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(1)
    expect(second.findByProps({ 'aria-label': '转发中' }).props.disabled).toBe(true)
    await act(async () => { nextPending.resolve({ sourceRef: other.sourceRef, itemUid: 'accepted-next-account', status: 1, localState: 'synced' }) })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('allows retrying after a rejected forward submission', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.forward-messages' && ++attempts === 1) throw new Error('拒绝发送')
      return baseCall(operation, params)
    })
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(renderedText(dialog)).toContain('拒绝发送')
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(2)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('allows forwarding to a cached chat while the personal directory is pending', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    const pending = deferred<{ items: ArkmeSourceItem[]; hasMore: boolean }>()
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return pending.promise.then(page => page.items[0])
      return baseCall(operation, params)
    })
    const dialog = await openForwardPicker()
    const recipient = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    expect(recipient).toBeDefined()
    act(() => { recipient.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(1)
    await act(async () => { pending.resolve({ items: [sendToSelf], hasMore: false }) })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('keeps chat forwarding usable after the personal directory fails', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') throw new Error('个人目录不可用')
      return baseCall(operation, params)
    })
    const dialog = await openForwardPicker()
    expect(dialog.findAllByProps({ 'aria-label': '发给自己暂不可用' })).toHaveLength(1)
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.[1]).toMatchObject({ targetSourceRef: other.sourceRef })
  })

  it('retains usable forward targets when the root directory refresh fails', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.list' && params?.directory === 'root') throw new Error('目录暂时不可用')
      if (operation === 'sources.self-target') return sendToSelf
      return baseCall(operation, params)
    })
    const dialog = await openForwardPicker()
    expect(dialog.findAllByProps({ 'aria-label': '转发对象列表' })).toHaveLength(1)
    const recipient = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    expect(recipient).toBeDefined()
    act(() => { recipient.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(1)
  })

  it('keeps selected chat identity and submits its latest access reference after a directory update', async () => {
    const dialog = await openForwardPicker()
    const recipient = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    act(() => { recipient.props.onClick() })
    await act(async () => { arkmeChatDirectory.upsert({ ...other, sourceRef: 'renewed-other-access', activeAtMillis: 100, isPinned: true }) })
    const refreshed = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    expect(refreshed.props['aria-pressed']).toBe(true)
    expect(refreshed.findAllByProps({ 'aria-label': '已置顶' })).toHaveLength(1)
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.[1]).toMatchObject({ targetSourceRef: 'renewed-other-access' })
  })

  it('keeps a selected target when new pinned rows move it past the display limit', async () => {
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => {
      arkmeChatDirectory.upsertMany(Array.from({ length: 90 }, (_, index) => ({
        ...target, sourceRef: `extra-${index}`, sourceKey: `chat:extra-${index}`,
        displayName: `新增会话${index}`, isPinned: true, activeAtMillis: 100 + index,
      })))
    })
    const selected = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    expect(selected.props['aria-pressed']).toBe(true)
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')[0]?.[1])
      .toMatchObject({ targetSourceRef: other.sourceRef })
  })

  it('checks a clicked forward recipient immediately without waiting for an online admission read', async () => {
    const admission = deferred<{ canSend: boolean }>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.direct-message-admission') return admission.promise
      const result = await baseCall(operation, params)
      return operation === 'sources.list' && params?.directory === 'root'
        ? { ...result, items: result.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) } : result
    })
    const dialog = await openForwardPicker()
    const recipient = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    try {
      act(() => { recipient.props.onClick() })
      expect(recipient.props['aria-pressed']).toBe(true)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'chat.direct-message-admission')).toHaveLength(0)
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.forward-messages')).toHaveLength(0)
      act(() => { recipient.props.onClick() })
      expect(recipient.props['aria-pressed']).toBe(false)
    } finally { await act(async () => { admission.resolve({ canSend: true }) }) }
  })

  it('ignores a denied recipient check after closing the picker', async () => {
    const admission = deferred<{ canSend: boolean; state: 'refused_by_counterpart' }>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.direct-message-admission') return admission.promise
      const value = await baseCall(operation, params)
      return operation === 'sources.list' && params?.directory === 'root'
        ? { ...value, items: value.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) } : value
    })
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    act(() => { dialog.findByType('header').findByProps({ 'aria-label': '关闭转发对象选择' }).props.onClick() })
    const sourceBefore = arkmeUi.getSnapshot().selectedSource?.sourceRef
    await act(async () => { admission.resolve({ canSend: false, state: 'refused_by_counterpart' }) })
    // Unrelated resource loading indicators may settle while the promise resolves.
    // The closed picker must remain closed and must not send or navigate.
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(0)
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(sourceBefore)
  })

  it('does not select a removed target when its admission check finishes late', async () => {
    const pending = deferred<{ canSend: boolean }>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.direct-message-admission') return pending.promise
      const result = await baseCall(operation, params)
      return operation === 'sources.list' && params?.directory === 'root'
        ? { ...result, items: result.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) } : result
    })
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    act(() => { arkmeChatDirectory.publish([target]) })
    await act(async () => { pending.resolve({ canSend: true }) })
    expect(dialog.findAllByType('footer')).toHaveLength(0)
  })

  it('caps same-frame recipient selections at five without blocking their send', async () => {
    const dialog = await openForwardPicker()
    act(() => { arkmeChatDirectory.upsertMany(Array.from({ length: 6 }, (_, index) => ({
      ...other, sourceRef: `limit-ref-${index}`, sourceKey: `chat:limit-${index}`, displayName: `限额会话${index}`,
    }))) })
    const candidates = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('限额会话'))
    act(() => { for (const candidate of candidates) candidate.props.onClick() })
    expect(dialog.findAllByProps({ 'aria-pressed': true })).toHaveLength(5)
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(5)
  })

  it('keeps a selected recipient when search hides it', async () => {
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    act(() => { dialog.findByProps({ 'aria-label': '搜索转发对象' }).props.onChange({ currentTarget: { value: '不匹配任何会话' } }) })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.find(([operation]) => operation === 'source.forward-messages')?.[1]).toMatchObject({ targetSourceRef: other.sourceRef })
  })

  it('keeps a pending recipient selection when directory metadata updates', async () => {
    const admission = deferred<{ canSend: boolean }>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'chat.direct-message-admission') return admission.promise
      const value = await baseCall(operation, params)
      return operation === 'sources.list' && params?.directory === 'root'
        ? { ...value, items: value.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) } : value
    })
    const dialog = await openForwardPicker()
    act(() => { dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!.props.onClick() })
    await act(async () => { arkmeChatDirectory.upsert({ ...other, latestPreview: '新预览', activeAtMillis: 101 }) })
    await act(async () => { admission.resolve({ canSend: true }) })
    const selected = dialog.findAll(node => node.type === 'button' && renderedText(node).includes('其他会话'))[0]!
    expect(selected.props['aria-pressed']).toBe(true)
  })

  it('orders forward targets with self first and pinned chats before recent chats', async () => {
    const pinned = { ...target, isPinned: true, chatPolicyUpdatedAtMillis: 10 }
    arkmeChatDirectory.publish([other, pinned])
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.list') return { directory: params?.directory,
        items: params?.directory === 'send_to_self' ? [sendToSelf] : [other, { ...pinned, isPinned: false, chatPolicyUpdatedAtMillis: 1 }], hasMore: false }
      return baseCall(operation, params)
    })
    const dialog = await openForwardPicker()
    const rows = dialog.findByProps({ 'aria-label': '转发对象列表' }).findAllByType('li')
    expect(rows.map(row => renderedText(row))).toEqual([
      expect.stringContaining('发给自己'), expect.stringContaining('Harness4'), expect.stringContaining('其他会话'),
    ])
    expect(rows[1]!.findAllByProps({ 'aria-label': '已置顶' })).toHaveLength(1)
    expect(renderedText(rows[1]!)).not.toContain('置顶')
    expect(rows[1]!.findByProps({ 'aria-label': '已置顶' }).props.role).toBe('img')
  })

  it('keeps self visible while reopening a forward picker with a pending directory read', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let selfRead = deferred<{ items: ArkmeSourceItem[]; hasMore: boolean }>()
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return selfRead.promise.then(page => page.items[0])
      return baseCall(operation, params)
    })
    const first = await openForwardPicker()
    // Reserve the self row while keeping the cached chats usable.
    expect(first.findAllByProps({ 'aria-label': '发给自己暂不可用' })).toHaveLength(1)
    expect(first.findByProps({ 'aria-label': '转发对象列表' }).findAllByType('li').length).toBeGreaterThan(1)
    await act(async () => { selfRead.resolve({ items: [sendToSelf], hasMore: false }) })
    expect(renderedText(first.findByProps({ 'aria-label': '转发对象列表' }).findAllByType('li')[0])).toContain('发给自己')
    act(() => { first.findByProps({ 'aria-label': '关闭转发对象选择' }).props.onClick() })
    selfRead = deferred()
    const second = await openMountedForwardPicker()
    const before = second.findByProps({ 'aria-label': '转发对象列表' }).findAllByType('li')[0]!
    expect(renderedText(before)).toContain('发给自己')
    await act(async () => { selfRead.resolve({ items: [sendToSelf], hasMore: false }) })
    expect(second.findByProps({ 'aria-label': '转发对象列表' }).findAllByType('li')[0]).toBe(before)
  })

  it.each([{ environment: 'test' as const, userId: 43 }, { environment: 'prod' as const, userId: 42 }])('does not reuse the previous account self target after switching to $environment:$userId', async ({ environment, userId }) => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let pendingSelf: Promise<{ items: ArkmeSourceItem[]; hasMore: boolean }> = Promise.resolve({ items: [sendToSelf], hasMore: false })
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return pendingSelf.then(page => page.items[0])
      return baseCall(operation, params)
    })
    const first = await openForwardPicker()
    expect(renderedText(first)).toContain('发给自己')
    act(() => { first.findByProps({ 'aria-label': '关闭转发对象选择' }).props.onClick() })
    const nextRead = deferred<{ items: ArkmeSourceItem[]; hasMore: boolean }>()
    pendingSelf = nextRead.promise
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment, userId })
      arkmeChatDirectory.activateAccount(`${environment}:${userId}`)
      arkmeChatDirectory.publish([target])
      arkmeUi.selectSource(target)
    })
    const second = await openMountedForwardPicker()
    expect(second.findAllByProps({ 'aria-label': '发给自己暂不可用' })).toHaveLength(1)
    await act(async () => { nextRead.resolve({ items: [{ ...sendToSelf, sourceRef: 'new-account-self', displayName: '新账户自己' }], hasMore: false }) })
    expect(renderedText(second)).toContain('新账户自己')
    expect(renderedText(second)).not.toContain('发给自己')
  })

  it.each(['success', 'failure'] as const)('ignores a closed picker personal-directory %s after reopening', async outcome => {
    const oldRead = deferred<{ items: ArkmeSourceItem[]; hasMore: boolean }>()
    const newRead = deferred<{ items: ArkmeSourceItem[]; hasMore: boolean }>()
    let pending = oldRead.promise
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return pending.then(page => page.items[0])
      return baseCall(operation, params)
    })
    const first = await openForwardPicker()
    act(() => { first.findByProps({ 'aria-label': '关闭转发对象选择' }).props.onClick() })
    pending = newRead.promise
    const second = await openMountedForwardPicker()
    await act(async () => {
      if (outcome === 'success') oldRead.resolve({ items: [{ ...sendToSelf, displayName: '过期对象' }], hasMore: false })
      else oldRead.reject(new Error('过期请求错误'))
    })
    expect(renderedText(second)).not.toContain('过期对象')
    expect(second.findAllByProps({ role: 'alert' })).toHaveLength(0)
    await act(async () => { newRead.resolve({ items: [sendToSelf], hasMore: false }) })
    expect(second.findAllByProps({ 'aria-label': '发给自己暂不可用' })).toHaveLength(0)
  })

  it('keeps the forward picker mounted while rapid comment changes are deferred', async () => {
    const dialog = await openForwardPicker()
    const targetButton = dialog.findAll(node => node.type === 'button'
      && typeof node.props['aria-pressed'] === 'boolean')[0]!
    act(() => { targetButton.props.onClick() })
    const comment = dialog.findByProps({ 'aria-label': '转发附言' })
    const firstEvent: { currentTarget: { value: string } | null } = { currentTarget: { value: '附' } }
    const secondEvent: { currentTarget: { value: string } | null } = { currentTarget: { value: '附言' } }

    expect(() => {
      act(() => {
        comment.props.onChange(firstEvent)
        firstEvent.currentTarget = null
        comment.props.onChange(secondEvent)
        secondEvent.currentTarget = null
      })
    }).not.toThrow()

    expect(renderer!.root.findByProps({ 'aria-label': '转发附言' }).props.value).toBe('附言')
    expect(renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toBeDefined()
  })

  it('keeps the forward picker mounted while rapid search changes are deferred', async () => {
    await openForwardPicker()
    const search = renderer!.root.findByProps({ 'aria-label': '搜索转发对象' })
    const firstEvent: { currentTarget: { value: string } | null } = { currentTarget: { value: '其' } }
    const secondEvent: { currentTarget: { value: string } | null } = { currentTarget: { value: '其他' } }

    expect(() => {
      act(() => {
        search.props.onChange(firstEvent)
        firstEvent.currentTarget = null
        search.props.onChange(secondEvent)
        secondEvent.currentTarget = null
      })
    }).not.toThrow()

    expect(renderer!.root.findByProps({ 'aria-label': '搜索转发对象' }).props.value).toBe('其他')
    expect(renderer!.root.findByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toBeDefined()
  })

  it.each(['success', 'empty', 'error'] as const)('keeps one flexible scroll region when forward targets finish loading with %s', async outcome => {
    arkmeChatDirectory.publish([])
    const original = mocks.callArkme.getMockImplementation()!
    const pending = deferred<void>()
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'sources.self-target') { await pending.promise; return sendToSelf }
      if (operation !== 'sources.list') return original(operation, params, signal)
      await pending.promise
      if (outcome === 'error' && params?.directory === 'root') throw new Error('目录暂时不可用')
      return { directory: params?.directory, items: outcome === 'success' && params?.directory === 'root' ? [other, target] : [], hasMore: false }
    })

    const dialog = await openForwardPicker()
    act(() => { dialog.findByProps({ 'aria-label': '搜索转发对象' }).props.onChange({ currentTarget: { value: '其他会话' } }) })
    const list = dialog.findByProps({ 'aria-label': '转发对象列表' })
    const loading = dialog.findByProps({ role: 'status' })
    expect(loading.children).toContain('正在加载转发对象...')
    expect(loading.parent).toBe(list)
    const body = list.parent!
    expect(body.parent).toBe(dialog)
    expect(body.props.style).toMatchObject({ flex: 1, minHeight: 0, overflowY: 'auto' })

    await act(async () => { pending.resolve(); await pending.promise })
    expect(dialog.findByProps({ 'aria-label': '转发对象列表' }).parent).toBe(body)
    if (outcome === 'success') expect(renderedText(list)).toContain('其他会话')
    else {
      expect(dialog.findByProps({ role: 'status' }).parent).toBe(list)
      expect(dialog.findByProps({ role: 'status' }).children).toContain('暂无可转发对象')
    }
    if (outcome === 'error') {
      expect(dialog.findByProps({ role: 'alert' }).parent).toBe(body)
      expect(renderedText(dialog.findByProps({ role: 'alert' }))).toContain('会话列表刷新失败')
    } else expect(dialog.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(dialog.findAllByType('footer')).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.forward-messages')).toBe(false)
  })

  it.each([false, true])('keeps the forward footer outside the scroll region and sends to the selected recipient after an empty search (clear=%s)', async clearSearch => {
    const dialog = await openForwardPicker()
    const body = dialog.findByProps({ 'aria-label': '转发对象列表' }).parent!
    expect(body.parent).toBe(dialog)
    expect(body.props.style).toMatchObject({ flex: 1, minHeight: 0, overflowY: 'auto' })
    const targetButton = dialog.findAll(node => node.type === 'button'
      && typeof node.props['aria-pressed'] === 'boolean' && renderedText(node).includes('其他会话'))[0]!
    act(() => { targetButton.props.onClick() })
    const footer = dialog.findByType('footer')
    expect(footer.parent).toBe(dialog)
    expect(footer.props.style.flex).toBe('none')
    act(() => { dialog.findByProps({ 'aria-label': '转发附言' }).props.onChange({ currentTarget: { value: '保留附言' } }) })
    const search = dialog.findByProps({ 'aria-label': '搜索转发对象' })

    act(() => { search.props.onChange({ currentTarget: { value: 'no-matching-recipient-20260914' } }) })
    expect(dialog.findByProps({ role: 'status' }).children).toContain('暂无可转发对象')
    expect(dialog.findByProps({ role: 'status' }).parent).toBe(dialog.findByProps({ 'aria-label': '转发对象列表' }))
    expect(dialog.findByType('footer')).toBe(footer)
    expect(dialog.findByProps({ 'aria-label': '转发附言' }).props.value).toBe('保留附言')

    if (clearSearch) {
      act(() => { search.props.onChange({ currentTarget: { value: '' } }) })
      expect(dialog.findAllByProps({ 'aria-pressed': true })).toHaveLength(1)
      expect(dialog.findByProps({ 'aria-label': '转发对象列表' }).parent).toBe(body)
    }
    expect(dialog.findByType('footer')).toBe(footer)
    expect(dialog.findByProps({ 'aria-label': '转发附言' }).props.value).toBe('保留附言')
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.forward-messages')).toBe(false)
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.[1]).toMatchObject({ targetSourceRef: other.sourceRef, actionRefs: ['opaque-forward-action'], commentText: '保留附言' })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('keeps a failed forward in the footer without replacing the directory and allows an explicit retry', async () => {
    const original = mocks.callArkme.getMockImplementation()!
    let fail = true
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.forward-messages' && fail) throw new Error('转发被拒绝')
      return original(operation, params, signal)
    })
    const dialog = await openForwardPicker()
    const body = dialog.findByProps({ 'aria-label': '转发对象列表' }).parent!
    act(() => {
      dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean' && renderedText(node).includes('其他会话'))[0]!.props.onClick()
    })
    const footer = dialog.findByType('footer')
    act(() => { dialog.findByProps({ 'aria-label': '转发附言' }).props.onChange({ currentTarget: { value: '失败后保留' } }) })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })

    expect(dialog.findByProps({ role: 'alert' }).parent).toBe(footer)
    expect(dialog.findByProps({ role: 'alert' }).children).toContain('转发被拒绝')
    expect(dialog.findByProps({ 'aria-label': '转发对象列表' }).parent).toBe(body)
    expect(dialog.findByProps({ 'aria-label': '转发附言' }).props.value).toBe('失败后保留')
    expect(dialog.findByProps({ 'aria-label': '发送转发' }).props.disabled).toBe(false)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')).toHaveLength(1)

    fail = false
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')
    expect(sends).toHaveLength(2)
    expect(sends[1]?.[1]).toMatchObject({ targetSourceRef: other.sourceRef, commentText: '失败后保留' })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it.each(['close', 'source', 'account'] as const)('does not resurrect the forward picker after %s while the directory is loading', async change => {
    const pending = deferred<unknown>()
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'sources.list' && params?.directory === 'root'
      ? pending.promise
      : original(operation, params, signal))
    const dialog = await openForwardPicker()
    act(() => {
      dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')[0]!.props.onClick()
    })
    act(() => { dialog.findByProps({ 'aria-label': '转发附言' }).props.onChange({ currentTarget: { value: '旧弹窗附言' } }) })
    await act(async () => {
      if (change === 'close') dialog.findByType('header').findByProps({ 'aria-label': '关闭转发对象选择' }).props.onClick()
      else if (change === 'source') { activeSource = other; arkmeUi.selectSource(other) }
      else arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
    })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    await act(async () => { pending.resolve({ directory: 'root', items: [other, target], hasMore: false }) })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.forward-messages')).toBe(false)
  })

  it('renders the forward submit button with primary action contrast', async () => {
    const dialog = await openForwardPicker()
    const targetButton = dialog.findAll(node => node.type === 'button'
      && typeof node.props['aria-pressed'] === 'boolean')[0]!
    act(() => { targetButton.props.onClick() })

    expect(renderer!.root.findByProps({ 'aria-label': '发送转发' }).props.style).toMatchObject({
      background: 'var(--dsw-alias-button-primary-fill, #17191c)',
      color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
    })
  })

  it('renders forward dialog previews without changing source references or comment tokens', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      const value = await baseCall(operation, params, signal)
      if (operation !== 'sources.list') return value
      return { ...value, items: value.items.map((source: ArkmeSourceItem) => ({ ...source, latestPreview: emojiSample })) }
    })
    const dialog = await openForwardPicker(emojiSample)
    const targetButton = dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean' && !renderedText(node).includes('发给自己'))[0]!
    expect(targetButton.findAllByProps({ 'data-arkme-rich-emoji': 'heart_eyes' })).toHaveLength(1)
    act(() => { targetButton.props.onClick() })
    const footer = dialog.findByType('footer')
    expect(footer.findAllByProps({ 'data-arkme-rich-emoji': 'heart_eyes' })).toHaveLength(1)
    expect(footer.findAllByProps({ 'data-arkme-rich-emoji': 'thumb_up' })).toHaveLength(1)
    expect(dialog.findAllByType('a')).toHaveLength(0)
    expect(dialog.findAll(node => node.props.role === 'link')).toHaveLength(0)
    expect(timeline[0]?.textContent).toBe(emojiSample)
    act(() => { dialog.findByProps({ 'aria-label': '转发附言' }).props.onChange({ currentTarget: { value: emojiSample } }) })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    const sends = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.forward-messages')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.[1]).toMatchObject({ actionRefs: ['opaque-forward-action'], commentText: emojiSample })
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('waits for the forward receipt but closes its dialog before refreshing the destination timeline', async () => {
    const receipt = deferred<unknown>(), refresh = deferred<unknown>()
    const original = mocks.callArkme.getMockImplementation()!
    let accepted = false
    const stages: string[] = []
    mocks.callArkme.mockImplementation(async (operation: string, params: any, ...rest: any[]) => {
      if (operation === 'chat.direct-message-admission') throw new Error('optional preflight must not delay forwarding')
      if (operation === 'source.forward-messages') {
        stages.push('forward-request')
        const result = await receipt.promise
        accepted = true; stages.push('forward-receipt')
        return result
      }
      if (operation === 'source.timeline' && accepted) { stages.push('timeline-refresh'); return refresh.promise }
      const result = await original(operation, params, ...rest)
      return operation === 'sources.list' ? { ...result, items: result.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) } : result
    })
    const dialog = await openForwardPicker()
    const recipient = dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean' && renderedText(node).includes(target.displayName))[0]!
    await act(async () => { recipient.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    try {
      expect(stages).toEqual(['forward-request'])
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'chat.direct-message-admission')).toHaveLength(0)
      expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(1)
      await act(async () => { receipt.resolve({ sourceRef: target.sourceRef, itemUid: 'forwarded', status: 1, localState: 'synced' }) })
      expect(stages).toEqual(['forward-request', 'forward-receipt', 'timeline-refresh'])
      expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    } finally {
      await act(async () => { receipt.resolve({ sourceRef: target.sourceRef, itemUid: 'forwarded', status: 1, localState: 'synced' }); refresh.resolve({ source: target, items: timeline, hasMore: false }) })
    }
  })

  it('forwards to an allowed target when the authoritative send rejects another selected target', async () => {
    const original = mocks.callArkme.getMockImplementation()!
    let refuse = false
    mocks.callArkme.mockImplementation(async (operation: string, params: any, ...rest: any[]) => {
      if (operation === 'source.forward-messages' && refuse && params.targetSourceRef === other.sourceRef) throw new Error('对方已拒收你的消息')
      const result = await original(operation, params, ...rest)
      return operation === 'sources.list'
        ? { ...result, items: result.items.map((item: ArkmeSourceItem) => ({ ...item, directMessageAdmissionApplicable: true })) }
        : result
    })
    const dialog = await openForwardPicker()
    for (let index = 0; index < 2; index += 1) {
      await act(async () => {
        await dialog.findAll(node => node.type === 'button'
          && typeof node.props['aria-pressed'] === 'boolean' && !renderedText(node).includes('发给自己'))[index]!.props.onClick()
      })
    }
    refuse = true
    await act(async () => {
      await renderer!.root.findByProps({ 'aria-label': '发送转发' }).props.onClick()
    })
    const sends = mocks.callArkme.mock.calls.filter(call => call[0] === 'source.forward-messages')
    expect(sends).toHaveLength(2)
    expect(sends.some(([, params]) => params.targetSourceRef === target.sourceRef)).toBe(true)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(1)
    // Keep the refused recipient visible. Retrying the successful recipient
    // after deselecting the failed one must reuse its confirmed receipt.
    expect(renderedText(dialog)).toContain('拒收')
    await act(async () => { await dialog.findAll(node => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean' && renderedText(node).includes(other.displayName))[0]!.props.onClick() })
    await act(async () => { dialog.findByProps({ 'aria-label': '发送转发' }).props.onClick() })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'source.forward-messages')).toHaveLength(2)
    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
  })

  it('removes the forwarding status after a forward succeeds', async () => {
    const dialog = await openForwardPicker()
    const targetButton = dialog.findAll(node => node.type === 'button'
      && typeof node.props['aria-pressed'] === 'boolean')[0]!
    act(() => { targetButton.props.onClick() })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送转发' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ 'aria-labelledby': 'arkme-forward-target-title' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'aria-label': '已转发到 1 个对象' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
  })

  it('does not request microphone permission during focus or typing', async () => {
    const stopTrack = vi.fn()
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream))
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 Chrome/152 Safari/537.36',
      mediaDevices: { getUserMedia },
      permissions: { query: vi.fn(async () => ({ state: 'prompt' as PermissionState })) },
    })
    const fallback = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'provider.capabilities') return {
        contractVersion: 1,
        provider: '@senguoyun/dsh-arkme',
        sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test',
        features: { backgroundSound: true },
        limits: {},
      }
      if (operation === 'settings.background-sound.get') return {
        userId: 42,
        found: true,
        enabled: true,
        eligible: true,
        memberType: 2,
        eligibilityReason: 'eligible',
      }
      return await fallback(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onFocus()
      await Promise.resolve()
    })
    expect(getUserMedia).not.toHaveBeenCalled()

    await act(async () => {
      composer.props.onTextChange('首')
      await new Promise(resolve => { setTimeout(resolve, 5) })
    })
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(stopTrack).not.toHaveBeenCalled()

    await act(async () => {
      composer.props.onTextChange('首次输入')
      await Promise.resolve()
    })
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it.each(['report', 'cancel'] as const)('keeps real composer sends and the next draft independent of a pending preparing %s', async blocked => {
    const pending = deferred<null>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === `source.message-preparing.${blocked}`) return await pending.promise
      if (operation.startsWith('source.message-preparing.')) return null
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    try {
      const composer = renderer!.root.findByType(ArkmeRichComposerInput)
      await act(async () => {
        composer.props.onFocus()
        composer.props.onTextChange('第一条正文')
        composer.props.onInputActivity('第一条正文')
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-preparing.report')).toHaveLength(1)
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
        await vi.advanceTimersByTimeAsync(0)
      })
      const draftKey = arkmeSourceComposerDraftKey(42, target)!
      expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')).toHaveLength(1)
      await act(async () => {
        composer.props.onTextChange('下一条草稿')
        composer.props.onInputActivity('下一条草稿')
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(arkmeComposerDraftStore.get(draftKey).text).toBe('下一条草稿')
      expect(renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.disabled).toBe(false)
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.send-text')
        .map(([, params]) => params.textContent)).toEqual(['第一条正文', '下一条草稿'])
      const hints = mocks.callArkme.mock.calls.filter(([operation]) => operation.startsWith('source.message-preparing.'))
      expect(hints.some(([operation]) => operation === `source.message-preparing.${blocked}`)).toBe(true)
      expect(hints.every(([, params]) => !Object.hasOwn(params, 'textContent'))).toBe(true)
    } finally {
      await act(async () => { pending.resolve(null); await vi.advanceTimersByTimeAsync(0); renderer?.unmount() })
      renderer = undefined
    arkmeConversationMembers.activateAccount(undefined)
      vi.useRealTimers()
    }
  })

  it('keeps the owner directory unchanged after send until the authoritative session projection arrives', async () => {
    const ack = deferred<void>()
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.send-text') await ack.promise
      return baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('@普通文字')
      composer.props.onSelectionChange('@普通文字', 5, 5)
      await Promise.resolve()
    })
    const directoryBeforeSend = arkmeChatDirectory.getSnapshot()
    const sendButton = renderer!.root.findByProps({ 'aria-label': '发送消息' })
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    try {
      await act(async () => {
        sendButton.props.onClick()
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)
      expect(renderer!.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(0)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(499)
      })
      expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      const loading = renderer!.root.findByProps({ role: 'img', 'aria-label': '正在发送…' })
      expect(loading.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(0)

      await act(async () => {
        ack.resolve()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(renderer!.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)).toHaveLength(0)
      expect(arkmeChatDirectory.getSnapshot()).toEqual(directoryBeforeSend)
      const sendCall = mocks.callArkme.mock.calls.find(([operation]) => operation === 'source.send-text')
      expect(sendCall?.[1]).not.toHaveProperty('humanMentions')
      expect(sendCall?.[1]).not.toHaveProperty('botMentions')
      expect(renderer!.root.findByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('filters hashtag candidates, supports keyboard selection, and keeps Escape dismissed for the current fragment', async () => {
    const scrollIntoView = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props['aria-label'] !== '选择标签') return null
          return { querySelector: () => ({ scrollIntoView }) }
        },
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('#o')
      composer.props.onSelectionChange('#o', 2, 2)
      await Promise.resolve()
      await Promise.resolve()
    })
    const tagList = renderer!.root.findByProps({ 'aria-label': '选择标签' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
    const options = tagList.findAllByProps({ role: 'option' })
    expect(options.map(renderedText)).toEqual(['#ProjectAlpha使用 7 次', '#Product使用 3 次'])
    expect(mocks.callArkme).toHaveBeenCalledWith('records.tags.list', { query: 'o', limit: 100 }, expect.any(AbortSignal))

    await act(async () => {
      composer.props.onKeyDown({ key: 'ArrowDown', nativeEvent: { isComposing: false }, preventDefault: vi.fn() })
    })
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(scrollIntoView.mock.calls.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      composer.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() })
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('#Product ')
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择标签' })).toHaveLength(0)

    await act(async () => {
      composer.props.onTextChange('#new')
      composer.props.onSelectionChange('#new', 4, 4)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择标签' })).toHaveLength(1)
    await act(async () => {
      composer.props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing: false }, preventDefault: vi.fn() })
      composer.props.onSelectionChange('#new', 4, 4)
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择标签' })).toHaveLength(0)
  })

  it('keeps a newly sent free tag in the account candidate source after switching conversations', async () => {
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    let composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('#FreshTag')
      composer.props.onSelectionChange('#FreshTag', 9, 9)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'aria-label': '选择标签' }).findAllByProps({ role: 'option' })).toHaveLength(0)

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'aria-label': '选择标签' })).toHaveLength(0)

    activeSource = other
    await act(async () => {
      arkmeUi.selectSource(other)
      arkmeUi.chatChanged()
      await Promise.resolve()
      await Promise.resolve()
    })
    composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('#fresh')
      composer.props.onSelectionChange('#fresh', 6, 6)
      await Promise.resolve()
      await Promise.resolve()
    })
    const options = renderer!.root.findByProps({ 'aria-label': '选择标签' }).findAllByProps({ role: 'option' })
    expect(options.map(renderedText)).toEqual(['#FreshTag使用 1 次'])
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
    expect(mocks.callArkme).toHaveBeenCalledWith('records.tags.list', { query: 'fresh', limit: 100 }, expect.any(AbortSignal))
  })

  it('retries a failed hashtag request without presenting it as an empty search', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation !== 'records.tags.list') return baseCall(operation, params, signal)
      if (++attempts === 1) throw new Error('network unavailable')
      return { items: [], hasMore: false }
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => { composer.props.onTextChange('#missing'); composer.props.onSelectionChange('#missing', 8, 8) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
    const list = renderer!.root.findByProps({ 'aria-label': '选择标签' })
    expect(renderedText(list)).toContain('标签加载失败')
    expect(renderedText(list)).not.toContain('暂无匹配标签')
    await act(async () => { list.findAllByType('button').find(button => renderedText(button) === '重试')!.props.onClick() })
    expect(renderedText(list)).toContain('暂无匹配标签')
    expect(attempts).toBe(2)
  })

  it('discards late hashtag responses and shows 100 results without pagination controls', async () => {
    const baseCall = mocks.callArkme.getMockImplementation()!
    let resolveOld!: (value: unknown) => void
    const item = (tagText: string) => ({ normalizedTag: tagText, tagText, recordCount: 1, latestRecordUid: '', latestSendAtMillis: 1 })
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation !== 'records.tags.list') return baseCall(operation, params, signal)
      if (params?.query === 'old') return new Promise(resolve => { resolveOld = resolve })
      return { items: Array.from({ length: Number(params?.limit) }, (_, index) => item(`new-${String(index).padStart(3, '0')}`)), hasMore: true, nextCursor: 'next' }
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => { composer.props.onTextChange('#old'); composer.props.onSelectionChange('#old', 4, 4) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
    await act(async () => { composer.props.onTextChange('#new'); composer.props.onSelectionChange('#new', 4, 4) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
    await act(async () => { resolveOld({ items: [item('new-stale')], hasMore: false }) })
    const list = renderer!.root.findByProps({ 'aria-label': '选择标签' })
    const options = list.findAllByProps({ role: 'option' })
    expect(options).toHaveLength(100)
    expect(renderedText(options[99]!)).toBe('#new-099使用 1 次')
    expect(renderedText(list)).not.toContain('new-stale')
    expect(mocks.callArkme).toHaveBeenCalledWith('records.tags.list', { query: 'new', limit: 100 }, expect.any(AbortSignal))
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'records.tags.list')).toHaveLength(2)
    expect(renderedText(list)).not.toContain('加载更多')
  })

  it('does not request missing location permission while typing or sending', async () => {
    const permissionQuery = vi.fn(async () => ({ state: 'prompt' as PermissionState }))
    const getCurrentPosition = vi.fn((success: PositionCallback) => { success({
      coords: {
        latitude: 30.52, longitude: 114.31, accuracy: 18, altitude: null,
        altitudeAccuracy: null, heading: null, speed: null,
      },
      timestamp: 100,
    } as GeolocationPosition) })
    vi.stubGlobal('navigator', {
      permissions: { query: permissionQuery },
      geolocation: { getCurrentPosition },
    })
    const baseImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.send-text') return {
        sourceRef: target.sourceRef,
        itemUid: params?.recordUid ?? 'record-new',
        status: 1,
        sequence: 9,
        localState: 'synced',
      }
      if (operation === 'source.message-location.set') return {}
      return await baseImplementation(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('首条消息')
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(permissionQuery.mock.calls.length).toBeLessThanOrEqual(1)
    expect(getCurrentPosition).not.toHaveBeenCalled()
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.message-location.set')).toBe(false)
  })

  it.each([
    ['私聊', target],
    ['发给自己', sendToSelf],
  ])('samples an authorized location during %s input and reuses it when sending', async (_label, selectedSource) => {
    vi.mocked(Date.now).mockReturnValue(1000)
    const getCurrentPosition = vi.fn((success: PositionCallback) => { success({
      coords: {
        latitude: 30.52, longitude: 114.31, accuracy: 18, altitude: null,
        altitudeAccuracy: null, heading: null, speed: null,
      },
      timestamp: 100,
    } as GeolocationPosition) })
    vi.stubGlobal('navigator', {
      permissions: { query: vi.fn(async () => ({ state: 'granted' })) },
      geolocation: { getCurrentPosition },
    })
    activeSource = selectedSource
    arkmeUi.selectSource(selectedSource)
    const baseImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'sources.list') return {
        directory: params?.directory ?? 'root',
        items: params?.directory === 'send_to_self' ? [sendToSelf] : [other, target],
        hasMore: false,
      }
      if (operation === 'source.timeline') return { source: selectedSource, items: [], hasMore: false }
      if (operation === 'source.send-text') return {
        sourceRef: selectedSource.sourceRef,
        itemUid: params?.recordUid ?? 'record-new',
        status: 1,
        sequence: selectedSource.kind === 'private_chat' ? 9 : undefined,
        localState: 'synced',
      }
      if (operation === 'source.message-location.set') return {}
      return await baseImplementation(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('自动位置')
      await new Promise(resolve => { setTimeout(resolve, 0) })
    })
    expect(getCurrentPosition).toHaveBeenCalledOnce()

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getCurrentPosition).toHaveBeenCalledOnce()
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-location.set', {
      sourceRef: selectedSource.sourceRef,
      itemUid: 'record-new',
      location: { latitude: 30.52, longitude: 114.31, accuracyMeters: 18, capturedAtMillis: 100 },
    })
  })

  it('keeps the immediate snapshot action while the send-to-self owner projection converges', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    vi.stubGlobal('HTMLElement', class { focus() {} })
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const baseImplementation = mocks.callArkme.getMockImplementation()!
    const openSettings = vi.spyOn(arkmeUi, 'openDshSettings')
    let timelineCalls = 0
    let resolveRefresh!: (value: unknown) => void
    const pendingRefresh = new Promise(resolve => { resolveRefresh = resolve })
    const authoritativeItem: ArkmeTimelineItem = {
      itemUid: 'record-new', messageActionRef: 'opaque-send-to-self-message-action',
      senderName: '狗才', isMe: true, sendAtMillis: 48, title: '', textContent: '立即查看快照', status: 1,
    }
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'provider.capabilities') return {
        contractVersion: 1, provider: '@senguoyun/dsh-arkme', sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test', features: { backgroundSound: true }, limits: {},
      }
      if (operation === 'settings.background-sound.get') return {
        userId: 42, found: true, enabled: false, eligible: true, memberType: 2,
        eligibilityReason: 'eligible',
      }
      if (operation === 'sources.list') return {
        directory: params?.directory ?? 'root',
        items: params?.directory === 'send_to_self' ? [sendToSelf] : [other, target],
        hasMore: false,
      }
      if (operation === 'source.timeline') {
        timelineCalls += 1
        if (timelineCalls === 1) return { source: sendToSelf, items: [], hasMore: false }
        if (timelineCalls === 2) return await pendingRefresh
        return { source: sendToSelf, items: [authoritativeItem], hasMore: false }
      }
      if (operation === 'source.send-text') return {
        sourceRef: sendToSelf.sourceRef,
        itemUid: params?.recordUid ?? 'record-new',
        status: 1,
        localState: 'synced',
        messageActionRef: 'opaque-send-to-self-message-action',
      }
      if (operation === 'source.message-snapshot.detail') return {
        itemUid: 'record-new', textContent: '立即查看快照', recordDurationMillis: 1,
        backgroundSound: 'not-recorded', syncState: 'synced',
      }
      return await baseImplementation(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const revisionBeforeSend = arkmeUi.getSnapshot()
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('立即查看快照')
      await Promise.resolve()
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(arkmeUi.getSnapshot().recordRevision).toBe(revisionBeforeSend.recordRevision + 1)
    expect(arkmeUi.getSnapshot().chatRevision).toBe(revisionBeforeSend.chatRevision)
    const openMenu = async () => {
      const line = renderer!.root.findByProps({ 'data-arkme-message-content-line': 'record-new' })
      await act(async () => {
        line.findByProps({ 'aria-label': '打开快记详情' }).props.onContextMenu({
          preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180,
        })
        await Promise.resolve()
      })
      const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
      return menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
        .some(span => span.children.includes('详情')))
    }
    const detailAction = await openMenu()
    expect(detailAction).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.message-snapshot.detail')).toBe(false)
    await act(async () => {
      detailAction!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-snapshot.detail', {
      sourceRef: sendToSelf.sourceRef,
      actionRef: 'opaque-send-to-self-message-action',
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'aria-label': '快记详情' })).toBeDefined()
    const enableBackgroundSound = renderer!.root.findAll(node => node.type === 'button'
      && node.children.includes('去开启›'))[0]
    expect(enableBackgroundSound).toBeDefined()
    await act(async () => { enableBackgroundSound!.props.onClick() })
    expect(openSettings).toHaveBeenCalledOnce()
    expect(renderer!.root.findAllByProps({ 'aria-label': '快记详情' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'settings.background-sound.update')).toBe(false)

    await act(async () => {
      resolveRefresh({ source: sendToSelf, items: [], hasMore: false })
      await pendingRefresh
      await Promise.resolve()
    })
    expect(await openMenu()).toBeDefined()
    await act(async () => {
      arkmeUi.recordChanged()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(timelineCalls).toBe(3)
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': 'record-new' })).toBeDefined()
  })

  it('ignores a stale microphone authorization failure after closing snapshot A and opening snapshot B', async () => {
    vi.stubGlobal('HTMLElement', class { focus() {} })
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const itemA: ArkmeTimelineItem = {
      itemUid: 'record-mic-a', messageActionRef: 'opaque-mic-a',
      senderName: '狗才', isMe: true, sendAtMillis: 48, title: '', textContent: '快照A', status: 1,
    }
    const itemB: ArkmeTimelineItem = {
      itemUid: 'record-mic-b', messageActionRef: 'opaque-mic-b',
      senderName: '狗才', isMe: true, sendAtMillis: 49, title: '', textContent: '快照B', status: 1,
    }
    let rejectMic!: (error: unknown) => void
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((_resolve, reject) => { rejectMic = reject }))
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions')
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: vi.fn(async () => ({ state: 'prompt' as PermissionState })) } })
    const openSettings = vi.spyOn(arkmeUi, 'openDshSettings').mockImplementation(() => {})
    const baseImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'provider.capabilities') return {
        contractVersion: 1, provider: '@senguoyun/dsh-arkme', sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test', features: { backgroundSound: true }, limits: {},
      }
      if (operation === 'settings.background-sound.get') return {
        userId: 42, found: true, enabled: true, eligible: true, memberType: 2,
        eligibilityReason: 'eligible',
      }
      if (operation === 'source.timeline') return { source: target, items: [itemA, itemB], hasMore: false }
      if (operation === 'source.message-snapshot.detail') return {
        itemUid: params?.actionRef === 'opaque-mic-b' ? 'record-mic-b' : 'record-mic-a',
        textContent: params?.actionRef === 'opaque-mic-b' ? '快照B' : '快照A',
        backgroundSound: 'not-recorded',
        syncState: 'synced',
      }
      return await baseImplementation(operation, params, signal)
    })
    try {
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
        })
        await Promise.resolve()
        await Promise.resolve()
      })
      const openSnapshotFor = async (uid: string) => {
        const line = renderer!.root.findByProps({ 'data-arkme-message-content-line': uid })
        await act(async () => {
          line.findByProps({ 'aria-label': '打开快记详情' }).props.onContextMenu({
            preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180,
          })
          await Promise.resolve()
        })
        const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
        const detailButton = menu.findAllByProps({ role: 'menuitem' }).find(button => button.findAllByType('span')
          .some(span => span.children.includes('详情')))!
        await act(async () => {
          detailButton.props.onClick()
          await Promise.resolve()
          await Promise.resolve()
        })
      }
      await openSnapshotFor('record-mic-a')
      const authButton = renderer!.root.findAll(node => node.type === 'button'
        && node.children.includes('去授权›'))[0]!
      expect(authButton).toBeDefined()
      await act(async () => { authButton.props.onClick() })
      expect(getUserMedia).toHaveBeenCalledTimes(1)

      // Close snapshot A and open snapshot B while A's microphone request is still pending.
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': '关闭快记详情' }).props.onClick()
        await Promise.resolve()
      })
      await openSnapshotFor('record-mic-b')
      expect(renderer!.root.findByProps({ 'aria-label': '快记详情' })).toBeDefined()

      // Reject A's microphone request with a transient error mapped back to 'prompt'.
      await act(async () => {
        rejectMic(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(openSettings).not.toHaveBeenCalled()
      const dialog = renderer!.root.findByProps({ 'aria-label': '快记详情' })
      expect(dialog.findAll(node => node.children.includes('快照B')).length).toBeGreaterThan(0)
    } finally {
      openSettings.mockRestore()
      if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
      else delete (navigator as unknown as Record<string, unknown>).mediaDevices
      if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions)
      else delete (navigator as unknown as Record<string, unknown>).permissions
    }
  })

  it('replaces the native editor when the selected draft identity changes', async () => {
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const firstComposer = renderer!.root.findByType(ArkmeRichComposerInput)

    await act(async () => {
      arkmeUi.selectSource(other)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer!.root.findByType(ArkmeRichComposerInput)).not.toBe(firstComposer)
  })

  it('keeps the current group live member count when an aborted previous request resolves late', async () => {
    const groupA: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-a',
      sourceKey: 'chat:group-a',
      displayName: '群聊 A',
      groupAvatar: { memberCount: 5, strategy: 'owner_recent_speakers', computedAtMillis: 1, slots: [] },
    }
    const groupB: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-b',
      sourceKey: 'chat:group-b',
      displayName: '群聊 B',
      groupAvatar: { memberCount: 6, strategy: 'owner_recent_speakers', computedAtMillis: 1, slots: [] },
    }
    let resolveGroupA!: (value: unknown) => void
    const pendingGroupA = new Promise(resolve => { resolveGroupA = resolve })
    let groupASignal: AbortSignal | undefined
    arkmeChatDirectory.publish([groupA, groupB])
    arkmeUi.selectSource(groupA)
    mocks.callArkme.mockImplementation(async (
      operation: string,
      params?: { sourceRef?: string },
      signal?: AbortSignal,
    ) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') {
        if (params?.sourceRef === groupA.sourceRef) {
          groupASignal = signal
          return await pendingGroupA
        }
        if (params?.sourceRef === groupB.sourceRef) {
          return { source: groupB, items: activeMembers(22), total: 22, activeCount: 22 }
        }
      }
      if (operation === 'source.timeline') {
        const timelineSource = params?.sourceRef === groupB.sourceRef ? groupB : groupA
        return { source: timelineSource, items: [], hasMore: false }
      }
      if (operation === 'source.interwoven-moments') {
        return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props).toMatchObject({
      placeholder: '发消息到 群聊 A(5人)',
      disabled: false,
    })

    await act(async () => {
      arkmeUi.selectSource(groupB)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(groupASignal?.aborted).toBe(true)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.placeholder).toBe('发消息到 群聊 B(22人)')

    await act(async () => {
      resolveGroupA({ source: groupA, items: activeMembers(11), total: 11, activeCount: 11 })
      await Promise.resolve()
    })

    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.placeholder).toBe('发消息到 群聊 B(22人)')
  })

  it('opens a visible sender before any roster page or member presentation has returned', async () => {
    activeSource = group
    timeline = [{ itemUid: 'cold-avatar', memberRef: 'signed-cold-member', senderName: '迟到分页的群友', isMe: false,
      sendAtMillis: 1, title: '', textContent: '头像已出现', status: 1 }]
    arkmeChatDirectory.publish([group]); arkmeUi.selectSource(group)
    const original = memberApi.callArkme
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const request = vi.spyOn(memberApi, 'callArkme').mockImplementation(async (operation, params, signal) => {
      if (['source.members.page', 'source.members.presentation'].includes(operation)) await wait
      return await original(operation, params, signal)
    })
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'cold-avatar' })
      const image = row.findByType(MessageAvatar)
      expect(image.props.member).toMatchObject({ memberRef: 'signed-cold-member', displayName: '迟到分页的群友', statsKnown: false })
      expect(image.props.member).not.toHaveProperty('role')
      act(() => image.findByType('button').props.onClick({ stopPropagation: vi.fn() }))
      expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member.displayName).toBe('迟到分页的群友')
      act(() => renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose())
      expect(renderer!.root.findAllByType(ArkmeMemberProfileCard)).toHaveLength(0)
    } finally { await act(async () => { release(); await wait }); request.mockRestore() }
  })

  it('does not turn a partial member page into the group total or block composing', async () => {
    const pagedGroup: ArkmeSourceItem = { ...group, displayName: '分页群',
      groupAvatar: { memberCount: 500, strategy: 'owner_recent_speakers', computedAtMillis: 1, slots: [] } }
    arkmeChatDirectory.publish([pagedGroup]); arkmeUi.selectSource(pagedGroup)
    const original = memberApi.callArkme
    let resume!: () => void
    const later = new Promise<void>(resolve => { resume = resolve })
    const request = vi.spyOn(memberApi, 'callArkme').mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.members.page' && (params as { cursor?: string })?.cursor !== undefined) await later
      return await original(operation, params, signal)
    })
    const existing = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) => {
      if (operation === 'source.members') return { source: pagedGroup, items: activeMembers(100), total: 100, activeCount: 100 }
      return await existing(operation, params, signal)
    })
    try {
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props).toMatchObject({ placeholder: '发消息到 分页群(500人)', disabled: false })
      await act(async () => { resume() })
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props).toMatchObject({ placeholder: '发消息到 分页群(100人)', disabled: false })
    } finally { resume(); request.mockRestore() }
  })

  it('keeps the composer usable with the projected group count when member refresh fails', async () => {
    const fallbackGroup: ArkmeSourceItem = {
      ...group,
      displayName: '故障恢复群',
      groupAvatar: { memberCount: 9, strategy: 'owner_recent_speakers', computedAtMillis: 1, slots: [] },
    }
    arkmeChatDirectory.publish([fallbackGroup])
    arkmeUi.selectSource(fallbackGroup)
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') throw new Error('成员刷新失败')
      if (operation === 'source.timeline') return { source: fallbackGroup, items: [], hasMore: false }
      if (operation === 'source.interwoven-moments') {
        return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    expect(renderer!.root.findByType(ArkmeRichComposerInput).props).toMatchObject({
      placeholder: '发消息到 故障恢复群(9人)',
      disabled: false,
    })
    expect(renderedText(renderer!.toJSON())).not.toContain('成员刷新失败')
    expect(arkmeConversationMembers.get('test:42', arkmeUi.getSnapshot().selectedSource).error).toBe('成员刷新失败')
  })

  it('falls back to the projected group count when the refreshed active count is zero', async () => {
    const fallbackGroup: ArkmeSourceItem = {
      ...group,
      displayName: '零成员快照群',
      groupAvatar: { memberCount: 9, strategy: 'owner_recent_speakers', computedAtMillis: 1, slots: [] },
    }
    arkmeChatDirectory.publish([fallbackGroup])
    arkmeUi.selectSource(fallbackGroup)
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') return {
        source: fallbackGroup, items: [], total: 0, activeCount: 0,
      }
      if (operation === 'source.timeline') return { source: fallbackGroup, items: [], hasMore: false }
      if (operation === 'source.interwoven-moments') {
        return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    expect(renderer!.root.findByType(ArkmeRichComposerInput).props).toMatchObject({
      placeholder: '发消息到 零成员快照群(9人)',
      disabled: false,
    })
  })

  it('sends a selected group member with the mention-scoped ref and restores the same structured draft on failure', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const groupTarget: ArkmeSourceItem = {
      ...target,
      sourceRef: 'source-mention-group',
      sourceKey: 'chat:mention-group',
      kind: 'group_chat',
      displayName: '协作群',
    }
    arkmeChatDirectory.clear()
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([other, groupTarget])
    arkmeUi.selectSource(groupTarget)
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') return {
        source: groupTarget,
        items: [{
          memberRef: 'arkme-chat-member-v1.stable.signature',
          mentionRef: 'arkme-chat-human-mention-v1.mention.signature',
          mentionDisplayName: 'Tison',
          mentionSecondaryName: '我的私有备注',
          displayName: '我的私有备注',
          secondaryName: 'Tison',
          role: 'member', status: 'active', isSelf: false, isOwner: false,
          joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.timeline') return { source: groupTarget, items: [], hasMore: false }
      if (operation === 'group.bots') throw new Error('Bot candidates unavailable')
      if (operation === 'source.send-text') return {
        sourceRef: groupTarget.sourceRef,
        itemUid: params?.recordUid ?? 'record-new',
        status: 1,
        sequence: 9,
        localState: 'synced',
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('  @T')
      composer.props.onSelectionChange('  @T', 4, 4)
      await Promise.resolve()
      await Promise.resolve()
    })
    const tisonOption = renderer!.root.findAllByProps({ role: 'option' }).find(option =>
      option.findAll(node => node.type === 'span' && node.children.join('') === 'Tison（我的私有备注）').length > 0)
    expect(tisonOption).toBeDefined()
    expect(JSON.stringify(renderer!.toJSON())).toContain('部分候选加载失败，仍可选择已有对象')
    await act(async () => {
      tisonOption!.props.onMouseDown({ preventDefault: vi.fn() })
      await Promise.resolve()
    })

    const draftKey = arkmeSourceComposerDraftKey(42, groupTarget)!
    expect(arkmeComposerDraftStore.get(draftKey)).toMatchObject({
      text: '  @Tison ',
      mentions: [{
        mentionRef: 'arkme-chat-human-mention-v1.mention.signature',
        displayName: 'Tison', startIndex: 2, length: 6,
      }],
    })
    const directoryBeforeSend = arkmeChatDirectory.getSnapshot()

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.send-text', expect.objectContaining({
      sourceRef: groupTarget.sourceRef,
      textContent: '  @Tison ',
      humanMentions: [{
        mentionRef: 'arkme-chat-human-mention-v1.mention.signature',
        startIndex: 2,
        length: 6,
      }],
    }))
    expect(mentionBotCache.get(JSON.stringify(['test:42', 'group_chat', groupTarget.sourceKey])).error).toBe(true)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    expect(arkmeChatDirectory.getSnapshot()).toEqual(directoryBeforeSend)
    const sentMention = renderer!.root.findByProps({ 'aria-label': '查看 @Tison' })
    await act(async () => {
      sentMention.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
      await Promise.resolve()
    })
    expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member).toMatchObject({
      memberRef: 'arkme-chat-member-v1.stable.signature',
      displayName: '我的私有备注',
    })

    await act(async () => {
      composer.props.onTextChange('  @T')
      composer.props.onSelectionChange('  @T', 4, 4)
      await Promise.resolve()
      await Promise.resolve()
    })
    const fileMentionOption = renderer!.root.findAllByProps({ role: 'option' }).find(option =>
      option.findAll(node => node.type === 'span' && node.children.join('') === 'Tison（我的私有备注）').length > 0)
    expect(fileMentionOption).toBeDefined()
    await act(async () => {
      fileMentionOption!.props.onMouseDown({ preventDefault: vi.fn() })
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: {
        fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
        fileName: '说明.md', mimeType: 'text/markdown', size: 8, fileKind: 4,
      } }])
      await Promise.resolve()
    })
    vi.stubGlobal('crypto', { randomUUID: vi.fn()
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000002')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000003') })
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile.refresh') return { profile: { userId: 42, contact: { phoneMasked: '138****0000' } } }
      if (operation === 'files.send') return {
        taskRef: 'task-human-mention-file',
        sourceRef: groupTarget.sourceRef,
        recordUid: params?.recordUid,
        relationUid: params?.relationUid,
        fileRefs: params?.fileRefs,
        content: {
          textContent: params?.textContent,
          humanMentions: params?.humanMentions,
        },
        files: [], state: 'queued', createdAtMillis: 48,
      }
      if (operation === 'files.send.tasks') return []
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('files.send', expect.objectContaining({
      sourceRef: groupTarget.sourceRef,
      textContent: '  @Tison ',
      humanMentions: [{
        mentionRef: 'arkme-chat-human-mention-v1.mention.signature',
        startIndex: 2,
        length: 6,
      }],
    }))

    await act(async () => {
      composer.props.onTextChange('@T')
      composer.props.onSelectionChange('@T', 2, 2)
      await Promise.resolve()
      await Promise.resolve()
    })
    const retryOption = renderer!.root.findAllByProps({ role: 'option' }).find(option =>
      option.findAll(node => node.type === 'span' && node.children.join('') === 'Tison（我的私有备注）').length > 0)
    expect(retryOption).toBeDefined()
    await act(async () => {
      retryOption!.props.onMouseDown({ preventDefault: vi.fn() })
      await Promise.resolve()
    })
    vi.stubGlobal('crypto', { randomUUID: vi.fn()
      .mockReturnValueOnce('record-retry')
      .mockReturnValueOnce('relation-retry') })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile.refresh') return { profile: { userId: 42, contact: { phoneMasked: '138****0000' } } }
      if (operation === 'source.send-text') throw new Error('发送失败')
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey)).toMatchObject({
      text: '@Tison ',
      mentions: [{
        mentionRef: 'arkme-chat-human-mention-v1.mention.signature',
        displayName: 'Tison', startIndex: 0, length: 6,
      }],
    })
    expect(arkmeChatDirectory.getSnapshot()).toEqual(directoryBeforeSend)
  })

  it.each(['membership', 'transient'] as const)('refreshes delegated AI presentation correctly after a %s failure', async failure => {
    vi.useFakeTimers()
    const delegated = { ...group, accessKind: 'team_delegation' as const }
    const original = mocks.callArkme.getMockImplementation()!
    let failed = false
    const settings = { sourceRef: delegated.sourceRef, groupName: delegated.displayName, enabled: true, canManage: true, viewerRole: 3, activeRuleName: '真实规则', rules: [], updatedAtMillis: 1 }
    mocks.callArkme.mockImplementation(async (operation: string, ...args: unknown[]) => {
      if (operation === 'source.timeline') return { source: delegated, items: [], hasMore: false, aiPolishSettings: failed && failure === 'membership' ? undefined : settings }
      if (operation === 'source.ai-polish.settings') {
        if (failed) throw failure === 'membership'
          ? Object.assign(new Error('需要真人成员资格'), { body: { code: 'group-ai-polish-membership-required', retryable: false } })
          : new Error('service unavailable')
        return settings
      }
      return await original(operation, ...args)
    })
    arkmeChatDirectory.publish([delegated, other]); arkmeUi.selectSource(delegated)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(JSON.stringify(renderer!.toJSON())).toContain('AI润色已开启')
    failed = true
    await act(async () => { await vi.advanceTimersByTimeAsync(3_001) })
    expect(JSON.stringify(renderer!.toJSON()).includes('AI润色已开启')).toBe(failure === 'transient')
  })

  it('keeps the list mounted and avoids a timeline reload when an AI-polished send advances the selected projection', async () => {
    const previousItem: ArkmeTimelineItem = {
      itemUid: 'message-784', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 40, title: '', textContent: '之前的消息', status: 1,
    }
    const polishedItem: ArkmeTimelineItem = {
      itemUid: 'record-new', sequence: 785, senderName: '狗才', isMe: true,
      sendAtMillis: 48, title: '', textContent: '润色后的测试', status: 1,
      aiPolish: { state: 'polished', originalText: '测试', polishedText: '润色后的测试' },
    }
    timeline = [previousItem]
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let timelineCalls = 0
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1, revision: 1,
      }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') {
        timelineCalls += 1
        return {
          source: group, items: timeline, hasMore: false,
          aiPolishSettings: {
            sourceRef: group.sourceRef, groupName: group.displayName, enabled: true, canManage: true,
            viewerRole: 3, activeRuleName: '非主流', rules: [], updatedAtMillis: 1,
          },
        }
      }
      if (operation === 'source.send-text') {
        timeline = [previousItem, polishedItem]
        return {
          sourceRef: group.sourceRef, itemUid: polishedItem.itemUid, status: 1,
          sequence: polishedItem.sequence, localState: 'synced', aiPolish: polishedItem.aiPolish,
        }
      }
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const conversationList = () => renderer!.root.find(node => node.type === 'ul'
      && typeof node.props.className === 'string'
      && node.props.className.includes('arkme-conversation-records'))
    const timelineCallsBeforeSend = timelineCalls
    const listBefore = conversationList()
    const previousRowBefore = renderer!.root.findByProps({ 'data-arkme-message-content-line': previousItem.itemUid })
    const unsubscribe = arkmeChatDirectory.subscribe(() => {
      const projected = arkmeChatDirectory.getSnapshot().sources.find(item => item.sourceRef === group.sourceRef)
      if (projected?.latestSequence === polishedItem.sequence
        && arkmeUi.getSnapshot().selectedSource?.latestSequence !== polishedItem.sequence) {
        arkmeUi.selectSource(projected)
      }
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('测试')
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    unsubscribe()

    expect(timelineCalls).toBe(timelineCallsBeforeSend)
    expect(conversationList()).toBe(listBefore)
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': previousItem.itemUid })).toBe(previousRowBefore)
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': polishedItem.itemUid })).toBeDefined()
  })

  it('does not refresh the selected owner timeline when only another conversation projection changes', async () => {
    timeline = [{
      itemUid: 'selected-message', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 40, title: '', textContent: '当前会话', status: 1,
    }]
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const timelineCallsBeforeOtherUpdate = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length

    await act(async () => {
      arkmeChatDirectory.upsert({
        ...other,
        latestPreview: '其他会话的新消息',
        activeAtMillis: 49,
        latestSequence: 5,
      })
      arkmeUi.chatChanged()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline'))
      .toHaveLength(timelineCallsBeforeOtherUpdate)
    expect(JSON.stringify(renderer!.toJSON())).toContain('当前会话')
  })

  it('opens group settings without reselecting the conversation or reloading its timeline', async () => {
    const visibleItem: ArkmeTimelineItem = {
      itemUid: 'group-settings-visible-message', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 40, title: '', textContent: '打开设置时继续可见', status: 1,
    }
    const settingsSource = { ...group, sourceRef: 'source-group-from-settings' }
    timeline = [visibleItem]
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.settings') return {
        target: settingsSource, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: settingsSource.sourceRef, groupName: group.displayName, enabled: false,
        canManage: false, viewerRole: 1, activeRuleName: '', updatedAtMillis: 1, rules: [],
      }
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const timelineCallsBeforeOpen = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length
    const messageBeforeOpen = renderer!.root.findByProps({ 'data-arkme-message-content-line': visibleItem.itemUid })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ role: 'menu', 'aria-label': '群聊设置' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': visibleItem.itemUid })).toBe(messageBeforeOpen)
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(group.sourceRef)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline'))
      .toHaveLength(timelineCallsBeforeOpen)
  })

  it('does not navigate back when an earlier group settings mutation finishes after switching conversations', async () => {
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let resolveNotification: ((value: { messageDnd: boolean; chatNotificationPolicyUpdatedAtMillis: number }) => void) | undefined
    const notificationResult = new Promise<{ messageDnd: boolean; chatNotificationPolicyUpdatedAtMillis: number }>(resolve => { resolveNotification = resolve })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.settings') return {
        target: group, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: false,
        canManage: false, viewerRole: 1, activeRuleName: '', updatedAtMillis: 1, rules: [],
      }
      if (operation === 'group.notification.set') return await notificationResult
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })

    activeSource = other
    await act(async () => {
      arkmeUi.selectSource(other)
      await Promise.resolve()
      await Promise.resolve()
    })
    const timelineCallsAfterSwitch = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length
    await act(async () => {
      resolveNotification?.({ messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 })
      await notificationResult
      await Promise.resolve()
    })

    expect(arkmeUi.getSnapshot().selectedSource).toEqual(other)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline'))
      .toHaveLength(timelineCallsAfterSwitch)
  })

  it('keeps newer unmute evidence when an earlier DND confirmation arrives', async () => {
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let resolveNotification: ((value: { messageDnd: boolean; chatNotificationPolicyUpdatedAtMillis: number }) => void) | undefined
    const notificationResult = new Promise<{ messageDnd: boolean; chatNotificationPolicyUpdatedAtMillis: number }>(resolve => { resolveNotification = resolve })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.settings') return {
        target: group, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: false,
        canManage: false, viewerRole: 1, activeRuleName: '', updatedAtMillis: 1, rules: [],
      }
      if (operation === 'group.notification.set') return await notificationResult
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })

    await act(async () => {
      const newer = { ...group, isMuted: false, notificationAllowed: true, badgeUnreadCount: 3, unreadCount: 3, chatNotificationPolicyUpdatedAtMillis: 3000 }
      arkmeChatDirectory.upsert(newer)
      arkmeUi.updateSelectedSourceProjection(newer)
      await Promise.resolve()
    })
    await act(async () => {
      resolveNotification?.({ messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 })
      await notificationResult
      await Promise.resolve()
    })

    expect(arkmeUi.getSnapshot().selectedSource).toMatchObject({
      isMuted: false, notificationAllowed: true, badgeUnreadCount: 3, chatNotificationPolicyUpdatedAtMillis: 3000,
    })
    expect(arkmeChatDirectory.getSnapshot().sources.find(item => item.sourceKey === group.sourceKey)).toMatchObject({
      isMuted: false, notificationAllowed: true, chatNotificationPolicyUpdatedAtMillis: 3000,
    })
  })

  it('does not navigate back when a group membership change finishes after switching conversations', async () => {
    window.confirm = vi.fn(() => true)
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let resolveLeave: ((value: { status: 'ok' }) => void) | undefined
    const leaveResult = new Promise<{ status: 'ok' }>(resolve => { resolveLeave = resolve })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.settings') return {
        target: group, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: false,
        canManage: false, viewerRole: 1, activeRuleName: '', updatedAtMillis: 1, rules: [],
      }
      if (operation === 'group.leave') return await leaveResult
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    const leaveButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('退出群聊')).length > 0)
    expect(leaveButton).toBeDefined()
    await act(async () => {
      leaveButton!.props.onClick()
      await Promise.resolve()
    })

    activeSource = other
    await act(async () => {
      arkmeUi.selectSource(other)
      await Promise.resolve()
      await Promise.resolve()
    })
    const timelineCallsAfterSwitch = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length
    await act(async () => {
      resolveLeave?.({ status: 'ok' })
      await leaveResult
      await Promise.resolve()
    })

    expect(arkmeUi.getSnapshot().selectedSource).toEqual(other)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline'))
      .toHaveLength(timelineCallsAfterSwitch)
  })

  it('applies a group notification projection without replacing the timeline', async () => {
    const visibleItem: ArkmeTimelineItem = {
      itemUid: 'group-notification-visible-message', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 40, title: '', textContent: '切换免打扰时继续可见', status: 1,
    }
    timeline = [visibleItem]
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'group.settings') return {
        target: { ...group, sourceRef: 'source-group-settings-capability' },
        selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: false,
        canManage: false, viewerRole: 1, activeRuleName: '', updatedAtMillis: 1, rules: [],
      }
      if (operation === 'group.notification.set') return { messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 }
      return await baseCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const timelineCallsBeforeMutation = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length
    const messageBeforeMutation = renderer!.root.findByProps({ 'data-arkme-message-content-line': visibleItem.itemUid })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(arkmeUi.getSnapshot().selectedSource).toMatchObject({
      sourceKey: group.sourceKey,
      sourceRef: group.sourceRef,
      displayName: group.displayName,
      latestPreview: group.latestPreview,
      latestSequence: group.latestSequence,
      isMuted: true,
    })
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': visibleItem.itemUid })).toBe(messageBeforeMutation)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline'))
      .toHaveLength(timelineCallsBeforeMutation)
  })

  it.each([target, group])('follows incoming messages only at the bottom of $kind', async source => {
    timeline = [{ itemUid: 'old', sequence: 8, senderName: 'Tison', isMe: false,
      sendAtMillis: 8, title: '', textContent: 'old message', status: 1 }]
    arkmeChatDirectory.publish([source])
    arkmeUi.selectSource(source)
    let top = 0
    let deferredHeight = 0
    let contentResized = () => {}
    const content = { getBoundingClientRect: () => ({ height: body.scrollHeight }), querySelectorAll: () => [] }
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(node: unknown) { if (node === content) contentResized = this.callback }
      disconnect() {}
    })
    const body = {
      get scrollTop() { return top },
      set scrollTop(value: number) { top = Math.max(0, Math.min(value, this.scrollHeight - 600)) },
      get scrollHeight() {
        try { return 2000 + deferredHeight + (renderer?.root.findAllByProps({ 'data-arkme-message-item-uid': 'incoming' }).length ?? 0) * 400 }
        catch { return 2000 }
      },
      clientHeight: 600,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
          : element.type === 'ul' && element.props.className?.includes('arkme-conversation-records') ? content : null,
      })
    })
    top = 1400
    act(() => renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll())
    const incoming: ArkmeTimelineItem = { ...timeline[0]!, itemUid: 'incoming', sequence: 9, sendAtMillis: 9, textContent: 'new message' }
    await act(async () => { arkmeChatTimelineDelta.publish([{ source, items: [incoming] }]) })
    expect(body.scrollHeight).toBe(2400)
    expect(top).toBe(1800)
    deferredHeight = 500
    act(() => contentResized())
    expect(top).toBe(2300)
    top = 300
    act(() => renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll())
    await act(async () => { arkmeChatTimelineDelta.publish([{ source, items: [{ ...incoming, itemUid: 'incoming-2', sequence: 10 }] }]) })
    expect(top).toBe(300)
    deferredHeight += 300
    act(() => contentResized())
    expect(top).toBe(300)
  })

  it('keeps the current group mounted and applies a complete realtime delta without a duplicate timeline read', async () => {
    const stableGroup: ArkmeSourceItem = {
      ...target,
      sourceRef: 'source-group-before-activity',
      sourceKey: 'chat:stable-group',
      kind: 'group_chat',
      displayName: '稳定群聊',
      latestSequence: 8,
    }
    timeline = [{
      itemUid: 'message-8', sequence: 8, senderName: 'Tison', isMe: false, sendAtMillis: 8,
      title: '', textContent: '刷新前消息', status: 1,
    }]
    arkmeChatDirectory.publish([stableGroup, other])
    arkmeUi.selectSource(stableGroup)

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const conversationList = renderer!.root.find(node => node.type === 'ul'
      && typeof node.props.className === 'string'
      && node.props.className.includes('arkme-conversation-records'))
    const timelineCallsBeforeProjection = mocks.callArkme.mock.calls
      .filter(([operation]) => operation === 'source.timeline').length
    const projected = {
      ...stableGroup,
      sourceRef: 'source-group-after-activity',
      latestPreview: '刷新后消息',
      activeAtMillis: 9,
      latestSequence: 9,
    }
    const deltaItem: ArkmeTimelineItem = {
      itemUid: 'message-9', sequence: 9, senderName: '我', isMe: true, sendAtMillis: 9,
      title: '', textContent: '刷新后消息', status: 1,
    }
    timeline = [timeline[0]!, deltaItem]

    await act(async () => {
      arkmeChatTimelineDelta.publish([{ source: projected, items: [deltaItem] }])
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(
      timelineCallsBeforeProjection,
    )
    expect(renderer!.root.find(node => node.type === 'ul'
      && typeof node.props.className === 'string'
      && node.props.className.includes('arkme-conversation-records'))).toBe(conversationList)
    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('刷新前消息')
    expect(rendered).toContain('刷新后消息')
  })

  it('reloads member capabilities when the selected group keeps its identity but rotates its source ref', async () => {
    const before: ArkmeSourceItem = {
      ...group,
      sourceRef: 'source-group-before-member-refresh',
      sourceKey: 'chat:stable-member-group',
    }
    const after: ArkmeSourceItem = {
      ...before,
      sourceRef: 'source-group-after-member-refresh',
    }
    arkmeChatDirectory.publish([before])
    arkmeUi.selectSource(before)
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') return {
        source: params?.sourceRef === after.sourceRef ? after : before,
        items: [], total: 0, activeCount: 0,
      }
      if (operation === 'source.timeline') return { source: before, items: [], hasMore: false }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.members', {
      sourceRef: before.sourceRef,
      activeOnly: true,
    }, expect.any(AbortSignal))

    await act(async () => {
      arkmeUi.selectSource(after)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('source.members', {
      sourceRef: after.sourceRef,
      activeOnly: true,
    }, expect.any(AbortSignal))
  })

  it('does not expose member candidates returned by a previously selected group', async () => {
    const groupA: ArkmeSourceItem = {
      ...target, sourceRef: 'source-group-a', sourceKey: 'chat:group-a', kind: 'group_chat', displayName: 'A 群',
    }
    const groupB: ArkmeSourceItem = {
      ...target, sourceRef: 'source-group-b', sourceKey: 'chat:group-b', kind: 'group_chat', displayName: 'B 群',
    }
    let resolveGroupA: ((value: unknown) => void) | undefined
    const groupAMembers = new Promise(resolve => { resolveGroupA = resolve })
    arkmeChatDirectory.clear()
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupA, groupB])
    arkmeUi.selectSource(groupA)
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members' && params?.sourceRef === groupA.sourceRef) return await groupAMembers
      if (operation === 'source.members' && params?.sourceRef === groupB.sourceRef) return {
        source: groupB,
        items: [{
          memberRef: 'member-b', mentionRef: 'mention-b', mentionDisplayName: 'B 成员', displayName: 'B 成员',
          role: 'member', status: 'active', isSelf: false, isOwner: false,
          joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.timeline') return {
        source: params?.sourceRef === groupA.sourceRef ? groupA : groupB, items: [], hasMore: false,
      }
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      if (operation === 'group.bots') return { source: groupB, items: [], total: 0 }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    await act(async () => {
      arkmeUi.selectSource(groupB)
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      resolveGroupA?.({
        source: groupA,
        items: [{
          memberRef: 'member-a', mentionRef: 'mention-a', mentionDisplayName: 'A 成员', displayName: 'A 成员',
          role: 'member', status: 'active', isSelf: false, isOwner: false,
          joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('@')
      composer.props.onSelectionChange('@', 1, 1)
      await Promise.resolve()
      await Promise.resolve()
    })
    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('B 成员')
    expect(rendered).not.toContain('A 成员')
  })

  it('uses the message nickname rules for group recall notices and updates them without refetching messages', async () => {
    activeSource = group
    arkmeChatDirectory.publish([group]); arkmeUi.selectSource(group)
    let displayName = '私人备注'
    const member = { ...activeMembers(1)[0]!, memberRef: 'recall-member' }
    const page = unifiedFixture(group, [])
    for (const [id, senderName, memberRef, isMe] of [
      ['named-recall', '账号昵称', member.memberRef, false],
      ['departed-recall', '离群成员昵称', 'departed-member', false],
      ['own-recall', '自己昵称', member.memberRef, true],
    ] as const) page.unified.events.push({ kind: 'notice', eventId: id, source: 'messages', occurredAtMillis: 6,
      orderTie: id, contentStatus: 'unavailable', text: '对方撤回了一条消息', recallSender: { senderName, memberRef, isMe } })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'source.timeline') return page
      if (operation === 'source.members') return { source: group, items: [{ ...member, displayName }], total: 1, activeCount: 1 }
      if (operation === 'group.bots') return { source: group, items: [], total: 0 }
      return base(operation, ...args)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const notice = (id: string) => renderedText(renderer!.root.findByProps({ 'data-arkme-conversation-row': id }))
    expect(notice('named-recall')).toBe('私人备注撤回了一条消息')
    expect(notice('departed-recall')).toBe('离群成员昵称撤回了一条消息')
    expect(notice('own-recall')).toBe('你撤回了一条消息')
    const reads = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    for (const next of ['群内昵称', '账号昵称', '群成员']) {
      displayName = next
      await act(async () => { await arkmeConversationMembers.ensure('test:42', group, true) })
      expect(notice('named-recall')).toBe(`${next === '群成员' ? '账号昵称' : next}撤回了一条消息`)
    }
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(reads)
  })

  it('projects current group member names into history and live message headers without rewriting snapshots', async () => {
    const currentGroup = { ...group, latestSequence: 4 }
    activeSource = currentGroup
    arkmeChatDirectory.publish([currentGroup])
    arkmeUi.selectSource(currentGroup)
    let displayName = '私人备注'
    const member = { ...activeMembers(1)[0]!, memberRef: 'sender-member', memberName: '群内昵称' }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.members') return { source: currentGroup, items: [{ ...member, displayName }], total: 1, activeCount: 1 }
      if (operation === 'group.bots') return { source: currentGroup, items: [], total: 0 }
      return await baseCall(operation, params, signal)
    })
    const historical = { itemUid: 'named-history', memberRef: member.memberRef, senderName: '用户昵称', isMe: false,
      sendAtMillis: 1, sequence: 1, title: '', textContent: '历史消息', status: 1 }
    timeline = [historical,
      { ...historical, itemUid: 'named-extension', sequence: 2, sendAtMillis: 2, extensionParentRecordUid: 'parent',
        extensionParent: { itemUid: 'parent', senderName: '引用原作者', recordOwnerUserId: 7, sequence: 1, sendAtMillis: 1, title: '', textContent: '引用原文' } },
      { ...historical, itemUid: 'departed-sender', sequence: 3, sendAtMillis: 3, memberRef: 'absent-member', senderName: '离群成员快照' },
      { itemUid: 'bot-sender', sequence: 4, sendAtMillis: 4, senderName: 'Bot 名称', isMe: false, title: '', textContent: 'Bot 消息', status: 1 },
    ]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    const header = (id: string) => renderedText(renderer!.root.findByProps({ 'data-arkme-message-item-uid': id }).findByType(ArkmeTimelineMessageHeader))
    expect(header('named-history')).toContain('私人备注')
    expect(header('named-extension')).toContain('私人备注')
    expect(header('departed-sender')).toContain('离群成员快照')
    expect(header('bot-sender')).toContain('Bot 名称')
    const reads = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    for (const next of ['群内昵称', '用户昵称']) {
      displayName = next
      await act(async () => { await arkmeConversationMembers.ensure('test:42', currentGroup, true) })
      expect(header('named-history')).toContain(next)
      expect(header('named-extension')).toContain(next)
    }
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(reads)
    displayName = '新备注'
    await act(async () => { await arkmeConversationMembers.ensure('test:42', currentGroup, true) })
    const live = { ...historical, itemUid: 'named-live', sequence: 5, sendAtMillis: 5 }
    await act(async () => {
      arkmeChatTimelineDelta.publish([{ source: { ...currentGroup, latestSequence: 5 }, items: [live] }])
      await Promise.resolve(); await Promise.resolve()
    })
    expect(header('named-live')).toContain('新备注')
    expect(historical.senderName).toBe('用户昵称')
    expect(live.senderName).toBe('用户昵称')
    expect(timeline[1]!.extensionParent?.senderName).toBe('引用原作者')
  })

  it('opens the group member profile card from a visible message mention', async () => {
    const mentionedMember: ArkmeConversationMemberItem = {
      memberRef: 'member-mentioned-cruisin',
      mentionRef: 'mention-mentioned-cruisin',
      mentionDisplayName: 'cruisin',
      displayName: '-',
      memberName: 'cruisin',
      role: 'member',
      status: 'active',
      isSelf: false,
      isOwner: false,
      joinedAtMillis: 1,
      recordCount: 0,
      mentionCount: 1,
    }
    const privateSource: ArkmeSourceItem = {
      sourceRef: 'source-mentioned-cruisin-private',
      sourceKey: 'chat:mentioned-cruisin-private',
      kind: 'private_chat',
      displayName: '-',
      activeAtMillis: 49,
      unreadCount: 0,
    }
    activeSource = group
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)
    timeline = [{
      itemUid: 'message-visible-mention',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 1,
      title: '',
      textContent: '麻烦 @历史昵称 看看，@所有人 先不用处理',
      mentions: [{
        kind: 'member',
        memberRef: mentionedMember.memberRef,
        displayName: '历史昵称',
        startIndex: 3,
        length: 5,
      }],
      status: 1,
      sequence: 1,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.members') return {
        source: group,
        items: [mentionedMember],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.timeline') return { source: group, items: timeline, hasMore: false }
      if (operation === 'group.bots') return { source: group, items: [], total: 0 }
      if (operation === 'chat.member.private.open') return { source: privateSource }
      return await baseCall(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const mention = renderer!.root.findByProps({ 'aria-label': '查看 @历史昵称' })
    expect(renderer!.root.findAllByProps({ 'aria-label': '查看 @所有人' })).toHaveLength(0)
    const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    await act(async () => {
      mention.props.onClick(clickEvent)
      await Promise.resolve()
    })

    expect(clickEvent.preventDefault).toHaveBeenCalled()
    expect(clickEvent.stopPropagation).toHaveBeenCalled()
    const card = renderer!.root.findByType(ArkmeMemberProfileCard)
    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('主题内昵称：')
    expect(rendered).toContain('cruisin')

    await act(async () => {
      card.props.onSend()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('chat.member.private.open', {
      sourceRef: group.sourceRef,
      memberRef: mentionedMember.memberRef,
    }, expect.any(AbortSignal))
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(privateSource.sourceKey)
  })

  it('opens the group member profile card from a kaomoji visible mention', async () => {
    const kaomojiMember: ArkmeConversationMemberItem = {
      memberRef: 'member-kaomoji',
      mentionRef: 'mention-kaomoji',
      mentionDisplayName: '♪(▽*)',
      displayName: '颜文字同事',
      memberName: '♪(▽*)',
      role: 'member',
      status: 'active',
      isSelf: false,
      isOwner: false,
      joinedAtMillis: 1,
      recordCount: 0,
      mentionCount: 1,
    }
    activeSource = group
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)
    timeline = [{
      itemUid: 'message-kaomoji-visible-mention',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 1,
      title: '',
      textContent: '麻烦 @♪(▽*) 看看',
      status: 1,
      sequence: 1,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.members') return {
        source: group,
        items: [kaomojiMember],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.timeline') return { source: group, items: timeline, hasMore: false }
      if (operation === 'group.bots') return { source: group, items: [], total: 0 }
      return await baseCall(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const mention = renderer!.root.findByProps({ 'aria-label': '查看 @♪(▽*)' })
    await act(async () => {
      mention.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
      await Promise.resolve()
    })

    expect(renderer!.root.findByType(ArkmeMemberProfileCard).props.member).toMatchObject({
      memberRef: 'member-kaomoji',
      displayName: '颜文字同事',
    })
  })

  it('opens send-to-self when the current user sends from a self mention profile card', async () => {
    const selfMember: ArkmeConversationMemberItem = {
      memberRef: 'member-mentioned-self',
      mentionDisplayName: '狗才',
      displayName: '狗才',
      memberName: '狗才',
      role: 'member',
      status: 'active',
      isSelf: true,
      isOwner: false,
      joinedAtMillis: 1,
      recordCount: 0,
      mentionCount: 1,
    }
    const defaultCategory: ArkmeSourceItem = {
      sourceRef: 'source-self-default',
      sourceKey: 'record:self-default',
      kind: 'default_category',
      displayName: '未分类',
      activeAtMillis: 0,
      unreadCount: 0,
    }
    activeSource = group
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group)
    timeline = [{
      itemUid: 'message-visible-self-mention',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 1,
      title: '',
      textContent: '请 @狗才 看一下',
      status: 1,
      sequence: 1,
    }]
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.members') return {
        source: group,
        items: [selfMember],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.timeline') {
        return params?.sourceRef === sendToSelf.sourceRef
          ? { source: sendToSelf, items: [], hasMore: false }
          : { source: group, items: timeline, hasMore: false }
      }
      if (operation === 'group.bots') return { source: group, items: [], total: 0 }
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return {
        directory: 'send_to_self',
        items: [sendToSelf, defaultCategory],
        hasMore: false,
      }
      return await baseCall(operation, params, signal)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const mention = renderer!.root.findByProps({ 'aria-label': '查看 @狗才' })
    const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    await act(async () => {
      mention.props.onClick(clickEvent)
      await Promise.resolve()
    })
    const card = renderer!.root.findByType(ArkmeMemberProfileCard)

    await act(async () => {
      card.props.onSend()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('sources.list', {
      directory: 'send_to_self',
      limit: 100,
    }, expect.any(AbortSignal))
    expect(mocks.callArkme.mock.calls.some(call => call[0] === 'chat.member.private.open')).toBe(false)
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(sendToSelf.sourceKey)
  })

  it('cancels a pending member private-chat open when the selected conversation changes or the card closes', async () => {
    const groupA: ArkmeSourceItem = {
      ...group, sourceRef: 'source-private-open-a', sourceKey: 'chat:private-open-a', displayName: 'A 群', latestSequence: 1,
    }
    const groupB: ArkmeSourceItem = {
      ...group, sourceRef: 'source-private-open-b', sourceKey: 'chat:private-open-b', displayName: 'B 群', latestSequence: 1,
    }
    const groupARotatedRef: ArkmeSourceItem = { ...groupA, sourceRef: 'source-private-open-a-rotated' }
    const member: ArkmeConversationMemberItem = {
      memberRef: 'member-private-open-a', displayName: 'A 成员', role: 'member', status: 'active',
      isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
    }
    const message: ArkmeTimelineItem = {
      itemUid: 'message-private-open-a', memberRef: member.memberRef, senderName: member.displayName,
      isMe: false, sendAtMillis: 1, title: '', textContent: '你好', status: 1, sequence: 1,
    }
    let resolvePrivateOpen: ((value: unknown) => void) | undefined
    let pendingPrivateOpen: Promise<unknown> = new Promise(resolve => { resolvePrivateOpen = resolve })
    const privateOpenSignals: AbortSignal[] = []
    arkmeChatDirectory.clear()
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupA, groupB])
    arkmeUi.selectSource(groupA)
    mocks.callArkme.mockImplementation(async (
      operation: string,
      params?: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') return {
        source: params?.sourceRef === groupB.sourceRef ? groupB : groupARotatedRef,
        items: params?.sourceRef === groupB.sourceRef ? [] : [member],
        total: params?.sourceRef === groupB.sourceRef ? 0 : 1,
        activeCount: params?.sourceRef === groupB.sourceRef ? 0 : 1,
      }
      if (operation === 'source.timeline') return {
        source: params?.sourceRef === groupB.sourceRef ? groupB : groupARotatedRef,
        items: params?.sourceRef === groupB.sourceRef ? [] : [message],
        hasMore: false,
      }
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      if (operation === 'chat.member.private.open') {
        if (signal !== undefined) privateOpenSignals.push(signal)
        return await pendingPrivateOpen
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '查看 A 成员' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })
    const idleButton = renderer!.root.findByProps({ 'data-arkme-profile-send-state': 'idle' })
    await act(async () => {
      idleButton.props.onClick()
      idleButton.props.onClick()
      await Promise.resolve()
    })
    const busyButton = renderer!.root.findByProps({ 'data-arkme-profile-send-state': 'loading' })
    expect(busyButton.props.disabled).toBe(true)
    await act(async () => {
      busyButton.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'chat.member.private.open')).toHaveLength(1)
    expect(privateOpenSignals).toHaveLength(1)

    await act(async () => {
      arkmeUi.selectSource(groupARotatedRef)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(privateOpenSignals[0]?.aborted).toBe(false)

    await act(async () => {
      arkmeUi.selectSource(groupB)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(privateOpenSignals[0]?.aborted).toBe(true)

    await act(async () => {
      resolvePrivateOpen?.({
        source: {
          sourceRef: 'late-private-source', sourceKey: 'chat:late-private', kind: 'private_chat',
          displayName: 'A 成员', activeAtMillis: 2, unreadCount: 0,
        },
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(groupB.sourceKey)

    pendingPrivateOpen = new Promise(resolve => { resolvePrivateOpen = resolve })
    await act(async () => {
      arkmeUi.selectSource(groupA)
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '查看 A 成员' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
      renderer!.root.findByType(ArkmeMemberProfileCard).props.onSend()
      await Promise.resolve()
    })
    expect(privateOpenSignals).toHaveLength(2)
    await act(async () => {
      renderer!.root.findByType(ArkmeMemberProfileCard).props.onClose()
      await Promise.resolve()
    })
    expect(privateOpenSignals[1]?.aborted).toBe(true)
    expect(renderer!.root.findAllByType(ArkmeMemberProfileCard)).toHaveLength(0)

    await act(async () => {
      resolvePrivateOpen?.({
        source: {
          sourceRef: 'closed-card-private-source', sourceKey: 'chat:closed-card-private', kind: 'private_chat',
          displayName: 'A 成员', activeAtMillis: 3, unreadCount: 0,
        },
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(groupA.sourceKey)
  })

  it.each(['pointer', 'keyboard'] as const)('keeps the intended mention after delayed bots (%s)', async method => {
    activeSource = { ...group, sourceRef: `source-late-bots-${method}`, sourceKey: `chat:late-bots-${method}` }
    const member = { ...activeMembers(1)[0]!, memberRef: 'member-intended', mentionRef: 'mention-intended',
      displayName: '目标成员', mentionDisplayName: '目标成员' }
    const pending = deferred<unknown>()
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.members') return { source: activeSource, items: [member], total: 1, activeCount: 1 }
      if (operation === 'group.bots') return pending.promise
      return base(operation, params, signal)
    })
    arkmeChatDirectory.publish([activeSource]); arkmeUi.selectSource(activeSource)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const composer = () => renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => { composer().props.onTextChange('@'); composer().props.onSelectionChange('@', 1, 1) })
    const options = () => renderer!.root.findAllByProps({ role: 'option' })
    const intended = options()[1]!
    const initialOrder = options().map(row => row.props.children)
    await act(async () => { intended.props.onMouseEnter() })
    await act(async () => { pending.resolve({ items: [{ botRef: 'late-bot', name: '晚到助手', installed: true, description: '' }] }) })
    expect(options().slice(0, 2).map(row => row.props.children)).toEqual(initialOrder)
    expect(intended.props['aria-selected']).toBe(true)
    await act(async () => {
      if (method === 'pointer') intended.props.onMouseDown({ preventDefault: vi.fn() })
      else composer().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() })
    })
    expect(composer().props.value).toBe('@目标成员 ')
    expect(composer().props.mentions[0].mentionRef).toBe('mention-intended')
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.bots')).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.some(call => call[0] === 'source.send')).toBe(false)
  })

  it('does not expose Bot candidates returned by a previously selected group', async () => {
    const groupA: ArkmeSourceItem = {
      ...target, sourceRef: 'source-bot-group-a', sourceKey: 'chat:bot-group-a', kind: 'group_chat', displayName: 'Bot A 群',
    }
    const groupB: ArkmeSourceItem = {
      ...target, sourceRef: 'source-bot-group-b', sourceKey: 'chat:bot-group-b', kind: 'group_chat', displayName: 'Bot B 群',
    }
    let resolveGroupABots: ((value: unknown) => void) | undefined
    const groupABots = new Promise(resolve => { resolveGroupABots = resolve })
    arkmeChatDirectory.clear()
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([groupA, groupB])
    arkmeUi.selectSource(groupA)
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') return {
        source: params?.sourceRef === groupA.sourceRef ? groupA : groupB, items: [], total: 0, activeCount: 0,
      }
      if (operation === 'source.timeline') return {
        source: params?.sourceRef === groupA.sourceRef ? groupA : groupB, items: [], hasMore: false,
      }
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      if (operation === 'group.bots' && params?.sourceRef === groupA.sourceRef) return await groupABots
      if (operation === 'group.bots' && params?.sourceRef === groupB.sourceRef) return {
        source: groupB,
        items: [{ botRef: 'bot-b', name: 'B 助手', description: '', provider: 'openclaw', installed: true }],
        total: 1,
      }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    let composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('@')
      composer.props.onSelectionChange('@', 1, 1)
      await Promise.resolve()
    })
    await act(async () => {
      arkmeUi.selectSource(groupB)
      await Promise.resolve()
      await Promise.resolve()
    })
    composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('@')
      composer.props.onSelectionChange('@', 1, 1)
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      resolveGroupABots?.({
        source: groupA,
        items: [{ botRef: 'bot-a', name: 'A 助手', description: '', provider: 'openclaw', installed: true }],
        total: 1,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('B 助手')
    expect(rendered).not.toContain('A 助手')
  })

  it('reloads account-bound member candidates when the authenticated account changes', async () => {
    const accountGroup: ArkmeSourceItem = {
      ...target, sourceRef: 'source-account-group', sourceKey: 'chat:account-group', kind: 'group_chat', displayName: '账号群',
    }
    let resolveAccountA: ((value: unknown) => void) | undefined
    const accountAMembers = new Promise(resolve => { resolveAccountA = resolve })
    let memberRequestCount = 0
    arkmeChatDirectory.clear()
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatDirectory.publish([accountGroup])
    arkmeUi.selectSource(accountGroup)
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: arkmeAuthStore.getSnapshot().auth?.status === 'authenticated'
            ? arkmeAuthStore.getSnapshot().auth!.userId
            : 0,
          displayName: '当前账号', nickname: '当前账号', avatarRef: '', arkmeId: 'current', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.members') {
        memberRequestCount += 1
        if (memberRequestCount === 1) return await accountAMembers
        return {
          source: accountGroup,
          items: [{
            memberRef: 'member-account-b', mentionRef: 'mention-account-b',
            mentionDisplayName: '账号 B 成员', displayName: '账号 B 成员',
            role: 'member', status: 'active', isSelf: false, isOwner: false,
            joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
          }],
          total: 1,
          activeCount: 1,
        }
      }
      if (operation === 'source.timeline') return { source: accountGroup, items: [], hasMore: false }
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 48 }
      if (operation === 'group.bots') return { source: accountGroup, items: [], total: 0 }
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    await act(async () => {
      arkmeConversationMembers.activateAccount('test:43')
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 43 })
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      resolveAccountA?.({
        source: accountGroup,
        items: [{
          memberRef: 'member-account-a', mentionRef: 'mention-account-a',
          mentionDisplayName: '账号 A 成员', displayName: '账号 A 成员',
          role: 'member', status: 'active', isSelf: false, isOwner: false,
          joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('@')
      composer.props.onSelectionChange('@', 1, 1)
      await Promise.resolve()
      await Promise.resolve()
    })
    const rendered = JSON.stringify(renderer!.toJSON())
    expect(memberRequestCount).toBe(2)
    expect(rendered).toContain('账号 B 成员')
    expect(rendered).not.toContain('账号 A 成员')
  })

  it('keeps one initial timeline request alive when the chat projection changes during loading', async () => {
    const loadedItem: ArkmeTimelineItem = {
      itemUid: 'message-after-reconcile', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 48, title: '', textContent: '加载完成', status: 1,
    }
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let timelineCalls = 0
    let resolveTimeline!: (page: unknown) => void
    const pendingTimeline = new Promise(resolve => { resolveTimeline = resolve })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1,
        revision: 1,
      }
      if (operation === 'source.timeline') {
        timelineCalls += 1
        return await pendingTimeline
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: true, canManage: true,
        viewerRole: 3, activeRuleName: '非主流', rules: [], updatedAtMillis: 1,
      }
      if (operation === 'source.ai-polish.notices') return []
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    await act(async () => {
      arkmeUi.chatChanged()
      await Promise.resolve()
    })

    expect(timelineCalls).toBe(1)
    await act(async () => {
      resolveTimeline({ source: group, items: [loadedItem], hasMore: false })
      await pendingTimeline
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': loadedItem.itemUid })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'aria-label': '正在加载会话内容' })).toHaveLength(0)
  })

  it('recovers the initial timeline after a transient browser transport failure', async () => {
    const loadedItem: ArkmeTimelineItem = {
      itemUid: 'message-after-retry', sequence: 784, senderName: '我', isMe: true,
      sendAtMillis: 48, title: '', textContent: '重试后加载完成', status: 1,
    }
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    let timelineCalls = 0
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        },
        cachedAtMillis: 1, revision: 1,
      }
      if (operation === 'source.timeline') {
        timelineCalls += 1
        if (timelineCalls === 1) throw new TypeError('Failed to fetch')
        return { source: group, items: [loadedItem], hasMore: false }
      }
      if (operation === 'source.ai-polish.settings') return {
        sourceRef: group.sourceRef, groupName: group.displayName, enabled: true, canManage: true,
        viewerRole: 3, activeRuleName: '非主流', rules: [], updatedAtMillis: 1,
      }
      if (operation === 'source.ai-polish.notices') return []
      throw new Error(`unexpected operation ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(timelineCalls).toBe(2)
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': loadedItem.itemUid })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'aria-label': '正在加载会话内容' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('Failed to fetch')
  })

  it('keeps the complete cached group timeline when returning from Harness with a retained realtime delta', async () => {
    timeline = Array.from({ length: 6 }, (_, index): ArkmeTimelineItem => ({
      itemUid: `message-${String(779 + index)}`,
      sequence: 779 + index,
      senderName: '我',
      isMe: true,
      sendAtMillis: 40 + index,
      title: '',
      textContent: `message-${String(779 + index)}`,
      status: 1,
    }))
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const visibleMessageIds = () => renderer!.root
      .findAll(node => typeof node.props['data-arkme-message-content-line'] === 'string')
      .map(node => node.props['data-arkme-message-content-line'])
    expect(visibleMessageIds()).toEqual(timeline.map(item => item.itemUid))

    await act(async () => {
      arkmeChatTimelineDelta.publish([{ source: group, items: [timeline[5]!] }])
    })
    await act(async () => { arkmeUi.showHarness() })
    await act(async () => {
      arkmeUi.selectSource(group)
      await Promise.resolve()
    })

    expect(visibleMessageIds()).toEqual(timeline.map(item => item.itemUid))
  })

  it('keeps the read receipt next to a forwarded card while opening its complete transcript detail', async () => {
    timeline = [{
      itemUid: 'forward-receipt', sequence: 8, senderName: '我', isMe: true, sendAtMillis: 1,
      title: '', textContent: '', status: 1,
      forwardRecords: {
        title: '会议录音', createdAtMillis: 1, summaryLines: ['甲：第一段', '乙：第二段', '乙：第三段', '甲：第四段'],
        items: [{
          senderName: '录音作者', sendAtMillis: 1, title: '', textContent: '',
          segments: ['甲', '乙', '乙', '甲'].map((speakerName, index) => ({
            speakerName, textContent: `完整转写${index + 1}`, startMillis: index * 1000, endMillis: (index + 1) * 1000,
          })),
        }],
      },
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const line = renderer!.root.findByProps({ 'data-arkme-message-content-line': 'forward-receipt' })
    const bubble = line.find(node => node.type === 'div' && node.props['aria-label'] === '打开快记详情')
    expect(bubble.props['data-arkme-message-direction']).toBe('self')
    expect(typeof bubble.props.onContextMenu).toBe('function')
    const preventContextDefault = vi.fn()
    const stopContextPropagation = vi.fn()
    act(() => {
      bubble.props.onContextMenu({
        preventDefault: preventContextDefault,
        stopPropagation: stopContextPropagation,
        clientX: 120,
        clientY: 180,
      })
    })
    expect(preventContextDefault).toHaveBeenCalledOnce()
    expect(stopContextPropagation).toHaveBeenCalledOnce()
    expect(line.findAllByProps({ 'data-arkme-read-receipt': 'unknown' })).toHaveLength(1)
    expect(bubble.findAllByProps({ 'data-arkme-read-receipt': 'unknown' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('完整转写3')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('完整转写4')

    class MediaControl {
      closest(selector: string) { return selector.includes('input') ? this : null }
    }
    vi.stubGlobal('Element', MediaControl)
    const mediaControl = new MediaControl()
    const contains = vi.fn(() => true)
    act(() => { bubble.props.onClick({ target: mediaControl, currentTarget: { contains } }) })
    expect(contains).toHaveBeenCalledWith(mediaControl)
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(0)

    // A portaled descendant bubbles through React, but is outside the card DOM.
    const portalControl = new MediaControl()
    const closest = vi.spyOn(portalControl, 'closest')
    const focus = vi.fn()
    act(() => { bubble.props.onClick({ target: portalControl, currentTarget: { contains: () => false, focus } }) })
    expect(closest).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(0)

    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', { activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const trigger = {}
    const preventDefault = vi.fn()
    await act(async () => {
      bubble.props.onKeyDown({ key: 'Enter', target: trigger, currentTarget: trigger, preventDefault })
    })
    expect(preventDefault).toHaveBeenCalledOnce()
    const detail = renderer!.root.findByProps({ 'data-arkme-note-detail': 'true' })
    expect(detail.findAllByProps({ 'data-arkme-forward-segment': 'true' })).toHaveLength(4)
    expect(detail.findAll(node => node.type === 'span' && node.props['aria-label'] === '转写说话人头像')).toHaveLength(4)
    expect(JSON.stringify(renderer!.toJSON())).toContain('完整转写4')
    await act(async () => { detail.findByProps({ 'aria-label': '关闭详情' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-message-content-line': 'forward-receipt' })).toBeDefined()
  })

  it('keeps the previous directory summary when sending fails', async () => {
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    await act(async () => {
      composer.props.onTextChange('测试')
      await Promise.resolve()
    })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile.refresh') return { profile: { userId: 42, contact: { phoneMasked: '138****0000' } } }
      if (operation === 'source.send-text') throw new Error('发送失败')
      throw new Error(`unexpected operation ${operation}`)
    })
    const sendButton = renderer!.root.findByProps({ 'aria-label': '发送消息' })
    await act(async () => {
      sendButton.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(arkmeChatDirectory.getSnapshot().sources.map(source => source.sourceRef))
      .toEqual(['source-other', 'source-harness'])
    expect(arkmeChatDirectory.getSnapshot().sources[1]).toMatchObject({
      latestPreview: '@狗才 1', activeAtMillis: 22, unreadCount: 0, latestSequence: 8,
    })
  })

  it('switches the current conversation composer into source-message extension mode without opening the detail drawer', async () => {
    timeline = [{
      itemUid: 'extension-source', messageActionRef: 'opaque-extension-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '这个谁解答一下[jm_emoji:angry_face][im_emoji:thumb_up] https://example.com', status: 1,
      contentBlocks: [{
        kind: 'image', mediaRef: 'opaque-image', fileName: 'question.png', mimeType: 'image/png', size: 12, sortOrder: 0,
      }],
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => {
      bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 })
    })
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]
    expect(extendAction).toBeDefined()
    await act(async () => { extendAction!.props.onClick(); await Promise.resolve() })

    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(0)
    const targetPreview = renderer!.root.findByProps({ 'data-arkme-composer-extension-target': 'true' })
    expect(targetPreview.findAll(node => node.children.includes('这个谁解答一下')).length).toBeGreaterThan(0)
    expect(targetPreview.findAllByProps({ 'data-arkme-rich-emoji': 'angry_face' })).toHaveLength(1)
    expect(targetPreview.findAllByProps({ 'data-arkme-rich-emoji': 'thumb_up' })).toHaveLength(1)
    expect(targetPreview.findAllByType('a')).toHaveLength(0)
    expect(targetPreview.findAll(node => node.children.includes('question.png')).length).toBeGreaterThan(0)
    expect(targetPreview.props.style).toMatchObject({
      margin: 0,
      borderRadius: '12px 12px 0 0',
      borderBottom: 0,
      background: 'var(--dsw-alias-fill-secondary, var(--dsw-alias-bg-module-platform, #f2f2f2))',
      boxShadow: 'inset 0 -1px 0 var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.10))',
    })
    expect(targetPreview.findAll(node => node.children.some(child => typeof child === 'string' && child.includes('正在延展')))).toHaveLength(0)
    const destinationHint = renderer!.root.findByProps({ 'data-arkme-composer-destination-hint': 'true' })
    // Keep the recipient hint above the extension, with the preview attached
    // directly to the separately decorated input card.
    const composerInfo = renderer!.root.findByProps({ 'data-arkme-composer-info-row': 'true' })
    const previewComponent = targetPreview.parent! // shared component adds no DOM wrapper
    expect(destinationHint.parent).toBe(composerInfo)
    const infoComponent = composerInfo.parent! // shared info row adds no DOM wrapper
    expect(infoComponent.parent).toBe(previewComponent.parent)
    expect(infoComponent.parent!.children.indexOf(infoComponent))
      .toBeLessThan(infoComponent.parent!.children.indexOf(previewComponent))
    expect(destinationHint.findAll(node => node.children.includes('正在给'))).toHaveLength(1)
    expect(destinationHint.findAll(node => node.children.includes('Harness4')).length).toBeGreaterThan(0)
    expect(destinationHint.findAll(node => node.children.includes('发消息'))).toHaveLength(1)
    const composerSurface = renderer!.root.findByProps({ className: 'arkme-conversation-composer-inner' })
    expect(composerSurface.parent).toBe(previewComponent.parent)
    expect(previewComponent.parent!.children.indexOf(composerSurface))
      .toBe(previewComponent.parent!.children.indexOf(previewComponent) + 1)
    expect(renderedComposerStyle(composerSurface)).toMatchObject({
      borderRadius: '0 0 15px 15px',
      background: 'var(--arkme-primary-composer-idle, #f6f6f6)',
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    expect(composer.props.placeholder).toBe('发送到「Harness4」…')
    await act(async () => { composer.props.onTextChange('我的补充'); await Promise.resolve() })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-extension.extend', {
      sendAtMillis: expect.any(Number),
      sourceRef: 'source-harness',
      humanMentions: [],
      botMentions: [],
      textFormat: undefined,
      messageActionRef: 'opaque-extension-action',
      textContent: '我的补充',
      recordUid: 'record-new',
      relationUid: 'relation-new',
      fileRefs: [],
      textFormat: undefined, humanMentions: [], botMentions: [],
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.placeholder).toBe('发消息给@Harness…')
  })

  it.each(['reference-refresh', 'remount', 'switch-back'] as const)('keeps the extension parent with its draft after %s', async change => {
    timeline = [{ itemUid: 'retained-parent', messageActionRef: 'retained-parent-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '应保留的父消息', status: 1 }]
    const mount = () => create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-panel'
        ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
    })
    await act(async () => { renderer = mount() })
    act(() => renderer!.root.findByProps({ 'aria-label': '打开快记详情' }).props.onContextMenu({
      preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180,
    }))
    const extend = renderer!.root.findByProps({ 'aria-label': '消息操作' }).findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extend.props.onClick() })
    act(() => renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('仍在输入的延展正文'))
    if (change === 'reference-refresh') {
      activeSource = { ...target, sourceRef: 'renewed-source-harness' }
      await act(async () => { arkmeUi.selectSource(activeSource) })
    } else if (change === 'remount') {
      await act(async () => { renderer!.unmount() })
      await act(async () => { renderer = mount() })
    } else {
      activeSource = other
      await act(async () => { arkmeUi.selectSource(other) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(0)
      activeSource = target
      await act(async () => { arkmeUi.selectSource(target) })
    }
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('仍在输入的延展正文')
    const preview = renderer!.root.findByProps({ 'data-arkme-composer-extension-target': 'true' })
    expect(renderedText(preview)).toContain('应保留的父消息')
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-extension.extend', expect.objectContaining({
      sourceRef: change === 'reference-refresh' ? 'renewed-source-harness' : target.sourceRef,
      messageActionRef: 'retained-parent-action', textContent: '仍在输入的延展正文',
    }))
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.send-text')).toBe(false)
  })

  it('omits the non-text fallback label when extending an attachment-only quick note', async () => {
    timeline = [{
      itemUid: 'extension-image-source', messageActionRef: 'opaque-extension-image-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '', status: 1,
      contentBlocks: [{
        kind: 'image', mediaRef: 'opaque-image', fileName: 'question.png', mimeType: 'image/png', size: 12, sortOrder: 0,
      }],
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extendAction.props.onClick(); await Promise.resolve() })

    const targetPreview = renderer!.root.findByProps({ 'data-arkme-composer-extension-target': 'true' })
    expect(targetPreview.findAll(node => node.children.includes('非文本快记'))).toHaveLength(0)
    expect(targetPreview.findAll(node => node.children.includes('question.png')).length).toBeGreaterThan(0)
  })

  it('uses the desktop six-node extension icon in the message action menu', async () => {
    timeline = [{
      itemUid: 'extension-icon-source', messageActionRef: 'opaque-extension-icon-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '测试', status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))

    const icon = renderer!.root.findByProps({ 'data-arkme-message-extension-icon': 'desktop' })
    expect(icon.props.viewBox).toBe('0 0 16 16')
    expect(icon.findAllByType('circle')).toHaveLength(5)
    expect(icon.findAllByType('path')).toHaveLength(2)
  })

  it('shows a successful private-chat extension as a desktop-style compound message', async () => {
    timeline = [{
      itemUid: 'extension-parent', messageActionRef: 'opaque-extension-parent-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '原消息内容', status: 1,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extendAction.props.onClick(); await Promise.resolve() })
    await act(async () => {
      renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('延展正文')
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    const sentRow = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'record-new' })
    expect(sentRow.findAll(node => node.children.includes('延展正文')).length).toBeGreaterThan(0)
    const extensionCluster = sentRow.findByProps({ 'data-arkme-extension-message-cluster': 'true' })
    expect(extensionCluster.props.style).toMatchObject({ alignItems: 'flex-end', gap: 0 })
    const parentPreview = sentRow.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent' })
    expect(parentPreview.findAll(node => node.children.includes('原消息内容')).length).toBeGreaterThan(0)
    expect(parentPreview.props.style).toMatchObject({
      marginRight: 44,
      background: 'linear-gradient(180deg, var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1, #f5f6f8)) 0%, transparent 68.06%)',
    })
    const childLine = extensionCluster.findByProps({ 'data-arkme-extension-child-line': 'true' })
    expect(childLine.props.style).toMatchObject({ flexDirection: 'row-reverse', gap: 10 })
    expect(extensionCluster.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
    expect(childLine.findByProps({ 'data-arkme-message-content-line': 'record-new' })).toBeDefined()
    expect(childLine.findAllByProps({ 'data-arkme-extension-parent-preview': 'extension-parent' })).toHaveLength(0)
  })

  it('aligns a received private-chat extension preview with the content column', async () => {
    timeline = [{
      itemUid: 'received-extension-child', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '补充内容', status: 1,
      extensionParentRecordUid: 'received-extension-parent',
      extensionParent: {
        itemUid: 'received-extension-parent', senderName: '同事', title: '', textContent: emojiSample,
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const row = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'received-extension-child' })
    const preview = row.findByProps({ 'data-arkme-extension-parent-preview': 'received-extension-parent' })
    expect(preview.props.style.marginLeft).toBe(44)
    expect(preview.findAllByProps({ 'data-arkme-rich-emoji': 'heart_eyes' })).toHaveLength(1)
    expect(preview.findAllByProps({ 'data-arkme-rich-emoji': 'thumb_up' })).toHaveLength(1)
    expect(preview.findAllByType('a')).toHaveLength(0)
    expect(preview.props.title).toContain('😍👍')
    expect(preview.props.title).not.toContain('[jm_emoji:heart_eyes]')
    const childLine = row.findByProps({ 'data-arkme-extension-child-line': 'true' })
    expect(childLine.findAllByType(ArkmeTimelineMessageHeader)).toHaveLength(0)
  })

  it.each(([
    'plain', 'live', 'cover-only', 'local-live',
  ] as const).flatMap(kind => [true, false].map(isMe => ({ kind, isMe }))))('renders $kind extension attachments (isMe=$isMe) without changing parent navigation', async ({ kind, isMe }) => {
    const motion = { kind: 'video' as const, mediaRef: 'motion-ref', fileName: 'motion.mp4', sortOrder: 1 }
    timeline = [{
      itemUid: 'extension-child', senderName: isMe ? '我' : '同事', isMe, sendAtMillis: 12,
      title: '', textContent: '延展内容', status: 1,
      extensionParent: {
        itemUid: 'extension-parent', senderName: '同事', title: '', textContent: '原消息',
        recordOwnerUserId: 7, sendAtMillis: 11,
        contentBlocks: [{
          kind: 'image', mediaRef: 'cover-ref', fileName: 'cover.jpg', sortOrder: 0,
          ...(kind === 'local-live' ? { localFileRef: 'arkme-file-v1.11111111-1111-4111-8111-111111111111' } : {}),
          ...(kind === 'plain' ? {} : { dynamicPhoto: {
            logicalUid: 'live-pair', ...(kind === 'live' || kind === 'local-live' ? { motion } : {}),
          } }),
        }],
      },
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const preview = renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent' })
    expect(preview.props.role).toBe('button')
    expect(preview.props.onClick).toBeTypeOf('function')
    expect(preview.findAllByType('button')).toHaveLength(0)
    expect(preview.findAllByType('video')).toHaveLength(0)
    const image = preview.findByType('img')
    expect(image.props.src).toBe(kind === 'local-live' ? '/arkme-self/api/files/local?ref=arkme-file-v1.11111111-1111-4111-8111-111111111111' : '/arkme-self/api/media?ref=cover-ref')
    expect(image.props.style).toMatchObject({ width: 32, height: 32 })
    const badges = preview.findAllByProps({ 'aria-label': '实况照片' })
    expect(badges).toHaveLength(kind === 'plain' ? 0 : 1)
    if (kind !== 'plain') {
      expect(badges[0].parent).toBe(image.parent)
      expect(image.parent!.props.style).toMatchObject({ position: 'relative', display: 'flex', alignSelf: 'center', flex: 'none' })
      expect(badges[0].props.style).toMatchObject({ display: 'flex', left: 2, bottom: 2, pointerEvents: 'none' })
      expect(badges[0].findByProps({ 'data-arkme-live-photo-badge': true }).props.style).toMatchObject({ width: 14, height: 14 })
      expect(badges[0].findByType('svg').props).toMatchObject({ width: 12, height: 12 })
      expect(badges[0].findAllByType('path')).toHaveLength(0)
    }
    const navigate = vi.spyOn(arkmeUi, 'showConversationTarget').mockImplementation(() => {})
    preview.props.onClick()
    for (const key of ['Enter', ' ']) {
      const preventDefault = vi.fn()
      preview.props.onKeyDown({ key, preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
    }
    preview.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() })
    expect(navigate).toHaveBeenCalledTimes(3)
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ sourceRef: 'source-harness' }), 'extension-parent', 11, 7)
    navigate.mockRestore()
  })

  it('uses a pointer cursor for a clickable extension parent preview', async () => {
    timeline = [{
      itemUid: 'extension-child', senderName: '我', isMe: true, sendAtMillis: 12,
      title: '', textContent: '延展内容', status: 1, sequence: 12,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })

    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    expect(parentPreview.props.role).toBe('button')
    expect(parentPreview.props.style.cursor).toBe('pointer')
  })

  it('centers the around-loaded extension parent in the conversation viewport', async () => {
    timeline = [{
      itemUid: 'extension-child', senderName: '我', isMe: true, sendAtMillis: 12,
      title: '', textContent: '延展内容', status: 1, sequence: 12,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }]
    aroundTimeline = [{
      itemUid: 'before-parent', senderName: '同事', isMe: false, sendAtMillis: 10,
      title: '', textContent: '更早', status: 1, sequence: 10,
    }, {
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, timeline[0]!]
    const scrollTo = vi.fn()
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:extension-parent-old',
        arkmeMessageItemUid: 'extension-parent-old',
      },
      getBoundingClientRect: () => {
        const top = 490 - conversationBody.scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const conversationBody = {
      scrollTop: 40,
      scrollHeight: 1_500,
      clientHeight: 600,
      scrollTo,
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 100, right: 600, bottom: 700, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })

    const parentPreview = renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent-old' })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline-around', {
      sourceRef: 'source-harness', itemUid: 'extension-parent-old', recordOwnerUserId: 7,
      beforeLimit: 20, afterLimit: 20, deferBotProfiles: true,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'extension-parent-old' })).toBeDefined()
    expect(scrollTo).toHaveBeenCalledWith({ top: 130, behavior: 'auto' })
  })

  it('keeps an around-loaded locate window continuous when the latest realtime item is retained', async () => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    timeline = [latestExtension]
    aroundTimeline = [{
      itemUid: 'before-parent', senderName: '同事', isMe: false, sendAtMillis: 10,
      title: '', textContent: '更早', status: 1, sequence: 10,
    }, {
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    arkmeChatTimelineDelta.publish([{ source: target, items: [latestExtension] }])
    const scrollTo = vi.fn()
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:extension-parent-old',
        arkmeMessageItemUid: 'extension-parent-old',
      },
      getBoundingClientRect: () => {
        const top = 390 - conversationBody.scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const conversationBody = {
      scrollTop: 0,
      scrollHeight: 1_500,
      clientHeight: 600,
      scrollTo,
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })

    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    const visibleItemUids = renderer!.root
      .findAll(node => typeof node.props['data-arkme-message-item-uid'] === 'string')
      .map(node => node.props['data-arkme-message-item-uid'])
    expect(visibleItemUids).toEqual(['before-parent', 'extension-parent-old', 'after-parent'])
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 130, behavior: 'auto' })

    // An explicit optimistic latest-read request must leave the around-loaded locate window.
    const incoming = { ...latestExtension, itemUid: 'new-unread-message', sequence: 51, sendAtMillis: 51, textContent: '新收到的普通消息', isMe: false }
    timeline = [incoming]
    const unreadSource = { ...target, latestSequence: 51, unreadCount: 1 }
    await act(async () => {
      arkmeChatDirectory.upsert(unreadSource)
      arkmeChatDirectory.markReadOptimistic(unreadSource, unreadSource.sourceKey, 51)
      arkmeUi.selectSource({ ...unreadSource, unreadCount: 0 })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
  })

  it('does not let an older background latest response replace an installed around window', async () => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    timeline = [latestExtension]
    aroundTimeline = [{
      itemUid: 'before-parent', senderName: '同事', isMe: false, sendAtMillis: 10,
      title: '', textContent: '更早', status: 1, sequence: 10,
    }, {
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    const conversationBody = {
      scrollTop: 0, scrollHeight: 1_500, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => renderer?.root.findAllByProps({
        'data-arkme-message-item-uid': 'extension-parent-old',
      }).length === 1 ? [{
          dataset: { arkmeMessageItemUid: 'extension-parent-old' },
          getBoundingClientRect: () => ({ left: 0, top: 300, right: 600, bottom: 380, width: 600, height: 80 }),
        }] : []),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? conversationBody
          : element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })

    const staleLatest = deferred<unknown>()
    const previousImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) => {
      if (operation === 'source.timeline' && (params as { cursor?: unknown } | undefined)?.cursor === undefined) {
        return await staleLatest.promise
      }
      return await previousImplementation(operation, params, signal)
    })
    await act(async () => {
      arkmeUi.chatChanged()
      await Promise.resolve(); await Promise.resolve()
    })
    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      staleLatest.resolve({ source: target, items: [latestExtension], hasMore: false })
      await staleLatest.promise
      await Promise.resolve(); await Promise.resolve()
    })

    const visibleItemUids = renderer!.root
      .findAll(node => typeof node.props['data-arkme-message-item-uid'] === 'string')
      .map(node => node.props['data-arkme-message-item-uid'])
    expect(visibleItemUids).toEqual(['before-parent', 'extension-parent-old', 'after-parent'])
    expect(conversationBody.scrollTo).toHaveBeenCalledTimes(1)
  })

  it('does not start a background latest refresh while an around request is pending', async () => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    timeline = [latestExtension]
    const pendingAround = deferred<unknown>()
    const pendingLatest = deferred<unknown>()
    let pendingBackgroundCalls = 0
    const conversationBody = {
      scrollTop: 0, scrollHeight: 1_500, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => renderer?.root.findAllByProps({
        'data-arkme-message-item-uid': 'extension-parent-old',
      }).length === 1 ? [{
          dataset: { arkmeMessageItemUid: 'extension-parent-old' },
          getBoundingClientRect: () => ({ left: 0, top: 300, right: 600, bottom: 380, width: 600, height: 80 }),
        }] : []),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? conversationBody
          : element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const previousImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) => {
      if (operation === 'source.timeline-around') return await pendingAround.promise
      if (operation === 'source.timeline' && (params as { cursor?: unknown } | undefined)?.cursor === undefined) {
        pendingBackgroundCalls += 1
        return await pendingLatest.promise
      }
      return await previousImplementation(operation, params, signal)
    })

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent-old' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      arkmeUi.chatChanged()
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      pendingAround.resolve({
        source: target,
        items: [{
          itemUid: 'before-parent', senderName: '同事', isMe: false, sendAtMillis: 10,
          title: '', textContent: '更早', status: 1, sequence: 10,
        }, {
          itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
          title: '', textContent: '较早的原快记', status: 1, sequence: 11,
        }, {
          itemUid: 'after-parent', senderName: '同事', isMe: false, sendAtMillis: 12,
          title: '', textContent: '稍后', status: 1, sequence: 12,
        }],
        anchorItemUid: 'extension-parent-old', anchorSequence: 11, anchorIndex: 1,
        olderHasMore: false, newerHasMore: false,
      })
      await pendingAround.promise
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    pendingLatest.resolve({ source: target, items: [latestExtension], hasMore: false })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(pendingBackgroundCalls).toBe(0)
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'extension-parent-old' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestExtension.itemUid })).toHaveLength(0)
  })

  it.each(['around', 'latest'] as const)('replays a timeline invalidation after a pending %s navigation without replacing its window', async navigation => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', timelineItemKey: 'timeline-latest', senderName: '我', isMe: true,
      sendAtMillis: 50, title: '', textContent: '当前延展旧正文', status: 1, sequence: 50, recordVersion: 3,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '历史旧正文',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    const historicalItems: ArkmeTimelineItem[] = [10, 11, 12].map(sequence => ({
      itemUid: sequence === 11 ? 'extension-parent-old' : `history-${sequence}`,
      timelineItemKey: `timeline-${sequence}`, senderName: '同事', isMe: false,
      sendAtMillis: sequence, title: '', textContent: sequence === 11 ? '历史旧正文' : `相邻消息${sequence}`,
      status: 1, sequence, recordVersion: 3,
    }))
    const sentItem: ArkmeTimelineItem = {
      itemUid: 'sent-sticker', senderName: '我', isMe: true, sendAtMillis: 51,
      title: '', textContent: '刚发送的表情', status: 1, sequence: 51,
    }
    timeline = [latestExtension]
    aroundTimeline = historicalItems
    const conversationBody = {
      scrollTop: 0, scrollHeight: 1_500, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => renderer?.root.findAllByProps({
        'data-arkme-message-item-uid': 'extension-parent-old',
      }).length === 1 ? [{
          dataset: { arkmeMessageItemUid: 'extension-parent-old' },
          getBoundingClientRect: () => ({ left: 0, top: 300, right: 600, bottom: 380, width: 600, height: 80 }),
        }] : []),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? conversationBody
          : element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const pendingNavigation = deferred<unknown>()
    let navigationResolved = false
    let navigationSignal: AbortSignal | undefined
    let latestNavigation: Promise<void> | undefined
    const refreshReads: { sourceRef: string; limit: number; cursor?: { beforeSequence?: number } }[] = []
    const previousImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === (navigation === 'around' ? 'source.timeline-around' : 'source.timeline')
        && !navigationResolved) {
        navigationSignal ??= signal
        return await pendingNavigation.promise
      }
      if (operation === 'source.timeline' && navigationResolved) {
        refreshReads.push(params)
        const refreshed = navigation === 'around'
          ? historicalItems.map(item => item.sequence === 11
            ? { ...item, recordVersion: 4, textContent: '历史更新后的正文' } : item)
          : [{ ...latestExtension, recordVersion: 4, textContent: '最新更新后的正文' }, sentItem]
        return { source: target, items: refreshed, hasMore: false }
      }
      return await previousImplementation(operation, params, signal)
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent-old' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    if (navigation === 'latest') {
      expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'extension-parent-old' })).toBeDefined()
      await act(async () => {
        latestNavigation = renderer!.root.findByType(ArkmeEmojiPicker).props.onStickerSent()
        await Promise.resolve(); await Promise.resolve()
      })
    }
    expect(navigationSignal).toBeDefined()
    await act(async () => {
      arkmeChatTimelineDelta.applyTimelineChange({
        sourceKey: target.sourceKey!, timelineItemKey: navigation === 'around' ? 'timeline-11' : 'timeline-latest',
        changeKind: 'reedited', changeVersion: 4, relationTerminal: false,
        throughSequence: navigation === 'around' ? 11 : 50,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(navigationSignal!.aborted).toBe(false)
    await act(async () => {
      navigationResolved = true
      pendingNavigation.resolve(navigation === 'around' ? {
        source: target, items: historicalItems,
        anchorItemUid: 'extension-parent-old', anchorSequence: 11, anchorIndex: 1,
        olderHasMore: false, newerHasMore: false,
      } : { source: target, items: [latestExtension, sentItem], hasMore: false })
      await pendingNavigation.promise
      if (latestNavigation !== undefined) await latestNavigation
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(refreshReads).toEqual([{
      sourceRef: target.sourceRef, limit: 100, background: true, deferBotProfiles: true,
      ...(navigation === 'around' ? { cursor: { beforeSequence: 13 } } : {}),
    }])
    const visibleItemUids = renderer!.root
      .findAll(node => typeof node.props['data-arkme-message-item-uid'] === 'string')
      .map(node => node.props['data-arkme-message-item-uid'])
    expect(visibleItemUids).toEqual(navigation === 'around'
      ? ['history-10', 'extension-parent-old', 'history-12']
      : ['extension-child-latest', 'sent-sticker'])
    expect(JSON.stringify(renderer!.toJSON())).toContain(navigation === 'around' ? '历史更新后的正文' : '最新更新后的正文')
  })

  it('merges simultaneous older and newer around pages without cancelling either direction', async () => {
    timeline = [{
      itemUid: 'extension-child', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }]
    aroundTimeline = [{
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent-12', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    aroundOlderHasMore = true
    aroundOlderCursor = { beforeSequence: 11 }
    aroundNewerHasMore = true
    aroundNewerCursor = { afterSequence: 12 }
    const olderPage = deferred<unknown>()
    const newerPage = deferred<unknown>()
    const previousImplementation = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: unknown, signal?: AbortSignal) => {
      const cursor = (params as { cursor?: { beforeSequence?: number; afterSequence?: number } } | undefined)?.cursor
      const pending = cursor?.beforeSequence === 11 ? olderPage : cursor?.afterSequence === 12 ? newerPage : undefined
      if (operation === 'source.timeline' && pending !== undefined) {
        signal?.addEventListener('abort', () => { pending.reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
        return await pending.promise
      }
      return await previousImplementation(operation, params, signal)
    })
    const olderObservers: IntersectionObserverCallback[] = []
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '1200px 0px 0px') olderObservers.push(callback)
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return [] }
      readonly root = null
      readonly rootMargin = ''
      readonly thresholds = []
    })
    const conversationBody = {
      scrollTop: 0, scrollHeight: 1_500, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => renderer?.root.findAllByProps({
        'data-arkme-message-item-uid': 'extension-parent-old',
      }).length === 1 ? [{
          dataset: { arkmeMessageItemUid: 'extension-parent-old' },
          getBoundingClientRect: () => ({ left: 0, top: 300, right: 600, bottom: 380, width: 600, height: 80 }),
        }] : []),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body'
          ? conversationBody
          : element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'extension-parent-old' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(olderObservers).toHaveLength(1)
    expect(newerObservers).toHaveLength(1)
    await act(async () => {
      arkmeMessagePreparing.activateAccount('test:42')
      arkmeMessagePreparing.apply({ type: 'message-preparing', revision: 1, sourceKey: target.sourceKey!, actorKey: 'peer',
        prepareAtMillis: 48, expireAtMillis: 5048, preparingState: 1, stateVersion: 48, eventAtMillis: 48,
        chatConnectionGeneration: 1, chatRevision: 1 })
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)

    act(() => {
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
    await act(async () => {
      newerPage.resolve({ source: target, items: [{
        itemUid: 'newer-13', senderName: '同事', isMe: false, sendAtMillis: 13,
        title: '', textContent: '更新', status: 1, sequence: 13,
      }], hasMore: true, nextCursor: { afterSequence: 13 } })
      olderPage.resolve({ source: target, items: [{
        itemUid: 'older-10', senderName: '同事', isMe: false, sendAtMillis: 10,
        title: '', textContent: '更早', status: 1, sequence: 10,
      }], hasMore: true, nextCursor: { beforeSequence: 10 } })
      await Promise.all([olderPage.promise, newerPage.promise])
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'older-10' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'newer-13' })).toBeDefined()
    await act(async () => {
      olderObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', {
      sourceRef: target.sourceRef, limit: 40, cursor: { beforeSequence: 10 }, deferBotProfiles: true,
    }, expect.any(AbortSignal))
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', {
      sourceRef: target.sourceRef, limit: 40, cursor: { afterSequence: 13 }, deferBotProfiles: true,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-preparing': true })).toHaveLength(1)
  })

  it.each(['success', 'error', 'stalled', 'missing-cursor', 'empty-page', 'history-end', 'non-message-anchor', 'switch', 'switch-error', 'user-scroll', 'user-scroll-visible', 'deleted-during-read', 'edited-during-read'] as const)(
    'keeps unified interwoven events in the paged window: %s', async mode => {
      const latest: ArkmeTimelineItem = { itemUid: 'window-latest', sequence: 100, sendAtMillis: 100,
        senderName: '同事', isMe: false, title: '', textContent: '最新', status: 1 }
      const older = { ...latest, itemUid: 'window-older', timelineItemKey: 'window-older-key', sequence: 50, sendAtMillis: 50, recordVersion: 1 }
      const pending = deferred<unknown>()
      const recovery = deferred<unknown>()
      let olderReads = 0
      const moments = Array.from({ length: 21 }, (_, i) => ({ momentId: `prelude-${i}`, momentRef: `ref-${i}`,
        occurredAtMillis: i + 40, groupName: '群聊', senderName: '同事', senderIsMe: false, summary: '互动', degraded: false }))
      const baseCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
        if (operation === 'source.timeline') {
          if (params?.sourceRef === other.sourceRef) return { source: other, items: [], hasMore: false }
          if ((params?.cursor as any)?.unified?.mode === 'refresh') return unifiedFixture(target,
            mode === 'deleted-during-read' ? [latest] : [{ ...older, ...(mode === 'edited-during-read' ? { recordVersion: 2, textContent: '编辑后的正文' } : {}) }, latest], moments, false, { beforeSequence: 50 })
          if (params?.cursor === undefined) return unifiedFixture(target, [latest], moments, true, { beforeSequence: 100 })
          const page: any = await (++olderReads === 1 ? pending.promise : recovery.promise)
          return unifiedFixture(target, page.items, [], page.hasMore, page.nextCursor)
        }
        if (operation === 'source.interwoven-moments') return { state: 'success', preparedAtMillis: 48,
          moments: Array.from({ length: 21 }, (_, i) => ({ momentId: `prelude-${i}`, momentRef: `ref-${i}`,
            occurredAtMillis: i + 40, groupName: '群聊', senderName: '同事', senderIsMe: false,
            summary: '互动', degraded: false })) }
        return await baseCall(operation, params, signal)
      })
      let scrollTop = 0
      const row = (id: string, top: number) => ({ dataset: { arkmeConversationRow: id },
        getBoundingClientRect: () => ({ top: top - scrollTop, bottom: top + 80 - scrollTop, height: 80 }) })
      const body = { get scrollTop() { return scrollTop }, set scrollTop(value: number) { scrollTop = value },
        scrollHeight: 3000, clientHeight: 600, scrollTo: vi.fn(),
        getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
        querySelectorAll: () => {
          let applied = false
          try { applied = renderer?.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid }).length === 1 }
          catch { /* The scroll cleanup also reads geometry after the renderer unmounts. */ }
          const prepend = applied ? 400 : 0
          const keepMoment = mode === 'success' || mode === 'history-end' || mode === 'non-message-anchor'
          return [row('moment:prelude-20', 20 + (keepMoment ? prepend : 0)),
            row('message:window-latest', (mode === 'non-message-anchor' ? 800 : 100) + prepend)]
        } }
      const callbacks: IntersectionObserverCallback[] = []
      vi.stubGlobal('IntersectionObserver', class {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          if (options?.rootMargin === '1200px 0px 0px') callbacks.push(callback)
        }
        observe() {} disconnect() {}
      })
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
            : element.props.className === 'arkme-conversation-panel'
              ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
              : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
        })
        await Promise.resolve(); await Promise.resolve()
      })
      const calls = () => mocks.callArkme.mock.calls.filter(([op, params]) => op === 'source.timeline' && (params?.cursor as any)?.unified?.mode === 'older')
      expect(renderer!.root.findAll(node => node.type === 'li' && node.props['data-arkme-interwoven-card'] !== undefined)).toHaveLength(21)
      expect(renderer!.root.findAllByProps({ 'data-arkme-interwoven-expand': true })).toHaveLength(0)
      expect(calls()).toHaveLength(0)
      expect(renderer!.root.findAll(node => node.type === 'li' && node.props['data-arkme-interwoven-card'] !== undefined)).toHaveLength(21)
      scrollTop = 0
      const intersect = async (near = true) => { await act(async () => {
        callbacks.at(-1)!([{ isIntersecting: near } as IntersectionObserverEntry], {} as IntersectionObserver)
        await Promise.resolve()
      }) }
      await intersect(); await intersect()
      expect(calls()).toHaveLength(1)
      if (mode === 'deleted-during-read') await act(async () => {
        arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: older.timelineItemKey,
          changeKind: 'deleted', changeVersion: 2, relationTerminal: false, throughSequence: 100 })
        await Promise.resolve()
      })
      if (mode === 'edited-during-read') await act(async () => {
        arkmeChatTimelineDelta.publish([{ source: target, items: [{ ...older, recordVersion: 2, textContent: '编辑后的正文' }] }])
        await Promise.resolve()
      })
      if (mode === 'user-scroll') scrollTop = 300
      if (mode === 'user-scroll-visible') scrollTop = 120
      if (mode === 'switch' || mode === 'switch-error') await act(async () => { arkmeUi.selectSource(other); await Promise.resolve() })
      await act(async () => {
        if (mode === 'error' || mode === 'switch-error') pending.reject(new ArkmeClientError({ code: 'denied', message: '读取失败', retryable: false }))
        else pending.resolve({ source: target, items: mode === 'empty-page' ? [] : [older], hasMore: mode !== 'history-end',
          ...(mode === 'missing-cursor' || mode === 'history-end' ? {} : {
            nextCursor: { beforeSequence: mode === 'stalled' ? 100 : 50 },
          }) })
        await pending.promise.catch(() => undefined); await Promise.resolve(); await Promise.resolve()
      })
      if (mode === 'success') {
        expect(scrollTop).toBe(400)
        expect(renderer!.root.findAllByProps({ 'data-arkme-interwoven-prelude': true })).toHaveLength(0)
        expect(renderer!.root.findAll(node => node.type === 'li' && node.props['data-arkme-interwoven-card'] !== undefined)).toHaveLength(21)
      } else if (mode === 'history-end') {
        expect(scrollTop).toBe(400)
        expect(renderer!.root.findAllByProps({ 'data-arkme-interwoven-prelude': true })).toHaveLength(0)
        expect(renderer!.root.findAll(node => node.type === 'li' && node.props['data-arkme-interwoven-card'] !== undefined)).toHaveLength(21)
        expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更早消息')
      } else if (mode === 'non-message-anchor') expect(scrollTop).toBe(400)
      else if (mode === 'user-scroll') expect(scrollTop).toBe(300)
      else if (mode === 'user-scroll-visible') expect(scrollTop).toBe(520)
      else if (mode === 'edited-during-read') expect(renderedText(renderer!.toJSON())).toContain('编辑后的正文')
      else expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid })).toHaveLength(0)
      const continues = mode === 'success' || mode === 'empty-page'
      const failed = mode === 'error' || mode === 'stalled' || mode === 'missing-cursor'
      await intersect(continues || failed)
      expect(calls()).toHaveLength(continues ? 2 : 1)
      if (failed) {
        const retry = renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '重试加载更早消息')
        await act(async () => { retry.props.onClick(); retry.props.onClick(); await Promise.resolve() })
        expect(calls()).toHaveLength(2)
        expect(calls()[1]?.[1]?.cursor).toEqual({ unified: { mode: 'older', cursor: 'cursor:100' } })
        await act(async () => { recovery.resolve({ source: target, items: [older], hasMore: false }); await recovery.promise })
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid })).toHaveLength(1)
        expect(renderedText(renderer!.toJSON())).not.toContain('重试加载更早消息')
      }
      if (continues) {
        expect(calls()[1]?.[1]?.cursor).toEqual({ unified: { mode: 'older', cursor: 'cursor:50' } })
        await act(async () => { recovery.resolve({ source: target, items: [older], hasMore: false }); await recovery.promise })
        expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid })).toHaveLength(1)
      }
      if (mode === 'switch-error') {
        expect(renderedText(renderer!.toJSON())).not.toContain('读取失败')
      }
    })

  it.each([target, group].flatMap(selected => [false, true].flatMap(allBlocked =>
    ['此消息受隐私保护', '原消息未找到'].map(text => ({ selected, allBlocked, text })))))(
    'hides $text without leaving a row in $selected.kind (all blocked=$allBlocked)', async ({ selected, allBlocked, text }) => {
    activeSource = selected
    arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const blocked: ArkmeTimelineItem = { itemUid: 'blocked-body', sequence: 50, sendAtMillis: 50,
      senderName: '', isMe: false, title: '', textContent: text, status: 0, quickNoteDetailsSupported: false }
    const visible = { ...blocked, itemUid: 'readable-body', sequence: 49, sendAtMillis: 49, textContent: '仍然可以阅读的正文', status: 1 }
    const page = unifiedFixture(selected, allBlocked ? [blocked] : [visible, blocked])
    page.unified.events.at(-1)!.contentStatus = 'unavailable'
    page.unified.events.push({ kind: 'notice', source: 'messages', eventId: 'hidden-slot', occurredAtMillis: 51,
      orderTie: 'hidden-slot', contentStatus: 'unavailable', text, hidden: true })
    if (!allBlocked) page.unified.events.push({ kind: 'notice', source: 'messages', eventId: 'recall', occurredAtMillis: 52,
      orderTie: 'recall', contentStatus: 'unavailable', text: '你撤回了一条消息' })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => operation === 'source.timeline'
      ? Promise.resolve(page) : base(operation, params, signal))
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': blocked.itemUid })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-conversation-row': `message:${blocked.itemUid}` })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-conversation-row': 'hidden-slot' })).toHaveLength(0)
    expect(renderedText(renderer!.toJSON())).not.toContain(text)
    if (!allBlocked) {
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': visible.itemUid })).toHaveLength(1)
      expect(renderedText(renderer!.root.findByProps({ 'data-arkme-conversation-row': 'recall' }).props.children)).toBe('你撤回了一条消息')
    }
    expect(renderedText(renderer!.toJSON())).not.toContain('内容暂时不可用')
  })

  it('retries linked content once through the shared refresh owner while keeping message bodies', async () => {
    const recent: ArkmeTimelineItem = { itemUid: 'existing-body', sequence: 50, sendAtMillis: 50,
      senderName: '同事', isMe: false, title: '', textContent: '已经显示的消息', status: 1 }
    const partial = unifiedFixture(target, [recent])
    partial.unified.events.push({ kind: 'notice', eventId: 'linked-pending', source: 'wechat_import', occurredAtMillis: 51,
      orderTie: 'linked-pending', contentStatus: 'unavailable', text: '关联内容加载失败', retryable: true })
    partial.unified.complete = false
    partial.unified.sources.find(source => source.source === 'wechat_import')!.status = 'gap'
    const base = mocks.callArkme.getMockImplementation()!
    let refreshes = 0
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if (params?.cursor?.unified?.mode === 'refresh') { refreshes++; return Promise.resolve(unifiedFixture(target, [recent])) }
      return Promise.resolve(partial)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const notice = renderer!.root.findByProps({ 'data-arkme-conversation-row': 'linked-pending' })
    expect(renderedText(notice.props.children)).toContain('关联内容加载失败')
    await act(async () => { notice.findByType('button').props.onClick(); notice.findByType('button').props.onClick(); await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(refreshes).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-conversation-row': 'linked-pending' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': recent.itemUid })).toHaveLength(1)
  })

  it('retains the readable window while an unclassified older read retries and recovers', async () => {
    const recent: ArkmeTimelineItem = { itemUid: 'existing-body', sequence: 50, sendAtMillis: 50,
      senderName: '同事', isMe: false, title: '', textContent: '已经显示的消息', status: 1 }
    const older = { ...recent, itemUid: 'recovered-body', sequence: 20, sendAtMillis: 20, textContent: '补齐的历史消息' }
    const recovery = deferred<unknown>()
    let attempts = 0
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation !== 'source.timeline') return base(operation, params, signal)
      if (!params?.cursor) return Promise.resolve(unifiedFixture(target, [recent], [], true, { beforeSequence: 50 }))
      if (++attempts === 1) throw new ArkmeClientError({ code: 'chat-timeline-content-pending', message: '消息正文暂时未加载完成，请稍后重试', retryable: true })
      return recovery.promise
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => {
      renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息').props.onClick()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(attempts).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': recent.itemUid })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('内容暂时不可用')
    await act(async () => { recovery.resolve(unifiedFixture(target, [older])) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': recent.itemUid })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid })).toHaveLength(1)
  })

  it('merges a cached older cursor without a network request for that page', async () => {
    const recent: ArkmeTimelineItem = { itemUid: 'cached-new', sequence: 50, sendAtMillis: 50,
      senderName: '同事', isMe: false, title: '', textContent: '最近消息', status: 1 }
    const historical = { ...recent, itemUid: 'cached-old', sequence: 20, sendAtMillis: 20, textContent: '缓存历史' }
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => operation === 'source.timeline'
      ? unifiedFixture(target, [recent], [], true, { beforeSequence: 50 })
      : base(operation, params, signal))
    mocks.localTimeline.mockImplementation(async params => {
      if (params.cursor.unified.cursor !== 'cursor:50') throw new Error('No entry cache')
      return { ...unifiedFixture(target, [historical]), cache: { origin: 'local', persistence: 'committed', stale: false } }
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    const more = renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息')
    await act(async () => { more.props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'cached-old' })).toHaveLength(1)
    expect(mocks.localTimeline).toHaveBeenCalledWith(expect.objectContaining({
      cursor: { unified: { mode: 'older', cursor: 'cursor:50', cacheOnly: true } },
    }), expect.any(AbortSignal))
    expect(mocks.callArkme.mock.calls.filter(([op, params]) => op === 'source.timeline' && params?.cursor)).toHaveLength(0)
  })

  it.each(['history-pending', 'history-error', 'interwoven-pending'] as const)(
    'completes an ordinary send independently of %s', async mode => {
      const pending = deferred<unknown>()
      const latest: ArkmeTimelineItem = { itemUid: 'existing-history', sequence: 100, sendAtMillis: 100,
        senderName: '同事', isMe: false, title: '', textContent: '已有消息', status: 1 }
      const baseCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
        if (operation === 'source.timeline') return params?.cursor === undefined
          ? { source: target, items: [latest], hasMore: true, nextCursor: { beforeSequence: 100 } }
          : await pending.promise
        if (operation === 'source.interwoven-moments' && mode === 'interwoven-pending') return await pending.promise
        return await baseCall(operation, params, signal)
      })
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />); await Promise.resolve() })
      if (mode !== 'interwoven-pending') {
        await act(async () => {
          renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息').props.onClick()
          await Promise.resolve()
        })
      }
      if (mode === 'history-error') await act(async () => {
        pending.reject(new ArkmeClientError({ code: 'denied', message: '历史读取失败', retryable: false }))
        await pending.promise.catch(() => undefined)
      })
      await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('正常发送'); await Promise.resolve() })
      const send = renderer!.root.findByProps({ 'aria-label': '发送消息' })
      expect(send.props.disabled).toBe(false)
      await act(async () => { send.props.onClick(); await Promise.resolve(); await Promise.resolve() })
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.send-text')).toHaveLength(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latest.itemUid })).toHaveLength(1)
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('')
      await act(async () => {
        if (mode === 'interwoven-pending') pending.resolve({ state: 'empty', moments: [], preparedAtMillis: 1 })
        else if (mode === 'history-pending') pending.resolve({ source: target, items: [], hasMore: false })
        await Promise.resolve()
      })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latest.itemUid })).toHaveLength(1)
    })

  it.each(['messages-first', 'moments-first', 'empty-messages', 'switch-before-moments'] as const)(
    'projects unified bootstrap completeness and ignores obsolete scope: %s', async mode => {
      const first = deferred<unknown>(); const refreshed = deferred<unknown>()
      const latest: ArkmeTimelineItem = { itemUid: 'bootstrap-message', sequence: 100, sendAtMillis: 100,
        senderName: '同事', isMe: false, title: '', textContent: '统一消息正文', status: 1 }
      const cards = Array.from({ length: 3 }, (_, i) => ({ momentId: `bootstrap-card-${i}`, momentRef: `card-ref-${i}`,
        occurredAtMillis: i + 40, groupName: '群聊', senderName: '同事', senderIsMe: false, summary: '互动', degraded: false }))
      const base = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation(async (operation, params, signal) => {
        if (operation === 'source.timeline') {
          if (params?.sourceRef === other.sourceRef) return unifiedFixture(other, [])
          return params?.cursor?.unified?.mode === 'refresh' ? refreshed.promise : first.promise
        }
        return base(operation, params, signal)
      })
      await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
      if (mode === 'switch-before-moments') await act(async () => { arkmeUi.selectSource(other) })
      const initial = unifiedFixture(target, mode === 'messages-first' ? [latest] : [], mode === 'messages-first' ? [] : cards)
      if (mode !== 'empty-messages') {
        initial.unified.complete = false
        initial.unified.sources.find(source => source.source === (mode === 'messages-first' ? 'interwoven' : 'messages'))!.status = 'gap'
      }
      await act(async () => { first.resolve(initial) })
      const count = () => renderer!.root.findAll(node => node.type === 'li' && node.props['data-arkme-interwoven-card'] !== undefined).length
      if (mode === 'switch-before-moments') { expect(count()).toBe(0); return }
      expect(count()).toBe(mode === 'messages-first' ? 0 : 3)
      expect(renderedText(renderer!.toJSON())).not.toContain('部分时间线内容暂未加载')
      await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({ sourceKey: target.sourceKey!, timelineItemKey: 'bootstrap', changeKind: 'reedited', changeVersion: 1, relationTerminal: false, throughSequence: 0 }) })
      expect(count()).toBe(mode === 'messages-first' ? 0 : 3)
      await act(async () => { refreshed.resolve(unifiedFixture(target, mode === 'empty-messages' ? [] : [latest], cards)) })
      expect(count()).toBe(3)
      expect(renderedText(renderer!.toJSON())).not.toContain('部分时间线内容暂未加载')
      expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.interwoven-moments')).toBe(false)
    })

  it.each(['group_chat', 'send_to_self', 'topic'] as const)('preserves the %s owner cursor through shared older paging', async kind => {
    const selected = { ...target, kind, sourceKey: `${kind}:cursor-owner`, sourceRef: `${kind}-ref` }
    const cursor = kind === 'group_chat' ? { beforeSequence: 100 } : { sendAtMillis: 100, itemUid: 'record-100' }
    const latest: ArkmeTimelineItem = { itemUid: 'owner-latest', sendAtMillis: 100,
      senderName: '同事', isMe: false, title: '', textContent: '当前内容', status: 1 }
    const older = { ...latest, itemUid: 'owner-older', sendAtMillis: 50 }
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'sources.list') return { directory: params?.directory ?? 'root',
        items: params?.directory === 'send_to_self' ? [sendToSelf, selected] : [selected, other], hasMore: false }
      if (operation === 'source.timeline') return { source: selected, items: params?.cursor === undefined ? [latest] : [older],
        hasMore: params?.cursor === undefined, ...(params?.cursor === undefined ? { nextCursor: cursor } : {}) }
      return await baseCall(operation, params, signal)
    })
    arkmeChatDirectory.publish([selected, other])
    arkmeUi.selectSource(selected)
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />); await Promise.resolve() })
    await act(async () => {
      renderer!.root.find(node => node.type === 'button' && renderedText(node.props.children) === '继续加载更早消息').props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', { sourceRef: selected.sourceRef, limit: 40, cursor,
      ...(kind === 'group_chat' ? { deferBotProfiles: true } : {}) }, expect.any(AbortSignal))
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.interwoven-moments')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': older.itemUid })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更早消息')
  })

  it('continues newer prefetch while the bottom reserve is still low', async () => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    const page13: ArkmeTimelineItem = {
      itemUid: 'after-parent-13', senderName: '同事', isMe: false, sendAtMillis: 13,
      title: '', textContent: '更新一页', status: 1, sequence: 13,
    }
    const liveDelta: ArkmeTimelineItem = {
      itemUid: 'live-after-locate', senderName: '同事', isMe: false, sendAtMillis: 51,
      title: '', textContent: '已经回到实时窗口', status: 1, sequence: 51,
    }
    timeline = [latestExtension]
    aroundTimeline = [{
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent-12', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    aroundNewerHasMore = true
    aroundNewerCursor = { afterSequence: 12 }
    newerTimelinePages.set(12, { items: [page13], hasMore: true, nextCursor: { afterSequence: 13 } })
    newerTimelinePages.set(13, { items: [latestExtension], hasMore: false })
    arkmeChatTimelineDelta.publish([{ source: target, items: [latestExtension] }])
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return [] }
      readonly root = null
      readonly rootMargin = ''
      readonly thresholds = []
    })
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:extension-parent-old',
        arkmeMessageItemUid: 'extension-parent-old',
      },
      getBoundingClientRect: () => {
        const top = 390 - conversationBody.scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const conversationBody = {
      scrollTop: 0,
      get scrollHeight() {
        return (renderer?.root.findAllByProps({ 'data-arkme-message-item-uid': page13.itemUid }).length ?? 0) > 0 ? 1_800 : 1_500
      },
      clientHeight: 600,
      scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    const sentinel = {}
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          if (element.props.style?.width === '100%' && element.props.style?.height === 1) return sentinel
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    expect(newerObservers).toHaveLength(1)
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', {
      sourceRef: target.sourceRef, limit: 40, cursor: { afterSequence: 12 }, deferBotProfiles: true,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': page13.itemUid })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': latestExtension.itemUid })).toHaveLength(0)

    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline', {
      sourceRef: target.sourceRef, limit: 40, cursor: { afterSequence: 13 }, deferBotProfiles: true,
    }, expect.any(AbortSignal))
    await act(async () => {
      arkmeChatTimelineDelta.publish([{ source: target, items: [liveDelta] }])
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': liveDelta.itemUid })).toBeDefined()
  })

  it('preserves the viewport when a newer page appends at the loaded bottom', async () => {
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    const firstNewerItem: ArkmeTimelineItem = {
      itemUid: 'after-parent-13', senderName: '同事', isMe: false, sendAtMillis: 13,
      title: '', textContent: '本次新页第一条', status: 1, sequence: 13,
    }
    const secondNewerItem: ArkmeTimelineItem = {
      itemUid: 'after-parent-14', senderName: '同事', isMe: false, sendAtMillis: 14,
      title: '', textContent: '本次新页第二条', status: 1, sequence: 14,
    }
    timeline = [latestExtension]
    aroundTimeline = [{
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent-12', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    aroundNewerHasMore = true
    aroundNewerCursor = { afterSequence: 12 }
    newerTimelinePages.set(12, {
      items: [firstNewerItem, secondNewerItem], hasMore: true, nextCursor: { afterSequence: 14 },
    })
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return [] }
      readonly root = null
      readonly rootMargin = ''
      readonly thresholds = []
    })
    let scrollTop = 0
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:extension-parent-old',
        arkmeMessageItemUid: 'extension-parent-old',
      },
      getBoundingClientRect: () => {
        const top = 390 - scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const firstNewerRow = {
      dataset: {
        arkmeConversationRow: 'message:after-parent-13',
        arkmeMessageItemUid: 'after-parent-13',
      },
      getBoundingClientRect: () => {
        const top = 1_200 - scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const newerPageRendered = () => {
      try {
        return renderer?.root.findAllByProps({
          'data-arkme-message-item-uid': firstNewerItem.itemUid,
        }).length === 1
      } catch {
        return false
      }
    }
    const conversationBody = {
      get scrollTop() { return scrollTop },
      set scrollTop(value: number) { scrollTop = value },
      get scrollHeight() { return newerPageRendered() ? 2_400 : 1_200 },
      clientHeight: 600,
      scrollTo: vi.fn((options: ScrollToOptions) => { scrollTop = options.top ?? scrollTop }),
      querySelectorAll: vi.fn(() => newerPageRendered() ? [targetRow, firstNewerRow] : [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    const sentinel = {}
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          if (element.props.style?.width === '100%' && element.props.style?.height === 1) return sentinel
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    scrollTop = 600
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': firstNewerItem.itemUid })).toBeDefined()
    expect(scrollTop).toBe(600)
  })

  it.each(['success', 'retry', 'switch'] as const)('keeps unified newer pagination quiet and preserves its reading anchor: %s', async outcome => {
    const firstRead = deferred<void>()
    const retryRead = deferred<void>()
    let newerReads = 0
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      const newer = params?.cursor?.unified?.mode === 'newer'
      if (operation === 'source.timeline' && newer) {
        if (params.cursor.unified.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'no cache', retryable: false })
        newerReads += 1
        await (newerReads === 1 ? firstRead.promise : retryRead.promise)
      }
      const result = await base(operation, newer ? { ...params, cursor: { afterSequence: Number(params.cursor.unified.cursor) } } : params, signal)
      if (operation !== 'source.timeline' && operation !== 'source.timeline-around') return result
      const fixture = unifiedFixture(result.source ?? target, result.items)
      if (operation === 'source.timeline-around') {
        fixture.unified.newerHasMore = true; fixture.unified.newerCursor = '12'
        return { ...result, unified: fixture.unified, newerHasMore: true, newerCursor: { unified: { mode: 'newer', cursor: '12' } } }
      }
      if (newer) { fixture.unified.newerHasMore = result.hasMore; fixture.unified.newerCursor = '14' }
      return fixture
    })
    const latestExtension: ArkmeTimelineItem = {
      itemUid: 'extension-child-latest', senderName: '我', isMe: true, sendAtMillis: 50,
      title: '', textContent: '当前延展内容', status: 1, sequence: 50,
      extensionParentRecordUid: 'extension-parent-old',
      extensionParent: {
        itemUid: 'extension-parent-old', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }
    const firstNewerItem: ArkmeTimelineItem = {
      itemUid: 'after-parent-13', senderName: '同事', isMe: false, sendAtMillis: 13,
      title: '', textContent: '本次新页第一条', status: 1, sequence: 13,
    }
    const secondNewerItem: ArkmeTimelineItem = {
      itemUid: 'after-parent-14', senderName: '同事', isMe: false, sendAtMillis: 14,
      title: '', textContent: '本次新页第二条', status: 1, sequence: 14,
    }
    timeline = [latestExtension]
    aroundTimeline = [{
      itemUid: 'extension-parent-old', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11,
    }, {
      itemUid: 'after-parent-12', senderName: '同事', isMe: false, sendAtMillis: 12,
      title: '', textContent: '稍后', status: 1, sequence: 12,
    }]
    aroundNewerHasMore = true
    aroundNewerCursor = { afterSequence: 12 }
    newerTimelinePages.set(12, {
      items: [firstNewerItem, secondNewerItem], hasMore: true, nextCursor: { afterSequence: 14 },
    })
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return [] }
      readonly root = null
      readonly rootMargin = ''
      readonly thresholds = []
    })
    let scrollTop = 0
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:extension-parent-old',
        arkmeMessageItemUid: 'extension-parent-old',
      },
      getBoundingClientRect: () => {
        const top = 390 - scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const firstNewerRow = {
      dataset: {
        arkmeConversationRow: 'message:after-parent-13',
        arkmeMessageItemUid: 'after-parent-13',
      },
      getBoundingClientRect: () => {
        const top = 1_200 - scrollTop
        return { left: 0, top, right: 600, bottom: top + 80, width: 600, height: 80 }
      },
    }
    const newerPageRendered = () => {
      try {
        return renderer?.root.findAllByProps({
          'data-arkme-message-item-uid': firstNewerItem.itemUid,
        }).length === 1
      } catch {
        return false
      }
    }
    const conversationBody = {
      get scrollTop() { return scrollTop },
      set scrollTop(value: number) { scrollTop = value },
      get scrollHeight() { return newerPageRendered() ? 2_400 : 1_200 },
      clientHeight: 600,
      scrollTo: vi.fn((options: ScrollToOptions) => { scrollTop = options.top ?? scrollTop }),
      querySelectorAll: vi.fn(() => newerPageRendered() ? [targetRow, firstNewerRow] : [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    const sentinel = {}
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          if (element.props.style?.width === '100%' && element.props.style?.height === 1) return sentinel
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const parentPreview = renderer!.root.findByProps({
      'data-arkme-extension-parent-preview': 'extension-parent-old',
    })
    await act(async () => {
      parentPreview.props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    scrollTop = 600
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    const failureNotice = () => renderer!.root.findAllByProps({ 'data-arkme-newer-load-error': true })
    expect(newerReads).toBe(1)
    expect(failureNotice()).toHaveLength(0)
    expect(renderedText(renderer!.toJSON())).not.toContain('当前为历史记录')
    expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更新内容')
    const scrollBefore = scrollTop
    const staleObserver = newerObservers.at(-1)!
    await act(async () => {
      staleObserver([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      staleObserver([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
    expect(newerReads).toBe(1)
    if (outcome === 'switch') {
      await act(async () => { arkmeUi.selectSource(other) })
      await act(async () => { firstRead.reject(new Error('late failure from old conversation')) })
      expect(failureNotice()).toHaveLength(0)
      expect(renderedText(renderer!.toJSON())).not.toContain('暂时无法加载后续消息')
      return
    }
    if (outcome === 'retry') {
      await act(async () => { firstRead.reject(new Error('temporary newer read failure')) })
      expect(failureNotice()).toHaveLength(1)
      expect(scrollTop).toBe(scrollBefore)
      await act(async () => {
        staleObserver([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
        staleObserver([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      expect(newerReads).toBe(1)
      const retry = failureNotice()[0]!.findByType('button')
      await act(async () => { retry.props.onClick(); retry.props.onClick() })
      expect(newerReads).toBe(2)
      expect(failureNotice()).toHaveLength(1)
      expect(failureNotice()[0]!.findByType('button').props.disabled).toBe(true)
      expect(scrollTop).toBe(scrollBefore)
      await act(async () => { retryRead.resolve(); await retryRead.promise })
    } else {
      await act(async () => { firstRead.resolve(); await firstRead.promise })
    }
    expect(failureNotice()).toHaveLength(0)

    expect(renderer!.root.findByProps({ 'data-arkme-message-item-uid': firstNewerItem.itemUid })).toBeDefined()
    expect(scrollTop).toBe(scrollBefore)
    expect(renderedText(renderer!.toJSON())).not.toContain('当前为历史记录')
    expect(renderedText(renderer!.toJSON())).not.toContain('继续加载更新内容')
    expect(renderer!.root.findByProps({ 'aria-label': '回到最新' })).toBeDefined()

  })

  it.each(['current', 'cached', 'hidden'] as const)('keeps explicit message navigation authoritative from a %s conversation', async mode => {
    timeline = [{ itemUid: 'navigation-target', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 8, textContent: '定位目标', status: 1 }]
    const body = {
      scrollTop: 0, scrollHeight: 2000, clientHeight: 600,
      scrollTo: vi.fn((options: ScrollToOptions) => { body.scrollTop = options.top ?? body.scrollTop }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => [{
        dataset: { arkmeConversationRow: 'message:navigation-target', arkmeMessageItemUid: 'navigation-target' },
        getBoundingClientRect: () => ({ top: 900 - body.scrollTop, bottom: 980 - body.scrollTop, height: 80 }),
      }],
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    body.scrollTop = 300
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    if (mode === 'cached') await act(async () => { arkmeUi.selectSource(other) })
    if (mode === 'hidden') await act(async () => {
      renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />)
    })
    await act(async () => {
      arkmeUi.showConversationTarget(target, 'navigation-target', 8)
      if (mode === 'hidden') renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} />)
    })
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    expect(body.scrollTop).toBe(640)
  })

  it.each(['current', 'cached', 'hidden'] as const)('locates a reaction on the first click from a %s conversation', async mode => {
    timeline = [{ itemUid: 'navigation-target', sequence: 8, senderName: '同事', isMe: false,
      sendAtMillis: 8, textContent: '定位目标', status: 1 }]
    const body = {
      scrollTop: 0, scrollHeight: 2000, clientHeight: 600,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      scrollTo: vi.fn((options: ScrollToOptions) => { body.scrollTop = options.top ?? body.scrollTop }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => [{
        querySelector: () => null,
        ownerDocument: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true, defaultView: new EventTarget() }),
        dataset: { arkmeConversationRow: 'message:navigation-target', arkmeMessageItemUid: 'navigation-target' },
        getBoundingClientRect: () => ({ top: 900 - body.scrollTop, bottom: 980 - body.scrollTop, height: 80 }),
      }],
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
      })
    })
    body.scrollTop = 300
    act(() => { renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll() })
    if (mode === 'cached') await act(async () => { arkmeUi.selectSource(other) })
    if (mode === 'hidden') await act(async () => {
      renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} active={false} />)
    })
    await act(async () => {
      arkmeUi.showConversationTarget(target, 'navigation-target', 8, undefined, undefined, true)
      if (mode === 'hidden') renderer!.update(<ArkmeSurface productChrome={false} productNavigation={false} />)
    })
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    expect(body.scrollTop).toBe(640)
  })

  it('uses a layout-neutral desktop-style backdrop for a located quick note', async () => {
    timeline = [{
      itemUid: 'highlight-target', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '需要定位的快记', status: 1, sequence: 11,
    }]
    const targetRow = {
      dataset: { arkmeConversationRow: 'message:highlight-target', arkmeMessageItemUid: 'highlight-target' },
      getBoundingClientRect: () => ({ left: 0, top: 240, right: 600, bottom: 320, width: 600, height: 80 }),
    }
    const conversationBody = {
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 600,
      scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })

    act(() => { arkmeUi.showConversationTarget(target, 'highlight-target', 11) })

    const locatedRow = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'highlight-target' })
    expect(locatedRow.props.style).toMatchObject({
      background: 'transparent',
      position: 'relative',
      isolation: 'isolate',
      transition: 'background-color .3s ease',
    })
    expect(locatedRow.props.style.padding).toBeUndefined()
    expect(locatedRow.props.style.margin).toBeUndefined()
    expect(renderer!.root.findByProps({ 'data-arkme-highlight-backdrop': 'true' }).props.style).toMatchObject({
      position: 'absolute',
      top: -6,
      right: -6,
      bottom: -6,
      left: -6,
      background: 'var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.10))',
      pointerEvents: 'none',
      zIndex: -1,
    })
    expect(locatedRow.props.style.outline).toBeUndefined()
    expect(locatedRow.props.style.borderRadius).toBeUndefined()
  })

  it.each(['current', 'other'] as const)('highlights a canceled reaction original after returning from %s conversation', async (from) => {
    timeline = [{
      itemUid: 'highlight-target', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '需要定位的快记', status: 1, sequence: 11,
    }]
    const targetRow = {
      ownerDocument: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true, defaultView: new EventTarget() }),
      querySelector: () => null,
      dataset: { arkmeConversationRow: 'message:highlight-target', arkmeMessageItemUid: 'highlight-target' },
      getBoundingClientRect: () => ({ left: 0, top: 240, right: 600, bottom: 320, width: 600, height: 80 }),
    }
    const conversationBody = {
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 600,
      scrollTo: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })

    if (from === 'other') await act(async () => { arkmeUi.selectSource(other) })
    await act(async () => {
      const { openReactionHistory } = await import('../src/client/ArkmeReactionNotification.js')
      openReactionHistory({ source: target, itemUid: 'highlight-target', sendAtMillis: 11, recordOwnerUserId: 7 }, { emoji: 'smile', hand: '', text: '', color: '' })
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-highlight-backdrop': 'true' })).toHaveLength(0)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })

    const locatedRow = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'highlight-target' })
    expect(locatedRow.props.style).toMatchObject({
      background: 'transparent',
      position: 'relative',
      isolation: 'isolate',
      transition: 'background-color .3s ease',
    })
    expect(locatedRow.props.style.padding).toBeUndefined()
    expect(locatedRow.props.style.margin).toBeUndefined()
    expect(renderer!.root.findByProps({ 'data-arkme-highlight-backdrop': 'true' }).props.style).toMatchObject({
      position: 'absolute',
      top: -6,
      right: -6,
      bottom: -6,
      left: -6,
      background: 'var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.10))',
      pointerEvents: 'none',
      zIndex: -1,
    })
    expect(locatedRow.props.style.outline).toBeUndefined()
    expect(locatedRow.props.style.borderRadius).toBeUndefined()
  })

  it('keeps a located quick note highlighted after the previous timeout window', async () => {
    vi.useFakeTimers()
    Object.assign(window, {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    })
    try {
      timeline = [{
        itemUid: 'persistent-highlight-target', senderName: '同事', isMe: false, sendAtMillis: 12,
        title: '', textContent: '高亮不应自动消失', status: 1, sequence: 12,
      }]
      const targetRow = {
        dataset: {
          arkmeConversationRow: 'message:persistent-highlight-target',
          arkmeMessageItemUid: 'persistent-highlight-target',
        },
        getBoundingClientRect: () => ({ left: 0, top: 240, right: 600, bottom: 320, width: 600, height: 80 }),
      }
      const conversationBody = {
        scrollTop: 0,
        scrollHeight: 900,
        clientHeight: 600,
        scrollTo: vi.fn(),
        querySelectorAll: vi.fn(() => [targetRow]),
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
      }
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => {
            if (element.props.className === 'arkme-conversation-panel') {
              return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
            }
            if (element.props.className === 'arkme-conversation-body') return conversationBody
            return null
          },
        })
        await Promise.resolve(); await Promise.resolve()
      })

      act(() => { arkmeUi.showConversationTarget(target, 'persistent-highlight-target', 12) })
      act(() => { vi.advanceTimersByTime(2_500) })

      const highlightedRow = renderer!.root.findByProps({
        'data-arkme-message-item-uid': 'persistent-highlight-target',
      })
      expect(highlightedRow.findByProps({
        'data-arkme-highlight-backdrop': 'true',
      })).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears a located quick note highlight only when another area is pressed', async () => {
    const pointerdownListeners = new Set<(event: PointerEvent) => void>()
    vi.stubGlobal('document', {
      activeElement: null,
      body: { style: { overflow: '' } },
      addEventListener: vi.fn((type: string, listener: (event: PointerEvent) => void) => {
        if (type === 'pointerdown') pointerdownListeners.add(listener)
      }),
      removeEventListener: vi.fn((type: string, listener: (event: PointerEvent) => void) => {
        if (type === 'pointerdown') pointerdownListeners.delete(listener)
      }),
      querySelector: vi.fn(() => null),
    })
    timeline = [{
      itemUid: 'click-away-highlight-target', senderName: '同事', isMe: false, sendAtMillis: 13,
      title: '', textContent: '点击外部才取消高亮', status: 1, sequence: 13,
    }]
    const targetRow = {
      dataset: {
        arkmeConversationRow: 'message:click-away-highlight-target',
        arkmeMessageItemUid: 'click-away-highlight-target',
      },
      getBoundingClientRect: () => ({ left: 0, top: 240, right: 600, bottom: 320, width: 600, height: 80 }),
    }
    const conversationBody = {
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 600,
      scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => [targetRow]),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    }
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => {
          if (element.props.className === 'arkme-conversation-panel') {
            return { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          }
          if (element.props.className === 'arkme-conversation-body') return conversationBody
          return null
        },
      })
      await Promise.resolve(); await Promise.resolve()
    })

    await act(async () => {
      arkmeUi.showConversationTarget(target, 'click-away-highlight-target', 13)
      await Promise.resolve()
    })
    const pointerdown = [...pointerdownListeners].at(-1)
    expect(pointerdown).toBeDefined()

    act(() => {
      pointerdown!({
        button: 0,
        target: {
          closest: () => ({
            getAttribute: (name: string) => name === 'data-arkme-conversation-row'
              ? 'message:click-away-highlight-target'
              : null,
          }),
        },
      } as unknown as PointerEvent)
    })
    const highlightedRow = renderer!.root.findByProps({
      'data-arkme-message-item-uid': 'click-away-highlight-target',
    })
    expect(highlightedRow.findByProps({
      'data-arkme-highlight-backdrop': 'true',
    })).toBeDefined()

    act(() => {
      pointerdown!({ button: 0, target: { closest: () => null } } as unknown as PointerEvent)
    })
    expect(renderer!.root.findByProps({
      'data-arkme-message-item-uid': 'click-away-highlight-target',
    }).findAllByProps({ 'data-arkme-highlight-backdrop': 'true' })).toHaveLength(0)
  })

  it.each(['empty', 'existing-text', 'attachment', 'single-mention', 'self', 'private', 'unavailable',
    'deleted-mention-remount', 'deleted-mention-remote', 'manual-mention-remote'] as const)(
    'defaults a group extension mention without overwriting user input (%s)', async scenario => {
      activeSource = scenario === 'private' ? target : group
      arkmeChatDirectory.publish([other, activeSource])
      arkmeUi.selectSource(activeSource)
      timeline = [{
        itemUid: 'mention-parent', messageActionRef: 'mention-parent-action', memberRef: 'reply-member',
        senderName: '私有备注', isMe: scenario === 'self', sendAtMillis: 1, title: '', textContent: '原消息', status: 1,
      }]
      const baseCall = mocks.callArkme.getMockImplementation()!
      mocks.callArkme.mockImplementation((operation, ...args) => operation === 'source.members'
        ? Promise.resolve({ source: activeSource, items: scenario === 'unavailable' ? [] : [{
          memberRef: 'reply-member', mentionRef: 'reply-mention', mentionDisplayName: '群昵称', displayName: '私有备注',
          role: 'member', status: 'active', isSelf: scenario === 'self', isOwner: false,
          joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }], total: 1, activeCount: 1 }) : baseCall(operation, ...args))
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
          createNodeMock: element => element.props.className === 'arkme-conversation-panel'
            ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
        })
      })
      const draftKey = arkmeSourceComposerDraftKey(42, activeSource)!
      act(() => {
        if (scenario === 'existing-text') arkmeComposerDraftStore.setText(draftKey, '已写好的正文')
        if (scenario === 'single-mention') arkmeComposerDraftStore.insertMention(draftKey, 'old-mention', '旧成员', 0)
        if (scenario === 'attachment') arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: {
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
          fileName: '说明.md', mimeType: 'text/markdown', size: 8, fileKind: 4,
        } }])
      })
      const extend = async () => {
        const bubble = renderer!.root.findAllByProps({ 'aria-label': '打开快记详情' })[0]!
        act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
        const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
        await act(async () => { menu.findAll(node => node.props.role === 'menuitem'
          && node.findAll(child => child.children.includes('延展')).length > 0)[0]!.props.onClick() })
      }
      await extend()
      await extend()
      if (scenario === 'deleted-mention-remount' || scenario === 'deleted-mention-remote' || scenario === 'manual-mention-remote') {
        act(() => {
          arkmeComposerDraftStore.setText(draftKey, '')
          if (scenario === 'manual-mention-remote') arkmeComposerDraftStore.insertMention(draftKey, 'manual-mention', '其他成员', 0)
        })
        const expected = arkmeComposerDraftStore.get(draftKey)
        if (scenario === 'deleted-mention-remount') {
          act(() => renderer!.unmount())
          await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
        } else {
          await act(async () => { arkmeComposerDraftStore.applyRemote(draftKey, JSON.parse(JSON.stringify(expected))) })
        }
        expect(arkmeComposerDraftStore.get(draftKey).extensionTarget?.item.itemUid).toBe('mention-parent')
        expect(arkmeComposerDraftStore.get(draftKey).text).toBe(expected.text)
        expect(arkmeComposerDraftStore.get(draftKey).mentions).toEqual(expected.mentions)
        return
      }
      const draft = arkmeComposerDraftStore.get(draftKey)
      if (scenario === 'empty' || scenario === 'single-mention') {
        expect(draft.text).toBe('@群昵称 ')
        expect(draft.mentions).toEqual([{ mentionRef: 'reply-mention', displayName: '群昵称', startIndex: 0, length: 4 }])
        if (scenario === 'empty') {
          act(() => arkmeComposerDraftStore.setText(draftKey, `${draft.text}补充内容`))
          await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
          expect(mocks.callArkme).toHaveBeenCalledWith('source.message-extension.extend', expect.objectContaining({
            textContent: '@群昵称 补充内容',
            humanMentions: [{ mentionRef: 'reply-mention', startIndex: 0, length: 4 }],
          }))
        }
        act(() => arkmeComposerDraftStore.setText(draftKey, ''))
        expect(arkmeComposerDraftStore.get(draftKey).mentions).toHaveLength(0)
      } else {
        expect(draft.text).toBe(scenario === 'existing-text' ? '已写好的正文' : '')
        expect(draft.mentions).toHaveLength(0)
      }
    },
  )

  it('opens the source note detail from an extension and returns to that extension', async () => {
    activeSource = sendToSelf
    arkmeUi.selectSource(sendToSelf)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null, body: { style: { overflow: '' } },
      addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: vi.fn(() => null),
    })
    timeline = [{
      itemUid: 'source-note', messageActionRef: 'source-action', senderName: '我', isMe: true,
      sendAtMillis: 1, title: '', textContent: '原始快记正文', status: 1,
    }, {
      itemUid: 'extended-note', messageActionRef: 'extended-action', senderName: '我', isMe: true,
      sendAtMillis: 2, title: '', textContent: '延展快记正文', status: 1,
      extensionParentRecordUid: 'source-note', extensionParent: {
        itemUid: 'source-note', senderName: '我', title: '', textContent: '原始快记正文', sendAtMillis: 1,
      },
    }]
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />); await Promise.resolve() })
    const bubble = renderer!.root.findByProps({ 'data-arkme-message-content-line': 'extended-note' })
      .findByProps({ 'aria-label': '打开快记详情' })
    await act(async () => {
      const target = {}
      bubble.props.onKeyDown({ target, currentTarget: target, key: 'Enter', preventDefault: vi.fn() })
    })
    const detailContent = () => renderer!.root.findByProps({ 'data-arkme-timeline-detail-rich-content': true })
      .findByType(ArkmeMessageContent).props.item.itemUid
    expect(detailContent()).toBe('extended-note')
    const sourceLink = renderer!.root.findByProps({ 'data-arkme-detail-extension-parent': 'source-note' })
    await act(async () => sourceLink.props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-arkme-detail-extension-parent': 'source-note' })).toHaveLength(0)
    expect(detailContent()).toBe('source-note')
    await act(async () => renderer!.root.findByProps({ 'aria-label': '返回延展快记' }).props.onClick())
    expect(detailContent()).toBe('extended-note')
    expect(renderer!.root.findByProps({ 'data-arkme-detail-extension-parent': 'source-note' })).toBeDefined()
  })

  it('loads an older extension source before opening its detail', async () => {
    timeline = [{
      itemUid: 'recent-extension', senderName: '我', isMe: true, sendAtMillis: 12,
      title: '', textContent: '最近延展', status: 1, sequence: 12,
      extensionParentRecordUid: 'older-source', extensionParent: {
        itemUid: 'older-source', senderName: '同事', title: '', textContent: '较早的原快记',
        recordOwnerUserId: 7, sequence: 11, sendAtMillis: 11,
      },
    }]
    aroundTimeline = [{ itemUid: 'older-source', senderName: '同事', isMe: false, sendAtMillis: 11,
      title: '', textContent: '较早的原快记', status: 1, sequence: 11 }, timeline[0]!]
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null, body: { style: { overflow: '' } },
      addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: vi.fn(() => null),
    })
    const row = { dataset: { arkmeConversationRow: 'message:older-source', arkmeMessageItemUid: 'older-source' },
      getBoundingClientRect: () => ({ left: 0, top: 200, right: 600, bottom: 260, width: 600, height: 60 }) }
    const body = { scrollTop: 0, scrollHeight: 900, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => [row]), getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }) }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
    }); await Promise.resolve() })
    const bubble = renderer!.root.findByProps({ 'data-arkme-message-content-line': 'recent-extension' })
      .findByProps({ 'aria-label': '打开快记详情' })
    await act(async () => {
      const target = {}
      bubble.props.onKeyDown({ target, currentTarget: target, key: 'Enter', preventDefault: vi.fn() })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-detail-extension-parent': 'older-source' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('source.timeline-around', expect.objectContaining({
      sourceRef: target.sourceRef, itemUid: 'older-source', recordOwnerUserId: 7,
    }), expect.any(AbortSignal))
    const detailContent = () => renderer!.root.findByProps({ 'data-arkme-timeline-detail-rich-content': true })
      .findByType(ArkmeMessageContent).props.item.itemUid
    expect(detailContent()).toBe('older-source')
    await act(async () => renderer!.root.findByProps({ 'aria-label': '返回延展快记' }).props.onClick())
    expect(detailContent()).toBe('recent-extension')
  })

  it('opens a source note outside the current topic and returns to the topic extension', async () => {
    const topic: ArkmeSourceItem = { ...sendToSelf, sourceRef: 'topic-extension', sourceKey: 'topic:extension',
      kind: 'topic', topicHierarchyKey: 'topic-extension-key', displayName: '当前主题' }
    const extension: ArkmeTimelineItem = {
      itemUid: 'topic-extension-note', senderName: '我', isMe: true, sendAtMillis: 22,
      title: '', textContent: '主题里的延展', status: 1,
      extensionParentRecordUid: 'other-topic-source', extensionParent: {
        itemUid: 'other-topic-source', senderName: '我', title: '', textContent: '其他主题的原快记', sendAtMillis: 11,
      },
    }
    const parent: ArkmeTimelineItem = { itemUid: 'other-topic-source', senderName: '我', isMe: true,
      sendAtMillis: 11, title: '', textContent: '其他主题的原快记', status: 1 }
    activeSource = topic
    arkmeUi.selectSource(topic)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null, body: { style: { overflow: '' } },
      addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: vi.fn(() => null),
    })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'sources.list' && params?.directory === 'send_to_self') return {
        directory: 'send_to_self', items: [sendToSelf, topic], hasMore: false,
      }
      if (operation === 'source.timeline') return { source: params?.sourceRef === topic.sourceRef ? topic : sendToSelf,
        items: params?.sourceRef === topic.sourceRef ? [extension] : [parent], hasMore: false }
      return await baseCall(operation, params, signal)
    })
    const row = (itemUid: string) => ({ dataset: { arkmeConversationRow: `message:${itemUid}`,
      arkmeMessageItemUid: itemUid }, getBoundingClientRect: () => ({ left: 0, top: 200, right: 600, bottom: 260,
      width: 600, height: 60 }) })
    const body = { scrollTop: 0, scrollHeight: 900, clientHeight: 600, scrollTo: vi.fn(),
      querySelectorAll: vi.fn(() => [row('topic-extension-note'), row('other-topic-source')]),
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }) }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
    }); await Promise.resolve(); await Promise.resolve() })
    const bubble = renderer!.root.findByProps({ 'data-arkme-message-content-line': 'topic-extension-note' })
      .findByProps({ 'aria-label': '打开快记详情' })
    await act(async () => {
      const target = {}
      bubble.props.onKeyDown({ target, currentTarget: target, key: 'Enter', preventDefault: vi.fn() })
    })
    const detailContent = () => renderer!.root.findByProps({ 'data-arkme-timeline-detail-rich-content': true })
      .findByType(ArkmeMessageContent).props.item.itemUid
    expect(detailContent()).toBe('topic-extension-note')
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-detail-extension-parent': 'other-topic-source' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(sendToSelf.sourceRef)
    expect(detailContent()).toBe('other-topic-source')
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '返回延展快记' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(topic.sourceRef)
    expect(detailContent()).toBe('topic-extension-note')
    await act(async () => renderer!.root.findByProps({ 'aria-label': '关闭详情' }).props.onClick())
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'other-topic-source' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(sendToSelf.sourceRef)
    expect(detailContent()).toBe('other-topic-source')
  })

  it.each([
    { conversation: target, label: '来源：Harness4' },
    { conversation: group, label: '来源：群聊' },
  ])('keeps the $conversation.kind source badge in a message detail and returns to that conversation', async ({ conversation, label }) => {
    timeline = [{ itemUid: 'source-badge-message', senderName: '同事', isMe: false,
      sendAtMillis: 1, title: '', textContent: '需要查看出处', status: 1 }]
    activeSource = conversation
    arkmeChatDirectory.publish([target, group])
    arkmeUi.selectSource(conversation)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', { activeElement: null, body: { style: { overflow: '' } },
      addEventListener: vi.fn(), removeEventListener: vi.fn() })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve() })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    const trigger = {}
    await act(async () => { bubble.props.onKeyDown({ key: 'Enter', target: trigger,
      currentTarget: trigger, preventDefault: vi.fn() }) })
    const detail = renderer!.root.findByProps({ 'data-arkme-note-detail': 'true' })
    const badge = detail.findByProps({ 'data-arkme-detail-conversation-source': true })
    expect(badge.props['aria-label']).toBe(label)
    await act(async () => { badge.props.onClick({ stopPropagation: vi.fn() }) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(0)
    expect(arkmeUi.getSnapshot().selectedSource?.sourceRef).toBe(conversation.sourceRef)
  })

  it('shows a detail extension in both lists before the write finishes and preserves the next draft', async () => {
    timeline = [{ itemUid: 'parent-record', messageActionRef: 'opaque-detail-extension-action', senderName: '小林', isMe: false,
      sendAtMillis: 1, title: '', textContent: '详情中的原快记', status: 1 }]
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let finish!: (result: unknown) => void
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.message-extension.extend') return new Promise(resolve => { finish = resolve })
      return defaultCall(operation, params)
    })
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', { activeElement: null, body: { style: { overflow: '' } }, addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: vi.fn(() => null) })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, { createNodeMock: element => element.props.className === 'arkme-conversation-panel'
        ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null })
      await Promise.resolve(); await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' }), trigger = {}
    await act(async () => { bubble.props.onKeyDown({ key: 'Enter', target: trigger, currentTarget: trigger, preventDefault: vi.fn() }); await Promise.resolve() })
    const composer = () => renderer!.root.findAllByType(ArkmeRichComposerInput).find(node => node.props.ariaLabel === '延展此快记')!
    act(() => composer().props.onTextChange('立即可见的延展'))
    await act(async () => { const send = renderer!.root.findByProps({ 'aria-label': '发送延展' }); send.props.onClick(); send.props.onClick(); await Promise.resolve() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-extension-item': 'record-new' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-extension-send-state': 'sending' })).toHaveLength(2)
    expect(composer().props.value).toBe('')
    expect(composer().props.disabled).toBe(false)
    act(() => composer().props.onTextChange('下一条延展草稿'))
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-extension.extend')).toHaveLength(1)
    await act(async () => {
      finish({ recordUid: 'record-new', parentRecordUid: 'parent-record', status: 1, localState: 'synced', extension: {
        recordUid: 'record-new', parentRecordUid: 'parent-record', level: 2, senderDisplayName: '我', title: '', textContent: '立即可见的延展',
        sendAtMillis: 48, templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [] } })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(composer().props.value).toBe('下一条延展草稿')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-extension-item': 'record-new' })).toHaveLength(1)
  })

  it.each([target, group, sendToSelf])('offers scoped composer sources (email only in private_chat) and retains the draft for $kind', async selectedSource => {
    activeSource = selectedSource; arkmeUi.selectSource(selectedSource)
    const draftKey = arkmeSourceComposerDraftKey(42, selectedSource)!
    arkmeComposerDraftStore.setText(draftKey, '保留原有文字')
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (op: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'composer.resources.list' || op === 'search.scene') return { items: [], hasMore: false }
      return base(op, params, signal)
    })
    vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    act(() => renderer!.root.findByProps({ 'aria-label': '添加内容', 'aria-haspopup': 'menu' }).props.onClick())
    const actions = renderer!.root.findAllByType(ArkmeActionMenu).find(menu => menu.props.label === '添加内容')!.props.actions.filter(Boolean)
    expect(actions.map((action: { label: string }) => action.label)).toEqual(
      selectedSource.kind === 'private_chat'
        ? ['本地文件', '云端文件', '即我文档', '视图库', '邮件']
        : ['本地文件', '云端文件', '即我文档', '视图库'],
    )
    act(() => actions.find((action: { id: string }) => action.id === 'cloud').onSelect())
    const picker = renderer!.root.findByType(ArkmeComposerResourcePicker)
    act(() => { picker.props.onSelect([{ key: 'asset', recordUid: 'record', sendAtMillis: 1, asset: { fileAssetUid: 'cloud-asset', fileName: '云端文件.pdf', mimeType: 'application/pdf', size: 1, fileKind: 4 } }]); picker.props.onClose() })
    expect(arkmeComposerDraftStore.get(draftKey)).toMatchObject({ text: '保留原有文字', attachments: [{ asset: { fileAssetUid: 'cloud-asset' } }] })
    expect(mocks.callArkme.mock.calls.some(([op]) => ['source.send-rich', 'source.send-text', 'files.send'].includes(op))).toBe(false)
    act(() => actions.find((action: { id: string }) => action.id === 'article').onSelect())
    expect(renderer!.root.findByType(ArkmeArticlePicker).props.onCreate).toBeUndefined()
  })

  it('projects a detail-drawer extension into the current conversation and retains it through the immediate refresh', async () => {
    timeline = [{
      itemUid: 'parent-record', messageActionRef: 'opaque-detail-extension-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '详情中的原快记', status: 1,
    }]
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      activeElement: null,
      body: { style: { overflow: '' } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      querySelector: vi.fn(() => null),
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve(); await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    const trigger = {}
    await act(async () => {
      bubble.props.onKeyDown({ key: 'Enter', target: trigger, currentTarget: trigger, preventDefault: vi.fn() })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-note-detail': 'true' })).toHaveLength(1)
    act(() => {
      renderer!.root.findAllByType(ArkmeRichComposerInput).find(node => node.props.ariaLabel === '延展此快记')!.props.onTextChange('抽屉发送的新延展')
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送延展' }).props.onClick()
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })

    const sentRow = renderer!.root.findByProps({ 'data-arkme-message-item-uid': 'record-new' })
    expect(sentRow.findAll(node => node.children.includes('抽屉发送的新延展')).length).toBeGreaterThan(0)
    expect(sentRow.findByProps({ 'data-arkme-extension-parent-preview': 'parent-record' })
      .findAll(node => node.children.includes('详情中的原快记')).length).toBeGreaterThan(0)
    expect(renderer!.root.findAllByProps({
      'data-arkme-note-extension-item': 'record-new',
    })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length).toBeGreaterThan(1)
  })

  it.each([false, true])('closes a submitted reference while the request is pending and preserves newer input on failure (newer=%s)', async newer => {
    timeline = [{
      itemUid: 'extension-pending', messageActionRef: 'opaque-extension-pending',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '原消息', status: 1,
    }]
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let rejectSend!: (error: Error) => void
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.message-extension.extend') return new Promise((_resolve, reject) => { rejectSend = reject })
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
      })
      await Promise.resolve()
    })
    const extend = async () => {
      const bubble = renderer!.root.findAllByProps({ 'aria-label': '打开快记详情' })[0]!
      act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
      const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
      const action = menu.findAll(node => node.props.role === 'menuitem'
        && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
      await act(async () => { action.props.onClick(); await Promise.resolve() })
    }
    await extend()
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    act(() => arkmeComposerDraftStore.setText(draftKey, '待发送延展'))
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    expect(rejectSend).toBeTypeOf('function')
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-destination-hint': 'true' })).toHaveLength(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    if (newer) act(() => arkmeComposerDraftStore.setText(draftKey, '下一条普通消息'))
    await act(async () => { rejectSend(new Error('网络中断')); await Promise.resolve(); await Promise.resolve() })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe(newer ? '下一条普通消息' : '')
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    if (!newer) {
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
        await Promise.resolve()
      })
      expect(arkmeComposerDraftStore.get(draftKey).text).toBe('待发送延展')
      expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(1)
    }
  })

  it.each([false, true])('reuses the extension record uid after failure and removes staged attachments only after success (rotated reference: %s)', async rotateReference => {
    timeline = [{
      itemUid: 'extension-retry-source', messageActionRef: 'opaque-extension-retry-action',
      senderName: '小林', isMe: false, sendAtMillis: 1, title: '', textContent: '带附件的问题', status: 1,
    }]
    const uuids = [
      '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
    ]
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => uuids.shift()) })
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let extensionAttempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.message-extension.extend') {
        extensionAttempts += 1
        if (extensionAttempts === 1) throw new Error('网络中断')
        return {
          recordUid: params?.recordUid, parentRecordUid: 'parent-record', status: 1, localState: 'synced',
          extension: { recordUid: params?.recordUid, level: 2, sourceKind: 'record_extension', senderDisplayName: '狗才', title: '', textContent: params?.textContent, sendAtMillis: 48, templateKind: 1, displayKind: 0, officialMark: 0, mediaItems: [] },
        }
      }
      if (operation === 'files.local.remove') return {}
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) }
          : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extendAction.props.onClick(); await Promise.resolve() })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    arkmeComposerDraftStore.setText(draftKey, '失败后重试')
    arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: {
      fileRef: 'arkme-file-v1.55555555-5555-4555-8555-555555555555',
      fileName: 'evidence.pdf', mimeType: 'application/pdf', size: 12, fileKind: 4,
    } }])

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    if (rotateReference) {
      await act(async () => {
        activeSource = { ...target, sourceRef: 'refreshed-extension-retry-source' }
        arkmeUi.selectSource(activeSource)
      })
    }
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })

    const extensionCalls = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.message-extension.extend')
    expect(extensionCalls).toHaveLength(2)
    expect(extensionCalls[1]?.[1]?.sourceRef).toBe(activeSource.sourceRef)
    expect(extensionCalls[0]?.[1]?.recordUid).toBe('11111111-1111-4111-8111-111111111111')
    expect(extensionCalls[1]?.[1]?.recordUid).toBe(extensionCalls[0]?.[1]?.recordUid)
    expect(extensionCalls[0]?.[1]?.relationUid).toBe('22222222-2222-4222-8222-222222222222')
    expect(extensionCalls[1]?.[1]?.relationUid).toBe(extensionCalls[0]?.[1]?.relationUid)
    expect(mocks.callArkme).toHaveBeenCalledWith('files.local.remove', {
      fileRef: 'arkme-file-v1.55555555-5555-4555-8555-555555555555',
    })
  })

  it.each([
    target, group, sendToSelf,
    { ...sendToSelf, kind: 'topic' as const, sourceRef: 'composer-layout-topic', sourceKey: 'topic:composer-layout' },
    { ...sendToSelf, kind: 'default_category' as const, sourceRef: 'composer-layout-default', sourceKey: 'default:composer-layout' },
  ])('keeps composer stats space stable across focus and draft changes ($kind)', async selected => {
    arkmeUi.selectSource(selected)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    const info = () => renderer!.root.findByProps({ 'data-arkme-composer-info-row': 'true' })
    const card = renderer!.root.findByProps({ 'data-arkme-primary-composer': 'true' })
    const infoComponent = info().parent! // shared info row adds no DOM wrapper
    expect(infoComponent.parent).toBe(card.parent)
    expect(infoComponent.parent!.children.indexOf(infoComponent)).toBeLessThan(infoComponent.parent!.children.indexOf(card))
    expect(info().findAllByProps({ 'data-arkme-composer-stats': 'true' })).toHaveLength(0)
    const isChat = selected.kind === 'private_chat' || selected.kind === 'group_chat'
    const reservedHeight = 32
    expect(info().props.style.minHeight).toBe(reservedHeight)
    const shortcuts = () => info().findAllByProps({ 'data-arkme-composer-shortcuts': 'true' })[0]
    if (shortcuts()) expect(shortcuts()!.props.hidden).toBe(false)
    const tools = card.findByProps({ 'data-arkme-composer-footer': 'tools' })
    const send = tools.findByType(ArkmeComposerSendButton)
    const sendArea = send.parent!
    expect(tools.findAllByProps({ 'data-arkme-composer-footer': 'hint' })).toHaveLength(0)
    expect(sendArea.children.at(-1)).toBe(send)
    // A team identity provider may mount but render nothing for a user without a team.
    // Count visible controls rather than composite React instances that occupy no space.
    expect(sendArea.findAll(node => node.type === 'button')).toHaveLength(isChat ? 1 : 2)
    expect(sendArea.findByProps({ role: 'tooltip' }).children.join('')).toBe('Enter发送 / Shift+Enter换行')
    expect(sendArea.findAllByProps({ 'aria-label': '发送消息' }).length).toBeGreaterThan(0)

    act(() => composer.props.onFocus())
    expect(info().props.style.minHeight).toBe(reservedHeight)
    // Chats swap shortcuts for the destination hint on focus; self workspace has no destination hint so the date chip stays visible.
    if (shortcuts()) expect(shortcuts()!.props.hidden).toBe(isChat)
    expect(tools.findAllByProps({ 'data-arkme-composer-footer': 'hint' })).toHaveLength(0)
    expect(info().findAllByProps({ 'data-arkme-composer-stats': 'true' })).toHaveLength(1)
    expect(card.findAllByProps({ 'data-arkme-composer-stats': 'true' })).toHaveLength(0)
    await act(async () => { composer.props.onTextChange('布局测试'); await Promise.resolve() })
    expect(info().props.style.minHeight).toBe(reservedHeight)
    const stats = info().findByProps({ 'data-arkme-composer-stats': 'true' })
    expect(stats.props['aria-label']).toContain('已输入 4 字')
    const toggle = stats.findByType('button')
    const previousLabel = toggle.props['aria-label']
    const preventDefault = vi.fn()
    act(() => toggle.props.onMouseDown({ preventDefault }))
    expect(preventDefault).toHaveBeenCalledOnce()
    act(() => toggle.props.onClick())
    expect(info().findByProps({ 'data-arkme-composer-stats': 'true' }).findByType('button').props['aria-label']).not.toBe(previousLabel)
    expect(renderer!.root.findByType(ArkmeRichComposerInput)).toBe(composer)
    expect(composer.props.value).toBe('布局测试')
    act(() => composer.props.onBlur())
    expect(tools.findAllByProps({ 'data-arkme-composer-footer': 'hint' })).toHaveLength(0)
    expect(info().props.style.minHeight).toBe(reservedHeight)
    if (shortcuts()) expect(shortcuts()!.props.hidden).toBe(false)
    expect(info().findAllByProps({ 'data-arkme-composer-stats': 'true' })).toHaveLength(1)
    act(() => composer.props.onFocus())
    expect(tools.findAllByProps({ 'data-arkme-composer-footer': 'hint' })).toHaveLength(0)
    act(() => composer.props.onBlur())
    await act(async () => { composer.props.onTextChange(''); await Promise.resolve() })
    expect(info().findAllByProps({ 'data-arkme-composer-stats': 'true' })).toHaveLength(0)
    expect(info().props.style.minHeight).toBe(reservedHeight)
  })

  it('matches the desktop group destination hint height, name truncation and focus transition', async () => {
    arkmeUi.selectSource({ ...group, displayName: '一二三四五六七八九十甲乙' })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const hint = () => renderer!.root.findByProps({ 'data-arkme-composer-destination-hint': 'true' })
    expect(hint().props.style).toMatchObject({ height: 20, opacity: 0, paddingLeft: 4 })
    expect(hint().findAll(node => node.children.includes('一二三四五六七八九十...'))).toHaveLength(1)
    expect(hint().findAll(node => node.children.includes('💡'))[0]!.props.style.fontSize).toBe(14)
    expect(renderer!.root.findByProps({ className: 'arkme-conversation-composer-inner' })
      .findAllByProps({ 'data-arkme-composer-destination-hint': 'true' })).toHaveLength(0)
    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    act(() => composer.props.onFocus())
    expect(hint().props.style).toMatchObject({ height: 20, opacity: 1 })
    act(() => composer.props.onBlur())
    expect(hint().props.style).toMatchObject({ height: 20, opacity: 0 })
  })

  it('restores the desktop composer focus fill and centered paper-plane action', async () => {
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    const composer = renderer!.root.findByType(ArkmeRichComposerInput)
    let composerShell = renderer!.root.findByProps({ className: 'arkme-conversation-composer-inner' })
    let sendButton = renderer!.root.findByProps({ 'aria-label': '发送消息' })

    expect(renderedComposerStyle(composerShell)).toMatchObject({
      background: 'var(--arkme-primary-composer-idle, #f6f6f6)',
      boxShadow: 'none',
    })
    expect(composerShell.props).toMatchObject({
      'data-arkme-primary-composer': 'true',
      'data-arkme-composer-focused': 'false',
    })
    const destinationHint = () => renderer!.root.findByProps({ 'data-arkme-composer-destination-hint': 'true' })
    expect(destinationHint().props.style).toMatchObject({ height: 30, opacity: 0, paddingLeft: 4,
      transition: 'opacity 150ms linear, height 150ms linear' })
    expect(destinationHint().props['aria-hidden']).toBe(true)
    expect(composerShell.findAllByProps({ 'data-arkme-composer-destination-hint': 'true' })).toHaveLength(0)
    expect(destinationHint().parent!.parent!.parent).toBe(composerShell.parent)
    expect(renderedComposerStyle(composerShell).borderColor).toBe('transparent')
    expect(sendButton.props.disabled).toBe(true)
    expect(sendButton.props.style).toMatchObject({
      width: 36,
      height: 28,
      borderRadius: 14,
      background: arkmeTheme.active,
      color: arkmeTheme.tertiary,
    })

    act(() => { composer.props.onFocus() })
    composerShell = renderer!.root.findByProps({ className: 'arkme-conversation-composer-inner' })
    expect(renderedComposerStyle(composerShell)).toMatchObject({
      background: 'var(--arkme-primary-composer-focused, #ffffff)',
      boxShadow: 'none',
    })
    expect(composerShell.props['data-arkme-composer-focused']).toBe('true')
    expect(destinationHint().props.style).toMatchObject({ height: 30, opacity: 1 })
    expect(destinationHint().props['aria-hidden']).toBe(false)
    expect(renderedComposerStyle(composerShell).borderColor).not.toBe('transparent')

    act(() => { composer.props.onBlur() })
    composerShell = renderer!.root.findByProps({ className: 'arkme-conversation-composer-inner' })
    expect(composerShell.props['data-arkme-composer-focused']).toBe('false')
    expect(destinationHint().props.style).toMatchObject({ height: 30, opacity: 0 })
    expect(renderedComposerStyle(composerShell).background).toBe('var(--arkme-primary-composer-idle, #f6f6f6)')

    await act(async () => {
      composer.props.onTextChange('继续输入')
      await Promise.resolve()
    })
    sendButton = renderer!.root.findByProps({ 'aria-label': '发送消息' })
    expect(sendButton.props.disabled).toBe(false)
    expect(sendButton.props.style).toMatchObject({ background: '#09B83E', cursor: 'pointer' })
    expect(sendButton.findByType('svg').props).toMatchObject({
      viewBox: '9.7 6.1 16 16',
      width: '16',
      height: '16',
    })
    expect(sendButton.findByType('path').props.d).toContain('M23.5521 7.04659')
  })

  it('lets copied-link loading time out and retry without accepting a late response', async () => {
    vi.useFakeTimers()
    Object.assign(window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, innerWidth: 1000 })
    const original = mocks.callArkme.getMockImplementation()!
    let resolveFirst!: (value: unknown) => void
    let firstSignal: AbortSignal | undefined
    let resolveCalls = 0
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation === 'source.message-copy-link.resolve' && ++resolveCalls !== 2) {
        firstSignal = signal
        return new Promise(resolve => { resolveFirst = resolve })
      }
      return original(operation, params, signal)
    })
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    try {
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
        await Promise.resolve()
      })
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
        await Promise.resolve()
      })
      const detail = () => renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
      expect(detail().findByProps({ role: 'status' }).children).toContain('正在加载链接内容...')
      expect(detail().findByProps({ 'aria-label': '分享快记链接' }).props.disabled).toBe(true)
      act(() => detail().findByProps({ role: 'separator' }).props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }))
      await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
      expect(firstSignal?.aborted).toBe(true)
      expect(detail().findByProps({ role: 'alert' }).children.length).toBeGreaterThan(0)
      expect(detail().props.style.width).toBe(425)
      await act(async () => {
        detail().findAllByType('button').find(button => button.children.includes('重试'))!.props.onClick()
        await Promise.resolve(); await Promise.resolve()
      })
      expect(detail().findByProps({ 'aria-label': '分享快记链接' }).props.disabled).toBe(false)
      expect(detail().props.style.width).toBe(425)
      await act(async () => { resolveFirst({ displayTitle: '过期响应不可覆盖' }); await Promise.resolve() })
      expect(JSON.stringify(renderer!.toJSON())).not.toContain('过期响应不可覆盖')
      act(() => detail().findByProps({ 'aria-label': '关闭详情' }).props.onClick())
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
        await Promise.resolve()
      })
      expect(detail().findByProps({ role: 'status' }).children).toContain('正在加载链接内容...')
      act(() => detail().findByProps({ 'aria-label': '关闭详情' }).props.onClick())
      expect(firstSignal?.aborted).toBe(true)
      await act(async () => {
        resolveFirst({ displayTitle: '关闭后的迟到内容' })
        await vi.advanceTimersByTimeAsync(12_000)
      })
      expect(renderer!.root.findAllByProps({ 'data-arkme-copy-link-detail': 'true' })).toHaveLength(0)
    } finally {
      await act(async () => { renderer?.unmount(); renderer = undefined })
      vi.useRealTimers()
    }
  })

  it('resizes copied-link details within the host without changing drafts or making business requests', async () => {
    vi.stubGlobal('window', { ...window, innerWidth: 1600 })
    const bodyStyle = { cursor: 'default', userSelect: 'text' }
    vi.stubGlobal('document', {
      addEventListener: vi.fn(), removeEventListener: vi.fn(), body: { style: bodyStyle },
    })
    const parent = { clientWidth: 1000 }
    const widthKey = 'arkme:note-detail-width:v1'
    window.localStorage.setItem(widthKey, '480')
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    const detail = () => renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
    const handle = () => detail().findByProps({ role: 'separator' })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props['data-arkme-copy-link-detail'] === 'true'
          ? { parentElement: parent, getBoundingClientRect: () => ({ width: detail().props.style.width }) }
          : null,
      })
      await Promise.resolve()
    })
    const open = async () => {
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
        await Promise.resolve(); await Promise.resolve()
      })
    }
    await open()
    expect(detail().props.style.width).toBe(480)
    act(() => detail().findByProps({ 'aria-label': '记录此刻想法' }).props.onChange({ target: { value: '保留草稿' } }))
    const callsBeforeResize = mocks.callArkme.mock.calls.length
    const down = () => act(() => handle().props.onPointerDown({
      button: 0, pointerId: 1, clientX: 700, preventDefault() {}, currentTarget: { setPointerCapture() {} },
    }))
    down()
    act(() => handle().props.onPointerMove({ pointerId: 1, clientX: 400 }))
    expect(detail().props.style.width).toBe(600)
    expect(bodyStyle).toEqual({ cursor: 'ew-resize', userSelect: 'none' })
    act(() => handle().props.onPointerUp({ pointerId: 1 }))
    expect(window.localStorage.getItem(widthKey)).toBe('600')
    expect(bodyStyle).toEqual({ cursor: 'default', userSelect: 'text' })
    expect(detail().findByProps({ 'aria-label': '记录此刻想法' }).props.value).toBe('保留草稿')
    expect(detail().findByProps({ 'aria-label': '发送延展' }).props.disabled).toBe(false)
    expect(detail().findByProps({ 'aria-label': '分享快记链接' }).props.disabled).toBe(false)
    expect(mocks.callArkme.mock.calls).toHaveLength(callsBeforeResize)
    down()
    act(() => detail().findByProps({ 'aria-label': '关闭详情' }).props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-arkme-copy-link-detail': 'true' })).toHaveLength(0)
    expect(bodyStyle).toEqual({ cursor: 'default', userSelect: 'text' })
    await open()
    expect(detail().props.style.width).toBe(600)
    act(() => handle().props.onDoubleClick())
    expect(detail().props.style.width).toBe(405)
    expect(window.localStorage.getItem(widthKey)).toBe('405')
  })

  it('keeps a raw URL label in a single copied quick-link detail record', async () => {
    copiedQuickLinkItems[0] = {
      ...copiedQuickLinkItems[0]!,
      textContent: '单条 https://example.com/single',
    }
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    const quickLink = renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' })
    await act(async () => {
      quickLink.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })

    const detail = renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
    const link = detail.find(node => node.type === 'a' && node.props.href === 'https://example.com/single')
    expect(link.findByProps({ 'data-arkme-link-label': 'true' }).children).toEqual([
      'https://example.com/single',
    ])
  })

  it('keeps raw URL labels in multi-record and extension copied-link details', async () => {
    copiedQuickLinkItems = [
      { ...copiedQuickLinkItems[0]!, textContent: '第一条 https://example.com/first' },
      {
        ...copiedQuickLinkItems[0]!,
        senderDisplayName: '狗才',
        sendAtMillis: 1_775_399_800_000,
        textContent: '第二条 https://example.com/second',
      },
    ]
    copiedQuickLinkExtensionText = '延展 https://example.com/extension'
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    const quickLink = renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' })
    await act(async () => {
      quickLink.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })

    const detail = renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
    for (const href of [
      'https://example.com/first',
      'https://example.com/second',
      'https://example.com/extension',
    ]) {
      const link = detail.find(node => node.type === 'a' && node.props.href === href)
      expect(link.findByProps({ 'data-arkme-link-label': 'true' }).children).toEqual([href])
    }
  })

  it('keeps copied-link content and draft usable when a post-send refresh times out', async () => {
    vi.useFakeTimers()
    Object.assign(window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, innerWidth: 1000 })
    const original = mocks.callArkme.getMockImplementation()!
    let resolveCalls = 0
    let refreshSignal: AbortSignal | undefined
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation === 'source.message-copy-link.resolve' && ++resolveCalls > 1) {
        refreshSignal = signal
        return new Promise(() => {})
      }
      return original(operation, params, signal)
    })
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    try {
      await act(async () => {
        renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
        await Promise.resolve()
      })
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
        await Promise.resolve(); await Promise.resolve()
      })
      const detail = () => renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
      act(() => detail().findByProps({ 'aria-label': '记录此刻想法' }).props.onChange({ target: { value: '发送一次' } }))
      await act(async () => {
        detail().findByProps({ 'aria-label': '发送延展' }).props.onClick()
        await Promise.resolve(); await Promise.resolve()
      })
      act(() => detail().findByProps({ 'aria-label': '记录此刻想法' }).props.onChange({ target: { value: '后续草稿' } }))
      await act(async () => { await vi.advanceTimersByTimeAsync(12_550) })
      expect(refreshSignal?.aborted).toBe(true)
      expect(detail().findAllByProps({ role: 'status' })).toHaveLength(0)
      expect(detail().findAllByProps({ role: 'alert' })).toHaveLength(0)
      expect(detail().findByProps({ 'aria-label': '分享快记链接' }).props.disabled).toBe(false)
      expect(detail().findByProps({ 'aria-label': '发送延展' }).props.disabled).toBe(false)
      expect(detail().findByProps({ 'aria-label': '记录此刻想法' }).props.value).toBe('后续草稿')
      expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.message-copy-link.extend')).toHaveLength(1)
    } finally {
      await act(async () => { renderer?.unmount(); renderer = undefined })
      vi.useRealTimers()
    }
  })

  async function openCopiedLinkFooter() {
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
    })
    return renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
  }

  it.each(['resolve', 'reject'])('does not clear or block a reopened copied-link draft when an older send completes: %s', async outcome => {
    const pending = deferred<unknown>()
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((op, params) => op === 'source.message-copy-link.extend' ? pending.promise : original(op, params))
    const first = await openCopiedLinkFooter()
    await act(async () => { first.findByProps({ 'aria-label': '记录此刻想法' }).props.onChange({ target: { value: '旧草稿' } }) })
    await act(async () => { first.findByProps({ 'aria-label': '发送延展' }).props.onClick() })
    await act(async () => { first.findByProps({ 'aria-label': '关闭详情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' }).props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    const current = () => renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
    const input = () => current().findByProps({ 'aria-label': '记录此刻想法' })
    expect(input().props.disabled).toBe(false)
    await act(async () => { input().props.onChange({ target: { value: '新草稿' } }) })
    await act(async () => { outcome === 'resolve' ? pending.resolve({}) : pending.reject(new Error('旧请求失败')) })
    expect(input().props.value).toBe('新草稿')
    expect(renderedText(renderer!.toJSON())).not.toContain('旧请求失败')
  })

  it('shows a retry after copied-link loading times out instead of leaving the drawer loading forever', async () => {
    let expire: (() => void) | undefined
    const schedule = window.setTimeout.bind(window)
    vi.spyOn(window, 'setTimeout').mockImplementation(((handler: () => void, delay?: number) => {
      if (delay === 12_000) expire = handler
      return schedule(handler, delay)
    }) as typeof window.setTimeout)
    const pending = deferred<unknown>()
    const original = mocks.callArkme.getMockImplementation()!
    let stall = true
    mocks.callArkme.mockImplementation((op, params) => op === 'source.message-copy-link.resolve' && stall ? pending.promise : original(op, params))
    const detail = await openCopiedLinkFooter()
    expect(renderedText(renderer!.toJSON())).toContain('正在加载链接内容')
    expect(expire).toBeTypeOf('function')
    await act(async () => { expire!() })
    expect(renderedText(renderer!.toJSON())).not.toContain('正在加载链接内容')
    const retry = detail.find(node => node.type === 'button' && node.children.includes('重试'))
    stall = false
    await act(async () => { retry.props.onClick() })
    expect(detail.findByProps({ 'aria-label': '记录此刻想法' }).props.disabled).toBe(false)
    await act(async () => { pending.resolve({}) })
    expect(detail.findByProps({ 'aria-label': '记录此刻想法' }).props.disabled).toBe(false)
  })

  it.each(['source', 'account'])('ignores a copied-link send failure after switching %s', async change => {
    const pending = deferred<unknown>()
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((op, params) => op === 'source.message-copy-link.extend' ? pending.promise : original(op, params))
    const detail = await openCopiedLinkFooter()
    await act(async () => { detail.findByProps({ 'aria-label': '记录此刻想法' }).props.onChange({ target: { value: '旧上下文草稿' } }) })
    await act(async () => { detail.findByProps({ 'aria-label': '发送延展' }).props.onClick() })
    await act(async () => {
      if (change === 'account') arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
      else { activeSource = other; arkmeUi.selectSource(other) }
    })
    await act(async () => { pending.reject(new Error('旧上下文失败')) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-copy-link-detail': 'true' })).toHaveLength(0)
    expect(renderedText(renderer!.toJSON())).not.toContain('旧上下文失败')
  })

  it('keeps copied-link IME confirmation and Shift+Enter from sending', async () => {
    const detail = await openCopiedLinkFooter()
    const input = () => detail.findByProps({ 'aria-label': '记录此刻想法' })
    await act(async () => { input().props.onChange({ target: { value: '中文输入' } }) })
    for (const [shiftKey, isComposing] of [[false, true], [true, false]]) {
      const preventDefault = vi.fn()
      await act(async () => { input().props.onKeyDown({ key: 'Enter', shiftKey, nativeEvent: { isComposing }, preventDefault }) })
      expect(preventDefault).not.toHaveBeenCalled()
    }
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.message-copy-link.extend')).toHaveLength(0)
    expect(input().props.value).toBe('中文输入')
  })

  it('disables copied-link submission while pending and preserves the draft after rejection', async () => {
    const pending = deferred<never>()
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((op, params) => op === 'source.message-copy-link.extend' ? pending.promise : original(op, params))
    const detail = await openCopiedLinkFooter()
    const input = () => detail.findByProps({ 'aria-label': '记录此刻想法' })
    const send = () => detail.find(node => node.type === 'button' && ['发送延展', '发送中'].includes(node.props['aria-label']))
    expect(send().props.disabled).toBe(true)
    await act(async () => { input().props.onChange({ target: { value: '保留我的草稿' } }) })
    expect(send().props.disabled).toBe(false)
    await act(async () => { const submit = send().props.onClick; submit(); submit() })
    expect(input().props.disabled).toBe(true)
    expect(send().props.disabled).toBe(true)
    await act(async () => { input().props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn() }) })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.message-copy-link.extend')).toHaveLength(1)
    await act(async () => { pending.reject(new Error('服务拒绝本次提交')) })
    expect(input().props.value).toBe('保留我的草稿')
    expect(input().props.disabled).toBe(false)
    expect(send().props.disabled).toBe(false)
    expect(renderedText(renderer!.toJSON())).toContain('服务拒绝本次提交')
  })

  it.each(['readonly', 'missing-anchor'])('never sends a copied link without an extendable source: %s', async mode => {
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (op, params) => {
      const result = await original(op, params)
      if (op !== 'source.message-copy-link.resolve') return result
      return mode === 'readonly' ? { ...result, accessMode: 'link_read_only' } : { ...result, sourceAnchors: [] }
    })
    const detail = await openCopiedLinkFooter()
    const input = () => detail.findByProps({ 'aria-label': '记录此刻想法' })
    await act(async () => { input().props.onChange({ target: { value: '无法延展的快照' } }) })
    expect(detail.find(node => node.type === 'button' && node.props['aria-label'] === '发送延展').props.disabled).toBe(true)
    await act(async () => { input().props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn() }) })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.message-copy-link.extend')).toHaveLength(0)
  })

  it('extends the copied quick-link detail record from the footer input', async () => {
    timeline = [{
      itemUid: 'copy-link-message', senderName: '1D3E', isMe: false, sendAtMillis: 1, status: 1,
      title: '', textContent: 'https://jotmo-app.senguo.me/s/U2HQgn1RhPJZaFmx', templateKind: 1, displayKind: 0,
    }]
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })

    const quickLink = renderer!.root.findByProps({ 'data-arkme-inline-link': 'message-copy-link' })
    await act(async () => {
      quickLink.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })
    const detail = renderer!.root.findByProps({ 'data-arkme-copy-link-detail': 'true' })
    const input = detail.findByProps({ 'aria-label': '记录此刻想法' })
    expect(input.parent?.props.className).toBe('arkme-detail-extension-input-shell')
    expect(input.parent?.parent?.props.className).toBe('arkme-detail-extension-input-bar')
    await act(async () => {
      input.props.onChange({ target: { value: '补充想法' } })
      await Promise.resolve()
    })
    await act(async () => {
      detail.findByProps({ 'aria-label': '发送延展' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => { setTimeout(resolve, 600) })
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('source.message-copy-link.extend', {
      sid: 'U2HQgn1RhPJZaFmx',
      itemIndex: 0,
      textContent: '补充想法',
      recordUid: 'record-new',
    })
    const treeText = JSON.stringify(renderer!.toJSON())
    expect(treeText).not.toContain('已延展')
    expect(treeText).toContain('共')
    expect(treeText).toContain('条延展')
    expect(treeText).toContain('补充想法')
    expect(detail.findByProps({ 'aria-label': '记录此刻想法' }).props.value).toBe('')
    expect(arkmeChatDirectory.getSnapshot().sources[1]).toMatchObject({
      latestPreview: '@狗才 1', activeAtMillis: 22, latestSequence: 8,
    })
  })

  it('loads related quick notes for an interwoven moment and opens nested detail', async () => {
    const interwovenMoment = {
      momentId: 'moment-one', momentRef: 'opaque-moment-one', occurredAtMillis: 45,
      groupName: '项目群', senderName: '小林', senderIsMe: false,
      summary: '@狗才 问题不大', degraded: false,
    }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        }, cachedAtMillis: 1, revision: 1,
      }
      if (operation === 'source.members') return { source: target, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') return unifiedFixture(target, [], [interwovenMoment])
      if (operation === 'source.interwoven-moments') return {
        state: 'success', moments: [interwovenMoment], preparedAtMillis: 48,
      }
      if (operation === 'source.interwoven-detail') return {
        momentId: 'moment-one', groupName: '项目群', senderName: '小林', senderIsMe: false,
        occurredAtMillis: 45, title: '', textContent: '@狗才 问题不大', status: 1, degraded: false,
      }
      if (operation === 'source.related-quick-notes.from-moment') return {
        total: 1,
        items: [{
          relatedRef: 'opaque-related-one', senderName: '小林',
          sendAtMillis: 44, title: '', textPreview: '没什么问题',
        }],
      }
      if (operation === 'source.related-quick-note.detail') return {
        relatedRef: 'opaque-related-one', senderName: '小林', isMe: false,
        sendAtMillis: 44, title: '', textContent: '完整相关快记正文', status: 1,
      }
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const momentCard = renderer!.root.findByProps({ 'data-arkme-interwoven-card': 'moment-one' })
    await act(async () => {
      momentCard.findByType('button').props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith(
      'source.related-quick-notes.from-moment',
      { sourceRef: 'source-harness', momentRef: 'opaque-moment-one' },
      expect.any(AbortSignal),
    )
    const relatedCard = renderer!.root.findByProps({ 'aria-label': '查看 1 条相关快记' })
    act(() => { relatedCard.props.onClick() })
    const row = renderer!.root.findByProps({ 'aria-label': '打开相关快记：没什么问题' })
    await act(async () => {
      row.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'source.related-quick-note.detail',
      { sourceRef: 'source-harness', relatedRef: 'opaque-related-one' },
      expect.any(AbortSignal),
    )
    expect(JSON.stringify(renderer!.toJSON())).toContain('完整相关快记正文')
  })

  it('refreshes interwoven related notes when a detail reference expires', async () => {
    const interwovenMoment = {
      momentId: 'moment-one', momentRef: 'opaque-moment-one', occurredAtMillis: 45,
      groupName: '项目群', senderName: '小林', senderIsMe: false,
      summary: '@狗才 问题不大', degraded: false,
    }
    let relatedListCalls = 0
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return {
        profile: {
          userId: 42, displayName: '狗才', nickname: '狗才', avatarRef: '', arkmeId: 'doge', accountType: 1,
          createdAt: 1, bindings: { apple: false, wechat: true, google: false }, contact: { phoneMasked: '138****0000' },
        }, cachedAtMillis: 1, revision: 1,
      }
      if (operation === 'source.members') return { source: target, items: [], total: 0, activeCount: 0 }
      if (operation === 'source.timeline') return unifiedFixture(target, [], [interwovenMoment])
      if (operation === 'source.interwoven-moments') return {
        state: 'success', moments: [interwovenMoment], preparedAtMillis: 48,
      }
      if (operation === 'source.interwoven-detail') return {
        momentId: 'moment-one', groupName: '项目群', senderName: '小林', senderIsMe: false,
        occurredAtMillis: 45, title: '', textContent: '@狗才 问题不大', status: 1, degraded: false,
      }
      if (operation === 'source.related-quick-notes.from-moment') {
        relatedListCalls += 1
        return {
          total: 1,
          items: [{
            relatedRef: relatedListCalls === 1 ? 'opaque-related-old' : 'opaque-related-fresh',
            senderName: '小林', sendAtMillis: 44, title: '',
            textPreview: relatedListCalls === 1 ? '旧引用快记' : '刷新后的相关快记',
          }],
        }
      }
      if (operation === 'source.related-quick-note.detail') {
        throw new ArkmeClientError({
          code: 'related-quick-note-ref-expired',
          message: '相关快记引用已过期，请刷新后重试',
          retryable: true,
        })
      }
      throw new Error(`unexpected operation ${operation}`)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-interwoven-card': 'moment-one' }).findByType('button').props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    act(() => { renderer!.root.findByProps({ 'aria-label': '查看 1 条相关快记' }).props.onClick() })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '打开相关快记：旧引用快记' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(relatedListCalls).toBe(2)
    expect(renderer!.root.findAllByProps({ 'aria-label': '打开相关快记：刷新后的相关快记' })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('相关快记引用已过期，请刷新后重试')
  })
  it.each(['synced', 'rejected'] as const)('keeps pending text through refresh and settles the %s receipt without flicker', async outcome => {
    const sent = deferred<ArkmeSourceSendResult>()
    const base = mocks.callArkme.getMockImplementation()!
    let reads = 0
    const existing: ArkmeTimelineItem = { itemUid:'existing-8', sequence:8, senderName:'peer', isMe:false, status:1, sendAtMillis:8, title:'', textContent:'existing' }
    mocks.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline') { reads++; return unifiedFixture(target, [existing]) }
      if (operation === 'source.send-text') return sent.promise
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('pending text') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick(); await Promise.resolve() })
    const before = renderedText(renderer!.toJSON()).includes('pending text')
    expect(before).toBe(true)
    const priorReads = reads
    await act(async () => { arkmeChatTimelineDelta.publish([{ source:target, items:[{...existing, textContent:'edited existing'}] }]); await Promise.resolve() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(reads).toBeGreaterThan(priorReads)
    const after = renderedText(renderer!.toJSON()).includes('pending text')
    expect(after).toBe(true)
    await act(async () => {
      if (outcome === 'synced') sent.resolve({sourceRef:target.sourceRef,itemUid:'record-new',status:1,sequence:9,localState:'synced'})
      else sent.reject(new Error('send failed'))
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    if (outcome === 'rejected') expect(renderedText(renderer!.toJSON())).toContain('发送结果待确认')
    if (outcome === 'synced') {
      await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey!) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    } else {
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('')
      expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
        await Promise.resolve()
      })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)
      expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('pending text')
    }
  })

  it.each([target, group].flatMap(selected => ['latest', 'around', 'stale', 'partial', 'newer', 'around-stale', 'virtualized', 'pending'].map(mode => ({ selected, mode }))))(
    'acknowledges a backdated loaded $selected.kind message only at a confirmed tail ($mode)', async ({ selected, mode }) => {
    let focused = false
    const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null,
      visibilityState: 'visible', hasFocus: () => focused, defaultView: new EventTarget() })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    activeSource = { ...selected, readSequence: 3617, latestSequence: 3618, unreadCount: 0 }
    arkmeChatDirectory.publish([activeSource]); arkmeUi.selectSource(activeSource)
    const previous: ArkmeTimelineItem = { itemUid: 'visible-3617', recordOwnerUserId: 7, sequence: 3617,
      senderName: '同事', isMe: false, status: 1, sendAtMillis: 200, title: '', textContent: '屏幕底部的消息' }
    const backdated = { ...previous, itemUid: 'backdated-3618', sequence: 3618, sendAtMillis: 100, textContent: '较早发生的延展' }
    const page = unifiedFixture(activeSource, [backdated, previous])
    if (mode.endsWith('stale')) Object.assign(page, { cache: { origin: 'local', persistence: 'committed', stale: true } })
    if (mode === 'partial') page.unified.complete = false
    if (mode === 'newer') Object.assign(page.unified, { newerHasMore: true, newerCursor: 'newer-page' })
    const base = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation, params, signal) => {
      if (operation === 'source.timeline') return Promise.resolve(mode.startsWith('around')
        ? unifiedFixture(activeSource, [{ ...previous, itemUid: 'unlocated-tail' }]) : page)
      if (operation === 'source.timeline-around') return Promise.resolve({ ...page, anchorItemUid: backdated.itemUid,
        anchorIndex: 0, anchorSequence: 3618, olderHasMore: false, newerHasMore: false })
      if (operation === 'source.mark-read' && mode === 'pending') {
        return Promise.reject(new ArkmeClientError({ code: 'source-read-pending', message: 'pending', retryable: true }))
      }
      if (operation === 'source.mark-read') return Promise.resolve({ effectiveReadSequence: params.readSequence,
        latestSequence: 3618, unreadCount: 0 })
      return base(operation, params, signal)
    })
    const body = { scrollTop: 900, scrollHeight: 1500, clientHeight: 600, ownerDocument: doc,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(({ top }: { top: number }) => { body.scrollTop = Math.max(0, Math.min(900, top)) }),
      querySelectorAll: (selector: string) => selector === '[data-arkme-read-sequence]'
        ? visibleReadRows().filter(row => mode !== 'virtualized' || Number(row.dataset.arkmeReadSequence) !== 3618).map(row => ({ ...row, getBoundingClientRect: () =>
          Number(row.dataset.arkmeReadSequence) === 3618 ? { top: -200, bottom: -100 } : { top: 450, bottom: 500 } }))
        : [{ dataset: { arkmeConversationRow: 'message:backdated-3618', arkmeMessageItemUid: backdated.itemUid },
          getBoundingClientRect: () => ({ top: 200 - body.scrollTop, bottom: 300 - body.scrollTop, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body : null,
    }) })
    if (mode.startsWith('around')) await act(async () => { arkmeUi.showConversationTarget(activeSource, backdated.itemUid, 100, 7) })
    body.scrollTop = 900
    const reads = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline').length
    await act(async () => { arkmeChatDirectory.upsert({ ...activeSource, unreadCount: 1 }) })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.mark-read')).toHaveLength(0)
    focused = true
    await act(async () => {
      doc.dispatchEvent(new Event('visibilitychange'))
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    if (mode === 'pending') {
      expect(renderedText(renderer!.toJSON())).toContain('已保存阅读位置，联网后同步已读状态')
      expect(arkmeChatDirectory.getSnapshot().sources.find(item => item.sourceRef === selected.sourceRef)?.readSequence).not.toBe(3618)
    }
    const acknowledgements = mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.mark-read')
    expect(acknowledgements.map(([, params]) => params.readSequence)).toEqual(['latest', 'around', 'virtualized', 'pending'].includes(mode) ? [3618] : [])
    if (['latest', 'around', 'virtualized', 'pending'].includes(mode)) expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.timeline')).toHaveLength(reads)
  })

  it.each([target, group].flatMap(selected => [false, true].flatMap(gap => ['latest', 'around'].map(mode => ({ selected, gap, mode, kind: selected.kind })))))('appends new unread bodies to a $mode $kind window that had reached the latest edge (gap: $gap)', async ({ selected, gap, mode }) => {
    activeSource = selected; arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const previous: ArkmeTimelineItem = { itemUid: 'old-tail', sequence: 8, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: 8, title: '', textContent: 'old tail' }
    const initial = unifiedFixture(selected, [previous]); initial.unified.newerCursor = 'after-8'
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let newerReads = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.mode === 'newer') {
          newerReads++
          return unifiedFixture(selected, [9, 10, 11].map(sequence => ({ ...previous, itemUid: sequence === 11 ? 'new-tail' : 'gap-9', sequence, sendAtMillis: sequence, textContent: 'new unread body' })))
        }
        return mode === 'latest' ? initial : unifiedFixture(selected, [{ ...previous, itemUid: 'unloaded-tail', sequence: 7 }])
      }
      if (operation === 'source.timeline-around') return { ...initial, anchorItemUid: previous.itemUid,
        anchorIndex: 0, anchorSequence: 8, olderHasMore: false, newerHasMore: false,
        newerCursor: { unified: { mode: 'newer', cursor: 'after-8' } } }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 300, scrollHeight: 900, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(({ top }: { top: number }) => { body.scrollTop = Math.min(top, body.scrollHeight - body.clientHeight) }),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:old-tail', arkmeMessageItemUid: 'old-tail' },
        getBoundingClientRect: () => ({ top: 800 - body.scrollTop, bottom: 900 - body.scrollTop, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    if (mode === 'around') await act(async () => { arkmeUi.showConversationTarget(selected, 'old-tail', 8, 7) })
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'source.timeline-around')).toBe(mode === 'around')
    expect(arkmeUi.getSnapshot().conversationTarget).toBeUndefined()
    if (gap) {
      const committed = unifiedFixture(selected, [previous, { ...previous, itemUid: 'local-9', sequence: 9, sendAtMillis: 9 }])
      mocks.localTimeline.mockResolvedValue(committed)
      await act(async () => { arkmeChatTimelineDelta.localCacheUpdated([selected.sourceKey!]) })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'local-9' })).toHaveLength(1)
    }
    const reading = body.scrollTop
    const incoming = { ...previous, itemUid: 'new-tail', sequence: gap ? 11 : 9, sendAtMillis: gap ? 11 : 9,
      timelineEventId: 'new-tail', timelineOrderTie: '000000009', textContent: 'new unread body' }
    body.scrollHeight += 100
    await act(async () => { arkmeChatTimelineDelta.publish([{ source: { ...selected, latestSequence: incoming.sequence }, items: [incoming] }]) })
    if (gap) {
      expect(newerReads).toBe(0)
      expect(newerObservers.length).toBeGreaterThan(0)
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(newerReads).toBe(1)
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(newerReads).toBe(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'gap-9' })).toHaveLength(1)
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'new-tail' })).toHaveLength(1)
    expect(body.scrollTop).toBe(reading)
  })

  it.each([target, group])('keeps accepted sends when a newer sparse local body slice replaces the $kind window', async selected => {
    activeSource = selected; arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const pending = deferred<ReturnType<typeof unifiedFixture>>()
    const existing: ArkmeTimelineItem = { itemUid: 'before-send', sequence: 8, senderName: 'peer', isMe: false, status: 1, sendAtMillis: 8, title: '', textContent: 'older body' }
    let reads = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') return ++reads === 1 ? unifiedFixture(selected, [existing]) : pending.promise
      if (operation === 'source.send-text') return { sourceRef: selected.sourceRef, itemUid: params.recordUid, status: 1, sequence: 9, localState: 'synced' }
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('发送确认后保留正文') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    await act(async () => { arkmeInterwovenInvalidation.invalidate(selected.sourceKey!) })
    await vi.waitFor(() => { expect(reads).toBeGreaterThan(1) })
    const incoming = [10, 12].map(sequence => ({ ...existing, itemUid: `peer-${sequence}`, sequence, sendAtMillis: sequence, textContent: `peer ${sequence}` }))
    const local = unifiedFixture(selected, incoming)
    local.unified.complete = false; local.unified.windowTokens = []
    local.unified.sources = local.unified.sources.map(source => ({ ...source, status: 'gap' }))
    mocks.localTimeline.mockResolvedValue(local)
    await act(async () => { arkmeChatTimelineDelta.localCacheUpdated([selected.sourceKey!]) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'peer-12' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    const canonical = { ...existing, itemUid: 'record-new', sequence: 9, sendAtMillis: 9, isMe: true, textContent: '发送确认后保留正文' }
    await act(async () => { pending.resolve(unifiedFixture(selected, [existing, canonical, ...incoming])) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('发送确认后保留正文')
  })

  it.each([true, false])('displays committed unread bodies while structure is pending with an existing frontier (%s)', async hasFrontier => {
    const base = mocks.callArkme.getMockImplementation()!
    const pending = deferred<ReturnType<typeof unifiedFixture>>()
    const existing: ArkmeTimelineItem = { itemUid: 'old-8', sequence: 8, senderName: 'peer', isMe: false, status: 1, sendAtMillis: 8, title: '', textContent: 'old body' }
    const incoming: ArkmeTimelineItem = { ...existing, itemUid: 'local-9', sequence: 9, sendAtMillis: 9, textContent: 'committed unread body' }
    let networkReads = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') return ++networkReads === 1 ? unifiedFixture(target, hasFrontier ? [existing] : []) : pending.promise
      if (operation === 'source.send-text') return { sourceRef: target.sourceRef, itemUid: params.recordUid, status: 1, sequence: 10, localState: 'synced' }
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('自己的较新发送回执') })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    await act(async () => { arkmeInterwovenInvalidation.invalidate(target.sourceKey!) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(networkReads).toBeGreaterThan(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read').every(([, params]) => params.readSequence <= (hasFrontier ? 8 : 0))).toBe(true)
    const local = unifiedFixture(target, [existing, incoming])
    local.unified.complete = false; local.unified.windowTokens = []
    local.unified.sources = local.unified.sources.map(source => ({ ...source, status: 'gap' }))
    mocks.localTimeline.mockResolvedValue(local)
    await act(async () => { arkmeChatTimelineDelta.localCacheUpdated([target.sourceKey!]) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    await act(async () => { pending.resolve(unifiedFixture(target, hasFrontier ? [existing] : [])) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': incoming.itemUid })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read').every(([, params]) => params.readSequence <= 9)).toBe(true)
  })

  it('realtime tail survives a subsequent older complete snapshot', async () => {
    const base = mocks.callArkme.getMockImplementation()!
    const existing: ArkmeTimelineItem = { itemUid:'existing-8', sequence:8, senderName:'peer', isMe:false, status:1, sendAtMillis:8, title:'', textContent:'existing' }
    const arrival: ArkmeTimelineItem = { ...existing, itemUid:'new-9', sequence:9, sendAtMillis:9, textContent:'delivered body', timelineEventId:'new-9', timelineOrderTie:'000000000009' }
    let reads = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline') { reads++; return unifiedFixture(target, [existing]) }
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    await act(async () => { arkmeChatTimelineDelta.publish([{ source:{...target,latestSequence:9}, items:[arrival] }]) })
    const before = renderedText(renderer!.toJSON()).includes('delivered body')
    expect(before).toBe(true)
    const priorReads = reads
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)) })
    const after = renderedText(renderer!.toJSON()).includes('delivered body')
    expect(reads).toBeGreaterThan(priorReads)
    expect(after).toBe(true)
  })

  it('terminal deletion hides confirmed text even when refresh is unavailable', async () => {
    const base = mocks.callArkme.getMockImplementation()!
    const existing: ArkmeTimelineItem = { itemUid:'deleted-8', timelineItemKey:'deleted-relation-8', sequence:8, senderName:'peer', isMe:false, status:1, sendAtMillis:8, title:'', textContent:'withdrawn body' }
    let unavailable = false
    mocks.callArkme.mockImplementation(async (operation: string, params?: any, signal?: AbortSignal) => {
      if (operation === 'source.timeline') {
        if (unavailable) throw new ArkmeClientError({code:'arkme-read-exhausted', message:'offline', retryable:true, recovery:{owner:'host'}} as any)
        return unifiedFixture(target, [existing])
      }
      return base(operation, params, signal)
    })
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />) })
    expect(renderedText(renderer!.toJSON())).toContain('withdrawn body')
    unavailable = true
    await act(async () => { arkmeChatTimelineDelta.applyTimelineChange({sourceKey:target.sourceKey!,timelineItemKey:existing.timelineItemKey!,changeKind:'deleted',changeVersion:99,relationTerminal:true,throughSequence:8}) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)) })
    const visible = renderedText(renderer!.toJSON()).includes('withdrawn body')
    expect(visible).toBe(false)
  })

  it('keeps loading newer pages in a short non-scrollable chat and recovers when a newer sequence arrives after empty pages', async () => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `short-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `short body ${sequence}`,
    })
    const aroundPage = unifiedFixture(selected, [msg(8)])
    aroundPage.unified.newerCursor = 'after-8'
    aroundPage.unified.newerHasMore = true
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    const newerResponses: Record<string, ReturnType<typeof unifiedFixture>> = {
      'after-8': Object.assign(unifiedFixture(selected, [msg(9)]), { unified: { ...unifiedFixture(selected, [msg(9)]).unified, newerCursor: 'after-9', newerHasMore: true } }),
      'after-9': Object.assign(unifiedFixture(selected, [msg(10)]), { unified: { ...unifiedFixture(selected, [msg(10)]).unified, newerCursor: 'after-10', newerHasMore: true } }),
      'after-10': Object.assign(unifiedFixture(selected, [msg(11)]), { unified: { ...unifiedFixture(selected, [msg(11)]).unified, newerCursor: 'after-11', newerHasMore: true } }),
      'after-11': Object.assign(unifiedFixture(selected, []), { unified: { ...unifiedFixture(selected, []).unified, newerCursor: 'after-11-empty-1', newerHasMore: true } }),
      'after-11-empty-1': Object.assign(unifiedFixture(selected, []), { unified: { ...unifiedFixture(selected, []).unified, newerCursor: 'after-11-empty-2', newerHasMore: true } }),
      'after-11-empty-2': Object.assign(unifiedFixture(selected, [msg(12)]), { unified: { ...unifiedFixture(selected, [msg(12)]).unified, newerCursor: 'after-12', newerHasMore: false } }),
    }
    const requestedCursors: string[] = []
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        if (params?.cursor?.unified?.mode === 'newer') {
          const cursor = String(params.cursor.unified.cursor)
          requestedCursors.push(cursor)
          return newerResponses[cursor]!
        }
        return unifiedFixture(selected, [msg(7)])
      }
      if (operation === 'source.timeline-around') return {
        ...aroundPage, anchorItemUid: 'short-8', anchorIndex: 0, anchorSequence: 8,
        olderHasMore: false, newerHasMore: true, newerCursor: { unified: { mode: 'newer', cursor: 'after-8' } },
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:short-8', arkmeMessageItemUid: 'short-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    await act(async () => { arkmeUi.showConversationTarget(selected, 'short-8', 8, 7) })
    for (const expectedCursor of ['after-8', 'after-9', 'after-10']) {
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(requestedCursors).toContain(expectedCursor)
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'short-11' })).toHaveLength(1)
    // Two empty pages at constant scrollHeight and unchanged sequence trip the loop guard.
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(requestedCursors).toEqual(['after-8', 'after-9', 'after-10', 'after-11', 'after-11-empty-1'])
    // A genuinely newer directory sequence unlocks downward loading without requiring a 2-screen scroll up.
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 12, unreadCount: 1 }]) })
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(requestedCursors).toContain('after-11-empty-2')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'short-12' })).toHaveLength(1)
  })

  it.each(['latest', 'around'] as const)('loads unread messages when only arkmeChatDirectory advances latestSequence (%s)', async mode => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `dir-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `directory unread ${sequence}`,
    })
    const initial = unifiedFixture(selected, [msg(8)])
    initial.unified.newerCursor = 'after-8'
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        if (params?.cursor?.unified?.mode === 'newer') return unifiedFixture(selected, [msg(9), msg(10)])
        if (params?.cursor?.unified?.mode === 'refresh') return unifiedFixture(selected, [msg(8), msg(9), msg(10)])
        return mode === 'latest' ? initial : unifiedFixture(selected, [msg(7)])
      }
      if (operation === 'source.timeline-around') return {
        ...initial, anchorItemUid: 'dir-8', anchorIndex: 0, anchorSequence: 8,
        olderHasMore: false, newerHasMore: false, newerCursor: { unified: { mode: 'newer', cursor: 'after-8' } },
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:dir-8', arkmeMessageItemUid: 'dir-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    if (mode === 'around') await act(async () => { arkmeUi.showConversationTarget(selected, 'dir-8', 8, 7) })
    // Update only the shared chat directory (as in ArkmeConversationWindow, Contacts tab, or directory reconcile).
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 10, unreadCount: 2 }]) })
    expect(renderer!.root.findByProps({ 'data-arkme-unread-badge': true }).children.join('')).toBe('2')
    if (mode === 'around') {
      expect(newerObservers.length).toBeGreaterThan(0)
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    } else {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)) })
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'dir-10' })).toHaveLength(1)
  })

  it('recovers a local-only window without newerCursor when scrolling down for unread messages', async () => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `local-only-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `local body ${sequence}`,
    })
    const localOnly = unifiedFixture(selected, [msg(8)])
    localOnly.cache = { origin: 'local', persistence: 'committed', stale: true }
    localOnly.unified.complete = false
    localOnly.unified.windowTokens = []
    localOnly.unified.newerCursor = undefined
    localOnly.unified.sources = localOnly.unified.sources.map(source => ({ ...source, status: 'gap' }))
    mocks.localTimeline.mockResolvedValue(localOnly)
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let failInitialRemote = true
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) return localOnly
        if (failInitialRemote) throw new ArkmeClientError({ code: 'arkme-read-exhausted', message: 'offline', retryable: true, recovery: { owner: 'host' } } as any)
        return unifiedFixture(selected, [msg(8), msg(9), msg(10)])
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:local-only-8', arkmeMessageItemUid: 'local-only-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'local-only-8' })).toHaveLength(1)
    failInitialRemote = false
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 10, unreadCount: 2 }]) })
    expect(newerObservers.length).toBeGreaterThan(0)
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'local-only-10' })).toHaveLength(1)
  })

  it.each(['cache-miss', 'local-cache-hit'] as const)('does not trap a cold-restored tail anchor in around mode when the around window already reaches latest (%s)', async entryCache => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const saved = { scrollTop: 300, stickToBottom: false, anchorId: 'message:tail-anchor-8', anchorOffset: 0,
      messageAnchor: { itemUid: 'tail-anchor-8', recordOwnerUserId: 7 } }
    window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42', entries: [[selected.sourceKey, saved]] }))
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `tail-anchor-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `restored tail ${sequence}`,
    })
    const localAnchorSlice = unifiedFixture(selected, [msg(8)])
    localAnchorSlice.cache = { origin: 'local', persistence: 'committed', stale: false }
    localAnchorSlice.unified.complete = false
    localAnchorSlice.unified.windowTokens = []
    localAnchorSlice.unified.newerHasMore = false
    localAnchorSlice.unified.newerCursor = undefined
    const initialAround = unifiedFixture(selected, [msg(8)])
    initialAround.unified.newerHasMore = false
    initialAround.unified.newerCursor = 'after-8'
    let localCacheHits = 0
    if (entryCache === 'local-cache-hit') {
      mocks.localTimeline.mockImplementation(async () => {
        localCacheHits++
        return localAnchorSlice
      })
    }
    let refreshWithNewerCursor = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.mode === 'around') return initialAround
        if (params?.cursor?.unified?.mode === 'refresh') {
          if (params.cursor.unified.newerCursor) refreshWithNewerCursor++
          return unifiedFixture(selected, [msg(8), msg(9)])
        }
        return initialAround
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 300, scrollHeight: 900, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:tail-anchor-8', arkmeMessageItemUid: 'tail-anchor-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    if (entryCache === 'local-cache-hit') expect(localCacheHits).toBeGreaterThan(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'tail-anchor-8' })).toHaveLength(1)
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 9, unreadCount: 1 }]) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)) })
    expect(refreshWithNewerCursor).toBeGreaterThan(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'tail-anchor-9' })).toHaveLength(1)
  })

  it.each(['has-more', 'incomplete', 'stale', 'lagging-frontier', 'cursorless-lagging'] as const)('keeps around mode, reading position, and read-ack guard when cursorless local-around recovery is not at the latest tail (%s)', async state => {
    const selected = { ...target, latestSequence: 8, readSequence: 5, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const saved = { scrollTop: 300, stickToBottom: false, anchorId: 'message:hist-anchor-8', anchorOffset: 0,
      messageAnchor: { itemUid: 'hist-anchor-8', recordOwnerUserId: 7 } }
    window.localStorage.setItem('arkme:reading:v1:main', JSON.stringify({ account: 'test:42', entries: [[selected.sourceKey, saved]] }))
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `hist-anchor-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `historical anchor ${sequence}`,
    })
    const localAnchorSlice = unifiedFixture(selected, [msg(8)])
    localAnchorSlice.cache = { origin: 'local', persistence: 'committed', stale: true }
    localAnchorSlice.unified.complete = false
    localAnchorSlice.unified.windowTokens = []
    localAnchorSlice.unified.newerHasMore = false
    localAnchorSlice.unified.newerCursor = undefined
    localAnchorSlice.unified.sources = localAnchorSlice.unified.sources.map(source => ({ ...source, status: 'gap' }))
    let localCacheHits = 0
    mocks.localTimeline.mockImplementation(async (params?: { cursor?: { unified?: { mode?: string } } }) => {
      if (params?.cursor?.unified?.mode === 'initial') {
        localCacheHits++
        return localAnchorSlice
      }
      throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
    })
    const recoveredAround = unifiedFixture(selected, [msg(8)])
    recoveredAround.unified.windowTokens = ['tok-around-8']
    recoveredAround.unified.newerCursor = state === 'cursorless-lagging' ? undefined : 'after-8'
    recoveredAround.unified.newerHasMore = state === 'has-more'
    recoveredAround.unified.complete = state !== 'incomplete'
    recoveredAround.cache = { origin: 'network', persistence: 'committed', stale: state === 'stale' }
    if (state === 'incomplete') {
      recoveredAround.unified.sources = recoveredAround.unified.sources.map(source =>
        source.source === 'interwoven' ? { ...source, status: 'gap' } : source)
    }
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let failRemote = true
    let refreshReads = 0
    const aroundDeferred = deferred<ReturnType<typeof unifiedFixture>>()
    const requestedNewerCursors: string[] = []
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) return localAnchorSlice
        if (failRemote) throw new ArkmeClientError({ code: 'arkme-read-exhausted', message: 'offline', retryable: true, recovery: { owner: 'host' } } as any)
        if (params?.cursor?.unified?.mode === 'around') return state === 'lagging-frontier' ? aroundDeferred.promise : recoveredAround
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshReads++
          return recoveredAround
        }
        if (params?.cursor?.unified?.mode === 'newer') {
          requestedNewerCursors.push(String(params.cursor.unified.cursor))
          const tail = unifiedFixture(selected, [msg(20), msg(21)])
          tail.unified.windowTokens = ['tok-tail-21']
          tail.unified.newerHasMore = false
          tail.unified.complete = true
          tail.cache = { origin: 'network', persistence: 'committed', stale: false }
          return tail
        }
        if (params?.cursor === undefined) {
          const tail = unifiedFixture(selected, [msg(20), msg(21)])
          tail.unified.windowTokens = ['tok-tail-21']
          tail.unified.newerHasMore = false
          tail.unified.complete = true
          tail.cache = { origin: 'network', persistence: 'committed', stale: false }
          return tail
        }
        return recoveredAround
      }
      return base(operation, params, signal)
    })
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true, defaultView: new EventTarget() })
    const body = { scrollTop: 300, scrollHeight: 900, clientHeight: 600,
      ownerDocument: doc,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(({ top }: { top: number }) => { body.scrollTop = top }),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:hist-anchor-8', arkmeMessageItemUid: 'hist-anchor-8', arkmeReadSequence: '8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(localCacheHits).toBeGreaterThan(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'hist-anchor-8' })).toHaveLength(1)
    failRemote = false
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: state === 'lagging-frontier' ? 9 : 20, readSequence: 5, unreadCount: 15 }]) })
    expect(newerObservers.length).toBeGreaterThan(0)
    // Cursorless local-around recovery loads the online around slice, which is still not an authoritative latest tail.
    if (state === 'lagging-frontier') {
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      // Directory advances further while the around recovery request is in flight.
      await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 20, readSequence: 5, unreadCount: 15 }]) })
      await act(async () => { aroundDeferred.resolve(recoveredAround); await aroundDeferred.promise })
    } else {
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    }
    expect(body.scrollTop).toBe(300)
    // Reading position & around mode are preserved: visible rows must not advance readSequence across unseen history.
    await act(async () => {
      doc.dispatchEvent(new Event('visibilitychange'))
      renderer!.root.findByProps({ className: 'arkme-conversation-body' }).props.onScroll()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'source.mark-read')).toHaveLength(0)
    // Directory advances again; because mode stayed 'around', it must not trigger latest-mode auto-refresh.
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 21, readSequence: 5, unreadCount: 16 }]) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)) })
    expect(refreshReads).toBe(0)
    // Subsequent recovery reaches latest via newerCursor when present or explicit return-to-latest otherwise.
    if (state === 'cursorless-lagging') {
      const returnButton = renderer!.root.find(node => node.type === 'button'
        && typeof node.props['aria-label'] === 'string' && node.props['aria-label'].includes('· 16'))
      await act(async () => { returnButton.props.onClick() })
    } else {
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(requestedNewerCursors).toEqual(['after-8'])
    }
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'hist-anchor-21' })).toHaveLength(1)
  })

  it('keeps a concurrently loaded older page when cursorless newer-refresh finishes afterwards', async () => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `fence-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `fence body ${sequence}`,
    })
    const localOnly = unifiedFixture(selected, [msg(8)])
    localOnly.cache = { origin: 'local', persistence: 'committed', stale: true }
    localOnly.unified.complete = false
    localOnly.unified.windowTokens = []
    localOnly.unified.olderHasMore = true
    localOnly.unified.olderCursor = 'before-8'
    localOnly.unified.newerHasMore = false
    localOnly.unified.newerCursor = undefined
    localOnly.unified.sources = localOnly.unified.sources.map(source => ({ ...source, status: 'gap' }))
    const olderLocal = unifiedFixture(selected, [msg(7)])
    olderLocal.cache = { origin: 'local', persistence: 'committed', stale: true }
    olderLocal.unified.complete = false
    olderLocal.unified.windowTokens = []
    olderLocal.unified.olderHasMore = false
    const olderDeferred = deferred<ReturnType<typeof unifiedFixture>>()
    const newerRefreshDeferred = deferred<ReturnType<typeof unifiedFixture>>()
    mocks.localTimeline.mockImplementation(async (params?: { cursor?: { unified?: { mode?: string } } }) => {
      if (params?.cursor?.unified?.mode === 'older') return olderDeferred.promise
      return localOnly
    })
    let failInitialRemote = true
    let remoteReads = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (failInitialRemote) throw new ArkmeClientError({ code: 'arkme-read-exhausted', message: 'offline', retryable: true, recovery: { owner: 'host' } } as any)
        remoteReads++
        if (remoteReads === 1) return newerRefreshDeferred.promise
        return unifiedFixture(selected, [msg(7), msg(8), msg(9)])
      }
      return base(operation, params, signal)
    })
    const olderObservers: IntersectionObserverCallback[] = []
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
        else olderObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:fence-8', arkmeMessageItemUid: 'fence-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    failInitialRemote = false
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 9, unreadCount: 1 }]) })
    // Start newer-refresh and older concurrently; older commits first.
    await act(async () => {
      newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      olderObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
    await act(async () => { olderDeferred.resolve(olderLocal); await olderDeferred.promise })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'fence-7' })).toHaveLength(1)
    // Stale newer-refresh resolves without fence-7; commit fence discards it instead of wiping fence-7, then schedules catchup refresh.
    await act(async () => { newerRefreshDeferred.resolve(unifiedFixture(selected, [msg(8), msg(9)])); await newerRefreshDeferred.promise })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'fence-7' })).toHaveLength(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'fence-7' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'fence-9' })).toHaveLength(1)
  })

  it.each(['manual', 'scheduled'] as const)('surfaces failure and recovers when cursorless local-tail recovery fails transiently at the same sequence (%s)', async recoveryMode => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `local-fail-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `local fail body ${sequence}`,
    })
    const localOnly = unifiedFixture(selected, [msg(8)])
    localOnly.cache = { origin: 'local', persistence: 'committed', stale: true }
    localOnly.unified.complete = false
    localOnly.unified.windowTokens = []
    localOnly.unified.newerCursor = undefined
    localOnly.unified.sources = localOnly.unified.sources.map(source => ({ ...source, status: 'gap' }))
    mocks.localTimeline.mockResolvedValue(localOnly)
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let failRemote = true
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) return localOnly
        if (failRemote) throw new ArkmeClientError({ code: 'arkme-read-exhausted', message: 'offline', retryable: true, recovery: { owner: 'host' } } as any)
        return unifiedFixture(selected, [msg(8), msg(9), msg(10)])
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:local-fail-8', arkmeMessageItemUid: 'local-fail-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 10, unreadCount: 2 }]) })
    expect(newerObservers.length).toBeGreaterThan(0)
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    const failureNotice = () => renderer!.root.findAllByProps({ 'data-arkme-newer-load-error': true })
    expect(failureNotice()).toHaveLength(1)
    // Service recovers while directory latestSequence stays unchanged at 10.
    failRemote = false
    if (recoveryMode === 'manual') {
      await act(async () => { failureNotice()[0]!.findByType('button').props.onClick() })
    } else {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)) })
    }
    expect(failureNotice()).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'local-fail-10' })).toHaveLength(1)
  })

  it('loads the first unread message downward from a system-notice-only around window when only directory advances', async () => {
    const selected = { ...group, latestSequence: 0, readSequence: 0, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const aroundSystemOnly = unifiedFixture(selected, [])
    aroundSystemOnly.unified.events.push({
      kind: 'notice', eventId: 'sys-only-1', source: 'group_metadata',
      occurredAtMillis: 50, orderTie: 'system-1', contentStatus: 'available', text: '群聊已创建', systemRef: 'opaque-sys-only',
    })
    aroundSystemOnly.unified.newerCursor = 'after-sys-only'
    aroundSystemOnly.unified.newerHasMore = false
    const firstMsg: ArkmeTimelineItem = {
      itemUid: 'first-after-sys-1', sequence: 1, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: 100, title: '', textContent: 'first group message',
    }
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    const requestedNewerCursors: string[] = []
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        if (params?.cursor?.unified?.mode === 'around' && params.cursor.unified.systemRef === 'opaque-sys-only') return aroundSystemOnly
        if (params?.cursor?.unified?.mode === 'newer') {
          requestedNewerCursors.push(String(params.cursor.unified.cursor))
          return unifiedFixture(selected, [firstMsg])
        }
        return unifiedFixture(selected, [])
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: Object.assign(new EventTarget(), {
        requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, performance: { now: () => 0 } }) }),
      style: { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty: () => {}, removeProperty: () => {} },
      addEventListener: () => {}, removeEventListener: () => {},
      getBoundingClientRect: () => ({ top: 0, bottom: 600, height: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'sys-only-1' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    await act(async () => { arkmeUi.showConversationTarget(selected, 'sys-only-1', 50, undefined, undefined, false, false, undefined, 'opaque-sys-only') })
    expect(renderedText(renderer!.toJSON())).toContain('群聊已创建')
    const observersBefore = newerObservers.length
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 1, unreadCount: 1 }]) })
    expect(newerObservers.length).toBeGreaterThan(observersBefore)
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(requestedNewerCursors).toEqual(['after-sys-only'])
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'first-after-sys-1' })).toHaveLength(1)
  })

  it.each(['refresh-in-flight', 'newer-in-flight'] as const)('coordinates directory refresh and newer paging without overwriting non-contiguous newer messages (%s)', async order => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `coord-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `coord body ${sequence}`,
    })
    const initial = unifiedFixture(selected, [msg(8)])
    initial.unified.windowTokens = ['tok-1']
    initial.unified.newerCursor = 'after-8'
    initial.unified.newerHasMore = false
    const newerPage = unifiedFixture(selected, [msg(10)])
    newerPage.unified.windowTokens = ['tok-newer']
    newerPage.unified.newerCursor = 'after-10'
    newerPage.unified.newerHasMore = false
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    const refreshDeferred = deferred<ReturnType<typeof unifiedFixture>>()
    const newerDeferred = deferred<ReturnType<typeof unifiedFixture>>()
    let refreshReads = 0
    let newerReads = 0
    const refreshTokensSeen: string[][] = []
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshReads++
          refreshTokensSeen.push([...(params.cursor.unified.windowTokens ?? [])])
          if (order === 'refresh-in-flight' && refreshReads === 1) return refreshDeferred.promise
          return unifiedFixture(selected, params.cursor.unified.windowTokens?.includes('tok-newer') ? [msg(8), msg(10)] : [msg(8)])
        }
        if (params?.cursor?.unified?.mode === 'newer') {
          newerReads++
          return order === 'newer-in-flight' ? newerDeferred.promise : newerPage
        }
        return initial
      }
      return base(operation, params, signal)
    })
    // Reading scrolled up (stickToBottom: false) so refresh uses windowTokens instead of full initial reload.
    const body = { scrollTop: 100, scrollHeight: 900, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:coord-8', arkmeMessageItemUid: 'coord-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    // Directory jumps from 8 to 10 (seq 9 deleted/invisible).
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 10, unreadCount: 1 }]) })
    if (order === 'refresh-in-flight') {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
      expect(refreshReads).toBe(1)
      const observersBefore = newerObservers.length
      // Entering bottom sentinel during in-flight refresh defers newer instead of overlapping.
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(newerReads).toBe(0)
      // Stale refresh settles with only seq 8; observer re-subscribes and loads non-contiguous seq 10.
      const staleRefresh = unifiedFixture(selected, [msg(8)])
      staleRefresh.unified.windowTokens = ['tok-1']
      staleRefresh.unified.newerCursor = 'after-8'
      staleRefresh.unified.newerHasMore = false
      await act(async () => { refreshDeferred.resolve(staleRefresh); await refreshDeferred.promise })
      expect(newerObservers.length).toBeGreaterThan(observersBefore)
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(newerReads).toBe(1)
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'coord-10' })).toHaveLength(1)
    } else {
      // Newer starts first; scheduled directory refresh waits until newer finishes so it never overwrites seq 10.
      await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
      expect(newerReads).toBe(1)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
      expect(refreshReads).toBe(0)
      await act(async () => { newerDeferred.resolve(newerPage); await newerDeferred.promise })
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'coord-10' })).toHaveLength(1)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
      for (const tokens of refreshTokensSeen) expect(tokens).toContain('tok-newer')
      expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'coord-10' })).toHaveLength(1)
    }
  })

  it.each([true, false])('schedules one bounded refresh when a newer read reports no more pages while still behind knownLatestSequence (delivered: %s)', async delivered => {
    const selected = { ...target, latestSequence: 8, readSequence: 8, unreadCount: 0 }
    activeSource = selected; arkmeChatDirectory.publish([selected]); arkmeUi.selectSource(selected)
    const base = mocks.callArkme.getMockImplementation()!
    const msg = (sequence: number): ArkmeTimelineItem => ({
      itemUid: `lag-${sequence}`, sequence, recordOwnerUserId: 7,
      senderName: 'peer', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `lagged body ${sequence}`,
    })
    const initial = unifiedFixture(selected, [msg(8)])
    initial.unified.newerCursor = 'after-8'
    const newerObservers: IntersectionObserverCallback[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        if (options?.rootMargin === '0px 0px 1200px') newerObservers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    let refreshReads = 0
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation === 'source.timeline') {
        if (params?.cursor?.unified?.cacheOnly) throw new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'miss', retryable: false })
        if (params?.cursor?.unified?.mode === 'newer') {
          const empty = unifiedFixture(selected, [])
          empty.unified.newerCursor = 'after-now'
          empty.unified.newerHasMore = false
          return empty
        }
        if (params?.cursor?.unified?.mode === 'refresh') {
          refreshReads++
          return unifiedFixture(selected, delivered ? [msg(8), msg(10)] : [msg(8)])
        }
        return unifiedFixture(selected, [msg(7)])
      }
      if (operation === 'source.timeline-around') return {
        ...initial, anchorItemUid: 'lag-8', anchorIndex: 0, anchorSequence: 8,
        olderHasMore: false, newerHasMore: false, newerCursor: { unified: { mode: 'newer', cursor: 'after-8' } },
      }
      return base(operation, params, signal)
    })
    const body = { scrollTop: 0, scrollHeight: 600, clientHeight: 600,
      ownerDocument: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false, defaultView: new EventTarget() }),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollTo: vi.fn(),
      querySelectorAll: () => [{ dataset: { arkmeConversationRow: 'message:lag-8', arkmeMessageItemUid: 'lag-8' },
        getBoundingClientRect: () => ({ top: 0, bottom: 100, height: 100 }) }] }
    await act(async () => { renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
      createNodeMock: element => element.props.className === 'arkme-conversation-body' ? body
        : element.props.style?.width === '100%' && element.props.style?.height === 1 ? {} : null,
    }) })
    await act(async () => { arkmeUi.showConversationTarget(selected, 'lag-8', 8, 7) })
    await act(async () => { arkmeChatDirectory.publish([{ ...selected, latestSequence: 10, unreadCount: 1 }]) })
    await act(async () => { newerObservers.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(refreshReads).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'lag-10' })).toHaveLength(delivered ? 1 : 0)
    // A second observer fire for the same sequence does not trigger an unbounded refresh loop.
    await act(async () => { newerObservers.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(refreshReads).toBe(1)
  })

  it('auto-withdraws the optimistic bubble and restores draft when writeOutcome is not_written', async () => {
    timeline = [{
      itemUid: 'not-written-parent', messageActionRef: 'opaque-not-written-parent',
      senderName: 'RinKu', isMe: false, sendAtMillis: 1, title: '', textContent: '原消息', status: 1,
    }]
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.message-extension.extend') {
        throw new ArkmeClientError({
          code: 'arkme-timeout',
          message: 'Arkme 服务请求超时',
          retryable: true,
          writeOutcome: 'not_written',
        })
      }
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
      })
      await Promise.resolve()
    })
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extendAction.props.onClick(); await Promise.resolve() })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    act(() => arkmeComposerDraftStore.setText(draftKey, '明确未落库的引用回复'))
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('明确未落库的引用回复')
    expect(renderer!.root.findAllByProps({ 'data-arkme-composer-extension-target': 'true' })).toHaveLength(1)
  })

  it('keeps single ownership for uncertain timeouts, reconciles via check button, and guards newer draft before restoring', async () => {
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let serverConfirmed = false
    let refreshCalls = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.send-text') {
        throw new ArkmeClientError({
          code: 'arkme-timeout',
          message: 'Arkme 服务请求超时',
          retryable: false,
          writeOutcomeUnknown: true,
          writeOutcome: 'unknown',
        })
      }
      if (operation === 'source.timeline') {
        if ((params as { cursor?: { unified?: { mode?: string } } } | undefined)?.cursor?.unified?.mode === 'refresh') refreshCalls += 1
        return unifiedFixture(target, serverConfirmed ? [{
          itemUid: 'record-new',
          sequence: 12,
          senderName: '狗才',
          isMe: true,
          sendAtMillis: 48,
          title: '',
          textContent: '超时待确认消息',
          status: 1,
          timelineOrderTie: 'relation-new',
        }] : [])
      }
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('超时待确认消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // Even with retryable:false, writeOutcomeUnknown:true must stay uncertain and leave composer empty.
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)

    // User starts typing newer draft: declining confirm preserves both newer draft and uncertain bubble.
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('正在写的新消息') })
    const confirm = vi.mocked(window.confirm)
    confirm.mockReturnValueOnce(false)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('正在写的新消息')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)

    // Clicking [核对结果] refreshes the timeline and settles the bubble once confirmed on server.
    serverConfirmed = true
    await act(async () => {
      await renderer!.root.findByProps({ 'data-arkme-uncertain-reconcile': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(refreshCalls).toBeGreaterThanOrEqual(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('正在写的新消息')
  })

  it('replaces newer composer draft and capture duration after confirmation when recovering an uncertain bubble', async () => {
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.send-text') {
        attempts += 1
        if (attempts === 1) throw new Error('Arkme 服务请求超时')
        return { sourceRef: target.sourceRef, itemUid: params?.recordUid ?? 'record-new', status: 1, sequence: 15, localState: 'synced' }
      }
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    vi.mocked(Date.now).mockReturnValue(1_000)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('原待确认消息') })
    vi.mocked(Date.now).mockReturnValue(4_000)
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    vi.mocked(Date.now).mockReturnValue(5_000)
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('较新的草稿') })
    const confirm = vi.mocked(window.confirm)
    confirm.mockReturnValueOnce(true)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('原待确认消息')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)

    // Retrying must use the original draft's start time (1_000 -> 9_000 = 8_000), not the replaced newer draft's (5_000 -> 9_000 = 4_000).
    vi.mocked(Date.now).mockReturnValue(9_000)
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const sendCalls = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.send-text')
    expect(sendCalls).toHaveLength(2)
    expect(sendCalls[1]?.[1]?.recordDurationMillis).toBe(8_000)
  })

  it('keeps live-SSE-confirmed sends intact even if a late not_written error arrives and releases pending capacity', async () => {
    const pending = deferred<ArkmeSourceSendResult>()
    const defaultCall = mocks.callArkme.getMockImplementation()!
    let sendCount = 0
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (operation === 'source.send-text') {
        sendCount += 1
        if (sendCount === 1) return await pending.promise
        throw new ArkmeClientError({ code: 'arkme-timeout', message: '超时', retryable: true, writeOutcome: 'not_written' })
      }
      return defaultCall(operation, params, signal)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('SSE已确认的消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
    })
    // Live canonical SSE delta arrives before HTTP settles.
    await act(async () => {
      arkmeChatTimelineDelta.publish([{
        source: { ...target, latestSequence: 12 },
        items: [{
          itemUid: 'record-new',
          timelineEventId: 'canonical:record-new',
          timelineOrderTie: 'relation-new',
          sequence: 12,
          senderName: '狗才',
          isMe: true,
          sendAtMillis: 48,
          title: '',
          textContent: 'SSE已确认的消息',
          status: 1,
        }],
      }])
      await Promise.resolve()
    })
    // Late not_written error must NOT erase the live-confirmed message or duplicate the draft back into composer.
    await act(async () => {
      pending.reject(new ArkmeClientError({ code: 'arkme-timeout', message: '超时', retryable: true, writeOutcome: 'not_written' }))
      await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
  })

  it('does not confuse another sender or relation occurrence with the same record UID when recovering an uncertain bubble', async () => {
    timeline = [{
      itemUid: 'record-new',
      timelineEventId: 'canonical:other-occurrence',
      timelineOrderTie: 'relation-other-occurrence',
      sequence: 8,
      senderName: '同事',
      isMe: false,
      sendAtMillis: 10,
      title: '',
      textContent: '同UID权威行',
      status: 1,
    }]
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.send-text') throw new Error('Arkme 服务请求超时')
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('本地待确认消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // The other sender's confirmed row must NOT evict our uncertain snapshot, and [取回编辑] must stay available.
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('本地待确认消息')
    // The authoritative row from the other sender must remain untouched!
    expect(renderedText(renderer!.toJSON())).toContain('同UID权威行')
  })

  it('releases pending submission capacity across 65 consecutive settleNotWritten failures without hitting the 64 limit', () => {
    const owner = new ArkmeConfirmedSendRetentionOwner()
    for (let i = 0; i < 65; i += 1) {
      const uid = `not-written-${i}`
      const rel = `rel-${i}`
      owner.begin('chat:harness', {
        itemUid: uid, senderName: '我', isMe: true, sendAtMillis: i + 1, title: '', textContent: '重试', status: 0,
      }, rel)
      expect(owner.settleNotWritten('chat:harness', uid, rel)).toEqual({ confirmed: false })
    }
    expect(() => owner.assertCanBegin()).not.toThrow()
  })

  it('treats browser loopback queue overflow as definitelyNotWritten and restores draft without leaving an uncertain bubble', async () => {
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.send-text') {
        throw new ArkmeRequestQueueOverflowError('write', 'other')
      }
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('本地队列满未发出') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('本地队列满未发出')
  })

  it('clears conversation memory cache when recovering an uncertain bubble after reconcile miss so switching back never resurrects it', async () => {
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.send-text') throw new Error('Arkme 服务请求超时')
      if (operation === 'source.timeline') {
        const src = params?.sourceRef === other.sourceRef ? other : target
        return unifiedFixture(src, [])
      }
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve()
    })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('核对未命中后取回') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // Trigger [核对结果] refresh which writes the unconfirmed uncertain item into conversationCacheRef.
    await act(async () => {
      await renderer!.root.findByProps({ 'data-arkme-uncertain-reconcile': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve(); await Promise.resolve()
    })
    // Recover draft: bubble disappears and draft returns to composer.
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('核对未命中后取回')
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)

    // Switch to another conversation and switch back: memory cache must NOT resurrect the discarded uncertain bubble.
    await act(async () => { arkmeUi.selectSource(other); await Promise.resolve() })
    await act(async () => { arkmeUi.selectSource(target); await Promise.resolve() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-message-item-uid': 'record-new' })).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('核对未命中后取回')
  })

  it('restores original team identity atomically across rotating teamRef values in normal group and refuses if revoked', async () => {
    vi.stubGlobal('document', { visibilityState: 'visible', body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    let seq = 1
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`),
    })
    let refEpoch = 0
    const makeTeamA = () => {
      refEpoch += 1
      const teamRef = `team-ref-a-iv-${refEpoch}`
      return {
        key: 'team-key-a',
        teamRef,
        jotmoId: 'team_a',
        name: '接待',
        representation: { teamRef, membershipKind: 'member' as const, membershipRevision: 1, groupJoinAt: 9 },
      }
    }
    let teamActive = true
    let sendCalls = 0
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'team.app.group.context') {
        return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 9, teams: teamActive ? [makeTeamA()] : [] }
      }
      if (operation === 'source.send-text') {
        sendCalls += 1
        if (sendCalls === 1) throw new Error('Arkme 服务请求超时')
        return { sourceRef: group.sourceRef, itemUid: params?.recordUid ?? 'record-new', status: 1, sequence: 31, localState: 'synced' }
      }
      return defaultCall(operation, params)
    })
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })
    const picker = () => renderer!.root.findByType(TeamGroupIdentityPicker)
    const initialTeamA = makeTeamA()
    // Select Team A and send -> uncertain.
    await act(async () => { picker().props.onSelect({ team: initialTeamA, selection: initialTeamA.representation }); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('团队A消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // Trigger window focus refresh so team.app.group.context mints a brand-new random-IV teamRef.
    const focusHandlers = () => vi.mocked(window.addEventListener).mock.calls
      .filter(([eventName]) => eventName === 'focus')
      .map(([, handler]) => handler as () => void)
    await act(async () => {
      for (const handler of focusHandlers()) handler()
      await Promise.resolve(); await Promise.resolve()
    })
    // Switch to personal identity and type a separate personal draft.
    await act(async () => { picker().props.onSelect(undefined); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('个人草稿不动') })

    // Click [取回编辑] on Team A's uncertain bubble -> must accept the rotated teamRef, switch back to Team A with the fresh ref, & show Team A draft visibly.
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(picker().props.value?.team.jotmoId).toBe('team_a')
    expect(picker().props.value?.selection.teamRef).not.toBe(initialTeamA.representation.teamRef)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('团队A消息')
    // Re-send must use the refreshed teamRef AND reuse the original recordUid & relationUid!
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const sends = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.send-text')
    expect(sends).toHaveLength(2)
    expect(sends[1]?.[1]?.representation).toMatchObject({
      teamRef: picker().props.value?.selection.teamRef,
      membershipKind: 'member',
      membershipRevision: 1,
      groupJoinAt: 9,
    })
    expect(sends[1]?.[1]?.recordUid).toBe(sends[0]?.[1]?.recordUid)
    expect(sends[1]?.[1]?.relationUid).toBe(sends[0]?.[1]?.relationUid)

    // Personal draft remains preserved when switching back to personal.
    await act(async () => { picker().props.onSelect(undefined); await Promise.resolve() })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('个人草稿不动')

    // Revoked team identity guard: simulate another uncertain send as Team A, then revoke Team A via focus refresh.
    sendCalls = 0
    const nextTeamA = makeTeamA()
    await act(async () => { picker().props.onSelect({ team: nextTeamA, selection: nextTeamA.representation }); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('失效团队消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    teamActive = false
    await act(async () => {
      for (const handler of focusHandlers()) handler()
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('原团队发言身份已失效')
  })

  it('keeps an isolated failed bubble with confirmation recovery when not_written arrives after the user starts a newer draft with attachments or quotes', async () => {
    const pendingSend = deferred<unknown>()
    const defaultCall = mocks.callArkme.getMockImplementation()!
    timeline = [{
      itemUid: 'parent-for-not-written',
      messageActionRef: 'opaque-parent-action',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 10,
      title: '',
      textContent: '待引用的原消息',
      status: 1,
      templateKind: 1,
    }]
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.message-extension.extend') return await pendingSend.promise
      return defaultCall(operation, params)
    })
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />, {
        createNodeMock: element => element.props.className === 'arkme-conversation-panel'
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 720 }) } : null,
      })
      await Promise.resolve()
    })
    // Select parent extension target and attach a pre-uploaded asset + text for message A.
    const bubble = renderer!.root.findByProps({ 'aria-label': '打开快记详情' })
    act(() => bubble.props.onContextMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 120, clientY: 180 }))
    const menu = renderer!.root.findByProps({ 'aria-label': '消息操作' })
    const extendAction = menu.findAll(node => node.props.role === 'menuitem'
      && node.findAll(child => child.children.includes('延展')).length > 0)[0]!
    await act(async () => { extendAction.props.onClick(); await Promise.resolve() })
    const draftKey = arkmeSourceComposerDraftKey(42, target)!
    act(() => {
      arkmeComposerDraftStore.setText(draftKey, '消息A正文')
      arkmeComposerDraftStore.appendAttachments(draftKey, [{
        asset: { fileAssetUid: 'asset-a-1', fileKind: 1, fileName: 'a.png', mimeType: 'image/png', size: 128 },
      }])
    })
    // Submit A (in-flight).
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve()
    })
    // Before A settles, user starts drafting message B in the now-empty composer.
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('新草稿B正文') })
    // A now rejects with writeOutcome: 'not_written'.
    await act(async () => {
      pendingSend.reject(new ArkmeClientError({
        code: 'arkme-timeout',
        message: 'Arkme 服务请求超时',
        retryable: true,
        writeOutcome: 'not_written',
      }))
      await Promise.resolve(); await Promise.resolve()
    })
    // B must stay untouched (no text loss, no attachment/quote leak from A).
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('新草稿B正文')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).extensionTarget).toBeUndefined()
    // A must remain as a 'failed' bubble with [取回编辑] (no [核对结果] since confirmed not written).
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('发送失败')

    // Declining confirm preserves both B and failed bubble A.
    const confirm = vi.mocked(window.confirm)
    confirm.mockReturnValueOnce(false)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('新草稿B正文')
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)

    // Confirming replaces B with A's full text, quote target, and attachment, and removes A's failed bubble.
    confirm.mockReturnValueOnce(true)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('消息A正文')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(arkmeComposerDraftStore.get(draftKey).extensionTarget?.item.itemUid).toBe('parent-for-not-written')
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
  })

  it('keeps uncertain team snapshot unconsumed while group identity context is loading, failed, or backend_pending', async () => {
    vi.stubGlobal('document', { visibilityState: 'visible', body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    let seq = 200
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`),
    })
    const teamA = {
      key: 'team-key-guard',
      teamRef: 'team-ref-guard-1',
      jotmoId: 'team_guard',
      name: '风控',
      representation: { teamRef: 'team-ref-guard-1', membershipKind: 'member' as const, membershipRevision: 1, groupJoinAt: 9 },
    }
    let contextBehavior: 'ready' | 'pending' | 'error' | 'backend_pending' = 'ready'
    let pendingContext = deferred<unknown>()
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'team.app.group.context') {
        if (contextBehavior === 'pending') return await pendingContext.promise
        if (contextBehavior === 'error') throw new Error('网络暂不可用')
        if (contextBehavior === 'backend_pending') return { state: 'backend_pending', membershipPolicy: 'independent', groupJoinAt: 9, teams: [] }
        return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 9, teams: [teamA] }
      }
      if (operation === 'source.send-text') throw new Error('Arkme 服务请求超时')
      return defaultCall(operation, params)
    })
    activeSource = group
    arkmeChatDirectory.publish([group, other])
    arkmeUi.selectSource(group)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })
    const picker = () => renderer!.root.findByType(TeamGroupIdentityPicker)
    const triggerFocus = async () => {
      const handlers = vi.mocked(window.addEventListener).mock.calls
        .filter(([eventName]) => eventName === 'focus')
        .map(([, handler]) => handler as () => void)
      await act(async () => {
        for (const handler of handlers) handler()
        await Promise.resolve(); await Promise.resolve()
      })
    }
    await act(async () => { picker().props.onSelect({ team: teamA, selection: teamA.representation }); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('待校验身份消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })

    // 1. Refresh in progress -> must NOT consume snapshot.
    contextBehavior = 'pending'
    pendingContext = deferred<unknown>()
    await triggerFocus()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('正在核验发言身份')

    // 2. Refresh failed -> must NOT consume snapshot.
    contextBehavior = 'error'
    await triggerFocus()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('团队发言身份暂不可用')

    // 3. backend_pending -> must NOT consume snapshot.
    contextBehavior = 'backend_pending'
    await triggerFocus()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('团队发言身份暂不可用')

    // 4. Context recovers ready -> now recovery succeeds cleanly.
    contextBehavior = 'ready'
    await triggerFocus()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(0)
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('待校验身份消息')
  })

  it('restores explicit personal mode on recover in a delegated group and separates speakAsPersonal send fingerprints', async () => {
    let seq = 100
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`),
    })
    const delegated = { ...group, accessKind: 'team_delegation' as const }
    const delegatedTeam = {
      key: 'team-del-1',
      teamRef: 'team-ref-del-1',
      jotmoId: 'team_del',
      name: '委托团队',
      representation: {
        teamRef: 'team-ref-del-1',
        membershipKind: 'member' as const,
        membershipRevision: 2,
        groupJoinAt: 0,
        groupMembershipUid: 'gm-1',
        groupMembershipRevision: 1,
      },
    }
    let uidCounter = 1
    let failNext = true
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'team.app.group.context') {
        return {
          state: 'ready',
          membershipPolicy: 'independent',
          groupJoinAt: 0,
          canSpeakPersonal: true,
          defaultIdentity: { team: delegatedTeam, selection: delegatedTeam.representation },
          teams: [delegatedTeam],
        }
      }
      if (operation === 'source.send-text') {
        if (failNext) throw new Error('Arkme 服务请求超时')
        return { sourceRef: delegated.sourceRef, itemUid: params?.recordUid ?? `rec-${uidCounter++}`, status: 1, sequence: 40 + uidCounter, localState: 'synced' }
      }
      return defaultCall(operation, params)
    })
    activeSource = delegated
    arkmeChatDirectory.publish([delegated, other])
    arkmeUi.selectSource(delegated)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })
    const picker = () => renderer!.root.findByType(TeamGroupIdentityPicker)
    // Switch to explicit personal mode, send -> uncertain.
    await act(async () => { picker().props.onSelect(undefined); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('委托群个人发言') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // Switch back to team identity before recovering the personal uncertain bubble.
    await act(async () => { picker().props.onSelect({ team: delegatedTeam, selection: delegatedTeam.representation }); await Promise.resolve() })
    expect(picker().props.value?.team.jotmoId).toBe('team_del')

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    // Identity must be restored back to explicit personal (value === undefined) and re-send passes speakAsPersonal: true with same recordUid.
    expect(picker().props.value).toBeUndefined()
    failNext = false
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const sends = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.send-text')
    expect(sends).toHaveLength(2)
    expect(sends[0]?.[1]?.speakAsPersonal).toBe(true)
    expect(sends[1]?.[1]?.speakAsPersonal).toBe(true)
    expect(sends[1]?.[1]?.representation).toBeUndefined()
    expect(sends[1]?.[1]?.recordUid).toBe(sends[0]?.[1]?.recordUid)

    // Verify beginFileSend separates default delegation (speakAsPersonal=false) vs explicit personal (speakAsPersonal=true) when representation is null.
    const draftKey = arkmeSourceComposerDraftKey(42, delegated)!
    arkmeComposerDraftStore.setText(draftKey, '指纹隔离校验')
    const defaultId = arkmeComposerDraftStore.beginFileSend(draftKey, JSON.stringify(['send', null, false]))
    const personalId = arkmeComposerDraftStore.beginFileSend(draftKey, JSON.stringify(['send', null, true]))
    expect(personalId.recordUid).not.toBe(defaultId.recordUid)
  })

  it('keeps isolated failed bubble when newer draft B is typed during async self-roles.unbind and drops restore on account switch', async () => {
    const selfSource: ArkmeSourceItem = {
      ...sendToSelf,
      sourceRef: 'source-self-unbind-race',
    }
    const role = { roleId: 'role-1', name: '产品经理' }
    let unbindDeferred = deferred<unknown>()
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'self-roles.list') return [role]
      if (operation === 'self-roles.bind') return role
      if (operation === 'self-roles.unbind') return await unbindDeferred.promise
      if (operation === 'source.send-text') {
        throw new ArkmeClientError({
          code: 'arkme-timeout',
          message: 'Arkme 服务请求超时',
          retryable: true,
          writeOutcome: 'not_written',
        })
      }
      if (operation === 'source.timeline') return { source: selfSource, items: [], hasMore: false }
      return defaultCall(operation, params)
    })
    activeSource = selfSource
    arkmeChatDirectory.publish([selfSource, other])
    arkmeUi.selectSource(selfSource)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })
    const rolePicker = () => renderer!.root.findByType(ArkmeSelfRolePicker)
    const draftKey = arkmeSourceComposerDraftKey(42, selfSource)!

    // 1. Send message A with bound role -> not_written -> while self-roles.unbind is in-flight, user types newer draft B.
    await act(async () => { rolePicker().props.onSelect(role); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('带角色消息A') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    // User starts typing newer draft B BEFORE self-roles.unbind finishes.
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('解绑期间输入的新草稿B') })
    await act(async () => {
      unbindDeferred.resolve({ unbound: true })
      await Promise.resolve(); await Promise.resolve()
    })
    // Draft B must remain intact, and A must remain as an isolated failed bubble with [取回编辑] (no [核对结果]).
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('解绑期间输入的新草稿B')
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-reconcile': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('发送失败')

    // 2. Account switch during async self-roles.unbind must drop restore without writing to old account's draft.
    arkmeComposerDraftStore.clear(draftKey)
    unbindDeferred = deferred<unknown>()
    await act(async () => { rolePicker().props.onSelect(role); await Promise.resolve() })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('切号前消息C') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
      await Promise.resolve()
    })
    await act(async () => {
      unbindDeferred.resolve({ unbound: true })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
  })

  it('recovers and retries an uncertain delegated-group send after sourceRef rotates on reopen, and refuses if membership changes', async () => {
    let seq = 300
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`),
    })
    const delegated1: ArkmeSourceItem = {
      ...group,
      sourceRef: 'delegated-source-ref-iv-1',
      sourceKey: 'team_delegation:group-stable-key',
      accessKind: 'team_delegation',
    }
    const delegated2: ArkmeSourceItem = {
      ...group,
      sourceRef: 'delegated-source-ref-iv-2',
      sourceKey: 'team_delegation:group-stable-key',
      accessKind: 'team_delegation',
    }
    const delegated3: ArkmeSourceItem = {
      ...group,
      sourceRef: 'delegated-source-ref-iv-3',
      sourceKey: 'team_delegation:group-stable-key',
      accessKind: 'team_delegation',
    }
    const makeDelegatedTeam = (teamRef: string, rev: number) => ({
      key: 'team-del-stable',
      teamRef,
      jotmoId: 'team_del_stable',
      name: '稳定委托团队',
      representation: {
        teamRef,
        membershipKind: 'member' as const,
        membershipRevision: rev,
        groupJoinAt: 0,
        groupMembershipUid: 'gm-stable-1',
        groupMembershipRevision: 1,
      },
    })
    let failSend = true
    const defaultCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'team.app.group.context') {
        const ref = String(params?.sourceRef ?? '')
        if (ref === delegated3.sourceRef) {
          const changedTeam = makeDelegatedTeam('team-ref-del-3', 99)
          return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 0, canSpeakPersonal: true, teams: [changedTeam] }
        }
        const team = makeDelegatedTeam(ref === delegated2.sourceRef ? 'team-ref-del-2' : 'team-ref-del-1', 2)
        return { state: 'ready', membershipPolicy: 'independent', groupJoinAt: 0, canSpeakPersonal: true, teams: [team] }
      }
      if (operation === 'source.timeline') {
        const src = params?.sourceRef === other.sourceRef ? other
          : params?.sourceRef === delegated2.sourceRef ? delegated2
            : params?.sourceRef === delegated3.sourceRef ? delegated3
              : delegated1
        return unifiedFixture(src, [])
      }
      if (operation === 'source.send-text') {
        if (failSend) throw new Error('Arkme 服务请求超时')
        return { sourceRef: String(params?.sourceRef), itemUid: params?.recordUid ?? 'rec', status: 1, sequence: 77, localState: 'synced' }
      }
      return defaultCall(operation, params)
    })
    activeSource = delegated1
    arkmeChatDirectory.publish([delegated1, other])
    arkmeUi.selectSource(delegated1)
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await Promise.resolve(); await Promise.resolve()
    })
    // Explicitly select team identity before sending uncertain message under delegated1.
    await act(async () => {
      renderer!.root.findByType(TeamGroupIdentityPicker).props.onSelect({
        team: makeDelegatedTeam('team-ref-del-1', 2),
        selection: makeDelegatedTeam('team-ref-del-1', 2).representation,
      })
      await Promise.resolve()
    })
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('委托群轮换sourceRef消息') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)

    // Leave delegated1 and reopen the SAME delegated group with freshly sealed sourceRef (delegated2, same sourceKey).
    await act(async () => { arkmeUi.selectSource(other); await Promise.resolve() })
    activeSource = delegated2
    arkmeChatDirectory.publish([delegated2, other])
    await act(async () => { arkmeUi.selectSource(delegated2); await Promise.resolve(); await Promise.resolve() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)

    // Recover must succeed despite rotated sourceRef and rotated teamRef, and retry must reuse recordUid & relationUid on delegated2!
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findByType(ArkmeRichComposerInput).props.value).toBe('委托群轮换sourceRef消息')
    failSend = false
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    const sends = mocks.callArkme.mock.calls.filter(([op]) => op === 'source.send-text')
    expect(sends).toHaveLength(2)
    expect(sends[1]?.[1]?.sourceRef).toBe(delegated2.sourceRef)
    expect(sends[1]?.[1]?.representation).toMatchObject({ teamRef: 'team-ref-del-2', membershipRevision: 2 })
    expect(sends[1]?.[1]?.recordUid).toBe(sends[0]?.[1]?.recordUid)
    expect(sends[1]?.[1]?.relationUid).toBe(sends[0]?.[1]?.relationUid)

    // Now simulate membership revision change after reopen (delegated3): recovery must be REFUSED.
    failSend = true
    await act(async () => { renderer!.root.findByType(ArkmeRichComposerInput).props.onTextChange('成员版本变化后拒绝取回') })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '发送消息' }).props.onClick()
      await Promise.resolve(); await Promise.resolve()
    })
    await act(async () => { arkmeUi.selectSource(other); await Promise.resolve() })
    activeSource = delegated3
    arkmeChatDirectory.publish([delegated3, other])
    await act(async () => { arkmeUi.selectSource(delegated3); await Promise.resolve(); await Promise.resolve() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-uncertain-recover': 'true' }).props.onClick({ stopPropagation() {} })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-uncertain-recover': 'true' })).toHaveLength(1)
    expect(renderedText(renderer!.toJSON())).toContain('原团队发言身份已失效')
  })

})
