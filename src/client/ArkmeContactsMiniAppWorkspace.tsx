// PARITY_SPEC: docs/feature-parity/contacts-miniapp.md (跨端对齐必读：桌面端嵌入式联系人系统小程序宿主、保活与宿主动作桥接)
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopMiniAppBridgeCallResult, DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { arkmeContactsMiniAppPref } from './contacts-miniapp-pref.js'
import { tr, useArkmeLocale } from './locale.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import { outgoingCallUi } from './outgoing-call-ui-controller.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { openTeamOutbound } from './team-outbound.js'
import { arkmeUi } from './ui-controller.js'

// Only advertise actions that this Desktop host truly executes (zero unsupported promises).
export const SUPPORTED_CONTACTS_HOST_ACTIONS = [
  'open_chat',
  'start_call',
  'open_user_world',
  'open_team_world',
  'open_team_outbound',
  'open_team_hardware',
  'open_miniapp',
  'copy_link',
  'share_text',
] as const

type ResolvedContactsTarget =
  | { kind: 'source'; source: ArkmeSourceItem }
  | { kind: 'bot'; bot: ArkmeBotSummary }
  | { kind: 'contact_world'; contactRef: string; displayName: string; avatarRef?: string }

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

function asPositiveInt(v: unknown): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim())
    if (Number.isSafeInteger(n) && n > 0) return n
  }
  return 0
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

export interface ArkmeContactsMiniAppWorkspaceProps {
  accountKey: string
  active: boolean
}

/**
 * Embedded `presentation: 'embedded'` MiniApp host for the official Contacts System MiniApp (`system_slug="contacts"`).
 * - Mounts fluidly inside the main workspace with zero modal chrome or phone bezel.
 * - Keeps the iframe alive when switching to Conversations (`visibility: hidden`, emits `lifecycle.pause` / `lifecycle.resume`).
 * - Keyed by `accountKey` at the shell level so switching accounts tears down the session immediately.
 */
