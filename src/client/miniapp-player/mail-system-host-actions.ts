// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type {
  DesktopMiniAppBridgeCallResult,
  DesktopMiniAppSessionSummary,
} from '../../miniapps/desktop-runtime.js'
import { callArkme } from '../api.js'
import { arkmeChatDirectory } from '../chat-directory-store.js'
import { tr } from '../locale.js'
import {
  miniAppWindowBridge,
  normalizeMiniAppLaunchParams,
  publishMiniAppHostEvent,
} from '../miniapp-window.js'
import { arkmeContactsTab } from '../redesign/contacts/contacts-tab-store.js'
import { arkmePrependSourceByIdentity } from '../source-identity.js'
import { arkmeUi } from '../ui-controller.js'
import {
  asPositiveInt,
  asTrimmedString,
  normalizeWorkspaceBotId,
  type ResolvedWorkspaceTarget,
} from '../use-scoped-miniapp-workspace.js'
import { PUBLISHED_MINIAPP_ID_RE } from './miniapp-player-helpers.js'

// Only advertise actions that this Desktop MiniApp window/modal host truly executes
// for the cryptographically verified official Mail System MiniApp (`system_slug="mail"`).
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

const SUPPORTED_MAIL_HOST_ACTION_SET = new Set<string>(SUPPORTED_MAIL_HOST_ACTIONS)

export function isVerifiedMailSystemSession(
  session: Pick<DesktopMiniAppSessionSummary, 'trustTier' | 'systemSlug'> | null | undefined,
): boolean {
  return session?.trustTier === 'system' && session?.systemSlug === 'mail'
}

export function isSupportedMailHostAction(action: string): boolean {
  return SUPPORTED_MAIL_HOST_ACTION_SET.has(action)
}

export interface UseMailSystemHostActionsOptions {
  activeSession: DesktopMiniAppSessionSummary
  activeSessionRef: MutableRefObject<DesktopMiniAppSessionSummary>
  activeSessionIdRef: MutableRefObject<string>
  resolvedAccountKey: string
  resolvedAccountKeyRef: MutableRefObject<string>
  isWindow: boolean
  showToast: (message: string) => void
  onClose: () => void
}

