import { useConversationCivilDay } from './ArkmeConversationDate.js'
import { arkmeDayKey, recordingDisplayWindow, useArkmeEffectiveTimeZone } from './display-time-zone.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ArkmeCalendarBucketDay, ArkmeRecordingCalendarMonth, ArkmeTimelineItem } from '../types.js'
import type { DayReviewMonthDayStatus, DayReviewMonthStatus } from '../calendar-day-review.js'
import { isRecordingLocalDateOnOrAfterMinimum } from '../recording-time.js'
import { ArkmeDayArrangements } from './ArkmeDayArrangements.js'
import { ArkmeArrangementCreate, ArkmeArrangementCreationStatus, useCreatedArrangements } from './ArkmeArrangementCreate.js'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { ArkmeCalendarLunarDate } from './ArkmeCalendarLunarDate.js'
import { useCalendarAutoRefresh } from './use-calendar-auto-refresh.js'
import { ArkmeDayTimeline } from './ArkmeDayTimeline.js'
import { useDayTimelineData } from './use-day-timeline-data.js'
import { openReactionHistory } from './ArkmeReactionNotification.js'
import { ArkmeCalendarMonthView } from './ArkmeCalendarSurface.js'
import { ArkmeMessageContent } from './ArkmeRichContent.js'
import { ArkmeTimelineDetailDrawer, ForwardRecordsDetail } from './ArkmeNoteDetails.js'
import { ArkmeDayLocationMap } from './ArkmeDayLocationMap.js'
import type { ArkmeRecordLocationObservation } from '../types.js'
import { personalDateKey } from './existing-day-activity-reader.js'
import { createDocumentedDayActivityReader } from './documented-day-activity-reader.js'
import { useDocumentedDayMonth } from './use-documented-day-month.js'
import { ArkmeCallDetailContent } from './ArkmeCallDetailContent.js'
import { ArkmeCallDetailDrawer } from './ArkmeCallDetailDrawer.js'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import type { DayActivityQuery } from './calendar-activity-model.js'
import { useCalendarMonth } from './use-calendar-month.js'
import { callArkme } from './api.js'
import { withArkmeReadDeadline } from './read-deadline.js'
import { arkmeUi } from './ui-controller.js'
import { ARKME_NAVIGATION_WIDTH } from './arkme-layout.js'
import { ArkmeCalendarDayReview, CalendarDayTabs, type CalendarDayView } from './ArkmeCalendarDayReview.js'
import { useAskDsh } from './use-ask-dsh.js'

const VALID_DAY_VIEWS: readonly CalendarDayView[] = ['overview', 'summary', 'timeline', 'activity']
function dayViewStorageKey(accountScope: string) { return `arkme:calendar-day-view:${accountScope}` }
function readSavedDayView(accountScope: string): CalendarDayView {
  if (!accountScope) return 'activity'
  try {
    const saved = window.localStorage?.getItem(dayViewStorageKey(accountScope))
    if (saved && (VALID_DAY_VIEWS as readonly string[]).includes(saved)) return saved as CalendarDayView
  } catch { /* ignore unavailable localStorage */ }
  return 'activity'
}
function shiftDateKey(dateStr: string, deltaDays: number): Date {
  const [y, m, d] = dateStr.split('-').map(Number)
  const utc = new Date(Date.UTC(y!, m! - 1, d! + deltaDays))
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate())
}

export function ArkmePersonalDayCalendar(props: { initialDate?: string | undefined; accountScope?: string | undefined; onClose(): void }) {
  return <PersonalDayCalendar key={`${props.accountScope ?? 'signed-out'}:${props.initialDate ?? ''}`} {...props} />
}

