import { Fragment, type CSSProperties } from 'react'
import type {
  ArkmeConversationMemberItem,
  ArkmeConversationMemberJoinEvent,
  ArkmeConversationMemberJoinPerson,
  ArkmeMemberEvent,
  ArkmeSourceItem,
  ArkmeTimelineItem,
  ArkmeUserProfile,
} from '../types.js'
import type { ArkmeTimelineMemberJoinEvent, RecalledTimelineMessage } from '../unified-chat-timeline.js'
import { isArkmeSelfWorkspaceSource } from './source-list.js'
import { ArkmeBotSenderName } from './ArkmeBotIdentity.js'
import { ArkmeTopicSourceIcon } from './ArkmeDetailSourceBadgeVisuals.js'
import { arkmeConversationMessageLayout, dayKey, timeLabel } from './conversation-message-presentation.js'
import { arkmeDayDelta, arkmeDayKey } from './display-time-zone.js'
import { tr } from './locale.js'
import { arkmeTopicPathNames } from './source-tree.js'
import { arkmeTheme } from './arkme-theme.js'

const rowHelperStyles: Record<string, CSSProperties> = {
  agentSource: {
    marginTop: 4, maxWidth: '100%', display: 'inline-flex', alignItems: 'center', gap: 2,
    color: arkmeTheme.secondary, fontSize: 12, lineHeight: '14.4px', fontWeight: 400,
  },
  agentSourceIcon: { flex: 'none', width: 12, height: 12, display: 'grid', placeItems: 'center', overflow: 'hidden' },
  agentSourceText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  selfTopicBadge: {
    maxWidth: 'min(600px, 100%)', minWidth: 0, height: 24, display: 'inline-flex', alignItems: 'center', gap: 3,
    padding: '0 6px', border: `1px solid ${arkmeTheme.border}`, borderRadius: 8, background: arkmeTheme.base, color: arkmeTheme.secondary,
    font: 'inherit', fontSize: 11, lineHeight: '14px', cursor: 'pointer',
  },
  selfTopicBadgeText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  selfTopicBadgeChevron: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 15, lineHeight: 1 },
  sender: arkmeConversationMessageLayout.sender,
  messageHeader: arkmeConversationMessageLayout.messageHeader,
  memberJoinNotice: { alignSelf: 'center', width: '100%', boxSizing: 'border-box', color: arkmeTheme.caption, textAlign: 'center' },
  memberJoinTime: {
    width: 'fit-content', margin: '0 auto', padding: '4px 6px', boxSizing: 'border-box',
    color: arkmeTheme.caption, fontSize: 12, lineHeight: '14.4px', textAlign: 'center',
  },
  memberJoinLine: {
    width: 'clamp(240px, calc(100% - 120px), 640px)', maxWidth: 'calc(100% - 24px)', margin: '0 auto',
    paddingTop: 8, overflow: 'hidden', color: arkmeTheme.caption, fontSize: 13, lineHeight: '15.6px',
    textAlign: 'center', textOverflow: 'ellipsis', whiteSpace: 'nowrap', boxSizing: 'border-box',
  },
  memberJoinLink: { display: 'inline', padding: 0, border: 0, background: 'transparent', color: arkmeTheme.info, cursor: 'pointer', font: 'inherit', fontWeight: 500, lineHeight: 'inherit' },
}

export function arkmeTimelineOccurrenceKey(item: ArkmeTimelineItem): string {
  const opaqueKey = item.timelineItemKey?.trim() ?? ''
  return opaqueKey === '' ? `item:${item.itemUid}` : opaqueKey
}

function AgentAssistantIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="2 1.4 12 12"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-arkme-agent-source-icon="assistant"
    >
      <path d="M3.25 6.72C3.25 5.67 3.67 4.78 4.38 4.18L4.25 2.7C4.22 2.4 4.57 2.22 4.82 2.42L6.2 3.5C6.76 3.33 7.37 3.24 8 3.24C8.63 3.24 9.24 3.33 9.8 3.5L11.18 2.42C11.43 2.22 11.78 2.4 11.75 2.7L11.62 4.18C12.33 4.78 12.75 5.67 12.75 6.72V8.78C12.75 11.11 10.63 12.76 8 12.76C5.37 12.76 3.25 11.11 3.25 8.78V6.72Z" fill="#FFFDF4" stroke="#252525" strokeWidth="0.7" strokeLinejoin="round" />
      <path d="M4.38 4.18L4.25 2.7C4.22 2.4 4.57 2.22 4.82 2.42L6.2 3.5C6.55 3.4 6.93 3.32 7.32 3.28C7.26 4.12 7.28 4.79 7.16 5.42C7.04 6.1 6.84 6.65 6.68 7.18C6.5 7.78 6.13 8.19 5.57 8.35C4.75 8.58 3.9 8.23 3.26 7.67V6.72C3.26 5.67 3.67 4.78 4.38 4.18Z" fill="#252525" />
      <path d="M8.68 3.28C9.07 3.32 9.45 3.4 9.8 3.5L11.18 2.42C11.43 2.22 11.78 2.4 11.75 2.7L11.62 4.18C12.33 4.78 12.74 5.67 12.74 6.72V7.84C12.12 8.38 11.29 8.63 10.51 8.34C9.9 8.11 9.5 7.66 9.34 7.08C9.19 6.54 8.97 5.99 8.84 5.34C8.72 4.72 8.74 4.08 8.68 3.28Z" fill="#252525" />
      <ellipse cx="5.92" cy="6.76" rx="0.66" ry="0.72" fill="#FFFDF4" />
      <ellipse cx="10.08" cy="6.76" rx="0.66" ry="0.72" fill="#FFFDF4" />
      <ellipse cx="5.98" cy="6.7" rx="0.32" ry="0.43" fill="#252525" />
      <ellipse cx="10.14" cy="6.7" rx="0.32" ry="0.43" fill="#252525" />
      <circle cx="5.86" cy="6.46" r="0.14" fill="#FFFDF4" />
      <circle cx="10.02" cy="6.46" r="0.14" fill="#FFFDF4" />
      <path d="M7.58 8.24C7.8 8.09 8.2 8.09 8.42 8.24C8.54 8.32 8.51 8.49 8.38 8.56L8 8.75L7.62 8.56C7.49 8.49 7.46 8.32 7.58 8.24Z" fill="#EFA7A2" />
      <path d="M8 8.76V8.92M8 8.92C7.83 9.1 7.55 9.08 7.34 8.9M8 8.92C8.17 9.1 8.45 9.08 8.66 8.9" stroke="#252525" strokeWidth="0.44" strokeLinecap="round" />
    </svg>
  )
}

export function ArkmeTimelineAgentSourceBadge({ item }: { item: ArkmeTimelineItem }) {
  if (item.agentSource === undefined) return null
  return <span style={rowHelperStyles.agentSource} data-arkme-agent-source={item.agentSource.kind}>
    <span style={rowHelperStyles.agentSourceIcon} aria-hidden><AgentAssistantIcon size={12} /></span>
    <span style={rowHelperStyles.agentSourceText}>{item.agentSource.label}</span>
  </span>
}

export function arkmeTimelineSelfTopicSource(
  item: ArkmeTimelineItem,
  sources: readonly ArkmeSourceItem[],
): ArkmeSourceItem | undefined {
  const topic = item.selfTopic
  if (topic === undefined) return undefined
  const resolved = sources.find(source => source.kind === 'topic' && source.topicHierarchyKey === topic.topicHierarchyKey)
  if (resolved !== undefined) return resolved
  if (topic.sourceRef === undefined || topic.title === undefined) return undefined
  return {
    sourceRef: topic.sourceRef,
    kind: 'topic',
    displayName: topic.title,
    activeAtMillis: 0,
    unreadCount: 0,
  }
}

export function arkmeTimelineSelfTopicPresentation(
  item: ArkmeTimelineItem,
  currentSource: ArkmeSourceItem | undefined,
  sources: readonly ArkmeSourceItem[],
): { topic: ArkmeSourceItem; displayLabel?: string } | undefined {
  if (currentSource?.kind !== 'send_to_self' && currentSource?.kind !== 'topic') return undefined
  const topic = arkmeTimelineSelfTopicSource(item, sources)
  if (topic === undefined) return undefined
  if (currentSource.kind === 'topic' && (topic.sourceRef === currentSource.sourceRef
    || topic.topicHierarchyKey !== undefined && topic.topicHierarchyKey === currentSource.topicHierarchyKey)) return undefined
  const displayLabel = arkmeTopicPathNames(topic, sources).join(' / ') || topic.displayName
  return { topic, displayLabel }
}

