import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { ArkmeArkoRunStatus } from '../../types.js'
import { callArkme } from '../api.js'

export const ARKO_SURFACE_ACTIVE_RUN_STATUSES = new Set([
  'accepted',
  'queued',
  'running',
  'stream_timeout',
  'waiting_tool',
])

export const ARKO_THREAD_ACTIVE_RUN_STATUSES = new Set([
  'queued',
  'running',
  'waiting_tool',
  'stream_timeout',
])

export function isArkoSurfaceRunActive(status: string | undefined): boolean {
  return status !== undefined && ARKO_SURFACE_ACTIVE_RUN_STATUSES.has(status)
}

export function isArkoThreadRunActive(status: string | undefined): boolean {
  return status !== undefined && ARKO_THREAD_ACTIVE_RUN_STATUSES.has(status)
}

/**
 * Sleeps for `delayMillis` while resolving early (with `false`) if `signal` aborts.
 * Always removes its `abort` listener when the timer fires so polling loops never
 * accumulate closures on a long-lived `AbortSignal`.
 */
export function abortableSleep(delayMillis: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, Math.max(0, delayMillis))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface ArkoAccountGuard {
  readonly accountKey: string | undefined
  isCurrent(signal?: AbortSignal): boolean
}

export function createArkoAccountGuard(
  getAccountKey: () => string | undefined,
  expectedAccountKey: string | undefined,
): ArkoAccountGuard {
  return {
    accountKey: expectedAccountKey,
    isCurrent(signal?: AbortSignal): boolean {
      return !signal?.aborted && getAccountKey() === expectedAccountKey
    },
  }
}

export interface PollArkoRunStatusOptions {
  sessionId: number
  runUid: string
  signal: AbortSignal
  intervalMillis?: number
  maxAttempts?: number
  maxConsecutiveErrors?: number
  isCurrent?: () => boolean
  onStatus: (status: ArkmeArkoRunStatus, attempt: number) => 'continue' | 'stop' | Promise<'continue' | 'stop'>
  onError?: (error: unknown, attempt: number, consecutiveErrors: number) => 'continue' | 'stop' | Promise<'continue' | 'stop'>
}

export async function pollArkoRunStatus(options: PollArkoRunStatusOptions): Promise<'stopped' | 'aborted' | 'exhausted'> {
  const intervalMillis = options.intervalMillis ?? 1_200
  const maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY
  const maxConsecutiveErrors = options.maxConsecutiveErrors ?? Number.POSITIVE_INFINITY
  const stillCurrent = () => !options.signal.aborted && (options.isCurrent?.() ?? true)
  let consecutiveErrors = 0

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const slept = await abortableSleep(intervalMillis, options.signal)
    if (!slept || !stillCurrent()) return 'aborted'
    try {
      const status = await callArkme<ArkmeArkoRunStatus>('arko.run.status', {
        sessionId: options.sessionId,
        runUid: options.runUid,
      }, options.signal)
      consecutiveErrors = 0
      if (!stillCurrent()) return 'aborted'
      const decision = await options.onStatus(status, attempt)
      if (!stillCurrent()) return 'aborted'
      if (decision === 'stop') return 'stopped'
    } catch (error) {
      if (!stillCurrent()) return 'aborted'
      consecutiveErrors += 1
      if (options.onError) {
        const decision = await options.onError(error, attempt, consecutiveErrors)
        if (!stillCurrent()) return 'aborted'
        if (decision === 'stop') return 'stopped'
      }
      if (consecutiveErrors >= maxConsecutiveErrors) return 'stopped'
    }
  }
  return 'exhausted'
}

/**
 * Tracks component-owned `setTimeout` handles and clears every pending timer on unmount
 * so delayed focus/notice callbacks never run after teardown.
 */
export function useManagedTimeouts(): {
  schedule: (callback: () => void, delayMillis: number) => ReturnType<typeof setTimeout>
  clearAll: () => void
} {
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())

  const clearAll = useCallback(() => {
    timersRef.current.forEach(timer => clearTimeout(timer))
    timersRef.current.clear()
  }, [])

  const schedule = useCallback((callback: () => void, delayMillis: number) => {
    const timer = setTimeout(() => {
      timersRef.current.delete(timer)
      callback()
    }, delayMillis)
    timersRef.current.add(timer)
    return timer
  }, [])

  useEffect(() => clearAll, [clearAll])

  return useMemo(() => ({ schedule, clearAll }), [schedule, clearAll])
}
