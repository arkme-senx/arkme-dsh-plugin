import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { useCallback, useSyncExternalStore } from 'react'
import { HARNESS_SESSION_CATALOG_EVENT, HARNESS_SESSION_NAVIGATION_KEY, type HarnessSessionCatalog, type HarnessSessionWindow } from '../harness-embed-contract.js'
import { ArkoSessionDropdown } from './ArkmeArkoHeaderControls.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { useArkoNavMode } from './arko-nav-preferences.js'
import { arkmeUi } from './ui-controller.js'
import { HARNESS_MENU_OPEN, HARNESS_MENU_CLOSE, HARNESS_MENU_POSITION, type HarnessSessionMenuRequest } from './harness-session-menu-bridge.js'

const EMPTY: HarnessSessionCatalog = { ready: false, items: [] }
const subscribe = (listener: () => void) => {
  document.addEventListener(HARNESS_SESSION_CATALOG_EVENT, listener)
  return () => document.removeEventListener(HARNESS_SESSION_CATALOG_EVENT, listener)
}

/** Read the mounted native Controller catalog; no second directory or history cache. */
export function useLocalSessionCatalog(accountScope: string | undefined) {
  const read = useCallback(() => {
    if (typeof document === 'undefined' || !accountScope) return EMPTY
    const surface = document.querySelector('[data-arkme-owned="deepseek-harness-surface"][data-arkme-runtime=""]')
    if (surface?.getAttribute('data-arkme-account-scope') !== accountScope) return EMPTY
    const frame = surface.querySelector('iframe')
    try {
      return (frame?.contentWindow as HarnessSessionWindow | null)?.[HARNESS_SESSION_NAVIGATION_KEY]?.catalog?.getSnapshot() ?? EMPTY
    } catch { return EMPTY }
  }, [accountScope])
  return useSyncExternalStore(subscribe, read, () => EMPTY)
}

export function ArkoLocalSessionRows({ accountScope, query, onSelect, onNew }: {
  accountScope: string | undefined
  query: string
  onSelect(sessionId: string): void
  onNew(): void
}) {
  useArkmeLocale()
  const catalog = useLocalSessionCatalog(accountScope)
  const items = catalog.items.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <div style={{ overflowY: 'auto', minHeight: 0, padding: 8 }}>
        <button type="button" disabled={!catalog.ready} data-arkme-new-local-session style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '9px', border: 0, borderRadius: 9, background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 12.5, cursor: 'pointer' }} onClick={onNew}>
          <Plus size={15} aria-hidden /><span>{tr('新建本机 DSH 对话')}</span>
        </button>
        {!catalog.ready && <div role="status" style={{ padding: 12, fontSize: 12, color: arkmeTheme.secondary }}>{tr('本机对话正在准备…')}</div>}
        {catalog.ready && items.length === 0 && <div style={{ padding: 12, fontSize: 12, color: arkmeTheme.secondary }}>{query.trim() ? tr('没有匹配的对话') : tr('暂无对话记录')}</div>}
        {items.map(item => <button key={item.id} type="button" data-arkme-local-session={item.id} aria-current={item.id === catalog.current ? 'true' : undefined}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '9px', border: 0, borderRadius: 9, background: item.id === catalog.current ? arkmeTheme.accentSoft : 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 12.5, textAlign: 'left', cursor: 'pointer' }}
          onClick={() => { onSelect(item.id) }}>
          <Laptop size={14} style={{ flex: 'none' }} aria-hidden />
          <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{item.title}</span>
        </button>)}
      </div>
}

export function ArkoLocalSessionDropdown({ displayName, accountScope, onSelect, onNew }: {
  displayName: string
  accountScope: string | undefined
  onSelect(sessionId: string): void
  onNew(): void
}) {
  useArkmeLocale()
  const catalog = useLocalSessionCatalog(accountScope)
  const [navMode, setNavMode] = useArkoNavMode()
  const currentTitle = catalog.items.find(item => item.id === catalog.current)?.title || tr('新会话')
  return <ArkoSessionDropdown displayName={displayName} currentTitle={currentTitle} navMode={navMode} onRefresh={() => undefined}
    onSwitchToSidebar={() => { setNavMode('sidebar'); arkmeUi.openArkoDirectory() }}>
    {(query, close) => <ArkoLocalSessionRows accountScope={accountScope} query={query}
      onNew={() => { onNew(); close() }} onSelect={id => { onSelect(id); close() }} />}
  </ArkoSessionDropdown>
}

/** The header trigger opens the retained native menu, including its native actions. */
export function ArkoNativeSessionDropdown({ displayName, accountScope }: { displayName: string; accountScope: string | undefined }) {
  useArkmeLocale()
  const catalog = useLocalSessionCatalog(accountScope)
  const [navMode, setNavMode] = useArkoNavMode()
  const currentTitle = catalog.items.find(item => item.id === catalog.current)?.title || tr('新会话')
  const openNativeMenu = useCallback((anchor: HTMLButtonElement, close: (focus?: boolean) => void) => {
    const surface = document.querySelector('[data-arkme-owned="deepseek-harness-surface"][data-arkme-runtime=""]')
    const frame = surface?.querySelector('iframe')
    const native = frame?.contentDocument
    const win = native?.defaultView
    if (!accountScope || surface?.getAttribute('data-arkme-account-scope') !== accountScope || !frame || !native || !win) {
      close(); return () => {}
    }
    const request: HarnessSessionMenuRequest = {
      accepted: false, placement: 'below',
      anchor: () => {
        const bounds = anchor.getBoundingClientRect(), viewport = frame.getBoundingClientRect()
        return { left: bounds.left - viewport.left, right: bounds.right - viewport.left, top: bounds.top - viewport.top, bottom: bounds.bottom - viewport.top }
      },
      onLayout: () => {}, onClose: close, onSelect: () => { arkmeUi.showHarness() },
    }
    native.dispatchEvent(new win.CustomEvent(HARNESS_MENU_OPEN, { detail: request }))
    if (!request.accepted) close()
    const position = () => { native.dispatchEvent(new win.Event(HARNESS_MENU_POSITION)) }
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
      native.dispatchEvent(new win.Event(HARNESS_MENU_CLOSE))
    }
  }, [accountScope])
  return <ArkoSessionDropdown displayName={displayName} currentTitle={currentTitle} navMode={navMode} onRefresh={() => undefined}
    onSwitchToSidebar={() => { setNavMode('sidebar'); arkmeUi.openArkoDirectory() }} openNativeMenu={openNativeMenu} />
}
