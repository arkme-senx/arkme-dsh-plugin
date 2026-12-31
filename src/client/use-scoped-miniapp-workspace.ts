import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopMiniAppBridgeCallResult, DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { tr } from './locale.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { arkmeUi } from './ui-controller.js'

export type ResolvedWorkspaceTarget =
  | { kind: 'source'; source: ArkmeSourceItem }
  | { kind: 'bot'; bot: ArkmeBotSummary }
  | { kind: 'contact_world'; contactRef: string; displayName: string; avatarRef?: string }

export function detectHostDarkTheme(): boolean {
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

export function asPositiveInt(v: unknown): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim())
    if (Number.isSafeInteger(n) && n > 0) return n
  }
  return 0
}

export function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * Normalizes `bot_id` from untrusted MiniApp host action payloads without ever coercing
 * missing / zero / invalid values into `"0"`.
 */
export function normalizeWorkspaceBotId(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '' || /^0+$/.test(trimmed)) return ''
    return trimmed
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return String(raw)
  }
  return ''
}

export interface CommonWorkspaceHostActionContext {
  sessionId: string
  accountKey: string
  signal?: AbortSignal | undefined
  isStillCurrent: () => boolean
  showToast: (message: string) => void
  launchSource: string
  onAfterNavigate?: (() => void) | undefined
  rejectModalFallback?: boolean | undefined
}

/**
 * Handles host navigation/utility actions shared between embedded official system MiniApps
 * (Mail & Contacts). Returns `undefined` when `action` should be handled by the caller.
 */
export async function handleCommonWorkspaceHostAction(
  action: string,
  payload: Record<string, unknown>,
  ctx: CommonWorkspaceHostActionContext,
): Promise<Record<string, unknown> | undefined> {
  const { sessionId, accountKey, signal, isStillCurrent, showToast, launchSource, onAfterNavigate, rejectModalFallback } = ctx

  switch (action) {
    case 'open_chat': {
      const chatKind = asTrimmedString(payload.chat_kind) || asTrimmedString(payload.kind) || 'direct'
      const targetKind = chatKind === 'group' ? 'group' : chatKind === 'bot' ? 'bot' : 'direct'
      const botId = normalizeWorkspaceBotId(payload.bot_id)
      const resolved = await callArkme<ResolvedWorkspaceTarget>('miniapps.desktop.resolve-contacts-target', {
        sessionId,
        targetKind,
        chatSessionUid: asTrimmedString(payload.chat_session_uid),
        userId: asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id),
        ...(botId ? { botId } : {}),
        displayName: asTrimmedString(payload.display_name),
      }, signal)
      if (!isStillCurrent()) return { status: 'cancelled' }
      if (resolved.kind === 'bot') {
        arkmeContactsTab.clear()
        arkmeUi.openBotConversation(resolved.bot)
        onAfterNavigate?.()
        return { status: 'executed' }
      }
      if (resolved.kind === 'source') {
        arkmeContactsTab.clear()
        arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
        arkmeUi.selectSource(resolved.source)
        onAfterNavigate?.()
        return { status: 'executed' }
      }
      return { status: 'failed' }
    }
    case 'open_user_world': {
      const userId = asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id)
      if (!userId) return { status: 'failed' }
      const resolved = await callArkme<ResolvedWorkspaceTarget>('miniapps.desktop.resolve-contacts-target', {
        sessionId,
        targetKind: 'contact_world',
        userId,
        displayName: asTrimmedString(payload.display_name),
      }, signal)
      if (!isStillCurrent()) return { status: 'cancelled' }
      if (resolved.kind === 'contact_world') {
        arkmeUi.showContactWorld({
          contactRef: resolved.contactRef,
          userId,
          displayName: resolved.displayName,
          ...(resolved.avatarRef ? { avatarRef: resolved.avatarRef } : {}),
        })
        onAfterNavigate?.()
        return { status: 'executed' }
      }
      return { status: 'failed' }
    }
    case 'open_team_world': {
      const jotmoId = asTrimmedString(payload.team_jotmo_id) || asTrimmedString(payload.jotmo_id)
      const name = asTrimmedString(payload.team_name) || asTrimmedString(payload.name) || tr('团队')
      if (!isStillCurrent()) return { status: 'cancelled' }
      if (!jotmoId) {
        arkmeUi.showTeamHub({ tab: 'space' })
        onAfterNavigate?.()
        return { status: 'executed' }
      }
      arkmeUi.showTeamWorld({ jotmoId, name })
      onAfterNavigate?.()
      return { status: 'executed' }
    }
    case 'open_miniapp': {
      const extensionId = asTrimmedString(payload.extension_id)
      if (!extensionId) return { status: 'failed' }
      const launch = payload.launch_params && typeof payload.launch_params === 'object' && !Array.isArray(payload.launch_params)
        ? payload.launch_params as Record<string, unknown>
        : undefined
      const opened = await openMiniAppInWindowOrFallback({
        extensionId,
        launchSource,
        accountKey,
        ...(signal ? { signal } : {}),
        ...(launch ? { launchParams: launch } : {}),
      })
      if (rejectModalFallback && opened.mode === 'modal') {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: opened.session.sessionId }).catch(() => undefined)
        showToast(tr('当前环境暂不支持打开独立小程序窗口'))
        return { status: 'unsupported' }
      }
      if (!isStillCurrent()) return { status: 'cancelled' }
      return { status: 'executed' }
    }
    case 'copy_link':
    case 'share_text': {
      const text = asTrimmedString(payload.text) || asTrimmedString(payload.url)
      if (!text) return { status: 'failed' }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text)
          if (!isStillCurrent()) return { status: 'cancelled' }
          showToast(action === 'copy_link' ? tr('已复制链接') : tr('已复制到剪贴板'))
          return { status: 'executed' }
        } catch {
          return { status: 'failed' }
        }
      }
      return { status: 'failed' }
    }
    default:
      return undefined
  }
}

