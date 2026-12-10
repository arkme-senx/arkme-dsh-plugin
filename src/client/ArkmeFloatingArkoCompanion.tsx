// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'
import type { ArkmeArkoAskResult } from '../types.js'

export interface DesktopArkoFloatBridge {
  toggleQuickWindow?(): Promise<boolean>
  hideQuickWindow?(): Promise<boolean>
  openMainArko?(): Promise<boolean>
  getShortcut?(): Promise<{ accelerator: string; registered: boolean; defaultAccelerator: string } | null>
  setShortcut?(accelerator: string): Promise<{ accelerator: string; registered: boolean; defaultAccelerator: string }>
  captureWindowPage?(): Promise<{
    ok: boolean
    base64?: string
    dataUrl?: string
    width?: number
    height?: number
    code?: string
    error?: string
  }>
  copyImage?(base64Png: string): Promise<{ ok: boolean; error?: string }>
  saveImage?(base64Png: string, suggestedName?: string): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; error?: string }>
  onShortcutTrigger?(listener: () => void): () => void
  onFocusMainArko?(listener: () => void): () => void
}

declare global {
  interface Window {
    arkmeArkoFloat?: DesktopArkoFloatBridge
  }
}

// Persistent reactive counter tracking mounted MiniApp player modals so the main-window floating orb
// stays suppressed for the entire duration any MiniApp modal is open (never double-rendering two orbs).
let mountedMiniAppOverlayCount = 0
const miniAppOverlayListeners = new Set<() => void>()

export function trackDesktopMiniAppOverlayMount(): () => void {
  mountedMiniAppOverlayCount += 1
  miniAppOverlayListeners.forEach(fn => fn())
  return () => {
    mountedMiniAppOverlayCount = Math.max(0, mountedMiniAppOverlayCount - 1)
    miniAppOverlayListeners.forEach(fn => fn())
  }
}

export function useDesktopMiniAppOverlayOpen(): boolean {
  return useSyncExternalStore(
    listener => {
      miniAppOverlayListeners.add(listener)
      return () => { miniAppOverlayListeners.delete(listener) }
    },
    () => mountedMiniAppOverlayCount > 0,
    () => false,
  )
}

export interface DesktopScreenshotPolicy {
  schema: string
  delivery_mode: 'chat' | 'system_share' | 'pick_target'
  chat_session_uid?: string
  target_name?: string
  target_type?: string
  preferred_channel?: string
  caption?: string
  expected_page_id?: string
  expected_page_title?: string
}

export interface DesktopPendingScreenshotAction {
  sessionId: number
  assistantMsgId: number
  runUid: string
  actionUid: string
  toolCallId: string
  toolName: string
  clientActionKind: 'client.screen.screenshot_share.v1'
  policy: DesktopScreenshotPolicy
}

interface FloatingChatTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: 'streaming' | 'completed' | 'failed' | 'waiting_action'
  errorMessage?: string | undefined
  pendingScreenshot?: DesktopPendingScreenshotAction | undefined
  screenshotResolved?: string | undefined
}

interface DirectoryChatTarget {
  sourceRef: string
  chatSessionUid: string
  displayName: string
  targetType: 'private' | 'group'
}

export function parseDesktopScreenshotAction(
  result: Pick<ArkmeArkoAskResult, 'sessionId' | 'assistantMsgId' | 'runUid' | 'run'>,
): DesktopPendingScreenshotAction | undefined {
  const rawAction = result.run?.clientAction as Record<string, unknown> | undefined
  if (!rawAction || typeof rawAction !== 'object') return undefined
  const kind = String(rawAction.clientActionKind ?? rawAction.client_action_kind ?? '').trim()
  if (kind !== 'client.screen.screenshot_share.v1') return undefined

  const actionUid = String(rawAction.actionUid ?? rawAction.action_uid ?? '').trim()
  const toolCallId = String(rawAction.toolCallId ?? rawAction.tool_call_id ?? '').trim()
  const toolName = String(rawAction.toolName ?? rawAction.tool_name ?? 'propose_screen_screenshot_share').trim()
  const runUid = String(result.runUid ?? result.run?.runUid ?? '').trim()
  if (!actionUid || !toolCallId || !runUid) return undefined

  const payloadRec = rawAction.payload && typeof rawAction.payload === 'object'
    ? (rawAction.payload as Record<string, unknown>)
    : undefined
  const rawPolicy = payloadRec?.policy ?? rawAction.policy
  let policyObj: Record<string, unknown> = {}
  if (typeof rawPolicy === 'string' && rawPolicy.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawPolicy)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        policyObj = parsed as Record<string, unknown>
      }
    } catch {
      policyObj = {}
    }
  } else if (rawPolicy && typeof rawPolicy === 'object' && !Array.isArray(rawPolicy)) {
    policyObj = rawPolicy as Record<string, unknown>
  }

  const rawDelivery = String(policyObj.delivery_mode ?? 'pick_target').trim().toLowerCase()
  const deliveryMode: DesktopScreenshotPolicy['delivery_mode'] =
    rawDelivery === 'chat' || rawDelivery === 'system_share' || rawDelivery === 'pick_target'
      ? rawDelivery
      : 'pick_target'

  return {
    sessionId: result.sessionId,
    assistantMsgId: result.assistantMsgId,
    runUid,
    actionUid,
    toolCallId,
    toolName,
    clientActionKind: 'client.screen.screenshot_share.v1',
    policy: {
      schema: String(policyObj.schema ?? 'arkme.screen_screenshot_share.v1'),
      delivery_mode: deliveryMode,
      ...(typeof policyObj.chat_session_uid === 'string' && policyObj.chat_session_uid.trim()
        ? { chat_session_uid: policyObj.chat_session_uid.trim() }
        : {}),
      ...(typeof policyObj.target_name === 'string' && policyObj.target_name.trim()
        ? { target_name: policyObj.target_name.trim() }
        : {}),
      ...(typeof policyObj.target_type === 'string' && policyObj.target_type.trim()
        ? { target_type: policyObj.target_type.trim() }
        : {}),
      ...(typeof policyObj.preferred_channel === 'string' && policyObj.preferred_channel.trim()
        ? { preferred_channel: policyObj.preferred_channel.trim() }
        : {}),
      ...(typeof policyObj.caption === 'string' && policyObj.caption.trim()
        ? { caption: policyObj.caption.trim() }
        : {}),
      ...(typeof policyObj.expected_page_id === 'string'
        ? { expected_page_id: policyObj.expected_page_id }
        : {}),
      ...(typeof policyObj.expected_page_title === 'string'
        ? { expected_page_title: policyObj.expected_page_title }
        : {}),
    },
  }
}

