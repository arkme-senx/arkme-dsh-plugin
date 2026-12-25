// PARITY_SPEC: docs/feature-parity/recording-import-time-zone.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { RecordingUtcOffsetChoice } from './RecordingUtcOffsetChoice.js'
import { RecordingTimeZoneInput } from './RecordingTimeZoneInput.js'
import { recordingBatchOffset } from '../../recording-time.js'
import { createRecordingTimeContext, recordingContextInstant, recordingFileNameInstant, recordingFileNameWallClock, recordingImportTimeError, recordingTimeZone, validRecordingTimeContext, recordingWallClockValue, parseRecordingWallClock, type RecordingImportTimeContext } from '../../recording-import-time.js'
// PARITY_SPEC: docs/feature-parity/desktop-preferences-and-upload-directory.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/recording-import-time.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { registerImportManifest } from './recording-import-registration.js'
import { RecordingImportQueue } from '../../recording-import-queue.js'
import { recordingCalendarDate, recordingCivilKey, getArkmeEffectiveTimeZone, useArkmeDisplayTimeZone, useArkmeEffectiveTimeZone } from '../display-time-zone.js'
import { recordingAudioDurationLabel } from './recording-audio-duration.js'
import { recordingDisplayName } from './recording-display-name.js'
import { recordingFileExpectedBytes, recordingTaskStatusLabel } from './recording-day-files.js'
import { ArkmeCloseButton } from '../ArkmeCloseButton.js'
import { recordingStrategy, type RecordingStrategy } from '../../recording-strategy-contract.js'
import { recordingImportBatchID, type RecordingImportBatch } from '../../recording-workflow-contract.js'
import { arkmeUi } from '../ui-controller.js'
import { tr } from '../locale.js'
import { ArkmeLocalDateTimeInput, parseArkmeLocalDateTime } from '../ArkmeLocalDateTimeInput.js'
import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { UploadSimple } from '@phosphor-icons/react/dist/icons/UploadSimple'
import { Info } from '@phosphor-icons/react/dist/icons/Info'
import { WarningCircle } from '@phosphor-icons/react/dist/icons/WarningCircle'
import { X } from '@phosphor-icons/react/dist/icons/X'
import {
  isRecordingInstantOnOrAfterUnixEpoch,
} from '../../recording-time.js'
import type {
  PublicRecordingImportHistoryItem,
  PublicRecordingImportHistoryPage,
  PublicRecordingImportJob,
  PublicRecordingImportOwnerTask,
  PublicRecordingImportCurrentSnapshot,
  PublicRecordingImportProgress,
  PublicRecordingImportProgressRow,
  RecordingImportDisplayStatus,
} from '../../recording-import-shared.js'
import { recordingImportFileNameKey } from '../../recording-import-shared.js'
import { MAX_RECORDING_SOURCE_TAG_RUNES, sanitizeRecordingSourceTagInput } from '../../recording-origin-shared.js'
import { callArkme, lookupArkmeRecordingImport, uploadArkmeRecording, type RecordingImportSnapshot } from '../api.js'
import { arkmeTheme } from '../arkme-theme.js'
import { registerNativeRecordingFile, type ArkmeRecordingSelection } from './recording-import-selection.js'
import { createImportJournal, desktopImportBridge, ImportFileAccessError, importFilePlaceholder, ownImportQueue, resolveImportFile, type ImportJournal, type ImportQueueRecord, type ImportFileSource, type RecordingFileHandle } from './recording-import-journal.js'
import { RecordingFilePicker, recordingPickerStack } from './recording-file-picker.js'
import { RecordingImportPreparationQueue } from './recording-import-preparation.js'

type Ownership = 'self' | 'other'

interface StagedRecording {
  id: string
  file: File
  source?: ImportFileSource
  submission?: string
  needsAccess?: boolean
  selected: boolean
  validating: boolean
  preparing?: boolean
  selection?: ArkmeRecordingSelection
  startAt: string
  timeContext?: RecordingImportTimeContext
  timeZoneEditing?: boolean
  strategy?: RecordingStrategy
  sourceTag?: string
  ownership: Ownership
  submitting: boolean
  batch?: RecordingImportBatch
  uploadStartedAtMillis?: number
  uploadedBytes?: number
  error: string
}

type ImportTask = RecordingImportSnapshot | PublicRecordingImportHistoryItem

type OwnershipChange =
  | { kind: 'staged'; id: string; ownership: Ownership }
  | { kind: 'owner'; sessionRef: string; ownership: Ownership; history: boolean }

type ImportDeletion =
  | { kind: 'job'; job: PublicRecordingImportJob }
  | { kind: 'owner'; task: PublicRecordingImportOwnerTask | PublicRecordingImportHistoryItem; history: boolean }

type OwnerMutationIntent =
  | { kind: 'start'; sessionRef: string; startAtMillis: number; timeZone: string }
  | { kind: 'ownership'; sessionRef: string; ownership: Ownership }
  | { kind: 'delete'; sessionRef: string }

interface HistoryState {
  toMillis: number
  items: PublicRecordingImportHistoryItem[]
  total?: number
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  error: string
  retryReset: boolean
}

type ProcessingDetailsStatus = 'pending' | 'processing' | 'completed' | 'partial' | 'failed' | 'unavailable'

interface ProcessingDetailsRow {
  key: string
  phaseLabel: string
  modelTooltip?: string
  status: ProcessingDetailsStatus
  statusLabel?: string
  startedAtMillis: number
  endedAtMillis: number
  durationMillis: number
  modelDurationMillis: number
  modelDurationVisible: boolean
  relationLabel: string
  relationTooltip?: string
}

interface ProcessingDetailsSource {
  key: string
  displayName: string
  durationMillis: number
  rows: ProcessingDetailsRow[]
  ownerClock?: Pick<PublicRecordingImportProgress, 'serverNowMillis' | 'observedAtMillis'>
  userStartedAtMillis?: number
}

interface BrowserUploadPresentationTiming {
  startedAtMillis: number
  acceptedAtMillis: number
}

const desktop = {
  background: arkmeTheme.base, surface: arkmeTheme.layer2, hover: arkmeTheme.hover, selected: arkmeTheme.active,
  border: arkmeTheme.border, text: arkmeTheme.text, secondary: arkmeTheme.secondary,
  tertiary: arkmeTheme.tertiary, danger: arkmeTheme.danger,
}

const processingPopoverMetrics = {
  maxWidth: 680,
  minWidth: 320,
  viewportInset: 16,
  gap: 8,
  radius: 10,
  titleHeight: 36,
  headerHeight: 32,
  rowHeight: 38,
  emptyHeight: 54,
} as const

const importColumns = '38px minmax(280px,1fr) 60px 66px 94px 102px 66px 40px'

