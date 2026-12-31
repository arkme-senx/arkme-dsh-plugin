// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react/dist/icons/ArrowSquareOut'
import { ChatCircleText } from '@phosphor-icons/react/dist/icons/ChatCircleText'
import { FileText } from '@phosphor-icons/react/dist/icons/FileText'
import { GearSix } from '@phosphor-icons/react/dist/icons/GearSix'
import { GlobeHemisphereWest } from '@phosphor-icons/react/dist/icons/GlobeHemisphereWest'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { PushPin } from '@phosphor-icons/react/dist/icons/PushPin'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import {
  extractExternalHostLabel,
  MAX_TEAM_RECOMMENDED_ENTRIES,
  normalizeTeamScene,
  resolveSceneThemeTokens,
  type RecentMiniAppItem,
  type TeamMiniAppCatalogItem,
  type TeamRecommendedEntry,
  type TeamRecommendedEntryKind,
  type TeamRecommendedEntriesSnapshot,
} from '../../team-phase1-contract.js'
import type { ArkmeTeam } from '../../types.js'
import { callArkme } from '../api.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { openDocsTarget } from '../docs-open.js'
import { ArkmeExternalAgentMiniAppModal } from '../ArkmeExternalAgentMiniAppModal.js'
import { ArkmeTeamPublishMiniAppModal } from '../ArkmeTeamPublishMiniAppModal.js'
import { TeamMiniAppManageModal } from './TeamMiniAppManageModal.js'
import { isExternalAgentMiniAppGuideEnabled } from '../external-agent-miniapp-guide.js'
import { useMiniAppCompliancePolicy } from '../miniapp-compliance-store.js'
import { tr, useArkmeLocale } from '../locale.js'
import { openTeamMessages } from '../team-messaging-events.js'
import { arkmeUi } from '../ui-controller.js'
import { readTeamFeatureLinks, type TeamFeatureLink } from '../../team-feature-links-contract.js'
import {
  isShortcutPinned,
  readShortcutPinsState,
  subscribeShortcutPins,
  toggleShortcutPin,
} from './team-shortcut-pins-store.js'

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16)
    const v = ch === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export function TeamSpacePanel({
  accountKey,
  team,
  onOpenManage,
}: {
  accountKey: string
  team: ArkmeTeam
  onOpenManage(): void
}) {
  useArkmeLocale()
  const scopeKey = `${accountKey}:${team.teamRef}`
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const mountedRef = useRef(true)
  const saveGenRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const tokens = resolveSceneThemeTokens(team.scene)
  const scene = normalizeTeamScene(team.scene)
  const pinsState = useSyncExternalStore(
    subscribeShortcutPins,
    () => readShortcutPinsState(accountKey),
    () => readShortcutPinsState(accountKey),
  )
  void pinsState

  const [recommended, setRecommended] = useState<TeamRecommendedEntriesSnapshot>({
    schemaVersion: 1, revision: 0, canManage: false, maxItems: MAX_TEAM_RECOMMENDED_ENTRIES, items: [],
  })
  const [miniapps, setMiniapps] = useState<TeamMiniAppCatalogItem[]>([])
  const [miniappsLoadFailed, setMiniappsLoadFailed] = useState(false)
  const [recents, setRecents] = useState<RecentMiniAppItem[]>([])
  const [links, setLinks] = useState<TeamFeatureLink[]>([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [showDevModal, setShowDevModal] = useState(false)
  const [showPublishExistingModal, setShowPublishExistingModal] = useState(false)
  const [showManageMiniAppsModal, setShowManageMiniAppsModal] = useState(false)
  const [manageFocusExtId, setManageFocusExtId] = useState<string | undefined>(undefined)
  const [draftKind, setDraftKind] = useState<TeamRecommendedEntryKind>('miniapp')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftTarget, setDraftTarget] = useState('')
  const [draftPage, setDraftPage] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const complianceState = useMiniAppCompliancePolicy()
  const teamMiniAppCreationEnabled = isExternalAgentMiniAppGuideEnabled(complianceState.policy, { kind: 'team' }, complianceState.enabled)

  const loadSpace = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    const [recRes, linkRes, appRes, recentRes] = await Promise.allSettled([
      callArkme<TeamRecommendedEntriesSnapshot>('team.app.recommended-entries.get', {
        expectedAccountKey: accountKey,
        teamRef: team.teamRef,
      }, signal),
      callArkme<{ items?: unknown }>('team.app.feature-links.get', {
        expectedAccountKey: accountKey,
        teamRef: team.teamRef,
      }, signal),
      callArkme<{ items?: TeamMiniAppCatalogItem[] }>('miniapps.team.list', {
        expectedAccountKey: accountKey,
        teamRef: team.teamRef,
        includePublic: true,
        limit: 50,
      }, signal),
      callArkme<{ items?: RecentMiniAppItem[] }>('miniapps.recent.list', {
        expectedAccountKey: accountKey,
        limit: 20,
      }, signal),
    ])
    if (signal?.aborted) return
    if (recRes.status === 'fulfilled' && recRes.value) {
      setRecommended(recRes.value)
    }
    if (linkRes.status === 'fulfilled' && linkRes.value) {
      const parsed = readTeamFeatureLinks(linkRes.value.items)
      setLinks(parsed ?? [])
    }
    if (appRes.status === 'fulfilled' && Array.isArray(appRes.value?.items)) {
      setMiniapps(appRes.value.items)
      setMiniappsLoadFailed(false)
    } else if (appRes.status === 'rejected') {
      setMiniappsLoadFailed(true)
    }
    if (recentRes.status === 'fulfilled' && Array.isArray(recentRes.value?.items)) {
      setRecents(recentRes.value.items)
    }
    setLoading(false)
  }, [accountKey, team.teamRef])

  useEffect(() => {
    const controller = new AbortController()
    setRecommended({ schemaVersion: 1, revision: 0, canManage: false, maxItems: MAX_TEAM_RECOMMENDED_ENTRIES, items: [] })
    setMiniapps([])
    setMiniappsLoadFailed(false)
    setLinks([])
    setEditing(false)
    setShowDevModal(false)
    setShowPublishExistingModal(false)
    setShowManageMiniAppsModal(false)
    setManageFocusExtId(undefined)
    setSaveError('')
    void loadSpace(controller.signal)
    return () => controller.abort()
  }, [scopeKey, loadSpace])

  const openTeamMiniApp = (extensionId: string, page?: string, source = 'team_space') => {
    arkmeUi.openMiniApp({
      extensionId,
      accountKey,
      launchTeamRef: team.teamRef,
      launchTeamHint: { teamJotmoId: team.jotmoId },
      launchSource: source,
      teamLabel: team.name,
      ...(scene ? { teamScene: scene } : {}),
      teamAccentColor: tokens.accentHex,
      launchParams: {
        team_jotmo_id: team.jotmoId,
        entry: source,
        ...(page ? { page } : {}),
      },
    })
  }

  const openRecommended = (entry: TeamRecommendedEntry) => {
    switch (entry.kind) {
      case 'miniapp':
      case 'miniapp_page':
        openTeamMiniApp(entry.target, entry.page, 'team_recommended')
        return
      case 'team_doc':
        void openDocsTarget({ teamJotmoId: team.jotmoId, nodeId: entry.target })
        return
      case 'team_group':
      case 'team_channel':
        openTeamMessages({ kind: 'team', teamRef: team.teamRef })
        return
      case 'external_url':
        if (typeof window !== 'undefined' && /^https?:\/\//i.test(entry.target)) {
          window.open(entry.target, '_blank', 'noopener,noreferrer')
        }
        return
    }
  }

  const addRecommendedItem = async () => {
    if (saving || !draftTitle.trim() || !draftTarget.trim()) return
    if (recommended.degraded || recommended.revision < 0) {
      setSaveError(tr('推荐入口包含新版字段，暂禁止覆盖保存，请刷新后重试'))
      return
    }
    setSaving(true)
    setSaveError('')
    const newItem: TeamRecommendedEntry = {
      id: randomUuid(),
      kind: draftKind,
      title: draftTitle.trim(),
      target: draftTarget.trim(),
      ...(draftKind === 'miniapp_page' && draftPage.trim() ? { page: draftPage.trim() } : {}),
      team_jotmo_id: team.jotmoId,
      sort_order: recommended.items.length,
    }
    const nextItems = [...recommended.items, newItem]
    const capturedScope = scopeKey
    const gen = ++saveGenRef.current
    try {
      const saved = await callArkme<TeamRecommendedEntriesSnapshot>('team.app.recommended-entries.save', {
        expectedAccountKey: accountKey,
        teamRef: team.teamRef,
        expectedRevision: recommended.revision,
        requestUid: randomUuid(),
        items: nextItems,
      })
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope || saveGenRef.current !== gen) return
      setRecommended(saved)
      setDraftTitle('')
      setDraftTarget('')
      setDraftPage('')
      setEditing(false)
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope || saveGenRef.current !== gen) return
      setSaveError(err instanceof Error ? err.message : tr('保存推荐入口失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === capturedScope && saveGenRef.current === gen) {
        setSaving(false)
      }
    }
  }

  const removeRecommendedItem = async (id: string) => {
    if (saving) return
    if (recommended.degraded || recommended.revision < 0) {
      setSaveError(tr('推荐入口包含新版字段，暂禁止覆盖保存，请刷新后重试'))
      return
    }
    setSaving(true)
    setSaveError('')
    const capturedScope = scopeKey
    const gen = ++saveGenRef.current
    try {
      const saved = await callArkme<TeamRecommendedEntriesSnapshot>('team.app.recommended-entries.save', {
        expectedAccountKey: accountKey,
        teamRef: team.teamRef,
        expectedRevision: recommended.revision,
        requestUid: randomUuid(),
        items: recommended.items.filter(item => item.id !== id),
      })
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope || saveGenRef.current !== gen) return
      setRecommended(saved)
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope || saveGenRef.current !== gen) return
      setSaveError(err instanceof Error ? err.message : tr('删除推荐入口失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === capturedScope && saveGenRef.current === gen) {
        setSaving(false)
      }
    }
  }

  const recentByExt = new Map(recents.map(item => [item.extension_id, item]))
  const canManage = recommended.canManage || team.currentUserRole === 'owner' || team.currentUserRole === 'admin'
  const scopedStyle = {
    ['--team-accent' as string]: tokens.accentHex,
    ['--team-surface' as string]: tokens.surfaceHex,
    ['--team-border' as string]: tokens.borderHex,
    height: '100%',
    overflowY: 'auto',
    padding: '22px 26px 40px',
    boxSizing: 'border-box',
    background: theme.base,
    color: theme.text,
  } as CSSProperties

  return (
    <section
      key={scopeKey}
      data-team-space={team.jotmoId}
      data-team-scene={scene || 'default'}
      aria-label={tr('{v0} 团队空间', { v0: team.name })}
      style={scopedStyle}
    >
      <div style={{ maxWidth: 960, margin: '0 auto', display: 'grid', gap: 18 }}>
        {/* Scoped Header */}
        <header
          style={{
            padding: '16px 18px',
            borderRadius: 16,
            border: `1px solid ${tokens.borderHex}`,
            borderTop: `3px solid ${tokens.accentHex}`,
            background: tokens.surfaceHex,
            color: '#111827',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'grid', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#111827' }}>{team.name}</h1>
              <span
                style={{
                  fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
                  background: tokens.badgeBg, color: tokens.badgeText,
                }}
              >
                {tokens.label}
              </span>
              <span style={{ fontSize: 12, color: '#6B7280' }}>@{team.jotmoId}</span>
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: '#4B5563' }}>
              {scene === 'family'
                ? tr('温暖家庭共享空间 · 仅家人可见，与个人快记严格隔离')
                : tr('团队空间 · 常用推荐、小程序、文档与群聊一站直达')}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => openTeamMessages({ kind: 'team', teamRef: team.teamRef })}
              style={{
                height: 32, padding: '0 12px', borderRadius: 9, border: 0,
                background: tokens.accentHex, color: '#fff',
                display: 'inline-flex', alignItems: 'center', gap: 6,
                font: 'inherit', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
              }}
            >
              <ChatCircleText size={15} aria-hidden />
              {tr('团队群聊与通道')}
            </button>
            <button
              type="button"
              data-team-space-manage="true"
              onClick={onOpenManage}
              style={{
                height: 32, padding: '0 12px', borderRadius: 9,
                border: `1px solid ${tokens.borderHex}`,
                background: '#ffffff', color: '#111827',
                display: 'inline-flex', alignItems: 'center', gap: 6,
                font: 'inherit', fontSize: 12.5, fontWeight: 550, cursor: 'pointer',
              }}
            >
              <GearSix size={15} aria-hidden />
              {tr('成员与管理')}
            </button>
          </div>
        </header>

        {/* Recommended Grid (Admin Soft Recommendations) */}
        <section aria-label={tr('团队常用与管理员软推荐')} style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>{tr('团队常用')}</h2>
              <span style={{ fontSize: 11.5, color: theme.secondary }}>{tr('管理员软推荐 · 可自由钉到你的左栏')}</span>
            </div>
            {canManage && !recommended.degraded && recommended.revision >= 0 && (
              <button
                type="button"
                data-team-recommended-add="true"
                onClick={() => setEditing(v => !v)}
                style={{
                  height: 28, padding: '0 10px', borderRadius: 8,
                  border: `1px solid ${theme.borderSoft}`,
                  background: theme.layer1, color: theme.text,
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                  font: 'inherit', fontSize: 12, cursor: 'pointer',
                }}
              >
                <Plus size={14} aria-hidden />
                {editing ? tr('收起') : tr('添加推荐')}
              </button>
            )}
          </div>

          {editing && (
            <div style={{
              padding: 12, borderRadius: 12, border: `1px solid ${theme.borderSoft}`, background: theme.layer1,
              display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center',
            }}>
              <select
                value={draftKind}
                onChange={e => setDraftKind(e.target.value as TeamRecommendedEntryKind)}
                style={{ height: 30, borderRadius: 7, border: `1px solid ${theme.borderSoft}`, background: theme.base, color: theme.text, padding: '0 8px' }}
              >
                <option value="miniapp">{tr('团队小程序')}</option>
                <option value="miniapp_page">{tr('小程序指定页面')}</option>
                <option value="team_doc">{tr('团队文档')}</option>
                <option value="team_group">{tr('团队群聊')}</option>
                <option value="external_url">{tr('外部链接')}</option>
              </select>
              <input
                value={draftTitle}
                onChange={e => setDraftTitle(e.target.value)}
                placeholder={tr('入口标题')}
                style={{ height: 30, width: 140, borderRadius: 7, border: `1px solid ${theme.borderSoft}`, background: theme.base, color: theme.text, padding: '0 8px' }}
              />
              <input
                value={draftTarget}
                onChange={e => setDraftTarget(e.target.value)}
                placeholder={draftKind === 'external_url' ? 'https://...' : tr('目标 ID')}
                style={{ height: 30, flex: '1 1 180px', borderRadius: 7, border: `1px solid ${theme.borderSoft}`, background: theme.base, color: theme.text, padding: '0 8px' }}
              />
              {draftKind === 'miniapp_page' && (
                <input
                  value={draftPage}
                  onChange={e => setDraftPage(e.target.value)}
                  placeholder="page?tab=1"
                  style={{ height: 30, width: 140, borderRadius: 7, border: `1px solid ${theme.borderSoft}`, background: theme.base, color: theme.text, padding: '0 8px' }}
                />
              )}
              <button
                type="button"
                disabled={saving || !draftTitle.trim() || !draftTarget.trim()}
                onClick={() => { void addRecommendedItem() }}
                style={{ height: 30, padding: '0 12px', borderRadius: 7, border: 0, background: tokens.accentHex, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
              >
                {tr('保存')}
              </button>
              {saveError && <span role="alert" style={{ width: '100%', fontSize: 12, color: theme.danger }}>{saveError}</span>}
            </div>
          )}

          {recommended.items.length === 0 ? (
            <div style={{ padding: '14px 16px', borderRadius: 12, border: `1px dashed ${theme.borderSoft}`, color: theme.secondary, fontSize: 12.5 }}>
              {canManage ? tr('还没有推荐入口，点右上角「添加推荐」引导成员快速上手。') : tr('管理员尚未配置常用推荐入口。')}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
              {recommended.items.map(entry => {
                const pinned = isShortcutPinned(accountKey, {
                  kind: entry.kind, target: entry.target, ...(entry.page ? { page: entry.page } : {}), team_jotmo_id: team.jotmoId,
                })
                const host = entry.kind === 'external_url' ? extractExternalHostLabel(entry.target) : ''
                return (
                  <div
                    key={entry.id}
                    style={{
                      padding: '12px 13px', borderRadius: 12,
                      border: `1px solid ${theme.borderSoft}`, background: theme.layer1,
                      display: 'grid', gap: 6,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => openRecommended(entry)}
                      style={{ border: 0, padding: 0, background: 'transparent', color: theme.text, textAlign: 'left', cursor: 'pointer', display: 'grid', gap: 3 }}
                    >
                      <strong style={{ fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span>{entry.title}</span>
                        {entry.kind === 'external_url' && <ArrowSquareOut size={13} aria-hidden />}
                      </strong>
                      {entry.subtitle && <span style={{ fontSize: 11.5, color: theme.secondary }}>{entry.subtitle}</span>}
                      {host && <span style={{ fontSize: 10.5, color: tokens.accentHex }}>{tr('外链')} · {host}</span>}
                    </button>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <button
                        type="button"
                        aria-label={pinned ? tr('取消左栏钉选') : tr('钉到我的左栏')}
                        onClick={() => {
                          void toggleShortcutPin(accountKey, {
                            kind: entry.kind,
                            title: entry.title,
                            target: entry.target,
                            ...(entry.page ? { page: entry.page } : {}),
                            team_jotmo_id: team.jotmoId,
                            team_name: team.name,
                            ...(scene ? { team_scene: scene } : {}),
                          })
                        }}
                        style={{
                          border: 0, padding: '2px 6px', borderRadius: 6,
                          background: pinned ? tokens.badgeBg : theme.layer2,
                          color: pinned ? tokens.badgeText : theme.secondary,
                          display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, cursor: 'pointer',
                        }}
                      >
                        <PushPin size={11} weight={pinned ? 'fill' : 'regular'} aria-hidden />
                        {pinned ? tr('已钉左栏') : tr('钉到左栏')}
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          aria-label={tr('移除推荐')}
                          onClick={() => { void removeRecommendedItem(entry.id) }}
                          style={{ border: 0, padding: 3, background: 'transparent', color: theme.secondary, cursor: 'pointer' }}
                        >
                          <Trash size={13} aria-hidden />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Team MiniApps */}
        <section aria-label={tr('团队小程序')} style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <PuzzlePiece size={16} color={tokens.accentHex} aria-hidden />
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>{tr('团队小程序')}</h2>
              <span style={{ fontSize: 12, color: theme.secondary }}>{loading ? tr('加载中…') : `${miniapps.length}`}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {canManage && (
                <button
                  type="button"
                  data-team-space-manage-miniapps="true"
                  onClick={() => {
                    setManageFocusExtId(undefined)
                    setShowManageMiniAppsModal(true)
                  }}
                  style={{
                    height: 28, padding: '0 10px', borderRadius: 8,
                    border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    font: 'inherit', fontSize: 12, fontWeight: 550, cursor: 'pointer',
                  }}
                >
                  <GearSix size={13} color={tokens.accentHex} aria-hidden />
                  {tr('管理小程序')}
                </button>
              )}
              {teamMiniAppCreationEnabled && (
                <>
                  <button
                    type="button"
                    data-team-space-publish-existing="true"
                    onClick={() => setShowPublishExistingModal(true)}
                    style={{
                      height: 28, padding: '0 10px', borderRadius: 8,
                      border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
                      font: 'inherit', fontSize: 12, fontWeight: 550, cursor: 'pointer',
                    }}
                  >
                    {tr('发布已有作品')}
                  </button>
                  <button
                    type="button"
                    data-team-space-create-miniapp="true"
                    onClick={() => setShowDevModal(true)}
                    style={{
                      height: 28, padding: '0 10px', borderRadius: 8, border: 0,
                      background: tokens.accentHex, color: '#fff',
                      display: 'inline-flex', alignItems: 'center', gap: 4,
                      font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    <Plus size={13} weight="bold" aria-hidden />
                    {tr('开发团队小程序')}
                  </button>
                </>
              )}
            </div>
          </div>
          {miniappsLoadFailed ? (
            <div
              data-team-space-miniapps-error="true"
              style={{
                padding: '14px 16px', borderRadius: 12, border: `1px solid ${theme.borderSoft}`,
                background: theme.layer1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
              }}
            >
              <span style={{ color: theme.secondary, fontSize: 12.5 }}>{tr('团队小程序加载失败，请重试。')}</span>
              <button
                type="button"
                data-team-space-miniapps-retry="true"
                onClick={() => { void loadSpace() }}
                style={{
                  height: 28, padding: '0 12px', borderRadius: 7,
                  border: `1px solid ${theme.borderSoft}`, background: theme.base, color: tokens.accentHex,
                  font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                }}
              >
                {tr('重试')}
              </button>
            </div>
          ) : miniapps.length === 0 ? (
            <div
              data-team-space-miniapps-empty="true"
              style={{
                padding: '16px 18px', borderRadius: 12, border: `1px dashed ${theme.borderSoft}`,
                background: theme.layer1, display: 'grid', gap: 10,
              }}
            >
              <div style={{ color: theme.secondary, fontSize: 12.5, lineHeight: '19px' }}>
                {tr('当前团队暂未发布团队小程序。所有活跃成员均可用外部 AI Agent（Claude / Cursor / Codex / Antigravity）或 Arko 开发「{v0}」专属工具，并发布为仅本团队内部可见。', { v0: team.name })}
              </div>
              {teamMiniAppCreationEnabled && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-team-space-empty-create="true"
                    onClick={() => setShowDevModal(true)}
                    style={{
                      height: 30, padding: '0 12px', borderRadius: 8, border: 0,
                      background: tokens.accentHex, color: '#fff',
                      display: 'inline-flex', alignItems: 'center', gap: 5,
                      font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    <Plus size={13} weight="bold" aria-hidden />
                    {tr('用外部 Agent / Arko 开发')}
                  </button>
                  <button
                    type="button"
                    data-team-space-empty-publish="true"
                    onClick={() => setShowPublishExistingModal(true)}
                    style={{
                      height: 30, padding: '0 12px', borderRadius: 8,
                      border: `1px solid ${theme.borderSoft}`, background: theme.base, color: theme.text,
                      font: 'inherit', fontSize: 12, fontWeight: 550, cursor: 'pointer',
                    }}
                  >
                    {tr('发布已有私有作品到团队')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 10 }}>
              {miniapps.map(app => {
                const recent = recentByExt.get(app.extension_id)
                const resumePage = recent && (!recent.last_team_id || recent.last_team_id === app.publisher_team_id) ? recent.last_page : undefined
                const pinned = isShortcutPinned(accountKey, {
                  kind: resumePage ? 'miniapp_page' : 'miniapp',
                  target: app.extension_id,
                  ...(resumePage ? { page: resumePage } : {}),
                  team_id: app.publisher_team_id,
                  team_jotmo_id: team.jotmoId,
                })
                return (
                  <article
                    key={app.extension_id}
                    data-team-miniapp-card={app.extension_id}
                    style={{
                      padding: '13px 14px', borderRadius: 12,
                      border: `1px solid ${theme.borderSoft}`, background: theme.layer1,
                      display: 'grid', gap: 8,
                    }}
                  >
                    <div style={{ display: 'grid', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 14 }}>{app.name}</strong>
                        {app.visibility === 'team' && (
                          <span style={{
                            fontSize: 10.5, fontWeight: 600, padding: '1px 6px', borderRadius: 999,
                            background: tokens.badgeBg, color: tokens.badgeText,
                          }}>
                            {tr('团队内部')}
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 12, color: theme.secondary, lineHeight: '17px' }}>{app.description || tr('团队专属小程序')}</span>
                      <span style={{ fontSize: 10.5, color: theme.caption }}>v{app.latest_version}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => openTeamMiniApp(app.extension_id, resumePage, 'team_space')}
                        style={{
                          height: 26, padding: '0 10px', borderRadius: 7, border: 0,
                          background: tokens.accentHex, color: '#fff',
                          fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        {tr('打开')}
                      </button>
                      <button
                        type="button"
                        onClick={() => openTeamMiniApp(app.extension_id, resumePage, 'team_space_window')}
                        style={{
                          height: 26, padding: '0 8px', borderRadius: 7,
                          border: `1px solid ${theme.borderSoft}`, background: 'transparent', color: theme.text,
                          display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, cursor: 'pointer',
                        }}
                      >
                        <ArrowSquareOut size={12} aria-hidden />
                        {tr('独立窗')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void toggleShortcutPin(accountKey, {
                            kind: resumePage ? 'miniapp_page' : 'miniapp',
                            title: app.name,
                            target: app.extension_id,
                            ...(resumePage ? { page: resumePage } : {}),
                            team_id: app.publisher_team_id,
                            team_jotmo_id: team.jotmoId,
                            team_name: team.name,
                            ...(scene ? { team_scene: scene } : {}),
                          })
                        }}
                        style={{
                          height: 26, padding: '0 7px', borderRadius: 7, border: 0,
                          background: pinned ? tokens.badgeBg : theme.layer2,
                          color: pinned ? tokens.badgeText : theme.secondary,
                          display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, cursor: 'pointer',
                        }}
                      >
                        <PushPin size={11} weight={pinned ? 'fill' : 'regular'} aria-hidden />
                        {pinned ? tr('已钉') : tr('钉选')}
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          data-team-miniapp-card-manage={app.extension_id}
                          onClick={() => {
                            setManageFocusExtId(app.extension_id)
                            setShowManageMiniAppsModal(true)
                          }}
                          style={{
                            height: 26, padding: '0 8px', borderRadius: 7,
                            border: `1px solid ${theme.borderSoft}`, background: 'transparent', color: theme.text,
                            display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, cursor: 'pointer',
                          }}
                        >
                          <GearSix size={11} aria-hidden />
                          {tr('管理')}
                        </button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>

        {/* Docs, World, External Links */}
        <section aria-label={tr('团队资料与外链')} style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            onClick={() => { void openDocsTarget({ teamJotmoId: team.jotmoId }) }}
            style={{
              height: 38, padding: '0 14px', borderRadius: 10,
              border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
              display: 'inline-flex', alignItems: 'center', gap: 7, font: 'inherit', fontSize: 13, cursor: 'pointer',
            }}
          >
            <FileText size={16} color={tokens.accentHex} aria-hidden />
            {tr('团队文档')}
          </button>
          <button
            type="button"
            onClick={() => arkmeUi.showTeamWorld({ name: team.name, jotmoId: team.jotmoId, returnTeamRef: team.teamRef })}
            style={{
              height: 38, padding: '0 14px', borderRadius: 10,
              border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
              display: 'inline-flex', alignItems: 'center', gap: 7, font: 'inherit', fontSize: 13, cursor: 'pointer',
            }}
          >
            <GlobeHemisphereWest size={16} color={tokens.accentHex} aria-hidden />
            {tr('团队的世界')}
          </button>
          {links.map(link => {
            const host = extractExternalHostLabel(link.url)
            return (
              <a
                key={link.id}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  height: 38, padding: '0 14px', borderRadius: 10,
                  border: `1px solid ${theme.borderSoft}`, background: theme.layer1, color: theme.text,
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  fontSize: 13, textDecoration: 'none',
                }}
              >
                <span>{link.name}</span>
                {host && <span style={{ fontSize: 11, color: theme.secondary }}>{host}</span>}
                <ArrowSquareOut size={13} color={theme.secondary} aria-hidden />
              </a>
            )
          })}
        </section>
      </div>

      {showDevModal && (
        <ArkmeExternalAgentMiniAppModal
          scenario={{ kind: 'team', ...(scene ? { scene } : {}) }}
          teamContext={{
            teamRef: team.teamRef,
            teamName: team.name,
            ...(team.jotmoId ? { teamJotmoId: team.jotmoId } : {}),
          }}
          initialMode="external"
          onOpenPublishExisting={() => setShowPublishExistingModal(true)}
          onClose={() => setShowDevModal(false)}
        />
      )}

      {showPublishExistingModal && (
        <ArkmeTeamPublishMiniAppModal
          accountKey={accountKey}
          teamRef={team.teamRef}
          teamName={team.name}
          teamJotmoId={team.jotmoId}
          onPublished={() => { void loadSpace() }}
          onClose={() => setShowPublishExistingModal(false)}
        />
      )}
      {showManageMiniAppsModal && (
        <TeamMiniAppManageModal
          accountKey={accountKey}
          teamRef={team.teamRef}
          teamName={team.name}
          accentColor={tokens.accentHex}
          {...(manageFocusExtId ? { initialExtensionId: manageFocusExtId } : {})}
          onOpenMiniApp={extId => {
            setShowManageMiniAppsModal(false)
            openTeamMiniApp(extId, undefined, 'team_space_manage')
          }}
          onChanged={() => { void loadSpace() }}
          onClose={() => {
            setShowManageMiniAppsModal(false)
            setManageFocusExtId(undefined)
          }}
        />
      )}
    </section>
  )
}
