import { useEffect, useMemo, useRef, useState } from 'react'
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

function isOverviewStaleError(error: unknown): boolean {
  if (error instanceof ArkmeClientError && error.body.code === 'recording-view-changed') {
    return true
  }
  return error instanceof Error && /全天概览版本不匹配|转写.*已更新|录音内容已更新|\b409\b/.test(error.message)
}

const MAX_SILENT_OVERVIEW_RECOVERIES = 3
const OVERVIEW_STALE_COOLDOWN_MS = 1_500

export async function readRecordingDailyMetrics(first: ArkmeRecordingTranscriptPage,
  read: (cursor: string) => Promise<ArkmeRecordingTranscriptPage>, signal: AbortSignal) {
  return (await readRecordingDayOverview(first, read, signal)).metrics
}

export function useRecordingDayOverview(page: ArkmeRecordingTranscriptPage | undefined, scope: string, active: boolean, refreshVersion: string | number = 0,
  cached?: { cache: RecordingDayCache; account: string; onStale?: () => void }) {
  const latest = useRef(page)
  const lastComplete = useRef<{ scope: string; key: string; viewRef: string; value: RecordingDayOverview }>()
  const staleRecoveries = useRef<{ scope: string; count: number }>({ scope: '', count: 0 })
  const onStaleRef = useRef(cached?.onStale)
  onStaleRef.current = cached?.onStale
  latest.current = page
  if (lastComplete.current?.scope !== scope) lastComplete.current = undefined
  if (staleRecoveries.current.scope !== scope) staleRecoveries.current = { scope, count: 0 }
  const key = recordingDayOverviewKey(page, scope, refreshVersion)
  const retained = cached?.cache.getOverview(scope, cached.account, key)
  const [result, setResult] = useState<{ key: string; viewRef?: string; value?: RecordingDayOverview; error?: string; staleUpdating?: boolean; staleNotice?: string }>()
  const [retryRevision, setRetryRevision] = useState(0)
  const retryKey = useRef<string>()
  const preserveStaleBudget = useRef(false)
  useEffect(() => {
    const first = latest.current
    if (!active || first === undefined || first.state === 'error') return
    const savedEntry = cached?.cache.getOverviewEntry(scope, cached.account, key)
    const retry = retryKey.current === key
    const preserveBudget = preserveStaleBudget.current
    retryKey.current = undefined
    preserveStaleBudget.current = false
    if (savedEntry && savedEntry.verified && !retry) {
      staleRecoveries.current = { scope, count: 0 }
      lastComplete.current = { scope, key, viewRef: first.viewRef, value: savedEntry.value }; setResult({ key, viewRef: first.viewRef, value: savedEntry.value }); return
    }
    if (savedEntry && !retry) {
      // Display SQLite-hydrated overview immediately while running one background SWR check
      // (with known_snapshot_id + known_overview_hash) so metadata changes never stay stale.
      lastComplete.current = { scope, key, viewRef: first.viewRef, value: savedEntry.value }
    }
    const controller = new AbortController()
    let staleTimer: ReturnType<typeof setTimeout> | undefined
    if (!savedEntry || retry) setResult(preserveBudget ? { key, staleUpdating: true } : undefined)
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
        staleRecoveries.current = { scope, count: 0 }
        cached?.cache.setOverview(scope, cached.account, key, first.viewRef, value, { verified: true })
        lastComplete.current = { scope, key, viewRef: first.viewRef, value }; setResult({ key, viewRef: first.viewRef, value })
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        if (isOverviewStaleError(error)) {
          const attempts = staleRecoveries.current.scope === scope ? staleRecoveries.current.count + 1 : 1
          staleRecoveries.current = { scope, count: attempts }
          if (attempts <= MAX_SILENT_OVERVIEW_RECOVERIES) {
            setResult({ key, staleUpdating: true })
            staleTimer = setTimeout(() => {
              if (controller.signal.aborted) return
              if (onStaleRef.current) onStaleRef.current()
              else { retryKey.current = key; setRetryRevision(value => value + 1) }
            }, OVERVIEW_STALE_COOLDOWN_MS)
          } else {
            setResult({ key, staleNotice: '转写持续更新中，请稍后刷新' })
          }
          return
        }
        if (savedEntry && !retry) {
          // Keep hydrated cached overview usable if background SWR fails offline.
          lastComplete.current = { scope, key, viewRef: first.viewRef, value: savedEntry.value }
          setResult({ key, viewRef: first.viewRef, value: savedEntry.value })
        } else {
          setResult({ key, error: error instanceof Error ? error.message : '读取全天录音概览失败' })
        }
      }
    })
    return () => { controller.abort(); if (staleTimer !== undefined) clearTimeout(staleTimer) }
  }, [key, active, retryRevision])
  const current = active && result?.key === key ? result : undefined
  const previous = active && page !== undefined && page.state !== 'error'
    ? retained ?? (lastComplete.current?.scope === scope ? lastComplete.current.value : undefined) : undefined
  // Storage/input counters are authoritative for the whole window on every
  // page; refreshing them must not rescan the unchanged transcript snapshot.
  const resolved = current?.value ?? previous
  const resolvedViewRef = current?.value !== undefined
    ? current.viewRef
    : active && page !== undefined && page.state !== 'error'
      ? (retained !== undefined ? page.viewRef : (lastComplete.current?.scope === scope ? lastComplete.current.viewRef : undefined))
      : undefined
  // Distinguish an overview verified for the exact current version key (including presentationRef /
  // speaker identity hash) from a stale lastComplete visual fallback retained across errors.
  const resolvedKey = current?.value !== undefined
    ? current.key
    : active && page !== undefined && page.state !== 'error'
      ? (retained !== undefined ? key : (lastComplete.current?.scope === scope ? lastComplete.current.key : undefined))
      : undefined
  const isCurrent = Boolean(active && page !== undefined && page.state !== 'error' && resolved !== undefined && resolvedKey === key)
  const value = useMemo(() => (
    resolved && resolved.metrics && page?.dailyMetrics
      ? { ...resolved, metrics: { ...page.dailyMetrics, textCount: resolved.metrics.textCount, speakerTextCounts: resolved.metrics.speakerTextCounts } }
      : resolved
  ), [resolved, page?.dailyMetrics])
  return {
    value,
    viewRef: resolvedViewRef,
    resolvedKey,
    targetKey: key,
    isCurrent,
    loading: active && page !== undefined && page.state !== 'error' && current === undefined && retained === undefined,
    error: current?.error ?? '',
    staleUpdating: current?.staleUpdating === true,
    staleNotice: current?.staleNotice ?? '',
    retry: () => {
      staleRecoveries.current = { scope, count: 0 }
      preserveStaleBudget.current = false
      retryKey.current = key
      setRetryRevision(value => value + 1)
    },
    retryAfterSync: () => {
      preserveStaleBudget.current = true
      retryKey.current = key
      setRetryRevision(value => value + 1)
    },
    prepareManualSync: () => {
      staleRecoveries.current = { scope, count: 0 }
      preserveStaleBudget.current = false
      setResult({ key, staleUpdating: true })
    },
    abortStaleSync: () => {
      setResult({ key, staleNotice: '转写持续更新中，请稍后刷新' })
    },
  }
}

export function useRecordingDailyMetrics(page: ArkmeRecordingTranscriptPage | undefined, scope: string, active: boolean) {
  return useRecordingDayOverview(page, scope, active).value?.metrics
}
