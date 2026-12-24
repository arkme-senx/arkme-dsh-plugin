// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { ArrowsClockwise } from '@phosphor-icons/react/dist/icons/ArrowsClockwise'
import type { DesktopMiniAppBridgeCallResult, DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeSourceItem } from '../types.js'
import type { RecordOwnerId } from '../record-owner-id.js'
import { recordingBatchOffset } from '../recording-time.js'
import { callArkme } from './api.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { arkmeTheme } from './arkme-theme.js'
import { useArkmeEffectiveTimeZone } from './display-time-zone.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'

const SUPPORTED_CONVERSATION_SIDEBAR_ACTIONS = ['locate_message'] as const

function detectHostDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  const attr = (root.getAttribute('data-theme') || root.getAttribute('data-arkme-theme') || '').toLowerCase()
  if (attr === 'dark') return true
  if (attr === 'light') return false
  if (root.classList.contains('dark')) return true
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return false
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

interface ResolvedConversationLocateTarget {
  mode: 'date' | 'analysis_source'
  messageUid: string
  sendAtMillis: number
  recordOwnerUserId?: RecordOwnerId
  systemRef?: string
}

export interface ArkmeConversationMiniAppSidebarProps {
  kind: 'calendar' | 'statistics'
  extensionId: string
  accountKey: string
  source: ArkmeSourceItem
  readingDate?: string | undefined
  returnFocusRef?: RefObject<HTMLElement>
  onClose(): void
  onFallbackNative?: () => void
}

/**
 * Resizable right-side sidebar MiniApp host for conversation tools (`对话日历` / `对话统计`).
 * - Shares `ArkmeDetailShell` for drag-resizing, Escape key handling, and non-modal layout.
 * - Keeps raw `chat_session_uid` and locate coordinates strictly inside trusted Node host memory.
 * - Supports rapid click-to-locate with `dismiss: false` (keeping the sidebar open on Desktop).
 */
