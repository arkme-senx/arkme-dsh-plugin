// PARITY_SPEC: docs/feature-parity/miniapp-platform.md (跨端对齐必读：团队共享数据空间认领、动态权限挂载授权、CAS 冲突刷新与即时撤权桌面端 UI)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Database } from '@phosphor-icons/react/dist/icons/Database'
import { LinkSimple } from '@phosphor-icons/react/dist/icons/LinkSimple'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type {
  ArkmeTeamDataSpaceAdoptResult,
  ArkmeTeamDataSpaceBindingGrantResult,
  ArkmeTeamDataSpaceBindingRevokeResult,
  ArkmeTeamDataSpaceBindingView,
  ArkmeTeamDataSpaceBindingsListResult,
  ArkmeTeamDataSpaceCollectionGrant,
  ArkmeTeamDataSpaceCollectionGrantSpec,
  ArkmeTeamDataSpaceView,
  ArkmeTeamDataSpacesListResult,
} from '../../extensions/types.js'
import type { TeamMiniAppCatalogItem } from '../../team-phase1-contract.js'
import { callArkme } from '../api.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr, useArkmeLocale } from '../locale.js'

export interface TeamDataSpaceModalProps {
  accountKey: string
  teamRef: string
  teamName: string
  accentColor?: string | undefined
  initialCanManageTeam?: boolean | undefined
  teamMiniApps: TeamMiniAppCatalogItem[]
  onClose(): void
}

function appendUniqueById<T>(prev: T[], next: T[], getId: (item: T) => string): T[] {
  const seen = new Set(prev.map(getId))
  const out = [...prev]
  for (const item of next) {
    const id = getId(item)
    if (!seen.has(id)) {
      seen.add(id)
      out.push(item)
    }
  }
  return out
}

const TEAM_DATA_SPACE_MAX_COLLECTIONS = 48

function resolveGrantableSpecs(space: ArkmeTeamDataSpaceView): ArkmeTeamDataSpaceCollectionGrantSpec[] {
  if (Array.isArray(space.grantable_collections)) {
    return space.grantable_collections
  }
  // Graceful read-only fallback for older servers that do not send grantable_collections.
  return space.collection_names
    .filter(name => name !== 'attendance_devices')
    .map(name => ({
      name,
      can_grant_read: true,
      can_grant_write: false,
      can_grant_delete: false,
      write_policy: '',
      delete_policy: '',
      visibility_mode: '',
      mountable: true,
      write_enabled_in_env: false,
    }))
}

function hasAnyGrantPermission(grant: ArkmeTeamDataSpaceCollectionGrant | undefined): boolean {
  if (!grant) return false
  return grant.read === true
    || grant.write === true
    || grant.delete === true
    || (Array.isArray(grant.actions) && grant.actions.length > 0)
}

function cloneGrantDraftMap(raw: Record<string, ArkmeTeamDataSpaceCollectionGrant>): Record<string, ArkmeTeamDataSpaceCollectionGrant> {
  const out: Record<string, ArkmeTeamDataSpaceCollectionGrant> = {}
  for (const [k, g] of Object.entries(raw)) {
    out[k] = {
      ...(g.read ? { read: true } : {}),
      ...(g.write ? { write: true } : {}),
      ...(g.delete ? { delete: true } : {}),
      ...(Array.isArray(g.actions) && g.actions.length > 0 ? { actions: [...g.actions] } : {}),
      ...(g.extra && typeof g.extra === 'object' && !Array.isArray(g.extra) ? { extra: structuredClone(g.extra) } : {}),
    }
  }
  return out
}

function formatGrantSummary(grants: Record<string, ArkmeTeamDataSpaceCollectionGrant>): string {
  const parts: string[] = []
  for (const [col, g] of Object.entries(grants).sort(([a], [b]) => a.localeCompare(b))) {
    const perms: string[] = []
    if (g.read) perms.push(tr('读'))
    if (g.write) perms.push(tr('写'))
    if (g.delete) perms.push(tr('删'))
    if (Array.isArray(g.actions) && g.actions.length > 0) perms.push(`actions:${g.actions.join('/')}`)
    if (perms.length > 0) parts.push(`${col}(${perms.join('·')})`)
  }
  return parts.join(', ') || tr('无')
}

function isGrantRevisionConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; body?: { code?: unknown; reason?: unknown }; reason?: unknown }
  const codes = [e.code, e.reason, e.body?.code, e.body?.reason].filter((v): v is string => typeof v === 'string')
  return codes.includes('team_data_space_binding_revision_conflict')
    || codes.includes('team_data_space_policy_revision_conflict')
}

interface PendingGrantConfirmState {
  reasons: string[]
  payload: {
    spaceId: string
    extensionId: string
    mountKey: string
    expectedBindingRevision: number
    extra?: Record<string, unknown>
    collectionGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
  }
}

