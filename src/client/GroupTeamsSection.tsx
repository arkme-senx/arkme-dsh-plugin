import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { ArkmeSourceItem, ArkmeTeam, ArkmeTeamRole } from '../types.js'
import type { TeamMembers } from '../team-app-contract.js'
import type { TeamGroupParticipant, TeamGroupApproval, TeamGroupPage, TeamGroupCommandAction, TeamGroupCommandResult } from '../team-group-contract.js'
import { callArkme } from './api.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { teamAvatarImages } from './team-avatar-image-runtime.js'
import { ArkmeTeamAvatar } from './ArkmeTeamAvatar.js'
import { ArkmeDshRowActionsMenu } from './ArkmeDshMenu.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { TeamPublicCardDialog } from './TeamPublicCardDialog.js'
import { retainTeamGroupCommand } from './team-group-command-attempt.js'
import { invalidateTeamWorkspace } from './team-messaging-events.js'
import { arkmeInterwovenInvalidation } from './chat-directory-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

type TeamStyles = Record<string, CSSProperties>
type Target = { key: string; teamRef: string; name: string; revision: number; admissionRef?: string; action: TeamGroupCommandAction }

function teamRoleBadge(role: ArkmeTeamRole): string {
  if (role === 'owner') return tr('所有者')
  if (role === 'admin') return tr('管理员')
  return ''
}

function readTeamErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const record = error as { code?: unknown; body?: { code?: unknown } }
  return typeof record.body?.code === 'string' ? record.body.code : typeof record.code === 'string' ? record.code : ''
}

function isTeamAccessDeniedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { status?: unknown }
  const code = readTeamErrorCode(error)
  return record.status === 403 || code === 'team-not_accessible' || code === 'team-not-accessible'
    || code === 'team-member_management_forbidden' || code === 'team-member-management-forbidden'
}

