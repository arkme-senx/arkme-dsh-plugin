// PARITY_SPEC: docs/feature-parity/team-memory-phase2a.md
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  TeamMemoryAudioArchiveResult,
  TeamMemoryAudioPreview,
  TeamMemoryCandidateGroup,
  TeamMemoryDimension,
  TeamMemoryFact,
  TeamMemoryListResult,
  TeamMemoryOptedInGroup,
  TeamMemoryScanDocsResult,
  TeamMemoryScene,
  TeamMemorySourceConfig,
  TeamMemorySourcesSnapshot,
} from '../../../team-memory-contract.js'
import { callArkme } from '../../api.js'
import { useArkmeLocale } from '../../locale.js'
import { teamText as tr } from '../../team-messaging-i18n.js'
import { TeamFeatureDialog } from './TeamFeatureDialog.js'

type TabKey = 'active' | 'pending_confirm' | 'sources'

const DIMENSIONS: ReadonlyArray<{ key: TeamMemoryDimension; label: string }> = [
  { key: 'decision', label: '决策与拍板' },
  { key: 'rule_glossary', label: '规则与术语' },
  { key: 'ownership_map', label: '分工与找人' },
  { key: 'key_event_retro', label: '关键复盘' },
  { key: 'open_commitment', label: '待办承诺' },
]

const DIMENSION_LABELS: Record<string, string> = Object.fromEntries(
  DIMENSIONS.map(item => [item.key, item.label]),
)

const SOURCE_LABELS: Record<string, string> = {
  docs: '公共文档',
  group_chat: '公共群聊',
  audio_archive: '会议录音归档',
  manual: '手动录入',
  miniapp: '团队应用',
}

const SCENE_OPTIONS: ReadonlyArray<{ key: TeamMemoryScene; label: string; hint: string }> = [
  { key: 'company', label: '公司 / 组织', hint: '公共文档直入生效；群聊候选先进入待确认收件箱，由管理员把关。' },
  { key: 'family', label: '一家人', hint: '生活常识与日程直接生效；涉及用药、健康或孩子的信息进入待确认把关。' },
  { key: 'class', label: '班级 / 社群', hint: '公告与公共文档直入生效；群聊候选可由管理员统一确认。' },
  { key: 'circle', label: '兴趣圈 / 搭子', hint: '攻略与公共文档直入生效；群聊讨论可随时确认或删除。' },
]

function errorText(error: unknown): string {
  return error instanceof Error && error.message.trim() !== '' ? error.message : '操作失败，请重试'
}

function formatDate(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function safeExternalUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined
  } catch {
    return undefined
  }
}

export function TeamMemoryDialog(props: {
  accountKey: string
  teamRef: string
  teamName: string
  onClose(): void
}) {
  return <ScopedTeamMemoryDialog key={`${props.accountKey}:${props.teamRef}`} {...props} />
}

