import { memo, useMemo, useState, type CSSProperties } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { AnalysisDropdown as RecordingAnalysisDropdown, AnalysisModelDialog } from '../AnalysisModelDialog.js'
import { ArkmeCloseButton } from '../ArkmeCloseButton.js'
import { ArkmeMarkdownBody } from '../ArkmeMarkdownBody.js'
import { arkmeTheme } from '../arkme-theme.js'
import { ArkmeClientError } from '../api.js'
import { getArkmeDisplayTimeZone, recordingCalendarDate, recordingCivilKey } from '../display-time-zone.js'
import { arkmeIntlLocale, getArkmeLocale, tr } from '../locale.js'
import { recordingModelChoices } from '../../model-directory.js'
import { isRecordingLocalDateOnOrAfterMinimum } from '../../recording-time.js'
import type {
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingSummaryModelConfig,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingTimelineEvent,
  ArkmeRecordingVersion,
} from '../../types.js'
import { RecordingDesktopIcon } from './RecordingDesktopIcon.js'
import { RecordingVersionDetails } from './RecordingVersionDetails.js'
import { recordingTourSample } from './recording-tour-sample.js'

export type RecordingSurfaceTab = 'transcript' | 'summary' | 'timeline'
export type RecordingModelConfigState =
  | { state: 'loading' }
  | { state: 'ready'; value: ArkmeRecordingSummaryModelConfig }
  | { state: 'error'; message: string }

const colors = {
  base: arkmeTheme.base,
  layer2: arkmeTheme.layer2,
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

export const recordingSurfaceDetailStyles: Record<string, CSSProperties> = {
  versionBar: { minWidth: 0, minHeight: 48, marginTop: 20, paddingTop: 12, boxSizing: 'border-box', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderTop: `1px solid ${colors.border}` },
  versionSelection: { minWidth: 0, flex: '1 1 300px', display: 'flex', alignItems: 'center', gap: 8 },
  versionLabel: { flex: 'none', whiteSpace: 'nowrap', color: colors.text, fontSize: 14, lineHeight: '20px', fontWeight: 500 },
  regenerateButton: { width: 88, height: 34, marginLeft: 'auto', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: 0, borderRadius: 9, background: colors.primaryAction, color: colors.onPrimaryAction, cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: 1, fontWeight: 500 },
  banner: { marginBottom: 14, padding: '9px 11px', borderRadius: 8, background: colors.warningSoft, color: colors.warning, fontSize: 12 },
  eventList: { display: 'flex', flexDirection: 'column', gap: 4 },
  event: { minWidth: 0, borderBottom: `1px solid ${colors.border}` },
  eventButton: { width: '100%', minWidth: 0, padding: '12px 8px 13px', display: 'block', border: 0, borderRadius: 9, background: 'transparent', color: colors.text, cursor: 'pointer', font: 'inherit', textAlign: 'left' },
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

export function recordingGenerationFailureMessage(error: string): string {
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

export function startOfLocalDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate())
}

export function monthStart(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), 1)
}

export function dateKey(value: number | Date): string {
  const date = typeof value === 'number' ? new Date(value) : value
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

export function monthCalendarCells(value: Date): Array<Date | undefined> {
  const first = monthStart(value)
  const mondayOffset = (first.getDay() + 6) % 7
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const total = Math.ceil((mondayOffset + days) / 7) * 7
  return Array.from({ length: total }, (_, index) => {
    const day = index - mondayOffset + 1
    return day < 1 || day > days ? undefined : new Date(first.getFullYear(), first.getMonth(), day)
  })
}

export function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  return error instanceof Error ? error.message : String(error)
}

export function lunarDayLabel(value: Date): string {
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

export function timeLabel(value: number): string {
  return new Intl.DateTimeFormat(arkmeIntlLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: getArkmeDisplayTimeZone() }).format(new Date(value))
}