export function buildDesktopScreenshotClientResult(
  policy: DesktopScreenshotPolicy,
  resolution:
    | {
        status: 'sent'
        chatSessionUid: string
        targetName: string
        targetType: 'private' | 'group'
        recordUid: string
        hasCaption: boolean
        pageTitle: string
      }
    | { status: 'shared_system' | 'saved_photos'; pageTitle: string }
    | { status: 'cancelled'; pageTitle?: string }
    | { status: 'failed'; code: string; message: string; pageTitle?: string },
): Record<string, unknown> {
  const issuedMode = policy.delivery_mode
  switch (resolution.status) {
    case 'sent': {
      const userRetargeted =
        issuedMode === 'chat'
        && Boolean(policy.chat_session_uid)
        && resolution.chatSessionUid !== policy.chat_session_uid
      const userSwitchedChannel = issuedMode === 'system_share'
      return {
        status: 'sent',
        delivery_mode: issuedMode,
        chat_session_uid: resolution.chatSessionUid,
        target_name: resolution.targetName,
        target_type: resolution.targetType,
        record_uid: resolution.recordUid,
        page_title: resolution.pageTitle,
        has_caption: resolution.hasCaption,
        user_retargeted: userRetargeted,
        user_switched_channel: userSwitchedChannel,
      }
    }
    case 'shared_system':
    case 'saved_photos':
      return {
        status: resolution.status,
        delivery_mode: issuedMode,
        page_title: resolution.pageTitle,
        user_switched_channel: issuedMode === 'chat',
      }
    case 'cancelled':
      return {
        status: 'cancelled',
        delivery_mode: issuedMode,
        ...(resolution.pageTitle ? { page_title: resolution.pageTitle } : {}),
      }
    case 'failed':
      return {
        status: 'failed',
        delivery_mode: issuedMode,
        code: resolution.code,
        message: resolution.message,
        ...(resolution.pageTitle ? { page_title: resolution.pageTitle } : {}),
      }
  }
}

export function buildDesktopCompanionScreenContext(input: {
  surface: 'main' | 'miniapp' | 'quick-window'
  webMode: boolean
  mode?: string | undefined
  title?: string | undefined
  targetId?: string | undefined
  targetName?: string | undefined
  summary?: string | undefined
  stateSnapshot?: Record<string, string> | undefined
}): Record<string, unknown> {
  const domain = input.webMode ? 'web' : 'desktop'
  const route = input.surface === 'miniapp'
    ? `/miniapp/${input.targetId || 'unknown'}`
    : input.surface === 'quick-window'
      ? '/desktop/quick-arko'
      : `/desktop/${input.mode || 'workspace'}`
  const pageId = input.surface === 'miniapp'
    ? `desktop:miniapp:${input.targetId || 'unknown'}`
    : `${domain}:${input.surface}:${input.mode || 'workspace'}`
  const summary = (input.summary || '').trim() || (
    input.surface === 'miniapp'
      ? `正在桌面端使用即我小程序「${input.targetName || input.title || '小程序'}」`
      : input.surface === 'quick-window'
        ? '通过桌面端全局快捷键唤起的 Arko 随身快捷窗'
        : `正在使用即我客户端（当前模块：${input.mode || '工作区'}）`
  )
  return {
    domain,
    target_id: input.targetId || input.surface,
    target_name: input.targetName || input.title || '即我客户端',
    page_id: pageId,
    route,
    title: input.title || input.targetName || '即我客户端',
    render_mode: input.surface === 'miniapp' ? 'hybrid' : 'dom',
    screen_summary: summary,
    ...(input.stateSnapshot && Object.keys(input.stateSnapshot).length > 0
      ? { state_snapshot: input.stateSnapshot }
      : {}),
  }
}

function downloadBase64Png(base64: string, fileName: string): void {
  const a = document.createElement('a')
  a.href = `data:image/png;base64,${base64}`
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
}

function nextAnimationFrame(): Promise<void> {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    } else {
      setTimeout(resolve, 32)
    }
  })
}

interface DesktopScreenshotCardProps {
  action: DesktopPendingScreenshotAction
  currentPageId: string
  currentPageTitle: string
  expectedUserId?: number | undefined
  onCaptureVisibilityChange: (hidden: boolean) => void
  onResolved: (summary: string) => void
}

export function generateScreenshotUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function extractChatTargetsFromSourcePage(
  page: { items?: ReadonlyArray<Record<string, unknown>> } | null | undefined,
): DirectoryChatTarget[] {
  const rawItems = Array.isArray(page?.items) ? page.items : []
  const targets: DirectoryChatTarget[] = []
  const seen = new Set<string>()
  for (const item of rawItems) {
    const kind = String(item.kind ?? '')
    if (kind !== 'private_chat' && kind !== 'group_chat') continue
    if (item.privacyLocked === true) continue
    const sourceRef = String(item.sourceRef ?? '').trim()
    const chatSessionUid = String(item.canonicalChatSourceKey ?? item.sourceKey ?? '').trim()
    const displayName = String(item.displayName ?? '').trim()
    if (!sourceRef || !chatSessionUid || !displayName || seen.has(sourceRef)) continue
    seen.add(sourceRef)
    targets.push({
      sourceRef,
      chatSessionUid,
      displayName,
      targetType: kind === 'group_chat' ? 'group' : 'private',
    })
  }
  return targets
}

export interface FileSendTaskSnapshot {
  taskRef?: string
  state?: 'queued' | 'uploading' | 'sending' | 'sent' | 'failed' | 'uncertain'
  result?: { itemUid?: string }
  error?: string
}