export function ArkmeTimelineSelfTopicBadge({
  topic,
  displayLabel,
  onSelect,
}: {
  topic: ArkmeSourceItem
  displayLabel?: string
  onSelect: (source: ArkmeSourceItem) => void
}) {
  const label = displayLabel?.trim() || topic.displayName
  return <button data-arkme-feedback="neutral"
    type="button"
    data-arkme-self-topic-badge={label}
    aria-label={`查看主题「${label}」`}
    title={label}
    style={rowHelperStyles.selfTopicBadge}
    onClick={event => {
      event.stopPropagation()
      onSelect(topic)
    }}
  ><ArkmeTopicSourceIcon size={13} /><span style={rowHelperStyles.selfTopicBadgeText}>{label}</span><span aria-hidden style={rowHelperStyles.selfTopicBadgeChevron}>›</span>
  </button>
}

export function arkmeConversationJoinEventsInLoadedWindow(
  events: readonly ArkmeConversationMemberJoinEvent[],
  items: readonly ArkmeTimelineItem[],
  hasMore: boolean,
): ArkmeConversationMemberJoinEvent[] {
  if (!hasMore) return [...events]
  if (items.length === 0) return []
  const oldestLoadedMillis = Math.min(...items.map(item => item.sendAtMillis).filter(value => value > 0))
  if (!Number.isFinite(oldestLoadedMillis)) return []
  return events.filter(event => event.occurredAtMillis >= oldestLoadedMillis)
}

export function arkmeMemberJoinDisplayName(person: ArkmeConversationMemberJoinPerson, maxCount: number): string {
  if (person.isSelf) return '你'
  const normalized = person.displayName.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
  const characters = [...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(normalized)]
    .map(item => item.segment)
  if (characters.length <= maxCount) return normalized
  return `${characters.slice(0, maxCount).join('')}...`
}

export function arkmeMemberJoinTimeLabel(value: number, nowMillis = Date.now()): string {
  const dayOffset = -arkmeDayDelta(value, nowMillis)
  const time = timeLabel(value)
  if (dayOffset === 0) return time
  if (dayOffset === 1) return tr('昨天 {v0}', { v0: time })
  if (dayOffset === 2) return tr('前天 {v0}', { v0: time })
  const day = arkmeDayKey(value)
  return `${day.slice(5, 7)}月${day.slice(8, 10)}日 ${time}`
}

export function arkmeVisibleMemberJoinInvitees(
  event: Pick<ArkmeConversationMemberJoinEvent, 'invitees'>,
): ArkmeConversationMemberJoinPerson[] {
  if (event.invitees.length <= 2) return [...event.invitees]
  const visible = event.invitees.slice(0, 2)
  if (visible.some(person => person.isSelf)) return visible
  const self = event.invitees.find(person => person.isSelf)
  if (self !== undefined) visible[visible.length - 1] = self
  return visible
}

export function aiPolishStatus(item: ArkmeTimelineItem): string {
  switch (item.aiPolish?.state) {
    case 'polishing': return 'AI润色中...'
    case 'polished': return '✨已润色'
    case 'kept_original': return '保持原文'
    case 'failed': return '润色失败 · 重试'
    default: return ''
  }
}

export function arkmeTimelineSenderName(
  item: Pick<ArkmeTimelineItem, 'senderName' | 'isMe' | 'avatarSnapshot' | 'senderNameSnapshot'>,
  profile?: ArkmeUserProfile,
): string {
  if (!item.isMe || profile === undefined) return item.senderName
  if (item.avatarSnapshot === true) {
    return item.senderNameSnapshot === true
      ? item.senderName
      : profile.nickname.trim() || profile.displayName.trim() || item.senderName
  }
  return profile.displayName.trim() || profile.nickname.trim() || item.senderName
}