export function versionLabel(version: ArkmeRecordingVersion): string {
  const generatedAt = new Date(version.generatedAtMillis)
  const time = version.generatedAtMillis > 0 && !Number.isNaN(generatedAt.getTime())
    ? `${recordingCivilKey(recordingCalendarDate(version.generatedAtMillis, getArkmeDisplayTimeZone()))} ${timeLabel(version.generatedAtMillis)}`
    : '时间未知'
  return `${time}${version.modelDisplayName === '' ? '' : ` · ${version.modelDisplayName}`}`
}

export function reconcileRecordingVersionId(currentId: string, versions: readonly ArkmeRecordingVersion[]): string {
  return versions.some(version => version.selectable && version.id === currentId)
    ? currentId
    : versions.find(version => version.selectable)?.id ?? ''
}

export function resolveSavedRecordingDate(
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

export function isValidSurfaceState(value: unknown): value is ArkmeRecordingSurfaceState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.selectedDateStamp === 'number'
    && Number.isFinite(candidate.selectedDateStamp)
    && typeof candidate.selectedDateCivilKey === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(candidate.selectedDateCivilKey)
    && typeof candidate.visibleMonthStamp === 'number'
    && Number.isFinite(candidate.visibleMonthStamp)
}

/** Memoized dynamic hover stylesheet keyed strictly on slot count so renders never re-parse CSS. */
export const OriginHoverStyle = memo(function OriginHoverStyle({ slotCount }: { slotCount: number }) {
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

const TRANSCRIPT_INTERACTIONS_CSS = `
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
`

export const RecordingTranscriptInteractionsStyle = memo(function RecordingTranscriptInteractionsStyle() {
  return <style data-arkme-recording-transcript-interactions>{TRANSCRIPT_INTERACTIONS_CSS}</style>
})

export function StatusBanner({ section, onContinue }: { section: ArkmeRecordingSection<ArkmeRecordingVersion>; onContinue?: (() => void) | undefined }) {
  if (section.state !== 'processing' && section.state !== 'failed') return null
  return <div style={recordingSurfaceDetailStyles.banner}>{section.state === 'failed' ? <>
    {recordingGenerationFailureMessage(section.items[0]?.error ?? '')}
    {section.items[0]?.modelDisplayName && <> {tr('模型：')}{section.items[0].modelDisplayName}</>}
    {section.items[0]?.continuationAvailable && onContinue && <button type="button" onClick={onContinue}>{tr('继续本任务')}</button>}
  </> : section.message}</div>
}

export function VersionPicker({ kind, versions, selectedId, generating, regenerateAvailable, onChange, onGenerate, onExport, actionButtonStyle }: {
  kind: ArkmeRecordingProjectionKind
  versions: ArkmeRecordingVersion[]
  selectedId: string
  generating: boolean
  regenerateAvailable: boolean
  onChange(id: string): void
  onGenerate(): void
  onExport(): void
  actionButtonStyle: CSSProperties
}) {
  const selectable = versions.filter(version => version.selectable)
  const disabled = generating || !regenerateAvailable
  return <footer style={recordingSurfaceDetailStyles.versionBar} role="group" aria-label={kind === 'summary' ? tr('总结操作') : tr('时间轴操作')}>
    {selectable.length > 0 && <>
      <div style={recordingSurfaceDetailStyles.versionSelection}>
        <span style={recordingSurfaceDetailStyles.versionLabel}>{tr("历史版本：")}</span>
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
      {selectable.find(v => v.id === selectedId) && <RecordingVersionDetails key={selectedId} version={selectable.find(v => v.id === selectedId)!} />}
      <button data-arkme-feedback="neutral" type="button" aria-label={`重新生成${kind === 'summary' ? tr("总结") : tr("时间轴")}`} disabled={disabled} style={{ ...recordingSurfaceDetailStyles.regenerateButton, flex: 'none', ...(disabled ? { opacity: .5, cursor: 'default' } : {}) }} onClick={onGenerate}>{generating && <ArrowCounterClockwise size={14} aria-hidden />}{tr("重新生成")}</button>
    </>}
    <Tooltip label={tr('导出')} side="top" delayMs={200}>
      <button data-arkme-feedback="neutral" type="button" aria-label={tr('导出')} style={{ ...actionButtonStyle, flex: 'none' }} onClick={onExport}><RecordingDesktopIcon name="export" size={20} /></button>
    </Tooltip>
  </footer>
}

export function RecordingModelDialog({ kind, config, onClose, onConfirm }: {
  kind: ArkmeRecordingProjectionKind
  config: ArkmeRecordingSummaryModelConfig
  onClose(): void
  onConfirm(routeKey: string): void
}) {
  return <AnalysisModelDialog ariaLabel={`选择${kind === 'summary' ? tr("总结") : tr("时间轴")}生成模型`}
    initialValue={config.effectiveRouteKey} options={config.options.map(option => ({ value: option.routeKey, label: option.displayName }))}
    modelScene={kind === 'timeline' ? 'recording-timeline' : 'recording-summary'} unifiedModels={recordingModelChoices(config, kind)} onClose={onClose} onConfirm={onConfirm} />
}

export function RecordingTimelineDetailDialog({ event, onClose }: { event: ArkmeRecordingTimelineEvent; onClose(): void }) {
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
  const s = recordingSurfaceDetailStyles
  return <div style={s.timelineDetailBackdrop} role="presentation" onKeyDown={eventKey => { if (eventKey.key === 'Escape') onClose() }} onMouseDown={eventMouse => { if (eventMouse.target === eventMouse.currentTarget) onClose() }}>
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} style={s.timelineDetailDialog}>
      <header style={s.timelineDetailHeader}>
        <div style={s.timelineDetailHeading}>
          <h2 id={titleId} style={s.timelineDetailTitle}>{event.title || tr("时间轴记录")}</h2>
          {(event.timeRange !== '' || event.durationText !== undefined) && <p style={s.timelineDetailRange}>{event.timeRange || tr("时间未标注")}{event.durationText !== undefined && event.durationText !== '' ? ` · ${event.durationText}` : ''}</p>}
        </div>
        <ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭")} style={s.timelineDetailClose} onClick={onClose} />
      </header>
      <div style={s.timelineDetailBody}>
        {event.description !== '' && <section style={s.timelineDetailSection}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("时段总结")}</h3>
          <p style={s.timelineDetailCopy}>{event.description}</p>
        </section>}
        {(participants.length > 0 || event.speakerNote !== undefined && event.speakerNote !== '') && <section style={s.timelineDetailSection}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("参与者")}</h3>
          {participants.length > 0 && <div style={s.timelineDetailParticipantRow}>{participants.map(person => <span key={person} style={s.timelineDetailParticipant}>{person}</span>)}</div>}
          {event.speakerNote !== undefined && event.speakerNote !== '' && <p style={{ ...s.timelineDetailCopy, marginTop: participants.length > 0 ? 10 : 0 }}>{event.speakerNote}</p>}
        </section>}
        {event.todo !== '' && <section style={s.timelineDetailSection}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("待办")}</h3>
          <p style={s.timelineDetailCopy}>{event.todo}</p>
        </section>}
        {quotes.length > 0 && <section style={s.timelineDetailSection}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("代表性原话")}</h3>
          {quotes.map((point, index) => <p key={`quote:${index}`} style={s.timelineDetailQuote}>{point.speakerName !== '' ? `${point.speakerName}：` : ''}{point.quote}</p>)}
        </section>}
        {summaries.length > 0 && <section style={s.timelineDetailSection}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("对话摘要")}</h3>
          {summaries.map((point, index) => <p key={`summary:${index}`} style={s.timelineDetailCopy}>{point.speakerName !== '' ? `${point.speakerName}：` : ''}{point.summary}</p>)}
        </section>}
        {info.length > 0 && <section style={{ ...s.timelineDetailSection, ...s.timelineDetailSectionLast }}>
          <h3 style={s.timelineDetailSectionTitle}>{tr("其他信息")}</h3>
          {info.map((item, index) => <div key={`${item.label}:${index}`} style={s.timelineDetailInfoRow}><span style={s.timelineDetailInfoLabel}>{item.label}</span><span style={s.timelineDetailCopy}>{item.value}</span></div>)}
        </section>}
      </div>
    </section>
  </div>
}

