import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Archive } from '@phosphor-icons/react/dist/icons/Archive'
import { CircleNotch } from '@phosphor-icons/react/dist/icons/CircleNotch'
import { LockSimple } from '@phosphor-icons/react/dist/icons/LockSimple'
import type { ArkmeArchiveEntry, ArkmeArchivePage, ArkmeArchiveSetResult, ArkmeArchiveState } from '../archive-contract.js'
import type { ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeUi } from './ui-controller.js'
import { arkmeTheme } from './arkme-theme.js'
import { selfTopicDirectory } from './self-topic-directory-cache.js'
import { ArkmeArchivedRecordTopicsList } from './ArkmeArchivedRecords.js'
import { tr, useArkmeLocale } from './locale.js'

const NOOP_SUBSCRIBE = () => () => {}

function readArchiveUiRevision(): string {
  const ui = arkmeUi.getSnapshot()
  return `${ui.authRevision}:${ui.topicDirectoryRevision}`
}

function readEmptyRevision(): string {
  return ''
}

function useArchiveRefresh(enabled = true): { userId: number | undefined; scope: string; revision: string; refresh(): void } {
  const auth = useSyncExternalStore(
    enabled ? arkmeAuthStore.subscribe : NOOP_SUBSCRIBE,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const uiView = useSyncExternalStore(
    enabled ? arkmeUi.subscribe : NOOP_SUBSCRIBE,
    arkmeUi.getViewSnapshot,
    arkmeUi.getViewSnapshot,
  )
  const uiRevision = useSyncExternalStore(
    enabled ? arkmeUi.subscribe : NOOP_SUBSCRIBE,
    enabled ? readArchiveUiRevision : readEmptyRevision,
    enabled ? readArchiveUiRevision : readEmptyRevision,
  )
  const [foreground, setForeground] = useState(0)
  const refresh = useCallback(() => { setForeground(value => value + 1) }, [])
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') return
    const visible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [enabled, refresh])
  return { userId: auth.auth?.status === 'authenticated' ? auth.auth.userId : undefined,
    scope: `${auth.auth?.status}:${auth.auth?.environment}:${auth.auth?.userId}:${uiView.authRevision}`,
    revision: `${uiRevision}:${foreground}`, refresh }
}

/** Reads effective state from the Host; no client-side hierarchy inference. */
export function useArchiveState(sourceRef: string | undefined): { state: ArkmeArchiveState | undefined; error: string; refresh(): void } {
  const { userId, scope, revision, refresh } = useArchiveRefresh(sourceRef !== undefined)
  const [value, setValue] = useState<{ sourceRef: string; scope: string; state: ArkmeArchiveState }>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    if (sourceRef !== undefined && userId !== undefined) {
      void callArkme<ArkmeArchiveState[]>('archives.state', { sourceRefs: [sourceRef] }, controller.signal).then(states => {
        const state = states[0]
        if (!controller.signal.aborted && state !== undefined) setValue({ sourceRef, scope, state })
      }).catch(() => { if (!controller.signal.aborted) setError('归档状态加载失败') })
    }
    return () => { controller.abort() }
  }, [sourceRef, userId, scope, revision])
  return { state: value !== undefined && value.sourceRef === sourceRef && value.scope === scope ? value.state : undefined, error, refresh }
}

