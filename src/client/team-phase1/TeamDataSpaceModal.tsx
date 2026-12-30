// PARITY_SPEC: docs/feature-parity/miniapp-platform.md (跨端对齐必读：团队共享数据空间认领、只读挂载授权与撤权桌面端 UI)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Database } from '@phosphor-icons/react/dist/icons/Database'
import { LinkSimple } from '@phosphor-icons/react/dist/icons/LinkSimple'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type {
  ArkmeExtensionCatalogItem,
  ArkmeTeamDataSpaceAdoptResult,
  ArkmeTeamDataSpaceBindingGrantResult,
  ArkmeTeamDataSpaceBindingRevokeResult,
  ArkmeTeamDataSpaceBindingView,
  ArkmeTeamDataSpaceBindingsListResult,
  ArkmeTeamDataSpaceCollectionGrant,
  ArkmeTeamDataSpaceView,
  ArkmeTeamDataSpacesListResult,
} from '../../extensions/types.js'
import type { MiniAppTeamDataMountDecl } from '../../miniapps/types.js'
import type { TeamMiniAppCatalogItem } from '../../team-phase1-contract.js'
import { callArkme } from '../api.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr, useArkmeLocale } from '../locale.js'

export interface TeamDataSpaceModalProps {
  accountKey: string
  teamRef: string
  teamName: string
  accentColor?: string | undefined
  initialCanManageTeam: boolean
  teamMiniApps: TeamMiniAppCatalogItem[]
  onClose(): void
}

function readManifestTeamDataMounts(detail: ArkmeExtensionCatalogItem | null | undefined): MiniAppTeamDataMountDecl[] {
  const raw = (detail as { manifest?: { team_data_mounts?: unknown } } | null | undefined)?.manifest?.team_data_mounts
  if (!Array.isArray(raw)) return []
  const out: MiniAppTeamDataMountDecl[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    const mountKey = typeof obj.mount_key === 'string' ? obj.mount_key.trim() : ''
    if (!mountKey) continue
    const label = typeof obj.label === 'string' ? obj.label.trim() : mountKey
    const suggestedSlug = typeof obj.suggested_slug === 'string' && obj.suggested_slug.trim()
      ? obj.suggested_slug.trim()
      : undefined
    const cols: Array<{ name: string; access: 'read' }> = []
    if (Array.isArray(obj.collections)) {
      for (const c of obj.collections) {
        if (!c || typeof c !== 'object' || Array.isArray(c)) continue
        const co = c as Record<string, unknown>
        const name = typeof co.name === 'string' ? co.name.trim() : ''
        if (name && co.access === 'read') cols.push({ name, access: 'read' })
      }
    }
    if (cols.length > 0) {
      out.push({ mount_key: mountKey, label, ...(suggestedSlug ? { suggested_slug: suggestedSlug } : {}), collections: cols })
    }
  }
  return out
}

