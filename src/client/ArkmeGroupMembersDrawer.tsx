import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { ArkmeConversationMemberItem, ArkmeCounterpartPresence, ArkmeSourceItem } from '../types.js'
import type { ArkmeGroupBotItem } from '../tools/ports/bots.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { arkmeGroupBotAvatarIdentity } from './ArkmeBotAvatarActions.js'
import { ArkmePresenceDot } from './ArkmePresenceDot.js'
import { ArkmeRightPanelHeader } from './ArkmeRightPanelHeader.js'
import { arkmeConversationMembers } from './conversation-members-store.js'
import {
  GroupControlAvatar,
  groupControlColors as colors,
  groupControlStyles as styles,
  roleLabel,
  type GroupBotActions,
} from './group-chat-controls-shared.js'
import { useGroupMemberPresence } from './group-member-presence-store.js'
import { GroupTeamsSection } from './GroupTeamsSection.js'
import { tr, useArkmeLocale } from './locale.js'
import { useConversationMembers } from './use-conversation-members.js'
import { useGroupBots } from './use-group-bots.js'
import { useGroupTeamMentions } from './use-group-team-mentions.js'
import { useResizableNoteDetail } from './use-resizable-note-detail.js'
import { useWindowedList } from './use-windowed-list.js'

export const GroupMemberRow = memo(function GroupMemberRow({ member, presence, onMemberOpen, onMemberContextMenu, onMemberHover }: {
  member: ArkmeConversationMemberItem
  presence?: ArkmeCounterpartPresence | undefined
  onMemberOpen: (member: ArkmeConversationMemberItem) => void
  onMemberContextMenu: (member: ArkmeConversationMemberItem, rect: DOMRect) => void
  onMemberHover?: ((member: ArkmeConversationMemberItem, anchor: HTMLElement, side: 'left') => void) | undefined
}) {
  useArkmeLocale()
  const badge = roleLabel(member)
  return <button data-arkme-feedback="neutral"
    type="button"
    style={styles.memberRow}
    data-arkme-group-member-row
    onPointerEnter={event => {
      if (event.pointerType === 'mouse' && event.buttons === 0) onMemberHover?.(member, event.currentTarget, 'left')
    }}
    onKeyDown={event => {
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      onMemberContextMenu(member, event.currentTarget.getBoundingClientRect())
    }}
    onClick={() => { onMemberOpen(member) }}
    onContextMenu={event => {
      event.preventDefault()
      const avatar = event.currentTarget.querySelector('[data-arkme-member-avatar]')
      onMemberContextMenu(member, (avatar ?? event.currentTarget).getBoundingClientRect())
    }}
  >
    <span data-arkme-member-avatar="true" style={{ position: 'relative', display: 'inline-flex', flex: 'none' }}>
      <GroupControlAvatar imageRef={member.avatarRef} lazy />
      {!member.isSelf && member.status === 'active' && <ArkmePresenceDot presence={presence} ringColor={colors.panel} />}
    </span>
    <span style={styles.memberMain}>
      <span style={styles.memberNameLine}>
        <span style={styles.memberName}>{member.displayName}{member.isSelf ? tr('（我）') : ''}</span>
        {badge !== '' && <span style={styles.badge}>{badge}</span>}
      </span>
      <span style={{ display: 'block', minHeight: 16, fontSize: 12, lineHeight: '16px', color: colors.secondary }}>{member.statsKnown === false ? '' : tr("{v0}条快记", { v0: member.recordCount })}</span>
    </span>
  </button>
})

export const GroupBotRow = memo(function GroupBotRow({ bot, onBotOpen, onBotContextMenu, onBotHover }: {
  bot: ArkmeGroupBotItem
} & GroupBotActions) {
  useArkmeLocale()
  const identity = arkmeGroupBotAvatarIdentity(bot)
  return <button data-arkme-feedback="neutral" type="button" style={styles.memberRow}
    data-arkme-group-bot-row={bot.directoryKey || bot.botRef}
    onClick={() => { onBotOpen?.(identity) }}
    onPointerEnter={event => {
      if (event.pointerType === 'mouse' && event.buttons === 0) onBotHover?.(identity, event.currentTarget, 'left')
    }}
    onKeyDown={event => {
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      onBotContextMenu?.(identity, event.currentTarget.getBoundingClientRect())
    }}
    onContextMenu={event => {
      event.preventDefault()
      onBotContextMenu?.(identity, event.currentTarget.getBoundingClientRect())
    }}>
    <ArkmeUserAvatar senderKind="bot" size={32} {...(bot.avatarRef === undefined ? {} : { avatarRef: bot.avatarRef })} />
    <span style={styles.memberMain}>
      <span style={styles.memberNameLine}>
        <span style={styles.memberName}>{bot.name}</span>
        <span style={styles.badge}>BOT</span>
      </span>
      <span aria-hidden style={{ display: 'block', minHeight: 16 }} />
    </span>
  </button>
})

