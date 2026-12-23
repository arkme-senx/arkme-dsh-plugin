// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import {
  BUILTIN_TEAM_TEMPLATES_CATALOG,
  resolveSceneThemeTokens,
  type TeamScene,
  type TeamTemplatesCatalog,
} from '../../team-phase1-contract.js'
import type { ArkmeTeam } from '../../types.js'
import { callArkme } from '../api.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { tr, useArkmeLocale } from '../locale.js'
import { TeamDetailPane } from '../redesign/contacts/TeamDetailPane.js'
import { TeamMembershipForm } from '../redesign/contacts/TeamDirectoryActions.js'
import { TeamShowcaseView } from './TeamShowcaseView.js'
import { TeamSpacePanel } from './TeamSpacePanel.js'

export function TeamHubWorkspace({
  accountKey,
  initialTeamJotmoId,
  initialTab = 'space',
}: {
  accountKey: string
  initialTeamJotmoId?: string | undefined
  initialTab?: 'space' | 'showcase' | 'manage' | undefined
}) {
  useArkmeLocale()
  const [teams, setTeams] = useState<ArkmeTeam[]>([])
  const [catalog, setCatalog] = useState<TeamTemplatesCatalog>(BUILTIN_TEAM_TEMPLATES_CATALOG)
  const [loaded, setLoaded] = useState(false)
  const [activeTeamRef, setActiveTeamRef] = useState<string>('')
  const [view, setView] = useState<'space' | 'showcase' | 'manage'>(initialTab)
  const [formMode, setFormMode] = useState<{ mode: 'create' | 'join'; scene?: TeamScene }>()

  const consumedInitialRef = useRef<string>('')
  const initialIntentKey = `${accountKey}:${initialTeamJotmoId ?? ''}:${initialTab}`

  useEffect(() => {
    setView(initialTab)
  }, [accountKey, initialTab])

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const [teamsRes, tplRes] = await Promise.allSettled([
      callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: accountKey }, signal),
      callArkme<TeamTemplatesCatalog>('team.app.templates.list', { expectedAccountKey: accountKey }, signal),
    ])
    if (signal?.aborted) return
    if (teamsRes.status === 'fulfilled' && Array.isArray(teamsRes.value)) {
      setTeams(teamsRes.value)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arkme:team-membership-changed', { detail: { accountKey, teams: teamsRes.value } }))
      }
      const shouldApplyInitial = Boolean(initialTeamJotmoId) && consumedInitialRef.current !== initialIntentKey
      setActiveTeamRef(prev => {
        if (shouldApplyInitial && initialTeamJotmoId) {
          const hit = teamsRes.value.find(t => t.jotmoId === initialTeamJotmoId)
          if (hit) {
            consumedInitialRef.current = initialIntentKey
            return hit.teamRef
          }
        }
        if (prev && teamsRes.value.some(t => t.teamRef === prev)) return prev
        return teamsRes.value[0]?.teamRef ?? ''
      })
      if (shouldApplyInitial && initialTeamJotmoId && teamsRes.value.some(t => t.jotmoId === initialTeamJotmoId)) {
        setView(initialTab === 'manage' ? 'manage' : 'space')
      }
    }
    if (tplRes.status === 'fulfilled' && tplRes.value && Array.isArray(tplRes.value.templates)) {
      setCatalog(tplRes.value)
    }
    setLoaded(true)
  }, [accountKey, initialIntentKey, initialTab, initialTeamJotmoId])

  useEffect(() => {
    const controller = new AbortController()
    setLoaded(false)
    setTeams([])
    setActiveTeamRef('')
    void refresh(controller.signal)
    return () => controller.abort()
  }, [accountKey, refresh])

  useEffect(() => {
    if (!initialTeamJotmoId || teams.length === 0 || consumedInitialRef.current === initialIntentKey) return
    const hit = teams.find(t => t.jotmoId === initialTeamJotmoId)
    if (hit) {
      consumedInitialRef.current = initialIntentKey
      setActiveTeamRef(hit.teamRef)
      setView(initialTab === 'manage' ? 'manage' : 'space')
    }
  }, [initialIntentKey, initialTab, initialTeamJotmoId, teams])

  const activeTeam = teams.find(t => t.teamRef === activeTeamRef) ?? teams[0]
  const effectiveView = teams.length === 0 ? 'showcase' : view

  return (
    <div
      data-team-hub="true"
      data-team-hub-view={effectiveView}
      style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, background: theme.base, color: theme.text }}
    >
      {/* Team switcher strip when user has >= 1 team */}
      {loaded && teams.length > 0 && (
        <div
          style={{
            flex: 'none',
            minHeight: 48,
            padding: '8px 18px',
            borderBottom: `1px solid ${theme.borderSoft}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            overflowX: 'auto',
          }}
        >
          {teams.map(t => {
            const active = activeTeam?.teamRef === t.teamRef && effectiveView !== 'showcase'
            const tokens = resolveSceneThemeTokens(t.scene)
            return (
              <button
                key={t.teamRef}
                type="button"
                data-team-hub-switch={t.jotmoId}
                onClick={() => { setActiveTeamRef(t.teamRef); setView('space') }}
                style={{
                  height: 30, padding: '0 12px', borderRadius: 999,
                  border: active ? `1.5px solid ${tokens.accentHex}` : `1px solid ${theme.borderSoft}`,
                  background: active ? tokens.surfaceHex : theme.layer1,
                  color: active ? '#111827' : theme.text,
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  font: 'inherit', fontSize: 12.5, fontWeight: active ? 650 : 500, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: tokens.accentHex }} aria-hidden />
                {t.name}
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => setView('showcase')}
            style={{
              height: 30, padding: '0 10px', borderRadius: 999,
              border: `1px dashed ${theme.borderSoft}`, background: 'transparent', color: theme.secondary,
              font: 'inherit', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
            }}
          >
            {tr('样板橱窗')}
          </button>
          <button
            type="button"
            data-team-hub-create="true"
            onClick={() => setFormMode({ mode: 'create', scene: 'family' })}
            style={{
              marginLeft: 'auto', height: 30, padding: '0 10px', borderRadius: 8,
              border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
              display: 'inline-flex', alignItems: 'center', gap: 4, font: 'inherit', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
            }}
          >
            <Plus size={13} aria-hidden />
            {tr('新建团队')}
          </button>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {!loaded ? (
          <p role="status" style={{ padding: 28, color: theme.secondary, fontSize: 13 }}>{tr('正在加载团队空间…')}</p>
        ) : effectiveView === 'showcase' || !activeTeam ? (
          <TeamShowcaseView
            catalog={catalog}
            onCreateWithScene={scene => setFormMode({ mode: 'create', scene })}
            onJoinTeam={() => setFormMode({ mode: 'join' })}
          />
        ) : effectiveView === 'manage' ? (
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '10px 18px', borderBottom: `1px solid ${theme.borderSoft}`, display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => setView('space')}
                style={{
                  height: 28, padding: '0 10px', borderRadius: 7,
                  border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
                  display: 'inline-flex', alignItems: 'center', gap: 5, font: 'inherit', fontSize: 12, cursor: 'pointer',
                }}
              >
                <ArrowLeft size={13} aria-hidden />
                {tr('返回团队空间')}
              </button>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{tr('成员与管理')} · {activeTeam.name}</span>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
              <TeamDetailPane accountKey={accountKey} teamRef={activeTeam.teamRef} />
            </div>
          </div>
        ) : (
          <TeamSpacePanel
            key={`${accountKey}:${activeTeam.teamRef}`}
            accountKey={accountKey}
            team={activeTeam}
            onOpenManage={() => setView('manage')}
          />
        )}
      </div>

      {formMode && (
        <TeamMembershipForm
          mode={formMode.mode}
          accountKey={accountKey}
          {...(formMode.scene ? { initialScene: formMode.scene } : {})}
          onClose={() => setFormMode(undefined)}
          onChanged={() => { void refresh() }}
          onSelect={sel => {
            if (sel.kind === 'team') {
              setActiveTeamRef(sel.teamRef)
              setView('space')
            }
          }}
        />
      )}
    </div>
  )
}
