// PARITY_SPEC: docs/feature-parity/desktop-common-groups-perf.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { COMMON_GROUPS_AVATARS_UPDATED_EVENT, type ArkmeCommonGroupPage } from '../common-groups.js'
import type { ArkmeSourceItem } from '../types.js'
import { ArkmeDirectoryWindow } from './ArkmeDirectoryWindow.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { ArkmeDirectorySourceAvatar } from './ArkmeAvatar.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

function deduplicatePage(result: ArkmeCommonGroupPage, items = result.items): ArkmeCommonGroupPage {
  return {
    ...result,
    items: [...new Map(items.map(item => [item.source.sourceKey ?? item.source.sourceRef, item])).values()],
  }
}

export function ArkmeCommonGroupsPanel({ source, onClose, onOpen, returnFocusRef }: {
  source: ArkmeSourceItem; onClose(): void; onOpen(source: ArkmeSourceItem): void; returnFocusRef: RefObject<HTMLButtonElement>
}) {
  useArkmeLocale()
  const [page, setPage] = useState<ArkmeCommonGroupPage>()
  const [error, setError] = useState('')
  const [syncing, setSyncing] = useState(true)
  const [paging, setPaging] = useState(false)
  const [showLoading, setShowLoading] = useState(false)
  const [pagingFailed, setPagingFailed] = useState(false)
  const pendingRead = useRef<Promise<void>>()
  const currentPage = useRef<ArkmeCommonGroupPage>()
  const sentinel = useRef<HTMLDivElement>(null)
  const [openingKey, setOpeningKey] = useState<string>()
  const openingRef = useRef(false)
  const [refresh, setRefresh] = useState(0)
  const panelLifetime = useRef<AbortController>()
  const syncLifetime = useRef<AbortController>()
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    panelLifetime.current = controller
    openingRef.current = false
    return () => {
      openingRef.current = false
      controller.abort()
    }
  }, [source.sourceRef])

  const read = useCallback((signal: AbortSignal, append = false): Promise<void> => {
    if (pendingRead.current) return pendingRead.current
    const previous = currentPage.current
    const work = (async () => {
      setPaging(append)
      const items = append ? [...previous?.items ?? []] : []
      let cursor = append ? previous?.nextCursor : undefined
      const targetCount = append ? items.length + 20 : Math.max(20, previous?.items.length ?? 0)
      let result: ArkmeCommonGroupPage
      do {
        result = await callArkme<ArkmeCommonGroupPage>('group.common.list', { sourceRef: source.sourceRef,
          ...(cursor ? { cursor } : {}) }, signal)
        if (signal.aborted) return
        items.push(...result.items)
        if (result.hasMore && (!result.items.length || !result.nextCursor || result.nextCursor === cursor)) throw new Error(tr('共同群聊读取失败'))
        cursor = result.nextCursor
      } while (result.hasMore && items.length < targetCount)
      // Rebuild the loaded prefix after reconciliation so removed groups disappear.
      const next = deduplicatePage(result, items)
      currentPage.current = next
      setPage(next)
    })().finally(() => {
      pendingRead.current = undefined
      if (!signal.aborted) setPaging(false)
    })
    pendingRead.current = work
    return work
  }, [source.sourceRef])

  useEffect(() => {
    const controller = new AbortController()
    syncLifetime.current = controller
    setSyncing(true); setError(''); setPagingFailed(false)
    void (async () => {
      await pendingRead.current?.catch(() => {})
      if (controller.signal.aborted) return
      await read(controller.signal)
      if (controller.signal.aborted) return
      // Twenty rows per response; this finite traversal can be canceled and resumes
      // from the checkpoint committed with the last SQLite batch.
      for (let batch = 0; batch < 2002; batch++) {
        const result = await callArkme<ArkmeCommonGroupPage>('group.common.sync', { sourceRef: source.sourceRef }, controller.signal)
        if (controller.signal.aborted) return
        await pendingRead.current?.catch(() => {})
        if (controller.signal.aborted) return
        const previous = currentPage.current
        const loadedCount = previous?.items.length ?? 0
        if (loadedCount <= 20) {
          // sync() already returns the updated first local page; apply it directly
          // instead of issuing a redundant group.common.list round-trip.
          if (batch === 0 || !result.syncHasMore
            || result.totalCached !== previous?.totalCached
            || result.hasMore !== previous?.hasMore
            || result.revision !== previous?.revision) {
            const next = deduplicatePage(result)
            currentPage.current = next
            setPage(next)
          }
        } else if (batch === 0 || !result.syncHasMore) {
          await read(controller.signal)
        }
        if (!result.syncHasMore) return
      }
      throw new Error(tr('同步尚未完成，请继续同步'))
    })().catch(async () => {
      if (controller.signal.aborted) return
      // Earlier server batches may already be committed. Keep them pageable even
      // when a later batch fails, without discarding the currently visible rows.
      if (currentPage.current) {
        await pendingRead.current?.catch(() => {})
        if (controller.signal.aborted) return
        await read(controller.signal).catch(() => {})
      }
      if (!controller.signal.aborted) setError(tr('暂时无法读取共同群聊，请重试'))
    })
      .finally(() => { if (!controller.signal.aborted) setSyncing(false) })
    return () => controller.abort()
  }, [source.sourceRef, read, refresh])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleAvatarsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceKey?: string }>).detail
      if (detail?.sourceKey && source.sourceKey && detail.sourceKey !== source.sourceKey) return
      const triggerRead = () => {
        const signal = syncLifetime.current?.signal
        if (!signal || signal.aborted || openingRef.current || pendingRead.current || !currentPage.current?.items.length) return
        void read(signal).catch(() => {})
      }
      if (pendingRead.current) {
        void pendingRead.current.catch(() => {}).then(triggerRead)
        return
      }
      triggerRead()
    }
    window.addEventListener(COMMON_GROUPS_AVATARS_UPDATED_EVENT, handleAvatarsUpdated)
    return () => window.removeEventListener(COMMON_GROUPS_AVATARS_UPDATED_EVENT, handleAvatarsUpdated)
  }, [source.sourceKey, read])

  const loadMore = useCallback(() => {
    const signal = syncLifetime.current?.signal
    if (!signal || signal.aborted || pendingRead.current || !currentPage.current?.hasMore) return
    void read(signal, true).catch(() => {
      if (!signal.aborted) { setPagingFailed(true); setError(tr('暂时无法读取共同群聊，请重试')) }
    })
  }, [read])
  useEffect(() => {
    if (paging || pagingFailed || !page?.hasMore || !sentinel.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore()
    }, { root: body.current, rootMargin: '120px 0px' })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [paging, pagingFailed, page, loadMore])
  const waitingForFirstResult = syncing && (page === undefined || (page.items.length === 0 && page.syncedAtMillis === 0))
  const loading = !error && (paging || waitingForFirstResult)
  useEffect(() => {
    if (!loading) { setShowLoading(false); return }
    const timer = setTimeout(() => setShowLoading(true), 200)
    return () => clearTimeout(timer)
  }, [loading])
  const open = async (item: ArkmeSourceItem) => {
    const signal = panelLifetime.current?.signal
    if (!signal || signal.aborted || openingRef.current) return
    const itemKey = item.sourceKey ?? item.sourceRef
    openingRef.current = true
    setOpeningKey(itemKey)
    setError('')
    // Preempt in-flight background common-group sync so switching into the target
    // group does not contend for loopback or chat transport capacity.
    syncLifetime.current?.abort()
    setSyncing(false)
    try {
      const target = await callArkme<ArkmeSourceItem>('directory.group.open-chat', { sourceRef: item.sourceRef }, signal)
      if (signal.aborted) return
      const nextTarget: ArkmeSourceItem = {
        ...target,
        ...(target.groupAvatar === undefined && item.groupAvatar !== undefined ? { groupAvatar: item.groupAvatar } : {}),
        ...(target.avatarRefs === undefined && item.avatarRefs !== undefined ? { avatarRefs: item.avatarRefs } : {}),
      }
      onOpen(nextTarget)
    } catch { if (!signal.aborted) setError(tr('暂时无法打开群聊，请重试')) }
    finally {
      if (!signal.aborted) {
        openingRef.current = false
        setOpeningKey(undefined)
      }
    }
  }
  return <ArkmeDetailShell title={tr('共同群聊')} label={tr('共同群聊')}
    onClose={onClose} returnFocusRef={returnFocusRef} bodyRef={body} resizeLabel={tr('调整共同群聊宽度')}>
    {error && <p role="alert" style={{ color: arkmeTheme.tertiary }}>{error}
      <button type="button" data-arkme-feedback="neutral" disabled={syncing || paging} onClick={() => setRefresh(n => n + 1)}>{tr('重试')}</button>
    </p>}
    {page !== undefined && <>
      {page.items.length === 0 && !waitingForFirstResult && !error && <p>{tr('暂无共同群聊')}</p>}
      <ArkmeDirectoryWindow scrollRootRef={body}>
      {page.items.map(item => {
        const itemKey = item.source.sourceKey ?? item.source.sourceRef
        const isOpening = openingKey === itemKey
        return <button key={itemKey} type="button" data-arkme-feedback="neutral" disabled={openingKey !== undefined}
          aria-busy={isOpening || undefined}
          onClick={() => { void open(item.source) }} style={{ width: '100%', display: 'flex', gap: 12, alignItems: 'center', padding: '14px 0', border: 0,
            borderBottom: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.text, textAlign: 'left', font: 'inherit',
            opacity: isOpening ? 0.65 : 1 }}>
          <ArkmeDirectorySourceAvatar source={item.source} size={36} />
          <span style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>{item.source.displayName}</span>
          <span aria-hidden>{isOpening ? '…' : '›'}</span>
        </button>
      })}
      </ArkmeDirectoryWindow>
    </>}
    <div ref={sentinel} data-arkme-common-groups-more style={{ minHeight: 1 }}>
      {loading && showLoading && <p role="status" style={{ color: arkmeTheme.tertiary }}>{tr('正在获取共同群聊…')}</p>}
    </div>
  </ArkmeDetailShell>
}
