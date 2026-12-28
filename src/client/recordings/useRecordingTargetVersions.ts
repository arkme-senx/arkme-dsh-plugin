import { useEffect, useRef, useState } from 'react'
import type { ArkmeRecordingDay, ArkmeRecordingDayPartial, ArkmeRecordingVersion } from '../../types.js'
import { callArkme } from '../api.js'
import { recordingCalendarDate } from '../display-time-zone.js'
import { dateKey, errorMessage } from './recording-surface-helpers.js'

export interface UseRecordingTargetVersionsOptions {
  recordingTarget: any
  entityAccount: string
  day: ArkmeRecordingDay | undefined
  dayLoading: boolean
  selectedDate: Date
  timeZone: string | undefined
  partsSummary: ArkmeRecordingDayPartial['summary'] | undefined
  partsTimeline: ArkmeRecordingDayPartial['timeline'] | undefined
  projectionLoading: (kind: 'summary' | 'timeline') => boolean
  setSummaryVersionId: (value: string | ((current: string) => string)) => void
  setTimelineVersionId: (value: string | ((current: string) => string)) => void
}

/** Tracks notification-targeted summary/timeline version availability with account-bound exact reads. */
export function useRecordingTargetVersions(options: UseRecordingTargetVersionsOptions) {
  const {
    recordingTarget,
    entityAccount,
    day,
    dayLoading,
    selectedDate,
    timeZone,
    partsSummary,
    partsTimeline,
    projectionLoading,
    setSummaryVersionId,
    setTimelineVersionId,
  } = options

  const appliedSummaryTarget = useRef<unknown>()
  const [missingSummaryTarget, setMissingSummaryTarget] = useState<any>()
  useEffect(() => {
    const target = recordingTarget
    if (target?.window || !target?.summary || dayLoading || projectionLoading('summary') || !day || day.dateStamp !== selectedDate.getTime()
      || dateKey(new Date(target.dateStamp)) !== dateKey(selectedDate) || appliedSummaryTarget.current === target) return
    const version = target.summary.versionId ? day.summary.items.find(item => item.id === target.summary!.versionId && item.selectable) : undefined
    if (version) setSummaryVersionId(version.id)
    if (!version && day.summary.state === 'processing') return
    appliedSummaryTarget.current = target
    setMissingSummaryTarget(target.summary.versionId && !version ? target : undefined)
  }, [recordingTarget, day, dayLoading, selectedDate, partsSummary])
  const summarySourceUnavailable = missingSummaryTarget !== undefined && missingSummaryTarget === recordingTarget
    && dateKey(new Date(missingSummaryTarget.dateStamp)) === dateKey(selectedDate)

  const appliedTimelineTarget = useRef<unknown>()
  const [missingTimelineTarget, setMissingTimelineTarget] = useState<any>()
  useEffect(() => {
    const target = recordingTarget
    if (target?.window || !target?.timeline || dayLoading || projectionLoading('timeline') || !day || day.dateStamp !== selectedDate.getTime()
      || dateKey(new Date(target.dateStamp)) !== dateKey(selectedDate) || appliedTimelineTarget.current === target) return
    const version = target.timeline.versionId ? day.timeline.items.find(item => item.id === target.timeline!.versionId && item.selectable) : undefined
    if (version) setTimelineVersionId(version.id)
    if (!version && day.timeline.state === 'processing') return
    appliedTimelineTarget.current = target
    setMissingTimelineTarget(target.timeline.versionId && !version ? target : undefined)
  }, [recordingTarget, day, dayLoading, selectedDate, partsTimeline])
  const timelineSourceUnavailable = missingTimelineTarget !== undefined && missingTimelineTarget === recordingTarget
    && dateKey(new Date(missingTimelineTarget.dateStamp)) === dateKey(selectedDate)

  const [exactVersion, setExactVersion] = useState<{ account: string; target: unknown; version: ArkmeRecordingVersion | null; error?: string }>()
  const [exactVersionReadRevision, setExactVersionReadRevision] = useState(0)
  useEffect(() => {
    const target = recordingTarget
    const versionId = target?.summary?.versionId ?? target?.timeline?.versionId
    if (!target?.window || !versionId) { setExactVersion(undefined); return }
    const controller = new AbortController()
    const requestAccount = entityAccount
    if (target.summary) setSummaryVersionId(versionId); else setTimelineVersionId(versionId)
    setExactVersion(undefined)
    void callArkme<{ version: ArkmeRecordingVersion | null }>('recordings.workflow', {
      operation: 'version', versionId, kind: target?.summary ? 'summary' : 'timeline',
    }, controller.signal).then(result => {
      if (!controller.signal.aborted) setExactVersion({ account: requestAccount, target, version: result.version })
    }).catch(error => { if (!controller.signal.aborted) setExactVersion({ account: requestAccount, target, version: null, error: errorMessage(error) }) })
    return () => controller.abort()
  }, [recordingTarget, entityAccount, exactVersionReadRevision])

  const exactTargetActive = recordingTarget !== undefined && (recordingTarget.window
    ? dateKey(new Date(`${recordingTarget.window.date}T12:00:00`))
    : dateKey(timeZone && (recordingTarget.segment || recordingTarget.identityHash) ? recordingCalendarDate(recordingTarget.startAtMillis, timeZone) : new Date(recordingTarget.dateStamp))) === dateKey(selectedDate)
  const exactTargetVersion = exactTargetActive && exactVersion?.target === recordingTarget && exactVersion?.account === entityAccount ? exactVersion : undefined

  const retryExactVersion = () => {
    setExactVersion(undefined)
    setExactVersionReadRevision(value => value + 1)
  }

  return { summarySourceUnavailable, timelineSourceUnavailable, exactTargetActive, exactTargetVersion, retryExactVersion }
}