const styles: Record<string, CSSProperties> = {
  trigger: { position: 'relative', overflow: 'hidden', width: 156, flexShrink: 0, boxSizing: 'border-box', minHeight: 36, padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, whiteSpace: 'nowrap', border: `1px solid ${desktop.border}`, borderRadius: 8, background: desktop.background, color: desktop.text, cursor: 'pointer', fontSize: 14, fontWeight: 500 },
  triggerProgress: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 2, background: arkmeTheme.subtle },
  triggerProgressValue: { display: 'block', width: '33%', height: '100%', background: arkmeTheme.accent },
  backgroundNotice: { position: 'fixed', left: '50%', bottom: 32, zIndex: 95, transform: 'translateX(-50%)', width: 'max-content', maxWidth: 'calc(100vw - 48px)', boxSizing: 'border-box', padding: '10px 16px', borderRadius: 8, background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction, boxShadow: arkmeTheme.shadow, fontSize: 13, lineHeight: '20px', textAlign: 'center', pointerEvents: 'none' },
  dialog: { width: 'min(780px,calc(100vw - 32px))', maxWidth: 780, maxHeight: 'calc(100vh - 48px)', padding: 0, border: 0, outline: 'none', borderRadius: 12, background: desktop.background, color: desktop.text, boxShadow: '0 16px 48px rgba(0,0,0,.18)', overflow: 'hidden' },
  header: { height: 60, padding: '0 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  title: { margin: 0, fontSize: 18, lineHeight: '28px', fontWeight: 500 },
  historyTitle: { margin: 0, color: desktop.text, fontSize: 20, lineHeight: '28px', fontWeight: 600 },
  historyTotal: { color: desktop.secondary, fontSize: 16, lineHeight: '24px', fontWeight: 500 },
  iconButton: { width: 28, height: 28, padding: 0, display: 'grid', placeItems: 'center', border: 0, borderRadius: 4, background: 'transparent', color: desktop.secondary, cursor: 'pointer' },
  uploadHeader: { height: 52, padding: '0 16px' },
  titleGroup: { display: 'flex', alignItems: 'center', gap: 4 },
  infoAnchor: { position: 'relative', display: 'inline-flex', zIndex: 2 },
  infoTooltip: { position: 'absolute', top: '100%', left: 0, boxSizing: 'border-box', width: 'min(340px, calc(100vw - 145px))', padding: '8px 10px', borderRadius: 6, background: desktop.text, color: desktop.background, boxShadow: arkmeTheme.shadow, fontSize: 12, lineHeight: '18px' },
  body: { display: 'flex', flexDirection: 'column', maxHeight: 'calc(100dvh - 100px)', paddingBottom: 8, boxSizing: 'border-box', overflow: 'auto' },
  dropzone: { position: 'relative', flex: 'none', margin: '0 16px', display: 'flex', alignItems: 'center', gap: 8, paddingRight: 12, border: `1px solid ${desktop.border}`, borderRadius: 8 },
  chooseFiles: { flex: '1 1 auto', minWidth: 0, minHeight: 64, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '8px 12px', border: 0, borderRadius: 8, background: 'transparent', color: desktop.text, font: 'inherit', textAlign: 'center', cursor: 'pointer' },
  dropCopy: { display: 'grid', justifyItems: 'center', gap: 2, fontSize: 13, lineHeight: '18px' },
  hint: { color: desktop.tertiary, fontSize: 11 },
  dragOverlay: { position: 'absolute', inset: 1, display: 'grid', placeItems: 'center', borderRadius: 7, background: 'rgba(23,25,28,.82)', color: desktop.background, fontSize: 18, fontWeight: 600, pointerEvents: 'none' },
  tableViewport: { width: '100%', minHeight: 0, overflow: 'auto' },
  table: { width: '100%', minWidth: 746, fontSize: 12 },
  tableHeader: { position: 'sticky', top: 0, zIndex: 1, height: 32, display: 'grid', gridTemplateColumns: importColumns, alignItems: 'center', background: desktop.background, color: desktop.tertiary, borderBottom: `1px solid ${desktop.border}`, fontWeight: 500 },
  fileHeader: { display: 'flex', alignItems: 'center', gap: 8 },
  fileCount: { color: desktop.tertiary, fontSize: 11, fontWeight: 400, fontVariantNumeric: 'tabular-nums' },
  row: { minHeight: 54, padding: '2px 0', boxSizing: 'border-box', display: 'grid', gridTemplateColumns: importColumns, alignItems: 'center', borderBottom: `1px solid ${desktop.border}` },
  cellCenter: { display: 'grid', placeItems: 'center', textAlign: 'center', color: desktop.secondary },
  historyMetricCell: { padding: '0 6px', boxSizing: 'border-box', display: 'grid', placeItems: 'center', overflow: 'hidden', color: desktop.secondary, textAlign: 'center', whiteSpace: 'nowrap', fontSize: 12, fontVariantNumeric: 'tabular-nums' },
  fileCell: { minWidth: 0, padding: '3px 6px 3px 0', display: 'grid', gap: 2 },
  fileName: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: desktop.text, fontSize: 12, lineHeight: '15px' },
  timeEditor: { display: 'flex', alignItems: 'center', gap: 8, color: desktop.secondary, fontSize: 13 },
  timeInput: { height: 26, boxSizing: 'border-box', padding: '3px 6px', border: `1px solid ${desktop.border}`, borderRadius: 4, background: desktop.surface, color: desktop.secondary, font: 'inherit', fontSize: 11 },
  endTime: { minWidth: 72, height: 24, padding: '2px 6px', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: `1px solid ${desktop.border}`, borderRadius: 4, color: desktop.tertiary, fontSize: 11, fontVariantNumeric: 'tabular-nums' },
  ownership: { justifySelf: 'center', width: 90, height: 28, padding: 2, display: 'grid', gridTemplateColumns: '1fr 1fr', border: 0, borderRadius: 4, background: desktop.selected },
  ownershipButton: { border: 0, borderRadius: 3, background: 'transparent', color: desktop.tertiary, cursor: 'pointer', fontSize: 12 },
  ownershipSelected: { background: desktop.background, color: desktop.text, boxShadow: '0 1px 2px rgba(0,0,0,.08)' },
  status: { minWidth: 0, display: 'grid', placeItems: 'center', gap: 2, color: desktop.secondary, fontSize: 12, lineHeight: '18px', fontWeight: 500, textAlign: 'center' },
  statusLabel: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  progress: { width: 38, height: 4, overflow: 'hidden', borderRadius: 8, background: arkmeTheme.subtle },
  progressValue: { height: 4, borderRadius: 8, background: desktop.text },
  historyButton: { height: 28, padding: '0 8px', display: 'inline-flex', alignItems: 'center', gap: 2, border: 0, borderRadius: 4, background: 'transparent', color: desktop.secondary, cursor: 'pointer', fontSize: 13, lineHeight: '20px' },
  durationButton: { minWidth: 48, minHeight: 28, padding: '0 6px', border: 0, borderRadius: 4, background: 'transparent', color: desktop.secondary, cursor: 'pointer', fontSize: 12 },
  detailsPopover: { position: 'fixed', zIndex: 8, padding: 0, overflow: 'hidden', border: `1px solid ${desktop.border}`, borderRadius: processingPopoverMetrics.radius, background: desktop.surface, boxShadow: '0 8px 20px rgba(0,0,0,.18)', color: desktop.text },
  detailsTitle: { height: processingPopoverMetrics.titleHeight, padding: '0 4px 0 12px', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: desktop.text, fontSize: 12, lineHeight: '18px', fontWeight: 500 },
  detailsGrid: { display: 'grid', gridTemplateColumns: 'minmax(0,9fr) minmax(0,4fr) minmax(0,6fr) minmax(0,6fr) minmax(0,5fr) minmax(0,5fr) minmax(0,7fr)', columnGap: 4, padding: '6px', boxSizing: 'border-box', alignItems: 'center', fontSize: 11, lineHeight: '16px' },
  detailsHeader: { minHeight: processingPopoverMetrics.headerHeight, background: desktop.hover, color: desktop.tertiary, fontWeight: 500 },
  detailsRow: { minHeight: processingPopoverMetrics.rowHeight, color: desktop.secondary, borderBottom: `1px solid ${desktop.border}` },
  detailsCell: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'center' },
  detailsPhaseCell: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  detailsStatus: { minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, overflow: 'hidden', whiteSpace: 'nowrap' },
  detailsStatusDot: { width: 7, height: 7, flex: '0 0 auto', borderRadius: 999 },
  statusTooltip: { position: 'fixed', zIndex: 9, minWidth: 150, maxWidth: 260, padding: '9px 11px', border: `1px solid ${desktop.border}`, borderRadius: 6, background: desktop.text, color: desktop.background, boxShadow: '0 8px 24px rgba(0,0,0,.18)', fontSize: 11, lineHeight: '18px', whiteSpace: 'pre-line', pointerEvents: 'none' },
  historyDialog: { width: 'min(780px,calc(100vw - 32px))', height: 'min(560px,calc(100vh - 48px))', display: 'grid', gridTemplateRows: '60px minmax(0,1fr)', background: desktop.background },
  historyBody: { minHeight: 0, padding: '0 16px 12px', boxSizing: 'border-box', overflow: 'hidden' },
  historyTableViewport: { width: '100%', height: '100%', overflowX: 'auto' },
  historyTable: { width: '100%', minWidth: 748, height: '100%', display: 'grid', gridTemplateRows: '40px minmax(0,1fr)' },
  historyHeader: { height: 40, display: 'grid', gridTemplateColumns: 'minmax(328px,1fr) 60px 66px 98px 80px 72px 44px', alignItems: 'center', color: desktop.tertiary, borderBottom: `1px solid ${desktop.border}`, fontSize: 12 },
  historyList: { minHeight: 0, overflowY: 'auto' },
  historyRow: { minHeight: 70, padding: '5px 0', boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(328px,1fr) 60px 66px 98px 80px 72px 44px', alignItems: 'center', borderBottom: `1px solid ${desktop.border}` },
  error: { color: desktop.danger, fontSize: 11, lineHeight: '16px' },
  empty: { padding: '40px', display: 'grid', justifyItems: 'center', gap: 16, color: desktop.tertiary, fontSize: 14 },
  historyEmpty: { height: 488, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: desktop.secondary, fontSize: 14 },
  historyEmptyHint: { color: desktop.tertiary, fontSize: 12 },
  historyReady: { height: 488, display: 'flex', flexDirection: 'column' },
  historySync: { height: 32, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, color: desktop.tertiary, fontSize: 12 },
  historyLoadMore: { height: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', color: desktop.tertiary, fontSize: 12 },
  historySpinner: { width: 36, height: 36, boxSizing: 'border-box', border: `3px solid ${arkmeTheme.subtle}`, borderTopColor: arkmeTheme.accent, borderRadius: 999, animation: 'arkme-recording-history-spin .8s linear infinite' },
  historyTailSpinner: { width: 14, height: 14, boxSizing: 'border-box', border: `1.5px solid ${arkmeTheme.subtle}`, borderTopColor: arkmeTheme.accent, borderRadius: 999, animation: 'arkme-recording-history-spin .8s linear infinite' },
  checkbox: { width: 15, height: 15, margin: 0, accentColor: desktop.text, cursor: 'pointer' },
  headerActions: { display: 'flex', gap: 8 },
  queueMessage: { flex: 'none', margin: '4px 16px', fontSize: 12, color: desktop.secondary },
  srOnly: { position: 'absolute', width: 1, height: 1, padding: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
  secondaryButton: { minWidth: 72, height: 36, border: `1px solid ${desktop.border}`, borderRadius: 8, background: desktop.background, color: desktop.text, cursor: 'pointer', fontSize: 14 },
  primaryButton: { minWidth: 88, height: 40, padding: '0 16px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, border: `1px solid ${desktop.text}`, borderRadius: 8, background: desktop.text, color: desktop.background, cursor: 'pointer', fontSize: 14, fontWeight: 500 },
  modalBackdrop: { position: 'fixed', zIndex: 3, inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.28)' },
  confirmDialog: { width: 'min(420px,calc(100vw - 64px))', padding: '24px 28px 20px', boxSizing: 'border-box', borderRadius: 12, background: desktop.background, boxShadow: '0 16px 48px rgba(0,0,0,.2)' },
  duplicateDialog: { width: 'min(560px,calc(100vw - 64px))', maxHeight: 'calc(100vh - 64px)', padding: '24px 28px 20px', boxSizing: 'border-box', borderRadius: 12, background: desktop.background, boxShadow: '0 16px 48px rgba(0,0,0,.2)' },
  confirmTitle: { margin: 0, color: desktop.text, fontSize: 20, lineHeight: '28px', fontWeight: 600 },
  confirmCopy: { margin: '8px 0 24px', color: desktop.secondary, fontSize: 14, lineHeight: '20px' },
  duplicateFiles: { maxHeight: 220, margin: '0 0 24px', padding: '12px 16px', overflowY: 'auto', borderRadius: 8, background: desktop.surface, color: desktop.secondary, fontSize: 13, lineHeight: '22px' },
  confirmActions: { display: 'flex', justifyContent: 'flex-end', gap: 10 },
}

const activePhases = new Set<PublicRecordingImportJob['phase']>(['prepared', 'uploading', 'finalizing'])
const activeOwnerStatuses = new Set<RecordingImportDisplayStatus>([
  'preparing', 'uploading', 'accepted', 'processing', 'waiting',
  'speaker-waiting', 'speaker-recognizing', 'transcript-waiting', 'transcribing', 'unavailable',
])
const workflowHelp = '处理完成后将通知你，并自动更新对应日期的总结和时间轴。批次续传与自动整理期限为 30 天，通知保留 90 天；已有录音和整理结果不受影响。'
const workflowUnavailable = '录音仍可导入；完成通知与自动整理暂不可用。'

export function recordingImportLocalInputValue(date: Date, timeZone = getArkmeEffectiveTimeZone()): string {
  return recordingWallClockValue(date.getTime(), timeZone)
}

export function recordingImportStartFromFileName(fileName: string, fallbackStartAtMillis: number, timeZone?: string): number {
  const absolute = recordingFileNameInstant(fileName)
  if (absolute !== undefined) return absolute
  const clock = recordingFileNameWallClock(fileName)
  return clock === undefined ? fallbackStartAtMillis : timeZone ? parseRecordingWallClock(clock, timeZone) : NaN
}

function stagedStart(row: Pick<StagedRecording, 'startAt' | 'timeContext' | 'timeZoneEditing'>): number {
  return row.timeZoneEditing ? NaN : recordingContextInstant(row.startAt, row.timeContext)
}

export function recordingImportStartTimeError(startAtMillis: number): string {
  if (!Number.isSafeInteger(startAtMillis)) return '录音开始时间无效'
  if (!isRecordingInstantOnOrAfterUnixEpoch(startAtMillis)) return '仅支持1970年及以后的日期'
  return ''
}

export function hasRecordingImportCalendarChange(previous: readonly RecordingImportSnapshot[], next: readonly RecordingImportSnapshot[]): boolean {
  const previousOwnerTasks = new Set(previous.filter(item => !isLocalRecordingImport(item)).map(item => item.taskKey))
  if (next.filter(item => !isLocalRecordingImport(item)).some(item => !previousOwnerTasks.has(item.taskKey))) return true
  const nextOwnerTasks = new Set(next.filter(item => !isLocalRecordingImport(item)).map(item => item.taskKey))
  if (previous.filter(item => !isLocalRecordingImport(item)).some(item => !nextOwnerTasks.has(item.taskKey))) return true
  const nextLocalRefs = new Set(next.filter(isLocalRecordingImport).map(item => item.importRef))
  return previous.filter(isLocalRecordingImport)
    .some(item => activePhases.has(item.phase) && !nextLocalRefs.has(item.importRef))
}

function recordingImportItemsForSnapshot(
  previous: readonly RecordingImportSnapshot[],
  snapshot: PublicRecordingImportCurrentSnapshot,
): RecordingImportSnapshot[] {
  if (snapshot.owner.state === 'available') return snapshot.items
  const ownerTasks = new Map(previous.filter(item => !isLocalRecordingImport(item)).map(item => [item.taskKey, item]))
  for (const item of snapshot.items) {
    if (!isLocalRecordingImport(item)) ownerTasks.set(item.taskKey, item)
  }
  const currentLocal = snapshot.items.filter(isLocalRecordingImport)
  const currentRefs = new Set(currentLocal.map(item => item.importRef))
  const awaitingOwner = previous.filter(isLocalRecordingImport).filter(item => item.phase === 'accepted' && !currentRefs.has(item.importRef))
  return [
    ...currentLocal,
    ...awaitingOwner,
    ...ownerTasks.values(),
  ].sort((left, right) => right.createdAtMillis - left.createdAtMillis)
}

function isLocalRecordingImport(task: RecordingImportSnapshot): task is PublicRecordingImportJob {
  return task.kind === 'local'
}

function isLocalImportTask(task: ImportTask): task is PublicRecordingImportJob {
  return 'kind' in task && task.kind === 'local'
}

function hasActiveRecordingImportTasks(tasks: readonly RecordingImportSnapshot[]): boolean {
  return tasks.some(task => isLocalRecordingImport(task) ? activePhases.has(task.phase) || task.phase === 'accepted' : true)
}

function taskSessionRef(task: ImportTask): string | undefined {
  return isLocalImportTask(task) ? undefined : task.sessionRef
}

function taskAudioDuration(task: ImportTask): string {
  return recordingAudioDurationLabel(task.durationMillis, 'delivery' in task ? task.delivery : undefined)
}
function taskFileSize(task: ImportTask): string {
  const bytes = recordingFileExpectedBytes(task)
  return bytes === null ? '—' : fileSizeLabel(bytes)
}

function fileSizeLabel(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'] as const
  let value = Math.max(0, bytes)
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const raw = String(value)
  const fraction = raw.includes('.') ? raw.split('.')[1] ?? '' : ''
  const formatted = fraction === '' || Number(fraction) === 0
    ? String(Math.trunc(value))
    : fraction.length >= 2 ? value.toFixed(2) : raw
  return `${formatted}${units[unitIndex]}`
}

function recordingImportEndLabel(startAtMillis: number, durationMillis: number, timeZone = getArkmeEffectiveTimeZone()): string {
  if (!Number.isFinite(startAtMillis) || !Number.isFinite(durationMillis)) return '—'
  const start = recordingWallClockValue(startAtMillis, timeZone)
  const end = recordingWallClockValue(startAtMillis + Math.max(0, durationMillis), timeZone)
  const time = end.slice(11, 19)
  const dayDifference = Math.max(0, Math.round((Date.parse(end.slice(0, 10) + 'T00:00:00Z') - Date.parse(start.slice(0, 10) + 'T00:00:00Z')) / 86_400_000))
  return `${time}${dayDifference === 0 ? '' : ` +${String(dayDifference)}`}`
}

function taskStatusTitle(task: ImportTask): string {
  const label = tr(recordingTaskStatusLabel(task))
  const lines = [label]
  if (!('delivery' in task && task.delivery?.coverage === 'receiving')
    && 'progress' in task && typeof task.progress === 'number' && task.progress > 0 && task.progress < 1) {
    const pct = String(Math.round(task.progress * 100))
    const isOwnerProcessingProgress = 'sessionRef' in task && task.status === 'processing' && task.progress <= 0.95
    if (isOwnerProcessingProgress) {
      if (!label.includes(`${pct}%`)) lines.push(tr('处理进度 {v0}%', { v0: pct }))
    } else {
      lines.push(tr('上传进度：{v0}%', { v0: pct }))
    }
  }
  return lines.join('\n')
}

function progressStatusLabel(row: ProcessingDetailsRow): string {
  if (row.statusLabel !== undefined) return row.statusLabel
  switch (row.status) {
    case 'pending': return '未开始'
    case 'processing': return '处理中'
    case 'completed': return '已完成'
    case 'partial': return '部分完成'
    case 'failed': return '失败'
    case 'unavailable': return '暂无统计'
  }
}

function progressStatusColor(status: ProcessingDetailsStatus): string {
  switch (status) {
    case 'completed': return arkmeTheme.success
    case 'processing': return arkmeTheme.accent
    case 'partial': return arkmeTheme.warning
    case 'failed': return desktop.danger
    case 'pending':
    case 'unavailable': return desktop.tertiary
  }
}

function friendlyProgressModel(row: PublicRecordingImportProgressRow): string {
  const normalizedModel = row.model.toLowerCase().replaceAll('-', '')
  if (row.code === 'primary_transcript' && (normalizedModel.includes('sensevoice') || row.model === '')) return 'SenseVoice'
  if (row.code === 'enhancement_transcript' && (row.provider.toLowerCase() === 'doubao' || row.model === '')) return '豆包'
  return row.model.trim()
}

function progressPhaseLabel(row: PublicRecordingImportProgressRow): string {
  const phase = row.code === 'upload' ? '上传'
    : row.code === 'import' ? '导入'
      : row.code === 'voice_recognition' ? '人声识别'
        : row.code === 'primary_transcript' ? '基础转写'
          : '优化转写'
  const model = friendlyProgressModel(row)
  return model === '' ? phase : `${phase} · ${model}`
}

function progressModelTooltip(row: PublicRecordingImportProgressRow): string | undefined {
  const detail = [row.provider.trim(), row.model.trim(), row.modelVersion.trim()].filter(Boolean).join(' / ')
  return detail === '' ? undefined : detail
}

function ownerProcessingDetailsRow(row: PublicRecordingImportProgressRow): ProcessingDetailsRow {
  const modelTooltip = progressModelTooltip(row)
  const relationTooltip = progressRelationTooltip(row)
  return {
    key: `owner:${row.code}`,
    phaseLabel: progressPhaseLabel(row),
    ...(modelTooltip === undefined ? {} : { modelTooltip }),
    status: row.status,
    ...(row.status === 'unavailable' && row.code === 'enhancement_transcript' ? { statusLabel: '未开启' } : {}),
    startedAtMillis: row.startedAtMillis,
    endedAtMillis: row.endedAtMillis,
    durationMillis: row.durationMillis,
    modelDurationMillis: row.modelDurationMillis,
    modelDurationVisible: row.code === 'primary_transcript' || row.code === 'enhancement_transcript',
    relationLabel: progressRelation(row),
    ...(relationTooltip === undefined ? {} : { relationTooltip }),
  }
}

function compactClock(millis: number): string {
  if (!Number.isFinite(millis) || millis <= 0) return '—'
  const date = new Date(millis)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0')).join(':')
}

function progressDurationLabel(
  durationMillis: number,
  options: { precise?: boolean; wholeSeconds?: boolean } = {},
): string {
  if (durationMillis <= 0) return options.wholeSeconds === true && durationMillis === 0 ? '0s' : '—'
  const hours = Math.floor(durationMillis / 3_600_000)
  const minutes = Math.floor(durationMillis % 3_600_000 / 60_000)
  if (hours > 0) return `${String(hours)}h${String(minutes).padStart(2, '0')}m`
  const wholeSeconds = Math.floor(durationMillis % 60_000 / 1_000)
  if (minutes > 0) return `${String(minutes)}m${String(wholeSeconds)}s`
  if (durationMillis < 1_000) return options.wholeSeconds === true ? '0s' : `${String(Math.floor(durationMillis))}ms`
  const seconds = durationMillis / 1_000
  if (options.precise === true) return `${seconds.toFixed(1)}s`
  return options.wholeSeconds === true ? `${String(Math.floor(seconds))}s` : `${String(Math.round(seconds))}s`
}

function taskIdentity(task: ImportTask): string {
  return isLocalImportTask(task) ? `local:${task.importRef}` : `owner:${task.taskKey}`
}

function localTimingPresentationKey(fileName: string, startedAtMillis: number): string {
  return `local-timing:${String(startedAtMillis)}:${recordingImportFileNameKey(fileName)}`
}

function taskProcessingKey(task: ImportTask): string {
  if (isLocalImportTask(task)) return localTimingPresentationKey(task.fileName, task.createdAtMillis)
  if (isOwnerImportTask(task) && task.localImportTiming !== undefined) {
    return localTimingPresentationKey(task.fileName, task.localImportTiming.startedAtMillis)
  }
  return taskIdentity(task)
}

function stagedProcessingKey(row: StagedRecording): string {
  return `staged:${row.id}`
}

function withoutStagedUpload(row: StagedRecording): StagedRecording {
  const next = { ...row, submitting: false }
  delete next.uploadStartedAtMillis
  delete next.uploadedBytes
  return next
}

function taskProgress(task: ImportTask): PublicRecordingImportProgress | undefined {
  return isLocalImportTask(task) ? undefined : task.importProgress
}

function isOwnerImportTask(task: ImportTask): task is PublicRecordingImportOwnerTask {
  return 'kind' in task && task.kind === 'owner'
}

function localStageRows(
  startedAtMillis: number,
  uploadCompleted: boolean,
  acceptedAtMillis = 0,
): ProcessingDetailsRow[] {
  const row = (
    key: string,
    phaseLabel: string,
    status: ProcessingDetailsStatus,
    startedAtMillis = 0,
    endedAtMillis = 0,
  ): ProcessingDetailsRow => ({
    key,
    phaseLabel,
    status,
    startedAtMillis,
    endedAtMillis,
    durationMillis: endedAtMillis > startedAtMillis ? endedAtMillis - startedAtMillis : 0,
    modelDurationMillis: 0,
    modelDurationVisible: key === 'primary_transcript' || key === 'enhancement_transcript',
    relationLabel: key === 'primary_transcript' ? '决定文字可用'
      : key === 'enhancement_transcript' ? '并行增强，不阻塞完成'
        : '—',
  })
  return [
    row('browser_upload', '上传', uploadCompleted ? 'completed' : 'processing', startedAtMillis, uploadCompleted ? acceptedAtMillis : 0),
    row('host_import', '导入', uploadCompleted ? 'processing' : 'pending', uploadCompleted ? acceptedAtMillis : 0),
    row('voice_recognition', '人声识别', 'pending'),
    row('primary_transcript', '基础转写 · SenseVoice', 'pending'),
    row('enhancement_transcript', '优化转写 · 豆包', 'pending'),
  ]
}

function localProgressRows(
  task: ImportTask,
  browserUploadTiming?: BrowserUploadPresentationTiming,
): ProcessingDetailsRow[] {
  if (isLocalImportTask(task)) {
    if (task.errorMessage !== undefined || task.phase === 'failed' || task.phase === 'cancelled') return []
    if (browserUploadTiming !== undefined) {
      return localStageRows(browserUploadTiming.startedAtMillis, true, browserUploadTiming.acceptedAtMillis)
    }
    const uploadCompleted = task.phase === 'finalizing' || task.phase === 'accepted'
    return localStageRows(task.createdAtMillis, uploadCompleted, uploadCompleted ? task.updatedAtMillis : 0)
  }
  if (!isOwnerImportTask(task) || task.importProgress !== undefined || task.localImportTiming === undefined
    || ['completed', 'partial', 'failed', 'unavailable'].includes(task.status)) return []
  if (browserUploadTiming !== undefined) {
    return localStageRows(browserUploadTiming.startedAtMillis, true, browserUploadTiming.acceptedAtMillis)
  }
  return localStageRows(task.localImportTiming.startedAtMillis, true, task.localImportTiming.acceptedAtMillis)
}

function taskProgressRows(
  task: ImportTask,
  browserUploadTiming?: BrowserUploadPresentationTiming,
): ProcessingDetailsRow[] {
  const progress = taskProgress(task)
  if (progress === undefined) return localProgressRows(task, browserUploadTiming)
  return progress.rows.map(ownerProcessingDetailsRow)
}

function earliestPositiveMillis(left: number, right: number): number {
  if (right <= 0) return left
  if (left <= 0 || right < left) return right
  return left
}

function userStartedAtOnOwnerTimeline(
  userStartedAtMillis: number,
  ownerClock?: Pick<PublicRecordingImportProgress, 'serverNowMillis' | 'observedAtMillis'>,
): number {
  if (userStartedAtMillis <= 0) return 0
  if (ownerClock === undefined || ownerClock.serverNowMillis <= 0 || ownerClock.observedAtMillis <= 0) {
    return userStartedAtMillis
  }
  return userStartedAtMillis + ownerClock.serverNowMillis - ownerClock.observedAtMillis
}

function effectiveProgressNow(
  clock: Pick<PublicRecordingImportProgress, 'serverNowMillis' | 'observedAtMillis'>,
  nowMillis: number,
): number {
  if (clock.serverNowMillis <= 0) return 0
  return clock.serverNowMillis + Math.max(0, nowMillis - clock.observedAtMillis)
}

function processingDuration(
  task: ImportTask,
  nowMillis: number,
  browserUploadTiming?: BrowserUploadPresentationTiming,
): number | undefined {
  if (isLocalImportTask(task)) {
    const startedAtMillis = browserUploadTiming?.startedAtMillis ?? task.createdAtMillis
    if (localProgressRows(task, browserUploadTiming).length === 0 || startedAtMillis <= 0) return undefined
    return Math.max(0, nowMillis - startedAtMillis)
  }
  const progress = taskProgress(task)
  if (progress === undefined) {
    const startedAtMillis = browserUploadTiming?.startedAtMillis
      ?? (isOwnerImportTask(task) ? task.localImportTiming?.startedAtMillis ?? 0 : 0)
    return localProgressRows(task, browserUploadTiming).length === 0 || startedAtMillis <= 0
      ? undefined
      : Math.max(0, nowMillis - startedAtMillis)
  }
  if (['completed', 'partial', 'failed'].includes(progress.status)) {
    if (progress.totalDurationMillis <= 0) return undefined
    const remoteStartedAtMillis = progress.rows.find(row => row.code === 'upload')?.startedAtMillis ?? 0
    const userStartedAtMillis = userStartedAtOnOwnerTimeline(browserUploadTiming?.startedAtMillis ?? 0, progress)
    const startedAtMillis = earliestPositiveMillis(remoteStartedAtMillis, userStartedAtMillis)
    if (remoteStartedAtMillis <= 0 || startedAtMillis <= 0) return progress.totalDurationMillis
    return Math.max(
      progress.totalDurationMillis,
      remoteStartedAtMillis + progress.totalDurationMillis - startedAtMillis,
    )
  }
  const remoteStartedAtMillis = progress.rows.find(row => row.code === 'upload')?.startedAtMillis ?? 0
  const userStartedAtMillis = userStartedAtOnOwnerTimeline(browserUploadTiming?.startedAtMillis ?? 0, progress)
  const startedAtMillis = earliestPositiveMillis(remoteStartedAtMillis, userStartedAtMillis)
  const effectiveNowMillis = effectiveProgressNow(progress, nowMillis)
  if (startedAtMillis <= 0 || effectiveNowMillis < startedAtMillis) return progress.totalDurationMillis
  return Math.max(progress.totalDurationMillis, effectiveNowMillis - startedAtMillis)
}

function stagedProcessingSource(row: StagedRecording, nowMillis: number): ProcessingDetailsSource | undefined {
  const startedAtMillis = row.uploadStartedAtMillis ?? 0
  if (!row.submitting || startedAtMillis <= 0) return undefined
  return {
    key: stagedProcessingKey(row),
    displayName: row.file.name,
    durationMillis: Math.max(0, nowMillis - startedAtMillis),
    rows: localStageRows(startedAtMillis, false),
  }
}

function taskProcessingSource(
  task: ImportTask,
  displayName: string,
  nowMillis: number,
  browserUploadTiming?: BrowserUploadPresentationTiming,
): ProcessingDetailsSource | undefined {
  const durationMillis = processingDuration(task, nowMillis, browserUploadTiming)
  if (durationMillis === undefined) return undefined
  const progress = taskProgress(task)
  return {
    key: taskProcessingKey(task),
    displayName,
    durationMillis,
    rows: taskProgressRows(task, browserUploadTiming),
    ...(progress === undefined ? {} : {
      ownerClock: {
        serverNowMillis: progress.serverNowMillis,
        observedAtMillis: progress.observedAtMillis,
      },
      ...(browserUploadTiming === undefined ? {} : {
        userStartedAtMillis: browserUploadTiming.startedAtMillis,
      }),
    }),
  }
}

function progressUserDuration(
  row: ProcessingDetailsRow,
  source: ProcessingDetailsSource,
  nowMillis: number,
): string {
  const startedAtMillis = row.key === 'owner:upload'
    ? earliestPositiveMillis(
      row.startedAtMillis,
      userStartedAtOnOwnerTimeline(source.userStartedAtMillis ?? 0, source.ownerClock),
    )
    : row.startedAtMillis
  if (startedAtMillis <= 0) return '—'
  if (row.status === 'completed' && row.endedAtMillis > 0) {
    return progressDurationLabel(Math.max(row.durationMillis, row.endedAtMillis - startedAtMillis), { wholeSeconds: true })
  }
  if (row.status === 'processing') {
    const effectiveNowMillis = source.ownerClock === undefined ? nowMillis : effectiveProgressNow(source.ownerClock, nowMillis)
    if (effectiveNowMillis >= startedAtMillis) {
      return progressDurationLabel(Math.max(row.durationMillis, effectiveNowMillis - startedAtMillis), { wholeSeconds: true })
    }
  }
  return progressDurationLabel(row.durationMillis, { wholeSeconds: true })
}

function progressModelDuration(row: ProcessingDetailsRow): string {
  if (!row.modelDurationVisible) return '—'
  return progressDurationLabel(row.modelDurationMillis, { precise: true })
}

function progressRelation(row: PublicRecordingImportProgressRow): string {
  if (row.code === 'primary_transcript') return '决定文字可用'
  if (row.code === 'enhancement_transcript') return '并行增强，不阻塞完成'
  const duration = progressDurationLabel(row.relationDurationMillis)
  const withDuration = (label: string) => duration === '—' ? label : `${label} ${duration}`
  switch (row.nextRelation) {
    case 'wait': return withDuration('等待')
    case 'continuous': return '无间隔'
    case 'overlap': return withDuration('并行重叠')
    case 'sidecar': return '旁路'
    default: return '—'
  }
}

function progressRelationTooltip(row: PublicRecordingImportProgressRow): string | undefined {
  if (row.nextRelation !== 'wait') return undefined
  if (row.code === 'import') return '系统为人声识别做准备的时间，包括排队、分配资源、读取及转换音频等。'
  if (row.code === 'voice_recognition') return '系统为基础转写做准备的时间，包括排队、分配资源、读取及转换音频等。'
  return undefined
}

export interface ArkmeRecordingImportDialogHandle {
  open(): void
  close(): void
}

type RecordingImportButtonStatus = 'idle' | 'preparing' | 'uploading' | 'finalizing' | 'processing' | 'failed'

export interface RecordingImportDayActivity {
  staged: number
  processing: number
}

export interface RecordingImportFeedback {
  status: RecordingImportButtonStatus
  processingCount: number
  days: ReadonlyMap<string, RecordingImportDayActivity>
}

export function recordingImportFeedbackEqual(previous: RecordingImportFeedback, next: RecordingImportFeedback): boolean {
  if (previous.status !== next.status || previous.processingCount !== next.processingCount
    || previous.days.size !== next.days.size) return false
  for (const [day, activity] of next.days) {
    const old = previous.days.get(day)
    if (old?.staged !== activity.staged || old?.processing !== activity.processing) return false
  }
  return true
}

function summarizeImportQueue(rows: readonly StagedRecording[], jobs: readonly RecordingImportSnapshot[], timeZone?: string): RecordingImportFeedback {
  const days = new Map<string, RecordingImportDayActivity>()
  const addDay = (day: string, phase: keyof RecordingImportDayActivity) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return
    const activity = days.get(day) ?? { staged: 0, processing: 0 }
    activity[phase] += 1
    days.set(day, activity)
  }
  const sourceKey = (name: string, start: number, size: number) => JSON.stringify([recordingImportFileNameKey(name), start, size])
  const ownerKeys = new Set(jobs.filter(job => !isLocalRecordingImport(job) && job.localImportTiming !== undefined).map(taskProcessingKey))
  const localSources = new Set<string>()
  let processingCount = 0
  let preparing = false
  let uploading = false
  let finalizing = false
  let failed = false
  for (const job of jobs) {
    if (isLocalRecordingImport(job)) {
      failed ||= job.phase === 'failed'
      if (!activePhases.has(job.phase) && job.phase !== 'accepted') continue
      if (typeof job.fileName === 'string') localSources.add(sourceKey(job.fileName, job.startAtMillis, job.fileSize))
      if (ownerKeys.size > 0 && ownerKeys.has(taskProcessingKey(job))) continue
      preparing ||= job.phase === 'prepared'
      uploading ||= job.phase === 'uploading'
      finalizing ||= job.phase === 'finalizing'
    } else {
      if (!activeOwnerStatuses.has(job.status)) continue
      uploading ||= job.status === 'uploading'
    }
    processingCount += 1
    if (Number.isFinite(job.startAtMillis)) addDay(recordingCivilKey(recordingCalendarDate(job.startAtMillis, timeZone)), 'processing')
  }
  for (const row of rows) {
    failed ||= row.error !== ''
    const startAt = stagedStart(row)
    const day = timeZone && Number.isFinite(startAt) ? recordingCivilKey(recordingCalendarDate(startAt, timeZone)) : row.startAt.slice(0, 10)
    if (row.submitting) {
      if (localSources.has(sourceKey(row.file.name, startAt, row.file.size))) continue
      const transferStarted = (row.uploadStartedAtMillis ?? 0) > 0
      preparing ||= !transferStarted
      uploading ||= transferStarted
      processingCount += 1
      addDay(day, 'processing')
    } else if (!row.error && row.selection?.ok !== false && !row.needsAccess) {
      addDay(day, 'staged')
    }
  }
  const status = uploading ? 'uploading' : preparing ? 'preparing' : finalizing ? 'finalizing'
    : processingCount > 0 ? 'processing' : failed ? 'failed' : 'idle'
  return { status, processingCount, days }
}

export function ArkmeRecordingImportTrigger({ onClick, feedback, fullWidth = false }: { onClick(): void; feedback?: RecordingImportFeedback | undefined; fullWidth?: boolean }) {
  const status = feedback?.status ?? 'idle'
  const count = feedback?.processingCount ?? 0
  const label = count > 0 ? tr("{v0} 个文件处理中", { v0: String(count) })
    : status === 'failed' ? tr("导入失败，查看") : tr("导入历史音频")
  return <button data-arkme-feedback={status === 'failed' ? 'danger' : 'neutral'} type="button" data-arkme-recording-tour-target="import" data-arkme-recording-import-status={status} aria-live="polite"
    title={status === 'idle' ? label : tr("{v0}，点击查看导入任务", { v0: label })}
    style={{ ...styles.trigger, ...(fullWidth ? { width: '100%', gridColumn: '1 / -1' } : {}), outlineColor: desktop.secondary, ...(status === 'failed' ? { color: arkmeTheme.danger } : {}) }}
    onClick={onClick}>{status === 'failed' ? <WarningCircle size={16} style={{ flexShrink: 0 }} aria-hidden /> : <UploadSimple size={16} style={{ flexShrink: 0 }} aria-hidden />}{label}
    {count > 0 && <span style={styles.triggerProgress} aria-hidden><span className="arkme-recording-import-progress" style={styles.triggerProgressValue} /></span>}
  </button>
}

export const ArkmeRecordingImportDialog = forwardRef<ArkmeRecordingImportDialogHandle, {
  importPath: string
  defaultStartAtMillis: number
  currentUserId: number
  accountKey?: string
  journal?: ImportJournal
  foreground?: boolean
  onAccepted(): void
  onFeedbackChange?(feedback: RecordingImportFeedback): void
}>(function ArkmeRecordingImportDialog({ importPath, defaultStartAtMillis, currentUserId, accountKey = `prod:${currentUserId}`, journal, foreground = true, onAccepted, onFeedbackChange }, ref) {
  const helpId = useId()
  const timeZone = useArkmeDisplayTimeZone()
  const displayTimeZone = useArkmeEffectiveTimeZone()
  const timeZoneListId = useId()
  const [sourceTimeZone, setSourceTimeZone] = useState(() => displayTimeZone)
  useEffect(() => { setSourceTimeZone(displayTimeZone) }, [displayTimeZone])
  const timeZoneOptions = [...new Set([sourceTimeZone, displayTimeZone, 'Asia/Shanghai', 'America/Los_Angeles', 'UTC', ...Intl.supportedValuesOf('timeZone')])]
  const dialogRef = useRef<HTMLDialogElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pickerRef = useRef<RecordingFilePicker>()
  pickerRef.current ??= new RecordingFilePicker(() => ({
    dialogOpen: dialogRef.current?.open ?? false,
    focused: typeof document !== 'undefined' ? document.hasFocus() : undefined,
    visibility: typeof document !== 'undefined' ? document.visibilityState : undefined,
    userActivation: typeof navigator !== 'undefined' ? navigator.userActivation?.isActive : undefined,
  }))
  const [pickerToast, setPickerToast] = useState<{ message: string }>()
  useEffect(() => {
    if (!pickerToast) return
    const timer = setTimeout(() => { setPickerToast(undefined) }, 6_000)
    return () => { clearTimeout(timer) }
  }, [pickerToast])
  useEffect(() => () => { pickerRef.current?.interrupt('component-unmount') }, [])
  const journalRef = useRef<ImportJournal>()
  const journalTail = useRef<Promise<void>>(Promise.resolve())
  const journalRevision = useRef(0)
  const journalFingerprint = useRef('')
  const journalIDs = useRef(new Set<string>())
  const queueOwner = useRef(false)
  const [queueRequested, setQueueRequested] = useState(true)
  const [queueReady, setQueueReady] = useState(false)
  const [queueNotice, setQueueNotice] = useState('正在恢复导入队列…')
  const [sourceTagInput, setSourceTagInput] = useState('')
  const parsedSourceTag = sanitizeRecordingSourceTagInput(sourceTagInput)
  useEffect(() => { setSourceTagInput('') }, [accountKey])
  const rowsRef = useRef<StagedRecording[]>([])
  const jobsRef = useRef<RecordingImportSnapshot[]>([])
  const jobsInitializedRef = useRef(false)
  const jobsLoadRevisionRef = useRef(0)
  const historyLoadKeysRef = useRef(new Set<string>())
  const lifecycleAbortRef = useRef<AbortController>()
  const duplicateCheckQueueRef = useRef<Promise<void>>(Promise.resolve())
  const duplicateNamesRef = useRef<string[]>([])
  const browserUploadTimingsRef = useRef(new Map<string, BrowserUploadPresentationTiming>())
  const submissionControllersRef = useRef(new Set<AbortController>())
  const submissionOwnersRef = useRef(new Map<string, AbortController>())
  const backgroundNoticeShownRef = useRef(false)
  const stageQueueRef = useRef(new RecordingImportQueue(1))
  const inspectionQueueRef = useRef<RecordingImportPreparationQueue>()
  const inspectionsRef = useRef(new Map<string, Promise<ArkmeRecordingSelection>>())
  const inspectionActiveRef = useRef(false)
  const [rows, setRows] = useState<StagedRecording[]>([])
  const [jobs, setJobs] = useState<RecordingImportSnapshot[]>([])
  const [dialogEpoch, setDialogEpoch] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState(false)
  const [backgroundNoticeVisible, setBackgroundNoticeVisible] = useState(false)
  const [error, setError] = useState('')
  const [jobsError, setJobsError] = useState('')
  const [workflowNotice, setWorkflowNotice] = useState('')
  const [workflowAvailable, setWorkflowAvailable] = useState<boolean>()
  const [duplicateNames, setDuplicateNames] = useState<string[]>([])
  const [ownershipChange, setOwnershipChange] = useState<OwnershipChange>()
  const [jobDeletion, setJobDeletion] = useState<ImportDeletion>()
  const [history, setHistory] = useState<HistoryState>()
  const [processingDetails, setProcessingDetails] = useState<{ sourceKey: string; left: number; top: number; width: number }>()
  const [statusDetails, setStatusDetails] = useState<{ key: string; left: number; top: number }>()
  const [ownerStartOverrides, setOwnerStartOverrides] = useState<Record<string, { value: string; timeZone: string; offsetMinutes?: number }>>({})
  const [durationNowMillis, setDurationNowMillis] = useState(() => Date.now())
  const selectableRows = useMemo(() => rows.filter(row => !row.submitting), [rows])
  const selectedRows = useMemo(() => selectableRows.filter(row => row.selected), [selectableRows])
  const submittingRows = useMemo(() => rows.filter(row => row.submitting), [rows])
  const hasActiveTasks = hasActiveRecordingImportTasks(jobs)
  const feedback = useMemo(() => summarizeImportQueue(rows, jobs, timeZone), [rows, jobs, timeZone])
  const importInProgress = feedback.processingCount > 0
  useEffect(() => { onFeedbackChange?.(feedback) }, [feedback, onFeedbackChange])
  useEffect(() => {
    if (!importInProgress) {
      backgroundNoticeShownRef.current = false
      setBackgroundNoticeVisible(false)
    }
    if (!foreground) setBackgroundNoticeVisible(false)
  }, [importInProgress, foreground])
  useEffect(() => {
    if (!backgroundNoticeVisible) return
    const timer = setTimeout(() => { setBackgroundNoticeVisible(false) }, 5_000)
    return () => { clearTimeout(timer) }
  }, [backgroundNoticeVisible])
  const activeDuplicateNames = useMemo(() => {
    const stagedNameKeys = new Set(selectedRows.map(row => recordingImportFileNameKey(row.file.name)))
    return duplicateNames.filter(name => stagedNameKeys.has(recordingImportFileNameKey(name)))
  }, [duplicateNames, selectedRows])
  const liveDurationTasks: ImportTask[] = [...jobs, ...(history?.items ?? [])]
  const processingSources = [
    ...rows.flatMap(row => {
      const source = stagedProcessingSource(row, durationNowMillis)
      return source === undefined ? [] : [source]
    }),
    ...liveDurationTasks.flatMap(task => {
      const source = taskProcessingSource(
        task,
        recordingDisplayName(task),
        durationNowMillis,
        browserUploadTimingsRef.current.get(taskProcessingKey(task)),
      )
      return source === undefined ? [] : [source]
    }),
  ]
  const processingSource = processingDetails === undefined
    ? undefined
    : processingSources.find(source => source.key === processingDetails.sourceKey)
  const hasLiveDuration = processingSources.some(source =>
    source.rows.some(row => row.status === 'processing'))

  const durableRecord = (row: StagedRecording): ImportQueueRecord => ({
    id: row.id, accountKey, fileName: row.file.name, fileSize: row.file.size,
    lastModified: row.file.lastModified, mimeType: row.file.type,
    source: row.source ?? { kind: 'file', file: row.file }, selected: row.selected,
    startAt: row.startAt,
    ...(validRecordingTimeContext(row.timeContext) ? { timeContext: row.timeContext } : {}),
    ...(row.strategy === undefined ? {} : { strategy: row.strategy }),
    ...(row.sourceTag === undefined ? {} : { sourceTag: row.sourceTag }),
    ownership: row.ownership, error: row.error,
    ...(row.needsAccess ? { needsAccess: true } : {}),
    ...(row.submission === undefined ? {} : { submission: row.submission }),
    ...(row.batch === undefined ? {} : { batch: row.batch }),
  })
  const persistRows = (next: readonly StagedRecording[], force = false) => {
    if (!queueOwner.current || !journalRef.current) return
    const records = next.map(durableRecord)
    // Progress/probe renders do not rewrite large fallback blobs.
    const fingerprint = JSON.stringify(records.map(({ source, ...row }) => ({ ...row, source: source.kind === 'desktop' ? source.token : source.kind })))
    if (!force && journalFingerprint.current === fingerprint) return
    journalFingerprint.current = fingerprint
    const ids = new Set(records.map(row => row.id))
    const removals = [...journalIDs.current].filter(id => !ids.has(id))
    journalIDs.current = new Set([...journalIDs.current, ...ids])
    const store = journalRef.current
    const revision = ++journalRevision.current
    setQueueNotice(records.length ? '正在保存导入队列…' : '')
    journalTail.current = journalTail.current.catch(() => undefined).then(async () => {
      await store.change(records, removals)
      if (inspectionActiveRef.current && revision === journalRevision.current) setQueueNotice(records.length
        ? typeof window !== 'undefined' && 'arkmeDesktop' in window && !desktopImportBridge()
          ? '队列已保存，可刷新恢复；退出客户端后恢复需更新桌面客户端。'
          : '队列已保存，刷新或重新打开后可继续。'
        : '')
    })
    void journalTail.current.catch(reason => {
      if (inspectionActiveRef.current && revision === journalRevision.current) {
        setQueueNotice('队列尚未保存，请保持此窗口打开并重试。')
        setError(reason instanceof Error ? reason.message : '导入队列保存失败')
      }
    })
  }
  const publishRows = (update: (current: readonly StagedRecording[]) => StagedRecording[]) => {
    const next = update(rowsRef.current)
    rowsRef.current = next
    setRows(next)
    persistRows(next)
    const stagedNameKeys = new Set(next.map(row => recordingImportFileNameKey(row.file.name)))
    const nextDuplicateNames = duplicateNamesRef.current.filter(
      name => stagedNameKeys.has(recordingImportFileNameKey(name)),
    )
    if (nextDuplicateNames.length !== duplicateNamesRef.current.length) {
      duplicateNamesRef.current = nextDuplicateNames
      setDuplicateNames(nextDuplicateNames)
    }
  }

  const publishJobs = (next: RecordingImportSnapshot[]) => {
    jobsRef.current = next
    setJobs(next)
  }

  const publishDuplicateNames = (names: string[]) => {
    const uniqueByKey = new Map<string, string>()
    for (const name of names) {
      const key = recordingImportFileNameKey(name)
      if (key !== '' && !uniqueByKey.has(key)) uniqueByKey.set(key, name)
    }
    const next = [...uniqueByKey.values()]
    duplicateNamesRef.current = next
    setDuplicateNames(next)
  }

  const clearDuplicateNames = () => {
    duplicateNamesRef.current = []
    setDuplicateNames([])
  }

  const open = () => {
    pickerRef.current?.event('dialog-open-requested', { stack: recordingPickerStack() })
    setError('')
    setQueueRequested(true)
    setDialogOpen(true)
    setBackgroundNoticeVisible(false)
    dialogRef.current?.showModal()
    dialogRef.current?.focus()
    setDialogEpoch(value => value + 1)
  }
  const close = (showFeedback = false) => {
    pickerRef.current?.interrupt('dialog-close-requested')
    pickerRef.current?.event('dialog-close-requested', { stack: recordingPickerStack() })
    if (showFeedback && dialogRef.current?.open && foreground && importInProgress && !backgroundNoticeShownRef.current) {
      backgroundNoticeShownRef.current = true
      setBackgroundNoticeVisible(true)
    }
    setProcessingDetails(undefined)
    setStatusDetails(undefined)
    dialogRef.current?.close()
    setDialogOpen(false)
  }
  useImperativeHandle(ref, () => ({ open, close: () => { close() } }))

  useEffect(() => {
    if (!queueRequested) return
    setQueueReady(false)
    const controller = new AbortController()
    lifecycleAbortRef.current = controller
    inspectionActiveRef.current = true
    void ownImportQueue(accountKey, controller.signal, async () => {
      const store = journal ?? createImportJournal(accountKey)
      journalRef.current = store
      const saved = await store.list(accountKey)
      if (controller.signal.aborted) return
      queueOwner.current = true
      journalIDs.current = new Set(saved.map(row => row.id))
      const restored: StagedRecording[] = saved.map(row => ({
        id: row.id, file: importFilePlaceholder(row), source: row.source, selected: row.selected,
        startAt: row.startAt,
        ...(validRecordingTimeContext(row.timeContext) ? { timeContext: row.timeContext } : {}),
        ...(row.strategy === undefined ? {} : { strategy: row.strategy }),
        ...(row.sourceTag === undefined ? {} : { sourceTag: row.sourceTag }),
        ownership: row.ownership, submitting: false, validating: false,
        error: validRecordingTimeContext(row.timeContext) ? row.error : '请确认旧队列的录音来源时区后再导入',
        ...(row.needsAccess ? { needsAccess: true } : {}),
        ...(row.batch === undefined ? {} : { batch: row.batch }),
        ...(row.submission === undefined ? {} : { submission: row.submission }),
      }))
      publishRows(() => restored)
      setQueueReady(true)
      setQueueNotice(saved.length ? '已恢复上次导入队列。' : '')
      // Resume only submitted groups; merely selected candidates stay untouched.
      const groups = new Set(restored.filter(row => row.timeContext && row.submission && !row.error).map(row => row.submission!))
      for (const group of groups) submitRows(undefined, group)
    }, () => { setQueueNotice('正在准备导入队列；若其他窗口正在使用，结束后会自动接续。') }).catch(reason => {
      if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : '导入队列恢复失败'); setQueueNotice('队列未就绪，请重新打开上传窗口重试。'); setQueueRequested(false) }
    })
    return () => {
      queueOwner.current = false
      inspectionActiveRef.current = false
      inspectionQueueRef.current?.dispose()
      inspectionQueueRef.current = undefined
      inspectionsRef.current.clear()
      controller.abort()
      if (lifecycleAbortRef.current === controller) lifecycleAbortRef.current = undefined
      for (const submission of submissionControllersRef.current) submission.abort()
      submissionControllersRef.current.clear()
      submissionOwnersRef.current.clear()
    }
  }, [queueRequested])

  useEffect(() => {
    // The account owner stays mounted while users browse other surfaces. It
    // must not reserve the browser-wide lock merely because the page exists.
    // Submitted work still resumes on mount and continues after panel close.
    if (!queueReady || dialogOpen || pending || rows.some(row => row.submitting || row.validating)) return
    let canceled = false
    const saved = journalTail.current
    const owner = lifecycleAbortRef.current
    void saved.then(() => {
      if (canceled || owner?.signal.aborted || lifecycleAbortRef.current !== owner || journalTail.current !== saved || dialogRef.current?.open) return
      setQueueReady(false)
      setQueueRequested(false)
    }).catch(() => { /* Keep unsaved rows owned; the persistence error is visible. */ })
    return () => { canceled = true }
  }, [queueReady, dialogOpen, pending, rows])

  useEffect(() => {
    if (!foreground || !dialogOpen) {
      setProcessingDetails(undefined)
      return
    }
    if (!hasLiveDuration) return
    setDurationNowMillis(Date.now())
    const timer = setInterval(() => { setDurationNowMillis(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [foreground, dialogOpen, hasLiveDuration])

  useEffect(() => {
    if (processingDetails === undefined || typeof window === 'undefined') return
    const hide = () => { setProcessingDetails(undefined) }
    const hideWhenInactive = () => { if (document.visibilityState !== 'visible') hide() }
    window.addEventListener('blur', hide)
    window.addEventListener('scroll', hide, true)
    document.addEventListener('visibilitychange', hideWhenInactive)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('scroll', hide, true)
      document.removeEventListener('visibilitychange', hideWhenInactive)
    }
  }, [processingDetails?.sourceKey])

  const loadJobs = async (signal?: AbortSignal) => {
    const loadRevision = ++jobsLoadRevisionRef.current
    try {
      const snapshot = await callArkme<PublicRecordingImportCurrentSnapshot>('recordings.import.list', undefined, signal)
      if (signal?.aborted === true || loadRevision !== jobsLoadRevisionRef.current) return true
      const nextItems = recordingImportItemsForSnapshot(jobsRef.current, snapshot)
      const calendarChanged = jobsInitializedRef.current && hasRecordingImportCalendarChange(jobsRef.current, nextItems)
      jobsInitializedRef.current = true
      publishJobs(nextItems)
      setJobsError(snapshot.owner.state === 'available' ? '' : snapshot.owner.message)
      if (calendarChanged) onAccepted()
      return snapshot.owner.state === 'available'
    } catch (reason) {
      if (signal?.aborted === true || loadRevision !== jobsLoadRevisionRef.current) return true
      setJobsError(reason instanceof Error ? reason.message : '导入任务读取失败')
      return false
    }
  }

  useEffect(() => {
    if (!foreground && !hasActiveTasks) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      const succeeded = await loadJobs(controller.signal)
      if (controller.signal.aborted) return
      if (!succeeded || hasActiveRecordingImportTasks(jobsRef.current)) {
        timer = setTimeout(() => { void poll() }, succeeded ? 1_500 : 5_000)
      }
    }
    if (hasActiveTasks) timer = setTimeout(() => { void poll() }, 1_500)
    else void poll()
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }, [dialogEpoch, foreground, hasActiveTasks])

  const prepareFile = (row: StagedRecording): Promise<ArkmeRecordingSelection> => {
    const existing = inspectionsRef.current.get(row.id)
    if (existing !== undefined) return existing
    if (row.selection?.ok === true) return Promise.resolve(row.selection)
    const signal = lifecycleAbortRef.current?.signal
    const active = () => signal?.aborted !== true && inspectionActiveRef.current
      && rowsRef.current.some(item => item.id === row.id)
    publishRows(current => current.map(item => {
      if (item.id !== row.id) return item
      const next = { ...item, validating: true, preparing: false, error: '' }
      delete next.selection
      return next
    }))
    const queue = inspectionQueueRef.current ??= new RecordingImportPreparationQueue()
    const promise = (async (): Promise<ArkmeRecordingSelection> => {
      try {
        const file = await resolveImportFile(durableRecord(row))
        if (!active()) return { ok: false, message: '文件准备已取消' }
        row.file = file
        if (row.source?.kind === 'desktop') {
          const token = row.source.token
          registerNativeRecordingFile(file, async (start, end) => {
            const parts: Uint8Array[] = []
            for (let offset = start; offset < end; offset += 1024 * 1024) {
              if (!active()) throw new Error('文件准备已取消')
              parts.push(await desktopImportBridge()!.read(token, offset, Math.min(end, offset + 1024 * 1024)))
            }
            const result = new Uint8Array(end - start)
            let offset = 0
            for (const part of parts) { result.set(part, offset); offset += part.length }
            return result
          })
        }
        publishRows(current => current.map(item => item.id === row.id ? { ...item, file, needsAccess: false } : item))
        return await queue.add(file, active, () => {
          publishRows(current => current.map(item => item.id === row.id ? { ...item, preparing: true } : item))
        })
      } catch (reason) {
        if (active()) publishRows(current => current.map(item => item.id === row.id ? { ...item, needsAccess: reason instanceof ImportFileAccessError } : item))
        return { ok: false, message: reason instanceof Error ? reason.message : '文件准备失败' }
      }
    })().then(selection => {
      if (active()) publishRows(current => current.map(item => item.id === row.id
        ? { ...item, validating: false, preparing: false, selection } : item))
      return selection
    }).finally(() => {
      if (inspectionsRef.current.get(row.id) === promise) inspectionsRef.current.delete(row.id)
    })
    inspectionsRef.current.set(row.id, promise)
    return promise
  }

  const addFiles = (files: FileList | File[], sources?: Map<File, ImportFileSource>) => {
    if (!queueOwner.current) return
    const fileNameKeys = new Set(rowsRef.current.map(row => recordingImportFileNameKey(row.file.name)))
    const duplicateFileNames: string[] = []
    const unique = [...files].filter(file => {
      const key = recordingImportFileNameKey(file.name)
      if (fileNameKeys.has(key)) {
        duplicateFileNames.push(file.name)
        return false
      }
      fileNameKeys.add(key)
      return true
    })
    if (duplicateFileNames.length > 0) {
      setError(tr("同一批次不能包含同名录音：{v0}", { v0: [...new Set(duplicateFileNames)].join('、') }))
    }
    const additions = unique.map((file): StagedRecording => {
      const instant = recordingFileNameInstant(file.name)
      const clock = recordingFileNameWallClock(file.name)
      const startAt = instant !== undefined ? recordingWallClockValue(instant, sourceTimeZone)
        : clock ?? recordingWallClockValue(defaultStartAtMillis, sourceTimeZone)
      const timeContext = createRecordingTimeContext(startAt, sourceTimeZone, displayTimeZone,
        instant !== undefined ? 'explicit-offset' : clock ? 'filename' : 'suggested')
      if (instant !== undefined) { timeContext.startAtMillis = instant; timeContext.offsetMinutes = recordingBatchOffset(instant, sourceTimeZone) / 60_000 }
      return { id: recordingImportBatchID(), file, ...(sources?.get(file) ? { source: sources.get(file)! } : {}), selected: true, validating: true,
        startAt, timeContext, ownership: 'self', submitting: false, error: '' }
    })
    if (additions.length === 0) return
    publishRows(current => [...current, ...additions])
    const lifecycleSignal = lifecycleAbortRef.current?.signal
    duplicateCheckQueueRef.current = duplicateCheckQueueRef.current.then(async () => {
      try {
        const preflight = await callArkme<{ duplicateFileNames: string[] }>(
          'recordings.import.preflight',
          { fileNames: additions.map(addition => addition.file.name) },
          lifecycleSignal,
        )
        if (lifecycleSignal?.aborted === true || !inspectionActiveRef.current) return
        if (preflight.duplicateFileNames.length > 0) {
          publishDuplicateNames([...duplicateNamesRef.current, ...preflight.duplicateFileNames])
        }
      } catch (reason) {
        if (lifecycleSignal?.aborted !== true && inspectionActiveRef.current) {
          setError(reason instanceof Error ? reason.message : '重复文件检查失败')
        }
      }
    })
    void journalTail.current.then(() => {
      if (lifecycleSignal?.aborted) return
      for (const addition of additions) void prepareFile(addition)
    }).catch(() => undefined)
  }

  const chooseFiles = async (trigger: { type: string; trusted: boolean; detail?: number } = { type: 'unknown', trusted: false }) => {
    const diagnostic = pickerRef.current!
    diagnostic.event('trigger', { queueOwner: queueOwner.current, pending, trigger })
    if (!queueOwner.current || pending) return
    const native = desktopImportBridge()
    const picker = (window as unknown as { showOpenFilePicker?: (options: unknown) => Promise<RecordingFileHandle[]> }).showOpenFilePicker
    const result = await diagnostic.run(native ? 'desktop' : picker ? 'browser' : 'input', async () => {
      const sources = new Map<File, ImportFileSource>()
      let files: File[]
      if (native) {
        const selected = await native.pick()
        files = selected.map(item => {
          const file = importFilePlaceholder({ fileName: item.name, fileSize: item.size, lastModified: item.lastModified, mimeType: '' })
          sources.set(file, { kind: 'desktop', token: item.token })
          return file
        })
      } else if (picker) {
        const handles = await picker.call(window, { id: 'arkme-recording-import', startIn: 'music', multiple: true, types: [{ description: '录音', accept: { 'audio/*': ['.wav', '.mp3', '.m4a'] } }] })
        files = handles.map(handle => {
          const file = importFilePlaceholder({ fileName: handle.name, fileSize: 0, lastModified: 0, mimeType: '' })
          sources.set(file, { kind: 'handle', handle })
          return file
        })
      } else {
        const input = fileInputRef.current
        if (!input) throw new Error('文件选择入口不可用')
        await new Promise<void>((resolve, reject) => {
          const signal = lifecycleAbortRef.current?.signal
          const cleanup = () => {
            input.removeEventListener('change', settle)
            input.removeEventListener('cancel', settle)
            signal?.removeEventListener('abort', abort)
          }
          const abort = () => { cleanup(); reject(new DOMException('Picker owner disposed', 'AbortError')) }
          const settle = (event: Event) => {
            cleanup()
            diagnostic.event(`input-${event.type}`)
            resolve()
          }
          if (signal?.aborted) { abort(); return }
          signal?.addEventListener('abort', abort, { once: true })
          input.addEventListener('change', settle)
          input.addEventListener('cancel', settle)
          try { input.click() } catch (error) {
            cleanup()
            reject(error)
          }
        })
        return
      }
      diagnostic.event('files-selected', { count: files.length })
      if (inspectionActiveRef.current) addFiles(files, sources)
    })
    if (result.status === 'error' && inspectionActiveRef.current) {
      setError(result.message)
      setPickerToast({ message: result.message })
    }
  }
  const receiveFiles = async (files: File[], handles: Array<Promise<RecordingFileHandle | null>> = []) => {
    if (!queueOwner.current || pending) return
    try {
      const native = desktopImportBridge()
      const sources = new Map<File, ImportFileSource>()
      if (native) {
        const grants = await native.capture(files)
        files.forEach((file, index) => { if (grants[index]) sources.set(file, { kind: 'desktop', token: grants[index]!.token }) })
      } else {
        const resolved = await Promise.all(handles)
        files.forEach((file, index) => { const handle = resolved[index]; if (handle?.kind === 'file') sources.set(file, { kind: 'handle', handle }) })
      }
      addFiles(files, sources)
    } catch (reason) { setError(reason instanceof Error ? reason.message : '文件授权保存失败') }
  }
  const restoreAccess = async (row: StagedRecording) => {
    try {
      let source = row.source
      if (source?.kind === 'desktop') {
        const chosen = await desktopImportBridge()?.pick()
        if (!chosen?.length) return
        const match = chosen.find(file => file.name === row.file.name && file.size === row.file.size && file.lastModified === row.file.lastModified)
        if (!match) throw new Error('请选择原文件；如文件内容已改变，请移除此项后重新添加')
        source = { kind: 'desktop', token: match.token }
      }
      await resolveImportFile({ ...durableRecord(row), ...(source ? { source } : {}) }, true)
      if (!inspectionActiveRef.current) return
      updateRow(row.id, { ...(source ? { source } : {}), needsAccess: false, error: '', selection: { ok: false, message: '' } })
      persistRows(rowsRef.current, true)
      if (row.submission) submitRows(row.id)
      else { const current = rowsRef.current.find(item => item.id === row.id); if (current) void prepareFile(current) }
    } catch (reason) { updateRow(row.id, { error: reason instanceof Error ? reason.message : '文件访问尚未恢复' }) }
  }

  const updateRow = (id: string, update: Partial<StagedRecording>) => {
    publishRows(current => current.map(row => row.id === id ? { ...row, ...update } : row))
  }

  const editStagedMetadata = async (id: string, update: Pick<Partial<StagedRecording>, 'startAt' | 'ownership' | 'timeContext' | 'timeZoneEditing'>) => {
    const row = rowsRef.current.find(item => item.id === id)
    if (!row || row.submitting) return
    if (!row.submission) { updateRow(id, { ...update, error: '' }); return }
    const signal = lifecycleAbortRef.current?.signal
    setPending(true)
    try {
      await callArkme('recordings.import.tasks.cancel', { taskId: id, expectedUserId: currentUserId }, signal)
      if (signal?.aborted) return
      const nextId = recordingImportBatchID()
      publishRows(current => current.map(item => {
        if (item.id !== id) return item
        const { submission: _submission, batch: _batch, ...retained } = withoutStagedUpload(item)
        return { ...retained, ...update, id: nextId, error: '' }
      }))
      persistRows(rowsRef.current, true)
      await journalTail.current
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : '任务参数修改失败，请重试')
    } finally { if (!signal?.aborted) setPending(false) }
  }

  const stagedZoneUpdate = (row: StagedRecording, zone: string, confirmTime = false) => {
    const context = row.timeContext
    const fixed = context?.basis === 'explicit-offset' ? context.startAtMillis : undefined
    const clock = fixed === undefined ? row.startAt : recordingWallClockValue(fixed, zone)
    const next = createRecordingTimeContext(clock, zone, confirmTime ? displayTimeZone : context?.archiveTimeZone ?? displayTimeZone,
      fixed !== undefined ? 'explicit-offset' : confirmTime ? 'manual' : context?.basis ?? 'manual')
    if (fixed !== undefined) { next.startAtMillis = fixed; next.offsetMinutes = recordingBatchOffset(fixed, zone) / 60_000 }
    return { startAt: clock, timeContext: next, timeZoneEditing: false }
  }
  const confirmStagedZone = async (row: StagedRecording, zone: string, confirmTime = false) => {
    await editStagedMetadata(row.id, stagedZoneUpdate(row, zone, confirmTime))
  }
  const confirmSelectedTimes = async () => {
    const eligible = selectedRows.filter(row => !row.batch || !row.timeContext)
    const fresh = new Map(eligible.filter(row => !row.submission).map(row => [row.id, stagedZoneUpdate(row, sourceTimeZone, true)]))
    // Confirm a large fresh selection in one durable transaction, before any upload.
    publishRows(current => current.map(row => fresh.has(row.id) ? { ...row, ...fresh.get(row.id)!, error: '' } : row))
    for (const row of eligible.filter(row => row.submission)) await confirmStagedZone(row, sourceTimeZone, true)
  }

  const skipDuplicateRows = () => {
    const nameKeys = new Set(activeDuplicateNames.map(recordingImportFileNameKey))
    publishRows(current => current.filter(row => !nameKeys.has(recordingImportFileNameKey(row.file.name))))
    clearDuplicateNames()
  }

  const processSubmission = async (
    requested: StagedRecording[], controller: AbortController, duplicateCheck: Promise<void>,
  ) => {
    await journalTail.current
    if (controller.signal.aborted) return
    const remaining: StagedRecording[] = []
    for (const row of requested) {
      const accepted = await lookupArkmeRecordingImport(importPath, row.id, controller.signal)
      if (controller.signal.aborted) return
      if (accepted) {
        publishJobs([accepted, ...jobsRef.current.filter(item => !isLocalRecordingImport(item) || item.importRef !== accepted.importRef)])
        publishRows(current => current.filter(item => item.id !== row.id))
      } else remaining.push(row)
    }
    if (!remaining.length) return
    const inspected = await Promise.all(remaining.map(async row => {
      const selection = await prepareFile(row)
      const start = stagedStart(row)
      const validationError = selection.ok ? recordingImportTimeError(row.startAt, row.timeContext) || recordingImportStartTimeError(start) : selection.message
      if (!controller.signal.aborted && validationError !== '') updateRow(row.id, { error: validationError })
      return { row: { ...row, selection }, start, error: validationError }
    }))
    if (controller.signal.aborted) return
    // Finalize the manifest only after preparation. Invalid files never become
    // missing members of the server's fixed-count completion workflow.
    const prepared = inspected.filter(item => item.error === '')
    if (prepared.length === 0) {
      setWorkflowNotice('文件未能完成准备，请查看原因后重试。')
      return
    }
    // An interrupted browser upload keeps its original batch identity. Replaying
    // it is idempotent, including when the Host accepted it but the reply was lost.
    const newMembers = prepared.filter(item => item.row.batch === undefined)
    await duplicateCheck
    if (controller.signal.aborted) {
      return
    }
    const selectedNameKeys = new Set(newMembers.map(item => recordingImportFileNameKey(item.row.file.name)))
    if (duplicateNamesRef.current.some(name => selectedNameKeys.has(recordingImportFileNameKey(name)))) {
      setWorkflowNotice('发现重复文件，请确认后继续导入。')
      return
    }
    try {
      const preflight = newMembers.length === 0 ? { duplicateFileNames: [] } : await callArkme<{ duplicateFileNames: string[] }>(
        'recordings.import.preflight',
        { fileNames: newMembers.map(item => item.row.file.name) },
        controller.signal,
      )
      if (preflight.duplicateFileNames.length > 0) {
        publishDuplicateNames(preflight.duplicateFileNames)
        setWorkflowNotice('发现重复文件，请确认后继续导入。')
        return
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '重复文件检查失败')
        setWorkflowNotice('导入暂未开始，文件已保留，请重试。')
      }
      return
    }
    clearDuplicateNames()
    let batchId: string | undefined
    try {
      const capability = newMembers.length === 0 ? { supported: false } : await callArkme<{ supported: boolean }>('recordings.workflow', { operation: 'capabilities' }, controller.signal)
      if (capability?.supported === true) batchId = recordingImportBatchID()
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '录音批次能力查询失败，请重试')
        setWorkflowNotice('导入暂未开始，文件已保留，请重试。')
      }
      return
    }
    if (controller.signal.aborted) return
    if (batchId !== undefined) {
      const zones = new Set(newMembers.map(({ row }) => row.timeContext!.archiveTimeZone))
      if (zones.size !== 1) { setError('所选文件的归档时区不同，请分批导入'); return }
      const timeZone = [...zones][0]!
      const manifest = new Map<string, RecordingImportBatch>()
      newMembers.forEach(({ row }, itemIndex) => {
        row.batch = { batchId, itemIndex, itemCount: newMembers.length, timeZone }
        manifest.set(row.id, row.batch)
      })
      // Persist the complete fixed-count manifest in ONE transaction. A refresh
      // cannot leave only some rows assigned to a batch with missing members.
      publishRows(current => current.map(row => manifest.has(row.id) ? { ...row, batch: manifest.get(row.id)! } : row))
    }
    await journalTail.current
    if (controller.signal.aborted) return
    // Register the entire durable manifest before stage/hash/upload can consume a slot.
    for (let offset = 0; offset < prepared.length; offset += 100) {
      await registerImportManifest(() => callArkme('recordings.import.tasks.register', {
        expectedUserId: currentUserId,
        tasks: prepared.slice(offset, offset + 100).map(({ row, start }) => ({
          task_id: row.id, file_name: row.file.name, file_size: row.file.size, start_at: start,
          duration_ms: Math.round(row.selection?.ok ? row.selection.durationMillis ?? 0 : 0),
          belong_user_id: row.ownership === 'self' ? currentUserId : 0,
          ...(row.batch ? { batch_id: row.batch.batchId } : {}),
          item_index: row.batch?.itemIndex ?? 0, item_count: row.batch?.itemCount ?? 1,
        })),
      }, controller.signal), controller.signal, () => setWorkflowNotice(tr('文件已保存在本地，云端任务尚未登记；网络恢复后将自动重试。')))
    }
    const workflowSupported = prepared.some(item => item.row.batch !== undefined)
    setWorkflowAvailable(workflowSupported)
    setWorkflowNotice('')
    const succeeded = new Set<string>()
    await stageQueueRef.current.run(async () => {
      for (const { row, start } of prepared) {
        if (controller.signal.aborted) break
        const uploadStartedAtMillis = Date.now()
        updateRow(row.id, { error: '', uploadStartedAtMillis, uploadedBytes: 0 })
        try {
          const native = row.source?.kind === 'desktop' ? desktopImportBridge() : undefined
          const nativeToken = row.source?.kind === 'desktop' ? row.source.token : undefined
          if (native && nativeToken && row.sourceTag !== undefined) {
            // Re-assert frozen sourceTag idempotently right before native v1 bridge upload so
            // overlapping large batches (>256 pruned entries) can never drop an active task's tag.
            await callArkme('recordings.import.source-tags.register', {
              expectedUserId: currentUserId,
              tasks: [{ taskId: row.id, sourceTag: row.sourceTag }],
            }, controller.signal)
          }
          const cancelNative = () => { if (native) void native.cancel(row.id).catch(() => undefined) }
          controller.signal.addEventListener('abort', cancelNative, { once: true })
          // Never extend v1 desktop bridge upload headers; desktop sourceTag is
          // frozen in the Host journal via recordings.import.source-tags.register.
          const accepted = await (native && nativeToken ? native.upload(nativeToken, {
            id: row.id, path: importPath, headers: {
              'Content-Type': row.file.type || (row.file.name.toLowerCase().endsWith('.wav') ? 'audio/wav' : row.file.name.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : 'audio/mp4'),
              'X-Arkme-File-Name': encodeURIComponent(row.file.name), 'X-Arkme-Start-At': String(start),
              'X-Arkme-Belong-User': String(row.ownership === 'self' ? currentUserId : 0), 'X-Arkme-Recording-Kind': '3',
              'X-Arkme-Import-Task': row.id,
              'X-Arkme-Import-Batch': encodeURIComponent(JSON.stringify(row.batch ?? { kind: 'archive-time-zone-v1', timeZone: row.timeContext!.archiveTimeZone })),
            },
          }) as Promise<PublicRecordingImportJob> : uploadArkmeRecording(
            importPath,
            row.file,
            start,
            row.ownership === 'self' ? currentUserId : 0,
            {
              ...(row.batch === undefined ? {} : { batch: row.batch }),
              ...(row.sourceTag === undefined ? {} : { sourceTag: row.sourceTag }),
              clientTaskId: row.id,
              timeZone: row.timeContext!.archiveTimeZone,
              ...(row.strategy === undefined ? {} : { strategy: row.strategy }),
              signal: controller.signal,
              onProgress: progress => {
                if (controller.signal.aborted || !inspectionActiveRef.current) return
                updateRow(row.id, { uploadedBytes: progress.uploadedBytes })
              },
            },
          )).finally(() => { controller.signal.removeEventListener('abort', cancelNative) })
          if (controller.signal.aborted) break
          browserUploadTimingsRef.current.set(taskProcessingKey(accepted), {
            startedAtMillis: uploadStartedAtMillis,
            acceptedAtMillis: Date.now(),
          })
          jobsLoadRevisionRef.current += 1
          jobsInitializedRef.current = true
          publishJobs([
            accepted,
            ...jobsRef.current.filter(task => !isLocalRecordingImport(task) || task.importRef !== accepted.importRef),
          ])
          setProcessingDetails(current => current?.sourceKey === stagedProcessingKey(row)
            ? { ...current, sourceKey: taskProcessingKey(accepted) }
            : current)
          succeeded.add(row.id)
          submissionOwnersRef.current.delete(row.id)
          publishRows(current => current.filter(item => item.id !== row.id))
        } catch (reason) {
          if (!controller.signal.aborted) {
            await callArkme('recordings.import.tasks.fail', { taskId: row.id, expectedUserId: currentUserId }, controller.signal).catch(() => undefined)
            submissionOwnersRef.current.delete(row.id)
            publishRows(current => current.map(item => item.id === row.id
              ? { ...withoutStagedUpload(item), error: reason instanceof Error ? reason.message : '录音导入失败' }
              : item))
          }
        }
      }
    }, controller.signal)
    if (succeeded.size > 0) void loadJobs(lifecycleAbortRef.current?.signal)
  }

  const submitRows = (onlyId?: string, restoredGroup?: string) => {
    if (pending || !queueOwner.current || !inspectionActiveRef.current) return
    // Claim only this click's selection synchronously, so double clicks cannot
    // duplicate it and later selections can be submitted while this batch runs.
    const requested = rowsRef.current.filter(row => !row.submitting && (restoredGroup !== undefined ? row.submission === restoredGroup && !row.error : onlyId === undefined ? row.selected : row.id === onlyId))
    if (requested.length === 0) return
    if (currentUserId <= 0 && requested.some(row => row.ownership === 'self')) {
      setError('请先登录后再导入我的录音')
      return
    }
    const hasNewSubmission = requested.some(row => !row.submission)
    if (restoredGroup === undefined && hasNewSubmission && !parsedSourceTag.valid) {
      setError(tr('来源备注格式无效，请修改后再导入'))
      return
    }
    const group = restoredGroup ?? crypto.randomUUID()
    const ids = new Set(requested.map(row => row.id))
    const controller = new AbortController()
    submissionControllersRef.current.add(controller)
    for (const id of ids) submissionOwnersRef.current.set(id, controller)
    const frozenSourceTag = restoredGroup === undefined && hasNewSubmission ? parsedSourceTag.value : undefined
    // New work uses the server-owned recipe. Only restored submissions retain
    // legacy strategy parameters, so retries keep their original request identity.
    const snapshot = (async () => {
      if (controller.signal.aborted) return
      for (const row of requested) if (!row.submission) {
        delete row.strategy
        row.submission = group
        if (frozenSourceTag !== undefined) row.sourceTag = frozenSourceTag
      }
      const frozen = new Map(requested.map(row => [row.id, row]))
      publishRows(current => current.map(row => {
        const accepted = frozen.get(row.id)
        if (!accepted) return row
        const { strategy: _legacy, ...rest } = row
        return {
          ...rest,
          ...(accepted.strategy === undefined ? {} : { strategy: accepted.strategy }),
          ...(accepted.sourceTag === undefined ? {} : { sourceTag: accepted.sourceTag }),
          submission: accepted.submission!,
        }
      }))
      persistRows(rowsRef.current, true)
      await journalTail.current
      // The v1 desktop bridge accepts only the original upload headers. Keep
      // frozen strategy and sourceTag in the Host journal, keyed by task ID.
      const nativeRows = requested.filter(row => row.source?.kind === 'desktop' && row.strategy !== undefined)
      if (nativeRows.length) await callArkme('recordings.import.strategies.register', {
        expectedUserId: currentUserId,
        tasks: nativeRows.map(row => ({ taskId: row.id, strategy: recordingStrategy(row.strategy) })),
      }, controller.signal)
      const nativeTaggedRows = requested.filter(row => row.source?.kind === 'desktop' && row.sourceTag !== undefined)
      if (nativeTaggedRows.length) await callArkme('recordings.import.source-tags.register', {
        expectedUserId: currentUserId,
        tasks: nativeTaggedRows.map(row => ({ taskId: row.id, sourceTag: row.sourceTag! })),
      }, controller.signal)
    })().then(() => ({}), error => ({ error }))
    const duplicateCheck = duplicateCheckQueueRef.current
    if (restoredGroup === undefined && frozenSourceTag !== undefined) setSourceTagInput('')
    setError('')
    setWorkflowNotice(tr('已加入导入队列，可以继续添加文件；关闭此窗口后后台会继续处理。'))
    publishRows(current => current.map(row => ids.has(row.id) ? { ...row, submitting: true, error: '' } : row))
    persistRows(rowsRef.current, true)
    void (async () => {
        const resolved = await snapshot
        if ('error' in resolved) throw resolved.error
        if (controller.signal.aborted) return
        if (!controller.signal.aborted) await processSubmission(requested, controller, duplicateCheck)
      })().catch(reason => {
      if (!controller.signal.aborted && inspectionActiveRef.current) {
        setError(reason instanceof Error ? reason.message : '导入暂未完成，请重试')
      }
    }).finally(() => {
      submissionControllersRef.current.delete(controller)
      if (!controller.signal.aborted && inspectionActiveRef.current) {
        publishRows(current => current.map(row => {
          if (submissionOwnersRef.current.get(row.id) !== controller) return row
          submissionOwnersRef.current.delete(row.id)
          return { ...withoutStagedUpload(row), error: row.error || '导入尚未完成，请重试' }
        }))
      }
    })
  }

  const mutateJob = async (intent: 'recordings.import.retry' | 'recordings.import.cancel', job: PublicRecordingImportJob) => {
    if (pending) return
    const lifecycleSignal = lifecycleAbortRef.current?.signal
    setPending(true); setError('')
    try {
      await callArkme(intent, { importRef: job.importRef, expectedRevision: job.revision })
      if (lifecycleSignal?.aborted) return
      if (intent === 'recordings.import.cancel') {
        jobsLoadRevisionRef.current += 1
        publishJobs(jobsRef.current.filter(item => !isLocalRecordingImport(item) || item.importRef !== job.importRef))
        onAccepted()
      }
      await loadJobs()
    } catch (reason) { if (!lifecycleSignal?.aborted) setError(reason instanceof Error ? reason.message : '导入任务操作失败') }
    finally { if (!lifecycleSignal?.aborted) setPending(false) }
  }

  const loadHistory = async (
    reset: boolean,
    fixedToMillis?: number,
  ): Promise<boolean> => {
    const existing = history
    const toMillis = fixedToMillis ?? existing?.toMillis ?? Date.now()
    const offset = reset ? 0 : existing?.items.length ?? 0
    const requestKey = `${String(toMillis)}:${String(offset)}`
    if (historyLoadKeysRef.current.has(requestKey)) return false
    historyLoadKeysRef.current.add(requestKey)
    const lifecycleSignal = lifecycleAbortRef.current?.signal
    setHistory(current => ({
      toMillis,
      items: current?.toMillis === toMillis ? current.items : [],
      ...(current?.toMillis !== toMillis || current.total === undefined ? {} : { total: current.total }),
      loading: reset,
      loadingMore: !reset,
      hasMore: reset ? false : current?.hasMore ?? false,
      error: '',
      retryReset: reset,
    }))
    try {
      const page = await callArkme<PublicRecordingImportHistoryPage>(
        'recordings.import.history',
        { toMillis, limit: 50, offset },
        lifecycleSignal,
      )
      setHistory(current => {
        if (current === undefined || current.toMillis !== toMillis) return current
        const prior = reset ? [] : current.items
        const known = new Set(prior.map(item => item.taskKey))
        const appended = page.items.filter(item => !known.has(item.taskKey))
        const mergedItems = [...prior, ...appended]
        const items = page.total === undefined ? mergedItems : mergedItems.slice(0, page.total)
        return {
          toMillis,
          items,
          ...(page.total === undefined ? {} : { total: page.total }),
          loading: false,
          loadingMore: false,
          hasMore: page.hasMore,
          error: '',
          retryReset: false,
        }
      })
      return true
    } catch (reason) {
      if (lifecycleSignal?.aborted === true) return false
      setHistory(current => current === undefined || current.toMillis !== toMillis ? current : {
        ...current,
        loading: false,
        loadingMore: false,
        error: reason instanceof Error ? reason.message : '已完成任务读取失败',
        retryReset: reset,
      })
      return false
    } finally {
      historyLoadKeysRef.current.delete(requestKey)
    }
  }

  const openHistory = () => {
    setProcessingDetails(undefined)
    setStatusDetails(undefined)
    const toMillis = Date.now()
    void loadHistory(true, toMillis)
  }

  const reloadOwnerViews = async (historyView: boolean) => {
    await loadJobs()
    if (historyView && history !== undefined) await loadHistory(true, history.toMillis)
  }

  const applyOwnerMutationProjection = (intent: OwnerMutationIntent) => {
    const project = <Task extends ImportTask>(task: Task): Task => {
      if (taskSessionRef(task) !== intent.sessionRef) return task
      if (intent.kind === 'start') return {
        ...task,
        startAtMillis: intent.startAtMillis,
        endAtMillis: intent.startAtMillis + (task.endAtMillis - task.startAtMillis),
        ...('delivery' in task && task.delivery ? { delivery: { ...task.delivery,
          displayEndAt: task.delivery.displayEndAt === null ? null : task.delivery.displayEndAt + intent.startAtMillis - task.startAtMillis,
        } } : {}),
      }
      if (intent.kind === 'ownership') return { ...task, ownership: intent.ownership }
      return task
    }
    publishJobs(intent.kind === 'delete'
      ? jobsRef.current.filter(task => taskSessionRef(task) !== intent.sessionRef)
      : jobsRef.current.map(project))
    setHistory(current => current === undefined ? current : {
      ...current,
      items: intent.kind === 'delete'
        ? current.items.filter(task => task.sessionRef !== intent.sessionRef)
        : current.items.map(project),
      ...(intent.kind === 'delete' && current.total !== undefined
        ? { total: Math.max(0, current.total - 1) }
        : {}),
    })
    setProcessingDetails(undefined)
    setStatusDetails(undefined)
  }

  const mutateOwner = async (intent: OwnerMutationIntent, historyView: boolean) => {
    if (pending) return
    const lifecycleSignal = lifecycleAbortRef.current?.signal
    setPending(true); setError('')
    try {
      if (intent.kind === 'start') {
        await callArkme('recordings.import.session.update-start', {
          sessionRef: intent.sessionRef,
          startAtMillis: intent.startAtMillis,
          timeZone: intent.timeZone,
        })
      } else if (intent.kind === 'ownership') {
        await callArkme('recordings.import.session.update-ownership', {
          sessionRef: intent.sessionRef,
          ownership: intent.ownership,
        })
      } else {
        await callArkme('recordings.import.session.delete', { sessionRef: intent.sessionRef })
      }
      if (lifecycleSignal?.aborted) return
      jobsLoadRevisionRef.current += 1
      applyOwnerMutationProjection(intent)
      // Completed files are absent from the active list; successful edits also
      // preserve task IDs. Neither can rely on loadJobs detecting a change.
      onAccepted()
      await reloadOwnerViews(historyView)
    } catch (reason) {
      if (!lifecycleSignal?.aborted) setError(reason instanceof Error ? reason.message : '录音任务操作失败')
    } finally { if (!lifecycleSignal?.aborted) setPending(false) }
  }

  const changeOwnerStart = (task: ImportTask, historyView: boolean, value: string, offsetMinutes?: number) => {
    const sessionRef = taskSessionRef(task)
    if (sessionRef === undefined) return
    const key = sessionRef
    const editZone = ownerStartOverrides[key]?.timeZone ?? displayTimeZone
    const startAtMillis = parseArkmeLocalDateTime(value, editZone, offsetMinutes ?? ownerStartOverrides[key]?.offsetMinutes)
    const validationError = recordingImportStartTimeError(startAtMillis)
    if (validationError !== '') { setError(validationError); return }
    void mutateOwner({
      kind: 'start',
      sessionRef,
      startAtMillis,
      timeZone: editZone,
    }, historyView).finally(() => {
      setOwnerStartOverrides(current => {
        const next = { ...current }
        delete next[key]
        return next
      })
    })
  }

  const openProcessingDetails = (source: ProcessingDetailsSource, target?: HTMLElement) => {
    if (processingDetails?.sourceKey === source.key) {
      setProcessingDetails(undefined)
      return
    }
    const rect = target?.getBoundingClientRect() ?? { left: 40, right: 88, top: 72, bottom: 100 }
    const viewportWidth = typeof window === 'undefined' ? 780 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 560 : window.innerHeight
    const width = Math.max(processingPopoverMetrics.minWidth, Math.min(
      processingPopoverMetrics.maxWidth,
      viewportWidth - processingPopoverMetrics.viewportInset * 2,
      rect.right - processingPopoverMetrics.viewportInset,
    ))
    const estimatedHeight = processingPopoverMetrics.titleHeight + processingPopoverMetrics.headerHeight
      + Math.max(processingPopoverMetrics.emptyHeight, source.rows.length * processingPopoverMetrics.rowHeight)
    const showAbove = rect.top >= estimatedHeight + processingPopoverMetrics.gap
      || viewportHeight - rect.bottom < estimatedHeight + processingPopoverMetrics.gap
    const desiredTop = showAbove
      ? rect.top - estimatedHeight - processingPopoverMetrics.gap
      : rect.bottom + processingPopoverMetrics.gap
    const left = Math.max(processingPopoverMetrics.viewportInset, Math.min(
      rect.right - width,
      viewportWidth - width - processingPopoverMetrics.viewportInset,
    ))
    const top = Math.max(processingPopoverMetrics.viewportInset, Math.min(
      desiredTop,
      viewportHeight - estimatedHeight - processingPopoverMetrics.viewportInset,
    ))
    setProcessingDetails({ sourceKey: source.key, left, top, width })
  }

  const visibleJobs = jobs.filter(job => (!isLocalRecordingImport(job) || job.phase !== 'cancelled') && job.status !== 'completed')
  const fileSelectionDisabled = !queueReady || pending
  const canEnqueue = (row: StagedRecording) => !row.needsAccess && (row.selection?.ok !== false || row.selection.message === '')
  const hasImportCandidates = selectableRows.some(canEnqueue)
  const hasNewSelectedSubmission = selectedRows.some(row => !row.submission && canEnqueue(row))
  const importDisabled = !queueReady || pending || (hasNewSelectedSubmission && !parsedSourceTag.valid)
    || !selectedRows.some(canEnqueue) || activeDuplicateNames.length > 0
  const queuedCount = submittingRows.filter(row => (row.uploadStartedAtMillis ?? 0) === 0).length

  const taskTimeEditor = (task: ImportTask, historyView: boolean, displayName: string) => {
    const sessionRef = taskSessionRef(task)
    const key = sessionRef ?? ('importRef' in task ? task.importRef : task.taskKey)
    const value = ownerStartOverrides[key]?.value ?? recordingImportLocalInputValue(new Date(task.startAtMillis), displayTimeZone)
    const displayedStartAtMillis = ownerStartOverrides[key] === undefined ? task.startAtMillis : parseArkmeLocalDateTime(value, ownerStartOverrides[key]?.timeZone ?? displayTimeZone, ownerStartOverrides[key]?.offsetMinutes)
    const end = 'delivery' in task && task.delivery ? task.delivery.displayEndAt : task.endAtMillis
    const endLabel = end === null ? tr('待确认') : recordingImportEndLabel(displayedStartAtMillis, Math.max(0, end - task.startAtMillis), ownerStartOverrides[key]?.timeZone ?? displayTimeZone)
    const taskSourceTag = 'importRef' in task ? task.sourceTag?.trim() || undefined : ('origin' in task ? task.origin?.sourceTag?.trim() || undefined : undefined)
    return <span style={styles.fileCell}><span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}><span style={styles.fileName} title={displayName}>{displayName}</span>{taskSourceTag && <span data-recording-import-row-tag title={tr('已绑定来源备注：{v0}', { v0: taskSourceTag })} style={{ flex: 'none', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '0 6px', height: 18, lineHeight: '18px', borderRadius: 999, fontSize: 10.5, border: `1px solid ${desktop.border}`, color: desktop.secondary }}>{taskSourceTag}</span>}</span><span style={styles.timeEditor}><ArkmeLocalDateTimeInput
      style={styles.timeInput}
      label={tr("{v0}录音开始时间", { v0: displayName })}
      value={value}
      disabled={pending || sessionRef === undefined}
      onValueChange={next => setOwnerStartOverrides(current => ({ ...current, [key]: { value: next, timeZone: current[key]?.timeZone ?? displayTimeZone } }))}
      onCommit={next => { if (next !== recordingImportLocalInputValue(new Date(task.startAtMillis), ownerStartOverrides[key]?.timeZone ?? displayTimeZone)) changeOwnerStart(task, historyView, next) }}
    /><span aria-hidden>–</span><span style={styles.endTime} aria-label={tr("{v0}录音结束时间", { v0: displayName })}>{endLabel}</span></span>{ownerStartOverrides[key] && <RecordingUtcOffsetChoice value={value} timeZone={ownerStartOverrides[key]!.timeZone} offsetMinutes={ownerStartOverrides[key]!.offsetMinutes} label={tr('UTC 偏移 {v0}', { v0: displayName })} disabled={pending} onChange={offset => {
      setOwnerStartOverrides(current => ({ ...current, [key]: { value, timeZone: current[key]?.timeZone ?? displayTimeZone, ...(offset === undefined ? {} : { offsetMinutes: offset }) } }))
      if (offset !== undefined) changeOwnerStart(task, historyView, value, offset)
    }} />}</span>
  }

  const taskOwnership = (task: ImportTask, historyView: boolean, displayName: string) => <span style={styles.ownership} aria-label={tr("{v0}数据归属", { v0: displayName })}>
    <button data-arkme-feedback="neutral" type="button" aria-pressed={task.ownership === 'self'} disabled={pending || taskSessionRef(task) === undefined} style={{ ...styles.ownershipButton, ...(task.ownership === 'self' ? styles.ownershipSelected : {}) }} onClick={() => { const sessionRef = taskSessionRef(task); if (task.ownership !== 'self' && sessionRef !== undefined) setOwnershipChange({ kind: 'owner', sessionRef, ownership: 'self', history: historyView }) }}>{tr("我的")}</button>
    <button data-arkme-feedback="neutral" type="button" aria-pressed={task.ownership === 'other'} disabled={pending || taskSessionRef(task) === undefined} style={{ ...styles.ownershipButton, ...(task.ownership === 'other' ? styles.ownershipSelected : {}) }} onClick={() => { const sessionRef = taskSessionRef(task); if (task.ownership !== 'other' && sessionRef !== undefined) setOwnershipChange({ kind: 'owner', sessionRef, ownership: 'other', history: historyView }) }}>{tr("他人")}</button>
  </span>

  const taskStatusCell = (task: ImportTask) => <span
    style={styles.status}
    title={taskStatusTitle(task)}
    onMouseEnter={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      const viewportWidth = typeof window === 'undefined' ? 780 : window.innerWidth
      setStatusDetails({ key: 'importRef' in task ? task.importRef : task.taskKey, left: Math.max(16, Math.min(rect.left, viewportWidth - 276)), top: rect.bottom + 6 })
    }}
    onMouseLeave={() => { setStatusDetails(undefined) }}
  >
    {!('delivery' in task && task.delivery?.coverage === 'receiving') && task.status !== 'completed' && typeof task.progress === 'number' && (() => {
      const isOwnerProcessingProgress = 'sessionRef' in task && task.status === 'processing' && task.progress > 0 && task.progress <= 0.95
      return <span style={styles.progress} aria-label={tr(isOwnerProcessingProgress ? "处理进度 {v0}%" : "上传进度 {v0}%", { v0: String(Math.round(Math.max(0, Math.min(1, task.progress)) * 100)) })}><span style={{ ...styles.progressValue, display: 'block', width: `${String(Math.max(0, Math.min(1, task.progress)) * 100)}%` }} /></span>
    })()}
    <span style={styles.statusLabel}>{tr(recordingTaskStatusLabel(task))}</span>
    {(task.status === 'paused' || task.statusDetail.includes('额度不足')) && <button type="button" style={styles.secondaryButton} onClick={() => { close(); arkmeUi.openDshSettings('arkme-usage') }}>{tr('errorCode' in task && task.errorCode === 'recording_storage_exhausted' ? '管理空间' : '查看额度')}</button>}
    {'sessionRef' in task && (task.status === 'paused' || task.status === 'partial' || task.status === 'failed') && <button type="button" disabled={pending} style={styles.secondaryButton} onClick={() => {
      setPending(true); setError('')
      void callArkme('recordings.import.transcription.retry', { sessionRef: task.sessionRef })
        .then(async () => { await loadJobs() })
        .catch(reason => { setError(reason instanceof Error ? reason.message : '转写重试失败') })
        .finally(() => { setPending(false) })
    }}>{tr("重试转写")}</button>}
    {task.status === 'failed' && 'errorMessage' in task && task.errorMessage !== undefined && <small style={styles.error}>{task.errorMessage}</small>}
  </span>

  const processingDurationCell = (source?: ProcessingDetailsSource) => {
    if (source === undefined) return <span style={styles.cellCenter}>—</span>
    const label = progressDurationLabel(source.durationMillis, { wholeSeconds: true })
    const selected = processingDetails?.sourceKey === source.key
    return <button data-arkme-feedback="neutral"
      type="button"
      aria-label={tr("处理耗时 {v0}", { v0: label })}
      style={{ ...styles.durationButton, ...(selected ? { background: desktop.selected } : {}) }}
      disabled={pending}
      onClick={event => { openProcessingDetails(source, event?.currentTarget) }}
    >{label}</button>
  }

  const taskDurationCell = (task: ImportTask, displayName: string) => processingDurationCell(
    taskProcessingSource(
      task,
      displayName,
      durationNowMillis,
      browserUploadTimingsRef.current.get(taskProcessingKey(task)),
    ),
  )

  const deleteTask = (task: RecordingImportSnapshot, historyView: boolean) => {
    if (isLocalRecordingImport(task)) setJobDeletion({ kind: 'job', job: task })
    else setJobDeletion({ kind: 'owner', task, history: historyView })
  }

  return <>
    {backgroundNoticeVisible && foreground && importInProgress && <div role="status" aria-live="polite" data-arkme-recording-import-notice style={styles.backgroundNotice}>{tr('关闭窗口后音频仍会在后台处理。')}</div>}
    <style>{`
      @keyframes arkme-recording-history-spin { to { transform: rotate(360deg) } }
      .arkme-recording-import-tooltip { visibility: hidden }
      .arkme-recording-import-info:is(:hover, :focus-within) .arkme-recording-import-tooltip { visibility: visible }
      .arkme-recording-import-progress { animation: arkme-recording-import-travel 1.8s ease-in-out infinite }
      @keyframes arkme-recording-import-travel { from { transform: translateX(-100%) } to { transform: translateX(305%) } }
      @media (prefers-reduced-motion: reduce) { .arkme-recording-import-progress { animation: none } }
    `}</style>
    <dialog ref={dialogRef} style={styles.dialog} aria-label={tr("上传文件")} tabIndex={-1}
      onPointerDownCapture={event => { pickerRef.current?.event('dialog-pointer-down', {
        trusted: event.isTrusted, button: event.button,
        targetTag: (event.target as Element).tagName,
        backdrop: event.target === event.currentTarget,
      }) }}
      onClickCapture={event => { pickerRef.current?.event('dialog-click', {
        trusted: event.isTrusted, detail: event.detail,
        targetTag: (event.target as Element).tagName,
        backdrop: event.target === event.currentTarget,
      }) }}
      onClose={() => { pickerRef.current?.event('dialog-closed') }} onCancel={event => {
      pickerRef.current?.event('dialog-cancel', { trusted: event.isTrusted })
      event.preventDefault()
      if (processingDetails !== undefined) { setProcessingDetails(undefined); return }
      if (jobDeletion !== undefined) { setJobDeletion(undefined); return }
      if (ownershipChange !== undefined) { setOwnershipChange(undefined); return }
      if (activeDuplicateNames.length > 0) { clearDuplicateNames(); return }
      if (history !== undefined) { setHistory(undefined); return }
      close(true)
    }} onClick={event => { if (event.target === event.currentTarget) close(true) }}>
      {pickerToast && <div role="alert" data-arkme-recording-picker-toast style={{ ...styles.backgroundNotice, bottom: 24 }}>{tr(pickerToast.message)}</div>}
      {history === undefined ? <><header style={{ ...styles.header, ...styles.uploadHeader }}>
        <div style={styles.titleGroup}>
          <h2 style={styles.title}>{tr("上传文件")}</h2>
          <span className="arkme-recording-import-info" style={styles.infoAnchor}>
            <button type="button" style={styles.iconButton} aria-label={tr("导入处理说明")} aria-describedby={helpId}><Info size={16} aria-hidden /></button>
            <span id={helpId} role="tooltip" className="arkme-recording-import-tooltip" style={styles.infoTooltip}>{tr(workflowAvailable === false ? workflowUnavailable : workflowHelp)}</span>
          </span>
        </div>
        <span style={styles.headerActions}><button data-arkme-feedback="neutral" type="button" style={styles.historyButton} onClick={openHistory}>{tr("已完成")}<CaretRight size={8} aria-hidden /></button><ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭上传文件")} style={styles.iconButton} onClick={() => { close(true) }} /></span>
      </header>
      <div style={styles.body}>
        <>
          {queueNotice && <div role="status" style={styles.queueMessage}>{queueNotice}</div>}
          <input ref={fileInputRef} hidden multiple disabled={fileSelectionDisabled} aria-label={tr("选择录音文件")} type="file" accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4" onChange={event => { if (!fileSelectionDisabled && event.target.files !== null) void receiveFiles([...event.target.files]); event.target.value = '' }} />
          <div style={styles.dropzone} data-arkme-recording-dropzone
            onDragEnter={event => { event.preventDefault(); if (!fileSelectionDisabled) setDragging(true) }}
            onDragOver={event => { event.preventDefault() }}
            onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
            onDrop={(event: DragEvent<HTMLDivElement>) => {
              event.preventDefault()
              setDragging(false)
              if (fileSelectionDisabled) return
              const items = [...event.dataTransfer.items].filter(item => item.kind === 'file')
              const handles = items.map(item => (item as unknown as { getAsFileSystemHandle?: () => Promise<RecordingFileHandle | null> }).getAsFileSystemHandle?.() ?? Promise.resolve(null))
              void receiveFiles([...event.dataTransfer.files], handles)
            }}>
            <button type="button" aria-label={tr("选择音频文件")} style={{ ...styles.chooseFiles, ...(fileSelectionDisabled ? { opacity: .55, cursor: 'default' } : {}) }}
              disabled={fileSelectionDisabled}
              onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }}
              onClick={event => { void chooseFiles({ type: event.type, trusted: event.isTrusted, detail: event.detail }) }}>
              <UploadSimple size={18} aria-hidden />
              <span style={styles.dropCopy}><span>{tr("点击、拖拽上传音频文件（支持多选）")}</span><small style={styles.hint}>{tr("支持 WAV、MP3、M4A 格式")}</small></span>
            </button>
            {hasImportCandidates && <button data-arkme-feedback="primary" type="button" style={{ ...styles.primaryButton, flexShrink: 0, ...(importDisabled ? { borderColor: arkmeTheme.subtle, background: arkmeTheme.subtle, color: desktop.tertiary, cursor: 'default' } : {}) }} disabled={importDisabled} onClick={() => { void submitRows() }}><UploadSimple size={16} aria-hidden />{tr("导入")}</button>}
            {dragging && <span style={styles.dragOverlay}>{tr("松开上传至 Arkme")}</span>}
          </div>
          <div style={{ padding: '8px 24px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
            <label>{tr('录音时间所属时区')} <select aria-label={tr('录音时间所属时区')} value={sourceTimeZone} disabled={pending} onChange={event => setSourceTimeZone(recordingTimeZone(event.target.value))}>
              {timeZoneOptions.map(zone => <option key={zone} value={zone}>{zone === 'Asia/Shanghai' ? tr('中国（北京时间 UTC+08:00）') : zone}</option>)}
            </select></label>
            <button type="button" style={styles.historyButton} disabled={pending || !selectedRows.length} onClick={() => {
              void confirmSelectedTimes()
                .catch(reason => setError(reason instanceof Error ? reason.message : '录音时区确认失败'))
            }}>{tr('确认所选时间与时区')}</button>
            <span>{tr('日历与归档时区：{v0}', { v0: displayTimeZone })}</span>
            <datalist id={timeZoneListId}>{timeZoneOptions.map(zone => <option key={zone} value={zone} />)}</datalist>
          </div>
          {rows.some(row => !row.submission) && <div style={{ padding: '0 24px 8px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label htmlFor="arkme-recording-source-tag" style={{ fontSize: 12, color: desktop.secondary, whiteSpace: 'nowrap' }}>{tr('来源备注（可选）')}</label>
            <input
              id="arkme-recording-source-tag"
              type="text"
              maxLength={MAX_RECORDING_SOURCE_TAG_RUNES * 4}
              disabled={pending}
              value={sourceTagInput}
              onChange={event => { setSourceTagInput(event.target.value) }}
              placeholder={tr('如：Zoom 会议、飞书录音、外部录音笔（可留空）')}
              style={{
                flex: '1 1 220px',
                minWidth: 0,
                height: 28,
                padding: '0 8px',
                boxSizing: 'border-box',
                border: `1px solid ${parsedSourceTag.valid ? desktop.border : desktop.danger}`,
                borderRadius: 6,
                background: desktop.background,
                color: desktop.text,
                font: 'inherit',
                fontSize: 12,
              }}
            />
            {!parsedSourceTag.valid && <small style={styles.error}>{tr('最多 {v0} 个字符，不能包含控制字符', { v0: String(MAX_RECORDING_SOURCE_TAG_RUNES) })}</small>}
          </div>}
          {submittingRows.length > 0
            ? <p role="status" aria-live="polite" aria-label={tr('录音导入队列')} style={styles.srOnly}>{submittingRows.some(row => row.validating)
              ? tr('已加入导入队列 · {v0} 个文件，正在准备 {v1} 个。可以关闭此窗口，后台继续处理。', { v0: String(submittingRows.length), v1: String(submittingRows.filter(row => row.validating).length) })
              : tr('导入队列 · 正在上传 {v0} 个 · 排队 {v1} 个，可继续添加文件。', { v0: String(submittingRows.length - queuedCount), v1: String(queuedCount) })}</p>
            : workflowNotice && <p role="status" style={styles.queueMessage}>{tr(workflowNotice)}</p>}
          {jobsError !== '' && <div role="alert" style={{ ...styles.queueMessage, ...styles.error }}>{jobsError}</div>}
          {error !== '' && <div role="alert" style={{ ...styles.queueMessage, ...styles.error }}>{error}</div>}
          {(rows.length > 0 || visibleJobs.length > 0) && <div style={styles.tableViewport} data-arkme-recording-import-table-scroll><div style={styles.table} role="table" aria-label={tr("待导入录音")}><div style={styles.tableHeader} role="row">
            <span style={styles.cellCenter}>{selectableRows.length > 0 && <input style={styles.checkbox} aria-label={tr("全选")} type="checkbox" disabled={pending} checked={selectedRows.length === selectableRows.length} onChange={event => {
              const selected = event.target.checked
              publishRows(current => current.map(row => row.submitting ? row : { ...row, selected }))
            }} />}</span>
            <span style={styles.fileHeader}>{tr("文件名称")}<span style={styles.fileCount}>{tr("共 {v0} 个", { v0: String(rows.length + visibleJobs.length) })}{selectedRows.length > 0 && ` · ${tr("已选 {v0} 个", { v0: String(selectedRows.length) })}`}</span></span>
            <span style={styles.cellCenter}>{tr("录音时长")}</span><span style={styles.cellCenter}>{tr("文件大小")}</span><span style={styles.cellCenter} title={tr("我的数据写入时间轴，他人仅保存")}>{tr("数据归属")}</span><span style={styles.cellCenter}>{tr("上传状态")}</span><span style={styles.cellCenter} title={tr("包含排队等待，不代表网络传输耗时")}>{tr("处理耗时")}</span><span />
          </div><div role="rowgroup" aria-label={tr("录音文件列表")}>{rows.map(row => {
            const start = stagedStart(row); const duration = row.selection?.ok === true ? row.selection.durationMillis ?? 0 : 0
            const timeError = row.selection?.ok === true ? recordingImportTimeError(row.startAt, row.timeContext) || recordingImportStartTimeError(start) : ''
            const rowLocked = pending || row.submitting || row.batch !== undefined
            const rowError = row.error || (row.selection?.ok === false ? row.selection.message : '')
            const uploadActive = row.submitting && (row.uploadStartedAtMillis ?? 0) > 0
            const uploadProgress = row.file.size <= 0 ? 0 : Math.max(0, Math.min(1, (row.uploadedBytes ?? 0) / row.file.size))
            const processingSource = stagedProcessingSource(row, durationNowMillis)
            return <div key={row.id} style={styles.row} role="row">
              <span style={styles.cellCenter}>{row.submitting ? null : <input style={styles.checkbox} aria-label={tr("选择 {v0}", { v0: row.file.name })} type="checkbox" checked={row.selected} disabled={pending} onChange={event => { updateRow(row.id, { selected: event.target.checked }) }} />}</span>
              <span style={styles.fileCell}><span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}><span style={styles.fileName}>{row.file.name}</span>{row.sourceTag && <span data-recording-import-row-tag title={tr('已绑定来源备注：{v0}', { v0: row.sourceTag })} style={{ flex: 'none', maxWidth: 140, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 6px', height: 18, lineHeight: '18px', borderRadius: 999, fontSize: 10.5, border: `1px solid ${desktop.border}`, color: desktop.secondary }}><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.sourceTag}</span>{!row.submission && !row.submitting && <button type="button" disabled={pending} aria-label={tr('清除来源备注')} onClick={() => { publishRows(current => current.map(item => { if (item.id !== row.id) return item; const { sourceTag: _removed, ...rest } = item; return rest })) }} style={{ border: 0, padding: 0, background: 'transparent', color: desktop.tertiary, cursor: pending ? 'default' : 'pointer', font: 'inherit', fontSize: 12, lineHeight: 1 }}>×</button>}</span>}</span><span style={styles.timeEditor}><ArkmeLocalDateTimeInput style={styles.timeInput} label={tr("{v0}录音开始时间", { v0: row.file.name })} value={row.startAt} disabled={rowLocked}
                onValueChange={next => { void editStagedMetadata(row.id, { startAt: next, timeContext: createRecordingTimeContext(next, row.timeContext?.sourceTimeZone ?? sourceTimeZone, row.timeContext?.archiveTimeZone ?? displayTimeZone) }) }} /><span aria-hidden>–</span><span style={styles.endTime} aria-label={tr("{v0}录音结束时间", { v0: row.file.name })}>{row.selection?.ok === true ? recordingImportEndLabel(start, duration, row.timeContext?.sourceTimeZone ?? sourceTimeZone) : '—'}</span></span><span style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontSize: 12 }}>
                <span>{tr('来源时区')}</span><RecordingTimeZoneInput value={row.timeContext?.sourceTimeZone ?? sourceTimeZone} list={timeZoneListId}
                  label={tr('来源时区 {v0}', { v0: row.file.name })} disabled={rowLocked && Boolean(row.timeContext)}
                  onEditing={() => updateRow(row.id, { timeZoneEditing: true })}
                  onCommit={zone => { void confirmStagedZone(row, zone) }} />
                {!row.timeContext || row.timeContext.basis === 'suggested' ? <button type="button" disabled={pending || row.submitting} style={styles.historyButton} onClick={() => { void confirmStagedZone(row, row.timeContext?.sourceTimeZone ?? sourceTimeZone, true) }}>{tr('确认时间与时区')}</button> : null}
                {row.timeContext && <RecordingUtcOffsetChoice value={row.startAt} timeZone={row.timeContext.sourceTimeZone} offsetMinutes={row.timeContext.offsetMinutes}
                  label={tr('UTC 偏移 {v0}', { v0: row.file.name })} disabled={rowLocked} onChange={offset => {
                    void editStagedMetadata(row.id, { timeContext: createRecordingTimeContext(row.startAt, row.timeContext!.sourceTimeZone, row.timeContext!.archiveTimeZone, row.timeContext!.basis, offset) })
                  }} />}
              </span>{timeError !== '' && <small style={styles.error}>{timeError}</small>}{rowError !== '' && rowError !== timeError && <small style={styles.error}>{rowError}</small>}</span>
              <span style={styles.cellCenter}>{row.selection?.ok === true ? recordingAudioDurationLabel(duration) : '—'}</span><span style={styles.cellCenter}>{row.file.size === 0 && row.source?.kind === 'handle' ? '—' : fileSizeLabel(row.file.size)}</span>
              <span style={styles.ownership} aria-label={tr("{v0}数据归属", { v0: row.file.name })}><button data-arkme-feedback="neutral" type="button" aria-pressed={row.ownership === 'self'} disabled={rowLocked} style={{ ...styles.ownershipButton, ...(row.ownership === 'self' ? styles.ownershipSelected : {}) }} onClick={() => { if (row.ownership !== 'self') setOwnershipChange({ kind: 'staged', id: row.id, ownership: 'self' }) }}>{tr("我的")}</button><button data-arkme-feedback="neutral" type="button" aria-pressed={row.ownership === 'other'} disabled={rowLocked} style={{ ...styles.ownershipButton, ...(row.ownership === 'other' ? styles.ownershipSelected : {}) }} onClick={() => { if (row.ownership !== 'other') setOwnershipChange({ kind: 'staged', id: row.id, ownership: 'other' }) }}>{tr("他人")}</button></span>
              <span style={styles.status}>{row.needsAccess ? <button type="button" style={styles.historyButton} disabled={pending} onClick={() => { void restoreAccess(row) }}>恢复访问</button> : row.validating ? <span title={tr('正在读取文件并校验格式与时长；云端文件可能需要先由系统下载。')}>{row.preparing ? tr('正在准备') : tr('等待准备')}</span> : rowError !== '' ? <><small style={styles.error}>{row.selection?.ok === true ? tr('导入失败') : tr('准备失败')}</small><button type="button" aria-label={tr('重试 {v0}', { v0: row.file.name })} disabled={pending || (!row.submission && !parsedSourceTag.valid)} style={styles.historyButton} onClick={() => { void submitRows(row.id) }}>{tr('重试')}</button></> : row.submitting ? uploadActive ? <><span style={styles.progress} aria-label={tr("上传进度 {v0}%", { v0: String(Math.round(uploadProgress * 100)) })}><span style={{ ...styles.progressValue, display: 'block', width: `${String(uploadProgress * 100)}%` }} /></span><span>{tr("上传中")}</span></> : tr("排队中") : tr("待导入")}</span><span style={styles.cellCenter}>{processingDurationCell(processingSource)}</span>
              <button data-arkme-feedback="neutral" type="button" aria-label={tr("删除 {v0}", { v0: row.file.name })} style={styles.iconButton} disabled={pending || row.submitting} onClick={() => { void (async () => {
                if (row.submission) await callArkme('recordings.import.tasks.cancel', { taskId: row.id, expectedUserId: currentUserId }, lifecycleAbortRef.current?.signal)
                publishRows(current => current.filter(item => item.id !== row.id))
              })().catch(reason => setError(reason instanceof Error ? reason.message : '取消失败，请重试')) }}><Trash size={20} /></button>
            </div>
          })}{visibleJobs.map(job => {
            const displayName = recordingDisplayName(job)
            return <div key={isLocalRecordingImport(job) ? job.importRef : job.taskKey} style={styles.row} role="row"><span aria-hidden />{taskTimeEditor(job, false, displayName)}<span style={styles.cellCenter}>{taskAudioDuration(job)}</span><span style={styles.cellCenter}>{taskFileSize(job)}</span>{taskOwnership(job, false, displayName)}{taskStatusCell(job)}<span style={styles.cellCenter}>{taskDurationCell(job, displayName)}</span><span>{isLocalRecordingImport(job) && job.retryable && <button data-arkme-feedback="neutral" type="button" aria-label={tr("重试 {v0}", { v0: displayName })} disabled={pending} style={styles.iconButton} onClick={() => { void mutateJob('recordings.import.retry', job) }}><ArrowCounterClockwise size={13} /></button>}<button data-arkme-feedback="neutral" type="button" aria-label={tr("删除 {v0}", { v0: displayName })} disabled={pending} style={styles.iconButton} onClick={() => { deleteTask(job, false) }}><Trash size={20} /></button></span></div>
          })}</div></div></div>}
        </>
      </div>
      </> : <section style={styles.historyDialog} aria-label={tr("已完成录音导入")}>
        <header style={styles.header}><h2 style={styles.historyTitle}><span>{tr("已完成")}</span>{history.total !== undefined && <span style={styles.historyTotal}>（{history.total}）</span>}</h2><ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭已完成")} style={styles.iconButton} onClick={() => { setProcessingDetails(undefined); setStatusDetails(undefined); setHistory(undefined) }} /></header>
        <div style={styles.historyBody} aria-label={tr("已完成任务内容")}>
          {history.loading && history.items.length === 0
            ? <div style={styles.historyEmpty} aria-label={tr("正在读取已完成任务")}><span data-arkme-recording-history-spinner="large" style={styles.historySpinner} /></div>
            : history.error !== '' && history.items.length === 0
              ? <div role="alert" style={styles.historyEmpty} aria-label={tr("已完成任务加载失败")}><span>{tr("暂时无法加载已完成任务")}</span><small style={styles.historyEmptyHint}>{tr("请检查网络后重新加载")}</small><button data-arkme-feedback="neutral" type="button" style={styles.secondaryButton} onClick={() => { void loadHistory(true, history.toMillis) }}>{tr("重新加载")}</button></div>
              : history.items.length === 0
                ? <div style={styles.historyEmpty} aria-label={tr("暂无已完成任务")}><span>{tr("暂无已完成任务")}</span><small style={styles.historyEmptyHint}>{tr("导入完成的音频会显示在这里")}</small></div>
                : <div style={styles.historyReady}>
                  {(history.loading || (history.error !== '' && history.retryReset)) && <div role={history.error === '' ? 'status' : 'alert'} style={styles.historySync}>
                    {history.error === '' ? '正在同步云端记录' : <>{tr("当前显示上次结果，云端同步失败")} <button data-arkme-feedback="neutral" type="button" style={{ ...styles.historyButton, color: arkmeTheme.accent }} onClick={() => { void loadHistory(true, history.toMillis) }}>{tr("重试")}</button></>}
                  </div>}
                  <div style={{ ...styles.historyTableViewport, minHeight: 0, flex: 1 }}><div style={styles.historyTable} aria-label={tr("已完成任务表格")}>
                    <div style={styles.historyHeader} role="row"><span>{tr("文件名称")}</span><span style={styles.historyMetricCell}>{tr("录音时长")}</span><span style={styles.historyMetricCell}>{tr("文件大小")}</span><span style={styles.cellCenter}>{tr("数据归属")}</span><span style={styles.cellCenter}>{tr("上传状态")}</span><span style={styles.cellCenter} title={tr("包含排队等待，不代表网络传输耗时")}>{tr("处理耗时")}</span><span /></div>
                    <div style={styles.historyList} aria-label={tr("已完成任务列表")} onScroll={event => {
                      const target = event.currentTarget
                      if (history.hasMore && !history.loadingMore && history.error === ''
                        && target.scrollHeight - target.scrollTop - target.clientHeight <= 160) {
                        void loadHistory(false, history.toMillis)
                      }
                    }}>
                      {history.items.map(item => {
                        const displayName = recordingDisplayName(item)
                        const duration = taskAudioDuration(item)
                        const fileSize = taskFileSize(item)
                        return <div key={item.taskKey} style={styles.historyRow} role="row">{taskTimeEditor(item, true, displayName)}<span aria-label={tr("{v0}录音时长 {v1}", { v0: displayName, v1: duration })} style={styles.historyMetricCell}>{duration}</span><span aria-label={tr("{v0}文件大小 {v1}", { v0: displayName, v1: fileSize })} style={styles.historyMetricCell}>{fileSize}</span>{taskOwnership(item, true, displayName)}{taskStatusCell(item)}<span style={styles.cellCenter}>{taskDurationCell(item, displayName)}</span><button data-arkme-feedback="neutral" type="button" aria-label={tr("删除 {v0}", { v0: displayName })} disabled={pending} style={styles.iconButton} onClick={() => { setJobDeletion({ kind: 'owner', task: item, history: true }) }}><Trash size={20} /></button></div>
                      })}
                      {history.loadingMore && <div style={styles.historyLoadMore}><span data-arkme-recording-history-spinner="small" style={styles.historyTailSpinner} />{tr("正在加载更多...")}</div>}
                      {history.error !== '' && !history.retryReset && <div role="alert" style={styles.historyLoadMore}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.historyButton, color: arkmeTheme.accent }} onClick={() => { void loadHistory(false, history.toMillis) }}>{tr("加载失败，点击重试")}</button></div>}
                      {error !== '' && <div role="alert" style={{ ...styles.error, padding: 16 }}>{error}</div>}
                    </div>
                  </div></div>
                </div>}
        </div>
      </section>}
      {activeDuplicateNames.length > 0 && <div style={styles.modalBackdrop} onClick={event => { if (event.target === event.currentTarget) clearDuplicateNames() }}><section role="dialog" aria-modal="true" aria-label={tr("重复录音文件")} style={styles.duplicateDialog}><h3 style={styles.confirmTitle}>{tr("发现")} {activeDuplicateNames.length} {tr("个重复文件")}</h3><p style={styles.confirmCopy}>{tr("将跳过这些文件，并继续导入其余音频")}</p><div style={styles.duplicateFiles}>{activeDuplicateNames.map(name => <div key={name}>{name}</div>)}</div><span style={styles.confirmActions}><button data-arkme-feedback="primary" type="button" style={styles.primaryButton} onClick={skipDuplicateRows}>{tr("跳过并继续")}</button></span></section></div>}
      {jobDeletion !== undefined && <div style={styles.modalBackdrop}><section role="dialog" aria-modal="true" aria-label={tr("确认删除录音")} style={styles.confirmDialog}><h3 style={styles.confirmTitle}>{tr("是否删除")} {recordingDisplayName(jobDeletion.kind === 'job' ? jobDeletion.job : jobDeletion.task)} ?</h3><p style={styles.confirmCopy}>{tr("删除后无法恢复")}</p><span style={styles.confirmActions}><button data-arkme-feedback="neutral" type="button" aria-label={tr("取消删除")} style={styles.secondaryButton} onClick={() => { setJobDeletion(undefined) }}>{tr("取消")}</button><button data-arkme-feedback="primary" type="button" aria-label={tr("确认删除")} style={styles.primaryButton} onClick={() => { const target = jobDeletion; setJobDeletion(undefined); if (target.kind === 'job') void mutateJob('recordings.import.cancel', target.job); else void mutateOwner({ kind: 'delete', sessionRef: target.task.sessionRef }, target.history) }}>{tr("确认")}</button></span></section></div>}
      {ownershipChange !== undefined && <div style={styles.modalBackdrop}><section role="dialog" aria-modal="true" aria-label={tr("确认修改数据归属")} style={styles.confirmDialog}><h3 style={styles.confirmTitle}>{tr("确定修改音频文件的数据归属吗？")}</h3><p style={styles.confirmCopy}>{tr("我的数据写入时间轴，他人仅保存")}</p><span style={styles.confirmActions}><button data-arkme-feedback="neutral" type="button" aria-label={tr("取消")} style={styles.secondaryButton} onClick={() => { setOwnershipChange(undefined) }}>{tr("取消")}</button><button data-arkme-feedback="primary" type="button" aria-label={tr("确认")} style={styles.primaryButton} onClick={() => { const target = ownershipChange; setOwnershipChange(undefined); if (target.kind === 'staged') void editStagedMetadata(target.id, { ownership: target.ownership }); else void mutateOwner({ kind: 'ownership', sessionRef: target.sessionRef, ownership: target.ownership }, target.history) }}>{tr("确认")}</button></span></section></div>}
      {processingDetails !== undefined && processingSource !== undefined && (() => {
        const progressRows = processingSource.rows
        return <div role="presentation" style={{ position: 'fixed', zIndex: 7, inset: 0 }} onMouseDown={event => { if (event.target === event.currentTarget) setProcessingDetails(undefined) }}>
          <section aria-label={tr("{v0}处理耗时详情", { v0: processingSource.displayName })} style={{ ...styles.detailsPopover, left: processingDetails.left, top: processingDetails.top, width: processingDetails.width }}>
            <div style={styles.detailsTitle}><span>{tr("处理耗时")}</span><ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭 {v0}处理耗时详情", { v0: processingSource.displayName })} style={styles.iconButton} onClick={() => { setProcessingDetails(undefined) }} /></div>
            <div style={{ ...styles.detailsGrid, ...styles.detailsHeader }}>
              <span style={styles.detailsPhaseCell}>{tr("阶段 / 模型")}</span><span style={styles.detailsCell}>{tr("状态")}</span><span style={styles.detailsCell}>{tr("开始时间")}</span><span style={styles.detailsCell}>{tr("结束时间")}</span><span style={styles.detailsCell} title={tr("包含排队等待，不代表网络传输耗时")}>{tr("用户耗时")}</span><span style={styles.detailsCell}>{tr("模型耗时")}</span><span style={styles.detailsCell}>{tr("关系 / 说明")}</span>
            </div>
            {progressRows.length === 0
              ? <div style={{ ...styles.empty, minHeight: processingPopoverMetrics.emptyHeight, padding: '0 12px' }}>{tr("暂无耗时信息")}</div>
              : progressRows.map((row, index) => <div key={row.key} style={{ ...styles.detailsGrid, ...styles.detailsRow, ...(index === progressRows.length - 1 ? { borderBottom: 0 } : {}) }}>
                <span style={styles.detailsPhaseCell} title={row.modelTooltip}>{row.phaseLabel}</span>
                <span style={styles.detailsStatus}><span style={{ ...styles.detailsStatusDot, background: progressStatusColor(row.status) }} /><span style={styles.detailsCell}>{progressStatusLabel(row)}</span></span>
                <span style={styles.detailsCell} title={compactClock(row.startedAtMillis)}>{compactClock(row.startedAtMillis)}</span>
                <span style={styles.detailsCell} title={compactClock(row.endedAtMillis)}>{compactClock(row.endedAtMillis)}</span>
                <span style={styles.detailsCell}>{progressUserDuration(row, processingSource, durationNowMillis)}</span>
                <span style={styles.detailsCell}>{progressModelDuration(row)}</span>
                <span style={styles.detailsCell} title={row.relationTooltip}>{row.relationLabel}</span>
              </div>)}
          </section>
        </div>
      })()}
      {statusDetails !== undefined && (() => {
        const liveTask = visibleJobs.find(item => ('importRef' in item ? item.importRef : item.taskKey) === statusDetails.key)
          ?? history?.items.find(item => item.taskKey === statusDetails.key)
        if (!liveTask) return null
        return <div role="tooltip" aria-label={tr("{v0}上传状态详情", { v0: recordingDisplayName(liveTask) })} style={{ ...styles.statusTooltip, left: statusDetails.left, top: statusDetails.top }}>{taskStatusTitle(liveTask)}</div>
      })()}
    </dialog>
  </>
})