export interface UseScopedMiniAppWorkspaceOptions {
  systemSlug: 'mail' | 'contacts' | 'hardware-devices'
  accountKey: string
  supportedActions: readonly string[]
  loadFailedMessage: string
  launchParams?: unknown
  openSeq?: number
  handleCloseUiMethod?: (() => void) | undefined
  allowLegacyOpenMiniAppUiMethod?: boolean | undefined
  observeThemeChanges?: boolean | undefined
  onIframeReady?: ((sessionId: string) => void) | undefined
  onHardwareNativeFlow?: ((flow: { flow: string; caseId?: string; pendantId?: string; recorderId?: string }) => void) | undefined
  onHostAction: (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    ctx: { signal: AbortSignal | undefined; isStillCurrent: () => boolean },
  ) => Promise<Record<string, unknown>>
}

/**
 * Shared Desktop lifecycle + strict postMessage bridge hook for official embedded
 * system MiniApps (`system_slug="mail"` / `system_slug="contacts"`).
 *
 * Security invariant: verifies `event.source === iframeRef.current.contentWindow` so nested
 * `<iframe sandbox="" srcdoc="...">` subframes can never invoke `window.mp` or host actions.
 */
export function useScopedMiniAppWorkspace({
  systemSlug,
  accountKey,
  supportedActions,
  loadFailedMessage,
  launchParams,
  openSeq = 0,
  handleCloseUiMethod,
  allowLegacyOpenMiniAppUiMethod = false,
  observeThemeChanges = true,
  onIframeReady,
  onHardwareNativeFlow,
  onHostAction,
}: UseScopedMiniAppWorkspaceOptions) {
  const [session, setSession] = useState<DesktopMiniAppSessionSummary>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const [retrySeq, setRetrySeq] = useState(0)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const sessionRef = useRef<DesktopMiniAppSessionSummary>()
  sessionRef.current = session
  const accountKeyRef = useRef(accountKey)
  accountKeyRef.current = accountKey
  const lifecycleAbortRef = useRef<AbortController | null>(null)
  const toastTimerRef = useRef<number>()
  const iframeReadyRef = useRef(false)

  const onHostActionRef = useRef(onHostAction)
  onHostActionRef.current = onHostAction
  const onHardwareNativeFlowRef = useRef(onHardwareNativeFlow)
  onHardwareNativeFlowRef.current = onHardwareNativeFlow
  const handleCloseRef = useRef(handleCloseUiMethod)
  handleCloseRef.current = handleCloseUiMethod
  const onIframeReadyRef = useRef(onIframeReady)
  onIframeReadyRef.current = onIframeReady
  const supportedActionsRef = useRef(supportedActions)
  supportedActionsRef.current = supportedActions
  const loadFailedRef = useRef(loadFailedMessage)
  loadFailedRef.current = loadFailedMessage

  const showToast = useCallback((message: string) => {
    const text = message.trim()
    if (!text) return
    setToast(text)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast(undefined) }, 2400)
  }, [])

  const retry = useCallback(() => {
    setRetrySeq((seq) => seq + 1)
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
      'miniapps.desktop.open-system',
      {
        systemSlug,
        launchSource: 'desktop_embedded',
        ...(launchParams !== undefined ? { launchParams } : {}),
      },
      controller.signal,
    ).then((opened) => {
      if (controller.signal.aborted) {
        void callArkme('miniapps.desktop.destroy-session', { sessionId: opened.sessionId }).catch(() => undefined)
        return
      }
      openedSessionId = opened.sessionId
      setSession(opened)
      setLoading(false)
    }).catch((err) => {
      if (controller.signal.aborted) return
      setError(err instanceof Error && err.message.trim() ? err.message : loadFailedRef.current)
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
  }, [systemSlug, accountKey, openSeq, retrySeq, launchParams])

  const postToIframe = useCallback((payload: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, '*')
    } catch {
      // Ignore postMessage failure during teardown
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
    postToIframe({
      __arkme_miniapp_audit_cmd__: 'set_theme',
      sessionId,
      themeMode: detectHostDarkTheme() ? 'dark' : 'light',
    })
  }, [postToIframe])

  useEffect(() => {
    if (!observeThemeChanges || !session || typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(() => {
      if (sessionRef.current) syncThemeToIframe(sessionRef.current.sessionId)
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-arkme-theme', 'class'],
    })
    return () => { observer.disconnect() }
  }, [observeThemeChanges, session, syncThemeToIframe])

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
          handleCloseRef.current?.()
        }
        return
      }

      if (data.__arkme_miniapp_bridge_req__ === true) {
        const envelope = (data.envelope && typeof data.envelope === 'object' ? data.envelope : {}) as Record<string, unknown>
        const reqId = asTrimmedString(envelope.id)
        const envelopeType = asTrimmedString(envelope.type)
        const method = asTrimmedString(envelope.method)
        const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params)
          ? envelope.params
          : {}) as Record<string, unknown>
        const sid = current.sessionId
        const ownerAccountKey = accountKeyRef.current
        const isStillCurrent = () =>
          !lifecycleAbortRef.current?.signal.aborted &&
          sessionRef.current?.sessionId === sid &&
          accountKeyRef.current === ownerAccountKey

        if (envelopeType !== 'ready' && !method) {
          if (reqId) {
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method: '',
              result: { ok: false, data: null, error: { code: 'invalid_request', message: tr('缺少桥接方法名') }, meta: {} },
            })
          }
          return
        }

        if (method === 'mp.host.getSupportedActions') {
          postReply(sid, {
            v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
            result: { ok: true, data: { actions: [...supportedActionsRef.current] }, error: null, meta: {} },
          })
          return
        }

        if (method === 'mp.host.dispatchAction') {
          const action = asTrimmedString(params.action)
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
            ? params.payload
            : {}) as Record<string, unknown>
          void onHostActionRef.current(sid, action, actionPayload, {
            signal: lifecycleAbortRef.current?.signal,
            isStillCurrent,
          }).then((res) => {
            if (sessionRef.current?.sessionId !== sid) return
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: res, error: null, meta: {} },
            })
          }).catch((err) => {
            if (sessionRef.current?.sessionId !== sid) return
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: {
                ok: false,
                data: null,
                error: { code: 'handler_error', message: err instanceof Error ? err.message : tr('宿主动作执行失败') },
                meta: {},
              },
            })
          })
          return
        }

        if (allowLegacyOpenMiniAppUiMethod && method === 'mp.ui.openMiniApp') {
          void onHostActionRef.current(sid, 'open_miniapp', params, {
            signal: lifecycleAbortRef.current?.signal,
            isStillCurrent,
          }).then((res) => {
            if (sessionRef.current?.sessionId !== sid) return
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: { opened: res.status === 'executed' }, error: null, meta: {} },
            })
          }).catch((err) => {
            if (sessionRef.current?.sessionId !== sid) return
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: {
                ok: false,
                data: null,
                error: { code: 'handler_error', message: err instanceof Error ? err.message : tr('打开小程序失败') },
                meta: {},
              },
            })
          })
          return
        }

        void callArkme<DesktopMiniAppBridgeCallResult>('miniapps.desktop.bridge', {
          sessionId: sid,
          envelope,
        }, lifecycleAbortRef.current?.signal).then((res) => {
          if (sessionRef.current?.sessionId !== sid) return
          if (res.reply) {
            postReply(sid, res.reply)
            if (envelopeType === 'ready') {
              iframeReadyRef.current = true
              syncThemeToIframe(sid)
              onIframeReadyRef.current?.(sid)
            }
          }
          if (res.hardwareNativeFlow) {
            onHardwareNativeFlowRef.current?.(res.hardwareNativeFlow)
          }
        }).catch((err) => {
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
  }, [allowLegacyOpenMiniAppUiMethod, postReply, showToast, syncThemeToIframe])

  return {
    session,
    loading,
    error,
    toast,
    retry,
    showToast,
    iframeRef,
    sessionRef,
    accountKeyRef,
    lifecycleAbortRef,
    iframeReadyRef,
    postReply,
    syncThemeToIframe,
  }
}
