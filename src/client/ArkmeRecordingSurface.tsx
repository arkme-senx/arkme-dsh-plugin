// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与横轴秒跳契约)
import { BookmarkSimple } from '@phosphor-icons/react/dist/icons/BookmarkSimple'
import { recordingCaptureNotice, recordingDayNeedsRefresh } from '../recording-transcript-page.js'
import { useRecordingDayWatchSync, useRecordingOverviewRecovery } from './recordings/useRecordingDayWatchSync.js'
import { recordingCalendarDate, recordingCivilKey, recordingDisplayWindow, useArkmeDisplayTimeZone } from './display-time-zone.js'
import { tr, useArkmeLocale, arkmeIntlLocale, calendarWeekdays } from './locale.js'
import { RecordingSourceNotice } from './recordings/RecordingSourceNotice.js'
import { LocalRecorderEntry } from './recordings/LocalRecorderEntry.js'
import { RecordingVoiceTriggerEntry } from './recordings/RecordingVoiceTriggers.js'
import { RecordingProcessingVersion } from './recordings/RecordingProcessingVersion.js'
import { useRecordingTranscriptPages } from './recordings/useRecordingTranscriptPages.js'
import { useRecordingTranscriptExport } from './recordings/useRecordingTranscriptExport.js'
import { RecordingTranscriptExportButton } from './recordings/RecordingTranscriptExportButton.js'
import { downloadRecordingText } from './recordings/recording-surface-export.js'
import {
  OriginHoverStyle,
  RecordingModelDialog,
  RecordingTimelineDetailDialog,
  RecordingTimelineEvents,
  RecordingTourSample,
  RecordingTranscriptInteractionsStyle,
  StatusBanner,
  VersionPicker,
  dateKey,
  errorMessage,
  lunarDayLabel,
  monthCalendarCells,
  monthStart,
  reconcileRecordingVersionId,
  recordingGenerationFailureMessage,
  recordingSurfaceDetailStyles,
  resolveSavedRecordingDate,
  startOfLocalDay,
  timeLabel,
  versionLabel,
  type RecordingModelConfigState,
  type RecordingSurfaceTab,
} from './recordings/recording-surface-helpers.js'
import { useRecordingDayPolling } from './recordings/useRecordingDayPolling.js'
import { useRecordingAnalysisActions } from './recordings/useRecordingAnalysisActions.js'
import { useRecordingSurfacePersistence } from './recordings/useRecordingSurfacePersistence.js'
import { useRecordingCalendarAndDayLoad } from './recordings/useRecordingCalendarAndDayLoad.js'
import { useRecordingWatchPlayback } from './recordings/useRecordingWatchPlayback.js'
import { useRecordingSpeakerActions } from './recordings/useRecordingSpeakerActions.js'
import { useRecordingTranscriptNavigation } from './recordings/useRecordingTranscriptNavigation.js'
import { RecordingWatchNoticeStrip } from './recordings/RecordingWatchNoticeStrip.js'
import { useRecordingWatchSessionSets } from './recordings/useRecordingWatchSessionSets.js'
import { useRecordingTranscriptSearch } from './recordings/useRecordingTranscriptSearch.js'
import { useRecordingTargetVersions } from './recordings/useRecordingTargetVersions.js'
import { RecordingNotificationVersionNotice, RecordingTranscriptEdgeControl, RecordingTranscriptToolbar } from './recordings/RecordingSurfacePanels.js'
import { RecordingDayCache, recordingDayCache, type RecordingCachedTab, type RecordingDayView } from './recordings/recording-day-cache.js'
import { RecordingPlaybackToggle } from './recordings/RecordingPlaybackToggle.js'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { captureRecordingScrollAnchor, restoreRecordingContextAnchor, restoreRecordingScrollAnchor, type RecordingScrollAnchor } from './recordings/recording-scroll-anchor.js'
import { RecordingTranscriptSelectionBar } from './recordings/RecordingTranscriptSelectionBar.js'
import { useTranscriptInteractions, type TranscriptInteractionRow } from './TranscriptInteractions.js'
import { RecordingSpeechStatistics, type SpeechSource } from './recordings/RecordingSpeechStatistics.js'
import { RecordingEntityPanel } from './recordings/RecordingEntityPanel.js'
import { useRecordingEntities } from './recordings/use-recording-entities.js'
import type { RecordingEntityOccurrence } from '../recording-entity-contract.js'
import { createRecordingEntityUnderliner, type VerifiedRecordingOccurrenceSpan } from './recordings/recording-entity-underlines.js'
import { CircleNotch } from '@phosphor-icons/react/dist/icons/CircleNotch'
import { FileAudio } from '@phosphor-icons/react/dist/icons/FileAudio'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArkmeRecordingFiles, type RecordingFilesCount } from './recordings/ArkmeRecordingFiles.js'
import { ArkmeRecordingPresence } from './recordings/ArkmeRecordingPresence.js'
import { RecordingTotalMetricsLoader } from './recordings/RecordingTotalMetrics.js'
import { cacheRecordingDayTotals } from './recordings/use-recording-month-totals.js'
import { isAuthoritativeBusinessFailedTranscript, reconcileRecordingDayRefresh } from './recordings/recording-day-refresh.js'
import { mergeRecordingDayParts } from './recordings/recording-day-parts.js'
import { resolveRecordingSearchTarget } from './recordings/recording-search-target.js'
import { createPortal } from 'react-dom'
import { ArkmeCalendarMonthHeader } from './ArkmeCalendarMonthHeader.js'
import { ArkmeCalendarLunarDate } from './ArkmeCalendarLunarDate.js'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { Fingerprint } from '@phosphor-icons/react/dist/icons/Fingerprint'
import { HourglassSimple } from '@phosphor-icons/react/dist/icons/HourglassSimple'
import { UploadSimple } from '@phosphor-icons/react/dist/icons/UploadSimple'
import { RecognizedSpeakerEntry } from './recordings/RecognizedSpeakerEntry.js'
import type {
  ArkmeRecordingCachedDaySnapshot,
  ArkmeRecordingCalendarDay,
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingDay,
  ArkmeRecordingDayPartial,
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingSummaryModelConfig,
  ArkmeRecordingSummaryModelRouteUpdate,
  ArkmeRecordingSurfaceDayViewState,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingTranscriptSeekPage,
  ArkmeRecordingWorkbenchItem,
  ArkmeRecordingVersion,
  ArkmeRecordingTimelineEvent,
} from '../types.js'
import { isRecordingLocalDateOnOrAfterMinimum } from '../recording-time.js'
import { recordingCoverageContains } from '../recording-coverage.js'
import { arkmeTheme } from './arkme-theme.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeUi } from './ui-controller.js'
import { ArkmeRecordingImportTrigger, recordingImportLocalInputValue, type RecordingImportFeedback } from './recordings/ArkmeRecordingImportDialog.js'
import { ArkmeDirectRecordingButton, ArkmeDirectRecordingStatus } from './recordings/ArkmeDirectRecording.js'
import { useLocalRecordingCoverage } from './recordings/recording-coverage.js'
import { ArkmeRecordingSpeakerEditor, type RecordingSpeakerPopoverAnchor, type RecordingSpeakerUpdateFeedback } from './recordings/ArkmeRecordingSpeakerEditor.js'
import { recordingDayIsEmpty } from './recordings/recording-day-empty.js'
import { RecordingTranscriptTimeline } from './recordings/RecordingTranscriptTimeline.js'
import {
  OriginKindIcon,
  RecordingOriginTransitionDivider,
  SingleOriginHeaderPill,
  TranscriptOriginBadge,
  TranscriptOriginPopover,
  computeOriginPopoverPosition,
  type TranscriptOriginPopoverTarget,
} from './recordings/RecordingOriginBadge.js'
import { RecordingOriginBar } from './recordings/RecordingOriginBar.js'
import {
  isOriginTransitionBoundary,
  readOriginIndicatorsPreference,
  shouldShowInlineOriginBadges,
  writeOriginIndicatorsPreference,
  type RecordingOriginVisual,
} from './recordings/recording-origin-presentation.js'
import { useRecordingOriginFilter } from './recordings/useRecordingOriginFilter.js'
import { RecordingDayArrangements } from './recordings/RecordingDayArrangements.js'
import { recordingEmptyIllustration } from './recordings/recording-empty-illustration.js'
import { recordingSpeakerColor, recordingTranscriptContinuesSpeaker } from './recordings/recording-speaker-presentation.js'
import { recordingItemPlaybackRef, useRecordingPlayback, type RecordingPlaybackPositionStore } from './recordings/useRecordingPlayback.js'
import { RecordingTranscriptHistoryDialog } from './recordings/RecordingTranscriptHistoryDialog.js'
import { useRecordingTranscriptVersions } from './recordings/useRecordingTranscriptVersions.js'
import { RecordingDesktopIcon } from './recordings/RecordingDesktopIcon.js'
import { findRecordingTranscriptMatches, recordingTranscriptSearchHits, type RecordingTranscriptSearchHit } from './recordings/recording-transcript-search.js'
import { useRecordingDaySearchCandidates, useRecordingTranscriptLocation } from './recordings/useRecordingTranscriptLookup.js'
import { useRecordingTranscriptContext, type RecordingContextDirection } from './recordings/useRecordingTranscriptContext.js'
import { useRecordingTranscriptSeek, type RecordingSeekEdgeDirection } from './recordings/useRecordingTranscriptSeek.js'
import { recordingDayOverviewKey, type RecordingTimelineItem } from './recordings/recording-day-overview.js'
import { useRecordingWatch } from './recordings/useRecordingWatch.js'
import { useRecordingCrossDayProbe } from './recordings/recording-cross-day-discovery.js'
import { useRecordingSeekReconcile } from './recordings/useRecordingSeekReconcile.js'
import { useRecordingLocatedReconcile } from './recordings/useRecordingLocatedReconcile.js'
import { isRecordingForeground, subscribeRecordingForeground } from './recordings/recording-foreground-lifecycle.js'
import { useRecordingDayOverview } from './recordings/useRecordingDailyMetrics.js'
import { RecordingTranscriptText } from './recordings/RecordingTranscriptText.js'
import { RecordingTranscriptComparison } from './recordings/RecordingTranscriptComparison.js'
import { RecordingTranscriptForward } from './recordings/RecordingTranscriptForward.js'
import { createRecordingForwardAttempt } from './recordings/recording-forward-client.js'
import { useRecordingTour } from './ArkmeRecordingTour.js'
import { RECORDING_FORWARD_MAX_SEGMENTS } from '../recording-forward-contract.js'

type RecordingTab = RecordingSurfaceTab