export interface MailSystemHostActionsHandle {
  isMailSystemSession: boolean
  fileInputRef: MutableRefObject<HTMLInputElement | null>
  beansTopupOpen: boolean
  closeBeansTopup: () => void
  onFilesPicked: (files: FileList | null) => Promise<void>
  handleMailHostAction: (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>
}

/**
 * Host-action executor for the verified official Arkme Mail System MiniApp (`system_slug="mail"`)
 * running inside the unified Desktop MiniApp independent window (`ArkmeMiniAppWindow`) or legacy
 * modal fallback (`ArkmeMiniAppPlayerModal`).
 */
export function useMailSystemHostActions({
  activeSession,
  activeSessionRef,
  activeSessionIdRef,
  resolvedAccountKey,
  resolvedAccountKeyRef,
  isWindow,
  showToast,
  onClose,
}: UseMailSystemHostActionsOptions): MailSystemHostActionsHandle {
  const isMailSystemSession = isVerifiedMailSystemSession(activeSession)
  const [beansTopupOpen, setBeansTopupOpen] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const showToastRef = useRef(showToast)
  showToastRef.current = showToast
  const isWindowRef = useRef(isWindow)
  isWindowRef.current = isWindow

  const beansPendingRef = useRef<{
    resolve: (res: Record<string, unknown>) => void
    cleanup: () => void
  } | null>(null)
  const pickerTokenSeqRef = useRef(0)
  const uploadReqSeqRef = useRef(0)
  const activePickerRef = useRef<{
    token: number
    maxCount: number
    sessionId: string
    accountKey: string
    abort: AbortController
    resolve: (res: Record<string, unknown>) => void
    cleanup: () => void
  } | null>(null)

  const settleBeansTopup = useCallback((res: Record<string, unknown>) => {
    const cur = beansPendingRef.current
    beansPendingRef.current = null
    setBeansTopupOpen(false)
    if (!cur) return
    cur.cleanup()
    cur.resolve(res)
  }, [])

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
    settleBeansTopup({ status: 'closed' })
    settleActivePicker(null, { status: 'cancelled', items: [] })
  }, [activeSession.sessionId, resolvedAccountKey, settleActivePicker, settleBeansTopup])

  const handleMailHostAction = useCallback(async (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const ownerAccountKey = resolvedAccountKeyRef.current
    const isStillCurrent = (): boolean =>
      !signal?.aborted &&
      activeSessionIdRef.current === sessionId &&
      resolvedAccountKeyRef.current === ownerAccountKey &&
      isVerifiedMailSystemSession(activeSessionRef.current)

    if (!isStillCurrent()) return { status: 'cancelled' }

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
          if (isWindowRef.current) {
            publishMiniAppHostEvent({
              type: 'open-bot-conversation',
              accountKey: ownerAccountKey,
              bot: resolved.bot,
            })
          } else {
            arkmeContactsTab.clear()
            arkmeUi.openBotConversation(resolved.bot)
            onCloseRef.current()
          }
          return { status: 'executed' }
        }
        if (resolved.kind === 'source') {
          if (isWindowRef.current) {
            publishMiniAppHostEvent({
              type: 'open-conversation-source',
              accountKey: ownerAccountKey,
              source: resolved.source,
              dismiss: false,
            })
          } else {
            arkmeContactsTab.clear()
            arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
            arkmeUi.selectSource(resolved.source)
            onCloseRef.current()
          }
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
          if (isWindowRef.current) {
            publishMiniAppHostEvent({
              type: 'open-contact-world',
              accountKey: ownerAccountKey,
              contactRef: resolved.contactRef,
              userId,
              displayName: resolved.displayName,
              ...(resolved.avatarRef ? { avatarRef: resolved.avatarRef } : {}),
            })
          } else {
            arkmeUi.showContactWorld({
              contactRef: resolved.contactRef,
              userId,
              displayName: resolved.displayName,
              ...(resolved.avatarRef ? { avatarRef: resolved.avatarRef } : {}),
            })
            onCloseRef.current()
          }
          return { status: 'executed' }
        }
        return { status: 'failed' }
      }
      case 'open_team_world': {
        const jotmoId = asTrimmedString(payload.team_jotmo_id) || asTrimmedString(payload.jotmo_id)
        const name = asTrimmedString(payload.team_name) || asTrimmedString(payload.name) || tr('团队')
        if (!isStillCurrent()) return { status: 'cancelled' }
        if (isWindowRef.current) {
          publishMiniAppHostEvent({
            type: 'open-team-world',
            accountKey: ownerAccountKey,
            ...(jotmoId ? { jotmoId, name } : {}),
          })
          return { status: 'executed' }
        }
        if (!jotmoId) {
          arkmeUi.showTeamHub({ tab: 'space' })
        } else {
          arkmeUi.showTeamWorld({ jotmoId, name })
        }
        onCloseRef.current()
        return { status: 'executed' }
      }
      case 'open_miniapp': {
        const extensionId = asTrimmedString(payload.extension_id)
        if (!extensionId || !PUBLISHED_MINIAPP_ID_RE.test(extensionId)) return { status: 'failed' }
        const rawLaunch = payload.launch_params && typeof payload.launch_params === 'object' && !Array.isArray(payload.launch_params)
          ? payload.launch_params as Record<string, unknown>
          : undefined
        const cleanLaunch = normalizeMiniAppLaunchParams(rawLaunch)
        if (isWindowRef.current) {
          publishMiniAppHostEvent({
            type: 'open-miniapp',
            accountKey: ownerAccountKey,
            extensionId,
            ...(cleanLaunch ? { launchParams: cleanLaunch } : {}),
          })
          return { status: 'executed' }
        }
        arkmeUi.openMiniApp({
          extensionId,
          launchSource: 'mail_miniapp',
          ...(ownerAccountKey && ownerAccountKey !== 'default' ? { accountKey: ownerAccountKey } : {}),
          ...(cleanLaunch ? { launchParams: cleanLaunch } : {}),
        })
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
            showToastRef.current(action === 'copy_link' ? tr('已复制链接') : tr('已复制到剪贴板'))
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
        return await new Promise<Record<string, unknown>>((resolve) => {
          const input = fileInputRef.current
          if (!input) {
            resolve({ status: 'unsupported', items: [] })
            return
          }
          settleActivePicker(null, { status: 'cancelled', items: [] })
          const token = ++pickerTokenSeqRef.current
          const abort = new AbortController()
          const onCancel = () => { settleActivePicker(token, { status: 'cancelled', items: [] }) }
          const onSignalAbort = () => { settleActivePicker(token, { status: 'cancelled', items: [] }) }
          input.addEventListener('cancel', onCancel, { once: true })
          signal?.addEventListener('abort', onSignalAbort, { once: true })
          activePickerRef.current = {
            token,
            maxCount,
            sessionId,
            accountKey: ownerAccountKey,
            abort,
            resolve,
            cleanup: () => {
              input.removeEventListener('cancel', onCancel)
              signal?.removeEventListener('abort', onSignalAbort)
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
          // Omit 'noopener' in features so genuine browser popup blockers (null) remain distinguishable,
          // then immediately sever opener before the remote document executes.
          // In Electron desktop windows, setWindowOpenHandler hands external https URLs directly to the
          // system browser and returns { action: 'deny' }, so window.open legitimately returns null.
          const inElectronDesktop = isWindowRef.current || miniAppWindowBridge() !== undefined
          const openedWin = typeof window !== 'undefined' && typeof window.open === 'function'
            ? window.open(signedUrl, '_blank')
            : null
          if (!openedWin) {
            if (inElectronDesktop && typeof window !== 'undefined' && typeof window.open === 'function') {
              return { status: 'executed' }
            }
            showToastRef.current(tr('浏览器拦截了预览窗口，请允许弹窗或复制链接'))
            return { status: 'failed' }
          }
          try { openedWin.opener = null } catch { /* cross-origin safe */ }
          return { status: 'executed' }
        }
        showToastRef.current(tr('附件暂无法预览，请稍后重试'))
        return { status: 'failed' }
      }
      case 'open_beans_topup': {
        return await new Promise<Record<string, unknown>>((resolve) => {
          settleBeansTopup({ status: 'closed' })
          const onSignalAbort = () => { settleBeansTopup({ status: 'cancelled' }) }
          signal?.addEventListener('abort', onSignalAbort, { once: true })
          beansPendingRef.current = {
            resolve,
            cleanup: () => { signal?.removeEventListener('abort', onSignalAbort) },
          }
          setBeansTopupOpen(true)
        })
      }
      default:
        return { status: 'unsupported' }
    }
  }, [activeSessionIdRef, activeSessionRef, resolvedAccountKeyRef, settleActivePicker, settleBeansTopup])

  const onFilesPicked = useCallback(async (files: FileList | null) => {
    const active = activePickerRef.current
    if (!active) return
    const { token, maxCount, sessionId: ownerSid, accountKey: ownerAcct, abort } = active
    active.cleanup()
    const isPickerCurrent = () =>
      activePickerRef.current?.token === token &&
      !abort.signal.aborted &&
      activeSessionIdRef.current === ownerSid &&
      resolvedAccountKeyRef.current === ownerAcct &&
      isVerifiedMailSystemSession(activeSessionRef.current)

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
    if (skippedTooLarge) showToastRef.current(tr('当前桥接通道单文件上限为 180 KB，已跳过超大附件'))
    else if (overflowCount > 0) showToastRef.current(`${tr('单次最多上传')} ${maxCount} ${tr('个附件，已忽略多余')} ${overflowCount} ${tr('个')}`)
    else if (failedCount > 0 && items.length === 0) showToastRef.current(tr('附件上传暂不可用，请稍后重试'))
    else if (failedCount > 0) showToastRef.current(tr('部分附件上传失败，请重试'))
    settleActivePicker(token, {
      status: items.length > 0 ? 'completed' : 'failed',
      items,
      ...(overflowCount > 0 ? { truncated: true, overflow_count: overflowCount } : {}),
    })
  }, [activeSessionIdRef, activeSessionRef, resolvedAccountKeyRef, settleActivePicker])

  const closeBeansTopup = useCallback(() => {
    settleBeansTopup({ status: 'closed' })
  }, [settleBeansTopup])

  return {
    isMailSystemSession,
    fileInputRef,
    beansTopupOpen,
    closeBeansTopup,
    onFilesPicked,
    handleMailHostAction,
  }
}
