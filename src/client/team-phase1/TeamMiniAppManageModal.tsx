// PARITY_SPEC: docs/feature-parity/team-miniapp-admin.md (跨端对齐必读：团队管理员小程序全生命周期控制台桌面端 UI)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { CloudArrowUp } from '@phosphor-icons/react/dist/icons/CloudArrowUp'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type {
  ArkmeMiniAppIconRegenerateResult,
  ArkmeMiniAppPublishPublicResult,
  ArkmeMiniAppPublishTeamResult,
  ArkmeMiniAppPurgeResult,
  ArkmeMiniAppRestoreResult,
  ArkmeMiniAppTrashResult,
  ArkmeMiniAppUnpublishResult,
  ArkmeTeamManagedMiniAppItemView,
  ArkmeTeamManagedMiniAppsListResult,
  ArkmeTeamMiniAppStateFilter,
} from '../../extensions/types.js'
import { callArkme } from '../api.js'
import { arkmeTheme } from '../arkme-theme.js'
import { ArkmeExtensionAvatar } from '../ArkmeExtensionAvatar.js'
import { tr, useArkmeLocale } from '../locale.js'
import { arkmeUi } from '../ui-controller.js'

export interface TeamMiniAppManageModalProps {
  accountKey: string
  teamRef: string
  teamName: string
  accentColor?: string | undefined
  initialExtensionId?: string | undefined
  onOpenMiniApp(extensionId: string): void
  onChanged(): void
  onClose(): void
}

type ManageTabKey = Exclude<ArkmeTeamMiniAppStateFilter, 'all'>

const MANAGE_TABS: Array<{ key: ManageTabKey; label: string }> = [
  { key: 'published', label: '已上架' },
  { key: 'offline', label: '已下架 / 草稿' },
  { key: 'review', label: '审核中 / 异常' },
  { key: 'trashed', label: '回收站' },
]

function statusBadge(item: ArkmeTeamManagedMiniAppItemView): { label: string; bg: string; color: string } {
  if (item.status === 'trashed' || item.release_state === 'trashed') {
    const days = typeof item.remaining_days === 'number' && item.remaining_days > 0
      ? tr('回收站 · 剩 {v0} 天', { v0: String(item.remaining_days) })
      : tr('回收站')
    return { label: days, bg: 'rgba(180, 35, 24, 0.12)', color: '#b42318' }
  }
  if (item.status === 'pending_review') {
    return { label: tr('审核中'), bg: 'rgba(217, 119, 6, 0.14)', color: '#b45309' }
  }
  if (item.status === 'audit_rejected' || item.status === 'suspended' || item.moderation_hold) {
    return { label: item.status === 'suspended' ? tr('已暂停') : tr('审核未通过'), bg: 'rgba(180, 35, 24, 0.12)', color: '#b42318' }
  }
  if (item.visibility === 'public') {
    return { label: tr('公开上架'), bg: 'rgba(16, 185, 129, 0.14)', color: '#047857' }
  }
  if (item.visibility === 'team') {
    return { label: tr('团队内部'), bg: 'rgba(37, 99, 235, 0.12)', color: '#1d4ed8' }
  }
  return { label: tr('团队已下架'), bg: 'rgba(100, 116, 139, 0.14)', color: '#475569' }
}

