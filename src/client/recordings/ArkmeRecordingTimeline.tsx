import { getArkmeDisplayTimeZone, useArkmeDisplayTimeZone } from '../display-time-zone.js'
import { recordingBatchOffset } from '../../recording-time.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from '../locale.js'
import type { ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { MagnifyingGlassMinus } from '@phosphor-icons/react/dist/icons/MagnifyingGlassMinus'
import { MagnifyingGlassPlus } from '@phosphor-icons/react/dist/icons/MagnifyingGlassPlus'
import type { RecordingReadingRange } from './useRecordingReadingPosition.js'
import type { ArkmeRecordingCoverageInterval, ArkmeRecordingDailyMetrics } from '../../types.js'
import type { RecordingTimelineItem } from './recording-day-overview.js'
import { localizeFallbackOriginDisplayName, type RecordingOriginVisual } from './recording-origin-presentation.js'
import { recordingTextCount } from '../../recording-daily-metrics.js'
import { RecordingPlaybackToggle } from './RecordingPlaybackToggle.js'
import { RecordingDailyMetrics } from './RecordingDailyMetrics.js'
import { arkmeTheme } from '../arkme-theme.js'
import { ArkmeUserAvatar } from '../ArkmeAvatar.js'
import { recordingSpeakerColor } from './recording-speaker-presentation.js'
import { coverageStatusLabel } from './recording-coverage.js'
import { useRecordingBreathStyle } from './recording-breath.js'
import { recordingConsistencyLabel, useRecordingConsistency } from './use-recording-consistency.js'

const desktop = {
  base: arkmeTheme.base, surface: arkmeTheme.layer2, hover: arkmeTheme.hover, border: arkmeTheme.border,
  text: arkmeTheme.text, secondary: arkmeTheme.secondary, tertiary: arkmeTheme.tertiary,
  timelineBlue: arkmeTheme.info,
  // Some host themes resolve layer-2 to the same white as the page. Keep the
  // empty track visible by deriving its neutral contrast from the text color.
  track: `color-mix(in srgb, ${arkmeTheme.text} 7%, ${arkmeTheme.base})`,
  trackBorder: `color-mix(in srgb, ${arkmeTheme.text} 16%, ${arkmeTheme.base})`,
  tick: `color-mix(in srgb, ${arkmeTheme.text} 20%, ${arkmeTheme.base})`,
  coverage: `color-mix(in srgb, ${arkmeTheme.info} 32%, ${arkmeTheme.layer2})`,
}

export const RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS = [
  86_400, 43_200, 21_600, 10_800, 7_200, 3_600, 1_800, 900,
  600, 300, 180, 60, 30, 15, 10, 5,
] as const

const DAY_MILLIS = 86_400_000
const DEFAULT_RECORDING_ZOOM_INDEX = 6
const WHEEL_ZOOM_THRESHOLD = 24
const SPEAKER_ITEM_WIDTH = 96
const SPEAKER_LEGEND_PADDING = 6
const SPEAKER_LEGEND_CARET_WIDTH = 16

function clampWindowStart(value: number, visibleMillis: number, dayStart: number, dayEnd: number): number {
  return Math.min(Math.max(dayStart, dayEnd - visibleMillis), Math.max(dayStart, value))
}

export function recordingTimelineDayBounds(items: readonly Pick<RecordingTimelineItem, 'startAtMillis'>[]): { start: number; end: number } {
  const first = items[0]?.startAtMillis ?? Date.now()
  const day = new Date(first)
  day.setHours(0, 0, 0, 0)
  return { start: day.getTime(), end: day.getTime() + DAY_MILLIS }
}

export function recordingSegmentLayout(start: number, end: number, windowStart: number, windowEnd: number): {
  leftPercent: number
  widthPercent: number
} {
  const span = Math.max(1, windowEnd - windowStart)
  const clippedStart = Math.min(windowEnd, Math.max(windowStart, start))
  const clippedEnd = Math.min(windowEnd, Math.max(clippedStart, end))
  return {
    leftPercent: (clippedStart - windowStart) / span * 100,
    widthPercent: (clippedEnd - clippedStart) / span * 100,
  }
}

export function recordingTimelineSeekMillis(ratio: number, windowStart: number, windowEnd: number): number {
  const bounded = Math.min(1, Math.max(0, ratio))
  return Math.round(windowStart + (windowEnd - windowStart) * bounded)
}

export function recordingTimelineZoomStart(input: {
  currentStart: number
  currentVisibleMillis: number
  targetVisibleMillis: number
  anchorMillis: number
  anchorRatio: number
  dayStart: number
  dayEnd: number
}): number {
  const ratio = Math.min(1, Math.max(0, input.anchorRatio))
  return clampWindowStart(
    input.anchorMillis - input.targetVisibleMillis * ratio,
    input.targetVisibleMillis,
    input.dayStart,
    input.dayEnd,
  )
}

export function recordingTimelinePanStart(
  currentStart: number,
  deltaPixels: number,
  viewportWidth: number,
  visibleMillis: number,
  dayStart: number,
  dayEnd: number,
): number {
  const deltaMillis = deltaPixels / Math.max(1, viewportWidth) * visibleMillis
  return clampWindowStart(currentStart - deltaMillis, visibleMillis, dayStart, dayEnd)
}

export function recordingTimelineFollowStart(
  playheadMillis: number,
  currentStart: number,
  visibleMillis: number,
  dayStart: number,
  dayEnd: number,
): number {
  const safeStart = currentStart + visibleMillis * .15
  const safeEnd = currentStart + visibleMillis * .85
  if (playheadMillis >= safeStart && playheadMillis <= safeEnd) return currentStart
  return clampWindowStart(playheadMillis - visibleMillis / 2, visibleMillis, dayStart, dayEnd)
}

export function recordingTimelineWheelZoom(accumulatedDelta: number, delta: number, deltaMode = 0): {
  accumulatedDelta: number
  zoomStep: -1 | 0 | 1
} {
  const normalizedDelta = delta * (deltaMode === 1 ? 16 : deltaMode === 2 ? 120 : 1)
  const nextDelta = accumulatedDelta !== 0 && Math.sign(accumulatedDelta) !== Math.sign(normalizedDelta)
    ? normalizedDelta
    : accumulatedDelta + normalizedDelta
  if (Math.abs(nextDelta) < WHEEL_ZOOM_THRESHOLD) return { accumulatedDelta: nextDelta, zoomStep: 0 }
  return { accumulatedDelta: 0, zoomStep: nextDelta > 0 ? -1 : 1 }
}

export function recordingTimelineInitialView(
  items: readonly Pick<RecordingTimelineItem, 'startAtMillis'>[],
  dayStart: number,
  dayEnd: number,
): { zoomIndex: number; windowStart: number } {
  const first = items[0]
  if (first === undefined) return { zoomIndex: 0, windowStart: dayStart }
  const visibleMillis = RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[DEFAULT_RECORDING_ZOOM_INDEX]! * 1_000
  return {
    zoomIndex: DEFAULT_RECORDING_ZOOM_INDEX,
    windowStart: clampWindowStart(first.startAtMillis - 5 * 60_000, visibleMillis, dayStart, dayEnd),
  }
}

export interface ArkmeVisibleTimelineItem {
  item: RecordingTimelineItem
  startAtMillis: number
  endAtMillis: number
  aggregatedCount: number
  isMixedSpeakerAggregate: boolean
  originKeys: readonly string[]
}

export function recordingTimelineSpeakerIdentity(item: RecordingTimelineItem): string {
  return item.isBackground ? 'background' : item.speakerKey
}

export function recordingVisibleTimelineItems(
  items: readonly RecordingTimelineItem[],
  windowStart: number,
  windowEnd: number,
  maxNodes = 480,
): ArkmeVisibleTimelineItem[] {
  const visible = items
    .filter(item => item.endAtMillis > item.startAtMillis && item.endAtMillis > windowStart && item.startAtMillis < windowEnd)
    .toSorted((left, right) => left.startAtMillis - right.startAtMillis || left.endAtMillis - right.endAtMillis)
  const slots = Number.isFinite(maxNodes) ? Math.max(1, Math.floor(maxNodes)) : 480
  if (visible.length <= slots) return visible.map(item => ({
    item,
    startAtMillis: item.startAtMillis,
    endAtMillis: item.endAtMillis,
    aggregatedCount: 1,
    isMixedSpeakerAggregate: false,
    originKeys: item.originKey ? [item.originKey] : [],
  }))
  const span = Math.max(1, windowEnd - windowStart)
  const binMillis = span / slots
  const buckets = new Map<number, RecordingTimelineItem[]>()
  for (const item of visible) {
    const clampedStart = Math.max(windowStart, item.startAtMillis)
    const binIndex = Math.min(slots - 1, Math.max(0, Math.floor((clampedStart - windowStart) / binMillis)))
    const bucket = buckets.get(binIndex)
    if (bucket !== undefined) bucket.push(item)
    else buckets.set(binIndex, [item])
  }
  const aggregated: ArkmeVisibleTimelineItem[] = []
  for (const bucket of buckets.values()) {
    const first = bucket[0]
    if (first === undefined) continue
    let startAtMillis = first.startAtMillis
    let endAtMillis = first.endAtMillis
    const speakers = new Set<string>()
    for (const item of bucket) {
      if (item.startAtMillis < startAtMillis) startAtMillis = item.startAtMillis
      if (item.endAtMillis > endAtMillis) endAtMillis = item.endAtMillis
      speakers.add(recordingTimelineSpeakerIdentity(item))
    }
    const originKeys = [...new Set(bucket.map(item => item.originKey).filter((key): key is string => Boolean(key)))]
    aggregated.push({
      item: first,
      startAtMillis,
      endAtMillis,
      aggregatedCount: bucket.length,
      isMixedSpeakerAggregate: speakers.size > 1,
      originKeys,
    })
  }
  return aggregated
}

function durationLabel(seconds: number): string {
  if (seconds >= 3_600) return tr("{v0}小时", { v0: String(seconds / 3_600) })
  if (seconds >= 60) return tr("{v0}分钟", { v0: String(seconds / 60) })
  return tr("{v0}秒", { v0: String(seconds) })
}

function speakerStatsDurationLabel(durationMillis: number): string {
  const seconds = Math.max(0, Math.round(durationMillis / 1_000))
  if (seconds < 60) return tr("{v0}秒", { v0: String(seconds) })
  if (seconds < 3_600) {
    const minutes = Math.floor(seconds / 60)
    const remainingSeconds = seconds % 60
    return remainingSeconds > 0 ? tr("{v0}分{v1}秒", { v0: String(minutes), v1: String(remainingSeconds) }) : tr("{v0}分钟", { v0: String(minutes) })
  }
  const hours = Math.floor(seconds / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  return minutes > 0 ? tr("{v0}小时{v1}分", { v0: String(hours), v1: String(minutes) }) : tr("{v0}小时", { v0: String(hours) })
}

function timeLabel(value: number, showSeconds = true): string {
  const zone = getArkmeDisplayTimeZone()
  const offset = zone ? recordingBatchOffset(value, zone) : -new Date(value).getTimezoneOffset() * 60_000
  return new Date(value + offset).toISOString().slice(11, showSeconds ? 19 : 16)
}

const TIMELINE_TICK_STEPS_SECONDS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800,
  3_600, 7_200, 10_800, 14_400, 21_600, 43_200, 86_400,
] as const

export function recordingTimelineTickTimes(windowStart: number, windowEnd: number): number[] {
  const visibleSeconds = Math.max(1, (windowEnd - windowStart) / 1_000)
  const targetStep = visibleSeconds / 6
  const stepSeconds = TIMELINE_TICK_STEPS_SECONDS.reduce((closest, candidate) => (
    Math.abs(candidate - targetStep) < Math.abs(closest - targetStep) ? candidate : closest
  ))
  const stepMillis = stepSeconds * 1_000
  const firstTick = Math.ceil(windowStart / stepMillis) * stepMillis
  const ticks: number[] = []
  for (let value = firstTick; value < windowEnd; value += stepMillis) ticks.push(value)
  return ticks
}

const styles: Record<string, CSSProperties> = {
  shell: { display: 'grid', gap: 8, padding: '4px 8px', boxSizing: 'border-box', background: desktop.base },
  overviewRow: { position: 'relative', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', alignItems: 'start', gap: 0 },
  overviewColumn: { minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 4, paddingBottom: 1, position: 'relative' },
  overview: { position: 'relative', overflow: 'hidden', height: 18, boxSizing: 'border-box', touchAction: 'none', borderRadius: 10, border: `1px solid ${desktop.trackBorder}`, background: desktop.track, cursor: 'pointer' },
  overviewSegment: { position: 'absolute', top: 5, height: 6, minWidth: 2, borderRadius: 3, pointerEvents: 'none' },
  overviewWindow: { position: 'absolute', zIndex: 3, top: 0, bottom: 0, minWidth: 2, boxSizing: 'border-box', border: `1px solid ${desktop.secondary}`, borderRadius: 10, background: 'transparent', pointerEvents: 'none' },
  overviewLabels: { position: 'relative', height: 11, color: desktop.tertiary, fontSize: 10, lineHeight: '11px', fontVariantNumeric: 'tabular-nums', pointerEvents: 'none' },
  overviewLabel: { position: 'absolute', transform: 'translateX(-50%)', whiteSpace: 'nowrap' },
  detailPopover: { position: 'absolute', zIndex: 20, top: '100%', width: 'min(560px, 100%)', boxSizing: 'border-box', padding: '8px 12px', border: `1px solid ${desktop.border}`, borderRadius: 10, background: desktop.base, boxShadow: arkmeTheme.shadow },
  zoomControls: { height: 20, display: 'flex', alignItems: 'center', gap: 10, color: desktop.text },
  zoomButton: { width: 16, height: 16, padding: 0, display: 'grid', placeItems: 'center', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' },
  zoomHint: { marginLeft: -2, color: desktop.tertiary, fontSize: 10, lineHeight: '20px', whiteSpace: 'nowrap' },
  followButton: { height: 20, padding: '0 6px', border: 0, borderRadius: 4, background: desktop.hover, color: desktop.secondary, cursor: 'pointer', fontSize: 10 },
  track: { minWidth: 0, minHeight: 0, position: 'relative', paddingTop: 24, touchAction: 'none', userSelect: 'none' },
  detailRail: { position: 'relative', overflow: 'hidden', height: 18, boxSizing: 'border-box', border: `1px solid ${desktop.trackBorder}`, borderRadius: 10, background: desktop.track, cursor: 'grab' },
  segment: { position: 'absolute', top: 1, bottom: 1, minWidth: 2, padding: 0, border: 0, borderRadius: 0, cursor: 'pointer', opacity: .96 },
  tickLabels: { position: 'relative', height: 14, display: 'block', color: desktop.tertiary, fontSize: 10, lineHeight: '14px', fontVariantNumeric: 'tabular-nums', pointerEvents: 'none' },
  tickLabel: { position: 'absolute', transform: 'translateX(-50%)', whiteSpace: 'nowrap' },
  playhead: { position: 'absolute', zIndex: 4, top: 0, bottom: 0, width: 2, transform: 'translateX(-1px)', background: desktop.timelineBlue, pointerEvents: 'none' },
  playheadCap: { position: 'absolute', top: -1, left: -4, width: 10, height: 5, borderRadius: '0 0 10px 10px', background: desktop.timelineBlue },
  legend: { minWidth: 0, position: 'relative', margin: 0, color: desktop.secondary, fontSize: 12 },
  legendBackdrop: { position: 'fixed', zIndex: 11, inset: 0, padding: 0, border: 0, background: 'transparent', cursor: 'default' },
  legendSummary: { height: 28, boxSizing: 'border-box', padding: `4px ${SPEAKER_LEGEND_PADDING}px`, display: 'flex', alignItems: 'center', cursor: 'pointer', listStyle: 'none', border: `1px solid ${desktop.border}`, borderRadius: 6, background: desktop.base },
  legendItems: { minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', overflow: 'hidden' },
  legendItem: { width: SPEAKER_ITEM_WIDTH, flex: 'none', minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '0 4px', boxSizing: 'border-box', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', whiteSpace: 'nowrap' },
  legendName: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: desktop.text, fontWeight: 500 },
  legendDot: { width: 12, height: 12, flex: 'none', borderRadius: '50%' },
  moreChip: { flex: 'none', boxSizing: 'border-box', padding: '0 6px', textAlign: 'center', whiteSpace: 'nowrap', borderRadius: 10, background: desktop.hover, color: desktop.tertiary, fontSize: 11, lineHeight: '16px', fontWeight: 500 },
  legendPanel: { position: 'absolute', zIndex: 12, top: 31, left: 0, right: 0, maxHeight: 420, overflowY: 'auto', border: `1px solid ${desktop.border}`, borderRadius: 12, background: desktop.base, boxShadow: arkmeTheme.shadow },
  legendPanelList: { padding: '8px 0', display: 'grid' },
  legendPanelItem: { minWidth: 0, padding: '8px 12px' },
  legendPanelPrimary: { minWidth: 0, display: 'grid', gridTemplateColumns: '80px minmax(80px,1fr) 40px', alignItems: 'center' },
  legendPanelMeta: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', rowGap: 3, marginTop: 5 },
  legendPanelIdentity: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 },
  legendPanelTimeline: { position: 'relative', height: 6, margin: '0 6px 0 10px', overflow: 'hidden', borderRadius: 11, background: desktop.surface },
  legendPanelTimelineSegment: { position: 'absolute', top: 0, bottom: 0, minWidth: 2, borderRadius: 3 },
  legendMetric: { color: desktop.tertiary, fontSize: 10, lineHeight: '15px', letterSpacing: '.117px', textAlign: 'center', whiteSpace: 'nowrap' },
  defaultControl: { height: 28, display: 'flex', alignItems: 'center', color: desktop.text, fontSize: 12, lineHeight: '16px' },
  defaultLegend: { display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 12 },
  defaultIndicator: { width: 16, height: 16, flex: 'none', borderRadius: 4 },
  emptyControl: { height: 28, display: 'flex', alignItems: 'center', color: desktop.secondary, fontSize: 12, fontWeight: 500, lineHeight: '16px', letterSpacing: '.24px' },
  emptyIndicator: { width: 16, height: 16, flex: 'none', marginRight: 6, borderRadius: 4, background: desktop.hover },
  importButton: { height: 20, marginLeft: 6, padding: 0, display: 'inline-flex', alignItems: 'center', gap: 2, border: 0, background: 'transparent', color: desktop.timelineBlue, cursor: 'pointer', font: 'inherit', fontSize: 12, fontWeight: 500, lineHeight: '16px', letterSpacing: '.24px' },
  loadingControl: { width: 200, height: 16, alignSelf: 'center', borderRadius: 8, background: desktop.hover },
}

export function ArkmeRecordingTimeline({ items: allItems, coverage = [], coverageState = 'ready', dailyMetrics, metricsLoading, textCountLoading = false, arrangementEntry, dayStartMillis, dayEndMillis, playheadMillis, readingRange, onNavigateAtMillis, isPlaying, hasActivePlayback = false, playbackLoading = false, loading = false, emptyState, visibleOriginKeys = null, originSlotByKey, originVisualByKey, onEditSpeaker, onReviewSpeaker, onImportAudio, onSelectAtMillis, onTogglePlayback }: {
  items: RecordingTimelineItem[]
  coverage?: readonly ArkmeRecordingCoverageInterval[]
  coverageState?: 'ready' | 'partial' | 'error'
  dailyMetrics?: (ArkmeRecordingDailyMetrics & { speakerTextCounts?: Readonly<Record<string, number>> }) | undefined
  metricsLoading?: boolean
  textCountLoading?: boolean
  arrangementEntry?: ReactNode
  dayStartMillis?: number
  dayEndMillis?: number
  playheadMillis?: number
  readingRange?: RecordingReadingRange | undefined
  onNavigateAtMillis?(value: number): void
  isPlaying: boolean
  hasActivePlayback?: boolean
  playbackLoading?: boolean
  loading?: boolean
  emptyState?: boolean
  visibleOriginKeys?: readonly string[] | null
  originSlotByKey?: ReadonlyMap<string, string>
  originVisualByKey?: ReadonlyMap<string, RecordingOriginVisual>
  onEditSpeaker?(item: RecordingTimelineItem, anchor: { left: number; right: number; top: number; bottom: number }): void
  onReviewSpeaker?(item: RecordingTimelineItem, anchor: { left: number; right: number; top: number; bottom: number }): void
  onImportAudio?(): void
  onSelectAtMillis(value: number): void
  onTogglePlayback(): void
}) {
  useArkmeLocale()
  const timeZone = useArkmeDisplayTimeZone()
  // Keep the transcript list available, but its timeline must share the coverage ownership scope.
  const items = useMemo(() => allItems.filter(item => item.recordingBelongsToViewer !== false).flatMap(item => {
    if (!item.activeRanges?.length) return [item]
    return item.activeRanges.map((range, index) => ({
      ...item, ...range, itemId: `${item.itemId}:active-range:${index}`, ...(index ? { textCount: 0 } : {}),
    }))
  }), [allItems])
  const hasRecording = items.length > 0 || coverage.length > 0
  const showEmptyState = !loading && !hasRecording && coverageState === 'ready' && (emptyState ?? true)
  const live = coverage.find(range => range.status === 'recording')
  const breathStyle = useRecordingBreathStyle(live !== undefined, live?.startAtMillis ?? 0)
  const speechItems = useMemo(() => items.filter(item => !item.isBackground), [items])
  const derivedBounds = useMemo(() => recordingTimelineDayBounds(items), [items])
  const bounds = useMemo(() => ({
    start: dayStartMillis ?? derivedBounds.start,
    end: dayEndMillis ?? (dayStartMillis ?? derivedBounds.start) + DAY_MILLIS,
  }), [dayStartMillis, dayEndMillis, derivedBounds.start])
  const dayLength = Math.max(1, bounds.end - bounds.start)
  const overviewTicks = useMemo(() => Array.from({ length: Math.ceil(dayLength / 3_600_000) - 1 }, (_, index) => {
    const elapsed = (index + 1) * 3_600_000
    const label = timeLabel(bounds.start + elapsed, false)
    return { elapsed, left: elapsed / dayLength * 100, label, major: ['06:00', '12:00', '18:00'].includes(label) }
  }), [bounds.start, dayLength, timeZone])
  const overviewLabels = dayLength === DAY_MILLIS
    ? ['00:00', '06:00', '12:00', '18:00', '24:00'].map((label, index) => ({ label, left: index * 25 }))
    : [{ label: timeLabel(bounds.start, false), left: 0 }, ...overviewTicks.filter(tick => tick.major), { label: '24:00', left: 100 }]
  const initialView = recordingTimelineInitialView(items, bounds.start, bounds.end)
  const [focusZoomIndex, setFocusZoomIndex] = useState(initialView.zoomIndex)
  const [focusWindowStart, setFocusWindowStart] = useState(initialView.windowStart)
  // Hover is a temporary view; reading/playback can keep updating the saved focus.
  const [preview, setPreview] = useState<{ windowStart: number; zoomIndex: number }>()
  const zoomIndex = preview?.zoomIndex ?? focusZoomIndex
  const windowStart = preview?.windowStart ?? focusWindowStart
  const visibleMillis = RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[zoomIndex]! * 1_000
  const focusVisibleMillis = RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[focusZoomIndex]! * 1_000
  const setWindowStart = (value: number) => {
    if (preview !== undefined) setPreview({ ...preview, windowStart: value })
    else setFocusWindowStart(value)
  }
  const [followPlayback, setFollowPlayback] = useState(true)
  const [detailOpen, setDetailOpen] = useState(false)
  const detailId = useId()
  const overviewRef = useRef<HTMLDivElement>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const navigationRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>()
  const suppressFocus = useRef(false)
  const cancelClose = () => { clearTimeout(closeTimer.current); closeTimer.current = undefined }
  const openDetail = () => { cancelClose(); if (hasRecording) setDetailOpen(true) }
  const closeDetail = () => { cancelClose(); setDetailOpen(false); setPreview(undefined) }
  const scheduleClose = () => {
    cancelClose()
    closeTimer.current = setTimeout(() => {
      if (typeof document !== 'undefined' && detailRef.current?.contains(document.activeElement)) return
      closeDetail()
    }, 180)
  }
  useEffect(() => () => { clearTimeout(closeTimer.current) }, [])
  useEffect(() => {
    if (!detailOpen || typeof document === 'undefined') return
    const closeOutside = (event: PointerEvent) => { if (!navigationRef.current?.contains(event.target as Node)) closeDetail() }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [detailOpen])
  const dragRef = useRef<{ x: number; start: number; moved: boolean; segment?: ArkmeVisibleTimelineItem }>()
  const overviewDragRef = useRef(false)
  const overviewTargetRef = useRef<number>()
  const wheelDeltaRef = useRef(0)
  const legendRef = useRef<HTMLDetailsElement>(null)
  const legendSummaryRef = useRef<HTMLElement>(null)
  const [legendOpen, setLegendOpen] = useState(false)
  const [speakerCapacity, setSpeakerCapacity] = useState<number>()
  const firstItemStart = items[0]?.startAtMillis

  useEffect(() => {
    const next = recordingTimelineInitialView(items, bounds.start, bounds.end)
    setFocusZoomIndex(next.zoomIndex)
    setFocusWindowStart(next.windowStart)
    setPreview(undefined)
    setDetailOpen(false)
    setFollowPlayback(true)
  }, [bounds.end, bounds.start, firstItemStart])

  useEffect(() => {
    if (!followPlayback || playheadMillis === undefined) return
    setFocusWindowStart(current => recordingTimelineFollowStart(playheadMillis, current, focusVisibleMillis, bounds.start, bounds.end))
  }, [bounds.end, bounds.start, followPlayback, playheadMillis, focusVisibleMillis])

  // Explicit playback resumes following audio; subsequent transcript scrolling takes priority.
  useEffect(() => { if (isPlaying) setFollowPlayback(true) }, [isPlaying])

  // Reading moves the focus window without seeking or starting audio. Manual pan/zoom
  // remains in place until the transcript advances to another row.
  const readingAtMillis = readingRange?.startAtMillis
  useEffect(() => {
    if (readingAtMillis === undefined || readingAtMillis < bounds.start || readingAtMillis >= bounds.end) return
    setFollowPlayback(false)
    setFocusWindowStart(current => recordingTimelineFollowStart(readingAtMillis, current, focusVisibleMillis, bounds.start, bounds.end))
  }, [readingAtMillis, bounds.start, bounds.end])

  const windowEnd = Math.min(bounds.end, windowStart + visibleMillis)
  const computeSlots = (originKeys: readonly string[]): string | undefined => {
    if (!originSlotByKey || originKeys.length === 0) return undefined
    const slots = [...new Set(originKeys.map(key => originSlotByKey.get(key)).filter((slot): slot is string => Boolean(slot)))]
    return slots.length > 0 ? slots.join(' ') : undefined
  }
  const visibleItems = useMemo(
    () => recordingVisibleTimelineItems(speechItems, windowStart, windowEnd).map(item => ({
      ...item,
      originSlots: computeSlots(item.originKeys),
    })),
    [speechItems, windowEnd, windowStart, originSlotByKey],
  )
  const overviewItems = useMemo(
    () => recordingVisibleTimelineItems(speechItems, bounds.start, bounds.end).map(item => ({
      ...item,
      originSlots: computeSlots(item.originKeys),
    })),
    [bounds.end, bounds.start, speechItems, originSlotByKey],
  )
  const allDaySpeakers = useMemo(() => {
    const speakers = new Map<string, { key: string; label: string; colorIndex: number; avatarRef?: string; durationMillis: number; items: RecordingTimelineItem[]; mergedSegments: Array<{ startAtMillis: number; endAtMillis: number }> }>()
    for (const item of items) {
      if (item.isBackground || item.speakerProvisional) continue
      const key = recordingTimelineSpeakerIdentity(item)
      const current = speakers.get(key) ?? {
        key,
        label: item.speakerLabel,
        colorIndex: item.speakerColorIndex,
        ...(item.speakerAvatarRef === undefined ? {} : { avatarRef: item.speakerAvatarRef }),
        durationMillis: 0,
        items: [],
        mergedSegments: [],
      }
      current.items.push(item)
      speakers.set(key, current)
    }
    for (const speaker of speakers.values()) {
      const ordered = speaker.items.toSorted((left, right) => left.startAtMillis - right.startAtMillis)
      for (const item of ordered) {
        const last = speaker.mergedSegments.at(-1)
        if (last !== undefined && item.startAtMillis - last.endAtMillis <= 2_000) {
          last.endAtMillis = Math.max(last.endAtMillis, item.endAtMillis)
        } else {
          speaker.mergedSegments.push({ startAtMillis: item.startAtMillis, endAtMillis: item.endAtMillis })
        }
      }
      speaker.durationMillis = speaker.mergedSegments.reduce((sum, segment) => sum + Math.max(0, segment.endAtMillis - segment.startAtMillis), 0)
    }
    return [...speakers.values()].sort((left, right) => right.durationMillis - left.durationMillis)
  }, [items])
  const speakerAnchorItem = (speaker: { items: RecordingTimelineItem[] }) => speaker.items.find(item => item.itemRef) ?? speaker.items[0]!
  const totalSpeakerDurationMillis = allDaySpeakers.reduce((sum, speaker) => sum + speaker.durationMillis, 0)
  const consistency = useRecordingConsistency(loading ? [] : allDaySpeakers.map(speaker => speakerAnchorItem(speaker).itemRef).filter(Boolean))
  const consistencyByRef = new Map(consistency.groups.map(group => [group.anchorRef, group]))
  const reviewSpeaker = (event: React.MouseEvent<HTMLButtonElement>, item: RecordingTimelineItem) => {
    event.preventDefault(); event.stopPropagation()
    const bounds = event.currentTarget.getBoundingClientRect()
    if (legendRef.current) legendRef.current.open = false
    setLegendOpen(false)
    ;(onReviewSpeaker ?? onEditSpeaker)?.(item, { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom })
  }
  const speakerCount = allDaySpeakers.length
  // Keep the badge width stable as its count changes, including across digit boundaries.
  const moreChipWidth = Math.max(30, 14 + (String(speakerCount).length + 1) * 7)
  const visibleSpeakerCount = Math.min(speakerCount, speakerCapacity ?? speakerCount)
  const hiddenSpeakerCount = speakerCount - visibleSpeakerCount

  useEffect(() => {
    const summary = legendSummaryRef.current
    if (summary === null || typeof window === 'undefined') return
    const measure = () => {
      const availableWidth = Math.max(0, summary.clientWidth - SPEAKER_LEGEND_PADDING * 2 - SPEAKER_LEGEND_CARET_WIDTH)
      // Try fitting everyone before reserving the overflow badge, so it cannot keep
      // the last speaker hidden when the row has enough room without the badge.
      const capacity = availableWidth >= speakerCount * SPEAKER_ITEM_WIDTH
        ? speakerCount
        : Math.max(0, Math.floor((availableWidth - moreChipWidth) / SPEAKER_ITEM_WIDTH))
      setSpeakerCapacity(capacity)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(summary)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [loading, showEmptyState, speakerCount, moreChipWidth])

  useEffect(() => {
    if (allDaySpeakers.length === 0) setLegendOpen(false)
  }, [allDaySpeakers.length])

  const zoomTo = (targetIndex: number, anchorRatio = .5, anchorMillis?: number) => {
    const nextIndex = Math.min(RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS.length - 1, Math.max(0, targetIndex))
    const targetVisibleMillis = RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[nextIndex]! * 1_000
    const effectiveAnchor = anchorMillis ?? (preview !== undefined ? windowStart + visibleMillis * anchorRatio : readingAtMillis ?? playheadMillis ?? windowStart + visibleMillis * anchorRatio)
    const nextStart = recordingTimelineZoomStart({
      currentStart: windowStart,
      currentVisibleMillis: visibleMillis,
      targetVisibleMillis,
      anchorMillis: effectiveAnchor,
      anchorRatio,
      dayStart: bounds.start,
      dayEnd: bounds.end,
    })
    if (preview !== undefined) setPreview({ windowStart: nextStart, zoomIndex: nextIndex })
    else { setFocusWindowStart(nextStart); setFocusZoomIndex(nextIndex) }
  }

  const visibleOriginSet = useMemo(() => (
    visibleOriginKeys && visibleOriginKeys.length > 0 ? new Set(visibleOriginKeys) : null
  ), [visibleOriginKeys])
  const isOriginDimmed = (originKey?: string) => (
    visibleOriginSet !== null && originKey !== undefined && !visibleOriginSet.has(originKey)
  )
  const isBucketOriginDimmed = (originKeys: readonly string[]) => (
    visibleOriginSet !== null && originKeys.length > 0 && originKeys.every(key => !visibleOriginSet.has(key))
  )

  const seekFromPointer = (clientX: number, element: HTMLDivElement, segment?: ArkmeVisibleTimelineItem) => {
    if (segment !== undefined && isBucketOriginDimmed(segment.originKeys)) return
    const item = segment?.aggregatedCount === 1 ? segment.item : undefined
    const rect = element.getBoundingClientRect()
    const seekAtMillis = recordingTimelineSeekMillis((clientX - rect.left) / Math.max(1, rect.width), windowStart, windowEnd)
    if (visibleOriginSet !== null && item === undefined) {
      const hasVisibleAtTime = items.some(candidate => (
        !isOriginDimmed(candidate.originKey) && seekAtMillis >= candidate.startAtMillis && seekAtMillis < candidate.endAtMillis
      ))
      const hasOnlyHiddenAtTime = !hasVisibleAtTime && items.some(candidate => (
        isOriginDimmed(candidate.originKey) && seekAtMillis >= candidate.startAtMillis && seekAtMillis < candidate.endAtMillis
      ))
      if (hasOnlyHiddenAtTime) return
    }
    // A short segment's minimum visual width can extend beyond its actual time interval.
    onSelectAtMillis(item !== undefined && (seekAtMillis < item.startAtMillis || seekAtMillis >= item.endAtMillis)
      ? Math.max(windowStart, item.startAtMillis) : seekAtMillis)
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasRecording || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const segmentIndex = (event.target as HTMLElement | undefined)?.dataset?.recordingSegmentIndex
    const segment = segmentIndex === undefined ? undefined : visibleItems[Number(segmentIndex)]
    dragRef.current = { x: event.clientX, start: windowStart, moved: false,
      ...(segment ? { segment } : {}),
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === undefined) return
    const rect = event.currentTarget.getBoundingClientRect()
    const delta = event.clientX - drag.x
    if (Math.abs(delta) >= 3) drag.moved = true
    if (!drag.moved) return
    if (preview === undefined) setFollowPlayback(false)
    setWindowStart(recordingTimelinePanStart(drag.start, delta, rect.width, visibleMillis, bounds.start, bounds.end))
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    dragRef.current = undefined
    if (drag !== undefined && !drag.moved) seekFromPointer(event.clientX, event.currentTarget, drag.segment)
  }

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!hasRecording) return
    event.preventDefault()
    const wheel = recordingTimelineWheelZoom(wheelDeltaRef.current, event.deltaY, event.deltaMode)
    wheelDeltaRef.current = wheel.accumulatedDelta
    if (wheel.zoomStep === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)))
    const anchorMillis = windowStart + visibleMillis * ratio
    zoomTo(zoomIndex + wheel.zoomStep, ratio, anchorMillis)
  }

  const overviewPlayheadVisible = playheadMillis !== undefined && playheadMillis >= bounds.start && playheadMillis < bounds.end
  const playheadVisible = playheadMillis !== undefined && playheadMillis >= windowStart && playheadMillis <= windowEnd
  const canPlayAtSelection = hasActivePlayback || playheadMillis !== undefined && items.some(item => (
    item.playable !== false && !isOriginDimmed(item.originKey) && playheadMillis >= item.startAtMillis && playheadMillis < item.endAtMillis
  ))
  const playheadPercent = playheadVisible ? (playheadMillis - windowStart) / Math.max(1, windowEnd - windowStart) * 100 : 0
  const renderPlayheadControl = (percent: number, detail = false) => {
    const label = playbackLoading ? '取消录音加载' : isPlaying ? '暂停录音' : '播放录音'
    const disabled = !canPlayAtSelection && !isPlaying && !playbackLoading
    const timeStyle: CSSProperties = { position: 'absolute', top: 4, ...(percent > 85 ? { right: 30 } : { left: 30 }),
      color: desktop.secondary, fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
    return <span data-recording-cursor-control={detail ? 'detail' : 'overview'} style={{ position: 'absolute', zIndex: 7, top: 0,
      left: `clamp(12px, ${percent}%, calc(100% - 12px))`, width: 24, height: 24, transform: 'translateX(-50%)' }}>
      <RecordingPlaybackToggle playing={isPlaying} loading={playbackLoading} disabled={disabled}
        label={detail ? `${label}（详细时间轴）` : label} onToggle={onTogglePlayback}
        style={{ background: detail ? desktop.timelineBlue : arkmeTheme.danger }} />
      {detail ? <span style={timeStyle}>{timeLabel(playheadMillis!)}</span> : <time style={timeStyle}>{timeLabel(playheadMillis!)}</time>}
    </span>
  }
  const overviewWindowLeft = (windowStart - bounds.start) / dayLength * 100
  const overviewWindowWidth = Math.min(100, visibleMillis / dayLength * 100)
  const detailTicks = recordingTimelineTickTimes(windowStart, windowEnd)
  const showTickSeconds = visibleMillis <= 60_000
  const navigateOverview = (clientX: number, element: HTMLDivElement) => {
    const rect = element.getBoundingClientRect()
    const target = recordingTimelineSeekMillis((clientX - rect.left) / Math.max(1, rect.width), bounds.start, bounds.end)
    setFollowPlayback(false)
    setPreview(undefined)
    setFocusZoomIndex(zoomIndex)
    setFocusWindowStart(clampWindowStart(target - visibleMillis / 2, visibleMillis, bounds.start, bounds.end))
    overviewTargetRef.current = target
    openDetail()
  }
  const previewOverview = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasRecording || event.pointerType === 'touch' || overviewDragRef.current) return
    const rect = event.currentTarget.getBoundingClientRect()
    const target = recordingTimelineSeekMillis((event.clientX - rect.left) / Math.max(1, rect.width), bounds.start, bounds.end)
    const previewZoomIndex = preview?.zoomIndex ?? (focusZoomIndex === 0 ? DEFAULT_RECORDING_ZOOM_INDEX : focusZoomIndex)
    const previewVisibleMillis = RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[previewZoomIndex]! * 1_000
    setPreview({ windowStart: clampWindowStart(target - previewVisibleMillis / 2, previewVisibleMillis, bounds.start, bounds.end), zoomIndex: previewZoomIndex })
    openDetail()
  }
  const renderCoverage = (from: number, to: number, overview: boolean) => coverage.filter(range => range.endAtMillis > from && range.startAtMillis < to).map((range, index) => {
    const layout = recordingSegmentLayout(range.startAtMillis, range.endAtMillis, from, to)
    const originLabel = (range.originKey ? originVisualByKey?.get(range.originKey)?.pillLabel : undefined)
      ?? localizeFallbackOriginDisplayName(range.originDisplayName)
    const originPart = originLabel && originLabel !== range.sourceLabel ? ` · ${originLabel}` : ''
    const label = `${timeLabel(range.startAtMillis)}–${timeLabel(range.endAtMillis)} · ${range.sourceLabel}${originPart} · ${coverageStatusLabel[range.status]}`
    const slot = range.originKey ? originSlotByKey?.get(range.originKey) : undefined
    const dimmed = isOriginDimmed(range.originKey)
    return <span key={`${range.startAtMillis}:${range.endAtMillis}:${index}`} data-recording-coverage={range.status}
      data-recording-timeline-origin={slot ? '' : undefined}
      data-origin-slots={slot}
      title={label} aria-label={label} style={{ position: 'absolute', top: 0, bottom: 0, left: `${layout.leftPercent}%`, width: `${layout.widthPercent}%`, minWidth: 2, background: desktop.coverage, ...(dimmed ? { opacity: 0.18 } : {}) }}>
      {range.status === 'recording' && range.endAtMillis <= to && <span aria-hidden data-arkme-recording-breath="dot" style={{ ...breathStyle, position: 'absolute', right: 0, top: overview ? 2 : 5, width: 6, height: 6, borderRadius: '50%', background: arkmeTheme.danger }} />}
    </span>
  })

  return <div style={styles.shell} aria-label={tr("真实录音时间轴")}>
    <div ref={navigationRef} style={styles.overviewRow} data-timeline-layer="overview"
      onPointerEnter={cancelClose} onPointerLeave={scheduleClose}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) scheduleClose() }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !detailOpen) return
        event.preventDefault(); event.stopPropagation(); closeDetail()
        suppressFocus.current = true; overviewRef.current?.focus({ preventScroll: true }); suppressFocus.current = false
      }}>

      <div style={overviewPlayheadVisible ? { ...styles.overviewColumn, paddingTop: 26 } : styles.overviewColumn} aria-label={tr("24 小时概览")}>
        <div
          style={{ ...styles.overview, ...(!hasRecording ? { cursor: 'default' } : {}) }}
          ref={overviewRef}
          tabIndex={hasRecording ? 0 : -1}
          aria-controls={detailId}
          aria-expanded={detailOpen && hasRecording}
          onFocus={() => { if (!suppressFocus.current) { setPreview(undefined); openDetail() } }}
          onKeyDown={event => {
            if (!hasRecording) return
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setPreview(undefined); openDetail() }
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault(); openDetail(); setFollowPlayback(false)
              const target = clampWindowStart(windowStart + (event.key === 'ArrowLeft' ? -1 : 1) * visibleMillis, visibleMillis, bounds.start, bounds.end)
              setPreview(undefined); setFocusZoomIndex(zoomIndex); setFocusWindowStart(target); onNavigateAtMillis?.(target)
            }
          }}
          role="scrollbar"
          aria-label={tr("24 小时缩略导航")}
          aria-orientation="horizontal"
          aria-valuemin={bounds.start}
          aria-valuemax={bounds.end}
          aria-valuenow={focusWindowStart}
          onPointerEnter={previewOverview}
          onPointerLeave={scheduleClose}
          onPointerDown={event => {
            if (!hasRecording || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            overviewDragRef.current = true
            navigateOverview(event.clientX, event.currentTarget)
          }}
          onPointerMove={event => {
            if (overviewDragRef.current) { navigateOverview(event.clientX, event.currentTarget); return }
            previewOverview(event)
          }}
          onPointerUp={() => {
            if (overviewDragRef.current && overviewTargetRef.current !== undefined) onNavigateAtMillis?.(overviewTargetRef.current)
            overviewDragRef.current = false
          }}
          onPointerCancel={() => { overviewDragRef.current = false }}
        >
          {overviewTicks.map((tick, index) => <span key={tick.elapsed} aria-hidden data-recording-hour-tick={index + 1}
            style={{ position: 'absolute', left: `${tick.left}%`, bottom: 2, width: 1, height: tick.major ? 12 : 5,
              background: desktop.tick, pointerEvents: 'none' }} />)}
          {renderCoverage(bounds.start, bounds.end, true)}
          {overviewItems.map(item => {
            const layout = recordingSegmentLayout(item.startAtMillis, item.endAtMillis, bounds.start, bounds.end)
            const slots = item.originSlots
            const dimmed = isBucketOriginDimmed(item.originKeys)
            return <span key={`overview:${item.item.itemId}:${String(item.startAtMillis)}`} aria-hidden
              data-recording-timeline-origin={slots ? '' : undefined}
              data-origin-slots={slots}
              style={{
                ...styles.overviewSegment,
                left: `${String(layout.leftPercent)}%`,
                width: `${String(layout.widthPercent)}%`,
                background: desktop.timelineBlue,
                ...(dimmed ? { opacity: 0.18 } : {}),
              }} />
          })}
          {readingRange !== undefined && readingRange.startAtMillis < bounds.end && readingRange.endAtMillis > bounds.start && <span
            data-recording-reading-at={readingRange.startAtMillis} aria-label={`正在阅读 ${timeLabel(readingRange.startAtMillis)}`}
            style={{ position: 'absolute', zIndex: 4, top: 1, bottom: 1, minWidth: 4, borderRadius: 3, background: desktop.text,
              left: `${recordingSegmentLayout(readingRange.startAtMillis, readingRange.endAtMillis, bounds.start, bounds.end).leftPercent}%`,
              width: `${recordingSegmentLayout(readingRange.startAtMillis, readingRange.endAtMillis, bounds.start, bounds.end).widthPercent}%` }} />}
          {overviewPlayheadVisible && <span
            data-recording-playhead-at={playheadMillis} aria-label={`播放位置 ${timeLabel(playheadMillis)}`}
            style={{ ...styles.playhead, background: arkmeTheme.danger, left: `${(playheadMillis - bounds.start) / dayLength * 100}%` }} />}
          {zoomIndex > 0 && <span aria-hidden style={{ ...styles.overviewWindow, left: `${String(overviewWindowLeft)}%`, width: `${String(overviewWindowWidth)}%` }} />}
        </div>
        {overviewPlayheadVisible && renderPlayheadControl((playheadMillis - bounds.start) / dayLength * 100)}
        <span style={styles.overviewLabels} aria-hidden>
          {overviewLabels.map(({ label, left }) => <span key={left} style={{
            ...styles.overviewLabel,
            left: `${left}%`,
            ...(left === 0 ? { transform: 'none' } : left === 100 ? { transform: 'translateX(-100%)' } : {}),
          }}>{label}</span>)}
        </span>
      </div>
      <div ref={detailRef} id={detailId} role="region" aria-label={tr('录音片段详情')}
        hidden={!detailOpen || !hasRecording} style={{ ...styles.detailPopover, left: `clamp(0px, calc(${overviewWindowLeft + overviewWindowWidth / 2}% - 280px), max(0px, calc(100% - 560px)))` }}
        onPointerEnter={cancelClose} onFocusCapture={cancelClose}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 2 }}>
          <span style={{ color: desktop.secondary, fontSize: 11 }}>{timeLabel(windowStart, false)}–{timeLabel(windowEnd, false)}</span>
          <span style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <span style={styles.zoomControls}>
              {isPlaying && (!followPlayback || preview !== undefined) && <button data-arkme-feedback="neutral" type="button" style={styles.followButton} onClick={() => { setPreview(undefined); setFollowPlayback(true) }}>{tr("跟随播放")}</button>}
        <button data-arkme-feedback="neutral" type="button" style={{ ...styles.zoomButton, ...(!hasRecording || zoomIndex === 0 ? { opacity: .3, cursor: 'default' } : {}) }} aria-label={tr("缩小")} title={hasRecording ? tr("缩小") : undefined} disabled={!hasRecording || zoomIndex === 0} onClick={() => { zoomTo(zoomIndex - 1) }}><MagnifyingGlassMinus size={16} aria-hidden /></button>
        <button data-arkme-feedback="neutral" type="button" style={{ ...styles.zoomButton, ...(!hasRecording || zoomIndex === RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS.length - 1 ? { opacity: .3, cursor: 'default' } : {}) }} aria-label={tr("放大")} title={hasRecording ? tr("放大") : undefined} disabled={!hasRecording || zoomIndex === RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS.length - 1} onClick={() => { zoomTo(zoomIndex + 1) }}><MagnifyingGlassPlus size={16} aria-hidden /></button>
        <span style={{ ...styles.zoomHint, ...(!hasRecording ? { opacity: .3 } : {}) }}>{tr("滚轮缩放")}</span>
      </span>
          </span>
        </div>
        <div style={styles.track} data-timeline-layer="detail">
          {playheadVisible && renderPlayheadControl(playheadPercent, true)}
          <div
            style={{ ...styles.detailRail, ...(!hasRecording ? { cursor: 'default' } : {}) }}
            tabIndex={hasRecording ? 0 : -1}
            role="slider"
            aria-disabled={!hasRecording}
            aria-label={tr("详细时间轴，可拖拽平移，滚轮缩放")}
            aria-valuemin={bounds.start}
            aria-valuemax={bounds.end}
            aria-valuenow={preview !== undefined ? windowStart : playheadMillis ?? windowStart}
            aria-valuetext={durationLabel(RECORDING_TIMELINE_ZOOM_LEVELS_SECONDS[zoomIndex]!)}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => { dragRef.current = undefined }}
            onWheel={handleWheel}
            onKeyDown={event => {
              if (!hasRecording || event.target !== event.currentTarget) return
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                if (preview === undefined) setFollowPlayback(false)
                const direction = event.key === 'ArrowLeft' ? -1 : 1
                setWindowStart(clampWindowStart(windowStart + direction * visibleMillis * .1, visibleMillis, bounds.start, bounds.end))
              } else if (event.key === '+' || event.key === '=') {
                event.preventDefault(); zoomTo(zoomIndex + 1)
              } else if (event.key === '-') {
                event.preventDefault(); zoomTo(zoomIndex - 1)
              } else if (event.key === ' ') {
                event.preventDefault()
                if (canPlayAtSelection) onTogglePlayback()
              }
            }}
          >
            {renderCoverage(windowStart, windowEnd, false)}
            {visibleItems.map((item, index) => {
              const layout = recordingSegmentLayout(item.startAtMillis, item.endAtMillis, windowStart, windowEnd)
              const slots = item.originSlots
              const dimmed = isBucketOriginDimmed(item.originKeys)
              const segmentLabel = item.item.speakerProvisional ? tr('待识别') : item.item.speakerLabel
              return <button data-arkme-feedback="neutral"
                key={`${item.item.itemId}:${String(item.startAtMillis)}`}
                data-recording-segment-index={index}
                data-recording-timeline-origin={slots ? '' : undefined}
                data-origin-slots={slots}
                type="button"
                style={{
                  ...styles.segment, top: 4, bottom: 4,
                  left: `${String(layout.leftPercent)}%`,
                  width: `${String(layout.widthPercent)}%`,
                  background: item.isMixedSpeakerAggregate
                    ? desktop.secondary
                    : item.item.isBackground ? desktop.tertiary : recordingSpeakerColor(item.item.speakerColorIndex),
                  ...(item.item.speakerProvisional && !item.isMixedSpeakerAggregate ? { opacity: dimmed ? 0.14 : 0.45 } : {}),
                  ...(dimmed && !(item.item.speakerProvisional && !item.isMixedSpeakerAggregate) ? { opacity: 0.18, cursor: 'default' } : {}),
                  ...(dimmed ? { cursor: 'default' } : {}),
                }}
                aria-label={item.isMixedSpeakerAggregate
                  ? `多个说话人，选择聚合的 ${String(item.aggregatedCount)} 个片段中的第一段${dimmed ? tr('（已隐藏）') : ''}`
                  : `${segmentLabel}，选择该片段${item.aggregatedCount > 1 ? `，聚合 ${String(item.aggregatedCount)} 个片段` : ''}${dimmed ? tr('（已隐藏）') : ''}`}
                title={item.isMixedSpeakerAggregate
                  ? `多个说话人 · 聚合 ${String(item.aggregatedCount)} 个片段${dimmed ? tr('（当前已隐藏）') : ''}`
                  : `${segmentLabel} · ${(item.item.textPreview ?? item.item.text ?? '').slice(0, 80)}${dimmed ? tr('（当前已隐藏）') : ''}`}
                onClick={event => {
                  event.stopPropagation()
                  if (dimmed) return
                  // Pointer selection/panning belongs to the rail; keyboard activation has no coordinate.
                  if (event.detail === 0) onSelectAtMillis(item.item.startAtMillis)
                }}
              />
            })}
            {readingRange !== undefined && readingRange.startAtMillis < windowEnd && readingRange.endAtMillis > windowStart && <span
              data-detail-reading-at={readingRange.startAtMillis} aria-hidden
              style={{ position: 'absolute', zIndex: 3, top: 0, bottom: 0, minWidth: 3, boxSizing: 'border-box', border: `2px solid ${desktop.text}`, borderRadius: 3, pointerEvents: 'none',
                left: `${recordingSegmentLayout(readingRange.startAtMillis, readingRange.endAtMillis, windowStart, windowEnd).leftPercent}%`,
                width: `${recordingSegmentLayout(readingRange.startAtMillis, readingRange.endAtMillis, windowStart, windowEnd).widthPercent}%` }} />}
            {playheadVisible && <span style={{ ...styles.playhead, left: `${String(playheadPercent)}%` }} aria-hidden><span style={styles.playheadCap} /></span>}
          </div>
          <span style={styles.tickLabels} data-timeline-ticks="detail" aria-hidden>
            {detailTicks.map(tick => <span key={tick} style={{
              ...styles.tickLabel,
              left: `${String((tick - windowStart) / Math.max(1, windowEnd - windowStart) * 100)}%`,
            }}>{timeLabel(tick, showTickSeconds)}</span>)}
          </span>
        </div>

      </div>
    </div>

    {(coverageState !== 'ready' || coverage.some(range => range.status === 'processing' || range.status === 'submitted')) && <div aria-label={tr("录音状态")} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 16px', fontSize: 11, color: desktop.secondary }}>
      {coverageState !== 'ready' && <span role="status">{coverageState === 'error' ? '云端录音范围读取失败' : '部分录音范围待确认'}</span>}
      {coverage.some(range => range.status === 'processing' || range.status === 'submitted') && <span role="status">{tr("录音处理中，人声结果待更新")}</span>}
    </div>}
    <RecordingDailyMetrics metrics={dailyMetrics} loading={metricsLoading ?? loading} textCountLoading={textCountLoading} localPending={coverage.some(range=>range.status==='recording'||range.status==='submitted'||range.status==='local')}>{arrangementEntry}</RecordingDailyMetrics>
    {loading ? <span style={styles.loadingControl} data-timeline-layer="loading" aria-label={tr("正在读取录音")} /> : showEmptyState ? <span style={styles.emptyControl} data-timeline-layer="empty">
      <span style={styles.emptyIndicator} aria-hidden />
      <span>{tr("无录音")}</span>
      <button data-arkme-hover="none" type="button" style={{ ...styles.importButton, ...(onImportAudio === undefined ? { cursor: 'default', opacity: .3 } : {}) }} disabled={onImportAudio === undefined} onClick={onImportAudio}>{tr("导入音频")}<CaretRight size={8} aria-hidden /></button>
    </span> : allDaySpeakers.length > 0 ? <>
      {legendOpen && <button type="button" tabIndex={-1} aria-label={tr("关闭全天说话人统计")} style={styles.legendBackdrop} onClick={() => { if (legendRef.current !== null) legendRef.current.open = false; setLegendOpen(false) }} />}
      <details ref={legendRef} open={legendOpen} style={styles.legend} data-timeline-layer="speakers" onToggle={event => { setLegendOpen(event.currentTarget.open) }}>
      <summary ref={legendSummaryRef} style={styles.legendSummary} aria-label={tr("全天说话人图例")}>
        <span style={styles.legendItems}>
          {allDaySpeakers.slice(0, visibleSpeakerCount).map(speaker => <button data-arkme-feedback="neutral" type="button" key={speaker.key} title={speaker.label} aria-label={tr("查看 {v0} 声音一致性", { v0: speaker.label })} style={styles.legendItem} onClick={event => { reviewSpeaker(event, speakerAnchorItem(speaker)) }}>
            {speaker.avatarRef === undefined
              ? <span aria-hidden style={{ ...styles.legendDot, background: recordingSpeakerColor(speaker.colorIndex) }} />
              : <ArkmeUserAvatar avatarRef={speaker.avatarRef} size={12} label={tr("{v0}头像", { v0: speaker.label })} />}
            <span style={{ ...styles.legendName, ...(speaker.avatarRef === undefined ? {} : { color: recordingSpeakerColor(speaker.colorIndex) }) }}>{speaker.label}</span>
          </button>)}
        </span>
        {hiddenSpeakerCount > 0 && <span style={{ ...styles.moreChip, width: moreChipWidth }}>+{hiddenSpeakerCount}</span>}
        <CaretDown size={SPEAKER_LEGEND_CARET_WIDTH} style={{ flex: 'none' }} aria-hidden />
      </summary>
      <span style={styles.legendPanel}>
        <span style={styles.legendPanelList}>
          {allDaySpeakers.map(speaker => {
            const percentage = totalSpeakerDurationMillis <= 0 ? 0 : speaker.durationMillis / totalSpeakerDurationMillis * 100
            const anchorItem = speakerAnchorItem(speaker)
            const group = consistencyByRef.get(anchorItem.itemRef)
            return <span key={speaker.key} style={styles.legendPanelItem}>
              <span style={styles.legendPanelPrimary}>
              <span style={styles.legendPanelIdentity}>
                {speaker.avatarRef === undefined
                  ? <span aria-hidden style={{ ...styles.legendDot, background: recordingSpeakerColor(speaker.colorIndex) }} />
                  : <ArkmeUserAvatar avatarRef={speaker.avatarRef} size={12} label={tr("{v0}头像", { v0: speaker.label })} />}
                <span style={styles.legendName}>{speaker.label}</span>
              </span>
              <span style={styles.legendPanelTimeline} aria-hidden>
                {speaker.mergedSegments.map(segment => {
                  const layout = recordingSegmentLayout(segment.startAtMillis, segment.endAtMillis, bounds.start, bounds.end)
                  return <span key={`${String(segment.startAtMillis)}:${String(segment.endAtMillis)}`} style={{ ...styles.legendPanelTimelineSegment, left: `${String(layout.leftPercent)}%`, width: `${String(layout.widthPercent)}%`, background: recordingSpeakerColor(speaker.colorIndex) }} />
                })}
              </span>
              <span style={styles.legendMetric}>{percentage.toFixed(1)}%</span>
              </span>
              <span style={styles.legendPanelMeta}>
                <button type="button" aria-label={tr('查看 {v0} 声音一致性', { v0: speaker.label })} style={{ border: 0, padding: '2px 5px', marginRight: 8, borderRadius: 4, background: desktop.hover, color: desktop.text, cursor: 'pointer', font: 'inherit', fontSize: 11 }} onClick={event => reviewSpeaker(event, anchorItem)}>{tr('一致性')} {tr(recordingConsistencyLabel(group, consistency.error))}{group?.reviewCount != null && group.reviewCount > 0 ? ` · ${tr('{v0} 段待复核', { v0: group.reviewCount })}` : ''}</button>
                {group && <span style={{ ...styles.legendMetric, marginRight: 8 }}>{tr('已分析 {v0}/{v1}', { v0: group.analyzedCount, v1: group.totalCount })}</span>}
                <span style={styles.legendMetric}>{tr("占比")} {percentage.toFixed(1)}%</span>
                <span style={{ ...styles.legendMetric, margin: '0 8px' }}>•</span>
                <span style={styles.legendMetric}>{speaker.mergedSegments.length}{tr("个片段")}</span>
                <span style={{ ...styles.legendMetric, margin: '0 8px' }}>•</span>
                <span style={styles.legendMetric}>{tr("总时长:")} {speakerStatsDurationLabel(speaker.durationMillis)}</span>
                <span style={{ ...styles.legendMetric, margin: '0 8px' }}>•</span>
                <span style={styles.legendMetric}>{tr('转写 {count} 字',{count:dailyMetrics === undefined ? '—' : (dailyMetrics.speakerTextCounts?.[speaker.key] ?? speaker.items.reduce((sum,item)=>sum+(item.textCount ?? recordingTextCount(item.text ?? '')),0)).toLocaleString(arkmeIntlLocale())})}</span>
              </span>
            </span>
          })}
        </span>
      </span>
    </details></> : hasRecording ? <span style={{ ...styles.defaultControl, color: desktop.secondary, fontSize: 11 }} data-timeline-layer="speakers">
      {speechItems.length === 0 ? '已有录音覆盖，暂无已识别人声' : '选择人声片段可定位转写；拖动或滚轮缩放时间轴'}
    </span> : <span data-timeline-layer="speakers" aria-hidden />}
  </div>
}
