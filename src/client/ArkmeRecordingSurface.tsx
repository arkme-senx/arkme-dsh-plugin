// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与横轴秒跳契约)
import { BookmarkSimple } from '@phosphor-icons/react/dist/icons/BookmarkSimple'
import { RecordingViewUpdating } from '../recording-transcript-page.js'
import { RecordingVersionDetails } from './recordings/RecordingVersionDetails.js'
import { RecordingSourceNotice } from './recordings/RecordingSourceNotice.js'
import { LocalRecorderEntry } from './recordings/LocalRecorderEntry.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { RecordingComparisonMenu } from './recordings/RecordingComparisonMenu.js'
import { RecordingVoiceTriggerEntry } from './recordings/RecordingVoiceTriggers.js'
import { RecordingProcessingVersion } from './recordings/RecordingProcessingVersion.js'
import { recordingDayNeedsRefresh, recordingCaptureNotice, readCompleteRecordingTranscript } from '../recording-transcript-page.js'
import { useRecordingTranscriptPages } from './recordings/useRecordingTranscriptPages.js'
import { useRecordingTranscriptExport } from './recordings/useRecordingTranscriptExport.js'
import { RecordingTranscriptExportButton } from './recordings/RecordingTranscriptExportButton.js'
import { RecordingDayCache, recordingDayCache, type RecordingCachedTab, type RecordingDayView } from './recordings/recording-day-cache.js'
import { RecordingPlaybackToggle } from './recordings/RecordingPlaybackToggle.js'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { captureRecordingScrollAnchor, restoreRecordingContextAnchor, restoreRecordingScrollAnchor, type RecordingScrollAnchor } from './recordings/recording-scroll-anchor.js'
import { RecordingTranscriptSelectionBar } from './recordings/RecordingTranscriptSelectionBar.js'
import { useTranscriptInteractions, type TranscriptInteractionRow } from './TranscriptInteractions.js'
import { AnalysisDropdown as RecordingAnalysisDropdown, AnalysisModelDialog } from './AnalysisModelDialog.js'
import { recordingModelChoices } from '../model-directory.js'
import { RecordingSpeechStatistics, type SpeechSource } from './recordings/RecordingSpeechStatistics.js'
import { ChartBar } from '@phosphor-icons/react/dist/icons/ChartBar'
import { RecordingEntityPanel } from './recordings/RecordingEntityPanel.js'
import { useRecordingEntities } from './recordings/use-recording-entities.js'
import type { RecordingEntityOccurrence } from '../recording-entity-contract.js'
import { createRecordingEntityUnderliner, type VerifiedRecordingOccurrenceSpan } from './recordings/recording-entity-underlines.js'
import { CircleNotch } from '@phosphor-icons/react/dist/icons/CircleNotch'
import { FileAudio } from '@phosphor-icons/react/dist/icons/FileAudio'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArkmeRecordingFiles, type RecordingFilesCount } from './recordings/ArkmeRecordingFiles.js'
import { recordingFileMatchesDay } from './recordings/recording-day-files.js'
import type { RecordingDeliveryPage } from '../recording-delivery.js'
import type { PublicRecordingImportHistoryPage } from '../recording-import-shared.js'
import { ArkmeRecordingPresence } from './recordings/ArkmeRecordingPresence.js'
import { RecordingTotalMetricsLoader } from './recordings/RecordingTotalMetrics.js'
import { cacheRecordingDayTotals } from './recordings/use-recording-month-totals.js'
import { isAuthoritativeBusinessFailedTranscript, reconcileRecordingDayRefresh } from './recordings/recording-day-refresh.js'
import { mergeRecordingDayParts } from './recordings/recording-day-parts.js'
import { resolveRecordingSearchTarget } from './recordings/recording-search-target.js'
import { getArkmeDisplayTimeZone, recordingCalendarDate, recordingCivilKey, recordingDisplayWindow, useArkmeDisplayTimeZone } from './display-time-zone.js'
import { tr, useArkmeLocale, arkmeIntlLocale, calendarWeekdays, getArkmeLocale } from './locale.js'
import { createPortal } from 'react-dom'
import { ArkmeCalendarMonthHeader } from './ArkmeCalendarMonthHeader.js'
import { ArkmeCalendarLunarDate } from './ArkmeCalendarLunarDate.js'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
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
import { callArkme, ArkmeClientError } from './api.js'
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
import { recordingItemPlaybackRef, useRecordingPlayback } from './recordings/useRecordingPlayback.js'
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/icons/ClockCounterClockwise'
import { RecordingTranscriptHistoryDialog } from './recordings/RecordingTranscriptHistoryDialog.js'
import { useRecordingTranscriptVersions } from './recordings/useRecordingTranscriptVersions.js'
import { RecordingDesktopIcon } from './recordings/RecordingDesktopIcon.js'
import { RecordingTranscriptSearch } from './recordings/RecordingTranscriptSearch.js'
import { prepareRecordingTranscriptComparison, type PreparedRecordingComparison } from './recordings/prepare-recording-transcript-comparison.js'
import { findRecordingTranscriptMatches, recordingTranscriptSearchHits, type RecordingTranscriptSearchHit } from './recordings/recording-transcript-search.js'
import { useRecordingDaySearchCandidates, useRecordingTranscriptLocation } from './recordings/useRecordingTranscriptLookup.js'
import { useRecordingTranscriptContext, type RecordingContextDirection } from './recordings/useRecordingTranscriptContext.js'
import { useRecordingTranscriptSeek, type RecordingSeekEdgeDirection } from './recordings/useRecordingTranscriptSeek.js'
import { recordingDayOverviewKey, type RecordingTimelineItem } from './recordings/recording-day-overview.js'
import { useRecordingWatch, type RecordingWatchDiscoveredCandidate } from './recordings/useRecordingWatch.js'
import { recordingFileStatusLabel } from './recordings/recording-day-files.js'
import { recordingDisplayName } from './recordings/recording-display-name.js'
import { useRecordingDayOverview } from './recordings/useRecordingDailyMetrics.js'
import { RecordingTranscriptText } from './recordings/RecordingTranscriptText.js'
import { RecordingTranscriptComparison } from './recordings/RecordingTranscriptComparison.js'
import { RecordingTranscriptForward } from './recordings/RecordingTranscriptForward.js'
import { createRecordingForwardAttempt } from './recordings/recording-forward-client.js'
import { useRecordingTour } from './ArkmeRecordingTour.js'
import { recordingTourSample } from './recordings/recording-tour-sample.js'
import { RECORDING_FORWARD_MAX_SEGMENTS } from '../recording-forward-contract.js'

type RecordingTab = 'transcript' | 'summary' | 'timeline'
type RecordingModelConfigState =
  | { state: 'loading' }
  | { state: 'ready'; value: ArkmeRecordingSummaryModelConfig }
  | { state: 'error'; message: string }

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
  versionBar: { minWidth: 0, minHeight: 48, marginTop: 20, paddingTop: 12, boxSizing: 'border-box', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderTop: `1px solid ${colors.border}` },
  versionSelection: { minWidth: 0, flex: '1 1 300px', display: 'flex', alignItems: 'center', gap: 8 },
  versionLabel: { flex: 'none', whiteSpace: 'nowrap', color: colors.text, fontSize: 14, lineHeight: '20px', fontWeight: 500 },
  regenerateButton: { width: 88, height: 34, marginLeft: 'auto', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: 0, borderRadius: 9, background: colors.primaryAction, color: colors.onPrimaryAction, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: 1, fontWeight: 500 },
  banner: { marginBottom: 14, padding: '9px 11px', borderRadius: 8, background: colors.warningSoft, color: colors.warning, fontSize: 12 },
  eventList: { display: 'flex', flexDirection: 'column', gap: 4 },
  event: { minWidth: 0, borderBottom: `1px solid ${colors.border}` },
  eventButton: { width: '100%', minWidth: 0, padding: '12px 8px 13px', display: 'block', border: 0, borderRadius: 9, background: 'transparent', color: colors.text, cursor: 'pointer', font: 'inherit', textAlign: 'left' },
  eventButtonHover: { background: colors.hover },
  eventHeader: { minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 5 },
  eventTime: { flex: 'none', color: colors.accent, fontVariantNumeric: 'tabular-nums', fontSize: 12, fontWeight: 650 },
  eventTitle: { minWidth: 0, flex: 1, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 15, fontWeight: 600 },
  eventScene: { flex: 'none', maxWidth: '30%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  eventArrow: { flex: 'none', color: colors.tertiary, fontSize: 14 },
  eventText: { maxHeight: 42, margin: 0, overflow: 'hidden', whiteSpace: 'pre-wrap', color: colors.secondary, fontSize: 13, lineHeight: '21px' },
  metaRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8 },
  chip: { padding: '2px 7px', borderRadius: 999, background: colors.subtle, color: colors.secondary, fontSize: 11 },
  eventMore: { color: colors.tertiary, fontSize: 11 },
  timelineDetailBackdrop: { position: 'fixed', zIndex: 1_110, inset: 0, display: 'grid', placeItems: 'center', padding: 'min(48px,5vh) min(48px,5vw)', boxSizing: 'border-box', background: 'rgba(0,0,0,.28)' },
  timelineDetailDialog: { width: 720, maxWidth: '100%', maxHeight: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box', borderRadius: 14, background: colors.layer2, boxShadow: '0 16px 48px rgba(0,0,0,.24)' },
  timelineDetailHeader: { minWidth: 0, padding: '18px 20px 14px', display: 'flex', alignItems: 'flex-start', gap: 12, borderBottom: `1px solid ${colors.border}` },
  timelineDetailHeading: { minWidth: 0, flex: 1 },
  timelineDetailTitle: { margin: 0, color: colors.text, fontSize: 18, lineHeight: '25px', fontWeight: 600 },
  timelineDetailRange: { margin: '4px 0 0', color: colors.accent, fontSize: 12, fontVariantNumeric: 'tabular-nums' },
  timelineDetailClose: { width: 32, height: 32, flex: 'none', padding: 0, display: 'grid', placeItems: 'center', border: 0, borderRadius: 8, background: 'transparent', color: colors.secondary, cursor: 'pointer' },
  timelineDetailBody: { minHeight: 0, padding: '18px 20px 24px', overflowY: 'auto' },
  timelineDetailSection: { marginBottom: 20 },
  timelineDetailSectionLast: { marginBottom: 0 },
  timelineDetailSectionTitle: { margin: '0 0 8px', color: colors.text, fontSize: 14, lineHeight: '20px', fontWeight: 600 },
  timelineDetailCopy: { margin: 0, color: colors.secondary, fontSize: 13, lineHeight: '21px', whiteSpace: 'pre-wrap' },
  timelineDetailParticipantRow: { display: 'flex', flexWrap: 'wrap', gap: 7 },
  timelineDetailParticipant: { padding: '3px 8px', borderRadius: 999, background: colors.subtle, color: colors.secondary, fontSize: 12 },
  timelineDetailQuote: { margin: '0 0 10px', padding: '9px 11px', borderLeft: `3px solid ${colors.accent}`, background: colors.base, color: colors.secondary, fontSize: 13, lineHeight: '21px', whiteSpace: 'pre-wrap' },
  timelineDetailInfoRow: { display: 'grid', gridTemplateColumns: '96px minmax(0,1fr)', gap: 10, marginBottom: 9 },
  timelineDetailInfoLabel: { color: colors.tertiary, fontSize: 12, lineHeight: '20px' },
}

export function ArkmeRecordingEmptyState({ recorded = false }: { recorded?: boolean }) {
  return <div style={styles.emptyDay} aria-label={tr("暂无转写内容")}>
    <img src={recordingEmptyIllustration} width={186} height={133} alt="" style={styles.emptyDayIllustration} />
    <span>{recorded ? '已有录音，暂无转写内容' : tr("暂无转写内容，快去录音吧！")}</span>
  </div>
}

function recordingGenerationFailureMessage(error: string): string {
  switch (error) {
    case 'insufficient_balance': return tr('AI 额度不足，充值后可继续本任务，已完成阶段不会重复扣费。')
    case 'balance_reserved': return tr('AI 额度正被其他任务使用，请稍后继续本任务。')
    case 'model_not_priced': return tr('所选模型暂时没有可用报价，请选择模型生成新版本。')
    case 'llm_request_failed': return tr('模型请求失败，请稍后重试或选择其他模型。')
    case 'llm_request_timeout':
    case 'generation_recovery_timeout': return tr('模型生成超时，请重试或选择其他模型。')
    case 'llm_request_canceled': return tr('模型生成已中断，请重试。')
    case 'llm_output_truncated': return tr('模型输出不完整，请重试或选择其他模型。')
    case 'daily_semantic_input_over_budget': return tr('当天录音内容超出本次处理范围，请联系开发团队。')
    case 'daily_semantic_coverage_incomplete':
    case 'daily_semantic_evidence_interleaved':
    case 'daily_semantic_validation_failed': return tr('生成内容未通过完整性检查，请重试。')
    default: return tr('生成未完成，请重试或选择其他模型。')
  }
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


function startOfLocalDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate())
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

function monthStart(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), 1)
}

export function recordingMonthForYearChange(value: Date, targetYear: number, today: Date): Date {
  const month = targetYear === today.getFullYear() ? Math.min(value.getMonth(), today.getMonth()) : value.getMonth()
  return new Date(targetYear, month, 1)
}

export function recordingCanGoPreviousMonth(value: Date): boolean {
  return value.getFullYear() > 1970 || value.getMonth() > 0
}

function dateKey(value: number | Date): string {
  const date = typeof value === 'number' ? new Date(value) : value
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}


function monthCalendarCells(value: Date): Array<Date | undefined> {
  const first = monthStart(value)
  const mondayOffset = (first.getDay() + 6) % 7
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const total = Math.ceil((mondayOffset + days) / 7) * 7
  return Array.from({ length: total }, (_, index) => {
    const day = index - mondayOffset + 1
    return day < 1 || day > days ? undefined : new Date(first.getFullYear(), first.getMonth(), day)
  })
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  return error instanceof Error ? error.message : String(error)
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

/** Memoized dynamic hover stylesheet keyed strictly on slot count so renders never re-parse CSS. */
const OriginHoverStyle = memo(function OriginHoverStyle({ slotCount }: { slotCount: number }) {
  const css = useMemo(() => {
    if (slotCount <= 1) return ''
    const rules: string[] = []
    for (let i = 0; i < slotCount; i++) {
      const slot = `o${String(i)}`
      rules.push(`
        [data-hovered-origin="${slot}"] .arkme-recording-transcript-row[data-origin-slot]:not([data-origin-slot="${slot}"]),
        [data-hovered-origin="${slot}"] [data-recording-timeline-origin]:not([data-origin-slots~="${slot}"]) {
          opacity: 0.22 !important;
        }
        [data-hovered-origin="${slot}"] [data-recording-timeline-origin][data-origin-slots~="${slot}"] {
          opacity: 0.9 !important;
        }
      `)
    }
    return rules.join('')
  }, [slotCount])
  return css === '' ? null : <style>{css}</style>
})

export function ArkmeRecordingTranscriptRow({ item, selected, isPlaying = false, isPlaybackActive = isPlaying, playbackLoading = false, onTogglePlayback, searchHighlighted = false, repeatedSpeaker = false, speakerEditing = false, speakerUpdated = false, onEditSpeaker, onSelect, text, originSlot, originBadge, selectionControl, onToggleSelection, onContextMenu, readOnly = false, stableLayout = false }: {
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
}) {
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

function lunarDayLabel(value: Date): string {
  if (getArkmeLocale() === 'en') return ''
  try {
    const numeric = Number(new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { day: 'numeric' }).format(value).replace(/\D/g, ''))
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 30) return ''
    if (numeric <= 10) return `初${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][numeric - 1]}`
    if (numeric < 20) return `十${['一', '二', '三', '四', '五', '六', '七', '八', '九'][numeric - 11]}`
    if (numeric === 20) return '二十'
    if (numeric < 30) return `廿${['一', '二', '三', '四', '五', '六', '七', '八', '九'][numeric - 21]}`
    return '三十'
  } catch { return '' }
}

function timeLabel(value: number): string {
  return new Intl.DateTimeFormat(arkmeIntlLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: getArkmeDisplayTimeZone() }).format(new Date(value))
}

function versionLabel(version: ArkmeRecordingVersion): string {
  const generatedAt = new Date(version.generatedAtMillis)
  const time = version.generatedAtMillis > 0 && !Number.isNaN(generatedAt.getTime())
    ? `${recordingCivilKey(recordingCalendarDate(version.generatedAtMillis, getArkmeDisplayTimeZone()))} ${timeLabel(version.generatedAtMillis)}`
    : '时间未知'
  return `${time}${version.modelDisplayName === '' ? '' : ` · ${version.modelDisplayName}`}`
}

function reconcileRecordingVersionId(currentId: string, versions: readonly ArkmeRecordingVersion[]): string {
  return versions.some(version => version.selectable && version.id === currentId)
    ? currentId
    : versions.find(version => version.selectable)?.id ?? ''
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

function StatusBanner({ section, onContinue }: { section: ArkmeRecordingSection<ArkmeRecordingVersion>; onContinue?: (() => void) | undefined }) {
  if (section.state !== 'processing' && section.state !== 'failed') return null
  return <div style={styles.banner}>{section.state === 'failed' ? <>
    {recordingGenerationFailureMessage(section.items[0]?.error ?? '')}
    {section.items[0]?.modelDisplayName && <> {tr('模型：')}{section.items[0].modelDisplayName}</>}
    {section.items[0]?.continuationAvailable && onContinue && <button type="button" onClick={onContinue}>{tr('继续本任务')}</button>}
  </> : section.message}</div>
}


function VersionPicker({ kind, versions, selectedId, generating, regenerateAvailable, onChange, onGenerate, onExport }: {
  kind: ArkmeRecordingProjectionKind
  versions: ArkmeRecordingVersion[]
  selectedId: string
  generating: boolean
  regenerateAvailable: boolean
  onChange(id: string): void
  onGenerate(): void
  onExport(): void
}) {
  const selectable = versions.filter(version => version.selectable)
  const disabled = generating || !regenerateAvailable
  return <footer style={styles.versionBar} role="group" aria-label={kind === 'summary' ? tr('总结操作') : tr('时间轴操作')}>
    {selectable.length > 0 && <>
    <div style={styles.versionSelection}>
    <span style={styles.versionLabel}>{tr("历史版本：")}</span>
    {selectable[0] && selectable[0].id !== selectedId && <span style={{ color: colors.accent, fontSize: 12, whiteSpace: 'nowrap' }}>{tr('有更新版本')}</span>}
    <RecordingAnalysisDropdown
      ariaLabel={`切换${kind === 'summary' ? tr("总结") : tr("时间轴")}版本`}
      value={selectedId}
      options={selectable.map((version, index) => ({ value: version.id, label: versionLabel(version), latest: index === 0 }))}
      width={320}
      variant="version"
      onChange={onChange}
    />
    </div>
    {selectable.find(v => v.id === selectedId) && <RecordingVersionDetails key={selectedId} version={selectable.find(v => v.id === selectedId)!}/> }
    <button data-arkme-feedback="neutral" type="button" aria-label={`重新生成${kind === 'summary' ? tr("总结") : tr("时间轴")}`} disabled={disabled} style={{ ...styles.regenerateButton, flex: 'none', ...(disabled ? { opacity: .5, cursor: 'default' } : {}) }} onClick={onGenerate}>{generating && <ArrowCounterClockwise size={14} aria-hidden />}{tr("重新生成")}</button>
    </>}
    <Tooltip label={tr('导出')} side="top" delayMs={200}>
      <button data-arkme-feedback="neutral" type="button" aria-label={tr('导出')} style={{ ...styles.actionButton, flex: 'none' }} onClick={onExport}><RecordingDesktopIcon name="export" size={20} /></button>
    </Tooltip>
  </footer>
}

function RecordingModelDialog({ kind, config, onClose, onConfirm }: {
  kind: ArkmeRecordingProjectionKind
  config: ArkmeRecordingSummaryModelConfig
  onClose(): void
  onConfirm(routeKey: string): void
}) {
  return <AnalysisModelDialog ariaLabel={`选择${kind === 'summary' ? tr("总结") : tr("时间轴")}生成模型`}
    initialValue={config.effectiveRouteKey} options={config.options.map(option => ({ value: option.routeKey, label: option.displayName }))}
    modelScene={kind === 'timeline' ? 'recording-timeline' : 'recording-summary'} unifiedModels={recordingModelChoices(config,kind)} onClose={onClose} onConfirm={onConfirm} />
}

function RecordingTimelineDetailDialog({ event, onClose }: { event: ArkmeRecordingTimelineEvent; onClose(): void }) {
  const titleId = `arkme-recording-timeline-detail-${event.eventId}`
  const participants = [...new Set([
    ...event.participants,
    ...(event.dialoguePoints ?? []).map(point => point.speakerName),
  ].map(value => value.trim()).filter(value => value !== ''))]
  const summaries = (event.dialoguePoints ?? []).filter(point => point.summary.trim() !== '')
  const quotes = (event.dialoguePoints ?? []).filter(point => point.quote.trim() !== '')
  const info = [
    ...(event.scene === '' ? [] : [{ label: tr("场景类型"), value: event.scene }]),
    ...(event.emotion === '' ? [] : [{ label: tr("心情"), value: event.emotion }]),
    ...(event.positionNote === undefined || event.positionNote === '' ? [] : [{ label: tr("场景说明"), value: event.positionNote }]),
    ...(event.environmentNote === undefined || event.environmentNote === '' ? [] : [{ label: tr("环境说明"), value: event.environmentNote }]),
    ...(event.praise === undefined || event.praise === '' ? [] : [{ label: tr("评价"), value: event.praise }]),
    ...(event.praisePoint === undefined ? [] : [{ label: tr("评价分数"), value: String(event.praisePoint) }]),
    ...(event.tags.length === 0 ? [] : [{ label: tr("事件标签"), value: event.tags.join(' · ') }]),
    ...(event.otherInfo ?? []),
  ]
  return <div style={styles.timelineDetailBackdrop} role="presentation" onKeyDown={eventKey => { if (eventKey.key === 'Escape') onClose() }} onMouseDown={eventMouse => { if (eventMouse.target === eventMouse.currentTarget) onClose() }}>
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} style={styles.timelineDetailDialog}>
      <header style={styles.timelineDetailHeader}>
        <div style={styles.timelineDetailHeading}>
          <h2 id={titleId} style={styles.timelineDetailTitle}>{event.title || tr("时间轴记录")}</h2>
          {(event.timeRange !== '' || event.durationText !== undefined) && <p style={styles.timelineDetailRange}>{event.timeRange || tr("时间未标注")}{event.durationText !== undefined && event.durationText !== '' ? ` · ${event.durationText}` : ''}</p>}
        </div>
        <ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭")} style={styles.timelineDetailClose} onClick={onClose} />
      </header>
      <div style={styles.timelineDetailBody}>
        {event.description !== '' && <section style={styles.timelineDetailSection}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("时段总结")}</h3>
          <p style={styles.timelineDetailCopy}>{event.description}</p>
        </section>}
        {(participants.length > 0 || event.speakerNote !== undefined && event.speakerNote !== '') && <section style={styles.timelineDetailSection}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("参与者")}</h3>
          {participants.length > 0 && <div style={styles.timelineDetailParticipantRow}>{participants.map(person => <span key={person} style={styles.timelineDetailParticipant}>{person}</span>)}</div>}
          {event.speakerNote !== undefined && event.speakerNote !== '' && <p style={{ ...styles.timelineDetailCopy, marginTop: participants.length > 0 ? 10 : 0 }}>{event.speakerNote}</p>}
        </section>}
        {event.todo !== '' && <section style={styles.timelineDetailSection}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("待办")}</h3>
          <p style={styles.timelineDetailCopy}>{event.todo}</p>
        </section>}
        {quotes.length > 0 && <section style={styles.timelineDetailSection}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("代表性原话")}</h3>
          {quotes.map((point, index) => <p key={`quote:${index}`} style={styles.timelineDetailQuote}>{point.speakerName !== '' ? `${point.speakerName}：` : ''}{point.quote}</p>)}
        </section>}
        {summaries.length > 0 && <section style={styles.timelineDetailSection}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("对话摘要")}</h3>
          {summaries.map((point, index) => <p key={`summary:${index}`} style={styles.timelineDetailCopy}>{point.speakerName !== '' ? `${point.speakerName}：` : ''}{point.summary}</p>)}
        </section>}
        {info.length > 0 && <section style={{ ...styles.timelineDetailSection, ...styles.timelineDetailSectionLast }}>
          <h3 style={styles.timelineDetailSectionTitle}>{tr("其他信息")}</h3>
          {info.map((item, index) => <div key={`${item.label}:${index}`} style={styles.timelineDetailInfoRow}><span style={styles.timelineDetailInfoLabel}>{item.label}</span><span style={styles.timelineDetailCopy}>{item.value}</span></div>)}
        </section>}
      </div>
    </section>
  </div>
}

