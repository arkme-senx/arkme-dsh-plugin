import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { RecordingAnalysisResult } from '../../recording-analysis-contract.js'
import type {
  ArkmeRecordingDay,
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingSummaryModelConfig,
  ArkmeRecordingSummaryModelRouteUpdate,
  ArkmeRecordingVersion,
  ArkmeRecordingWindow,
} from '../../types.js'
import { callArkme } from '../api.js'
import { tr } from '../locale.js'
import { prepareRecordingTranscriptComparison, type PreparedRecordingComparison } from './prepare-recording-transcript-comparison.js'
import { errorMessage, type RecordingModelConfigState } from './recording-surface-helpers.js'

export interface UseRecordingAnalysisActionsOptions {
  selectedDate: Date
  selectedDateRef: MutableRefObject<number>
  entityAccount: string
  dayWindow: ArkmeRecordingWindow | undefined
  notificationWindow: ArkmeRecordingWindow | undefined
  stopPlayback: () => void
  setDay: (update: ArkmeRecordingDay | undefined | ((current: ArkmeRecordingDay | undefined) => ArkmeRecordingDay | undefined)) => void
  setSummaryVersionId: (value: string | ((current: string) => string)) => void
  setTimelineVersionId: (value: string | ((current: string) => string)) => void
  setExportNotice: (message: string) => void
}