export function arkmeTimelineAvatarRef(
  item: ArkmeTimelineItem,
  profile?: Pick<ArkmeUserProfile, 'avatarRef'>,
): string | undefined {
  const itemAvatarRef = item.avatarRef?.trim()
  if (itemAvatarRef !== undefined && itemAvatarRef !== '') return itemAvatarRef
  if (item.avatarSnapshot === true) return undefined
  if (!item.isMe) return undefined
  const profileAvatarRef = profile?.avatarRef.trim()
  return profileAvatarRef === '' ? undefined : profileAvatarRef
}

export type ArkmeMessageSelectionAnchor = 'avatar' | 'card-center'

/** Selection placement follows the visible business object instead of assuming every row owns an avatar. */
export function arkmeMessageSelectionAnchor(
  item: Pick<ArkmeTimelineItem, 'sharedRecording'>,
): ArkmeMessageSelectionAnchor {
  return item.sharedRecording === undefined ? 'avatar' : 'card-center'
}

/** Every conversation timeline shows avatars, including the aggregate and personal topic views. */
export function arkmeSourceShowsMessageAvatars(source: ArkmeSourceItem | undefined): boolean {
  if (source === undefined) return false
  return isArkmeSelfWorkspaceSource(source) || source.kind === 'private_chat' || source.kind === 'group_chat'
}