export function RecordingTimelineEvents({ events, onOpen }: { events: ArkmeRecordingTimelineEvent[]; onOpen(event: ArkmeRecordingTimelineEvent): void }) {
  const s = recordingSurfaceDetailStyles
  return <div style={s.eventList}>{events.map(event => <article key={event.eventId} style={s.event}>
    <button data-arkme-feedback="neutral" type="button" style={s.eventButton} aria-label={`${event.timeRange || tr("时间未标注")} ${event.title}`} onClick={() => { onOpen(event) }}>
      <header data-arkme-recording-timeline-event-header style={s.eventHeader}><time style={s.eventTime}>{event.timeRange || tr("时间未标注")}</time><h3 style={s.eventTitle}>{event.title || tr("时间轴记录")}</h3>{event.scene !== '' && <span data-arkme-recording-timeline-scene style={{ ...s.chip, ...s.eventScene }}>{event.scene}</span>}<span aria-hidden style={s.eventArrow}>›</span></header>
      {event.description !== '' && <p style={s.eventText}>{event.description}</p>}
      {event.participants.length > 0 && <div data-arkme-recording-timeline-participants style={s.metaRow}>
        {event.participants.slice(0, 3).map(person => <span key={`person:${person}`} style={s.chip}>{person}</span>)}
        {event.participants.length > 3 && <span style={s.eventMore}>+{event.participants.length - 3}</span>}
      </div>}
    </button>
  </article>)}</div>
}

