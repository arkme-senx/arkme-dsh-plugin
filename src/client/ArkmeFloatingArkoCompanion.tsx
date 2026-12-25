// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect
import { ARKO_IMAGE_DRAFT_LIMIT, ARKO_IMAGE_DRAFT_MAX_BYTES, ARKO_IMAGE_MIME_TYPES } from '../arko-image-contract.js'
import { ARKO_INPUT_FILE_MAX_BYTES, isAllowedArkoInputFileMime } from '../arko-turn-contract.js'
import { ArkmeClientError, createArkmeSdk } from '../sdk/index.js'
import type { ArkmeArkoAskResult, ArkmeArkoProfile, ArkmeArkoRunStatus } from '../types.js'
import type { ArkmeArkoMessagePage } from '../arko-history-contract.js'
import { ARKO_CALL_START_CLIENT_ACTION_KIND, handleArkoCallStartClientAction } from './arko-call-start-action.js'
import { callArkme } from './api.js'
import { ArkoThinkingModePill } from './ArkoComposerModePills.js'
import { useArkoThinkingMode } from './arko-execution-preferences.js'
import { arkmeArkoProfileStore } from './arko-profile-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { extractDesktopTaskFormLinks, isValidDesktopTaskShareCode, type DesktopExtractedTaskFormLink, type DesktopTaskFormLinkExtraction } from './arko-task-link.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeClipboardFiles } from './clipboard-files.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { installModalInteractions } from './modal-interactions.js'
import { ArkmeMarkdownBody, arkmeMarkdownStyles } from './ArkmeMarkdownBody.js'
import { arkmeUi } from './ui-controller.js'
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
} from './arko-long-screenshot.js'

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
  probeLongPage?(): Promise<DesktopLongCaptureProbe>
  captureLongPage?(options?: { maxScreens?: number; captureId?: string }): Promise<{
    ok: boolean
    base64?: string
    dataUrl?: string
    width?: number
    height?: number
    slices?: number
    totalCssHeight?: number
    capturedCssHeight?: number
    truncated?: boolean
    truncatedReason?: 'height_cap' | 'pixel_budget' | 'infinite_stream' | 'size_cap'
    isInfiniteStream?: boolean
    hasStickyHeader?: boolean
    frameKind?: 'main' | 'miniapp-iframe' | 'subframe'
    code?: string
    error?: string
  }>
  abortLongPage?(captureId?: string): Promise<{ ok: boolean }>
  onLongCaptureProgress?(listener: (progress: DesktopLongCaptureProgress) => void): () => void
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
  expiresAt?: number
  clientActionKind: 'client.screen.screenshot_share.v1'
  policy: DesktopScreenshotPolicy
}

interface FloatingAttachmentItem {
  id: string
  kind: 'image' | 'file'
  fileName: string
  mimeType: string
  size: number
  previewUrl?: string | undefined
  fileRef?: string | undefined
  state: 'preparing' | 'ready' | 'failed'
  error?: string | undefined
}

interface FloatingTurnAttachmentBadge {
  kind: 'image' | 'file'
  fileName: string
  size: number
  previewUrl?: string | undefined
}

interface FloatingChatTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: 'streaming' | 'completed' | 'failed' | 'waiting_action'
  errorTitle?: string | undefined
  errorMessage?: string | undefined
  suggestModelSettings?: boolean | undefined
  suggestOpenMainChat?: boolean | undefined
  draftRestored?: boolean | undefined
  retryPayload?: {
    text: string
    attachments: FloatingAttachmentItem[]
  } | undefined
  attachments?: FloatingTurnAttachmentBadge[] | undefined
  pendingScreenshot?: DesktopPendingScreenshotAction | undefined
  screenshotResolved?: string | undefined
}

export interface FloatingTurnErrorDisplay {
  title: string
  message: string
  suggestModelSettings: boolean
  canRetry: boolean
  suggestOpenMainChat: boolean
}

const MODEL_SETTINGS_ERROR_CODES = new Set([
  'arko-images-unavailable',
  'arko-image-continuation-unavailable',
  'arko-model-route-invalid',
  'arkme-code-1102',
  'arkme-code-1202',
  'arkme-code-1206',
  'image_input_unsupported',
  'model_image_unsupported',
  'model_capability_unsupported',
  'user_model_incompatible',
])

// Errors thrown AFTER the server may have already accepted and persisted the user turn
// (e.g. SSE stream dropped mid-reply). Never attach a raw arko.ask retryPayload or restore
// the composer for these codes, to avoid duplicating already-persisted user messages.
const POST_ACCEPTANCE_UNCERTAIN_ERROR_CODES = new Set([
  'arko-stream-network-error',
  'arko-stream-empty',
  'arko-stream-cancelled',
])

export function isComposerMatchingSnapshot(
  currentDraft: string,
  currentAttachments: ReadonlyArray<{ fileRef?: string | undefined }>,
  sentText: string,
  sentAttachments: ReadonlyArray<{ fileRef?: string | undefined }>,
): boolean {
  if (currentDraft.trim() !== sentText.trim()) return false
  if (currentAttachments.length !== sentAttachments.length) return false
  const normalizeRefs = (items: ReadonlyArray<{ fileRef?: string | undefined }>) =>
    items.map(item => String(item.fileRef ?? '')).sort()
  const currentRefs = normalizeRefs(currentAttachments)
  const sentRefs = normalizeRefs(sentAttachments)
  return currentRefs.every((ref, idx) => ref === sentRefs[idx])
}

export function shouldRestoreComposerAfterFailedSend(params: {
  clearedComposer: boolean
  currentDraft: string
  currentAttachmentsCount: number
  sentText: string
  sentAttachmentsCount: number
}): boolean {
  return (
    params.clearedComposer
    && params.currentDraft.trim() === ''
    && params.currentAttachmentsCount === 0
    && (params.sentText !== '' || params.sentAttachmentsCount > 0)
  )
}

export function shouldRevokeAttachmentPreviewUrl(
  previewUrl: string | undefined,
  turns: ReadonlyArray<{ attachments?: ReadonlyArray<{ previewUrl?: string | undefined }> | undefined }>,
): boolean {
  if (!previewUrl) return false
  return !turns.some(t => t.attachments?.some(a => a.previewUrl === previewUrl))
}

export function clearStaleRetryPayloads<T extends { retryPayload?: unknown; draftRestored?: boolean | undefined }>(
  turns: ReadonlyArray<T>,
): T[] {
  let changed = false
  const next = turns.map(turn => {
    if (turn.retryPayload === undefined && !turn.draftRestored) return turn
    changed = true
    return { ...turn, retryPayload: undefined, draftRestored: undefined }
  })
  return changed ? next : [...turns]
}

export function formatFloatingArkoError(
  error: unknown,
  options: { hasImages?: boolean } = {},
): FloatingTurnErrorDisplay {
  const hasImages = options.hasImages === true
  let code = ''
  let rawMessage = ''
  if (error instanceof ArkmeClientError) {
    code = String(error.body?.code || '').trim()
    rawMessage = String(error.body?.message || error.message || '').trim()
  } else if (error && typeof error === 'object') {
    const rec = error as { code?: unknown; message?: unknown; body?: { code?: unknown; message?: unknown } }
    code = String(rec.body?.code ?? rec.code ?? '').trim()
    rawMessage = String(rec.body?.message ?? rec.message ?? '').trim()
  } else if (typeof error === 'string') {
    rawMessage = error.trim()
  }

  const isPostAcceptanceUncertain = POST_ACCEPTANCE_UNCERTAIN_ERROR_CODES.has(code)
  const canRetry = code !== 'arko-account-changed' && !isPostAcceptanceUncertain
  const isBareInvalidParam = rawMessage === '参数错误' || (code === 'arkme-code-1001' && (rawMessage === '' || rawMessage === '参数错误'))

  if (isBareInvalidParam) {
    return hasImages
      ? {
          title: '图片未能发送成功',
          message: '图片发送未通过校验（可能是当前模型暂不支持识图，或图片格式/大小超出限制）。请检查模型设置或更换图片后重试。',
          suggestModelSettings: true,
          canRetry,
          suggestOpenMainChat: false,
        }
      : {
          title: '发送未成功',
          message: '请求参数校验未通过，请刷新页面后重试。',
          suggestModelSettings: false,
          canRetry,
          suggestOpenMainChat: false,
        }
  }

  const baseMessage = rawMessage || (hasImages ? '图片发送失败，请稍后重试' : '发送失败，请稍后重试')
  const message = isPostAcceptanceUncertain
    ? `${baseMessage}（消息可能已发送到主对话，请前往「完整对话 ↗」确认，避免重复发送）`
    : baseMessage
  const mentionsModelCapability = /不支持图片|不支持识图|暂不支持识图|图片能力|切换.*模型|模型暂不满足|模型暂不可用|重新选择.*模型|does not support images?|image input (?:is )?not supported|vision (?:is )?not supported|unsupported model|model (?:is )?unavailable/i.test(message)
  const suggestModelSettings = MODEL_SETTINGS_ERROR_CODES.has(code) || mentionsModelCapability
  const title = suggestModelSettings && hasImages
    ? '当前模型暂不支持识图'
    : hasImages
      ? '图片未能发送成功'
      : '发送未成功'

  return { title, message, suggestModelSettings, canRetry, suggestOpenMainChat: isPostAcceptanceUncertain }
}

const ARKO_FILE_EXT_MIME_MAP: Record<string, string> = {
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

function resolveAttachmentMimeType(file: File): string {
  const raw = (file.type || '').trim().toLowerCase()
  if (raw && raw !== 'application/octet-stream') return raw
  const ext = (file.name || '').trim().toLowerCase().split('.').pop() || ''
  return ARKO_FILE_EXT_MIME_MAP[ext] || raw || 'application/octet-stream'
}

function isSupportedArkoImageMime(mime: string): boolean {
  return ARKO_IMAGE_MIME_TYPES.some(allowed => allowed === mime.toLowerCase())
}

function formatAttachmentBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function normalizePastedFileName(file: File, mime: string): string {
  const trimmed = (file.name || '').trim()
  if (trimmed && trimmed.toLowerCase() !== 'image.png' && trimmed.toLowerCase() !== 'blob') {
    return trimmed
  }
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'png'
  return `screenshot-${Date.now()}.${ext}`
}

export const ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX = 84
export const ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX = 48
export const ARKO_COMPOSER_MIN_HEIGHT_PX = 34
export const ARKO_COMPOSER_MAX_HEIGHT_PX = 112
export const ARKO_DRAWER_DRAG_THRESHOLD_PX = 4

export const QUICK_WINDOW_ROOT_STYLE: CSSProperties = {
  position: 'fixed',
  inset: 0,
  width: '100%',
  height: '100%',
  overflow: 'hidden',
}

export interface FloatingDrawerRect {
  left: number
  top: number
  width: number
  height: number
}

export function computeComposerTextareaLayout(
  scrollHeight: number,
  hasValue: boolean,
  minHeight = ARKO_COMPOSER_MIN_HEIGHT_PX,
  maxHeight = ARKO_COMPOSER_MAX_HEIGHT_PX,
): { height: number; overflowY: 'hidden' | 'auto' } {
  if (!hasValue) {
    return { height: minHeight, overflowY: 'hidden' }
  }
  const raw = Number.isFinite(scrollHeight) ? Math.ceil(scrollHeight) : minHeight
  const height = Math.max(minHeight, Math.min(maxHeight, raw))
  return {
    height,
    overflowY: raw > maxHeight ? 'auto' : 'hidden',
  }
}

const FLOATING_DRAG_EXCLUSION_SELECTOR =
  'button, a, input, textarea, select, label, summary, [role="button"], [role="menuitem"], [role="tab"], [contenteditable]:not([contenteditable="false"]), [data-arko-resize-handle], [data-arko-no-drag]'

export function isInteractiveDragExclusionTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { closest?: (selector: string) => Element | null }
  if (typeof el.closest !== 'function') return false
  return el.closest(FLOATING_DRAG_EXCLUSION_SELECTOR) !== null
}

export function clampFloatingDrawerRect(input: {
  left: number
  top: number
  width: number
  height: number
  surface: 'main' | 'miniapp'
  availW: number
  availH: number
}): FloatingDrawerRect {
  const isMiniApp = input.surface === 'miniapp'
  const marginX = 12
  const bottomMargin = 16
  const topSafeInset = isMiniApp ? ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX : ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX
  const safeAvailW = Number.isFinite(input.availW) && input.availW > 0 ? input.availW : (isMiniApp ? 430 : 1280)
  const safeAvailH = Number.isFinite(input.availH) && input.availH > 0 ? input.availH : (isMiniApp ? 720 : 800)

  const minW = isMiniApp ? 300 : 320
  const maxWCap = isMiniApp ? 780 : 960
  const availMaxW = Math.max(240, Math.min(maxWCap, safeAvailW - marginX * 2))
  const effMinW = Math.min(minW, availMaxW)
  const width = Math.round(Math.max(effMinW, Math.min(availMaxW, input.width)))

  const minH = isMiniApp ? 340 : 380
  const availMaxH = Math.max(180, safeAvailH - topSafeInset - bottomMargin)
  const effMinH = Math.min(minH, availMaxH)
  const height = Math.round(Math.max(effMinH, Math.min(availMaxH, input.height)))

  const maxLeft = Math.max(marginX, safeAvailW - width - marginX)
  const left = Math.round(Math.max(marginX, Math.min(maxLeft, input.left)))

  const maxTop = Math.max(topSafeInset, safeAvailH - height - bottomMargin)
  const top = Math.round(Math.max(topSafeInset, Math.min(maxTop, input.top)))

  return { left, top, width, height }
}

