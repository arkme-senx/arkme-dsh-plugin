// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopMiniAppBridgeCallResult } from '../miniapps/desktop-runtime.js'
import { callArkme } from './api.js'
import { ArkmeBeansDialog } from './ArkmeBeansDialog.js'
import { tr, useArkmeLocale } from './locale.js'
import type { ArkmeMailLaunchParams } from './mail-miniapp-controller.js'
import {
  asPositiveInt,
  asTrimmedString,
  handleCommonWorkspaceHostAction,
  useScopedMiniAppWorkspace,
} from './use-scoped-miniapp-workspace.js'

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
  const [beansTopupOpen, setBeansTopupOpen] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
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

  useEffect(() => () => {
    beansResolveRef.current?.({ status: 'closed' })
    beansResolveRef.current = null
    settleActivePicker(null, { status: 'cancelled', items: [] })
  }, [settleActivePicker])

  const workspaceRef = useRef<ReturnType<typeof useScopedMiniAppWorkspace> | null>(null)

  const handleHostAction = useCallback(async (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    ctx: { signal: AbortSignal | undefined; isStillCurrent: () => boolean },
  ): Promise<Record<string, unknown>> => {
    if (!ctx.isStillCurrent()) return { status: 'cancelled' }
    const showToast = (msg: string) => workspaceRef.current?.showToast(msg)
    const common = await handleCommonWorkspaceHostAction(action, payload, {
      sessionId,
      accountKey,
      signal: ctx.signal,
      isStillCurrent: ctx.isStillCurrent,
      showToast,
      launchSource: 'mail_miniapp',
      onAfterNavigate: () => onCloseRef.current(),
      rejectModalFallback: true,
    })
    if (common !== undefined) return common

    switch (action) {
      case 'pick_and_upload_attachment': {
        const accept = asTrimmedString(payload.accept) === 'image' ? 'image/*' : '*/*'
        const maxCount = Math.min(20, Math.max(1, asPositiveInt(payload.max_count) || 5))
        return await new Promise<Record<string, unknown>>((resolve) => {
          const input = fileInputRef.current
          if (!input) { resolve({ status: 'unsupported', items: [] }); return }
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
            cleanup: () => { input.removeEventListener('cancel', onCancel) },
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
        }, ctx.signal)
        if (!ctx.isStillCurrent()) return { status: 'cancelled' }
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
        return await new Promise<Record<string, unknown>>((resolve) => {
          beansResolveRef.current?.({ status: 'closed' })
          beansResolveRef.current = resolve
          setBeansTopupOpen(true)
        })
      }
      default:
        return { status: 'unsupported' }
    }
  }, [accountKey, settleActivePicker])

  const workspace = useScopedMiniAppWorkspace({
    systemSlug: 'mail',
    accountKey,
    supportedActions: SUPPORTED_MAIL_HOST_ACTIONS,
    loadFailedMessage: tr('即我邮箱小程序加载失败，请重试'),
    launchParams,
    openSeq,
    handleCloseUiMethod: () => onCloseRef.current(),
    onHostAction: handleHostAction,
  })
  workspaceRef.current = workspace

  const { session, loading, error, toast, retry, showToast, iframeRef, sessionRef, accountKeyRef, lifecycleAbortRef } = workspace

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
    const MAX_BRIDGE_ATTACHMENT_BYTES = 180 * 1024
    const allFiles = Array.from(files)
    const overflowCount = Math.max(0, allFiles.length - maxCount)
    const selected = allFiles.slice(0, maxCount)
    const items: Array<{ file_uid: string; name: string; mime: string; size_bytes: number }> = []
    let skippedTooLarge = false
    let failedCount = 0
    for (const file of selected) {
      if (!isPickerCurrent()) { settleActivePicker(token, { status: 'cancelled', items: [] }); return }
      if (file.size > MAX_BRIDGE_ATTACHMENT_BYTES) { skippedTooLarge = true; continue }
      try {
        const buffer = await file.arrayBuffer()
        if (!isPickerCurrent()) { settleActivePicker(token, { status: 'cancelled', items: [] }); return }
        const bytes = new Uint8Array(buffer)
        const chunks: string[] = []
        for (let i = 0; i < bytes.byteLength; i += 0x8000) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.byteLength))))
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
              payload: { file_name: file.name, mime_type: mimeType, size_bytes: file.size, content_base64: base64 },
            },
          },
        }, abort.signal).catch(() => undefined)
        if (!isPickerCurrent()) { settleActivePicker(token, { status: 'cancelled', items: [] }); return }
        const reply = uploadRes?.reply?.result as { ok?: boolean; data?: Record<string, unknown> } | undefined
        const fileUid = asTrimmedString(reply?.data?.file_uid ?? reply?.data?.fileUid)
        if (reply?.ok && fileUid) items.push({ file_uid: fileUid, name: file.name, mime: mimeType, size_bytes: file.size })
        else failedCount += 1
      } catch {
        failedCount += 1
      }
    }
    if (!isPickerCurrent()) { settleActivePicker(token, { status: 'cancelled', items: [] }); return }
    if (skippedTooLarge) showToast(tr('当前桥接通道单文件上限为 180 KB，已跳过超大附件'))
    else if (overflowCount > 0) showToast(`${tr('单次最多上传')} ${maxCount} ${tr('个附件，已忽略多余')} ${overflowCount} ${tr('个')}`)
    else if (failedCount > 0 && items.length === 0) showToast(tr('附件上传暂不可用，请稍后重试'))
    else if (failedCount > 0) showToast(tr('部分附件上传失败，请重试'))
    settleActivePicker(token, {
      status: items.length > 0 ? 'completed' : 'failed',
      items,
      ...(overflowCount > 0 ? { truncated: true, overflow_count: overflowCount } : {}),
    })
  }, [accountKey, accountKeyRef, lifecycleAbortRef, sessionRef, settleActivePicker, showToast])

  return (
    <div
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
          style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 13, color: 'var(--arkme-secondary, #6b7280)' }}
        >
          {tr('关闭')}
        </button>
      </div>
      <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={(e) => { void onFilesPicked(e.target.files) }} />
      {loading && (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: 'var(--arkme-secondary, #6b7280)' }}>
          {tr('正在加载即我邮箱…')}
        </div>
      )}
      {!loading && error && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>
          <span>{error}</span>
          <button type="button" onClick={retry}>{tr('重试')}</button>
        </div>
      )}
      {!loading && !error && session && (
        <iframe
          ref={iframeRef}
          title={tr('即我邮箱')}
          src={session.previewUrl}
          sandbox="allow-scripts allow-forms allow-modals"
          style={{ flex: 1, width: '100%', height: '100%', border: 'none' }}
        />
      )}
      {toast && (
        <div style={{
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
        }}>
          {toast}
        </div>
      )}
      {beansTopupOpen && (
        <ArkmeBeansDialog
          accountScope={accountKey}
          initialMode="topup"
          onClose={() => {
            setBeansTopupOpen(false)
            beansResolveRef.current?.({ status: 'closed' })
            beansResolveRef.current = null
          }}
        />
      )}
    </div>
  )
}