export async function waitForFileSendDelivery(params: {
  sourceRef: string
  taskRef: string
  fallbackRecordUid: string
  pollTasks: (sourceRef: string, watchTaskRefs: string[]) => Promise<FileSendTaskSnapshot[]>
  isMounted?: () => boolean
  maxAttempts?: number
  intervalMs?: number
}): Promise<{ ok: true; recordUid: string } | { ok: false; state: 'failed' | 'uncertain' | 'timeout'; error: string }> {
  const maxAttempts = params.maxAttempts ?? 60
  const intervalMs = params.intervalMs ?? 500
  let consecutiveErrors = 0
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (params.isMounted && !params.isMounted()) {
      return { ok: false, state: 'uncertain', error: tr('页面已关闭，请前往对应聊天确认发送状态') }
    }
    let tasks: FileSendTaskSnapshot[]
    try {
      tasks = await params.pollTasks(params.sourceRef, [params.taskRef])
      consecutiveErrors = 0
    } catch (error) {
      consecutiveErrors += 1
      if (consecutiveErrors >= 3 || attempt + 1 >= maxAttempts) {
        return {
          ok: false,
          state: 'uncertain',
          error: error instanceof Error ? error.message : tr('查询发送状态失败，请核实后重试'),
        }
      }
      await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
      continue
    }
    const matched = tasks.find(t => t.taskRef === params.taskRef)
    if (matched?.state === 'sent') {
      const deliveredUid = String(matched.result?.itemUid ?? '').trim() || params.fallbackRecordUid
      return { ok: true, recordUid: deliveredUid }
    }
    if (matched?.state === 'failed') {
      return { ok: false, state: 'failed', error: matched.error || tr('截图上传或发送到聊天失败，请重试') }
    }
    if (matched?.state === 'uncertain') {
      return { ok: false, state: 'uncertain', error: matched.error || tr('发送状态待确认，请前往对应聊天核实后重试') }
    }
    if (attempt + 1 < maxAttempts) {
      await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
    }
  }
  return { ok: false, state: 'timeout', error: tr('发送确认超时，请前往对应聊天核实后再重试') }
}

