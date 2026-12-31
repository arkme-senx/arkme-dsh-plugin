import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { handleMiniAppInstalledOrGranted } from '../common-groups-miniapp-config.js'
import { tr } from '../locale.js'
import type {
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRulesResult,
} from '../../miniapp-notification-contract.js'
import type { DesktopMiniAppSessionSummary } from '../../miniapps/desktop-runtime.js'
import type { ArkmeTeam } from '../../types.js'
import {
  buildLegacyGrantsSubmission,
  buildSingleCardGrantsSubmission,
  resolveInheritedTeamRefs,
} from './miniapp-player-grant-actions.js'
import {
  PUBLISHED_MINIAPP_ID_RE,
  buildInitialSelectedGrants,
  clampTeamIntakeDependentsToRead,
  isTeamRangeGrantScope,
  type SelectedGrantEntry,
} from './miniapp-player-helpers.js'

export interface UseMiniAppGrantsAndRulesOptions {
  initialSession: DesktopMiniAppSessionSummary
  activeSession: DesktopMiniAppSessionSummary
  activeSessionIdRef: MutableRefObject<string>
  resolvedAccountKey: string
  settingsOpen: boolean
  setActiveSession: Dispatch<SetStateAction<DesktopMiniAppSessionSummary>>
  postReplyToIframe: (reply: Record<string, unknown>, targetSessionId?: string) => void
  onRefreshCapabilities: () => void
}