const colors = {
  base: arkmeTheme.base,
  layer1: arkmeTheme.layer1,
  layer2: arkmeTheme.layer2,
  input: arkmeTheme.input,
  subtle: arkmeTheme.subtle,
  hover: arkmeTheme.hover,
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  tertiary: arkmeTheme.tertiary,
  border: arkmeTheme.border,
  primaryAction: arkmeTheme.primaryAction,
  onPrimaryAction: arkmeTheme.onPrimaryAction,
  accent: arkmeTheme.accent,
  danger: arkmeTheme.danger,
  dangerSoft: arkmeTheme.dangerSoft,
  warning: arkmeTheme.warning,
  warningSoft: arkmeTheme.warningSoft,
}
const styles: Record<string, CSSProperties> = {
  root: { flex: 1, width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden', display: 'grid', gridTemplateColumns: '425px minmax(0,1fr)', columnGap: 16, alignItems: 'stretch', padding: '16px 12px 0', boxSizing: 'border-box', color: colors.text, background: colors.base },
  left: { width: 425, flex: 'none', minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: 'auto' },
  calendar: { width: 409, maxWidth: '100%', padding: '12px 18px 12px 12px', boxSizing: 'border-box', border: 0, background: 'transparent' },
  calendarGrid: { border: 0, background: 'transparent' },
  monthWeekdays: { height: 32, padding: '6px 2px 2px', display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', alignItems: 'center', textAlign: 'center' },
  monthWeekday: { fontSize: 12, lineHeight: '16px', color: colors.secondary },
  monthGrid: { padding: '4px 2px 2px', display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gridAutoRows: 62, gap: 4 },
  monthSpacer: { width: '100%', height: 62 },
  monthDay: { position: 'relative', width: '100%', height: 62, display: 'grid', alignContent: 'start', justifyItems: 'center', gap: 2, padding: '7px 0 4px', boxSizing: 'border-box', border: 0, borderRadius: 11, background: 'transparent', color: colors.text, cursor: 'pointer', font: 'inherit' },
  cellHeight: { height: 62 },
  daySelected: { background: colors.primaryAction, color: colors.onPrimaryAction },
  monthDayNumber: { fontSize: 14, lineHeight: '16px', fontWeight: 500 },
  lunar: { color: colors.tertiary, fontSize: 10, lineHeight: '14px' },
  monthDayDisabled: { opacity: .32, cursor: 'default' },
  monthDuration: { minWidth: 15, padding: '2px 4px', background: 'transparent', color: colors.secondary, fontSize: 10, lineHeight: '10px', fontWeight: 500 },
  monthDurationBrief: { color: colors.secondary },
  selectedMonthDuration: { color: colors.onPrimaryAction },
  dayImportMarker: { position: 'absolute', top: 4, right: 4, display: 'inline-flex', color: colors.accent },
  toolbar: { marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', alignItems: 'stretch', gap: 8 },
  calendarActionButton: { minHeight: 36, padding: '8px 6px', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, flexShrink: 0, whiteSpace: 'nowrap', border: `1px solid ${colors.border}`, borderRadius: 8, background: arkmeTheme.base, color: colors.text, cursor: 'pointer', font: 'inherit', fontSize: 14, fontWeight: 500 },
  content: { minWidth: 0, minHeight: 0, flex: 1, display: 'grid', gridTemplateRows: 'auto auto minmax(0,1fr)', gap: 8, paddingBottom: 12, boxSizing: 'border-box' },
  dateHeading: { minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', color: colors.text, fontSize: 14, fontWeight: 500, lineHeight: '20px', overflowWrap: 'anywhere' },
  dayTimeline: { minWidth: 0, minHeight: 0 },
  overviewNotices: { minWidth: 0 },
  overviewStatus: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 22, color: colors.secondary, fontSize: 12, lineHeight: '18px' },
  emptyDay: { minWidth: 0, minHeight: 0, paddingTop: 88, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', color: colors.text, fontSize: 13.286, lineHeight: '19.929px', letterSpacing: '.1557px' },
  emptyDayIllustration: { width: 186, height: 133, flex: 'none', display: 'block' },
  analysisEmptyPanel: { width: '100%', minHeight: '100%', padding: '40px 16px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, borderRadius: 12, background: colors.layer1 },
  analysisEmptyMessage: { color: colors.secondary, fontSize: 14, lineHeight: '20px' },
  analysisEmptyCopy: { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  analysisGenerateButton: { padding: 0, border: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: '20px' },
  analysis: { minWidth: 0, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: '32px minmax(0,1fr)', overflow: 'hidden' },
  tabs: { minWidth: 0, padding: '0 13px 0 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  tabList: { minWidth: 0, display: 'flex', alignItems: 'center', overflowX: 'auto', scrollbarWidth: 'thin' },
  tabSlot: { width: 115, flexShrink: 0, display: 'flex', alignItems: 'center' },
  tab: { position: 'relative', padding: '6px 4px', display: 'flex', alignItems: 'center', gap: 4, border: 0, borderRadius: 10, background: 'transparent', color: colors.secondary, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: '16px', letterSpacing: '.28px' },
  tabActive: { color: colors.text, fontWeight: 500 },
  tabIndicator: { position: 'absolute', left: '50%', bottom: 4, width: 10, height: 2, transform: 'translateX(-50%)', borderRadius: 22, background: colors.text },
  actionCluster: { display: 'flex', flex: 'none', alignItems: 'center', gap: 4 },
  analysisBody: { position: 'relative', display: 'grid', gridTemplateRows: 'minmax(0,1fr)', minWidth: 0, minHeight: 0 },
  transcriptToolbar: { position: 'absolute', top: 8, right: 12, zIndex: 2, display: 'flex', alignItems: 'center', gap: 4, maxWidth: 'calc(100% - 24px)', minWidth: 0, padding: 4, boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 10, background: colors.base },
  actionButton: { width: 28, height: 28, padding: 0, display: 'grid', placeItems: 'center', border: 0, borderRadius: 10, background: 'transparent', color: colors.secondary, cursor: 'pointer' },
  pane: { minWidth: 0, minHeight: 0, padding: '14px 18px 24px', boxSizing: 'border-box', overflowY: 'auto', overscrollBehavior: 'contain', border: `1px solid ${colors.border}`, borderBottom: 0, borderRadius: '10px 10px 0 0', background: colors.base },
  transcriptPane: { padding: 0 },
  status: { padding: '42px 16px', textAlign: 'center', color: colors.secondary, fontSize: 13 },
  error: { padding: '12px 14px', borderRadius: 10, background: colors.dangerSoft, color: colors.danger, fontSize: 13 },
  transcriptList: { width: '100%', display: 'flex', flexDirection: 'column', gap: 2, margin: 0, padding: '44px 12px 0', boxSizing: 'border-box', listStyle: 'none' },
  transcript: { position: 'relative', display: 'grid', gridTemplateColumns: 'fit-content(min(128px, 45%)) minmax(0, 1fr) 24px', columnGap: 4, alignItems: 'start', minWidth: 0, minHeight: 22, padding: 3, boxSizing: 'border-box', borderRadius: 6, scrollMarginTop: 48, contentVisibility: 'auto', containIntrinsicSize: 'auto 34px' },
  transcriptContent: { display: 'flow-root', minWidth: 0, minHeight: 22, width: 'fit-content', maxWidth: '100%', justifySelf: 'start', padding: '6px 10px', boxSizing: 'border-box', borderRadius: '4px 12px 12px', background: arkmeTheme.messageOther, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 14, lineHeight: '22px', letterSpacing: '.28px', color: colors.secondary },
  transcriptTime: { display: 'inline-block', marginLeft: 8, marginRight: 1, whiteSpace: 'nowrap', fontSize: 12, lineHeight: '22px', letterSpacing: '.24px', color: colors.tertiary, fontVariantNumeric: 'tabular-nums' },
  transcriptSpeaker: { position: 'relative', maxWidth: '100%', justifySelf: 'start', minHeight: 24, padding: '1px 4px', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', border: 0, borderRadius: 10, background: 'transparent', color: colors.text, cursor: 'pointer', font: 'inherit' },
  transcriptSpeakerName: { minWidth: 0, marginLeft: 4, whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 14, lineHeight: '22px', fontWeight: 500, letterSpacing: '.02px' },
  transcriptNamedSpeaker: { maxWidth: 112, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  transcriptEditSlot: { position: 'absolute', left: 'calc(100% - 2px)', top: '50%', transform: 'translateY(-50%)', zIndex: 1, width: 16, height: 20, display: 'grid', placeItems: 'center', borderRadius: 4, background: colors.base },
  speakerDot: { flex: 'none', width: 16, height: 16, borderRadius: 999 },
  transcriptLoadingList: { margin: 0, padding: '0 12px', listStyle: 'none' },
  transcriptLoadingItem: { padding: '8px 6px' },
  transcriptLoadingHeader: { display: 'flex', alignItems: 'center' },
  transcriptLoadingDot: { width: 12, height: 12, flex: 'none', borderRadius: 6, background: colors.layer2 },
  transcriptLoadingName: { width: 147, height: 16, marginLeft: 4, borderRadius: 8, background: colors.layer2 },
  transcriptLoadingTime: { width: 75, height: 16, marginLeft: 'auto', borderRadius: 8, background: colors.layer2 },
  transcriptLoadingText: { margin: '12px 0 0', color: colors.secondary, fontSize: 14, lineHeight: '22px', letterSpacing: '.28px' },
}

export function ArkmeRecordingEmptyState({ recorded = false }: { recorded?: boolean }) {
  return <div style={styles.emptyDay} aria-label={tr("暂无转写内容")}>
    <img src={recordingEmptyIllustration} width={186} height={133} alt="" style={styles.emptyDayIllustration} />
    <span>{recorded ? '已有录音，暂无转写内容' : tr("暂无转写内容，快去录音吧！")}</span>
  </div>
}

export function ArkmeRecordingAnalysisEmptyState({ kind, state, onGenerate, modelLoading = false, modelName = '', failureReason = '', onContinue }: {
  kind: 'summary' | 'timeline'
  state: 'empty' | 'processing' | 'failed'
  onGenerate(): void
  modelLoading?: boolean
  modelName?: string
  failureReason?: string
  onContinue?: (() => void) | undefined
}) {
  const label = kind === 'summary'
    ? state === 'processing' ? '生成总结中...' : state === 'failed' ? '总结生成失败，' : '暂无总结内容，'
    : state === 'processing' ? '生成时间轴中...' : state === 'failed' ? '时间轴生成失败，' : '暂无时间轴内容，'
  return <div style={styles.analysisEmptyPanel} aria-label={label}>
    <img src={recordingEmptyIllustration} width={186} height={133} alt="" style={styles.emptyDayIllustration} />
    <span style={styles.analysisEmptyMessage}>{state === 'failed' ? recordingGenerationFailureMessage(failureReason) : label}</span>
    {modelName !== '' && <span style={{ color: colors.tertiary, fontSize: 12 }}>{tr('模型：')}{modelName}</span>}
    {state === 'failed' && onContinue && <button type="button" style={styles.analysisGenerateButton} onClick={onContinue}>{tr('继续本任务')}</button>}
    {state !== 'processing' && <button data-arkme-feedback="neutral" type="button" style={styles.analysisGenerateButton} disabled={modelLoading} onClick={onGenerate}>
      {modelLoading ? tr('正在读取模型…') : state === 'failed' ? tr('选择模型并生成新版本') : kind === 'summary' ? tr("点击生成总结") : tr("点击生成时间轴")}
    </button>}
  </div>
}

export function recordingMillisUntilNextLocalDay(value: Date): number {
  const next = new Date(value.getFullYear(), value.getMonth(), value.getDate() + 1)
  return next.getTime() - value.getTime()
}

function useRecordingCurrentLocalDay(timeZone?: string): Date {
  const [now, setNow] = useState(Date.now)
  const todayStamp = recordingCalendarDate(now, timeZone).getTime()
  const today = useMemo(() => new Date(todayStamp), [todayStamp])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const current = Date.now()
      const zoned = recordingDisplayWindow(recordingCalendarDate(current, timeZone), timeZone)
      const delay = zoned ? zoned.endStamp - current : recordingMillisUntilNextLocalDay(new Date(current))
      timer = setTimeout(() => { setNow(Date.now()); schedule() }, Math.max(50, delay + 50))
    }
    setNow(Date.now())
    schedule()
    return () => { if (timer !== undefined) clearTimeout(timer) }
  }, [timeZone])
  return today
}

export function recordingMonthForYearChange(value: Date, targetYear: number, today: Date): Date {
  const month = targetYear === today.getFullYear() ? Math.min(value.getMonth(), today.getMonth()) : value.getMonth()
  return new Date(targetYear, month, 1)
}

export function recordingCanGoPreviousMonth(value: Date): boolean {
  return value.getFullYear() > 1970 || value.getMonth() > 0
}

export function recordingCalendarDuration(milliseconds: number): string {
  if (milliseconds <= 0) return ''
  const hours = Math.max(.1, Math.round(milliseconds / 360_000) / 10)
  return `${hours.toFixed(1)}h`
}

export type RecordingWorkbenchLayoutMode = 'wide' | 'compact' | 'stacked'

export function recordingWorkbenchLayoutMode(viewportWidth: number): RecordingWorkbenchLayoutMode {
  if (viewportWidth < 720) return 'stacked'
  if (viewportWidth < 1_000) return 'compact'
  return 'wide'
}

function currentRecordingLayoutMode(): RecordingWorkbenchLayoutMode {
  return typeof window === 'undefined' ? 'wide' : recordingWorkbenchLayoutMode(window.innerWidth)
}

function subscribeRecordingLayout(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener('resize', onChange)
  return () => { window.removeEventListener('resize', onChange) }
}

export function recordingTranscriptTimeLabel(value: number): string {
  return timeLabel(value)
}

export function recordingTranscriptDurationLabel(startAtMillis: number, endAtMillis: number): string {
  const durationSeconds = Math.max(0, Math.floor((endAtMillis - startAtMillis) / 1_000))
  if (durationSeconds < 60) return tr("{v0}秒", { v0: durationSeconds })
  if (durationSeconds < 3_600) return tr("{v0}分{v1}秒", { v0: Math.floor(durationSeconds / 60), v1: durationSeconds % 60 })
  return tr("{v0}小时{v1}分", { v0: Math.floor(durationSeconds / 3_600), v1: Math.floor((durationSeconds % 3_600) / 60) })
}

export interface ArkmeRecordingTranscriptRowProps {
  item: ArkmeRecordingWorkbenchItem
  selected: boolean
  isPlaying?: boolean
  isPlaybackActive?: boolean
  playbackLoading?: boolean
  onTogglePlayback?(): void
  searchHighlighted?: boolean
  repeatedSpeaker?: boolean
  speakerEditing?: boolean
  speakerUpdated?: boolean
  readOnly?: boolean
  stableLayout?: boolean
  onEditSpeaker?(event: MouseEvent<HTMLButtonElement>): void
  onSelect?(): void
  text?: ReactNode
  originSlot?: string | undefined
  originBadge?: ReactNode | undefined
  selectionControl?: ReactNode
  onToggleSelection?(): void
  onContextMenu?(event: MouseEvent): void
}

export function ArkmeRecordingTranscriptRow({ item, selected, isPlaying = false, isPlaybackActive = isPlaying, playbackLoading = false, onTogglePlayback, searchHighlighted = false, repeatedSpeaker = false, speakerEditing = false, speakerUpdated = false, onEditSpeaker, onSelect, text, originSlot, originBadge, selectionControl, onToggleSelection, onContextMenu, readOnly = false, stableLayout = false }: ArkmeRecordingTranscriptRowProps) {
  const speakerStyle: CSSProperties = {
    ...styles.transcriptSpeaker,
    marginTop: 6,
    ...(item.isSelf ? { gridColumn: 3, gridRow: 1, justifySelf: 'end', flexDirection: 'row-reverse' } : {}),
  }
  const isProvisionalSpeaker = item.speakerProvisional === true
  const speakerColor = recordingSpeakerColor(item.speakerColorIndex)
  const speakerLabelText = isProvisionalSpeaker ? tr('待识别') : item.speakerLabel
  const speakerIdentity = <>
    {item.speakerAvatarRef === undefined
      ? <span aria-hidden="true" style={isProvisionalSpeaker
          ? { ...styles.speakerDot, background: 'transparent', border: `1.5px solid ${speakerColor}`, boxSizing: 'border-box', opacity: 0.75 }
          : { ...styles.speakerDot, background: speakerColor }} />
      : <ArkmeUserAvatar avatarRef={item.speakerAvatarRef} size={16} label={tr("{v0}头像", { v0: item.speakerLabel })} />}
    {!item.isSelf && <span style={{
      ...styles.transcriptSpeakerName,
      ...(item.speakerAvatarRef === undefined ? {} : { color: speakerColor }),
      ...(isProvisionalSpeaker ? { opacity: 0.72 } : item.speakerLabel === tr("说话人 {v0}", { v0: item.speakerNumber }) ? {} : styles.transcriptNamedSpeaker),
    }}>{speakerLabelText}</span>}
  </>
  return <li
    className="arkme-recording-transcript-row"
    data-recording-transcript-item={item.itemId}
    data-origin-slot={originSlot}
    data-recording-start={item.startAtMillis}
    data-recording-speaker-self={item.isSelf || undefined}
    data-recording-search-highlight={searchHighlighted || undefined}
    data-recording-playing={isPlaying || undefined}
    data-recording-speaker-updated={speakerUpdated || undefined}
    style={{
      ...styles.transcript,
      ...(readOnly ? { contentVisibility:'visible' as const } : {}),
      // Prepended rows must contribute their real height before the located
      // passage restores the reader's position.
      ...(stableLayout ? { contentVisibility: 'visible' as const } : {}),
      ...(selected ? { background: colors.input } : {}),
      ...(speakerUpdated ? { background: `color-mix(in srgb, ${colors.base} 92%, ${colors.accent} 8%)` } : {}),
      ...(searchHighlighted ? { background: `color-mix(in srgb, ${colors.base} 88%, ${colors.text} 12%)` } : {}),
      ...(isPlaying ? { background: `color-mix(in srgb, ${colors.base} 92%, ${colors.accent} 8%)`, boxShadow: `inset 2px 0 ${colors.accent}` } : {}),
      ...(selectionControl ? { paddingLeft: 27 } : {}),
    }}
    onContextMenu={onContextMenu}
    onDoubleClick={!readOnly && onToggleSelection === undefined ? event => {
      const target = event?.target as Element | undefined
      if (target?.closest?.('button, a, input, select, textarea, [role="button"]')) return
      const selection = typeof document === 'undefined' ? undefined : document.getSelection?.()
      // Browser double-click selects a word before this handler runs. Only keep
      // a selection spanning other messages; dragging text still behaves normally.
      if (selection?.toString() && event?.currentTarget && selection.anchorNode && selection.focusNode) {
        if (!event.currentTarget.contains(selection.anchorNode) || !event.currentTarget.contains(selection.focusNode)) return
        selection.removeAllRanges()
      }
      event?.preventDefault()
      onSelect?.()
    } : undefined}
    onClick={readOnly ? undefined : () => { if (typeof document === 'undefined' || !document.getSelection()?.toString()) onToggleSelection?.() }}
  >
    {selectionControl && <span style={{ position: 'absolute', left: 0, top: 4, zIndex: 1, display: 'flex' }}>{selectionControl}</span>}
    {readOnly || isProvisionalSpeaker ? <span style={speakerStyle}>
      {speakerIdentity}
    </span> : <button data-arkme-feedback="neutral"
      type="button"
      className="arkme-recording-transcript-speaker"
      data-recording-speaker-repeated={repeatedSpeaker || undefined}
      style={speakerStyle}
      title={speakerLabelText}
      aria-label={tr("编辑说话人 {v0}", { v0: speakerLabelText })}
      aria-haspopup="dialog"
      aria-expanded={speakerEditing}
      onClick={event => { event.stopPropagation(); onEditSpeaker?.(event) }}
      onDoubleClick={event => { event.stopPropagation() }}
    >
      {speakerIdentity}
      <span aria-hidden="true" className="arkme-recording-transcript-edit" style={{ ...styles.transcriptEditSlot, ...(item.isSelf ? { left: 'auto', right: 'calc(100% - 2px)' } : {}) }}><PencilSimple size={12} /></span>
    </button>}
    <div className="arkme-recording-transcript-content" style={{
      ...styles.transcriptContent,
      ...(item.isSelf ? { gridColumn: '1 / 3', gridRow: 1, justifySelf: 'end', maxWidth: 'calc(100% - 24px)', borderRadius: '12px 4px 12px 12px', background: arkmeTheme.messageOwn, textAlign: 'left' } : {}),
      ...(isPlaying ? { boxShadow: `inset 0 0 0 1px ${colors.accent}` } : {}),
    }}>
      {item.soundSource === 'playback' && <span title={tr('用户确认来自手机或电视播放')} style={{ display: 'inline-block', marginRight: 6, padding: '0 4px', borderRadius: 3, fontSize: 11, color: colors.tertiary, border: `1px solid ${colors.border}` }}>{tr('播放内容')}</span>}
      <span>{text ?? item.text}</span>
      {originBadge && <span style={{ display: 'inline-block', marginLeft: 8, verticalAlign: 'middle' }}>{originBadge}</span>}
      <time style={{ ...styles.transcriptTime,
        ...(originBadge ? { marginLeft: 0 } : {}),
        ...(isPlaybackActive ? { float: 'right', display: 'inline-flex', alignItems: 'center', gap: 6 } as const : {}) }}>
        <span style={{ position: 'relative', display: 'inline-block' }}>
          <span className="arkme-recording-transcript-timestamp">{recordingTranscriptTimeLabel(item.startAtMillis)}</span>
          <span className="arkme-recording-transcript-duration">{recordingTranscriptDurationLabel(item.startAtMillis, item.endAtMillis)}</span>
        </span>
        {isPlaying && <span role="status" aria-label={tr('正在播放')} style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }} />}
        {(!readOnly && isPlaybackActive) && onTogglePlayback && <RecordingPlaybackToggle playing={isPlaying} loading={playbackLoading}
          disabled={item.playable === false}
          label={item.playable === false ? '原音不可用' : !isPlaybackActive ? '播放此段录音' : playbackLoading ? '取消此段录音加载' : isPlaying ? '暂停此段录音' : '继续播放此段录音'} onToggle={onTogglePlayback} />}
      </time>
    </div>
  </li>
}

const EMPTY_RECORDING_POSITION_STORE: RecordingPlaybackPositionStore = {
  getSnapshot: () => undefined,
  subscribe: () => () => undefined,
}

/** Subscribes a single transcript row to boolean playhead containment so 4Hz ticks only flip boundary rows. */
export const PlaybackSubscribedRecordingTranscriptRow = memo(function PlaybackSubscribedRecordingTranscriptRow({
  positionStore,
  baseSelected,
  ...props
}: Omit<ArkmeRecordingTranscriptRowProps, 'selected'> & {
  positionStore?: RecordingPlaybackPositionStore | undefined
  baseSelected: boolean
}) {
  const store = positionStore ?? EMPTY_RECORDING_POSITION_STORE
  const startAtMillis = props.item.startAtMillis
  const endAtMillis = props.item.endAtMillis
  const getSelected = useCallback(() => {
    if (baseSelected) return true
    const value = store.getSnapshot()
    return value !== undefined && value >= startAtMillis && value < endAtMillis
  }, [baseSelected, endAtMillis, startAtMillis, store])
  const selected = useSyncExternalStore(store.subscribe, getSelected, () => baseSelected)
  return <ArkmeRecordingTranscriptRow {...props} selected={selected} />
})

function ArkmeRecordingTranscriptLoading({ reading = false }: { reading?: boolean }) {
  return <ul style={styles.transcriptLoadingList} aria-label={tr("转写加载中")} data-recording-loading={reading ? 'reading' : 'processing'} aria-busy="true">
    <li style={styles.transcriptLoadingItem}>
      <div style={styles.transcriptLoadingHeader} aria-hidden="true">
        <span style={styles.transcriptLoadingDot} />
        <span style={styles.transcriptLoadingName} />
        <span style={styles.transcriptLoadingTime} />
      </div>
      <p style={styles.transcriptLoadingText}>{tr(reading ? '正在读取转写内容…' : '音频文字正在导入&转写中')}</p>
    </li>
  </ul>
}

function SectionState({ section, loading, kind = 'transcript', onGenerate = () => {}, analysisVersion, modelName = '', modelLoading = false, onContinue }: {
  section: ArkmeRecordingSection<unknown> | undefined
  loading: boolean
  kind?: 'transcript' | 'summary' | 'timeline'
  onGenerate?(): void
  onContinue?: (() => void) | undefined
  analysisVersion?: ArkmeRecordingVersion | undefined
  modelName?: string
  modelLoading?: boolean
}) {
  if (loading) return <div style={styles.status}>{tr("正在读取…")}</div>
  if (section === undefined) return <div style={styles.status}>{tr("暂无数据")}</div>
  if (kind !== 'transcript' && (section.state === 'empty' || section.state === 'processing' || section.state === 'failed')) {
    return <ArkmeRecordingAnalysisEmptyState kind={kind} state={section.state} onGenerate={onGenerate}
      onContinue={analysisVersion?.continuationAvailable ? onContinue : undefined} modelLoading={modelLoading} modelName={section.state === 'empty' ? modelName : analysisVersion?.modelDisplayName ?? ''} failureReason={analysisVersion?.error ?? ''} />
  }
  const message = section.message || (section.state === 'empty' ? '暂无已生成内容' : '读取失败')
  return section.state === 'error'
    ? <div style={styles.error} role="alert">{message}</div>
    : <div style={styles.status}>{message}</div>
}

export interface ArkmeRecordingSurfaceProps {
  active?: boolean
  onOpenRecordingImport(defaultStartAtMillis: number): void
  recordingRefreshRevision: number
  recordingImportFeedback?: RecordingImportFeedback | undefined
}

export function ArkmeRecordingSurface({ onOpenRecordingImport, recordingRefreshRevision, recordingImportFeedback, active = true }: ArkmeRecordingSurfaceProps) {
  useArkmeLocale()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const tour = useRecordingTour({ root: surfaceRef, auth: auth.auth, active: active && ui.mode === 'recordings', blocked: auth.busy || ui.webLoginDialogOpen === true, deepLink: ui.recordingTarget !== undefined, notificationRevision: ui.notificationActivationRevision ?? 0 })
  const [sampleTab, setSampleTab] = useState<RecordingTab>('transcript')
  const workbenchEnabled = auth.config?.recordingWorkbenchEnabled !== false
  const recordingMediaPath = auth.config?.mediaPath ?? '/arkme-self/api/media'
  const timeZone = useArkmeDisplayTimeZone()
  const today = useRecordingCurrentLocalDay(timeZone)
  const entityAccount = auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : ''
  const initialRestoredRef = useRef(
    entityAccount && !ui.recordingTarget
      ? resolveSavedRecordingDate(recordingDayCache.getSurfaceState(entityAccount), today, timeZone)
      : undefined,
  )
  const [selectedDate, setSelectedDate] = useState(() => initialRestoredRef.current?.selectedDate ?? today)
  const selectedDateRef = useRef(selectedDate.getTime())
  selectedDateRef.current = selectedDate.getTime()
  const [visibleMonth, setVisibleMonth] = useState(() => initialRestoredRef.current?.visibleMonth ?? monthStart(today))
  const userChangedDateRef = useRef(false)
  const hydratedSurfaceAccountRef = useRef('')
  const surfaceHydratedForAccountRef = useRef(
    entityAccount && recordingDayCache.getSurfaceState(entityAccount) ? entityAccount : '',
  )
  const restoredDayViewsRef = useRef<Record<string, ArkmeRecordingSurfaceDayViewState>>(
    (entityAccount ? recordingDayCache.getSurfaceState(entityAccount)?.dayViews : undefined) ?? {},
  )
  const lastSurfaceAccountRef = useRef(entityAccount)
  const pendingSurfaceSaveRef = useRef<{ account: string; state: ArkmeRecordingSurfaceState }>()
  if (lastSurfaceAccountRef.current !== entityAccount) {
    lastSurfaceAccountRef.current = entityAccount
    userChangedDateRef.current = false
    hydratedSurfaceAccountRef.current = ''
    pendingSurfaceSaveRef.current = undefined
    const nextL1 = entityAccount ? recordingDayCache.getSurfaceState(entityAccount) : undefined
    restoredDayViewsRef.current = nextL1?.dayViews ? { ...nextL1.dayViews } : {}
    surfaceHydratedForAccountRef.current = nextL1 ? entityAccount : ''
  }
  const todayRef = useRef(today)
  todayRef.current = today
  const recordingTargetRef = useRef(ui.recordingTarget)
  recordingTargetRef.current = ui.recordingTarget
  const surfaceSaveTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const [fileRefreshRevision, setFileRefreshRevision] = useState(0)
  const appliedFileBodyRefresh = useRef(0)
  const calendarScope = `${entityAccount}:${visibleMonth.getTime()}:${timeZone ?? 'system'}`
  const [anonymousDayCache] = useState(() => new RecordingDayCache())
  const dayCache = entityAccount ? recordingDayCache : anonymousDayCache
  const cacheAccount = entityAccount || 'anonymous'
  const cachedCalendar = dayCache.getCalendar(calendarScope, cacheAccount)
  const [calendarSnapshot, setCalendar] = useState<{ scope: string; value: ArkmeRecordingCalendarMonth }>()
  const calendar = calendarSnapshot?.scope === calendarScope ? calendarSnapshot.value : cachedCalendar
  const notificationWindow = ui.recordingTarget?.window && dateKey(new Date(`${ui.recordingTarget.window.date}T12:00:00`)) === dateKey(selectedDate) ? ui.recordingTarget.window : undefined
  const dayWindow = useMemo(() => notificationWindow ?? recordingDisplayWindow(selectedDate, timeZone), [notificationWindow, selectedDate, timeZone])
  const dayScope = `${entityAccount}:${selectedDate.getTime()}:${JSON.stringify(dayWindow ?? null)}`
  const previousToday = useRef(today)
  useEffect(() => {
    const previous = previousToday.current
    previousToday.current = today
    if (today.getTime() === previous.getTime() || selectedDateRef.current !== previous.getTime() || ui.recordingTarget) return
    setSelectedDate(today)
    setVisibleMonth(monthStart(today))
  }, [today, ui.recordingTarget])
  const currentDayScope = useRef(dayScope)
  currentDayScope.current = dayScope
  const cachedDay = dayCache.get(dayScope, cacheAccount)
  const restoredDayView = restoredDayViewsRef.current[recordingCivilKey(selectedDate)]
  const [viewSelection, setViewSelection] = useState<RecordingDayView & { scope: string }>(() => ({
    scope: dayScope,
    tab: cachedDay?.view?.tab ?? restoredDayView?.tab ?? 'transcript',
    summaryVersionId: cachedDay?.view?.summaryVersionId ?? restoredDayView?.summaryVersionId ?? '',
    timelineVersionId: cachedDay?.view?.timelineVersionId ?? restoredDayView?.timelineVersionId ?? '',
  }))
  const dayView = viewSelection.scope === dayScope ? viewSelection : {
    scope: dayScope,
    tab: cachedDay?.view?.tab ?? restoredDayView?.tab ?? viewSelection.tab,
    summaryVersionId: cachedDay?.view?.summaryVersionId ?? restoredDayView?.summaryVersionId ?? '',
    timelineVersionId: cachedDay?.view?.timelineVersionId ?? restoredDayView?.timelineVersionId ?? '',
  }
  const updateDayView = (update: (current: RecordingDayView) => RecordingDayView) => {
    if (currentDayScope.current !== dayScope) return
    setViewSelection(current => ({ ...update(current.scope === dayScope ? current : dayView), scope: dayScope }))
  }
  const activeTab = dayView.tab
  const setActiveTab = (tab: RecordingCachedTab) => updateDayView(current => ({ ...current, tab }))
  const summaryVersionId = dayView.summaryVersionId, timelineVersionId = dayView.timelineVersionId
  const setSummaryVersionId = (value: string | ((current: string) => string)) => updateDayView(current => ({ ...current,
    summaryVersionId: typeof value === 'function' ? value(current.summaryVersionId) : value }))
  const setTimelineVersionId = (value: string | ((current: string) => string)) => updateDayView(current => ({ ...current,
    timelineVersionId: typeof value === 'function' ? value(current.timelineVersionId) : value }))
  const [daySnapshot, setDaySnapshot] = useState<{ scope: string; value: ArkmeRecordingDay }>()
  const day = daySnapshot?.scope === dayScope ? daySnapshot.value : cachedDay?.day
  const dayRef = useRef(day)
  dayRef.current = day
  const [readParts, setReadParts] = useState<{ scope: string; value: ArkmeRecordingDayPartial }>()
  const readPartsRef = useRef(readParts)
  readPartsRef.current = readParts
  const dayReadRevision = useRef(0)
  const setDay = (update: ArkmeRecordingDay | undefined | ((current: ArkmeRecordingDay | undefined) => ArkmeRecordingDay | undefined)) => {
    setDaySnapshot(current => {
      if (currentDayScope.current !== dayScope) return current
      const previous = current?.scope === dayScope ? current.value : dayCache.get(dayScope, cacheAccount)?.day
      const value = typeof update === 'function' ? update(previous) : update
      return value === undefined ? undefined : { scope: dayScope, value }
    })
  }
  const publishDayPart = (value: ArkmeRecordingDayPartial) => {
    if (currentDayScope.current !== dayScope) return
    // Only accepted network results can refresh month numbers. A retained
    // readable day snapshot may be older than the separately loaded month.
    if (!tour.sample && !notificationWindow && value.metrics) cacheRecordingDayTotals(entityAccount, value.dateStamp, value.metrics, timeZone)
    const next = { scope: dayScope, value: { ...(readPartsRef.current?.scope === dayScope ? readPartsRef.current.value : {}), ...value } }
    setDay(current => mergeRecordingDayParts(current, value))
    readPartsRef.current = next; setReadParts(next)
  }
  const parts = readParts?.scope === dayScope ? readParts.value : undefined
  const summarySection = day?.summary ?? parts?.summary, timelineSection = day?.timeline ?? parts?.timeline
  const projectionLoading = (kind: ArkmeRecordingProjectionKind) => parts?.[kind] === undefined && ((kind === 'summary' ? summarySection : timelineSection)?.items.length ?? 0) === 0
  const [refreshFailure, setRefreshFailure] = useState({ scope: '', message: '' })
  const dayRefreshError = refreshFailure.scope === dayScope ? refreshFailure.message : ''
  const setDayRefreshError = (message: string) => setRefreshFailure({ scope: dayScope, message })
  const [dayRetryRevision, setDayRetryRevision] = useState(0)
  const [watchMetaRevision, setWatchMetaRevision] = useState(0)
  const [transcriptSyncRevision, setTranscriptSyncRevision] = useState(0)
  const [dismissedWatchNotices, setDismissedWatchNotices] = useState<{ scope: string; tokens: Record<string, string> }>({ scope: '', tokens: {} })
  const appliedTranscriptSyncRevision = useRef(0)
  const staleOverviewSyncSeqRef = useRef(0)
  const pendingStaleOverviewSyncRef = useRef<{ scope: string; token: number }>({ scope: '', token: 0 })
  const overviewProvisionalRef = useRef(false)
  const localCoverage = useLocalRecordingCoverage(auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${String(auth.auth.userId)}` : undefined, dayWindow?.dateStamp ?? selectedDate.getTime(), day?.coverage?.intervals, dayWindow?.endStamp)
  const [calendarLoading, setCalendarLoading] = useState(true)
  const [dayReading, setDayLoading] = useState(true)
  const dayLoading = day === undefined && dayReading
  const entities = useRecordingEntities(entityAccount, selectedDate.getTime(), active && workbenchEnabled && !tour.sample && !dayLoading, `${recordingRefreshRevision}:${fileRefreshRevision}`)
  const [speechScope, setSpeechScope] = useState('')
  const [speechRevision, setSpeechRevision] = useState(0)
  useEffect(() => { setSpeechScope('') }, [entities.scope])
  useEffect(() => { if (entities.open) setSpeechScope('') }, [entities.open])
  const [entityFocus, setEntityFocus] = useState<{ scope: string; version: string; key: string; occurrence: RecordingEntityOccurrence }>()
  const [entityReveal, setEntityReveal] = useState<{ scope: string; version: string; key: string; sequence: number }>()
  const currentEntityReveal = entityReveal?.scope === entities.scope && entityReveal.version === entities.data?.version ? entityReveal : undefined
  const [calendarError, setCalendarError] = useState('')
  const [dayFailure, setDayFailure] = useState({ scope: '', message: '' })
  const dayError = dayFailure.scope === dayScope ? dayFailure.message : ''
  const setDayError = (message: string) => setDayFailure({ scope: dayScope, message })
  const invalidationVersions = useRef(new Map<string, string>())
  useLayoutEffect(() => {
    const version = `${recordingRefreshRevision}:${fileRefreshRevision}`
    const previous = invalidationVersions.current.get(cacheAccount)
    if (previous !== undefined && previous !== version) dayCache.invalidateAccount(cacheAccount)
    invalidationVersions.current.set(cacheAccount, version)
  }, [dayCache, cacheAccount, recordingRefreshRevision, fileRefreshRevision])
  useLayoutEffect(() => {
    if (day) {
      dayCache.setDay(dayScope, cacheAccount, day)
      dayCache.setView(dayScope, cacheAccount, dayView)
    }
  }, [dayCache, cacheAccount, dayScope, day, activeTab, summaryVersionId, timelineVersionId])
  // Do not retain local placeholders once the cloud has confirmed their complete range.
  const dayCoverage = parts?.coverage ?? day?.coverage
  const coverage = [...(dayCoverage?.intervals ?? []), ...localCoverage.filter(local => local.status === 'recording' || !recordingCoverageContains(dayCoverage?.intervals ?? [], local.startAtMillis, local.endAtMillis))]
  const awaitingCoverageSync = coverage.some(range => range.status === 'submitted')
  const availableMetrics = parts?.metrics ?? day?.metrics ?? day?.transcript.dailyMetrics
  const awaitingAsrInputMetrics = (availableMetrics?.asrInputPendingCount ?? 0) > 0
  const dayLoaded = day !== undefined
  const watchAccountScope = auth.auth?.status === 'authenticated'
    ? `${auth.auth.environment}:${auth.auth.userId}`
    : undefined
  const isViewingToday = dateKey(selectedDate) === dateKey(today)
  // Entering today via a recording notification (`ArkmeRecordingNotificationDetail`) passes
  // `ui.recordingTarget.window`. Keep live watch active whenever that window matches today's
  // actual civil day range in the current display timezone, while staying isolated for foreign-
  // timezone frozen windows or pinned historical transcript versions.
  const notificationWindowMatchesToday = (() => {
    if (!notificationWindow) return true
    const expectedTodayWindow = recordingDisplayWindow(today, timeZone)
    if (expectedTodayWindow) {
      return notificationWindow.date === expectedTodayWindow.date
        && notificationWindow.dateStamp === expectedTodayWindow.dateStamp
        && notificationWindow.endStamp === expectedTodayWindow.endStamp
    }
    const nextLocalDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
    return notificationWindow.date === recordingCivilKey(today)
      && notificationWindow.dateStamp === today.getTime()
      && notificationWindow.endStamp === nextLocalDay.getTime()
  })()
  const watchActive = active && ui.mode === 'recordings' && workbenchEnabled && !tour.sample
    && isViewingToday && notificationWindowMatchesToday && !day?.transcript.versionRef
    && watchAccountScope !== undefined
  const knownWatchSessionKeysRef = useRef<ReadonlySet<string> | undefined>(undefined)
  const getKnownWatchSessionKeys = useCallback(() => knownWatchSessionKeysRef.current, [])
  const loadedSessionBoundsRef = useRef<ReadonlyMap<string, { minStart: number; maxEnd: number; firstItemId: string; sessionStartAtMillis?: number }>>(new Map())
  const dayTranscriptHasPendingRef = useRef(false)
  const isBaselineWatchItemStale = useCallback((
    item: { sessionKey: string; startAtMillis: number; endAtMillis: number; readable: boolean },
    context: { mode: 'initial-baseline' | 'initial-sweep'; realtimeActive: boolean },
  ) => {
    if (!item.readable) return false
    if (dayTranscriptHasPendingRef.current) return true
    const bounds = loadedSessionBoundsRef.current.get(item.sessionKey)
    if (!bounds) return false
    // Prefer exact authoritative session start_at comparison when available (detects even
    // +1s / +1m same-day edits whose utterances remain inside the shifted interval, with
    // zero false refreshes on unchanged days).
    if (bounds.sessionStartAtMillis !== undefined) {
      return bounds.sessionStartAtMillis !== item.startAtMillis
    }
    if (item.endAtMillis > item.startAtMillis && (bounds.minStart < item.startAtMillis || bounds.maxEnd > item.endAtMillis + 2_000)) {
      return true
    }
    // When legacy payloads omit sessionStartAtMillis, allow one quiet sync on first non-realtime
    // multi-page sweep so small same-day edits on tail sessions cannot go undetected.
    return !context.realtimeActive && context.mode === 'initial-sweep'
  }, [])
  const displayedCloudRefsRef = useRef<ReadonlyMap<string, string>>(new Map())
  const getDisplayedCloudRefs = useCallback(() => displayedCloudRefsRef.current, [])
  const handleCloudRefsChange = useCallback((refs: ReadonlyMap<string, string>) => {
    displayedCloudRefsRef.current = refs
  }, [])
  const watch = useRecordingWatch({
    accountScope: watchAccountScope,
    dateStamp: selectedDate.getTime(),
    window: dayWindow,
    active: watchActive,
    getKnownSessionKeys: getKnownWatchSessionKeys,
    getDisplayedCloudRefs,
    isBaselineItemStale: isBaselineWatchItemStale,
  })
  const watchItemsRef = useRef(watch.items)
  watchItemsRef.current = watch.items
  const watchChangedKeysRef = useRef(watch.changedKeys)
  watchChangedKeysRef.current = watch.changedKeys
  const playbackRef = useRef<{ activeItemRef: string } | undefined>(undefined)
  const [exportNotice, setExportNotice] = useState('')
  const stopPlaybackRef = useRef<() => void>(() => {})
  const {
    generatingKinds, setGeneratingKinds, projectionReads, generationErrors, setGenerationErrors,
    generationAbortRef, modelConfig, modelConfigKind, modelConfigAbortRef, modelDialogKind, setModelDialogKind,
    configuredModelName, comparison, setComparison, comparisonLoading, cancelComparison,
    loadModelConfig, generateRecording, continueRecording, openModelDialog, openComparison,
  } = useRecordingAnalysisActions({
    selectedDate, selectedDateRef, entityAccount, dayWindow, notificationWindow,
    stopPlayback: () => { stopPlaybackRef.current() }, setDay, setSummaryVersionId, setTimelineVersionId,
    setExportNotice: message => { setExportNotice(message) },
  })
  const [timelineDetailEvent, setTimelineDetailEvent] = useState<ArkmeRecordingTimelineEvent>()
  const [editingSpeaker, setEditingSpeaker] = useState<{ item: ArkmeRecordingWorkbenchItem; anchor: RecordingSpeakerPopoverAnchor; initialBatchUpdate: boolean; initialReview?: boolean }>()
  const [audioFileCount, setAudioFileCount] = useState<RecordingFilesCount>()
  const [transcriptSearch, setTranscriptSearch] = useState('')
  const [selectedSearchHit, setSelectedSearchHit] = useState<string>()
  const [searchScrollIntent, setSearchScrollIntent] = useState(0)
  const searchScrollIntentRef = useRef(0)
  searchScrollIntentRef.current = searchScrollIntent
  const consumedSearchScrollIntentRef = useRef(0)
  const searchActiveNoMatchRef = useRef(false)
  const programmaticScrollTopRef = useRef<number | undefined>(undefined)
  const transcriptRootRef = useRef<HTMLDivElement>(null)
  const transcriptContinuationRef = useRef<HTMLButtonElement>(null)
  const readingAnchor = useRef<RecordingScrollAnchor>()
  const speakerMutationRevision = useRef(0)
  const speakerScrollAnchor = useRef<ReturnType<typeof captureRecordingScrollAnchor>>()
  const [speakerFeedback, setSpeakerFeedback] = useState<{ itemId: string; message: string; visible: boolean }>()
  const pendingSpeakerRemovalRef = useRef<{
    itemId: string
    scope: 'item' | 'speaker'
    count: number
    dayScope: string
    originFilterKey: string
    previousPage?: ArkmeRecordingDay['transcript']
  }>()
  useEffect(() => {
    setSpeakerFeedback(undefined)
    speakerScrollAnchor.current = undefined
    pendingSpeakerRemovalRef.current = undefined
  }, [selectedDate, auth.auth?.environment, auth.auth?.userId])
  useEffect(() => {
    if (!speakerFeedback?.visible) return
    const timer = setTimeout(() => { setSpeakerFeedback(current => current ? { ...current, visible: false } : current) }, 4_000)
    return () => { clearTimeout(timer) }
  }, [speakerFeedback])
  useLayoutEffect(() => {
    // Under active multi-page server origin filtering, defer anchor restoration until the
    // refreshed serverFilteredPage commits (otherwise consuming it on `day` breaks restoration).
    if (originSpeakerSyncRef.current.needsServerOriginFilter) return
    const anchor = speakerScrollAnchor.current
    speakerScrollAnchor.current = undefined
    if (!anchor) return
    anchor.restore()
    const scrollTop = anchor.pane.scrollTop
    if (typeof requestAnimationFrame === 'undefined') return
    // content-visibility may finish layout in the next frame. Respect any intervening user scroll.
    const frame = requestAnimationFrame(() => { if (anchor.pane.scrollTop === scrollTop) anchor.restore() })
    return () => { cancelAnimationFrame(frame) }
  }, [day])
  const originSpeakerSyncRef = useRef<{
    needsServerOriginFilter: boolean
    originFilterKey: string
    activeOriginKeys: readonly string[] | null
    serverFilteredPage?: ArkmeRecordingDay['transcript']
    retryOriginFilter(): void
  }>({ needsServerOriginFilter: false, originFilterKey: '', activeOriginKeys: null, retryOriginFilter: () => {} })
  const adoptSeekObservedViewRef = useRef<((snapshot: { scope: string; seekScope: string; viewRef: string; presentationRef: string }) => void) | undefined>(undefined)
  const [selectionMode, setSelectionMode] = useState(false)
  const [forwardAttempt, setForwardAttempt] = useState(() => createRecordingForwardAttempt([]))
  const selectedForwardItems = forwardAttempt.items
  const [forwardOpen, setForwardOpen] = useState(false)
  const overviewRefreshVersion = `${recordingRefreshRevision}:${fileRefreshRevision}:${dayRetryRevision}`
  const overview = useRecordingDayOverview(day && day.dateStamp === selectedDate.getTime() && !dayError ? day.transcript : undefined, dayScope, active && workbenchEnabled && !tour.sample, overviewRefreshVersion, {
    cache: dayCache,
    account: cacheAccount,
    onStale: () => {
      pendingStaleOverviewSyncRef.current = { scope: dayScopeRef.current, token: ++staleOverviewSyncSeqRef.current }
      setTranscriptSyncRevision(value => value + 1)
    },
  })
  const displayedMetrics = availableMetrics && overview.value?.metrics ? { ...availableMetrics, textCount: overview.value.metrics.textCount, speakerTextCounts: overview.value.metrics.speakerTextCounts } : availableMetrics ?? overview.value?.metrics
  const dayScopeRef = useRef(dayScope)
  dayScopeRef.current = dayScope
  const pageScope = `${dayScope}:${activeTab}`
  const retainedCurrent = day?.transcript.retainedSnapshot === true
  const showTranscriptVersions = active && workbenchEnabled && activeTab === 'transcript' && !tour.sample && retainedCurrent
  const transcriptVersions = useRecordingTranscriptVersions(dayScope, showTranscriptVersions, selectedDate.getTime(), dayWindow, day?.transcript.viewRef)
  const [historyScope, setHistoryScope] = useState('')
  const historyOpen = showTranscriptVersions && historyScope === dayScope
  useEffect(() => { setHistoryScope('') }, [dayScope, showTranscriptVersions])
  const transcriptActive = active && activeTab === 'transcript'
  const searchTarget = ui.recordingTarget?.identityHash || ui.recordingTarget?.segment && ui.recordingTarget.transcriptSearchQuery !== undefined ? ui.recordingTarget : undefined
  const searchOwner = useRef({ target: searchTarget, account: entityAccount })
  if (searchOwner.current.target !== searchTarget) searchOwner.current = { target: searchTarget, account: entityAccount }
  const fastTarget = searchOwner.current.account === entityAccount ? searchTarget : undefined
  const fastTargetDayStamp = fastTarget === undefined ? undefined
    : timeZone ? recordingCalendarDate(fastTarget.startAtMillis, timeZone).getTime() : startOfLocalDay(new Date(fastTarget.dateStamp)).getTime()
  const location = useRecordingTranscriptLocation(`${pageScope}:${transcriptActive}:${retainedCurrent}:${fastTarget?.revision ?? ''}`)
  const located = location.state?.kind === 'ready' ? location.state.value : undefined
  const locating = location.state?.kind === 'loading'
  const locationActiveRef = useRef(false)
  locationActiveRef.current = Boolean(located || locating)
  const contextAnchor = useRef<{ focusItemId: string; anchor: RecordingScrollAnchor }>()
  const contextSpacer = useRef<HTMLDivElement>(null)
  const contextScrollTop = useRef(0)
  const contextViewport = useRef<{ anchor: RecordingScrollAnchor; top: number; scrollTop: number }>()
  const context = useRecordingTranscriptContext(located, selectedDate.getTime(), () => {
    const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, located?.focusItemId)
    if (anchor && located) contextAnchor.current = { focusItemId: located.focusItemId, anchor }
  }, dayWindow)
  useLayoutEffect(() => {
    const pending = contextAnchor.current
    contextAnchor.current = undefined
    const spacer = contextSpacer.current
    if (!pending || !located || pending.focusItemId !== located.focusItemId || !spacer) return
    const { anchor } = pending
    const restore = () => {
      restoreRecordingContextAnchor(anchor, spacer)
      if (contextViewport.current) contextViewport.current.scrollTop = anchor.pane.scrollTop
    }
    restore()
    if (typeof requestAnimationFrame === 'undefined') return
    const scrollTop = anchor.pane.scrollTop
    const frame = requestAnimationFrame(() => {
      if (anchor.pane.scrollTop === scrollTop) restore()
    })
    return () => cancelAnimationFrame(frame)
  }, [located, context.items])
  useEffect(() => {
    const pane = transcriptRootRef.current
    if (!located || !pane || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const direction = (entry.target as HTMLElement).dataset.recordingContextEdge
        if (direction === 'before' || direction === 'after') void context.load(direction)
      }
    }, { root: pane, rootMargin: '160px 0px' })
    pane.querySelectorAll('[data-recording-context-edge]').forEach(edge => observer.observe(edge))
    return () => observer.disconnect()
  }, [located, context.load])
  const dailyQuery = transcriptSearch.trim()
  const detailSectionRef = useRef<HTMLElement>(null)
  const [originPopover, setOriginPopover] = useState<TranscriptOriginPopoverTarget>()
  const openOriginPopover = useCallback((visual: RecordingOriginVisual, anchor: HTMLButtonElement, fileName?: string, itemId?: string) => {
    setOriginPopover(current => {
      if (current && current.anchor === anchor) return undefined
      const { left, top } = computeOriginPopoverPosition(anchor)
      return {
        ...(itemId !== undefined ? { itemId } : {}),
        visual,
        anchor,
        left,
        top,
        ...(fileName ? { fileName } : {}),
      }
    })
  }, [])
  const resetNavigationRef = useRef<() => void>(() => {})
  const seekWindowRef = useRef<ReturnType<typeof useRecordingTranscriptSeek> | undefined>(undefined)
  const pages = useRecordingTranscriptPages(day?.transcript, pageScope, transcript => {
    if (!located && !seekWindowRef.current?.state && day?.transcript.viewRef !== transcript.viewRef) readingAnchor.current = captureRecordingScrollAnchor(transcriptRootRef.current)
    setDay(current => current?.dateStamp === transcript.dateStamp ? { ...current, transcript } : current)
  })
  const {
    dayOrigins,
    originDisplayMode,
    originVisuals,
    originSlotByKey,
    activeOriginKeys,
    originFilterKey,
    originFilterLoading,
    activeOriginFilterError,
    activeOriginRefreshError,
    originFilterSynced,
    awaitingServerOriginFilter,
    needsServerOriginFilter,
    serverFilteredPage,
    filteredPages,
    handleHoverOriginSlot,
    handleToggleOrigin,
    handleSoloOrigin,
    handleResetOrigins,
    retryOriginFilter,
    filterItemsByOrigin,
  } = useRecordingOriginFilter({
    active: active && ui.mode === 'recordings',
    activeTab,
    day,
    dayScope,
    detailSectionRef,
    onBeforeOriginChange: () => {
      setOriginPopover(undefined)
      pendingSpeakerRemovalRef.current = undefined
      speakerScrollAnchor.current = undefined
      resetNavigationRef.current()
      seekWindowRef.current?.clear()
      if (located) {
        location.clear()
        setSelectedSearchHit(undefined)
      }
    },
    onBeforeFilteredPageCommit: () => {
      if (!speakerScrollAnchor.current) {
        readingAnchor.current = captureRecordingScrollAnchor(transcriptRootRef.current)
      }
    },
    formatError: errorMessage,
  })
  originSpeakerSyncRef.current = {
    needsServerOriginFilter,
    originFilterKey,
    activeOriginKeys,
    ...(serverFilteredPage ? { serverFilteredPage } : {}),
    retryOriginFilter,
  }
  const [showOriginIndicators, setShowOriginIndicators] = useState<boolean>(() => readOriginIndicatorsPreference(watchAccountScope))
  useEffect(() => {
    setShowOriginIndicators(readOriginIndicatorsPreference(watchAccountScope))
  }, [watchAccountScope])
  const setOriginIndicatorsVisible = useCallback((visible: boolean) => {
    setShowOriginIndicators(visible)
    writeOriginIndicatorsPreference(visible, watchAccountScope)
    if (!visible) {
      handleHoverOriginSlot(null)
      setOriginPopover(undefined)
      if (activeOriginKeys !== null) handleResetOrigins()
    }
  }, [activeOriginKeys, handleHoverOriginSlot, handleResetOrigins, watchAccountScope])
  useEffect(() => {
    if (!showOriginIndicators && activeOriginKeys !== null) {
      handleResetOrigins()
    }
  }, [showOriginIndicators, activeOriginKeys, handleResetOrigins])
  const showInlineOriginMarkers = shouldShowInlineOriginBadges({
    indicatorsVisible: showOriginIndicators,
    totalOriginCount: originVisuals.list.length,
    selectedOriginKeys: activeOriginKeys,
  })
  useLayoutEffect(() => {
    if (!serverFilteredPage) return
    const pendingRemoval = pendingSpeakerRemovalRef.current
    if (pendingRemoval && pendingRemoval.previousPage !== serverFilteredPage) {
      pendingSpeakerRemovalRef.current = undefined
      if (pendingRemoval.dayScope === dayScope && pendingRemoval.originFilterKey === originFilterKey) {
        const refreshedItem = serverFilteredPage.items.find(candidate => candidate.itemId === pendingRemoval.itemId)
        if (refreshedItem && !refreshedItem.assignedSpeakerOptionKey) {
          setSpeakerFeedback({
            itemId: refreshedItem.itemId,
            visible: true,
            message: pendingRemoval.scope === 'speaker'
              ? tr('已取消 {v0} 处标记', { v0: pendingRemoval.count })
              : tr('已取消标记，恢复为「{v0}」', { v0: refreshedItem.speakerLabel }),
          })
        }
      }
    }
    const anchor = speakerScrollAnchor.current
    if (!anchor) return
    speakerScrollAnchor.current = undefined
    anchor.restore()
    const scrollTop = anchor.pane.scrollTop
    if (typeof requestAnimationFrame === 'undefined') return
    const frame = requestAnimationFrame(() => { if (anchor.pane.scrollTop === scrollTop) anchor.restore() })
    return () => { cancelAnimationFrame(frame) }
  }, [serverFilteredPage, dayScope, originFilterKey])
  useEffect(() => {
    if (activeOriginRefreshError !== null) {
      speakerScrollAnchor.current = undefined
    }
  }, [activeOriginRefreshError])
  const candidates = useRecordingDaySearchCandidates(pageScope, selectedDate.getTime(), dailyQuery,
    transcriptActive && !!entityAccount && workbenchEnabled && !dayWindow && !retainedCurrent && activeOriginKeys === null)
  useEffect(() => {
    // Explicit favorite-source navigation still resolves its canonical identity.
    // Retained daily search keeps using the current transcript reader.
    if (!transcriptActive || (retainedCurrent && !fastTarget?.identityHash) || fastTargetDayStamp === undefined || fastTargetDayStamp !== selectedDate.getTime() || !fastTarget || !(fastTarget.segment || fastTarget.identityHash)) return
    seekWindowRef.current?.clear()
    void location.locate({ dateStamp: fastTargetDayStamp, startAtMillis: fastTarget.startAtMillis, ...(fastTarget.identityHash ? { identityHash: fastTarget.identityHash } : { target: fastTarget.segment! }), ...(dayWindow ? { window: dayWindow } : {}) })
  }, [transcriptActive, fastTarget, fastTargetDayStamp, selectedDate, location.locate, dayWindow, retainedCurrent])
  const seekAnchor = useRef<{ scope: string; anchor: RecordingScrollAnchor }>()
  const seekSpacer = useRef<HTMLDivElement>(null)
  const seekScrollTop = useRef(0)
  const seekScope = `${dayScope}:${overviewRefreshVersion}`
  const seekScopeRef = useRef(seekScope)
  seekScopeRef.current = seekScope
  const seekWindow = useRecordingTranscriptSeek(seekScope, {
    dateStamp: selectedDate.getTime(),
    source: day?.transcript.transcriptSource ?? 'system',
    window: dayWindow,
    beforePublish: () => {
      const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, seekWindowRef.current?.state?.focusItemId)
      if (anchor) seekAnchor.current = { scope: seekScopeRef.current, anchor }
    },
  })
  seekWindowRef.current = seekWindow
  const seekReconcile = useRecordingSeekReconcile({
    dayScope,
    currentDayScopeRef: currentDayScope,
    seekScope,
    seekScopeRef,
    transcript: day?.transcript,
    seekWindow,
    seekWindowRef,
    transcriptRootRef,
    playbackRef,
  })
  adoptSeekObservedViewRef.current = seekReconcile.adoptObservedView
  useRecordingLocatedReconcile({
    dayScope,
    currentDayScopeRef: currentDayScope,
    transcript: day?.transcript,
    location,
    context,
    contextAnchorRef: contextAnchor,
    transcriptRootRef,
    playbackRef,
  })
  const seeked = !located && !locating && activeOriginKeys === null && seekWindow.state !== undefined && seekWindow.state.items.length > 0 ? seekWindow.state : undefined
  const seeking = !located && !locating && activeOriginKeys === null && seekWindow.state?.loading === true
  const lastSeekInstanceRef = useRef('')
  const seekInstanceKey = seeked ? `${seeked.scope}:${seeked.targetAtMillis}:${seeked.viewRef}` : ''
  if (lastSeekInstanceRef.current !== seekInstanceKey) {
    lastSeekInstanceRef.current = seekInstanceKey
    seekScrollTop.current = 0
  }
  useLayoutEffect(() => {
    const pending = seekAnchor.current
    seekAnchor.current = undefined
    const spacer = seekSpacer.current
    if (!pending || pending.scope !== seekScope || !seeked || !spacer) return
    const { anchor } = pending
    const restore = () => {
      restoreRecordingContextAnchor(anchor, spacer)
      seekScrollTop.current = anchor.pane.scrollTop
    }
    restore()
    if (typeof requestAnimationFrame === 'undefined') return
    const scrollTop = anchor.pane.scrollTop
    const frame = requestAnimationFrame(() => {
      if (anchor.pane.scrollTop === scrollTop) restore()
    })
    return () => cancelAnimationFrame(frame)
  }, [seekScope, seeked?.items])
  useEffect(() => {
    const pane = transcriptRootRef.current
    if (!seeked || !pane || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const direction = (entry.target as HTMLElement).dataset.recordingSeekEdge
        if (direction === 'before' || direction === 'after') void seekWindow.loadEdge(direction)
      }
    }, { root: pane, rootMargin: '240px 0px' })
    pane.querySelectorAll('[data-recording-seek-edge]').forEach(edge => observer.observe(edge))
    return () => observer.disconnect()
  }, [seeked?.scope, seeked?.viewRef, seeked?.before, seeked?.after, seekWindow.loadEdge])
  useEffect(() => { setOriginPopover(undefined) }, [dayScope, activeTab])
  useEffect(() => {
    if (!selectionMode || activeOriginKeys === null) return
    const allowed = new Set(activeOriginKeys)
    setForwardAttempt(current => {
      const visible = current.items.filter(item => item.originKey === undefined || allowed.has(item.originKey))
      return visible.length === current.items.length ? current : createRecordingForwardAttempt(visible)
    })
  }, [selectionMode, activeOriginKeys])

  const activePages = serverFilteredPage ? filteredPages : pages
  const rawTranscriptItems = useMemo(() => day?.transcript.state === 'ready' ? day.transcript.items : [], [day?.transcript])
  const activeTranscriptSection = useMemo(() => {
    if (activeOriginKeys === null) return day?.transcript
    if (serverFilteredPage) return serverFilteredPage
    if (!day?.transcript) return undefined
    const items = filterItemsByOrigin(day.transcript.items)
    return {
      ...day.transcript,
      items,
      state: items.length > 0 ? 'ready' as const : day.transcript.state === 'ready' ? 'empty' as const : day.transcript.state,
      message: items.length > 0 ? '' : tr('所选设备来源暂无转写'),
    }
  }, [activeOriginKeys, day?.transcript, serverFilteredPage, filterItemsByOrigin])
  const transcriptItems = useMemo(() => activeTranscriptSection?.state === 'ready' ? activeTranscriptSection.items : [], [activeTranscriptSection])
  const visibleTranscriptItems = seeked ? seeked.items : transcriptItems
  const speakerEditorItems = useMemo(() => {
    const base = rawTranscriptItems.filter(item => !item.speakerProvisional)
    if ((!serverFilteredPage && !seeked) || visibleTranscriptItems.length === 0) return base
    const seen = new Set(base.map(item => item.itemId))
    const merged = [...base]
    for (const item of visibleTranscriptItems) {
      if (item.speakerProvisional || seen.has(item.itemId)) continue
      seen.add(item.itemId)
      merged.push(item)
    }
    return merged
  }, [rawTranscriptItems, serverFilteredPage, seeked, visibleTranscriptItems])
  const transcriptExport = useRecordingTranscriptExport(`${pageScope}:${originFilterKey}:${active && ui.mode === 'recordings'}`, activePages.through)
  useEffect(() => {
    const target = transcriptContinuationRef.current
    if (!active || activeTab !== 'transcript' || seeked || awaitingServerOriginFilter || originFilterLoading || !activeTranscriptSection?.nextCursor || activePages.loading || activePages.updating || activePages.error !== '' || !target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void activePages.next().catch(() => undefined)
    }, { root: transcriptRootRef.current, rootMargin: '400px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [active, activeTab, seeked, awaitingServerOriginFilter, originFilterLoading, activeTranscriptSection?.nextCursor, activePages.loading, activePages.error, activePages.updating, activePages.next])
  const locatedTranscriptItems = located ? (context.items ?? located.items) : undefined
  const playbackTranscriptItems = locatedTranscriptItems ?? visibleTranscriptItems
  // Map watch's authoritative `removedTaskKeys` (confirmed deleted/moved off today via watch
  // sweep / batch-get, immune to head-window truncation) to sessionKeys so detached playback
  // stops immediately even if the user scrolled away from the deleted recording's timestamp.
  const currentOverviewReady = overview.value !== undefined && overview.isCurrent
  const { removedWatchSessionKeys, playbackDetachedPolicy, knownWatchSessionKeys, loadedSessionBounds } = useRecordingWatchSessionSets({
    dayScope, watchActive, watchReady: watch.ready, watchItems: watch.items,
    watchRemovedTaskKeys: watch.removedTaskKeys, located, contextBefore: context.before,
    contextAfter: context.after, seeked, dayTranscript: day?.transcript, rawTranscriptItems,
    currentOverviewReady, overviewItems: overview.value?.items,
  })
  const playback = useRecordingPlayback(
    recordingMediaPath,
    async (last, signal) => {
      if (locationActiveRef.current) {
        const loaded = await context.load('after', true)
        if (loaded && loaded.length > 0) return loaded
      }
      if (!locationActiveRef.current && originSpeakerSyncRef.current.activeOriginKeys === null) {
        const activeSeek = seekWindowRef.current?.state
        if (activeSeek && activeSeek.scope === seekScopeRef.current && activeSeek.items.length > 0
          && activeSeek.items.some(item => item.itemId === last.itemId)) {
          return (await seekWindowRef.current?.loadEdge('after', true)) ?? activeSeek.items
        }
      }
      if (needsServerOriginFilter && !serverFilteredPage) return []
      return filterItemsByOrigin((await activePages.through(last.startAtMillis, signal))?.items ?? [])
    },
    playbackTranscriptItems,
    playbackDetachedPolicy,
    { isolatePositionState: true },
  )
  playbackRef.current = playback
  stopPlaybackRef.current = playback.stop
  loadedSessionBoundsRef.current = loadedSessionBounds
  knownWatchSessionKeysRef.current = knownWatchSessionKeys
  const hasKnownWatchSessionKeys = knownWatchSessionKeys !== undefined
  useEffect(() => {
    if (watchActive && watch.ready && hasKnownWatchSessionKeys) {
      watch.reconcileBaseline()
    }
  }, [watchActive, watch.ready, watch.items.length, dayScope, hasKnownWatchSessionKeys, watch.reconcileBaseline])
  useRecordingOverviewRecovery({
    active: watchActive && dayLoaded && Boolean(day?.transcript.nextCursor),
    dayScope,
    targetKey: overview.targetKey,
    ready: currentOverviewReady,
    loading: overview.loading,
    staleUpdating: overview.staleUpdating,
    error: overview.error,
    retry: overview.retry,
  })
  useEffect(() => {
    displayedCloudRefsRef.current = new Map()
  }, [dayScope])
  const displayedPane = useRef('')
  useLayoutEffect(() => {
    const pane = transcriptRootRef.current, scope = `${pageScope}:${located ? 'location' : seeked ? 'seek' : 'day'}`
    if (pane && displayedPane.current !== scope) {
      if (!located && !seeked) {
        const position = dayCache.get(dayScope, cacheAccount)?.positions[activeTab]
        const fallbackSaved = restoredDayViewsRef.current[recordingCivilKey(selectedDate)]
        const restoredTop = position?.top ?? (fallbackSaved?.tab === activeTab ? fallbackSaved.scrollTop : undefined) ?? 0
        pane.scrollTop = restoredTop; pane.scrollLeft = position?.left ?? 0
        restoreRecordingScrollAnchor(pane, position?.anchor)
        programmaticScrollTopRef.current = pane.scrollTop
      } else if (located) {
        pane.scrollTop = 0; pane.scrollLeft = 0
        programmaticScrollTopRef.current = pane.scrollTop
      } else if (seeked) {
        pane.scrollTop = seekScrollTop.current; pane.scrollLeft = 0
        programmaticScrollTopRef.current = pane.scrollTop
      }
    } else if (!seeked && pane) {
      if (readingAnchor.current) {
        restoreRecordingScrollAnchor(pane, readingAnchor.current)
        programmaticScrollTopRef.current = pane.scrollTop
      }
    }
    displayedPane.current = scope
    readingAnchor.current = undefined
  }, [pageScope, located, seeked, day?.transcript, serverFilteredPage])
  const contextEndDistance = (pane: HTMLDivElement) =>
    pane.scrollHeight - pane.clientHeight - pane.scrollTop - (contextSpacer.current?.offsetHeight ?? 0)
  const seekEndDistance = (pane: HTMLDivElement) =>
    pane.scrollHeight - pane.clientHeight - pane.scrollTop - (seekSpacer.current?.offsetHeight ?? 0)
  const scheduleSurfacePersist = useRecordingSurfacePersistence({
    entityAccount, tourSample: tour.sample, notificationWindow, selectedDate, visibleMonth, timeZone,
    activeTab, summaryVersionId, timelineVersionId, dayCache, dayScope, cacheAccount, todayRef,
    userChangedDateRef, recordingTargetRef, hydratedSurfaceAccountRef, surfaceHydratedForAccountRef,
    restoredDayViewsRef, lastSurfaceAccountRef, pendingSurfaceSaveRef, surfaceSaveTimerRef,
    setSelectedDate, setVisibleMonth, setViewSelection,
  })
  const rememberReadingPosition = () => {
    const pane = transcriptRootRef.current
    if (!pane) return
    const programmaticTop = programmaticScrollTopRef.current
    programmaticScrollTopRef.current = undefined
    const isProgrammaticScroll = programmaticTop !== undefined && Math.abs(pane.scrollTop - programmaticTop) <= 1
    if (!isProgrammaticScroll && searchActiveNoMatchRef.current) {
      consumedSearchScrollIntentRef.current = searchScrollIntentRef.current
    }
    if (located) {
      const previous = contextScrollTop.current, top = pane.scrollTop
      contextScrollTop.current = top
      if (contextViewport.current && Math.abs(contextViewport.current.scrollTop - top) > 1) contextViewport.current = undefined
      if (top !== previous && contextAnchor.current?.focusItemId === located.focusItemId) {
        const anchor = captureRecordingScrollAnchor(pane, located.focusItemId)
        contextAnchor.current = anchor ? { focusItemId: located.focusItemId, anchor } : undefined
      }
      if (top < previous && top < 160) void context.load('before')
      if (top > previous && contextEndDistance(pane) < 160) void context.load('after')
      return
    }
    if (seeked) {
      const previous = seekScrollTop.current, top = pane.scrollTop
      seekScrollTop.current = top
      if (top < previous && top < 200) void seekWindow.loadEdge('before')
      if (top > previous && seekEndDistance(pane) < 200) void seekWindow.loadEdge('after')
      return
    }
    // Scroll events must stay O(1), even after a whole day has been read.
    dayCache.setPosition(dayScope, cacheAccount, activeTab, { top: pane.scrollTop, left: pane.scrollLeft })
    scheduleSurfacePersist(pane.scrollTop)
  }
  const layoutMode = useSyncExternalStore(subscribeRecordingLayout, currentRecordingLayoutMode, () => 'wide')
  const entityDrawer = useSyncExternalStore(subscribeRecordingLayout, () => typeof window !== 'undefined' && window.innerWidth < 1440, () => false)

  useEffect(() => {
    for (const controller of Object.values(generationAbortRef.current)) controller?.abort()
    generationAbortRef.current = {}
    setGeneratingKinds({ summary: false, timeline: false })
    setGenerationErrors({})
    setModelDialogKind(undefined)
    setEditingSpeaker(undefined)
    return () => {
      for (const controller of Object.values(generationAbortRef.current)) controller?.abort()
      generationAbortRef.current = {}
      playback.stop()
    }
  }, [playback.stop, selectedDate, entityAccount])

  useEffect(() => {
    setEditingSpeaker(undefined)
  }, [auth.auth?.status, auth.auth?.environment, auth.auth?.userId])

  useRecordingCalendarAndDayLoad({
    recordingTarget: ui.recordingTarget, entityAccount, cacheAccount, dayCache, timeZone, tourSample: tour.sample,
    selectedDate, visibleMonth, calendarScope, dayScope, dayWindow, notificationWindow, activeTab, generatingKinds,
    projectionReadsRef: projectionReads, recordingRefreshRevision, fileRefreshRevision, watchMetaRevision,
    dayRetryRevision, transcriptSyncRevision, overviewRefreshVersion, currentDayScopeRef: currentDayScope, dayRef,
    readPartsRef, dayReadRevisionRef: dayReadRevision, speakerMutationRevisionRef: speakerMutationRevision,
    pendingStaleOverviewSyncRef, appliedFileBodyRefreshRef: appliedFileBodyRefresh,
    appliedTranscriptSyncRevisionRef: appliedTranscriptSyncRevision, refreshTranscriptPages: pages.refresh,
    clearSeekWindow: seekWindow.clear, overviewRetryAfterSync: overview.retryAfterSync,
    overviewAbortStaleSync: overview.abortStaleSync, publishDayPart, setSelectedDate, setVisibleMonth,
    setViewSelection, setSelectionMode, setEditingSpeaker, setCalendar, setCalendarLoading, setCalendarError,
    setDay, setDayLoading, setDayError, setDayRefreshError, setSummaryVersionId, setTimelineVersionId,
  })
  // Preserve cold-start loopback priority: trigger model config AFTER surface-state, calendar, and primary day hydration effects register.
  useEffect(() => {
    loadModelConfig()
    return () => { modelConfigAbortRef.current?.abort() }
  }, [])
  const dayTranscriptHasPending = (day?.transcript.processingCount ?? 0) > 0
    || (day?.transcript.captureCoverage?.receiving ?? 0) > 0
  dayTranscriptHasPendingRef.current = dayTranscriptHasPending
  useRecordingDayWatchSync({
    active,
    watchActive,
    dayScope,
    currentDayScopeRef: currentDayScope,
    dateStamp: selectedDate.getTime(),
    dayWindow,
    dayLoaded,
    dayLoading,
    dayError,
    dayRetryRevision,
    dayTranscriptHasPending,
    watchReady: watch.ready,
    watchRevision: watch.revision,
    watchBodyRevision: watch.bodyRevision,
    watchSseWakeRevision: watch.sseWakeRevision,
    watchItemsRef,
    watchChangedKeysRef,
    dayRef,
    dayReadRevisionRef: dayReadRevision,
    speakerMutationRevisionRef: speakerMutationRevision,
    pendingStaleOverviewSyncRef,
    originFilterLoading,
    originSpeakerSyncRef,
    refreshTranscriptPages: pages.refresh,
    setDay,
    setDayRefreshError,
    setWatchMetaRevision,
    setDayRetryRevision,
    errorMessage,
  })

  const coverageProcessing = day?.coverage?.intervals.some(range => range.status === 'processing') === true
  const overviewHasProvisionalSpeakers = overview.value?.items.some(item => item.speakerProvisional === true) === true
  const hasProvisionalSpeakers = rawTranscriptItems.some(item => item.speakerProvisional === true)
    || visibleTranscriptItems.some(item => item.speakerProvisional === true)
    || overviewHasProvisionalSpeakers
  overviewProvisionalRef.current = hasProvisionalSpeakers
  const watchOwnsTranscriptDiscovery = watchActive && watch.ready
  const dayNeedsRefresh = (!watchOwnsTranscriptDiscovery && recordingDayNeedsRefresh(day))
    || day?.summary.state === 'processing'
    || day?.timeline.state === 'processing'
    || pages.updating
    || filteredPages.updating
    || hasProvisionalSpeakers

  useRecordingDayPolling({
    active, dayLoaded, dayScope, currentDayScopeRef: currentDayScope, dateStamp: selectedDate.getTime(), dayWindow,
    awaitingCoverageSync, awaitingAsrInputMetrics, dayNeedsRefresh, coverageProcessing, watchOwnsTranscriptDiscovery,
    pagesUpdating: pages.updating, filteredPagesUpdating: filteredPages.updating, hasProvisionalSpeakers,
    originFilterLoading, notificationWindow, targetSummaryVersionId: ui.recordingTarget?.summary?.versionId,
    targetTimelineVersionId: ui.recordingTarget?.timeline?.versionId, dayRef, readPartsRef,
    dayReadRevisionRef: dayReadRevision, speakerMutationRevisionRef: speakerMutationRevision,
    pendingStaleOverviewSyncRef, overviewProvisionalRef, originSpeakerSyncRef, refreshTranscriptPages: pages.refresh,
    retryOriginFilter, publishDayPart, setDay, setDayRefreshError, setSummaryVersionId, setTimelineVersionId,
    recordingRefreshRevision, fileRefreshRevision, dayRetryRevision, dayViewRef: day?.transcript.viewRef,
  })
  const { summarySourceUnavailable, timelineSourceUnavailable, exactTargetActive, exactTargetVersion, retryExactVersion } = useRecordingTargetVersions({
    recordingTarget: ui.recordingTarget, entityAccount, day, dayLoading, selectedDate, timeZone,
    partsSummary: parts?.summary, partsTimeline: parts?.timeline, projectionLoading,
    setSummaryVersionId, setTimelineVersionId,
  })
  const calendarByDay = useMemo(() => new Map((calendar?.days ?? []).map(item => [dateKey(recordingCalendarDate(item.dateStamp, timeZone)), item])), [calendar, timeZone])
  const monthDates = useMemo(() => monthCalendarCells(visibleMonth), [visibleMonth])
  const selectedSummary = exactTargetActive && ui.recordingTarget?.window && ui.recordingTarget.summary?.versionId && summaryVersionId === ui.recordingTarget.summary.versionId ? exactTargetVersion?.version ?? undefined : summarySection?.items.find(version => version.id === summaryVersionId && version.selectable)
  const selectedTimeline = exactTargetActive && ui.recordingTarget?.window && ui.recordingTarget.timeline?.versionId && timelineVersionId === ui.recordingTarget.timeline.versionId ? exactTargetVersion?.version ?? undefined : timelineSection?.items.find(version => version.id === timelineVersionId && version.selectable)
  const interactionRows: TranscriptInteractionRow[] = useMemo(() => visibleTranscriptItems.map(item => ({ id: item.itemId, text: item.text, speaker: item.speakerProvisional === true ? tr('待识别') : item.speakerLabel, at: item.startAtMillis, playable: !!recordingItemPlaybackRef(item), ...(item.itemRef&&item.privateViewVersion?{viewRef:JSON.stringify({kind:"recording",itemRef:item.itemRef}),sourceVersion:item.privateViewVersion}:{}),...(item.itemRef?{excerptOrigin:{kind:'recording' as const,itemRef:item.itemRef}}:{}) })), [visibleTranscriptItems])
  const transcriptInteraction = useTranscriptInteractions({ scope: `recording:${selectedDate.getTime()}`, rows: interactionRows,
    enabled: transcriptActive && !tour.sample,
    preferUnreadRows: true,
    onFind: text => { location.clearCandidate(); seekWindow.clear(); setTranscriptSearch(text); setSelectedSearchHit(undefined); if (text.trim() !== '') setSearchScrollIntent(v => v + 1) },
    onMultiSelect: id => { const item = visibleTranscriptItems.find(row => row.itemId === id && !!row.itemRef); if (item) { setSelectionMode(true); setForwardAttempt(createRecordingForwardAttempt([item])) } },
    onPlay: ids => { const items = visibleTranscriptItems.filter(row => ids.includes(row.itemId)); if (items[0]) void playback.playAt(items, items[0].startAtMillis) },
  })
  const presentedTranscriptItems = visibleTranscriptItems.map((item, index) => ({ ...item, text: transcriptInteraction.text(interactionRows[index]!) }))
  const entityOccurrence = entityFocus?.scope === entities.scope && entityFocus.version === entities.data?.version ? entityFocus.occurrence : undefined
  const entityTarget = entityOccurrence?.target
  const focusedEntity = entityOccurrence ? entities.data?.entities?.find(entity => entity.key === entityFocus?.key) : undefined
  const entityItem = entityTarget ? visibleTranscriptItems.find(item => item.searchIdentityHash === entityTarget.identityHash && item.searchVersion === entityTarget.transcriptVersion && item.transcriptSource === entityTarget.transcriptSource && Array.from(item.text).slice(entityTarget.start, entityTarget.start + entityTarget.length).join('') === entityOccurrence?.observedText) : undefined
  const baseEntityUnderlinesByItem = useMemo(() => {
    const underline = createRecordingEntityUnderliner(entities.data?.entities ?? [])
    return new Map(visibleTranscriptItems.map(item => [item.itemId, underline(item.text)]))
  }, [visibleTranscriptItems, entities.data?.entities])
  const entityUnderlinesByItem = useMemo(() => {
    if (!entityItem || !entityTarget || !entityOccurrence || !focusedEntity) return baseEntityUnderlinesByItem
    const verified = new Map<string, readonly VerifiedRecordingOccurrenceSpan[]>([
      [entityItem.itemId, [{
        start: entityTarget.start,
        length: entityTarget.length,
        entityKey: focusedEntity.key,
        name: focusedEntity.name,
        observedText: entityOccurrence.observedText,
      }]],
    ])
    const focusedUnderliner = createRecordingEntityUnderliner(entities.data?.entities ?? [], verified)
    const next = new Map(baseEntityUnderlinesByItem)
    next.set(entityItem.itemId, focusedUnderliner(entityItem.text, entityItem.itemId))
    return next
  }, [baseEntityUnderlinesByItem, entities.data?.entities, entityItem, entityTarget, entityOccurrence, focusedEntity])
  const openTranscriptEntity = (key: string) => {
    if (!entities.data?.entities?.some(entity => entity.key === key)) return
    setEntityReveal(previous => ({ scope: entities.scope, version: entities.data!.version, key, sequence: (previous?.sequence ?? 0) + 1 }))
    entities.setOpen(true)
  }
  const { locateEntity, openSpeechSource, selectTranscriptTime, navigateTranscript, resetNavigation } = useRecordingTranscriptNavigation({
    dayScope, dayScopeRef, selectedDate, activeTab, dayRef, seekScopeRef, seekWindowRef, originSpeakerSyncRef,
    originFilterKey, activeOriginKeys, activeOriginFilterError, awaitingServerOriginFilter, serverFilteredPage,
    transcriptItems, rawTranscriptItems, visibleTranscriptItems, entitiesScope: entities.scope,
    entitiesVersion: entities.data?.version, transcriptRootRef, playback, pagesThrough: pages.through,
    filteredPagesThrough: filteredPages.through, activePagesThrough: activePages.through,
    activePagesNext: activePages.next, filterItemsByOrigin, handleResetOrigins, clearLocation: location.clear,
    setSelectedSearchHit, setActiveTab, setSelectionMode, setEntityFocus, setExportNotice, setSpeechScope,
  })
  resetNavigationRef.current = resetNavigation
  const searchingDay = dailyQuery !== '' && transcriptActive
  const transcriptViewRef = activeTranscriptSection?.viewRef
  useEffect(() => {
    if (!searchingDay || !transcriptViewRef || locating || awaitingServerOriginFilter || activeOriginFilterError !== null) return
    const controller = new AbortController()
    const timer = setTimeout(() => { void activePages.through(undefined, controller.signal, true).catch(() => undefined) }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [searchingDay, transcriptViewRef, locating, awaitingServerOriginFilter, activeOriginFilterError, pageScope, originFilterKey, activePages.through])

  const { overviewSpeakerLoading, applySpeakerUpdate, loadSpeakerReviewItems, openOverviewSpeaker } = useRecordingSpeakerActions({
    dayScope, dayScopeRef, dayViewRef: day?.transcript.viewRef, dayRef, notificationWindow, selectedDateRef,
    projectionReadsRef: projectionReads, speakerMutationRevisionRef: speakerMutationRevision,
    pendingStaleOverviewSyncRef, transcriptRootRef, speakerScrollAnchorRef: speakerScrollAnchor,
    pendingSpeakerRemovalRef, adoptSeekObservedViewRef, seekScopeRef, seekWindowRef, originSpeakerSyncRef,
    editingSpeaker, setEditingSpeaker, setSpeakerFeedback, setSpeechRevision, setExportNotice, setDay,
    refreshTranscriptPages: pages.refresh, overviewRetryAfterSync: overview.retryAfterSync,
    overviewAbortStaleSync: overview.abortStaleSync, finishTour: tour.finish,
  })

  const {
    preciseItem, preciseUnavailable, hiddenOriginMatchCount, matchesByItem, daySearchComplete,
    hits, focusedLocationItem, activeSearchHit, activeMatchIndex, searchPosition, moveSearch,
  } = useRecordingTranscriptSearch({
    recordingTarget: ui.recordingTarget, searchTarget, fastTarget, fastTargetDayStamp, retainedCurrent,
    locationKind: location.state?.kind, located, locating, day, dayLoading, selectedDate, dayWindow, timeZone,
    activeTab, pagesLoading: pages.loading, pagesThrough: pages.through, transcriptItems, rawTranscriptItems,
    visibleTranscriptItems, presentedTranscriptItems, activeOriginKeys, activeTranscriptSection,
    awaitingServerOriginFilter, activeOriginFilterError, transcriptInteractionReady: transcriptInteraction.ready,
    candidates, transcriptSearch, setTranscriptSearch, selectedSearchHit, setSelectedSearchHit,
    searchScrollIntent, setSearchScrollIntent, consumedSearchScrollIntentRef, searchActiveNoMatchRef,
    transcriptRootRef, authUserId: auth.auth?.userId, authEnvironment: auth.auth?.environment,
    handleResetOrigins, clearLocation: location.clear, locateCandidate: location.locate, setExportNotice,
    resetTransientPanels: () => {
      setComparison(undefined)
      setTimelineDetailEvent(undefined)
      cancelComparison()
      setForwardOpen(false)
      setSelectionMode(false)
      setForwardAttempt(createRecordingForwardAttempt([]))
    },
  })
  const lastCenteredLocatedFocusRef = useRef<{ scope: string; focusItemId: string }>({ scope: '', focusItemId: '' })
  useLayoutEffect(() => {
    const pane = transcriptRootRef.current, spacer = contextSpacer.current
    if (!located || !pane || !spacer) {
      if (!located) lastCenteredLocatedFocusRef.current = { scope: '', focusItemId: '' }
      return
    }
    const alreadyCentered = lastCenteredLocatedFocusRef.current.scope === dayScope
      && lastCenteredLocatedFocusRef.current.focusItemId === located.focusItemId
    if (!alreadyCentered) {
      pane.querySelector('[data-recording-search-highlight="true"]')?.scrollIntoView?.({ block: 'center' })
      lastCenteredLocatedFocusRef.current = { scope: dayScope, focusItemId: located.focusItemId }
    }
    contextScrollTop.current = pane.scrollTop
    const anchor = captureRecordingScrollAnchor(pane, located.focusItemId)
    if (!anchor || typeof ResizeObserver === 'undefined') return
    contextViewport.current = { anchor, top: pane.getBoundingClientRect().top, scrollTop: pane.scrollTop }
    // The overview above the list can resize while the context is loading.
    // Preserve the initial position until the reader scrolls on their own.
    const observer = new ResizeObserver(() => {
      const viewport = contextViewport.current, top = pane.getBoundingClientRect().top
      if (!viewport || viewport.anchor !== anchor || viewport.top === top || Math.abs(pane.scrollTop - viewport.scrollTop) > 1) return
      restoreRecordingContextAnchor(anchor, spacer)
      viewport.top = top
      viewport.scrollTop = pane.scrollTop
    })
    observer.observe(pane)
    return () => { observer.disconnect(); contextViewport.current = undefined }
  }, [located])
  useEffect(() => {
    // Only auto-scroll on explicit user search intent (typing a query, Find, Previous, Next);
    // background live refreshes merely recompute highlights & counts without stealing scroll.
    if (searchScrollIntent <= consumedSearchScrollIntentRef.current) return
    if (dailyQuery === '') {
      consumedSearchScrollIntentRef.current = searchScrollIntent
      return
    }
    if (located || locating || (fastTarget && !selectedSearchHit)) return
    if (activeMatchIndex < 0) {
      // Once the entire day is searched with zero matches, retire this scroll intent so a later
      // cross-device backfill introducing the first match never hijacks the user's scroll position.
      if (daySearchComplete) {
        consumedSearchScrollIntentRef.current = searchScrollIntent
      }
      return
    }
    consumedSearchScrollIntentRef.current = searchScrollIntent
    transcriptRootRef.current?.querySelector(`[data-recording-match="${String(activeMatchIndex)}"]`)?.scrollIntoView({ block: 'center' })
  }, [searchScrollIntent, dailyQuery, activeMatchIndex, activeSearchHit?.key, daySearchComplete, located, locating, fastTarget, selectedSearchHit])
  const hasWatchItems = watchActive && watch.items.length > 0
  const emptyDay = !dayLoading && dayError === '' && day?.transcript.state === 'empty' && !hasWatchItems
  const selectedImportActivity = recordingImportFeedback?.days.get(recordingImportLocalInputValue(selectedDate).slice(0, 10))
  const noRecordings = parts?.summary !== undefined && parts?.timeline !== undefined && !dayLoading && dayError === '' && !selectedImportActivity?.processing && !hasWatchItems && recordingDayIsEmpty(day, selectedDate.getTime(), coverage)
  const cleanEmptyDay = noRecordings && !tour.sample && !location.state
    && !(exactTargetActive && ui.recordingTarget?.window && (ui.recordingTarget.summary || ui.recordingTarget.timeline))
  const nonFilesCrossMidnightActive = watchActive && watch.ready && (cleanEmptyDay || activeTab !== 'files')
  useRecordingCrossDayProbe({
    active: nonFilesCrossMidnightActive,
    dayScope,
    currentDayScopeRef: currentDayScope,
    dateStamp: selectedDate.getTime(),
    dayWindow,
    realtimeActive: watch.realtimeActive,
    crossDayWakeRevision: watch.crossDayWakeRevision,
    sseWakeRevision: watch.sseWakeRevision,
    watchItemsRef,
    observeDiscoveredRefs: watch.observeDiscoveredRefs,
  })
  const wasCleanEmptyOnFilesRef = useRef<{ scope: string; refreshRevision: number } | undefined>(undefined)
  if (cleanEmptyDay) {
    wasCleanEmptyOnFilesRef.current = { scope: dayScope, refreshRevision: recordingRefreshRevision }
  } else if (wasCleanEmptyOnFilesRef.current?.scope !== dayScope || wasCleanEmptyOnFilesRef.current?.refreshRevision !== recordingRefreshRevision) {
    wasCleanEmptyOnFilesRef.current = undefined
  }
  const readOnlyFilesMount = !cleanEmptyDay && activeTab === 'files' && watchActive
    && wasCleanEmptyOnFilesRef.current?.scope === dayScope
    && wasCleanEmptyOnFilesRef.current?.refreshRevision === recordingRefreshRevision

  const { playableSessionKeys, playWatchClip, watchNotices } = useRecordingWatchPlayback({
    watchActive, watchItems: watch.items, watchChangedKeys: watch.changedKeys, dismissedWatchNotices,
    dayScope, locatedItems: located ? (context.items ?? located.items) : undefined, seeked: Boolean(seeked),
    visibleTranscriptItems, rawTranscriptItems, overviewItems: overview.value?.items, activeOriginKeys,
    dayTranscriptState: day?.transcript.state, dayRef, playback, selectedDate, dayWindow,
  })
  const dismissWatchNotice = (taskKey: string, token: string) => {
    setDismissedWatchNotices(current => ({
      scope: dayScope,
      tokens: { ...(current.scope === dayScope ? current.tokens : {}), [taskKey]: token },
    }))
  }
  const matchingAudioFileCount = audioFileCount?.dateStamp === selectedDate.getTime() ? audioFileCount : undefined
  const selectedDayKey = recordingCivilKey(selectedDate)

  const chooseDate = (value: Date) => {
    userChangedDateRef.current = true
    if (ui.recordingTarget && ui.mode === 'recordings') arkmeUi.showRecordings()
    const normalized = startOfLocalDay(value)
    setSelectedDate(normalized)
    if (normalized.getFullYear() !== visibleMonth.getFullYear() || normalized.getMonth() !== visibleMonth.getMonth()) {
      setVisibleMonth(monthStart(normalized))
    }
  }

  const toggleTranscriptSelection = (item: ArkmeRecordingWorkbenchItem) => {
    if (item.textEndOffset < item.textTotalLength) { setExportNotice('请先加载这句话的完整正文'); return }
    if (selectedForwardItems.some(selected => selected.itemId === item.itemId)) {
      setForwardAttempt(createRecordingForwardAttempt(selectedForwardItems.filter(selected => selected.itemId !== item.itemId))); return
    }
    if (selectedForwardItems.length >= RECORDING_FORWARD_MAX_SEGMENTS) { setExportNotice('最多选择 150 个录音片段'); return }
    setExportNotice(''); setForwardAttempt(createRecordingForwardAttempt([...selectedForwardItems, item]))
  }

  const openTranscriptSpeaker = (item: ArkmeRecordingWorkbenchItem, event: MouseEvent<HTMLButtonElement>) => {
    if (!workbenchEnabled || item.speakerProvisional === true) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (speakerFeedback?.itemId !== item.itemId) setSpeakerFeedback(undefined)
    setEditingSpeaker(current => current?.item.itemRef === item.itemRef ? undefined : {
      item, anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, initialBatchUpdate: false,
    })
  }

  const renderContextEdge = (direction: RecordingContextDirection) => (
    <RecordingTranscriptEdgeControl testAttr="context" direction={direction} status={context[direction]}
      overviewStatusStyle={styles.overviewStatus!} actionButtonStyle={styles.actionButton!}
      onRetryChanged={location.retry} onLoad={() => { void context.load(direction, true) }} />
  )
  const renderSeekEdge = (direction: RecordingSeekEdgeDirection) => (
    !seeked ? null : <RecordingTranscriptEdgeControl testAttr="seek" direction={direction} status={seeked[direction]}
      overviewStatusStyle={styles.overviewStatus!} actionButtonStyle={styles.actionButton!}
      spinner={<CircleNotch size={12} className="arkme-icon-spin" aria-hidden style={{ marginRight: 6 }} />}
      onRetryChanged={seekWindow.retry} onLoad={() => { void seekWindow.loadEdge(direction, true) }} />
  )

  const renderOriginBadge = (item: ArkmeRecordingWorkbenchItem, visual: RecordingOriginVisual | undefined) => (
    showInlineOriginMarkers && visual ? <TranscriptOriginBadge
      itemId={item.itemId}
      visual={visual}
      {...(item.originFileName ? { fileName: item.originFileName } : {})}
      expanded={originPopover?.itemId === item.itemId}
      onOpenPopover={openOriginPopover}
    /> : undefined
  )


  const renderWatchNoticeStrip = () => <RecordingWatchNoticeStrip
    watchNotices={watchNotices} timeZone={timeZone} loadedSessionBounds={loadedSessionBounds}
    dayWindow={dayWindow} selectedDate={selectedDate}
    currentOverviewItems={currentOverviewReady ? overview.value?.items : undefined}
    dayTranscript={day?.transcript} playableSessionKeys={playableSessionKeys} workbenchEnabled={workbenchEnabled}
    onJump={(targetMillis, target) => { void navigateTranscript(targetMillis, false, target) }}
    onPlay={playWatchClip} onResetOrigins={handleResetOrigins}
    onOpenFiles={() => { setActiveTab('files') }} onDismiss={dismissWatchNotice}
  />

  const renderSubscribedRow = (items: readonly ArkmeRecordingWorkbenchItem[], item: ArkmeRecordingWorkbenchItem, index: number, baseSelected: boolean, stableLayout: boolean) => {
    const visual = item.originKey ? originVisuals.byKey.get(item.originKey) : undefined
    const showDivider = showInlineOriginMarkers && visual !== undefined && isOriginTransitionBoundary(items, index)
    const row = interactionRows[index]!
    const rowText = transcriptInteraction.text(row)
    const playbackRef = recordingItemPlaybackRef(item)
    return <Fragment key={item.itemId}>
      {showDivider && <RecordingOriginTransitionDivider label={visual.pillLabel} />}
      <PlaybackSubscribedRecordingTranscriptRow
        positionStore={playback.positionStore} baseSelected={baseSelected} item={item}
        originSlot={visual?.slot} originBadge={renderOriginBadge(item, visual)} stableLayout={stableLayout}
        repeatedSpeaker={speakerFeedback?.itemId !== item.itemId && !showDivider && recordingTranscriptContinuesSpeaker(items[index - 1], item)}
        speakerUpdated={speakerFeedback?.itemId === item.itemId && speakerFeedback.visible}
        speakerEditing={editingSpeaker?.item.itemRef === item.itemRef}
        readOnly={item.playable !== undefined && !item.itemRef}
        isPlaying={playback.isPlaying && playback.activeItemRef === playbackRef}
        isPlaybackActive={!!playbackRef && playback.activeItemRef === playbackRef}
        playbackLoading={playback.isLoading && playback.activeItemRef === playbackRef}
        onTogglePlayback={() => { void playback.toggle(item) }}
        searchHighlighted={baseSelected || entityItem?.itemId === item.itemId}
        selectionControl={selectionMode && !!item.itemRef && <input type="checkbox" aria-label={`选择录音片段 ${recordingTranscriptTimeLabel(item.startAtMillis)}`} checked={selectedForwardItems.some(c => c.itemId === item.itemId)} disabled={item.textEndOffset < item.textTotalLength} title={item.textEndOffset < item.textTotalLength ? '正文读取完整后可选择' : undefined} onClick={e => { e.stopPropagation() }} onChange={() => { toggleTranscriptSelection(item) }} />}
        {...(selectionMode && item.itemRef ? { onToggleSelection: () => { toggleTranscriptSelection(item) } } : {})}
        onContextMenu={e => transcriptInteraction.contextMenu(row, e)}
        text={transcriptInteraction.renderText(row, value => <RecordingTranscriptText text={value} matches={matchesByItem.get(item.itemId) ?? []} activeIndex={activeMatchIndex} entityRanges={rowText === item.text ? entityUnderlinesByItem.get(item.itemId) ?? [] : []} onEntityClick={openTranscriptEntity} {...(rowText === item.text && entityItem?.itemId === item.itemId && entityTarget ? { entityRange: { ...entityTarget, ...(focusedEntity ? { entityKey: focusedEntity.key, name: focusedEntity.name } : {}) } } : {})} />)}
        onEditSpeaker={e => openTranscriptSpeaker(item, e)}
        onSelect={() => {
          tour.finish(false); if (!playbackRef) return
          if (playback.activeItemRef === playbackRef) { if (!playback.isPlaying && !playback.isLoading) void playback.toggle(item) }
          else void playback.playItem(item)
        }}
      />
    </Fragment>
  }

  const renderSeekedTranscript = () => {
    if (!seeked) return null
    const items = visibleTranscriptItems
    const focusedItem = items.find(item => item.itemId === seeked.focusItemId)
    return <section aria-label={tr('已跳转的时间片段')} data-recording-seeked-transcript>
      <div data-recording-seek-banner style={{ ...styles.overviewStatus, position: 'sticky', top: 0, zIndex: 2, background: colors.base, justifyContent: 'space-between', padding: '8px 14px', borderBottom: `1px solid ${colors.border}` }}>
        <span role="status">
          {seeking
            ? <><CircleNotch size={12} className="arkme-icon-spin" aria-hidden style={{ marginRight: 6 }} />{tr('正在跳至 {v0}…', { v0: recordingTranscriptTimeLabel(seeked.targetAtMillis) })}</>
            : tr('已定位至 {v0} 附近', { v0: recordingTranscriptTimeLabel(focusedItem?.startAtMillis ?? seeked.targetAtMillis) })}
        </span>
        <button data-arkme-feedback="neutral" type="button" style={{ ...styles.actionButton, width: 'auto', padding: '0 8px', color: colors.accent }}
          onClick={() => { dayCache.setPosition(dayScope, cacheAccount, 'transcript', { top: 0, left: 0 }); seekWindow.clear() }}>{tr('回到当天开头')}</button>
      </div>
      {seeked.error !== '' && <div role="alert" style={{ ...styles.error, margin: '8px 12px 0' }}>{seeked.error} <button type="button" style={{ border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', marginLeft: 8 }} onClick={seekWindow.retry}>{tr('重试')}</button></div>}
      {renderSeekEdge('before')}
      <ul style={{ ...styles.transcriptList, paddingTop: 0 }}>{items.map((item, index) => renderSubscribedRow(items, item, index, item.itemId === seeked.focusItemId, true))}</ul>
      {renderSeekEdge('after')}
      <div ref={seekSpacer} aria-hidden />
    </section>
  }

  const renderLocatedTranscript = () => {
    if (!located) return null
    const items = context.items ?? located.items
    return <section aria-label={tr('已定位的转写')} data-recording-located-transcript>
      <div style={{ ...styles.overviewStatus, justifyContent: 'space-between', padding: '10px 14px' }}>
        <span role="status">{tr('已定位原句')} · {recordingTranscriptTimeLabel(focusedLocationItem?.startAtMillis ?? selectedDate.getTime())}</span>
        <button type="button" style={{ ...styles.actionButton, width: 'auto', padding: '0 8px' }}
          onClick={() => { location.clear(); setSelectedSearchHit(undefined) }}>{tr('查看当天全部转写')}</button>
      </div>
      {renderContextEdge('before')}
      <ul style={{ ...styles.transcriptList, paddingTop: 0 }}>{items.map((item, index) => {
        const focused = item.itemId === located.focusItemId
        const matches = dailyQuery ? findRecordingTranscriptMatches([item], dailyQuery).map((match, index) => ({ ...match, index })) : []
        const visual = item.originKey ? originVisuals.byKey.get(item.originKey) : undefined
        return <ArkmeRecordingTranscriptRow key={item.itemId} item={item} selected={focused} searchHighlighted={focused} stableLayout
          originSlot={visual?.slot}
          originBadge={renderOriginBadge(item, visual)}
          repeatedSpeaker={recordingTranscriptContinuesSpeaker(items[index - 1], item)}
          isPlaying={playback.isPlaying && playback.activeItemRef === item.itemRef}
          playbackLoading={playback.isLoading && playback.activeItemRef === item.itemRef}
          onTogglePlayback={() => { void playback.toggle(item) }}
          onSelect={() => { void playback.toggle(item) }}
          onEditSpeaker={event => openTranscriptSpeaker(item, event)}
          speakerEditing={editingSpeaker?.item.itemRef === item.itemRef}
          text={<RecordingTranscriptText text={item.text} matches={matches} activeIndex={focused ? Number(activeSearchHit?.key.split(':').at(-1) ?? 0) : -1} />} />
      })}</ul>
      {renderContextEdge('after')}
      <div ref={contextSpacer} aria-hidden />
    </section>
  }

  const renderTranscript = () => {
    const section = activeTranscriptSection
    const message = recordingCaptureNotice(day?.transcript)
    const notice = message === '' ? null : <div role="status" style={styles.status}>{message}</div>
    if (dayLoading || awaitingServerOriginFilter) return <ArkmeRecordingTranscriptLoading reading />
    if (activeOriginFilterError !== null) {
      return <>{notice}<div role="alert" style={{ ...styles.error, margin: '0 12px 8px' }}>
        <span>{tr('按设备来源筛选失败：{v0}', { v0: activeOriginFilterError })}</span>
        <button type="button" onClick={retryOriginFilter} style={{ border: 0, padding: 0, marginLeft: 8, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('重试')}</button>
        <button type="button" onClick={handleResetOrigins} style={{ border: 0, padding: 0, marginLeft: 8, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('显示全部来源')}</button>
      </div></>
    }
    if (preciseUnavailable) return <p role="alert">{tr('该转写条目已更新或不可用，请重新搜索')}</p>
    const refreshErrorBanner = activeOriginRefreshError !== null ? <div role="alert" data-recording-origin-refresh-error style={{ ...styles.error, margin: '0 12px 8px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>{tr('刷新来源筛选结果失败：{v0}', { v0: activeOriginRefreshError })}</span>
      <button type="button" onClick={retryOriginFilter} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('重试')}</button>
    </div> : null
    if (section?.state === 'processing') return <>{notice}{refreshErrorBanner}<ArkmeRecordingTranscriptLoading /></>
    if (section === undefined || section.state !== 'ready') {
      if (activeOriginKeys !== null && day?.transcript.state === 'ready') {
        return <>{notice}{refreshErrorBanner}<div role="status" style={styles.status}>
          {tr('所选设备来源暂无转写')}
          <button type="button" onClick={handleResetOrigins} style={{ border: 0, padding: 0, marginLeft: 8, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('显示全部来源')}</button>
        </div></>
      }
      return <>{notice}{refreshErrorBanner}<SectionState section={section} loading={false} /></>
    }
    const rawTranscriptPartial = Boolean(day?.transcript.nextCursor)
    const showHiddenSearchBanner = dailyQuery !== '' && activeOriginKeys !== null && (hiddenOriginMatchCount > 0 || rawTranscriptPartial)
    return <>{notice}
      {refreshErrorBanner}
      {showHiddenSearchBanner && <div role="status" data-recording-origin-hidden-matches style={{ margin: '0 12px 8px', padding: '6px 12px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: colors.layer1, fontSize: 12, color: colors.secondary, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span>{hiddenOriginMatchCount > 0
          ? (rawTranscriptPartial
            ? tr('已加载部分中另有 {v0} 条匹配在已隐藏的来源中', { v0: String(hiddenOriginMatchCount) })
            : tr('另有 {v0} 条匹配在已隐藏的来源中', { v0: String(hiddenOriginMatchCount) }))
          : tr('其他已隐藏来源中可能包含更多匹配')}</span>
        <button type="button" onClick={handleResetOrigins} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', fontSize: 12, textDecoration: 'underline' }}>{tr('显示全部')}</button>
      </div>}
      {section.processingCount > 0 && <ArkmeRecordingTranscriptLoading />}
      <ul style={styles.transcriptList}>{section.items.map((item, index) => renderSubscribedRow(section.items, item, index, preciseItem?.itemId === item.itemId, false))}</ul>{activePages.updating && <div role="status">{tr('录音内容正在更新，稍后自动继续加载')}</div>}{activePages.error !== '' && activeOriginRefreshError === null && !originFilterLoading && <div role="alert" style={{ ...styles.error, margin: '8px 12px 0' }}>
        <span>{activePages.error}</span>
        {section.nextCursor === '' && <button type="button" disabled={activePages.loading} onClick={() => {
          if (needsServerOriginFilter) retryOriginFilter()
          else void activePages.refresh(section, undefined, section.retainedSnapshot === true).catch(() => undefined)
        }} style={{ border: 0, padding: 0, marginLeft: 8, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('重试加载')}</button>}
      </div>}
      {section.nextCursor !== '' && <><div role="status" aria-live="polite" style={styles.status}>{tr('已加载 {count} 段，至 {time}', { count: section.items.length, time: recordingTranscriptTimeLabel(section.items.at(-1)?.endAtMillis ?? selectedDate.getTime()) })}</div>
        {activePages.loading && <ArkmeRecordingTranscriptLoading reading />}
        <button ref={transcriptContinuationRef} type="button" disabled={activePages.loading} onClick={() => { void (transcriptSearch.trim() === '' ? activePages.next() : activePages.through()).catch(() => undefined) }} style={{ ...styles.actionButton, width: 'auto', height: 'auto', padding: '8px 12px', whiteSpace: 'nowrap' }}>{activePages.loading ? '正在读取…' : activePages.error !== '' ? '重试加载' : '加载更多'}</button></>}
      {transcriptSearch.trim() !== '' && section.nextCursor !== '' && <div role="status" style={styles.status}>{activePages.error === '' ? '正在搜索全部转写，当前显示已读取部分的匹配' : '搜索尚未完成，请重试加载后查看完整结果'}</div>}
    </>
  }


  const renderNotificationVersionState = (kind: 'summary' | 'timeline', selectedId: string, onChange: (id: string) => void) => {
    const requestedId = ui.recordingTarget?.[kind]?.versionId
    if (!exactTargetActive || !ui.recordingTarget?.window || !requestedId || (selectedId && selectedId !== requestedId)) return null
    if (!exactTargetVersion) return <SectionState section={undefined} loading kind={kind} />
    if (exactTargetVersion.version) return null
    const alternatives = (day?.[kind].items ?? []).filter(item => item.selectable && item.id !== requestedId)
    return <RecordingNotificationVersionNotice
      kind={kind}
      requestedId={requestedId}
      error={exactTargetVersion.error}
      alternatives={alternatives}
      statusStyle={styles.status!}
      errorStyle={styles.error!}
      onRetry={() => { retryExactVersion() }}
      onChange={onChange}
    />
  }

  const renderSummary = () => {
    const section = summarySection
    const notificationState = renderNotificationVersionState('summary', summaryVersionId, setSummaryVersionId)
    if (notificationState) return notificationState
    const sourceNotice = summarySourceUnavailable && <div role="status" style={styles.status}>{tr('来源总结版本暂不可用，当前显示该日可用内容。')}</div>
    if (projectionLoading('summary') || section === undefined || selectedSummary === undefined) return <>
      {sourceNotice}
      <SectionState
        section={generatingKinds.summary && section?.state !== 'processing'
          ? { state: 'processing', items: section?.items ?? [], message: '内容仍在生成' }
          : section}
        loading={projectionLoading('summary')}
        kind="summary"
        analysisVersion={section?.items[0]}
        modelName={modelConfigKind === 'summary' ? configuredModelName : ''}
        modelLoading={modelConfig.state === 'loading'}
        onContinue={() => { void continueRecording('summary', section?.items[0]) }}
        onGenerate={() => { openModelDialog('summary') }}
      />
    </>
    return <>
      {sourceNotice}
      <StatusBanner section={section} onContinue={() => { void continueRecording('summary', section.items[0]) }} />
      <ArkmeMarkdownBody text={selectedSummary.content} highlightMentions={false} textStyle={{ fontSize: 14, lineHeight: 1.75 }} />
    </>
  }

  const renderTimeline = () => {
    const section = timelineSection
    const notificationState = renderNotificationVersionState('timeline', timelineVersionId, setTimelineVersionId)
    if (notificationState) return notificationState
    const sourceNotice = timelineSourceUnavailable && <div role="status" style={styles.status}>{tr('来源时间轴版本暂不可用，当前显示该日可用内容。')}</div>
    if (projectionLoading('timeline') || section === undefined || selectedTimeline === undefined) return <>
      {sourceNotice}
      <SectionState
        section={generatingKinds.timeline && section?.state !== 'processing'
          ? { state: 'processing', items: section?.items ?? [], message: '内容仍在生成' }
          : section}
        loading={projectionLoading('timeline')}
        kind="timeline"
        analysisVersion={section?.items[0]}
        modelName={modelConfigKind === 'timeline' ? configuredModelName : ''}
        modelLoading={modelConfig.state === 'loading'}
        onContinue={() => { void continueRecording('timeline', section?.items[0]) }}
        onGenerate={() => { openModelDialog('timeline') }}
      />
    </>
    return <>
      {sourceNotice}
      <StatusBanner section={section} onContinue={() => { void continueRecording('timeline', section.items[0]) }} />
      <RecordingTimelineEvents events={selectedTimeline.timelineEvents} onOpen={setTimelineDetailEvent} />
    </>
  }

  const downloadText = (content: string) => {
    if (!downloadRecordingText(content, `${activeTab}_${dateKey(selectedDate)}.txt`)) {
      setExportNotice('当前无内容可导出')
      return
    }
    setExportNotice('')
  }
  const downloadCurrent = async () => {
    if (typeof document === 'undefined') return
    if (activeTab === 'transcript') {
      if (dayLoading || !day) { setExportNotice('转写内容加载中，请稍后重试'); return }
      if (activeOriginFilterError !== null || activeOriginRefreshError !== null) {
        setExportNotice(tr('按设备来源筛选失败，请重试或恢复全部来源后再导出'))
        return
      }
      if (awaitingServerOriginFilter || originFilterLoading || !originFilterSynced) {
        setExportNotice(tr('正在筛选设备来源，请稍后重试'))
        return
      }
      setExportNotice('')
      await transcriptExport.run(page => downloadText(filterItemsByOrigin(page.items).map(item => `${item.speakerProvisional === true ? tr('待识别') : item.speakerLabel} [${timeLabel(item.startAtMillis)}]\n${item.text}`).join('\n\n')))
      return
    }
    downloadText(activeTab === 'summary' ? selectedSummary?.content ?? '' : selectedTimeline?.content ?? '')
  }

  const analysisKind = activeTab === 'summary' || activeTab === 'timeline' ? activeTab : undefined
  const analysisSection = analysisKind === undefined ? undefined : day?.[analysisKind]
  const analysisVersion = analysisKind === 'summary' ? selectedSummary : analysisKind === 'timeline' ? selectedTimeline : undefined
  const analysisFooter = !tour.sample && !dayLoading && dayError === '' && (!emptyDay || notificationWindow !== undefined)
    && analysisKind !== undefined && analysisSection !== undefined && analysisVersion !== undefined
    ? <VersionPicker
      kind={analysisKind}
      versions={analysisSection.items.some(item => item.id === analysisVersion.id) ? analysisSection.items : [analysisVersion, ...analysisSection.items]}
      selectedId={analysisVersion.id}
      generating={generatingKinds[analysisKind] || analysisSection.state === 'processing'}
      regenerateAvailable={modelConfig.state !== 'loading'}
      onChange={analysisKind === 'summary' ? setSummaryVersionId : setTimelineVersionId}
      onGenerate={() => { openModelDialog(analysisKind) }}
      onExport={downloadCurrent}
      actionButtonStyle={styles.actionButton!}
    /> : null

  return <div ref={surfaceRef} onClickCapture={event => {
    const target = event.target
    if (target instanceof Element && !target.closest('[data-arkme-recording-tour-sample], [data-arkme-recording-tour-panel]') && target.closest('button, [role="button"], input, select')) tour.finish(false)
  }} style={{
    ...styles.root,
    ...(layoutMode === 'compact' ? { gridTemplateColumns: '360px minmax(0,1fr)', padding: '16px 10px 0' } : {}),
    ...(layoutMode === 'stacked' ? { gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: 'minmax(390px,52%) minmax(0,1fr)', padding: '12px 10px 0', overflowY: 'auto' } : {}),
    ...(tour.sample && layoutMode === 'stacked' ? { gridTemplateRows: '420px minmax(460px,1fr)' } : {}),
  }} data-arkme-recording-layout={layoutMode}>
    {tour.panel}
    <RecordingTranscriptInteractionsStyle />
    <OriginHoverStyle slotCount={originVisuals.list.length} />
    <aside style={{ ...styles.left, ...(layoutMode === 'wide' ? {} : { width: '100%', overflowY: 'auto' }) }} aria-label={tr("录音日历")}>
      <section data-arkme-recording-tour-target="calendar" style={{ ...styles.calendar, ...(layoutMode === 'wide' ? {} : { width: '100%' }) }} aria-label={tr("选择录音日期")} aria-busy={calendarLoading}>
        <div style={{ paddingBottom: 8 }}><ArkmeCalendarMonthHeader visibleMonth={visibleMonth} selectedDate={selectedDate} today={today}
          onVisibleMonthChange={month => { userChangedDateRef.current = true; setVisibleMonth(month) }} onToday={() => { userChangedDateRef.current = true; if (ui.recordingTarget && ui.mode === 'recordings') arkmeUi.showRecordings(); setVisibleMonth(monthStart(today)); setSelectedDate(today) }} /></div>
        <div style={styles.calendarGrid}><div style={styles.monthWeekdays} aria-hidden="true">{calendarWeekdays().map(value => <span key={value} style={styles.monthWeekday}>{value}</span>)}</div><div style={styles.monthGrid}>{monthDates.map((value, index) => {
          if (value === undefined) return <span key={`empty-${index}`} aria-hidden="true" style={styles.monthSpacer} />
          const meta = calendarByDay.get(dateKey(value)); const selected = dateKey(value) === dateKey(selectedDate); const future = value.getTime() > today.getTime()
          const importActivity = recordingImportFeedback?.days.get(recordingImportLocalInputValue(value).slice(0, 10))
          const importLabel = importActivity && [
            importActivity.staged > 0 ? tr("{v0} 个文件待导入", { v0: String(importActivity.staged) }) : '',
            importActivity.processing > 0 ? tr("{v0} 个文件处理中", { v0: String(importActivity.processing) }) : '',
          ].filter(Boolean).join(' · ')
          const dateLabel = new Intl.DateTimeFormat(arkmeIntlLocale(), { month: 'long', day: 'numeric' }).format(value)
          return <button data-arkme-feedback={selected ? "primary" : "neutral"} key={value.getTime()} type="button" style={{ ...styles.monthDay, ...styles.cellHeight, ...(selected ? styles.daySelected : {}), ...(future ? styles.monthDayDisabled : {}) }} aria-label={importLabel ? `${dateLabel} · ${importLabel}` : dateLabel} title={importLabel} aria-pressed={selected} disabled={future} onClick={() => { chooseDate(value) }}>
            <strong style={styles.monthDayNumber}>{value.getDate()}</strong>
            <span style={{ ...styles.lunar, ...(selected ? { color: colors.onPrimaryAction } : {}) }}>{dateKey(value) === dateKey(today) ? tr("今天") : lunarDayLabel(value)}</span>
            {calendarLoading && selected ? <span style={{ ...styles.monthDuration, ...styles.selectedMonthDuration }} role="status">{tr("更新中")}</span> : meta !== undefined && meta.durationMillis > 0 && <span style={{ ...styles.monthDuration, ...(meta.durationMillis <= 60 * 60 * 1_000 ? styles.monthDurationBrief : {}), ...(selected ? styles.selectedMonthDuration : {}) }}>{recordingCalendarDuration(meta.durationMillis)}</span>}
            {meta !== undefined && meta.unreviewedCount > 0 && <span aria-label={tr("新录音")} style={{ position: 'absolute', bottom: 5, width: 4, height: 4, borderRadius: 4, background: colors.accent }} />}
            {importActivity && <span data-arkme-recording-day-import={importActivity.processing > 0 ? 'processing' : 'staged'} aria-hidden
              style={{ ...styles.dayImportMarker, ...(selected ? { color: colors.onPrimaryAction } : {}) }}>
              {importActivity.processing > 0 ? <UploadSimple size={12} weight="bold" /> : <HourglassSimple size={12} weight="bold" />}
            </span>}
          </button>
        })}</div></div>
      </section>
      <div style={styles.toolbar}>{workbenchEnabled && <>
        <ArkmeDirectRecordingButton onStart={() => { tour.finish(false); userChangedDateRef.current = true; const now = recordingCalendarDate(Date.now(), timeZone); setVisibleMonth(monthStart(now)); setSelectedDate(now) }} />
        <RecognizedSpeakerEntry style={styles.calendarActionButton}
          accountKey={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : undefined}
          active={active && ui.mode === 'recordings'}
          onOpen={() => { tour.finish(false); arkmeUi.showRecognizedSpeakers(selectedDate.getTime()) }} />
        <button data-arkme-feedback="neutral" type="button" style={styles.calendarActionButton}
          onClick={() => { tour.finish(false); arkmeUi.showVoiceprint() }}><Fingerprint size={16} aria-hidden />{tr("声纹管理")}<CaretRight size={12} aria-hidden /></button>
        <ArkmeRecordingImportTrigger fullWidth feedback={recordingImportFeedback} onClick={() => { tour.finish(false); onOpenRecordingImport(selectedDate.getTime()) }} />
        <RecordingVoiceTriggerEntry style={styles.calendarActionButton} mediaPath={recordingMediaPath} />
        <button data-arkme-feedback="neutral" type="button" style={styles.calendarActionButton} onClick={() => arkmeUi.showRecordingFavorites()}><BookmarkSimple size={16} />{tr('我收藏的录音')}</button>
        <LocalRecorderEntry style={styles.calendarActionButton} accountKey={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : undefined} mediaPath={recordingMediaPath} onShowImports={() => onOpenRecordingImport(selectedDate.getTime())} onImportsAccepted={() => setFileRefreshRevision(value => value + 1)} />
      </>}</div>
      {workbenchEnabled && <RecordingTotalMetricsLoader account={entityAccount} monthStamp={visibleMonth.getTime()} timeZone={timeZone} active={active && workbenchEnabled && !tour.sample} refreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}`} />}
      {workbenchEnabled && <ArkmeRecordingPresence accountKey={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : undefined} active={active && ui.mode === 'recordings'} />}
      {workbenchEnabled && <ArkmeDirectRecordingStatus onShowTasks={() => onOpenRecordingImport(selectedDate.getTime())} />}
      {calendarError !== '' && <div style={styles.error} role="alert">{tr("录音日历更新失败")}：{calendarError} <button type="button" style={{ color: 'inherit', background: 'transparent', border: 0, cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setFileRefreshRevision(value => value + 1)}>{tr("重试更新日历")}</button></div>}{calendarLoading && calendar === undefined && <div style={styles.status}>{tr("正在读取录音…")}</div>}
    </aside>
    <section ref={detailSectionRef} style={{ ...styles.content, ...((selectionMode || cleanEmptyDay) ? { gridTemplateRows: 'auto minmax(0,1fr)' } : {}) }} aria-label={tr("录音详情")}>
      {transcriptInteraction.host}
      <header style={styles.dateHeading}>
        <time dateTime={selectedDayKey}>
          {new Intl.DateTimeFormat(arkmeIntlLocale(), { year: 'numeric', month: 'long', day: 'numeric' }).format(selectedDate)} · {new Intl.DateTimeFormat(arkmeIntlLocale(), { weekday: 'long' }).format(selectedDate)}
          <ArkmeCalendarLunarDate date={selectedDayKey} />
        </time>
        {!tour.sample && !dayLoading && showOriginIndicators && originDisplayMode === 'single' && dayOrigins?.[0] && (
          <SingleOriginHeaderPill
            origin={dayOrigins[0]}
            {...(workbenchEnabled ? { onOpenFiles: () => { setActiveTab('files') } } : {})}
          />
        )}
      </header>
      {cleanEmptyDay ? <div role="status" aria-label={tr('当天暂无录音')} style={{ display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 10, minHeight: 160, color: colors.tertiary, fontSize: 13 }}>
        <span>{tr('当天暂无录音')}</span>
      </div> : <>
      {!selectionMode && <div style={styles.dayTimeline} data-recording-day-overview>{workbenchEnabled && <RecordingTranscriptTimeline key={dayScope} transcriptRoot={transcriptRootRef} readingItems={visibleTranscriptItems} followTranscript={active && activeTab === 'transcript' && !tour.sample && !dayLoading} onNavigateAtMillis={navigateTranscript} arrangementEntry={!tour.sample && <RecordingDayArrangements dateStamp={selectedDate.getTime()} timeZone={timeZone} accountScope={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : ''} active={active && ui.mode === 'recordings' && !dayLoading} refreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}`} />} items={overview.value?.items ?? (activeOriginKeys === null ? transcriptItems : rawTranscriptItems)} coverage={coverage} visibleOriginKeys={showOriginIndicators ? activeOriginKeys : null} {...(showOriginIndicators ? { originSlotByKey, originVisualByKey: originVisuals.byKey } : {})} dailyMetrics={displayedMetrics} metricsLoading={!parts?.metrics && !day?.metrics && dayLoading} textCountLoading={dayLoading || (!!day?.transcript.nextCursor && !overview.value)} coverageState={dayCoverage?.state ?? 'partial'} dayStartMillis={dayWindow?.dateStamp ?? selectedDate.getTime()} {...(dayWindow ? { dayEndMillis: dayWindow.endStamp } : {})} loading={dayLoading || (overview.loading && !overview.value)} emptyState={emptyDay} onEditSpeaker={(item, anchor) => { void openOverviewSpeaker(item, anchor, false) }} onReviewSpeaker={(item, anchor) => { void openOverviewSpeaker(item, anchor, true) }} onImportAudio={() => { tour.finish(false); onOpenRecordingImport(selectedDate.getTime()) }} playheadStore={playback.positionStore} isPlaying={playback.isPlaying} hasActivePlayback={!!playback.activeItemRef} playbackLoading={playback.isLoading} onSelectAtMillis={value => { tour.finish(false); void navigateTranscript(value, true) }} onTogglePlayback={() => { tour.finish(false); if (playback.activeItemRef || playback.isLoading) void playback.toggle(); else { const targetMillis = playback.positionStore.getSnapshot() ?? visibleTranscriptItems[0]?.startAtMillis; if (targetMillis !== undefined) void selectTranscriptTime(targetMillis, true) } }} />}{workbenchEnabled && playback.isLoading && <div role="status" style={{ color: colors.secondary, fontSize: 12 }}>{tr("录音加载中…")}</div>}{workbenchEnabled && playback.error !== '' && <div style={styles.error} role="alert">{playback.error}</div>}
      <div style={styles.overviewNotices} data-recording-overview-notices>
      {!tour.sample && (overview.loading || overview.staleUpdating) && !dayLoading && <div role="status" style={styles.overviewStatus}><CircleNotch size={12} className="arkme-icon-spin" aria-hidden />{tr(overview.staleUpdating ? '转写持续更新中，正在同步最新内容…' : '正在读取全天时间轴与说话人…')}</div>}
      {!tour.sample && !overview.error && overview.staleNotice && <div role="status" style={styles.overviewStatus}>{tr(overview.staleNotice)} <button type="button" onClick={() => { overview.prepareManualSync(); pendingStaleOverviewSyncRef.current = { scope: dayScope, token: ++staleOverviewSyncSeqRef.current }; setTranscriptSyncRevision(value => value + 1) }}>{tr('重新读取全天概览')}</button></div>}
      {!tour.sample && overview.error && <div role="alert" style={styles.error}>{tr('全天概览读取失败：{v0}', { v0: overview.error })} <button type="button" onClick={() => setDayRetryRevision(value => value + 1)}>{tr('重新读取全天概览')}</button></div>}
      {overviewSpeakerLoading && <div role="status" style={styles.overviewStatus}>{tr('正在读取说话人片段…')}</div>}
      </div></div>}
      {tour.sample ? <RecordingTourSample tab={sampleTab} onTab={setSampleTab} styles={styles} renderTranscriptRow={item => <ArkmeRecordingTranscriptRow key={item.itemId} item={item} selected={false} readOnly />} /> : (() => {
        const showOriginBar = showOriginIndicators && originDisplayMode === 'multi' && (activeTab === 'transcript' || activeTab === 'files')
        const showWatchNoticeBar = activeTab === 'transcript' && !dayLoading && !awaitingServerOriginFilter && watchNotices.length > 0
        const analysisGridRows = `${showOriginBar ? '32px auto ' : '32px '}${showWatchNoticeBar ? 'auto ' : ''}minmax(0,1fr)${activeTab === 'transcript' && selectionMode ? ' minmax(72px, auto)' : ''}`
        return <div style={{ position: 'relative', display: 'flex', minHeight: 0, minWidth: 0 }}><div style={{ ...styles.analysis, flex: 1, minWidth: 0, gridTemplateRows: analysisGridRows }}><nav style={styles.tabs} aria-label={tr("录音内容")}><span style={{ ...styles.tabList, flex: 1, minWidth: 0, overflowX: 'auto' }}>{([['transcript', '转写'], ['summary', '总结'], ['timeline', '时间轴'], ['files', '音频文件']] as const).filter(([id]) => id !== 'files' || workbenchEnabled).map(([id, label]) => <span key={id} style={{ ...styles.tabSlot, width: id === 'files' ? 'auto' : 100, minWidth: 80 }}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.tab, ...(activeTab === id ? styles.tabActive : {}) }} aria-current={activeTab === id ? 'page' : undefined} onClick={() => { setActiveTab(id); setSelectionMode(false); setEditingSpeaker(undefined); setExportNotice('') }}>{id === 'files' ? <FileAudio size={14} aria-hidden /> : <RecordingDesktopIcon name={id} size={14} />}{label}{id === 'files' && matchingAudioFileCount && (matchingAudioFileCount.count > 0 || matchingAudioFileCount.complete) && <span aria-label={tr(matchingAudioFileCount.complete ? '共 {v0} 个文件' : '已找到 {v0} 个文件', { v0: String(matchingAudioFileCount.count) })} title={tr(matchingAudioFileCount.complete ? '共 {v0} 个文件' : '已找到 {v0} 个文件', { v0: String(matchingAudioFileCount.count) })} style={{ marginLeft: 2, fontSize: 11, fontWeight: 400, color: colors.tertiary, fontVariantNumeric: 'tabular-nums' }}>{matchingAudioFileCount.count}{!matchingAudioFileCount.complete && '+'}</span>}{id === 'files' && audioFileCount?.loading && <CircleNotch size={12} className="arkme-icon-spin" aria-label={tr('正在查找音频文件…')} />}{activeTab === id && <span style={styles.tabIndicator} />}</button></span>)}</span>{(dayOrigins?.length ?? 0) > 0 && (activeTab === 'transcript' || activeTab === 'files') && <Tooltip label={tr(showOriginIndicators ? '隐藏来源标识' : '显示来源标识')} side="bottom" delayMs={200}>
          <button
            data-arkme-feedback="neutral"
            type="button"
            data-recording-origin-visibility-toggle
            aria-label={tr(showOriginIndicators ? '隐藏来源标识' : '显示来源标识')}
            aria-pressed={showOriginIndicators}
            onClick={() => { setOriginIndicatorsVisible(!showOriginIndicators) }}
            style={{
              flexShrink: 0,
              marginInlineStart: 8,
              height: 24,
              padding: '0 7px',
              borderRadius: 6,
              border: `1px solid ${showOriginIndicators ? colors.border : 'transparent'}`,
              background: showOriginIndicators ? colors.subtle : 'transparent',
              color: showOriginIndicators ? colors.text : colors.tertiary,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              font: 'inherit',
              fontSize: 11,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <OriginKindIcon kind={dayOrigins?.[0]?.originKind ?? 'pendant'} size={11} />
            <span>{tr('来源')}</span>
          </button>
        </Tooltip>}{workbenchEnabled && <RecordingProcessingVersion />}</nav>{showOriginBar && <RecordingOriginBar
          key={dayScope}
          visuals={originVisuals.list}
          selectedOriginKeys={activeOriginKeys}
          loading={originFilterLoading}
          onToggleOrigin={handleToggleOrigin}
          onSoloOrigin={handleSoloOrigin}
          onResetAll={handleResetOrigins}
          onHoverSlot={handleHoverOriginSlot}
          onHideIndicators={() => { setOriginIndicatorsVisible(false) }}
        />}{showWatchNoticeBar && renderWatchNoticeStrip()}<div style={{ ...styles.analysisBody, ...((located || seeked) ? { gridTemplateRows: 'auto minmax(0,1fr)' } : analysisFooter ? { gridTemplateRows: 'minmax(0,1fr) auto' } : {}) }}>{activeTab === 'transcript' && <RecordingTranscriptToolbar
        inline={Boolean(located || seeked)}
        toolbarStyle={styles.transcriptToolbar!}
        actionClusterStyle={styles.actionCluster!}
        actionButtonStyle={styles.actionButton!}
        showHistoryButton={showTranscriptVersions && !!transcriptVersions.list?.versions.length}
        historyOpen={historyOpen}
        onOpenHistory={() => { playback.stop(); setHistoryScope(dayScope) }}
        searchKey={selectedDate.getTime()}
        query={transcriptSearch}
        searchPending={searchingDay && !daySearchComplete && !activePages.error && !transcriptInteraction.error && !dayError}
        searchIncomplete={searchingDay && !daySearchComplete && !!(activePages.error || transcriptInteraction.error || dayError)}
        searchPosition={searchPosition}
        hitCount={hits.length}
        onSearchChange={value => { location.clearCandidate(); if (value.trim() !== '') { seekWindow.clear(); setSearchScrollIntent(v => v + 1) } setTranscriptSearch(value); setSelectedSearchHit(undefined) }}
        onSearchFind={() => moveSearch(hits[0])}
        onSearchPrevious={() => moveSearch(hits[(searchPosition + hits.length - 2) % hits.length])}
        onSearchNext={() => moveSearch(hits[searchPosition % hits.length])}
        workbenchEnabled={workbenchEnabled}
        comparisonKey={`${entityAccount}:${selectedDate.getTime()}`}
        dateStamp={selectedDate.getTime()}
        comparisonActive={active && ui.mode === 'recordings'}
        comparisonRefreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}:${day?.transcript.viewRef ?? ''}:${day?.transcript.processingCount ?? 0}`}
        dayLoading={dayLoading}
        comparisonLoading={comparisonLoading}
        mediaPath={recordingMediaPath}
        onDoubao={() => { void openComparison() }}
        onStopPlayback={playback.stop}
        selectionMode={selectionMode}
        entitiesOpen={entities.open}
        onToggleEntities={() => { setSpeechScope(''); setEntityReveal(undefined); entities.setOpen(!entities.open) }}
        showSpeechStats={workbenchEnabled && !tour.sample}
        speechStatsOpen={speechScope === entities.scope}
        onToggleSpeechStats={() => { entities.setOpen(false); setSpeechScope(speechScope === entities.scope ? '' : entities.scope) }}
        exportPending={transcriptExport.pending}
        exportError={transcriptExport.error}
        loadedCount={transcriptItems.length}
        onExport={downloadCurrent}
      />}{activeTab === 'transcript' && speakerFeedback?.visible && <div role="status" aria-live="polite" data-recording-speaker-feedback style={{ position: 'absolute', right: 18, bottom: 12, zIndex: 3, maxWidth: 'calc(100% - 36px)', padding: '8px 12px', border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.base, color: colors.text, boxShadow: '0 2px 8px rgba(0,0,0,.08)', fontSize: 12, pointerEvents: 'none' }}>{speakerFeedback.message}</div>}{dayRefreshError && day && <div role="status" title={dayRefreshError} style={{ position: 'absolute', bottom: 12, right: 18, zIndex: 3, padding: '6px 10px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.base, color: colors.secondary, fontSize: 12 }}>
        {tr('更新暂未完成，当前内容已保留')}
        <button type="button" onClick={() => setDayRetryRevision(value => value + 1)} style={{ border: 0, background: 'transparent', color: colors.accent, font: 'inherit', cursor: 'pointer', marginLeft: 8 }}>{tr('重试更新')}</button>
      </div>}<div ref={transcriptRootRef} data-recording-day-pane onScroll={rememberReadingPosition} onWheel={located ? event => {
        if (event.deltaY < 0 && event.currentTarget.scrollTop <= 1) void context.load('before')
        if (event.deltaY > 0 && contextEndDistance(event.currentTarget) <= 1) void context.load('after')
      } : seeked ? event => {
        if (event.deltaY < 0 && event.currentTarget.scrollTop <= 1) void seekWindow.loadEdge('before')
        if (event.deltaY > 0 && seekEndDistance(event.currentTarget) <= 1) void seekWindow.loadEdge('after')
      } : undefined} style={{ ...styles.pane, ...(showOriginBar ? { borderTop: 0, borderRadius: 0 } : {}), ...(activeTab === 'transcript' ? { ...styles.transcriptPane, ...(!(located || seeked) ? { paddingTop: 48 } : {}) } : {}), ...((located || seeked) ? { overflowAnchor: 'none' } : {}) }}>{exportNotice !== '' && <div role="status" style={styles.status}>{exportNotice}</div>}{selectionMode && selectedForwardItems.some(selected => { const row = interactionRows.find(row => row.id === selected.itemId); return row && transcriptInteraction.text(row) !== row.text }) && <div role="status" style={styles.status}>分享链接使用原始转写，不包含个人更正和标记。</div>}{(activeTab === 'summary' || activeTab === 'timeline') && activeOriginKeys !== null && <div role="status" style={{ marginBottom: 10, fontSize: 12, color: colors.tertiary }}>{tr('当前内容基于当天全部录音生成')}</div>}{(activeTab === 'summary' || activeTab === 'timeline') && generationErrors[activeTab] !== undefined && <div style={styles.error} role="alert">{generationErrors[activeTab]}</div>}<div hidden={activeTab !== 'files'}><ArkmeRecordingFiles mediaPath={recordingMediaPath}
        accountKey={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : undefined}
        dateStamp={selectedDate.getTime()} dayWindow={dayWindow} active={active && activeTab === 'files'} refreshRevision={recordingRefreshRevision}
        liveItems={watchActive ? watch.items : undefined}
        removedTaskKeys={watchActive ? watch.removedTaskKeys : undefined}
        watchActive={watchActive}
        sseWakeRevision={watchActive ? watch.sseWakeRevision : 0}
        realtimeActive={watchActive && watch.realtimeActive}
        readOnlyMount={readOnlyFilesMount}
        playableSessionKeys={playableSessionKeys}
        onPlaySession={playWatchClip}
        selectedOriginKeys={activeOriginKeys}
        originVisualsByKey={originVisuals.byKey}
        onResetOriginFilter={handleResetOrigins}
        onCountChange={setAudioFileCount}
        onCloudRefsChange={handleCloudRefsChange}
        onDiscoveredCloudRefs={watch.observeDiscoveredRefs}
        onChanged={edited => { playback.stop(); setComparison(undefined); setFileRefreshRevision(value => value + 1); watch.nudge(edited) }} /></div>{activeTab === 'files' ? null
        : activeTab === 'transcript' && locating ? <div role="status" style={styles.status}>{tr('正在定位原句…')}</div>
        : activeTab === 'transcript' && located ? renderLocatedTranscript()
        : activeTab === 'transcript' && seeked ? renderSeekedTranscript()
        : activeTab === 'transcript' && dayError !== '' ? <div style={styles.error} role="alert">{dayError}</div>
        : activeTab === 'transcript' && emptyDay && !location.state && !(exactTargetActive && ui.recordingTarget?.window && activeTab !== 'transcript') ? <ArkmeRecordingEmptyState recorded={coverage.length > 0} />
        : activeTab === 'transcript' ? <>
          {seeking && seekWindow.state && <div role="status" style={{ ...styles.overviewStatus, padding: '8px 14px' }}><CircleNotch size={12} className="arkme-icon-spin" aria-hidden />{tr('正在跳至 {v0}…', { v0: recordingTranscriptTimeLabel(seekWindow.state.targetAtMillis) })}</div>}
          {!seeking && seekWindow.state?.error && <div role="alert" style={{ ...styles.error, margin: '8px 12px 0' }}>{tr('跳转定位失败')} · {seekWindow.state.error} <button type="button" style={{ border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', marginLeft: 8 }} onClick={seekWindow.retry}>{tr('重试')}</button><button type="button" style={{ border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', marginLeft: 8 }} onClick={seekWindow.clear}>{tr('关闭')}</button></div>}
          {location.state?.kind === 'missing' && <div role="status" style={styles.status}>{tr('该转写条目已更新或不可用，请重新搜索')}</div>}
          {location.state?.kind === 'error' && <div role="alert" style={styles.error}>{tr('原句定位失败')} · {location.state.message}
            <button type="button" onClick={location.retry}>{tr('重试')}</button></div>}
          {renderTranscript()}
        </> : activeTab === 'summary' ? renderSummary() : renderTimeline()}</div>{analysisFooter && <div data-recording-analysis-footer style={{ padding: '0 18px 12px', borderLeft: `1px solid ${colors.border}`, borderRight: `1px solid ${colors.border}`, background: colors.base }}>{analysisFooter}{analysisVersion && <RecordingSourceNotice version={analysisVersion}/>}</div>}</div>{selectionMode && <RecordingTranscriptSelectionBar
          items={selectedForwardItems} scope={`${entityAccount}:${selectedDate.getTime()}`}
          playing={playback.isPlaying || playback.isLoading} onNotice={setExportNotice}
          onCopy={() => { void transcriptInteraction.copyRows(selectedForwardItems.map(item => item.itemId)) }}
          onPlay={() => {
            if (playback.isPlaying || playback.isLoading) { playback.stop(); return }
            const ordered = [...selectedForwardItems].sort((a, b) => a.startAtMillis - b.startAtMillis)
            if (ordered[0]) void playback.playAt(ordered, ordered[0].startAtMillis)
          }}
          onForward={() => setForwardOpen(true)}
          onExit={() => { setSelectionMode(false); setForwardAttempt(createRecordingForwardAttempt([])) }}
        />}</div><RecordingEntityPanel key={entities.scope} open={entities.open} {...(currentEntityReveal ? { reveal: currentEntityReveal } : {})} data={entities.data} loading={entities.loading} error={entities.error} paused={entities.paused} starting={entities.starting} startError={entities.startError} onStart={() => { void entities.start() }} compact={entityDrawer} onClose={() => entities.setOpen(false)} onRefresh={entities.refresh} onLocate={locateEntity} /></div>
      })()}
      </>}
    </section>
    {transcriptActive && workbenchEnabled && !tour.sample && speechScope === entities.scope && <RecordingSpeechStatistics
      key={entities.scope} query={{ accountScope: entityAccount, date: selectedDayKey, timezone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }}
      refreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}:${speechRevision}`} onClose={() => setSpeechScope('')} onSource={openSpeechSource} />}
    {historyOpen && transcriptVersions.list && <RecordingTranscriptHistoryDialog key={dayScope} dateStamp={selectedDate.getTime()} window={dayWindow}
      versions={transcriptVersions.list} timeZone={timeZone} onClose={() => setHistoryScope('')}
      renderItem={(item, historyVisuals) => {
        const activeVisuals = historyVisuals && historyVisuals.list.length > 0 ? historyVisuals : originVisuals
        const visual = item.originKey ? activeVisuals.byKey.get(item.originKey) : undefined
        return <ArkmeRecordingTranscriptRow key={item.itemId} item={item} readOnly selected={false}
          originSlot={visual?.slot}
          originBadge={showOriginIndicators && activeVisuals.list.length > 1 && visual ? <TranscriptOriginBadge
            visual={visual}
            readOnly
            {...(item.originFileName ? { fileName: item.originFileName } : {})}
          /> : undefined} />
      }} />}
    {workbenchEnabled && comparison !== undefined && <RecordingTranscriptComparison key={`${String(selectedDate.getTime())}:${String(auth.auth?.userId)}`} dateStamp={selectedDate.getTime()} mediaPath={recordingMediaPath} prepared={comparison} onClose={() => { setComparison(undefined) }} />}
    {workbenchEnabled && forwardOpen && <RecordingTranscriptForward attempt={forwardAttempt} onClose={() => { setForwardOpen(false) }} onComplete={message => { setForwardOpen(false); setSelectionMode(false); setExportNotice(message) }} />}
    {workbenchEnabled && editingSpeaker !== undefined && <ArkmeRecordingSpeakerEditor
      item={editingSpeaker.item}
      items={speakerEditorItems}
      loadReviewItems={loadSpeakerReviewItems}
      onPlay={(item, range) => { void playback.playItem(item, item.startAtMillis + (range?.startOffsetMillis ?? 0), range ? item.startAtMillis + range.endOffsetMillis : undefined) }}
      anchor={editingSpeaker.anchor}
      initialBatchUpdate={editingSpeaker.initialBatchUpdate}
      initialReview={editingSpeaker.initialReview ?? false}
      onUpdated={applySpeakerUpdate}
      onClose={() => { setEditingSpeaker(undefined) }}
    />}
    {workbenchEnabled && timelineDetailEvent !== undefined && <RecordingTimelineDetailDialog event={timelineDetailEvent} onClose={() => { setTimelineDetailEvent(undefined) }} />}
    <TranscriptOriginPopover
      target={originPopover}
      isSolo={originPopover !== undefined && activeOriginKeys !== null && activeOriginKeys.length === 1 && activeOriginKeys[0] === originPopover.visual.origin.originKey}
      onClose={() => { setOriginPopover(undefined) }}
      onSolo={handleSoloOrigin}
      onToggleVisibility={handleToggleOrigin}
      onResetAll={handleResetOrigins}
      {...(workbenchEnabled ? { onOpenFiles: () => { setActiveTab('files') } } : {})}
    />
    {modelDialogKind !== undefined && modelConfig.state === 'ready' && <RecordingModelDialog
      key={modelDialogKind}
      kind={modelDialogKind}
      config={modelConfig.value}
      onClose={() => { setModelDialogKind(undefined) }}
      onConfirm={routeKey => {
        const kind = modelDialogKind
        setModelDialogKind(undefined)
        void generateRecording(kind, routeKey)
      }}
    />}
  </div>
}