/** Owns model config loading, summary/timeline generation & continuation, and transcript comparison setup. */
export function useRecordingAnalysisActions(options: UseRecordingAnalysisActionsOptions) {
  const {
    selectedDate,
    selectedDateRef,
    entityAccount,
    dayWindow,
    notificationWindow,
    stopPlayback,
    setDay,
    setSummaryVersionId,
    setTimelineVersionId,
    setExportNotice,
  } = options

  const [generatingKinds, setGeneratingKinds] = useState<Record<ArkmeRecordingProjectionKind, boolean>>({ summary: false, timeline: false })
  const projectionReads = useRef({ summary: 0, timeline: 0 })
  const [generationErrors, setGenerationErrors] = useState<Partial<Record<ArkmeRecordingProjectionKind, string>>>({})
  const generationAbortRef = useRef<Partial<Record<ArkmeRecordingProjectionKind, AbortController>>>({})
  const modelConfigAbortRef = useRef<AbortController>()
  const [modelConfig, setModelConfig] = useState<RecordingModelConfigState>({ state: 'loading' })
  const [modelConfigKind, setModelConfigKind] = useState<ArkmeRecordingProjectionKind>('summary')
  const [modelDialogKind, setModelDialogKind] = useState<ArkmeRecordingProjectionKind>()
  const [comparison, setComparison] = useState<PreparedRecordingComparison>()
  const [comparisonLoading, setComparisonLoading] = useState(false)
  const comparisonRequest = useRef<AbortController>()
  const comparisonTimeoutRef = useRef<ReturnType<typeof setTimeout>>()

  const cancelComparison = useCallback(() => {
    if (comparisonTimeoutRef.current !== undefined) {
      clearTimeout(comparisonTimeoutRef.current)
      comparisonTimeoutRef.current = undefined
    }
    comparisonRequest.current?.abort()
    comparisonRequest.current = undefined
    setComparisonLoading(false)
  }, [])

  useEffect(() => () => { cancelComparison() }, [cancelComparison])

  const loadModelConfig = (dialogKind?: ArkmeRecordingProjectionKind) => {
    const controller = new AbortController()
    const requestedDateStamp = selectedDate.getTime()
    modelConfigAbortRef.current?.abort()
    modelConfigAbortRef.current = controller
    setModelConfig({ state: 'loading' })
    const kind = dialogKind ?? 'summary'
    setModelConfigKind(kind)
    void callArkme<ArkmeRecordingSummaryModelConfig>('recordings.summary-model-config', { kind }, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        setModelConfig({ state: 'ready', value })
        if (dialogKind !== undefined && selectedDateRef.current === requestedDateStamp) {
          if (value.options.some(option => option.available === true)) setModelDialogKind(dialogKind)
          else setGenerationErrors(current => ({ ...current, [dialogKind]: tr('暂无可用生成模型，请稍后重试。') }))
        }
      })
      .catch(error => {
        if (controller.signal.aborted) return
        const message = errorMessage(error)
        setModelConfig({ state: 'error', message })
        if (dialogKind !== undefined && selectedDateRef.current === requestedDateStamp) {
          setGenerationErrors(current => ({ ...current, [dialogKind]: message }))
        }
      })
      .finally(() => {
        if (modelConfigAbortRef.current === controller) modelConfigAbortRef.current = undefined
      })
  }

  const generateRecording = async (kind: ArkmeRecordingProjectionKind, requestedRouteKey = '') => {
    if (generationAbortRef.current[kind] !== undefined) return
    projectionReads.current[kind]++
    const controller = new AbortController()
    generationAbortRef.current[kind] = controller
    const dateStamp = selectedDate.getTime()
    setGeneratingKinds(current => ({ ...current, [kind]: true }))
    setGenerationErrors(current => {
      const next = { ...current }
      delete next[kind]
      return next
    })
    try {
      const routeKey = requestedRouteKey.trim()
      const selectedModel = modelConfig.state === 'ready' ? modelConfig.value.options.find(option => option.routeKey === routeKey) : undefined
      if (!selectedModel || selectedModel.available !== true || (selectedModel.provider !== 'user-api' && !selectedModel.binding)) {
        throw new Error('模型目录已更新，请刷新后重新确认')
      }
      if (routeKey !== '' && modelConfig.state === 'ready' && routeKey !== modelConfig.value.effectiveRouteKey) {
        const updated = await callArkme<ArkmeRecordingSummaryModelRouteUpdate>(
          'recordings.analysis',
          { action: 'select', accountScope: entityAccount, routeKey, kind },
          controller.signal,
        )
        if (controller.signal.aborted) return
        setModelConfig(current => current.state !== 'ready' ? current : {
          state: 'ready',
          value: { ...current.value, effectiveRouteKey: updated.effectiveRouteKey, personalRouteKey: updated.effectiveRouteKey },
        })
      }
      const result = await callArkme<{ accountScope: string; section: ArkmeRecordingSection<ArkmeRecordingVersion> }>(
        'recordings.analysis',
        { action: 'generate', accountScope: entityAccount, dateStamp, kind, routeKey, ...(selectedModel?.binding ? { binding: selectedModel.binding } : {}), ...(dayWindow ? { window: dayWindow } : {}) },
        controller.signal,
      )
      const section = result.section
      if (controller.signal.aborted) return
      setDay(current => current?.dateStamp === dateStamp ? { ...current, [kind]: section } : current)
      const firstVersionId = section.items.find(version => version.selectable)?.id ?? ''
      if (kind === 'summary') setSummaryVersionId(firstVersionId)
      else setTimelineVersionId(firstVersionId)
    } catch (error) {
      if (!controller.signal.aborted) setGenerationErrors(current => ({ ...current, [kind]: errorMessage(error) }))
    } finally {
      if (generationAbortRef.current[kind] === controller) {
        delete generationAbortRef.current[kind]
        setGeneratingKinds(current => ({ ...current, [kind]: false }))
      }
    }
  }

  const continueRecording = async (kind: ArkmeRecordingProjectionKind, version: ArkmeRecordingVersion | undefined) => {
    if (!version?.continuationAvailable || generationAbortRef.current[kind]) return
    const controller = new AbortController()
    generationAbortRef.current[kind] = controller
    setGeneratingKinds(current => ({ ...current, [kind]: true }))
    setGenerationErrors(current => { const next = { ...current }; delete next[kind]; return next })
    try {
      const result = await callArkme<RecordingAnalysisResult>(
        'recordings.analysis',
        { action: 'continue', kind, dateStamp: selectedDate.getTime(), versionId: version.id, accountScope: entityAccount, ...(notificationWindow ? { window: notificationWindow } : {}) },
        controller.signal,
      )
      if (!controller.signal.aborted && 'section' in result) {
        const section = result.section
        setDay(current => current?.dateStamp === selectedDate.getTime() ? { ...current, [kind]: section } : current)
        const selectedId = section.items.find(item => item.selectable)?.id ?? ''
        if (kind === 'summary') setSummaryVersionId(selectedId)
        else setTimelineVersionId(selectedId)
      }
    } catch (error) {
      if (!controller.signal.aborted) setGenerationErrors(current => ({ ...current, [kind]: errorMessage(error) }))
    } finally {
      if (generationAbortRef.current[kind] === controller) {
        delete generationAbortRef.current[kind]
        setGeneratingKinds(current => ({ ...current, [kind]: false }))
      }
    }
  }

  const openModelDialog = (kind: ArkmeRecordingProjectionKind) => {
    if (modelConfig.state === 'loading') return
    setGenerationErrors(current => {
      const next = { ...current }
      delete next[kind]
      return next
    })
    loadModelConfig(kind)
  }

  const openComparison = async () => {
    if (comparisonRequest.current !== undefined) return
    const controller = new AbortController()
    comparisonRequest.current = controller
    setComparisonLoading(true)
    setExportNotice('')
    const timeout = setTimeout(() => {
      if (comparisonTimeoutRef.current === timeout) comparisonTimeoutRef.current = undefined
      controller.abort()
      if (comparisonRequest.current === controller) {
        comparisonRequest.current = undefined
        setComparisonLoading(false)
        setExportNotice('读取转写超时，请重试')
      }
    }, 30_000)
    comparisonTimeoutRef.current = timeout
    try {
      const prepared = await prepareRecordingTranscriptComparison(selectedDate.getTime(), controller.signal)
      if (!controller.signal.aborted) { stopPlayback(); setComparison(prepared) }
    } catch (reason) {
      if (!controller.signal.aborted) setExportNotice(errorMessage(reason))
    } finally {
      clearTimeout(timeout)
      if (comparisonTimeoutRef.current === timeout) comparisonTimeoutRef.current = undefined
      if (comparisonRequest.current === controller) { comparisonRequest.current = undefined; setComparisonLoading(false) }
    }
  }

  const configuredModelName = modelConfig.state === 'ready'
    ? modelConfig.value.options.find(option => option.routeKey === modelConfig.value.effectiveRouteKey)?.displayName ?? ''
    : ''

  return {
    generatingKinds,
    setGeneratingKinds,
    projectionReads,
    generationErrors,
    setGenerationErrors,
    generationAbortRef,
    modelConfig,
    modelConfigKind,
    modelConfigAbortRef,
    modelDialogKind,
    setModelDialogKind,
    configuredModelName,
    comparison,
    setComparison,
    comparisonLoading,
    cancelComparison,
    loadModelConfig,
    generateRecording,
    continueRecording,
    openModelDialog,
    openComparison,
  }
}