function DesktopScreenshotConfirmCard({
  action,
  currentPageId,
  currentPageTitle,
  expectedUserId,
  onCaptureVisibilityChange,
  onResolved,
}: DesktopScreenshotCardProps) {
  const [capturing, setCapturing] = useState(true)
  const [capture, setCapture] = useState<{ base64: string; dataUrl: string; width: number; height: number } | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [caption, setCaption] = useState(action.policy.caption || '')
  const [zoomOpen, setZoomOpen] = useState(false)
  const [chatTargets, setChatTargets] = useState<DirectoryChatTarget[]>([])
  const [selectedSourceRef, setSelectedSourceRef] = useState('')
  const [resolvedSummary, setResolvedSummary] = useState<string | null>(null)
  const [receiptPendingSync, setReceiptPendingSync] = useState(false)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const captureInFlightRef = useRef(false)
  const autoCapturedActionUidRef = useRef<string | null>(null)
  const pendingSendRef = useRef<{
    sourceRef: string
    recordUid: string
    relationUid: string
    stagedFileRef?: string
    taskRef?: string
    lastTaskState?: 'queued' | 'uploading' | 'sending' | 'failed' | 'uncertain'
  } | null>(null)
  const sentReceiptRef = useRef<{
    chatSessionUid: string
    targetName: string
    targetType: 'private' | 'group'
    recordUid: string
    hasCaption: boolean
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const submitResultAlreadyLocked = useCallback(async (
    resolution: Parameters<typeof buildDesktopScreenshotClientResult>[1],
    summary: string,
  ) => {
    const clientResult = buildDesktopScreenshotClientResult(action.policy, resolution)
    await callArkme('arko.client-action.submit', {
      sessionId: action.sessionId,
      assistantMsgId: action.assistantMsgId,
      runUid: action.runUid,
      actionUid: action.actionUid,
      toolCallId: action.toolCallId,
      toolName: action.toolName,
      clientActionKind: action.clientActionKind,
      clientResult,
    })
    if (mountedRef.current) {
      setResolvedSummary(summary)
      onResolved(summary)
    }
  }, [action, onResolved])

  const runLockedAction = useCallback(async (fn: () => Promise<void>) => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setErrorText(null)
    try {
      await fn()
    } catch (error) {
      if (mountedRef.current) {
        setErrorText(error instanceof Error ? error.message : tr('操作失败，请重试'))
      }
    } finally {
      submittingRef.current = false
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }, [])

  const submitResult = useCallback(async (
    resolution: Parameters<typeof buildDesktopScreenshotClientResult>[1],
    summary: string,
  ) => {
    await runLockedAction(() => submitResultAlreadyLocked(resolution, summary))
  }, [runLockedAction, submitResultAlreadyLocked])

  const runCapture = useCallback(async () => {
    if (captureInFlightRef.current) return
    captureInFlightRef.current = true
    setCapturing(true)
    setErrorText(null)
    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    if (bridge?.captureWindowPage) {
      try {
        // Visually hide floating overlay for 1 frame (keeping React tree mounted!) so Electron
        // webContents.capturePage() captures clean underlying content without unmounting this card.
        onCaptureVisibilityChange(true)
        await nextAnimationFrame()
        const res = await bridge.captureWindowPage()
        if (!res.ok || !res.base64 || !res.dataUrl) {
          if (res.code === 'privacy_locked') {
            const msg = res.error || tr('当前处于设备隐私锁保护状态，已拒绝截屏')
            setErrorText(msg)
            await submitResult({ status: 'failed', code: 'privacy_locked', message: msg, pageTitle: currentPageTitle }, msg)
            return
          }
          setErrorText(res.error || tr('窗口截屏失败，请点击重截'))
          return
        }
        pendingSendRef.current = null
        setCapture({
          base64: res.base64,
          dataUrl: res.dataUrl,
          width: res.width ?? 0,
          height: res.height ?? 0,
        })
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : tr('窗口截屏失败'))
      } finally {
        onCaptureVisibilityChange(false)
        captureInFlightRef.current = false
        setCapturing(false)
      }
      return
    }
    captureInFlightRef.current = false
    setCapturing(false)
    setErrorText(
      isArkmeWebRuntimeMode()
        ? tr('当前运行在网页版，请点击下方「截取当前标签页」完成预览确认。')
        : tr('当前桌面宿主版本暂未提供原生截屏桥，请升级客户端或点击下方「截取当前标签页」。'),
    )
  }, [currentPageTitle, onCaptureVisibilityChange, submitResult])

  const runBrowserTabCapture = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      setErrorText(tr('当前浏览器不支持标签页截屏'))
      return
    }
    setCapturing(true)
    setErrorText(null)
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' } as MediaTrackConstraints,
        audio: false,
        ...({ preferCurrentTab: true } as Record<string, unknown>),
      })
      try {
        const video = document.createElement('video')
        video.srcObject = stream
        video.muted = true
        await video.play()
        await new Promise<void>(resolve => {
          if (video.readyState >= 2) resolve()
          else video.onloadeddata = () => resolve()
        })
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth || window.innerWidth
        canvas.height = video.videoHeight || window.innerHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas unavailable')
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/png')
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
        pendingSendRef.current = null
        setCapture({ base64, dataUrl, width: canvas.width, height: canvas.height })
      } finally {
        stream.getTracks().forEach(track => track.stop())
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : tr('截屏已取消'))
    } finally {
      setCapturing(false)
    }
  }, [])

  useEffect(() => {
    if (autoCapturedActionUidRef.current !== action.actionUid) {
      autoCapturedActionUidRef.current = action.actionUid
      pendingSendRef.current = null
      sentReceiptRef.current = null
      setReceiptPendingSync(false)
      void runCapture()
    }
    let cancelled = false
    void (async () => {
      try {
        const collected: DirectoryChatTarget[] = []
        const seen = new Set<string>()
        let cursor: string | undefined
        for (let pageIdx = 0; pageIdx < 3; pageIdx++) {
          const res = await callArkme<{
            items?: Array<Record<string, unknown>>
            hasMore?: boolean
            nextCursor?: string
          }>('sources.list', {
            directory: 'root',
            limit: 60,
            localFirst: true,
            ...(cursor ? { cursor } : {}),
          })
          if (cancelled) return
          for (const target of extractChatTargetsFromSourcePage(res)) {
            if (!seen.has(target.sourceRef)) {
              seen.add(target.sourceRef)
              collected.push(target)
            }
          }
          const matchedAlready = action.policy.chat_session_uid
            ? collected.some(
                t =>
                  t.chatSessionUid === action.policy.chat_session_uid ||
                  t.sourceRef === action.policy.chat_session_uid,
              )
            : true
          if (matchedAlready || !res?.hasMore || !res.nextCursor) break
          cursor = res.nextCursor
        }
        if (cancelled) return
        setChatTargets(collected)
        if (action.policy.chat_session_uid) {
          const matched = collected.find(
            t =>
              t.chatSessionUid === action.policy.chat_session_uid ||
              t.sourceRef === action.policy.chat_session_uid,
          )
          if (matched) setSelectedSourceRef(matched.sourceRef)
        }
      } catch {
        // leave chat targets empty on transient failure; copy/save still works
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action.actionUid])

  const handleCopy = async () => {
    if (!capture || sentReceiptRef.current) return
    await runLockedAction(async () => {
      const bridge = window.arkmeArkoFloat
      if (bridge?.copyImage) {
        const res = await bridge.copyImage(capture.base64)
        if (!res.ok) {
          throw new Error(res.error || tr('复制截图失败'))
        }
      } else if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        const blob = await (await fetch(capture.dataUrl)).blob()
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      } else {
        throw new Error(tr('当前环境不支持剪贴板图片复制，请点保存 PNG'))
      }
      await submitResultAlreadyLocked(
        { status: 'shared_system', pageTitle: currentPageTitle },
        tr('已复制当前窗口截图到系统剪贴板，可直接粘贴到微信或任意聊天。'),
      )
    })
  }

  const handleSave = async () => {
    if (!capture || sentReceiptRef.current) return
    await runLockedAction(async () => {
      const fileName = `arko-screenshot-${Date.now()}.png`
      const bridge = window.arkmeArkoFloat
      if (bridge?.saveImage) {
        const res = await bridge.saveImage(capture.base64, fileName)
        if (res.cancelled) return
        if (!res.ok) {
          throw new Error(res.error || tr('保存截图失败'))
        }
      } else {
        downloadBase64Png(capture.base64, fileName)
      }
      await submitResultAlreadyLocked(
        { status: 'saved_photos', pageTitle: currentPageTitle },
        tr('已将当前窗口截图保存为 PNG 图片。'),
      )
    })
  }

  const handleSendToChat = async () => {
    if (!capture) return
    await runLockedAction(async () => {
      // 1. If delivery was already confirmed and only arko.client-action.submit failed, replay ONLY the receipt.
      if (sentReceiptRef.current) {
        const prev = sentReceiptRef.current
        await submitResultAlreadyLocked(
          {
            status: 'sent',
            chatSessionUid: prev.chatSessionUid,
            targetName: prev.targetName,
            targetType: prev.targetType,
            recordUid: prev.recordUid,
            hasCaption: prev.hasCaption,
            pageTitle: currentPageTitle,
          },
          tr(`已将当前页面截图发送给「${prev.targetName}」。`),
        )
        return
      }
      if (!selectedSourceRef) return
      const target = chatTargets.find(t => t.sourceRef === selectedSourceRef)
      if (!target) return

      // 2. Reuse the exact same UUID recordUid / relationUid / stagedFileRef across retries for the same target.
      let pending = pendingSendRef.current
      if (!pending || pending.sourceRef !== target.sourceRef) {
        pending = {
          sourceRef: target.sourceRef,
          recordUid: generateScreenshotUuid(),
          relationUid: generateScreenshotUuid(),
        }
        pendingSendRef.current = pending
      }

      let task: FileSendTaskSnapshot | undefined
      if (pending.taskRef) {
        if (pending.lastTaskState === 'failed') {
          task = await callArkme<FileSendTaskSnapshot>('files.send.retry', { taskRef: pending.taskRef })
        } else if (pending.lastTaskState === 'uncertain') {
          task = await callArkme<FileSendTaskSnapshot>('files.send.reconcile', { taskRef: pending.taskRef })
        }
      }

      if (!task) {
        if (!pending.stagedFileRef) {
          const staged = await callArkme<{ fileRef?: string }>('files.stage-bytes', {
            contentBase64: capture.base64,
            fileName: `arko-screenshot-${Date.now()}.png`,
            mimeType: 'image/png',
          })
          if (!staged?.fileRef) throw new Error(tr('暂存截图附件失败'))
          pending.stagedFileRef = staged.fileRef
        }
        task = await callArkme<FileSendTaskSnapshot>('files.send', {
          sourceRef: target.sourceRef,
          recordUid: pending.recordUid,
          relationUid: pending.relationUid,
          fileRefs: [pending.stagedFileRef],
          textContent: caption.trim(),
          ...(expectedUserId ? { expectedUserId } : {}),
        })
        if (task?.taskRef) {
          pending.taskRef = task.taskRef
        }
      }

      // 3. Wait until the durable file-send task truly reaches state === 'sent' before reporting 'sent' to Arko.
      let deliveredRecordUid: string
      if (task?.state === 'sent') {
        deliveredRecordUid = String(task.result?.itemUid ?? '').trim() || pending.recordUid
      } else {
        const taskRef = String(task?.taskRef ?? pending.taskRef ?? '').trim()
        if (!taskRef) {
          throw new Error(tr('文件发送任务创建失败，请重试'))
        }
        const delivery = await waitForFileSendDelivery({
          sourceRef: target.sourceRef,
          taskRef,
          fallbackRecordUid: pending.recordUid,
          isMounted: () => mountedRef.current,
          pollTasks: (sourceRef, watchTaskRefs) =>
            callArkme<FileSendTaskSnapshot[]>('files.send.tasks', { sourceRef, watchTaskRefs }),
        })
        if (!delivery.ok) {
          pending.lastTaskState = delivery.state === 'timeout' ? 'uncertain' : delivery.state
          throw new Error(delivery.error)
        }
        deliveredRecordUid = delivery.recordUid
      }

      sentReceiptRef.current = {
        chatSessionUid: target.chatSessionUid,
        targetName: target.displayName,
        targetType: target.targetType,
        recordUid: deliveredRecordUid,
        hasCaption: caption.trim().length > 0,
      }
      if (mountedRef.current) setReceiptPendingSync(true)
      await submitResultAlreadyLocked(
        {
          status: 'sent',
          chatSessionUid: target.chatSessionUid,
          targetName: target.displayName,
          targetType: target.targetType,
          recordUid: deliveredRecordUid,
          hasCaption: caption.trim().length > 0,
          pageTitle: currentPageTitle,
        },
        tr(`已将当前页面截图发送给「${target.displayName}」。`),
      )
    })
  }

  const handleCancel = async () => {
    if (sentReceiptRef.current) return
    await submitResult(
      { status: 'cancelled', pageTitle: currentPageTitle },
      tr('已取消本次截图发送，临时截图已清理。'),
    )
  }

  if (resolvedSummary) {
    return (
      <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 10, background: arkmeTheme.layer2, fontSize: 12, color: arkmeTheme.secondary }}>
        ✓ {resolvedSummary}
      </div>
    )
  }

  const pageDrifted = Boolean(action.policy.expected_page_id && currentPageId && action.policy.expected_page_id !== currentPageId)

  return (
    <div style={{
      marginTop: 8,
      padding: 10,
      borderRadius: 12,
      background: arkmeTheme.layer2,
      border: `1px solid ${arkmeTheme.borderSoft}`,
    }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text, marginBottom: 6 }}>
        📸 {tr('当前窗口截图预览确认')}
      </div>
      {pageDrifted && (
        <div style={{ marginBottom: 6, padding: '5px 8px', borderRadius: 8, background: 'rgba(245, 158, 11, 0.14)', fontSize: 11, color: '#b45309' }}>
          {tr('检测到页面已切换，请确认画面无误或点击重截。')}
        </div>
      )}
      {capturing ? (
        <div style={{ height: 110, borderRadius: 8, background: arkmeTheme.layer2, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: arkmeTheme.secondary }}>
          {tr('正在零遮挡截取当前画面…')}
        </div>
      ) : capture ? (
        <img
          src={capture.dataUrl}
          alt="screenshot preview"
          onClick={() => setZoomOpen(true)}
          style={{ width: '100%', maxHeight: 160, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in', border: `1px solid ${arkmeTheme.borderSoft}`, display: 'block' }}
        />
      ) : null}

      {errorText && (
        <div style={{ marginTop: 6, fontSize: 11, color: arkmeTheme.danger }}>{errorText}</div>
      )}

      {chatTargets.length > 0 && (
        <select
          value={selectedSourceRef}
          disabled={receiptPendingSync || submitting}
          onChange={e => setSelectedSourceRef(e.target.value)}
          style={{
            marginTop: 8,
            width: '100%',
            padding: '6px 8px',
            borderRadius: 8,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.base,
            color: arkmeTheme.text,
            fontSize: 12,
          }}
        >
          <option value="">{tr('可选：直接发送给即我好友 / 群聊…')}</option>
          {chatTargets.map(t => (
            <option key={t.sourceRef} value={t.sourceRef}>
              {t.displayName} ({t.targetType === 'group' ? tr('群聊') : tr('私聊')})
            </option>
          ))}
        </select>
      )}

      <input
        type="text"
        value={caption}
        disabled={receiptPendingSync || submitting}
        onChange={e => setCaption(e.target.value)}
        placeholder={tr('可选：附言…')}
        style={{
          marginTop: 6,
          width: '100%',
          boxSizing: 'border-box',
          padding: '6px 8px',
          borderRadius: 8,
          border: `1px solid ${arkmeTheme.borderSoft}`,
          background: arkmeTheme.base,
          color: arkmeTheme.text,
          fontSize: 12,
        }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {(selectedSourceRef || receiptPendingSync) && (
          <button
            type="button"
            disabled={submitting || !capture}
            onClick={() => void handleSendToChat()}
            style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, cursor: 'pointer' }}
          >
            {receiptPendingSync ? tr('重试同步回执到 Arko') : tr('发送到聊天')}
          </button>
        )}
        {!receiptPendingSync && (
          <>
            <button
              type="button"
              disabled={submitting || !capture}
              onClick={() => void handleCopy()}
              style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
            >
              {tr('复制图片')}
            </button>
            <button
              type="button"
              disabled={submitting || !capture}
              onClick={() => void handleSave()}
              style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
            >
              {tr('保存 PNG')}
            </button>
            <button
              type="button"
              disabled={capturing || submitting}
              onClick={() => void ((typeof window !== 'undefined' && window.arkmeArkoFloat?.captureWindowPage) ? runCapture() : runBrowserTabCapture())}
              style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.secondary, fontSize: 12, cursor: 'pointer' }}
            >
              {(typeof window !== 'undefined' && window.arkmeArkoFloat?.captureWindowPage) ? tr('重截') : tr('截取当前标签页')}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleCancel()}
              style={{ padding: '5px 8px', borderRadius: 8, border: 'none', background: 'transparent', color: arkmeTheme.caption, fontSize: 12, cursor: 'pointer' }}
            >
              {tr('取消')}
            </button>
          </>
        )}
      </div>

      {zoomOpen && capture && (
        <div
          onClick={() => setZoomOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, cursor: 'zoom-out' }}
        >
          <img src={capture.dataUrl} alt="zoomed screenshot" style={{ maxWidth: '92vw', maxHeight: '90vh', borderRadius: 12 }} />
        </div>
      )}
    </div>
  )
}