/** The stable surface owns writes, even when its archived menu row disappears. */
export function useArchiveMutation() {
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getSnapshot, arkmeUi.getSnapshot)
  const scope = `${auth.auth?.status}:${auth.auth?.environment}:${auth.auth?.userId}:${ui.authRevision}`
  const currentScope = useRef(scope)
  currentScope.current = scope
  const requests = useRef(new Map<string, AbortController>())
  const [busyRefs, setBusyRefs] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState('')
  useEffect(() => {
    const pending = requests.current
    const cancel = () => { for (const controller of pending.values()) controller.abort(); pending.clear() }
    cancel()
    setBusyRefs(new Set())
    setError('')
    return cancel
  }, [scope])
  const submit = async (input: { sourceRef: string; selfArchived: boolean; expectedRevision?: number; source?: ArkmeSourceItem }): Promise<boolean> => {
    if (requests.current.has(input.sourceRef) || auth.auth?.status !== 'authenticated' || auth.auth.userId === undefined) return false
    const directory = selfTopicDirectory(auth.auth.userId, auth.auth.environment)
    const settleRemoval = input.source === undefined ? undefined : directory.beginArchive(input.source)
    if (input.source !== undefined && settleRemoval === undefined) return false
    const controller = new AbortController()
    requests.current.set(input.sourceRef, controller)
    setBusyRefs(new Set(requests.current.keys()))
    setError('')
    const current = () => currentScope.current === scope && requests.current.get(input.sourceRef) === controller
    let writeAttempted = false
    let accepted = false
    // Bound the entire interaction, including browser connection-queue time.
    // An uncertain write is reconciled from the owner, never replayed here.
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => { reject(controller.signal.reason) }, { once: true })
    })
    const timer = setTimeout(() => { controller.abort(new Error('归档请求超时')) }, 30_000)
    try {
      accepted = await Promise.race([cancelled, (async () => {
        let expectedRevision = input.expectedRevision
        if (expectedRevision === undefined) {
          const states = await callArkme<ArkmeArchiveState[]>('archives.state', { sourceRefs: [input.sourceRef] }, controller.signal)
          if (controller.signal.aborted || !current()) return false
          const state = states[0]
          if (states.length !== 1 || state?.sourceRef !== input.sourceRef || !state.ownerAvailable) throw new Error('Archive target unavailable')
          expectedRevision = state.revision
        }
        writeAttempted = true
        await callArkme<ArkmeArchiveSetResult>('archives.set', {
          sourceRef: input.sourceRef, selfArchived: input.selfArchived, expectedRevision,
        }, controller.signal)
        return !controller.signal.aborted && current()
      })()])
      return accepted
    } catch {
      if (current()) setError(input.selfArchived ? '归档未完成，请稍后重试' : '取消归档未完成，请稍后重试')
      return false
    } finally {
      clearTimeout(timer)
      settleRemoval?.(accepted)
      if (current()) {
        requests.current.delete(input.sourceRef)
        setBusyRefs(new Set(requests.current.keys()))
        // Reads that fail before submission cannot change directory membership.
        if (writeAttempted) {
          directory.invalidate()
          arkmeUi.topicDirectoryChanged()
        }
      }
    }
  }
  return {
    set: (state: ArkmeArchiveState) => submit({ sourceRef: state.sourceRef, selfArchived: !state.selfArchived, expectedRevision: state.revision }),
    archive: (source: ArkmeSourceItem) => submit({ sourceRef: source.sourceRef, selfArchived: true, source }),
    isBusy: (sourceRef: string) => busyRefs.has(sourceRef), error,
  }
}

export function ArkmeArchiveStatus({ source, state: controlledState, useControlledState = false }: {
  source: ArkmeSourceItem
  state?: ArkmeArchiveState | undefined
  useControlledState?: boolean
}) {
  const { state: fetchedState } = useArchiveState(useControlledState ? undefined : source.sourceRef)
  const state = useControlledState ? controlledState : fetchedState
  if (state?.effectiveArchived !== true) return null
  return <span role="status" style={{ color: arkmeTheme.secondary, fontSize: 12 }}>
    {tr('已归档')}
  </span>
}