function RecordingTimelineEvents({ events, onOpen }: { events: ArkmeRecordingTimelineEvent[]; onOpen(event: ArkmeRecordingTimelineEvent): void }) {
  return <div style={styles.eventList}>{events.map(event => <article key={event.eventId} style={styles.event}>
    <button data-arkme-feedback="neutral" type="button" style={styles.eventButton} aria-label={`${event.timeRange || tr("时间未标注")} ${event.title}`} onClick={() => { onOpen(event) }}>
      <header data-arkme-recording-timeline-event-header style={styles.eventHeader}><time style={styles.eventTime}>{event.timeRange || tr("时间未标注")}</time><h3 style={styles.eventTitle}>{event.title || tr("时间轴记录")}</h3>{event.scene !== '' && <span data-arkme-recording-timeline-scene style={{ ...styles.chip, ...styles.eventScene }}>{event.scene}</span>}<span aria-hidden style={styles.eventArrow}>›</span></header>
      {event.description !== '' && <p style={styles.eventText}>{event.description}</p>}
      {event.participants.length > 0 && <div data-arkme-recording-timeline-participants style={styles.metaRow}>
        {event.participants.slice(0, 3).map(person => <span key={`person:${person}`} style={styles.chip}>{person}</span>)}
        {event.participants.length > 3 && <span style={styles.eventMore}>+{event.participants.length - 3}</span>}
      </div>}
    </button>
  </article>)}</div>
}

function RecordingTourSample({ tab, onTab }: { tab: RecordingTab; onTab(tab: RecordingTab): void }) {
  const [detailEvent, setDetailEvent] = useState<ArkmeRecordingTimelineEvent>()
  return <section data-arkme-recording-tour-sample aria-label={tr("示例体验 · 我的一天")} style={{ ...styles.analysis, gridTemplateRows: 'minmax(40px,auto) 40px minmax(0,1fr)', minHeight: 280, marginTop:'var(--arkme-recording-tour-sample-offset, 0px)' }}>
    <header style={{ display:'grid', gridTemplateColumns:'minmax(0,1fr)', alignItems:'center', gap:6, padding:'0 12px', color:colors.secondary, fontSize:13 }}><span style={{ minWidth:0, overflowWrap:'anywhere', lineHeight:'18px' }}>{tr("示例体验 · 我的一天")}</span></header>
    <nav style={styles.tabs} aria-label={tr("示例录音内容")}><span style={{ ...styles.tabList, width:'100%', minWidth:0 }} data-arkme-recording-tour-target="tabs">{([['transcript','转写'],['summary','总结'],['timeline','时间轴']] as const).map(([id,label]) => <span key={id} style={{ ...styles.tabSlot, width:'auto', flex:1, minWidth:0 }}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.tab, ...(tab === id ? styles.tabActive : {}) }} aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}><RecordingDesktopIcon name={id} size={14}/>{label}{tab === id && <span style={styles.tabIndicator}/>}</button></span>)}</span></nav>
    <div style={{ ...styles.pane, ...(tab === 'transcript' ? styles.transcriptPane : {}) }}>
      {tab === 'transcript' ? <ul style={styles.transcriptList}>{recordingTourSample.transcript.items.map(item => <ArkmeRecordingTranscriptRow key={item.itemId} item={item} selected={false} readOnly />)}</ul> : tab === 'summary' ? <ArkmeMarkdownBody text={recordingTourSample.summary.items[0]!.content} highlightMentions={false} textStyle={{ fontSize: 14, lineHeight: 1.75 }} /> : <RecordingTimelineEvents events={recordingTourSample.timeline.items[0]!.timelineEvents} onOpen={setDetailEvent}/>}
    </div>
    {detailEvent !== undefined && <RecordingTimelineDetailDialog event={detailEvent} onClose={() => { setDetailEvent(undefined) }} />}
  </section>
}

export interface ArkmeRecordingSurfaceProps {
  active?: boolean
  onOpenRecordingImport(defaultStartAtMillis: number): void
  recordingRefreshRevision: number
  recordingImportFeedback?: RecordingImportFeedback | undefined
}

function resolveSavedRecordingDate(
  saved: ArkmeRecordingSurfaceState | undefined,
  today: Date,
  timeZone?: string,
): { selectedDate: Date; visibleMonth: Date } | undefined {
  if (!saved || typeof saved.selectedDateStamp !== 'number' || !Number.isFinite(saved.selectedDateStamp)) return undefined
  if (typeof saved.selectedDateCivilKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(saved.selectedDateCivilKey)) return undefined
  if ((saved.timeZone ?? '') !== (timeZone ?? '')) return undefined
  if (!isRecordingLocalDateOnOrAfterMinimum(saved.selectedDateStamp)) return undefined
  const todayKey = recordingCivilKey(today)
  const savedAtTodayKey = typeof saved.updatedAtMillis === 'number' && saved.updatedAtMillis > 0
    ? recordingCivilKey(recordingCalendarDate(saved.updatedAtMillis, timeZone))
    : ''
  // If the user left while viewing "today" and a new calendar day started, advance to new today.
  if (savedAtTodayKey !== '' && savedAtTodayKey === saved.selectedDateCivilKey && saved.selectedDateCivilKey !== todayKey) {
    return { selectedDate: today, visibleMonth: monthStart(today) }
  }
  const parsed = startOfLocalDay(new Date(`${saved.selectedDateCivilKey}T12:00:00`))
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() > today.getTime()) return undefined
  const month = typeof saved.visibleMonthStamp === 'number' && Number.isFinite(saved.visibleMonthStamp)
    ? monthStart(new Date(saved.visibleMonthStamp))
    : monthStart(parsed)
  return {
    selectedDate: parsed,
    visibleMonth: Number.isNaN(month.getTime()) || month.getTime() > monthStart(today).getTime() ? monthStart(parsed) : month,
  }
}