/** Pure formatter for GroupMembersDrawer header count; avoids jarring "0人 · 1团队" on pure team groups. */
export function formatGroupMembersDrawerCount(input: {
  memberCount: number
  botReady: boolean
  botCount: number
  teamReady: boolean
  teamCount: number
  singleOwnTeamMemberCount?: number | undefined
}): string {
  const parts: string[] = []
  const isPureTeamGroup = input.memberCount === 0 && input.teamReady && input.teamCount > 0
  if (isPureTeamGroup) {
    if (input.teamCount === 1 && input.singleOwnTeamMemberCount !== undefined && input.singleOwnTeamMemberCount > 0) {
      parts.push(tr('{v0}团队（{v1}人）', { v0: input.teamCount, v1: input.singleOwnTeamMemberCount }))
    } else {
      parts.push(tr('{v0}团队', { v0: input.teamCount }))
    }
    if (input.botReady && input.botCount > 0) {
      parts.push(tr('{v0} Bot', { v0: input.botCount }))
    }
    return parts.join(' · ')
  }
  parts.push(tr('{v0}人', { v0: input.memberCount }))
  if (input.botReady) parts.push(tr('{v0} Bot', { v0: input.botCount }))
  if (input.teamReady && input.teamCount > 0) parts.push(tr('{v0}团队', { v0: input.teamCount }))
  return parts.join(' · ')
}