function PersonalDayCalendar({ accountScope = '', initialDate, onClose }: { initialDate?: string | undefined; accountScope?: string | undefined; onClose(): void }) {
  useArkmeLocale()
  const timezone = useArkmeEffectiveTimeZone()
  const todayKey = useConversationCivilDay()
  const today = useMemo(() => new Date(`${todayKey}T00:00:00`), [todayKey])
  const [initial] = useState(() => initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? new Date(`${initialDate}T00:00:00`) : today)
  const [visibleMonth, setVisibleMonth] = useState(() => new Date(initial.getFullYear(), initial.getMonth(), 1))
  const [selection, setQuery] = useState<DayActivityQuery>(() => ({ accountScope, bucketDate: personalDateKey(initial),
    timezone, kind: 'all', mode: 'activities', includeBackground: false }))
  const query = useMemo<DayActivityQuery>(() => ({ ...selection, timezone }), [selection, timezone])
  const [revision, setRevision] = useState(0)
  const [hardRevision, setHardRevision] = useState(0)
  const [monthRevision, setMonthRevision] = useState(0)
  const [dayArrangementsOpen, setDayArrangementsOpen] = useState(false)
  const [dayView, setDayViewState] = useState<CalendarDayView>(() => readSavedDayView(accountScope))
  const setDayView = useCallback((next: CalendarDayView) => {
    setDayViewState(next)
    if (accountScope) {
      try { window.localStorage?.setItem(dayViewStorageKey(accountScope), next) } catch { /* ignore */ }
    }
  }, [accountScope])
  const [activityDate, setActivityDate] = useState(query.bucketDate)
  const [createOpen, setCreateOpen] = useState(false)
  const [prefillArrangement, setPrefillArrangement] = useState<string>()
  const created = useCreatedArrangements()
  const askDsh = useAskDsh(accountScope, () => { onClose(); arkmeUi.showArko() })
  const [locationMap, setLocationMap] = useState<{ initialLocation?: ArkmeRecordLocationObservation }>()
  const [richDetail, setRichDetail] = useState<ArkmeTimelineItem>()
  const [showOriginal, setShowOriginal] = useState(false)
  const [reviewMonth, setReviewMonth] = useState<{ key: string; days: Map<string, DayReviewMonthDayStatus> }>()
  const root = useRef<HTMLDivElement>(null)
  const reader = useMemo(() => createDocumentedDayActivityReader(accountScope), [accountScope, hardRevision])
  const hasHistoryMonth = visibleMonth <= today
  const isFuture = query.bucketDate > personalDateKey(today)
  const activityData = useDayTimelineData(query, reader, revision,
    !isFuture && (dayView === 'activity' || activityDate === query.bucketDate), hardRevision)
  useEffect(() => { if (dayView === 'activity') setActivityDate(query.bucketDate) }, [dayView, query.bucketDate])
  const documentedMonth = useDocumentedDayMonth(accountScope, visibleMonth, query.timezone, hasHistoryMonth, monthRevision)
  const monthEnd = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0)
  const nextMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1).getTime()
  const month = useCalendarMonth({ scopeKey: 'global', timezone: query.timezone,
    startDate: personalDateKey(visibleMonth), endDate: personalDateKey(monthEnd) }, !!accountScope && hasHistoryMonth, accountScope)
  const monthKey = `${accountScope}:${timezone}:${visibleMonth.getTime()}:${monthRevision}`
  const [audioIndex, setAudioIndex] = useState<{ key: string; dates: Set<string>; error: boolean }>()
  const selected = query.bucketDate.split('-').map(Number)
  const selectedDate = new Date(selected[0]!, selected[1]! - 1, selected[2]!)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const previous = document.activeElement
    root.current?.focus({ preventScroll: true })
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  useCalendarAutoRefresh(accountScope, query.bucketDate, hard => {
    if (hard) { setRichDetail(undefined); setLocationMap(undefined); setHardRevision(value => value + 1) }
    setRevision(value => value + 1); setMonthRevision(value => value + 1)
  })
  useEffect(() => {
    if (!accountScope || !hasHistoryMonth || !isRecordingLocalDateOnOrAfterMinimum(visibleMonth.getTime())) return
    const controller = new AbortController()
    void withArkmeReadDeadline(requestSignal => callArkme<ArkmeRecordingCalendarMonth>('recordings.calendar', {
      fromStamp: recordingDisplayWindow(visibleMonth, timezone)!.dateStamp,
      toStamp: recordingDisplayWindow(new Date(nextMonth), timezone)!.dateStamp,
      timeZone: timezone,
    }, requestSignal), controller.signal)
      .then(value => {
        if (!controller.signal.aborted) setAudioIndex({ key: monthKey, error: false,
          dates: new Set(value.days.filter(day => day.hasRecording).map(day => arkmeDayKey(day.dateStamp, timezone))) })
      }).catch(() => { if (!controller.signal.aborted) setAudioIndex({ key: monthKey, error: true, dates: new Set() }) })
    return () => controller.abort()
  }, [accountScope, monthKey, nextMonth, visibleMonth, hasHistoryMonth, timezone])
  const reviewMonthStr = personalDateKey(visibleMonth).slice(0, 7)
  const reviewMonthLiveRef = useRef<{ key: string; overrides: Map<string, DayReviewMonthDayStatus | null> }>({ key: '', overrides: new Map() })
  useEffect(() => {
    if (!accountScope || !hasHistoryMonth) { setReviewMonth(undefined); return }
    const controller = new AbortController()
    reviewMonthLiveRef.current = { key: monthKey, overrides: new Map() }
    void withArkmeReadDeadline(
      signal => callArkme<DayReviewMonthStatus>('calendar.day-review.month-status', { accountScope, month: reviewMonthStr, timezone }, signal),
      controller.signal,
    ).then(value => {
      if (!controller.signal.aborted && value?.supported) {
        const merged = new Map(value.days.map(item => [item.date, item]))
        if (reviewMonthLiveRef.current.key === monthKey) {
          for (const [d, status] of reviewMonthLiveRef.current.overrides) {
            if (status) merged.set(d, status)
            else merged.delete(d)
          }
        }
        setReviewMonth({ key: monthKey, days: merged })
      }
    }).catch(() => { /* Graceful degradation when month-status is unavailable. */ })
    return () => controller.abort()
  }, [accountScope, monthKey, reviewMonthStr, timezone, hasHistoryMonth, monthRevision, hardRevision])
  const selectDate = useCallback((date: Date, targetView?: CalendarDayView) => {
    setLocationMap(undefined); setCreateOpen(false); setPrefillArrangement(undefined); setRichDetail(undefined)
    const nextKey = personalDateKey(date)
    setQuery(current => ({ ...current, bucketDate: nextKey }))
    const targetMonth = new Date(date.getFullYear(), date.getMonth(), 1)
    setVisibleMonth(current => (current.getFullYear() === targetMonth.getFullYear() && current.getMonth() === targetMonth.getMonth()) ? current : targetMonth)
    if (targetView) setDayView(targetView)
  }, [setDayView])
  const handleReviewStatusChange = useCallback((dateStr: string, status: DayReviewMonthDayStatus | null) => {
    if (!dateStr.startsWith(`${reviewMonthStr}-`)) return
    if (reviewMonthLiveRef.current.key !== monthKey) {
      reviewMonthLiveRef.current = { key: monthKey, overrides: new Map() }
    }
    reviewMonthLiveRef.current.overrides.set(dateStr, status)
    setReviewMonth(prev => {
      const next = new Map(prev?.key === monthKey ? prev.days : [])
      if (status) next.set(dateStr, status)
      else next.delete(dateStr)
      return { key: monthKey, days: next }
    })
  }, [monthKey, reviewMonthStr])
  const refreshMonth = () => { if (hasHistoryMonth) void month.retry(); setMonthRevision(value => value + 1); setRichDetail(undefined) }

  const markerDays = new Map(documentedMonth.markers)
  if (audioIndex?.key === monthKey) for (const date of audioIndex.dates) {
    markerDays.set(date, { ...(markerDays.get(date) ?? {}), recording: true })
  }
  const calendarDayMap = new Map((month.value?.days ?? []).map(day => [day.bucketDate, day]))
  for (const [bucketDate, activityMarkers] of markerDays) {
    const existing = calendarDayMap.get(bucketDate)
    if (existing) calendarDayMap.set(bucketDate, { ...existing, hasRecords: existing.hasRecords || Object.values(activityMarkers).some(Boolean), activityMarkers: { ...(existing.activityMarkers ?? {}), ...activityMarkers } })
    else calendarDayMap.set(bucketDate, { bucketDate, count: 0, protectedCount: 0, hasRecords: true, activityMarkers } satisfies ArkmeCalendarBucketDay)
  }
  const calendarDays = [...calendarDayMap.values()].sort((left, right) => left.bucketDate.localeCompare(right.bucketDate))
  const navigation = <CalendarDayTabs view={dayView} onChange={view => { setDayView(view); setRichDetail(undefined); setLocationMap(undefined) }} />
  return <div ref={root} tabIndex={-1} role="region" aria-label={tr("个人活动日历")} className="arkme-personal-day-calendar"
    data-arkme-notification-blocking-overlay="true" style={{ left: ARKME_NAVIGATION_WIDTH }}
    onKeyDown={event => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        if (locationMap) { setLocationMap(undefined); return }
        if (createOpen) { setCreateOpen(false); setPrefillArrangement(undefined); return }
        if (richDetail) setRichDetail(undefined); else onClose()
        return
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.metaKey && !event.ctrlKey && !event.altKey && !locationMap && !createOpen && !richDetail) {
        const target = event.target as HTMLElement | null
        const tag = target?.tagName?.toLowerCase()
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable || target?.closest('[role="dialog"], [aria-modal="true"]')) return
        event.preventDefault()
        selectDate(shiftDateKey(query.bucketDate, event.key === 'ArrowLeft' ? -1 : 1))
      }
    }}>
    <aside className="arkme-personal-day-month" aria-label={tr("选择活动日期")}>
      <div className="arkme-personal-day-month-content">
      <ArkmeCalendarMonthView visibleMonth={visibleMonth} selectedDate={selectedDate} today={today} allowFuture
        days={calendarDays} loading={hasHistoryMonth && (month.loading || documentedMonth.loading)} error={hasHistoryMonth ? month.error : ''}
        recordingDates={audioIndex?.key === monthKey ? audioIndex.dates : new Set()}
        reviewDays={reviewMonth?.key === monthKey ? reviewMonth.days : undefined}
        onVisibleMonthChange={setVisibleMonth} onSelectDate={date => selectDate(date)} />
      <p className="arkme-personal-day-caption">{tr("数字：个人记录数 · 圆点：录音、对话等活动 · ✦：已有日回顾")}</p>
      {audioIndex?.key === monthKey && audioIndex.error && <p role="status" className="arkme-personal-day-caption">{tr("录音月历暂不可用，仍可点选日期查看。")}</p>}
      <div className="arkme-personal-day-quick">
        <button type="button" className="arkme-personal-day-quick-btn" onClick={() => selectDate(shiftDateKey(todayKey, -1), dayView === 'activity' ? 'overview' : dayView)}>
          {tr("昨日回顾")} ✦
        </button>
      </div>
      <div className="arkme-personal-day-links"><button type="button" onClick={() => arkmeUi.showStatistics(personalDateKey(visibleMonth).slice(0, 7))}>{tr("本月统计")}</button><button type="button" onClick={refreshMonth}>{tr("刷新月历")}</button>
      </div>
      </div>
    </aside>
    <div className="arkme-personal-day-body" key={query.bucketDate}>
      {isFuture ? <section className="arkme-day-timeline" aria-label={tr('未来安排')}>
        <header className="arkme-day-heading"><div><h2>{query.bucketDate}</h2><p>{new Intl.DateTimeFormat(arkmeIntlLocale(), { weekday: 'long' }).format(selectedDate)}<ArkmeCalendarLunarDate date={query.bucketDate} /></p></div>
          <div className="arkme-day-heading-actions">
            <button type="button" className="arkme-day-source" onClick={() => setCreateOpen(true)}><Plus size={15} aria-hidden /> {tr('添加安排')}</button>
          </div>
        </header>
        <ArkmeDayArrangements key={hardRevision} refreshVersion={revision} scheduledOnly recentItems={created.items} accountScope={accountScope} bucketDate={query.bucketDate} timezone={query.timezone} />
      </section> : dayView !== 'activity' ? <section className="arkme-day-timeline" aria-label={tr('我的一天')}>
        <header className="arkme-day-heading"><div className="arkme-day-heading-label"><h2>{tr('我的一天')}</h2><p>{query.bucketDate}<ArkmeCalendarLunarDate date={query.bucketDate} /> · {query.timezone}</p></div>
          <div className="arkme-day-heading-actions">
            <div className="day-review-date-nav" role="group" aria-label={tr('日期快捷切换')}>
              <button type="button" aria-label={tr('前一天')} title={tr('前一天 (←)')} onClick={() => selectDate(shiftDateKey(query.bucketDate, -1))}>‹</button>
              <button type="button" onClick={() => selectDate(shiftDateKey(todayKey, -1))}>{tr('昨天')}</button>
              <button type="button" disabled={query.bucketDate === todayKey} onClick={() => selectDate(today)}>{tr('今天')}</button>
              <button type="button" aria-label={tr('后一天')} title={tr('后一天 (→)')} disabled={query.bucketDate >= todayKey} onClick={() => selectDate(shiftDateKey(query.bucketDate, 1))}>›</button>
            </div>
            <button type="button" className="arkme-day-source" onClick={() => { setPrefillArrangement(undefined); setCreateOpen(true) }}><Plus size={15} aria-hidden /> {tr('添加安排')}</button>
            <button type="button" className="arkme-day-source" onClick={() => setLocationMap({})}>{tr('当天位置')}</button></div>{navigation}</header>
        <ArkmeCalendarDayReview key={hardRevision} query={query} view={dayView} refreshVersion={revision}
          onAskArko={(id, text) => void askDsh.runText(id, text)}
          askArkoBusy={askDsh.busy}
          askArkoStatus={askDsh.status}
          onCreateArrangement={todo => { setPrefillArrangement(todo); setCreateOpen(true) }}
          onStatusChange={status => handleReviewStatusChange(query.bucketDate, status)} />
      </section> : <ArkmeDayTimeline data={activityData} headerNavigation={navigation} onAddArrangement={() => { setPrefillArrangement(undefined); setCreateOpen(true) }} onOpenLocations={location => setLocationMap(location ? { initialLocation: location } : {})} key={hardRevision} refreshVersion={revision} arrangementsActive={dayArrangementsOpen} onArrangementsChange={setDayArrangementsOpen}
        arrangementsContent={<ArkmeDayArrangements refreshVersion={revision} recentItems={created.items} accountScope={accountScope} bucketDate={query.bucketDate} timezone={query.timezone} />} query={query} reader={reader} onDetailChange={() => setRichDetail(undefined)}
        onQueryChange={next => { setRichDetail(undefined); setQuery(next) }}
        onOpenReactionSource={(message, expression) => {
          onClose()
          openReactionHistory(message, expression)
        }}
        onOpenSource={ref => {
          const target = reader.resolveTarget(ref)
          if (!target) return
          onClose()
          if (target.kind === 'recording') arkmeUi.showRecordingTarget(target.dateStamp, target.startAtMillis)
          else if (target.kind === 'arko') arkmeUi.showArko()
          else if (target.kind === 'bot') arkmeUi.openBotConversation(target.bot)
          else arkmeUi.selectSource(target.source)
        }} renderCallDetail={call => <ArkmeCallDetailContent key={call.item.callRef} compact selectedItem={call.item}
          detail={call.detail} detailState="ready" />}
        renderRecord={record => record.content ? <div className="arkme-day-rich-record">
          <ArkmeMessageContent item={record.content} onArticleOpen={() => setRichDetail(record.content)} onCallDetailOpen={() => setRichDetail(record.content)} />
          <button type="button" className="arkme-day-source" onClick={() => { setShowOriginal(false); setRichDetail(record.content) }}>{tr("查看完整快记")}</button>
        </div> : record.textFormat === 'markdown' ? <div className="arkme-day-rich-record"><ArkmeMarkdownBody text={record.text} highlightMentions={false} /></div> : <p><ArkmeRichText text={record.text} presentation="preview" /></p>} />}
      <ArkmeArrangementCreationStatus created={created} />
    </div>
    <ArkmeArrangementCreate accountScope={accountScope} open={createOpen} dateContext={{ defaultDate: query.bucketDate, timezone: query.timezone }} prefillText={prefillArrangement} onClose={() => { setCreateOpen(false); setPrefillArrangement(undefined) }}
      onSaved={items => { created.merge(items); setPrefillArrangement(undefined); setDayArrangementsOpen(true); setDayView('activity') }} />
    {locationMap && <ArkmeDayLocationMap key={`${accountScope}:${query.bucketDate}:${query.timezone}`} query={query} {...locationMap} onClose={() => setLocationMap(undefined)} />}
    {richDetail && <aside className="arkme-personal-day-rich-detail" aria-label={tr("完整快记详情")}>
      {richDetail.callRecord ? <ArkmeCallDetailDrawer item={richDetail} onClose={() => setRichDetail(undefined)} />
        : richDetail.forwardRecords ? <ForwardRecordsDetail item={richDetail}
          onPrivateChatOpened={source => { setRichDetail(undefined); onClose(); arkmeUi.selectSource(source) }}
          onClose={() => setRichDetail(undefined)} />
        : <ArkmeTimelineDetailDrawer key={richDetail.itemUid} item={richDetail} canExtend={false} showOriginal={showOriginal}
          onToggleOriginal={() => setShowOriginal(value => !value)} onClose={() => setRichDetail(undefined)} />}
    </aside>}
  </div>
}
