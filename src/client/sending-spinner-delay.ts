import { useEffect, useRef, useState } from 'react'

export const MESSAGE_SENDING_SPINNER_DELAY_MS = 500

export function resolveSendingSpinnerDelayMs(
  startedAtMillis: number | undefined,
  nowMillis: number,
  delayMs = MESSAGE_SENDING_SPINNER_DELAY_MS,
): number {
  if (delayMs <= 0) return 0
  if (typeof startedAtMillis === 'number' && Number.isFinite(startedAtMillis) && startedAtMillis > 0) {
    const remaining = startedAtMillis + delayMs - nowMillis
    if (remaining <= 0) return 0
    return Math.min(delayMs, remaining)
  }
  return delayMs
}

export function resolveConversationSendingTiming(
  itemUid: string,
  itemSendAtMillis: number,
  pendingTask?: { recordUid?: string; taskRef: string; createdAtMillis: number; content?: { sendAtMillis?: number } },
): { sendingKey: string; sendingStartedAtMillis: number | undefined } {
  const sendingKey = pendingTask ? (pendingTask.recordUid || pendingTask.taskRef) : itemUid
  const taskSendAtMillis = pendingTask?.content?.sendAtMillis
  const sendingStartedAtMillis =
    typeof taskSendAtMillis === 'number' && Number.isFinite(taskSendAtMillis) && taskSendAtMillis > 0
      ? taskSendAtMillis
      : Number.isFinite(itemSendAtMillis) && itemSendAtMillis > 0
        ? itemSendAtMillis
        : pendingTask && Number.isFinite(pendingTask.createdAtMillis) && pendingTask.createdAtMillis > 0
          ? pendingTask.createdAtMillis
          : undefined
  return { sendingKey, sendingStartedAtMillis }
}

/**
 * Delays showing a message sending spinner for `delayMs` (500ms) from send start so
 * fast requests never flash a spinner, while preserving the original deadline across
 * re-renders for the same `sendingKey` and resetting cleanly on view reuse or completion.
 */
export function useDelayedSendingSpinner(
  active: boolean,
  sendingKey: string | undefined,
  startedAtMillis: number | undefined,
  delayMs = MESSAGE_SENDING_SPINNER_DELAY_MS,
): boolean {
  const normalizedKey = sendingKey ?? ''
  const [revealed, setRevealed] = useState<{ token: number; key: string } | undefined>(undefined)
  const anchorRef = useRef<{ active: boolean; token: number; key: string; deadlineMs: number } | undefined>(undefined)
  const tokenRef = useRef(0)

  const now = active ? Date.now() : 0
  let deadlineMs = 0
  let token = tokenRef.current
  if (!active) {
    if (anchorRef.current?.active) anchorRef.current = undefined
  } else {
    const candidateDelay = resolveSendingSpinnerDelayMs(startedAtMillis, now, delayMs)
    const candidateDeadline = now + candidateDelay
    const existing = anchorRef.current
    if (existing && existing.active && existing.key === normalizedKey) {
      token = existing.token
      deadlineMs = candidateDeadline < existing.deadlineMs ? candidateDeadline : existing.deadlineMs
      existing.deadlineMs = deadlineMs
    } else {
      token = ++tokenRef.current
      deadlineMs = candidateDeadline
      anchorRef.current = { active: true, token, key: normalizedKey, deadlineMs }
    }
  }

  const immediate = active && deadlineMs <= now
  const visible = active && (immediate || (revealed?.token === token && revealed.key === normalizedKey))

  useEffect(() => {
    if (!active) {
      setRevealed(undefined)
      return
    }
    const remaining = deadlineMs - Date.now()
    if (remaining <= 0) {
      setRevealed(current => (current?.token === token && current.key === normalizedKey ? current : { token, key: normalizedKey }))
      return
    }
    const timer = setTimeout(() => {
      setRevealed({ token, key: normalizedKey })
    }, remaining)
    return () => clearTimeout(timer)
  }, [active, token, normalizedKey, deadlineMs])

  return visible
}