export function TeamDataSpaceModal({
  accountKey,
  teamRef,
  teamName,
  accentColor,
  teamMiniApps,
  onClose,
}: TeamDataSpaceModalProps) {
  useArkmeLocale()
  const accent = accentColor || arkmeTheme.accent
  const scopeKey = `${accountKey}:${teamRef}`
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const mountedRef = useRef(true)
  const spacesReqSeqRef = useRef(0)
  const bindingsReqSeqRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const [spaces, setSpaces] = useState<ArkmeTeamDataSpaceView[]>([])
  const [spacesHasMore, setSpacesHasMore] = useState(false)
  const [spacesNextCursor, setSpacesNextCursor] = useState('')
  const [spacesLoadingMore, setSpacesLoadingMore] = useState(false)
  // Authoritative permission strictly comes from server `can_manage_team === true` (never optimistic prop OR).
  const [canManageTeam, setCanManageTeam] = useState(false)
  const [spacesLoaded, setSpacesLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [errorMessage, setErrorMessage] = useState('')
  const [selectedSpaceId, setSelectedSpaceId] = useState('')

  const selectedSpace = spaces.find(s => s.space_id === selectedSpaceId) ?? spaces[0] ?? null
  const selectedSpaceIdRef = useRef(selectedSpace?.space_id ?? '')
  selectedSpaceIdRef.current = selectedSpace?.space_id ?? ''

  const [bindings, setBindings] = useState<ArkmeTeamDataSpaceBindingView[]>([])
  const [bindingsHasMore, setBindingsHasMore] = useState(false)
  const [bindingsNextCursor, setBindingsNextCursor] = useState('')
  const [bindingsLoadingMore, setBindingsLoadingMore] = useState(false)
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

  // Grant / edit form state (write/delete/actions/new collection default UNCHECKED)
  const [showGrantForm, setShowGrantForm] = useState(false)
  const [editingBindingId, setEditingBindingId] = useState('')
  const editingBindingIdRef = useRef(editingBindingId)
  editingBindingIdRef.current = editingBindingId
  const [grantExpectedRevision, setGrantExpectedRevision] = useState(0)
  const [grantBindingExtra, setGrantBindingExtra] = useState<Record<string, unknown> | undefined>(undefined)
  const [grantConsumerExtId, setGrantConsumerExtId] = useState('')
  const [grantMountKey, setGrantMountKey] = useState('')
  const [grantDrafts, setGrantDrafts] = useState<Record<string, ArkmeTeamDataSpaceCollectionGrant>>({})
  const [enableNewCol, setEnableNewCol] = useState(false)
  const [newColName, setNewColName] = useState('')
  const [newColGrant, setNewColGrant] = useState<ArkmeTeamDataSpaceCollectionGrant>({ read: true })
  const [grantPendingConfirm, setGrantPendingConfirm] = useState<PendingGrantConfirmState | null>(null)
  const [grantSubmitting, setGrantSubmitting] = useState(false)
  const [grantError, setGrantError] = useState('')

  // Revoke state
  const [pendingRevokeId, setPendingRevokeId] = useState('')
  const [revokingId, setRevokingId] = useState('')
  const [revokeError, setRevokeError] = useState('')

  const loadSpaces = useCallback(async (options?: { cursor?: string; signal?: AbortSignal }) => {
    const cursor = options?.cursor?.trim() ?? ''
    const isLoadMore = cursor !== ''
    const capturedScope = scopeKey
    const reqSeq = ++spacesReqSeqRef.current
    if (isLoadMore) {
      setSpacesLoadingMore(true)
    } else {
      setLoading(true)
      setErrorMessage('')
    }
    try {
      const res = await callArkme<ArkmeTeamDataSpacesListResult>('miniapps.team.data-spaces.list', {
        expectedAccountKey: accountKey,
        teamRef,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      }, options?.signal)
      if (options?.signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope || reqSeq !== spacesReqSeqRef.current) return
      const nextItems = Array.isArray(res?.items) ? res.items : []
      setSpaces(prev => (isLoadMore ? appendUniqueById(prev, nextItems, s => s.space_id) : nextItems))
      setSpacesHasMore(res?.has_more === true && typeof res.next_cursor === 'string' && res.next_cursor.trim() !== '')
      setSpacesNextCursor(typeof res?.next_cursor === 'string' ? res.next_cursor.trim() : '')
      setCanManageTeam(res?.can_manage_team === true)
      setSpacesLoaded(true)
      if (!isLoadMore) {
        setSelectedSpaceId(prev => (prev && nextItems.some(s => s.space_id === prev) ? prev : (nextItems[0]?.space_id ?? '')))
      }
    } catch (err) {
      if (options?.signal?.aborted || !mountedRef.current || scopeKeyRef.current !== capturedScope || reqSeq !== spacesReqSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : tr('加载团队共享数据空间失败'))
    } finally {
      if (!options?.signal?.aborted && mountedRef.current && scopeKeyRef.current === capturedScope && reqSeq === spacesReqSeqRef.current) {
        if (isLoadMore) setSpacesLoadingMore(false)
        else setLoading(false)
      }
    }
  }, [accountKey, scopeKey, teamRef])

  const loadBindings = useCallback(async (spaceId: string, options?: { cursor?: string; signal?: AbortSignal }): Promise<{ items: ArkmeTeamDataSpaceBindingView[]; hasMore: boolean } | null> => {
    if (!spaceId || !canManageTeam) {
      setBindings([])
      setBindingsHasMore(false)
      setBindingsNextCursor('')
      return null
    }
    const cursor = options?.cursor?.trim() ?? ''
    const isLoadMore = cursor !== ''
    const capturedScope = scopeKey
    const reqSeq = ++bindingsReqSeqRef.current
    if (isLoadMore) {
      setBindingsLoadingMore(true)
    } else {
      setBindingsLoading(true)
      setBindingsError('')
    }
    try {
      const res = await callArkme<ArkmeTeamDataSpaceBindingsListResult>('miniapps.team.data-spaces.bindings.list', {
        expectedAccountKey: accountKey,
        teamRef,
        spaceId,
        includeRevoked: false,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      }, options?.signal)
      if (
        options?.signal?.aborted
        || !mountedRef.current
        || scopeKeyRef.current !== capturedScope
        || reqSeq !== bindingsReqSeqRef.current
        || selectedSpaceIdRef.current !== spaceId
      ) return null
      const nextItems = (Array.isArray(res?.items) ? res.items : []).filter(b => b.space_id === spaceId)
      const nextHasMore = res?.has_more === true && typeof res.next_cursor === 'string' && res.next_cursor.trim() !== ''
      setBindings(prev => (isLoadMore ? appendUniqueById(prev.filter(b => b.space_id === spaceId), nextItems, b => b.binding_id) : nextItems))
      setBindingsHasMore(nextHasMore)
      setBindingsNextCursor(typeof res?.next_cursor === 'string' ? res.next_cursor.trim() : '')
      return { items: nextItems, hasMore: nextHasMore }
    } catch (err) {
      if (
        options?.signal?.aborted
        || !mountedRef.current
        || scopeKeyRef.current !== capturedScope
        || reqSeq !== bindingsReqSeqRef.current
        || selectedSpaceIdRef.current !== spaceId
      ) return null
      setBindingsError(err instanceof Error ? err.message : tr('加载挂载绑定失败'))
      return null
    } finally {
      if (
        !options?.signal?.aborted
        && mountedRef.current
        && scopeKeyRef.current === capturedScope
        && reqSeq === bindingsReqSeqRef.current
        && selectedSpaceIdRef.current === spaceId
      ) {
        if (isLoadMore) setBindingsLoadingMore(false)
        else setBindingsLoading(false)
      }
    }
  }, [accountKey, canManageTeam, scopeKey, teamRef])

  useEffect(() => {
    const controller = new AbortController()
    setCanManageTeam(false)
    setSpacesLoaded(false)
    setBindings([])
    setBindingsHasMore(false)
    setBindingsNextCursor('')
    void loadSpaces({ signal: controller.signal })
    return () => controller.abort()
  }, [loadSpaces])

  useEffect(() => {
    // Advance request sequence & clear prior space bindings immediately on switch.
    bindingsReqSeqRef.current += 1
    setBindings([])
    setBindingsHasMore(false)
    setBindingsNextCursor('')
    setPendingRevokeId('')
    setRevokeError('')
    setBindingsError('')
    setGrantPendingConfirm(null)
    setEditingBindingId('')
    setGrantExpectedRevision(0)
    setGrantBindingExtra(undefined)
    if (!selectedSpace?.space_id || !spacesLoaded || !canManageTeam) {
      setBindingsLoading(false)
      return
    }
    const controller = new AbortController()
    void loadBindings(selectedSpace.space_id, { signal: controller.signal })
    return () => controller.abort()
  }, [canManageTeam, loadBindings, selectedSpace?.space_id, spacesLoaded])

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
      setAdoptError(tr('请选择或输入源小程序 ID 并填写空间 slug'))
      return
    }
    const capturedScope = scopeKey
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
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setShowAdoptForm(false)
      setAdoptSlug('')
      setAdoptDisplayName('')
      setAdoptDescription('')
      setSelectedSpaceId(res.space.space_id)
      await loadSpaces()
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setAdoptError(err instanceof Error ? err.message : tr('认领共享数据空间失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === capturedScope) setAdoptSubmitting(false)
    }
  }

  const resetGrantForm = () => {
    setEditingBindingId('')
    setGrantExpectedRevision(0)
    setGrantBindingExtra(undefined)
    setGrantMountKey('')
    setGrantDrafts({})
    setEnableNewCol(false)
    setNewColName('')
    setNewColGrant({ read: true })
    setGrantPendingConfirm(null)
    setGrantError('')
  }

  const openCreateGrantForm = () => {
    if (!selectedSpace) return
    if (showGrantForm && !editingBindingId) {
      setShowGrantForm(false)
      resetGrantForm()
      return
    }
    resetGrantForm()
    const fallbackConsumer = teamMiniApps.find(a => a.extension_id !== selectedSpace.source_extension_id)
    setGrantConsumerExtId(fallbackConsumer?.extension_id ?? '')
    setShowGrantForm(true)
  }

  const openEditGrantForm = (binding: ArkmeTeamDataSpaceBindingView) => {
    resetGrantForm()
    setEditingBindingId(binding.binding_id)
    setGrantExpectedRevision(binding.binding_revision)
    setGrantBindingExtra(binding.extra ? structuredClone(binding.extra) : undefined)
    setGrantConsumerExtId(binding.extension_id)
    setGrantMountKey(binding.mount_key)
    setGrantDrafts(cloneGrantDraftMap(binding.collection_grants))
    setShowGrantForm(true)
  }

  const executeGrantSubmit = async (payload: PendingGrantConfirmState['payload']) => {
    if (grantSubmitting) return
    const capturedScope = scopeKey
    setGrantSubmitting(true)
    setGrantError('')
    try {
      await callArkme<ArkmeTeamDataSpaceBindingGrantResult>('miniapps.team.data-spaces.bindings.grant', {
        expectedAccountKey: accountKey,
        teamRef,
        spaceId: payload.spaceId,
        extensionId: payload.extensionId,
        mountKey: payload.mountKey,
        expectedBindingRevision: payload.expectedBindingRevision,
        ...(payload.extra ? { extra: payload.extra } : {}),
        collectionGrants: payload.collectionGrants,
      })
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setShowGrantForm(false)
      resetGrantForm()
      if (selectedSpaceIdRef.current === payload.spaceId) {
        await Promise.all([loadSpaces(), loadBindings(payload.spaceId)])
      }
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setGrantPendingConfirm(null)
      if (isGrantRevisionConflictError(err)) {
        const capturedEditingId = editingBindingIdRef.current
        setGrantError(tr('该挂载授权或空间策略版本已变更，已自动刷新最新状态，请核对后重新提交。'))
        if (selectedSpaceIdRef.current === payload.spaceId) {
          const [, freshBindings] = await Promise.all([loadSpaces(), loadBindings(payload.spaceId)])
          if (
            !mountedRef.current
            || scopeKeyRef.current !== capturedScope
            || selectedSpaceIdRef.current !== payload.spaceId
            || editingBindingIdRef.current !== capturedEditingId
          ) return
          if (capturedEditingId && freshBindings !== null) {
            const fresh = freshBindings.items.find(b => b.binding_id === capturedEditingId)
            if (fresh) {
              setGrantExpectedRevision(fresh.binding_revision)
              setGrantBindingExtra(fresh.extra ? structuredClone(fresh.extra) : undefined)
              setGrantDrafts(cloneGrantDraftMap(fresh.collection_grants))
              setGrantError(tr('该挂载授权或空间策略版本已变更，已同步最新权限与版本号（rev {v0}），请核对后重新提交。', { v0: String(fresh.binding_revision) }))
            } else if (!freshBindings.hasMore) {
              setShowGrantForm(false)
              resetGrantForm()
              setBindingsError(tr('该挂载授权已被并发撤销或移除，已退出编辑态并刷新列表。'))
            }
          }
        }
      } else {
        setGrantError(err instanceof Error ? err.message : tr('授权挂载失败'))
      }
    } finally {
      if (mountedRef.current && scopeKeyRef.current === capturedScope) setGrantSubmitting(false)
    }
  }

  const submitGrant = async () => {
    if (grantSubmitting || !selectedSpace) return
    const targetSpaceId = selectedSpace.space_id
    const extId = grantConsumerExtId.trim()
    const mountKey = grantMountKey.trim()
    if (!extId || !mountKey) {
      setGrantError(tr('请选择或输入消费端小程序 ID 并填写挂载槽名'))
      return
    }
    const collectionGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant> = {}
    const elevatedReasons: string[] = []
    const existingColSet = new Set(selectedSpace.collection_names)

    for (const [col, draft] of Object.entries(grantDrafts)) {
      if (!hasAnyGrantPermission(draft)) continue
      const next: ArkmeTeamDataSpaceCollectionGrant = {
        ...(draft.read ? { read: true } : {}),
        ...(draft.write ? { write: true } : {}),
        ...(draft.delete ? { delete: true } : {}),
        ...(Array.isArray(draft.actions) && draft.actions.length > 0 ? { actions: [...draft.actions] } : {}),
        ...(draft.extra && typeof draft.extra === 'object' && !Array.isArray(draft.extra) ? { extra: structuredClone(draft.extra) } : {}),
      }
      collectionGrants[col] = next
      if (next.write) elevatedReasons.push(tr('{v0}: 写入（write）', { v0: col }))
      if (next.delete) elevatedReasons.push(tr('{v0}: 删除（delete）', { v0: col }))
      if (next.actions && next.actions.length > 0) elevatedReasons.push(tr('{v0}: 受控动作（{v1}）', { v0: col, v1: next.actions.join(', ') }))
      if (!existingColSet.has(col)) elevatedReasons.push(tr('{v0}: 注册新扩展集合（create_if_absent）', { v0: col }))
    }

    if (enableNewCol) {
      const colName = newColName.trim()
      if (!colName || !/^[a-zA-Z0-9_-]{1,48}$/.test(colName) || colName === 'attendance_devices') {
        setGrantError(tr('请填写合法的新扩展集合名（1..48 位字母/数字/下划线/短横线）'))
        return
      }
      if (existingColSet.has(colName)) {
        setGrantError(tr('集合「{v0}」已存在于该空间，请直接在上方动态能力矩阵中勾选权限。', { v0: colName }))
        return
      }
      if (!hasAnyGrantPermission(newColGrant)) {
        setGrantError(tr('新扩展集合至少需要勾选一项权限'))
        return
      }
      const nextNew: ArkmeTeamDataSpaceCollectionGrant = {
        ...(newColGrant.read ? { read: true } : {}),
        ...(newColGrant.write ? { write: true } : {}),
        ...(newColGrant.delete ? { delete: true } : {}),
      }
      collectionGrants[colName] = nextNew
      elevatedReasons.push(tr('{v0}: 注册新扩展集合（create_if_absent）', { v0: colName }))
      if (nextNew.write) elevatedReasons.push(tr('{v0}: 写入（write）', { v0: colName }))
      if (nextNew.delete) elevatedReasons.push(tr('{v0}: 删除（delete）', { v0: colName }))
    }

    if (Object.keys(collectionGrants).length === 0) {
      setGrantError(tr('请至少为一个集合勾选权限'))
      return
    }

    const matchedExisting = !editingBindingId
      ? bindings.find(b => b.space_id === targetSpaceId && b.extension_id === extId && b.mount_key === mountKey && b.status === 'active')
      : undefined
    const effectiveRevision = editingBindingId ? grantExpectedRevision : (matchedExisting?.binding_revision ?? 0)
    const effectiveExtra = editingBindingId
      ? grantBindingExtra
      : (matchedExisting?.extra ? structuredClone(matchedExisting.extra) : undefined)
    const payload: PendingGrantConfirmState['payload'] = {
      spaceId: targetSpaceId,
      extensionId: extId,
      mountKey,
      expectedBindingRevision: effectiveRevision,
      ...(effectiveExtra ? { extra: effectiveExtra } : {}),
      collectionGrants,
    }
    if (elevatedReasons.length > 0) {
      setGrantError('')
      setGrantPendingConfirm({ reasons: elevatedReasons, payload })
      return
    }
    await executeGrantSubmit(payload)
  }

  const confirmRevoke = async (binding: ArkmeTeamDataSpaceBindingView) => {
    if (revokingId || !selectedSpace) return
    const targetSpaceId = selectedSpace.space_id
    if (binding.space_id !== targetSpaceId) return
    const capturedScope = scopeKey
    setRevokingId(binding.binding_id)
    setRevokeError('')
    try {
      await callArkme<ArkmeTeamDataSpaceBindingRevokeResult>('miniapps.team.data-spaces.bindings.revoke', {
        expectedAccountKey: accountKey,
        teamRef,
        bindingId: binding.binding_id,
      })
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setPendingRevokeId('')
      if (selectedSpaceIdRef.current === targetSpaceId) {
        await loadBindings(targetSpaceId)
      }
    } catch (err) {
      if (!mountedRef.current || scopeKeyRef.current !== capturedScope) return
      setRevokeError(err instanceof Error ? err.message : tr('撤销挂载绑定失败'))
    } finally {
      if (mountedRef.current && scopeKeyRef.current === capturedScope) setRevokingId('')
    }
  }

  const toggleGrantFlag = (col: string, flag: 'read' | 'write' | 'delete') => {
    setGrantPendingConfirm(null)
    setGrantDrafts(prev => {
      const cur = prev[col] ?? {}
      const nextVal = !cur[flag]
      const updated: ArkmeTeamDataSpaceCollectionGrant = {
        ...cur,
        [flag]: nextVal,
        ...(flag === 'write' && !nextVal ? { delete: false } : {}),
      }
      if (!nextVal) delete updated[flag]
      if (flag === 'write' && !nextVal) delete updated.delete
      return { ...prev, [col]: updated }
    })
  }

  const toggleGrantAction = (col: string, action: string) => {
    setGrantPendingConfirm(null)
    setGrantDrafts(prev => {
      const cur = prev[col] ?? {}
      const existing = Array.isArray(cur.actions) ? cur.actions : []
      const nextActions = existing.includes(action)
        ? existing.filter(a => a !== action)
        : [...existing, action]
      const updated: ArkmeTeamDataSpaceCollectionGrant = { ...cur }
      if (nextActions.length > 0) updated.actions = nextActions
      else delete updated.actions
      return { ...prev, [col]: updated }
    })
  }

  const grantableSpecs = selectedSpace ? resolveGrantableSpecs(selectedSpace) : []
  const writeEnabledInEnv = grantableSpecs.length > 0
    ? grantableSpecs.some(s => s.write_enabled_in_env)
    : false
  const spaceAtCollectionLimit = selectedSpace
    ? selectedSpace.collection_names.length >= TEAM_DATA_SPACE_MAX_COLLECTIONS
    : false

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
  const visibleBindings = selectedSpace
    ? bindings.filter(b => b.space_id === selectedSpace.space_id)
    : []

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
              <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('数据归属「{v0}」· 受控跨应用挂载授权与即时撤权', { v0: teamName })}</div>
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
                  {tr('源小程序（可选择或直接输入 mp-...）')}
                  <select
                    data-team-data-space-adopt-source-select="true"
                    value={teamMiniApps.some(a => a.extension_id === adoptSourceExtId) ? adoptSourceExtId : ''}
                    onChange={e => { if (e.target.value) setAdoptSourceExtId(e.target.value) }}
                    style={inputStyle}
                  >
                    <option value="">{tr('从当前列表选择，或在下方手动输入')}</option>
                    {teamMiniApps.map(app => (
                      <option key={app.extension_id} value={app.extension_id}>{app.name} ({app.extension_id.slice(0, 10)}…)</option>
                    ))}
                  </select>
                  <input
                    data-team-data-space-adopt-source="true"
                    placeholder="mp-..."
                    value={adoptSourceExtId}
                    onChange={e => setAdoptSourceExtId(e.target.value)}
                    style={inputStyle}
                  />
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
                      onClick={() => {
                        setSelectedSpaceId(space.space_id)
                        setShowGrantForm(false)
                        setGrantError('')
                      }}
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
                {spacesHasMore && (
                  <button
                    type="button"
                    data-team-data-space-load-more="true"
                    disabled={spacesLoadingMore}
                    onClick={() => { void loadSpaces({ cursor: spacesNextCursor }) }}
                    style={{
                      height: 30, padding: '0 12px', borderRadius: 8,
                      border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                      font: 'inherit', fontSize: 12, cursor: spacesLoadingMore ? 'default' : 'pointer',
                    }}
                  >
                    {spacesLoadingMore ? tr('加载中…') : tr('加载更多')}
                  </button>
                )}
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
                        onClick={openCreateGrantForm}
                        style={{
                          height: 28, padding: '0 10px', borderRadius: 7,
                          border: `1px solid ${accent}`, background: 'transparent', color: accent,
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        <LinkSimple size={13} aria-hidden />
                        {tr('授权挂载')}
                      </button>
                    )}
                  </div>

                  {showGrantForm && canManageTeam && (
                    <div
                      data-team-data-space-grant-form="true"
                      style={{
                        padding: 12, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
                        background: arkmeTheme.base, display: 'grid', gap: 10,
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {editingBindingId
                          ? tr('编辑挂载授权（rev {v0}）', { v0: String(grantExpectedRevision) })
                          : tr('新建挂载授权')}
                      </div>
                      <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                        {tr('消费端小程序（可选择或直接输入 mp-...）')}
                        <select
                          data-team-data-space-grant-consumer-select="true"
                          disabled={Boolean(editingBindingId)}
                          value={teamMiniApps.some(a => a.extension_id === grantConsumerExtId) ? grantConsumerExtId : ''}
                          onChange={e => { if (e.target.value) { setGrantConsumerExtId(e.target.value); setGrantPendingConfirm(null) } }}
                          style={inputStyle}
                        >
                          <option value="">{tr('从当前列表选择，或在下方手动输入')}</option>
                          {teamMiniApps.map(app => (
                            <option key={app.extension_id} value={app.extension_id}>{app.name} ({app.extension_id.slice(0, 10)}…)</option>
                          ))}
                        </select>
                        <input
                          data-team-data-space-grant-consumer="true"
                          disabled={Boolean(editingBindingId)}
                          placeholder="mp-..."
                          value={grantConsumerExtId}
                          onChange={e => { setGrantConsumerExtId(e.target.value); setGrantPendingConfirm(null) }}
                          style={inputStyle}
                        />
                      </label>
                      <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>
                        {tr('由后端可授权集合清单动态驱动；写、删、受控动作与新集合注册默认不勾选，勾选后提交前需二次确认。')}
                      </div>
                      {!writeEnabledInEnv && (
                        <div
                          data-team-data-space-write-disabled-notice="true"
                          style={{
                            padding: '7px 10px', borderRadius: 8,
                            border: '1px solid rgba(217, 155, 38, 0.4)',
                            background: 'rgba(217, 155, 38, 0.1)',
                            fontSize: 11.5, color: arkmeTheme.text,
                          }}
                        >
                          {tr('当前环境暂未开放共享写入与受控动作，仍可正常授予只读权限。')}
                        </div>
                      )}
                      <label style={{ display: 'grid', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
                        {tr('挂载槽 mount_key')}
                        <input
                          data-team-data-space-grant-mount-key="true"
                          disabled={Boolean(editingBindingId)}
                          placeholder="attendance_src"
                          value={grantMountKey}
                          onChange={e => { setGrantMountKey(e.target.value); setGrantPendingConfirm(null) }}
                          style={inputStyle}
                        />
                      </label>
                      <div style={{ display: 'grid', gap: 7 }}>
                        <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('集合授权（动态能力矩阵）')}</span>
                        <div style={{ display: 'grid', gap: 6 }}>
                          {grantableSpecs.filter(spec => spec.mountable !== false).map(spec => {
                            const draft = grantDrafts[spec.name] ?? {}
                            const actions = Array.isArray(spec.available_actions) ? spec.available_actions : []
                            const selectedActions = Array.isArray(draft.actions) ? draft.actions : []
                            const extraActions = selectedActions.filter(a => !actions.includes(a))
                            const allActionChoices = [...actions, ...extraActions]
                            return (
                              <div
                                key={spec.name}
                                data-team-data-space-grant-col={spec.name}
                                style={{
                                  padding: '8px 10px', borderRadius: 8,
                                  border: `1px solid ${arkmeTheme.borderSoft}`,
                                  background: arkmeTheme.layer1,
                                  display: 'grid', gap: 5,
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                  <strong style={{ fontSize: 12.5, fontFamily: 'monospace' }}>{spec.name}</strong>
                                  <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>
                                    {[
                                      spec.server_only_write ? tr('仅受控动作') : '',
                                      spec.write_policy ? `write:${spec.write_policy}` : '',
                                      spec.visibility_mode ? `vis:${spec.visibility_mode}` : '',
                                      spec.owner_extension_id ? `ext:${spec.owner_extension_id.slice(0, 9)}…` : '',
                                    ].filter(Boolean).join(' · ')}
                                  </span>
                                </div>
                                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: spec.can_grant_read ? 'pointer' : 'default' }}>
                                    <input
                                      type="checkbox"
                                      data-grant-col={spec.name}
                                      data-grant-perm="read"
                                      checked={draft.read === true}
                                      disabled={!spec.can_grant_read && draft.read !== true}
                                      onChange={() => toggleGrantFlag(spec.name, 'read')}
                                    />
                                    <span>{tr('读取 (read)')}</span>
                                  </label>
                                  {(spec.can_grant_write || draft.write === true || (!spec.server_only_write && !spec.write_enabled_in_env)) && (
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, opacity: spec.can_grant_write || draft.write === true ? 1 : 0.55 }}>
                                      <input
                                        type="checkbox"
                                        data-grant-col={spec.name}
                                        data-grant-perm="write"
                                        checked={draft.write === true}
                                        disabled={!spec.can_grant_write && draft.write !== true}
                                        onChange={() => toggleGrantFlag(spec.name, 'write')}
                                      />
                                      <span>{tr('写入 (write)')}</span>
                                    </label>
                                  )}
                                  {(spec.can_grant_delete || draft.delete === true || (!spec.server_only_write && !spec.write_enabled_in_env)) && (
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, opacity: (spec.can_grant_delete && draft.write === true) || draft.delete === true ? 1 : 0.55 }}>
                                      <input
                                        type="checkbox"
                                        data-grant-col={spec.name}
                                        data-grant-perm="delete"
                                        checked={draft.delete === true}
                                        disabled={(!spec.can_grant_delete || draft.write !== true) && draft.delete !== true}
                                        onChange={() => toggleGrantFlag(spec.name, 'delete')}
                                      />
                                      <span>{tr('删除 (delete)')}</span>
                                    </label>
                                  )}
                                  {allActionChoices.map(action => {
                                    const checked = selectedActions.includes(action)
                                    const enabled = actions.includes(action)
                                    return (
                                      <label key={action} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, opacity: enabled || checked ? 1 : 0.55 }}>
                                        <input
                                          type="checkbox"
                                          data-grant-col={spec.name}
                                          data-grant-action={action}
                                          checked={checked}
                                          disabled={!enabled && !checked}
                                          onChange={() => toggleGrantAction(spec.name, action)}
                                        />
                                        <span style={{ fontFamily: 'monospace', fontSize: 11 }}>{action}</span>
                                      </label>
                                    )
                                  })}
                                </div>
                              </div>
                            )
                          })}
                        </div>

                        {/* Optional new extension collection registration (default UNCHECKED) */}
                        <div style={{ paddingTop: 4, display: 'grid', gap: 6 }}>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: arkmeTheme.secondary, opacity: writeEnabledInEnv && !spaceAtCollectionLimit ? 1 : 0.6 }}>
                            <input
                              type="checkbox"
                              data-team-data-space-enable-new-col="true"
                              checked={enableNewCol}
                              disabled={!writeEnabledInEnv || spaceAtCollectionLimit}
                              onChange={e => { setEnableNewCol(e.target.checked); setGrantPendingConfirm(null) }}
                            />
                            <span>
                              {spaceAtCollectionLimit
                                ? tr('空间集合数已达上限（48），无法注册新集合')
                                : tr('同时批准新扩展集合注册（create_if_absent）')}
                            </span>
                          </label>
                          {enableNewCol && writeEnabledInEnv && !spaceAtCollectionLimit && (
                            <div style={{ padding: 9, borderRadius: 8, border: `1px dashed ${arkmeTheme.borderSoft}`, display: 'grid', gap: 6 }}>
                              <input
                                data-team-data-space-new-col-name="true"
                                placeholder={tr('新扩展集合名（需已在消费端 manifest 声明 create_if_absent）')}
                                value={newColName}
                                onChange={e => { setNewColName(e.target.value); setGrantPendingConfirm(null) }}
                                style={inputStyle}
                              />
                              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <input
                                    type="checkbox"
                                    data-team-data-space-new-col-perm="read"
                                    checked={newColGrant.read === true}
                                    onChange={() => { setGrantPendingConfirm(null); setNewColGrant(prev => ({ ...prev, read: !prev.read })) }}
                                  />
                                  <span>{tr('读取 (read)')}</span>
                                </label>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <input
                                    type="checkbox"
                                    data-team-data-space-new-col-perm="write"
                                    checked={newColGrant.write === true}
                                    onChange={() => { setGrantPendingConfirm(null); setNewColGrant(prev => ({ ...prev, write: !prev.write, ...(!prev.write ? {} : { delete: false }) })) }}
                                  />
                                  <span>{tr('写入 (write)')}</span>
                                </label>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, opacity: newColGrant.write === true ? 1 : 0.55 }}>
                                  <input
                                    type="checkbox"
                                    data-team-data-space-new-col-perm="delete"
                                    checked={newColGrant.delete === true}
                                    disabled={newColGrant.write !== true}
                                    onChange={() => { setGrantPendingConfirm(null); setNewColGrant(prev => ({ ...prev, delete: !prev.delete })) }}
                                  />
                                  <span>{tr('删除 (delete)')}</span>
                                </label>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {grantPendingConfirm && (
                        <div
                          data-team-data-space-grant-confirm-box="true"
                          style={{
                            padding: '9px 11px', borderRadius: 8,
                            border: '1px solid rgba(217, 83, 79, 0.45)',
                            background: 'rgba(217, 83, 79, 0.08)',
                            display: 'grid', gap: 6, fontSize: 12,
                          }}
                        >
                          <strong style={{ color: '#c0392b' }}>{tr('高权限授权二次确认')}</strong>
                          <div style={{ color: arkmeTheme.text }}>
                            {tr('本次授权包含写入、删除、受控动作或新集合注册：')}
                          </div>
                          <ul style={{ margin: 0, paddingLeft: 18, color: arkmeTheme.text }}>
                            {grantPendingConfirm.reasons.map(reason => (
                              <li key={reason}>{reason}</li>
                            ))}
                          </ul>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                            <button
                              type="button"
                              onClick={() => setGrantPendingConfirm(null)}
                              style={{
                                height: 26, padding: '0 10px', borderRadius: 6,
                                border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                                font: 'inherit', fontSize: 11.5, cursor: 'pointer',
                              }}
                            >
                              {tr('返回修改')}
                            </button>
                            <button
                              type="button"
                              data-team-data-space-grant-confirm-submit="true"
                              disabled={grantSubmitting}
                              onClick={() => { void executeGrantSubmit(grantPendingConfirm.payload) }}
                              style={{
                                height: 26, padding: '0 11px', borderRadius: 6, border: 0,
                                background: '#c0392b', color: '#fff',
                                font: 'inherit', fontSize: 11.5, fontWeight: 600, cursor: grantSubmitting ? 'default' : 'pointer',
                              }}
                            >
                              {grantSubmitting ? tr('授权中…') : tr('确认授予上述权限')}
                            </button>
                          </div>
                        </div>
                      )}

                      {grantError && <div role="alert" style={{ fontSize: 12, color: '#d9534f' }}>{grantError}</div>}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => { setShowGrantForm(false); resetGrantForm() }}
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
                          {grantSubmitting ? tr('授权中…') : editingBindingId ? tr('保存授权') : tr('提交授权')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Active Bindings (admin-only per backend contract) */}
                  <div style={{ display: 'grid', gap: 8 }}>
                    {!canManageTeam ? (
                      <div
                        data-team-data-space-member-readonly="true"
                        style={{ fontSize: 12, color: arkmeTheme.secondary }}
                      >
                        {tr('当前为只读成员视图，挂载绑定管理仅限团队管理员查看与操作。')}
                      </div>
                    ) : (
                      <>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{tr('已授权挂载（{v0}）', { v0: String(visibleBindings.length) })}</div>
                        {revokeError && <div role="alert" style={{ fontSize: 12, color: '#d9534f' }}>{revokeError}</div>}
                        {bindingsLoading ? (
                          <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('加载绑定列表中…')}</div>
                        ) : bindingsError ? (
                          <div style={{ fontSize: 12, color: '#d9534f' }}>{bindingsError}</div>
                        ) : visibleBindings.length === 0 ? (
                          <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{tr('当前暂无活跃挂载绑定。')}</div>
                        ) : (
                          <div style={{ display: 'grid', gap: 7 }}>
                            {visibleBindings.map(binding => {
                              const grantSummary = formatGrantSummary(binding.collection_grants)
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
                                      {tr('权限：{v0}', { v0: grantSummary })}
                                      {` · rev ${binding.binding_revision}`}
                                      {binding.approved_version ? ` · v${binding.approved_version}` : ''}
                                    </div>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    {!isPendingConfirm && (
                                      <button
                                        type="button"
                                        data-team-data-space-edit={binding.binding_id}
                                        onClick={() => openEditGrantForm(binding)}
                                        style={{
                                          height: 26, padding: '0 9px', borderRadius: 6,
                                          border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                                          display: 'inline-flex', alignItems: 'center', gap: 4,
                                          font: 'inherit', fontSize: 11.5, cursor: 'pointer',
                                        }}
                                      >
                                        <PencilSimple size={12} aria-hidden />
                                        {tr('编辑权限')}
                                      </button>
                                    )}
                                    {isPendingConfirm ? (
                                      <>
                                        <button
                                          type="button"
                                          data-team-data-space-revoke-confirm={binding.binding_id}
                                          disabled={revokingId === binding.binding_id}
                                          onClick={() => { void confirmRevoke(binding) }}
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
                                </div>
                              )
                            })}
                            {bindingsHasMore && (
                              <button
                                type="button"
                                data-team-data-space-bindings-load-more="true"
                                disabled={bindingsLoadingMore}
                                onClick={() => { void loadBindings(selectedSpace.space_id, { cursor: bindingsNextCursor }) }}
                                style={{
                                  height: 28, padding: '0 10px', borderRadius: 7,
                                  border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text,
                                  font: 'inherit', fontSize: 11.5, cursor: bindingsLoadingMore ? 'default' : 'pointer',
                                }}
                              >
                                {bindingsLoadingMore ? tr('加载中…') : tr('加载更多绑定')}
                              </button>
                            )}
                          </div>
                        )}
                      </>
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
