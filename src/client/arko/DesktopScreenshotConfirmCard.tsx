import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createArkmeSdk } from '../../sdk/index.js'
import type { ArkmeArkoAskResult } from '../../types.js'
import { callArkme } from '../api.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr, useArkmeLocale } from '../locale.js'
import {
  buildLongCaptureCompletenessNotice,
  captureFileExtension,
  captureWebDomLongScreenshot,
  dataUrlToPngBlob,
  isDesktopScreenshotActionExpired,
  isLongAspectImage,
  probeWebDomLongScreenshot,
  type DesktopCapturePayload,
  type DesktopLongCaptureProbe,
  type DesktopLongCaptureProgress,
} from '../arko-long-screenshot.js'
import { isArkmeWebRuntimeMode } from '../desktop-engine-store.js'
import { abortableSleep } from './arko-polling.js'
import './floating-companion-helpers.js'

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
  expiresAt?: number
  clientActionKind: 'client.screen.screenshot_share.v1'
  policy: DesktopScreenshotPolicy
}

interface DirectoryChatTarget {
  sourceRef: string
  chatSessionUid: string
  displayName: string
  targetType: 'private' | 'group'
}

export function parseDesktopScreenshotActionFromRaw(
  rawAction: Record<string, unknown> | undefined,
  meta: { sessionId: number; assistantMsgId: number; runUid: string },
): DesktopPendingScreenshotAction | undefined {
  if (!rawAction || typeof rawAction !== 'object') return undefined
  const kind = String(rawAction.kind ?? rawAction.clientActionKind ?? rawAction.client_action_kind ?? '').trim()
  if (kind !== 'client.screen.screenshot_share.v1') return undefined

  const actionUid = String(rawAction.actionUid ?? rawAction.action_uid ?? '').trim()
  const toolCallId = String(rawAction.toolCallId ?? rawAction.tool_call_id ?? '').trim()
  const toolName = String(rawAction.toolName ?? rawAction.tool_name ?? 'propose_screen_screenshot_share').trim()
  const runUid = String(meta.runUid ?? '').trim()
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

  const rawExpires = rawAction.expiresAt ?? rawAction.expires_at ?? payloadRec?.expiresAt ?? payloadRec?.expires_at ?? policyObj.expires_at
  const expiresAt = typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0
    ? rawExpires
    : typeof rawExpires === 'string' && /^\d+(\.\d+)?$/.test(rawExpires.trim())
      ? Number(rawExpires.trim())
      : undefined

  return {
    sessionId: meta.sessionId,
    assistantMsgId: meta.assistantMsgId,
    runUid,
    actionUid,
    toolCallId,
    toolName,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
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

export function parseDesktopScreenshotAction(
  result: Pick<ArkmeArkoAskResult, 'sessionId' | 'assistantMsgId' | 'runUid' | 'run'>,
): DesktopPendingScreenshotAction | undefined {
  const rawAction = result.run?.clientAction as Record<string, unknown> | undefined
  const runUid = String(result.runUid ?? result.run?.runUid ?? '').trim()
  return parseDesktopScreenshotActionFromRaw(rawAction, {
    sessionId: result.sessionId,
    assistantMsgId: result.assistantMsgId,
    runUid,
  })
}

export function buildDesktopScreenshotClientResult(
  policy: DesktopScreenshotPolicy,
  resolution:
    | {
        status: 'sent'
        chatSessionUid: string
        targetName: string
        targetType: 'private' | 'group' | 'private_chat' | 'group_chat'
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
      const normalizedTargetType =
        resolution.targetType === 'group' || resolution.targetType === 'group_chat'
          ? 'group_chat'
          : 'private_chat'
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
        target_type: normalizedTargetType,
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

function downloadBase64Image(dataUrl: string, fileName: string): void {
  const a = document.createElement('a')
  a.href = dataUrl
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

export interface DesktopScreenshotCardProps {
  action: DesktopPendingScreenshotAction
  currentPageId: string
  currentPageTitle: string
  expectedUserId?: number | undefined
  onCaptureVisibilityChange?: ((hidden: boolean) => void) | undefined
  onLightboxOpenChange?: ((open: boolean) => void) | undefined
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
  signal?: AbortSignal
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
      const slept = await abortableSleep(intervalMs, params.signal)
      if (!slept) return { ok: false, state: 'uncertain', error: tr('页面已关闭，请前往对应聊天确认发送状态') }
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
      const slept = await abortableSleep(intervalMs, params.signal)
      if (!slept) return { ok: false, state: 'uncertain', error: tr('页面已关闭，请前往对应聊天确认发送状态') }
    }
  }
  return { ok: false, state: 'timeout', error: tr('发送确认超时，请前往对应聊天核实后再重试') }
}

export function DesktopScreenshotConfirmCard({
  action,
  currentPageId,
  currentPageTitle,
  expectedUserId,
  onCaptureVisibilityChange,
  onLightboxOpenChange,
  onResolved,
}: DesktopScreenshotCardProps) {
  const hasNativeBridge = typeof window !== 'undefined' && Boolean(window.arkmeArkoFloat?.captureWindowPage)
  const [capturing, setCapturing] = useState(hasNativeBridge)
  const [longCapturing, setLongCapturing] = useState(false)
  const [longProgress, setLongProgress] = useState<DesktopLongCaptureProgress | null>(null)
  const [longProbe, setLongProbe] = useState<DesktopLongCaptureProbe | null>(null)
  const [captureMode, setCaptureMode] = useState<'viewport' | 'long'>('viewport')
  const [selfHiding, setSelfHiding] = useState(false)
  const [viewportCapture, setViewportCapture] = useState<DesktopCapturePayload | null>(null)
  const [longCapture, setLongCapture] = useState<DesktopCapturePayload | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoHint, setInfoHint] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [caption, setCaption] = useState(action.policy.caption || '')
  const [zoomOpen, setZoomOpen] = useState(false)
  const [lightboxOverview, setLightboxOverview] = useState(false)
  const [chatTargets, setChatTargets] = useState<DirectoryChatTarget[]>([])
  const [selectedSourceRef, setSelectedSourceRef] = useState('')
  const [resolvedSummary, setResolvedSummary] = useState<string | null>(null)
  const [receiptPendingSync, setReceiptPendingSync] = useState(false)
  const mountedRef = useRef(true)
  const stageAbortRef = useRef<AbortController | null>(null)
  const submittingRef = useRef(false)
  const captureInFlightRef = useRef(false)
  const viewportCapturePromiseRef = useRef<Promise<void> | null>(null)
  const activeViewportCaptureActionUidRef = useRef<string | null>(null)
  const pendingCaptureRetryActionUidRef = useRef<string | null>(null)
  const browserCaptureSeqRef = useRef(0)
  const longCaptureInFlightRef = useRef(false)
  const longAbortCtrlRef = useRef<AbortController | null>(null)
  const activeLongCaptureIdRef = useRef<string | null>(null)
  const longCapturePromiseRef = useRef<Promise<void> | null>(null)
  const activeActionUidRef = useRef(action.actionUid)
  activeActionUidRef.current = action.actionUid
  const viewportCaptureRef = useRef<DesktopCapturePayload | null>(null)
  viewportCaptureRef.current = viewportCapture
  const longCaptureRef = useRef<DesktopCapturePayload | null>(null)
  longCaptureRef.current = longCapture
  const captureModeRef = useRef<'viewport' | 'long'>('viewport')
  captureModeRef.current = captureMode
  const autoCapturedActionUidRef = useRef<string | null>(null)
  const capture = captureMode === 'long' ? longCapture : viewportCapture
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

  const abortLongCapture = useCallback(() => {
    longAbortCtrlRef.current?.abort()
    const cid = activeLongCaptureIdRef.current
    if (cid && typeof window !== 'undefined' && window.arkmeArkoFloat?.abortLongPage) {
      void window.arkmeArkoFloat.abortLongPage(cid)
    }
  }, [])

  const lightboxVisible = zoomOpen && Boolean(capture)
  useEffect(() => {
    onLightboxOpenChange?.(lightboxVisible)
  }, [lightboxVisible, onLightboxOpenChange])

  useEffect(() => {
    return () => {
      onLightboxOpenChange?.(false)
    }
  }, [onLightboxOpenChange])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      browserCaptureSeqRef.current += 1
      pendingCaptureRetryActionUidRef.current = null
      stageAbortRef.current?.abort()
      stageAbortRef.current = null
      abortLongCapture()
    }
  }, [abortLongCapture])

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

  const assertActionNotExpired = useCallback(async (): Promise<boolean> => {
    if (!isDesktopScreenshotActionExpired(action.expiresAt)) return true
    const msg = tr('本次截屏请求已过期，请重新向 Arko 发起截屏请求')
    setErrorText(msg)
    await submitResult({ status: 'failed', code: 'action_expired', message: msg, pageTitle: currentPageTitle }, msg)
    return false
  }, [action.expiresAt, currentPageTitle, submitResult])

  const refreshLongProbe = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    if (bridge?.probeLongPage) {
      try {
        const probe = await bridge.probeLongPage()
        if (mountedRef.current) setLongProbe(probe)
      } catch {
        // optional enhancement; ignore probe failure
      }
      return
    }
    if (!bridge?.captureWindowPage) {
      const probe = probeWebDomLongScreenshot()
      if (mountedRef.current) setLongProbe(probe)
    }
  }, [])

  const runCapture = useCallback(async () => {
    const requestedActionUid = activeActionUidRef.current
    if (captureInFlightRef.current || longCaptureInFlightRef.current) {
      if (
        captureInFlightRef.current
        && !longCaptureInFlightRef.current
        && activeViewportCaptureActionUidRef.current === requestedActionUid
        && pendingCaptureRetryActionUidRef.current === null
      ) {
        return
      }
      pendingCaptureRetryActionUidRef.current = requestedActionUid
      while (captureInFlightRef.current || longCaptureInFlightRef.current) {
        if (longCaptureInFlightRef.current && longCapturePromiseRef.current) {
          await longCapturePromiseRef.current.catch(() => {})
        }
        if (captureInFlightRef.current && viewportCapturePromiseRef.current) {
          await viewportCapturePromiseRef.current.catch(() => {})
        }
        if (!mountedRef.current || activeActionUidRef.current !== requestedActionUid) {
          return
        }
        if (
          (longCaptureInFlightRef.current && !longCapturePromiseRef.current)
          || (captureInFlightRef.current && !viewportCapturePromiseRef.current)
        ) {
          return
        }
      }
      if (
        !mountedRef.current
        || activeActionUidRef.current !== requestedActionUid
        || pendingCaptureRetryActionUidRef.current !== requestedActionUid
      ) {
        return
      }
      pendingCaptureRetryActionUidRef.current = null
    }
    if (!mountedRef.current || captureInFlightRef.current || longCaptureInFlightRef.current) return
    const startActionUid = activeActionUidRef.current
    browserCaptureSeqRef.current += 1
    if (isDesktopScreenshotActionExpired(action.expiresAt)) {
      if (mountedRef.current) setCapturing(false)
      void assertActionNotExpired()
      return
    }
    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    if (bridge?.captureWindowPage) {
      captureInFlightRef.current = true
      activeViewportCaptureActionUidRef.current = startActionUid
      setCapturing(true)
      setErrorText(null)
      let taskPromise: Promise<void> | null = null
      taskPromise = (async () => {
        try {
          // Visually hide floating overlay (or self card when embedded in main Arko chat) for 1 frame
          // so Electron webContents.capturePage() captures clean content without unmounting this card.
          if (onCaptureVisibilityChange) onCaptureVisibilityChange(true)
          else setSelfHiding(true)
          await nextAnimationFrame()
          if (!mountedRef.current || activeActionUidRef.current !== startActionUid) return
          const res = await bridge.captureWindowPage!()
          if (!mountedRef.current || activeActionUidRef.current !== startActionUid) return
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
          setInfoHint(null)
          setCaptureMode('viewport')
          setViewportCapture({
            mode: 'viewport',
            base64: res.base64,
            dataUrl: res.dataUrl,
            mimeType: 'image/png',
            width: res.width ?? 0,
            height: res.height ?? 0,
          })
        } catch (error) {
          if (mountedRef.current && activeActionUidRef.current === startActionUid) {
            setErrorText(error instanceof Error ? error.message : tr('窗口截屏失败'))
          }
        } finally {
          if (onCaptureVisibilityChange) onCaptureVisibilityChange(false)
          else setSelfHiding(false)
          if (viewportCapturePromiseRef.current === taskPromise) {
            viewportCapturePromiseRef.current = null
          }
          if (activeViewportCaptureActionUidRef.current === startActionUid) {
            activeViewportCaptureActionUidRef.current = null
          }
          captureInFlightRef.current = false
          if (mountedRef.current && pendingCaptureRetryActionUidRef.current !== activeActionUidRef.current) {
            setCapturing(false)
          }
          if (mountedRef.current && activeActionUidRef.current === startActionUid) {
            void refreshLongProbe()
          }
        }
      })()
      viewportCapturePromiseRef.current = taskPromise
      await taskPromise
      return
    }
    captureInFlightRef.current = false
    setCapturing(false)
    if (mountedRef.current && activeActionUidRef.current === startActionUid) {
      void refreshLongProbe()
      setInfoHint(
        isArkmeWebRuntimeMode()
          ? tr('浏览器出于隐私保护需要你点击一次授权：请点击下方「截取当前标签页」或切换「截整页长图」即可预览、保存或发给好友。')
          : tr('当前宿主暂未提供整窗静默截屏桥，请点击下方「截取当前标签页」完成预览确认。'),
      )
    }
  }, [action.expiresAt, assertActionNotExpired, currentPageTitle, onCaptureVisibilityChange, refreshLongProbe, submitResult])

  const runLongCapture = useCallback(async () => {
    if (longCaptureInFlightRef.current || captureInFlightRef.current) return
    if (isDesktopScreenshotActionExpired(action.expiresAt)) {
      await assertActionNotExpired()
      return
    }
    const startActionUid = activeActionUidRef.current
    const prevMode = captureModeRef.current
    let producedLongCapture = false
    longCaptureInFlightRef.current = true
    setLongCapturing(true)
    setCaptureMode('long')
    setErrorText(null)
    const captureId = `long-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    activeLongCaptureIdRef.current = captureId
    const ctrl = new AbortController()
    longAbortCtrlRef.current = ctrl
    setLongProgress({ captureId, phase: 'probing', currentSlice: 0, totalSlices: longProbe?.estimatedPages ?? 1 })

    const bridge = typeof window !== 'undefined' ? window.arkmeArkoFloat : undefined
    const unsubscribeProgress = bridge?.onLongCaptureProgress?.((prog) => {
      if (mountedRef.current && activeLongCaptureIdRef.current === captureId && prog?.captureId === captureId) {
        setLongProgress(prog)
      }
    })

    const isStillValid = () =>
      mountedRef.current
      && !ctrl.signal.aborted
      && activeActionUidRef.current === startActionUid
      && activeLongCaptureIdRef.current === captureId

    const taskPromise = (async () => {
      try {
        if (bridge?.captureLongPage) {
          if (onCaptureVisibilityChange) onCaptureVisibilityChange(true)
          else setSelfHiding(true)
          await nextAnimationFrame()
          if (!isStillValid()) return
          const res = await bridge.captureLongPage({ captureId })
          if (!isStillValid()) return
          if (!res.ok || !res.base64 || !res.dataUrl) {
            if (res.code === 'privacy_locked') {
              const msg = res.error || tr('当前处于设备隐私锁保护状态，已拒绝截屏')
              setErrorText(msg)
              await submitResult({ status: 'failed', code: 'privacy_locked', message: msg, pageTitle: currentPageTitle }, msg)
              return
            }
            setErrorText(res.error || tr('长图截取未完成，已保留原视口预览'))
            return
          }
          pendingSendRef.current = null
          setInfoHint(null)
          producedLongCapture = true
          setLongCapture({
            mode: 'long',
            base64: res.base64,
            dataUrl: res.dataUrl,
            mimeType: 'image/png',
            width: res.width ?? 0,
            height: res.height ?? 0,
            ...(res.slices !== undefined ? { slices: res.slices } : {}),
            ...(res.totalCssHeight !== undefined ? { totalCssHeight: res.totalCssHeight } : {}),
            ...(res.capturedCssHeight !== undefined ? { capturedCssHeight: res.capturedCssHeight } : {}),
            ...(res.truncated !== undefined ? { truncated: res.truncated } : {}),
            ...(res.truncatedReason !== undefined ? { truncatedReason: res.truncatedReason } : {}),
            ...(res.isInfiniteStream !== undefined ? { isInfiniteStream: res.isInfiniteStream } : {}),
            ...(res.hasStickyHeader !== undefined ? { hasStickyHeader: res.hasStickyHeader } : {}),
            ...(res.frameKind !== undefined ? { frameKind: res.frameKind } : {}),
          })
          setCaptureMode('long')
          return
        }

        const webRes = await captureWebDomLongScreenshot({
          signal: ctrl.signal,
          captureId,
          onProgress: (prog) => {
            if (isStillValid()) setLongProgress(prog)
          },
        })
        if (!isStillValid()) return
        if (!webRes.ok) {
          setErrorText(webRes.error)
          return
        }
        pendingSendRef.current = null
        setInfoHint(null)
        producedLongCapture = true
        setLongCapture(webRes.payload)
        setCaptureMode('long')
      } catch (error) {
        if (!isStillValid()) return
        setErrorText(error instanceof Error ? error.message : tr('长图截取失败'))
      } finally {
        unsubscribeProgress?.()
        if (bridge?.captureLongPage) {
          if (onCaptureVisibilityChange) onCaptureVisibilityChange(false)
          else setSelfHiding(false)
        }
        if (longAbortCtrlRef.current === ctrl) longAbortCtrlRef.current = null
        if (activeLongCaptureIdRef.current === captureId) {
          activeLongCaptureIdRef.current = null
          longCapturePromiseRef.current = null
        }
        longCaptureInFlightRef.current = false
        if (mountedRef.current && activeActionUidRef.current === startActionUid) {
          setLongCapturing(false)
          setLongProgress(null)
          if (!producedLongCapture) {
            const restoreMode: 'viewport' | 'long' =
              prevMode === 'long' && longCaptureRef.current ? 'long' : 'viewport'
            setCaptureMode(restoreMode)
          }
        }
      }
    })()

    longCapturePromiseRef.current = taskPromise
    await taskPromise
  }, [action.expiresAt, assertActionNotExpired, currentPageTitle, longProbe?.estimatedPages, onCaptureVisibilityChange, submitResult])

  useEffect(() => {
    if ((!longCapturing && !zoomOpen) || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (zoomOpen) setZoomOpen(false)
        else if (longCapturing) abortLongCapture()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [abortLongCapture, longCapturing, zoomOpen])

  const runBrowserTabCapture = useCallback(async () => {
    if (longCaptureInFlightRef.current) return
    if (isDesktopScreenshotActionExpired(action.expiresAt)) {
      await assertActionNotExpired()
      return
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      setErrorText(tr('当前浏览器不支持标签页截屏'))
      return
    }
    const startActionUid = activeActionUidRef.current
    const captureSeq = ++browserCaptureSeqRef.current
    const isStale = () =>
      !mountedRef.current
      || activeActionUidRef.current !== startActionUid
      || browserCaptureSeqRef.current !== captureSeq
    setCapturing(true)
    setErrorText(null)
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' } as MediaTrackConstraints,
        audio: false,
        ...({ preferCurrentTab: true } as Record<string, unknown>),
      })
      try {
        if (isStale()) return
        const video = document.createElement('video')
        video.srcObject = stream
        video.muted = true
        await video.play()
        if (isStale()) return
        await new Promise<void>((resolve, reject) => {
          if (video.readyState >= 2) resolve()
          else {
            video.onloadeddata = () => resolve()
            video.onerror = () => reject(new Error('video load failed'))
          }
        })
        if (isStale()) return
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth || window.innerWidth
        canvas.height = video.videoHeight || window.innerHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas unavailable')
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/png')
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
        if (isStale()) return
        pendingSendRef.current = null
        setInfoHint(null)
        setCaptureMode('viewport')
        setViewportCapture({
          mode: 'viewport',
          base64,
          dataUrl,
          mimeType: 'image/png',
          width: canvas.width,
          height: canvas.height,
        })
      } finally {
        stream.getTracks().forEach(track => track.stop())
      }
    } catch (error) {
      if (!isStale()) {
        setErrorText(error instanceof Error ? error.message : tr('截屏已取消'))
      }
    } finally {
      if (!isStale()) setCapturing(false)
    }
  }, [action.expiresAt, assertActionNotExpired])

  useEffect(() => {
    if (autoCapturedActionUidRef.current !== action.actionUid) {
      autoCapturedActionUidRef.current = action.actionUid
      browserCaptureSeqRef.current += 1
      abortLongCapture()
      pendingSendRef.current = null
      sentReceiptRef.current = null
      setReceiptPendingSync(false)
      setViewportCapture(null)
      setLongCapture(null)
      setLongProbe(null)
      setCaptureMode('viewport')
      setZoomOpen(false)
      if (hasNativeBridge) setCapturing(true)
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
    if (!(await assertActionNotExpired())) return
    await runLockedAction(async () => {
      const bridge = window.arkmeArkoFloat
      if (bridge?.copyImage && capture.mimeType === 'image/png') {
        const res = await bridge.copyImage(capture.base64)
        if (!res.ok) {
          throw new Error(res.error || tr('复制截图失败'))
        }
      } else if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        const blob = await dataUrlToPngBlob(capture.dataUrl)
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      } else {
        throw new Error(tr('当前环境不支持剪贴板图片复制，请点保存图片'))
      }
      await submitResultAlreadyLocked(
        { status: 'shared_system', pageTitle: currentPageTitle },
        capture.mode === 'long'
          ? tr('已复制整页长图到系统剪贴板，可直接粘贴到微信或任意聊天。')
          : tr('已复制当前窗口截图到系统剪贴板，可直接粘贴到微信或任意聊天。'),
      )
    })
  }

  const handleSave = async () => {
    if (!capture || sentReceiptRef.current) return
    if (!(await assertActionNotExpired())) return
    await runLockedAction(async () => {
      const ext = captureFileExtension(capture.mimeType)
      const fileName = `arko-screenshot-${Date.now()}.${ext}`
      const bridge = window.arkmeArkoFloat
      if (bridge?.saveImage && capture.mimeType === 'image/png') {
        const res = await bridge.saveImage(capture.base64, fileName)
        if (res.cancelled) return
        if (!res.ok) {
          throw new Error(res.error || tr('保存截图失败'))
        }
      } else {
        downloadBase64Image(capture.dataUrl, fileName)
      }
      await submitResultAlreadyLocked(
        { status: 'saved_photos', pageTitle: currentPageTitle },
        capture.mode === 'long'
          ? tr('已将整页长图保存为本地图片。')
          : tr('已将当前窗口截图保存为 PNG 图片。'),
      )
    })
  }

  const handleSendToChat = async () => {
    if (!capture) return
    if (!(await assertActionNotExpired())) return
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
          const ext = captureFileExtension(capture.mimeType)
          const fileName = `arko-screenshot-${Date.now()}.${ext}`
          const stageController = new AbortController()
          stageAbortRef.current?.abort()
          stageAbortRef.current = stageController
          const imgBlob = await (await fetch(capture.dataUrl, { signal: stageController.signal })).blob()
          const sdk = createArkmeSdk()
          const staged = await sdk.stageFile(imgBlob, {
            fileName,
            signal: stageController.signal,
            ...(expectedUserId ? { expectedUserId } : {}),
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
        capture.mode === 'long'
          ? tr(`已将整页长图发送给「${target.displayName}」。`)
          : tr(`已将当前页面截图发送给「${target.displayName}」。`),
      )
    })
  }

  const handleCancel = async () => {
    if (sentReceiptRef.current) return
    if (longCapturing) abortLongCapture()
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
  const canToggleLongMode = Boolean(longProbe?.available || longCapture || longCapturing)
  const completenessNotice = capture ? buildLongCaptureCompletenessNotice(capture) : null
  const isLongPreview = capture ? isLongAspectImage(capture.width, capture.height) : false

  const switchCaptureMode = (nextMode: 'viewport' | 'long') => {
    if (submitting || receiptPendingSync || capturing || longCapturing) return
    if (nextMode === captureMode) return
    pendingSendRef.current = null
    setErrorText(null)
    if (nextMode === 'long') {
      if (longCapture) {
        setCaptureMode('long')
      } else {
        void runLongCapture()
      }
      return
    }
    setCaptureMode('viewport')
    if (!viewportCapture && hasNativeBridge) {
      void runCapture()
    }
  }

  return (
    <div style={{
      marginTop: 8,
      padding: 10,
      borderRadius: 12,
      background: arkmeTheme.layer2,
      border: `1px solid ${arkmeTheme.borderSoft}`,
      ...(selfHiding ? { visibility: 'hidden', opacity: 0 } : {}),
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>
          📸 {capture?.mode === 'long' ? tr('整页长图预览确认') : tr('当前窗口截图预览确认')}
        </div>
        {canToggleLongMode && !receiptPendingSync && (
          <div
            role="tablist"
            aria-label={tr('截图范围切换')}
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 8,
              background: arkmeTheme.base,
              border: `1px solid ${arkmeTheme.borderSoft}`,
              gap: 2,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'viewport'}
              disabled={capturing || longCapturing || submitting}
              onClick={() => switchCaptureMode('viewport')}
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                border: 'none',
                fontSize: 11,
                fontWeight: captureMode === 'viewport' ? 600 : 400,
                background: captureMode === 'viewport' ? arkmeTheme.accent : 'transparent',
                color: captureMode === 'viewport' ? '#ffffff' : arkmeTheme.secondary,
                cursor: 'pointer',
              }}
            >
              {tr('当前屏')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'long'}
              disabled={capturing || longCapturing || submitting}
              onClick={() => switchCaptureMode('long')}
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                border: 'none',
                fontSize: 11,
                fontWeight: captureMode === 'long' ? 600 : 400,
                background: captureMode === 'long' ? arkmeTheme.accent : 'transparent',
                color: captureMode === 'long' ? '#ffffff' : arkmeTheme.secondary,
                cursor: 'pointer',
              }}
            >
              {longProbe?.estimatedPages ? tr(`截整页长图 (~${longProbe.estimatedPages}屏)`) : tr('截整页长图')}
            </button>
          </div>
        )}
      </div>
      {pageDrifted && (
        <div style={{ marginBottom: 6, padding: '5px 8px', borderRadius: 8, background: 'rgba(245, 158, 11, 0.14)', fontSize: 11, color: '#b45309' }}>
          {tr('检测到页面已切换，请确认画面无误或点击重截。')}
        </div>
      )}
      {longCapturing ? (
        <div style={{
          padding: '14px 12px',
          borderRadius: 8,
          background: arkmeTheme.base,
          border: `1px solid ${arkmeTheme.borderSoft}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          alignItems: 'center',
        }}>
          <div style={{ fontSize: 12, fontWeight: 500, color: arkmeTheme.text }}>
            {longProgress?.phase === 'stitching' || longProgress?.phase === 'encoding'
              ? tr('正在拼接与压缩整页长图…')
              : tr(`正在滚动截取长图 (${longProgress?.currentSlice ?? 1}/${longProgress?.totalSlices ?? 1} 屏)…`)}
          </div>
          <div style={{ width: '100%', height: 4, borderRadius: 999, background: arkmeTheme.layer2, overflow: 'hidden' }}>
            <div style={{
              width: `${Math.min(100, Math.round(((longProgress?.currentSlice ?? 1) / Math.max(1, longProgress?.totalSlices ?? 1)) * 100))}%`,
              height: '100%',
              background: arkmeTheme.accent,
              transition: 'width 160ms ease',
            }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              onClick={abortLongCapture}
              style={{
                padding: '4px 10px',
                borderRadius: 7,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.layer2,
                color: arkmeTheme.text,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {tr('停止截取')}
            </button>
            <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>{tr('按 Esc 可随时停止')}</span>
          </div>
        </div>
      ) : capturing ? (
        <div style={{ height: 110, borderRadius: 8, background: arkmeTheme.layer2, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: arkmeTheme.secondary }}>
          {tr('正在零遮挡截取当前画面…')}
        </div>
      ) : capture ? (
        <div>
          <img
            src={capture.dataUrl}
            alt="screenshot preview"
            onClick={() => {
              setLightboxOverview(false)
              setZoomOpen(true)
            }}
            style={{
              width: '100%',
              maxHeight: isLongPreview ? 210 : 160,
              objectFit: isLongPreview ? 'cover' : 'cover',
              objectPosition: 'top center',
              borderRadius: 8,
              cursor: 'zoom-in',
              border: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'block',
            }}
          />
          <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, color: arkmeTheme.caption }}>
            <span>
              {capture.width > 0 && capture.height > 0 ? `${capture.width} × ${capture.height} px` : ''}
              {capture.mode === 'long' && capture.slices ? ` · ${capture.slices} 屏拼接` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                setLightboxOverview(false)
                setZoomOpen(true)
              }}
              style={{ border: 'none', background: 'transparent', padding: 0, color: arkmeTheme.accent, fontSize: 10.5, cursor: 'pointer' }}
            >
              {isLongPreview ? tr('纵滑查看全图 ↗') : tr('放大查看 ↗')}
            </button>
          </div>
          {completenessNotice && (
            <div style={{ marginTop: 4, padding: '4px 7px', borderRadius: 6, background: 'rgba(59,130,246,0.08)', fontSize: 11, lineHeight: 1.45, color: arkmeTheme.secondary }}>
              ℹ️ {completenessNotice}
            </div>
          )}
        </div>
      ) : null}

      {infoHint && !capture && !longCapturing && (
        <div style={{
          marginTop: 4,
          marginBottom: 8,
          padding: '8px 10px',
          borderRadius: 8,
          background: 'rgba(59, 130, 246, 0.1)',
          border: '1px solid rgba(59, 130, 246, 0.24)',
          fontSize: 12,
          lineHeight: 1.5,
          color: arkmeTheme.text,
        }}>
          <div>{infoHint}</div>
          <button
            type="button"
            disabled={capturing || longCapturing || submitting}
            onClick={() => void runBrowserTabCapture()}
            style={{
              marginTop: 8,
              padding: '6px 12px',
              borderRadius: 8,
              border: 'none',
              background: arkmeTheme.accent,
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            📸 {tr('截取当前标签页')}
          </button>
        </div>
      )}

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
              onClick={() => void handleSave()}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: (action.policy.delivery_mode === 'system_share' || action.policy.preferred_channel === 'photos') && !selectedSourceRef
                  ? 'none'
                  : `1px solid ${arkmeTheme.borderSoft}`,
                background: (action.policy.delivery_mode === 'system_share' || action.policy.preferred_channel === 'photos') && !selectedSourceRef
                  ? arkmeTheme.accent
                  : arkmeTheme.base,
                color: (action.policy.delivery_mode === 'system_share' || action.policy.preferred_channel === 'photos') && !selectedSourceRef
                  ? '#ffffff'
                  : arkmeTheme.text,
                fontSize: 12,
                fontWeight: (action.policy.delivery_mode === 'system_share' || action.policy.preferred_channel === 'photos') && !selectedSourceRef ? 600 : 400,
                cursor: submitting || !capture ? 'not-allowed' : 'pointer',
                opacity: submitting || !capture ? 0.55 : 1,
              }}
            >
              💾 {capture?.mimeType === 'image/jpeg' ? tr('保存图片到本地') : tr('保存 PNG 到本地')}
            </button>
            <button
              type="button"
              disabled={submitting || !capture}
              onClick={() => void handleCopy()}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.base,
                color: arkmeTheme.text,
                fontSize: 12,
                cursor: submitting || !capture ? 'not-allowed' : 'pointer',
                opacity: submitting || !capture ? 0.55 : 1,
              }}
            >
              {tr('复制图片')}
            </button>
            <button
              type="button"
              disabled={capturing || longCapturing || submitting}
              onClick={() => {
                if (captureMode === 'long') {
                  void runLongCapture()
                } else {
                  void ((typeof window !== 'undefined' && window.arkmeArkoFloat?.captureWindowPage) ? runCapture() : runBrowserTabCapture())
                }
              }}
              style={{ padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.secondary, fontSize: 12, cursor: 'pointer' }}
            >
              {captureMode === 'long'
                ? tr('重截长图')
                : ((typeof window !== 'undefined' && window.arkmeArkoFloat?.captureWindowPage) ? tr('重截') : tr('截取当前标签页'))}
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
          role="dialog"
          aria-modal="true"
          aria-label={tr('截图大图预览')}
          onClick={() => setZoomOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.84)',
            display: 'flex',
            flexDirection: 'column',
            padding: 16,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              marginBottom: 12,
              padding: '6px 12px',
              borderRadius: 10,
              background: 'rgba(15, 23, 42, 0.85)',
              color: '#f8fafc',
              fontSize: 12,
            }}
          >
            <span>
              {capture.mode === 'long' ? tr('整页长图预览') : tr('截图预览')}
              {capture.width > 0 && capture.height > 0 ? ` (${capture.width} × ${capture.height} px)` : ''}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {isLongPreview && (
                <button
                  type="button"
                  onClick={() => setLightboxOverview(prev => !prev)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 7,
                    border: '1px solid rgba(255,255,255,0.24)',
                    background: 'rgba(255,255,255,0.12)',
                    color: '#ffffff',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  {lightboxOverview ? tr('按宽纵滑') : tr('整图总览')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#ffffff',
                  color: '#0f172a',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {tr('关闭')}
              </button>
            </div>
          </div>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
              display: 'flex',
              alignItems: isLongPreview && !lightboxOverview ? 'flex-start' : 'center',
              justifyContent: 'center',
            }}
          >
            <img
              src={capture.dataUrl}
              alt="zoomed screenshot"
              onClick={e => e.stopPropagation()}
              style={
                isLongPreview && !lightboxOverview
                  ? { width: 'min(90vw, 880px)', maxWidth: '100%', height: 'auto', borderRadius: 10, display: 'block', margin: '0 auto 24px' }
                  : { maxWidth: '92vw', maxHeight: '84vh', borderRadius: 12, objectFit: 'contain' }
              }
            />
          </div>
        </div>
      )}
    </div>
  )
}
