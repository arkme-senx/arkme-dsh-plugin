// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopMiniAppBridgeCallResult, DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { ArkmeBeansDialog } from './ArkmeBeansDialog.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { tr, useArkmeLocale } from './locale.js'
import type { ArkmeMailLaunchParams } from './mail-miniapp-controller.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { arkmeUi } from './ui-controller.js'

// Only advertise actions that this Desktop host truly executes.
export const SUPPORTED_MAIL_HOST_ACTIONS = [
  'open_chat',
  'open_user_world',
  'open_team_world',
  'open_miniapp',
  'copy_link',
  'share_text',
  'pick_and_upload_attachment',
  'preview_attachment',
  'open_beans_topup',
] as const

type ResolvedTarget =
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

export interface ArkmeMailMiniAppWorkspaceProps {
  accountKey: string
  launchParams: ArkmeMailLaunchParams
  openSeq: number
  onClose: () => void
}

/**
 * Responsive Desktop host for the official Arkme Mail System MiniApp (`system_slug="mail"`).
 * Security invariant: verifies `event.source === iframeRef.current.contentWindow` so nested
 * `<iframe sandbox="" srcdoc="...">` HTML email bodies can never invoke `window.mp` or host actions.
 */
export function ArkmeMailMiniAppWorkspace({
  accountKey,
  launchParams,
  openSeq,
  onClose,
}: ArkmeMailMiniAppWorkspaceProps) {
  useArkmeLocale()
  const [session, setSession] = useState<DesktopMiniAppSessionSummary>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const [retrySeq, setRetrySeq] = useState(0)
  const [beansTopupOpen, setBeansTopupOpen] = useState(false)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const sessionRef = useRef<DesktopMiniAppSessionSummary>()
  sessionRef.current = session
  const accountKeyRef = useRef(accountKey)
  accountKeyRef.current = accountKey
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const lifecycleAbortRef = useRef<AbortController | null>(null)
  const toastTimerRef = useRef<number>()
  const beansResolveRef = useRef<((res: { status: string }) => void) | null>(null)
  const pickerTokenSeqRef = useRef(0)
  const uploadReqSeqRef = useRef(0)
  const activePickerRef = useRef<{
    token: number
    maxCount: number
    sessionId: string
    abort: AbortController
    resolve: (res: Record<string, unknown>) => void
    cleanup: () => void
  } | null>(null)

  const settleActivePicker = useCallback((token: number | null, res: Record<string, unknown>) => {
    const cur = activePickerRef.current
    if (!cur) return
    if (token !== null && cur.token !== token) return
    activePickerRef.current = null
    cur.cleanup()
    cur.abort.abort()
    cur.resolve(res)
  }, [])

  const showToast = useCallback((message: string) => {
    const text = message.trim()
    if (!text) return
    setToast(text)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => { setToast(undefined) }, 2400)
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    beansResolveRef.current?.({ status: 'closed' })
    beansResolveRef.current = null
    settleActivePicker(null, { status: 'cancelled', items: [] })
  }, [settleActivePicker])

  // Open official mail system MiniApp with sanitized launch params.
  useEffect(() => {
    const controller = new AbortController()
    lifecycleAbortRef.current = controller
    let openedSessionId: string | undefined
    setLoading(true)
    setError(undefined)
    setSession(undefined)
    sessionRef.current = undefined

    void callArkme<DesktopMiniAppSessionSummary>(
      'miniapps.desktop.open-system',
      {
        systemSlug: 'mail',
        launchSource: 'desktop_embedded',
        launchParams,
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
      setError(err instanceof Error && err.message.trim() ? err.message : tr('即我邮箱小程序加载失败，请重试'))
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
  }, [accountKey, openSeq, retrySeq, launchParams])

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

  const handleHostAction = useCallback(async (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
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
        const rawBotId = asTrimmedString(payload.bot_id) || (asPositiveInt(payload.bot_id) > 0 ? String(asPositiveInt(payload.bot_id)) : '')
        const resolved = await callArkme<ResolvedTarget>('miniapps.desktop.resolve-contacts-target', {
          sessionId,
          targetKind,
          chatSessionUid: asTrimmedString(payload.chat_session_uid),
          userId: asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id),
          ...(rawBotId ? { botId: rawBotId } : {}),
          displayName: asTrimmedString(payload.display_name),
        }, signal)
        if (!isStillCurrent()) return { status: 'cancelled' }
        if (resolved.kind === 'bot') {
          arkmeContactsTab.clear()
          arkmeUi.openBotConversation(resolved.bot)
          onCloseRef.current()
          return { status: 'executed' }
        }
        if (resolved.kind === 'source') {
          arkmeContactsTab.clear()
          arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
          arkmeUi.selectSource(resolved.source)
          onCloseRef.current()
          return { status: 'executed' }
        }
        return { status: 'failed' }
      }
      case 'open_user_world': {
        const userId = asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id)
        if (!userId) return { status: 'failed' }
        const resolved = await callArkme<ResolvedTarget>('miniapps.desktop.resolve-contacts-target', {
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
          onCloseRef.current()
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
          onCloseRef.current()
          return { status: 'executed' }
        }
        arkmeUi.showTeamWorld({ jotmoId, name })
        onCloseRef.current()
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
          launchSource: 'mail_miniapp',
          accountKey,
          ...(signal ? { signal } : {}),
          ...(launch ? { launchParams: launch } : {}),
        })
        if (opened.mode === 'modal') {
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
      case 'pick_and_upload_attachment': {
        const accept = asTrimmedString(payload.accept) === 'image' ? 'image/*' : '*/*'
        const maxCount = Math.min(20, Math.max(1, asPositiveInt(payload.max_count) || 5))
        return await new Promise<Record<string, unknown>>(resolve => {
          const input = fileInputRef.current
          if (!input) {
            resolve({ status: 'unsupported', items: [] })
            return
          }
          settleActivePicker(null, { status: 'cancelled', items: [] })
          const token = ++pickerTokenSeqRef.current
          const abort = new AbortController()
          const onCancel = () => { settleActivePicker(token, { status: 'cancelled', items: [] }) }
          input.addEventListener('cancel', onCancel, { once: true })
          activePickerRef.current = {
            token,
            maxCount,
            sessionId,
            abort,
            resolve,
            cleanup: () => {
              input.removeEventListener('cancel', onCancel)
            },
          }
          input.accept = accept
          input.multiple = maxCount > 1
          input.value = ''
          input.click()
        })
      }
      case 'preview_attachment': {
        const mailUid = asTrimmedString(payload.mail_uid)
        const fileUid = asTrimmedString(payload.file_uid)
        const name = asTrimmedString(payload.name)
        const mime = asTrimmedString(payload.mime)
        if (!mailUid || !fileUid) return { status: 'failed' }
        const res = await callArkme<DesktopMiniAppBridgeCallResult>('miniapps.desktop.bridge', {
          sessionId,
          envelope: {
            v: 1,
            type: 'request',
            id: `mail_preview_${Date.now()}_${++uploadReqSeqRef.current}`,
            method: 'mp.data.mail.query',
            params: { action: 'attachment/preview-url', payload: { mail_uid: mailUid, file_uid: fileUid, name, mime } },
          },
        }, signal)
        if (!isStillCurrent()) return { status: 'cancelled' }
        const replyData = (res.reply?.result as { ok?: boolean; data?: Record<string, unknown> } | undefined)
        const signedUrl = asTrimmedString(replyData?.data?.url)
        if (replyData?.ok && signedUrl && /^https:\/\//i.test(signedUrl)) {
          // Omit 'noopener' in features so genuine popup blockers (null) remain distinguishable,
          // then immediately sever opener before the remote document executes.
          const openedWin = window.open(signedUrl, '_blank')
          if (!openedWin) {
            showToast(tr('浏览器拦截了预览窗口，请允许弹窗或复制链接'))
            return { status: 'failed' }
          }
          try { openedWin.opener = null } catch { /* cross-origin safe */ }
          return { status: 'executed' }
        }
        showToast(tr('附件暂无法预览，请稍后重试'))
        return { status: 'failed' }
      }
      case 'open_beans_topup': {
        return await new Promise<Record<string, unknown>>(resolve => {
          beansResolveRef.current?.({ status: 'closed' })
          beansResolveRef.current = resolve
          setBeansTopupOpen(true)
        })
      }
      default:
        return { status: 'unsupported' }
    }
  }, [accountKey, settleActivePicker, showToast])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const current = sessionRef.current
      if (!current) return
      // Strict direct-child iframe check: nested `<iframe sandbox="" srcdoc="...">` can NEVER pass this guard.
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
        const envelopeType = asTrimmedString(envelope.type)
        const method = asTrimmedString(envelope.method)
        const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params)
          ? envelope.params
          : {}) as Record<string, unknown>
        const sid = current.sessionId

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
            result: { ok: true, data: { actions: [...SUPPORTED_MAIL_HOST_ACTIONS] }, error: null, meta: {} },
          })
          return
        }

        if (method === 'mp.host.dispatchAction') {
          const action = asTrimmedString(params.action)
          const actionPayload = (params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
            ? params.payload
            : {}) as Record<string, unknown>
          void handleHostAction(sid, action, actionPayload).then(res => {
            if (sessionRef.current?.sessionId !== sid) return
            postReply(sid, {
              v: 1, type: 'response', id: reqId, source: 'host', target: 'web', method,
              result: { ok: true, data: res, error: null, meta: {} },
            })
          }).catch(err => {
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

        void callArkme<DesktopMiniAppBridgeCallResult>('miniapps.desktop.bridge', {
          sessionId: sid,
          envelope,
        }, lifecycleAbortRef.current?.signal).then(res => {
          if (sessionRef.current?.sessionId !== sid) return
          if (res.reply) {
            postReply(sid, res.reply)
            if (envelope.type === 'ready') {
              syncThemeToIframe(sid)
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

  const onFilesPicked = useCallback(async (files: FileList | null) => {
    const active = activePickerRef.current
    if (!active) return
    const { token, maxCount, sessionId: ownerSid, abort } = active
    active.cleanup()
    const isPickerCurrent = () =>
      activePickerRef.current?.token === token &&
      !abort.signal.aborted &&
      !lifecycleAbortRef.current?.signal.aborted &&
      sessionRef.current?.sessionId === ownerSid &&
      accountKeyRef.current === accountKey

    if (!files || files.length === 0) {
      settleActivePicker(token, { status: 'cancelled', items: [] })
      return
    }
    // Bridge RPC `miniapps.desktop.bridge` enforces a 300 KiB JSON request limit (host-api.ts).
    // Bound inline base64 uploads strictly beneath that ceiling until dedicated binary upload lands.
    const MAX_BRIDGE_ATTACHMENT_BYTES = 180 * 1024
    const allFiles = Array.from(files)
    const overflowCount = Math.max(0, allFiles.length - maxCount)
    const selected = allFiles.slice(0, maxCount)
    const items: Array<{ file_uid: string; name: string; mime: string; size_bytes: number }> = []
    let skippedTooLarge = false
    let failedCount = 0
    for (const file of selected) {
      if (!isPickerCurrent()) {
        settleActivePicker(token, { status: 'cancelled', items: [] })
        return
      }
      if (file.size > MAX_BRIDGE_ATTACHMENT_BYTES) {
        skippedTooLarge = true
        continue
      }
      try {
        const buffer = await file.arrayBuffer()
        if (!isPickerCurrent()) {
          settleActivePicker(token, { status: 'cancelled', items: [] })
          return
        }
        const bytes = new Uint8Array(buffer)
        const chunks: string[] = []
        const chunkSize = 0x8000
        for (let i = 0; i < bytes.byteLength; i += chunkSize) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength))))
        }
        const base64 = btoa(chunks.join(''))
        const mimeType = file.type || 'application/octet-stream'
        const uploadRes = await callArkme<DesktopMiniAppBridgeCallResult>('miniapps.desktop.bridge', {
          sessionId: ownerSid,
          envelope: {
            v: 1,
            type: 'request',
            id: `mail_upload_${Date.now()}_${++uploadReqSeqRef.current}`,
            method: 'mp.data.mail.mutate',
            params: {
              action: 'attachment/upload',
              payload: {
                file_name: file.name,
                mime_type: mimeType,
                size_bytes: file.size,
                content_base64: base64,
              },
            },
          },
        }, abort.signal).catch(() => undefined)
        if (!isPickerCurrent()) {
          settleActivePicker(token, { status: 'cancelled', items: [] })
          return
        }
        const reply = uploadRes?.reply?.result as { ok?: boolean; data?: Record<string, unknown> } | undefined
        const fileUid = asTrimmedString(reply?.data?.file_uid ?? reply?.data?.fileUid)
        if (reply?.ok && fileUid) {
          items.push({
            file_uid: fileUid,
            name: file.name,
            mime: mimeType,
            size_bytes: file.size,
          })
        } else {
          failedCount += 1
        }
      } catch {
        failedCount += 1
      }
    }
    if (!isPickerCurrent()) {
      settleActivePicker(token, { status: 'cancelled', items: [] })
      return
    }
    if (skippedTooLarge) {
      showToast(tr('当前桥接通道单文件上限为 180 KB，已跳过超大附件'))
    } else if (overflowCount > 0) {
      showToast(`${tr('单次最多上传')} ${maxCount} ${tr('个附件，已忽略多余')} ${overflowCount} ${tr('个')}`)
    } else if (failedCount > 0 && items.length === 0) {
      showToast(tr('附件上传暂不可用，请稍后重试'))
    } else if (failedCount > 0) {
      showToast(tr('部分附件上传失败，请重试'))
    }
    settleActivePicker(token, {
      status: items.length > 0 ? 'completed' : 'failed',
      items,
      ...(overflowCount > 0 ? { truncated: true, overflow_count: overflowCount } : {}),
    })
  }, [accountKey, settleActivePicker, showToast])

  return <div
    data-arkme-owned="mail-miniapp-workspace"
    style={{
      position: 'fixed',
      inset: 0,
      zIndex: 920,
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--arkme-surface, #ffffff)',
    }}
  >
    <div style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      height: 40,
      padding: '0 14px',
      borderBottom: '1px solid var(--arkme-border, #e5e7eb)',
      fontSize: 13,
      fontWeight: 600,
    }}>
      <span>{tr('即我邮箱')}</span>
      <button
        type="button"
        onClick={onClose}
        style={{
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          fontSize: 13,
          color: 'var(--arkme-secondary, #6b7280)',
        }}
      >
        {tr('关闭')}
      </button>
    </div>
    <input
      ref={fileInputRef}
      type="file"
      style={{ display: 'none' }}
      onChange={e => { void onFilesPicked(e.target.files) }}
    />
    {loading && <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: 'var(--arkme-secondary, #6b7280)' }}>
      {tr('正在加载即我邮箱…')}
    </div>}
    {!loading && error && <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>
      <span>{error}</span>
      <button type="button" onClick={() => setRetrySeq(s => s + 1)}>{tr('重试')}</button>
    </div>}
    {!loading && !error && session && <iframe
      ref={iframeRef}
      title={tr('即我邮箱')}
      src={session.previewUrl}
      sandbox="allow-scripts allow-forms allow-modals"
      style={{ flex: 1, width: '100%', height: '100%', border: 'none' }}
    />}
    {toast && <div style={{
      position: 'fixed',
      bottom: 24,
      left: '50%',
      transform: 'translateX(-50%)',
      background: 'rgba(17,24,39,0.9)',
      color: '#fff',
      padding: '8px 14px',
      borderRadius: 8,
      fontSize: 12,
      zIndex: 950,
    }}>{toast}</div>}
    {beansTopupOpen && <ArkmeBeansDialog
      accountScope={accountKey}
      initialMode="topup"
      onClose={() => {
        setBeansTopupOpen(false)
        beansResolveRef.current?.({ status: 'closed' })
        beansResolveRef.current = null
      }}
    />}
  </div>
}
