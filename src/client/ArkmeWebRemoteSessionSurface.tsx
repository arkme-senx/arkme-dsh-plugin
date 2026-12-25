import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { PaperPlaneTilt } from '@phosphor-icons/react/dist/icons/PaperPlaneTilt'
import { StopCircle } from '@phosphor-icons/react/dist/icons/StopCircle'
import type { DshAccountSessionHistory, DshSessionHistoryCursor } from '../dsh-remote/account-session-types.js'
import type { DshRemoteTimelineNode } from '../dsh-remote/types.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { useArkoWorkrooms } from './arko-workrooms-store.js'
import { tr, useArkmeLocale } from './locale.js'

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
  },
  header: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '10px 16px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.elevated,
  },
  titleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    background: 'color-mix(in srgb, #20c66a 14%, transparent)',
    color: '#189c52',
    flex: 'none',
  },
  badgeOffline: {
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flex: 'none',
  },
  ghostBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  timeline: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '16px 20px',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  rowUser: {
    display: 'flex',
    justifyContent: 'flex-end',
  },
  rowAssistant: {
    display: 'flex',
    justifyContent: 'flex-start',
  },
  bubbleUser: {
    maxWidth: 'min(640px, 84%)',
    padding: '10px 13px',
    borderRadius: '14px 4px 14px 14px',
    background: arkmeTheme.messageOwn,
    color: arkmeTheme.text,
    fontSize: 13.5,
    lineHeight: '21px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  bubbleAssistant: {
    maxWidth: 'min(680px, 88%)',
    padding: '10px 13px',
    borderRadius: '4px 14px 14px 14px',
    background: arkmeTheme.messageOther,
    color: arkmeTheme.text,
    fontSize: 13.5,
    lineHeight: '21px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  toolCard: {
    maxWidth: 'min(680px, 90%)',
    padding: '8px 11px',
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.input,
    fontSize: 12,
    color: arkmeTheme.secondary,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  composerWrap: {
    flex: 'none',
    padding: '12px 16px 14px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.elevated,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  composerRow: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: 8,
  },
  textarea: {
    flex: 1,
    minHeight: 40,
    maxHeight: 140,
    padding: '9px 12px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    lineHeight: '19px',
    resize: 'vertical',
  },
  sendBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 38,
    padding: '0 14px',
    borderRadius: 10,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
    flex: 'none',
  },
}

function nodeText(node: DshRemoteTimelineNode): string {
  const dataText = typeof node.data?.text === 'string'
    ? node.data.text
    : typeof node.data?.content === 'string'
    ? node.data.content
    : ''
  if (dataText.trim() !== '') return dataText.trim()
  const parts = [node.presentation.title, node.presentation.summary, node.presentation.details]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
  return parts.join('\n')
}

function mergeTimelineNodes(
  existing: readonly DshRemoteTimelineNode[],
  incoming: readonly DshRemoteTimelineNode[],
): DshRemoteTimelineNode[] {
  const byRef = new Map<string, DshRemoteTimelineNode>()
  for (const node of existing) byRef.set(node.node_ref, node)
  for (const node of incoming) byRef.set(node.node_ref, node)
  return [...byRef.values()].sort(
    (a, b) => a.anchor_seq - b.anchor_seq || a.ordinal - b.ordinal || a.time - b.time,
  )
}