export function TeamDataSpaceModal({
  accountKey,
  teamRef,
  teamName,
  accentColor,
  initialCanManageTeam,
  teamMiniApps,
  onClose,
}: TeamDataSpaceModalProps) {
  useArkmeLocale()
  const accent = accentColor || arkmeTheme.accent
  const scopeKey = `${accountKey}:${teamRef}`
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const [spaces, setSpaces] = useState<ArkmeTeamDataSpaceView[]>([])
  const [canManageTeam, setCanManageTeam] = useState(initialCanManageTeam)
  const [loading, setLoading] = useState(true)
  const [errorMessage, setErrorMessage] = useState('')
  const [selectedSpaceId, setSelectedSpaceId] = useState('')

  const [bindings, setBindings] = useState<ArkmeTeamDataSpaceBindingView[]>([])
  const [bindingsLoading, setBindingsLoading] = useState(false)
  const [bindingsError, setBindingsError] = useState('')

  // Adopt form state
  const [showAdoptForm, setShowAdoptForm] = useState(false)
  const [adoptSourceExtId, setAdoptSourceExtId] = useState(() => teamMiniApps[0]?.extension_id ?? '')
  const [adoptSlug, setAdoptSlug] = useState('')
  const [adoptDisplayName, setAdoptDisplayName] = useState('')
  const [adoptDescription, setAdoptDescription] = useState('')
  const [adoptSubmitting, setAdoptSubmitting] = useState(false)
  const [adoptError, setAdoptError] = useState('')

  // Grant form state
  const [showGrantForm, setShowGrantForm] = useState(false)
  const [grantConsumerExtId, setGrantConsumerExtId] = useState('')
  const [consumerMounts, setConsumerMounts] = useState<MiniAppTeamDataMountDecl[]>([])
  const [consumerInspecting, setConsumerInspecting] = useState(false)
  const [consumerInspectNote, setConsumerInspectNote] = useState('')
  const [grantMountKey, setGrantMountKey] = useState('')
  const [grantCollections, setGrantCollections] = useState<string[]>([])
  const [grantSubmitting, setGrantSubmitting] = useState(false)
  const [grantError, setGrantError] = useState('')

  // Revoke state
  const [pendingRevokeId, setPendingRevokeId] = useState('')
  const [revokingId, setRevokingId] = useState('')
  const [revokeError, setRevokeError] = useState('')

  const selectedSpace = spaces.find(s => s.space_id === selectedSpaceId) ?? spaces[0] ?? null

  const loadSpaces = useCallback(async (signal?: AbortSignal) => {
    const capturedScope = scopeKey
    setLoading(true)
    setErrorMessage('')
    try {
      const res = await callArkme<ArkmeTeamDataSpacesListResult>('miniapps.team.data-spaces.list', {
        expectedAccountKey: accountKey,
        teamRef,
        limit: 50,
      }, signal)
      if (signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
      const nextSpaces = Array.isArray(res?.items) ? res.items : []
      setSpaces(nextSpaces)
      setCanManageTeam(Boolean(res?.can_manage_team || initialCanManageTeam))
      setSelectedSpaceId(prev => (prev && nextSpaces.some(s => s.space_id === prev) ? prev : (nextSpaces[0]?.space_id ?? '')))
    } catch (err) {
      if (signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setErrorMessage(err instanceof Error ? err.message : tr('加载团队共享数据空间失败'))
    } finally {
      if (!signal?.aborted && mountedRef.current && scopeKeyRef.current === capturedScope) {
        setLoading(false)
      }
    }
  }, [accountKey, initialCanManageTeam, scopeKey, teamRef])

  const loadBindings = useCallback(async (spaceId: string, signal?: AbortSignal) => {
    if (!spaceId) {
      setBindings([])
      return
    }
    const capturedScope = scopeKey
    setBindingsLoading(true)
    setBindingsError('')
    try {
      const res = await callArkme<ArkmeTeamDataSpaceBindingsListResult>('miniapps.team.data-spaces.bindings.list', {
        expectedAccountKey: accountKey,
        teamRef,
        spaceId,
        includeRevoked: false,
        limit: 50,
      }, signal)
      if (signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setBindings(Array.isArray(res?.items) ? res.items : [])
    } catch (err) {
      if (signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setBindingsError(err instanceof Error ? err.message : tr('加载挂载绑定失败'))
    } finally {
      if (!signal?.aborted && mountedRef.current && scopeKeyRef.current === capturedScope) {
        setBindingsLoading(false)
      }
    }
  }, [accountKey, scopeKey, teamRef])

  useEffect(() => {
    const controller = new AbortController()
    void loadSpaces(controller.signal)
    return () => controller.abort()
  }, [loadSpaces])

  useEffect(() => {
    if (!selectedSpace?.space_id) {
      setBindings([])
      return
    }
    const controller = new AbortController()
    setPendingRevokeId('')
    setRevokeError('')
    void loadBindings(selectedSpace.space_id, controller.signal)
    return () => controller.abort()
  }, [selectedSpace?.space_id, loadBindings])

  useEffect(() => {
    if (!showGrantForm || !grantConsumerExtId.trim()) {
      setConsumerMounts([])
      setConsumerInspectNote('')
      return
    }
    const controller = new AbortController()
    const capturedScope = scopeKey
    setConsumerInspecting(true)
    setConsumerInspectNote('')
    setConsumerMounts([])
    setGrantMountKey('')
    setGrantCollections([])
    void (async () => {
      try {
        const detail = await callArkme<ArkmeExtensionCatalogItem>('extensions.catalog.detail', {
          extensionId: grantConsumerExtId.trim(),
        }, controller.signal)
        if (controller.signal.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
        const mounts = readManifestTeamDataMounts(detail)
        setConsumerMounts(mounts)
        if (mounts.length > 0) {
          const first = mounts[0]!
          setGrantMountKey(first.mount_key)
          const spaceCols = new Set(selectedSpace?.collection_names ?? [])
          setGrantCollections(first.collections.map(c => c.name).filter(name => spaceCols.size === 0 || spaceCols.has(name)))
        } else {
          setConsumerInspectNote(tr('未在详情中读取到 team_data_mounts 声明，可手动填写挂载槽名并勾选集合（服务端会校验清单）。'))
        }
      } catch {
        if (controller.signal.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope) return
        setConsumerMounts([])
        setConsumerInspectNote(tr('读取消费端清单失败，可手动填写挂载槽名并勾选集合（服务端会校验清单）。'))
      } finally {
        if (!controller.signal.aborted && mountedRef.current && scopeKeyRef.current === capturedScope) {
          setConsumerInspecting(false)
        }
      }
    })()
    return () => controller.abort()
  }, [grantConsumerExtId, scopeKey, selectedSpace?.collection_names, showGrantForm])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const submitAdopt = async () => {
    if (adoptSubmitting) return
    const sourceExtId = adoptSourceExtId.trim()
    const slug = adoptSlug.trim()
    if (!sourceExtId || !slug) {
      setAdoptError(tr('请选择源小程序并填写空间 slug'))
      return
    }
    setAdoptSubmitting(true)
    setAdoptError('')
    try {
      const res = await callArkme<ArkmeTeamDataSpaceAdoptResult>('miniapps.team.data-spaces.adopt', {
        expectedAccountKey: accountKey,
        teamRef,
        sourceExtensionId: sourceExtId,
        slug,
        ...(adoptDisplayName.trim() ? { displayName: adoptDisplayName.trim() } : {}),
        ...(adoptDescription.trim() ? { description: adoptDescription.trim() } : {}),
      })
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setShowAdoptForm(false)
      setAdoptSlug('')
      setAdoptDisplayName('')
      setAdoptDescription('')
      setSelectedSpaceId(res.space.space_id)
      await loadSpaces()
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setAdoptError(err instanceof Error ? err.message : tr('认领共享数据空间失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === scopeKey) setAdoptSubmitting(false)
    }
  }

  const submitGrant = async () => {
    if (grantSubmitting || !selectedSpace) return
    const extId = grantConsumerExtId.trim()
    const mountKey = grantMountKey.trim()
    if (!extId || !mountKey || grantCollections.length === 0) {
      setGrantError(tr('请选择消费端小程序、填写挂载槽名并至少勾选一个只读集合'))
      return
    }
    setGrantSubmitting(true)
    setGrantError('')
    const collectionGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant> = {}
    for (const col of grantCollections) collectionGrants[col] = { read: true }
    try {
      await callArkme<ArkmeTeamDataSpaceBindingGrantResult>('miniapps.team.data-spaces.bindings.grant', {
        expectedAccountKey: accountKey,
        teamRef,
        spaceId: selectedSpace.space_id,
        extensionId: extId,
        mountKey,
        collectionGrants,
      })
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setShowGrantForm(false)
      setGrantMountKey('')
      setGrantCollections([])
      await loadBindings(selectedSpace.space_id)
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setGrantError(err instanceof Error ? err.message : tr('授权只读挂载失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === scopeKey) setGrantSubmitting(false)
    }
  }

  const confirmRevoke = async (bindingId: string) => {
    if (revokingId || !selectedSpace) return
    setRevokingId(bindingId)
    setRevokeError('')
    try {
      await callArkme<ArkmeTeamDataSpaceBindingRevokeResult>('miniapps.team.data-spaces.bindings.revoke', {
        expectedAccountKey: accountKey,
        teamRef,
        bindingId,
      })
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setPendingRevokeId('')
      await loadBindings(selectedSpace.space_id)
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return
      setRevokeError(err instanceof Error ? err.message : tr('撤销挂载绑定失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === scopeKey) setRevokingId('')
    }
  }

  const toggleGrantCollection = (col: string) => {
    setGrantCollections(prev => (prev.includes(col) ? prev.filter(item => item !== col) : [...prev, col]))
  }

  const inputStyle: CSSProperties = {
    height: 34,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    boxSizing: 'border-box',
    width: '100%',
  }

  const appNameMap = new Map(teamMiniApps.map(a => [a.extension_id, a.name]))

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('{v0} 共享数据空间', { v0: teamName })}
      data-team-data-space-modal="true"
      style={{
        position: 'fixed', inset: 0, zIndex: 1200,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 18,
      }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 'min(860px, 100%)', maxHeight: '86vh',
          display: 'grid', gridTemplateRows: 'auto 1fr',
          borderRadius: 16, overflow: 'hidden',
          border: `1px solid ${arkmeTheme.borderSoft}`,
          background: arkmeTheme.base, color: arkmeTheme.text,
          boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.layer1,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Database size={19} color={accent} weight="duotone" aria-hidden />
            <div>
              <div style={{ fontSize: 15, fontWeight: 650 }}>{tr('团队共享数据空间')}</div>
              <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('数据归属「{v0}」· 只读跨应用挂载与即时撤权', { v0: teamName })}</div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {canManageTeam && (
              <button
                type="button"
                data-team-data-space-open-adopt="true"
                onClick={() => { setShowAdoptForm(v => !v); setAdoptError('') }}
                style={{
                  height: 30, padding: '0 11px', borderRadius: 8, border: 0,
                  background: accent, color: '#fff',
                  display: 'inline-flex', alignItems: 'center', gap: 5,
                  font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                }}
              >
                <Plus size={13} weight="bold" aria-hidden />
                {tr('认领空间')}
              </button>
            )}
            <button
              type="button"
              aria-label={tr('关闭')}
              onClick={onClose}
              style={{
                width: 30, height: 30, borderRadius: 8,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: 'transparent', color: arkmeTheme.secondary,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
              }}
            >
              <X size={15} aria-hidden />
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ overflowY: 'auto', padding: 18, display: 'grid', gap: 16, alignContent: 'start' }}>
          {showAdoptForm && canManageTeam && (
            <section
              aria-label={tr('认领小程序数据为共享空间')}
              style={{
                padding: 14, borderRadius: 12,
                border: `1px solid ${accent}55`, background: arkmeTheme.layer1,
                display: 'grid', gap: 10,
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{tr('原地认领团队小程序数据（零迁移）')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                  {tr('源小程序')}
                  <select
                    data-team-data-space-adopt-source="true"
                    value={adoptSourceExtId}
                    onChange={e => setAdoptSourceExtId(e.target.value)}
                    style={inputStyle}
                  >
                    <option value="">{tr('请选择团队小程序')}</option>
                    {teamMiniApps.map(app => (
                      <option key={app.extension_id} value={app.extension_id}>{app.name} ({app.extension_id.slice(0, 10)}…)</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                  {tr('空间 slug（唯一标识）')}
                  <input
                    data-team-data-space-adopt-slug="true"
                    placeholder="attendance-core"
                    value={adoptSlug}
                    onChange={e => setAdoptSlug(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                  {tr('显示名称（可选）')}
                  <input
                    placeholder={tr('例如：考勤数据空间')}
                    value={adoptDisplayName}
                    onChange={e => setAdoptDisplayName(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                  {tr('说明（可选）')}
                  <input
                    placeholder={tr('供其他团队小程序只读挂载')}
                    value={adoptDescription}
                    onChange={e => setAdoptDescription(e.target.value)}
                    style={inputStyle}
                  />
                </label>
              </div>
              {adoptError && <div role="alert" style={{ fontSize: 12, color: '#d9534f' }}>{adoptError}</div>}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setShowAdoptForm(false)}
                  style={{
                    height: 30, padding: '0 12px', borderRadius: 8,
                    border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                    font: 'inherit', fontSize: 12, cursor: 'pointer',
                  }}
                >
                  {tr('取消')}
                </button>
                <button
                  type="button"
                  data-team-data-space-adopt-submit="true"
                  disabled={adoptSubmitting}
                  onClick={() => { void submitAdopt() }}
                  style={{
                    height: 30, padding: '0 14px', borderRadius: 8, border: 0,
                    background: accent, color: '#fff', font: 'inherit', fontSize: 12, fontWeight: 600,
                    cursor: adoptSubmitting ? 'default' : 'pointer', opacity: adoptSubmitting ? 0.7 : 1,
                  }}
                >
                  {adoptSubmitting ? tr('认领中…') : tr('确认认领')}
                </button>
              </div>
            </section>
          )}

          {loading && spaces.length === 0 ? (
            <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: arkmeTheme.secondary }}>{tr('正在加载共享数据空间…')}</div>
          ) : errorMessage && spaces.length === 0 ? (
            <div style={{ padding: 22, borderRadius: 12, border: `1px solid ${arkmeTheme.borderSoft}`, display: 'grid', gap: 10, justifyItems: 'center' }}>
              <div style={{ fontSize: 13, color: '#d9534f' }}>{errorMessage}</div>
              <button
                type="button"
                onClick={() => { void loadSpaces() }}
                style={{
                  height: 30, padding: '0 14px', borderRadius: 8, border: 0,
                  background: accent, color: '#fff', font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                }}
              >
                {tr('重试')}
              </button>
            </div>
          ) : spaces.length === 0 ? (
            <div
              data-team-data-space-empty="true"
              style={{
                padding: '28px 22px', borderRadius: 12, border: `1px dashed ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.layer1, textAlign: 'center', display: 'grid', gap: 8, justifyItems: 'center',
              }}
            >
              <Database size={30} color={accent} aria-hidden />
              <div style={{ fontSize: 14, fontWeight: 600 }}>{tr('暂无共享数据空间')}</div>
              <div style={{ fontSize: 12.5, color: arkmeTheme.secondary, maxWidth: 460, lineHeight: '19px' }}>
                {tr('将现有团队小程序的数据原地认领为共享数据空间后，团队管理员可将指定集合以只读方式安全授权给其他团队小程序共享使用。')}
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 270px) 1fr', gap: 14, alignItems: 'start' }}>
              {/* Space List */}
              <div style={{ display: 'grid', gap: 8 }}>
                {spaces.map(space => {
                  const active = selectedSpace?.space_id === space.space_id
                  return (
                    <button
                      key={space.space_id}
                      type="button"
                      data-team-data-space-item={space.slug}
                      onClick={() => { setSelectedSpaceId(space.space_id); setShowGrantForm(false) }}
                      style={{
                        textAlign: 'left', padding: '11px 12px', borderRadius: 10,
                        border: `1px solid ${active ? accent : arkmeTheme.borderSoft}`,
                        background: active ? `${accent}14` : arkmeTheme.layer1,
                        color: arkmeTheme.text, cursor: 'pointer', display: 'grid', gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{space.display_name || space.slug}</strong>
                        <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: accent }}>{space.slug}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: arkmeTheme.secondary, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span>{tr('{v0} 个集合', { v0: String(space.collection_names.length) })}</span>
                        {typeof space.stats?.doc_count === 'number' && (
                          <span>{tr('{v0} 条记录', { v0: String(space.stats.doc_count) })}</span>
                        )}
                        <span>v{space.schema_version}</span>
                      </div>
                    </button>
                  )
                })}
              </div>

              {/* Space Detail + Bindings */}
              {selectedSpace && (
                <div style={{ display: 'grid', gap: 12, padding: 14, borderRadius: 12, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'grid', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <strong style={{ fontSize: 14.5 }}>{selectedSpace.display_name || selectedSpace.slug}</strong>
                        <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: `${accent}1f`, color: accent, fontFamily: 'monospace' }}>
                          {selectedSpace.slug}
                        </span>
                      </div>
                      {selectedSpace.description && (
                        <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{selectedSpace.description}</div>
                      )}
                      <div style={{ fontSize: 11.5, color: arkmeTheme.caption }}>
                        {tr('集合：{v0}', { v0: selectedSpace.collection_names.join(', ') || tr('无') })}
                      </div>
                    </div>
                    {canManageTeam && (
                      <button
                        type="button"
                        data-team-data-space-open-grant="true"
                        onClick={() => {
                          setShowGrantForm(v => !v)
                          setGrantError('')
                          if (!grantConsumerExtId) {
                            const fallbackConsumer = teamMiniApps.find(a => a.extension_id !== selectedSpace.source_extension_id)
                            setGrantConsumerExtId(fallbackConsumer?.extension_id ?? '')
                          }
                        }}
                        style={{
                          height: 28, padding: '0 10px', borderRadius: 7,
                          border: `1px solid ${accent}`, background: 'transparent', color: accent,
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        <LinkSimple size={13} aria-hidden />
                        {tr('授权只读挂载')}
                      </button>
                    )}
                  </div>

                  {showGrantForm && canManageTeam && (
                    <div
                      style={{
                        padding: 12, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
                        background: arkmeTheme.base, display: 'grid', gap: 9,
                      }}
                    >
                      <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                        {tr('消费端小程序')}
                        <select
                          data-team-data-space-grant-consumer="true"
                          value={grantConsumerExtId}
                          onChange={e => setGrantConsumerExtId(e.target.value)}
                          style={inputStyle}
                        >
                          <option value="">{tr('请选择团队小程序')}</option>
                          {teamMiniApps.map(app => (
                            <option key={app.extension_id} value={app.extension_id}>{app.name} ({app.extension_id.slice(0, 10)}…)</option>
                          ))}
                        </select>
                      </label>
                      {consumerInspecting && <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{tr('正在检查消费端 team_data_mounts 声明…')}</div>}
                      {consumerInspectNote && <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{consumerInspectNote}</div>}
                      {consumerMounts.length > 0 && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {consumerMounts.map(m => (
                            <button
                              key={m.mount_key}
                              type="button"
                              onClick={() => {
                                setGrantMountKey(m.mount_key)
                                const spaceCols = new Set(selectedSpace.collection_names)
                                setGrantCollections(m.collections.map(c => c.name).filter(n => spaceCols.size === 0 || spaceCols.has(n)))
                              }}
                              style={{
                                height: 26, padding: '0 9px', borderRadius: 999,
                                border: `1px solid ${grantMountKey === m.mount_key ? accent : arkmeTheme.borderSoft}`,
                                background: grantMountKey === m.mount_key ? `${accent}1c` : 'transparent',
                                color: arkmeTheme.text, fontSize: 11.5, cursor: 'pointer',
                              }}
                            >
                              {m.label} ({m.mount_key})
                            </button>
                          ))}
                        </div>
                      )}
                      <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                        {tr('挂载槽 mount_key')}
                        <input
                          data-team-data-space-grant-mount-key="true"
                          placeholder="attendance_src"
                          value={grantMountKey}
                          onChange={e => setGrantMountKey(e.target.value)}
                          style={inputStyle}
                        />
                      </label>
                      <div style={{ display: 'grid', gap: 5 }}>
                        <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('只读授权集合（read: true）')}</span>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {selectedSpace.collection_names.filter(n => n !== 'attendance_devices').map(col => {
                            const checked = grantCollections.includes(col)
                            return (
                              <label key={col} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleGrantCollection(col)}
                                />
                                <span>{col}</span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                      {grantError && <div role="alert" style={{ fontSize: 12, color: '#d9534f' }}>{grantError}</div>}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => setShowGrantForm(false)}
                          style={{
                            height: 28, padding: '0 11px', borderRadius: 7,
                            border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                            font: 'inherit', fontSize: 12, cursor: 'pointer',
                          }}
                        >
                          {tr('取消')}
                        </button>
                        <button
                          type="button"
                          data-team-data-space-grant-submit="true"
                          disabled={grantSubmitting}
                          onClick={() => { void submitGrant() }}
                          style={{
                            height: 28, padding: '0 12px', borderRadius: 7, border: 0,
                            background: accent, color: '#fff', font: 'inherit', fontSize: 12, fontWeight: 600,
                            cursor: grantSubmitting ? 'default' : 'pointer',
                          }}
                        >
                          {grantSubmitting ? tr('授权中…') : tr('确认只读授权')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Active Bindings */}
                  <div style={{ display: 'grid', gap: 8 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>{tr('已授权只读挂载（{v0}）', { v0: String(bindings.length) })}</div>
                    {revokeError && <div role="alert" style={{ fontSize: 12, color: '#d9534f' }}>{revokeError}</div>}
                    {bindingsLoading ? (
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('加载绑定列表中…')}</div>
                    ) : bindingsError ? (
                      <div style={{ fontSize: 12, color: '#d9534f' }}>{bindingsError}</div>
                    ) : bindings.length === 0 ? (
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('当前暂无活跃挂载绑定。')}</div>
                    ) : (
                      <div style={{ display: 'grid', gap: 7 }}>
                        {bindings.map(binding => {
                          const readCols = Object.entries(binding.collection_grants)
                            .filter(([, g]) => g.read === true)
                            .map(([k]) => k)
                            .sort()
                          const isPendingConfirm = pendingRevokeId === binding.binding_id
                          return (
                            <div
                              key={binding.binding_id}
                              data-team-data-space-binding={binding.binding_id}
                              style={{
                                padding: '9px 11px', borderRadius: 9,
                                border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base,
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap',
                              }}
                            >
                              <div style={{ display: 'grid', gap: 2 }}>
                                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                                  {appNameMap.get(binding.extension_id) || binding.extension_id}
                                  <span style={{ marginLeft: 6, fontSize: 11, fontFamily: 'monospace', color: accent }}>
                                    mount:{binding.mount_key}
                                  </span>
                                </div>
                                <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>
                                  {tr('只读集合：{v0}', { v0: readCols.join(', ') || tr('无') })}
                                  {binding.approved_version ? ` · v${binding.approved_version}` : ''}
                                </div>
                              </div>
                              {canManageTeam && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  {isPendingConfirm ? (
                                    <>
                                      <button
                                        type="button"
                                        data-team-data-space-revoke-confirm={binding.binding_id}
                                        disabled={revokingId === binding.binding_id}
                                        onClick={() => { void confirmRevoke(binding.binding_id) }}
                                        style={{
                                          height: 26, padding: '0 9px', borderRadius: 6, border: 0,
                                          background: '#d9534f', color: '#fff', font: 'inherit', fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                                        }}
                                      >
                                        {revokingId === binding.binding_id ? tr('撤销中…') : tr('确认撤销')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setPendingRevokeId('')}
                                        style={{
                                          height: 26, padding: '0 8px', borderRadius: 6,
                                          border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                                          font: 'inherit', fontSize: 11.5, cursor: 'pointer',
                                        }}
                                      >
                                        {tr('取消')}
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      data-team-data-space-revoke={binding.binding_id}
                                      onClick={() => setPendingRevokeId(binding.binding_id)}
                                      style={{
                                        height: 26, padding: '0 9px', borderRadius: 6,
                                        border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: '#d9534f',
                                        display: 'inline-flex', alignItems: 'center', gap: 4,
                                        font: 'inherit', fontSize: 11.5, cursor: 'pointer',
                                      }}
                                    >
                                      <Trash size={12} aria-hidden />
                                      {tr('撤销绑定')}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