function isTeamSnapshotStaleError(error: unknown): boolean {
  const code = readTeamErrorCode(error)
  return code === 'team-snapshot_stale' || code === 'team-snapshot-stale'
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none"
    style={{ flex: 'none', color: arkmeTheme.secondary, transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .12s ease' }}>
    <path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function ExpandableTeamMembers({
  accountKey,
  teamKey,
  teamRef,
  styles,
  flat = false,
  onCountChange,
  onAccessRevoked,
}: {
  accountKey: string
  teamKey: string
  teamRef: string
  styles: TeamStyles
  flat?: boolean
  onCountChange: (teamKey: string, count: number | undefined) => void
  onAccessRevoked: (teamKey: string) => void
}) {
  useArkmeLocale()
  const [items, setItems] = useState<TeamMembers['items']>([])
  const [totalCount, setTotalCount] = useState<number>()
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const activeController = useRef<AbortController>()
  const avatarRequests = useRef<Map<string, AbortController>>(new Map())
  const seenCursors = useRef<Set<string>>(new Set())
  const revisionRef = useRef<number>()
  const callbacksRef = useRef({ onCountChange, onAccessRevoked })
  callbacksRef.current = { onCountChange, onAccessRevoked }

  const abortAvatarRequests = useCallback(() => {
    for (const request of avatarRequests.current.values()) request.abort()
    avatarRequests.current.clear()
  }, [])

  const rebuildFromFirstPage = useCallback(() => {
    abortAvatarRequests()
    setItems([])
    setTotalCount(undefined)
    setHasMore(false)
    setNextCursor(undefined)
    setError(undefined)
    seenCursors.current.clear()
    revisionRef.current = undefined
    callbacksRef.current.onCountChange(teamKey, undefined)
    setAttempt(n => n + 1)
  }, [abortAvatarRequests, teamKey])

  const hydrateAvatars = useCallback((pageCursor?: string) => {
    const parent = activeController.current
    if (!parent || parent.signal.aborted) return
    const key = pageCursor ?? 'first'
    avatarRequests.current.get(key)?.abort()
    const controller = new AbortController()
    avatarRequests.current.set(key, controller)
    void callArkme<TeamMembers>('team.app.members', {
      teamRef, limit: 50, avatarMode: 'wait',
      ...(pageCursor === undefined ? {} : { pageCursor }),
    }, controller.signal).then(enriched => {
      if (controller.signal.aborted || activeController.current !== parent) return
      if (
        enriched.membershipRevision !== undefined
        && revisionRef.current !== undefined
        && enriched.membershipRevision !== revisionRef.current
      ) {
        rebuildFromFirstPage()
        return
      }
      const byKey = new Map(enriched.items.map(member => [member.key, member]))
      setItems(current => current.map(member => {
        const fresh = byKey.get(member.key)
        if (!fresh || (enriched.avatarState !== 'ready' && !fresh.avatarRef && !fresh.avatarFallback && !fresh.teamImage)) return member
        const { avatarRef: _oldRef, avatarFallback: _oldFallback, teamImage: _oldTeamImage, ...rest } = member
        return {
          ...rest,
          ...(fresh.avatarRef === undefined ? {} : { avatarRef: fresh.avatarRef }),
          ...(fresh.avatarFallback === undefined ? {} : { avatarFallback: fresh.avatarFallback }),
          ...(fresh.teamImage === undefined ? {} : { teamImage: fresh.teamImage }),
        }
      }))
    }).catch(caught => {
      if (controller.signal.aborted || activeController.current !== parent) return
      if (isTeamAccessDeniedError(caught)) {
        callbacksRef.current.onAccessRevoked(teamKey)
        return
      }
      if (isTeamSnapshotStaleError(caught)) {
        rebuildFromFirstPage()
      }
      // Ordinary avatar lookup failures must never disrupt already-authorized membership.
    }).finally(() => {
      if (avatarRequests.current.get(key) === controller) avatarRequests.current.delete(key)
    })
  }, [rebuildFromFirstPage, teamKey, teamRef])

  useEffect(() => {
    abortAvatarRequests()
    setItems([])
    setTotalCount(undefined)
    setHasMore(false)
    setNextCursor(undefined)
    setError(undefined)
    setLoadingMore(false)
    seenCursors.current.clear()
    revisionRef.current = undefined
    const controller = new AbortController()
    activeController.current = controller
    setLoading(true)
    void callArkme<TeamMembers>('team.app.members', { teamRef, limit: 50, avatarMode: 'deferred' }, controller.signal).then(page => {
      if (controller.signal.aborted) return
      revisionRef.current = page.membershipRevision
      setItems(page.items)
      setTotalCount(page.totalCount)
      setHasMore(page.hasMore && typeof page.nextPageCursor === 'string' && page.nextPageCursor !== '')
      setNextCursor(page.nextPageCursor)
      callbacksRef.current.onCountChange(teamKey, page.totalCount)
      if (page.avatarState === 'pending' || page.avatarState === 'unavailable') hydrateAvatars()
    }).catch(caught => {
      if (controller.signal.aborted) return
      if (isTeamAccessDeniedError(caught)) {
        callbacksRef.current.onAccessRevoked(teamKey)
        return
      }
      setError(caught instanceof Error && caught.message.trim() !== '' ? caught.message : tr('团队成员加载失败'))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => {
      controller.abort()
      abortAvatarRequests()
      if (activeController.current === controller) activeController.current = undefined
    }
  }, [accountKey, teamKey, teamRef, attempt, abortAvatarRequests, hydrateAvatars])

  const loadMore = () => {
    const controller = activeController.current
    if (!controller || controller.signal.aborted || !nextCursor || loadingMore || loading || seenCursors.current.has(nextCursor)) return
    const cursor = nextCursor
    seenCursors.current.add(cursor)
    setLoadingMore(true)
    setError(undefined)
    void callArkme<TeamMembers>('team.app.members', { teamRef, limit: 50, avatarMode: 'deferred', pageCursor: cursor }, controller.signal).then(page => {
      if (controller.signal.aborted || activeController.current !== controller) return
      if (page.hasMore && (!page.nextPageCursor || seenCursors.current.has(page.nextPageCursor))) {
        throw new Error(tr('团队成员分页未前进'))
      }
      if (page.membershipRevision !== undefined) revisionRef.current = page.membershipRevision
      setItems(current => {
        const byKey = new Map(current.map(member => [member.key, member]))
        for (const member of page.items) byKey.set(member.key, member)
        return [...byKey.values()]
      })
      setTotalCount(page.totalCount)
      setHasMore(page.hasMore && typeof page.nextPageCursor === 'string' && page.nextPageCursor !== '')
      setNextCursor(page.nextPageCursor)
      callbacksRef.current.onCountChange(teamKey, page.totalCount)
      if (page.avatarState === 'pending' || page.avatarState === 'unavailable') hydrateAvatars(cursor)
    }).catch(caught => {
      if (controller.signal.aborted || activeController.current !== controller) return
      if (isTeamAccessDeniedError(caught)) {
        callbacksRef.current.onAccessRevoked(teamKey)
        return
      }
      if (isTeamSnapshotStaleError(caught)) {
        // 名单快照代次变化后旧游标永久失效，清空旧列表与人数并从首屏重建。
        rebuildFromFirstPage()
        return
      }
      seenCursors.current.delete(cursor)
      setError(caught instanceof Error && caught.message.trim() !== '' ? caught.message : tr('团队成员加载失败'))
    }).finally(() => {
      if (!controller.signal.aborted && activeController.current === controller) setLoadingMore(false)
    })
  }

  const subtitleStyle: CSSProperties = {
    display: 'block',
    minHeight: flat ? 16 : 15,
    fontSize: flat ? 12 : 11,
    lineHeight: flat ? '16px' : '15px',
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }

  return <div data-arkme-group-team-members={teamKey} data-arkme-group-team-members-flat={flat ? 'true' : undefined} style={flat ? undefined : { paddingBottom: 4 }}>
    {loading && items.length === 0 && <div style={flat ? styles.loading : { ...styles.loading, padding: '6px 12px 6px 42px', textAlign: 'left' }}>{tr('正在读取团队成员…')}</div>}
    {error !== undefined && <button type="button" role="alert" style={flat ? styles.restrictionRetry : { ...styles.restrictionRetry, paddingLeft: 42, textAlign: 'left' }}
      onClick={() => { if (nextCursor && items.length > 0) loadMore(); else setAttempt(n => n + 1) }}>
      {error}{tr('，点击重试')}
    </button>}
    {items.map(member => {
      const badge = teamRoleBadge(member.role)
      return <div key={member.key} data-arkme-group-team-member-row style={flat
        ? { ...styles.memberRow, cursor: 'default' }
        : { ...styles.memberRow, padding: '7px 6px 7px 34px', cursor: 'default' }}>
        <ArkmeUserAvatar size={flat ? 32 : 26}
          {...(member.teamImage !== undefined
            ? { avatarRef: member.teamImage.ref, imageKey: member.teamImage.key, imagePort: teamAvatarImages }
            : { avatarRef: member.avatarRef })}
          {...(member.avatarFallback === undefined ? {} : { fallback: member.avatarFallback })}
          label={member.displayName} lazy />
        <span style={{ minWidth: 0, ...styles.memberMain }}>
          <span style={styles.memberNameLine}>
            <span style={flat ? styles.memberName : { ...styles.memberName, fontSize: 13 }}>{member.displayName}{member.isMe ? tr('（我）') : ''}</span>
            {badge !== '' && <span style={styles.badge}>{badge}</span>}
          </span>
          {member.jotmoId && <span style={subtitleStyle} title={`@${member.jotmoId}`}>@{member.jotmoId}</span>}
        </span>
      </div>
    })}
    {hasMore && !loading && <button type="button" disabled={loadingMore} style={{
      display: 'block', width: '100%', border: 0, background: 'transparent',
      padding: flat ? '8px 6px' : '6px 12px 6px 42px', textAlign: flat ? 'center' : 'left',
      fontSize: 12, color: arkmeTheme.accent, cursor: loadingMore ? 'default' : 'pointer',
    }} onClick={loadMore}>
      {loadingMore ? tr('正在加载…') : totalCount !== undefined ? tr('加载更多（已显示 {v0}/{v1}）', { v0: items.length, v1: totalCount }) : tr('加载更多')}
    </button>}
  </div>
}

export function GroupTeamsSection({
  accountKey,
  source,
  teams,
  canManage,
  leaveAvailable,
  ready,
  refresh,
  styles,
  personalMemberCount,
  onTeamMemberCountChange,
}: {
  accountKey: string
  source: ArkmeSourceItem
  teams: TeamGroupParticipant[]
  canManage: boolean
  leaveAvailable: boolean
  ready: boolean
  refresh(): void
  styles: TeamStyles
  personalMemberCount?: number | undefined
  onTeamMemberCountChange?: ((teamKey: string, count: number | undefined) => void) | undefined
}) {
  useArkmeLocale()
  const [menu, setMenu] = useState('')
  const [publicTeam, setPublicTeam] = useState<TeamGroupParticipant>()
  const [target, setTarget] = useState<Target>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [approvals, setApprovals] = useState<TeamGroupApproval[]>([])
  const [approvalError, setApprovalError] = useState('')
  const [approvalLoading, setApprovalLoading] = useState(false)
  const [attempt, retry] = useState(0)
  const [myTeams, setMyTeams] = useState<ArkmeTeam[]>([])
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [revokedKeys, setRevokedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [memberCounts, setMemberCounts] = useState<Readonly<Record<string, number>>>({})
  const autoExpandedRef = useRef<Set<string>>(new Set())
  const lifecycle = useRef<AbortController>()
  const onCountPropRef = useRef(onTeamMemberCountChange)
  onCountPropRef.current = onTeamMemberCountChange

  const reportCount = useCallback((teamKey: string, count: number | undefined) => {
    setMemberCounts(current => {
      if (count === undefined) {
        if (!(teamKey in current)) return current
        const next = { ...current }
        delete next[teamKey]
        return next
      }
      if (current[teamKey] === count) return current
      return { ...current, [teamKey]: count }
    })
    onCountPropRef.current?.(teamKey, count)
  }, [])

  const handleAccessRevoked = useCallback((teamKey: string) => {
    setRevokedKeys(current => {
      const next = new Set(current)
      next.add(teamKey)
      return next
    })
    setExpandedKeys(current => {
      if (!current.has(teamKey)) return current
      const next = new Set(current)
      next.delete(teamKey)
      return next
    })
    reportCount(teamKey, undefined)
  }, [reportCount])

  useEffect(() => {
    const current = new AbortController()
    lifecycle.current = current
    setMenu('')
    setPublicTeam(undefined)
    setTarget(undefined)
    setError('')
    setBusy(false)
    setMyTeams([])
    setExpandedKeys(new Set())
    setRevokedKeys(new Set())
    setMemberCounts({})
    autoExpandedRef.current.clear()
    return () => current.abort()
  }, [accountKey, source.sourceKey])

  // Load current user's own teams once per drawer scope so we only expose expand/member-roster for authorized teams.
  const hasTeams = ready && teams.length > 0
  useEffect(() => {
    if (!hasTeams) {
      setMyTeams([])
      return
    }
    const controller = new AbortController()
    void callArkme<ArkmeTeam[]>('team.app.teams', {}, controller.signal).then(result => {
      if (!controller.signal.aborted) setMyTeams(Array.isArray(result) ? result : [])
    }).catch(() => {
      if (!controller.signal.aborted) setMyTeams([])
    })
    return () => controller.abort()
  }, [accountKey, source.sourceKey, hasTeams])

  const resolveMyTeam = useCallback((team: TeamGroupParticipant): ArkmeTeam | undefined => {
    if (revokedKeys.has(team.key)) return undefined
    if (team.teamKey) {
      const byKey = myTeams.filter(candidate => candidate.key === team.teamKey)
      return byKey.length === 1 ? byKey[0] : undefined
    }
    if (!team.jotmoId) return undefined
    const matches = myTeams.filter(candidate => candidate.jotmoId === team.jotmoId)
    return matches.length === 1 ? matches[0] : undefined
  }, [myTeams, revokedKeys])

  // In a pure team group with a single authorized team, expand immediately so colleagues & count are visible without an extra click.
  useEffect(() => {
    if (!ready || personalMemberCount !== 0 || teams.length !== 1) return
    const soleTeam = teams[0]!
    if (!resolveMyTeam(soleTeam)) return
    const autoKey = `${accountKey}:${source.sourceKey ?? source.sourceRef}:${soleTeam.key}`
    if (autoExpandedRef.current.has(autoKey)) return
    autoExpandedRef.current.add(autoKey)
    setExpandedKeys(current => {
      if (current.has(soleTeam.key)) return current
      const next = new Set(current)
      next.add(soleTeam.key)
      return next
    })
  }, [accountKey, personalMemberCount, ready, resolveMyTeam, source.sourceKey, source.sourceRef, teams])

  useEffect(() => {
    setApprovals([])
    setApprovalError('')
    if (!ready || !canManage) return
    const controller = new AbortController()
    setApprovalLoading(true)
    void (async () => {
      const rows: TeamGroupApproval[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await callArkme<TeamGroupPage<TeamGroupApproval>>('team.app.group.approvals', { expectedAccountKey: accountKey, sourceRef: source.sourceRef, ...(cursor ? { cursor } : {}) }, controller.signal)
        if (!Array.isArray(page.items) || page.hasMore && (!page.nextCursor || seen.has(page.nextCursor))) throw new Error('审批列表分页未前进')
        rows.push(...page.items)
        cursor = page.hasMore ? page.nextCursor : undefined
        if (cursor) seen.add(cursor)
      } while (cursor)
      if (!controller.signal.aborted) setApprovals(rows)
    })().catch(e => { if (!controller.signal.aborted) setApprovalError(e instanceof Error ? e.message : tr('审批列表加载失败')) }).finally(() => { if (!controller.signal.aborted) setApprovalLoading(false) })
    return () => controller.abort()
  }, [accountKey, source.sourceKey, source.sourceRef, ready, canManage, attempt])

  const choose = (value: Target) => { setMenu(''); setError(''); setTarget(value) }
  const toggleExpand = (teamKey: string) => {
    setExpandedKeys(current => {
      const next = new Set(current)
      if (next.has(teamKey)) next.delete(teamKey)
      else next.add(teamKey)
      return next
    })
  }
  const execute = async () => {
    if (!target || busy || !lifecycle.current) return
    const signal = lifecycle.current.signal
    setBusy(true)
    setError('')
    try {
      const retained = retainTeamGroupCommand(localStorage, accountKey, source.sourceKey ?? source.sourceRef, target.key, { action: target.action, sourceRef: source.sourceRef, teamRef: target.teamRef, expectedRevision: target.revision, ...(target.admissionRef ? { admissionRef: target.admissionRef } : {}) })
      const recovered = retained.recovered ? await callArkme<TeamGroupCommandResult>('team.app.group.status', { requestUid: retained.command.requestUid, expectedAccountKey: accountKey }, signal) : undefined
      const result = recovered && recovered.state !== 'not_found' ? recovered : await callArkme<TeamGroupCommandResult>('team.app.group.command', { ...retained.command, expectedAccountKey: accountKey }, signal)
      signal.throwIfAborted()
      const expected: Record<string, string> = { leave: 'left', remove: 'removed', approve: 'joined', reject: 'rejected', invite: 'invited', accept_invite: 'joined', decline_invite: 'rejected' }
      if (result.state !== expected[target.action]) throw new Error(tr('操作结果尚未确认，请使用原操作重试'))
      localStorage.removeItem(retained.key)
      setTarget(undefined)
      arkmeInterwovenInvalidation.invalidate(source.sourceKey ?? source.sourceRef, undefined, false, 'team-group-command')
      refresh()
      retry(n => n + 1)
      invalidateTeamWorkspace(accountKey, source.canonicalChatSourceKey)
    } catch (e) { if (!signal.aborted) setError(e instanceof Error ? e.message : tr('操作失败，请重试')) }
    finally { if (!signal.aborted) setBusy(false) }
  }
  const label = target?.action === 'leave' ? tr('退出群聊') : target?.action === 'remove' ? tr('移出群聊') : target?.action === 'approve' ? tr('同意入群') : tr('拒绝入群')
  const soleTeam = ready && personalMemberCount === 0 && teams.length === 1 ? teams[0] : undefined
  const soleMyTeam = soleTeam ? resolveMyTeam(soleTeam) : undefined
  const flatSingleOwnTeam = soleTeam !== undefined && soleMyTeam !== undefined
    && !(leaveAvailable && !soleTeam.isOwner && soleTeam.canLeave)
    && !(canManage && !soleTeam.isOwner)
  const teamSubtitleStyle: CSSProperties = {
    display: 'block',
    minHeight: 16,
    fontSize: 12,
    lineHeight: '16px',
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }
  return <>
    {flatSingleOwnTeam ? <>
      <ExpandableTeamMembers accountKey={accountKey} teamKey={soleTeam.key} teamRef={soleMyTeam.teamRef} styles={styles} flat onCountChange={reportCount} onAccessRevoked={handleAccessRevoked} />
      <button type="button" data-arkme-feedback="neutral" data-arkme-group-team-card-button aria-label={tr('查看{v0}的团队资料', { v0: soleTeam.name })}
        style={{
          display: 'block', width: '100%', border: 0, background: 'transparent', borderRadius: 6,
          padding: '8px 6px', fontSize: 12, color: arkmeTheme.secondary, cursor: 'pointer', textAlign: 'center',
        }}
        onClick={() => setPublicTeam(soleTeam)}>
        {tr('团队资料')}
      </button>
    </> : teams.map(team => {
      const myTeam = resolveMyTeam(team)
      const isExpanded = myTeam !== undefined && expandedKeys.has(team.key)
      const loadedCount = myTeam !== undefined ? memberCounts[team.key] : undefined
      return <div key={team.key}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {myTeam ? <>
            <button type="button" data-arkme-feedback="neutral" data-arkme-group-team-row data-arkme-group-team-expandable="true" aria-expanded={isExpanded}
              style={{ ...styles.memberRow, flex: 1, minWidth: 0 }} onClick={() => toggleExpand(team.key)}>
              <ArkmeTeamAvatar name={team.name} size={32} />
              <span style={{ minWidth: 0, ...styles.memberMain }}>
                <span style={styles.memberNameLine}>
                  <span style={styles.memberName}>{team.name}</span>
                  <span style={styles.badge}>{tr(team.isOwner ? '团队群主' : '团队')}</span>
                  <ChevronIcon expanded={isExpanded} />
                </span>
                <span style={teamSubtitleStyle} title={`@${team.jotmoId}`}>
                  @{team.jotmoId}{loadedCount !== undefined ? ` · ${tr('{v0}人', { v0: loadedCount })}` : ''}
                </span>
              </span>
            </button>
            <button type="button" data-arkme-feedback="neutral" data-arkme-group-team-card-button aria-label={tr('查看{v0}的团队资料', { v0: team.name })}
              style={{ flex: 'none', border: 0, background: 'transparent', borderRadius: 6, padding: '4px 6px', fontSize: 12, color: arkmeTheme.secondary, cursor: 'pointer', whiteSpace: 'nowrap' }}
              onClick={() => setPublicTeam(team)}>
              {tr('资料')}
            </button>
          </> : <button type="button" data-arkme-feedback="neutral" data-arkme-group-team-row style={{ ...styles.memberRow, flex: 1, minWidth: 0 }} onClick={() => setPublicTeam(team)}>
            <ArkmeTeamAvatar name={team.name} size={32} />
            <span style={{ minWidth: 0, ...styles.memberMain }}>
              <span style={styles.memberNameLine}>
                <span style={styles.memberName}>{team.name}</span>
                <span style={styles.badge}>{tr(team.isOwner ? '团队群主' : '团队')}</span>
              </span>
              <span style={teamSubtitleStyle} title={`@${team.jotmoId}`}>@{team.jotmoId}</span>
            </span>
          </button>}
          {!team.isOwner && (canManage || leaveAvailable && team.canLeave) && <ArkmeDshRowActionsMenu open={menu === team.key} label={tr('{v0}的团队操作', { v0: team.name })} onToggle={() => setMenu(menu === team.key ? '' : team.key)} onClose={() => setMenu('')}
            items={[...(leaveAvailable && team.canLeave ? [{ id: 'leave', label: tr('团队退出群聊') }] : []), ...(canManage ? [{ id: 'remove', label: tr('将团队移出群聊') }] : [])]}
            onSelect={action => choose({ ...team, action: action as 'leave' | 'remove' })} />}
        </div>
        {isExpanded && <ExpandableTeamMembers accountKey={accountKey} teamKey={team.key} teamRef={myTeam.teamRef} styles={styles} onCountChange={reportCount} onAccessRevoked={handleAccessRevoked} />}
      </div>
    })}
    {ready && !leaveAvailable && <button type="button" style={styles.restrictionRetry} onClick={refresh}>{tr('团队操作资格暂时无法确认，点击重试')}</button>}
    {ready && canManage && <div aria-label={tr('团队入群审批')}>
      {approvalLoading && <div style={styles.loading}>{tr('正在读取团队申请…')}</div>}
      {approvalError && <button type="button" role="alert" style={styles.restrictionRetry} onClick={() => retry(n => n + 1)}>{approvalError}{tr('，点击重试')}</button>}
      {approvals.map(approval => <div key={approval.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', fontSize: 13 }}><span style={{ flex: 1, minWidth: 0 }}>{approval.name}{tr('申请入群')}</span>
        <button type="button" onClick={() => choose({ ...approval, action: 'approve' })}>{tr('同意')}</button><button type="button" onClick={() => choose({ ...approval, action: 'reject' })}>{tr('拒绝')}</button>
      </div>)}
    </div>}
    {publicTeam && <TeamPublicCardDialog accountKey={accountKey} jotmoId={publicTeam.jotmoId} teamRef={publicTeam.teamRef} onClose={() => setPublicTeam(undefined)} />}
    {target && <ArkmeConfirmDialog titleId="arkme-team-group-command" title={tr('{v0}？', { v0: label })} description={target.action === 'leave' || target.action === 'remove' ? tr('「{v0}」的同事将无法继续通过该团队查看或回复本群消息。', { v0: target.name }) : tr('处理「{v0}」的入群申请。', { v0: target.name })} error={error} busy={busy} confirmLabel={label} busyLabel={tr('正在处理…')} onClose={() => { if (!busy) setTarget(undefined) }} onConfirm={() => { void execute() }} />}
  </>
}
