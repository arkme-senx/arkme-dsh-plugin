// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md
import type { ArkmeArkoMessagePage } from '../../arko-history-contract.js'
import type { ArkmeArkoHistoryItem, ArkmeArkoRunStatus } from '../../types.js'
import { ARKO_CALL_START_CLIENT_ACTION_KIND, handleArkoCallStartClientAction } from '../arko-call-start-action.js'
import { callArkme } from '../api.js'
import { abortableSleep, isArkoSurfaceRunActive } from './arko-polling.js'
import { isActiveHistoryRun, isActivityPlaceholderText } from './arko-surface-helpers.js'
import {
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from './DesktopScreenshotConfirmCard.js'

export const FLOATING_ARKO_ASK_WAIT_SECONDS = 15
export const FLOATING_ARKO_LONG_WAIT_THRESHOLD_MS = 15_000
export const FLOATING_ARKO_POLL_INTERVAL_MS = 1_200
export const FLOATING_ARKO_POLL_HIDDEN_INTERVAL_MS = 10_000
export const FLOATING_ARKO_POLL_ERROR_MAX_BACKOFF_MS = 10_000
export const FLOATING_ARKO_MAX_RECONCILE_DURATION_MS = 30 * 60 * 1_000
export const FLOATING_ARKO_MESSAGE_SYNC_RETRY_DELAYS_MS = [0, 400, 800, 1_200] as const
export const FLOATING_ARKO_MESSAGE_SYNC_MAX_PAGES = 3

export type FloatingReconcileState = 'tracking' | 'reconnecting' | 'syncing_message' | 'stopped'

export type FloatingReconcileResult =
  | { outcome: 'aborted' }
  | { outcome: 'screenshot'; pendingScreenshot: DesktopPendingScreenshotAction; text?: string | undefined }
  | { outcome: 'completed'; text: string; assistantMsgId?: number | undefined }
  | { outcome: 'message_sync_failed'; text: string; statusNotice: string; assistantMsgId?: number | undefined }
  | { outcome: 'partial'; text: string; errorCode?: string | undefined; statusNotice: string; assistantMsgId?: number | undefined }
  | { outcome: 'failed'; text: string; errorCode?: string | undefined; errorMessage: string; assistantMsgId?: number | undefined }
  | { outcome: 'unsupported_waiting_tool'; text: string; statusNotice: string; assistantMsgId?: number | undefined }
  | { outcome: 'ceiling_reached'; text: string; statusNotice: string; assistantMsgId?: number | undefined }

export interface FloatingCallArkmeFn {
  <T>(method: 'arko.run.status', params: { sessionId: number; runUid: string }, signal?: AbortSignal): Promise<T>
  <T>(method: 'arko.messages', params: { sessionId: number; limit: number; direction: 'desc'; cursor?: string }, signal?: AbortSignal): Promise<T>
}

export interface ReconcileFloatingArkoRunOptions {
  sessionId: number
  runUid: string
  assistantMsgId?: number | undefined
  initialText?: string | undefined
  initialError?: string | undefined
  initialErrorCode?: string | undefined
  timedOut?: boolean | undefined
  signal: AbortSignal
  isCurrent: () => boolean
  onProgress?: ((update: { reconcileState: FloatingReconcileState; runStatus?: string | undefined; assistantMsgId?: number | undefined }) => void) | undefined
  registerWake?: ((wake: (() => void) | null) => void) | undefined
  callArkmeImpl?: FloatingCallArkmeFn | undefined
  handleCallStartImpl?: typeof handleArkoCallStartClientAction | undefined
  sleepImpl?: ((delayMs: number, signal?: AbortSignal) => Promise<boolean>) | undefined
  nowImpl?: (() => number) | undefined
  isDocumentHidden?: (() => boolean) | undefined
  pollIntervalMs?: number | undefined
  hiddenPollIntervalMs?: number | undefined
  maxBackoffMs?: number | undefined
  maxDurationMs?: number | undefined
  messageSyncRetryDelaysMs?: readonly number[] | undefined
  messageSyncMaxPages?: number | undefined
}

export function formatFloatingElapsedTime(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds === 0 ? `${minutes}分` : `${minutes}分${seconds}秒`
}

function createWakeableSleep(
  baseSleep: (delayMs: number, signal?: AbortSignal) => Promise<boolean>,
  registerWake?: ((wake: (() => void) | null) => void) | undefined,
): (delayMs: number, signal: AbortSignal) => Promise<boolean> {
  return async (delayMs: number, signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return false
    const wakeController = new AbortController()
    const onOuterAbort = () => wakeController.abort()
    signal.addEventListener('abort', onOuterAbort, { once: true })
    registerWake?.(() => wakeController.abort())
    try {
      await baseSleep(delayMs, wakeController.signal)
      return !signal.aborted
    } finally {
      registerWake?.(null)
      signal.removeEventListener('abort', onOuterAbort)
    }
  }
}

function sanitizeHistoryText(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : ''
  return isActivityPlaceholderText(text) ? '' : text
}

async function findTargetHistoryMessageBounded(options: {
  sessionId: number
  targetMsgId?: number | undefined
  runUid: string
  signal: AbortSignal
  isCurrent: () => boolean
  invoke: FloatingCallArkmeFn
  maxPages: number
}): Promise<ArkmeArkoHistoryItem | null> {
  let cursor: string | undefined
  const visitedCursors = new Set<string>()
  for (let pageIndex = 0; pageIndex < options.maxPages; pageIndex += 1) {
    if (options.signal.aborted || !options.isCurrent()) return null
    const page = await options.invoke<ArkmeArkoMessagePage>('arko.messages', {
      sessionId: options.sessionId,
      limit: 10,
      direction: 'desc',
      ...(cursor ? { cursor } : {}),
    }, options.signal)
    if (options.signal.aborted || !options.isCurrent()) return null
    const items = Array.isArray(page?.items) ? page.items : []
    // Strictly match assistant role, sessionId (when present), and target messageId/runUid;
    // never blindly fall back to an unrelated message in the conversation.
    const matched = options.targetMsgId
      ? items.find(m =>
          m.role === 'assistant'
          && m.messageId === options.targetMsgId
          && (m.sessionId === undefined || m.sessionId === options.sessionId)
          && (m.runUid === undefined || m.runUid === options.runUid),
        )
      : items.find(m =>
          m.role === 'assistant'
          && m.runUid === options.runUid
          && (m.sessionId === undefined || m.sessionId === options.sessionId),
        )
    if (matched) return matched
    const nextCursor = page?.hasMore && typeof page.nextCursor === 'string' ? page.nextCursor.trim() : ''
    if (!nextCursor || visitedCursors.has(nextCursor)) break
    visitedCursors.add(nextCursor)
    cursor = nextCursor
  }
  return null
}

export async function fetchFloatingAssistantMessageWithRetry(options: {
  sessionId: number
  targetMsgId?: number | undefined
  runUid: string
  signal: AbortSignal
  isCurrent: () => boolean
  requireTerminalContent?: boolean | undefined
  callArkmeImpl?: FloatingCallArkmeFn | undefined
  sleepImpl?: ((delayMs: number, signal?: AbortSignal) => Promise<boolean>) | undefined
  retryDelaysMs?: readonly number[] | undefined
  maxPages?: number | undefined
}): Promise<{ text: string; runStatus?: string | undefined; errorCode?: string | undefined; settled: boolean } | null> {
  const invoke = options.callArkmeImpl ?? (callArkme as unknown as FloatingCallArkmeFn)
  const sleep = options.sleepImpl ?? abortableSleep
  const delays = options.retryDelaysMs ?? FLOATING_ARKO_MESSAGE_SYNC_RETRY_DELAYS_MS
  const maxPages = Math.max(1, options.maxPages ?? FLOATING_ARKO_MESSAGE_SYNC_MAX_PAGES)
  const requireTerminalContent = options.requireTerminalContent ?? true
  let lastTerminalMatched: { text: string; runStatus?: string | undefined; errorCode?: string | undefined; settled: boolean } | null = null

  for (let i = 0; i < delays.length; i += 1) {
    if (options.signal.aborted || !options.isCurrent()) return null
    const delay = delays[i] ?? 0
    if (delay > 0) {
      const ok = await sleep(delay, options.signal)
      if (!ok || !options.isCurrent()) return null
    }
    try {
      const matched = await findTargetHistoryMessageBounded({
        sessionId: options.sessionId,
        targetMsgId: options.targetMsgId,
        runUid: options.runUid,
        signal: options.signal,
        isCurrent: options.isCurrent,
        invoke,
        maxPages,
      })
      if (options.signal.aborted || !options.isCurrent()) return null
      if (!matched) continue

      const status = typeof matched.runStatus === 'string' ? matched.runStatus.trim().toLowerCase() : undefined
      const errorCode = typeof matched.errorCode === 'string' ? matched.errorCode.trim() : undefined
      const historyActive = isActiveHistoryRun(matched)
      const cleanedText = sanitizeHistoryText(matched.text)

      if (historyActive) {
        // History projection has not yet reached terminal state (e.g. still "running" or placeholder text);
        // keep retrying instead of prematurely locking placeholder/streaming text as final output.
        continue
      }

      const candidate = {
        text: cleanedText,
        runStatus: status,
        errorCode,
        settled: true,
      }
      lastTerminalMatched = candidate
      if (!requireTerminalContent || cleanedText.trim() !== '') {
        return candidate
      }
    } catch {
      if (options.signal.aborted || !options.isCurrent()) return null
    }
  }
  return lastTerminalMatched
}

export async function reconcileFloatingArkoRun(
  options: ReconcileFloatingArkoRunOptions,
): Promise<FloatingReconcileResult> {
  const invoke = options.callArkmeImpl ?? (callArkme as unknown as FloatingCallArkmeFn)
  const handleCallStart = options.handleCallStartImpl ?? handleArkoCallStartClientAction
  const baseSleep = options.sleepImpl ?? abortableSleep
  const wakeableSleep = createWakeableSleep(baseSleep, options.registerWake)
  const now = options.nowImpl ?? Date.now
  const isHidden = options.isDocumentHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  const pollIntervalMs = options.pollIntervalMs ?? FLOATING_ARKO_POLL_INTERVAL_MS
  const hiddenPollIntervalMs = options.hiddenPollIntervalMs ?? FLOATING_ARKO_POLL_HIDDEN_INTERVAL_MS
  const maxBackoffMs = options.maxBackoffMs ?? FLOATING_ARKO_POLL_ERROR_MAX_BACKOFF_MS
  const maxDurationMs = options.maxDurationMs ?? FLOATING_ARKO_MAX_RECONCILE_DURATION_MS
  const retryDelaysMs = options.messageSyncRetryDelaysMs ?? FLOATING_ARKO_MESSAGE_SYNC_RETRY_DELAYS_MS
  const maxPages = options.messageSyncMaxPages ?? FLOATING_ARKO_MESSAGE_SYNC_MAX_PAGES

  const startedAt = now()
  let consecutiveErrors = 0
  let unsupportedWaitingToolHits = 0
  const completedCallStartActions = new Set<string>()
  const inflightCallStartActions = new Set<string>()
  const initialText = sanitizeHistoryText(options.initialText || '')
  let latestAssistantMsgId = options.assistantMsgId
  let latestError = options.initialError || ''
  let latestErrorCode = (options.initialErrorCode || '').trim()

  options.onProgress?.({ reconcileState: 'tracking' })

  while (!options.signal.aborted && options.isCurrent()) {
    try {
      const runStatus = await invoke<ArkmeArkoRunStatus>('arko.run.status', {
        sessionId: options.sessionId,
        runUid: options.runUid,
      }, options.signal)
      if (options.signal.aborted || !options.isCurrent()) return { outcome: 'aborted' }
      consecutiveErrors = 0

      if (runStatus.surfaceAssistantMsgId) {
        latestAssistantMsgId = runStatus.surfaceAssistantMsgId
      }
      const targetMsgId = latestAssistantMsgId
      const parsedFromStatus = targetMsgId !== undefined
        ? parseDesktopScreenshotActionFromRaw(
            runStatus.clientAction as Record<string, unknown> | undefined,
            {
              sessionId: options.sessionId,
              assistantMsgId: targetMsgId,
              runUid: options.runUid,
            },
          )
        : undefined
      if (parsedFromStatus) {
        return { outcome: 'screenshot', pendingScreenshot: parsedFromStatus, text: initialText || undefined }
      }

      const st = String(runStatus.status || '').trim().toLowerCase()
      if (st === 'waiting_tool') {
        const rawAction = runStatus.clientAction as Record<string, unknown> | undefined
        const actionKind = rawAction && typeof rawAction.kind === 'string' ? rawAction.kind.trim() : ''
        if (rawAction && actionKind === ARKO_CALL_START_CLIENT_ACTION_KIND) {
          unsupportedWaitingToolHits = 0
          const actionUid = String(rawAction.action_uid ?? '').trim() || `${options.runUid}:call_start`
          if (
            !completedCallStartActions.has(actionUid)
            && !inflightCallStartActions.has(actionUid)
            && targetMsgId !== undefined
          ) {
            inflightCallStartActions.add(actionUid)
            void Promise.resolve()
              .then(() => handleCallStart({
                sessionId: options.sessionId,
                assistantMsgId: targetMsgId,
                runUid: options.runUid,
                clientAction: rawAction,
              }))
              .then(ok => {
                if (ok) completedCallStartActions.add(actionUid)
              })
              .catch(() => {
                // Allow retry on subsequent poll after transient dispatch failure.
              })
              .finally(() => {
                inflightCallStartActions.delete(actionUid)
              })
          }
          options.onProgress?.({ reconcileState: 'tracking', runStatus: st, assistantMsgId: latestAssistantMsgId })
        } else if (actionKind !== '') {
          unsupportedWaitingToolHits += 1
          if (unsupportedWaitingToolHits >= 2) {
            return {
              outcome: 'unsupported_waiting_tool',
              text: initialText,
              statusNotice: '当前操作需在完整 Arko 对话中继续处理，可点击下方「立即刷新」或「前往完整对话 ↗」查看。',
              assistantMsgId: latestAssistantMsgId,
            }
          }
          options.onProgress?.({ reconcileState: 'tracking', runStatus: st, assistantMsgId: latestAssistantMsgId })
        } else {
          // waiting_tool without a clientAction payload yet: remain active and keep polling.
          unsupportedWaitingToolHits = 0
          options.onProgress?.({ reconcileState: 'tracking', runStatus: st, assistantMsgId: latestAssistantMsgId })
        }
      } else if (isArkoSurfaceRunActive(st)) {
        unsupportedWaitingToolHits = 0
        options.onProgress?.({ reconcileState: 'tracking', runStatus: st, assistantMsgId: latestAssistantMsgId })
      } else {
        // Terminal or waiting_user state reached.
        if (runStatus.errorCode) latestErrorCode = String(runStatus.errorCode).trim()
        options.onProgress?.({ reconcileState: 'syncing_message', runStatus: st, assistantMsgId: latestAssistantMsgId })

        let finalText = initialText
        let hasAuthoritativeFinalText = false
        const shouldFetchMessage = options.timedOut === true
          || !finalText.trim()
          || st === 'partial'
          || st === 'waiting_user'
          || st === 'completed'
          || st === 'failed'
        if (shouldFetchMessage) {
          const fetched = await fetchFloatingAssistantMessageWithRetry({
            sessionId: options.sessionId,
            targetMsgId,
            runUid: options.runUid,
            signal: options.signal,
            isCurrent: options.isCurrent,
            requireTerminalContent: st !== 'failed' && st !== 'expired' && st !== 'cancelled',
            callArkmeImpl: invoke,
            sleepImpl: baseSleep,
            retryDelaysMs,
            maxPages,
          })
          if (options.signal.aborted || !options.isCurrent()) return { outcome: 'aborted' }
          if (fetched?.settled && fetched.text.trim() !== '') {
            finalText = fetched.text
            hasAuthoritativeFinalText = true
          }
          if (!latestErrorCode && fetched?.errorCode) {
            latestErrorCode = fetched.errorCode
          }
        } else {
          hasAuthoritativeFinalText = finalText.trim() !== ''
        }

        if (st === 'failed' || st === 'expired') {
          const fallbackCode = latestErrorCode || (st === 'expired' ? 'execution_expired' : '')
          const errMsg = latestError
            || finalText.trim()
            || (st === 'expired'
              ? '这次处理等待过久已超时，请前往完整对话重新发起。'
              : 'Arko 执行失败，请前往完整对话查看或重试')
          return {
            outcome: 'failed',
            text: finalText.trim() === errMsg ? '' : finalText,
            errorCode: fallbackCode || undefined,
            errorMessage: errMsg,
            assistantMsgId: targetMsgId,
          }
        }
        if (st === 'partial') {
          return {
            outcome: 'partial',
            text: finalText || '任务已阶段性结束，请前往「完整对话 ↗」查看最新回复。',
            errorCode: latestErrorCode || undefined,
            statusNotice: '本次处理已阶段性结束，可前往「完整对话 ↗」查看完整记录或继续。',
            assistantMsgId: targetMsgId,
          }
        }
        if (st === 'cancelled') {
          return {
            outcome: 'completed',
            text: finalText || '已取消这次处理。',
            assistantMsgId: targetMsgId,
          }
        }
        if (!hasAuthoritativeFinalText || finalText.trim() === '') {
          return {
            outcome: 'message_sync_failed',
            text: initialText,
            statusNotice: initialText
              ? '回复已生成，但同步完整正文失败，已保留已收到片段，请点击「立即刷新」或「前往完整对话 ↗」查看。'
              : '回复已生成，但拉取正文失败，请点击「立即刷新」或「前往完整对话 ↗」查看。',
            assistantMsgId: targetMsgId,
          }
        }
        return {
          outcome: 'completed',
          text: finalText,
          assistantMsgId: targetMsgId,
        }
      }
    } catch {
      if (options.signal.aborted || !options.isCurrent()) return { outcome: 'aborted' }
      consecutiveErrors += 1
      options.onProgress?.({ reconcileState: 'reconnecting' })

      // Fallback terminal check via arko.messages (matching ArkmeArkoSurface resilience)
      const fallback = await fetchFloatingAssistantMessageWithRetry({
        sessionId: options.sessionId,
        targetMsgId: latestAssistantMsgId,
        runUid: options.runUid,
        signal: options.signal,
        isCurrent: options.isCurrent,
        requireTerminalContent: false,
        callArkmeImpl: invoke,
        sleepImpl: baseSleep,
        retryDelaysMs: [0],
        maxPages,
      })
      if (options.signal.aborted || !options.isCurrent()) return { outcome: 'aborted' }
      if (fallback?.settled && fallback.runStatus && !isArkoSurfaceRunActive(fallback.runStatus)) {
        const st = fallback.runStatus
        const code = fallback.errorCode || latestErrorCode
        if (st === 'failed' || st === 'expired') {
          const errMsg = fallback.text || latestError || 'Arko 执行失败，请前往完整对话查看或重试'
          return {
            outcome: 'failed',
            text: '',
            errorCode: code || undefined,
            errorMessage: errMsg,
            assistantMsgId: latestAssistantMsgId,
          }
        }
        if (st === 'partial') {
          return {
            outcome: 'partial',
            text: fallback.text || initialText || '任务已阶段性结束，请前往「完整对话 ↗」查看最新回复。',
            errorCode: code || undefined,
            statusNotice: '本次处理已阶段性结束，可前往「完整对话 ↗」查看完整记录或继续。',
            assistantMsgId: latestAssistantMsgId,
          }
        }
        if (st === 'cancelled') {
          return {
            outcome: 'completed',
            text: fallback.text || initialText || '已取消这次处理。',
            assistantMsgId: latestAssistantMsgId,
          }
        }
        let fallbackText = fallback.text
        if (fallbackText.trim() === '') {
          // History confirmed terminal status before final text persisted; run bounded short retries
          // (matching normal terminal backfill) instead of prematurely reporting message_sync_failed.
          options.onProgress?.({ reconcileState: 'syncing_message', runStatus: st, assistantMsgId: latestAssistantMsgId })
          const retried = await fetchFloatingAssistantMessageWithRetry({
            sessionId: options.sessionId,
            targetMsgId: latestAssistantMsgId,
            runUid: options.runUid,
            signal: options.signal,
            isCurrent: options.isCurrent,
            requireTerminalContent: true,
            callArkmeImpl: invoke,
            sleepImpl: baseSleep,
            retryDelaysMs: retryDelaysMs.slice(1).length > 0 ? retryDelaysMs.slice(1) : retryDelaysMs,
            maxPages,
          })
          if (options.signal.aborted || !options.isCurrent()) return { outcome: 'aborted' }
          if (retried?.settled && retried.text.trim() !== '') {
            fallbackText = retried.text
          }
        }
        if (fallbackText.trim() === '') {
          return {
            outcome: 'message_sync_failed',
            text: initialText,
            statusNotice: initialText
              ? '回复已生成，但同步完整正文失败，已保留已收到片段，请点击「立即刷新」或「前往完整对话 ↗」查看。'
              : '回复已生成，但拉取正文失败，请点击「立即刷新」或「前往完整对话 ↗」查看。',
            assistantMsgId: latestAssistantMsgId,
          }
        }
        return {
          outcome: 'completed',
          text: fallbackText,
          assistantMsgId: latestAssistantMsgId,
        }
      }
    }

    if (now() - startedAt >= maxDurationMs) {
      return {
        outcome: 'ceiling_reached',
        text: initialText,
        statusNotice: '任务处理时间较长，仍在后台同步中，可点击「立即刷新」或「前往完整对话 ↗」查看最新回复。',
        assistantMsgId: latestAssistantMsgId,
      }
    }

    const baseDelay = isHidden() ? hiddenPollIntervalMs : pollIntervalMs
    const retryDelay = consecutiveErrors === 0
      ? baseDelay
      : Math.min(maxBackoffMs, pollIntervalMs * (2 ** Math.min(consecutiveErrors - 1, 3)))
    const woke = await wakeableSleep(retryDelay, options.signal)
    if (!woke || !options.isCurrent()) return { outcome: 'aborted' }
  }

  return { outcome: 'aborted' }
}
