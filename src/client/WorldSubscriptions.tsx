// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md
import { createPortal } from 'react-dom'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { ArkmeOpenPrivateChatResult, ArkmeTeam } from '../types.js'
import type { WorldSubscriptionFollowingItem, WorldSubscriptionFollowingList, WorldSubscriptionIncoming, WorldSubscriptionList, WorldSubscriptionNotice, WorldSubscriptionSubject, WorldSubscriptionTarget } from '../world-subscription-contract.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { arkmeAuthStore } from './auth-store.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { ArkmeMemberProfileCard } from './ArkmeMemberProfileCard.js'
import { arkmeUi } from './ui-controller.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { conversationWindowRequested, navigateConversationWindow } from './conversation-window.js'
import { openTeamOutbound } from './team-outbound.js'
import { tr } from './locale.js'

export function worldSubscriptionAccount(): string {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
}
const changed = 'arkme-world-subscriptions-changed'
const errorText = (e: unknown) => e instanceof Error ? e.message : tr('订阅暂时不可用，请重试')
const small: CSSProperties = { border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8, padding: '7px 12px', background: arkmeTheme.base, color: arkmeTheme.text, font: 'inherit', fontSize: 13, whiteSpace: 'nowrap', cursor: 'pointer' }

export function WorldSubscribeButton({ target, initialSubscribed }: { target: WorldSubscriptionTarget | WorldSubscriptionSubject; initialSubscribed?: boolean | undefined }) {
  const account = useSyncExternalStore(arkmeAuthStore.subscribe, worldSubscriptionAccount, () => '')
  return account ? <ScopedSubscribeButton key={`${account}:${JSON.stringify(target)}`} account={account} target={target} initialSubscribed={initialSubscribed} /> : null
}
function ScopedSubscribeButton({ account, target, initialSubscribed }: { account: string; target: WorldSubscriptionTarget | WorldSubscriptionSubject; initialSubscribed?: boolean | undefined }) {
  const [active, setActive] = useState<boolean | undefined>(initialSubscribed), [busy, setBusy] = useState(false), [error, setError] = useState(''), [more, setMore] = useState(false), [revision, setRevision] = useState(0)
  const readEpoch = useRef(0)
  const pending = useRef<AbortController>(), command = useRef<{ active: boolean; uid: string }>()
  const self = target.kind === 'person' && String('id' in target ? target.id : target.userId) === account.split(':').at(-1)
  useEffect(() => {
    const refresh = () => { if (initialSubscribed === undefined && !pending.current) setRevision(v => v + 1) }
    window.addEventListener(changed, refresh)
    return () => { window.removeEventListener(changed, refresh); pending.current?.abort() }
  }, [])
  useEffect(() => {
    if (self || initialSubscribed !== undefined && revision === 0) return
    const epoch = readEpoch.current, controller = new AbortController()
    void callArkme<{ subscribed: boolean }>('world.subscriptions', { accountKey: account, action: 'state', target }, controller.signal).then(v => {
      if (!controller.signal.aborted && epoch === readEpoch.current && account === worldSubscriptionAccount()) { setActive(v.subscribed); setError('') }
    }).catch(e => { if (!controller.signal.aborted && epoch === readEpoch.current && account === worldSubscriptionAccount()) setError(errorText(e)) })
    return () => controller.abort()
  }, [revision])
  const change = async (next: boolean) => {
    if (pending.current || account !== worldSubscriptionAccount()) return
    readEpoch.current++
    const controller = new AbortController(); pending.current = controller; setBusy(true); setMore(false); setError('')
    if (command.current?.active !== next) command.current = { active: next, uid: crypto.randomUUID() }
    try {
      const value = await callArkme<{ subscribed: boolean }>('world.subscriptions', { accountKey: account, action: 'set', target, active: next, requestUid: command.current.uid }, controller.signal)
      if (controller.signal.aborted || account !== worldSubscriptionAccount()) return
      setActive(value.subscribed); command.current = undefined; window.dispatchEvent(new Event(changed))
    } catch (e) { if (!controller.signal.aborted && account === worldSubscriptionAccount()) setError(errorText(e)) }
    finally { if (pending.current === controller) { pending.current = undefined; if (!controller.signal.aborted) setBusy(false) } }
  }
  if (self) return null
  return <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }} data-world-subscribe>
    {active ? <ArkmeActionMenu open={more} label={tr('订阅操作')} onClose={() => setMore(false)} align="end" anchor={<button type="button" style={small} aria-expanded={more} disabled={busy} onClick={() => setMore(v => !v)}>{tr(busy ? '处理中…' : '已订阅 ▾')}</button>} actions={[{ id: 'unsubscribe', label: tr('取消订阅'), onSelect: () => { void change(false) } }]} />
      : <button type="button" style={small} disabled={busy || active === undefined && !error} onClick={() => { if (active === undefined) setRevision(v => v + 1); else void change(true) }}>{tr(busy ? '处理中…' : active === undefined && !error ? '读取订阅…' : '＋订阅')}</button>}
    {error && <small role="alert" style={{ color: arkmeTheme.secondary }}>{error} <button type="button" style={small} disabled={busy} onClick={() => command.current ? void change(command.current.active) : setRevision(v => v + 1)}>{tr('重试')}</button></small>}
  </span>
}

