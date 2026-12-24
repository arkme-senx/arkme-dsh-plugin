import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArkmeRecordingTranscriptPage } from '../../types.js'
import { appendRecordingTranscriptPage, isRecordingViewChanged, RecordingViewUpdating, restoreRecordingTranscriptPrefix } from '../../recording-transcript-page.js'
import { callArkme } from '../api.js'

type ViewRecoveryBudget = { remaining: number }
function consumeRecovery(budget: ViewRecoveryBudget, count = 1): void {
  if (count > budget.remaining) throw new RecordingViewUpdating()
  budget.remaining -= count
}

/** One mounted day owns continuation and refresh. A revision replacement is
 * published atomically after restoring its loaded range; no mixed pages. */
export function useRecordingTranscriptPages(
  page: ArkmeRecordingTranscriptPage | undefined,
  scope: string,
  onChange: (value: ArkmeRecordingTranscriptPage) => void,
  originKeys?: readonly string[] | null,
) {
  const latest = useRef(page), currentScope = useRef(scope), publish = useRef(onChange)
  const latestOriginKeys = useRef(originKeys)
  latest.current = page; currentScope.current = scope; publish.current = onChange
  latestOriginKeys.current = originKeys
  const active = useRef<{ controller: AbortController; promise: Promise<ArkmeRecordingTranscriptPage | undefined>;
    budget: ViewRecoveryBudget; recoveries: number }>()
  const publishedView = useRef(page?.viewRef)
  const [loading, setLoading] = useState(false), [error, setError] = useState('')
  const [updating, setUpdating] = useState(false)
  useEffect(() => {
    setError(''); setLoading(false); setUpdating(false)
    return () => { active.current?.controller.abort(); active.current = undefined }
  }, [scope, page?.dateStamp, page?.transcriptSource])
  useEffect(() => {
    if (page?.viewRef !== publishedView.current) {
      active.current?.controller.abort(); active.current = undefined
      setError(''); setLoading(false); setUpdating(false)
    }
  }, [page?.viewRef])

  const read = useCallback(async (first?: ArkmeRecordingTranscriptPage, refresh = false, callerSignal?: AbortSignal,
    budget: ViewRecoveryBudget = { remaining: 2 }, force = false,
    beforePublish?: (page: ArkmeRecordingTranscriptPage) => boolean | void): Promise<ArkmeRecordingTranscriptPage | undefined> => {
    const requestedOwner = currentScope.current
    callerSignal?.throwIfAborted()
    while (active.current !== undefined) {
      // A poll must not replace a prefix while its continuation is in flight.
      const pending = active.current
      if (!refresh) {
        const value = await pending.promise
        // Joining an existing scroll must not give a full read extra retries.
        if (pending.budget !== budget) consumeRecovery(budget, pending.recoveries)
        return value
      }
      try { await pending.promise } catch { /* the refresh can repair a stale read */ }
    }
    callerSignal?.throwIfAborted()
    if (requestedOwner !== currentScope.current) throw new DOMException('录音读取已取消', 'AbortError')
    const start = latest.current, owner = currentScope.current
    if (start === undefined || !refresh && start.nextCursor === '') return start
    const controller = new AbortController()
    const abort = () => controller.abort()
    callerSignal?.addEventListener('abort', abort, { once: true })
    const ensureCurrent = () => {
      controller.signal.throwIfAborted()
      if (owner !== currentScope.current || latest.current?.viewRef !== start.viewRef) throw new DOMException('录音读取已取消', 'AbortError')
    }
    const fetchPage = async (cursor?: string) => {
      ensureCurrent()
      const activeOriginKeys = latestOriginKeys.current
      const value = await callArkme<ArkmeRecordingTranscriptPage>('recordings.transcript.page', {
        dateStamp: start.dateStamp, source: start.transcriptSource,
        ...(start.versionRef ? { versionRef: start.versionRef } : {}),
        ...(start.window ? { window: start.window } : {}),
        ...(activeOriginKeys && activeOriginKeys.length > 0 ? { originKeys: activeOriginKeys } : {}),
        ...(cursor ? { cursor } : {}),
      }, controller.signal)
      ensureCurrent()
      return value
    }
    const recover = async (wait: boolean) => {
      ensureCurrent()
      consumeRecovery(budget)
      operation.recoveries++
      if (!wait) return
      await new Promise<void>((resolve, reject) => {
        const abortWait = () => { clearTimeout(timer); reject(new DOMException('录音读取已取消', 'AbortError')) }
        const timer = setTimeout(() => { controller.signal.removeEventListener('abort', abortWait); resolve() }, 250)
        if (controller.signal.aborted) abortWait()
        else controller.signal.addEventListener('abort', abortWait, { once: true })
      })
      ensureCurrent()
    }
    const restore = async (initial?: ArkmeRecordingTranscriptPage, force = false) => {
      // A read action can restart twice, including all reconstructed pages.
      // Keep the validated prefix if concurrent writes do not settle.
      for (;;) {
        try {
          return await restoreRecordingTranscriptPrefix(start, initial ?? await fetchPage(), fetchPage, controller.signal, force)
        } catch (reason) {
          if (!isRecordingViewChanged(reason)) throw reason
          initial = undefined
          await recover(true)
        }
      }
    }
    setLoading(true); setError('')
    const operation = { controller, budget, recoveries: 0, promise: Promise.resolve<ArkmeRecordingTranscriptPage | undefined>(undefined) }
    operation.promise = (async () => {
      try {
        let merged: ArkmeRecordingTranscriptPage
        if (refresh) merged = await restore(first, force)
        else {
          try { merged = appendRecordingTranscriptPage(start, await fetchPage(start.nextCursor)) }
          catch (reason) {
            if (!isRecordingViewChanged(reason)) throw reason
            await recover(false)
            merged = await restore()
          }
        }
        ensureCurrent()
        if (beforePublish && beforePublish(merged) === false) return undefined
        setUpdating(false)
        latest.current = merged; publishedView.current = merged.viewRef; publish.current(merged)
        return merged
      } catch (reason) {
        if (!controller.signal.aborted && owner === currentScope.current && !(reason instanceof DOMException && reason.name === 'AbortError')) {
          setUpdating(reason instanceof RecordingViewUpdating)
          setError(reason instanceof RecordingViewUpdating ? '' : reason instanceof Error ? reason.message : '读取录音失败')
        }
        throw reason
      } finally {
        callerSignal?.removeEventListener('abort', abort)
        if (active.current === operation) { active.current = undefined; setLoading(false) }
      }
    })()
    active.current = operation
    return await operation.promise
  }, [])

  const next = useCallback(() => read(), [read])
  const refresh = useCallback((
    first: ArkmeRecordingTranscriptPage,
    signal?: AbortSignal,
    force = false,
    beforePublish?: (page: ArkmeRecordingTranscriptPage) => boolean | void,
  ) => read(first, true, signal, undefined, force, beforePublish), [read])
  const through = useCallback(async (time?: number, signal?: AbortSignal, shared = false): Promise<ArkmeRecordingTranscriptPage | undefined> => {
    signal?.throwIfAborted()
    const owner = currentScope.current
    let value = latest.current
    const cursors = new Set<string>()
    // Full-text consumers share the same budget across every continuation.
    const budget: ViewRecoveryBudget = { remaining: 2 }
    while (value !== undefined && value.nextCursor !== '' && (time === undefined || (value.items.at(-1)?.startAtMillis ?? 0) <= time)) {
      signal?.throwIfAborted()
      if (owner !== currentScope.current) throw new DOMException('录音读取已取消', 'AbortError')
      const cursor = `${value.viewRef}:${value.nextCursor}`
      if (cursors.has(cursor)) throw new Error('录音分页未前进')
      cursors.add(cursor)
      value = await read(undefined, false, shared ? undefined : signal, budget)
    }
    signal?.throwIfAborted()
    if (owner !== currentScope.current) throw new DOMException('录音读取已取消', 'AbortError')
    return value
  }, [read])

  return { next, refresh, through, loading, error, updating }
}