export function ArkmeContactsMiniAppWorkspace({ accountKey, active }: ArkmeContactsMiniAppWorkspaceProps) {
  useArkmeLocale()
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
  const activeRef = useRef(active)
  activeRef.current = active
  const lifecycleAbortRef = useRef<AbortController | null>(null)
  const toastTimerRef = useRef<number>()
  const wasActiveRef = useRef(active)
  const iframeReadyRef = useRef(false)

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

  // Open official contacts system MiniApp on mount / accountKey / manual retry.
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
      { systemSlug: 'contacts', launchSource: 'desktop_embedded' },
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
      setError(err instanceof Error && err.message.trim() ? err.message : tr('联系人小程序加载失败，请重试'))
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
  }, [accountKey, retrySeq])

  const postToIframe = useCallback((payload: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, '*')
    } catch {
      // Ignore postMessage failure if iframe is tearing down
    }
  }, [])

  const postReply = useCallback((sessionId: string, reply: Record<string, unknown>) => {
    postToIframe({
      __arkme_miniapp_bridge_res__: true,
      sessionId,
      reply,
    })
  }, [postToIframe])

  // Sync light/dark theme to embedded iframe.
  const syncThemeToIframe = useCallback((sessionId: string) => {
    const dark = detectHostDarkTheme()
    postToIframe({
      __arkme_miniapp_audit_cmd__: 'set_theme',
      sessionId,
      themeMode: dark ? 'dark' : 'light',
    })
  }, [postToIframe])

  useEffect(() => {
    if (!session) return
    const observer = new MutationObserver(() => {
      if (sessionRef.current) syncThemeToIframe(sessionRef.current.sessionId)
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-arkme-theme', 'class'] })
    return () => { observer.disconnect() }
  }, [session, syncThemeToIframe])

  // Emit lifecycle.pause / lifecycle.resume when switching between Contacts and Conversations while kept alive.
  useEffect(() => {
    const prev = wasActiveRef.current
    wasActiveRef.current = active
    const sid = session?.sessionId
    if (!sid || !iframeReadyRef.current || prev === active) return
    postReply(sid, {
      v: 1,
      type: 'event',
      source: 'host',
      target: 'web',
      event: active ? 'lifecycle.resume' : 'lifecycle.pause',
      payload: {},
    })
    if (active) syncThemeToIframe(sid)
  }, [active, session?.sessionId, postReply, syncThemeToIframe])

  const handleHostAction = useCallback(async (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: string; invalidated_scopes?: string[] }> => {
    const signal = lifecycleAbortRef.current?.signal
    const isStillCurrent = () =>
      !signal?.aborted &&
      sessionRef.current?.sessionId === sessionId &&
      accountKeyRef.current === accountKey

    if (!isStillCurrent()) return { status: 'cancelled' }

    switch (action) {
      case 'open_chat': {
        const chatKind = asTrimmedString(payload.chat_kind) || asTrimmedString(payload.kind) || 'direct'
        const targetKind = chatKind === 'group' ? 'group' : chatKind === 'bot' ? 'bot' : 'direct'
        const resolved = await callArkme<ResolvedContactsTarget>('miniapps.desktop.resolve-contacts-target', {
          sessionId,
          targetKind,
          chatSessionUid: asTrimmedString(payload.chat_session_uid),
          userId: asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id),
          botId: asTrimmedString(payload.bot_id) || (asPositiveInt(payload.bot_id) !== undefined ? String(asPositiveInt(payload.bot_id)) : undefined),
          displayName: asTrimmedString(payload.display_name),
        }, signal)
        if (!isStillCurrent()) return { status: 'cancelled' }
        if (resolved.kind === 'bot') {
          arkmeContactsTab.clear()
          arkmeUi.openBotConversation(resolved.bot)
          return { status: 'executed' }
        }
        if (resolved.kind === 'source') {
          arkmeContactsTab.clear()
          arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
          arkmeUi.selectSource(resolved.source)
          return { status: 'executed' }
        }
        return { status: 'failed' }
      }
      case 'start_call': {
        const mediaType = asTrimmedString(payload.media_type) === 'video' ? 'video' : 'audio'
        const resolved = await callArkme<ResolvedContactsTarget>('miniapps.desktop.resolve-contacts-target', {
          sessionId,
          targetKind: 'direct',
          chatSessionUid: asTrimmedString(payload.chat_session_uid),
          userId: asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id),
          displayName: asTrimmedString(payload.display_name),
        }, signal)
        if (!isStillCurrent()) return { status: 'cancelled' }
        if (resolved.kind === 'source') {
          if (resolved.source.kind !== 'private_chat') return { status: 'failed' }
          arkmeContactsTab.clear()
          arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
          arkmeUi.selectSource(resolved.source)
          outgoingCallUi.request({
            sourceRef: resolved.source.sourceRef,
            displayName: resolved.source.displayName,
            mediaType,
          })
          return { status: 'executed' }
        }
        return { status: 'failed' }
      }
      case 'open_user_world': {
        const userId = asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id)
        if (!userId) return { status: 'failed' }
        const resolved = await callArkme<ResolvedContactsTarget>('miniapps.desktop.resolve-contacts-target', {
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
          return { status: 'executed' }
        }
        arkmeUi.showTeamWorld({ jotmoId, name })
        return { status: 'executed' }
      }
      case 'open_team_outbound':
      case 'open_team_hardware': {
        const userId = asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id)
        if (action === 'open_team_outbound' && userId > 0) {
          const resolved = await callArkme<ResolvedContactsTarget>('miniapps.desktop.resolve-contacts-target', {
            sessionId,
            targetKind: 'contact_world',
            userId,
            displayName: asTrimmedString(payload.display_name),
          }, signal)
          if (!isStillCurrent()) return { status: 'cancelled' }
          if (resolved.kind === 'contact_world') {
            openTeamOutbound({
              accountKey,
              person: {
                recipient: { kind: 'directory-contact', contactRef: resolved.contactRef },
                displayName: resolved.displayName,
                ...(resolved.avatarRef ? { avatarRef: resolved.avatarRef } : {}),
              },
            })
            return { status: 'executed' }
          }
        }
        if (!isStillCurrent()) return { status: 'cancelled' }
        const jotmoId = asTrimmedString(payload.team_jotmo_id) || asTrimmedString(payload.jotmo_id)
        arkmeUi.showTeamHub({ tab: 'space', ...(jotmoId ? { teamJotmoId: jotmoId } : {}) })
        return { status: 'executed' }
      }
      case 'open_miniapp': {
        const extensionId = asTrimmedString(payload.extension_id)
        if (!extensionId) return { status: 'failed' }
        const launchParams = payload.launch_params && typeof payload.launch_params === 'object' && !Array.isArray(payload.launch_params)
          ? payload.launch_params as Record<string, unknown>
          : undefined
        await openMiniAppInWindowOrFallback({
          extensionId,
          launchSource: 'contacts_miniapp',
          ...(launchParams ? { launchParams } : {}),
        })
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
        return { status: 'unsupported' }
    }
  }, [accountKey, showToast])

  // Listen to bridge postMessages from embedded contacts iframe.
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
            result: { ok: true, data: { actions: [...SUPPORTED_CONTACTS_HOST_ACTIONS] }, error: null, meta: {} },
          })
          return
        }

        if (method === 'mp.host.dispatchAction') {
          const action = asTrimmedString(params.action)
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
            ? params.payload
            : {}) as Record<string, unknown>
          void handleHostAction(sid, action, actionPayload).then(res => {
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: res, error: null, meta: {} },
            })
          }).catch(err => {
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

        if (method === 'mp.ui.openMiniApp') {
          void handleHostAction(sid, 'open_miniapp', params).then(res => {
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: { opened: res.status === 'executed' }, error: null, meta: {} },
            })
          }).catch(err => {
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
        }, lifecycleAbortRef.current?.signal).then(res => {
          if (sessionRef.current?.sessionId !== sid) return
          if (res.reply) {
            postReply(sid, res.reply)
            if (envelope.type === 'ready') {
              iframeReadyRef.current = true
              syncThemeToIframe(sid)
              if (!activeRef.current) {
                postReply(sid, {
                  v: 1, type: 'event', source: 'host', target: 'web', event: 'lifecycle.pause', payload: {},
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
  }, [handleHostAction, postReply, showToast, syncThemeToIframe])

  return <div
    data-arkme-owned="contacts-miniapp-embedded"
    data-arkme-contacts-miniapp-active={active ? 'true' : 'false'}
    style={{
      position: 'relative',
      display: 'flex',
      flexDirection: 'column',
      width: '100%',
      height: '100%',
      minWidth: 0,
      minHeight: 0,
      background: 'var(--arkme-surface, #ffffff)',
    }}
  >
    <div style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      height: 36,
      padding: '0 14px',
      borderBottom: '1px solid var(--arkme-border, #e5e7eb)',
      fontSize: 12,
      color: 'var(--arkme-secondary-text, #6b7280)',
      flexShrink: 0,
      gap: 10,
    }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <strong style={{ color: 'var(--arkme-primary-text, #181a1f)', fontWeight: 600 }}>{tr('联系人小程序')}</strong>
        <span style={{
          padding: '1px 6px',
          borderRadius: 999,
          background: 'rgba(91,111,230,0.12)',
          color: '#5b6fe6',
          fontSize: 11,
          fontWeight: 500,
        }}>{tr('云端热更体验版')}</span>
        {session?.version ? <span>v{session.version}</span> : null}
      </span>
      <button
        type="button"
        onClick={() => { arkmeContactsMiniAppPref.setEnabled(accountKey, false) }}
        style={{
          border: '1px solid var(--arkme-border, #e5e7eb)',
          borderRadius: 999,
          background: 'transparent',
          color: 'var(--arkme-primary-text, #181a1f)',
          padding: '3px 10px',
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        {tr('切回原版联系人')}
      </button>
    </div>

    <div style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0 }}>
      {loading && (
        <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 13 }}>
          {tr('正在加载联系人小程序…')}
        </div>
      )}
      {!loading && error && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, padding: 24, textAlign: 'center' }}>
          <div style={{ color: 'var(--arkme-primary-text, #181a1f)', fontSize: 14, fontWeight: 600 }}>{tr('联系人小程序暂未加载成功')}</div>
          <div style={{ color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 12, maxWidth: 420 }}>{error}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => { setRetrySeq(v => v + 1) }}
              style={{ border: 'none', borderRadius: 8, background: '#5b6fe6', color: '#fff', padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
            >{tr('重试')}</button>
            <button
              type="button"
              onClick={() => { arkmeContactsMiniAppPref.setEnabled(accountKey, false) }}
              style={{ border: '1px solid var(--arkme-border, #e5e7eb)', borderRadius: 8, background: 'transparent', color: 'var(--arkme-primary-text, #181a1f)', padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
            >{tr('切回原版联系人')}</button>
          </div>
        </div>
      )}
      {!loading && !error && session && (
        <iframe
          ref={iframeRef}
          title={tr('联系人小程序')}
          src={session.previewUrl}
          sandbox="allow-scripts allow-forms allow-modals"
          style={{
            display: 'block',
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
            bottom: 18,
            transform: 'translateX(-50%)',
            background: 'rgba(17,24,39,0.9)',
            color: '#fff',
            fontSize: 12,
            padding: '7px 14px',
            borderRadius: 999,
            pointerEvents: 'none',
            zIndex: 10,
          }}
        >{toast}</div>
      )}
    </div>
  </div>
}