export function ArkmeMemberJoinNotice(props: {
  rowId: string
  systemRef?: string | undefined
  event: ArkmeTimelineMemberJoinEvent
  membersByRef: ReadonlyMap<string, ArkmeConversationMemberItem>
  startsGroup?: boolean
  onOpenMember: (member: ArkmeConversationMemberItem) => void
  onRemoveMember?: ((memberRef: string, displayName: string) => void) | undefined
}) {
  const visibleInvitees = arkmeVisibleMemberJoinInvitees(props.event)
  const inviteeMaxCount = visibleInvitees.length > 1 ? 10 : 14
  const renderPerson = (person: ArkmeConversationMemberJoinPerson, maxCount: number, key: string) => {
    const member = person.memberRef === undefined ? undefined : props.membersByRef.get(person.memberRef)
    const rawName = (person.displayName ?? '').trim()
    const memberName = (member?.displayName ?? '').trim()
    const resolvedPerson = !person.isSelf
      && (rawName === '' || rawName === '群成员' || rawName === '成员')
      && memberName !== '' && memberName !== '群成员' && memberName !== '成员'
      ? { ...person, displayName: memberName }
      : person
    const label = arkmeMemberJoinDisplayName(resolvedPerson, maxCount)
    return member === undefined
      ? <span key={key} style={{ color: arkmeTheme.info, fontWeight: 500 }}>{label}</span>
      : <button key={key} type="button" style={rowHelperStyles.memberJoinLink}
        aria-label={tr('查看 {v0}', { v0: label })} onClick={() => { props.onOpenMember(member) }}>{label}</button>
  }
  const warning = props.event.moderationWarning?.active === true ? props.event.moderationWarning : undefined
  const warningText = warning === undefined
    ? ''
    : (warning.text.trim().startsWith('⚠️') ? warning.text.trim() : `⚠️ ${warning.text.trim()}`)
  const canQuickRemove = Boolean(warning?.viewerCanRemove && warning.targetMemberRef && props.onRemoveMember)
  return <li
    data-arkme-conversation-row={props.rowId}
    data-arkme-system-anchor-ref={props.systemRef}
    data-arkme-member-join-event={props.event.eventId}
    data-arkme-member-join-group-start={props.startsGroup === false ? 'false' : 'true'}
    style={{ ...rowHelperStyles.memberJoinNotice, marginTop: props.startsGroup === false ? 20 : 26 }}
  >
    <div style={rowHelperStyles.memberJoinTime}>{arkmeMemberJoinTimeLabel(props.event.occurredAtMillis)}</div>
    <div style={rowHelperStyles.memberJoinLine}>
      {props.event.action !== 'join' && <>
        {renderPerson(props.event.inviter, 14, 'inviter')}
        <span>{` ${props.event.action === 'direct_add' ? tr('添加') : tr('邀请')} `}</span>
      </>}
      {visibleInvitees.map((person, index) => <Fragment key={`${person.memberRef ?? person.displayName}:${index}`}>
        {index > 0 && <span>、</span>}
        {renderPerson(person, inviteeMaxCount, `invitee:${person.memberRef ?? person.displayName}:${index}`)}
      </Fragment>)}
      {props.event.invitees.length > 2 && <span>{`等${String(props.event.invitees.length)}人`}</span>}
      <span> {tr('加入群聊')}</span>
    </div>
    {warning !== undefined && <div
      data-arkme-member-join-moderation-warning="true"
      data-self-view={warning.selfView ? 'true' : 'false'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: 8,
        maxWidth: 520,
        marginTop: 6,
        padding: '5px 10px',
        borderRadius: 8,
        border: `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.hover,
        color: arkmeTheme.secondary,
        fontSize: 12,
        lineHeight: '18px',
        textAlign: 'left',
      }}
    >
      <span>{warningText}</span>
      {canQuickRemove && <button
        type="button"
        data-arkme-member-join-quick-remove="true"
        style={{
          border: 0,
          background: 'transparent',
          color: arkmeTheme.danger,
          fontSize: 12,
          fontWeight: 600,
          padding: '0 4px',
          cursor: 'pointer',
          flexShrink: 0,
        }}
        onClick={() => {
          props.onRemoveMember?.(warning.targetMemberRef!, warning.targetDisplayName || tr('群成员'))
        }}
      >{tr('移出')}</button>}
    </div>}
  </li>
}

export function ArkmeMemberLeaveNotice(props: {
  rowId: string
  systemRef?: string | undefined
  event: ArkmeMemberEvent
  onOpen: (event: ArkmeMemberEvent) => void
}) {
  const label = arkmeMemberJoinDisplayName({ displayName: props.event.displayName, isSelf: false }, 14)
  return <li data-arkme-conversation-row={props.rowId} data-arkme-system-anchor-ref={props.systemRef} data-arkme-member-leave-event={props.event.eventId}
    style={{ ...rowHelperStyles.memberJoinNotice, marginTop: 26 }}>
    <div style={rowHelperStyles.memberJoinTime}>{arkmeMemberJoinTimeLabel(props.event.occurredAtMillis)}</div>
    <div style={rowHelperStyles.memberJoinLine}>
      <button type="button" style={rowHelperStyles.memberJoinLink} aria-label={tr('查看 {v0}', { v0: label })} onClick={() => { props.onOpen(props.event) }}>{label}</button>
      <span> {tr('退出了群聊')}</span>
    </div>
  </li>
}

export function arkmeTimelineMessageName(
  item: Pick<ArkmeTimelineItem, 'senderName' | 'isMe' | 'selfRole' | 'avatarSnapshot' | 'senderNameSnapshot'>,
  profile?: ArkmeUserProfile,
  member?: Pick<ArkmeConversationMemberItem, 'displayName'>,
): string {
  const memberDisplayName = member?.displayName.trim()
  return item.selfRole?.name ?? (memberDisplayName && memberDisplayName !== '群成员' ? memberDisplayName : arkmeTimelineSenderName(item, profile))
}

export function ArkmeTimelineMessageHeader({
  item,
  profile,
  member,
}: {
  item: Pick<ArkmeTimelineItem, 'senderKind' | 'senderName' | 'isMe' | 'selfRole' | 'avatarSnapshot' | 'senderNameSnapshot'>
  profile?: ArkmeUserProfile
  member?: Pick<ArkmeConversationMemberItem, 'displayName'>
}) {
  const senderName = arkmeTimelineMessageName(item, profile, member)
  return <span style={rowHelperStyles.messageHeader}>
    {item.senderKind === 'bot' ? <ArkmeBotSenderName name={senderName} /> : <span style={rowHelperStyles.sender}>{senderName}</span>}
  </span>
}

export function isSameDayConversationNotice(
  row: { kind: string; occurredAtMillis: number; recall?: RecalledTimelineMessage },
  at: number,
): boolean {
  return row.kind === 'notice' && row.recall === undefined && dayKey(row.occurredAtMillis) === dayKey(at)
}

export function arkmeShouldToggleMessageSelectFromRowClick(target: EventTarget | null): boolean {
  return !(typeof Element !== 'undefined' && target instanceof Element && target.closest('[data-arkme-select-check]') !== null)
}