export function resolveFloatingDrawerGeometry(input: {
  surface: 'main' | 'miniapp'
  orbRight: boolean
  availW: number
  availH: number
  drawerSize: { width: number; height: number } | null
  drawerPos: { left: number; top: number } | null
}): FloatingDrawerRect {
  const isMiniApp = input.surface === 'miniapp'
  const topSafeInset = isMiniApp ? ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX : ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX
  const defaultW = isMiniApp ? Math.min(370, Math.max(240, input.availW - 24)) : 410
  const defaultH = isMiniApp ? Math.min(520, Math.max(180, input.availH - topSafeInset - 16)) : 580
  const requestedW = input.drawerSize ? input.drawerSize.width : defaultW
  const requestedH = input.drawerSize ? input.drawerSize.height : defaultH
  const initialClamped = clampFloatingDrawerRect({
    left: 16,
    top: topSafeInset,
    width: requestedW,
    height: requestedH,
    surface: input.surface,
    availW: input.availW,
    availH: input.availH,
  })
  const defaultLeft = input.orbRight ? input.availW - initialClamped.width - 16 : 16
  const defaultTop = input.availH - initialClamped.height - 16
  return clampFloatingDrawerRect({
    left: input.drawerPos ? input.drawerPos.left : defaultLeft,
    top: input.drawerPos ? input.drawerPos.top : defaultTop,
    width: initialClamped.width,
    height: initialClamped.height,
    surface: input.surface,
    availW: input.availW,
    availH: input.availH,
  })
}