export function WorldSubscriptionEntry() {
  const account = useSyncExternalStore(arkmeAuthStore.subscribe, worldSubscriptionAccount, () => ''), [open, setOpen] = useState(false)
  return account ? <><button type="button" style={small} onClick={() => setOpen(true)}>{tr('订阅管理')}</button>{open && <WorldSubscriptionManager key={account} account={account} onClose={() => setOpen(false)} />}</> : null
}

export function WorldSubscriptionManager(props: { account: string; onClose(): void; initialTeam?: string | undefined; initialIncoming?: boolean; initialTab?: 'outgoing' | 'incoming' | 'team-following' | undefined }) {
  const panel = <ScopedSubscriptionManager {...props} />
  return typeof document === 'undefined' ? panel : createPortal(panel, document.body)
}
function ScopedSubscriptionManager({ account, onClose, initialTeam, initialIncoming = false, initialTab }: { account: string; onClose(): void; initialTeam?: string | undefined; initialIncoming?: boolean; initialTab?: 'outgoing' | 'incoming' | 'team-following' | undefined }) {
  const [tab, setTab] = useState<'outgoing' | 'incoming' | 'team-following'>(initialTab ?? (initialTeam || initialIncoming ? 'incoming' : 'outgoing')), [team, setTeam] = useState(initialTab === 'team-following' ? '' : (initialTeam ?? '')), [followingTeam, setFollowingTeam] = useState(initialTab === 'team-following' ? (initialTeam ?? '') : ''), [teams, setTeams] = useState<ArkmeTeam[]>([]), [allTeams, setAllTeams] = useState<ArkmeTeam[]>([]), [teamsLoaded, setTeamsLoaded] = useState(false), [teamError, setTeamError] = useState('')
  const [page, setPage] = useState<WorldSubscriptionList>(), [followingPage, setFollowingPage] = useState<WorldSubscriptionFollowingList>(), [windowed, setWindowed] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false), [unsubBusyKey, setUnsubBusyKey] = useState(''), [confirmUnsub, setConfirmUnsub] = useState<WorldSubscriptionFollowingItem>(), [revision, setRevision] = useState(0), [person, setPerson] = useState<{ userId: number; name: string }>()
  const pending = useRef<AbortController>(), unsubPending = useRef<AbortController>(), current = useRef('')
  const activeFollowingTeam = followingTeam ? allTeams.find(t => t.jotmoId === followingTeam) : allTeams[0]
  const missingInitialTeam = tab === 'team-following' && teamsLoaded && Boolean(followingTeam) && !activeFollowingTeam
  const incoming: WorldSubscriptionIncoming | undefined = tab === 'outgoing' || tab === 'team-following' ? undefined : team ? { kind: 'team', teamRef: teams.find(t => t.jotmoId === team)?.teamRef ?? '' } : { kind: 'self' }
  const scope = JSON.stringify([account, tab, tab === 'team-following' ? activeFollowingTeam?.teamRef ?? '' : incoming]); current.current = scope
  useEffect(() => {
    const controller = new AbortController()
    void callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: account }, controller.signal).then(v => {
      if (!controller.signal.aborted && account === worldSubscriptionAccount()) {
        setAllTeams(v)
        setTeams(v.filter(t => t.currentUserRole === 'owner' || t.currentUserRole === 'admin'))
        setTeamsLoaded(true)
        if (!initialTeam && v.length > 0) setFollowingTeam(curr => curr || v[0]!.jotmoId)
      }
    }).catch(e => { if (!controller.signal.aborted) setTeamError(errorText(e)) })
    return () => controller.abort()
  }, [account, revision])
  const load = async (more = false) => {
    if (account !== worldSubscriptionAccount()) return
    if (tab === 'incoming' && team && !teams.some(t => t.jotmoId === team)) return
    if (tab === 'team-following' && !activeFollowingTeam?.teamRef) return
    pending.current?.abort(); const controller = new AbortController(); pending.current = controller; const issued = scope
    setBusy(true); setError('')
    try {
      if (tab === 'team-following') {
        const value = await callArkme<WorldSubscriptionFollowingList>('world.subscriptions', {
          accountKey: account,
          action: 'following',
          subscriber: { kind: 'team', teamRef: activeFollowingTeam!.teamRef },
          filter: 'all',
          ...(more && followingPage?.nextCursor ? { cursor: followingPage.nextCursor } : {}),
        }, controller.signal)
        if (!controller.signal.aborted && current.current === issued && account === worldSubscriptionAccount()) {
          const rows = more ? [...(followingPage?.items ?? []), ...value.items].filter((r, i, all) => all.findIndex(x => `${x.target.kind}:${x.target.id}` === `${r.target.kind}:${r.target.id}`) === i) : value.items
          setWindowed(more && (windowed || rows.length > 300)); setFollowingPage({ ...value, items: rows.slice(-300) })
        }
        return
      }
      const value = await callArkme<WorldSubscriptionList>('world.subscriptions', { accountKey: account, action: 'query', ...(incoming ? { incoming } : {}), ...(more && page?.nextCursor ? { cursor: page.nextCursor } : {}) }, controller.signal)
      if (!controller.signal.aborted && current.current === issued && account === worldSubscriptionAccount()) {
        const rows = more ? [...(page?.items ?? []), ...value.items].filter((r, i, all) => all.findIndex(x => `${x.subject.kind}:${x.subject.id}:${x.subscriber.userId}` === `${r.subject.kind}:${r.subject.id}:${r.subscriber.userId}`) === i) : value.items
        setWindowed(more && (windowed || rows.length > 300)); setPage({ ...value, items: rows.slice(-300) })
      }
    } catch (e) { if (!controller.signal.aborted && current.current === issued) { setError(errorText(e)); if (!more) { setPage(undefined); setFollowingPage(undefined) } } }
    finally { if (pending.current === controller && !controller.signal.aborted) setBusy(false) }
  }
  const unsubscribeTeamTarget = async (row: WorldSubscriptionFollowingItem) => {
    if (!activeFollowingTeam?.teamRef || unsubBusyKey || account !== worldSubscriptionAccount()) return
    const key = `${row.target.kind}:${row.target.id}`
    const issued = scope
    unsubPending.current?.abort()
    const controller = new AbortController()
    unsubPending.current = controller
    setUnsubBusyKey(key); setError('')
    try {
      await callArkme('world.subscriptions', {
        accountKey: account,
        action: 'batch-set',
        target: row.target,
        identities: [{ kind: 'team', teamRef: activeFollowingTeam.teamRef, active: false }],
        requestUid: crypto.randomUUID(),
      }, controller.signal)
      if (controller.signal.aborted || current.current !== issued || account !== worldSubscriptionAccount()) return
      setConfirmUnsub(undefined)
      setFollowingPage(curr => curr ? { ...curr, items: curr.items.filter(item => `${item.target.kind}:${item.target.id}` !== key), totalCount: Math.max(0, curr.totalCount - 1) } : curr)
      window.dispatchEvent(new Event(changed))
    } catch (e) {
      if (!controller.signal.aborted && current.current === issued && account === worldSubscriptionAccount()) setError(errorText(e))
    } finally {
      if (unsubPending.current === controller) {
        unsubPending.current = undefined
        if (!controller.signal.aborted) setUnsubBusyKey('')
      }
    }
  }
  useEffect(() => { unsubPending.current?.abort(); setUnsubBusyKey(''); setPage(undefined); setFollowingPage(undefined); setConfirmUnsub(undefined); void load(); return () => { pending.current?.abort(); unsubPending.current?.abort() } }, [scope, revision])
  useEffect(() => { const refresh = () => setRevision(v => v + 1); window.addEventListener(changed, refresh); return () => window.removeEventListener(changed, refresh) }, [])
  if (account !== worldSubscriptionAccount()) return null
  return <ArkmeDetailShell title={tr('订阅管理')} label={tr('订阅管理')} onClose={onClose} widthPreferenceKey="arkme.world-subscriptions.width" style={{ position: 'fixed', top: 0, zIndex: 25 }}>
    <button type="button" style={{...small,marginBottom:12}} disabled={busy} onClick={() => setRevision(v => v + 1)}>{tr('刷新订阅')}</button>
    <nav aria-label={tr('订阅范围')} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <button type="button" style={{ ...small, ...(tab === 'outgoing' ? { background: arkmeTheme.accentSoft, color: arkmeTheme.accent } : {}) }} aria-pressed={tab === 'outgoing'} onClick={() => setTab('outgoing')}>{tr('我订阅的')}</button>
      <button type="button" style={{ ...small, ...(tab === 'incoming' ? { background: arkmeTheme.accentSoft, color: arkmeTheme.accent } : {}) }} aria-pressed={tab === 'incoming'} onClick={() => setTab('incoming')}>{tr('订阅我的')}</button>
      {allTeams.length > 0 && <button type="button" style={{ ...small, ...(tab === 'team-following' ? { background: arkmeTheme.accentSoft, color: arkmeTheme.accent } : {}) }} aria-pressed={tab === 'team-following'} onClick={() => setTab('team-following')}>{tr('团队订阅的')}</button>}
    </nav>
    {tab === 'incoming' && <label style={{ display: 'block', marginTop: 16 }}>{tr('查看身份')} <select style={{ ...small, display: 'block', width: '100%', marginTop: 8, boxSizing: 'border-box', textOverflow: 'ellipsis' }} aria-label={tr('查看订阅者的身份')} value={team} onChange={e => setTeam(e.currentTarget.value)}><option value="">{tr('我自己')}</option>{teams.map(t => <option key={t.jotmoId} value={t.jotmoId}>{t.name}</option>)}</select></label>}
    {tab === 'team-following' && allTeams.length > 0 && <label style={{ display: 'block', marginTop: 16 }}>{tr('选择团队')} <select style={{ ...small, display: 'block', width: '100%', marginTop: 8, boxSizing: 'border-box', textOverflow: 'ellipsis' }} aria-label={tr('查看团队订阅的团队')} value={activeFollowingTeam?.jotmoId ?? ''} onChange={e => setFollowingTeam(e.currentTarget.value)}>{!activeFollowingTeam && <option value="" disabled>{tr('请选择团队')}</option>}{allTeams.map(t => <option key={t.jotmoId} value={t.jotmoId}>{t.name}</option>)}</select></label>}
    {missingInitialTeam && <p role="alert" style={{ color: arkmeTheme.danger }}>{tr('当前团队暂不可用或权限已变化，请确认成员身份或重新选择团队')}</p>}
    {windowed && <p role="status" style={{color:arkmeTheme.secondary}}>{tr('当前显示最近加载的 300 条，刷新可返回列表开头')}</p>}
    {teamError && <p role="alert">{tr('团队身份暂时无法加载')} <button type="button" style={small} onClick={() => { setTeamError(''); setRevision(v => v + 1) }}>{tr('重试')}</button></p>}
    {error && <p role="alert">{error} <button type="button" style={small} onClick={() => void load()}>{tr('重试')}</button></p>}
    {busy && <p role="status">{tr('正在加载订阅…')}</p>}
    {tab === 'team-following' ? <>
      {followingPage && !followingPage.items.length && <p style={{ color: arkmeTheme.secondary }}>{tr('该团队还没有订阅任何个人或团队的世界')}</p>}
      <div role="list" aria-label={tr('团队订阅的')} style={{ marginTop: 16 }}>
        {followingPage?.items.map(r => {
          const itemKey = `${r.target.kind}:${r.target.id}`
          const confirming = confirmUnsub && `${confirmUnsub.target.kind}:${confirmUnsub.target.id}` === itemKey
          return <div role="listitem" key={itemKey} style={{ padding: '14px 0', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button type="button" style={{ ...small, textAlign: 'left', border: 0, padding: '2px 0' }} disabled={!r.target.available} onClick={() => {
                if (r.target.kind === 'person' && r.target.userId) { onClose(); arkmeUi.showUserWorld({ userId: r.target.userId, displayName: r.target.name }) }
                else if (r.target.jotmoId) { onClose(); arkmeUi.showTeamWorld({ jotmoId: r.target.jotmoId, name: r.target.name }) }
              }}>{r.target.name} · {tr(r.target.kind === 'team' ? '团队' : '个人')}</button>
              {!confirming ? <button type="button" style={small} disabled={!!unsubBusyKey} onClick={() => setConfirmUnsub(r)}>{tr('取消订阅')}</button>
                : <span style={{ display: 'inline-flex', gap: 6 }}>
                  <button type="button" style={{ ...small, color: arkmeTheme.danger, borderColor: arkmeTheme.danger }} disabled={unsubBusyKey === itemKey} onClick={() => { void unsubscribeTeamTarget(r) }}>{tr(unsubBusyKey === itemKey ? '处理中…' : '确认取消')}</button>
                  <button type="button" style={small} disabled={unsubBusyKey === itemKey} onClick={() => setConfirmUnsub(undefined)}>{tr('保留')}</button>
                </span>}
            </div>
            <small style={{ color: arkmeTheme.secondary }}>
              {[r.subscribedBy ? tr('由 {v0} 订阅', { v0: r.subscribedBy.name }) : '', r.subscribedAt > 0 ? formatArkmeDateTime(r.subscribedAt) : ''].filter(Boolean).join(' · ')}
            </small>
          </div>
        })}
      </div>
      {followingPage?.hasMore && <button type="button" style={small} disabled={busy} onClick={() => void load(true)}>{tr('加载更多订阅')}</button>}
    </> : <>
      {page && !page.items.length && <p style={{ color: arkmeTheme.secondary }}>{tr(tab === 'outgoing' ? '还没有订阅，去感兴趣的个人或团队世界看看吧' : '暂时还没有订阅者')}</p>}
      <div role="list" aria-label={tr(tab === 'outgoing' ? '我订阅的' : '订阅者')} style={{ marginTop: 16 }}>
        {page?.items.map(r => <div role="listitem" key={`${r.subject.kind}:${r.subject.id}:${r.subscriber.userId}`} style={{ padding: '14px 0', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, display: 'grid', gap: 9 }}>
          {tab === 'outgoing' ? <><button type="button" style={{ ...small, textAlign: 'left', border: 0 }} disabled={!r.subject.available} onClick={() => { if (r.subject.kind === 'person' && r.subject.userId) { onClose(); arkmeUi.showUserWorld({ userId: r.subject.userId, displayName: r.subject.name }) } else if (r.subject.jotmoId) { onClose(); arkmeUi.showTeamWorld({ jotmoId: r.subject.jotmoId, name: r.subject.name }) } }}>{r.subject.name} · {tr(r.subject.kind === 'team' ? '团队' : '个人')}</button><WorldSubscribeButton target={r.subject} initialSubscribed /></>
            : <><button type="button" style={{ ...small, textAlign: 'left', border: 0 }} onClick={() => setPerson(r.subscriber)}>{r.subscriber.name}</button><WorldSubscriberContact account={account} person={r.subscriber} teamJotmoId={team || undefined} onOpened={onClose} /></>}
        </div>)}
      </div>
      {page?.hasMore && <button type="button" style={small} disabled={busy} onClick={() => void load(true)}>{tr('加载更多订阅')}</button>}
    </>}
    {person && <ArkmeMemberProfileCard member={{ displayName: person.name }} copyLinkTarget={{ kind: 'person', userId: person.userId }} busy={false} onClose={() => setPerson(undefined)} onSend={() => { setPerson(undefined) }} hideSend />}
  </ArkmeDetailShell>
}

export function WorldSubscriberContact({ account, person, teamJotmoId, onOpened }: { account: string; person: { userId: number; name: string }; teamJotmoId?: string | undefined; onOpened?(): void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''); const pending = useRef<AbortController>()
  useEffect(() => () => pending.current?.abort(), [account, person.userId, teamJotmoId])
  const open = async () => {
    if (pending.current || account !== worldSubscriptionAccount()) return
    if (teamJotmoId) { openTeamOutbound({ accountKey: account, teamJotmoId, person: { recipient: { kind: 'public-person', userId: person.userId }, displayName: person.name } }); onOpened?.(); return }
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError('')
    try { const value = await callArkme<ArkmeOpenPrivateChatResult>('world.subscriptions', { accountKey: account, action: 'contact', userId: person.userId, displayName: person.name }, controller.signal); if (!controller.signal.aborted && account === worldSubscriptionAccount()) { if (conversationWindowRequested()) await navigateConversationWindow(value.source); else { arkmeChatDirectory.upsert(value.source); arkmeUi.selectSource(value.source) }; onOpened?.() } }
    catch (e) { if (!controller.signal.aborted) setError(errorText(e)) }
    finally { if (pending.current === controller) { pending.current = undefined; if (!controller.signal.aborted) setBusy(false) } }
  }
  return <span><button type="button" style={small} disabled={busy} onClick={() => void open()}>{tr(busy ? '正在打开…' : teamJotmoId ? '以团队联系' : '私聊')}</button>{error && <small role="alert">{error}</small>}</span>
}

export function WorldSubscriberNoticeActions({ notice, account }: { notice: WorldSubscriptionNotice; account: string }) {
  const [open,setOpen]=useState(false)
  const team=notice.subject.kind==='team'
  if (team&&!notice.subject.jotmoId) return <small>{tr('团队暂不可用')}</small>
  return <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}><WorldSubscriberContact account={account} person={notice.actor} teamJotmoId={team?notice.subject.jotmoId:undefined} /><button type="button" style={small} onClick={()=>setOpen(true)}>{tr('订阅者名单')}</button>{open&&<WorldSubscriptionManager account={account} initialIncoming initialTeam={team?notice.subject.jotmoId:undefined} onClose={()=>setOpen(false)} />}</div>
}