export interface ArkmeFloatingArkoCompanionProps {
  surface: 'main' | 'miniapp' | 'quick-window'
  /** Optional suppression flag (e.g. already on Arko main chat or MiniApp modal covering main window). */
  suppressed?: boolean
  /** Current module mode / context metadata. */
  contextMeta?: {
    mode?: string
    title?: string
    targetId?: string
    targetName?: string
    summary?: string
    stateSnapshot?: Record<string, string>
  }
}

export function ArkmeFloatingArkoCompanion({
  surface,
  suppressed = false,
  contextMeta,
}: ArkmeFloatingArkoCompanionProps) {
  useArkmeLocale()
  const authSnap = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const webMode = isArkmeWebRuntimeMode()
  const authRecord = authSnap.auth?.status === 'authenticated' ? authSnap.auth : undefined
  const isAuthenticated = authRecord !== undefined
  const userId = authRecord?.userId
  const accountKey = authRecord ? `${authRecord.environment}:${authRecord.userId}` : ''

  const [eligible, setEligible] = useState(true)
  const [panelOpen, setPanelOpen] = useState(surface === 'quick-window')
  const [userHidden, setUserHidden] = useState(false)
  const [captureHiding, setCaptureHiding] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [turns, setTurns] = useState<FloatingChatTurn[]>([])
  const [orbRight, setOrbRight] = useState(true)
  const [orbRatio, setOrbRatio] = useState(0.74)
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null)
  const [shortcutLabel, setShortcutLabel] = useState<string>('')

  const accountKeyRef = useRef(accountKey)
  const sendingRef = useRef(false)
  const turnSeqRef = useRef(0)
  const lastEligibilityCheckRef = useRef(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const pointerRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)

  // Immediately clear turns on account change or logout
  useEffect(() => {
    if (accountKeyRef.current !== accountKey) {
      accountKeyRef.current = accountKey
      sendingRef.current = false
      setTurns([])
      setSending(false)
      if (surface !== 'quick-window') setPanelOpen(false)
    }
  }, [accountKey, surface])

  // Check server eligibility / kill switch on mount, account change, and window focus (60s throttle)
  useEffect(() => {
    if (!isAuthenticated) return
    let alive = true
    const runCheck = (force = false) => {
      const now = Date.now()
      if (!force && now - lastEligibilityCheckRef.current < 60_000) return
      lastEligibilityCheckRef.current = now
      void (async () => {
        try {
          const res = await callArkme<{ eligible?: boolean; killSwitch?: boolean }>('arko.companion.eligibility', {
            domain: webMode ? 'web' : 'desktop',
          })
          if (!alive || !res || typeof res !== 'object') return
          setEligible(res.killSwitch !== true && res.eligible !== false)
        } catch {
          // keep current eligibility on transient network blip
        }
      })()
    }
    runCheck(true)
    const onFocus = () => runCheck(false)
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
    }
    return () => {
      alive = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus)
      }
    }
  }, [isAuthenticated, accountKey, webMode])

  // Load desktop global shortcut hint & listen for focus-main-arko or quick-window trigger
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    if (!bridge) return
    void (async () => {
      try {
        const snap = await bridge.getShortcut?.()
        if (snap?.accelerator) setShortcutLabel(snap.accelerator)
      } catch {
        // ignore
      }
    })()

    const cleanups: Array<() => void> = []
    if (surface === 'quick-window' && bridge.onShortcutTrigger) {
      cleanups.push(bridge.onShortcutTrigger(() => {
        setPanelOpen(true)
        setTimeout(() => inputRef.current?.focus(), 40)
      }))
    }
    if (surface === 'main' && bridge.onFocusMainArko) {
      cleanups.push(bridge.onFocusMainArko(() => {
        arkmeUi.showArkoHome()
      }))
    }
    return () => { cleanups.forEach(fn => fn()) }
  }, [surface])

  useEffect(() => {
    if (surface !== 'quick-window' || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void window.arkmeArkoFloat?.hideQuickWindow?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    setTimeout(() => inputRef.current?.focus(), 60)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [surface])

  useEffect(() => {
    if (panelOpen) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [turns, panelOpen])

  const screenContext = useMemo(
    () => buildDesktopCompanionScreenContext({
      surface,
      webMode,
      mode: contextMeta?.mode,
      title: contextMeta?.title,
      targetId: contextMeta?.targetId,
      targetName: contextMeta?.targetName,
      summary: contextMeta?.summary,
      stateSnapshot: contextMeta?.stateSnapshot,
    }),
    [contextMeta?.mode, contextMeta?.stateSnapshot, contextMeta?.summary, contextMeta?.targetId, contextMeta?.targetName, contextMeta?.title, surface, webMode],
  )

  const quickPrompts = useMemo(() => {
    if (surface === 'miniapp') {
      const name = contextMeta?.targetName || contextMeta?.title || tr('这个小程序')
      return [
        tr(`结合「${name}」当前状态给我一些建议`),
        tr('帮我截取当前小程序画面保存或发给好友'),
        tr('把这里的关键信息帮我记成一条快记'),
      ]
    }
    return [
      tr('结合我最近的记忆，帮我梳理一下今天最重要的事'),
      tr('帮我截取当前页面画面并分享'),
      tr('帮我记一条想法或日程安排'),
    ]
  }, [contextMeta?.targetName, contextMeta?.title, surface])

  const handleSend = useCallback(async (overrideText?: string) => {
    const content = (overrideText ?? draft).trim()
    if (!content || sendingRef.current || !isAuthenticated) return
    const turnOwner = accountKeyRef.current
    const seq = ++turnSeqRef.current
    const userTurnId = `u-${Date.now()}-${seq}`
    const assistantTurnId = `a-${Date.now()}-${seq}`
    setDraft('')
    sendingRef.current = true
    setSending(true)
    setTurns(prev => [
      ...prev,
      { id: userTurnId, role: 'user', content, status: 'completed' },
      { id: assistantTurnId, role: 'assistant', content: '', status: 'streaming' },
    ])

    try {
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text: content,
        waitMillis: 60_000,
        ...(userId ? { expectedUserId: userId } : {}),
        companionScreenContext: screenContext,
      })
      if (accountKeyRef.current !== turnOwner) return
      const pendingScreenshot = parseDesktopScreenshotAction(result)
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: result.text || (pendingScreenshot ? tr('已为你准备好当前窗口截图确认卡：') : item.content),
        status: pendingScreenshot ? 'waiting_action' : result.status === 'failed' ? 'failed' : 'completed',
        errorMessage: result.errorMessage,
        pendingScreenshot,
      } : item))
    } catch (error) {
      if (accountKeyRef.current !== turnOwner) return
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : tr('发送失败，请稍后重试'),
      } : item))
    } finally {
      if (accountKeyRef.current === turnOwner) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }, [draft, isAuthenticated, screenContext, userId])

  if (!isAuthenticated) {
    if (surface === 'quick-window') {
      return (
        <div
          data-arko-companion="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: arkmeTheme.base,
            color: arkmeTheme.text,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
            gap: 12,
          }}
        >
          <div style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            background: 'linear-gradient(135deg, #111827, #4f46e5)',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 20,
          }}>✦</div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>{tr('Arko 随身快捷窗')}</div>
          <div style={{ fontSize: 13, color: arkmeTheme.secondary, maxWidth: 320, lineHeight: 1.6 }}>
            {tr('请先在即我主窗口登录你的账号，即可随时随地呼出专属于你的 Arko，并同步个人记忆与对话。')}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button
              type="button"
              onClick={() => {
                if (typeof window === 'undefined') return
                if (window.arkmeArkoFloat?.hideQuickWindow) {
                  void window.arkmeArkoFloat.hideQuickWindow()
                } else {
                  window.location.href = '/'
                }
              }}
              style={{
                padding: '8px 16px',
                borderRadius: 10,
                border: 'none',
                background: arkmeTheme.accent,
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {(typeof window !== 'undefined' && window.arkmeArkoFloat?.hideQuickWindow) ? tr('返回主窗口登录') : tr('前往即我登录')}
            </button>
          </div>
        </div>
      )
    }
    return null
  }
  if (suppressed || !eligible) {
    return null
  }

  const handleOrbPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    pointerRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
  }

  const handleOrbPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = pointerRef.current
    if (!st || st.id !== e.pointerId) return
    if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8) st.moved = true
    if (st.moved) setDragPos({ x: e.clientX, y: e.clientY })
  }

  const handleOrbPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = pointerRef.current
    pointerRef.current = null
    if (!st || st.id !== e.pointerId) return
    if (st.moved) {
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      setOrbRight(e.clientX >= vw / 2)
      setOrbRatio(Math.min(0.88, Math.max(0.14, e.clientY / vh)))
      setDragPos(null)
      return
    }
    setDragPos(null)
    setPanelOpen(true)
    setTimeout(() => inputRef.current?.focus(), 40)
  }

  const isQuickWindow = surface === 'quick-window'
  const isMiniApp = surface === 'miniapp'
  const posMode: CSSProperties['position'] = isMiniApp ? 'absolute' : 'fixed'

  const viewportWidth = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280
  const viewportHeight = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800
  const orbStyle: CSSProperties = dragPos && !isMiniApp
    ? {
        position: 'fixed',
        left: Math.max(12, Math.min(viewportWidth - 58, dragPos.x - 22)),
        top: Math.max(12, Math.min(viewportHeight - 58, dragPos.y - 22)),
        zIndex: 180,
      }
    : {
        position: posMode,
        ...(orbRight ? { right: 16 } : { left: 16 }),
        ...(isMiniApp ? { bottom: 20 } : { top: `${Math.round(orbRatio * 100)}vh`, transform: 'translateY(-50%)' }),
        zIndex: isMiniApp ? 45 : 180,
      }

  const drawerStyle: CSSProperties = isQuickWindow
    ? {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
      }
    : {
        position: posMode,
        ...(orbRight ? { right: 16 } : { left: 16 }),
        bottom: 16,
        width: isMiniApp ? 'min(360px, calc(100% - 24px))' : 390,
        maxWidth: 'calc(100% - 24px)',
        height: isMiniApp ? 'min(520px, calc(100% - 76px))' : 560,
        maxHeight: 'calc(100vh - 40px)',
        zIndex: isMiniApp ? 55 : 190,
        borderRadius: 18,
        border: `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
        boxShadow: '0 20px 56px rgba(15, 23, 42, 0.28)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }

  const hasPendingScreenshot = turns.some(t => Boolean(t.pendingScreenshot && !t.screenshotResolved))

  return (
    <div
      data-arko-companion="true"
      style={captureHiding ? { visibility: 'hidden', opacity: 0, pointerEvents: 'none' } : undefined}
    >
      {!isQuickWindow && userHidden && !panelOpen && (
        <button
          type="button"
          onClick={() => setUserHidden(false)}
          style={{
            position: posMode,
            right: 0,
            bottom: isMiniApp ? 24 : undefined,
            top: isMiniApp ? undefined : `${Math.round(orbRatio * 100)}vh`,
            transform: isMiniApp ? undefined : 'translateY(-50%)',
            zIndex: isMiniApp ? 45 : 180,
            padding: '7px 5px',
            borderRadius: '10px 0 0 10px',
            border: `1px solid ${arkmeTheme.borderSoft}`,
            borderRight: 'none',
            background: arkmeTheme.layer2,
            color: arkmeTheme.text,
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            writingMode: 'vertical-rl',
          }}
        >
          Arko
        </button>
      )}

      {!isQuickWindow && !userHidden && !panelOpen && (
        <button
          type="button"
          aria-label={tr('打开 Arko 随身浮窗')}
          title={shortcutLabel ? tr(`唤起 Arko（全局热键 ${shortcutLabel}）`) : tr('打开 Arko 随身浮窗')}
          onPointerDown={handleOrbPointerDown}
          onPointerMove={handleOrbPointerMove}
          onPointerUp={handleOrbPointerUp}
          onPointerCancel={() => {
            pointerRef.current = null
            setDragPos(null)
          }}
          style={{
            ...orbStyle,
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: '1px solid rgba(255,255,255,0.4)',
            background: 'linear-gradient(135deg, #111827 0%, #312e81 60%, #4f46e5 100%)',
            color: '#ffffff',
            boxShadow: sending
              ? '0 0 0 4px rgba(79,70,229,0.28), 0 8px 20px rgba(15,23,42,0.28)'
              : '0 8px 20px rgba(15,23,42,0.24)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: dragPos ? 'grabbing' : 'pointer',
            userSelect: 'none',
            padding: 0,
          }}
        >
          <span style={{ fontSize: 16 }}>✦</span>
          <span style={{
            position: 'absolute',
            right: 1,
            bottom: 1,
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: sending ? '#f59e0b' : '#10b981',
            border: '2px solid #ffffff',
          }} />
        </button>
      )}

      {(panelOpen || hasPendingScreenshot) && (
        <section
          role="dialog"
          aria-label={tr('Arko 随身助手')}
          style={{
            ...drawerStyle,
            ...(!panelOpen ? { display: 'none' } : {}),
          }}
        >
          <header style={{
            padding: isQuickWindow ? '14px 16px 10px' : '10px 12px',
            borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            ...(isQuickWindow ? { WebkitAppRegion: 'drag' } as CSSProperties : {}),
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <div style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                background: 'linear-gradient(135deg, #111827, #4f46e5)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                flexShrink: 0,
              }}>
                ✦
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.text }}>
                  {isQuickWindow ? tr('Arko 随身快捷窗') : 'Arko'}
                </div>
                <div style={{ fontSize: 11, color: arkmeTheme.caption, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>
                  {sending
                    ? tr('正在回复…')
                    : isMiniApp
                      ? tr(`当前小程序：${contextMeta?.targetName || contextMeta?.title || ''}`)
                      : shortcutLabel
                        ? `${tr('主对话同步')} · ${shortcutLabel}`
                        : tr('与 Arko 主对话实时同步')}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}>
              <button
                type="button"
                onClick={() => {
                  if (isQuickWindow && window.arkmeArkoFloat?.openMainArko) {
                    void window.arkmeArkoFloat.openMainArko()
                  } else {
                    setPanelOpen(false)
                    arkmeUi.showArkoHome()
                  }
                }}
                style={{ padding: '4px 8px', borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer' }}
              >
                {tr('完整对话 ↗')}
              </button>
              {!isQuickWindow && (
                <button
                  type="button"
                  title={tr('暂时隐藏浮球')}
                  onClick={() => { setUserHidden(true); setPanelOpen(false) }}
                  style={{ padding: '4px 6px', borderRadius: 8, border: 'none', background: 'transparent', color: arkmeTheme.caption, fontSize: 12, cursor: 'pointer' }}
                >
                  —
                </button>
              )}
              <button
                type="button"
                aria-label={tr('关闭')}
                onClick={() => {
                  if (isQuickWindow) void window.arkmeArkoFloat?.hideQuickWindow?.()
                  else setPanelOpen(false)
                }}
                style={{ width: 24, height: 24, borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 14, cursor: 'pointer' }}
              >
                ×
              </button>
            </div>
          </header>

          <div style={{ flex: 1, overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {turns.length === 0 ? (
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.text, marginBottom: 4 }}>
                  {isMiniApp
                    ? tr('在小程序内随时问 Arko')
                    : tr('随时随地调用你的 Arko')}
                </div>
                <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: 1.5, marginBottom: 10 }}>
                  {tr('直连你的 Arko 主对话与个人记忆，自动感知当前窗口上下文，可直接说“帮我截图发给好友/复制”。')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {quickPrompts.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void handleSend(prompt)}
                      style={{
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: `1px solid ${arkmeTheme.borderSoft}`,
                        background: arkmeTheme.layer2,
                        color: arkmeTheme.text,
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      ✦ {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map(turn => (
                <div key={turn.id} style={{ alignSelf: turn.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: turn.role === 'user' ? '84%' : '94%' }}>
                  <div style={{
                    padding: '8px 11px',
                    borderRadius: turn.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                    background: turn.role === 'user' ? arkmeTheme.accent : arkmeTheme.layer2,
                    color: turn.role === 'user' ? '#ffffff' : arkmeTheme.text,
                    fontSize: 13,
                    lineHeight: 1.5,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}>
                    {turn.content || (turn.status === 'streaming' ? tr('Arko 正在思考…') : turn.errorMessage || '')}
                  </div>
                  {turn.errorMessage && turn.content && (
                    <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.danger }}>{turn.errorMessage}</div>
                  )}
                  {turn.pendingScreenshot && !turn.screenshotResolved && (
                    <DesktopScreenshotConfirmCard
                      action={turn.pendingScreenshot}
                      currentPageId={String(screenContext.page_id || '')}
                      currentPageTitle={String(screenContext.title || '')}
                      expectedUserId={userId}
                      onCaptureVisibilityChange={setCaptureHiding}
                      onResolved={summary => {
                        setTurns(prev => prev.map(t => t.id === turn.id ? { ...t, status: 'completed', screenshotResolved: summary } : t))
                      }}
                    />
                  )}
                  {turn.screenshotResolved && (
                    <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.secondary }}>✓ {turn.screenshotResolved}</div>
                  )}
                </div>
              ))
            )}
            <div ref={endRef} />
          </div>

          <form
            onSubmit={e => { e.preventDefault(); void handleSend() }}
            style={{
              padding: '10px 12px',
              borderTop: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'flex',
              gap: 8,
              background: arkmeTheme.layer1,
            }}
          >
            <input
              ref={inputRef}
              type="text"
              value={draft}
              onChange={e => setDraft(e.target.value)}
              placeholder={isQuickWindow ? tr('问 Arko 任何事，回车即发，Esc 隐藏…') : tr('问 Arko，或说“帮我截图”…')}
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 10,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.base,
                color: arkmeTheme.text,
                fontSize: 13,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              style={{
                padding: '8px 14px',
                borderRadius: 10,
                border: 'none',
                background: arkmeTheme.accent,
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 600,
                cursor: sending || !draft.trim() ? 'not-allowed' : 'pointer',
                opacity: sending || !draft.trim() ? 0.5 : 1,
              }}
            >
              {sending ? tr('中…') : tr('发送')}
            </button>
          </form>
        </section>
      )}
    </div>
  )
}

export function ArkmeQuickArkoWindow() {
  useEffect(() => {
    void arkmeAuthStore.refresh().catch(() => undefined)
  }, [])
  return <ArkmeFloatingArkoCompanion surface="quick-window" />
}