export function TeamMiniAppManageModal({
  accountKey,
  teamRef,
  teamName,
  accentColor,
  initialExtensionId,
  onOpenMiniApp,
  onChanged,
  onClose,
}: TeamMiniAppManageModalProps) {
  useArkmeLocale()
  const accent = accentColor || arkmeTheme.accent
  const [activeTab, setActiveTab] = useState<ManageTabKey>('published')
  const [searchText, setSearchText] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const scopeKey = `${accountKey}:${teamRef}:${activeTab}:${debouncedSearch}`
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [items, setItems] = useState<ArkmeTeamManagedMiniAppItemView[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loadedScopeKey, setLoadedScopeKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [busyExtId, setBusyExtId] = useState('')

  // Inline metadata edit state
  const [editingExtId, setEditingExtId] = useState('')
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')

  // Inline confirmations (unpublish / trash / purge / purge-all)
  const [confirmAction, setConfirmAction] = useState<{
    kind: 'unpublish' | 'trash' | 'purge' | 'purge_all'
    extensionId?: string
    name?: string
  } | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchText.trim())
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchText])

  const loadList = useCallback(async (options?: { offset?: number; append?: boolean; signal?: AbortSignal }) => {
    const offset = options?.offset ?? 0
    const append = options?.append === true
    const capturedScope = scopeKey
    const seq = ++reqSeqRef.current
    if (append) {
      setLoadingMore(true)
    } else {
      setLoadedScopeKey('')
      setItems([])
      setTotal(0)
      setHasMore(false)
      setLoading(true)
      setLoadingMore(false)
      setErrorMessage('')
    }
    try {
      const res = await callArkme<ArkmeTeamManagedMiniAppsListResult>('miniapps.team.manage-list', {
        expectedAccountKey: accountKey,
        teamRef,
        stateFilter: activeTab,
        ...(debouncedSearch !== '' ? { search: debouncedSearch } : {}),
        limit: 50,
        offset,
      }, options?.signal)
      if (options?.signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope || seq !== reqSeqRef.current) return
      const nextItems = Array.isArray(res?.items) ? res.items : []
      setItems(prev => {
        if (!append) return nextItems
        const seen = new Set(prev.map(it => it.extension_id))
        return [...prev, ...nextItems.filter(it => !seen.has(it.extension_id))]
      })
      setTotal(typeof res?.total === 'number' ? res.total : nextItems.length)
      setHasMore(res?.has_more === true)
      setLoadedScopeKey(capturedScope)
    } catch (err) {
      if (options?.signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope || seq !== reqSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('加载团队小程序管理列表失败'))
    } finally {
      if (!options?.signal?.aborted && mountedRef.current && scopeKeyRef.current === capturedScope && seq === reqSeqRef.current) {
        if (append) setLoadingMore(false)
        else setLoading(false)
      }
    }
  }, [accountKey, activeTab, debouncedSearch, scopeKey, teamRef])

  useEffect(() => {
    const controller = new AbortController()
    setConfirmAction(null)
    setEditingExtId('')
    void loadList({ offset: 0, append: false, signal: controller.signal })
    return () => controller.abort()
  }, [loadList, refreshTick])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && busyExtId === '') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busyExtId, onClose])

  const startEdit = (item: ArkmeTeamManagedMiniAppItemView) => {
    setConfirmAction(null)
    setActionNotice('')
    setErrorMessage('')
    setEditingExtId(item.extension_id)
    setEditName(item.name)
    setEditDescription(item.description || '')
  }

  const submitEdit = async (item: ArkmeTeamManagedMiniAppItemView) => {
    const nextName = editName.trim()
    if (!nextName || busyExtId !== '') return
    setBusyExtId(item.extension_id)
    setErrorMessage('')
    setActionNotice('')
    try {
      await callArkme('miniapps.metadata.update', {
        extensionId: item.extension_id,
        name: nextName,
        description: editDescription.trim(),
        visibility: item.visibility === 'public' || item.visibility === 'team' ? item.visibility : 'private',
        clientMutationId: crypto.randomUUID(),
      })
      if (!mountedRef.current) return
      setEditingExtId('')
      setActionNotice(tr('已保存「{v0}」的资料修改', { v0: nextName }))
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('保存资料失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handlePublishTeam = async (item: ArkmeTeamManagedMiniAppItemView, options?: { useDraft?: boolean }) => {
    if (busyExtId !== '') return
    setBusyExtId(item.extension_id)
    setErrorMessage('')
    setActionNotice('')
    setConfirmAction(null)
    const targetVersion = (
      options?.useDraft
        ? (item.latest_draft_version || item.latest_version || '')
        : (item.latest_version || item.latest_draft_version || '')
    ).trim()
    try {
      const res = await callArkme<Omit<ArkmeMiniAppPublishTeamResult, 'team_id'>>('miniapps.team.publish', {
        extensionId: item.extension_id,
        teamRef,
        ...(targetVersion !== '' ? { version: targetVersion } : {}),
        name: item.name,
        description: item.description,
        ...(item.age_rating ? { ageRating: item.age_rating } : {}),
      })
      if (!mountedRef.current) return
      if (!res?.published) {
        setErrorMessage(tr('发布到团队内部尚未完成，请刷新确认状态'))
        return
      }
      setActionNotice(
        options?.useDraft && targetVersion !== ''
          ? tr('已将「{v0}」草稿 v{v1} 发布到团队内部', { v0: item.name, v1: targetVersion })
          : (item.visibility === 'public'
            ? tr('已将「{v0}」切换为仅本团队内部可见', { v0: item.name })
            : tr('已将「{v0}」发布到团队内部', { v0: item.name })),
      )
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('发布到团队内部失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handlePublishPublic = async (item: ArkmeTeamManagedMiniAppItemView, options?: { useDraft?: boolean }) => {
    if (busyExtId !== '') return
    setBusyExtId(item.extension_id)
    setErrorMessage('')
    setActionNotice('')
    setConfirmAction(null)
    const targetVersion = (
      options?.useDraft
        ? (item.latest_draft_version || item.latest_version || '')
        : (item.latest_version || item.latest_draft_version || '')
    ).trim()
    try {
      const res = await callArkme<Omit<ArkmeMiniAppPublishPublicResult, 'team_id'>>('miniapps.visibility.publish', {
        extensionId: item.extension_id,
        ...(targetVersion !== '' ? { version: targetVersion } : {}),
        name: item.name,
        description: item.description,
        ...(item.age_rating ? { ageRating: item.age_rating } : {}),
        publisherType: 'team',
        teamRef,
      })
      if (!mountedRef.current) return
      if (res?.audit_status === 'rejected') {
        setErrorMessage(res.audit_reason || tr('安全审核未通过，请修改后重试'))
        return
      }
      setActionNotice(
        res?.published
          ? (options?.useDraft && targetVersion !== ''
            ? tr('已将「{v0}」草稿 v{v1} 公开上架至小程序市集', { v0: item.name, v1: targetVersion })
            : tr('已将「{v0}」公开上架至小程序市集', { v0: item.name }))
          : tr('已提交「{v0}」公开审核，请稍后刷新查看状态', { v0: item.name }),
      )
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('公开上架失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handleUnpublish = async (extensionId: string, name: string) => {
    if (busyExtId !== '') return
    setBusyExtId(extensionId)
    setErrorMessage('')
    setActionNotice('')
    try {
      await callArkme<Omit<ArkmeMiniAppUnpublishResult, 'team_id'>>('miniapps.visibility.unpublish', {
        extensionId,
        teamRef,
      })
      if (!mountedRef.current) return
      setConfirmAction(null)
      setActionNotice(tr('已下架「{v0}」；仍归属本团队，可在「已下架 / 草稿」随时重新上架', { v0: name }))
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('下架失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handleTrash = async (extensionId: string, name: string) => {
    if (busyExtId !== '') return
    setBusyExtId(extensionId)
    setErrorMessage('')
    setActionNotice('')
    try {
      await callArkme<ArkmeMiniAppTrashResult>('miniapps.trash', { extensionId })
      if (!mountedRef.current) return
      setConfirmAction(null)
      setActionNotice(tr('已将「{v0}」移入团队回收站（30 天内可恢复）', { v0: name }))
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('移入回收站失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handleRestore = async (item: ArkmeTeamManagedMiniAppItemView) => {
    if (busyExtId !== '') return
    setBusyExtId(item.extension_id)
    setErrorMessage('')
    setActionNotice('')
    setConfirmAction(null)
    try {
      await callArkme<Omit<ArkmeMiniAppRestoreResult, 'team_id'>>('miniapps.trash.restore', {
        extensionId: item.extension_id,
        teamRef,
      })
      if (!mountedRef.current) return
      setActionNotice(tr('已恢复「{v0}」至「已下架 / 草稿」，可随时重新上架', { v0: item.name }))
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('恢复小程序失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handlePurge = async (extensionId?: string, purgeAll?: boolean) => {
    if (busyExtId !== '') return
    if (purgeAll && (loading || errorMessage !== '' || loadedScopeKey !== scopeKey || debouncedSearch !== '' || !items.some(it => it.can_purge))) {
      return
    }
    setBusyExtId(purgeAll ? '__purge_all__' : (extensionId ?? '__purge__'))
    setErrorMessage('')
    setActionNotice('')
    try {
      await callArkme<ArkmeMiniAppPurgeResult>('miniapps.trash.purge', {
        teamRef,
        ...(purgeAll ? { purgeAll: true } : { extensionId }),
      })
      if (!mountedRef.current) return
      setConfirmAction(null)
      setActionNotice(purgeAll ? tr('已清空团队回收站') : tr('已彻底删除该团队小程序'))
      onChanged()
      setRefreshTick(t => t + 1)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('彻底删除失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handleRegenerateIcon = async (item: ArkmeTeamManagedMiniAppItemView) => {
    if (busyExtId !== '') return
    setBusyExtId(item.extension_id)
    setErrorMessage('')
    setActionNotice('')
    try {
      await callArkme<ArkmeMiniAppIconRegenerateResult>('miniapps.icon.regenerate', {
        extensionId: item.extension_id,
      })
      if (!mountedRef.current) return
      setActionNotice(tr('已为「{v0}」提交 AI 重新生成图标，稍后将自动更新', { v0: item.name }))
      onChanged()
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('AI 重新生成图标失败'))
    } finally {
      if (mountedRef.current) setBusyExtId('')
    }
  }

  const handleUpgradeWithArko = (item: ArkmeTeamManagedMiniAppItemView) => {
    const ver = item.latest_draft_version || item.latest_version || ''
    const prompt = tr(
      '请帮我修改升级团队小程序「{v0}」（ID: {v1}{v2}，当前状态：{v3}）：请先拉取/查看它的源码，再告诉我可优化的地方并等待我的修改要求。',
      {
        v0: item.name,
        v1: item.extension_id,
        v2: ver ? `，当前版本 v${ver}` : '',
        v3: statusBadge(item).label,
      },
    )
    onClose()
    arkmeUi.showArkoWithPrefill(prompt)
  }

  return (
    <div
      style={styles.backdrop}
      data-team-miniapp-manage-modal="true"
      onMouseDown={event => {
        if (event.target === event.currentTarget && busyExtId === '') onClose()
      }}
    >
      <section style={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="arkme-team-miniapp-manage-title">
        <header style={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ ...styles.iconBox, background: `${accent}18`, color: accent }}>
              <PuzzlePiece size={18} weight="bold" aria-hidden />
            </span>
            <div>
              <h3 id="arkme-team-miniapp-manage-title" style={styles.title}>
                {tr('管理「{v0}」团队小程序', { v0: teamName })}
              </h3>
              <p style={styles.subtitle}>
                {tr('团队创建者与管理员可直接修改、升级、切换团队/公开可见范围、下架或管理回收站')}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={tr('关闭')}
            style={styles.closeBtn}
            disabled={busyExtId !== ''}
            onClick={onClose}
          >
            <X size={16} aria-hidden />
          </button>
        </header>

        {/* Tabs + Search Bar */}
        <div style={styles.toolbar}>
          <div style={styles.tabs} role="tablist" aria-label={tr('团队小程序状态筛选')}>
            {MANAGE_TABS.map(tab => {
              const active = activeTab === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-team-miniapp-manage-tab={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    ...styles.tabBtn,
                    ...(active ? { background: accent, color: '#fff', borderColor: accent } : {}),
                  }}
                >
                  {tr(tab.label)}
                </button>
              )
            })}
          </div>
          <div style={styles.searchWrap}>
            <MagnifyingGlass size={14} color={arkmeTheme.secondary} aria-hidden />
            <input
              type="search"
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
              placeholder={tr('搜索名称或简介…')}
              data-team-miniapp-manage-search="true"
              style={styles.searchInput}
            />
          </div>
        </div>

        {(errorMessage !== '' || actionNotice !== '') && (
          <div style={styles.bannerWrap}>
            {errorMessage !== '' && <div role="alert" style={styles.errorBanner}>{errorMessage}</div>}
            {actionNotice !== '' && <div role="status" style={styles.noticeBanner}>{actionNotice}</div>}
          </div>
        )}

        {/* Confirm Bar for Purge All — requires loaded unfiltered scope, no error/loading, and server can_purge */}
        {activeTab === 'trashed' && !loading && errorMessage === '' && loadedScopeKey === scopeKey && items.length > 0 && items.some(it => it.can_purge) && (
          <div style={styles.trashTopBar}>
            <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>
              {debouncedSearch !== ''
                ? tr('当前处于搜索筛选状态（命中 {v0} 个）；清空整个团队回收站需先清除搜索关键词', { v0: String(total) })
                : tr('回收站内小程序保留 30 天，到期后将自动永久清除（共 {v0} 个）', { v0: String(total) })}
            </span>
            {debouncedSearch === '' && (confirmAction?.kind === 'purge_all' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  style={styles.smallBtn}
                  disabled={busyExtId !== ''}
                  onClick={() => setConfirmAction(null)}
                >
                  {tr('取消')}
                </button>
                <button
                  type="button"
                  data-team-miniapp-purge-all-confirm="true"
                  style={styles.dangerBtn}
                  disabled={busyExtId !== ''}
                  onClick={() => { void handlePurge(undefined, true) }}
                >
                  {busyExtId === '__purge_all__' ? tr('清空中…') : tr('确认清空全部 {v0} 个', { v0: String(total) })}
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-team-miniapp-purge-all="true"
                style={styles.dangerGhostBtn}
                disabled={busyExtId !== ''}
                onClick={() => setConfirmAction({ kind: 'purge_all' })}
              >
                {tr('清空团队回收站')}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div style={styles.body}>
          {loading ? (
            <div style={styles.emptyBox}>{tr('正在加载团队小程序…')}</div>
          ) : items.length === 0 ? (
            <div style={styles.emptyBox} data-team-miniapp-manage-empty="true">
              {activeTab === 'trashed'
                ? tr('团队回收站为空')
                : debouncedSearch !== ''
                  ? tr('未找到匹配「{v0}」的团队小程序', { v0: debouncedSearch })
                  : tr('当前分组下暂无团队小程序')}
            </div>
          ) : (
            <div style={styles.list}>
              {items.map(item => {
                const badge = statusBadge(item)
                const isBusy = busyExtId === item.extension_id
                const isEditing = editingExtId === item.extension_id
                const isHighlighted = initialExtensionId === item.extension_id
                const hasDraft = Boolean(item.latest_draft_version && item.latest_draft_version !== item.latest_version)
                const itemConfirm = confirmAction?.extensionId === item.extension_id ? confirmAction : null

                return (
                  <article
                    key={item.extension_id}
                    data-team-managed-miniapp={item.extension_id}
                    style={{
                      ...styles.card,
                      ...(isHighlighted ? { borderColor: accent } : {}),
                    }}
                  >
                    <div style={styles.cardTop}>
                      <ArkmeExtensionAvatar extensionId={item.extension_id} iconRef={item.icon_ref} size={42} />
                      <div style={{ minWidth: 0, flex: 1, display: 'grid', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 14, color: arkmeTheme.text }}>{item.name}</strong>
                          <span style={{ ...styles.badge, background: badge.bg, color: badge.color }}>{badge.label}</span>
                          {item.latest_version && (
                            <span style={styles.metaChip}>v{item.latest_version}</span>
                          )}
                          {hasDraft && (
                            <span style={{ ...styles.metaChip, background: 'rgba(124, 58, 237, 0.12)', color: '#6d28d9' }}>
                              {tr('待发草稿 v{v0}', { v0: item.latest_draft_version! })}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: '17px' }}>
                          {item.description || tr('暂无简介')}
                        </div>
                        {item.moderation_hold_reason && (
                          <div style={{ fontSize: 11.5, color: '#b42318' }}>{item.moderation_hold_reason}</div>
                        )}
                      </div>
                    </div>

                    {isEditing && (
                      <div style={styles.editBox} data-team-miniapp-edit-form={item.extension_id}>
                        <input
                          value={editName}
                          maxLength={120}
                          disabled={isBusy}
                          placeholder={tr('小程序名称')}
                          onChange={e => setEditName(e.target.value)}
                          style={styles.input}
                        />
                        <textarea
                          value={editDescription}
                          maxLength={2000}
                          disabled={isBusy}
                          placeholder={tr('小程序简介')}
                          onChange={e => setEditDescription(e.target.value)}
                          style={styles.textarea}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button type="button" style={styles.smallBtn} disabled={isBusy} onClick={() => setEditingExtId('')}>
                            {tr('取消')}
                          </button>
                          <button
                            type="button"
                            data-team-miniapp-edit-save={item.extension_id}
                            style={{ ...styles.primarySmallBtn, background: accent }}
                            disabled={isBusy || editName.trim() === ''}
                            onClick={() => { void submitEdit(item) }}
                          >
                            {isBusy ? tr('保存中…') : tr('保存资料')}
                          </button>
                        </div>
                      </div>
                    )}

                    {itemConfirm && (
                      <div role="alert" style={styles.confirmBox}>
                        <span style={{ fontSize: 12 }}>
                          {itemConfirm.kind === 'unpublish'
                            ? tr('确认下架「{v0}」？下架后仅团队创建者与管理员可见，并可随时重新上架。', { v0: item.name })
                            : itemConfirm.kind === 'trash'
                              ? tr('确认将「{v0}」移入团队回收站？30 天内可随时恢复。', { v0: item.name })
                              : tr('确认彻底删除「{v0}」？此操作不可撤销！', { v0: item.name })}
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" style={styles.smallBtn} disabled={isBusy} onClick={() => setConfirmAction(null)}>
                            {tr('取消')}
                          </button>
                          <button
                            type="button"
                            data-team-miniapp-confirm-exec={`${itemConfirm.kind}:${item.extension_id}`}
                            style={styles.dangerBtn}
                            disabled={isBusy}
                            onClick={() => {
                              if (itemConfirm.kind === 'unpublish') void handleUnpublish(item.extension_id, item.name)
                              else if (itemConfirm.kind === 'trash') void handleTrash(item.extension_id, item.name)
                              else void handlePurge(item.extension_id, false)
                            }}
                          >
                            {isBusy ? tr('处理中…') : tr('确认')}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Action Bar strictly driven by server capability flags */}
                    <div style={styles.actions}>
                      {item.status === 'active' && (
                        <button
                          type="button"
                          style={{ ...styles.primarySmallBtn, background: accent }}
                          disabled={isBusy}
                          onClick={() => onOpenMiniApp(item.extension_id)}
                        >
                          {tr('打开体验')}
                        </button>
                      )}
                      {item.can_edit_metadata && (
                        <button
                          type="button"
                          data-team-miniapp-action={`edit:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => startEdit(item)}
                        >
                          <PencilSimple size={12} aria-hidden />
                          {tr('编辑信息')}
                        </button>
                      )}
                      {item.can_manage_media && (
                        <button
                          type="button"
                          data-team-miniapp-action={`icon:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => { void handleRegenerateIcon(item) }}
                        >
                          <Sparkle size={12} aria-hidden />
                          {tr('AI 换图标')}
                        </button>
                      )}
                      {item.status === 'active' && (item.can_push_draft || item.can_customize) && (
                        <button
                          type="button"
                          data-team-miniapp-action={`upgrade:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => handleUpgradeWithArko(item)}
                        >
                          {tr('用 Arko 升级')}
                        </button>
                      )}
                      {item.can_publish_team && item.visibility !== 'team' && (
                        <button
                          type="button"
                          data-team-miniapp-action={`publish-team:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => { void handlePublishTeam(item, { useDraft: false }) }}
                        >
                          <CloudArrowUp size={12} aria-hidden />
                          {item.visibility === 'public' ? tr('转为仅团队内部') : tr('上架到团队内部')}
                        </button>
                      )}
                      {item.can_publish_team && hasDraft && (
                        <button
                          type="button"
                          data-team-miniapp-action={`publish-team-draft:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => { void handlePublishTeam(item, { useDraft: true }) }}
                        >
                          <CloudArrowUp size={12} aria-hidden />
                          {tr('发布草稿 v{v0} 到团队', { v0: item.latest_draft_version! })}
                        </button>
                      )}
                      {item.can_publish_public && item.visibility !== 'public' && (
                        <button
                          type="button"
                          data-team-miniapp-action={`publish-public:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => { void handlePublishPublic(item, { useDraft: false }) }}
                        >
                          <CloudArrowUp size={12} aria-hidden />
                          {tr('公开上架')}
                        </button>
                      )}
                      {item.can_publish_public && hasDraft && (
                        <button
                          type="button"
                          data-team-miniapp-action={`publish-public-draft:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => { void handlePublishPublic(item, { useDraft: true }) }}
                        >
                          <CloudArrowUp size={12} aria-hidden />
                          {tr('公开草稿 v{v0}', { v0: item.latest_draft_version! })}
                        </button>
                      )}
                      {item.can_unpublish && (
                        <button
                          type="button"
                          data-team-miniapp-action={`unpublish:${item.extension_id}`}
                          style={styles.smallBtn}
                          disabled={isBusy}
                          onClick={() => setConfirmAction({ kind: 'unpublish', extensionId: item.extension_id, name: item.name })}
                        >
                          {tr('下架')}
                        </button>
                      )}
                      {item.can_trash && (
                        <button
                          type="button"
                          data-team-miniapp-action={`trash:${item.extension_id}`}
                          style={styles.dangerGhostBtn}
                          disabled={isBusy}
                          onClick={() => setConfirmAction({ kind: 'trash', extensionId: item.extension_id, name: item.name })}
                        >
                          <Trash size={12} aria-hidden />
                          {tr('移入回收站')}
                        </button>
                      )}
                      {item.can_restore && (
                        <button
                          type="button"
                          data-team-miniapp-action={`restore:${item.extension_id}`}
                          style={{ ...styles.primarySmallBtn, background: accent }}
                          disabled={isBusy}
                          onClick={() => { void handleRestore(item) }}
                        >
                          <ArrowCounterClockwise size={12} aria-hidden />
                          {tr('恢复')}
                        </button>
                      )}
                      {item.can_purge && (
                        <button
                          type="button"
                          data-team-miniapp-action={`purge:${item.extension_id}`}
                          style={styles.dangerGhostBtn}
                          disabled={isBusy}
                          onClick={() => setConfirmAction({ kind: 'purge', extensionId: item.extension_id, name: item.name })}
                        >
                          <Trash size={12} aria-hidden />
                          {tr('彻底删除')}
                        </button>
                      )}
                    </div>
                  </article>
                )
              })}

              {hasMore && (
                <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 6 }}>
                  <button
                    type="button"
                    style={styles.smallBtn}
                    disabled={loadingMore}
                    onClick={() => { void loadList({ offset: items.length, append: true }) }}
                  >
                    {loadingMore ? tr('加载中…') : tr('加载更多')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 93,
    display: 'grid',
    placeItems: 'center',
    background: 'rgba(15, 23, 42, .44)',
    padding: 20,
    boxSizing: 'border-box',
  },
  dialog: {
    width: 'min(760px, 100%)',
    maxHeight: 'calc(100vh - 48px)',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    boxShadow: '0 24px 64px rgba(15, 23, 42, .26)',
    overflow: 'hidden',
  },
  header: {
    padding: '15px 18px 13px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
  },
  title: { margin: 0, fontSize: 16, fontWeight: 700 },
  subtitle: { margin: '3px 0 0', fontSize: 12, color: arkmeTheme.secondary },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    border: 0,
    background: 'transparent',
    color: arkmeTheme.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
  },
  toolbar: {
    padding: '11px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tabs: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  tabBtn: {
    height: 28,
    padding: '0 11px',
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  searchWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    minWidth: 180,
  },
  searchInput: {
    border: 0,
    outline: 'none',
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    width: 150,
  },
  bannerWrap: { padding: '8px 18px 0', display: 'grid', gap: 6 },
  errorBanner: {
    padding: '8px 11px',
    borderRadius: 8,
    background: 'rgba(180, 35, 24, 0.1)',
    color: '#b42318',
    fontSize: 12,
  },
  noticeBanner: {
    padding: '8px 11px',
    borderRadius: 8,
    background: 'rgba(16, 185, 129, 0.12)',
    color: '#047857',
    fontSize: 12,
  },
  trashTopBar: {
    padding: '8px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  body: {
    padding: '14px 18px 18px',
    overflowY: 'auto',
    flex: 1,
  },
  emptyBox: {
    padding: '32px 16px',
    borderRadius: 12,
    border: `1px dashed ${arkmeTheme.borderSoft}`,
    textAlign: 'center',
    color: arkmeTheme.secondary,
    fontSize: 13,
  },
  list: { display: 'grid', gap: 10 },
  card: {
    padding: '13px 14px',
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer1,
    display: 'grid',
    gap: 10,
  },
  cardTop: { display: 'flex', alignItems: 'flex-start', gap: 11 },
  badge: {
    fontSize: 11,
    fontWeight: 650,
    padding: '1px 7px',
    borderRadius: 999,
  },
  metaChip: {
    fontSize: 11,
    padding: '1px 6px',
    borderRadius: 6,
    background: arkmeTheme.layer2,
    color: arkmeTheme.secondary,
  },
  editBox: {
    padding: 10,
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    display: 'grid',
    gap: 8,
  },
  input: {
    width: '100%',
    height: 32,
    padding: '0 9px',
    borderRadius: 7,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    boxSizing: 'border-box',
  },
  textarea: {
    width: '100%',
    minHeight: 54,
    padding: '7px 9px',
    borderRadius: 7,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    resize: 'vertical',
    boxSizing: 'border-box',
  },
  confirmBox: {
    padding: '9px 11px',
    borderRadius: 9,
    background: 'rgba(180, 35, 24, 0.08)',
    border: '1px solid rgba(180, 35, 24, 0.2)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  actions: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  primarySmallBtn: {
    height: 27,
    padding: '0 10px',
    borderRadius: 7,
    border: 0,
    color: '#fff',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    font: 'inherit',
    fontSize: 11.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  smallBtn: {
    height: 27,
    padding: '0 9px',
    borderRadius: 7,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    font: 'inherit',
    fontSize: 11.5,
    fontWeight: 550,
    cursor: 'pointer',
  },
  dangerGhostBtn: {
    height: 27,
    padding: '0 9px',
    borderRadius: 7,
    border: '1px solid rgba(180, 35, 24, 0.28)',
    background: 'transparent',
    color: '#b42318',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    font: 'inherit',
    fontSize: 11.5,
    fontWeight: 550,
    cursor: 'pointer',
  },
  dangerBtn: {
    height: 27,
    padding: '0 10px',
    borderRadius: 7,
    border: 0,
    background: '#b42318',
    color: '#fff',
    font: 'inherit',
    fontSize: 11.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
}