export function useMiniAppGrantsAndRules({
  initialSession,
  activeSession,
  activeSessionIdRef,
  resolvedAccountKey,
  settingsOpen,
  setActiveSession,
  postReplyToIframe,
  onRefreshCapabilities,
}: UseMiniAppGrantsAndRulesOptions) {
  const [grantBusy, setGrantBusy] = useState(false)
  const [grantError, setGrantError] = useState('')
  const [rulesLoading, setRulesLoading] = useState(false)
  const [rulesError, setRulesError] = useState('')
  const [rulesData, setRulesData] = useState<ArkmeMiniAppNotificationRulesResult>()
  const [ruleBusyKey, setRuleBusyKey] = useState<string>()
  const [selectedGrants, setSelectedGrants] = useState<Record<string, SelectedGrantEntry>>(
    () => buildInitialSelectedGrants(initialSession),
  )
  const [availableTeams, setAvailableTeams] = useState<ArkmeTeam[]>([])
  const [teamsLoading, setTeamsLoading] = useState(false)
  const [teamsError, setTeamsError] = useState('')
  const [settingsTeamDirty, setSettingsTeamDirty] = useState(false)

  const rulesRequestSeqRef = useRef(0)
  const rulesAbortRef = useRef<AbortController | null>(null)
  const teamsRequestSeqRef = useRef(0)
  const teamsAbortRef = useRef<AbortController | null>(null)
  const manuallyEditedTeamScopesRef = useRef<Set<string>>(new Set())

  const resetForSessionSwitch = useCallback(() => {
    setGrantError('')
    setGrantBusy(false)
    rulesRequestSeqRef.current += 1
    rulesAbortRef.current?.abort()
    rulesAbortRef.current = null
    setRulesLoading(false)
    setRulesData(undefined)
    setRulesError('')
    teamsRequestSeqRef.current += 1
    teamsAbortRef.current?.abort()
    teamsAbortRef.current = null
    setAvailableTeams([])
    setTeamsLoading(false)
    setTeamsError('')
    manuallyEditedTeamScopesRef.current = new Set()
    setSettingsTeamDirty(false)
  }, [])

  const declaresNotification = activeSession.permissions.some((p) => p.scope === 'notification:send')
  const declaresActivityWrite = activeSession.permissions.some((p) => p.scope === 'activity:write')
  const isPublishedMiniApp = PUBLISHED_MINIAPP_ID_RE.test(activeSession.extensionId)

  const loadNotificationRules = useCallback(async () => {
    if (!declaresNotification || !isPublishedMiniApp) return
    const callSessionId = activeSessionIdRef.current
    const requestSeq = ++rulesRequestSeqRef.current
    rulesAbortRef.current?.abort()
    const controller = new AbortController()
    rulesAbortRef.current = controller
    setRulesLoading(true)
    setRulesError('')
    try {
      const result = await callArkme<ArkmeMiniAppNotificationRulesResult>(
        'miniapps.notifications.rules.list',
        { extensionId: activeSession.extensionId },
        controller.signal,
      )
      if (controller.signal.aborted || rulesRequestSeqRef.current !== requestSeq || activeSessionIdRef.current !== callSessionId) return
      setRulesData(result)
    } catch (err) {
      if (controller.signal.aborted || rulesRequestSeqRef.current !== requestSeq || activeSessionIdRef.current !== callSessionId) return
      setRulesError(err instanceof Error ? err.message : tr('无法加载提醒规则'))
    } finally {
      if (rulesRequestSeqRef.current === requestSeq && activeSessionIdRef.current === callSessionId) {
        if (rulesAbortRef.current === controller) rulesAbortRef.current = null
        setRulesLoading(false)
      }
    }
  }, [activeSession.extensionId, activeSessionIdRef, declaresNotification, isPublishedMiniApp])

  useEffect(() => {
    if (settingsOpen && declaresNotification && isPublishedMiniApp) void loadNotificationRules()
    return () => { rulesRequestSeqRef.current += 1; rulesAbortRef.current?.abort(); rulesAbortRef.current = null }
  }, [settingsOpen, declaresNotification, isPublishedMiniApp, loadNotificationRules])

  const hasTeamRangeScope = useMemo(
    () => activeSession.permissions.some((p) => isTeamRangeGrantScope(p.scope)),
    [activeSession.permissions],
  )
  const hasExistingSelectedTeamsGrant = useMemo(
    () => activeSession.grantedPermissions.some((g) => isTeamRangeGrantScope(g.scope) && g.range === 'selected_teams'),
    [activeSession.grantedPermissions],
  )

  const loadAvailableTeams = useCallback(async () => {
    if (!hasTeamRangeScope) return
    const callSessionId = activeSessionIdRef.current
    teamsRequestSeqRef.current += 1
    const requestSeq = teamsRequestSeqRef.current
    teamsAbortRef.current?.abort()
    const controller = new AbortController()
    teamsAbortRef.current = controller
    setTeamsLoading(true)
    setTeamsError('')
    try {
      const rawTeams = await callArkme<ArkmeTeam[]>('team.app.teams', {}, controller.signal)
      if (controller.signal.aborted || teamsRequestSeqRef.current !== requestSeq || activeSessionIdRef.current !== callSessionId) return
      const teams = Array.isArray(rawTeams)
        ? rawTeams.filter((t): t is ArkmeTeam => Boolean(t && typeof t.teamRef === 'string' && t.teamRef.trim() !== ''))
        : []
      setAvailableTeams(teams)
      if (hasExistingSelectedTeamsGrant && teams.length > 0) {
        try {
          const projected = await callArkme<{ grantedTeamRefsByScope?: Record<string, string[]> }>(
            'miniapps.desktop.grant-teams',
            { sessionId: callSessionId, teamRefs: teams.map((t) => t.teamRef) },
            controller.signal,
          )
          if (controller.signal.aborted || teamsRequestSeqRef.current !== requestSeq || activeSessionIdRef.current !== callSessionId) return
          const byScope = projected?.grantedTeamRefsByScope
          if (byScope && typeof byScope === 'object') {
            setSelectedGrants((prev) => {
              let changed = false
              const next: Record<string, SelectedGrantEntry> = { ...prev }
              for (const [scope, refs] of Object.entries(byScope)) {
                if (!isTeamRangeGrantScope(scope) || !Array.isArray(refs) || refs.length === 0) continue
                if (manuallyEditedTeamScopesRef.current.has(scope)) continue
                const current = next[scope]
                if (!current || current.range !== 'selected_teams' || (current.allowedTeamRefs?.length ?? 0) > 0) continue
                next[scope] = { ...current, allowedTeamRefs: [...refs] }
                changed = true
              }
              return changed ? next : prev
            })
          }
        } catch {
          // Graceful fallback when host helper is unavailable in standalone unit tests
        }
      }
    } catch (err) {
      if (controller.signal.aborted || teamsRequestSeqRef.current !== requestSeq || activeSessionIdRef.current !== callSessionId) return
      setTeamsError(err instanceof Error ? err.message : tr('无法加载团队列表'))
    } finally {
      if (teamsRequestSeqRef.current === requestSeq && activeSessionIdRef.current === callSessionId) {
        if (teamsAbortRef.current === controller) teamsAbortRef.current = null
        setTeamsLoading(false)
      }
    }
  }, [activeSessionIdRef, hasExistingSelectedTeamsGrant, hasTeamRangeScope])

  useEffect(() => {
    const showTeamControls = hasTeamRangeScope && ((!activeSession.grantsConfirmed && activeSession.permissions.length > 0) || settingsOpen)
    if (showTeamControls) void loadAvailableTeams()
    return () => { teamsRequestSeqRef.current += 1; teamsAbortRef.current?.abort(); teamsAbortRef.current = null }
  }, [hasTeamRangeScope, activeSession.grantsConfirmed, activeSession.permissions.length, activeSession.sessionId, settingsOpen, loadAvailableTeams])

  const hasIncompleteTeamSelection = useMemo(() => (
    activeSession.permissions.some((p) => {
      if (!isTeamRangeGrantScope(p.scope)) return false
      const state = selectedGrants[p.scope]
      const enabled = p.required || state?.enabled === true
      if (!enabled) return false
      const range = state?.range ?? (p.default_range === 'all' ? 'all' : 'selected_teams')
      return range === 'selected_teams' && (state?.allowedTeamRefs?.length ?? 0) === 0
    })
  ), [activeSession.permissions, selectedGrants])

  const handleTeamRangeChange = (scope: string, nextRange: 'selected_teams' | 'all', inSettings = false) => {
    setGrantError('')
    if (inSettings) setSettingsTeamDirty(true)
    setSelectedGrants((prev) => {
      const current = prev[scope] ?? { enabled: true, range: nextRange }
      if (nextRange === 'selected_teams') {
        const inheritedRefs = resolveInheritedTeamRefs(scope, activeSession, prev)
        return clampTeamIntakeDependentsToRead({ ...prev, [scope]: { ...current, range: 'selected_teams', allowedTeamRefs: inheritedRefs } })
      }
      const { allowedTeamRefs: _omit, ...rest } = current
      const next: Record<string, SelectedGrantEntry> = { ...prev, [scope]: { ...rest, range: 'all' } }
      if (scope === 'team_intake:write' || scope === 'team_intake:manage') {
        const readEntry = next['team_intake:read']
        if (readEntry?.range === 'selected_teams') {
          const { allowedTeamRefs: _omitRead, ...readRest } = readEntry
          next['team_intake:read'] = { ...readRest, enabled: true, range: 'all' }
        }
      }
      return clampTeamIntakeDependentsToRead(next)
    })
  }

  const handleToggleTeamOption = (scope: string, teamRef: string, checked: boolean, inSettings = false) => {
    setGrantError('')
    if (inSettings) setSettingsTeamDirty(true)
    manuallyEditedTeamScopesRef.current.add(scope)
    setSelectedGrants((prev) => {
      const current = prev[scope] ?? { enabled: true, range: 'selected_teams', allowedTeamRefs: [] }
      const prevRefs = current.allowedTeamRefs ?? []
      const nextRefs = checked ? (prevRefs.includes(teamRef) ? prevRefs : [...prevRefs, teamRef]) : prevRefs.filter((r) => r !== teamRef)
      const next: Record<string, SelectedGrantEntry> = { ...prev, [scope]: { ...current, range: 'selected_teams', allowedTeamRefs: nextRefs } }
      for (const otherPerm of activeSession.permissions) {
        if (!isTeamRangeGrantScope(otherPerm.scope) || otherPerm.scope === scope) continue
        if (manuallyEditedTeamScopesRef.current.has(otherPerm.scope)) continue
        const other = next[otherPerm.scope]
        if (other?.range === 'selected_teams') next[otherPerm.scope] = { ...other, allowedTeamRefs: [...nextRefs] }
      }
      if (checked && (scope === 'team_intake:write' || scope === 'team_intake:manage')) {
        const readEntry = next['team_intake:read']
        if (readEntry?.range === 'selected_teams') {
          const readRefs = readEntry.allowedTeamRefs ?? []
          if (!readRefs.includes(teamRef)) next['team_intake:read'] = { ...readEntry, allowedTeamRefs: [...readRefs, teamRef] }
        }
      }
      return clampTeamIntakeDependentsToRead(next)
    })
  }

  const applyGrantUpdate = async (
    payload: Record<string, unknown>,
    callSessionId: string,
    opts?: { refreshCapabilities?: boolean; notifyInstalled?: boolean; fallbackError?: string },
  ) => {
    setGrantBusy(true)
    try {
      const updated = await callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.grant', payload)
      if (activeSessionIdRef.current !== callSessionId) return undefined
      setActiveSession(updated)
      setSelectedGrants(buildInitialSelectedGrants(updated))
      setSettingsTeamDirty(false)
      if (opts?.notifyInstalled) handleMiniAppInstalledOrGranted(updated.extensionId, resolvedAccountKey)
      if (opts?.refreshCapabilities) onRefreshCapabilities()
      return updated
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return undefined
      const errObj = err as { status?: unknown; httpStatus?: unknown; body?: { code?: unknown; reason?: unknown } } | null
      const errCode = typeof errObj?.body?.code === 'string' ? errObj.body.code : ''
      const errReason = typeof errObj?.body?.reason === 'string' ? errObj.body.reason : ''
      const isConflict = errObj?.status === 409
        || errObj?.httpStatus === 409
        || errCode === 'miniapp-grant-conflict'
        || errCode === 'grant_conflict'
        || errReason === 'grant_conflict'
      if (isConflict) {
        try {
          const refreshed = await callArkme<DesktopMiniAppSessionSummary | null>('miniapps.desktop.latest', { sessionId: callSessionId })
          if (activeSessionIdRef.current !== callSessionId) return undefined
          if (refreshed && refreshed.sessionId === callSessionId) {
            let nextSession = refreshed
            if (refreshed.permissions.some((p) => isTeamRangeGrantScope(p.scope))) {
              try {
                const projection = await callArkme<{
                  grantedTeamRefsByScope?: Record<string, string[]>
                }>('miniapps.desktop.grant-teams', { sessionId: callSessionId })
                if (activeSessionIdRef.current !== callSessionId) return undefined
                if (projection?.grantedTeamRefsByScope) {
                  nextSession = {
                    ...refreshed,
                    grantedPermissions: refreshed.grantedPermissions.map((g) => {
                      const refs = projection.grantedTeamRefsByScope?.[g.scope]
                      return refs ? { ...g, allowedTeamRefs: refs, allowedTeamCount: refs.length } : g
                    }),
                  }
                }
              } catch { /* keep refreshed session summary even if team projection is temporarily unavailable */ }
            }
            setActiveSession(nextSession)
            setSelectedGrants(buildInitialSelectedGrants(nextSession))
            setSettingsTeamDirty(false)
            manuallyEditedTeamScopesRef.current = new Set()
          }
        } catch { /* preserve conflict error message */ }
      }
      setGrantError(err instanceof Error ? err.message : (opts?.fallbackError ?? tr('权限更新失败')))
      return undefined
    } finally {
      if (activeSessionIdRef.current === callSessionId) setGrantBusy(false)
    }
  }

  const handleTogglePermissionInSettings = async (scope: string, enabled: boolean) => {
    const callSessionId = activeSessionIdRef.current
    setGrantError('')
    if (enabled && isTeamRangeGrantScope(scope)) {
      const state = selectedGrants[scope]
      const targetRange = state?.range ?? (activeSession.permissions.find((p) => p.scope === scope)?.default_range === 'all' ? 'all' : 'selected_teams')
      if (targetRange === 'selected_teams') {
        const refs = resolveInheritedTeamRefs(scope, activeSession, selectedGrants)
        if (refs.length === 0) {
          setSelectedGrants((prev) => ({ ...prev, [scope]: { enabled: true, range: 'selected_teams', allowedTeamRefs: [] } }))
          setSettingsTeamDirty(true)
          return
        }
        await applyGrantUpdate(
          {
            sessionId: callSessionId,
            toggle: { scope, enabled: true, range: 'selected_teams', allowedTeamRefs: refs },
            ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
          },
          callSessionId,
          { refreshCapabilities: true },
        )
        return
      }
      await applyGrantUpdate(
        {
          sessionId: callSessionId,
          toggle: { scope, enabled: true, range: 'all' },
          ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
        },
        callSessionId,
        { refreshCapabilities: true },
      )
      return
    }
    const updated = await applyGrantUpdate({ sessionId: callSessionId, toggle: { scope, enabled } }, callSessionId)
    if (!updated) return
    postReplyToIframe({
      v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed',
      params: {
        granted_permissions: updated.grantedPermissions.map((g) => g.scope),
        grants: updated.grantedPermissions.map(({ allowedTeamRefs: _r, allowedTeamCount: _c, ...rest }) => rest),
      },
    }, callSessionId)
    if (scope === 'notification:send' && isPublishedMiniApp) void loadNotificationRules()
  }

  const handleRuleAction = async (
    action: 'toggle' | 'delete',
    rule: ArkmeMiniAppNotificationRule,
    enabled?: boolean,
  ) => {
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated') return
    const callSessionId = activeSessionIdRef.current
    setRuleBusyKey(rule.ruleKey)
    setRulesError('')
    try {
      await callArkme(
        action === 'toggle' ? 'miniapps.notifications.rules.toggle' : 'miniapps.notifications.rules.delete',
        {
          accountKey: `${auth.environment}:${auth.userId}`,
          extensionId: rule.extensionId,
          installationId: rule.installationId,
          ruleKey: rule.ruleKey,
          ...(action === 'toggle' ? { enabled } : {}),
        },
      )
      if (activeSessionIdRef.current !== callSessionId) return
      await loadNotificationRules()
    } catch (err) {
      if (activeSessionIdRef.current !== callSessionId) return
      setRulesError(err instanceof Error ? err.message : tr(action === 'toggle' ? '切换提醒规则失败' : '删除提醒规则失败'))
    } finally {
      if (activeSessionIdRef.current === callSessionId) setRuleBusyKey(undefined)
    }
  }

  const handleConfirmGrants = async () => {
    const callSessionId = activeSessionIdRef.current
    if (hasIncompleteTeamSelection) { setGrantError(tr('请为每个「指定团队」权限至少勾选 1 个团队')); return }
    const built = buildLegacyGrantsSubmission(activeSession, selectedGrants)
    if (!built.ok) { setGrantError(built.error); return }
    setGrantError('')
    const shouldAckPublicSocial = !activeSession.grantsConfirmed && activeSession.isPublic === true && !activeSession.firstPartyOfficial
    await applyGrantUpdate(
      {
        sessionId: callSessionId,
        grants: built.grants,
        ...(shouldAckPublicSocial ? { acknowledgePublicSocial: true } : {}),
        ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
      },
      callSessionId,
      { notifyInstalled: true, refreshCapabilities: settingsOpen, fallbackError: '权限授权保存失败' },
    )
  }

  const handleConfirmOneTimeSocial = async () => {
    const callSessionId = activeSessionIdRef.current
    setGrantError('')
    await applyGrantUpdate(
      {
        sessionId: callSessionId,
        grants: activeSession.singleCardBaseGrants ?? [],
        acknowledgePublicSocial: true,
        ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
      },
      callSessionId,
      { notifyInstalled: true, fallbackError: tr('确认进入小程序失败') },
    )
  }

  const handleConfirmSingleCardConsent = async () => {
    const callSessionId = activeSessionIdRef.current
    const built = buildSingleCardGrantsSubmission(activeSession, selectedGrants)
    if (!built.ok) { setGrantError(built.error); return }
    setGrantError('')
    await applyGrantUpdate(
      {
        sessionId: callSessionId,
        grants: built.grants,
        ...(activeSession.isPublic && !activeSession.firstPartyOfficial ? { acknowledgePublicSocial: true } : {}),
        ...(typeof activeSession.grantRevision === 'number' ? { expectedGrantRevision: activeSession.grantRevision } : {}),
      },
      callSessionId,
      { notifyInstalled: true, fallbackError: tr('权限授权保存失败') },
    )
  }

  return {
    grantBusy,
    grantError,
    rulesLoading,
    rulesError,
    rulesData,
    ruleBusyKey,
    selectedGrants,
    setSelectedGrants,
    hasTeamRangeScope,
    settingsTeamDirty,
    hasIncompleteTeamSelection,
    declaresActivityWrite,
    declaresNotification,
    isPublishedMiniApp,
    resetForSessionSwitch,
    loadNotificationRules,
    handleTogglePermissionInSettings,
    handleRuleAction,
    handleConfirmGrants,
    handleConfirmOneTimeSocial,
    handleConfirmSingleCardConsent,
    teamControlsProps: {
      grantBusy,
      availableTeams,
      teamsLoading,
      teamsError,
      onRetryTeams: () => { void loadAvailableTeams() },
      onTeamRangeChange: handleTeamRangeChange,
      onToggleTeamOption: handleToggleTeamOption,
    },
  }
}
