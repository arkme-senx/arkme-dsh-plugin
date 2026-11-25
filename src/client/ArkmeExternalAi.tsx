import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExternalAiGrant, ExternalAiGrantPage, ExternalAiPlatform } from '../external-ai.js'
import { callArkme } from './api.js'
import { arkmeIntlLocale, tr } from './locale.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { CaretDown } from '@phosphor-icons/react/CaretDown'
import { CheckCircle } from '@phosphor-icons/react/CheckCircle'
import {
  isWatchingWorkBuddyAuthorization, readExternalAiGrants, stopWatchingWorkBuddyAuthorization, watchWorkBuddyAuthorization,
  WORKBUDDY_AUTHORIZATION_STATUS, type WorkBuddyAuthorizationStatus,
} from './workbuddy-authorization.js'
import workbuddyIcon from '../../assets/branding/external-ai/workbuddy.png'
import codexIcon from '../../assets/branding/external-ai/codex.png'
import claudeIcon from '../../assets/branding/external-ai/claude.png'
import doubaoIcon from '../../assets/branding/external-ai/doubao.png'
import todayIcon from '../../assets/branding/external-ai/today.png'

export const WORKBUDDY_CONNECTOR_URL = 'https://www.workbuddy.cn/share/asset?shareCode=wOiC677OXmfgH2kiyRdPZL&sig=oJBeSRpQWe5DTzGZ'
type WorkBuddyHandoff = 'handed-off' | 'share-page' | 'unavailable'
declare global {
  interface Window { arkmeWorkBuddy?: { openConnector(): Promise<WorkBuddyHandoff> } }
}

const titles: Record<ExternalAiPlatform, string> = { workbuddy: 'WorkBuddy', doubao: '豆包', claude: 'Claude', unknown: '未知应用' }
type ExternalAiView = 'platforms' | 'guide' | 'codex' | ExternalAiPlatform
const showOtherPlatforms = false

function AppIcon({ icon }: { icon: string }) {
  return <img className="arkme-external-ai-icon" src={`data:image/png;base64,${icon}`} alt="" />
}