export function ArkmeArchiveManagementPanel({
  close: closeSettings,
  initialTab = 'topics',
}: {
  close?: (() => void) | undefined
  initialTab?: 'topics' | 'records'
} = {}) {
  useArkmeLocale()
  const { userId, scope, revision, refresh } = useArchiveRefresh()
  const mutation = useArchiveMutation()
  const [tab, setTab] = useState<'topics' | 'records'>(initialTab)
  const [items, setItems] = useState<ArkmeArchiveEntry[]>([])
  const [pendingUnarchiveKeys, setPendingUnarchiveKeys] = useState<ReadonlySet<string>>(new Set())
  const [cursor, setCursor] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController>()
  const load = useCallback(async (next?: string) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      const page = await callArkme<ArkmeArchivePage>('archives.list', next === undefined ? {} : { cursor: next }, controller.signal)
      if (controller.signal.aborted) return
      setItems(previous => [...new Map([...(next === undefined ? [] : previous), ...page.items].map(item => [item.source.topicHierarchyKey, item])).values()])
      setCursor(page.nextCursor)
    } catch { if (!controller.signal.aborted) setError('加载失败，请重试') }
    finally { if (!controller.signal.aborted) setBusy(false) }
  }, [])
  useEffect(() => { setItems([]); setPendingUnarchiveKeys(new Set()); setCursor(undefined); setError('') }, [scope])
  useEffect(() => {
    if (tab !== 'topics') return
    if (userId !== undefined) void load()
    else setBusy(false)
    return () => { request.current?.abort() }
  }, [tab, userId, scope, revision, load])
  const tabsId = useId()
  const topicsTabId = `${tabsId}-tab-topics`
  const recordsTabId = `${tabsId}-tab-records`
  const topicsPanelId = `${tabsId}-panel-topics`
  const recordsPanelId = `${tabsId}-panel-records`
  const topicsTabRef = useRef<HTMLButtonElement>(null)
  const recordsTabRef = useRef<HTMLButtonElement>(null)
  const selectTab = useCallback((next: 'topics' | 'records', moveFocus = false) => {
    setTab(next)
    if (moveFocus) {
      ;(next === 'topics' ? topicsTabRef : recordsTabRef).current?.focus()
    }
  }, [])
  const onTabKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      selectTab(tab === 'topics' ? 'records' : 'topics', true)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      selectTab('topics', true)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      selectTab('records', true)
    }
  }, [selectTab, tab])
  const open = (item: ArkmeArchiveEntry) => { arkmeUi.selectSource(item.source); closeSettings?.() }
  const unarchiveTopic = useCallback(async (item: ArkmeArchiveEntry) => {
    const key = item.source.topicHierarchyKey
    const optimisticRemove = item.inheritedFromSummary === undefined
    if (optimisticRemove) {
      setPendingUnarchiveKeys(previous => {
        const next = new Set(previous)
        next.add(key)
        return next
      })
    }
    const accepted = await mutation.set(item)
    if (optimisticRemove) {
      if (accepted) {
        setItems(previous => previous.filter(candidate => candidate.source.topicHierarchyKey !== key))
      }
      setPendingUnarchiveKeys(previous => {
        if (!previous.has(key)) return previous
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
  }, [mutation])
  const visibleItems = pendingUnarchiveKeys.size === 0
    ? items
    : items.filter(item => !pendingUnarchiveKeys.has(item.source.topicHierarchyKey))
  return <section className="arkme-archive-group" aria-label={tr('已归档')} data-arkme-archive-management>
        <div className="arkme-archive-segmented" role="tablist" aria-label={tr('已归档分类')} data-arkme-archive-tabs>
          <button
            ref={topicsTabRef}
            id={topicsTabId}
            type="button"
            role="tab"
            className="arkme-archive-segment"
            aria-selected={tab === 'topics'}
            aria-controls={topicsPanelId}
            tabIndex={tab === 'topics' ? 0 : -1}
            data-arkme-archive-tab="topics"
            onClick={() => { selectTab('topics') }}
            onKeyDown={onTabKeyDown}
          >
            {tr('主题')}
          </button>
          <button
            ref={recordsTabRef}
            id={recordsTabId}
            type="button"
            role="tab"
            className="arkme-archive-segment"
            aria-selected={tab === 'records'}
            aria-controls={recordsPanelId}
            tabIndex={tab === 'records' ? 0 : -1}
            data-arkme-archive-tab="records"
            onClick={() => { selectTab('records') }}
            onKeyDown={onTabKeyDown}
          >
            {tr('快记')}
          </button>
        </div>
        {tab === 'records' ? (
          <div id={recordsPanelId} role="tabpanel" aria-labelledby={recordsTabId}>
            <ArkmeArchivedRecordTopicsList />
          </div>
        ) : (
        <div id={topicsPanelId} role="tabpanel" aria-labelledby={topicsTabId}>
          {userId === undefined && <p className="arkme-archive-feedback">{tr('请先登录')}</p>}
          {error !== '' && <div className="arkme-archive-feedback" role="alert">{tr(error)} <button type="button" className="arkme-archive-action" onClick={refresh}>{tr('重试')}</button></div>}
          {mutation.error !== '' && <div className="arkme-archive-feedback" role="alert">{tr(mutation.error)}</div>}
          {!busy && error === '' && userId !== undefined && visibleItems.length === 0 && <div className="arkme-archive-empty" role="img" aria-label={tr('暂无已归档主题')}><Archive size={64} weight="thin" aria-hidden /></div>}
          <ul className="arkme-archive-list">
            {visibleItems.map(item => <li key={item.source.topicHierarchyKey} className="arkme-archive-row">
              <button type="button" className="arkme-archive-topic" disabled={item.privacyLocked} aria-label={`打开主题：${item.privacyLocked ? '隐私主题' : item.source.displayName}`} onClick={() => { open(item) }}>
                {item.privacyLocked ? <LockSimple size={18} aria-hidden /> : <Archive size={18} aria-hidden />}
                <span className="arkme-archive-title-group">
                  <span className="arkme-archive-title" title={item.privacyLocked ? '隐私主题' : item.source.displayName}>{item.privacyLocked ? '隐私主题' : item.source.displayName}</span>
                  {item.inheritedFromSummary !== undefined && <span className="arkme-archive-inherited">{item.selfArchived ? '也随' : '随'}「{item.inheritedFromSummary.privacyLocked ? '隐私主题' : item.inheritedFromSummary.title}」一起归档</span>}
                </span>
              </button>
              {item.selfArchived && <button type="button" className="arkme-archive-action" disabled={mutation.isBusy(item.sourceRef)} aria-busy={mutation.isBusy(item.sourceRef) || undefined} onClick={() => { void unarchiveTopic(item) }}>{mutation.isBusy(item.sourceRef) && <CircleNotch size={13} aria-hidden style={{ marginRight: 4, verticalAlign: '-2px' }} />}{tr('取消归档')}</button>}
            </li>)}
          </ul>
          {busy && <div className="arkme-archive-loading" role="status" aria-label={tr('加载中')}><CircleNotch size={18} aria-hidden /></div>}
          {cursor !== undefined && <button type="button" className="arkme-archive-action arkme-archive-more" disabled={busy} onClick={() => { void load(cursor) }}>{tr('加载更多')}</button>}
        </div>
        )}
  </section>
}
