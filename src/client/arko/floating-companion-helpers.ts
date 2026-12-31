import type { CSSProperties } from 'react'
import { ARKO_IMAGE_MIME_TYPES } from '../../arko-image-contract.js'
import { ArkmeClientError } from '../../sdk/index.js'
import type { DesktopLongCaptureProbe, DesktopLongCaptureProgress } from '../arko-long-screenshot.js'
import type { DesktopExtractedTaskFormLink } from '../arko-task-link.js'
import type { DesktopPendingScreenshotAction } from './DesktopScreenshotConfirmCard.js'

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

export interface FloatingAttachmentItem {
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

export interface FloatingTurnAttachmentBadge {
  kind: 'image' | 'file'
  fileName: string
  size: number
  previewUrl?: string | undefined
}

export interface FloatingChatTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: 'streaming' | 'completed' | 'failed' | 'waiting_action'
  runSessionId?: number | undefined
  runUid?: string | undefined
  assistantMsgId?: number | undefined
  startedAtMillis?: number | undefined
  reconcileState?: 'tracking' | 'reconnecting' | 'syncing_message' | 'stopped' | undefined
  statusNotice?: string | undefined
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

export const MODEL_SETTINGS_ERROR_CODES = new Set([
  'arko-images-unavailable',
  'arko-image-continuation-unavailable',
  'arko-model-route-invalid',
  'arkme-code-1102',
  'arkme-code-1202',
  'arkme-code-1206',
  'image_input_unsupported',
  'model_image_unsupported',
  'model_capability_unsupported',
  'model_timeout',
  'execution_deadline_exceeded',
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

  if (code === 'model_timeout' || code === 'execution_deadline_exceeded') {
    return {
      title: '当前模型响应超时',
      message: rawMessage || '当前模型响应耗时过长已超时，未完成本次操作。建议切换更快的模型，或前往完整对话重试。',
      suggestModelSettings: true,
      canRetry: false,
      suggestOpenMainChat: true,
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

export function resolveAttachmentMimeType(file: File): string {
  const raw = (file.type || '').trim().toLowerCase()
  if (raw && raw !== 'application/octet-stream') return raw
  const ext = (file.name || '').trim().toLowerCase().split('.').pop() || ''
  return ARKO_FILE_EXT_MIME_MAP[ext] || raw || 'application/octet-stream'
}

export function isSupportedArkoImageMime(mime: string): boolean {
  return ARKO_IMAGE_MIME_TYPES.some(allowed => allowed === mime.toLowerCase())
}

export function formatAttachmentBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function normalizePastedFileName(file: File, mime: string): string {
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

export function loadStoredDrawerSize(surface: 'main' | 'miniapp' | 'quick-window'): { width: number; height: number } | null {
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

export function saveStoredDrawerSize(surface: 'main' | 'miniapp' | 'quick-window', size: { width: number; height: number } | null): void {
  if (surface === 'quick-window' || typeof window === 'undefined') return
  try {
    const key = `arkme:arko-float:size:v1:${surface}`
    if (!size) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) }))
  } catch {
    // ignore storage errors
  }
}

export interface DesktopTaskMeta {
  share_code: string
  owner_type?: string
  context_mounted?: boolean
  title: string
  goal_brief?: string
  audience_policy?: string
}

export interface DesktopTaskProgressItem {
  objective_id: string
  label: string
  kind: string
  required: boolean
  status: string
}

export interface DesktopTaskConfirmationCard {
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

export interface DesktopTaskSessionState {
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

export interface DesktopTaskSubmitResponse {
  instance: DesktopTaskSessionState['instance']
  progress: DesktopTaskProgressItem[]
  submission_uid?: string
  verdict?: string
  reason?: string
  summary_card?: { headline?: string }
}

export interface DesktopPendingTaskLinkPreview {
  links: DesktopExtractedTaskFormLink[]
  selectedCode: string
  hasExtraText: boolean
  rawDraft: string
  meta: DesktopTaskMeta | null
  loadingMeta: boolean
  metaError?: string | undefined
}

export function formatDesktopTaskFieldValue(val?: { text?: string; number?: number; selected_options?: string[]; image_urls?: string[]; committed?: boolean }): string {
  if (!val) return ''
  const parts: string[] = []
  if (val.text && val.text.trim()) parts.push(val.text.trim())
  if (typeof val.number === 'number' && Number.isFinite(val.number)) parts.push(String(val.number))
  if (Array.isArray(val.selected_options) && val.selected_options.length > 0) parts.push(val.selected_options.join('、'))
  if (Array.isArray(val.image_urls) && val.image_urls.length > 0) parts.push(`[图片×${val.image_urls.length}]`)
  if (typeof val.committed === 'boolean') parts.push(val.committed ? '已同意' : '未同意')
  return parts.join(' | ')
}

export function countDesktopRequiredProgress(progress: DesktopTaskProgressItem[]): { filled: number; total: number; ready: boolean } {
  let filled = 0
  let total = 0
  for (const item of progress || []) {
    if (!item.required) continue
    total += 1
    if (item.status === 'DRAFT' || item.status === 'PASSED' || item.status === 'AUTO_PASSED') filled += 1
  }
  return { filled, total, ready: filled >= total }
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
