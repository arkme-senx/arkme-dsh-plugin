import { useEffect, useRef, useState } from 'react'
import { groupPointsConsumption, formatAiPoints, pointsUnits, type ArkmeAiPointsPage, type ArkmeAiPointsConsumption } from '../ai-points.js'
import { callArkme } from './api.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'

const calendarMonth = () => new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Shanghai' }).format(new Date())
type PageState = { key: string; status: 'loading' | 'ready' | 'error'; items: ArkmeAiPointsConsumption[]; total: string; next: string; more: 'idle' | 'loading' | 'error' }

export function ArkmePointsConsumption({ scope, revision }: { scope: string; revision: number }) {
  useArkmeLocale()
  const [month, setMonth] = useState(calendarMonth)
  const [monthCount, setMonthCount] = useState(24)
  const [year, currentMonth] = calendarMonth().split('-').map(Number)
  const latestMonth = year! * 12 + currentMonth! - 1
  // Grow the menu on demand; this is a display batch, not a history limit.
  const months = Array.from({ length: Math.min(monthCount, latestMonth - 11) }, (_, offset) => {
    const index = latestMonth - offset
    return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`
  })
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState<PageState>()
  const request = useRef<AbortController>()
  const key = `${scope}:${month}:${revision}:${retry}`
  const pending = useRef('')
  const currentKey = useRef(key)
  currentKey.current = key
  const read = async (cursor = '') => {
    const pendingKey = `${key}:${cursor}`
    if (pending.current === pendingKey && !request.current?.signal.aborted) return
    pending.current = pendingKey
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    if (!cursor) setState({ key, status: 'loading', items: [], total: '0', next: '', more: 'idle' })
    else setState(previous => previous?.key === key ? { ...previous, more: 'loading' } : previous)
    try {
      const page = await callArkme<ArkmeAiPointsPage>('account.points.consumption', { expectedAccountScope: scope, month, ...(cursor ? { beforeId: cursor } : {}) }, controller.signal)
      if (controller.signal.aborted || currentKey.current !== key) return
      if (page.accountScope !== scope || page.month !== month || (cursor && page.nextBeforeId && BigInt(page.nextBeforeId) >= BigInt(cursor))) throw new Error('stale points page')
      setState(previous => ({ key, status: 'ready', items: [...new Map([...(cursor && previous?.key === key ? previous.items : []), ...page.items].map(item => [item.requestUid, item])).values()], total: page.chargedPoints, next: page.nextBeforeId, more: 'idle' }))
    } catch {
      if (controller.signal.aborted || currentKey.current !== key) return
      setState(previous => previous?.key === key ? { ...previous, ...(cursor ? { more: 'error' } : { status: 'error' }) } : previous)
    } finally { if (!controller.signal.aborted) pending.current = '' }
  }
  useEffect(() => { void read(); return () => request.current?.abort() }, [key])
  const current = state?.key === key ? state : undefined
  return <div className="arkme-usage-breakdown" data-usage-detail="points">
    <div className="arkme-points-toolbar">
      <select aria-label={tr('消费月份')} value={month} onChange={event => {
        const value = event.target.value
        if (value === 'earlier') setMonthCount(count => count + 12)
        else if (months.includes(value)) setMonth(value)
      }}>
        {months.map(value => <option key={value} value={value}>{new Intl.DateTimeFormat(arkmeIntlLocale(), { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${value}-01T00:00:00Z`))}</option>)}
        {months.length < latestMonth - 11 && <option value="earlier">{tr('更早月份')}</option>}
      </select>
      {current?.status === 'ready' && current.items.length > 0 && <span>{tr('该月消费')} <strong>{formatAiPoints(current.total)}</strong> {tr('积分')}</span>}
    </div>
    {(!current || current.status === 'loading') && <p role="status">{tr('读取中…')}</p>}
    {current?.status === 'error' && <p role="alert">{tr('暂时无法读取消费明细。')} <button type="button" onClick={() => setRetry(value => value + 1)}>{tr('重试')}</button></p>}
    {current?.status === 'ready' && <>
      {current.items.length === 0 && <p>{tr('该月暂无积分消费')}</p>}
      <PointsConsumptionRows items={current.items} />
      {current.more === 'error' && <p role="alert">{tr('加载失败，已有明细已保留。')}</p>}
      {current.next && <button type="button" disabled={current.more === 'loading'} onClick={() => void read(current.next)}>{tr(current.more === 'loading' ? '读取中…' : current.more === 'error' ? '重试' : '加载更多')}</button>}
    </>}
  </div>
}

function consumptionLabel(code: string): string {
  if (code === 'agent') return 'Agent'
  if (code === 'arkme') return 'DSH 对话'
  const labels: Record<string, string> = { call_summary: '通话 AI 总结', asen_call: '呼叫阿森', audio_entity: '录音实体识别', record_entity: '快记实体识别', personal_profile: '个人档案', record_thought: 'Arko 有想法（快记）', chat_thought: 'Arko 有想法（聊天）', arrangement_recognition: '安排', goal_insight: '目标', offline_context: '线下交流关联（自动）', offline_context_manual: '线下交流关联（主动操作）', recording_voice_trigger: '录音口令记事', event_insight: '事件整理', anniversary_insight: '纪念日自动分析', recording_summary: '录音总结与时间轴', recording_day_digest: '录音分析', insight_goal: '手动分析目标', insight_anniversary: '手动分析纪念日' }
  return labels[code] ?? 'AI 调用'
}
export function PointsConsumptionRows({ items, limit, label = consumptionLabel }: { items: ArkmeAiPointsConsumption[]; limit?: number; label?: (code: string) => string }) {
  return <>{groupPointsConsumption(items).slice(0, limit).map(group => <details key={group.key}>
    <summary><span><strong>{tr(label(group.calls[0]!.businessCode))}</strong><small>{new Intl.DateTimeFormat(arkmeIntlLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' }).format(group.calls[group.calls.length - 1]!.createdAt)}</small></span><span className="arkme-points-record-amount">−{formatAiPoints(group.chargedPoints)} {tr('积分')} <span className="arkme-points-chevron" aria-hidden>›</span></span></summary>
    {group.calls.map(item => <PointsCallDetails key={item.requestUid} item={item} />)}
  </details>)}</>
}

function PointsCallDetails({ item }: { item: ArkmeAiPointsConsumption }) {
 const granted = pointsUnits(item.grantedPoints) > 0n
 const purchased = pointsUnits(item.purchasedPoints) > 0n
 const funding = granted && purchased
   ? tr('（赠送 {v0} · 充值 {v1}）', { v0: formatAiPoints(item.grantedPoints), v1: formatAiPoints(item.purchasedPoints) })
   : granted ? tr('（赠送）') : purchased ? tr('（充值）') : ''
 return <div className="arkme-points-call">
        <div className="arkme-usage-call-title"><span>{item.model}</span><span>{formatAiPoints(item.chargedPoints)} {tr('积分')}<span className="arkme-points-funding">{funding}</span></span></div>
        {item.services.length > 0 && <>
          <small>{tr('模型调用')} {formatAiPoints(item.modelPoints)} {tr('积分')}{item.services.map(service => <span key={service.code}> · {tr(service.code === 'web_search' || service.code === 'bailian.web_search.turbo' ? '联网搜索' : '附加服务')} {formatAiPoints(service.chargedPoints)} {tr('积分')}</span>)}</small>
        </>}
 </div>
}
