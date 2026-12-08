import { useEffect, useRef, useState } from 'react'
import type { ArkmeRecordingTranscriptPage } from '../../types.js'
import { ArkmeClientError, callArkme } from '../api.js'
import { readRecordingDayOverview, recordingDayOverviewKey, type RecordingDayOverview } from './recording-day-overview.js'
import type { RecordingDayCache } from './recording-day-cache.js'
export type { RecordingDailyMetricsProjection } from './recording-day-overview.js'

function isUnsupportedOverviewError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) {
    return error.body.code === 'operation-unknown'
      || error.body.code === 'recording-cursor-invalid'
      || error.body.code === 'recording-ref-invalid'
      || error.body.code === 'recording-source-invalid'
  }
  return error instanceof Error && /unexpected operation/i.test(error.message)
}

export async function readRecordingDailyMetrics(first: ArkmeRecordingTranscriptPage,
  read: (cursor: string) => Promise<ArkmeRecordingTranscriptPage>, signal: AbortSignal) {
  return (await readRecordingDayOverview(first, read, signal)).metrics
}

export function useRecordingDayOverview(page: ArkmeRecordingTranscriptPage | undefined, scope: string, active: boolean, refreshVersion: string | number = 0,
  cached?: { cache: RecordingDayCache; account: string }) {
  const latest = useRef(page)
  const lastComplete = useRef<{ scope: string; value: RecordingDayOverview }>()
  latest.current = page
  if (lastComplete.current?.scope !== scope) lastComplete.current = undefined
  const key = recordingDayOverviewKey(page, scope, refreshVersion)
  const retained = cached?.cache.getOverview(scope, cached.account, key)
  const [result, setResult] = useState<{ key: string; value?: RecordingDayOverview; error?: string }>()
  const [retryRevision, setRetryRevision] = useState(0)
  const retryKey = useRef<string>()
  useEffect(() => {
    const first = latest.current
    if (!active || first === undefined || first.state === 'error') return
    const savedEntry = cached?.cache.getOverviewEntry(scope, cached.account, key)
    const retry = retryKey.current === key
    retryKey.current = undefined
    if (savedEntry && savedEntry.verified && !retry) {
      lastComplete.current = { scope, value: savedEntry.value }; setResult({ key, value: savedEntry.value }); return
    }
    if (savedEntry && !retry) {
      // Display SQLite-hydrated overview immediately while running one background SWR check
      // (with known_snapshot_id + known_overview_hash) so metadata changes never stay stale.
      lastComplete.current = { scope, value: savedEntry.value }
    }
    const controller = new AbortController()
    if (!savedEntry || retry) setResult(undefined)
    const fallbackOverview = () => readRecordingDayOverview(first, cursor => callArkme<ArkmeRecordingTranscriptPage>('recordings.transcript.page', {
      dateStamp: first.dateStamp, source: first.transcriptSource, cursor,
      ...(first.versionRef ? { versionRef: first.versionRef } : {}),
      ...(first.window ? { window: first.window } : {}),
    }, controller.signal, { priority: 'background' }), controller.signal)
    const shouldCallHostOverview = !first.versionRef && (first.nextCursor !== '' || (first.retainedSnapshot === true && savedEntry !== undefined && !savedEntry.verified))
    const pending = shouldCallHostOverview ? callArkme<RecordingDayOverview & { viewRef: string }>('recordings.day.overview', {
      dateStamp: first.dateStamp,
      viewRef: first.viewRef,
      cursor: first.nextCursor,
      ...(first.retainedSnapshot ? {
        retainedSnapshot: true,
        source: first.transcriptSource,
        ...(first.window ? { window: first.window } : {}),
      } : {}),
    }, controller.signal, { priority: 'background' }).then(value => {
      if (first.retainedSnapshot && (typeof value?.viewRef !== 'string' || !Array.isArray(value?.items))) {
        return savedEntry ? savedEntry.value : fallbackOverview()
      }
      if (value.viewRef !== first.viewRef || !Array.isArray(value.items)) throw new Error('全天概览版本不匹配，请重新读取')
      return value
    }).catch(error => {
      if (first.retainedSnapshot && !controller.signal.aborted && isUnsupportedOverviewError(error)) {
        return savedEntry ? savedEntry.value : fallbackOverview()
      }
      throw error
    }) : fallbackOverview()
    void pending.then(value => {
      if (!controller.signal.aborted) {
        cached?.cache.setOverview(scope, cached.account, key, first.viewRef, value, { verified: true })
        lastComplete.current = { scope, value }; setResult({ key, value })
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        if (savedEntry && !retry) {
          // Keep hydrated cached overview usable if background SWR fails offline.
          lastComplete.current = { scope, value: savedEntry.value }
          setResult({ key, value: savedEntry.value })
        } else {
          setResult({ key, error: error instanceof Error ? error.message : '读取全天录音概览失败' })
        }
      }
    })
    return () => { controller.abort() }
  }, [key, active, retryRevision])
  const current = active && result?.key === key ? result : undefined
  const previous = active && page !== undefined && page.state !== 'error'
    ? retained ?? (lastComplete.current?.scope === scope ? lastComplete.current.value : undefined) : undefined
  // Storage/input counters are authoritative for the whole window on every
  // page; refreshing them must not rescan the unchanged transcript snapshot.
  const resolved = current?.value ?? previous
  const value = resolved && resolved.metrics && page?.dailyMetrics ? { ...resolved,
    metrics: { ...page.dailyMetrics, textCount: resolved.metrics.textCount, speakerTextCounts: resolved.metrics.speakerTextCounts } } : resolved
  return { value, loading: active && page !== undefined && page.state !== 'error' && current === undefined && retained === undefined,
    error: current?.error ?? '', retry: () => { retryKey.current = key; setRetryRevision(value => value + 1) } }
}

export function useRecordingDailyMetrics(page: ArkmeRecordingTranscriptPage | undefined, scope: string, active: boolean) {
  return useRecordingDayOverview(page, scope, active).value?.metrics
}