export function RecordingTourSample({
  tab,
  onTab,
  styles,
  renderTranscriptRow,
}: {
  tab: RecordingSurfaceTab
  onTab(tab: RecordingSurfaceTab): void
  styles: Record<string, CSSProperties>
  renderTranscriptRow(item: typeof recordingTourSample.transcript.items[number]): JSX.Element
}) {
  const [detailEvent, setDetailEvent] = useState<ArkmeRecordingTimelineEvent>()
  return <section data-arkme-recording-tour-sample aria-label={tr("示例体验 · 我的一天")} style={{ ...styles.analysis, gridTemplateRows: 'minmax(40px,auto) 40px minmax(0,1fr)', minHeight: 280, marginTop: 'var(--arkme-recording-tour-sample-offset, 0px)' }}>
    <header style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', alignItems: 'center', gap: 6, padding: '0 12px', color: colors.secondary, fontSize: 13 }}><span style={{ minWidth: 0, overflowWrap: 'anywhere', lineHeight: '18px' }}>{tr("示例体验 · 我的一天")}</span></header>
    <nav style={styles.tabs} aria-label={tr("示例录音内容")}><span style={{ ...styles.tabList, width: '100%', minWidth: 0 }} data-arkme-recording-tour-target="tabs">{([['transcript', '转写'], ['summary', '总结'], ['timeline', '时间轴']] as const).map(([id, label]) => <span key={id} style={{ ...styles.tabSlot, width: 'auto', flex: 1, minWidth: 0 }}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.tab, ...(tab === id ? styles.tabActive : {}) }} aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}><RecordingDesktopIcon name={id} size={14} />{label}{tab === id && <span style={styles.tabIndicator} />}</button></span>)}</span></nav>
    <div style={{ ...styles.pane, ...(tab === 'transcript' ? styles.transcriptPane : {}) }}>
      {tab === 'transcript' ? <ul style={styles.transcriptList}>{recordingTourSample.transcript.items.map(renderTranscriptRow)}</ul> : tab === 'summary' ? <ArkmeMarkdownBody text={recordingTourSample.summary.items[0]!.content} highlightMentions={false} textStyle={{ fontSize: 14, lineHeight: 1.75 }} /> : <RecordingTimelineEvents events={recordingTourSample.timeline.items[0]!.timelineEvents} onOpen={setDetailEvent} />}
    </div>
    {detailEvent !== undefined && <RecordingTimelineDetailDialog event={detailEvent} onClose={() => { setDetailEvent(undefined) }} />}
  </section>
}