export function ArkmeConversationMiniAppSidebar({
  kind,
  extensionId,
  accountKey,
  source,
  readingDate,
  returnFocusRef,
  onClose,
  onFallbackNative,
}: ArkmeConversationMiniAppSidebarProps) {
  useArkmeLocale()
  const timezone = useArkmeEffectiveTimeZone()
  const [session, setSession] = useState<DesktopMiniAppSessionSummary>()
  const [loading, setLoading] = useState(true)
  const [granting, setGranting] = useState(false)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const [retrySeq, setRetrySeq] = useState(0)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const sessionRef = useRef<DesktopMiniAppSessionSummary>()
  sessionRef.current = session
  const lifecycleAbortRef = useRef<AbortController | null>(null)
  const toastTimerRef = useRef<number>()
  const iframeReadyRef = useRef(false)
  const lastPushedReadingDateRef = useRef<string | undefined>(readingDate)
  const readingDateRef = useRef<string | undefined>(readingDate)
  readingDateRef.current = readingDate
  const sourceRefLatest = useRef(source)
  sourceRefLatest.current = source
  const timezoneRef = useRef(timezone)
  timezoneRef.current = timezone
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const title = kind === 'calendar' ? tr('对话日历') : tr('对话统计')
  const widthKey = kind === 'calendar'
    ? 'arkme:conversation-calendar-miniapp-width:v1'
    : 'arkme:conversation-stats-miniapp-width:v1'

  const showToast = useCallback((message: string) => {
    const text = message.trim()
    if (!text) return
    setToast(text)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast(undefined) }, 2400)
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    lifecycleAbortRef.current = controller
    let openedSessionId: string | undefined
    setLoading(true)
    setError(undefined)
    setSession(undefined)
    sessionRef.current = undefined
    iframeReadyRef.current = false

    void callArkme<DesktopMiniAppSessionSummary>(
      'miniapps.desktop.open',
      {
        extensionId,
        launchSource: kind === 'calendar' ? 'desktop_conversation_calendar' : 'desktop_conversation_statistics',
        conversationSourceRef: source.sourceRef,
        ...(readingDateRef.current ? { readingDate: readingDateRef.current } : {}),
      },
      controller.signal,
    ).then(opened => {
      if (controller.signal.aborted) {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: opened.sessionId }).catch(() => undefined)
        return
      }
      openedSessionId = opened.sessionId
      setSession(opened)
      setLoading(false)
    }).catch(err => {
      if (controller.signal.aborted) return
      setError(err instanceof Error && err.message.trim() ? err.message : tr('小程序加载失败，请重试'))
      setLoading(false)
    })

    return () => {
      controller.abort()
      if (lifecycleAbortRef.current === controller) {
        lifecycleAbortRef.current = null
      }
      const sid = openedSessionId ?? sessionRef.current?.sessionId
      sessionRef.current = undefined
      if (sid) {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
      }
    }
  }, [accountKey, extensionId, kind, source.sourceRef, retrySeq])

  const postToIframe = useCallback((payload: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, '*')
    } catch {
      // Ignore postMessage failures during teardown
    }
  }, [])

  const postReply = useCallback((sessionId: string, reply: Record<string, unknown>) => {
    postToIframe({
      __arkme_miniapp_bridge_res__: true,
      sessionId,
      reply,
    })
  }, [postToIframe])

  const syncThemeToIframe = useCallback((sessionId: string) => {
    const dark = detectHostDarkTheme()
    postToIframe({
      __arkme_miniapp_audit_cmd__: 'set_theme',
      sessionId,
      themeMode: dark ? 'dark' : 'light',
    })
  }, [postToIframe])

  useEffect(() => {
    if (!session || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      if (sessionRef.current) syncThemeToIframe(sessionRef.current.sessionId)
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-arkme-theme', 'class'] })
    return () => { observer.disconnect() }
  }, [session, syncThemeToIframe])

  // Push live reading_date updates into the Calendar sidebar iframe as the conversation scrolls.
  useEffect(() => {
    if (kind !== 'calendar') return
    const sid = session?.sessionId
    if (!sid || !iframeReadyRef.current) return
    if (readingDate === lastPushedReadingDateRef.current) return
    lastPushedReadingDateRef.current = readingDate
    if (!readingDate) return
    postReply(sid, {
      v: 1,
      type: 'event',
      source: 'host',
      target: 'web',
      event: 'context.reading_date',
      payload: { reading_date: readingDate },
    })
  }, [kind, readingDate, session?.sessionId, postReply])

  const handleConfirmGrants = useCallback(async () => {
    const current = sessionRef.current
    if (!current || granting) return
    setGranting(true)
    setError(undefined)
    try {
      const grants = current.permissions.map((p) => ({
        scope: p.scope,
        range: p.default_range || 'all',
      }))
      const updated = await callArkme<DesktopMiniAppSessionSummary>(
        'miniapps.desktop.grant',
        { sessionId: current.sessionId, grants },
        lifecycleAbortRef.current?.signal,
      )
      if (sessionRef.current?.sessionId === current.sessionId) {
        setSession(updated)
      }
    } catch (err) {
      setError(err instanceof Error && err.message.trim() ? err.message : tr('权限确认失败，请重试'))
    } finally {
      setGranting(false)
    }
  }, [granting])

  const handleLocateAction = useCallback(async (
    sessionId: string,
    payload: Record<string, unknown>,
    dismiss: boolean,
  ): Promise<{ status: string }> => {
    const signal = lifecycleAbortRef.current?.signal
    const isStillCurrent = () => !signal?.aborted && sessionRef.current?.sessionId === sessionId
    if (!isStillCurrent()) return { status: 'cancelled' }

    const mode = asTrimmedString(payload.mode)
    const activeTz = timezoneRef.current
    let resolved: ResolvedConversationLocateTarget

    if (mode === 'date' || (!mode && asTrimmedString(payload.date) !== '')) {
      const date = asTrimmedString(payload.date)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error(tr('无效的定位日期'))
      }
      const rawOffset = typeof payload.tz_offset_millis === 'number' && Number.isSafeInteger(payload.tz_offset_millis)
        ? payload.tz_offset_millis
        : recordingBatchOffset(Date.now(), activeTz)
      resolved = await callArkme<ResolvedConversationLocateTarget>(
        'miniapps.desktop.resolve-conversation-locate',
        {
          sessionId,
          mode: 'date',
          date,
          timezone: activeTz,
          timezoneOffsetMillis: rawOffset,
        },
        signal,
      )
    } else if (mode === 'analysis_source') {
      const scope = asTrimmedString(payload.scope)
      const resultId = asTrimmedString(payload.result_id)
      const messageSourceRef = asTrimmedString(payload.source_ref)
      const tz = asTrimmedString(payload.time_zone) || activeTz
      const sender = asTrimmedString(payload.sender) || 'all'
      const fromDate = typeof payload.from_date === 'string' && payload.from_date.trim() !== '' ? payload.from_date.trim() : null
      const toDate = typeof payload.to_date === 'string' && payload.to_date.trim() !== '' ? payload.to_date.trim() : null
      const hour = typeof payload.hour === 'number' && Number.isInteger(payload.hour) ? payload.hour : undefined
      const weekday = typeof payload.weekday === 'number' && Number.isInteger(payload.weekday) ? payload.weekday : null
      resolved = await callArkme<ResolvedConversationLocateTarget>(
        'miniapps.desktop.resolve-conversation-locate',
        {
          sessionId,
          mode: 'analysis_source',
          scope,
          resultId,
          messageSourceRef,
          timezone: tz,
          fromDate,
          toDate,
          sender,
          ...(hour === undefined ? {} : { hour }),
          weekday,
        },
        signal,
      )
    } else {
      return { status: 'unsupported' }
    }

    if (!isStillCurrent()) return { status: 'cancelled' }

    const currentSource = sourceRefLatest.current
    if (resolved.systemRef) {
      arkmeUi.showConversationTarget(
        currentSource,
        resolved.messageUid,
        resolved.sendAtMillis,
        undefined,
        undefined,
        false,
        false,
        undefined,
        resolved.systemRef,
      )
    } else {
      arkmeUi.showConversationTarget(
        currentSource,
        resolved.messageUid,
        resolved.sendAtMillis,
        resolved.recordOwnerUserId,
      )
    }
    if (dismiss) {
      onCloseRef.current()
    }
    return { status: 'executed' }
  }, [])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const current = sessionRef.current
      if (!current) return
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.sessionId !== current.sessionId) return

      if (data.__arkme_miniapp_ui__ === true) {
        const method = asTrimmedString(data.method)
        const params = (data.params && typeof data.params === 'object' ? data.params : {}) as Record<string, unknown>
        if (method === 'mp.ui.toast' && typeof params.message === 'string') {
          showToast(params.message)
        } else if (method === 'mp.ui.close') {
          onCloseRef.current()
        }
        return
      }

      if (data.__arkme_miniapp_bridge_req__ === true) {
        const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
        const reqId = asTrimmedString(envelope.id)
        const method = asTrimmedString(envelope.method) || asTrimmedString(envelope.type)
        const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params)
          ? envelope.params
          : {}) as Record<string, unknown>
        const sid = current.sessionId

        if (method === 'mp.host.getSupportedActions') {
          postReply(sid, {
            v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
            result: { ok: true, data: { actions: [...SUPPORTED_CONVERSATION_SIDEBAR_ACTIONS] }, error: null, meta: {} },
          })
          return
        }

        if (method === 'mp.host.dispatchAction') {
          const action = asTrimmedString(params.action)
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
            ? params.payload
            : {}) as Record<string, unknown>
          const dismiss = params.dismiss === true
          if (action === 'locate_message') {
            void handleLocateAction(sid, actionPayload, dismiss).then(res => {
              postReply(sid, {
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: { ok: true, data: res, error: null, meta: {} },
              })
            }).catch(err => {
              const rawCode = typeof (err as { code?: unknown })?.code === 'string'
                ? String((err as { code: string }).code).trim().toLowerCase()
                : ''
              const status = typeof (err as { status?: unknown })?.status === 'number'
                ? (err as { status: number }).status
                : undefined
              let errorCode = 'locate_failed'
              if ((err instanceof Error && err.name === 'AbortError') || rawCode.includes('abort') || rawCode.includes('cancel')) {
                errorCode = 'cancelled'
              } else if (status === 403 || rawCode.includes('session-required') || rawCode.includes('permission') || rawCode.includes('denied')) {
                errorCode = 'permission_denied'
              } else if (status === 400 || rawCode.includes('invalid')) {
                errorCode = 'invalid_request'
              } else if (status === 404 || rawCode.includes('not-found') || rawCode.includes('not_found') || rawCode.includes('empty')) {
                errorCode = 'not_found'
              } else if (status === 503 || status === 502 || rawCode.includes('unavailable')) {
                errorCode = 'upstream_unavailable'
              }
              postReply(sid, {
                v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
                result: {
                  ok: false,
                  data: null,
                  error: { code: errorCode, message: err instanceof Error ? err.message : tr('消息定位失败') },
                  meta: {},
                },
              })
            })
            return
          }
          postReply(sid, {
            v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
            result: { ok: true, data: { status: 'unsupported' }, error: null, meta: {} },
          })
          return
        }

        void callArkme<DesktopMiniAppBridgeCallResult>('miniapps.desktop.bridge', {
          sessionId: sid,
          envelope,
        }, lifecycleAbortRef.current?.signal).then(res => {
          if (sessionRef.current?.sessionId !== sid) return
          if (res.reply) {
            postReply(sid, res.reply)
            if (envelope.type === 'ready') {
              iframeReadyRef.current = true
              syncThemeToIframe(sid)
              if (kind === 'calendar' && readingDateRef.current) {
                lastPushedReadingDateRef.current = readingDateRef.current
                postReply(sid, {
                  v: 1,
                  type: 'event',
                  source: 'host',
                  target: 'web',
                  event: 'context.reading_date',
                  payload: { reading_date: readingDateRef.current },
                })
              }
            }
          }
        }).catch(err => {
          if (sessionRef.current?.sessionId !== sid || !reqId) return
          postReply(sid, {
            v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
            result: {
              ok: false,
              data: null,
              error: { code: 'upstream_unavailable', message: err instanceof Error ? err.message : tr('服务暂不可用') },
              meta: {},
            },
          })
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [handleLocateAction, kind, postReply, showToast, syncThemeToIframe])

  const needsConsent = Boolean(session && !session.grantsConfirmed && session.permissions.length > 0)

  const iconBtnStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 28,
    height: 28,
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.secondary,
    cursor: 'pointer',
  } as const

  const headerActions = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <button
        type="button"
        title={tr('刷新')}
        aria-label={tr('刷新')}
        onClick={() => { setRetrySeq(v => v + 1) }}
        style={iconBtnStyle}
      >
        <ArrowsClockwise size={15} aria-hidden />
      </button>
    </span>
  )

  return (
    <ArkmeDetailShell
      title={title}
      subtitle={source.displayName}
      label={kind === 'calendar' ? tr('对话日历侧边栏') : tr('对话统计侧边栏')}
      closeLabel={kind === 'calendar' ? tr('关闭对话日历') : tr('关闭对话统计')}
      widthPreferenceKey={widthKey}
      resizeLabel={kind === 'calendar' ? tr('调整对话日历宽度') : tr('调整对话统计宽度')}
      headerActions={headerActions}
      onClose={onClose}
      {...(returnFocusRef ? { returnFocusRef } : {})}
      style={{ width: 'clamp(380px, 44%, 560px)', zIndex: 32 }}
      bodyStyle={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}
    >
      <div
        data-arkme-conversation-miniapp-sidebar={kind}
        style={{ position: 'relative', flex: 1, minHeight: 0, width: '100%', display: 'flex', flexDirection: 'column' }}
      >
        {loading && (
          <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: arkmeTheme.secondary, fontSize: 13 }}>
            {kind === 'calendar' ? tr('正在加载对话日历…') : tr('正在加载对话统计…')}
          </div>
        )}
        {!loading && error && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center' }}>
            <div style={{ color: arkmeTheme.text, fontSize: 14, fontWeight: 600 }}>{title}{tr('暂未加载成功')}</div>
            <div style={{ color: arkmeTheme.secondary, fontSize: 12, maxWidth: 340 }}>{error}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                onClick={() => { setRetrySeq(v => v + 1) }}
                style={{ border: 'none', borderRadius: 8, background: arkmeTheme.accent, color: '#fff', padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
              >{tr('重试')}</button>
              {onFallbackNative && (
                <button
                  type="button"
                  onClick={onFallbackNative}
                  style={{ border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8, background: 'transparent', color: arkmeTheme.text, padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
                >{tr('切回原版面板')}</button>
              )}
            </div>
          </div>
        )}
        {!loading && !error && session && needsConsent && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
            <div style={{ color: arkmeTheme.text, fontSize: 15, fontWeight: 600 }}>{tr('首次使用需确认数据读取权限')}</div>
            <div style={{ color: arkmeTheme.secondary, fontSize: 12, maxWidth: 340, lineHeight: 1.6 }}>
              {session.permissions.map((p) => p.reason || p.scope).join('；')}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={granting}
                onClick={() => { void handleConfirmGrants() }}
                style={{ border: 'none', borderRadius: 8, background: arkmeTheme.accent, color: '#fff', padding: '7px 16px', fontSize: 13, cursor: granting ? 'default' : 'pointer', opacity: granting ? 0.6 : 1 }}
              >{granting ? tr('确认中…') : tr('允许并打开')}</button>
              <button
                type="button"
                onClick={onClose}
                style={{ border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8, background: 'transparent', color: arkmeTheme.text, padding: '7px 14px', fontSize: 13, cursor: 'pointer' }}
              >{tr('暂不授权')}</button>
            </div>
          </div>
        )}
        {!loading && !error && session && !needsConsent && (
          <iframe
            ref={iframeRef}
            title={title}
            src={session.previewUrl}
            sandbox="allow-scripts allow-forms allow-modals"
            style={{
              display: 'block',
              flex: 1,
              width: '100%',
              height: '100%',
              border: 'none',
              background: 'transparent',
            }}
          />
        )}
        {toast && (
          <div
            role="status"
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 16,
              transform: 'translateX(-50%)',
              background: 'rgba(17,24,39,0.9)',
              color: '#fff',
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 999,
              pointerEvents: 'none',
              zIndex: 10,
            }}
          >{toast}</div>
        )}
      </div>
    </ArkmeDetailShell>
  )
}
