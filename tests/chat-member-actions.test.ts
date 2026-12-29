import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ArkmeConversationMemberItem, ArkmeConversationMemberJoinEvent } from '../src/types.js'
import {
  ARKME_MEMBER_RECORDS_DEFAULT_WIDTH, ARKME_MEMBER_RECORD_OTHER_BUBBLE,
  ArkmeMemberActionMenu, ArkmeMemberProfileCard, ArkmeMemberRecordsPanel,
  arkmeMemberActionMenuRowCount, arkmeMemberConversationAction,
  arkmeMemberProfileNames,
  arkmeMemberRecordTimeline, arkmeMemberRecordTotal, formatArkmeMemberRecordTime,
  clampArkmeMemberRecordsWidth, positionArkmeMemberMenu,
  shouldLoadOlderArkmeMemberRecords,
} from '../src/client/ArkmeChatMemberActions.js'
import { arkmeVisibleMentionRuns } from '../src/client/ArkmeRichText.js'
import {
  ArkmeMemberJoinNotice, arkmeConversationJoinEventsInLoadedWindow, arkmeMemberJoinDisplayName,
  ArkmeMemberLeaveNotice,
  arkmeMemberJoinTimeLabel, arkmeVisibleMemberJoinInvitees, arkmeComposerMentionTrigger,
  arkmeGroupMentionCandidates, arkmeMemberForMention, arkmeMemberForVisibleMention, arkmeMentionCandidateMatches, arkmeMentionCandidatePrimaryText,
  arkmePrivateMentionCandidates,
  arkmeSelectedTimelineItems, arkmeTimelineOccurrenceKey,
} from '../src/client/ArkmeSidebar.js'

const member: ArkmeConversationMemberItem = {
  memberRef: 'member-ref', mentionRef: 'mention-ref', mentionDisplayName: '小林', displayName: '小林',
  role: 'member', status: 'active',
  isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 7, mentionCount: 2,
}

it('renders a departed member as a clickable name without needing a current roster entry', () => {
  const markup=renderToStaticMarkup(createElement(ArkmeMemberLeaveNotice,{
    rowId:'member-event:leave-1',event:{eventId:'leave-1',type:'left',occurredAtMillis:1700000000000,displayName:'李四'},onOpen:()=>{},
  }))
  expect(markup).toContain('data-arkme-conversation-row="member-event:leave-1"')
  expect(markup).toContain('aria-label="查看 李四"')
  expect(markup).toContain('退出了群聊')
  expect(markup).toMatch(/<button[^>]*>李四<\/button>/)
})