export function ArkmeWebRemoteSessionSurface({
  runtimeRef,
  sessionRef,
  accountScope,
  visible = true,
  onReturnHome,
}: {
  runtimeRef: string
  sessionRef: string
  accountScope?: string | undefined
  visible?: boolean
  onReturnHome?: () => void
}) {
  useArkmeLocale()
  const workrooms = useArkoWorkrooms(accountScope)
  const [nodes, setNodes] = useState<DshRemoteTimelineNode[]>([])
  const [warning, setWarning] = useState<string | undefined>(undefined)
  const [historyOnline, setHistoryOnline] = useState<boolean | undefined>(undefined)
  const [olderCursor, setOlderCursor] = useState<DshSessionHistoryCursor | undefined>(undefined)
  const [complete, setComplete] = useState(true)
  const [loadedOlderPages, setLoadedOlderPages] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const error = actionError || readError
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const timelineRef = useRef<HTMLDivElement>(null)
  const prevCanExecuteRef = useRef<boolean | undefined>(undefined)
  const shouldScrollBottomRef = useRef(true)
  const accountScopeRef = useRef(accountScope)
  accountScopeRef.current = accountScope
  const loadAbortRef = useRef<AbortController | undefined>(undefined)
  const foregroundLoadingRef = useRef(false)
  const loadOlderAbortRef = useRef<AbortController | undefined>(undefined)
  const mutationAbortRef = useRef<AbortController | undefined>(undefined)

  const desktopInfo = useMemo(
    () => workrooms.desktopTargets.find(item => item.runtimeRef === runtimeRef),
    [workrooms.desktopTargets, runtimeRef],
  )
  const sessionInfo = useMemo(
    () => workrooms.desktopItems.find(item => item.runtimeRef === runtimeRef && item.sessionRef === sessionRef),
    [workrooms.desktopItems, runtimeRef, sessionRef],
  )
  const desktopLabel = desktopInfo?.desktopName || sessionInfo?.desktopName || tr('远程电脑')
  // Separate execution reachability from history cache source (`history.local`
  // returns `online: false` even when the remote computer is live and online).
  const directoryOnline = desktopInfo !== undefined
    ? desktopInfo.online
    : sessionInfo !== undefined
    ? sessionInfo.online
    : undefined
  const canExecute = directoryOnline !== undefined ? directoryOnline : (historyOnline === true)

  const loadLatest = useCallback(async (options?: { silent?: boolean; forceHost?: boolean; resetPages?: boolean }) => {
    const silent = options?.silent === true
    const forceHost = options?.forceHost === true
    const resetPages = options?.resetPages === true
    // Background 3.5s polls never abort an active foreground or slow read.
    if (silent && !forceHost && !resetPages && loadAbortRef.current !== undefined) {
      return
    }
    const requestScope = accountScope
    loadAbortRef.current?.abort()
    const controller = new AbortController()
    loadAbortRef.current = controller
    const tracksLoading = !silent || foregroundLoadingRef.current
    if (!silent || resetPages) {
      foregroundLoadingRef.current = true
      setLoading(true)
    }
    if (!silent) setReadError('')
    try {
      const next = await callArkme<DshAccountSessionHistory>('remote.session.read', {
        runtimeRef,
        sessionRef,
        ...(forceHost ? { source: 'host' } : {}),
      }, controller.signal)
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setReadError('')
      setHistoryOnline(next.online)
      setWarning(next.warning)
      if (resetPages) {
        shouldScrollBottomRef.current = true
        setNodes(next.nodes)
        setOlderCursor(next.nextCursor)
        setComplete(next.complete)
        setLoadedOlderPages(false)
      } else {
        setNodes(curr => {
          const merged = mergeTimelineNodes(curr, next.nodes)
          if (merged.length > curr.length) shouldScrollBottomRef.current = true
          return merged
        })
        if (!loadedOlderPages) {
          setOlderCursor(next.nextCursor)
          setComplete(next.complete)
        }
      }
    } catch (caught) {
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setReadError(caught instanceof Error ? caught.message : tr('无法读取远程会话内容'))
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = undefined
        if (tracksLoading && !controller.signal.aborted && accountScopeRef.current === requestScope) {
          foregroundLoadingRef.current = false
          setLoading(false)
        }
      }
    }
  }, [accountScope, runtimeRef, sessionRef, loadedOlderPages])

  const loadOlder = useCallback(async () => {
    if (!olderCursor || loadingOlder) return
    const requestScope = accountScope
    loadOlderAbortRef.current?.abort()
    const controller = new AbortController()
    loadOlderAbortRef.current = controller
    setLoadingOlder(true)
    setReadError('')
    try {
      const page = await callArkme<DshAccountSessionHistory>('remote.session.read', {
        runtimeRef,
        sessionRef,
        cursor: olderCursor,
      }, controller.signal)
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setReadError('')
      shouldScrollBottomRef.current = false
      setNodes(curr => mergeTimelineNodes(page.nodes, curr))
      setOlderCursor(page.nextCursor)
      setComplete(page.complete)
      setLoadedOlderPages(true)
    } catch (caught) {
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setReadError(caught instanceof Error ? caught.message : tr('加载更早历史失败'))
    } finally {
      if (loadOlderAbortRef.current === controller) loadOlderAbortRef.current = undefined
      if (!controller.signal.aborted && accountScopeRef.current === requestScope) setLoadingOlder(false)
    }
  }, [accountScope, runtimeRef, sessionRef, olderCursor, loadingOlder])

  useEffect(() => {
    setNodes([])
    setWarning(undefined)
    setHistoryOnline(undefined)
    setOlderCursor(undefined)
    setComplete(true)
    setLoadedOlderPages(false)
    setLoadingOlder(false)
    setReadError('')
    setActionError('')
    setDraft('')
    setSending(false)
    setCancelling(false)
    prevCanExecuteRef.current = undefined
    foregroundLoadingRef.current = false
    shouldScrollBottomRef.current = true
    void loadLatest({ silent: false, resetPages: true })
    return () => {
      foregroundLoadingRef.current = false
      loadAbortRef.current?.abort()
      loadAbortRef.current = undefined
      loadOlderAbortRef.current?.abort()
      mutationAbortRef.current?.abort()
    }
  }, [runtimeRef, sessionRef, accountScope]) // eslint-disable-line react-hooks/exhaustive-deps

  // When a previously offline computer comes online in the directory, refresh
  // immediately from host so live history replaces stale offline state.
  useEffect(() => {
    const prev = prevCanExecuteRef.current
    prevCanExecuteRef.current = canExecute
    if (prev === false && canExecute === true) {
      void loadLatest({ silent: true, forceHost: true })
    }
  }, [canExecute, loadLatest])

  useEffect(() => {
    if (!visible || !canExecute) return
    const timer = window.setInterval(() => {
      void loadLatest({ silent: true })
    }, 3500)
    return () => { window.clearInterval(timer) }
  }, [visible, canExecute, loadLatest])

  useEffect(() => {
    if (!shouldScrollBottomRef.current) return
    const el = timelineRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [nodes.length])

  const sendPrompt = async () => {
    const trimmed = draft.trim()
    if (!trimmed || sending || !canExecute) return
    const requestScope = accountScope
    const controller = new AbortController()
    mutationAbortRef.current = controller
    setSending(true)
    setActionError('')
    try {
      await callArkme('remote.session.command', {
        runtimeRef,
        sessionRef,
        requestRef: crypto.randomUUID(),
        operation: 'session.prompt',
        body: {
          mode: 'queue',
          content: { type: 'text', text: trimmed },
        },
      }, controller.signal)
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setDraft('')
      shouldScrollBottomRef.current = true
      await loadLatest({ silent: true })
    } catch (caught) {
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setActionError(caught instanceof Error ? caught.message : tr('发送指令到远程电脑失败'))
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = undefined
      if (!controller.signal.aborted && accountScopeRef.current === requestScope) setSending(false)
    }
  }

  const cancelTurn = async () => {
    if (cancelling || !canExecute) return
    const requestScope = accountScope
    const controller = new AbortController()
    mutationAbortRef.current = controller
    setCancelling(true)
    setActionError('')
    try {
      await callArkme('remote.session.command', {
        runtimeRef,
        sessionRef,
        requestRef: crypto.randomUUID(),
        operation: 'session.cancel',
        body: {},
      }, controller.signal)
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      await loadLatest({ silent: true })
    } catch (caught) {
      if (controller.signal.aborted || accountScopeRef.current !== requestScope) return
      setActionError(caught instanceof Error ? caught.message : tr('取消远程执行失败'))
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = undefined
      if (!controller.signal.aborted && accountScopeRef.current === requestScope) setCancelling(false)
    }
  }

  return <section
    data-arkme-owned="web-remote-session-surface"
    data-arkme-remote-runtime={runtimeRef}
    data-arkme-remote-session={sessionRef}
    style={styles.root}
    aria-label={tr('远程电脑会话')}
  >
    <header style={styles.header}>
      <div style={styles.titleGroup}>
        <Laptop size={16} />
        <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {sessionInfo?.title || desktopLabel}
        </strong>
        <span style={{ ...styles.badge, ...(canExecute ? {} : styles.badgeOffline) }}>
          {desktopLabel} · {canExecute ? tr('在线') : tr('已同步历史')}
        </span>
      </div>
      <div style={styles.actions}>
        <button type="button" style={styles.ghostBtn} onClick={() => { void loadLatest({ silent: false, resetPages: true }) }}>
          <ArrowClockwise size={13} />
          <span>{loading ? tr('刷新中…') : tr('刷新')}</span>
        </button>
        {onReturnHome && <button type="button" style={styles.ghostBtn} onClick={onReturnHome}>
          <span>{tr('返回 Arko 首页')}</span>
        </button>}
      </div>
    </header>

    <div ref={timelineRef} data-arkme-conversation-viewport="true" style={styles.timeline}>
      {!complete && olderCursor && <div style={{ display: 'flex', justifyContent: 'center' }}>
        <button
          type="button"
          data-arkme-web-remote-load-older="true"
          style={styles.ghostBtn}
          disabled={loadingOlder}
          onClick={() => { void loadOlder() }}
        >
          {loadingOlder ? tr('正在加载更早记录…') : tr('加载更早记录')}
        </button>
      </div>}
      {error && <div role="alert" style={{ padding: '8px 12px', borderRadius: 8, background: 'color-mix(in srgb, #d93a40 10%, transparent)', color: '#d93a40', fontSize: 12.5 }}>
        {error}
      </div>}
      {warning && <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>{warning}</div>}
      {loading && nodes.length === 0 && <div style={{ fontSize: 12.5, color: arkmeTheme.tertiary, textAlign: 'center', padding: 24 }}>
        {tr('正在加载「{v0}」的远程工作间记录…', { v0: desktopLabel })}
      </div>}
      {!loading && nodes.length === 0 && !error && <div style={{ fontSize: 12.5, color: arkmeTheme.tertiary, textAlign: 'center', padding: 24 }}>
        {tr('远程工作间已就绪，输入指令即可在「{v0}」上执行', { v0: desktopLabel })}
      </div>}
      {nodes.map(node => {
        const text = nodeText(node)
        if (node.kind === 'user' || node.kind === 'steering') {
          return <div key={node.node_ref} style={styles.rowUser}>
            <div data-arkme-bubble-role="user" style={styles.bubbleUser}>{text}</div>
          </div>
        }
        if (node.kind === 'assistant') {
          return <div key={node.node_ref} style={styles.rowAssistant}>
            <div data-arkme-bubble-role="assistant" style={styles.bubbleAssistant}>{text}</div>
          </div>
        }
        return <div key={node.node_ref} style={styles.rowAssistant}>
          <div style={{
            ...styles.toolCard,
            ...(node.presentation.tone === 'error' ? { color: '#d93a40', borderColor: 'color-mix(in srgb, #d93a40 30%, transparent)' } : {}),
          }}>
            <strong>{node.presentation.title || node.kind}</strong>
            {node.presentation.summary && <div>{node.presentation.summary}</div>}
            {node.presentation.details && <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: node.presentation.monospace ? 'monospace' : 'inherit', fontSize: 11.5 }}>{node.presentation.details}</pre>}
          </div>
        </div>
      })}
    </div>

    <div style={styles.composerWrap}>
      <div style={styles.composerRow}>
        <textarea
          data-arkme-primary-composer="true"
          data-arkme-web-remote-input="true"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void sendPrompt()
            }
          }}
          disabled={!canExecute || sending}
          placeholder={canExecute
            ? tr('继续向「{v0}」发送指令（Enter 发送，Shift+Enter 换行）…', { v0: desktopLabel })
            : tr('「{v0}」当前离线，仅支持查看历史记录', { v0: desktopLabel })}
          style={styles.textarea}
        />
        {canExecute && <button
          type="button"
          style={styles.ghostBtn}
          disabled={cancelling}
          onClick={() => { void cancelTurn() }}
          title={tr('停止当前远程执行')}
        >
          <StopCircle size={15} />
        </button>}
        <button
          type="button"
          data-arkme-web-remote-send="true"
          style={{ ...styles.sendBtn, ...(!canExecute || sending || draft.trim() === '' ? { opacity: 0.55, cursor: 'default' } : {}) }}
          disabled={!canExecute || sending || draft.trim() === ''}
          onClick={() => { void sendPrompt() }}
        >
          <PaperPlaneTilt size={14} weight="fill" />
          <span>{sending ? tr('发送中…') : tr('发送')}</span>
        </button>
      </div>
    </div>
  </section>
}