function ScopedTeamMemoryDialog({
  accountKey,
  teamRef,
  teamName,
  onClose,
}: {
  accountKey: string
  teamRef: string
  teamName: string
  onClose(): void
}) {
  useArkmeLocale()
  const [tab, setTab] = useState<TabKey>('active')
  const [dimension, setDimension] = useState<TeamMemoryDimension | ''>('')
  const [keyword, setKeyword] = useState('')
  const [submittedKeyword, setSubmittedKeyword] = useState('')
  const [listRefreshNonce, setListRefreshNonce] = useState(0)
  const [listState, setListState] = useState<{
    loading: boolean
    loadingMore?: boolean
    queryKey: string
    data?: TeamMemoryListResult
    error?: string
  }>({ loading: true, queryKey: '' })
  const [permissions, setPermissions] = useState<{
    loaded: boolean
    canManage: boolean
    canConfirm: boolean
    activeCount: number
    pendingCount: number
  }>({ loaded: false, canManage: false, canConfirm: false, activeCount: 0, pendingCount: 0 })
  const [sourcesState, setSourcesState] = useState<{
    loading: boolean
    config?: TeamMemorySourceConfig
    candidateGroups: TeamMemoryCandidateGroup[]
    candidateGroupsError?: string
    error?: string
  }>({ loading: false, candidateGroups: [] })
  const [busyId, setBusyId] = useState('')
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')

  // Manual create state
  const [createOpen, setCreateOpen] = useState(false)
  const [newDim, setNewDim] = useState<TeamMemoryDimension>('rule_glossary')
  const [newFact, setNewFact] = useState('')
  const [newOwner, setNewOwner] = useState('')
  const [newSourceTitle, setNewSourceTitle] = useState('')
  const [newRatified, setNewRatified] = useState(false)

  // Inline edit state (freezes starting version so stale drafts never bypass optimistic locking)
  const [editingId, setEditingId] = useState('')
  const [editVersion, setEditVersion] = useState(0)
  const [editFact, setEditFact] = useState('')
  const [editDim, setEditDim] = useState<TeamMemoryDimension>('rule_glossary')

  // Sources draft state
  const [manualGroupUid, setManualGroupUid] = useState('')
  const [manualGroupTitle, setManualGroupTitle] = useState('')

  // Audio redaction archive state
  const [audioSessionId, setAudioSessionId] = useState('')
  const [audioTitle, setAudioTitle] = useState('')
  const [audioPreview, setAudioPreview] = useState<TeamMemoryAudioPreview>()
  const [redactedSet, setRedactedSet] = useState<Set<number>>(new Set())
  const [anonymizeSpeakers, setAnonymizeSpeakers] = useState(false)

  const listControllerRef = useRef<AbortController>()
  const sourcesControllerRef = useRef<AbortController>()
  const listReqSeqRef = useRef(0)
  const sourcesReqSeqRef = useRef(0)
  useEffect(
    () => () => {
      listControllerRef.current?.abort()
      sourcesControllerRef.current?.abort()
    },
    [],
  )

  const currentUserIdStr = (() => {
    const idx = accountKey.lastIndexOf(':')
    const raw = idx >= 0 ? accountKey.slice(idx + 1).trim() : ''
    return /^[1-9]\d*$/.test(raw) ? raw : ''
  })()

  const queryKeyFor = (statusTab: 'active' | 'pending_confirm', dimFilter: TeamMemoryDimension | '', searchKw: string) =>
    `${statusTab}|${dimFilter}|${searchKw.trim()}`

  const loadList = useCallback(
    async (
      statusTab: 'active' | 'pending_confirm',
      dimFilter: TeamMemoryDimension | '',
      searchKw: string,
      opts?: { offset?: number; append?: boolean },
    ) => {
      listControllerRef.current?.abort()
      const controller = new AbortController()
      listControllerRef.current = controller
      const seq = ++listReqSeqRef.current
      const qKey = queryKeyFor(statusTab, dimFilter, searchKw)
      const offset = opts?.offset ?? 0
      const append = opts?.append === true
      setListState(current => {
        if (append && current.queryKey === qKey && current.data) {
          return { ...current, loading: false, loadingMore: true }
        }
        // Never keep stale items from a different tab/filter/query while loading (prevents cross-tab mis-action).
        if (current.queryKey === qKey && current.data) {
          return { loading: true, queryKey: qKey, data: current.data }
        }
        return { loading: true, queryKey: qKey }
      })
      try {
        const data = await callArkme<TeamMemoryListResult>(
          'team.memory',
          {
            accountKey,
            action: 'list',
            teamRef,
            status: statusTab,
            ...(dimFilter ? { dimension: dimFilter } : {}),
            ...(searchKw.trim() ? { keyword: searchKw.trim() } : {}),
            limit: 50,
            ...(offset > 0 ? { offset } : {}),
          },
          controller.signal,
        )
        if (controller.signal.aborted || seq !== listReqSeqRef.current) return
        setPermissions({
          loaded: true,
          canManage: data.canManage,
          canConfirm: data.canConfirm,
          activeCount: data.activeCount,
          pendingCount: data.pendingCount,
        })
        setListState(current => {
          if (append && current.queryKey === qKey && current.data) {
            const seen = new Set(current.data.items.map(it => it.memoryId))
            const merged = [...current.data.items, ...data.items.filter(it => !seen.has(it.memoryId))]
            return { loading: false, queryKey: qKey, data: { ...data, items: merged } }
          }
          return { loading: false, queryKey: qKey, data }
        })
      } catch (error) {
        if (controller.signal.aborted || seq !== listReqSeqRef.current) return
        setListState(current => ({
          ...(current.queryKey === qKey ? current : { queryKey: qKey }),
          loading: false,
          loadingMore: false,
          error: errorText(error),
        }))
      }
    },
    [accountKey, teamRef],
  )

  const loadSources = useCallback(async () => {
    sourcesControllerRef.current?.abort()
    const controller = new AbortController()
    sourcesControllerRef.current = controller
    const seq = ++sourcesReqSeqRef.current
    setSourcesState(current => ({
      loading: true,
      candidateGroups: current.candidateGroups,
      ...(current.config ? { config: current.config } : {}),
    }))
    try {
      const snapshot = await callArkme<TeamMemorySourcesSnapshot>(
        'team.memory',
        { accountKey, action: 'sources-get', teamRef },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== sourcesReqSeqRef.current) return
      setSourcesState({
        loading: false,
        config: snapshot.config,
        candidateGroups: snapshot.candidateGroups,
        ...(snapshot.candidateGroupsError === undefined ? {} : { candidateGroupsError: snapshot.candidateGroupsError }),
      })
      if (snapshot.canManage !== undefined || snapshot.canConfirm !== undefined) {
        setPermissions(prev => ({
          ...prev,
          loaded: true,
          canManage: snapshot.canManage ?? prev.canManage,
          canConfirm: snapshot.canConfirm ?? prev.canConfirm,
        }))
      }
    } catch (error) {
      if (controller.signal.aborted || seq !== sourcesReqSeqRef.current) return
      setSourcesState(current => ({ ...current, loading: false, error: errorText(error) }))
    }
  }, [accountKey, teamRef])

  useEffect(() => {
    if (tab === 'sources') {
      void loadSources()
      // Hydrate permissions if user navigated to Sources before initial list completed or after a failed list load.
      if (!permissions.loaded) {
        void loadList('active', '', '')
      }
    } else {
      void loadList(tab, dimension, submittedKeyword)
    }
  }, [tab, dimension, submittedKeyword, listRefreshNonce, permissions.loaded, loadList, loadSources])

  const canManage = permissions.canManage
  const canConfirm = permissions.canConfirm

  const submitManual = async () => {
    const trimmed = newFact.trim()
    if (!trimmed || busyId) return
    setBusyId('create')
    setActionError('')
    setNotice('')
    try {
      await callArkme('team.memory', {
        accountKey,
        action: 'create',
        teamRef,
        dimension: newDim,
        fact: trimmed,
        ...(newOwner.trim() ? { ownerDisplayName: newOwner.trim() } : {}),
        ...(newSourceTitle.trim() ? { sourceTitle: newSourceTitle.trim() } : {}),
        ...(newDim === 'decision' && canManage && newRatified ? { ratified: true } : {}),
      })
      setNewFact('')
      setNewOwner('')
      setNewSourceTitle('')
      setNewRatified(false)
      setCreateOpen(false)
      setNotice(tr('已写入团队全员公共记忆'))
      setTab('active')
      setListRefreshNonce(n => n + 1)
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const confirmFact = async (item: TeamMemoryFact, ratify: boolean) => {
    if (busyId) return
    setBusyId(item.memoryId)
    setActionError('')
    setNotice('')
    try {
      await callArkme('team.memory', {
        accountKey,
        action: 'confirm',
        teamRef,
        memoryId: item.memoryId,
        ratify,
        expectedVersion: item.version,
      })
      setNotice(ratify ? tr('已拍板并转入生效记忆') : tr('已确认并转入生效记忆'))
      setListRefreshNonce(n => n + 1)
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const startEdit = (item: TeamMemoryFact) => {
    setEditingId(item.memoryId)
    setEditVersion(item.version)
    setEditFact(item.fact)
    setEditDim(item.dimension)
    setActionError('')
  }

  const saveEdit = async (item: TeamMemoryFact) => {
    const trimmed = editFact.trim()
    if (!trimmed || busyId) return
    setBusyId(item.memoryId)
    setActionError('')
    setNotice('')
    try {
      await callArkme('team.memory', {
        accountKey,
        action: 'edit',
        teamRef,
        memoryId: item.memoryId,
        fact: trimmed,
        dimension: editDim,
        expectedVersion: editVersion || item.version,
      })
      setEditingId('')
      setEditVersion(0)
      setNotice(tr('团队记忆已更新'))
      setListRefreshNonce(n => n + 1)
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const deleteFact = async (item: TeamMemoryFact) => {
    if (busyId) return
    setBusyId(item.memoryId)
    setActionError('')
    setNotice('')
    try {
      await callArkme('team.memory', {
        accountKey,
        action: 'delete',
        teamRef,
        memoryId: item.memoryId,
        expectedVersion: item.version,
      })
      setNotice(tr('已移除该条团队记忆'))
      setListRefreshNonce(n => n + 1)
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const updateSources = async (patch: {
    teamScene?: TeamMemoryScene
    docsAutoSyncEnabled?: boolean
    optedInGroups?: TeamMemoryOptedInGroup[]
  }): Promise<boolean> => {
    if (busyId || sourcesState.loading) return false
    // Abort & invalidate any in-flight sources-get so a late read can never overwrite saved config (F5).
    sourcesControllerRef.current?.abort()
    sourcesReqSeqRef.current += 1
    setBusyId('sources')
    setActionError('')
    setNotice('')
    try {
      const updated = await callArkme<TeamMemorySourceConfig>('team.memory', {
        accountKey,
        action: 'sources-update',
        teamRef,
        ...patch,
      })
      setSourcesState(current => ({ ...current, loading: false, config: updated }))
      setNotice(tr('团队记忆来源设置已保存'))
      return true
    } catch (error) {
      setActionError(errorText(error))
      return false
    } finally {
      setBusyId('')
    }
  }

  const toggleGroupSync = async (groupUid: string, title: string, nextEnabled: boolean): Promise<boolean> => {
    const currentGroups = sourcesState.config?.optedInGroups ?? []
    const existing = currentGroups.find(g => g.groupUid === groupUid)
    const nextGroups: TeamMemoryOptedInGroup[] = existing
      ? currentGroups.map(g => {
          if (g.groupUid !== groupUid) return g
          const resolvedTitle = title || g.groupTitle
          return {
            ...g,
            ...(resolvedTitle ? { groupTitle: resolvedTitle } : {}),
            enabled: nextEnabled,
          }
        })
      : [...currentGroups, { groupUid, ...(title ? { groupTitle: title } : {}), enabled: nextEnabled, historyWindowDays: 30 }]
    return updateSources({ optedInGroups: nextGroups })
  }

  const addManualGroup = async () => {
    const uid = manualGroupUid.trim()
    if (!uid || busyId) return
    const ok = await toggleGroupSync(uid, manualGroupTitle.trim() || uid, true)
    if (ok) {
      setManualGroupUid('')
      setManualGroupTitle('')
    }
  }

  const triggerColdScan = async () => {
    if (busyId) return
    setBusyId('scan-docs')
    setActionError('')
    setNotice('')
    try {
      const res = await callArkme<TeamMemoryScanDocsResult>('team.memory', {
        accountKey,
        action: 'sources-scan-docs',
        teamRef,
      })
      setNotice(tr('已启动公共文档冷启动扫描（任务 {v0}），受限文档会自动跳过', { v0: res.jobId || 'queued' }))
      await loadSources()
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const loadAudioPreview = async () => {
    const sid = audioSessionId.trim()
    if (!sid || busyId) return
    setBusyId('audio-preview')
    setActionError('')
    setNotice('')
    try {
      const preview = await callArkme<TeamMemoryAudioPreview>('team.memory', {
        accountKey,
        action: 'audio-preview',
        sessionId: sid,
        ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
      })
      setAudioPreview(preview)
      setRedactedSet(new Set(preview.lines.filter(line => line.autoRedacted).map(line => line.index)))
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const submitAudioArchive = async () => {
    if (!audioPreview || busyId) return
    setBusyId('audio-archive')
    setActionError('')
    setNotice('')
    try {
      const res = await callArkme<TeamMemoryAudioArchiveResult>('team.memory', {
        accountKey,
        action: 'audio-archive',
        teamRef,
        sessionId: audioPreview.sessionId,
        title: audioTitle.trim() || audioPreview.title,
        ...(audioPreview.previewHash ? { previewHash: audioPreview.previewHash } : {}),
        redactedIndices: [...redactedSet],
        anonymizeSpeakers,
      })
      setNotice(
        tr('已脱敏归档到全员公共记忆（保留 {v0} 句，已划掉 {v1} 句）', {
          v0: res.keptLines,
          v1: res.strippedLines,
        }),
      )
      setAudioPreview(undefined)
      setAudioSessionId('')
      setAudioTitle('')
      setRedactedSet(new Set())
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusyId('')
    }
  }

  const expectedListQueryKey = tab === 'sources' ? '' : queryKeyFor(tab, dimension, submittedKeyword)
  const matchedListData = tab !== 'sources' && listState.queryKey === expectedListQueryKey ? listState.data : undefined
  const activeCount = permissions.activeCount
  const pendingCount = permissions.pendingCount
  const items = matchedListData?.items ?? []
  const totalItems = matchedListData?.total ?? items.length
  const hasMoreItems = items.length < totalItems

  // Merge candidate owner groups with persisted opted-in groups
  const mergedGroups = (() => {
    const byUid = new Map<string, { groupUid: string; title: string; enabled: boolean }>()
    for (const cand of sourcesState.candidateGroups) {
      byUid.set(cand.groupUid, { groupUid: cand.groupUid, title: cand.title, enabled: false })
    }
    for (const saved of sourcesState.config?.optedInGroups ?? []) {
      const prev = byUid.get(saved.groupUid)
      byUid.set(saved.groupUid, {
        groupUid: saved.groupUid,
        title: prev?.title || saved.groupTitle || saved.groupUid,
        enabled: saved.enabled,
      })
    }
    return [...byUid.values()]
  })()

  return (
    <TeamFeatureDialog
      title={tr('团队记忆')}
      teamName={teamName}
      onClose={onClose}
      className="arkme-team-memory-dialog"
      busy={busyId !== ''}
    >
      <div className="tm-shell" data-team-memory-dialog="true">
        <div className="tm-visibility-banner" role="note">
          <span className="tm-visibility-badge">{tr('全员公共记忆')}</span>
          <span className="tm-visibility-copy">
            {tr('此处记忆对团队所有当前成员可见，成员移出团队后将立即失去检索权限；受限文档和个人记忆永不混入。')}
          </span>
        </div>

        <nav className="tm-tabs" role="tablist" aria-label={tr('团队记忆视图')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'active'}
            className={`tm-tab ${tab === 'active' ? 'is-active' : ''}`}
            onClick={() => setTab('active')}
          >
            {tr('生效中')} ({activeCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pending_confirm'}
            className={`tm-tab ${tab === 'pending_confirm' ? 'is-active' : ''}`}
            onClick={() => setTab('pending_confirm')}
          >
            {tr('待确认收件箱')}
            {pendingCount > 0 && <span className="tm-badge-count">{pendingCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'sources'}
            className={`tm-tab ${tab === 'sources' ? 'is-active' : ''}`}
            onClick={() => setTab('sources')}
          >
            {tr('来源设置')}
          </button>
        </nav>

        {notice && (
          <div className="tm-banner is-ok" role="status">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')}>{tr('关闭')}</button>
          </div>
        )}
        {actionError && (
          <div className="tm-banner is-error" role="alert">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError('')}>{tr('关闭')}</button>
          </div>
        )}

        {tab !== 'sources' && (
          <div className="tm-list-pane">
            <div className="tm-toolbar">
              <form
                className="tm-search-form"
                onSubmit={event => {
                  event.preventDefault()
                  if (keyword === submittedKeyword) {
                    void loadList(tab, dimension, keyword)
                  } else {
                    setSubmittedKeyword(keyword)
                  }
                }}
              >
                <input
                  type="search"
                  className="tm-input"
                  value={keyword}
                  placeholder={tr('搜索团队规范、决策、分工或复盘…')}
                  onChange={event => setKeyword(event.target.value)}
                />
                <button type="submit" className="tm-btn" disabled={listState.loading}>
                  {tr('搜索')}
                </button>
              </form>
              {tab === 'active' && (
                <button
                  type="button"
                  className="tm-btn is-primary"
                  onClick={() => setCreateOpen(open => !open)}
                >
                  {createOpen ? tr('收起表单') : tr('＋ 新增一条记忆')}
                </button>
              )}
            </div>

            {createOpen && tab === 'active' && (
              <div className="tm-create-card">
                <div className="tm-form-row">
                  <label>
                    <span>{tr('分类维度')}</span>
                    <select
                      className="tm-select"
                      value={newDim}
                      onChange={event => setNewDim(event.target.value as TeamMemoryDimension)}
                    >
                      {DIMENSIONS.map(item => (
                        <option key={item.key} value={item.key}>
                          {tr(item.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{tr('负责人 / 相关人（选填）')}</span>
                    <input
                      type="text"
                      className="tm-input"
                      value={newOwner}
                      placeholder={tr('例如：张工 / 妈妈')}
                      onChange={event => setNewOwner(event.target.value)}
                    />
                  </label>
                </div>
                <textarea
                  className="tm-textarea"
                  rows={3}
                  value={newFact}
                  placeholder={tr('写下团队共同需要记住的规范、拍板结论、分工或重要事项（最多 500 字）…')}
                  onChange={event => setNewFact(event.target.value)}
                />
                <div className="tm-form-row">
                  <input
                    type="text"
                    className="tm-input"
                    value={newSourceTitle}
                    placeholder={tr('来源说明（选填，例如：周会决议 / 家庭备忘）')}
                    onChange={event => setNewSourceTitle(event.target.value)}
                  />
                  {newDim === 'decision' && canManage && (
                    <label className="tm-checkbox">
                      <input
                        type="checkbox"
                        checked={newRatified}
                        onChange={event => setNewRatified(event.target.checked)}
                      />
                      <span>{tr('标记为已拍板结论')}</span>
                    </label>
                  )}
                  <button
                    type="button"
                    className="tm-btn is-primary"
                    disabled={!newFact.trim() || busyId !== ''}
                    onClick={() => {
                      void submitManual()
                    }}
                  >
                    {busyId === 'create' ? tr('保存中…') : tr('写入全员记忆')}
                  </button>
                </div>
              </div>
            )}

            <div className="tm-dim-pills" role="group" aria-label={tr('按维度筛选')}>
              <button
                type="button"
                className={`tm-pill ${dimension === '' ? 'is-active' : ''}`}
                onClick={() => setDimension('')}
              >
                {tr('全部')}
              </button>
              {DIMENSIONS.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className={`tm-pill ${dimension === item.key ? 'is-active' : ''}`}
                  onClick={() => setDimension(item.key)}
                >
                  {tr(item.label)}
                </button>
              ))}
            </div>

            {listState.loading && items.length === 0 ? (
              <div className="tm-empty" role="status">{tr('正在加载团队记忆…')}</div>
            ) : listState.error ? (
              <div className="tm-empty is-error" role="alert">
                <span>{listState.error}</span>
                <button type="button" className="tm-btn" onClick={() => { setListRefreshNonce(n => n + 1) }}>
                  {tr('重试')}
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="tm-empty">
                {tab === 'pending_confirm'
                  ? tr('收件箱很干净，暂无待确认的团队记忆候选。')
                  : tr('还没有生效中的全员公共记忆。可以点击「新增一条记忆」，或在「来源设置」中一键扫描公开团队文档。')}
              </div>
            ) : (
              <div className="tm-fact-list" role="list">
                {items.map(item => {
                  const firstRef = item.evidenceRefs[0]
                  const safeUrl = safeExternalUrl(firstRef?.sourceUrl)
                  const isEditing = editingId === item.memoryId
                  return (
                    <article key={item.memoryId} className="tm-fact-card" role="listitem">
                      <div className="tm-fact-head">
                        <span className="tm-tag is-dim">{tr(DIMENSION_LABELS[item.dimension] ?? item.dimension)}</span>
                        {item.dimension === 'decision' && (
                          <span className={`tm-tag ${item.decisionGrade === 'ratified' ? 'is-ratified' : 'is-proposed'}`}>
                            {item.decisionGrade === 'ratified' ? tr('已拍板') : tr('待拍板建议')}
                          </span>
                        )}
                        {item.sensitive && <span className="tm-tag is-warn">{tr('需谨慎核对')}</span>}
                        {item.ownerDisplayName && (
                          <span className="tm-meta">{tr('负责人：{v0}', { v0: item.ownerDisplayName })}</span>
                        )}
                        <span className="tm-meta tm-meta-right">{formatDate(item.updatedAt || item.createdAt)}</span>
                      </div>

                      {isEditing ? (
                        <div className="tm-edit-box">
                          <select
                            className="tm-select"
                            value={editDim}
                            onChange={event => setEditDim(event.target.value as TeamMemoryDimension)}
                          >
                            {DIMENSIONS.map(d => (
                              <option key={d.key} value={d.key}>{tr(d.label)}</option>
                            ))}
                          </select>
                          <textarea
                            className="tm-textarea"
                            rows={2}
                            value={editFact}
                            onChange={event => setEditFact(event.target.value)}
                          />
                          <div className="tm-fact-actions">
                            <button
                              type="button"
                              className="tm-btn is-primary"
                              disabled={!editFact.trim() || busyId !== ''}
                              onClick={() => { void saveEdit(item) }}
                            >
                              {tr('保存')}
                            </button>
                            <button type="button" className="tm-btn" onClick={() => setEditingId('')}>
                              {tr('取消')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="tm-fact-text">{item.fact}</p>
                      )}

                      <div className="tm-fact-foot">
                        <span className="tm-source-chip">
                          {tr(SOURCE_LABELS[item.sourceKind] ?? item.sourceKind)}
                          {firstRef?.sourceTitle ? ` · ${firstRef.sourceTitle}` : ''}
                          {firstRef?.speakerName ? `（${firstRef.speakerName}）` : ''}
                          {safeUrl && (
                            <>
                              {' '}
                              <a href={safeUrl} target="_blank" rel="noopener noreferrer">
                                {tr('查看出处')}
                              </a>
                            </>
                          )}
                        </span>

                        {!isEditing && (
                          <div className="tm-fact-actions">
                            {tab === 'pending_confirm' && item.status === 'pending_confirm' && canConfirm && (
                              <>
                                <button
                                  type="button"
                                  className="tm-btn is-primary"
                                  disabled={busyId !== ''}
                                  onClick={() => { void confirmFact(item, item.dimension === 'decision' && canManage) }}
                                >
                                  {item.dimension === 'decision' && canManage ? tr('拍板生效') : tr('确认生效')}
                                </button>
                              </>
                            )}
                            {(canConfirm || (currentUserIdStr !== '' && item.createdBy !== undefined && String(item.createdBy) === currentUserIdStr)) && (
                              <button type="button" className="tm-btn" disabled={busyId !== ''} onClick={() => startEdit(item)}>
                                {tr('编辑')}
                              </button>
                            )}
                            {(tab === 'pending_confirm'
                              ? (canConfirm || (currentUserIdStr !== '' && item.createdBy !== undefined && String(item.createdBy) === currentUserIdStr))
                              : (canManage || (currentUserIdStr !== '' && item.createdBy !== undefined && String(item.createdBy) === currentUserIdStr))) && (
                              <button
                                type="button"
                                className="tm-btn is-danger"
                                disabled={busyId !== ''}
                                onClick={() => { void deleteFact(item) }}
                              >
                                {tab === 'pending_confirm' ? tr('丢弃') : tr('删除')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  )
                })}
                {hasMoreItems && (
                  <div className="tm-load-more">
                    <button
                      type="button"
                      className="tm-btn"
                      disabled={listState.loading || listState.loadingMore === true}
                      onClick={() => {
                        void loadList(tab, dimension, submittedKeyword, { offset: items.length, append: true })
                      }}
                    >
                      {listState.loadingMore ? tr('加载中…') : tr('加载更多（已显示 {v0}/{v1}）', { v0: items.length, v1: totalItems })}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'sources' && (
          <div className="tm-sources-pane">
            {sourcesState.loading && !sourcesState.config ? (
              <div className="tm-empty" role="status">{tr('正在加载来源设置…')}</div>
            ) : sourcesState.error ? (
              <div className="tm-empty is-error" role="alert">
                <span>{sourcesState.error}</span>
                <button type="button" className="tm-btn" onClick={() => { void loadSources() }}>{tr('重试')}</button>
              </div>
            ) : (
              <>
                <section className="tm-source-section">
                  <h3>{tr('1. 团队场景与审核策略')}</h3>
                  <div className="tm-scene-grid">
                    {SCENE_OPTIONS.map(opt => {
                      const active = (sourcesState.config?.teamScene ?? 'company') === opt.key
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          className={`tm-scene-card ${active ? 'is-active' : ''}`}
                          disabled={!canManage || sourcesState.loading || busyId !== ''}
                          onClick={() => { void updateSources({ teamScene: opt.key }) }}
                        >
                          <strong>{tr(opt.label)}</strong>
                          <span>{tr(opt.hint)}</span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="tm-source-section">
                  <div className="tm-source-row">
                    <div>
                      <h3>{tr('2. 公开团队文档自动同步')}</h3>
                      <p className="tm-subcopy">
                        {tr('仅同步未设置权限限制的公开文档；任何独立权限文档或受限文件夹下的子文档都会被严格跳过；文档转为受限或删除后，对应记忆会立即撤回。')}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={sourcesState.config?.docsAutoSyncEnabled !== false}
                      className="team-channel-switch"
                      disabled={!canManage || busyId !== ''}
                      onClick={() => {
                        void updateSources({
                          docsAutoSyncEnabled: !(sourcesState.config?.docsAutoSyncEnabled !== false),
                        })
                      }}
                    />
                  </div>
                  <div className="tm-source-actions">
                    <button
                      type="button"
                      className="tm-btn is-primary"
                      disabled={!canManage || busyId !== ''}
                      onClick={() => { void triggerColdScan() }}
                    >
                      {busyId === 'scan-docs' ? tr('扫描中…') : tr('一键扫描现有公开文档')}
                    </button>
                    {sourcesState.config?.lastDocsColdScanAt ? (
                      <span className="tm-meta">
                        {tr('上次扫描：{v0}', { v0: formatDate(sourcesState.config.lastDocsColdScanAt) })}
                      </span>
                    ) : null}
                  </div>
                </section>

                <section className="tm-source-section">
                  <h3>{tr('3. 公共群聊同步白名单')}</h3>
                  <p className="tm-subcopy">
                    {tr('仅团队自己作为群主的群聊可被加入白名单；默认全部关闭，避免把非公开群或闲聊误同步为全员记忆。')}
                  </p>
                  {sourcesState.candidateGroupsError && (
                    <p className="tm-meta is-error">{tr('团队群目录加载失败（{v0}），可重试或手动填写群标识。', { v0: sourcesState.candidateGroupsError })}</p>
                  )}
                  {mergedGroups.length > 0 ? (
                    <div className="tm-group-list">
                      {mergedGroups.map(group => (
                        <div key={group.groupUid} className="tm-group-row">
                          <div>
                            <strong>{group.title}</strong>
                            <small>{group.groupUid}</small>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={group.enabled}
                            className="team-channel-switch"
                            disabled={!canManage || sourcesState.loading || busyId !== ''}
                            onClick={() => { void toggleGroupSync(group.groupUid, group.title, !group.enabled) }}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="tm-meta">{tr('暂未发现团队作为群主的群聊，也可手动填写群标识加入白名单。')}</p>
                  )}
                  {canManage && (
                    <div className="tm-form-row">
                      <input
                        type="text"
                        className="tm-input"
                        value={manualGroupUid}
                        placeholder={tr('群聊标识（chat_session_uid）')}
                        onChange={event => setManualGroupUid(event.target.value)}
                      />
                      <input
                        type="text"
                        className="tm-input"
                        value={manualGroupTitle}
                        placeholder={tr('群名称（选填）')}
                        onChange={event => setManualGroupTitle(event.target.value)}
                      />
                      <button
                        type="button"
                        className="tm-btn"
                        disabled={!manualGroupUid.trim() || busyId !== ''}
                        onClick={() => { void addManualGroup() }}
                      >
                        {tr('启用同步')}
                      </button>
                    </div>
                  )}
                </section>

                <section className="tm-source-section">
                  <h3>{tr('4. 会议录音划句脱敏归档')}</h3>
                  <p className="tm-subcopy">
                    {tr('仅支持归档你本人的录音；提交前会先自动标出手机号、薪资、隐私线索等敏感句，划掉的内容不会进入团队记忆，且个人原录音归属不变。')}
                  </p>
                  <div className="tm-form-row">
                    <input
                      type="text"
                      className="tm-input"
                      value={audioSessionId}
                      placeholder={tr('输入你的录音会话 ID')}
                      onChange={event => setAudioSessionId(event.target.value)}
                    />
                    <input
                      type="text"
                      className="tm-input"
                      value={audioTitle}
                      placeholder={tr('会议主题（选填）')}
                      onChange={event => setAudioTitle(event.target.value)}
                    />
                    <button
                      type="button"
                      className="tm-btn"
                      disabled={!audioSessionId.trim() || busyId !== ''}
                      onClick={() => { void loadAudioPreview() }}
                    >
                      {busyId === 'audio-preview' ? tr('加载中…') : tr('预览脱敏逐字稿')}
                    </button>
                  </div>
                  {audioPreview && (
                    <div className="tm-audio-preview">
                      <div className="tm-audio-preview-head">
                        <strong>{audioPreview.title || audioPreview.sessionId}</strong>
                        <span>
                          {tr('共 {v0} 句，已划掉 {v1} 句（点击句子切换划掉/保留）', {
                            v0: audioPreview.lines.length,
                            v1: redactedSet.size,
                          })}
                        </span>
                      </div>
                      <div className="tm-audio-lines">
                        {audioPreview.lines.map(line => {
                          const isRedacted = redactedSet.has(line.index)
                          return (
                            <button
                              key={line.index}
                              type="button"
                              className={`tm-audio-line ${isRedacted ? 'is-redacted' : ''}`}
                              onClick={() => {
                                setRedactedSet(prev => {
                                  const next = new Set(prev)
                                  if (next.has(line.index)) next.delete(line.index)
                                  else next.add(line.index)
                                  return next
                                })
                              }}
                            >
                              <span className="tm-audio-speaker">{line.speakerLabel || tr('发言人')}：</span>
                              <span className="tm-audio-text">{line.text}</span>
                              {line.redactReasons.length > 0 && (
                                <span className="tm-tag is-warn">{line.redactReasons.join(' / ')}</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                      <div className="tm-form-row">
                        <label className="tm-checkbox">
                          <input
                            type="checkbox"
                            checked={anonymizeSpeakers}
                            onChange={event => setAnonymizeSpeakers(event.target.checked)}
                          />
                          <span>{tr('匿名化发言人姓名')}</span>
                        </label>
                        <button
                          type="button"
                          className="tm-btn is-primary"
                          disabled={redactedSet.size >= audioPreview.lines.length || busyId !== ''}
                          onClick={() => { void submitAudioArchive() }}
                        >
                          {busyId === 'audio-archive' ? tr('归档提炼中…') : tr('确认归档到全员记忆')}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </div>
    </TeamFeatureDialog>
  )
}