describe('chat member action menu placement', () => {
  const host = { left: 100, top: 50, width: 800, height: 600 }

  it('anchors below the avatar instead of following the pointer coordinate', () => {
    expect(positionArkmeMemberMenu(
      { left: 140, right: 178, top: 120, bottom: 158 },
      host,
      3,
    )).toEqual({ left: 40, top: 112, placement: 'below' })
  })

  it('keeps message interaction selection bound to the exact relation occurrence', () => {
    const base = {
      itemUid: 'shared-record', senderName: '小林', isMe: false, sendAtMillis: 1,
      title: '', textContent: '消息', status: 1, messageActionRef: 'action-ref',
    }
    const first = { ...base, timelineItemKey: 'timeline-key-1' }
    const second = { ...base, timelineItemKey: 'timeline-key-2' }
    expect(arkmeTimelineOccurrenceKey(first)).toBe('timeline-key-1')
    expect(arkmeSelectedTimelineItems([first, second], new Set(['timeline-key-2'])))
      .toEqual([second])
  })

  it('keeps every selected message even without an action capability and beyond batch limits', () => {
    const messages = Array.from({ length: 125 }, (_, index) => ({
      itemUid: `message-${index}`, timelineItemKey: `occurrence-${index}`,
      senderName: index % 2 ? '他人' : '本人', isMe: index % 2 === 0,
      sendAtMillis: index, title: '', textContent: '消息', status: 1,
    }))
    expect(arkmeSelectedTimelineItems(messages, new Set(messages.map(arkmeTimelineOccurrenceKey)))).toEqual(messages)
  })

  it('detects a composer @ trigger only at the active caret token', () => {
    expect(arkmeComposerMentionTrigger('@', 1)).toEqual({ startIndex: 0, endIndex: 1, query: '' })
    expect(arkmeComposerMentionTrigger('@小', 2)).toEqual({ startIndex: 0, endIndex: 2, query: '小' })
    expect(arkmeComposerMentionTrigger('请 @小', 4)).toEqual({ startIndex: 2, endIndex: 4, query: '小' })
    expect(arkmeComposerMentionTrigger('你好@', 3)).toEqual({ startIndex: 2, endIndex: 3, query: '' })
    expect(arkmeComposerMentionTrigger('你好@阿', 4)).toEqual({ startIndex: 2, endIndex: 4, query: '阿' })
    expect(arkmeComposerMentionTrigger('email@example.com 已输入完成', 25)).toBeUndefined()
    expect(arkmeComposerMentionTrigger('@小 林', 3)).toBeUndefined()
    expect(arkmeComposerMentionTrigger('@小林', 0, 2)).toBeUndefined()
  })

  it('matches mention candidates by viewer label, public mention, member, or secondary name', () => {
    const candidate = {
      ...member,
      displayName: '我的私有备注', mentionDisplayName: 'Tison', mentionSecondaryName: '我的私有备注',
      memberName: 'Lin', secondaryName: '设计师',
    }
    expect(arkmeMentionCandidateMatches(candidate, '')).toBe(true)
    expect(arkmeMentionCandidateMatches(candidate, 'tison')).toBe(true)
    expect(arkmeMentionCandidateMatches(candidate, 'lin')).toBe(true)
    expect(arkmeMentionCandidateMatches(candidate, '设计')).toBe(true)
    expect(arkmeMentionCandidateMatches(candidate, '私有备注')).toBe(true)
    expect(arkmeMentionCandidateMatches(candidate, '周')).toBe(false)
  })

  it('renders a public mention name first and the private viewer label in parentheses', () => {
    expect(arkmeMentionCandidatePrimaryText({
      kind: 'member', displayName: '我的私有备注', mentionDisplayName: '菜市场', mentionSecondaryName: '我的私有备注',
    })).toBe('菜市场（我的私有备注）')
    expect(arkmeMentionCandidatePrimaryText({
      kind: 'member', displayName: '菜市场', mentionDisplayName: '菜市场', mentionSecondaryName: '菜市场',
    }))
      .toBe('菜市场')
    expect(arkmeMentionCandidatePrimaryText({
      kind: 'member', displayName: '私聊旧快照', mentionDisplayName: '菜市场',
    })).toBe('菜市场')
    expect(arkmeMentionCandidatePrimaryText({ kind: 'bot', displayName: 'Purge', secondaryName: 'Bot' }))
      .toBe('Purge')
  })

  it('keeps every matching group member after all and installed bot candidates without retired Asen', () => {
    const members = [
      ...Array.from({ length: 12 }, (_, index) => ({
        ...member,
        memberRef: `member-${index}`,
        displayName: `成员${index}`,
      })),
      { ...member, memberRef: 'self', displayName: '我', isSelf: true },
    ]
    const candidates = arkmeGroupMentionCandidates('', [
      { botRef: 'bot-1', name: 'Bot 1', description: '', installed: true, avatarRef: 'arkme-bot-image-v1.avatar-1' },
      { botRef: 'bot-2', name: 'Bot 2', description: '', installed: true },
      { botRef: 'asen', name: '阿森', description: '', installed: true },
      { botRef: 'bot-3', name: 'Bot 3', description: '', installed: false },
    ], members)

    expect(candidates).toHaveLength(15)
    expect(candidates.map(candidate => candidate.displayName)).toEqual([
      '所有人', 'Bot 1', 'Bot 2', ...Array.from({ length: 12 }, (_, index) => `成员${index}`),
    ])
    expect(candidates[0]).toEqual({ kind: 'all', displayName: '所有人' })
    expect(candidates[1]).toMatchObject({ kind: 'bot', avatarRef: 'arkme-bot-image-v1.avatar-1' })
    expect(candidates.some(candidate => candidate.kind === 'bot' && candidate.botRef === 'asen')).toBe(false)
  })

  it('never exposes retired Asen mention candidate in private chats', () => {
    expect(arkmePrivateMentionCandidates('asen', [])).toEqual([])
    expect(arkmePrivateMentionCandidates('', [
      { botRef: 'asen', name: '阿森', description: '', provider: 'openclaw', status: 'online' } as never,
    ])).toEqual([])
  })

  it('flips above near the lower edge and clamps horizontally', () => {
    expect(positionArkmeMemberMenu(
      { left: 890, right: 928, top: 600, bottom: 638 },
      host,
      3,
    )).toEqual({ left: 604, top: 414, placement: 'above' })
  })

  it('keeps a stable edge inset after the host shrinks', () => {
    expect(positionArkmeMemberMenu(
      { left: 10, right: 48, top: 5, bottom: 43 },
      { left: 0, top: 0, width: 220, height: 160 },
      3,
    )).toEqual({ left: 10, top: 20, placement: 'below' })
  })

  it('renders native menu semantics for another group member and the reusable profile action', () => {
    const menu = renderToStaticMarkup(createElement(ArkmeMemberActionMenu, {
      member,
      sourceKind: 'group_chat',
      position: { left: 10, top: 20, placement: 'below' },
      onMention: () => undefined,
      onRecords: () => undefined,
      onClose: () => undefined,
    }))
    expect(menu).toContain('@小林')
    expect(menu).toContain('@TA的快记')
    expect(menu).toContain('看TA的快记')
    expect(menu).toContain('>2<')
    expect(menu).toContain('>7<')
    expect(menu).toContain('role="menu"')
    expect(menu).not.toContain('box-shadow:')

    const ownerMenu = renderToStaticMarkup(createElement(ArkmeMemberActionMenu, {
      member,
      sourceKind: 'group_chat',
      position: { left: 10, top: 20, placement: 'below' },
      onMention: () => undefined,
      onRecords: () => undefined,
      canRemove: true,
      onRemove: () => undefined,
      onClose: () => undefined,
    }))
    expect(ownerMenu).toContain('移出群聊')
    expect(arkmeMemberActionMenuRowCount(member, 'group_chat', true)).toBe(4)

    const card = renderToStaticMarkup(createElement(ArkmeMemberProfileCard, {
      member,
      busy: false,
      onClose: () => undefined,
      onSend: () => undefined,
    }))
    expect(card).toContain('小林')
    expect(card).toContain('发消息')
    expect(card).toContain('进入 TA 的世界')
    expect(card).toContain('data-arkme-person-profile="unified"')
    expect(card).toContain('data-arkme-profile-send-state="idle"')
  })

  it('shows only the matching owner-record action with its count in private chats', () => {
    const otherMenu = renderToStaticMarkup(createElement(ArkmeMemberActionMenu, {
      member,
      sourceKind: 'private_chat',
      position: { left: 10, top: 20, placement: 'below' },
      onMention: () => undefined,
      onRecords: () => undefined,
      onClose: () => undefined,
    }))
    expect(otherMenu).toContain('看TA的快记')
    expect(otherMenu).toContain('>7<')
    expect(otherMenu).not.toContain('@TA的快记')
    expect(arkmeMemberActionMenuRowCount(member, 'private_chat')).toBe(1)

    const self = { ...member, isSelf: true, displayName: '颜格蕾', recordCount: 70, mentionCount: 9 }
    const selfMenu = renderToStaticMarkup(createElement(ArkmeMemberActionMenu, {
      member: self,
      sourceKind: 'private_chat',
      position: { left: 10, top: 20, placement: 'below' },
      onMention: () => undefined,
      onRecords: () => undefined,
      onClose: () => undefined,
    }))
    expect(selfMenu).toContain('看我的快记')
    expect(selfMenu).toContain('>70<')
    expect(selfMenu).not.toContain('@我的快记')
    expect(arkmeMemberActionMenuRowCount(self, 'private_chat')).toBe(1)
  })

  it('does not show unknown member statistics as zero in the menu', () => {
    const menu = renderToStaticMarkup(createElement(ArkmeMemberActionMenu, {
      member: { ...member, recordCount: 0, mentionCount: 0, statsKnown: false },
      sourceKind: 'group_chat', position: { x: 16, y: 24 },
      onClose: () => undefined, onMention: () => undefined,
      onViewRecords: () => undefined, onProfile: () => undefined,
    }))
    expect(menu).not.toContain('>0<')
    const panel = renderToStaticMarkup(createElement(ArkmeMemberRecordsPanel, {
      sourceRef: 'source-ref', member: { ...member, statsKnown: false }, mode: 'owner', onClose: () => undefined,
    }))
    expect(panel).not.toContain('data-total=')
    expect(panel).not.toContain('7条')
  })

  it('routes self and other profile cards to their existing conversation owners', () => {
    expect(arkmeMemberConversationAction(member)).toBe('private_chat')
    const self = { ...member, isSelf: true, displayName: '颜格蕾' }
    expect(arkmeMemberConversationAction(self)).toBe('send_to_self')
    const card = renderToStaticMarkup(createElement(ArkmeMemberProfileCard, {
      member: self,
      busy: true,
      onClose: () => undefined,
      onSend: () => undefined,
    }))
    expect(card).toContain('颜格蕾')
    expect(card).toContain('data-arkme-profile-send-state="loading"')
    expect(card).toContain('disabled=""')
  })

  it('matches the client profile name after a member changes their public nickname', () => {
    const renamed = {
      ...member,
      displayName: '即我用户3038',
      memberName: '即我用户3038',
      secondaryName: '芝士小狗',
    }
    expect(arkmeMemberProfileNames(renamed, true)).toEqual({
      displayName: '芝士小狗',
      topicNickname: '即我用户3038',
    })
    const card = renderToStaticMarkup(createElement(ArkmeMemberProfileCard, {
      member: renamed,
      showTopicNickname: true,
      busy: false,
      onClose: () => undefined,
      onSend: () => undefined,
    }))
    expect(card).toContain('芝士小狗 的用户卡片</h2>')
    expect(card).toContain('>芝士小狗</h3>')
    expect(card).toContain('主题内昵称：')
    expect(card).toContain('即我用户3038</p>')
    expect(arkmeMemberProfileNames(renamed, false)).toEqual({
      displayName: '即我用户3038',
      topicNickname: '',
    })
  })

  it('uses the projected mode count instead of the loaded page length', () => {
    expect(arkmeMemberRecordTotal(member, 'mentioned')).toBe(2)
    expect(arkmeMemberRecordTotal(member, 'owner')).toBe(7)
    const panel = renderToStaticMarkup(createElement(ArkmeMemberRecordsPanel, {
      sourceRef: 'source-ref',
      member,
      mode: 'mentioned',
      onClose: () => undefined,
    }))
    expect(panel).toContain('@小林的快记')
    expect(panel).toContain('2条')
    expect(panel).toContain('data-total="2"')
    expect(panel).toContain('data-arkme-member-records-dismiss="true"')
    expect(panel).toContain('data-arkme-member-records-resize-handle="true"')
    expect(panel).toContain(`data-width="${ARKME_MEMBER_RECORDS_DEFAULT_WIDTH}"`)
  })

  it('keeps another member record bubble distinct from the client-matched level-2 drawer', () => {
    expect(ARKME_MEMBER_RECORD_OTHER_BUBBLE).toContain('--arkme-member-record-other-bubble')
    expect(ARKME_MEMBER_RECORD_OTHER_BUBBLE).toContain('--dsw-specific-bubble-highlight')
    expect(ARKME_MEMBER_RECORD_OTHER_BUBBLE).not.toContain('--dsw-specific-bubble,')
    expect(ARKME_MEMBER_RECORD_OTHER_BUBBLE).not.toContain('--dsw-alias-bg-layer-2')
  })

  it('clamps the shared records drawer width like the desktop client', () => {
    expect(clampArkmeMemberRecordsWidth(520, 1_200)).toBe(520)
    expect(clampArkmeMemberRecordsWidth(900, 1_200)).toBe(720)
    expect(clampArkmeMemberRecordsWidth(520, 600)).toBe(428)
    expect(clampArkmeMemberRecordsWidth(520, 320)).toBe(320)
    expect(clampArkmeMemberRecordsWidth(Number.NaN, 1_200)).toBe(428)
  })

  it('loads older records near the top without a manual pagination button', () => {
    expect(shouldLoadOlderArkmeMemberRecords(120, true, 900, false)).toBe(true)
    expect(shouldLoadOlderArkmeMemberRecords(121, true, 900, false)).toBe(false)
    expect(shouldLoadOlderArkmeMemberRecords(0, false, 900, false)).toBe(false)
    expect(shouldLoadOlderArkmeMemberRecords(0, true, undefined, false)).toBe(false)
    expect(shouldLoadOlderArkmeMemberRecords(0, true, 900, true)).toBe(false)
  })

  it('builds the same chronological 30-minute time segmentation as the desktop client', () => {
    const now = new Date(2026, 7, 22, 15, 0).getTime()
    const at = (hour: number, minute: number) => new Date(2026, 7, 22, hour, minute).getTime()
    const items = [
      { itemUid: 'newest', senderName: '小林', isMe: false, sendAtMillis: at(12, 2), title: '', textContent: '三', status: 1 },
      { itemUid: 'middle', senderName: '小林', isMe: false, sendAtMillis: at(11, 40), title: '', textContent: '二', status: 1 },
      { itemUid: 'oldest', senderName: '小林', isMe: false, sendAtMillis: at(11, 20), title: '', textContent: '一', status: 1 },
    ]
    const timeline = arkmeMemberRecordTimeline(items, now)
    expect(timeline.map(entry => entry.kind === 'record' ? entry.item.itemUid : `time:${entry.label}`)).toEqual([
      'time:11:20', 'oldest', 'middle', 'time:12:02', 'newest',
    ])
  })

  it('formats today, yesterday, the day before yesterday and older dates like the client timeline', () => {
    const now = new Date(2026, 7, 22, 15, 0).getTime()
    expect(formatArkmeMemberRecordTime(new Date(2026, 7, 22, 11, 20).getTime(), now)).toBe('11:20')
    expect(formatArkmeMemberRecordTime(new Date(2026, 7, 21, 11, 20).getTime(), now)).toBe('昨天 11:20')
    expect(formatArkmeMemberRecordTime(new Date(2026, 7, 20, 11, 20).getTime(), now)).toBe('前天 11:20')
    expect(formatArkmeMemberRecordTime(new Date(2025, 7, 20, 11, 20).getTime(), now)).toBe('2025-08-20 11:20')
  })

  it('marks visible mention tokens without changing surrounding record text', () => {
    expect(arkmeVisibleMentionRuns('@Ye 首席UI设计师分配下，联系a@b.com')).toEqual([
      { kind: 'mention', text: '@Ye' },
      { kind: 'text', text: ' 首席UI设计师分配下，联系a@b.com' },
    ])
    expect(arkmeVisibleMentionRuns('请@小林 处理，联系a@b.com')).toEqual([
      { kind: 'text', text: '请' },
      { kind: 'mention', text: '@小林' },
      { kind: 'text', text: ' 处理，联系a@b.com' },
    ])
    expect(arkmeVisibleMentionRuns('请@♪(▽*) 看看')).toEqual([
      { kind: 'text', text: '请' },
      { kind: 'mention', text: '@♪(▽*)' },
      { kind: 'text', text: ' 看看' },
    ])
    const mentionTarget = {
      kind: 'member' as const,
      memberRef: 'member-mentioned',
      displayName: '历史昵称',
      startIndex: 1,
      length: 5,
    }
    expect(arkmeVisibleMentionRuns('请@历史昵称处理', true, [mentionTarget])).toEqual([
      { kind: 'text', text: '请' },
      { kind: 'mention', text: '@历史昵称', mentionTarget },
      { kind: 'text', text: '处理' },
    ])
  })

  it('resolves a visible member mention only when it names one active group member', () => {
    const active = { ...member, memberRef: 'active-ref', mentionDisplayName: 'cruisin', displayName: '-', memberName: 'cruisin' }
    expect(arkmeMemberForVisibleMention('@cruisin', [active])).toBe(active)
    expect(arkmeMemberForVisibleMention('@-', [active])).toBe(active)
    expect(arkmeMemberForVisibleMention('@所有人', [active])).toBeUndefined()
    expect(arkmeMemberForVisibleMention('@♪(▽*)', [{
      ...active,
      memberRef: 'kaomoji-ref',
      mentionDisplayName: '♪(▽*)',
      displayName: '♪(▽*)',
    }])).toMatchObject({ memberRef: 'kaomoji-ref' })
    expect(arkmeMemberForVisibleMention('@cruisin', [{ ...active, status: 'removed' }])).toBeUndefined()
    expect(arkmeMemberForVisibleMention('@重复', [
      { ...active, memberRef: 'one', mentionDisplayName: '重复', displayName: '一' },
      { ...active, memberRef: 'two', mentionDisplayName: '重复', displayName: '二' },
    ])).toBeUndefined()
    expect(arkmeMemberForMention('@历史昵称', [active], {
      kind: 'member', memberRef: 'active-ref', displayName: '历史昵称', startIndex: 0, length: 5,
    })).toBe(active)
  })

  it('reveals member join events only after they enter the loaded timeline window', () => {
    const event = (eventId: string, occurredAtMillis: number): ArkmeConversationMemberJoinEvent => ({
      eventId, action: 'invite', occurredAtMillis,
      inviter: { memberRef: 'member-1', displayName: '群主', isSelf: false },
      invitees: [{ memberRef: 'member-2', displayName: '成员', isSelf: false }],
    })
    const events = [event('old', 100), event('visible', 300), event('new', 500)]
    const items = [{ itemUid: 'one', senderName: '群主', isMe: false, sendAtMillis: 250, title: '', textContent: '', status: 1 }]
    expect(arkmeConversationJoinEventsInLoadedWindow(events, items, true).map(item => item.eventId))
      .toEqual(['visible', 'new'])
    expect(arkmeConversationJoinEventsInLoadedWindow(events, items, false).map(item => item.eventId))
      .toEqual(['old', 'visible', 'new'])
  })

  it('highlights plain arrivals without inventing an inviter', () => {
    const html = renderToStaticMarkup(createElement(ArkmeMemberJoinNotice, {
      rowId: 'arrival', event: { eventId: 'arrival', action: 'join', occurredAtMillis: 1000,
        invitees: [{ memberRef: 'member-2', displayName: '小红', isSelf: false }] },
      membersByRef: new Map(), onOpenMember() {},
    }))
    expect(html).toContain('font-weight:500')
    expect(html).toContain('小红</span>')
    expect(html).toContain('加入群聊')
    expect(html).not.toContain('邀请')
  })

  it('keeps inviter and invitee highlighted before the member directory has loaded', () => {
    const html = renderToStaticMarkup(createElement(ArkmeMemberJoinNotice, {
      rowId: 'invite', event: { eventId: 'invite', action: 'invite', occurredAtMillis: 1000,
        inviter: { memberRef: 'member-1', displayName: '小明', isSelf: false },
        invitees: [{ memberRef: 'member-2', displayName: '小红', isSelf: false }] },
      membersByRef: new Map(), onOpenMember() {},
    }))
    expect(html.match(/font-weight:500/g)).toHaveLength(2)
    expect(html).toContain('小明</span><span> 邀请 </span><span')
    expect(html).toContain('小红</span>')
  })

  it('matches the client join notice time, name, self, and two-person rules', () => {
    const now = new Date(2026, 7, 25, 12, 0).getTime()
    expect(arkmeMemberJoinTimeLabel(new Date(2026, 7, 24, 17, 39).getTime(), now)).toBe('昨天 17:39')
    expect(arkmeMemberJoinDisplayName({ displayName: '即我用户3038', isSelf: false }, 14)).toBe('即我用户3038')
    expect(arkmeMemberJoinDisplayName({ displayName: 'jw-XeSL8sjm-fuQEiXxDwCKR', isSelf: false }, 14))
      .toBe('jw-XeSL8sjm-fu...')
    expect(arkmeMemberJoinDisplayName({ displayName: '12345678901', isSelf: false }, 10)).toBe('1234567890...')
    expect(arkmeMemberJoinDisplayName({ displayName: '👨‍👩‍👧‍👦家庭用户名字很长', isSelf: false }, 4)).toBe('👨‍👩‍👧‍👦家庭用...')
    expect(arkmeMemberJoinDisplayName({ displayName: '任意姓名', isSelf: true }, 10)).toBe('你')
    const event: ArkmeConversationMemberJoinEvent = {
      eventId: 'join', action: 'invite', occurredAtMillis: now,
      inviter: { memberRef: 'member-ref', displayName: '群主', isSelf: false },
      invitees: [
        { displayName: '甲', isSelf: false },
        { displayName: '乙', isSelf: false },
        { displayName: '我', isSelf: true },
      ],
    }
    expect(arkmeVisibleMemberJoinInvitees(event).map(item => item.displayName)).toEqual(['甲', '我'])
    const html = renderToStaticMarkup(createElement(ArkmeMemberJoinNotice, {
      rowId: 'member-join:join', event,
      membersByRef: new Map([['member-ref', member]]), startsGroup: true, onOpenMember: () => undefined,
    }))
    expect(html).toContain('data-arkme-member-join-event="join"')
    expect(html).toContain('邀请')
    expect(html).toContain('等3人')
    expect(html).toContain('加入群聊')
    expect(html).toContain('font-size:13px')
    expect(html).toContain('font-weight:500')
    expect(html).toContain('data-arkme-member-join-group-start="true"')
    expect(html).toContain('margin-top:26px')
    expect(html).toContain('padding:4px 6px')
    expect(html).toContain('padding-top:8px')
    expect(html).toContain('640px')
  })

  it('replaces placeholder member names with loaded roster displayName while preserving self label', () => {
    const inviteeMember = { ...member, memberRef: 'member-44684', displayName: '清露' }
    const inviterMember = { ...member, memberRef: 'member-11', displayName: 'Tison' }
    const html = renderToStaticMarkup(createElement(ArkmeMemberJoinNotice, {
      rowId: 'fallback-roster',
      event: {
        eventId: 'fallback-roster',
        action: 'invite',
        occurredAtMillis: 1000,
        inviter: { memberRef: 'member-11', displayName: '群成员', isSelf: true },
        invitees: [{ memberRef: 'member-44684', displayName: '群成员', isSelf: false }],
      },
      membersByRef: new Map([
        ['member-11', inviterMember],
        ['member-44684', inviteeMember],
      ]),
      onOpenMember() {},
    }))
    expect(html).toContain('>你</button>')
    expect(html).toContain('>清露</button>')
    expect(html).not.toContain('群成员')
  })
})