function loadStoredDrawerSize(surface: 'main' | 'miniapp' | 'quick-window'): { width: number; height: number } | null {
  if (surface === 'quick-window' || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(`arkme:arko-float:size:v1:${surface}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown }
    if (typeof parsed.width === 'number' && typeof parsed.height === 'number' && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
      return { width: Math.round(parsed.width), height: Math.round(parsed.height) }
    }
  } catch {
    // ignore storage errors
  }
  return null
}

function saveStoredDrawerSize(surface: 'main' | 'miniapp' | 'quick-window', size: { width: number; height: number } | null): void {
  if (surface === 'quick-window' || typeof window === 'undefined') return
  try {
    const key = `arkme:arko-float:size:v1:${surface}`
    if (!size) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) }))
  } catch {
    // ignore storage errors
  }
}

interface DesktopTaskMeta {
  share_code: string
  owner_type?: string
  context_mounted?: boolean
  title: string
  goal_brief?: string
  audience_policy?: string
}

interface DesktopTaskProgressItem {
  objective_id: string
  label: string
  kind: string
  required: boolean
  status: string
}

interface DesktopTaskConfirmationCard {
  confirm_hash: string
  title?: string
  items: Array<{
    objective_id: string
    label: string
    display_value?: string
    value?: { text?: string; number?: number; selected_options?: string[]; image_urls?: string[]; committed?: boolean }
    private_to_owner?: boolean
  }>
}

interface DesktopTaskSessionState {
  definition: {
    definition_uid: string
    version: number
    owner_type?: string
    share_code?: string
    context_mounted?: boolean
    title: string
    goal_brief?: string
    disable_memory_save?: boolean
  }
  instance: {
    instance_uid: string
    version: number
    status: string
    respondent_mode: 'host_user' | 'host_isolated' | 'guest'
  }
  progress: DesktopTaskProgressItem[]
  privacy_bar: {
    respondent_mode: 'host_user' | 'host_isolated' | 'guest'
    can_toggle_isolation: boolean
    label: string
  }
  messages?: Array<{ message_id?: string; role: 'user' | 'assistant'; content: string }> | undefined
  pending_confirmation?: DesktopTaskConfirmationCard | undefined
  resumed?: boolean | undefined
}

interface DesktopTaskSubmitResponse {
  instance: DesktopTaskSessionState['instance']
  progress: DesktopTaskProgressItem[]
  submission_uid?: string
  verdict?: string
  reason?: string
  summary_card?: { headline?: string }
}

interface DesktopPendingTaskLinkPreview {
  links: DesktopExtractedTaskFormLink[]
  selectedCode: string
  hasExtraText: boolean
  rawDraft: string
  meta: DesktopTaskMeta | null
  loadingMeta: boolean
  metaError?: string | undefined
}

function formatDesktopTaskFieldValue(val?: { text?: string; number?: number; selected_options?: string[]; image_urls?: string[]; committed?: boolean }): string {
  if (!val) return ''
  const parts: string[] = []
  if (val.text && val.text.trim()) parts.push(val.text.trim())
  if (typeof val.number === 'number' && Number.isFinite(val.number)) parts.push(String(val.number))
  if (Array.isArray(val.selected_options) && val.selected_options.length > 0) parts.push(val.selected_options.join('、'))
  if (Array.isArray(val.image_urls) && val.image_urls.length > 0) parts.push(`[图片×${val.image_urls.length}]`)
  if (typeof val.committed === 'boolean') parts.push(val.committed ? '已同意' : '未同意')
  return parts.join(' | ')
}

function countDesktopRequiredProgress(progress: DesktopTaskProgressItem[]): { filled: number; total: number; ready: boolean } {
  let filled = 0
  let total = 0
  for (const item of progress || []) {
    if (!item.required) continue
    total += 1
    if (item.status === 'DRAFT' || item.status === 'PASSED' || item.status === 'AUTO_PASSED') filled += 1
  }
  return { filled, total, ready: filled >= total }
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

export function buildDesktopCompanionScreenContext(input: {
  surface: 'main' | 'miniapp' | 'quick-window'
  webMode: boolean
  mode?: string | undefined
  title?: string | undefined
  targetId?: string | undefined
  targetName?: string | undefined
  pageId?: string | undefined
  route?: string | undefined
  renderMode?: 'dom' | 'hybrid' | 'canvas_game' | undefined
  summary?: string | undefined
  modalSummary?: string | undefined
  visibleActions?: readonly string[] | undefined
  stateSnapshot?: Record<string, string> | undefined
  semanticCardHint?: string | undefined
  recentSignals?: readonly string[] | undefined
  isPuzzle?: boolean | undefined
}): Record<string, unknown> {
  const domain = input.webMode ? 'web' : 'desktop'
  const route = (input.route || '').trim() || (
    input.surface === 'miniapp'
      ? `/miniapp/${input.targetId || 'unknown'}`
      : input.surface === 'quick-window'
        ? '/desktop/quick-arko'
        : `/desktop/${input.mode || 'workspace'}`
  )
  const pageId = (input.pageId || '').trim() || (
    input.surface === 'miniapp'
      ? `desktop:miniapp:${input.targetId || 'unknown'}`
      : `${domain}:${input.surface}:${input.mode || 'workspace'}`
  )
  const summary = (input.summary || '').trim() || (
    input.surface === 'miniapp'
      ? `正在桌面端使用即我小程序「${input.targetName || input.title || '小程序'}」`
      : input.surface === 'quick-window'
        ? '通过桌面端全局快捷键唤起的 Arko 随身快捷窗'
        : `正在使用即我客户端（当前模块：${input.mode || '工作区'}）`
  )
  const visibleActions = (input.visibleActions ?? []).filter((a) => typeof a === 'string' && a.trim() !== '').slice(0, 24)
  const recentSignals = (input.recentSignals ?? []).filter((s) => typeof s === 'string' && s.trim() !== '').slice(0, 8)
  const modalSummary = (input.modalSummary || '').trim()
  const semanticCardHint = (input.semanticCardHint || '').trim()
  return {
    domain,
    target_id: input.targetId || input.surface,
    target_name: input.targetName || input.title || '即我客户端',
    page_id: pageId,
    route,
    title: input.title || input.targetName || '即我客户端',
    render_mode: input.renderMode || (input.surface === 'miniapp' ? 'hybrid' : 'dom'),
    screen_summary: summary,
    ...(modalSummary ? { modal_summary: modalSummary } : {}),
    ...(visibleActions.length > 0 ? { visible_actions: visibleActions } : {}),
    ...(input.stateSnapshot && Object.keys(input.stateSnapshot).length > 0
      ? { state_snapshot: input.stateSnapshot }
      : {}),
    ...(semanticCardHint ? { semantic_card_hint: semanticCardHint } : {}),
    ...(recentSignals.length > 0 ? { recent_signals: recentSignals } : {}),
    ...(input.isPuzzle === true ? { is_puzzle: true } : {}),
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
          const imgBlob = await (await fetch(capture.dataUrl)).blob()
          const sdk = createArkmeSdk()
          const staged = await sdk.stageFile(imgBlob, {
            fileName,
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
  /** Optional async pre-send context resolver (e.g. bounded on-demand MiniApp DOM probe + signal ring). */
  resolveContextBeforeSend?: ((context: { signal: AbortSignal }) => Promise<{
    screenContext?: Record<string, unknown> | undefined
    dropTargetContext?: boolean | undefined
    suppressed?: boolean | undefined
  }>) | undefined
  /** Host-triggered task/form mount request (e.g. miniapp mp.ui.openTaskForm). */
  pendingTaskMount?: { shareCode: string; nonce: number; fallbackUrl?: string } | undefined
  /** Reports live mount eligibility (auth + server eligible + unsuppressed) back to host shells. */
  onEligibilityChange?: ((eligible: boolean) => void) | undefined
  /** Callback reporting async outcome of a host-initiated `pendingTaskMount` so the host can reply/fallback accurately. */
  onTaskMountResult?: ((nonce: number, ok: boolean, fallbackUrl?: string, errorMessage?: string) => void) | undefined
}

export function ArkmeFloatingArkoCompanion({
  surface,
  suppressed = false,
  contextMeta,
  resolveContextBeforeSend,
  pendingTaskMount,
  onEligibilityChange,
  onTaskMountResult,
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
  const thinking = useArkoThinkingMode(accountKey || undefined, userId)

  useEffect(() => {
    arkmeArkoProfileStore.activateUser(userId)
    if (!userId || !accountKey) return
    const current = arkmeArkoProfileStore.getSnapshot()
    if (current.userId === userId && current.profile !== undefined) return
    const controller = new AbortController()
    void callArkme<ArkmeArkoProfile>('arko.profile', undefined, controller.signal)
      .then(profile => {
        if (!controller.signal.aborted) arkmeArkoProfileStore.setProfile(userId, profile)
      })
      .catch(() => undefined)
    return () => { controller.abort() }
  }, [accountKey, userId])

  const [eligible, setEligible] = useState(true)
  const [panelOpen, setPanelOpen] = useState(surface === 'quick-window')
  const [userHidden, setUserHidden] = useState(false)
  const [captureHiding, setCaptureHiding] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [turns, setTurns] = useState<FloatingChatTurn[]>([])
  const [orbRight, setOrbRight] = useState(true)
  const [orbRatio, setOrbRatio] = useState(0.74)
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null)
  const [shortcutLabel, setShortcutLabel] = useState<string>('')
  const [drawerSize, setDrawerSize] = useState<{ width: number; height: number } | null>(() => loadStoredDrawerSize(surface))
  const [drawerPos, setDrawerPos] = useState<{ left: number; top: number } | null>(null)
  const [drawerDragging, setDrawerDragging] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [viewportTick, setViewportTick] = useState(0)
  const [miniAppContainerSize, setMiniAppContainerSize] = useState<{ width: number; height: number } | null>(null)
  const [attachments, setAttachments] = useState<FloatingAttachmentItem[]>([])
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null)
  const [dragHovering, setDragHovering] = useState(false)

  // Isolated Task / Form Mount state
  const [taskPhase, setTaskPhase] = useState<'unmounted' | 'loading' | 'mounted' | 'exiting' | 'error'>('unmounted')
  const [taskState, setTaskState] = useState<DesktopTaskSessionState | null>(null)
  const [taskTurns, setTaskTurns] = useState<FloatingChatTurn[]>([])
  const [taskSending, setTaskSending] = useState(false)
  const [taskError, setTaskError] = useState<string | null>(null)
  const [taskExpanded, setTaskExpanded] = useState(false)
  const [taskTogglingPrivacy, setTaskTogglingPrivacy] = useState(false)
  const [taskPreparingConfirm, setTaskPreparingConfirm] = useState(false)
  const [taskSubmitting, setTaskSubmitting] = useState(false)
  const [taskSaveToMemory, setTaskSaveToMemory] = useState(false)
  const [taskSubmitResult, setTaskSubmitResult] = useState<DesktopTaskSubmitResponse | null>(null)
  const [pendingLinkPreview, setPendingLinkPreview] = useState<DesktopPendingTaskLinkPreview | null>(null)
  const [taskNotice, setTaskNotice] = useState<string | null>(null)

  const accountKeyRef = useRef(accountKey)
  const sendingRef = useRef(false)
  const turnSeqRef = useRef(0)
  const mountEpochRef = useRef(0)
  const previewSeqRef = useRef(0)
  const taskSendingRef = useRef(false)
  const lastHandledMountNonceRef = useRef(0)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastEligibilityCheckRef = useRef(0)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  const attachmentsRef = useRef<FloatingAttachmentItem[]>(attachments)
  attachmentsRef.current = attachments
  const draftRef = useRef(draft)
  draftRef.current = draft
  const turnsRef = useRef<FloatingChatTurn[]>(turns)
  turnsRef.current = turns
  const activeRunAbortRef = useRef<AbortController | null>(null)
  const desktopTaskAbortRef = useRef<AbortController | null>(null)
  const latestDrawerSizeRef = useRef<{ width: number; height: number } | null>(drawerSize)
  latestDrawerSizeRef.current = drawerSize
  const interactionModeRef = useRef<'idle' | 'pending-drag' | 'dragging' | 'resizing'>('idle')
  const dragRafRef = useRef<number | null>(null)
  const pendingDragPosRef = useRef<{ left: number; top: number } | null>(null)
  const windowDragCleanupRef = useRef<(() => void) | null>(null)
  const drawerDragStateRef = useRef<{
    id: number
    startX: number
    startY: number
    startLeft: number
    startTop: number
    width: number
    height: number
  } | null>(null)
  const pointerRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const resizeStateRef = useRef<{
    id: number
    edges: { horizontal: 'left' | 'right' | null; top: boolean }
    startX: number
    startY: number
    startLeft: number
    startTop: number
    startW: number
    startH: number
    hadCustomPos: boolean
  } | null>(null)

  const clearAttachments = useCallback((preservedUrls?: ReadonlySet<string>) => {
    const current = attachmentsRef.current
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      current.forEach(item => {
        if (
          item.previewUrl
          && !preservedUrls?.has(item.previewUrl)
          && shouldRevokeAttachmentPreviewUrl(item.previewUrl, turnsRef.current)
        ) {
          URL.revokeObjectURL(item.previewUrl)
        }
      })
    }
    attachmentsRef.current = []
    setAttachments([])
    setAttachmentNotice(null)
  }, [])

  // Revoke any retained object URLs, cancel pending drag rAF, and abort active run polling on unmount
  useEffect(() => {
    return () => {
      windowDragCleanupRef.current?.()
      windowDragCleanupRef.current = null
      if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      pendingDragPosRef.current = null
      drawerDragStateRef.current = null
      resizeStateRef.current = null
      interactionModeRef.current = 'idle'
      activeRunAbortRef.current?.abort()
      desktopTaskAbortRef.current?.abort()
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        attachmentsRef.current.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl) })
        turnsRef.current.forEach(t => t.attachments?.forEach(a => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl) }))
      }
    }
  }, [])

  const isCompanionMounted = isAuthenticated && !suppressed && eligible

  // Reset active drag/resize gestures & transient lightbox flag when panel closes or companion temporarily unmounts
  useEffect(() => {
    if (!panelOpen || !isCompanionMounted) {
      windowDragCleanupRef.current?.()
      windowDragCleanupRef.current = null
      if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      pendingDragPosRef.current = null
      drawerDragStateRef.current = null
      resizeStateRef.current = null
      interactionModeRef.current = 'idle'
      setDrawerDragging(false)
      setResizing(false)
      setLightboxOpen(false)
    }
  }, [panelOpen, isCompanionMounted])

  // Synchronously measure miniapp container on open/restore/resize so Frame 1 never inherits outer viewport dimensions
  useIsomorphicLayoutEffect(() => {
    if (surface !== 'miniapp' || !panelOpen || !isCompanionMounted) return
    const parentEl = drawerRef.current?.offsetParent as HTMLElement | null
    if (!parentEl) return
    const syncParentSize = () => {
      const w = parentEl.clientWidth
      const h = parentEl.clientHeight
      if (w > 0 && h > 0) {
        setMiniAppContainerSize(prev => (prev && prev.width === w && prev.height === h ? prev : { width: w, height: h }))
      }
    }
    syncParentSize()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(syncParentSize)
    ro.observe(parentEl)
    return () => ro.disconnect()
  }, [surface, panelOpen, isCompanionMounted])

  // Keep custom drawer size & position within viewport bounds when window resizes
  useEffect(() => {
    if (surface === 'quick-window' || typeof window === 'undefined') return
    const onResize = () => setViewportTick(t => t + 1)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [surface])

  // Auto-size composer textarea cleanly across draft updates, visibility restores, width resizes, and attachment changes
  const syncComposerTextareaHeight = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    const hasValue = el.value.length > 0
    if (!hasValue) {
      const layout = computeComposerTextareaLayout(ARKO_COMPOSER_MIN_HEIGHT_PX, false)
      el.style.height = `${layout.height}px`
      el.style.overflowY = layout.overflowY
      return
    }
    el.style.height = '0px'
    const borderVertical = Math.max(0, el.offsetHeight - el.clientHeight)
    const layout = computeComposerTextareaLayout(el.scrollHeight + borderVertical, true)
    el.style.height = `${layout.height}px`
    el.style.overflowY = layout.overflowY
  }, [])

  useIsomorphicLayoutEffect(() => {
    if (!panelOpen || !isCompanionMounted) return
    syncComposerTextareaHeight()
  }, [draft, panelOpen, taskPhase, attachments.length, isCompanionMounted, syncComposerTextareaHeight])

  useEffect(() => {
    if (!panelOpen || !isCompanionMounted) return
    const el = inputRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      syncComposerTextareaHeight()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [panelOpen, isCompanionMounted, syncComposerTextareaHeight])

  // Immediately clear turns, staged attachments & task mount on account change or logout
  useEffect(() => {
    if (accountKeyRef.current !== accountKey) {
      accountKeyRef.current = accountKey
      activeRunAbortRef.current?.abort()
      activeRunAbortRef.current = null
      desktopTaskAbortRef.current?.abort()
      desktopTaskAbortRef.current = null
      sendingRef.current = false
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        turnsRef.current.forEach(t => t.attachments?.forEach(a => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl) }))
      }
      turnsRef.current = []
      mountEpochRef.current += 1
      previewSeqRef.current += 1
      taskSendingRef.current = false
      setTurns([])
      clearAttachments()
      setSending(false)
      setTaskPhase('unmounted')
      setTaskState(null)
      setTaskTurns([])
      setTaskSending(false)
      setTaskError(null)
      setTaskExpanded(false)
      setTaskTogglingPrivacy(false)
      setTaskPreparingConfirm(false)
      setTaskSubmitting(false)
      setTaskSubmitResult(null)
      setPendingLinkPreview(null)
      setDrawerPos(null)
      setLightboxOpen(false)
      if (surface !== 'quick-window') setPanelOpen(false)
    }
  }, [accountKey, clearAttachments, surface])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    onEligibilityChange?.(isAuthenticated && eligible && !suppressed)
  }, [eligible, isAuthenticated, onEligibilityChange, suppressed])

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
  }, [turns, taskTurns, taskState?.pending_confirmation, taskSubmitResult, panelOpen])

  const showDesktopTaskNotice = useCallback((msg: string) => {
    setTaskNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => {
      setTaskNotice(null)
      noticeTimerRef.current = null
    }, 3200)
  }, [])

  const loadDesktopPreviewMeta = useCallback(async (code: string, seq: number) => {
    try {
      const meta = await callArkme<DesktopTaskMeta>('arko.task.session', {
        action: 'meta',
        shareCode: code,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (previewSeqRef.current !== seq) return
      setPendingLinkPreview(prev => prev && prev.selectedCode === code ? { ...prev, meta, loadingMeta: false, metaError: undefined } : prev)
    } catch (error) {
      if (previewSeqRef.current !== seq) return
      setPendingLinkPreview(prev => prev && prev.selectedCode === code ? {
        ...prev,
        meta: null,
        loadingMeta: false,
        metaError: error instanceof Error ? error.message : tr('未找到该表单或已暂停访问'),
      } : prev)
    }
  }, [userId])

  const openDesktopLinkPreview = useCallback((extracted: DesktopTaskFormLinkExtraction, rawDraft: string) => {
    if (extracted.links.length === 0) return
    const first = extracted.links[0]!.code
    const seq = ++previewSeqRef.current
    setPendingLinkPreview({
      links: extracted.links,
      selectedCode: first,
      hasExtraText: extracted.hasExtraText,
      rawDraft,
      meta: null,
      loadingMeta: true,
    })
    void loadDesktopPreviewMeta(first, seq)
  }, [loadDesktopPreviewMeta])

  const mountDesktopTaskByCode = useCallback(async (
    code: string,
    forceRestart = false,
    hostMount?: { nonce: number; fallbackUrl?: string },
  ) => {
    const trimmed = code.trim()
    if (!isValidDesktopTaskShareCode(trimmed) || !isAuthenticated) {
      if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '当前无法在浮窗中加载该表单')
      return
    }
    const owner = accountKeyRef.current
    const prev = taskState
    const prevShouldDefer = Boolean(
      prev &&
      (prev.instance.status === 'COLLECTING' || prev.instance.status === 'AWAITING_CONFIRM') &&
      (forceRestart || (prev.definition.share_code || '').trim() !== trimmed),
    )

    const epoch = ++mountEpochRef.current
    taskSendingRef.current = false
    setTaskSending(false)
    setTaskTogglingPrivacy(false)
    setTaskPreparingConfirm(false)
    setTaskSubmitting(false)
    setTaskPhase('loading')
    setTaskError(null)
    setTaskSubmitResult(null)
    setTaskExpanded(false)
    setPendingLinkPreview(null)
    setPanelOpen(true)
    setUserHidden(false)

    try {
      let state = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'startByCode',
        shareCode: trimmed,
        ...(forceRestart ? { forceRestart: true } : {}),
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
        if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
        return
      }
      if (state.resumed && (!state.messages || state.messages.length === 0)) {
        const detailed = await callArkme<DesktopTaskSessionState>('arko.task.session', {
          action: 'detail',
          instanceUid: state.instance.instance_uid,
          includeMessages: true,
          ...(userId ? { expectedUserId: userId } : {}),
        }).catch(() => state)
        if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
          if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
          return
        }
        state = { ...detailed, messages: detailed.messages && detailed.messages.length > 0 ? detailed.messages : state.messages }
      }
      if (prevShouldDefer && prev && prev.instance.instance_uid !== state.instance.instance_uid) {
        void (async () => {
          try {
            await callArkme('arko.task.session', {
              action: 'defer',
              instanceUid: prev.instance.instance_uid,
              expectedVersion: prev.instance.version,
              ...(userId ? { expectedUserId: userId } : {}),
            })
          } catch {
            try {
              const latestPrev = await callArkme<DesktopTaskSessionState>('arko.task.session', {
                action: 'detail',
                instanceUid: prev.instance.instance_uid,
                includeMessages: false,
                ...(userId ? { expectedUserId: userId } : {}),
              })
              if (latestPrev.instance.status === 'COLLECTING' || latestPrev.instance.status === 'AWAITING_CONFIRM') {
                await callArkme('arko.task.session', {
                  action: 'defer',
                  instanceUid: latestPrev.instance.instance_uid,
                  expectedVersion: latestPrev.instance.version,
                  ...(userId ? { expectedUserId: userId } : {}),
                })
              }
            } catch {
              showDesktopTaskNotice(tr('上一份表单草稿暂存未确认，可稍后通过原链接继续'))
            }
          }
        })()
      }
      setTaskState(state)
      setTaskTurns((state.messages || []).map((m, idx) => ({
        id: m.message_id || `dt-${idx}-${m.role}`,
        role: m.role,
        content: m.content,
        status: 'completed',
      })))
      setTaskSaveToMemory(!state.definition.disable_memory_save && state.privacy_bar.respondent_mode !== 'host_isolated')
      setTaskPhase('mounted')
      setDraft('')
      if (hostMount) onTaskMountResult?.(hostMount.nonce, true, hostMount.fallbackUrl)
      setTimeout(() => inputRef.current?.focus(), 40)
    } catch (error) {
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
        if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
        return
      }
      const errMsg = error instanceof Error ? error.message : tr('加载任务表单失败，请稍后重试')
      setTaskPhase('error')
      setTaskError(errMsg)
      if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, errMsg)
    }
  }, [isAuthenticated, onTaskMountResult, showDesktopTaskNotice, taskState, userId])

  // Host-initiated mount (e.g. miniapp mp.ui.openTaskForm)
  useEffect(() => {
    if (!pendingTaskMount?.shareCode || pendingTaskMount.nonce === lastHandledMountNonceRef.current) return
    lastHandledMountNonceRef.current = pendingTaskMount.nonce
    if (
      !isAuthenticated ||
      suppressed ||
      !eligible ||
      taskPhase === 'exiting' ||
      !isValidDesktopTaskShareCode(pendingTaskMount.shareCode)
    ) {
      onTaskMountResult?.(pendingTaskMount.nonce, false, pendingTaskMount.fallbackUrl, '当前浮窗不可挂载')
      return
    }
    void mountDesktopTaskByCode(pendingTaskMount.shareCode, false, {
      nonce: pendingTaskMount.nonce,
      ...(pendingTaskMount.fallbackUrl ? { fallbackUrl: pendingTaskMount.fallbackUrl } : {}),
    })
  }, [eligible, isAuthenticated, mountDesktopTaskByCode, onTaskMountResult, pendingTaskMount, suppressed, taskPhase])

  const handleExitDesktopTask = useCallback(async () => {
    const cur = taskState
    const isActiveDraft = Boolean(cur && (cur.instance.status === 'COLLECTING' || cur.instance.status === 'AWAITING_CONFIRM'))
    const exitEpoch = ++mountEpochRef.current
    const exitOwner = accountKeyRef.current
    desktopTaskAbortRef.current?.abort()
    desktopTaskAbortRef.current = null
    setTaskPhase('exiting')
    previewSeqRef.current += 1
    setPendingLinkPreview(null)
    taskSendingRef.current = false
    setTaskSending(false)
    setTaskTogglingPrivacy(false)
    setTaskPreparingConfirm(false)
    setTaskSubmitting(false)

    let deferSucceeded = true
    if (isActiveDraft && cur) {
      try {
        await callArkme('arko.task.session', {
          action: 'defer',
          instanceUid: cur.instance.instance_uid,
          expectedVersion: cur.instance.version,
          ...(userId ? { expectedUserId: userId } : {}),
        })
      } catch {
        try {
          const latest = await callArkme<DesktopTaskSessionState>('arko.task.session', {
            action: 'detail',
            instanceUid: cur.instance.instance_uid,
            includeMessages: false,
            ...(userId ? { expectedUserId: userId } : {}),
          })
          if (latest.instance.status === 'COLLECTING' || latest.instance.status === 'AWAITING_CONFIRM') {
            await callArkme('arko.task.session', {
              action: 'defer',
              instanceUid: latest.instance.instance_uid,
              expectedVersion: latest.instance.version,
              ...(userId ? { expectedUserId: userId } : {}),
            })
          }
        } catch {
          deferSucceeded = false
        }
      }
    }

    if (mountEpochRef.current !== exitEpoch || accountKeyRef.current !== exitOwner) return

    setTaskState(null)
    setTaskTurns([])
    setTaskError(null)
    setTaskExpanded(false)
    setTaskSubmitResult(null)
    setTaskPhase('unmounted')
    showDesktopTaskNotice(
      isActiveDraft
        ? deferSucceeded
          ? tr('已暂存草稿，恢复普通 Arko 对话')
          : tr('已返回普通 Arko 对话（草稿同步稍有延迟，可通过原链接恢复）')
        : tr('已退出表单模式，恢复普通 Arko 对话'),
    )
  }, [showDesktopTaskNotice, taskState, userId])

  const handleSendDesktopTaskTurn = useCallback(async (overrideText?: string) => {
    if (!taskState || taskPhase !== 'mounted') return
    if (
      taskSubmitResult ||
      ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status)
    ) {
      return
    }
    const content = (overrideText ?? draft).trim()
    if (!content || taskSendingRef.current) return

    const extracted = extractDesktopTaskFormLinks(content)
    const currentCode = (taskState.definition.share_code || '').trim()
    if (extracted.links.length > 0 && extracted.links.some(l => l.code !== currentCode)) {
      openDesktopLinkPreview(extracted, content)
      return
    }

    const epoch = mountEpochRef.current
    const owner = accountKeyRef.current
    const seq = ++turnSeqRef.current
    const uId = `dtu-${Date.now()}-${seq}`
    const aId = `dta-${Date.now()}-${seq}`
    const controller = new AbortController()
    desktopTaskAbortRef.current = controller
    setDraft('')
    setTaskError(null)
    taskSendingRef.current = true
    setTaskSending(true)
    setTaskTurns(prev => [
      ...prev,
      { id: uId, role: 'user', content, status: 'completed' },
      { id: aId, role: 'assistant', content: '', status: 'streaming' },
    ])

    try {
      const res = await callArkme<{ text?: string; status?: string; errorMessage?: string }>('arko.task.session', {
        action: 'message',
        instanceUid: taskState.instance.instance_uid,
        text: content,
        waitMillis: 55_000,
        ...(userId ? { expectedUserId: userId } : {}),
      }, controller.signal)
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      const needRecoverMessages = res.status === 'stream_timeout' || (res.status !== 'failed' && !(res.text || '').trim())
      const refreshed = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'detail',
        instanceUid: taskState.instance.instance_uid,
        includeMessages: needRecoverMessages,
        ...(userId ? { expectedUserId: userId } : {}),
      }, controller.signal).catch(() => null)
      if (controller.signal.aborted) {
        if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
        setTaskTurns(prev => prev.map(item => item.id === aId ? {
          ...item,
          content: item.content || tr('已停止本次等待，可继续发送消息或返回普通对话。'),
          status: 'completed',
        } : item))
        return
      }
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      if (refreshed) {
        setTaskState(prev => prev ? { ...refreshed, messages: refreshed.messages?.length ? refreshed.messages : prev.messages } : refreshed)
      }
      let resolvedText = (res.text || '').trim()
      if (!resolvedText && needRecoverMessages && refreshed?.messages?.length) {
        const lastMsg = refreshed.messages[refreshed.messages.length - 1]
        if (lastMsg && lastMsg.role === 'assistant' && lastMsg.content.trim()) {
          resolvedText = lastMsg.content.trim()
        }
      }
      const turnFailed = res.status === 'failed' || !resolvedText
      setTaskTurns(prev => prev.map(item => item.id === aId ? {
        ...item,
        content: resolvedText || item.content,
        status: turnFailed ? 'failed' : 'completed',
        errorMessage: turnFailed
          ? (res.errorMessage || tr('回复生成超时或中断，请稍后重试'))
          : res.errorMessage,
      } : item))
    } catch (error) {
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        setTaskTurns(prev => prev.map(item => item.id === aId ? {
          ...item,
          content: item.content || tr('已停止本次等待，可继续发送消息或返回普通对话。'),
          status: 'completed',
        } : item))
        return
      }
      setTaskTurns(prev => prev.map(item => item.id === aId ? {
        ...item,
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : tr('发送失败，请稍后重试'),
      } : item))
    } finally {
      if (desktopTaskAbortRef.current === controller) {
        desktopTaskAbortRef.current = null
      }
      if (mountEpochRef.current === epoch) {
        taskSendingRef.current = false
        setTaskSending(false)
      }
    }
  }, [draft, openDesktopLinkPreview, taskPhase, taskState, taskSubmitResult, userId])

  const handleToggleDesktopPrivacy = useCallback(async () => {
    if (!taskState || taskTogglingPrivacy) return
    const epoch = mountEpochRef.current
    const nextIsolate = taskState.privacy_bar.respondent_mode !== 'host_isolated'
    setTaskTogglingPrivacy(true)
    try {
      const updated = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'privacyIsolate',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        isolate: nextIsolate,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch) return
      setTaskState(prev => prev ? { ...updated, messages: prev.messages } : updated)
      if (nextIsolate) setTaskSaveToMemory(false)
    } catch (error) {
      if (mountEpochRef.current === epoch) {
        setTaskError(error instanceof Error ? error.message : tr('切换隐私模式失败'))
      }
    } finally {
      if (mountEpochRef.current === epoch) setTaskTogglingPrivacy(false)
    }
  }, [taskState, taskTogglingPrivacy, userId])

  const handlePrepareDesktopConfirm = useCallback(async () => {
    if (!taskState || taskPreparingConfirm) return
    const epoch = mountEpochRef.current
    setTaskPreparingConfirm(true)
    setTaskError(null)
    try {
      const res = await callArkme<{ state?: DesktopTaskSessionState; confirmation_card?: DesktopTaskConfirmationCard }>('arko.task.session', {
        action: 'confirmPrepare',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch) return
      const nextState = res.state || taskState
      const card = res.confirmation_card || nextState.pending_confirmation
      setTaskState(prev => ({
        ...nextState,
        messages: prev?.messages,
        pending_confirmation: card,
      }))
      setTaskSaveToMemory(!nextState.definition.disable_memory_save && nextState.privacy_bar.respondent_mode !== 'host_isolated')
    } catch (error) {
      if (mountEpochRef.current === epoch) {
        setTaskError(error instanceof Error ? error.message : tr('生成确认卡失败，请先补齐必填信息'))
      }
    } finally {
      if (mountEpochRef.current === epoch) setTaskPreparingConfirm(false)
    }
  }, [taskPreparingConfirm, taskState, userId])

  const handleSubmitDesktopConfirm = useCallback(async () => {
    if (!taskState?.pending_confirmation || taskSubmitting) return
    const epoch = mountEpochRef.current
    const allowMem = !taskState.definition.disable_memory_save && taskState.privacy_bar.respondent_mode !== 'host_isolated' && taskSaveToMemory
    setTaskSubmitting(true)
    setTaskError(null)
    try {
      const res = await callArkme<DesktopTaskSubmitResponse>('arko.task.session', {
        action: 'confirmSubmit',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        confirmHash: taskState.pending_confirmation.confirm_hash,
        saveToMemory: allowMem,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch) return
      setTaskSubmitResult(res)
      setTaskState(prev => prev ? { ...prev, instance: res.instance, progress: res.progress, pending_confirmation: undefined } : prev)
    } catch (error) {
      if (mountEpochRef.current === epoch) {
        setTaskError(error instanceof Error ? error.message : tr('提交失败，请重试'))
      }
    } finally {
      if (mountEpochRef.current === epoch) setTaskSubmitting(false)
    }
  }, [taskSaveToMemory, taskState, taskSubmitting, userId])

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

  const addAttachmentFiles = useCallback((incoming: readonly File[]) => {
    if (!isAuthenticated || !userId || incoming.length === 0) return
    const activeAccount = accountKeyRef.current
    let nextNotice: string | null = null

    const normalized = incoming.map(rawFile => {
      const mime = resolveAttachmentMimeType(rawFile)
      const isImg = isSupportedArkoImageMime(mime)
      const fileName = isImg ? normalizePastedFileName(rawFile, mime) : (rawFile.name || `file-${Date.now()}`)
      return { rawFile, mime, isImg, fileName }
    })

    const hasImage = normalized.some(n => n.isImg)
    const hasNonImage = normalized.some(n => !n.isImg)
    if (hasImage && hasNonImage) {
      nextNotice = tr('单条消息支持「最多 9 张图片」或「1 个文件」，已优先添加图片，文件请另发一条。')
    }
    const targetKind: 'image' | 'file' = hasImage ? 'image' : 'file'
    const selected = targetKind === 'image'
      ? normalized.filter(n => n.isImg)
      : normalized.filter(n => !n.isImg).slice(0, 1)

    if (targetKind === 'file' && normalized.length > 1) {
      nextNotice = tr('单条消息最多附加 1 个文件，已选择第一个文件。')
    }

    const toStage: Array<{ item: FloatingAttachmentItem; file: File; mime: string }> = []
    for (const entry of selected) {
      if (entry.isImg) {
        if (entry.rawFile.size <= 0 || entry.rawFile.size > ARKO_IMAGE_DRAFT_MAX_BYTES) {
          nextNotice = tr(`图片「${entry.fileName}」为空或超过 20 MB，已跳过。`)
          continue
        }
      } else {
        if (!isAllowedArkoInputFileMime(entry.mime)) {
          nextNotice = tr(`暂不支持「${entry.fileName}」类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）。`)
          continue
        }
        if (entry.rawFile.size <= 0 || entry.rawFile.size > ARKO_INPUT_FILE_MAX_BYTES) {
          nextNotice = tr(`文件「${entry.fileName}」为空或超过 100 MB 限制。`)
          continue
        }
      }
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const previewUrl = entry.isImg && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(entry.rawFile)
        : undefined
      toStage.push({
        file: entry.rawFile,
        mime: entry.mime,
        item: {
          id,
          kind: entry.isImg ? 'image' : 'file',
          fileName: entry.fileName,
          mimeType: entry.mime,
          size: entry.rawFile.size,
          previewUrl,
          state: 'preparing',
        },
      })
    }

    if (toStage.length === 0) {
      setAttachmentNotice(nextNotice)
      return
    }

    // Compute next attachments list synchronously from ref (NEVER inside setState updater, which React 18 can defer)
    const prev = attachmentsRef.current
    const urlsToRevoke: string[] = []
    let acceptedEntries: typeof toStage = []
    let nextList: FloatingAttachmentItem[]

    if (targetKind === 'file') {
      if (prev.length > 0) {
        nextNotice = tr('已切换为文件附件模式（单条消息支持最多 9 张图片或 1 个文件）。')
        prev.forEach(p => { if (p.previewUrl) urlsToRevoke.push(p.previewUrl) })
      }
      acceptedEntries = toStage.slice(0, 1)
      toStage.slice(1).forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
      nextList = acceptedEntries.map(e => e.item)
    } else {
      let base = prev
      if (prev.some(p => p.kind === 'file')) {
        nextNotice = tr('已切换为图片附件模式（单条消息支持最多 9 张图片或 1 个文件）。')
        base = prev.filter(p => p.kind === 'image')
      }
      const remainingSlots = Math.max(0, ARKO_IMAGE_DRAFT_LIMIT - base.length)
      if (remainingSlots <= 0) {
        nextNotice = tr(`最多同时添加 ${ARKO_IMAGE_DRAFT_LIMIT} 张图片。`)
        toStage.forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
        nextList = base
      } else {
        acceptedEntries = toStage.slice(0, remainingSlots)
        if (toStage.length > remainingSlots) {
          nextNotice = tr(`最多同时添加 ${ARKO_IMAGE_DRAFT_LIMIT} 张图片，超出部分已忽略。`)
          toStage.slice(remainingSlots).forEach(e => { if (e.item.previewUrl) urlsToRevoke.push(e.item.previewUrl) })
        }
        nextList = [...base, ...acceptedEntries.map(e => e.item)]
      }
    }

    if (urlsToRevoke.length > 0 && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      urlsToRevoke.forEach(u => {
        if (shouldRevokeAttachmentPreviewUrl(u, turnsRef.current)) {
          URL.revokeObjectURL(u)
        }
      })
    }
    attachmentsRef.current = nextList
    setAttachments(nextList)
    setAttachmentNotice(nextNotice)

    const sdk = createArkmeSdk()
    for (const entry of acceptedEntries) {
      void (async () => {
        try {
          const blobForStage = entry.file.type === entry.mime
            ? entry.file
            : new Blob([entry.file], { type: entry.mime })
          const staged = await sdk.stageFile(blobForStage, {
            fileName: entry.item.fileName,
            expectedUserId: userId,
          })
          if (accountKeyRef.current !== activeAccount) return
          const updatedReady = attachmentsRef.current.map(it => it.id === entry.item.id
            ? { ...it, fileRef: staged.fileRef, state: 'ready' as const, error: undefined }
            : it)
          attachmentsRef.current = updatedReady
          setAttachments(updatedReady)
        } catch (err) {
          if (accountKeyRef.current !== activeAccount) return
          const updatedFailed = attachmentsRef.current.map(it => it.id === entry.item.id
            ? { ...it, state: 'failed' as const, error: err instanceof Error ? err.message : tr('上传暂存失败') }
            : it)
          attachmentsRef.current = updatedFailed
          setAttachments(updatedFailed)
        }
      })()
    }
  }, [isAuthenticated, userId])

  const removeAttachment = useCallback((id: string) => {
    const prev = attachmentsRef.current
    const target = prev.find(p => p.id === id)
    if (
      target?.previewUrl
      && typeof URL !== 'undefined'
      && typeof URL.revokeObjectURL === 'function'
      && shouldRevokeAttachmentPreviewUrl(target.previewUrl, turnsRef.current)
    ) {
      URL.revokeObjectURL(target.previewUrl)
    }
    const next = prev.filter(p => p.id !== id)
    attachmentsRef.current = next
    setAttachments(next)
  }, [])

  const handleComposerPaste = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (taskPhase === 'loading' || taskPhase === 'exiting') return
    if (taskPhase === 'unmounted') {
      const pastedFiles = arkmeClipboardFiles(event.clipboardData)
      if (pastedFiles.length > 0) {
        event.preventDefault()
        addAttachmentFiles(pastedFiles)
        return
      }
    }
    const pasted = event.clipboardData?.getData('text') || ''
    const inputEl = event.currentTarget
    const start = inputEl.selectionStart ?? draft.length
    const end = inputEl.selectionEnd ?? draft.length
    const combined = `${draft.slice(0, start)}${pasted}${draft.slice(end)}`
    const extracted = extractDesktopTaskFormLinks(combined)
    if (extracted.links.length > 0) {
      const curCode = (taskState?.definition.share_code || '').trim()
      if (taskPhase !== 'mounted' || extracted.links.some(l => l.code !== curCode)) {
        openDesktopLinkPreview(extracted, combined)
      }
    }
  }, [addAttachmentFiles, draft, openDesktopLinkPreview, taskPhase, taskState?.definition.share_code])

  const handleDrawerDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault()
      setDragHovering(true)
    }
  }, [])

  const handleDrawerDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragHovering(false)
    }
  }, [])

  const handleDrawerDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    setDragHovering(false)
    const dropped = Array.from(event.dataTransfer?.files ?? [])
    if (dropped.length > 0) {
      event.preventDefault()
      addAttachmentFiles(dropped)
    }
  }, [addAttachmentFiles])

  const handleSend = useCallback(async (overrideText?: string, opts?: { skipLinkDetection?: boolean; retryAttachments?: FloatingAttachmentItem[] }) => {
    if (taskPhase === 'loading' || taskPhase === 'exiting') return
    if (taskPhase === 'mounted') {
      await handleSendDesktopTaskTurn(overrideText)
      return
    }
    const content = (overrideText ?? draft).trim()
    const useOverride = overrideText !== undefined
    const isRetryInvocation = opts?.retryAttachments !== undefined
    const currentAttachments = isRetryInvocation ? opts!.retryAttachments! : attachmentsRef.current
    const readyImages = (useOverride && !isRetryInvocation) ? [] : currentAttachments.filter(a => a.kind === 'image' && a.state === 'ready' && a.fileRef)
    const readyFile = (useOverride && !isRetryInvocation) ? undefined : currentAttachments.find(a => a.kind === 'file' && a.state === 'ready' && a.fileRef)
    const hasPreparing = !useOverride && currentAttachments.some(a => a.state === 'preparing')
    const hasFailed = !useOverride && currentAttachments.some(a => a.state === 'failed')
    if (hasPreparing) {
      setAttachmentNotice(tr('附件正在准备中，请稍候 1 秒再发送…'))
      return
    }
    if (hasFailed) {
      setAttachmentNotice(tr('存在上传失败的附件，请先移除或重新添加后再发送。'))
      return
    }
    if ((!content && readyImages.length === 0 && !readyFile) || sendingRef.current || !isAuthenticated) return
    if (!opts?.skipLinkDetection && content && readyImages.length === 0 && !readyFile) {
      const extracted = extractDesktopTaskFormLinks(content)
      if (extracted.links.length > 0) {
        openDesktopLinkPreview(extracted, content)
        return
      }
    }
    const turnOwner = accountKeyRef.current
    const seq = ++turnSeqRef.current
    const userTurnId = `u-${Date.now()}-${seq}`
    const assistantTurnId = `a-${Date.now()}-${seq}`

    const sentAttachmentsSnapshot: FloatingAttachmentItem[] = [
      ...readyImages,
      ...(readyFile ? [readyFile] : []),
    ]
    const turnBadges: FloatingTurnAttachmentBadge[] = [
      ...readyImages.map(img => ({ kind: 'image' as const, fileName: img.fileName, size: img.size, previewUrl: img.previewUrl })),
      ...(readyFile ? [{ kind: 'file' as const, fileName: readyFile.fileName, size: readyFile.size }] : []),
    ]
    const preservedUrls = new Set(turnBadges.map(b => b.previewUrl).filter((u): u is string => Boolean(u)))
    const imageFileRefs = readyImages.map(img => img.fileRef!)
    const inputFileRef = readyFile?.fileRef

    const sameAsComposer = isComposerMatchingSnapshot(
      draftRef.current,
      attachmentsRef.current,
      content,
      sentAttachmentsSnapshot,
    )
    const clearedComposer = !useOverride || (isRetryInvocation && sameAsComposer)
    if (clearedComposer) {
      draftRef.current = ''
      setDraft('')
      clearAttachments(preservedUrls)
    }
    const controller = new AbortController()
    activeRunAbortRef.current = controller
    sendingRef.current = true
    setSending(true)
    setTurns(prev => [
      ...clearStaleRetryPayloads(prev),
      {
        id: userTurnId,
        role: 'user',
        content,
        status: 'completed',
        ...(turnBadges.length > 0 ? { attachments: turnBadges } : {}),
      },
      { id: assistantTurnId, role: 'assistant', content: '', status: 'streaming' },
    ])

    const finalizeAborted = () => {
      if (accountKeyRef.current !== turnOwner) return
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        status: 'completed',
        content: item.content || tr('已停止本次等待，可前往「完整对话 ↗」查看。'),
      } : item))
    }

    try {
      let outboundScreenContext: Record<string, unknown> | undefined = screenContext
      if (resolveContextBeforeSend) {
        try {
          const resolvedCtx = await resolveContextBeforeSend({ signal: controller.signal })
          if (accountKeyRef.current !== turnOwner) return
          if (controller.signal.aborted) { finalizeAborted(); return }
          if (resolvedCtx?.suppressed || resolvedCtx?.dropTargetContext) {
            outboundScreenContext = undefined
          } else if (resolvedCtx?.screenContext) {
            outboundScreenContext = resolvedCtx.screenContext
          }
        } catch {
          // Probe failure/timeout must never block user message submission.
          outboundScreenContext = screenContext
        }
      }
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text: content,
        waitSeconds: 55,
        ...(userId ? { expectedUserId: userId } : {}),
        ...(imageFileRefs.length > 0 ? { imageFileRefs } : {}),
        ...(inputFileRef ? { inputFileRef } : {}),
        thinkingMode: thinking.mode,
        ...(outboundScreenContext ? { companionScreenContext: outboundScreenContext } : {}),
      }, controller.signal)
      if (accountKeyRef.current !== turnOwner) return
      if (controller.signal.aborted) { finalizeAborted(); return }

      let pendingScreenshot = parseDesktopScreenshotAction(result)
      let finalText = result.text || ''
      let finalStatus: FloatingChatTurn['status'] = pendingScreenshot
        ? 'waiting_action'
        : result.status === 'failed'
          ? 'failed'
          : 'completed'
      let finalError = result.errorMessage
      let finalErrorCode = String(result.run?.errorCode || '').trim()

      const rawRunStatus = (result.run?.status ?? result.status ?? '').trim().toLowerCase()
      const needsRunStatusReconcile =
        !pendingScreenshot
        && Boolean(result.runUid)
        && (
          rawRunStatus === 'waiting_tool'
          || rawRunStatus === 'running'
          || rawRunStatus === 'queued'
          || result.timedOut === true
        )

      if (needsRunStatusReconcile && result.runUid) {
        if (finalText) {
          setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
            ...item,
            content: finalText,
          } : item))
        }
        let settled = false
        for (let attempt = 0; attempt < 30; attempt++) {
          if (accountKeyRef.current !== turnOwner) return
          if (controller.signal.aborted) { finalizeAborted(); return }
          try {
            const runStatus = await callArkme<ArkmeArkoRunStatus>('arko.run.status', {
              sessionId: result.sessionId,
              runUid: result.runUid,
            }, controller.signal)
            if (accountKeyRef.current !== turnOwner) return
            if (controller.signal.aborted) { finalizeAborted(); return }
            const parsedFromStatus = parseDesktopScreenshotActionFromRaw(
              runStatus.clientAction as Record<string, unknown> | undefined,
              {
                sessionId: result.sessionId,
                assistantMsgId: runStatus.surfaceAssistantMsgId || result.assistantMsgId,
                runUid: result.runUid,
              },
            )
            if (parsedFromStatus) {
              pendingScreenshot = parsedFromStatus
              finalStatus = 'waiting_action'
              settled = true
              break
            }
            const st = String(runStatus.status || '').trim().toLowerCase()
            if (st === 'waiting_tool') {
              const rawAction = runStatus.clientAction as Record<string, unknown> | undefined
              if (rawAction && rawAction.kind === ARKO_CALL_START_CLIENT_ACTION_KIND) {
                void handleArkoCallStartClientAction({
                  sessionId: result.sessionId,
                  assistantMsgId: runStatus.surfaceAssistantMsgId || result.assistantMsgId,
                  runUid: result.runUid,
                  clientAction: rawAction,
                })
              } else if (attempt >= 1) {
                settled = true
                finalError = finalError || tr('当前操作需在完整 Arko 对话中继续处理，可点击右上角「完整对话 ↗」查看。')
                break
              }
            } else if (st !== 'queued' && st !== 'running') {
              settled = true
              if (st === 'failed') {
                finalStatus = 'failed'
                if (runStatus.errorCode) finalErrorCode = String(runStatus.errorCode).trim()
                finalError = finalError || tr('Arko 执行失败，请前往完整对话查看或重试')
              } else {
                finalStatus = 'completed'
              }
              if (result.timedOut || !finalText.trim()) {
                try {
                  const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', {
                    sessionId: result.sessionId,
                    limit: 10,
                    direction: 'desc',
                  }, controller.signal)
                  const matchedMsg = page?.items?.find(m => m.messageId === result.assistantMsgId)
                  if (matchedMsg?.text) finalText = matchedMsg.text
                } catch {
                  // keep available text
                }
              }
              break
            }
          } catch {
            if (controller.signal.aborted) { finalizeAborted(); return }
            if (attempt >= 2) break
          }
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 1200)
            controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
          })
          if (controller.signal.aborted) { finalizeAborted(); return }
        }
        if (!settled && !pendingScreenshot && !finalError) {
          finalError = tr('任务仍在后台处理中，可点击右上角「完整对话 ↗」查看最新回复。')
        }
      }

      if (accountKeyRef.current !== turnOwner) return
      if (controller.signal.aborted) { finalizeAborted(); return }
      // Post-acceptance run failure: the user message is already persisted in the main Arko
      // conversation, so avoid attaching a raw arko.ask retryPayload (which would duplicate the
      // user turn) and instead guide the user to open full chat (and switch models if needed).
      const failedDisplay = finalStatus === 'failed'
        ? formatFloatingArkoError(
            { code: finalErrorCode, message: finalError || 'Arko 执行失败，请前往完整对话查看或重试' },
            { hasImages: imageFileRefs.length > 0 },
          )
        : undefined
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        content: finalText || (pendingScreenshot ? tr('已为你准备好当前窗口截图确认卡：') : item.content),
        status: pendingScreenshot ? 'waiting_action' : finalStatus,
        errorTitle: failedDisplay ? tr(failedDisplay.title) : undefined,
        errorMessage: failedDisplay ? tr(failedDisplay.message) : finalError,
        suggestModelSettings: failedDisplay?.suggestModelSettings,
        suggestOpenMainChat: Boolean(failedDisplay),
        retryPayload: undefined,
        pendingScreenshot,
      } : item))
    } catch (error) {
      if (accountKeyRef.current !== turnOwner) return
      if (controller.signal.aborted) {
        finalizeAborted()
        return
      }
      const formatted = formatFloatingArkoError(error, { hasImages: imageFileRefs.length > 0 })
      let restored = false
      if (
        !formatted.suggestOpenMainChat
        && shouldRestoreComposerAfterFailedSend({
          clearedComposer,
          currentDraft: draftRef.current,
          currentAttachmentsCount: attachmentsRef.current.length,
          sentText: content,
          sentAttachmentsCount: sentAttachmentsSnapshot.length,
        })
      ) {
        if (content !== '') {
          draftRef.current = content
          setDraft(content)
        }
        if (sentAttachmentsSnapshot.length > 0) {
          attachmentsRef.current = sentAttachmentsSnapshot
          setAttachments(sentAttachmentsSnapshot)
        }
        restored = true
      }
      setTurns(prev => prev.map(item => item.id === assistantTurnId ? {
        ...item,
        status: 'failed',
        errorTitle: tr(formatted.title),
        errorMessage: tr(formatted.message),
        suggestModelSettings: formatted.suggestModelSettings,
        suggestOpenMainChat: formatted.suggestOpenMainChat,
        draftRestored: restored,
        retryPayload: formatted.canRetry ? { text: content, attachments: sentAttachmentsSnapshot } : undefined,
      } : item))
    } finally {
      if (activeRunAbortRef.current === controller) {
        activeRunAbortRef.current = null
      }
      if (accountKeyRef.current === turnOwner) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }, [clearAttachments, draft, handleSendDesktopTaskTurn, isAuthenticated, openDesktopLinkPreview, resolveContextBeforeSend, screenContext, taskPhase, userId])

  if (!isAuthenticated) {
    if (surface === 'quick-window') {
      return (
        <div
          data-arko-companion="true"
          data-arko-surface="quick-window"
          style={{
            ...QUICK_WINDOW_ROOT_STYLE,
            background: arkmeTheme.base,
            color: arkmeTheme.text,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            boxSizing: 'border-box',
            textAlign: 'center',
            gap: 12,
            userSelect: 'none',
            WebkitUserSelect: 'none',
            ...({ WebkitAppRegion: 'drag' } as CSSProperties),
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
          <div style={{ display: 'flex', gap: 10, marginTop: 4, ...({ WebkitAppRegion: 'no-drag' } as CSSProperties) }}>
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
                ...({ WebkitAppRegion: 'no-drag' } as CSSProperties),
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
      const nextRight = e.clientX >= vw / 2
      if (nextRight !== orbRight) {
        setDrawerPos(null)
      }
      setOrbRight(nextRight)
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

  void viewportTick
  const viewportWidth = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280
  const viewportHeight = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800

  const getAvailableBounds = (): { availW: number; availH: number } => {
    if (isMiniApp) {
      const parentEl = drawerRef.current?.offsetParent as HTMLElement | null
      if (parentEl && parentEl.clientWidth > 0 && parentEl.clientHeight > 0) {
        return { availW: parentEl.clientWidth, availH: parentEl.clientHeight }
      }
      if (miniAppContainerSize) {
        return { availW: miniAppContainerSize.width, availH: miniAppContainerSize.height }
      }
    }
    const liveW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : viewportWidth
    const liveH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : viewportHeight
    return { availW: liveW, availH: liveH }
  }

  const floatingSurface: 'main' | 'miniapp' = isMiniApp ? 'miniapp' : 'main'
  const availBounds = getAvailableBounds()
  const hasMeasuredMiniAppBounds = !isMiniApp || miniAppContainerSize !== null || Boolean(
    drawerRef.current?.offsetParent && (drawerRef.current.offsetParent as HTMLElement).clientWidth > 0,
  )
  const effectiveGeometry = !isQuickWindow
    ? resolveFloatingDrawerGeometry({
        surface: floatingSurface,
        orbRight,
        availW: availBounds.availW,
        availH: availBounds.availH,
        drawerSize,
        drawerPos,
      })
    : null

  const handleResizePointerDown = (
    edges: { horizontal: 'left' | 'right' | null; top: boolean },
  ) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || interactionModeRef.current !== 'idle' || !effectiveGeometry) return
    e.preventDefault()
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore synthetic pointer events in tests
    }
    interactionModeRef.current = 'resizing'
    resizeStateRef.current = {
      id: e.pointerId,
      edges,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: effectiveGeometry.left,
      startTop: effectiveGeometry.top,
      startW: effectiveGeometry.width,
      startH: effectiveGeometry.height,
      hadCustomPos: drawerPos !== null,
    }
    setResizing(true)
  }

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current
    if (!st || st.id !== e.pointerId || interactionModeRef.current !== 'resizing') return
    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY
    const { availW, availH } = getAvailableBounds()
    const topSafeInset = isMiniApp ? ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX : ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX
    const rightEdge = st.startLeft + st.startW
    const bottomEdge = st.startTop + st.startH

    let nextW = st.startW
    let nextH = st.startH
    if (st.edges.horizontal === 'left') {
      const maxLeftW = Math.max(240, rightEdge - 12)
      nextW = Math.min(maxLeftW, st.startW - dx)
    } else if (st.edges.horizontal === 'right') {
      const maxRightW = Math.max(240, availW - 12 - st.startLeft)
      nextW = Math.min(maxRightW, st.startW + dx)
    }
    if (st.edges.top) {
      const maxTopH = Math.max(180, bottomEdge - topSafeInset)
      nextH = Math.min(maxTopH, st.startH - dy)
    }

    const clampedSize = clampFloatingDrawerRect({
      left: st.startLeft,
      top: st.startTop,
      width: nextW,
      height: nextH,
      surface: floatingSurface,
      availW,
      availH,
    })

    const nextLeft = st.edges.horizontal === 'left' ? rightEdge - clampedSize.width : st.startLeft
    const nextTop = st.edges.top ? bottomEdge - clampedSize.height : st.startTop
    const clampedRect = clampFloatingDrawerRect({
      left: nextLeft,
      top: nextTop,
      width: clampedSize.width,
      height: clampedSize.height,
      surface: floatingSurface,
      availW,
      availH,
    })

    latestDrawerSizeRef.current = { width: clampedRect.width, height: clampedRect.height }
    setDrawerSize({ width: clampedRect.width, height: clampedRect.height })
    if (st.hadCustomPos) {
      setDrawerPos({ left: clampedRect.left, top: clampedRect.top })
    }
  }

  const handleResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current
    if (!st || st.id !== e.pointerId) return
    resizeStateRef.current = null
    interactionModeRef.current = 'idle'
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
    setResizing(false)
    if (latestDrawerSizeRef.current) saveStoredDrawerSize(surface, latestDrawerSizeRef.current)
  }

  const flushPendingDragPosition = () => {
    if (dragRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    const next = pendingDragPosRef.current
    pendingDragPosRef.current = null
    if (next) {
      setDrawerPos(next)
    }
  }

  const handleDrawerDragMovePoint = (
    pointerId: number,
    clientX: number,
    clientY: number,
    captureHost?: HTMLElement | null,
    buttons?: number,
    pointerType?: string,
  ) => {
    const st = drawerDragStateRef.current
    if (!st || st.id !== pointerId) return
    // If the primary mouse button was released outside our document (e.g. inside a sandboxed iframe), finalize immediately.
    if ((pointerType === undefined || pointerType === '' || pointerType === 'mouse') && typeof buttons === 'number' && (buttons & 1) === 0) {
      finalizeDrawerDrag(pointerId, captureHost)
      return
    }
    const dx = clientX - st.startX
    const dy = clientY - st.startY
    if (interactionModeRef.current === 'pending-drag') {
      if (Math.hypot(dx, dy) < ARKO_DRAWER_DRAG_THRESHOLD_PX) return
      interactionModeRef.current = 'dragging'
      setDrawerDragging(true)
    }
    if (interactionModeRef.current !== 'dragging') return
    const { availW, availH } = getAvailableBounds()
    const clamped = clampFloatingDrawerRect({
      left: st.startLeft + dx,
      top: st.startTop + dy,
      width: st.width,
      height: st.height,
      surface: floatingSurface,
      availW,
      availH,
    })
    const nextPos = { left: clamped.left, top: clamped.top }
    pendingDragPosRef.current = nextPos
    if (typeof requestAnimationFrame === 'function') {
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null
          const queued = pendingDragPosRef.current
          pendingDragPosRef.current = null
          if (queued) setDrawerPos(queued)
        })
      }
    } else {
      pendingDragPosRef.current = null
      setDrawerPos(nextPos)
    }
  }

  const finalizeDrawerDrag = (pointerId: number, captureHost?: HTMLElement | null) => {
    const st = drawerDragStateRef.current
    if (!st || st.id !== pointerId) return
    windowDragCleanupRef.current?.()
    windowDragCleanupRef.current = null
    flushPendingDragPosition()
    drawerDragStateRef.current = null
    interactionModeRef.current = 'idle'
    if (captureHost) {
      try {
        if (captureHost.hasPointerCapture?.(pointerId)) {
          captureHost.releasePointerCapture(pointerId)
        }
      } catch {
        // ignore
      }
    }
    setDrawerDragging(false)
  }

  const handleDrawerDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (isQuickWindow || e.button !== 0 || interactionModeRef.current !== 'idle' || !effectiveGeometry) return
    if (isInteractiveDragExclusionTarget(e.target)) return
    const hostEl = e.currentTarget
    const pointerId = e.pointerId
    // Capture immediately on pointerdown (after interactive exclusions) so fast flicks into sandboxed iframes never strand pending-drag.
    try {
      hostEl.setPointerCapture(pointerId)
    } catch {
      // ignore synthetic pointer events in tests
    }
    interactionModeRef.current = 'pending-drag'
    drawerDragStateRef.current = {
      id: pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: effectiveGeometry.left,
      startTop: effectiveGeometry.top,
      width: effectiveGeometry.width,
      height: effectiveGeometry.height,
    }
    if (typeof window !== 'undefined') {
      windowDragCleanupRef.current?.()
      const onWinMove = (ev: PointerEvent) => handleDrawerDragMovePoint(ev.pointerId, ev.clientX, ev.clientY, hostEl, ev.buttons, ev.pointerType)
      const onWinEnd = (ev: PointerEvent) => finalizeDrawerDrag(ev.pointerId, hostEl)
      const onWinBlur = () => finalizeDrawerDrag(pointerId, hostEl)
      window.addEventListener('pointermove', onWinMove)
      window.addEventListener('pointerup', onWinEnd)
      window.addEventListener('pointercancel', onWinEnd)
      window.addEventListener('blur', onWinBlur)
      windowDragCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWinMove)
        window.removeEventListener('pointerup', onWinEnd)
        window.removeEventListener('pointercancel', onWinEnd)
        window.removeEventListener('blur', onWinBlur)
      }
    }
  }

  const handleDrawerDragPointerLostCapture = (e: ReactPointerEvent<HTMLElement>) => {
    finalizeDrawerDrag(e.pointerId, e.currentTarget)
  }

  const resetDrawerLayout = () => {
    latestDrawerSizeRef.current = null
    setDrawerSize(null)
    setDrawerPos(null)
    saveStoredDrawerSize(surface, null)
  }

  const resetDrawerSize = resetDrawerLayout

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
        minHeight: 0,
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
      }
    : {
        position: posMode,
        ...(drawerPos !== null || hasMeasuredMiniAppBounds
          ? {
              left: effectiveGeometry ? effectiveGeometry.left : undefined,
              top: effectiveGeometry ? effectiveGeometry.top : undefined,
            }
          : {
              ...(orbRight ? { right: 16 } : { left: 16 }),
              bottom: 16,
            }),
        width: effectiveGeometry && (drawerPos !== null || hasMeasuredMiniAppBounds)
          ? effectiveGeometry.width
          : (isMiniApp ? 'min(370px, calc(100% - 24px))' : 410),
        maxWidth: 'calc(100% - 24px)',
        height: effectiveGeometry && (drawerPos !== null || hasMeasuredMiniAppBounds)
          ? effectiveGeometry.height
          : (isMiniApp ? 'min(520px, calc(100% - 64px))' : 580),
        maxHeight: isMiniApp
          ? `calc(100% - ${ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX + 16}px)`
          : `calc(100vh - ${ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX + 16}px)`,
        zIndex: isMiniApp ? 55 : 190,
        borderRadius: 18,
        border: dragHovering ? `2px dashed ${arkmeTheme.accent}` : `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.layer1,
        color: arkmeTheme.text,
        boxShadow: '0 20px 56px rgba(15, 23, 42, 0.28)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        userSelect: resizing || drawerDragging ? 'none' : undefined,
      }

  const hasPendingScreenshot = turns.some(t => Boolean(t.pendingScreenshot && !t.screenshotResolved))
  const hasReadyAttachments = attachments.some(a => a.state === 'ready' && a.fileRef)
  const hasPreparingAttachments = attachments.some(a => a.state === 'preparing')
  const hasFailedAttachments = attachments.some(a => a.state === 'failed')
  const canSubmit = !sending && !hasPreparingAttachments && !hasFailedAttachments && (Boolean(draft.trim()) || hasReadyAttachments)

  const rootStyle: CSSProperties | undefined = isQuickWindow || captureHiding
    ? {
        ...(isQuickWindow ? QUICK_WINDOW_ROOT_STYLE : {}),
        ...(captureHiding ? { visibility: 'hidden', opacity: 0, pointerEvents: 'none' } : {}),
      }
    : undefined

  return (
    <div
      data-arko-companion="true"
      data-arko-surface={surface}
      style={rootStyle}
    >
      {(panelOpen || hasPendingScreenshot) && <style>{arkmeMarkdownStyles}</style>}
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
          ref={drawerRef}
          role={isQuickWindow ? 'region' : 'dialog'}
          aria-label={tr('Arko 随身助手')}
          data-arko-floating-panel="true"
          {...(!isQuickWindow ? { 'data-arkme-drag-safe-floating': 'true' } : {})}
          onDragOver={handleDrawerDragOver}
          onDragLeave={handleDrawerDragLeave}
          onDrop={handleDrawerDrop}
          style={{
            ...drawerStyle,
            ...(!panelOpen ? { display: 'none' } : {}),
          }}
        >
          {!isQuickWindow && (
            <>
              <div
                data-arko-resize-handle="top"
                title={tr('上下拖动调整高度（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: null, top: true })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 14,
                  right: 14,
                  height: 6,
                  cursor: 'ns-resize',
                  zIndex: 10,
                }}
              />
              <div
                data-arko-resize-handle={orbRight ? 'left' : 'right'}
                title={tr('左右拖动调整宽度（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: orbRight ? 'left' : 'right', top: false })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 14,
                  bottom: 14,
                  ...(orbRight ? { left: 0 } : { right: 0 }),
                  width: 6,
                  cursor: 'ew-resize',
                  zIndex: 10,
                }}
              />
              <div
                data-arko-resize-handle={orbRight ? 'top-left' : 'top-right'}
                title={tr('斜向拖动自由调整宽高（双击还原默认尺寸）')}
                onPointerDown={handleResizePointerDown({ horizontal: orbRight ? 'left' : 'right', top: true })}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onLostPointerCapture={handleResizePointerUp}
                onDoubleClick={resetDrawerSize}
                style={{
                  position: 'absolute',
                  top: 0,
                  ...(orbRight ? { left: 0 } : { right: 0 }),
                  width: 16,
                  height: 16,
                  cursor: orbRight ? 'nwse-resize' : 'nesw-resize',
                  zIndex: 11,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: arkmeTheme.caption,
                  fontSize: 10,
                  opacity: 0.65,
                }}
              >
                {orbRight ? '↖' : '↗'}
              </div>
            </>
          )}
          <header
            data-arko-floating-header="true"
            {...(isQuickWindow ? {
              'data-arkme-window-drag-region': 'quick-window',
              'data-arko-quick-drag-active': lightboxOpen ? 'false' : 'true',
            } : {
              'data-arko-drag-handle': 'true',
              title: tr('按住拖动移动浮窗（双击还原默认位置与尺寸）'),
              onPointerDown: handleDrawerDragPointerDown,
              onLostPointerCapture: handleDrawerDragPointerLostCapture,
              onDoubleClick: e => {
                if (!isInteractiveDragExclusionTarget(e.target)) resetDrawerLayout()
              },
            })}
            style={{
              flexShrink: 0,
              minHeight: isQuickWindow ? 44 : 40,
              boxSizing: 'border-box',
              padding: isQuickWindow ? '10px 14px' : '10px 12px',
              borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              userSelect: 'none',
              WebkitUserSelect: 'none',
              ...(!isQuickWindow ? { cursor: drawerDragging ? 'grabbing' : 'grab', touchAction: 'none' } : {}),
              ...(isQuickWindow ? { WebkitAppRegion: lightboxOpen ? 'no-drag' : 'drag' } as CSSProperties : {}),
            }}
          >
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: arkmeTheme.text }}>
                  <span>{isQuickWindow ? tr('Arko 随身快捷窗') : 'Arko'}</span>
                  {taskPhase === 'mounted' && taskState && (
                    <span style={{
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? '#d1fae5' : '#e0e7ff',
                      color: taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? '#065f46' : '#3730a3',
                      fontSize: 10,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                    }}>
                      {taskState.definition.owner_type === 'team' || taskState.definition.context_mounted ? tr('已载规范') : tr('表单模式')}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: arkmeTheme.caption, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>
                  {taskPhase === 'mounted' && taskState
                    ? (taskSending ? tr('按规范思考中…') : taskState.definition.title)
                    : sending
                      ? tr('正在回复…')
                      : isMiniApp
                        ? tr(`当前小程序：${contextMeta?.targetName || contextMeta?.title || ''}`)
                        : shortcutLabel
                          ? `${tr('主对话同步')} · ${shortcutLabel}`
                          : tr('与 Arko 主对话实时同步')}
                </div>
              </div>
            </div>

            <div
              data-arko-no-drag="true"
              style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
            >
              {!isQuickWindow && (drawerSize || drawerPos) && (
                <button
                  type="button"
                  title={tr('还原默认窗口位置与大小')}
                  onClick={resetDrawerLayout}
                  style={{ padding: '4px 6px', borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.secondary, fontSize: 11, cursor: 'pointer' }}
                >
                  ↺
                </button>
              )}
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
                style={{ padding: '4px 8px', borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer', ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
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
                style={{ width: 24, height: 24, borderRadius: 8, border: 'none', background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 14, cursor: 'pointer', ...(isQuickWindow ? { WebkitAppRegion: 'no-drag' } as CSSProperties : {}) }}
              >
                ×
              </button>
            </div>
          </header>

          <div
            data-arko-messages-scroll="true"
            style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            {taskNotice && (
              <div style={{ padding: '6px 10px', borderRadius: 8, background: arkmeTheme.layer2, color: arkmeTheme.secondary, fontSize: 11, textAlign: 'center' }}>
                {taskNotice}
              </div>
            )}

            {taskPhase === 'loading' ? (
              <div style={{ marginTop: 20, textAlign: 'center', fontSize: 12, color: arkmeTheme.secondary }}>
                {tr('正在加载任务规范与上下文…')}
              </div>
            ) : taskPhase === 'error' ? (
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(239,68,68,0.1)', color: arkmeTheme.danger, fontSize: 12 }}>
                <div>{taskError || tr('加载失败')}</div>
                <button
                  type="button"
                  onClick={() => { setTaskPhase('unmounted'); setTaskError(null) }}
                  style={{ marginTop: 8, padding: '4px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer' }}
                >
                  {tr('返回普通 Arko 对话')}
                </button>
              </div>
            ) : taskPhase === 'mounted' && taskState ? (
              <>
                <div style={{ alignSelf: 'flex-start', maxWidth: '94%' }}>
                  <div style={{ padding: '8px 11px', borderRadius: '12px 12px 12px 4px', background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.28)', color: arkmeTheme.text, fontSize: 12, lineHeight: 1.5 }}>
                    {tr(`已加载「${taskState.definition.title}」${taskState.definition.goal_brief ? `（${taskState.definition.goal_brief}）` : ''}。直接说明内容即可，我会按规范引导补齐并在提交前整理确认卡。`)}
                  </div>
                </div>
                {taskTurns.map(turn => (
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
                      {turn.content || (turn.status === 'streaming' ? tr('按规范思考中…') : turn.errorMessage || '')}
                    </div>
                    {turn.errorMessage && turn.content && (
                      <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.danger }}>{turn.errorMessage}</div>
                    )}
                  </div>
                ))}
                {taskError && (
                  <div style={{ padding: '6px 10px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: arkmeTheme.danger, fontSize: 11 }}>
                    {taskError}
                  </div>
                )}
                {taskState.pending_confirmation && !taskSubmitResult && (
                  <div style={{ padding: 10, borderRadius: 12, border: '1px solid rgba(16,185,129,0.35)', background: arkmeTheme.base }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#059669' }}>{tr('请核对即将提交的内容')}</div>
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {(taskState.pending_confirmation.items || []).map(item => (
                        <div key={item.objective_id} style={{ padding: '5px 8px', borderRadius: 8, background: arkmeTheme.layer2 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.secondary }}>{item.label}</div>
                          <div style={{ fontSize: 12, color: arkmeTheme.text, whiteSpace: 'pre-wrap' }}>
                            {item.display_value || formatDesktopTaskFieldValue(item.value) || tr('（未填写）')}
                          </div>
                        </div>
                      ))}
                    </div>
                    {!taskState.definition.disable_memory_save && taskState.privacy_bar.respondent_mode !== 'host_isolated' && (
                      <label style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: arkmeTheme.secondary, cursor: 'pointer' }}>
                        <input type="checkbox" checked={taskSaveToMemory} onChange={e => setTaskSaveToMemory(e.target.checked)} />
                        <span>{tr('将常用非敏感信息沉淀至我的即我记忆')}</span>
                      </label>
                    )}
                    <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        disabled={taskSubmitting}
                        onClick={() => void handleSubmitDesktopConfirm()}
                        style={{ flex: 1, padding: '6px 10px', borderRadius: 8, border: 'none', background: '#059669', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {taskSubmitting ? tr('提交中…') : tr('确认并提交')}
                      </button>
                      <button
                        type="button"
                        disabled={taskSubmitting}
                        onClick={() => setTaskState(prev => prev ? { ...prev, pending_confirmation: undefined } : prev)}
                        style={{ padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
                      >
                        {tr('继续修改')}
                      </button>
                    </div>
                  </div>
                )}
                {taskSubmitResult && (
                  <div style={{ padding: 10, borderRadius: 12, border: '1px solid rgba(16,185,129,0.35)', background: 'rgba(16,185,129,0.08)' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#059669' }}>
                      {taskSubmitResult.instance.status === 'PENDING_REVIEW' ? tr('已提交 · 等待审核') : tr('✓ 提交成功')}
                    </div>
                    <div style={{ marginTop: 4, fontSize: 12, color: arkmeTheme.text }}>
                      {taskSubmitResult.summary_card?.headline || tr(`已完成「${taskState.definition.title}」提交。`)}
                    </div>
                    <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => void handleExitDesktopTask()}
                        style={{ flex: 1, padding: '6px 10px', borderRadius: 8, border: 'none', background: arkmeTheme.accent, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {tr('完成并返回正常 Arko')}
                      </button>
                      {taskState.definition.share_code && (
                        <button
                          type="button"
                          onClick={() => void mountDesktopTaskByCode(taskState.definition.share_code!, true)}
                          style={{ padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' }}
                        >
                          {tr('再填一份')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : turns.length === 0 ? (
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
                <div key={turn.id} style={{ alignSelf: turn.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: turn.role === 'user' ? '86%' : '96%', minWidth: 0 }}>
                  {turn.attachments && turn.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 4, justifyContent: turn.role === 'user' ? 'flex-end' : 'flex-start' }}>
                      {turn.attachments.map((att, idx) => att.kind === 'image' && att.previewUrl ? (
                        <img
                          key={`${turn.id}-att-${idx}`}
                          src={att.previewUrl}
                          alt={att.fileName}
                          style={{ maxWidth: 150, maxHeight: 110, borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, objectFit: 'cover', display: 'block' }}
                        />
                      ) : (
                        <div
                          key={`${turn.id}-att-${idx}`}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 8,
                            background: arkmeTheme.layer2,
                            border: `1px solid ${arkmeTheme.borderSoft}`,
                            fontSize: 11,
                            color: arkmeTheme.text,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            maxWidth: 220,
                          }}
                        >
                          <span>📎</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{att.fileName}</span>
                          <span style={{ color: arkmeTheme.caption, flexShrink: 0 }}>{formatAttachmentBytes(att.size)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {(turn.content || turn.status === 'streaming') && (
                    <div style={{
                      padding: '8px 11px',
                      borderRadius: turn.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                      background: turn.role === 'user' ? arkmeTheme.accent : arkmeTheme.layer2,
                      color: turn.role === 'user' ? '#ffffff' : arkmeTheme.text,
                      fontSize: 13,
                      lineHeight: 1.55,
                      wordBreak: 'break-word',
                    }}>
                      {turn.role === 'assistant'
                        ? (turn.content
                            ? <ArkmeMarkdownBody text={turn.content} highlightMentions={false} textStyle={{ fontSize: 13, lineHeight: 1.62 }} />
                            : tr('Arko 正在思考…'))
                        : <span style={{ whiteSpace: 'pre-wrap' }}>{turn.content}</span>}
                    </div>
                  )}
                  {turn.role === 'assistant' && turn.status === 'failed' && turn.errorMessage && (
                    <div
                      role="alert"
                      data-arko-float-error-bubble="true"
                      style={{
                        marginTop: turn.content ? 6 : 0,
                        padding: '9px 11px',
                        borderRadius: '12px 12px 12px 4px',
                        background: 'rgba(239,68,68,0.08)',
                        border: '1px solid rgba(239,68,68,0.28)',
                        color: arkmeTheme.text,
                        fontSize: 12.5,
                        lineHeight: 1.55,
                        wordBreak: 'break-word',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600, color: arkmeTheme.danger, fontSize: 12 }}>
                        <span aria-hidden="true">⚠️</span>
                        <span>{turn.errorTitle || tr('发送未成功')}</span>
                      </div>
                      <div style={{ color: arkmeTheme.text }}>{turn.errorMessage}</div>
                      {turn.draftRestored && (
                        <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                          {tr('已为你保留输入的文字和附件，可直接调整后重试。')}
                        </div>
                      )}
                      {((turn.suggestModelSettings && !isQuickWindow) || turn.retryPayload || turn.suggestOpenMainChat) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                          {turn.suggestModelSettings && !isQuickWindow && (
                            <button
                              type="button"
                              onClick={() => { arkmeUi.openDshSettings('arkme-models') }}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              {tr('去切换模型')}
                            </button>
                          )}
                          {turn.retryPayload && (
                            <button
                              type="button"
                              disabled={sending}
                              onClick={() => {
                                if (!turn.retryPayload) return
                                void handleSend(turn.retryPayload.text, {
                                  skipLinkDetection: true,
                                  retryAttachments: turn.retryPayload.attachments,
                                })
                              }}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: 'none',
                                background: arkmeTheme.accent,
                                color: '#ffffff',
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: sending ? 'not-allowed' : 'pointer',
                                opacity: sending ? 0.6 : 1,
                              }}
                            >
                              {tr('重试')}
                            </button>
                          )}
                          {turn.suggestOpenMainChat && !turn.retryPayload && (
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
                              style={{
                                padding: '4px 9px',
                                borderRadius: 7,
                                border: `1px solid ${arkmeTheme.borderSoft}`,
                                background: arkmeTheme.base,
                                color: arkmeTheme.text,
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              {tr('前往完整对话 ↗')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {turn.errorMessage && turn.status !== 'failed' && (
                    <div style={{ marginTop: 4, fontSize: 11, color: arkmeTheme.secondary }}>{turn.errorMessage}</div>
                  )}
                  {turn.pendingScreenshot && !turn.screenshotResolved && (
                    <DesktopScreenshotConfirmCard
                      action={turn.pendingScreenshot}
                      currentPageId={String(screenContext.page_id || '')}
                      currentPageTitle={String(screenContext.title || '')}
                      expectedUserId={userId}
                      onCaptureVisibilityChange={setCaptureHiding}
                      onLightboxOpenChange={setLightboxOpen}
                      onResolved={summary => {
                        setLightboxOpen(false)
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

          {pendingLinkPreview && (
            <div style={{ margin: '0 10px 6px', padding: '9px 10px', borderRadius: 12, border: '1px solid rgba(79,70,229,0.3)', background: arkmeTheme.layer2 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 999, background: pendingLinkPreview.meta?.owner_type === 'team' || pendingLinkPreview.meta?.context_mounted ? '#059669' : '#4f46e5', color: '#fff' }}>
                  {pendingLinkPreview.meta?.owner_type === 'team' || pendingLinkPreview.meta?.context_mounted ? tr('团队需求规范') : tr('Arko 对话表单')}
                </span>
                <button type="button" onClick={() => { previewSeqRef.current += 1; setPendingLinkPreview(null) }} style={{ border: 'none', background: 'transparent', color: arkmeTheme.caption, cursor: 'pointer' }}>×</button>
              </div>
              {pendingLinkPreview.links.length > 1 && (
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {pendingLinkPreview.links.map(l => (
                    <button
                      key={l.code}
                      type="button"
                      onClick={() => {
                        const seq = ++previewSeqRef.current
                        setPendingLinkPreview(prev => prev ? { ...prev, selectedCode: l.code, loadingMeta: true, metaError: undefined } : prev)
                        void loadDesktopPreviewMeta(l.code, seq)
                      }}
                      style={{ padding: '2px 6px', borderRadius: 6, border: l.code === pendingLinkPreview.selectedCode ? '1px solid #4f46e5' : `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 10, fontFamily: 'monospace', cursor: 'pointer' }}
                    >
                      /f/{l.code}
                    </button>
                  ))}
                </div>
              )}
              <div style={{ marginTop: 5, fontSize: 12, color: arkmeTheme.text }}>
                {pendingLinkPreview.loadingMeta
                  ? tr('正在核验表单规范信息…')
                  : pendingLinkPreview.metaError
                    ? <span style={{ color: arkmeTheme.danger }}>{pendingLinkPreview.metaError}</span>
                    : (
                      <>
                        <div style={{ fontWeight: 600 }}>{pendingLinkPreview.meta?.title}</div>
                        {pendingLinkPreview.meta?.goal_brief && <div style={{ fontSize: 11, color: arkmeTheme.secondary, marginTop: 2 }}>{pendingLinkPreview.meta.goal_brief}</div>}
                      </>
                    )}
              </div>
              <div style={{ marginTop: 7, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={pendingLinkPreview.loadingMeta || Boolean(pendingLinkPreview.metaError) || taskPhase === 'loading' || taskPhase === 'exiting'}
                  onClick={() => {
                    const code = pendingLinkPreview.selectedCode
                    setPendingLinkPreview(null)
                    void mountDesktopTaskByCode(code)
                  }}
                  style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: '#4f46e5', color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                >
                  {taskPhase === 'mounted' ? tr('暂存当前并加载') : tr('加载并开始填写')}
                </button>
                {taskPhase === 'unmounted' && pendingLinkPreview.hasExtraText && (
                  <button
                    type="button"
                    onClick={() => {
                      const raw = pendingLinkPreview.rawDraft
                      setPendingLinkPreview(null)
                      void handleSend(raw, { skipLinkDetection: true })
                    }}
                    style={{ padding: '5px 9px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 11, cursor: 'pointer' }}
                  >
                    {tr('仅按普通消息发送')}
                  </button>
                )}
              </div>
            </div>
          )}

          {(taskPhase === 'mounted' || taskPhase === 'exiting') && taskState && (() => {
            const prog = countDesktopRequiredProgress(taskState.progress)
            const isIso = taskState.privacy_bar.respondent_mode === 'host_isolated'
            const isTerm = ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status)
            const isExiting = taskPhase === 'exiting'
            return (
              <div style={{ flexShrink: 0, borderTop: '1px solid rgba(16,185,129,0.25)', background: 'rgba(16,185,129,0.08)', padding: '7px 10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <button
                    type="button"
                    disabled={isExiting}
                    onClick={() => setTaskExpanded(v => !v)}
                    style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, color: arkmeTheme.text }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{taskState.definition.title}</span>
                    {prog.total > 0 && <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 999, background: prog.ready ? '#d1fae5' : arkmeTheme.layer2, color: prog.ready ? '#065f46' : arkmeTheme.secondary }}>{prog.filled}/{prog.total}</span>}
                    <span style={{ fontSize: 10, color: arkmeTheme.caption }}>{taskExpanded ? '▾' : '▸'}</span>
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {!isTerm && taskState.privacy_bar.can_toggle_isolation && (
                      <button type="button" disabled={taskTogglingPrivacy || isExiting} onClick={() => void handleToggleDesktopPrivacy()} style={{ padding: '2px 6px', borderRadius: 6, border: `1px solid ${arkmeTheme.borderSoft}`, background: isIso ? '#fef3c7' : arkmeTheme.base, color: isIso ? '#92400e' : arkmeTheme.secondary, fontSize: 10, cursor: 'pointer' }}>
                        {isIso ? tr('已隔离') : tr('隐私隔离')}
                      </button>
                    )}
                    {!isTerm && prog.ready && !taskState.pending_confirmation && (
                      <button type="button" disabled={taskPreparingConfirm || isExiting} onClick={() => void handlePrepareDesktopConfirm()} style={{ padding: '2px 7px', borderRadius: 6, border: 'none', background: '#059669', color: '#fff', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                        {taskPreparingConfirm ? tr('整理中…') : tr('核对提交')}
                      </button>
                    )}
                    <button type="button" disabled={isExiting} onClick={() => void handleExitDesktopTask()} style={{ padding: '2px 7px', borderRadius: 6, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base, color: arkmeTheme.text, fontSize: 10, fontWeight: 600, cursor: isExiting ? 'wait' : 'pointer' }}>
                      {isExiting ? tr('暂存中…') : isTerm ? tr('返回聊天') : tr('退出并保存')}
                    </button>
                  </div>
                </div>
                {taskExpanded && (
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: `1px dashed ${arkmeTheme.borderSoft}`, display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 110, overflowY: 'auto' }}>
                    {taskState.progress.map(item => {
                      const done = item.status === 'DRAFT' || item.status === 'PASSED' || item.status === 'AUTO_PASSED'
                      return (
                        <div key={item.objective_id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: done ? '#059669' : arkmeTheme.secondary }}>
                          <span>{done ? '✓' : '○'} {item.label}{item.required ? ' *' : ''}</span>
                          <span>{done ? tr('已采集') : tr('待补充')}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}

          {(() => {
            const isDesktopTaskTerminal = Boolean(
              taskPhase === 'mounted' && (
                taskSubmitResult ||
                (taskState && ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status))
              ),
            )
            const composerDisabled = taskPhase === 'loading' || taskPhase === 'exiting' || isDesktopTaskTerminal
            return (
          <form
            data-arko-composer-form="true"
            onSubmit={e => { e.preventDefault(); if (!composerDisabled) void handleSend() }}
            style={{
              flexShrink: 0,
              padding: '8px 12px 10px',
              borderTop: `1px solid ${arkmeTheme.borderSoft}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              background: arkmeTheme.layer1,
            }}
          >
            <input
              ref={imageInputRef}
              type="file"
              accept={ARKO_IMAGE_MIME_TYPES.join(',')}
              multiple
              style={{ display: 'none' }}
              onChange={e => {
                const picked = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (picked.length > 0) addAttachmentFiles(picked)
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept={`.pdf,.txt,.md,.markdown,.csv,.json,.xls,.xlsx,.docx,.pptx,.zip,.mp3,.wav,.m4a,.ogg,.mp4,${ARKO_IMAGE_MIME_TYPES.join(',')}`}
              style={{ display: 'none' }}
              onChange={e => {
                const picked = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (picked.length > 0) addAttachmentFiles(picked)
              }}
            />

            {taskPhase === 'unmounted' && attachments.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 88, overflowY: 'auto' }}>
                {attachments.map(att => (
                  <div
                    key={att.id}
                    style={{
                      position: 'relative',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: att.kind === 'image' ? 3 : '4px 8px',
                      borderRadius: 8,
                      border: `1px solid ${att.state === 'failed' ? arkmeTheme.danger : arkmeTheme.borderSoft}`,
                      background: arkmeTheme.base,
                      fontSize: 11,
                      color: arkmeTheme.text,
                      maxWidth: 210,
                    }}
                  >
                    {att.kind === 'image' && att.previewUrl ? (
                      <img
                        src={att.previewUrl}
                        alt={att.fileName}
                        style={{ width: 42, height: 42, borderRadius: 6, objectFit: 'cover', display: 'block', opacity: att.state === 'preparing' ? 0.55 : 1 }}
                      />
                    ) : (
                      <>
                        <span>📎</span>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }}>{att.fileName}</span>
                        <span style={{ color: arkmeTheme.caption, flexShrink: 0 }}>{formatAttachmentBytes(att.size)}</span>
                      </>
                    )}
                    {att.state === 'preparing' && (
                      <span style={{ fontSize: 10, color: arkmeTheme.caption }}>{tr('上传中…')}</span>
                    )}
                    {att.state === 'failed' && (
                      <span title={att.error} style={{ fontSize: 10, color: arkmeTheme.danger }}>{tr('失败')}</span>
                    )}
                    <button
                      type="button"
                      aria-label={tr('移除附件')}
                      onClick={() => removeAttachment(att.id)}
                      style={{
                        border: 'none',
                        background: arkmeTheme.layer2,
                        color: arkmeTheme.text,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        fontSize: 11,
                        lineHeight: '18px',
                        padding: 0,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {attachmentNotice && (
              <div style={{ fontSize: 11, color: arkmeTheme.secondary, lineHeight: 1.4 }}>
                {attachmentNotice}
              </div>
            )}

            {taskPhase === 'unmounted' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <ArkoThinkingModePill
                  compact
                  mode={thinking.mode}
                  disabled={sending || composerDisabled}
                  onChange={next => { void thinking.selectMode(next) }}
                />
                {thinking.error && (
                  <span role="alert" style={{ fontSize: 11, color: arkmeTheme.danger, lineHeight: 1.35 }}>
                    {thinking.error}
                  </span>
                )}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
              {taskPhase === 'unmounted' && (
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  title={tr('添加图片（也支持直接粘贴截图 Cmd/Ctrl+V）')}
                  aria-label={tr('添加图片')}
                  disabled={sending || composerDisabled}
                  onClick={() => imageInputRef.current?.click()}
                  style={{
                    width: 30,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${arkmeTheme.borderSoft}`,
                    background: arkmeTheme.base,
                    color: arkmeTheme.text,
                    fontSize: 14,
                    cursor: sending || composerDisabled ? 'not-allowed' : 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  🖼️
                </button>
                <button
                  type="button"
                  title={tr('添加文件（PDF/文档/表格/代码/压缩包等）')}
                  aria-label={tr('添加文件')}
                  disabled={sending || composerDisabled}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    width: 30,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${arkmeTheme.borderSoft}`,
                    background: arkmeTheme.base,
                    color: arkmeTheme.text,
                    fontSize: 14,
                    cursor: sending || composerDisabled ? 'not-allowed' : 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  📎
                </button>
              </div>
              )}
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                disabled={composerDisabled}
                onChange={e => {
                  draftRef.current = e.target.value
                  setDraft(e.target.value)
                }}
                onPaste={handleComposerPaste}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (!composerDisabled) void handleSend()
                  }
                }}
                placeholder={
                  taskPhase === 'loading'
                    ? tr('正在加载表单规范…')
                    : taskPhase === 'exiting'
                      ? tr('正在暂存草稿并恢复普通对话…')
                      : isDesktopTaskTerminal
                        ? tr('该表单已结束，点击上方「返回聊天」或「再填一份」')
                        : taskPhase === 'mounted' && taskState
                          ? tr(`正在填写「${taskState.definition.title}」，直接说明内容…`)
                          : isQuickWindow
                            ? tr('问 Arko，支持粘贴链接或截图')
                            : tr('问 Arko，支持粘贴链接、截图或文件')
                }
                style={{
                  flex: 1,
                  height: ARKO_COMPOSER_MIN_HEIGHT_PX,
                  minHeight: ARKO_COMPOSER_MIN_HEIGHT_PX,
                  maxHeight: ARKO_COMPOSER_MAX_HEIGHT_PX,
                  overflowY: 'hidden',
                  resize: 'none',
                  padding: '7px 10px',
                  borderRadius: 10,
                  border: `1px solid ${arkmeTheme.borderSoft}`,
                  background: arkmeTheme.base,
                  color: arkmeTheme.text,
                  fontSize: 13,
                  lineHeight: 1.45,
                  fontFamily: 'inherit',
                  outline: 'none',
                  boxSizing: 'border-box',
                  opacity: composerDisabled ? 0.65 : 1,
                }}
              />
              {sending || taskSending ? (
                <button
                  type="button"
                  onClick={() => (taskSending ? desktopTaskAbortRef.current : activeRunAbortRef.current)?.abort()}
                  style={{
                    height: 34,
                    padding: '0 13px',
                    borderRadius: 10,
                    border: 'none',
                    background: arkmeTheme.danger,
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {tr('停止')}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit)}
                  style={{
                    height: 34,
                    padding: '0 13px',
                    borderRadius: 10,
                    border: 'none',
                    background: arkmeTheme.accent,
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit) ? 'not-allowed' : 'pointer',
                    opacity: composerDisabled || (taskPhase === 'mounted' ? !draft.trim() : !canSubmit) ? 0.5 : 1,
                    flexShrink: 0,
                  }}
                >
                  {tr('发送')}
                </button>
              )}
            </div>
          </form>
            )
          })()}
        </section>
      )}
    </div>
  )
}

export function ArkmeQuickArkoWindow() {
  useEffect(() => {
    const removeModalInteractions = typeof document !== 'undefined' ? installModalInteractions(document) : undefined
    void arkmeAuthStore.refresh().catch(() => undefined)
    return () => {
      removeModalInteractions?.()
    }
  }, [])
  return <ArkmeFloatingArkoCompanion surface="quick-window" />
}