export function GroupMembersDrawer(props: {
  source: ArkmeSourceItem
  open: boolean
  accountScope: string | undefined
  onClose: () => void
  onAdd: () => void
  onMemberOpen: (member: ArkmeConversationMemberItem) => void
  onMemberContextMenu: (member: ArkmeConversationMemberItem, anchorRect: DOMRect) => void
  onMemberHover?: ((member: ArkmeConversationMemberItem, anchor: HTMLElement, side: 'left') => void) | undefined
  onError: (message: string) => void
} & GroupBotActions) {
  useArkmeLocale()
  const panelRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const resize = useResizableNoteDetail(panelRef, 'arkme:group-members-width:v1', '调整群成员宽度', 262)
  const snapshot = useConversationMembers(props.accountScope, props.source, props.open)
  const memberPresence = useGroupMemberPresence(props.accountScope, props.source, snapshot.items, props.open)
  const bots = useGroupBots(props.accountScope, props.source.sourceRef, props.open)
  const teams = useGroupTeamMentions(props.accountScope ?? '', props.source.sourceRef, props.open)
  const [teamMemberCounts, setTeamMemberCounts] = useState<Readonly<Record<string, number>>>({})
  useEffect(() => { setTeamMemberCounts({}) }, [props.accountScope, props.source.sourceKey, props.source.sourceRef])
  const handleTeamMemberCountChange = useCallback((teamKey: string, count: number | undefined) => {
    setTeamMemberCounts(current => {
      if (count === undefined) {
        if (!(teamKey in current)) return current
        const next = { ...current }
        delete next[teamKey]
        return next
      }
      if (current[teamKey] === count) return current
      return { ...current, [teamKey]: count }
    })
  }, [])
  const loading = snapshot.refreshing
  const items = snapshot.items
  const memberWindow = useWindowedList({
    scrollRef: bodyRef,
    count: items.length,
    estimateRowHeight: 60,
    overscan: 8,
    threshold: 40,
  })
  useEffect(() => {
    if (!props.open) return
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="menu"], [aria-modal="true"]')) props.onClose()
    }
    window.addEventListener('keydown', dismissOnEscape)
    return () => { window.removeEventListener('keydown', dismissOnEscape) }
  }, [props.onClose, props.open])

  if (!props.open) return null
  const visibleSnapshot = snapshot.ready ? snapshot : undefined
  const showHeaderCount = visibleSnapshot !== undefined && !(items.length === 0 && teams.loading)
  const singleOwnTeamMemberCount = teams.ready && teams.items.length === 1
    ? teamMemberCounts[teams.items[0]!.key]
    : undefined
  const visibleMembers = memberWindow.enabled ? items.slice(memberWindow.startIndex, memberWindow.endIndex) : items
  return <>
    <div style={styles.drawerScrim} aria-hidden onPointerDown={event => { event.preventDefault(); props.onClose() }} />
    <aside ref={panelRef} style={{ ...styles.drawer, ...resize.style }} aria-label={tr("群成员")}>
    {resize.handle}
    <ArkmeRightPanelHeader title={<>{tr("群成员")}{showHeaderCount && <span style={{ fontSize: 12, fontWeight: 400, whiteSpace: 'nowrap' }}>
      {`（${formatGroupMembersDrawerCount({
        memberCount: items.length,
        botReady: bots.ready,
        botCount: bots.items.length,
        teamReady: teams.ready,
        teamCount: teams.items.length,
        singleOwnTeamMemberCount,
      })}）`}
    </span>}</>}
      onClose={props.onClose} closeLabel={tr("关闭群成员")}
      actions={<button data-arkme-feedback="neutral" type="button" style={{ ...styles.closeButton, height: 30, marginTop: -3, width: 'auto', padding: '0 6px', fontSize: 14, fontWeight: 700, color: colors.primary }} onClick={props.onAdd}>{tr("添加")}</button>} />
    <div ref={bodyRef} style={styles.drawerBody}>
      {loading && items.length === 0 ? <div style={styles.loading}>{tr("正在读取群成员…")}</div> : null}
      {snapshot.error !== undefined && <button data-arkme-feedback="neutral" type="button" role="alert" style={styles.restrictionRetry}
        onClick={() => { if (props.accountScope !== undefined) void arkmeConversationMembers.ensure(props.accountScope, props.source, true) }}
      >{snapshot.error}{tr("，点击重试")}</button>}
      {snapshot.ready && !loading && snapshot.error === undefined && items.length === 0 && bots.ready && bots.items.length === 0 && (teams.ready || teams.unavailable) && teams.items.length === 0 ? <div style={styles.empty}>{tr("暂无群成员")}</div> : null}
      {memberWindow.enabled ? <div ref={memberWindow.containerRef} data-arkme-windowed-list="group-members">
        {memberWindow.topSpacer > 0 && <div aria-hidden style={{ height: memberWindow.topSpacer }} />}
        {visibleMembers.map(member => <GroupMemberRow key={member.memberRef} member={member}
          presence={!member.isSelf && member.status === 'active' ? memberPresence.get(member.memberRef) : undefined}
          onMemberOpen={props.onMemberOpen} onMemberContextMenu={props.onMemberContextMenu} onMemberHover={props.onMemberHover} />)}
        {memberWindow.bottomSpacer > 0 && <div aria-hidden style={{ height: memberWindow.bottomSpacer }} />}
      </div> : items.map(member => <GroupMemberRow key={member.memberRef} member={member}
        presence={!member.isSelf && member.status === 'active' ? memberPresence.get(member.memberRef) : undefined}
        onMemberOpen={props.onMemberOpen} onMemberContextMenu={props.onMemberContextMenu} onMemberHover={props.onMemberHover} />)}
      {bots.items.map(bot => <GroupBotRow key={bot.directoryKey || bot.botRef} bot={bot}
        onBotOpen={props.onBotOpen} onBotContextMenu={props.onBotContextMenu} onBotHover={props.onBotHover} />)}
      {props.accountScope && <GroupTeamsSection accountKey={props.accountScope} source={props.source} teams={teams.items} canManage={teams.canManage} leaveAvailable={teams.leaveAvailable} ready={teams.ready} refresh={teams.retry} styles={styles} personalMemberCount={snapshot.ready ? items.length : undefined} onTeamMemberCountChange={handleTeamMemberCountChange} />}
      {teams.loading && <div style={styles.loading}>{tr('正在读取群团队…')}</div>}
      {teams.error && <button type="button" role="alert" style={styles.restrictionRetry} onClick={teams.retry}>{tr('团队列表加载失败，点击重试')}</button>}
      {bots.loading && !bots.ready && <div style={styles.loading}>{tr('正在读取群 Bot…')}</div>}
      {bots.error !== undefined && <button type="button" role="alert" style={styles.restrictionRetry}
        title={bots.error} onClick={bots.refresh}>{tr('Bot 列表加载失败，点击重试')}</button>}
    </div>
    </aside>
  </>
}
