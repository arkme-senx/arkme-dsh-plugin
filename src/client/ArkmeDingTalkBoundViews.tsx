// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  ArkmeDingTalkBindNotice,
  ArkmeDingTalkBoundMessageItem,
  ArkmeDingTalkBoundMessagesPage,
  ArkmeDingTalkBoundStatusItem,
  ArkmeDingTalkPeerAction,
} from '../types.js'
import { callArkme } from './api.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { arkmeTheme } from './arkme-theme.js'
import { registerClientAccountReset } from './client-account-reset.js'
import { tr, useArkmeLocale } from './locale.js'

// Short-TTL (60s) bounded LRU negative cache for confirmed empty lists only (never caches transient network errors).
const NEGATIVE_CACHE_TTL_MS = 60_000
const MAX_NEGATIVE_CACHE_ENTRIES = 500
const emptySessionBindingsCache = new Map<string, number>()
const emptySpeakerBindingsCache = new Map<string, number>()

function isNegativelyCached(cache: Map<string, number>, key: string): boolean {
  const expiresAt = cache.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() > expiresAt) {
    cache.delete(key)
    return false
  }
  cache.delete(key)
  cache.set(key, expiresAt)
  return true
}

function setNegativelyCached(cache: Map<string, number>, key: string): void {
  cache.delete(key)
  while (cache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  cache.set(key, Date.now() + NEGATIVE_CACHE_TTL_MS)
}

export function clearDingTalkBoundNegativeCacheForSession(key?: string) {
  if (key) {
    emptySessionBindingsCache.delete(key)
    emptySpeakerBindingsCache.delete(key)
  } else {
    emptySessionBindingsCache.clear()
    emptySpeakerBindingsCache.clear()
  }
}

export function clearDingTalkBoundNegativeCacheForAccount(scope: string) {
  const normalized = scope.trim()
  if (!normalized) return
  const fullPrefix = `${normalized}:`
  const sep = normalized.lastIndexOf(':')
  const numericUserId = sep >= 0 ? normalized.slice(sep + 1) : normalized
  const userPrefix = /^\d+$/.test(numericUserId) ? `${numericUserId}:` : undefined
  for (const cache of [emptySessionBindingsCache, emptySpeakerBindingsCache]) {
    for (const key of [...cache.keys()]) {
      if (key.startsWith(fullPrefix) || (userPrefix !== undefined && key.startsWith(userPrefix))) {
        cache.delete(key)
      }
    }
  }
}

registerClientAccountReset(scope => { clearDingTalkBoundNegativeCacheForAccount(scope) })

function formatDateOnly(ts: number): string {
  if (!ts || ts <= 0) return ''
  const ms = ts > 10_000_000_000 ? ts : ts * 1000
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

function formatRange(earliestAt: number, latestAt: number): string {
  const a = formatDateOnly(earliestAt)
  const b = formatDateOnly(latestAt)
  if (!a && !b) return ''
  if (!b || a === b) return a
  if (!a) return b
  return `${a} – ${b}`
}

function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return ''
  const ms = ts > 10_000_000_000 ? ts : ts * 1000
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export function ArkmeDingTalkBoundReaderModal({
  bindingId,
  initialTitle,
  initialStatus,
  viewerIsOwnerHint,
  onStatusChanged,
  onClose,
}: {
  bindingId: string
  initialTitle?: string
  initialStatus?: ArkmeDingTalkBoundStatusItem
  viewerIsOwnerHint?: boolean
  onStatusChanged?: (updated: ArkmeDingTalkBoundStatusItem) => void
  onClose: () => void
}) {
  useArkmeLocale()
  const [status, setStatus] = useState<ArkmeDingTalkBoundStatusItem | undefined>(initialStatus)
  const [messages, setMessages] = useState<ArkmeDingTalkBoundMessageItem[]>([])
  const [cursor, setCursor] = useState<string | undefined>()
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [busyAction, setBusyAction] = useState(false)
  const [confirmState, setConfirmState] = useState<'report_wrong_person' | 'unbind' | undefined>()
  const committedQueryRef = useRef('')
  const genRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const loadPage = useCallback(async (reset: boolean, qOverride?: string) => {
    let activeQ: string
    let gen: number
    let reqCursor: string | undefined

    if (reset) {
      activeQ = (qOverride !== undefined ? qOverride : query).trim()
      committedQueryRef.current = activeQ
      abortRef.current?.abort()
      const ctrl = new AbortController()
      abortRef.current = ctrl
      gen = ++genRef.current
      reqCursor = undefined
      setLoading(true)
      setLoadingMore(false)
      setCursor(undefined)
      setMessages([])
      setError('')

      try {
        const statusItems = await callArkme<ArkmeDingTalkBoundStatusItem[]>('dingtalk.bound.status', { bindingIds: [bindingId] }, ctrl.signal)
        if (ctrl.signal.aborted || gen !== genRef.current) return
        const hit = statusItems.find(i => i.bindingId === bindingId)
        if (hit) {
          setStatus(hit)
          onStatusChanged?.(hit)
          if (!hit.isActive || !hit.canView || (!hit.isOwner && hit.peerHidden)) {
            setLoading(false)
            return
          }
        }
        const page = await callArkme<ArkmeDingTalkBoundMessagesPage>('dingtalk.bound.messages', {
          bindingId,
          ...(activeQ ? { q: activeQ } : {}),
          limit: 50,
        }, ctrl.signal)
        if (ctrl.signal.aborted || gen !== genRef.current) return
        if (page.binding) {
          setStatus(page.binding)
          onStatusChanged?.(page.binding)
        }
        setMessages([...page.items].sort((a, b) => (a.sentAt !== b.sentAt ? a.sentAt - b.sentAt : a.mid.localeCompare(b.mid))))
        setCursor(page.cursor)
      } catch (caught) {
        if (ctrl.signal.aborted || gen !== genRef.current) return
        setCursor(undefined)
        setError(caught instanceof Error ? caught.message : tr('无法加载已关联的钉钉历史记录'))
      } finally {
        if (gen === genRef.current) setLoading(false)
      }
      return
    }

    if (loading || loadingMore || !cursor) return
    activeQ = committedQueryRef.current
    gen = genRef.current
    reqCursor = cursor
    const signal = abortRef.current?.signal
    setLoadingMore(true)
    setError('')
    try {
      const page = await callArkme<ArkmeDingTalkBoundMessagesPage>('dingtalk.bound.messages', {
        bindingId,
        ...(activeQ ? { q: activeQ } : {}),
        cursor: reqCursor,
        limit: 50,
      }, signal)
      if (signal?.aborted || gen !== genRef.current) return
      setMessages(prev => {
        const map = new Map<string, ArkmeDingTalkBoundMessageItem>()
        for (const item of prev) map.set(item.mid, item)
        for (const item of page.items) map.set(item.mid, item)
        return Array.from(map.values()).sort((a, b) => (a.sentAt !== b.sentAt ? a.sentAt - b.sentAt : a.mid.localeCompare(b.mid)))
      })
      setCursor(page.cursor)
    } catch (caught) {
      if (signal?.aborted || gen !== genRef.current) return
      setError(caught instanceof Error ? caught.message : tr('无法加载更多历史记录'))
    } finally {
      if (gen === genRef.current) setLoadingMore(false)
    }
  }, [bindingId, cursor, loading, loadingMore, onStatusChanged, query])

  useEffect(() => {
    void loadPage(true, '')
    return () => {
      abortRef.current?.abort()
      genRef.current += 1
    }
  }, [bindingId]) // eslint-disable-line react-hooks/exhaustive-deps

  const executePeerAction = async (action: ArkmeDingTalkPeerAction) => {
    if (busyAction) return
    setBusyAction(true)
    try {
      const updated = await callArkme<ArkmeDingTalkBoundStatusItem>('dingtalk.bound.peer-action', { bindingId, action })
      setConfirmState(undefined)
      setStatus(updated)
      onStatusChanged?.(updated)
      if (action === 'report_wrong_person' || action === 'hide' || !updated.isActive) {
        genRef.current += 1
        setMessages([])
        setCursor(undefined)
        onClose()
      } else {
        void loadPage(true)
      }
    } catch (caught) {
      setConfirmState(undefined)
      setError(caught instanceof Error ? caught.message : tr('操作失败，请稍后重试'))
    } finally {
      setBusyAction(false)
    }
  }

  const handlePeerAction = (action: ArkmeDingTalkPeerAction) => {
    if (busyAction) return
    if (action === 'report_wrong_person') {
      setConfirmState('report_wrong_person')
      return
    }
    void executePeerAction(action)
  }

  const executeUnbind = async () => {
    if (busyAction) return
    setBusyAction(true)
    try {
      await callArkme('dingtalk.bound.unbind', { bindingId })
      setConfirmState(undefined)
      if (status) {
        const revoked: ArkmeDingTalkBoundStatusItem = { ...status, status: 'unbound_by_owner', isActive: false, canView: false }
        setStatus(revoked)
        onStatusChanged?.(revoked)
      }
      onClose()
    } catch (caught) {
      setConfirmState(undefined)
      setError(caught instanceof Error ? caught.message : tr('取消关联失败'))
    } finally {
      setBusyAction(false)
    }
  }

  const handleUnbind = () => {
    if (busyAction) return
    setConfirmState('unbind')
  }

  const resolvedIsOwner = status ? (status.isOwner || viewerIsOwnerHint === true) : viewerIsOwnerHint === true
  const isPeer = Boolean(status && status.targetKind === 'private_chat' && status.isActive && !resolvedIsOwner && status.ownerUserId > 0)
  const isOwner = Boolean(status && status.isActive && resolvedIsOwner)
  const title = status?.dingtalkChatName || initialTitle || tr('钉钉历史聊天记录')
  const range = status ? formatRange(status.earliestAt, status.latestAt) : ''

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-sensitive="true"
      data-sentry-block="true"
      style={{
        position: 'fixed', inset: 0, zIndex: 1200,
        background: 'rgba(0,0,0,0.48)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
      }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div style={{
        width: 'min(760px, 94vw)', height: 'min(82vh, 720px)',
        borderRadius: 14, background: arkmeTheme.layer1, color: arkmeTheme.text,
        border: `1px solid ${arkmeTheme.borderSoft}`, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>
        <div style={{ padding: '14px 16px', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>{title}</div>
            <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 2 }}>
              {status?.targetKind === 'manual_speaker' ? tr('仅自己可见（手动说话人）') : tr('已关联的钉钉历史记录')}
              {status?.messageCount ? ` · ${status.messageCount} ${tr('条')}` : ''}
              {range ? ` · ${range}` : ''}
            </div>
          </div>
          {isPeer && status && (
            <>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => { void handlePeerAction(status.peerHidden ? 'unhide' : 'hide') }}
                style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, color: 'inherit', fontSize: 12, cursor: 'pointer' }}
              >{status.peerHidden ? tr('恢复显示') : tr('对我隐藏')}</button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => { void handlePeerAction('report_wrong_person') }}
                style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: 'rgba(255,59,48,0.12)', color: arkmeTheme.danger, fontSize: 12, cursor: 'pointer' }}
              >{tr('不是我 / 立即撤销')}</button>
            </>
          )}
          {isOwner && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => { void handleUnbind() }}
              style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: 'rgba(255,59,48,0.12)', color: arkmeTheme.danger, fontSize: 12, cursor: 'pointer' }}
            >{tr('取消关联')}</button>
          )}
          <button
            type="button"
            onClick={onClose}
            style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: 'inherit', fontSize: 12, cursor: 'pointer' }}
          >{tr('关闭')}</button>
        </div>

        <form
          onSubmit={e => { e.preventDefault(); void loadPage(true) }}
          style={{ padding: '8px 16px', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, display: 'flex', gap: 8 }}
        >
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={tr('搜索这段钉钉历史聊天记录...')}
            style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, color: 'inherit', fontSize: 13 }}
          />
          <button
            type="submit"
            disabled={loading}
            style={{ padding: '6px 12px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, color: 'inherit', fontSize: 12, cursor: 'pointer' }}
          >{tr('搜索')}</button>
        </form>

        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {status && (!status.isActive || !status.canView) ? (
            <div style={{ textAlign: 'center', color: arkmeTheme.secondary, padding: 24 }}>{tr('该钉钉历史记录关联已撤销或失效，已停止共享。')}</div>
          ) : isPeer && status?.peerHidden ? (
            <div style={{ textAlign: 'center', color: arkmeTheme.secondary, padding: 24 }}>{tr('你已隐藏此段钉钉历史记录，点击上方「恢复显示」可重新查阅。')}</div>
          ) : (
            <>
              {cursor && (
                <button
                  type="button"
                  disabled={loadingMore || loading}
                  onClick={() => { void loadPage(false) }}
                  style={{ alignSelf: 'center', padding: '5px 14px', borderRadius: 999, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, color: 'inherit', fontSize: 12, cursor: 'pointer' }}
                >{loadingMore ? tr('加载中...') : (error ? tr('重试加载更早记录') : (messages.length === 0 ? tr('本段未命中，继续扫描更早记录') : tr('加载更早记录')))}</button>
              )}
              {loading && messages.length === 0 && <div style={{ textAlign: 'center', color: arkmeTheme.secondary, padding: 24 }}>{tr('正在加载钉钉历史消息...')}</div>}
              {!loading && error && (
                <div style={{ textAlign: 'center', color: arkmeTheme.danger, padding: messages.length === 0 ? 24 : 8, fontSize: 12.5, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <div>{error}</div>
                  {!cursor && (
                    <button
                      type="button"
                      onClick={() => { void loadPage(true, committedQueryRef.current) }}
                      style={{ padding: '4px 12px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
                    >{tr('重试')}</button>
                  )}
                </div>
              )}
              {!loading && !error && messages.length === 0 && !cursor && <div style={{ textAlign: 'center', color: arkmeTheme.secondary, padding: 24 }}>{tr('暂无可展示的历史消息')}</div>}
              {messages.map(msg => {
                const isSelf = msg.senderSide === 'self'
                return (
                  <div key={msg.mid} style={{ display: 'flex', flexDirection: 'column', alignItems: isSelf ? 'flex-end' : 'flex-start', gap: 3 }}>
                    <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                      {msg.sender} · {formatDateTime(msg.sentAt)}
                    </div>
                    <div style={{
                      maxWidth: '78%', padding: '8px 12px', borderRadius: 12,
                      background: isSelf ? arkmeTheme.accent : arkmeTheme.subtle,
                      color: isSelf ? '#fff' : arkmeTheme.text,
                      whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13.5, lineHeight: 1.5,
                    }}>
                      {msg.text.trim() !== '' ? msg.text : (msg.attachments.length === 0 ? `[${msg.typ}]` : '')}
                      {msg.attachments.map(att => (
                        <div key={`${att.sha256}:${att.name}`} style={{ marginTop: 6, padding: '6px 8px', borderRadius: 6, background: isSelf ? 'rgba(255,255,255,0.16)' : 'rgba(128,128,128,0.12)', fontSize: 12 }}>
                          <div style={{ fontWeight: 500 }}>{att.name}</div>
                          <div style={{ opacity: 0.8, fontSize: 11 }}>{att.reason ?? formatBytes(att.size)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </div>
      </div>
      {confirmState && (
        <ArkmeConfirmDialog
          sensitive
          titleId="arkme-dingtalk-reader-confirm-title"
          title={confirmState === 'report_wrong_person' ? tr('不是我 / 立即撤销') : tr('取消关联')}
          description={confirmState === 'report_wrong_person'
            ? tr('确认不是我并立即撤销此钉钉历史记录关联？撤销后双方将立即停止共享，并通知对方。')
            : tr('确认取消此钉钉历史记录关联？取消后对方将立即失去查阅权限。')}
          confirmLabel={confirmState === 'report_wrong_person' ? tr('确认撤销') : tr('确认取消')}
          busyLabel={tr('处理中…')}
          confirmTone="danger"
          busy={busyAction}
          onClose={() => { if (!busyAction) setConfirmState(undefined) }}
          onConfirm={() => {
            if (confirmState === 'report_wrong_person') void executePeerAction('report_wrong_person')
            else void executeUnbind()
          }}
        />
      )}
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}

export function ArkmeDingTalkBindNoticeCard({
  notice,
  own,
}: {
  notice: ArkmeDingTalkBindNotice
  own: boolean
}) {
  useArkmeLocale()
  const [liveStatus, setLiveStatus] = useState<ArkmeDingTalkBoundStatusItem | undefined>()
  const [readerOpen, setReaderOpen] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [confirmRevoke, setConfirmRevoke] = useState(false)

  useEffect(() => {
    if (notice.kind !== 'bound') return
    const controller = new AbortController()
    void callArkme<ArkmeDingTalkBoundStatusItem[]>('dingtalk.bound.status', { bindingIds: [notice.bindingId] }, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) {
          const hit = items.find(i => i.bindingId === notice.bindingId)
          if (hit) setLiveStatus(hit)
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [notice.bindingId, notice.kind])

  const effectiveRevoked = notice.kind === 'rejected' || (liveStatus !== undefined && (!liveStatus.isActive || !liveStatus.canView))
  const effectivePeerHidden = liveStatus?.peerHidden === true
  const count = (liveStatus?.messageCount ?? 0) > 0 ? liveStatus!.messageCount : notice.messageCount
  const range = formatRange(
    (liveStatus?.earliestAt ?? 0) > 0 ? liveStatus!.earliestAt : notice.earliestAt,
    (liveStatus?.latestAt ?? 0) > 0 ? liveStatus!.latestAt : notice.latestAt,
  )

  const executePeerAction = async (action: ArkmeDingTalkPeerAction) => {
    if (actionBusy) return
    setActionBusy(true)
    setActionError('')
    try {
      const updated = await callArkme<ArkmeDingTalkBoundStatusItem>('dingtalk.bound.peer-action', {
        bindingId: notice.bindingId,
        action,
      })
      setConfirmRevoke(false)
      setLiveStatus(updated)
    } catch (caught) {
      setConfirmRevoke(false)
      setActionError(caught instanceof Error ? caught.message : tr('操作失败，请重试'))
    } finally {
      setActionBusy(false)
    }
  }

  const runPeerAction = (action: ArkmeDingTalkPeerAction) => {
    if (actionBusy) return
    if (action === 'report_wrong_person') {
      setConfirmRevoke(true)
      return
    }
    void executePeerAction(action)
  }

  return (
    <div
      data-arkme-dingtalk-bind-card={notice.bindingId}
      data-sensitive="true"
      data-sentry-block="true"
      style={{
        padding: '10px 12px', borderRadius: 10, maxWidth: 300,
        border: `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.layer1, color: arkmeTheme.text,
        display: 'flex', flexDirection: 'column', gap: 6,
      }}
      onClick={e => e.stopPropagation()}
    >
      {notice.kind === 'rejected' ? (
        <>
          <div style={{ fontWeight: 600, fontSize: 13.5 }}>{tr('钉钉聊天记录关联已取消')}</div>
          <div style={{ fontSize: 12.5, color: arkmeTheme.secondary }}>
            {tr('对方反馈该钉钉历史记录并非本人对话，系统已立即撤销此关联并收回查阅权限。')}
          </div>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 600, fontSize: 13.5 }}>{tr('钉钉历史聊天记录')}</span>
            <span style={{ fontSize: 11.5, color: effectiveRevoked ? arkmeTheme.secondary : arkmeTheme.accent }}>
              {effectiveRevoked ? tr('已撤销') : (count > 0 ? `${count} ${tr('条')}` : '')}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: arkmeTheme.secondary, lineHeight: 1.45 }}>
            {effectiveRevoked
              ? tr('该钉钉历史记录关联已失效，已停止共享。')
              : effectivePeerHidden && !own
                ? tr('你已隐藏此段钉钉历史记录，可随时恢复显示。')
                : own
                  ? tr('已将导入的钉钉历史聊天记录关联到此私聊，对方可直接查阅。')
                  : tr('对方已将导入的钉钉历史聊天记录关联到此私聊，点击即可查看完整上下文。')}
          </div>
          {range && <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{tr('时间范围')}：{range}</div>}
          {actionError && <div style={{ fontSize: 11.5, color: arkmeTheme.danger }}>{actionError}</div>}
          {!effectiveRevoked && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              {effectivePeerHidden && !own ? (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => { void runPeerAction('unhide') }}
                  style={{ padding: '4px 10px', borderRadius: 7, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, cursor: 'pointer' }}
                >{tr('重新显示')}</button>
              ) : (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => setReaderOpen(true)}
                  style={{ padding: '4px 10px', borderRadius: 7, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, cursor: 'pointer' }}
                >{tr('查看历史聊天记录')}</button>
              )}
              {!own && !effectivePeerHidden && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => { void runPeerAction('hide') }}
                  style={{ padding: '4px 8px', borderRadius: 7, border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: 'inherit', fontSize: 12, cursor: 'pointer' }}
                >{tr('对我隐藏')}</button>
              )}
              {!own && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => { void runPeerAction('report_wrong_person') }}
                  style={{ padding: '4px 8px', borderRadius: 7, border: 'none', background: 'rgba(255,59,48,0.12)', color: arkmeTheme.danger, fontSize: 12, cursor: 'pointer' }}
                >{tr('不是我 / 撤销')}</button>
              )}
            </div>
          )}
        </>
      )}
      {confirmRevoke && (
        <ArkmeConfirmDialog
          sensitive
          titleId="arkme-dingtalk-card-revoke-title"
          title={tr('不是我 / 撤销')}
          description={tr('确认不是我并立即撤销？撤销后双方将立即停止共享此钉钉历史记录，并通知对方。')}
          confirmLabel={tr('确认撤销')}
          busyLabel={tr('处理中…')}
          confirmTone="danger"
          busy={actionBusy}
          onClose={() => { if (!actionBusy) setConfirmRevoke(false) }}
          onConfirm={() => { void executePeerAction('report_wrong_person') }}
        />
      )}
      {readerOpen && (
        <ArkmeDingTalkBoundReaderModal
          bindingId={notice.bindingId}
          {...(liveStatus ? { initialStatus: liveStatus } : {})}
          viewerIsOwnerHint={own}
          onStatusChanged={updated => setLiveStatus(updated)}
          onClose={() => setReaderOpen(false)}
        />
      )}
    </div>
  )
}

export function ArkmeChatDingTalkHeaderEntry({
  sourceRef,
  currentUserId,
}: {
  sourceRef: string
  currentUserId?: number
}) {
  useArkmeLocale()
  const [bindings, setBindings] = useState<ArkmeDingTalkBoundStatusItem[]>([])
  const [active, setActive] = useState<ArkmeDingTalkBoundStatusItem | undefined>()
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    const canUseCache = currentUserId !== undefined && currentUserId > 0
    const cacheKey = canUseCache ? `${currentUserId}:${sourceRef}` : undefined
    if (cacheKey !== undefined && isNegativelyCached(emptySessionBindingsCache, cacheKey)) {
      setBindings([])
      setPickerOpen(false)
      return
    }
    const controller = new AbortController()
    setBindings([])
    setPickerOpen(false)
    void callArkme<ArkmeDingTalkBoundStatusItem[]>('dingtalk.bound.list-by-session', { sourceRef }, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) {
          const visible = items.filter(item => {
            if (!item.isActive || !item.canView) return false
            const isPeer = !item.isOwner && (currentUserId === undefined || item.ownerUserId <= 0 || item.ownerUserId !== currentUserId)
            return !(isPeer && item.peerHidden)
          })
          if (cacheKey !== undefined) {
            if (items.length === 0) setNegativelyCached(emptySessionBindingsCache, cacheKey)
            else emptySessionBindingsCache.delete(cacheKey)
          }
          setBindings(visible)
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [sourceRef, currentUserId])

  if (bindings.length === 0) return null

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        data-private-dingtalk-history="true"
        onClick={() => {
          if (bindings.length === 1) {
            setActive(bindings[0])
          } else {
            setPickerOpen(open => !open)
          }
        }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 999,
          padding: '2px 9px', background: arkmeTheme.subtle, color: arkmeTheme.accent,
          font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer', flexShrink: 0,
        }}
      >
        <span>{tr('钉钉历史')}{bindings.length > 1 ? ` (${bindings.length})` : ''}</span>
      </button>
      {pickerOpen && bindings.length > 1 && (
        <div
          role="menu"
          data-private-dingtalk-picker="true"
          data-sensitive="true"
          data-sentry-block="true"
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 1100,
            minWidth: 230, maxWidth: 320, borderRadius: 10, padding: 6,
            background: arkmeTheme.layer1, color: arkmeTheme.text,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            boxShadow: '0 8px 24px rgba(0,0,0,0.16)',
            display: 'flex', flexDirection: 'column', gap: 4,
          }}
        >
          <div style={{ fontSize: 11, color: arkmeTheme.secondary, padding: '2px 8px' }}>
            {tr('选择要查阅的钉钉历史记录')}
          </div>
          {bindings.map(item => {
            const range = formatRange(item.earliestAt, item.latestAt)
            return (
              <button
                key={item.bindingId}
                type="button"
                role="menuitem"
                data-dingtalk-picker-item={item.bindingId}
                onClick={() => {
                  setPickerOpen(false)
                  setActive(item)
                }}
                style={{
                  textAlign: 'left', padding: '6px 8px', borderRadius: 7,
                  border: 'none', background: 'transparent', color: 'inherit',
                  cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2,
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 500 }}>
                  {item.dingtalkChatName || tr('钉钉历史记录')}
                </span>
                <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                  {item.messageCount} {tr('条')}{range ? ` · ${range}` : ''}
                </span>
              </button>
            )
          })}
        </div>
      )}
      {active && (
        <ArkmeDingTalkBoundReaderModal
          bindingId={active.bindingId}
          initialStatus={active}
          viewerIsOwnerHint={active.isOwner || (currentUserId !== undefined && active.ownerUserId === currentUserId)}
          onStatusChanged={updated => {
            setBindings(prev => prev.map(b => (b.bindingId === updated.bindingId ? updated : b)).filter(b => b.isActive && b.canView && !(!b.isOwner && b.peerHidden)))
            setActive(updated.isActive && updated.canView ? updated : undefined)
          }}
          onClose={() => setActive(undefined)}
        />
      )}
    </span>
  )
}

export function ArkmeSpeakerDingTalkBoundSection({
  accountKey,
  currentUserId,
  speakerRef,
  speakerName,
}: {
  accountKey?: string
  currentUserId?: number
  speakerRef: string
  speakerName: string
}) {
  useArkmeLocale()
  const [bindings, setBindings] = useState<ArkmeDingTalkBoundStatusItem[]>([])
  const [active, setActive] = useState<ArkmeDingTalkBoundStatusItem | undefined>()
  const [upgradingId, setUpgradingId] = useState('')
  const [confirmUpgradeItem, setConfirmUpgradeItem] = useState<ArkmeDingTalkBoundStatusItem | undefined>()
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')

  const resolvedAccountKey = accountKey?.trim() || (currentUserId !== undefined && currentUserId > 0 ? String(currentUserId) : '')

  useEffect(() => {
    const cacheKey = resolvedAccountKey !== '' ? `${resolvedAccountKey}:${speakerRef}` : undefined
    if (cacheKey !== undefined && isNegativelyCached(emptySpeakerBindingsCache, cacheKey)) {
      setBindings([])
      return
    }
    const controller = new AbortController()
    setBindings([])
    setActive(undefined)
    setFeedback('')
    setError('')
    void callArkme<ArkmeDingTalkBoundStatusItem[]>('dingtalk.bound.list-by-speaker', { speakerRef }, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) {
          const activeItems = items.filter(item => item.isActive && item.canView)
          if (cacheKey !== undefined) {
            if (activeItems.length === 0) setNegativelyCached(emptySpeakerBindingsCache, cacheKey)
            else emptySpeakerBindingsCache.delete(cacheKey)
          }
          setBindings(activeItems)
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [resolvedAccountKey, speakerRef])

  if (bindings.length === 0) return null

  const handleUpgrade = (item: ArkmeDingTalkBoundStatusItem) => {
    if (upgradingId !== '' || item.upgradeCounterpartUserId <= 0) return
    setConfirmUpgradeItem(item)
  }

  const executeUpgrade = async (item: ArkmeDingTalkBoundStatusItem) => {
    if (upgradingId !== '' || item.upgradeCounterpartUserId <= 0) return
    setUpgradingId(item.bindingId)
    setError('')
    setFeedback('')
    try {
      const updated = await callArkme<ArkmeDingTalkBoundStatusItem>('dingtalk.bound.upgrade', {
        bindingId: item.bindingId,
        counterpartUserId: item.upgradeCounterpartUserId,
      })
      setConfirmUpgradeItem(undefined)
      setBindings(prev => prev.map(b => (b.bindingId === updated.bindingId ? updated : b)))
      clearDingTalkBoundNegativeCacheForSession()
      setFeedback(tr('已升级同步到私聊并通知对方'))
    } catch (caught) {
      setConfirmUpgradeItem(undefined)
      setError(caught instanceof Error ? caught.message : tr('升级同步失败，请稍后重试'))
    } finally {
      setUpgradingId('')
    }
  }

  return (
    <section
      className="arkme-contact-profile-section"
      data-speaker-dingtalk-bound="true"
      data-sensitive="true"
      data-sentry-block="true"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <h2 className="arkme-contact-profile-section-title" style={{ margin: 0 }}>{tr('已关联的钉钉历史记录')}</h2>
        {bindings.every(b => b.targetKind === 'manual_speaker') && (
          <span className="arkme-manual-speaker-muted" style={{ fontSize: 12 }}>{tr('仅自己可见')}</span>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {bindings.map(item => {
          const range = formatRange(item.earliestAt, item.latestAt)
          return (
            <div key={item.bindingId} style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.subtle, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 500, fontSize: 13.5 }}>{item.dingtalkChatName || speakerName}</div>
                  <div className="arkme-manual-speaker-muted" style={{ fontSize: 12 }}>
                    {item.messageCount} {tr('条')}{range ? ` · ${range}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="arkme-manual-speaker-link"
                  onClick={() => setActive(item)}
                >{tr('查看历史')} ↗</button>
              </div>
              {item.targetKind === 'manual_speaker' && item.upgradeReady && item.upgradeCounterpartUserId > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: `1px solid ${arkmeTheme.borderSoft}` }}>
                  <span style={{ fontSize: 12, color: arkmeTheme.secondary }}>
                    {tr('该说话人已关联即我联系人「{v0}」，可升级同步到私聊并通知对方', { v0: item.upgradeCounterpartName || speakerName })}
                  </span>
                  <button
                    type="button"
                    disabled={upgradingId !== ''}
                    onClick={() => { void handleUpgrade(item) }}
                    style={{ padding: '4px 10px', borderRadius: 7, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, cursor: 'pointer', flexShrink: 0 }}
                  >{upgradingId === item.bindingId ? tr('同步中...') : tr('同步给对方')}</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {feedback && <p style={{ fontSize: 12, color: arkmeTheme.success, marginTop: 6 }}>{feedback}</p>}
      {error && <p style={{ fontSize: 12, color: arkmeTheme.danger, marginTop: 6 }}>{error}</p>}
      {confirmUpgradeItem && (
        <ArkmeConfirmDialog
          sensitive
          titleId="arkme-dingtalk-upgrade-confirm-title"
          title={tr('同步给对方')}
          description={tr('确认将「{v0}」已确认批次的钉钉历史记录升级同步到私聊并通知对方？', { v0: confirmUpgradeItem.upgradeCounterpartName || speakerName })}
          confirmLabel={tr('确认同步')}
          busyLabel={tr('同步中...')}
          busy={upgradingId !== ''}
          onClose={() => { if (upgradingId === '') setConfirmUpgradeItem(undefined) }}
          onConfirm={() => { void executeUpgrade(confirmUpgradeItem) }}
        />
      )}
      {active && (
        <ArkmeDingTalkBoundReaderModal
          bindingId={active.bindingId}
          initialStatus={active}
          viewerIsOwnerHint
          onStatusChanged={updated => {
            if (!updated.isActive) {
              setBindings(prev => prev.filter(b => b.bindingId !== updated.bindingId))
              setActive(undefined)
            } else {
              setBindings(prev => prev.map(b => (b.bindingId === updated.bindingId ? updated : b)))
              setActive(updated)
            }
          }}
          onClose={() => setActive(undefined)}
        />
      )}
    </section>
  )
}