export function ArkmeExternalAi({ accountScope, displayName, workBuddyGrantId, onClose }: { accountScope: string; displayName: string; workBuddyGrantId?: string | undefined; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | undefined>(undefined)
  const notificationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const launching = useRef(false)
  const [isLaunching, setIsLaunching] = useState(false)
  const [launchResult, setLaunchResult] = useState<WorkBuddyHandoff>()
  const [page, setPage] = useState<ExternalAiGrantPage>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<ExternalAiView>(() => workBuddyGrantId ? 'workbuddy' : 'platforms')
  const [showGrants, setShowGrants] = useState(() => !!workBuddyGrantId)
  const [authorizationTimedOut, setAuthorizationTimedOut] = useState(false)
  const [waiting, setWaiting] = useState(() => isWatchingWorkBuddyAuthorization(accountScope))
  const [connectedNotice, setConnectedNotice] = useState(false)
  const [confirm, setConfirm] = useState<ExternalAiGrant>()
  const [feedback, setFeedback] = useState('')

  const load = useCallback(async (after?: string) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      let result = await readExternalAiGrants(accountScope, controller.signal, after)
      if (!after && workBuddyGrantId) {
        const cursors = new Set<string>()
        const grants = [...result.grants]
        while (result.next && cursors.size < 3 && !cursors.has(result.next)
          && !grants.some(grant => grant.id === workBuddyGrantId && grant.platform === 'workbuddy')) {
          cursors.add(result.next)
          result = await readExternalAiGrants(accountScope, controller.signal, result.next)
          grants.push(...result.grants)
        }
        result = { ...result, grants }
      }
      if (controller.signal.aborted) return
      setPage(previous => after && previous
        ? { ...result, grants: [...new Map([...previous.grants, ...result.grants].map(grant => [grant.id, grant])).values()] }
        : result)
    } catch {
      if (!controller.signal.aborted) setError(tr('暂时无法读取授权，请重新打开弹窗重试。'))
    } finally {
      if (request.current === controller) request.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }, [accountScope, workBuddyGrantId])

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    void load()
    const onReturn = () => {
      if (document.visibilityState === 'visible' && !isWatchingWorkBuddyAuthorization(accountScope)) void load()
    }
    const onStatus = (event: Event) => {
      const status = (event as CustomEvent<WorkBuddyAuthorizationStatus>).detail
      if (status.accountScope !== accountScope) return
      setWaiting(status.state === 'pending')
      setAuthorizationTimedOut(status.state === 'idle')
      if (status.state !== 'connected') return
      setLaunchResult(undefined)
      setPage(previous => previous === undefined
        ? status.page
        : { ...previous, grants: [...previous.grants.filter(grant => grant.id !== status.grant.id), status.grant] })
      setView(current => current === 'guide' ? 'workbuddy' : current)
      if (status.foreground) {
        setConnectedNotice(true)
        clearTimeout(notificationTimer.current)
        notificationTimer.current = setTimeout(() => setConnectedNotice(false), 3_000)
      }
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener?.('visibilitychange', onReturn)
    window.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, onStatus)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener?.('visibilitychange', onReturn)
      window.removeEventListener(WORKBUDDY_AUTHORIZATION_STATUS, onStatus)
      clearTimeout(notificationTimer.current)
      request.current?.abort()
      request.current = undefined
      element?.close()
    }
  }, [accountScope, load])

  useEffect(() => {
    if (!workBuddyGrantId) return
    setConfirm(undefined)
    setView('workbuddy')
    setShowGrants(true)
  }, [workBuddyGrantId])


  const revoke = async (grant: ExternalAiGrant) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await callArkme('external-ai.grants.revoke', { expectedAccountScope: accountScope, id: grant.id }, controller.signal)
      if (controller.signal.aborted) return
      setPage(previous => previous && { ...previous, grants: previous.grants.filter(item => item.id !== grant.id) })
      setConfirm(undefined)
      setFeedback(tr('已解除连接。'))
    } catch {
      if (!controller.signal.aborted) { setConfirm(undefined); setError(tr('无法确认是否解除连接，请稍后再查看。')) }
    } finally {
      if (request.current === controller) request.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const go = (next: typeof view) => { setConfirm(undefined); setFeedback(''); setShowGrants(false); setView(next) }
  const isTest = accountScope.startsWith('test:')
  const connected = (platform: ExternalAiPlatform) => page?.grants.some(grant => grant.platform === platform) === true
  const bridge = isTest || typeof window === 'undefined' ? undefined : window.arkmeWorkBuddy
  const shareLink = (primary: boolean) => <a className={primary ? 'arkme-external-ai-primary' : undefined}
    href={WORKBUDDY_CONNECTOR_URL} target="_blank" rel="noopener noreferrer" onClick={() => watchWorkBuddyAuthorization(accountScope, page)}>
    {primary ? tr('在 WorkBuddy 打开即我') : tr('打开 WorkBuddy 分享页')} ↗
  </a>
  const openConnector = async () => {
    if (!bridge || launching.current) return
    launching.current = true
    watchWorkBuddyAuthorization(accountScope, page)
    setIsLaunching(true)
    setLaunchResult(undefined)
    try {
      const result = await bridge.openConnector()
      setLaunchResult(result)
      if (result === 'unavailable') {
        stopWatchingWorkBuddyAuthorization()
        setWaiting(false)
      }
    } catch {
      stopWatchingWorkBuddyAuthorization()
      setWaiting(false)
      setLaunchResult('unavailable')
    } finally {
      launching.current = false
      setIsLaunching(false)
    }
  }
  const launch = typeof bridge?.openConnector === 'function'
    ? <button type="button" className="arkme-external-ai-primary" disabled={isLaunching}
      onClick={() => { void openConnector() }}>{isLaunching ? tr('正在打开 WorkBuddy…') : tr('在 WorkBuddy 打开即我')} ↗</button>
    : shareLink(true)
  const launchFeedback = launchResult === undefined ? null : <div className={launchResult === 'unavailable' ? 'arkme-external-ai-error' : 'arkme-external-ai-feedback'} role="status">
    {launchResult === 'handed-off' ? tr('已请求打开 WorkBuddy，请在客户端继续。')
      : launchResult === 'share-page' ? tr('已打开分享页，请在网页中点击「在 WorkBuddy 打开」。')
      : <>{tr('暂时无法打开 WorkBuddy。')} {shareLink(false)}</>}
  </div>
  const origin = page?.manageUrl ?? (accountScope.startsWith('prod:') ? 'https://openapi.jotmo.cc' : 'https://jotmo-openapi.senguo.me')
  const mcpUrl = new URL('/mcp', origin).href
  const codexCommand = `codex mcp add jotmo --url ${mcpUrl}`
  const platform = view === 'workbuddy' || view === 'doubao' || view === 'claude' || view === 'unknown' ? view : undefined
  const grants = platform === undefined ? [] : (page?.grants ?? []).filter(grant => grant.platform === platform)
    .sort((a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt))
  const title = platform === undefined
    ? tr(({ ...titles, platforms: '连接外部 AI', guide: isTest ? '连接 WorkBuddy · TEST' : '连接 WorkBuddy', codex: 'Codex' })[view])
    : tr(titles[platform])

  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback(tr(message))
    } catch {
      setFeedback(tr('无法复制，请手动选择文字。'))
    }
  }

  return <dialog ref={dialog} className="arkme-account-dialog arkme-external-ai-dialog" data-view={view} aria-labelledby="arkme-external-ai-title"
    onCancel={event => { event.preventDefault(); if (!confirm || !busy) onClose() }}>
    <header>
      <div><h3 id="arkme-external-ai-title">{title}</h3>
        {view === 'platforms' && <p>{tr('当前即我账号')} · {displayName}</p>}
        {platform !== undefined && grants.length > 0 && <p>{tr('已连接')} · {displayName}</p>}
      </div>
      <button type="button" className="arkme-external-ai-close" aria-label={tr('关闭')} onClick={onClose} disabled={!!confirm && busy}>×</button>
    </header>
    <div className="arkme-external-ai-body" aria-busy={busy}>
      {connectedNotice && <p className="arkme-external-ai-connected-notice" role="status">
        <CheckCircle size={16} aria-hidden /> {tr('WorkBuddy 已连接')}
      </p>}
      {view === 'platforms' && <div className="arkme-external-ai-platforms">
        <div className="arkme-external-ai-row"><AppIcon icon={workbuddyIcon} />
          <div><strong>WorkBuddy</strong></div>
          {connected('workbuddy') && <small>{tr('已连接')}</small>}
          <button type="button" onClick={() => go(connected('workbuddy') ? 'workbuddy' : 'guide')}>
            {connected('workbuddy') ? tr('管理') : tr('连接')}
          </button>
        </div>
        {showOtherPlatforms && <>
          <div className="arkme-external-ai-row"><AppIcon icon={codexIcon} />
            <div><strong>Codex</strong></div>
            <button type="button" aria-label={tr('连接 Codex')} onClick={() => go('codex')}>{tr('连接')}</button>
          </div>
          <div className="arkme-external-ai-row"><AppIcon icon={claudeIcon} />
            <div><strong>Claude</strong></div>
            {connected('claude') && <small>{tr('已连接')}</small>}
            <button type="button" aria-label={connected('claude') ? tr('管理 Claude') : tr('连接 Claude')} onClick={() => go('claude')}>
              {connected('claude') ? tr('管理') : tr('连接')}
            </button>
          </div>
          <h4 className="arkme-external-ai-label">{tr('更多平台')}</h4>
          <div className="arkme-external-ai-row"><AppIcon icon={doubaoIcon} />
            <div><strong>{tr('豆包')}</strong></div>
            {connected('doubao') ? <button type="button" onClick={() => go('doubao')}>{tr('管理')}</button> : <small>{tr('待开放')}</small>}
          </div>
          <div className="arkme-external-ai-row"><AppIcon icon={todayIcon} />
            <div><strong>Today AI</strong></div><small>{tr('待开放')}</small>
          </div>
          {connected('unknown') && <div className="arkme-external-ai-row"><span className="arkme-external-ai-icon" aria-hidden>？</span>
            <div><strong>{tr('未知应用')}</strong></div><small>{tr('已连接')}</small>
            <button type="button" onClick={() => go('unknown')}>{tr('管理')}</button>
          </div>}
        </>}
      </div>}
      {view === 'codex' && <section className="arkme-external-ai-setup">
        <p>{tr('在终端运行以下命令，在浏览器登录即我并同意授权。')}</p>
        <code>{codexCommand}</code>
        <div className="arkme-external-ai-actions">
          <button type="button" className="arkme-external-ai-primary" onClick={() => { void copy(codexCommand, '已复制 Codex 命令。') }}>{tr('复制命令')}</button>
        </div>
        <p>{tr('需要重新授权时，运行')} <kbd>codex mcp login jotmo</kbd>。</p>
      </section>}
      {view === 'claude' && grants.length === 0 && <section className="arkme-external-ai-setup">
        <ol><li>{tr('在 Claude 打开「自定义 → 连接器」，添加自定义 Web 连接器。')}</li>
          <li>{tr('填入下方地址，选择「立即登录」和「自动注册」，然后登录即我并同意授权。')}</li>
        </ol>
        <code>{mcpUrl}</code>
        <div className="arkme-external-ai-actions">
          <button type="button" className="arkme-external-ai-primary" onClick={() => { void copy(mcpUrl, '已复制 MCP 地址。') }}>{tr('复制地址')}</button>
        </div>
      </section>}
      {(view === 'guide' || view === 'workbuddy') && !confirm && <>
        {isTest ? <section className="arkme-external-ai-setup">
          <p>{tr('在 WorkBuddy 的「MCP 服务管理」中添加此 TEST 地址，并使用当前即我 TEST 账号授权。')}</p>
          <code>{mcpUrl}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => {
              watchWorkBuddyAuthorization(accountScope, page)
              void copy(mcpUrl, '已复制 TEST MCP 地址。')
            }}>{tr('复制 TEST MCP 地址')}</button>
          </div>
        </section> : <>
          {view === 'guide' && <p>{tr('在 WorkBuddy 的即我连接器中完成添加和授权。')}</p>}
          <div className="arkme-external-ai-actions">{launch}</div>
          {!authorizationTimedOut && (!waiting || launchResult === 'share-page') && launchFeedback}
        </>}
        {waiting && <p className="arkme-external-ai-feedback" role="status">{tr('等待 WorkBuddy 授权…')}</p>}
        {authorizationTimedOut && <p className="arkme-external-ai-feedback" role="status">
          {tr('暂未检测到新授权。请确认 WorkBuddy 使用同一环境和即我账号。')}
        </p>}
        {!isTest && view === 'guide' && <details><summary>{tr('打不开 WorkBuddy？')}</summary>
          <p>{tr('可以在 WorkBuddy 的「连接器」中手动搜索即我。')}</p>
          <a href="https://www.codebuddy.cn/downloads/" target="_blank" rel="noopener noreferrer">{tr('下载 WorkBuddy')} ↗</a>
        </details>}
      </>}
      {platform !== undefined && (confirm ? <section className="arkme-external-ai-setup">
        <p>{tr('解除后，该应用通过这份授权发起的新调用会立即失效。')}</p>
        <div className="arkme-external-ai-actions">
          <button type="button" className="arkme-external-ai-primary" disabled={busy} onClick={() => { void revoke(confirm) }}>{tr('确认解除连接')}</button>
          <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>{tr('取消')}</button>
        </div>
      </section> : grants.length > 0 ? <section className="arkme-external-ai-grants" aria-label={tr('授权记录')}>
        <button type="button" className="arkme-external-ai-grant-toggle" aria-expanded={showGrants} aria-controls="arkme-external-ai-grant-list"
          onClick={() => setShowGrants(visible => !visible)}>
          <span className="arkme-external-ai-grant-summary">
            <span className="arkme-external-ai-grant-heading">
              <strong>{tr('授权记录')}</strong>
              <small>{grants.length}{page?.next ? '+' : ''}</small>
            </span>
            {!page?.next && <span className="arkme-external-ai-grant-date">
              {tr('最近授权于 {time}', { time: formatArkmeDateTime(new Date(grants[0]!.approvedAt), arkmeIntlLocale(), {
                month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
              }) })}
            </span>}
          </span>
          <CaretDown size={14} className="arkme-external-ai-grant-caret" aria-hidden />
        </button>
        <div id="arkme-external-ai-grant-list" hidden={!showGrants}>
          {showGrants && grants.map(grant => <div className="arkme-external-ai-row" key={grant.id}
            data-workbuddy-grant-target={grant.platform === 'workbuddy' && grant.id === workBuddyGrantId ? '' : undefined}>
            <time dateTime={grant.approvedAt}>{formatArkmeDateTime(new Date(grant.approvedAt), arkmeIntlLocale())}</time>
            <button type="button" disabled={busy} onClick={() => setConfirm(grant)}>{tr('解除连接')}</button>
          </div>)}
        </div>
      </section> : view !== 'claude' && <p>{tr('当前没有这项授权。')}</p>)}
      {error && <p className="arkme-external-ai-error" role="alert">{error}</p>}
      {feedback && <p className="arkme-external-ai-feedback" role="status">{feedback}</p>}
    </div>
    {(view !== 'platforms' || page?.next) && <footer>
      {view !== 'platforms' && <button type="button" disabled={!!confirm && busy} onClick={() => go('platforms')}>‹ {tr('返回平台列表')}</button>}
      <span />
      {page?.next && (view === 'platforms' || showGrants) && <button type="button" disabled={busy} onClick={() => { void load(page.next) }}>{tr('加载更多')}</button>}
    </footer>}
  </dialog>
}