function isValidSurfaceState(value: unknown): value is ArkmeRecordingSurfaceState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.selectedDateStamp === 'number'
    && Number.isFinite(candidate.selectedDateStamp)
    && typeof candidate.selectedDateCivilKey === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(candidate.selectedDateCivilKey)
    && typeof candidate.visibleMonthStamp === 'number'
    && Number.isFinite(candidate.visibleMonthStamp)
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
  const [generatingKinds, setGeneratingKinds] = useState<Record<ArkmeRecordingProjectionKind, boolean>>({ summary: false, timeline: false })
  const projectionReads = useRef({ summary: 0, timeline: 0 })
  const [generationErrors, setGenerationErrors] = useState<Partial<Record<ArkmeRecordingProjectionKind, string>>>({})
  const generationAbortRef = useRef<Partial<Record<ArkmeRecordingProjectionKind, AbortController>>>({})
  const modelConfigAbortRef = useRef<AbortController>()
  const [modelConfig, setModelConfig] = useState<RecordingModelConfigState>({ state: 'loading' })
  const [modelConfigKind, setModelConfigKind] = useState<ArkmeRecordingProjectionKind>('summary')
  const [modelDialogKind, setModelDialogKind] = useState<ArkmeRecordingProjectionKind>()
  const [timelineDetailEvent, setTimelineDetailEvent] = useState<ArkmeRecordingTimelineEvent>()
  const [editingSpeaker, setEditingSpeaker] = useState<{ item: ArkmeRecordingWorkbenchItem; anchor: RecordingSpeakerPopoverAnchor; initialBatchUpdate: boolean; initialReview?: boolean }>()
  const [exportNotice, setExportNotice] = useState('')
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
  const applySpeakerUpdate = (next: ArkmeRecordingDay, removal?: RecordingSpeakerUpdateFeedback) => {
    if (next.dateStamp !== (notificationWindow?.dateStamp ?? selectedDateRef.current)) return
    projectionReads.current.summary++; projectionReads.current.timeline++
    const mutation = ++speakerMutationRevision.current, scope = dayScopeRef.current
    const tookOverStaleSync = pendingStaleOverviewSyncRef.current.scope === scope && pendingStaleOverviewSyncRef.current.token !== 0
    if (tookOverStaleSync) {
      pendingStaleOverviewSyncRef.current = { scope, token: 0 }
    }
    const prevOverviewViewRef = dayRef.current?.transcript.viewRef
    const prevOverviewPresentationRef = dayRef.current?.transcript.presentationRef
    setSpeechRevision(value => value + 1)
    setSpeakerFeedback(undefined)
    pendingSpeakerRemovalRef.current = undefined
    const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, removal?.itemId ?? editingSpeaker?.item.itemId)
    // A correction response contains the first page. Restore the loaded prefix
    // atomically before publishing it; never collapse a long recording to page 1.
    void pages.refresh(next.transcript, undefined, next.transcript.retainedSnapshot === true).then(transcript => {
      if (!transcript || dayScopeRef.current !== scope || speakerMutationRevision.current !== mutation) {
        if (tookOverStaleSync && dayScopeRef.current === scope) overview.abortStaleSync()
        return
      }
      speakerScrollAnchor.current = anchor
      if (transcript.viewRef !== '') {
        observedTranscriptViewRef.current = { scope, seekScope: seekScopeRef.current, viewRef: transcript.viewRef, presentationRef: transcript.presentationRef ?? '' }
      }
      setDay({ ...next, transcript })
      if (tookOverStaleSync && transcript.viewRef === prevOverviewViewRef && transcript.presentationRef === prevOverviewPresentationRef) {
        overview.retryAfterSync()
      }
      const activeSeek = seekWindowRef.current?.state
      if (activeSeek && activeSeek.scope === seekScopeRef.current && activeSeek.items.length > 0) {
        void seekWindowRef.current?.seek(activeSeek.targetAtMillis, { bypassCache: true })
      }
      const originSync = originSpeakerSyncRef.current
      if (originSync.needsServerOriginFilter) {
        // Force server-filtered page refresh even when unfiltered page 1's viewRef/presentationRef did not change.
        originSync.retryOriginFilter()
      }
      if (removal && !removal.warning) {
        const item = transcript.items.find(candidate => candidate.itemId === removal.itemId)
        if (item) {
          if (!item.assignedSpeakerOptionKey) {
            setSpeakerFeedback({
              itemId: item.itemId,
              visible: true,
              message: removal.scope === 'speaker' ? tr('已取消 {v0} 处标记', { v0: removal.count })
                : tr('已取消标记，恢复为「{v0}」', { v0: item.speakerLabel }),
            })
          }
        } else if (originSync.needsServerOriginFilter) {
          // Item lives past unfiltered page 1: wait for the refreshed serverFilteredPage commit
          // so we verify removal and display the NEW speakerLabel (never stale pre-refresh text).
          pendingSpeakerRemovalRef.current = {
            itemId: removal.itemId,
            scope: removal.scope,
            count: removal.count,
            dayScope: scope,
            originFilterKey: originSync.originFilterKey,
            ...(originSync.serverFilteredPage ? { previousPage: originSync.serverFilteredPage } : {}),
          }
        }
      }
    }).catch(() => {
      if (tookOverStaleSync && dayScopeRef.current === scope) overview.abortStaleSync()
      /* The paging owner retains the valid prefix and retry UI. */
    })
  }
  const [comparison, setComparison] = useState<PreparedRecordingComparison>()
  const [comparisonLoading, setComparisonLoading] = useState(false)
  const comparisonRequest = useRef<AbortController>()
  const [selectionMode, setSelectionMode] = useState(false)
  const [forwardAttempt, setForwardAttempt] = useState(() => createRecordingForwardAttempt([]))
  const selectedForwardItems = forwardAttempt.items
  const [forwardOpen, setForwardOpen] = useState(false)
  const overviewRefreshVersion = `${recordingRefreshRevision}:${fileRefreshRevision}:${dayRetryRevision}`
  const overview = useRecordingDayOverview(day?.dateStamp === selectedDate.getTime() && !dayError ? day.transcript : undefined, dayScope, active && workbenchEnabled && !tour.sample, overviewRefreshVersion, {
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
      setTranscriptNavigation(undefined)
      pendingTimelineActionRef.current = undefined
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
  const [showOriginIndicators, setShowOriginIndicators] = useState<boolean>(() => readOriginIndicatorsPreference())
  const setOriginIndicatorsVisible = useCallback((visible: boolean) => {
    setShowOriginIndicators(visible)
    writeOriginIndicatorsPreference(visible)
    if (!visible) {
      handleHoverOriginSlot(null)
      setOriginPopover(undefined)
      if (activeOriginKeys !== null) handleResetOrigins()
    }
  }, [activeOriginKeys, handleHoverOriginSlot, handleResetOrigins])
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
    if (!transcriptActive || (retainedCurrent && !fastTarget?.identityHash) || fastTargetDayStamp !== selectedDate.getTime() || !fastTarget || !(fastTarget.segment || fastTarget.identityHash)) return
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
  const locatedRef = useRef(located)
  locatedRef.current = located
  const contextItemsRef = useRef(context.items)
  contextItemsRef.current = context.items
  const locationProbeRef = useRef(location.probeCurrent)
  locationProbeRef.current = location.probeCurrent
  const locationCommitRef = useRef(location.commitRefresh)
  locationCommitRef.current = location.commitRefresh
  const locationClearRef = useRef(location.clear)
  locationClearRef.current = location.clear
  const contextReconcileRef = useRef(context.reconcileSeed)
  contextReconcileRef.current = context.reconcileSeed
  const contextCommitRef = useRef(context.commitReconciled)
  contextCommitRef.current = context.commitReconciled
  const seekReconcileRef = useRef(seekWindow.reconcile)
  seekReconcileRef.current = seekWindow.reconcile
  const seekClearRef = useRef(seekWindow.clear)
  seekClearRef.current = seekWindow.clear

  // Dedicated seek-window reconciliation owner:
  // - Single per-(dayScope, seekScope) lifecycle decoupled from `seekWindow.state.loading`,
  //   so background in-place reconciliation NEVER cancels its own completion/backoff handler.
  // - Consumes target `(viewRef, presentationRef)` strictly after reconcile settles (including
  //   legacy time-slice responses whose `page.viewRef` is empty), preventing infinite retry loops.
  // - Samples the LIVE visible/playing anchor both before request and before atomic publish
  //   inside `seekWindow.reconcile` so slow refreshes never snap back a user who kept scrolling.
  const observedTranscriptViewRef = useRef<{ scope: string; seekScope: string; viewRef: string; presentationRef: string }>()
  const latestSeekTranscriptRef = useRef({
    scope: dayScope,
    seekScope,
    state: day?.transcript.state,
    viewRef: day?.transcript.viewRef ?? '',
    presentationRef: day?.transcript.presentationRef ?? '',
    noReadableText: day?.transcript !== undefined && (
      day.transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(day.transcript)
    ),
  })
  latestSeekTranscriptRef.current = {
    scope: dayScope,
    seekScope,
    state: day?.transcript.state,
    viewRef: day?.transcript.viewRef ?? '',
    presentationRef: day?.transcript.presentationRef ?? '',
    noReadableText: day?.transcript !== undefined && (
      day.transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(day.transcript)
    ),
  }
  const triggerSeekReconcileRef = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let failureRetries = 0
    let failedVersionKey = ''
    const MAX_FAST_RETRIES = 4
    const RECOVERY_RETRY_MS = 60_000
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && seekScopeRef.current === seekScope
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const evaluateNeed = (): {
      kind: 'none' | 'clear' | 'reconcile'
      targetViewRef: string
      targetPresentationRef: string
      provisionalChanged: boolean
    } => {
      const latest = latestSeekTranscriptRef.current
      const activeSeek = seekWindowRef.current?.state
      const activeForScope = activeSeek?.scope === seekScope ? activeSeek : undefined
      if (latest.scope !== dayScope || latest.seekScope !== seekScope || latest.viewRef === '') {
        if (observedTranscriptViewRef.current?.scope !== dayScope) observedTranscriptViewRef.current = undefined
        return { kind: 'none', targetViewRef: '', targetPresentationRef: '', provisionalChanged: false }
      }
      const prev = observedTranscriptViewRef.current
      if (latest.noReadableText) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: activeForScope !== undefined ? 'clear' : 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      if (activeForScope?.loading) {
        // Never abort an in-flight user timeline seek; wait until `loading` flips false.
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      if (!activeForScope || activeForScope.items.length === 0) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      const prevMatchesScope = prev?.scope === dayScope && prev.seekScope === seekScope
      if (!prevMatchesScope || prev.viewRef === '') {
        // First transcript snapshot observed for this scope: if user already opened a seek window
        // from an older snapshot (`activeForScope.viewRef !== latest.viewRef`), reconcile; otherwise adopt.
        const initialMismatch = activeForScope.viewRef !== '' && activeForScope.viewRef !== latest.viewRef
        if (!initialMismatch) {
          observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
          return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
        }
        return {
          kind: latest.state === 'ready' ? 'reconcile' : 'clear',
          targetViewRef: latest.viewRef,
          targetPresentationRef: latest.presentationRef,
          provisionalChanged: false,
        }
      }
      const snapshotChanged = prev.viewRef !== latest.viewRef
      const presentationChanged = !snapshotChanged
        && prev.presentationRef !== ''
        && latest.presentationRef !== ''
        && prev.presentationRef !== latest.presentationRef
      const provisionalChanged = presentationChanged
        && activeForScope.items.some(item => item.speakerProvisional === true)
      if (!snapshotChanged && !provisionalChanged) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      const seekMatchesNext = activeForScope.viewRef !== '' && activeForScope.viewRef === latest.viewRef
      if (snapshotChanged && seekMatchesNext && !provisionalChanged) {
        // Background SWR advanced day viewRef to match an already-fresh seek window.
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      return {
        kind: latest.state === 'ready' ? 'reconcile' : 'clear',
        targetViewRef: latest.viewRef,
        targetPresentationRef: latest.presentationRef,
        provisionalChanged,
      }
    }
    const scheduleRetry = () => {
      if (!canRunNow() || retryTimer !== undefined) return
      failureRetries += 1
      const delayMs = failureRetries <= MAX_FAST_RETRIES
        ? Math.min(16_000, 2_000 * (2 ** (failureRetries - 1)))
        : RECOVERY_RETRY_MS
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run()
      }, delayMs)
    }
    const getLiveSeekAnchor = () => {
      const currentSeek = seekWindowRef.current?.state
      if (!currentSeek || currentSeek.scope !== seekScope || currentSeek.items.length === 0) return undefined
      const visibleAnchor = captureRecordingScrollAnchor(transcriptRootRef.current)
      const visibleItem = visibleAnchor
        ? currentSeek.items.find(item => item.itemId === visibleAnchor.item)
        : undefined
      const activePlaybackRef = playbackRef.current?.activeItemRef ?? ''
      const playingItem = activePlaybackRef
        ? currentSeek.items.find(item => recordingItemPlaybackRef(item) === activePlaybackRef)
        : undefined
      const targetAtMillis = visibleItem?.startAtMillis ?? playingItem?.startAtMillis ?? currentSeek.targetAtMillis
      return {
        targetAtMillis,
        ...(visibleItem ? { visibleItemId: visibleItem.itemId, visibleTime: visibleItem.startAtMillis }
          : visibleAnchor && Number.isFinite(visibleAnchor.time) ? { visibleTime: visibleAnchor.time } : {}),
        ...(playingItem ? { playingItemId: playingItem.itemId, playingTime: playingItem.startAtMillis } : {}),
      }
    }
    const run = async () => {
      if (inFlight || !canRunNow()) return
      const plan = evaluateNeed()
      if (plan.kind === 'none') {
        failureRetries = 0
        if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
        return
      }
      if (plan.kind === 'clear') {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: plan.targetViewRef, presentationRef: plan.targetPresentationRef }
        failureRetries = 0
        seekClearRef.current()
        return
      }
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      inFlight = true
      let settled = false
      try {
        const outcome = await seekReconcileRef.current(getLiveSeekAnchor, {
          expectedViewRef: plan.targetViewRef,
          ...(plan.provisionalChanged ? { bypassCache: true } : {}),
          signal: controller.signal,
        })
        if (controller.signal.aborted || currentDayScope.current !== dayScope || seekScopeRef.current !== seekScope) return
        if (outcome.status === 'ready' || outcome.status === 'empty' || outcome.status === 'unsupported') {
          observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: plan.targetViewRef, presentationRef: plan.targetPresentationRef }
          failureRetries = 0
          failedVersionKey = ''
          settled = true
          return
        }
        if (outcome.status === 'error') {
          failedVersionKey = `${plan.targetViewRef}:${plan.targetPresentationRef}`
          scheduleRetry()
        }
      } finally {
        inFlight = false
        if (settled && !controller.signal.aborted && retryTimer === undefined && canRunNow() && evaluateNeed().kind !== 'none') {
          void run()
        }
      }
    }
    triggerSeekReconcileRef.current = () => {
      if (inFlight || !canRunNow()) return
      const latest = latestSeekTranscriptRef.current
      const latestKey = `${latest.viewRef}:${latest.presentationRef}`
      if (retryTimer !== undefined && latestKey === failedVersionKey) return
      void run()
    }
    const onResume = () => {
      if (canRunNow() && !inFlight && evaluateNeed().kind !== 'none') {
        if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
        failureRetries = 0
        void run()
      }
    }
    const onVisibility = () => {
      if (canRunNow()) onResume()
      else if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    void run()
    return () => {
      triggerSeekReconcileRef.current = undefined
      controller.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [dayScope, seekScope])
  useEffect(() => {
    triggerSeekReconcileRef.current?.()
  }, [dayScope, seekScope, day?.transcript.state, day?.transcript.identityCoverage, day?.transcript.viewRef, day?.transcript.presentationRef, seekWindow.state?.loading])

  // Dedicated located-sentence + context reconciliation owner:
  // - Preserves explicit `{ status: 'unknown' }` when cold-start `locate()` begins before any day
  //   snapshot is loaded, so whichever order day & locate arrive in, an authoritative verification
  //   runs against the first available day snapshot before establishing a known baseline.
  // - Rebuilds the full loaded before/after context span around the refreshed seed (resuming across
  //   slices on dense backfills and converging both sides symmetrically) before atomic publish.
  // - Consumes a transcript version strictly after probe + context rebuild succeed (or confirm missing),
  //   with bounded visibility/online-gated backoff on transient failures.
  type LocatedVersionBaseline =
    | { scope: string; seed?: typeof located | undefined; status: 'unknown' }
    | { scope: string; seed?: typeof located | undefined; status: 'known'; viewRef: string; presentationRef: string }
  const locateStartedVersionRef = useRef<LocatedVersionBaseline>({ scope: '', status: 'unknown' })
  const locatedBaselineRef = useRef<LocatedVersionBaseline>({ scope: '', status: 'unknown' })
  const latestLocatedTranscriptRef = useRef({
    scope: dayScope,
    viewRef: day?.transcript.viewRef ?? '',
    presentationRef: day?.transcript.presentationRef ?? '',
    noReadableText: day?.transcript !== undefined && (
      day.transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(day.transcript)
    ),
  })
  latestLocatedTranscriptRef.current = {
    scope: dayScope,
    viewRef: day?.transcript.viewRef ?? '',
    presentationRef: day?.transcript.presentationRef ?? '',
    noReadableText: day?.transcript !== undefined && (
      day.transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(day.transcript)
    ),
  }
  const prevLocatingRef = useRef(false)
  if (locating && !prevLocatingRef.current) {
    const startViewRef = day?.transcript.viewRef ?? ''
    locateStartedVersionRef.current = startViewRef !== ''
      ? { scope: dayScope, status: 'known', viewRef: startViewRef, presentationRef: day?.transcript.presentationRef ?? '' }
      : { scope: dayScope, status: 'unknown' }
  }
  prevLocatingRef.current = locating
  if (located !== undefined && (locatedBaselineRef.current.scope !== dayScope || locatedBaselineRef.current.seed !== located)) {
    const started = locateStartedVersionRef.current
    if (started.scope === dayScope && started.status === 'known') {
      locatedBaselineRef.current = {
        scope: dayScope,
        seed: located,
        status: 'known',
        viewRef: started.viewRef,
        presentationRef: started.presentationRef,
      }
    } else {
      // Cold-start locate began before any day snapshot existed: keep status='unknown' so
      // once the first day snapshot is available, one authoritative verification runs.
      locatedBaselineRef.current = { scope: dayScope, seed: located, status: 'unknown' }
    }
  } else if (located === undefined && !locating && locatedBaselineRef.current.seed !== undefined) {
    locatedBaselineRef.current = { scope: dayScope, status: 'unknown' }
  }
  const triggerLocatedReconcileRef = useRef<(() => void) | undefined>(undefined)
  const locatedFocusId = located?.focusItemId ?? ''
  useEffect(() => {
    if (locatedFocusId === '') {
      triggerLocatedReconcileRef.current = undefined
      return
    }
    const controller = new AbortController()
    let inFlight = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let failureRetries = 0
    let failedVersionKey = ''
    const MAX_FAST_RETRIES = 4
    const RECOVERY_RETRY_MS = 60_000
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && locatedRef.current !== undefined
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const needsReconcile = () => {
      const activeLocated = locatedRef.current
      const latest = latestLocatedTranscriptRef.current
      if (!activeLocated || latest.scope !== dayScope) return false
      if (latest.noReadableText) return true
      if (latest.viewRef === '') return false
      const base = locatedBaselineRef.current
      if (base.scope !== dayScope) return false
      if (base.status === 'unknown') return true
      if (base.viewRef !== latest.viewRef) return true
      const presentationChanged = base.presentationRef !== ''
        && latest.presentationRef !== ''
        && base.presentationRef !== latest.presentationRef
      if (!presentationChanged) return false
      const currentItems = contextItemsRef.current ?? activeLocated.items
      return currentItems.some(item => item.speakerProvisional === true)
    }
    const scheduleTimer = (delayMs: number) => {
      if (!canRunNow() || retryTimer !== undefined) return
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run()
      }, delayMs)
    }
    const scheduleRetry = () => {
      if (!canRunNow() || retryTimer !== undefined) return
      failureRetries += 1
      const delayMs = failureRetries <= MAX_FAST_RETRIES
        ? Math.min(16_000, 2_000 * (2 ** (failureRetries - 1)))
        : RECOVERY_RETRY_MS
      scheduleTimer(delayMs)
    }
    const run = async () => {
      if (inFlight || !canRunNow() || !needsReconcile()) return
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      const target = { ...latestLocatedTranscriptRef.current }
      const activeLocated = locatedRef.current
      if (!activeLocated) return
      if (target.noReadableText) {
        locatedBaselineRef.current = { scope: dayScope, status: 'known', viewRef: target.viewRef, presentationRef: target.presentationRef }
        locationClearRef.current()
        return
      }
      inFlight = true
      let succeeded = false
      let continueSlice = false
      try {
        const probe = await locationProbeRef.current(controller.signal)
        if (controller.signal.aborted || currentDayScope.current !== dayScope || probe.status === 'aborted') return
        if (probe.status === 'error') {
          failedVersionKey = `${target.viewRef}:${target.presentationRef}`
          scheduleRetry()
          return
        }
        if (probe.status === 'missing') {
          locatedBaselineRef.current = { scope: dayScope, status: 'known', viewRef: target.viewRef, presentationRef: target.presentationRef }
          locationCommitRef.current(probe.token, { kind: 'missing' })
          failureRetries = 0
          failedVersionKey = ''
          succeeded = true
          return
        }
        const visibleAnchor = captureRecordingScrollAnchor(transcriptRootRef.current, activeLocated.focusItemId)
        const activePlaybackRef = playbackRef.current?.activeItemRef ?? ''
        const playingItem = activePlaybackRef
          ? (contextItemsRef.current ?? activeLocated.items).find(item => recordingItemPlaybackRef(item) === activePlaybackRef)
          : undefined
        const preserveTimestamps = [
          ...(visibleAnchor && Number.isFinite(visibleAnchor.time) ? [visibleAnchor.time] : []),
          ...(playingItem ? [playingItem.startAtMillis] : []),
        ]
        const versionKey = `${target.viewRef}:${target.presentationRef}`
        const rebuilt = await contextReconcileRef.current(probe.value, controller.signal, preserveTimestamps, versionKey)
        if (controller.signal.aborted || currentDayScope.current !== dayScope || rebuilt.status === 'aborted') return
        if (rebuilt.status === 'continue') {
          // Huge dense backfill made forward progress within its per-round request budget;
          // yield briefly and resume the same saved draft on the next slice.
          failureRetries = 0
          failedVersionKey = ''
          continueSlice = true
          return
        }
        if (rebuilt.status === 'error') {
          failedVersionKey = versionKey
          scheduleRetry()
          return
        }
        const committed = locationCommitRef.current(probe.token, { kind: 'ready', value: probe.value }, () => {
          const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, activeLocated.focusItemId)
          if (anchor) contextAnchor.current = { focusItemId: probe.value.focusItemId, anchor }
        })
        if (committed) {
          locatedBaselineRef.current = {
            scope: dayScope,
            seed: probe.value,
            status: 'known',
            viewRef: target.viewRef,
            presentationRef: target.presentationRef,
          }
          contextCommitRef.current(rebuilt.draft)
        }
        failureRetries = 0
        failedVersionKey = ''
        succeeded = true
      } finally {
        inFlight = false
        if (continueSlice && !controller.signal.aborted && retryTimer === undefined && canRunNow()) {
          scheduleTimer(50)
        } else if (succeeded && !controller.signal.aborted && retryTimer === undefined && needsReconcile() && canRunNow()) {
          void run()
        }
      }
    }
    triggerLocatedReconcileRef.current = () => {
      if (inFlight || !needsReconcile() || !canRunNow()) return
      const latest = latestLocatedTranscriptRef.current
      const latestKey = `${latest.viewRef}:${latest.presentationRef}`
      if (retryTimer !== undefined && latestKey === failedVersionKey) return
      void run()
    }
    const onResume = () => {
      if (canRunNow() && needsReconcile() && !inFlight) {
        if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
        failureRetries = 0
        void run()
      }
    }
    const onVisibility = () => {
      if (canRunNow()) onResume()
      else if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    if (needsReconcile()) void run()
    return () => {
      triggerLocatedReconcileRef.current = undefined
      controller.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [dayScope, locatedFocusId])
  useEffect(() => {
    if (locatedFocusId !== '') triggerLocatedReconcileRef.current?.()
  }, [dayScope, locatedFocusId, day?.transcript.state, day?.transcript.identityCoverage, day?.transcript.viewRef, day?.transcript.presentationRef])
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
  const watchTaskToSessionRef = useRef<{ scope: string; map: Map<string, string> }>({ scope: '', map: new Map() })
  if (watchTaskToSessionRef.current.scope !== dayScope) {
    watchTaskToSessionRef.current = { scope: dayScope, map: new Map() }
  }
  const removedWatchSessionKeys = useMemo<ReadonlySet<string> | undefined>(() => {
    if (!watchActive || !watch.ready) return undefined
    const activeSessionKeys = new Set<string>()
    for (const item of watch.items) {
      if (item.taskKey && item.sessionKey) {
        watchTaskToSessionRef.current.map.set(item.taskKey, item.sessionKey)
      }
      if (item.sessionKey) activeSessionKeys.add(item.sessionKey)
    }
    if (watch.removedTaskKeys.size === 0) return undefined
    let removed: Set<string> | undefined
    for (const taskKey of watch.removedTaskKeys) {
      const sessionKey = watchTaskToSessionRef.current.map.get(taskKey)
      if (sessionKey && !activeSessionKeys.has(sessionKey)) {
        if (!removed) removed = new Set()
        removed.add(sessionKey)
      }
    }
    return removed
  }, [watchActive, watch.ready, watch.items, watch.removedTaskKeys, dayScope])
  const playbackDetachedPolicy = useMemo(() => {
    if (located !== undefined) {
      return {
        hasMoreBefore: context.before !== 'done',
        hasMoreAfter: context.after !== 'done',
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    if (seeked !== undefined) {
      return {
        hasMoreBefore: seeked.before !== 'done',
        hasMoreAfter: seeked.after !== 'done',
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    if (removedWatchSessionKeys !== undefined) {
      return {
        hasMoreBefore: false,
        hasMoreAfter: false,
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    return false
  }, [located, context.before, context.after, seeked?.before, seeked?.after, removedWatchSessionKeys])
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
  )
  const selectedTimelineMillis = playback.positionAtMillis
  playbackRef.current = playback
  // Distinguish an overview verified for the EXACT current version key (including both viewRef and
  // presentationRef / speaker identity hash) from a stale lastComplete visual fallback retained across errors.
  const currentOverviewReady = overview.value !== undefined && overview.isCurrent
  const knownWatchSessionKeys = useMemo<ReadonlySet<string> | undefined>(() => {
    const transcript = day?.transcript
    if (transcript && (
      transcript.state === 'empty'
      || (transcript.state === 'processing' && rawTranscriptItems.length === 0)
      || isAuthoritativeBusinessFailedTranscript(transcript)
    )) {
      return new Set<string>()
    }
    if (currentOverviewReady && overview.value !== undefined) {
      const keys = new Set<string>()
      for (const item of overview.value.items) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      for (const item of rawTranscriptItems) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      return keys
    }
    if (transcript?.state === 'ready' && transcript.nextCursor === '') {
      const keys = new Set<string>()
      for (const item of rawTranscriptItems) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      return keys
    }
    return undefined
  }, [day?.transcript, rawTranscriptItems, currentOverviewReady, overview.value])
  const loadedSessionBounds = useMemo(() => {
    const bounds = new Map<string, { minStart: number; maxEnd: number; firstItemId: string; sessionStartAtMillis?: number }>()
    const recordItem = (item: { itemId: string; sessionKey?: string; startAtMillis: number; endAtMillis: number; sessionStartAtMillis?: number }) => {
      if (!item.sessionKey) return
      const existing = bounds.get(item.sessionKey)
      if (!existing) {
        bounds.set(item.sessionKey, {
          minStart: item.startAtMillis,
          maxEnd: item.endAtMillis,
          firstItemId: item.itemId,
          ...(item.sessionStartAtMillis !== undefined ? { sessionStartAtMillis: item.sessionStartAtMillis } : {}),
        })
      } else {
        if (item.startAtMillis < existing.minStart) {
          existing.minStart = item.startAtMillis
          existing.firstItemId = item.itemId
        }
        if (item.endAtMillis > existing.maxEnd) existing.maxEnd = item.endAtMillis
        if (existing.sessionStartAtMillis === undefined && item.sessionStartAtMillis !== undefined) {
          existing.sessionStartAtMillis = item.sessionStartAtMillis
        }
      }
    }
    if (currentOverviewReady) {
      for (const item of overview.value?.items ?? []) recordItem(item)
    }
    for (const item of rawTranscriptItems) recordItem(item)
    return bounds
  }, [currentOverviewReady, overview.value?.items, rawTranscriptItems])
  loadedSessionBoundsRef.current = loadedSessionBounds
  knownWatchSessionKeysRef.current = knownWatchSessionKeys
  const hasKnownWatchSessionKeys = knownWatchSessionKeys !== undefined
  useEffect(() => {
    if (watchActive && watch.ready && hasKnownWatchSessionKeys) {
      watch.reconcileBaseline()
    }
  }, [watchActive, watch.ready, watch.items.length, dayScope, hasKnownWatchSessionKeys, watch.reconcileBaseline])
  // Bounded, visibility/online-gated recovery for multi-page day overview failures (both initial
  // uncached 503 and V1->V2 refresh 503 where V1 overview remains displayed visually) so full-day
  // timeline, playable map, knownSessionKeys, and pending baseline reconciliation always converge.
  const overviewRetryRef = useRef(overview.retry)
  overviewRetryRef.current = overview.retry
  const overviewRecoveryRef = useRef<{ scope: string; targetKey: string; attempts: number }>({ scope: '', targetKey: '', attempts: 0 })
  useEffect(() => {
    const targetKey = overview.targetKey
    if (overviewRecoveryRef.current.scope !== dayScope || overviewRecoveryRef.current.targetKey !== targetKey || currentOverviewReady) {
      overviewRecoveryRef.current = { scope: dayScope, targetKey, attempts: 0 }
    }
    const needsOverviewRecovery = watchActive
      && dayLoaded
      && Boolean(day?.transcript.nextCursor)
      && !currentOverviewReady
      && !overview.loading
      && !overview.staleUpdating
      && overview.error !== ''
    if (!needsOverviewRecovery) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const canRetryNow = () => (
      (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (!canRetryNow()) return
      const nextAttempt = overviewRecoveryRef.current.attempts + 1
      const delayMs = Math.min(60_000, 5_000 * (2 ** Math.min(nextAttempt - 1, 4)))
      timer = setTimeout(() => {
        timer = undefined
        if (!canRetryNow()) return
        overviewRecoveryRef.current = { scope: dayScope, targetKey, attempts: nextAttempt }
        overviewRetryRef.current()
      }, delayMs)
    }
    const onResume = () => {
      if (canRetryNow()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        overviewRecoveryRef.current = { scope: dayScope, targetKey, attempts: overviewRecoveryRef.current.attempts + 1 }
        overviewRetryRef.current()
      } else if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onResume)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    schedule()
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onResume)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [watchActive, dayLoaded, day?.transcript.nextCursor, overview.targetKey, dayScope, currentOverviewReady, overview.loading, overview.staleUpdating, overview.error])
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
  const scheduleSurfacePersist = useCallback((overrideScrollTop?: number) => {
    if (!entityAccount || tour.sample || notificationWindow) return
    // Never overwrite persisted L2 surface state with default "today" before L2 hydration settles.
    if (surfaceHydratedForAccountRef.current !== entityAccount && !userChangedDateRef.current) return
    const key = recordingCivilKey(selectedDate)
    const currentView: ArkmeRecordingSurfaceDayViewState = {
      tab: activeTab,
      summaryVersionId,
      timelineVersionId,
      ...(overrideScrollTop !== undefined ? { scrollTop: Math.max(0, Math.round(overrideScrollTop)) }
        : dayCache.get(dayScope, cacheAccount)?.positions[activeTab]?.top !== undefined
          ? { scrollTop: Math.max(0, Math.round(dayCache.get(dayScope, cacheAccount)!.positions[activeTab]!.top)) }
          : {}),
    }
    const nextViews: Record<string, ArkmeRecordingSurfaceDayViewState> = { ...restoredDayViewsRef.current, [key]: currentView }
    const keys = Object.keys(nextViews)
    if (keys.length > 8) {
      for (const stale of keys.slice(0, keys.length - 8)) delete nextViews[stale]
    }
    restoredDayViewsRef.current = nextViews
    const nextState: ArkmeRecordingSurfaceState = {
      selectedDateStamp: selectedDate.getTime(),
      selectedDateCivilKey: key,
      visibleMonthStamp: visibleMonth.getTime(),
      ...(timeZone ? { timeZone } : {}),
      dayViews: nextViews,
      updatedAtMillis: Date.now(),
    }
    const liveAuthAccount = () => {
      const current = arkmeAuthStore.getSnapshot().auth
      return current?.status === 'authenticated' ? `${current.environment}:${current.userId}` : ''
    }
    dayCache.setSurfaceState(entityAccount, nextState)
    if (surfaceSaveTimerRef.current !== undefined) clearTimeout(surfaceSaveTimerRef.current)
    const targetAccount = entityAccount
    pendingSurfaceSaveRef.current = { account: targetAccount, state: nextState }
    surfaceSaveTimerRef.current = setTimeout(() => {
      surfaceSaveTimerRef.current = undefined
      if (pendingSurfaceSaveRef.current?.state === nextState) pendingSurfaceSaveRef.current = undefined
      if (lastSurfaceAccountRef.current !== targetAccount || liveAuthAccount() !== targetAccount) return
      void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', {
        state: nextState,
        expectedAccountKey: targetAccount,
      }).catch(() => undefined)
    }, 400)
  }, [entityAccount, tour.sample, notificationWindow, selectedDate, visibleMonth, timeZone, activeTab, summaryVersionId, timelineVersionId, dayCache, dayScope, cacheAccount])
  useEffect(() => {
    scheduleSurfacePersist()
    return () => {
      if (surfaceSaveTimerRef.current !== undefined) {
        clearTimeout(surfaceSaveTimerRef.current)
        surfaceSaveTimerRef.current = undefined
      }
    }
  }, [scheduleSurfacePersist])
  useEffect(() => () => {
    const pending = pendingSurfaceSaveRef.current
    pendingSurfaceSaveRef.current = undefined
    const liveAuth = arkmeAuthStore.getSnapshot().auth
    const liveAccount = liveAuth?.status === 'authenticated' ? `${liveAuth.environment}:${liveAuth.userId}` : ''
    if (pending && lastSurfaceAccountRef.current === pending.account && liveAccount === pending.account) {
      void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', {
        state: pending.state,
        expectedAccountKey: pending.account,
      }).catch(() => undefined)
    }
  }, [])
  useEffect(() => {
    const hydrationKey = entityAccount ? `${entityAccount}:${timeZone ?? 'system'}` : ''
    if (!entityAccount || hydratedSurfaceAccountRef.current === hydrationKey) return
    const l1 = dayCache.getSurfaceState(entityAccount)
    if (l1) {
      hydratedSurfaceAccountRef.current = hydrationKey
      surfaceHydratedForAccountRef.current = entityAccount
      if (l1.dayViews) restoredDayViewsRef.current = { ...l1.dayViews, ...restoredDayViewsRef.current }
      if (!userChangedDateRef.current && !recordingTargetRef.current) {
        const resolved = resolveSavedRecordingDate(l1, todayRef.current, timeZone)
        if (resolved) {
          setSelectedDate(current => current.getTime() === resolved.selectedDate.getTime() ? current : resolved.selectedDate)
          setVisibleMonth(current => current.getTime() === resolved.visibleMonth.getTime() ? current : resolved.visibleMonth)
          const restoredView = l1.dayViews?.[recordingCivilKey(resolved.selectedDate)]
          if (restoredView) {
            const restoredScope = `${entityAccount}:${resolved.selectedDate.getTime()}:${JSON.stringify(recordingDisplayWindow(resolved.selectedDate, timeZone) ?? null)}`
            setViewSelection(current => current.scope === restoredScope ? current : {
              scope: restoredScope,
              tab: restoredView.tab,
              summaryVersionId: restoredView.summaryVersionId ?? '',
              timelineVersionId: restoredView.timelineVersionId ?? '',
            })
          }
        }
      }
      return
    }
    const controller = new AbortController()
    const targetAccount = entityAccount
    void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', { expectedAccountKey: targetAccount }, controller.signal)
      .then(saved => {
        if (controller.signal.aborted || lastSurfaceAccountRef.current !== targetAccount) return
        hydratedSurfaceAccountRef.current = hydrationKey
        surfaceHydratedForAccountRef.current = targetAccount
        if (!isValidSurfaceState(saved)) return
        dayCache.setSurfaceState(targetAccount, saved)
        if (saved.dayViews) {
          restoredDayViewsRef.current = { ...saved.dayViews, ...restoredDayViewsRef.current }
        }
        if (userChangedDateRef.current || recordingTargetRef.current) return
        const resolved = resolveSavedRecordingDate(saved, todayRef.current, timeZone)
        if (!resolved) return
        setSelectedDate(current => current.getTime() === resolved.selectedDate.getTime() ? current : resolved.selectedDate)
        setVisibleMonth(current => current.getTime() === resolved.visibleMonth.getTime() ? current : resolved.visibleMonth)
        const restoredView = saved.dayViews?.[recordingCivilKey(resolved.selectedDate)]
        if (restoredView) {
          const restoredScope = `${targetAccount}:${resolved.selectedDate.getTime()}:${JSON.stringify(recordingDisplayWindow(resolved.selectedDate, timeZone) ?? null)}`
          setViewSelection(current => current.scope === restoredScope ? current : {
            scope: restoredScope,
            tab: restoredView.tab,
            summaryVersionId: restoredView.summaryVersionId ?? '',
            timelineVersionId: restoredView.timelineVersionId ?? '',
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && lastSurfaceAccountRef.current === targetAccount) {
          hydratedSurfaceAccountRef.current = hydrationKey
          surfaceHydratedForAccountRef.current = targetAccount
        }
      })
    return () => { controller.abort() }
  }, [entityAccount, dayCache, timeZone])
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
        if (dialogKind !== undefined && selectedDateRef.current === requestedDateStamp) setGenerationErrors(current => ({ ...current, [dialogKind]: message }))
      })
      .finally(() => {
        if (modelConfigAbortRef.current === controller) modelConfigAbortRef.current = undefined
      })
  }

  useEffect(() => {
    const target = ui.recordingTarget
    if (target === undefined || !isRecordingLocalDateOnOrAfterMinimum(target.dateStamp)) return
    const targetDate = target.window ? startOfLocalDay(new Date(`${target.window.date}T12:00:00`))
      : timeZone && (target.segment || target.identityHash) ? recordingCalendarDate(target.startAtMillis, timeZone) : startOfLocalDay(new Date(target.dateStamp))
    const targetScope = `${entityAccount}:${targetDate.getTime()}:${JSON.stringify(target.window ?? recordingDisplayWindow(targetDate, timeZone) ?? null)}`
    const restored = dayCache.get(targetScope, cacheAccount)?.view
    currentDayScope.current = targetScope
    setSelectedDate(current => current.getTime() === targetDate.getTime() ? current : targetDate)
    setVisibleMonth(current => current.getTime() === monthStart(targetDate).getTime() ? current : monthStart(targetDate))
    // Apply the explicit destination to its own scope, leaving the source's
    // cached tab intact and preventing the destination cache from overriding it.
    setViewSelection(current => ({ summaryVersionId: '', timelineVersionId: '',
      ...(current.scope === targetScope ? current : restored), scope: targetScope,
      tab: target.summary ? 'summary' : target.timeline ? 'timeline' : 'transcript' }))
    setSelectionMode(false)
    setEditingSpeaker(undefined)
    seekWindow.clear()
  }, [ui.recordingTarget, timeZone, seekWindow.clear])

  const calendarMutationRef = useRef(`${recordingRefreshRevision}:${fileRefreshRevision}`)
  const calendarWatchRef = useRef(watchMetaRevision)
  useEffect(() => {
    const controller = new AbortController()
    const from = monthStart(visibleMonth)
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1)
    const mutationVersion = `${recordingRefreshRevision}:${fileRefreshRevision}`
    const mutationRefresh = calendarMutationRef.current !== mutationVersion
    const watchRefresh = !mutationRefresh && calendarWatchRef.current !== watchMetaRevision
    calendarMutationRef.current = mutationVersion
    calendarWatchRef.current = watchMetaRevision
    const l1 = mutationRefresh ? undefined : dayCache.getCalendar(calendarScope, cacheAccount)
    let hasValue = l1 !== undefined
    let networkSettled = false
    if (l1) {
      setCalendar({ scope: calendarScope, value: l1 })
      setCalendarLoading(false)
    } else if (!watchRefresh) {
      setCalendar(undefined)
      setCalendarLoading(true)
    }
    if (!watchRefresh) setCalendarError('')
    const fromStamp = recordingDisplayWindow(from, timeZone)?.dateStamp ?? from.getTime()
    const toStamp = recordingDisplayWindow(to, timeZone)?.dateStamp ?? to.getTime()
    if (!l1 && !mutationRefresh && !watchRefresh && entityAccount !== '') {
      void callArkme<ArkmeRecordingCalendarMonth | null>('recordings.cache.calendar', { fromStamp, toStamp, ...(timeZone ? { timeZone } : {}) }, controller.signal)
        .then(cached => {
          if (controller.signal.aborted || networkSettled || !cached || !Array.isArray(cached.days)) return
          hasValue = true
          dayCache.setCalendar(calendarScope, cacheAccount, cached)
          setCalendar({ scope: calendarScope, value: cached })
          setCalendarLoading(false)
        })
        .catch(() => undefined)
    }
    void callArkme<ArkmeRecordingCalendarMonth>('recordings.calendar', { fromStamp, toStamp, ...(timeZone ? { timeZone } : {}) }, controller.signal)
      .then(value => {
        networkSettled = true
        if (!controller.signal.aborted) {
          dayCache.setCalendar(calendarScope, cacheAccount, value)
          setCalendar({ scope: calendarScope, value })
        }
      })
      .catch(error => {
        networkSettled = true
        if (!controller.signal.aborted && !watchRefresh) {
          if (!hasValue || mutationRefresh) setCalendar(undefined)
          setCalendarError(errorMessage(error))
        }
      })
      .finally(() => { if (!controller.signal.aborted) setCalendarLoading(false) })
    return () => { controller.abort() }
  }, [visibleMonth, recordingRefreshRevision, fileRefreshRevision, watchMetaRevision, calendarScope, timeZone, dayCache, cacheAccount, entityAccount])

  // Dispatch local SQLite day cache hydration + primary transcript BEFORE slower secondary
  // upstream reads (coverage/metrics/model-config) so Chromium's 6-socket loopback pool never stalls L2 reads.
  useEffect(() => {
    const controller = new AbortController()
    const readRevision = ++dayReadRevision.current
    const initialRead = dayRef.current === undefined
    const claimedStaleToken = pendingStaleOverviewSyncRef.current.scope === dayScope ? pendingStaleOverviewSyncRef.current.token : 0
    const isStaleOwner = () => claimedStaleToken !== 0
      && pendingStaleOverviewSyncRef.current.scope === dayScope
      && pendingStaleOverviewSyncRef.current.token === claimedStaleToken
    const releaseStale = () => {
      if (isStaleOwner()) pendingStaleOverviewSyncRef.current = { scope: dayScope, token: 0 }
    }
    let networkSettled = false
    setDayLoading(initialRead)
    if (initialRead) {
      setDay(undefined); setDayLoading(true)
      setSummaryVersionId(''); setTimelineVersionId('')
    }
    setDayError(''); setDayRefreshError('')
    const mutationRevision = speakerMutationRevision.current
    if (initialRead && entityAccount !== '') {
      void callArkme<ArkmeRecordingCachedDaySnapshot | null>('recordings.cache.read', {
        dateStamp: selectedDate.getTime(),
        ...(dayWindow ? { window: dayWindow } : {}),
      }, controller.signal)
        .then(cached => {
          if (controller.signal.aborted || networkSettled || currentDayScope.current !== dayScope || readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) return
          if (!cached || typeof cached !== 'object' || !cached.day?.transcript || cached.day.dateStamp !== selectedDate.getTime()) return
          const hydrated = cached.day
          dayCache.setDay(dayScope, cacheAccount, hydrated)
          if (cached.overview && cached.overview.viewRef === hydrated.transcript.viewRef && Array.isArray(cached.overview.items)) {
            const ovKey = recordingDayOverviewKey(hydrated.transcript, dayScope, overviewRefreshVersion)
            dayCache.setOverview(dayScope, cacheAccount, ovKey, cached.overview.viewRef, cached.overview, { verified: false })
          }
          setDay(current => current ?? hydrated)
          setDayLoading(false)
          if (hydrated.summary?.items.length) {
            setSummaryVersionId(current => current || reconcileRecordingVersionId(current, hydrated.summary.items))
          }
          if (hydrated.timeline?.items.length) {
            setTimelineVersionId(current => current || reconcileRecordingVersionId(current, hydrated.timeline.items))
          }
        })
        .catch(() => undefined)
    }
    void callArkme<ArkmeRecordingDayPartial>('recordings.day', { dateStamp: selectedDate.getTime(), part: 'transcript', ...(dayWindow ? { window: dayWindow } : {}) }, controller.signal)
      .then(async result => {
        networkSettled = true
        if (controller.signal.aborted || currentDayScope.current !== dayScope || readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) {
          releaseStale()
          return
        }
        const merged = mergeRecordingDayParts(dayRef.current, { ...(readPartsRef.current?.scope === dayScope ? readPartsRef.current.value : {}), ...result })
        if (!merged || !result.transcript) throw new Error('录音正文读取不完整')
        const acceptedMetrics = (readPartsRef.current?.scope === dayScope ? readPartsRef.current.value.metrics : undefined)
          ?? result.metrics ?? dayRef.current?.metrics ?? result.transcript.dailyMetrics
        if (!tour.sample && !notificationWindow && acceptedMetrics) cacheRecordingDayTotals(entityAccount, result.dateStamp, acceptedMetrics, timeZone)
        const { day: value, error } = reconcileRecordingDayRefresh(dayRef.current, merged)
        const isStaleOverviewSync = isStaleOwner() || transcriptSyncRevision !== appliedTranscriptSyncRevision.current
        const hydratedHasProvisional = dayRef.current?.transcript.retainedSnapshot === true
          && dayRef.current.transcript.items.some(item => item.speakerProvisional === true)
        const refreshPlayback = (value.transcript.retainedSnapshot === true && appliedFileBodyRefresh.current !== fileRefreshRevision)
          || isStaleOverviewSync
          || hydratedHasProvisional
        const transcript = await pages.refresh(value.transcript, controller.signal, refreshPlayback, () => (
          !controller.signal.aborted && currentDayScope.current === dayScope && readRevision === dayReadRevision.current && mutationRevision === speakerMutationRevision.current
        ))
        if (controller.signal.aborted || currentDayScope.current !== dayScope || readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) {
          releaseStale()
          return
        }
        appliedFileBodyRefresh.current = fileRefreshRevision
        // Restoring an already-read prefix may outlast a projection/metric read.
        // Publish only the body here, preserving parts that arrived meanwhile.
        const prevOverviewViewRef = dayRef.current?.transcript.viewRef
        const prevOverviewPresentationRef = dayRef.current?.transcript.presentationRef
        const nextTranscript = transcript ?? value.transcript
        appliedTranscriptSyncRevision.current = transcriptSyncRevision
        const wasStaleOwner = isStaleOwner()
        releaseStale()
        setDay(current => mergeRecordingDayParts(current ?? value, {
          ...(current ? {} : readPartsRef.current?.scope === dayScope ? readPartsRef.current.value : {}),
          dateStamp: value.dateStamp, totalDurationMillis: value.totalDurationMillis, transcript: nextTranscript,
        }))
        if (wasStaleOwner && nextTranscript.viewRef === prevOverviewViewRef && nextTranscript.presentationRef === prevOverviewPresentationRef) {
          overview.retryAfterSync()
        }
        // Legacy hosts/test fixtures may return a complete day for this read.
        if (result.summary || result.timeline) publishDayPart({ dateStamp: result.dateStamp, ...(result.summary ? { summary: value.summary } : {}), ...(result.timeline ? { timeline: value.timeline } : {}) })
        setDayRefreshError(error)
        if (result.summary || initialRead && notificationWindow && ui.recordingTarget?.summary?.versionId) setSummaryVersionId(current => initialRead && notificationWindow && ui.recordingTarget?.summary?.versionId ? ui.recordingTarget.summary.versionId : notificationWindow && current === ui.recordingTarget?.summary?.versionId ? current : reconcileRecordingVersionId(current, value.summary.items))
        if (result.timeline || initialRead && notificationWindow && ui.recordingTarget?.timeline?.versionId) setTimelineVersionId(current => initialRead && notificationWindow && ui.recordingTarget?.timeline?.versionId ? ui.recordingTarget.timeline.versionId : notificationWindow && current === ui.recordingTarget?.timeline?.versionId ? current : reconcileRecordingVersionId(current, value.timeline.items))
      })
      .catch(error => {
        networkSettled = true
        const ownedStale = isStaleOwner()
        releaseStale()
        if (controller.signal.aborted || currentDayScope.current !== dayScope || readRevision !== dayReadRevision.current) return
        if (ownedStale) {
          overview.abortStaleSync()
        }
        if (error instanceof RecordingViewUpdating) return
        if (dayRef.current) setDayRefreshError(errorMessage(error))
        else setDayError(errorMessage(error))
      })
      .finally(() => { if (!controller.signal.aborted) setDayLoading(false) })
    return () => { controller.abort(); releaseStale() }
  }, [dayScope, recordingRefreshRevision, fileRefreshRevision, dayRetryRevision, transcriptSyncRevision, pages.refresh])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let applied = false
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const scheduleRetry = () => {
      if (applied || !canRunNow() || timer !== undefined) return
      attempts += 1
      const delayMs = attempts <= 4 ? Math.min(16_000, 2_000 * (2 ** (attempts - 1))) : 60_000
      timer = setTimeout(() => { timer = undefined; void run() }, delayMs)
    }
    const run = async () => {
      if (applied || controller.signal.aborted || currentDayScope.current !== dayScope) return
      try {
        const value = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
          dateStamp: selectedDate.getTime(), part: 'coverage', ...(dayWindow ? { window: dayWindow } : {}),
        }, controller.signal)
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        applied = true
        if (value.coverage) publishDayPart({ dateStamp: value.dateStamp, coverage: value.coverage })
      } catch {
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        if (!dayRef.current?.coverage) publishDayPart({ dateStamp: selectedDate.getTime(), coverage: { state: 'error', intervals: [] } })
        scheduleRetry()
      }
    }
    const onResume = () => {
      if (!applied && canRunNow()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        attempts = 0
        void run()
      }
    }
    const onVisibility = () => {
      if (canRunNow()) onResume()
      else if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    void run()
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [dayScope, recordingRefreshRevision, fileRefreshRevision, watchMetaRevision, dayRetryRevision])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let applied = false
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const scheduleRetry = () => {
      if (applied || !canRunNow() || timer !== undefined) return
      attempts += 1
      const delayMs = attempts <= 4 ? Math.min(16_000, 2_000 * (2 ** (attempts - 1))) : 60_000
      timer = setTimeout(() => { timer = undefined; void run() }, delayMs)
    }
    const run = async () => {
      if (applied || controller.signal.aborted || currentDayScope.current !== dayScope) return
      try {
        const value = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
          dateStamp: selectedDate.getTime(), part: 'metrics', ...(dayWindow ? { window: dayWindow } : {}),
        }, controller.signal)
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        applied = true
        if (value.metrics) publishDayPart({ dateStamp: value.dateStamp, metrics: value.metrics })
      } catch {
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        /* The first page remains an independent authoritative fallback while retrying. */
        scheduleRetry()
      }
    }
    const onResume = () => {
      if (!applied && canRunNow()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        attempts = 0
        void run()
      }
    }
    const onVisibility = () => {
      if (canRunNow()) onResume()
      else if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    void run()
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [dayScope, recordingRefreshRevision, fileRefreshRevision, watchMetaRevision, dayRetryRevision])

  const projectionKind = activeTab === 'summary' || activeTab === 'timeline' ? activeTab : undefined
  const projectionGenerating = projectionKind ? generatingKinds[projectionKind] : false
  useEffect(() => {
    if (!projectionKind || projectionGenerating) return
    const controller = new AbortController(), kind = projectionKind
    const request = ++projectionReads.current[kind]
    const update = (incoming: ArkmeRecordingSection<ArkmeRecordingVersion>) => {
      const previous = dayRef.current?.[kind]
      const value = incoming.state === 'error' && previous && previous.state !== 'error' ? previous : incoming
      if (incoming !== value) setDayRefreshError(incoming.message || '更新失败')
      publishDayPart({ dateStamp: selectedDate.getTime(), [kind]: value })
      const select = kind === 'summary' ? setSummaryVersionId : setTimelineVersionId
      select(current => notificationWindow && current === ui.recordingTarget?.[kind]?.versionId ? current : reconcileRecordingVersionId(current, value.items))
    }
    void callArkme<ArkmeRecordingDayPartial>('recordings.day', {
      dateStamp: selectedDate.getTime(), part: kind, ...(dayWindow ? { window: dayWindow } : {}),
    }, controller.signal).then(value => {
      if (controller.signal.aborted || currentDayScope.current !== dayScope || projectionReads.current[kind] !== request) return
      if (!value[kind]) throw new Error('录音结果读取不完整')
      update(value[kind])
    }).catch(error => {
      if (controller.signal.aborted || currentDayScope.current !== dayScope || projectionReads.current[kind] !== request) return
      const previous = dayRef.current?.[kind]
      update(previous?.items.length ? { ...previous, message: errorMessage(error) } : { state: 'error', message: errorMessage(error), items: [] })
    })
    return () => controller.abort()
  }, [dayScope, projectionKind, recordingRefreshRevision, fileRefreshRevision, dayRetryRevision])

  useEffect(() => {
    loadModelConfig()
    return () => { modelConfigAbortRef.current?.abort() }
  }, [])

  // Synchronize shared watch observations into coverage/metrics/calendar, bounded cold-start recovery,
  // and durable in-place transcript refreshes (never consuming events before successful publish).
  const watchSyncRef = useRef({
    scope: '',
    revision: 0,
    appliedBodyRevision: 0,
    appliedSseWakeRevision: 0,
    consumedErrorToken: '',
    errorRetries: 0,
    lastErrorRetryAt: 0,
    lastErrorBodyRevision: 0,
  })
  const originFilterLoadingRef = useRef(originFilterLoading)
  originFilterLoadingRef.current = originFilterLoading

  useEffect(() => {
    if (!watchActive) return
    if (watchSyncRef.current.scope !== dayScope) {
      watchSyncRef.current = {
        scope: dayScope,
        revision: 0,
        appliedBodyRevision: 0,
        appliedSseWakeRevision: 0,
        consumedErrorToken: '',
        errorRetries: 0,
        lastErrorRetryAt: 0,
        lastErrorBodyRevision: 0,
      }
    }
    if (watch.revision > watchSyncRef.current.revision) {
      watchSyncRef.current.revision = watch.revision
      setWatchMetaRevision(v => v + 1)
    }
    if (dayLoaded) {
      // Clear consumed error recovery only once a real day payload succeeded.
      watchSyncRef.current.consumedErrorToken = ''
      watchSyncRef.current.errorRetries = 0
      watchSyncRef.current.lastErrorRetryAt = 0
      watchSyncRef.current.lastErrorBodyRevision = watch.bodyRevision
      return
    }
    const visibleNow = typeof document === 'undefined' || document.visibilityState !== 'hidden'
    const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false
    if (dayError !== '' && visibleNow && onlineNow && (watch.ready || watch.revision > 0 || watch.sseWakeRevision > 0)) {
      const recoveryToken = `${String(watch.ready)}:${String(watch.revision)}:${String(watch.sseWakeRevision)}`
      const newBodySinceLastRetry = watch.bodyRevision > watchSyncRef.current.lastErrorBodyRevision
      const bodyRetryUnthrottled = newBodySinceLastRetry && Date.now() - watchSyncRef.current.lastErrorRetryAt >= 15_000
      if (watchSyncRef.current.consumedErrorToken !== recoveryToken && (watchSyncRef.current.errorRetries < 3 || bodyRetryUnthrottled)) {
        watchSyncRef.current.consumedErrorToken = recoveryToken
        watchSyncRef.current.errorRetries += 1
        watchSyncRef.current.lastErrorRetryAt = Date.now()
        watchSyncRef.current.lastErrorBodyRevision = watch.bodyRevision
        setDayRetryRevision(v => v + 1)
      }
    }
  }, [watchActive, dayScope, dayLoaded, watch.ready, watch.revision, watch.bodyRevision, watch.sseWakeRevision, dayError])

  // Low-frequency cold-start self-healing timer: after rapid watch/SSE retries exhaust their
  // burst cap (<3) while the user remains online with no cached day, retry once every 60s
  // (strictly paused while hidden/offline) until initial day load succeeds.
  useEffect(() => {
    if (!active || dayLoaded || dayLoading || dayError === '') return
    const COLD_START_RECOVERY_MS = 60_000
    let timer: ReturnType<typeof setTimeout> | undefined
    const isVisibleAndOnline = () => (
      (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (!isVisibleAndOnline()) return
      timer = setTimeout(() => {
        timer = undefined
        if (!isVisibleAndOnline()) return
        watchSyncRef.current.consumedErrorToken = ''
        watchSyncRef.current.lastErrorRetryAt = Date.now()
        setDayRetryRevision(v => v + 1)
      }, COLD_START_RECOVERY_MS)
    }
    const onVisibility = () => {
      if (isVisibleAndOnline()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        watchSyncRef.current.consumedErrorToken = ''
        watchSyncRef.current.lastErrorRetryAt = Date.now()
        setDayRetryRevision(v => v + 1)
      } else if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    schedule()
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, dayLoaded, dayLoading, dayError, dayScope, dayRetryRevision])

  useEffect(() => {
    if (!active || dayError === '' || typeof window === 'undefined') return
    const handleOnline = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      watchSyncRef.current.consumedErrorToken = ''
      watchSyncRef.current.errorRetries = 0
      setDayRetryRevision(v => v + 1)
    }
    window.addEventListener('online', handleOnline)
    return () => { window.removeEventListener('online', handleOnline) }
  }, [active, dayError])

  const syncedPendingBaselineScopeRef = useRef('')
  const dayTranscriptHasPending = (day?.transcript.processingCount ?? 0) > 0
    || (day?.transcript.captureCoverage?.receiving ?? 0) > 0
  dayTranscriptHasPendingRef.current = dayTranscriptHasPending
  const watchSyncTargetsRef = useRef({
    bodyRevision: 0,
    sseWakeRevision: 0,
    pendingBaselineSync: false,
  })
  watchSyncTargetsRef.current = {
    bodyRevision: watch.bodyRevision,
    sseWakeRevision: watch.sseWakeRevision,
    pendingBaselineSync: watch.ready && dayTranscriptHasPending,
  }
  const triggerWatchSyncRef = useRef<(() => void) | undefined>(undefined)

  // Single per-day transcript sync lifecycle: never aborts an in-flight transcript refresh on
  // back-to-back SSE wakes; instead lets the current read publish and coalesces all newer
  // pending revisions into one follow-up read. Only aborts on day/account change or unmount.
  useEffect(() => {
    if (!watchActive || !dayLoaded) {
      triggerWatchSyncRef.current = undefined
      return
    }
    if (watchSyncRef.current.scope !== dayScope) {
      watchSyncRef.current = {
        scope: dayScope,
        revision: watch.revision,
        appliedBodyRevision: 0,
        appliedSseWakeRevision: 0,
        consumedErrorToken: '',
        errorRetries: 0,
        lastErrorRetryAt: 0,
        lastErrorBodyRevision: 0,
      }
    }
    const controller = new AbortController()
    let inFlight = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let confirmRetries = 0
    let failureRetries = 0
    const MAX_FAILURE_RETRIES = 4
    const RECOVERY_RETRY_MS = 60_000
    const needsSync = () => {
      const target = watchSyncTargetsRef.current
      return target.bodyRevision > watchSyncRef.current.appliedBodyRevision
        || target.sseWakeRevision > watchSyncRef.current.appliedSseWakeRevision
        || (target.pendingBaselineSync && syncedPendingBaselineScopeRef.current !== dayScope)
    }
    const canSyncNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const scheduleRetry = (delayMs: number) => {
      if (!canSyncNow()) return
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      retryTimer = setTimeout(() => { retryTimer = undefined; void syncTranscript() }, delayMs)
    }
    const scheduleFailureRetry = (fastDelayMs?: number) => {
      if (failureRetries < MAX_FAILURE_RETRIES) {
        failureRetries += 1
        scheduleRetry(fastDelayMs ?? Math.min(12_000, 1_500 * (2 ** (failureRetries - 1))))
      } else {
        // Fast retries exhausted while pending revision is still unconsumed: keep a single
        // low-frequency recovery timer (paused when hidden/offline) so transient >30s outages
        // self-heal even without new SSE wakes; cleared immediately once sync succeeds.
        scheduleRetry(RECOVERY_RETRY_MS)
      }
    }

    const syncTranscript = async () => {
      if (inFlight || !canSyncNow() || !needsSync()) return
      const staleSyncOwnsTranscript = pendingStaleOverviewSyncRef.current.scope === dayScope && pendingStaleOverviewSyncRef.current.token !== 0
      if (staleSyncOwnsTranscript) {
        scheduleFailureRetry(1_500)
        return
      }
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      inFlight = true
      const capturedBodyRevision = watchSyncTargetsRef.current.bodyRevision
      const capturedSseWakeRevision = watchSyncTargetsRef.current.sseWakeRevision
      const capturedPendingBaseline = watchSyncTargetsRef.current.pendingBaselineSync && syncedPendingBaselineScopeRef.current !== dayScope
      const mutationRevision = speakerMutationRevision.current
      const readRevision = ++dayReadRevision.current
      const syncBody = capturedBodyRevision > watchSyncRef.current.appliedBodyRevision
      try {
        const result = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
          dateStamp: selectedDate.getTime(), part: 'transcript', ...(dayWindow ? { window: dayWindow } : {}),
        }, controller.signal)
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        if (readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) {
          scheduleFailureRetry(1_500)
          return
        }
        const latest = dayRef.current
        const merged = mergeRecordingDayParts(latest, result)
        if (!merged || !result.transcript) {
          scheduleFailureRetry()
          return
        }
        const reconciled = reconcileRecordingDayRefresh(latest, merged)
        let published = true
        const transcript = await pages.refresh(reconciled.day.transcript, controller.signal, false, () => {
          const allowed = !controller.signal.aborted
            && currentDayScope.current === dayScope
            && readRevision === dayReadRevision.current
            && mutationRevision === speakerMutationRevision.current
          if (!allowed) {
            published = false
            return false
          }
          return true
        })
        if (!published || controller.signal.aborted || currentDayScope.current !== dayScope) return
        if (readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) {
          scheduleFailureRetry(1_500)
          return
        }
        const nextTranscript = transcript ?? reconciled.day.transcript
        setDay(current => current
          ? { ...current, transcript: nextTranscript, totalDurationMillis: reconciled.day.totalDurationMillis }
          : { ...reconciled.day, transcript: nextTranscript })
        setDayRefreshError(reconciled.error)
        // Consume ONLY the revisions captured at read start so wakes arriving mid-read coalesce cleanly.
        watchSyncRef.current.appliedBodyRevision = Math.max(watchSyncRef.current.appliedBodyRevision, capturedBodyRevision)
        watchSyncRef.current.appliedSseWakeRevision = Math.max(watchSyncRef.current.appliedSseWakeRevision, capturedSseWakeRevision)
        if (capturedPendingBaseline) syncedPendingBaselineScopeRef.current = dayScope
        failureRetries = 0
        const originSync = originSpeakerSyncRef.current
        if (originSync.needsServerOriginFilter && !originFilterLoadingRef.current) {
          originSync.retryOriginFilter()
        }
        // Eventual-consistency confirmation: if watch reported a newly completed/readable
        // recording that isn't visible yet in a complete (no nextCursor) transcript page, retry up to 2 times.
        if (syncBody && nextTranscript.nextCursor === '' && confirmRetries < 2) {
          const loadedSessionKeys = new Set(nextTranscript.items.map(item => item.sessionKey).filter(Boolean))
          const missingCompleted = watchItemsRef.current.some(item =>
            !item.pending && (item.readable || item.status === 'completed')
            && watchChangedKeysRef.current.has(item.taskKey)
            && !loadedSessionKeys.has(item.sessionKey),
          )
          if (missingCompleted) {
            confirmRetries += 1
            watchSyncRef.current.appliedBodyRevision = Math.min(watchSyncRef.current.appliedBodyRevision, capturedBodyRevision - 1)
            scheduleRetry(confirmRetries * 1_500)
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return
        if (!(error instanceof RecordingViewUpdating)) {
          setDayRefreshError(errorMessage(error))
        }
        scheduleFailureRetry()
      } finally {
        inFlight = false
        if (!controller.signal.aborted && currentDayScope.current === dayScope && retryTimer === undefined && needsSync() && canSyncNow()) {
          void syncTranscript()
        }
      }
    }

    triggerWatchSyncRef.current = () => {
      confirmRetries = 0
      if (!inFlight && needsSync() && canSyncNow()) void syncTranscript()
    }
    const onResume = () => {
      if (canSyncNow() && needsSync() && !inFlight && retryTimer === undefined) {
        failureRetries = 0
        scheduleRetry(300)
      }
    }
    const onVisibility = () => {
      if (canSyncNow()) onResume()
      else if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    if (needsSync()) void syncTranscript()
    return () => {
      triggerWatchSyncRef.current = undefined
      controller.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [watchActive, dayLoaded, dayScope, selectedDate, dayWindow, pages.refresh])
  useEffect(() => {
    if (watchActive && dayLoaded) triggerWatchSyncRef.current?.()
  }, [watchActive, watch.ready, dayLoaded, dayTranscriptHasPending, dayScope, watch.bodyRevision, watch.sseWakeRevision])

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
  useEffect(() => {
    if (!active || !dayLoaded || (!awaitingCoverageSync && !awaitingAsrInputMetrics && !dayNeedsRefresh && !coverageProcessing)) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const canPollNow = () => (
      (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const schedule = (delayMs: number) => {
      if (controller.signal.aborted || !canPollNow()) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { timer = undefined; void poll() }, delayMs)
    }
    const poll = async () => {
      if (controller.signal.aborted || !canPollNow()) return
      attempts += 1
      const mutationRevision = speakerMutationRevision.current
      let readRevision: number | undefined
      try {
        let latest = dayRef.current
        if (!latest) return
        const prevViewRef = latest.transcript.viewRef
        const prevPresentationRef = latest.transcript.presentationRef
        const staleSyncOwnsTranscript = pendingStaleOverviewSyncRef.current.scope === dayScope && pendingStaleOverviewSyncRef.current.token !== 0
        const requested = new Set<import('../types.js').ArkmeRecordingDayPart>()
        if (!staleSyncOwnsTranscript && (
          pages.updating
          || filteredPages.updating
          || hasProvisionalSpeakers
          || (!watchOwnsTranscriptDiscovery && (
            awaitingCoverageSync
            || awaitingAsrInputMetrics
            || latest.transcript.processingCount > 0
            || (latest.transcript.captureCoverage?.receiving ?? 0) > 0
          ))
        )) requested.add('transcript')
        if (latest.summary.state === 'processing') requested.add('summary')
        if (latest.timeline.state === 'processing') requested.add('timeline')
        if (coverageProcessing || awaitingCoverageSync) requested.add('coverage')
        if (awaitingAsrInputMetrics) requested.add('metrics')
        if (!requested.size) {
          if (staleSyncOwnsTranscript) schedule(1500)
          return
        }
        // Only advance dayReadRevision when this poll actually reads transcript, so
        // summary/timeline/coverage/metrics polling never cancels an in-flight targeted transcript sync.
        if (requested.has('transcript')) {
          readRevision = ++dayReadRevision.current
        }
        let failure = ''
        await Promise.all([...requested].map(async part => {
          try {
            const result = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
              dateStamp: selectedDate.getTime(), part, ...(dayWindow ? { window: dayWindow } : {}),
            }, controller.signal)
            if (controller.signal.aborted || currentDayScope.current !== dayScope || (part === 'transcript' && readRevision !== dayReadRevision.current) || mutationRevision !== speakerMutationRevision.current) return
            const merged = mergeRecordingDayParts(latest, result)
            if (!merged) return
            const reconciled = reconcileRecordingDayRefresh(latest, merged)
            failure ||= reconciled.error
            if (part === 'transcript' && result.transcript) {
              const transcript = await pages.refresh(reconciled.day.transcript, controller.signal, false, () => (
                !controller.signal.aborted && currentDayScope.current === dayScope && readRevision === dayReadRevision.current && mutationRevision === speakerMutationRevision.current
              ))
              if (controller.signal.aborted || currentDayScope.current !== dayScope || readRevision !== dayReadRevision.current || mutationRevision !== speakerMutationRevision.current) return
              latest = { ...(latest ?? reconciled.day), totalDurationMillis: reconciled.day.totalDurationMillis, transcript: transcript ?? reconciled.day.transcript }
              setDay(current => current ? { ...current, transcript: latest!.transcript, totalDurationMillis: latest!.totalDurationMillis } : latest)
              // Only force-retry the filtered page when the base transcript refs stayed identical
              // and no filtered read is already in flight (avoid cancelling slow multi-page restores).
              const filteredHasProvisional = originSpeakerSyncRef.current.serverFilteredPage?.items.some(item => item.speakerProvisional === true) === true
              if (!originFilterLoading && (filteredPages.updating || filteredHasProvisional) && latest.transcript.viewRef === prevViewRef && latest.transcript.presentationRef === prevPresentationRef) {
                retryOriginFilter()
              }
            } else {
              latest = reconciled.day
              publishDayPart({ dateStamp: result.dateStamp,
                ...(result.coverage ? { coverage: result.coverage } : {}), ...(result.metrics ? { metrics: result.metrics } : {}),
                ...(result.summary ? { summary: reconciled.day.summary } : {}), ...(result.timeline ? { timeline: reconciled.day.timeline } : {}),
              })
            }
            setSummaryVersionId(current => notificationWindow && current === ui.recordingTarget?.summary?.versionId ? current : reconcileRecordingVersionId(current, latest!.summary.items))
            setTimelineVersionId(current => notificationWindow && current === ui.recordingTarget?.timeline?.versionId ? current : reconcileRecordingVersionId(current, latest!.timeline.items))
          } catch (error) {
            if (!controller.signal.aborted && !(error instanceof RecordingViewUpdating)) failure ||= errorMessage(error)
          }
        }))
        if (controller.signal.aborted || currentDayScope.current !== dayScope) return
        setDayRefreshError(failure)
        if ((readRevision !== undefined && readRevision !== dayReadRevision.current) || mutationRevision !== speakerMutationRevision.current) {
          schedule(1500); return
        }
        const latestMetrics = (readPartsRef.current?.scope === dayScope ? readPartsRef.current.value.metrics : undefined)
          ?? latest?.metrics ?? latest?.transcript.dailyMetrics
        const stillNeedsPoll = Boolean(latest && (
          pages.updating
          || filteredPages.updating
          || failure
          || awaitingCoverageSync
          || (latestMetrics?.asrInputPendingCount ?? 0) > 0
          || latest.transcript.items.some(item => item.speakerProvisional === true)
          || overviewProvisionalRef.current
          || latest.summary.state === 'processing'
          || latest.timeline.state === 'processing'
          || (!watchOwnsTranscriptDiscovery && recordingDayNeedsRefresh(latest))
          || latest.coverage?.intervals.some(range => range.status === 'processing')
        ))
        if (stillNeedsPoll) {
          schedule(attempts < 90 ? failure ? 5000 : 3000 : 15000)
        }
      } catch (error) {
        if (!controller.signal.aborted && currentDayScope.current === dayScope && (readRevision === undefined || readRevision === dayReadRevision.current)) setDayRefreshError(errorMessage(error))
        if (!controller.signal.aborted) schedule(attempts < 90 ? 5_000 : 15_000)
      }
    }
    const onResume = () => {
      if (!controller.signal.aborted && canPollNow() && timer === undefined) schedule(500)
    }
    const onPause = () => {
      if (!canPollNow() && timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    const onVisibility = () => { if (canPollNow()) onResume(); else onPause() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onResume)
      window.addEventListener('offline', onPause)
    }
    schedule(1_500)
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onResume)
        window.removeEventListener('offline', onPause)
      }
    }
  }, [active, dayLoaded, watchOwnsTranscriptDiscovery, awaitingCoverageSync, awaitingAsrInputMetrics, coverageProcessing, hasProvisionalSpeakers, dayNeedsRefresh, selectedDate, auth.auth?.userId, auth.auth?.environment, pages.refresh, pages.updating, filteredPages.updating, recordingRefreshRevision, fileRefreshRevision, dayWindow, dayRetryRevision])

  const appliedSummaryTarget = useRef<typeof ui.recordingTarget>()
  const [missingSummaryTarget, setMissingSummaryTarget] = useState<typeof ui.recordingTarget>()
  useEffect(() => {
    const target = ui.recordingTarget
    if (target?.window || !target?.summary || dayLoading || projectionLoading('summary') || !day || day.dateStamp !== selectedDate.getTime()
      || dateKey(new Date(target.dateStamp)) !== dateKey(selectedDate) || appliedSummaryTarget.current === target) return
    const version = target.summary.versionId ? day.summary.items.find(item => item.id === target.summary!.versionId && item.selectable) : undefined
    if (version) setSummaryVersionId(version.id)
    if (!version && day.summary.state === 'processing') return
    appliedSummaryTarget.current = target
    setMissingSummaryTarget(target.summary.versionId && !version ? target : undefined)
  }, [ui.recordingTarget, day, dayLoading, selectedDate, parts?.summary])
  const summarySourceUnavailable = missingSummaryTarget !== undefined && missingSummaryTarget === ui.recordingTarget
    && dateKey(new Date(missingSummaryTarget.dateStamp)) === dateKey(selectedDate)

  const appliedTimelineTarget = useRef<typeof ui.recordingTarget>()
  const [missingTimelineTarget, setMissingTimelineTarget] = useState<typeof ui.recordingTarget>()
  useEffect(() => {
    const target = ui.recordingTarget
    if (target?.window || !target?.timeline || dayLoading || projectionLoading('timeline') || !day || day.dateStamp !== selectedDate.getTime()
      || dateKey(new Date(target.dateStamp)) !== dateKey(selectedDate) || appliedTimelineTarget.current === target) return
    const version = target.timeline.versionId ? day.timeline.items.find(item => item.id === target.timeline!.versionId && item.selectable) : undefined
    if (version) setTimelineVersionId(version.id)
    if (!version && day.timeline.state === 'processing') return
    appliedTimelineTarget.current = target
    setMissingTimelineTarget(target.timeline.versionId && !version ? target : undefined)
  }, [ui.recordingTarget, day, dayLoading, selectedDate, parts?.timeline])
  const timelineSourceUnavailable = missingTimelineTarget !== undefined && missingTimelineTarget === ui.recordingTarget
    && dateKey(new Date(missingTimelineTarget.dateStamp)) === dateKey(selectedDate)

  const [exactVersion, setExactVersion] = useState<{ target: typeof ui.recordingTarget; version: ArkmeRecordingVersion | null; error?: string }>()
  const [exactVersionReadRevision, setExactVersionReadRevision] = useState(0)
  useEffect(() => {
    const target = ui.recordingTarget
    const versionId = target?.summary?.versionId ?? target?.timeline?.versionId
    if (!target?.window || !versionId) { setExactVersion(undefined); return }
    const controller = new AbortController()
    if (target.summary) setSummaryVersionId(versionId); else setTimelineVersionId(versionId)
    setExactVersion(undefined)
    void callArkme<{ version: ArkmeRecordingVersion | null }>('recordings.workflow', {
      operation: 'version', versionId, kind: target?.summary ? 'summary' : 'timeline',
    }, controller.signal).then(result => {
      if (!controller.signal.aborted) setExactVersion({ target, version: result.version })
    }).catch(error => { if (!controller.signal.aborted) setExactVersion({ target, version: null, error: errorMessage(error) }) })
    return () => controller.abort()
  }, [ui.recordingTarget, auth.auth, exactVersionReadRevision])
  const exactTargetActive = ui.recordingTarget !== undefined && (ui.recordingTarget.window ? dateKey(new Date(`${ui.recordingTarget.window.date}T12:00:00`)) : dateKey(timeZone && (ui.recordingTarget.segment || ui.recordingTarget.identityHash) ? recordingCalendarDate(ui.recordingTarget.startAtMillis, timeZone) : new Date(ui.recordingTarget.dateStamp))) === dateKey(selectedDate)
  const exactTargetVersion = exactTargetActive && exactVersion?.target === ui.recordingTarget ? exactVersion : undefined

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
  const entityLocationScope = useRef({ scope: entities.scope, version: entities.data?.version })
  entityLocationScope.current = { scope: entities.scope, version: entities.data?.version }
  const locateEntity = async (occurrence: RecordingEntityOccurrence, key: string): Promise<boolean> => {
    const target = occurrence.target, requested = entityLocationScope.current
    if (!target || !requested.version) return false
    const requestedDay = dayScopeRef.current
    const page = await pages.through(occurrence.startAtMillis)
    if (dayScopeRef.current !== requestedDay || entityLocationScope.current.scope !== requested.scope
      || entityLocationScope.current.version !== requested.version) return false
    const item = page?.items.find(item => item.searchIdentityHash === target.identityHash && item.searchVersion === target.transcriptVersion && item.transcriptSource === target.transcriptSource && Array.from(item.text).slice(target.start, target.start + target.length).join('') === occurrence.observedText)
    if (!item) return false
    // Read latest origin state AFTER await so mid-flight origin toggles never produce stale decisions.
    const latestOrigin = originSpeakerSyncRef.current
    if (latestOrigin.activeOriginKeys !== null && item.originKey !== undefined && !latestOrigin.activeOriginKeys.includes(item.originKey)) {
      handleResetOrigins()
      setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
    } else if (latestOrigin.activeOriginKeys !== null && latestOrigin.needsServerOriginFilter) {
      if (latestOrigin.serverFilteredPage) {
        const filtered = await filteredPages.through(occurrence.startAtMillis).catch(() => undefined)
        if (dayScopeRef.current !== requestedDay || entityLocationScope.current.scope !== requested.scope
          || entityLocationScope.current.version !== requested.version) return false
        const afterFiltered = originSpeakerSyncRef.current
        if (afterFiltered.activeOriginKeys !== null) {
          const excludedByOrigin = item.originKey !== undefined && !afterFiltered.activeOriginKeys.includes(item.originKey)
          const missingFromServerPage = afterFiltered.needsServerOriginFilter
            && !filtered?.items.some(candidate => candidate.itemId === item.itemId)
          if (excludedByOrigin || missingFromServerPage) {
            handleResetOrigins()
            setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
          }
        }
      } else {
        // Multi-page server-filtered transcript is not mounted yet (e.g. invoked from Summary tab):
        // unfiltered `pages.through` already loaded this item, so reset origins for guaranteed location.
        handleResetOrigins()
        setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
      }
    }
    setEntityFocus({ scope: requested.scope, version: requested.version, key, occurrence })
    setActiveTab('transcript'); setSelectionMode(false)
    seekWindow.clear()
    setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
    return true
  }
  const openSpeechSource = (source: SpeechSource, action: 'play' | 'locate') => {
    const item = source.items.find(value => value.itemId === source.focusItemId)
    if (!item || !item.isSelf) throw new Error(tr('人物标记已变化，请更新统计'))
    if (action === 'play') {
      const target = source.playbackTargets?.find(value => value.itemId === item.itemId)?.item ?? (item.transcriptSource === 'system' ? item : undefined)
      if (!target) throw new Error(tr('这段原文暂无可播放的音频'))
      void playback.playItem(target, item.startAtMillis)
    } else {
      if (source.segment) {
        seekWindow.clear()
        arkmeUi.showRecordingTarget(source.dateStamp, item.startAtMillis, source.segment)
      } else if (transcriptItems.some(value => value.itemId === item.itemId)) {
        seekWindow.clear()
        setActiveTab('transcript'); setTranscriptNavigation(previous => ({ dateStamp: source.dateStamp, itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
      } else if (activeOriginKeys !== null && rawTranscriptItems.some(value => value.itemId === item.itemId)) {
        seekWindow.clear()
        handleResetOrigins()
        setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
        setActiveTab('transcript'); setTranscriptNavigation(previous => ({ dateStamp: source.dateStamp, itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
      } else throw new Error(tr('当前转写中找不到精确位置，请切换到对应转写版本'))
      setSpeechScope('')
    }
  }
  const searchingDay = dailyQuery !== '' && transcriptActive
  const transcriptViewRef = activeTranscriptSection?.viewRef
  useEffect(() => {
    if (!searchingDay || !transcriptViewRef || locating || awaitingServerOriginFilter || activeOriginFilterError !== null) return
    const controller = new AbortController()
    const timer = setTimeout(() => { void activePages.through(undefined, controller.signal, true).catch(() => undefined) }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [searchingDay, transcriptViewRef, locating, awaitingServerOriginFilter, activeOriginFilterError, pageScope, originFilterKey, activePages.through])

  const pendingTimelineActionRef = useRef<{
    time: number
    kind: 'navigate' | 'select' | 'toggle'
    select: boolean
    target?: { sessionKey: string; itemId?: string }
    dayScope: string
    originFilterKey: string
  }>()
  const selectTranscriptTime = async (time: number, toggle = false) => {
    try {
      if (toggle && (playback.isPlaying || playback.isLoading)) { playback.pause(); return }
      if (activeOriginFilterError !== null) return
      if (awaitingServerOriginFilter) {
        pendingTimelineActionRef.current = { time, kind: toggle ? 'toggle' : 'select', select: false, dayScope, originFilterKey }
        if (activeTab !== 'transcript') setActiveTab('transcript')
        return
      }
      const scope = dayScopeRef.current
      const startOriginFilterKey = originSpeakerSyncRef.current.originFilterKey
      let items: ArkmeRecordingWorkbenchItem[]
      if (originSpeakerSyncRef.current.activeOriginKeys === null) {
        const currentSeekScope = seekScopeRef.current
        const activeSeek = seekWindowRef.current?.state
        if (activeSeek && activeSeek.scope === currentSeekScope && activeSeek.items.length > 0
          && time >= activeSeek.items[0]!.startAtMillis && time < activeSeek.items.at(-1)!.endAtMillis) {
          items = activeSeek.items
        } else {
          const currentDay = dayRef.current?.transcript
          if (currentDay?.state === 'ready' && (currentDay.nextCursor === '' || (currentDay.items.at(-1)?.endAtMillis ?? 0) > time)) {
            items = currentDay.items
          } else {
            const outcome = await seekWindowRef.current?.seek(time)
            if (dayScopeRef.current !== scope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
            if (outcome?.status === 'ready') items = outcome.page.items
            else if (!outcome || outcome.status === 'unsupported') items = (await pages.through(time))?.items ?? []
            else return
          }
        }
      } else {
        const complete = await activePages.through(time)
        if (dayScopeRef.current !== scope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        items = filterItemsByOrigin(complete?.items ?? [])
      }
      if (dayScopeRef.current !== scope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
      if (toggle) await playback.toggleAt(items, time)
      else await playback.selectAt(items, time)
    } catch { /* The page owner presents the error and preserves the loaded prefix. */ }
  }

  const [overviewSpeakerLoading, setOverviewSpeakerLoading] = useState(false)
  const reviewBodies = useRef<{ scope: string; viewRef: string; items: ArkmeRecordingWorkbenchItem[] }>()
  const overviewSpeakerController = useRef<AbortController>()
  const loadSpeakerReviewItems = useCallback(async (signal: AbortSignal) => {
    const first = dayRef.current?.transcript, scope = dayScopeRef.current
    if (!first) throw new Error('当天转写尚未就绪')
    signal.throwIfAborted()
    if (reviewBodies.current?.scope === scope && reviewBodies.current.viewRef === first.viewRef) return reviewBodies.current.items
    const page = first.nextCursor && !first.retainedSnapshot ? await callArkme<{ viewRef: string; items: ArkmeRecordingWorkbenchItem[] }>('recordings.day.review', { dateStamp: first.dateStamp, viewRef: first.viewRef, cursor: first.nextCursor }, signal)
      : await readCompleteRecordingTranscript(first, cursor => callArkme<ArkmeRecordingDay['transcript']>('recordings.transcript.page', {
      dateStamp: first.dateStamp, source: first.transcriptSource, cursor, ...(first.window ? { window: first.window } : {}),
    }, signal), signal)
    if (scope !== dayScopeRef.current || page.viewRef !== first.viewRef || first.viewRef !== dayRef.current?.transcript.viewRef) throw new DOMException('录音内容已变化，请重新打开核对', 'AbortError')
    signal.throwIfAborted()
    const editableItems = page.items.filter(item => !item.speakerProvisional)
    reviewBodies.current = { scope, viewRef: page.viewRef, items: editableItems }
    return editableItems
  }, [dayScope])
  const overviewSpeakerRequest = useRef(0)
  useEffect(() => { overviewSpeakerRequest.current++; overviewSpeakerController.current?.abort(); reviewBodies.current = undefined; setOverviewSpeakerLoading(false) }, [dayScope, day?.transcript.viewRef])
  useEffect(() => { if (!editingSpeaker && !overviewSpeakerLoading) reviewBodies.current = undefined }, [editingSpeaker, overviewSpeakerLoading])
  useEffect(() => () => { overviewSpeakerController.current?.abort() }, [])
  const openOverviewSpeaker = async (target: RecordingTimelineItem, anchor: RecordingSpeakerPopoverAnchor, review: boolean) => {
    if (target.speakerProvisional === true || (!target.itemRef && target.playable === false)) return
    tour.finish(false)
    const request = ++overviewSpeakerRequest.current, scope = dayScopeRef.current, view = dayRef.current?.transcript.viewRef
    overviewSpeakerController.current?.abort()
    const controller = new AbortController(); overviewSpeakerController.current = controller
    setOverviewSpeakerLoading(true)
    try {
      const loaded = dayRef.current?.transcript.items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
        ?? seekWindowRef.current?.state?.items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
      const items = loaded ? [loaded] : await loadSpeakerReviewItems(controller.signal)
      if (controller.signal.aborted || scope !== dayScopeRef.current || request !== overviewSpeakerRequest.current || dayRef.current?.transcript.viewRef !== view) return
      const item = items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
      if (item) setEditingSpeaker({ item, anchor, initialBatchUpdate: true, initialReview: review })
      else setExportNotice(tr('片段已更新，请等待全天概览更新后重试'))
    } catch (error) { if (!controller.signal.aborted) setExportNotice(errorMessage(error)) }
    finally { if (request === overviewSpeakerRequest.current) setOverviewSpeakerLoading(false) }
  }

  const [transcriptNavigation, setTranscriptNavigation] = useState<{ dateStamp: number; itemId: string; sequence: number }>()
  useEffect(() => {
    setTranscriptNavigation(undefined)
    pendingTimelineActionRef.current = undefined
    setExportNotice('')
  }, [dayScope])
  const navigateTranscript = async (value: number, select = false, target?: { sessionKey: string; itemId?: string }) => {
    if (activeOriginFilterError !== null) return
    if (awaitingServerOriginFilter) {
      pendingTimelineActionRef.current = { time: value, kind: 'navigate', select, ...(target ? { target } : {}), dayScope, originFilterKey }
      if (activeTab !== 'transcript') setActiveTab('transcript')
      return
    }
    const currentScope = dayScopeRef.current
    const startOriginFilterKey = originSpeakerSyncRef.current.originFilterKey
    const matchTarget = (items: readonly ArkmeRecordingWorkbenchItem[]): ArkmeRecordingWorkbenchItem | undefined => {
      if (!target) return items.find(candidate => candidate.endAtMillis > value) ?? items.at(-1)
      if (target.itemId) {
        const exact = items.find(candidate => candidate.itemId === target.itemId)
        if (exact) return exact
      }
      return items.find(candidate => candidate.sessionKey === target.sessionKey && candidate.endAtMillis > value)
        ?? items.find(candidate => candidate.sessionKey === target.sessionKey)
    }
    location.clear()
    setSelectedSearchHit(undefined)
    setActiveTab('transcript')
    if (originSpeakerSyncRef.current.activeOriginKeys === null) {
      const currentTranscript = dayRef.current?.transcript
      const matchedInPrefix = currentTranscript?.state === 'ready' ? matchTarget(currentTranscript.items) : undefined
      const dayAlreadyCovers = currentTranscript?.state === 'ready' && (
        target
          ? (matchedInPrefix !== undefined || currentTranscript.nextCursor === '')
          : (currentTranscript.nextCursor === '' || (currentTranscript.items.at(-1)?.endAtMillis ?? 0) > value)
      )
      if (dayAlreadyCovers) {
        if (seekWindowRef.current?.state) seekWindowRef.current.clear()
        const items = currentTranscript.items
        if (select) await playback.selectAt(items, value)
        if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        const item = matchedInPrefix
        if (item) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
        return
      }
      const currentSeekScope = seekScopeRef.current
      const activeSeek = seekWindowRef.current?.state
      const matchedInActiveSeek = activeSeek && activeSeek.scope === currentSeekScope && !activeSeek.loading && activeSeek.items.length > 0
        ? matchTarget(activeSeek.items)
        : undefined
      if (activeSeek && activeSeek.scope === currentSeekScope && !activeSeek.loading && activeSeek.items.length > 0
        && (target ? matchedInActiveSeek !== undefined : value >= activeSeek.items[0]!.startAtMillis && value < activeSeek.items.at(-1)!.endAtMillis)) {
        if (select) await playback.selectAt(activeSeek.items, value)
        if (dayScopeRef.current !== currentScope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        const item = matchedInActiveSeek
        if (item) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
        return
      }
      const outcome = await seekWindowRef.current?.seek(
        value,
        currentTranscript?.viewRef ? { expectedViewRef: currentTranscript.viewRef } : undefined,
      )
      if (dayScopeRef.current !== currentScope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
      if (outcome?.status === 'ready') {
        const items = outcome.page.items
        const matchedInSeek = target ? matchTarget(items) : undefined
        if (!target || matchedInSeek !== undefined) {
          if (select) await playback.selectAt(items, value)
          if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
          const focusId = target
            ? matchedInSeek?.itemId
            : (outcome.page.focusItemId ?? (items.find(candidate => candidate.endAtMillis > value) ?? items.at(-1))?.itemId)
          if (focusId) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: focusId, sequence: (previous?.sequence ?? 0) + 1 }))
          return
        }
        // Seek window at `value` did not contain the requested overlapping session: clear seek
        // window and fall through to deterministic page-by-page scanning so we never focus a wrong session.
        seekWindowRef.current?.clear()
      } else if (outcome && (outcome.status === 'aborted' || outcome.status === 'error')) {
        return
      }
    }
    // Graceful fallback when origin filter is active, running against an older Host without
    // recordings.transcript.seek, or when seek around an overlapping timestamp missed target session.
    let page: ArkmeRecordingDay['transcript'] | undefined
    try { page = await activePages.through(value) } catch { return }
    if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
    let items = filterItemsByOrigin(page?.items ?? [])
    let item = matchTarget(items)
    if (target && !item && page?.nextCursor) {
      let extraPages = 0
      while (!item && page?.nextCursor && extraPages < 5) {
        extraPages += 1
        try { page = await activePages.next() } catch { return }
        if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        items = filterItemsByOrigin(page?.items ?? [])
        item = matchTarget(items)
      }
    }
    if (!item) return
    if (select) await playback.selectAt(items, item.startAtMillis)
    if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
    setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
  }
  useEffect(() => {
    const pending = pendingTimelineActionRef.current
    if (!pending) return
    if (pending.dayScope !== dayScope || pending.originFilterKey !== originFilterKey || activeOriginFilterError !== null) {
      pendingTimelineActionRef.current = undefined
      return
    }
    if (awaitingServerOriginFilter) return
    pendingTimelineActionRef.current = undefined
    if (pending.kind === 'navigate') void navigateTranscript(pending.time, pending.select, pending.target)
    else void selectTranscriptTime(pending.time, pending.kind === 'toggle')
  }, [awaitingServerOriginFilter, serverFilteredPage, activeOriginFilterError, dayScope, originFilterKey])
  useEffect(() => {
    if (!transcriptNavigation || transcriptNavigation.dateStamp !== selectedDate.getTime() || activeTab !== 'transcript') return
    const row = [...(transcriptRootRef.current?.querySelectorAll<HTMLElement>('[data-recording-transcript-item]') ?? [])].find(row => row.dataset.recordingTranscriptItem === transcriptNavigation.itemId)
    if (row) {
      row.scrollIntoView({ block: 'start' })
      setTranscriptNavigation(undefined)
    }
  }, [transcriptNavigation, activeTab, selectedDate, visibleTranscriptItems])
  const preciseTarget = !searchTarget || retainedCurrent || fastTarget && location.state?.kind === 'unsupported' ? ui.recordingTarget?.segment : undefined
  const preciseTargetDay = ui.recordingTarget !== undefined && (ui.recordingTarget.window ? dateKey(new Date(`${ui.recordingTarget.window.date}T12:00:00`)) : dateKey(timeZone && (ui.recordingTarget.segment || ui.recordingTarget.identityHash) ? recordingCalendarDate(ui.recordingTarget.startAtMillis, timeZone) : new Date(ui.recordingTarget.dateStamp))) === dateKey(selectedDate)
  // Consume one-shot navigation authority (auto-paging, auto-resetting origin filter, scrolling
  // into center) once a `recordingTarget` has been located, while preserving passive highlighting.
  // Otherwise subsequent live background transcript updates re-center old quotes and wipe user filters.
  const consumedPreciseNavTargetRef = useRef<typeof ui.recordingTarget>(undefined)
  const [preciseResolution, setPreciseResolution] = useState<{ target: typeof preciseTarget; items: typeof transcriptItems; item?: ArkmeRecordingWorkbenchItem }>()
  useEffect(() => {
    let cancelled = false
    if (!preciseTarget || !preciseTargetDay) { setPreciseResolution(undefined); return }
    const navPending = consumedPreciseNavTargetRef.current !== ui.recordingTarget
    void resolveRecordingSearchTarget(transcriptItems, preciseTarget).then(async item => {
      if (cancelled) return
      if (!item && navPending && activeOriginKeys !== null && rawTranscriptItems.length > 0) {
        const hiddenMatch = await resolveRecordingSearchTarget(rawTranscriptItems, preciseTarget).catch(() => undefined)
        if (!cancelled && hiddenMatch) {
          handleResetOrigins()
          setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
          return
        }
      }
      if (!cancelled) setPreciseResolution({target:preciseTarget,items:transcriptItems,...(item ? {item} : {})})
    }).catch(() => { if (!cancelled) setPreciseResolution({target:preciseTarget,items:transcriptItems}) })
    return () => { cancelled = true }
  }, [preciseTarget, preciseTargetDay, ui.recordingTarget, transcriptItems, activeOriginKeys, rawTranscriptItems, handleResetOrigins])
  useEffect(() => {
    if (!preciseTarget || !preciseTargetDay || !day?.transcript.viewRef) return
    if (consumedPreciseNavTargetRef.current === ui.recordingTarget) return
    void pages.through().catch(() => undefined)
  }, [preciseTarget, preciseTargetDay, ui.recordingTarget, day?.transcript.viewRef, pages.through])
  const preciseResolved = preciseResolution?.target === preciseTarget && preciseResolution?.items === transcriptItems
  const preciseItem = preciseTargetDay && preciseResolved ? preciseResolution?.item : undefined
  const preciseUnavailable = consumedPreciseNavTargetRef.current !== ui.recordingTarget && !day?.transcript.nextCursor && !pages.loading && !awaitingServerOriginFilter && preciseTarget !== undefined && preciseTargetDay && preciseResolved && !dayLoading && day !== undefined && day.dateStamp === selectedDate.getTime() && day.transcript.state !== 'processing' && preciseItem === undefined
  useEffect(() => {
    if (preciseItem === undefined || activeTab !== 'transcript') return
    if (consumedPreciseNavTargetRef.current === ui.recordingTarget) return
    const row = [...(transcriptRootRef.current?.querySelectorAll<HTMLElement>('[data-recording-transcript-item]') ?? [])].find(element => element.dataset.recordingTranscriptItem === preciseItem.itemId)
    if (transcriptRootRef.current && !row) return
    row?.scrollIntoView({block:'center'})
    consumedPreciseNavTargetRef.current = ui.recordingTarget
  }, [preciseItem, activeTab, ui.recordingTarget])
  const activeSearchQuery = transcriptSearch.trim()
  const presentedTextDigest = activeSearchQuery === '' ? '' : presentedTranscriptItems.map(item => item.text).join('\0')
  const transcriptMatches = useMemo(
    () => activeSearchQuery === '' ? [] : findRecordingTranscriptMatches(presentedTranscriptItems, transcriptSearch),
    [activeSearchQuery, transcriptSearch, visibleTranscriptItems, presentedTextDigest],
  )
  const hiddenOriginMatchCount = useMemo(() => {
    if (!dailyQuery || activeOriginKeys === null) return 0
    const allowed = new Set(activeOriginKeys)
    const hiddenItems = rawTranscriptItems.filter(item => item.originKey !== undefined && !allowed.has(item.originKey))
    if (hiddenItems.length === 0) return 0
    return findRecordingTranscriptMatches(hiddenItems, dailyQuery).length
  }, [dailyQuery, activeOriginKeys, rawTranscriptItems])
  const matchesByItem = useMemo(() => {
    const grouped = new Map<string, Array<(typeof transcriptMatches)[number] & { index: number }>>()
    transcriptMatches.forEach((match, index) => { const items = grouped.get(match.itemId) ?? []; items.push({ ...match, index }); grouped.set(match.itemId, items) })
    return grouped
  }, [transcriptMatches])
  const daySearchComplete = activeTranscriptSection?.nextCursor === '' && !awaitingServerOriginFilter && activeOriginFilterError === null && transcriptInteraction.ready
  const hits = useMemo(() => recordingTranscriptSearchHits(transcriptItems, transcriptMatches,
    daySearchComplete ? [] : candidates, dailyQuery), [transcriptItems, transcriptMatches, daySearchComplete, candidates, dailyQuery])
  const focusedLocationItem = located?.items.find(item => item.itemId === located.focusItemId)
  const activeSearchHit = hits.find(hit => hit.key === selectedSearchHit)
    ?? (focusedLocationItem?.searchIdentityHash ? hits.find(hit => hit.identityHash === focusedLocationItem.searchIdentityHash) : undefined)
    ?? hits[0]
  const activeMatchIndex = activeSearchHit?.matchIndex ?? -1
  searchActiveNoMatchRef.current = dailyQuery !== '' && activeMatchIndex < 0
  const searchPosition = activeSearchHit ? hits.indexOf(activeSearchHit) + 1 : 0
  const moveSearch = useCallback((hit: RecordingTranscriptSearchHit | undefined) => {
    if (!hit) return
    setSelectedSearchHit(hit.key)
    if (hit.matchIndex !== undefined) {
      location.clear()
      setSearchScrollIntent(v => v + 1)
      return
    }
    if (hit.identityHash) void location.locate({ dateStamp: selectedDate.getTime(), startAtMillis: hit.startAtMillis, identityHash: hit.identityHash, query: dailyQuery, ...(dayWindow ? { window: dayWindow } : {}) })
  }, [location.clear, location.locate, selectedDate, dailyQuery, dayWindow])
  useEffect(() => {
    if (!fastTarget && !located && !locating && !selectedSearchHit && activeSearchHit && activeSearchHit.matchIndex === undefined) {
      moveSearch(activeSearchHit)
    }
  }, [fastTarget, located, locating, selectedSearchHit, activeSearchHit, moveSearch])
  useEffect(() => {
    setTranscriptSearch(activeTab === 'transcript' && fastTargetDayStamp === selectedDate.getTime() ? fastTarget?.transcriptSearchQuery ?? '' : '')
    setSelectedSearchHit(undefined); setComparison(undefined)
    setTimelineDetailEvent(undefined)
    comparisonRequest.current?.abort(); comparisonRequest.current = undefined; setComparisonLoading(false)
    setForwardOpen(false); setSelectionMode(false); setForwardAttempt(createRecordingForwardAttempt([]))
    return () => { comparisonRequest.current?.abort(); comparisonRequest.current = undefined }
  }, [selectedDate, activeTab, auth.auth?.userId, auth.auth?.environment, fastTarget])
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
  const crossMidnightProbeRef = useRef<{ scope: string; activeAppliedWake: number; historyAppliedWake: number }>({
    scope: '', activeAppliedWake: 0, historyAppliedWake: 0,
  })
  const latestCrossDayWakeRef = useRef(0)
  latestCrossDayWakeRef.current = watch.sseWakeRevision
  const probeCrossMidnightRef = useRef<(() => void) | undefined>(undefined)
  const hasWatchItems = watchActive && watch.items.length > 0
  const emptyDay = !dayLoading && dayError === '' && day?.transcript.state === 'empty' && !hasWatchItems
  const selectedImportActivity = recordingImportFeedback?.days.get(recordingImportLocalInputValue(selectedDate).slice(0, 10))
  const noRecordings = parts?.summary !== undefined && parts?.timeline !== undefined && !dayLoading && dayError === '' && !selectedImportActivity?.processing && !hasWatchItems && recordingDayIsEmpty(day, selectedDate.getTime(), coverage)
  const cleanEmptyDay = noRecordings && !tour.sample && !location.state
    && !(exactTargetActive && ui.recordingTarget?.window && (ui.recordingTarget.summary || ui.recordingTarget.timeline))
  // While the Files tab is not active (including default Transcript tab with partial day reads and
  // cleanEmptyDay), run one stable per-day read-only cross-midnight discovery probe (decoupled from
  // summary/timeline load state). Active delivery and completed history run as independent scope
  // probers so a persistent error on one endpoint can never block deep-page discovery on the other.
  // Any candidate matching today whose taskKey isn't yet in watch.items is handed to
  // `watch.observeDiscoveredRefs` for authoritative batch-get verification.
  const nonFilesCrossMidnightActive = watchActive && watch.ready && (cleanEmptyDay || activeTab !== 'files')
  useEffect(() => {
    if (!nonFilesCrossMidnightActive) {
      probeCrossMidnightRef.current = undefined
      return
    }
    if (crossMidnightProbeRef.current.scope !== dayScope) {
      crossMidnightProbeRef.current = { scope: dayScope, activeAppliedWake: 0, historyAppliedWake: 0 }
    }
    const controller = new AbortController()
    let fallbackTimer: ReturnType<typeof setInterval> | undefined
    const CROSS_DAY_DEEP_BURST_PAGES = 3
    const CROSS_DAY_DEEP_STEP_MS = 2_000
    const canProbeNow = () => (
      !controller.signal.aborted
      && currentDayScope.current === dayScope
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const createScopeProber = (kind: 'active' | 'history') => {
      let inFlight = false
      let pendingFreshWake = false
      let headRetryTimer: ReturnType<typeof setTimeout> | undefined
      let stepTimer: ReturnType<typeof setTimeout> | undefined
      let headRetryAttempts = 0
      const cursor = { offset: 0, toMillis: 0, burstRemaining: 0, deepDueAt: 0, deepRetryAttempts: 0, deepBackoffUntil: 0 }
      const getAppliedWake = () => (kind === 'active'
        ? crossMidnightProbeRef.current.activeAppliedWake
        : crossMidnightProbeRef.current.historyAppliedWake)
      const setAppliedWake = (wake: number) => {
        if (kind === 'active') {
          crossMidnightProbeRef.current.activeAppliedWake = Math.max(crossMidnightProbeRef.current.activeAppliedWake, wake)
        } else {
          crossMidnightProbeRef.current.historyAppliedWake = Math.max(crossMidnightProbeRef.current.historyAppliedWake, wake)
        }
      }
      const effectiveDeepDueAt = () => Math.max(cursor.deepDueAt, cursor.deepBackoffUntil)
      const isDeepOverdue = () => {
        const dueAt = effectiveDeepDueAt()
        return cursor.offset > 0 && cursor.burstRemaining > 0 && dueAt > 0 && Date.now() >= dueAt
      }
      const scheduleDeepStep = () => {
        if (!canProbeNow() || stepTimer !== undefined) return
        const dueAt = effectiveDeepDueAt()
        if (cursor.offset > 0 && cursor.burstRemaining > 0 && dueAt > 0) {
          const delayMs = Math.max(0, dueAt - Date.now())
          stepTimer = setTimeout(() => {
            stepTimer = undefined
            void run(latestCrossDayWakeRef.current, 'deep-step')
          }, delayMs)
        }
      }
      const run = async (targetWake: number, mode: 'fresh-wake' | 'safety-head' | 'deep-step') => {
        if (!canProbeNow()) return
        if (inFlight) {
          if (mode === 'fresh-wake') pendingFreshWake = true
          return
        }
        if (mode === 'deep-step' && (cursor.offset <= 0 || cursor.burstRemaining <= 0 || Date.now() < cursor.deepBackoffUntil)) return
        if (stepTimer !== undefined) { clearTimeout(stepTimer); stepTimer = undefined }
        inFlight = true
        const now = Date.now()
        const usedOffset = mode === 'deep-step' ? cursor.offset : 0
        const usedToMillis = usedOffset > 0 && cursor.toMillis > 0 ? cursor.toMillis : now
        let succeeded = false
        try {
          const page = kind === 'active'
            ? await callArkme<RecordingDeliveryPage>('recordings.delivery.page', {
              scope: 'active', toMillis: usedToMillis, limit: 50, offset: usedOffset, includeLongRecordings: true,
            }, controller.signal)
            : await callArkme<PublicRecordingImportHistoryPage>('recordings.import.history', {
              toMillis: usedToMillis, limit: 50, offset: usedOffset, includeLongRecordings: true,
            }, controller.signal)
          if (controller.signal.aborted || currentDayScope.current !== dayScope) return
          const items = Array.isArray(page?.items) ? page.items : []
          const trackedKeys = new Set(watchItemsRef.current.map(item => item.taskKey))
          const newlyDiscovered = new Map<string, RecordingWatchDiscoveredCandidate>()
          for (const item of items) {
            if (!item.sessionRef || trackedKeys.has(item.taskKey)) continue
            if (!recordingFileMatchesDay(item, selectedDate.getTime(), 'recorded', dayWindow)) continue
            const fingerprint = `${item.status}:${String(item.startAtMillis)}:${String(item.endAtMillis)}:${String(item.updatedAtMillis)}:${String(item.delivery?.displayEndAt ?? '')}:${String(item.delivery?.coverage ?? '')}`
            newlyDiscovered.set(item.taskKey, { sessionRef: item.sessionRef, fingerprint })
          }
          if (newlyDiscovered.size > 0) {
            watch.observeDiscoveredRefs(newlyDiscovered)
          }
          const nextOffset = page?.nextOffset ?? usedOffset + items.length
          if (mode === 'fresh-wake' || mode === 'safety-head') {
            headRetryAttempts = 0
            if (headRetryTimer !== undefined) { clearTimeout(headRetryTimer); headRetryTimer = undefined }
            const stepQuota = mode === 'fresh-wake' ? CROSS_DAY_DEEP_BURST_PAGES : 1
            if (cursor.offset > 0) {
              // Preserve the existing absolute `deepDueAt` and any per-page `deepBackoffUntil` so
              // continuous SSE wakes neither postpone a healthy deep scan nor bypass deep-page failure backoff.
              cursor.burstRemaining = Math.max(cursor.burstRemaining, stepQuota)
              if (cursor.deepDueAt === 0) cursor.deepDueAt = Math.max(Date.now() + CROSS_DAY_DEEP_STEP_MS, cursor.deepBackoffUntil)
            } else if (page?.hasMore && items.length > 0 && nextOffset > usedOffset) {
              cursor.offset = nextOffset
              cursor.toMillis = usedToMillis
              cursor.burstRemaining = Math.max(cursor.burstRemaining, stepQuota)
              cursor.deepDueAt = Date.now() + CROSS_DAY_DEEP_STEP_MS
              cursor.deepRetryAttempts = 0
              cursor.deepBackoffUntil = 0
            } else {
              cursor.offset = 0
              cursor.toMillis = 0
              cursor.burstRemaining = 0
              cursor.deepDueAt = 0
              cursor.deepRetryAttempts = 0
              cursor.deepBackoffUntil = 0
            }
          } else if (page?.hasMore && items.length > 0 && nextOffset > usedOffset) {
            cursor.offset = nextOffset
            cursor.toMillis = usedToMillis
            cursor.burstRemaining = Math.max(0, cursor.burstRemaining - 1)
            cursor.deepRetryAttempts = 0
            cursor.deepBackoffUntil = 0
            cursor.deepDueAt = cursor.burstRemaining > 0 ? Date.now() + CROSS_DAY_DEEP_STEP_MS : 0
          } else {
            cursor.offset = 0
            cursor.toMillis = 0
            cursor.burstRemaining = 0
            cursor.deepDueAt = 0
            cursor.deepRetryAttempts = 0
            cursor.deepBackoffUntil = 0
          }
          succeeded = true
          if (mode === 'fresh-wake') setAppliedWake(targetWake)
        } catch {
          if (controller.signal.aborted || currentDayScope.current !== dayScope) return
          if (mode === 'deep-step') {
            cursor.deepRetryAttempts += 1
            const delayMs = Math.min(60_000, 15_000 * (2 ** Math.min(cursor.deepRetryAttempts - 1, 2)))
            cursor.deepBackoffUntil = Date.now() + delayMs
            cursor.deepDueAt = cursor.deepBackoffUntil
            scheduleDeepStep()
          } else if (headRetryTimer === undefined) {
            headRetryAttempts += 1
            const delayMs = Math.min(60_000, 15_000 * (2 ** Math.min(headRetryAttempts - 1, 2)))
            headRetryTimer = setTimeout(() => {
              headRetryTimer = undefined
              void run(latestCrossDayWakeRef.current, mode)
            }, delayMs)
          }
        } finally {
          inFlight = false
          if (!controller.signal.aborted && currentDayScope.current === dayScope) {
            // Fair alternation: if an already-scheduled deep-page step is overdue (and not backed off),
            // run it before servicing another queued fresh-wake so active uploads cannot starve offset>=50 discovery.
            if (succeeded && isDeepOverdue()) {
              void run(latestCrossDayWakeRef.current, 'deep-step')
            } else if (pendingFreshWake || (succeeded && latestCrossDayWakeRef.current > getAppliedWake())) {
              pendingFreshWake = false
              void run(latestCrossDayWakeRef.current, 'fresh-wake')
            } else if (succeeded) {
              scheduleDeepStep()
            }
          }
        }
      }
      return {
        run,
        resume: () => {
          if (!canProbeNow()) return
          if (latestCrossDayWakeRef.current > getAppliedWake()) {
            void run(latestCrossDayWakeRef.current, 'fresh-wake')
          } else {
            scheduleDeepStep()
          }
        },
        pauseStep: () => {
          if (stepTimer !== undefined) { clearTimeout(stepTimer); stepTimer = undefined }
        },
        dispose: () => {
          if (headRetryTimer !== undefined) { clearTimeout(headRetryTimer); headRetryTimer = undefined }
          if (stepTimer !== undefined) { clearTimeout(stepTimer); stepTimer = undefined }
        },
      }
    }
    const activeProber = createScopeProber('active')
    const historyProber = createScopeProber('history')
    const triggerFreshBoth = () => {
      const wake = latestCrossDayWakeRef.current
      if (wake > crossMidnightProbeRef.current.activeAppliedWake) void activeProber.run(wake, 'fresh-wake')
      if (wake > crossMidnightProbeRef.current.historyAppliedWake) void historyProber.run(wake, 'fresh-wake')
    }
    probeCrossMidnightRef.current = triggerFreshBoth
    triggerFreshBoth()
    const safetyIntervalMs = watch.realtimeActive ? 300_000 : 60_000
    fallbackTimer = setInterval(() => {
      if (!canProbeNow()) return
      void activeProber.run(latestCrossDayWakeRef.current, 'safety-head')
      void historyProber.run(latestCrossDayWakeRef.current, 'safety-head')
    }, safetyIntervalMs)
    const onResume = () => {
      activeProber.resume()
      historyProber.resume()
    }
    const onVisibility = () => {
      if (canProbeNow()) onResume()
      else {
        activeProber.pauseStep()
        historyProber.pauseStep()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    return () => {
      probeCrossMidnightRef.current = undefined
      controller.abort()
      activeProber.dispose()
      historyProber.dispose()
      if (fallbackTimer !== undefined) clearInterval(fallbackTimer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
    }
  }, [nonFilesCrossMidnightActive, watch.realtimeActive, watch.observeDiscoveredRefs, dayScope, selectedDate, dayWindow])
  useEffect(() => {
    if (nonFilesCrossMidnightActive && (
      watch.sseWakeRevision > crossMidnightProbeRef.current.activeAppliedWake
      || watch.sseWakeRevision > crossMidnightProbeRef.current.historyAppliedWake
    )) {
      probeCrossMidnightRef.current?.()
    }
  }, [nonFilesCrossMidnightActive, watch.sseWakeRevision])
  const wasCleanEmptyOnFilesRef = useRef<{ scope: string; refreshRevision: number } | undefined>(undefined)
  if (cleanEmptyDay) {
    wasCleanEmptyOnFilesRef.current = { scope: dayScope, refreshRevision: recordingRefreshRevision }
  } else if (wasCleanEmptyOnFilesRef.current?.scope !== dayScope || wasCleanEmptyOnFilesRef.current?.refreshRevision !== recordingRefreshRevision) {
    wasCleanEmptyOnFilesRef.current = undefined
  }
  const readOnlyFilesMount = !cleanEmptyDay && activeTab === 'files' && watchActive
    && wasCleanEmptyOnFilesRef.current?.scope === dayScope
    && wasCleanEmptyOnFilesRef.current?.refreshRevision === recordingRefreshRevision

  const playableBySessionKey = useMemo(() => {
    const map = new Map<string, {
      itemId: string
      itemRef: string
      retainedPlaybackRef?: string
      sessionKey: string
      startAtMillis: number
      endAtMillis: number
      workbench?: ArkmeRecordingWorkbenchItem
    }>()
    for (const item of rawTranscriptItems) {
      if (!item.sessionKey || map.has(item.sessionKey) || !recordingItemPlaybackRef(item)) continue
      map.set(item.sessionKey, {
        itemId: item.itemId,
        itemRef: item.itemRef,
        ...(item.retainedPlaybackRef ? { retainedPlaybackRef: item.retainedPlaybackRef } : {}),
        sessionKey: item.sessionKey,
        startAtMillis: item.startAtMillis,
        endAtMillis: item.endAtMillis,
        workbench: item,
      })
    }
    for (const item of overview.value?.items ?? []) {
      if (!item.sessionKey || map.has(item.sessionKey) || item.playable === false) continue
      map.set(item.sessionKey, {
        itemId: item.itemId,
        itemRef: item.itemRef,
        ...(item.retainedPlaybackRef ? { retainedPlaybackRef: item.retainedPlaybackRef } : {}),
        sessionKey: item.sessionKey,
        startAtMillis: item.startAtMillis,
        endAtMillis: item.endAtMillis,
      })
    }
    return map
  }, [rawTranscriptItems, overview.value?.items])

  const playableSessionKeys = useMemo(() => new Set(playableBySessionKey.keys()), [playableBySessionKey])

  const playWatchClip = useCallback((sessionKey: string, _fallbackStartAtMillis?: number) => {
    const candidate = playableBySessionKey.get(sessionKey)
    if (!candidate) return
    if (candidate.workbench && recordingItemPlaybackRef(candidate.workbench)) {
      void playback.playClip(candidate.workbench)
      return
    }
    const stub: ArkmeRecordingWorkbenchItem = {
      itemId: candidate.itemId,
      itemRef: candidate.itemRef,
      ...(candidate.retainedPlaybackRef ? { retainedPlaybackRef: candidate.retainedPlaybackRef } : {}),
      transcriptSource: dayRef.current?.transcript.transcriptSource ?? 'system',
      sessionKey: candidate.sessionKey,
      startAtMillis: candidate.startAtMillis,
      endAtMillis: candidate.endAtMillis,
      speakerNumber: 0,
      speakerKey: '',
      speakerColorIndex: 0,
      speakerLabel: '',
      canBindSpeaker: false,
      isSelf: false,
      isBackground: false,
      text: '',
      textStartOffset: 0,
      textEndOffset: 0,
      textTotalLength: 0,
      playable: true,
    }
    void playback.playClip(stub, async signal => {
      const seekPage = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
        dateStamp: selectedDate.getTime(),
        source: dayRef.current?.transcript.transcriptSource ?? 'system',
        direction: 'around',
        targetAtMillis: candidate.startAtMillis,
        beforeCount: 5,
        limit: 20,
        ...(dayWindow ? { window: dayWindow } : {}),
      }, signal)
      return seekPage.items.find(item =>
        item.itemId === candidate.itemId
        && item.sessionKey === candidate.sessionKey
        && item.startAtMillis === candidate.startAtMillis
        && item.endAtMillis === candidate.endAtMillis
        && recordingItemPlaybackRef(item) !== '',
      )
    })
  }, [playableBySessionKey, playback, selectedDate, dayWindow])

  const watchNotices = useMemo(() => {
    if (!watchActive || watch.items.length === 0) return []
    const dismissed = dismissedWatchNotices.scope === dayScope ? dismissedWatchNotices.tokens : {}
    const renderedItems = located ? (context.items ?? located.items) : visibleTranscriptItems
    const visibleSessions = new Set(renderedItems.map(item => item.sessionKey).filter(Boolean))
    const rawSessions = new Set(rawTranscriptItems.map(item => item.sessionKey).filter(Boolean))
    const inAlternateWindow = Boolean(located || seeked)
    const activeOriginSet = activeOriginKeys && activeOriginKeys.length > 0 ? new Set(activeOriginKeys) : null
    const transcriptEmpty = day?.transcript.state === 'empty'
    const result: Array<{
      item: (typeof watch.items)[number]
      kind: 'pending' | 'completed-outside-prefix' | 'completed-hidden-origin' | 'terminal-non-readable' | 'terminal-attention'
      token: string
      hiddenByOrigin?: boolean
      outsidePrefix?: boolean
    }> = []
    for (const item of watch.items) {
      const token = `${item.status}:${String(item.ownerVersion)}`
      if (dismissed[item.taskKey] === token) continue
      if (item.pending) {
        result.push({ item, kind: 'pending', token })
        continue
      }
      const changedInSession = watch.changedKeys.has(item.taskKey)
      const hiddenByOrigin = activeOriginSet !== null
        && item.origin?.originKey !== undefined
        && !activeOriginSet.has(item.origin.originKey)
      // Always adjudicate by authoritative business status FIRST; use `readable` only
      // to decide whether jump/play actions are available, never to masquerade paused/partial/
      // failed/incomplete recordings as "新录音已转写完成" or hide them behind visible text.
      if (item.status !== 'completed') {
        if (changedInSession || transcriptEmpty) {
          const outsidePrefix = item.readable && !visibleSessions.has(item.sessionKey) && !hiddenByOrigin && (inAlternateWindow || !rawSessions.has(item.sessionKey))
          result.push({ item, kind: 'terminal-attention', token, hiddenByOrigin: item.readable && hiddenByOrigin, outsidePrefix })
        }
        continue
      }
      if (item.readable) {
        if (!changedInSession) continue
        if (visibleSessions.has(item.sessionKey)) continue
        if (hiddenByOrigin) {
          result.push({ item, kind: 'completed-hidden-origin', token })
        } else if (inAlternateWindow || !rawSessions.has(item.sessionKey)) {
          result.push({ item, kind: 'completed-outside-prefix', token })
        }
        continue
      }
      // Never permanently pin historical silent/empty rows from earlier in the day;
      // surface them only when changed in this session or when the day has no transcript at all.
      if (changedInSession || transcriptEmpty) {
        result.push({ item, kind: 'terminal-non-readable', token })
      }
    }
    return result.slice(-4)
  }, [watchActive, watch.items, watch.changedKeys, dismissedWatchNotices, dayScope, located, context.items, seeked, visibleTranscriptItems, rawTranscriptItems, activeOriginKeys, day?.transcript.state])

  const dismissWatchNotice = (taskKey: string, token: string) => {
    setDismissedWatchNotices(current => ({
      scope: dayScope,
      tokens: { ...(current.scope === dayScope ? current.tokens : {}), [taskKey]: token },
    }))
  }
  const selectedDayKey = recordingCivilKey(selectedDate)
  const configuredModelName = modelConfig.state === 'ready'
    ? modelConfig.value.options.find(option => option.routeKey === modelConfig.value.effectiveRouteKey)?.displayName ?? ''
    : ''

  const chooseDate = (value: Date) => {
    userChangedDateRef.current = true
    if (ui.recordingTarget && ui.mode === 'recordings') arkmeUi.showRecordings()
    const normalized = startOfLocalDay(value)
    setSelectedDate(normalized)
    if (normalized.getFullYear() !== visibleMonth.getFullYear() || normalized.getMonth() !== visibleMonth.getMonth()) {
      setVisibleMonth(monthStart(normalized))
    }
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
      if (!selectedModel || selectedModel.available !== true || (selectedModel.provider !== 'user-api' && !selectedModel.binding)) throw new Error('模型目录已更新，请刷新后重新确认')
      if (routeKey !== '' && modelConfig.state === 'ready' && routeKey !== modelConfig.value.effectiveRouteKey) {
        const updated = await callArkme<ArkmeRecordingSummaryModelRouteUpdate>(
          'recordings.analysis',
          { action:'select',accountScope:entityAccount,routeKey,kind },
          controller.signal,
        )
        if (controller.signal.aborted) return
        setModelConfig(current => current.state !== 'ready' ? current : {
          state: 'ready',
          value: { ...current.value, effectiveRouteKey: updated.effectiveRouteKey, personalRouteKey: updated.effectiveRouteKey },
        })
      }
      const result = await callArkme<{accountScope:string; section:ArkmeRecordingSection<ArkmeRecordingVersion>}>(
        'recordings.analysis',
        { action:'generate', accountScope:entityAccount, dateStamp, kind, routeKey, ...(selectedModel?.binding ? {binding:selectedModel.binding} : {}), ...(dayWindow ? { window: dayWindow } : {}) },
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
      const result = await callArkme<import('../recording-analysis-contract.js').RecordingAnalysisResult>('recordings.analysis', { action: 'continue', kind, dateStamp: selectedDate.getTime(), versionId: version.id, accountScope: entityAccount, ...(notificationWindow ? {window:notificationWindow} : {}) }, controller.signal)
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
    const controller = new AbortController(); comparisonRequest.current = controller
    setComparisonLoading(true); setExportNotice('')
    const timeout = setTimeout(() => { controller.abort(); if (comparisonRequest.current === controller) { comparisonRequest.current = undefined; setComparisonLoading(false); setExportNotice('读取转写超时，请重试') } }, 30_000)
    try {
      const prepared = await prepareRecordingTranscriptComparison(selectedDate.getTime(), controller.signal)
      if (!controller.signal.aborted) { playback.stop(); setComparison(prepared) }
    } catch (reason) {
      if (!controller.signal.aborted) setExportNotice(errorMessage(reason))
    } finally {
      clearTimeout(timeout)
      if (comparisonRequest.current === controller) { comparisonRequest.current = undefined; setComparisonLoading(false) }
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

  const renderContextEdge = (direction: RecordingContextDirection) => {
    const earlier = direction === 'before', status = context[direction]
    const label = earlier ? tr('加载更早的转写') : tr('加载更晚的转写')
    return <div data-recording-context-edge={direction} data-context-status={status}
      style={{ ...styles.overviewStatus, minHeight: 28, justifyContent: 'center' }}>
      {status === 'loading' ? <span role="status">{earlier ? tr('正在加载更早的转写…') : tr('正在加载更晚的转写…')}</span>
        : status === 'done' ? <span>{earlier ? tr('已到当天最早的转写') : tr('已到当天最晚的转写')}</span>
        : status === 'changed' ? <button type="button" style={{ ...styles.actionButton, width: 'auto' }} onClick={location.retry}>{tr('转写已更新，重新定位')}</button>
        : <button type="button" style={{ ...styles.actionButton, width: 'auto' }} onClick={() => { void context.load(direction, true) }}>
          {status === 'error' ? (earlier ? tr('重试加载更早的转写') : tr('重试加载更晚的转写')) : label}
        </button>}
    </div>
  }
  const renderSeekEdge = (direction: RecordingSeekEdgeDirection) => {
    if (!seeked) return null
    const earlier = direction === 'before', status = seeked[direction]
    const label = earlier ? tr('加载更早的转写') : tr('加载更晚的转写')
    return <div data-recording-seek-edge={direction} data-seek-status={status}
      style={{ ...styles.overviewStatus, minHeight: 28, justifyContent: 'center', padding: '4px 0' }}>
      {status === 'loading' ? <span role="status"><CircleNotch size={12} className="arkme-icon-spin" aria-hidden style={{ marginRight: 6 }} />{earlier ? tr('正在加载更早的转写…') : tr('正在加载更晚的转写…')}</span>
        : status === 'done' ? <span>{earlier ? tr('已到当天最早的转写') : tr('已到当天最晚的转写')}</span>
        : status === 'changed' ? <button type="button" style={{ ...styles.actionButton, width: 'auto', padding: '0 8px' }} onClick={seekWindow.retry}>{tr('转写已更新，重新定位')}</button>
        : <button type="button" style={{ ...styles.actionButton, width: 'auto', padding: '0 8px' }} onClick={() => { void seekWindow.loadEdge(direction, true) }}>
          {status === 'error' ? (earlier ? tr('重试加载更早的转写') : tr('重试加载更晚的转写')) : label}
        </button>}
    </div>
  }

  const renderOriginBadge = (item: ArkmeRecordingWorkbenchItem, visual: RecordingOriginVisual | undefined) => (
    showInlineOriginMarkers && visual ? <TranscriptOriginBadge
      itemId={item.itemId}
      visual={visual}
      {...(item.originFileName ? { fileName: item.originFileName } : {})}
      expanded={originPopover?.itemId === item.itemId}
      onOpenPopover={openOriginPopover}
    /> : undefined
  )

  const renderWatchNoticeStrip = () => (watchNotices.length === 0 ? null : <div data-recording-watch-notices role="status" style={{ padding: '6px 12px', display: 'grid', gap: 6, borderBottom: `1px solid ${arkmeTheme.borderSoft}`, background: colors.base }}>
    {watchNotices.map(({ item, kind, token, hiddenByOrigin, outsidePrefix }) => {
      const label = recordingDisplayName(item) || new Date(item.startAtMillis).toLocaleTimeString(arkmeIntlLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
      const statusText = kind === 'pending'
        ? tr(recordingFileStatusLabel(item))
        : kind === 'completed-hidden-origin'
          ? tr('有新录音在当前来源筛选中隐藏')
          : kind === 'completed-outside-prefix'
            ? tr('新录音已转写完成')
            : kind === 'terminal-attention'
              ? tr(recordingFileStatusLabel(item))
              : item.status === 'completed'
                ? tr('已完成 · 暂无可展示转写')
                : tr(recordingFileStatusLabel(item))
      const sessionBound = loadedSessionBounds.get(item.sessionKey)
      const sessionJumpAnchor = sessionBound?.minStart
      const sessionJumpItemId = sessionBound?.firstItemId
      const jumpTargetMillis = sessionJumpAnchor ?? item.startAtMillis
      const dayStartMillis = dayWindow ? dayWindow.dateStamp : selectedDate.getTime()
      const jumpHitsOtherLoadedSession = sessionJumpAnchor === undefined
        && (currentOverviewReady ? overview.value?.items : undefined)?.some(ov =>
          ov.sessionKey !== undefined
          && ov.sessionKey !== item.sessionKey
          && ov.startAtMillis <= jumpTargetMillis
          && ov.endAtMillis > jumpTargetMillis,
        ) === true
      const jumpOutsideDayWithoutAnchor = sessionJumpAnchor === undefined && item.startAtMillis < dayStartMillis
      const jumpMissingOnCompleteDay = sessionJumpAnchor === undefined && day?.transcript.state === 'ready' && day.transcript.nextCursor === ''
      const canJump = (kind === 'completed-outside-prefix' || (kind === 'terminal-attention' && outsidePrefix === true))
        && !jumpHitsOtherLoadedSession
        && !jumpOutsideDayWithoutAnchor
        && !jumpMissingOnCompleteDay
      const canPlay = canJump && playableSessionKeys.has(item.sessionKey)
      const canResetOrigin = kind === 'completed-hidden-origin' || (kind === 'terminal-attention' && hiddenByOrigin === true)
      return <div key={item.taskKey} data-recording-watch-notice={item.taskKey} data-recording-watch-notice-kind={kind} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: colors.layer1, fontSize: 12, color: colors.secondary }}>
        {kind === 'pending' && <CircleNotch size={12} className="arkme-icon-spin" aria-hidden />}
        <span style={{ fontWeight: 500, color: colors.text, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <span>{statusText}</span>
        <span style={{ marginInlineStart: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {canJump && <button type="button" onClick={() => { void navigateTranscript(jumpTargetMillis, false, { sessionKey: item.sessionKey, ...(sessionJumpItemId ? { itemId: sessionJumpItemId } : {}) }) }} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('跳至该段')}</button>}
          {canPlay && <button type="button" onClick={() => { playWatchClip(item.sessionKey, item.startAtMillis) }} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('播放原音')}</button>}
          {canResetOrigin && <button type="button" onClick={handleResetOrigins} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('显示全部来源')}</button>}
          {(kind === 'terminal-non-readable' || kind === 'terminal-attention' || kind === 'completed-hidden-origin') && workbenchEnabled && <button type="button" onClick={() => { setActiveTab('files') }} style={{ border: 0, padding: 0, background: 'transparent', color: colors.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('查看文件')}</button>}
          {kind !== 'pending' && <button type="button" aria-label={tr('关闭提示')} onClick={() => { dismissWatchNotice(item.taskKey, token) }} style={{ border: 0, padding: 0, background: 'transparent', color: colors.tertiary, cursor: 'pointer', font: 'inherit' }}>×</button>}
        </span>
      </div>
    })}
  </div>)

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
          onClick={() => {
            dayCache.setPosition(dayScope, cacheAccount, 'transcript', { top: 0, left: 0 })
            seekWindow.clear()
          }}>{tr('回到当天开头')}</button>
      </div>
      {seeked.error !== '' && <div role="alert" style={{ ...styles.error, margin: '8px 12px 0' }}>{seeked.error} <button type="button" style={{ border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', marginLeft: 8 }} onClick={seekWindow.retry}>{tr('重试')}</button></div>}
      {renderSeekEdge('before')}
      <ul style={{ ...styles.transcriptList, paddingTop: 0 }}>{items.map((item, index) => {
        const selected = selectedTimelineMillis !== undefined && selectedTimelineMillis >= item.startAtMillis && selectedTimelineMillis < item.endAtMillis
        const focused = item.itemId === seeked.focusItemId
        const visual = item.originKey ? originVisuals.byKey.get(item.originKey) : undefined
        const showDivider = showInlineOriginMarkers && visual !== undefined && isOriginTransitionBoundary(items, index)
        return <Fragment key={item.itemId}>
          {showDivider && <RecordingOriginTransitionDivider label={visual.pillLabel} />}
          <ArkmeRecordingTranscriptRow
            item={item}
            originSlot={visual?.slot}
            originBadge={renderOriginBadge(item, visual)}
            stableLayout
            repeatedSpeaker={speakerFeedback?.itemId !== item.itemId && !showDivider && recordingTranscriptContinuesSpeaker(items[index - 1], item)}
            speakerUpdated={speakerFeedback?.itemId === item.itemId && speakerFeedback.visible}
            speakerEditing={editingSpeaker?.item.itemRef === item.itemRef}
            readOnly={item.playable !== undefined && !item.itemRef}
            isPlaying={playback.isPlaying && playback.activeItemRef === recordingItemPlaybackRef(item)}
            isPlaybackActive={!!recordingItemPlaybackRef(item) && playback.activeItemRef === recordingItemPlaybackRef(item)}
            playbackLoading={playback.isLoading && playback.activeItemRef === recordingItemPlaybackRef(item)}
            onTogglePlayback={() => { void playback.toggle(item) }}
            selected={focused || selected}
            searchHighlighted={focused || entityItem?.itemId === item.itemId}
            selectionControl={selectionMode && !!item.itemRef && <input type="checkbox" aria-label={`选择录音片段 ${recordingTranscriptTimeLabel(item.startAtMillis)}`} checked={selectedForwardItems.some(candidate => candidate.itemId === item.itemId)} disabled={item.textEndOffset < item.textTotalLength} title={item.textEndOffset < item.textTotalLength ? '正文读取完整后可选择' : undefined} onClick={event => { event.stopPropagation() }} onChange={() => { toggleTranscriptSelection(item) }} />}
            {...(selectionMode && item.itemRef ? { onToggleSelection: () => { toggleTranscriptSelection(item) } } : {})}
            onContextMenu={event => transcriptInteraction.contextMenu(interactionRows[index]!, event)}
            text={transcriptInteraction.renderText(interactionRows[index]!, value => <RecordingTranscriptText text={value} matches={matchesByItem.get(item.itemId) ?? []} activeIndex={activeMatchIndex} entityRanges={transcriptInteraction.text(interactionRows[index]!) === item.text ? entityUnderlinesByItem.get(item.itemId) ?? [] : []} onEntityClick={openTranscriptEntity} {...(transcriptInteraction.text(interactionRows[index]!) === item.text && entityItem?.itemId === item.itemId && entityTarget ? { entityRange: { ...entityTarget, ...(focusedEntity ? { entityKey: focusedEntity.key, name: focusedEntity.name } : {}) } } : {})} />)}
            onEditSpeaker={event => openTranscriptSpeaker(item, event)}
            onSelect={() => {
              tour.finish(false)
              if (!recordingItemPlaybackRef(item)) return
              if (playback.activeItemRef === recordingItemPlaybackRef(item)) { if (!playback.isPlaying && !playback.isLoading) void playback.toggle(item) }
              else void playback.playItem(item)
            }}
          />
        </Fragment>
      })}</ul>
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
      <ul style={styles.transcriptList}>{section.items.map((item, index) => {
        const selected = selectedTimelineMillis !== undefined && selectedTimelineMillis >= item.startAtMillis && selectedTimelineMillis < item.endAtMillis
        const visual = item.originKey ? originVisuals.byKey.get(item.originKey) : undefined
        const showDivider = showInlineOriginMarkers && visual !== undefined && isOriginTransitionBoundary(section.items, index)
        return <Fragment key={item.itemId}>
          {showDivider && <RecordingOriginTransitionDivider label={visual.pillLabel} />}
          <ArkmeRecordingTranscriptRow
            item={item}
            originSlot={visual?.slot}
            originBadge={renderOriginBadge(item, visual)}
            repeatedSpeaker={speakerFeedback?.itemId !== item.itemId && !showDivider && recordingTranscriptContinuesSpeaker(section.items[index - 1], item)}
            speakerUpdated={speakerFeedback?.itemId === item.itemId && speakerFeedback.visible}
            speakerEditing={editingSpeaker?.item.itemRef === item.itemRef}
            readOnly={item.playable !== undefined && !item.itemRef}
            isPlaying={playback.isPlaying && playback.activeItemRef === recordingItemPlaybackRef(item)}
            isPlaybackActive={!!recordingItemPlaybackRef(item) && playback.activeItemRef === recordingItemPlaybackRef(item)}
            playbackLoading={playback.isLoading && playback.activeItemRef === recordingItemPlaybackRef(item)}
            onTogglePlayback={() => { void playback.toggle(item) }}
            selected={preciseItem?.itemId === item.itemId || selected}
            searchHighlighted={preciseItem?.itemId === item.itemId || entityItem?.itemId === item.itemId}
            selectionControl={selectionMode && !!item.itemRef && <input type="checkbox" aria-label={`选择录音片段 ${recordingTranscriptTimeLabel(item.startAtMillis)}`} checked={selectedForwardItems.some(selected => selected.itemId === item.itemId)} disabled={item.textEndOffset < item.textTotalLength} title={item.textEndOffset < item.textTotalLength ? '正文读取完整后可选择' : undefined} onClick={event => { event.stopPropagation() }} onChange={() => { toggleTranscriptSelection(item) }} />}
            {...(selectionMode && item.itemRef ? { onToggleSelection: () => { toggleTranscriptSelection(item) } } : {})}
            onContextMenu={event => transcriptInteraction.contextMenu(interactionRows[index]!, event)}
            text={transcriptInteraction.renderText(interactionRows[index]!, value => <RecordingTranscriptText text={value} matches={matchesByItem.get(item.itemId) ?? []} activeIndex={activeMatchIndex} entityRanges={transcriptInteraction.text(interactionRows[index]!) === item.text ? entityUnderlinesByItem.get(item.itemId) ?? [] : []} onEntityClick={openTranscriptEntity} {...(transcriptInteraction.text(interactionRows[index]!) === item.text && entityItem?.itemId === item.itemId && entityTarget ? { entityRange: { ...entityTarget, ...(focusedEntity ? { entityKey: focusedEntity.key, name: focusedEntity.name } : {}) } } : {})} />)}
            onEditSpeaker={event => openTranscriptSpeaker(item, event)}
            onSelect={() => {
              tour.finish(false)
              if (!recordingItemPlaybackRef(item)) return
              if (playback.activeItemRef === recordingItemPlaybackRef(item)) { if (!playback.isPlaying && !playback.isLoading) void playback.toggle(item) }
              else void playback.playItem(item)
            }}
          />
        </Fragment>
      })}</ul>{activePages.updating && <div role="status">{tr('录音内容正在更新，稍后自动继续加载')}</div>}{activePages.error !== '' && activeOriginRefreshError === null && !originFilterLoading && <div role="alert" style={{ ...styles.error, margin: '8px 12px 0' }}>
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

  // Notification reads never imply generation or silently select a different result.
  const renderNotificationVersionState = (kind: 'summary' | 'timeline', selectedId: string, onChange: (id: string) => void) => {
    const requestedId = ui.recordingTarget?.[kind]?.versionId
    if (!exactTargetActive || !ui.recordingTarget?.window || !requestedId || (selectedId && selectedId !== requestedId)) return null
    if (!exactTargetVersion) return <SectionState section={undefined} loading kind={kind} />
    if (exactTargetVersion.version) return null
    const alternatives = (day?.[kind].items ?? []).filter(item => item.selectable && item.id !== requestedId)
    const message = exactTargetVersion.error !== undefined
      ? tr(kind === 'summary' ? '读取总结失败：{v0}' : '读取时间轴失败：{v0}', { v0: exactTargetVersion.error })
      : tr(kind === 'summary' ? '当前账号下未找到该总结版本。' : '当前账号下未找到该时间轴版本。')
    return <>
      <div role={exactTargetVersion.error !== undefined ? 'alert' : 'status'} style={exactTargetVersion.error !== undefined ? styles.error : styles.status}>
        {message} <button type="button" style={{ color: 'inherit', background: 'transparent', border: 0, cursor: 'pointer', textDecoration: 'underline' }} onClick={() => { setExactVersion(undefined); setExactVersionReadRevision(value => value + 1) }}>{tr('重新读取')}</button>
      </div>
      {alternatives.length > 0 && <div style={styles.versionBar}>
        <span style={styles.versionLabel}>{tr('历史版本：')}</span>
        <RecordingAnalysisDropdown ariaLabel={`切换${kind === 'summary' ? tr('总结') : tr('时间轴')}版本`} value={requestedId}
          options={[{ value: requestedId, label: tr('选择其他版本') }, ...alternatives.map(item => ({ value: item.id, label: versionLabel(item) }))]}
          width={320} variant="version" onChange={onChange} />
      </div>}
    </>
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
    if (content === '') { setExportNotice('当前无内容可导出'); return }
    setExportNotice('')
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${activeTab}_${dateKey(selectedDate)}.txt`; anchor.click(); URL.revokeObjectURL(url)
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
    <style data-arkme-recording-transcript-interactions>{`
      .arkme-recording-transcript-duration { position: absolute; right: 0; top: 0; width: max-content; visibility: hidden; }
      .arkme-recording-transcript-row:hover .arkme-recording-transcript-timestamp,
      .arkme-recording-transcript-row:focus-within .arkme-recording-transcript-timestamp { visibility: hidden; }
      .arkme-recording-transcript-row:hover .arkme-recording-transcript-duration,
      .arkme-recording-transcript-row:focus-within .arkme-recording-transcript-duration { visibility: visible; }
      .arkme-recording-transcript-playing { display: inline-flex; vertical-align: middle; align-items: center; justify-content: center; gap: 2px; margin-left: 4px; width: 12px; height: 12px; color: ${colors.accent}; }
      .arkme-recording-transcript-playing > span { width: 2px; height: 10px; border-radius: 1px; background: currentColor; animation: arkme-transcript-playing 800ms ease-in-out infinite alternate; }
      .arkme-recording-transcript-playing > span:nth-child(2) { animation-delay: -400ms; }
      .arkme-recording-transcript-playing > span:nth-child(3) { animation-delay: -200ms; }
      @keyframes arkme-transcript-playing { from { transform: scaleY(.3); } to { transform: scaleY(1); } }
      @media (prefers-reduced-motion: reduce) { .arkme-recording-transcript-playing > span { animation: none; } }
      .arkme-recording-transcript-speaker:hover { background: ${colors.hover} !important; }
      .arkme-recording-transcript-speaker:focus-visible { background: ${colors.hover} !important; outline: 2px solid ${colors.accent}; outline-offset: 1px; }
      .arkme-recording-transcript-speaker[data-recording-speaker-repeated="true"] { opacity: 0; }
      .arkme-recording-transcript-speaker[data-recording-speaker-repeated="true"]:hover,
      .arkme-recording-transcript-speaker[data-recording-speaker-repeated="true"]:focus-visible,
      .arkme-recording-transcript-speaker[data-recording-speaker-repeated="true"][aria-expanded="true"] { opacity: 1; }
      .arkme-recording-transcript-edit { opacity: 0; pointer-events: none; }
      .arkme-recording-transcript-speaker:hover .arkme-recording-transcript-edit,
      .arkme-recording-transcript-speaker:focus-visible .arkme-recording-transcript-edit,
      .arkme-recording-transcript-speaker[aria-expanded="true"] .arkme-recording-transcript-edit { opacity: 1; pointer-events: auto; }
      .arkme-recording-origin-badge { opacity: 0.72; transition: opacity 120ms ease; }
      .arkme-recording-transcript-row:hover .arkme-recording-origin-badge,
      .arkme-recording-transcript-row:focus-within .arkme-recording-origin-badge,
      .arkme-recording-origin-badge[aria-expanded="true"] { opacity: 1; }
      .arkme-origin-solo-btn {
        max-width: 0;
        margin-left: 0;
        padding: 0;
        border: 0 solid ${arkmeTheme.border};
        overflow: hidden;
        opacity: 0;
        pointer-events: none;
        transition: opacity 120ms ease, max-width 140ms ease, padding 140ms ease, margin-left 140ms ease;
      }
      .arkme-origin-chip-wrap:hover .arkme-origin-solo-btn,
      .arkme-origin-chip-wrap:focus-within .arkme-origin-solo-btn {
        max-width: 56px;
        margin-left: 2px;
        padding: 0 5px;
        border-width: 1px;
        opacity: 1;
        pointer-events: auto;
      }
      .arkme-origin-popover-btn:hover { background: ${colors.hover} !important; }
      [data-hovered-origin] .arkme-recording-transcript-row[data-origin-slot],
      [data-hovered-origin] [data-recording-timeline-origin] { transition: opacity 120ms ease; }
      @media (hover: none) {
        .arkme-recording-transcript-speaker[data-recording-speaker-repeated="true"] { opacity: 1; }
        .arkme-recording-origin-badge { opacity: 1; }
        .arkme-origin-solo-btn { max-width: 56px; margin-left: 2px; padding: 0 5px; border-width: 1px; opacity: 1; pointer-events: auto; }
      }
    `}</style>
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
        <LocalRecorderEntry style={styles.calendarActionButton} accountKey={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : undefined} mediaPath={recordingMediaPath} onShowImports={() => onOpenRecordingImport(selectedDate.getTime())} />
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
      {!selectionMode && <div style={styles.dayTimeline} data-recording-day-overview>{workbenchEnabled && <RecordingTranscriptTimeline key={dayScope} transcriptRoot={transcriptRootRef} readingItems={visibleTranscriptItems} followTranscript={active && activeTab === 'transcript' && !tour.sample && !dayLoading} onNavigateAtMillis={navigateTranscript} arrangementEntry={!tour.sample && <RecordingDayArrangements dateStamp={selectedDate.getTime()} timeZone={timeZone} accountScope={auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : ''} active={active && ui.mode === 'recordings' && !dayLoading} refreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}`} />} items={overview.value?.items ?? (activeOriginKeys === null ? transcriptItems : rawTranscriptItems)} coverage={coverage} visibleOriginKeys={showOriginIndicators ? activeOriginKeys : null} {...(showOriginIndicators ? { originSlotByKey, originVisualByKey: originVisuals.byKey } : {})} dailyMetrics={displayedMetrics} metricsLoading={!parts?.metrics && !day?.metrics && dayLoading} textCountLoading={dayLoading || (!!day?.transcript.nextCursor && !overview.value)} coverageState={dayCoverage?.state ?? 'partial'} dayStartMillis={dayWindow?.dateStamp ?? selectedDate.getTime()} {...(dayWindow ? { dayEndMillis: dayWindow.endStamp } : {})} loading={dayLoading || (overview.loading && !overview.value)} emptyState={emptyDay} onEditSpeaker={(item, anchor) => { void openOverviewSpeaker(item, anchor, false) }} onReviewSpeaker={(item, anchor) => { void openOverviewSpeaker(item, anchor, true) }} onImportAudio={() => { tour.finish(false); onOpenRecordingImport(selectedDate.getTime()) }} {...(selectedTimelineMillis === undefined ? {} : { playheadMillis: selectedTimelineMillis })} isPlaying={playback.isPlaying} hasActivePlayback={!!playback.activeItemRef} playbackLoading={playback.isLoading} onSelectAtMillis={value => { tour.finish(false); void navigateTranscript(value, true) }} onTogglePlayback={() => { tour.finish(false); if (playback.activeItemRef || playback.isLoading) void playback.toggle(); else { const targetMillis = selectedTimelineMillis ?? visibleTranscriptItems[0]?.startAtMillis; if (targetMillis !== undefined) void selectTranscriptTime(targetMillis, true) } }} />}{workbenchEnabled && playback.isLoading && <div role="status" style={{ color: colors.secondary, fontSize: 12 }}>{tr("录音加载中…")}</div>}{workbenchEnabled && playback.error !== '' && <div style={styles.error} role="alert">{playback.error}</div>}
      <div style={styles.overviewNotices} data-recording-overview-notices>
      {!tour.sample && (overview.loading || overview.staleUpdating) && !dayLoading && <div role="status" style={styles.overviewStatus}><CircleNotch size={12} className="arkme-icon-spin" aria-hidden />{tr(overview.staleUpdating ? '转写持续更新中，正在同步最新内容…' : '正在读取全天时间轴与说话人…')}</div>}
      {!tour.sample && !overview.error && overview.staleNotice && <div role="status" style={styles.overviewStatus}>{tr(overview.staleNotice)} <button type="button" onClick={() => { overview.prepareManualSync(); pendingStaleOverviewSyncRef.current = { scope: dayScope, token: ++staleOverviewSyncSeqRef.current }; setTranscriptSyncRevision(value => value + 1) }}>{tr('重新读取全天概览')}</button></div>}
      {!tour.sample && overview.error && <div role="alert" style={styles.error}>{tr('全天概览读取失败：{v0}', { v0: overview.error })} <button type="button" onClick={() => setDayRetryRevision(value => value + 1)}>{tr('重新读取全天概览')}</button></div>}
      {overviewSpeakerLoading && <div role="status" style={styles.overviewStatus}>{tr('正在读取说话人片段…')}</div>}
      </div></div>}
      {tour.sample ? <RecordingTourSample tab={sampleTab} onTab={setSampleTab} /> : (() => {
        const showOriginBar = showOriginIndicators && originDisplayMode === 'multi' && (activeTab === 'transcript' || activeTab === 'files')
        const showWatchNoticeBar = activeTab === 'transcript' && !dayLoading && !awaitingServerOriginFilter && watchNotices.length > 0
        const analysisGridRows = `${showOriginBar ? '32px auto ' : '32px '}${showWatchNoticeBar ? 'auto ' : ''}minmax(0,1fr)${activeTab === 'transcript' && selectionMode ? ' minmax(72px, auto)' : ''}`
        return <div style={{ position: 'relative', display: 'flex', minHeight: 0, minWidth: 0 }}><div style={{ ...styles.analysis, flex: 1, minWidth: 0, gridTemplateRows: analysisGridRows }}><nav style={styles.tabs} aria-label={tr("录音内容")}><span style={{ ...styles.tabList, flex: 1, minWidth: 0, overflowX: 'auto' }}>{([['transcript', '转写'], ['summary', '总结'], ['timeline', '时间轴'], ['files', '音频文件']] as const).filter(([id]) => id !== 'files' || workbenchEnabled).map(([id, label]) => <span key={id} style={{ ...styles.tabSlot, width: id === 'files' ? 'auto' : 100, minWidth: 80 }}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.tab, ...(activeTab === id ? styles.tabActive : {}) }} aria-current={activeTab === id ? 'page' : undefined} onClick={() => { setActiveTab(id); setSelectionMode(false); setEditingSpeaker(undefined); setExportNotice('') }}>{id === 'files' ? <FileAudio size={14} aria-hidden /> : <RecordingDesktopIcon name={id} size={14} />}{label}{id === 'files' && audioFileCount?.dateStamp === selectedDate.getTime() && (audioFileCount.count > 0 || audioFileCount.complete) && <span aria-label={tr(audioFileCount.complete ? '共 {v0} 个文件' : '已找到 {v0} 个文件', { v0: String(audioFileCount.count) })} title={tr(audioFileCount.complete ? '共 {v0} 个文件' : '已找到 {v0} 个文件', { v0: String(audioFileCount.count) })} style={{ marginLeft: 2, fontSize: 11, fontWeight: 400, color: colors.tertiary, fontVariantNumeric: 'tabular-nums' }}>{audioFileCount.count}{!audioFileCount.complete && '+'}</span>}{id === 'files' && audioFileCount?.loading && <CircleNotch size={12} className="arkme-icon-spin" aria-label={tr('正在查找音频文件…')} />}{activeTab === id && <span style={styles.tabIndicator} />}</button></span>)}</span>{(dayOrigins?.length ?? 0) > 0 && (activeTab === 'transcript' || activeTab === 'files') && <Tooltip label={tr(showOriginIndicators ? '隐藏来源标识' : '显示来源标识')} side="bottom" delayMs={200}>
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
        />}{showWatchNoticeBar && renderWatchNoticeStrip()}<div style={{ ...styles.analysisBody, ...((located || seeked) ? { gridTemplateRows: 'auto minmax(0,1fr)' } : analysisFooter ? { gridTemplateRows: 'minmax(0,1fr) auto' } : {}) }}>{activeTab === 'transcript' && <div role="group" aria-label={tr('转写操作')}
        style={(located || seeked) ? { ...styles.transcriptToolbar, position: 'relative', top: 'auto', right: 'auto', justifySelf: 'end', margin: '8px 12px 0' } : styles.transcriptToolbar}>
        {showTranscriptVersions && !!transcriptVersions.list?.versions.length && <Tooltip label={tr('历史')} side="bottom" delayMs={200}>
          <button data-arkme-feedback="neutral" type="button" aria-label={tr('查看转写历史')} aria-haspopup="dialog" aria-expanded={historyOpen}
            style={styles.actionButton} onClick={() => { playback.stop(); setHistoryScope(dayScope) }}><ClockCounterClockwise size={18} /></button>
        </Tooltip>}
        <RecordingTranscriptSearch key={selectedDate.getTime()} query={transcriptSearch}
          pending={searchingDay && !daySearchComplete && !activePages.error && !transcriptInteraction.error && !dayError}
          incomplete={searchingDay && !daySearchComplete && !!(activePages.error || transcriptInteraction.error || dayError)}
          position={searchPosition} count={hits.length}
          onChange={value => { location.clearCandidate(); if (value.trim() !== '') { seekWindow.clear(); setSearchScrollIntent(v => v + 1) } setTranscriptSearch(value); setSelectedSearchHit(undefined) }}
          onFind={() => moveSearch(hits[0])}
          onPrevious={() => moveSearch(hits[(searchPosition + hits.length - 2) % hits.length])}
          onNext={() => moveSearch(hits[searchPosition % hits.length])} />
        <span style={styles.actionCluster}>
          {workbenchEnabled && <>
            <RecordingComparisonMenu key={`${entityAccount}:${selectedDate.getTime()}`} dateStamp={selectedDate.getTime()} active={active && ui.mode === 'recordings'} refreshRevision={`${recordingRefreshRevision}:${fileRefreshRevision}:${day?.transcript.viewRef ?? ""}:${day?.transcript.processingCount ?? 0}`}
              disabled={dayLoading || comparisonLoading} busy={comparisonLoading}
              buttonStyle={styles.actionButton} mediaPath={recordingMediaPath} onDoubao={() => { void openComparison() }} onOpenResult={playback.stop} />
            {!selectionMode && <Tooltip label={tr('实体')} side="bottom" delayMs={200}>
              <button data-arkme-feedback="neutral" type="button" aria-label={tr('查看录音实体')} aria-expanded={entities.open} disabled={dayLoading}
                style={{ ...styles.actionButton, ...(entities.open ? { background: colors.subtle, color: colors.text } : {}) }}
                data-recording-entity-trigger onClick={() => { setSpeechScope(''); setEntityReveal(undefined); entities.setOpen(!entities.open) }}><RecordingDesktopIcon name="entities" size={18} /></button>
            </Tooltip>}
          </>}
          {workbenchEnabled && !tour.sample && <Tooltip label={tr('我的说话统计')} side="bottom" delayMs={200}>
            <button data-arkme-feedback="neutral" type="button" aria-label={tr('我的说话统计')} aria-expanded={speechScope === entities.scope}
              style={{ ...styles.actionButton, ...(speechScope === entities.scope ? { background: colors.subtle, color: colors.text } : {}) }}
              onClick={() => { entities.setOpen(false); setSpeechScope(speechScope === entities.scope ? '' : entities.scope) }}><ChartBar size={18} aria-hidden /></button>
          </Tooltip>}
        </span>
        <RecordingTranscriptExportButton pending={transcriptExport.pending}
          error={transcriptExport.error}
          loadedCount={transcriptItems.length}
          style={styles.actionButton} onExport={downloadCurrent} />
      </div>}{activeTab === 'transcript' && speakerFeedback?.visible && <div role="status" aria-live="polite" data-recording-speaker-feedback style={{ position: 'absolute', right: 18, bottom: 12, zIndex: 3, maxWidth: 'calc(100% - 36px)', padding: '8px 12px', border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.base, color: colors.text, boxShadow: '0 2px 8px rgba(0,0,0,.08)', fontSize: 12, pointerEvents: 'none' }}>{speakerFeedback.message}</div>}{dayRefreshError && day && <div role="status" title={dayRefreshError} style={{ position: 'absolute', bottom: 12, right: 18, zIndex: 3, padding: '6px 10px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.base, color: colors.secondary, fontSize: 12 }}>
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
