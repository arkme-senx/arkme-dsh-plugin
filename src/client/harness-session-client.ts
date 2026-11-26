import { createHarnessDraftBridge, HARNESS_ATTACHMENT_DRAFT_KEY, type DraftSessions, type HarnessDraftWindow } from './harness-attachment-draft.js'
import type { HarnessNativeWindow } from '../harness-native-transport-script.js'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { harnessSessions, type HarnessSessions as ISessions } from './harness-session-state.js'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

import { HARNESS_SESSION_CATALOG_EVENT, HARNESS_SESSION_NAVIGATION_KEY, type HarnessSessionCatalog, type HarnessSessionWindow } from '../harness-embed-contract.js'
import { HARNESS_LOCAL_SESSION_OPEN } from './harness-session-menu-bridge.js'
import { observeHarnessSessionSelection, type DesktopSessionSelectionBridge } from './harness-session-selection.js'
import { installHarnessHomeComposer } from './harness-home-composer.js'

export const inject = ['uiWorkspace', 'sessions', 'remote', 'remote.session']
const REFRESH_MS = 10_000

type ComposerBlock = { readonly reason: string }
type ComposerBlocks = {
  set(id: SessionId, block: ComposerBlock | undefined): void
  storeFor(id: SessionId): { getSnapshot(): ComposerBlock | undefined; subscribe(listener: () => void): () => void }
}

/** Use the public native composer gate; neither draft nor editor DOM is replaced. */
export function lockDisconnectedComposer(sessions: ISessions, connection: {
  getSnapshot(): string | undefined; subscribe(listener: () => void): () => void
}, blocksFor: (id: SessionId) => ComposerBlocks | undefined): () => void {
  const offline = { reason: '源电脑未连接' }
  const remote = { reason: '源实例未连接或暂不支持继续对话' }
  const owned = (block: ComposerBlock | undefined) => block === offline || block === remote
  let current: SessionId | undefined, blocks: ComposerBlocks | undefined, stopBlock: (() => void) | undefined
  const clear = () => {
    stopBlock?.(); stopBlock = undefined
    if (current && blocks && owned(blocks.storeFor(current).getSnapshot())) blocks.set(current, undefined)
  }
  const sync = () => {
    const next = sessions.list.getSnapshot().current
    if (next !== current) {
      clear(); current = next; blocks = current ? blocksFor(current) : undefined
      if (current && blocks) stopBlock = blocks.storeFor(current).subscribe(sync)
    }
    if (!current || !blocks) return
    const block = blocks.storeFor(current).getSnapshot()
    if (connection.getSnapshot() !== 'connected') {
      // Other native blocks already disable input; never overwrite their owner.
      if (block === undefined) blocks.set(current, current.startsWith('arkme:') ? remote : offline)
    } else if (owned(block)) blocks.set(current, undefined)
  }
  const stopConnection = connection.subscribe(sync), stopSessions = sessions.list.subscribe(sync)
  sync()
  return () => { stopConnection(); stopSessions(); clear() }
}

/** The iframe reads selection through the public DSH store; Arkme owns visibility. */
export function apply(ctx: ClientContext): void {
  if ((window as HarnessNativeWindow).__ARKME_NATIVE_DIRECTORY__) {
    ctx.inject(['connection'], scope => {
      // Browser and Host Connection services share declarations, but run in separate contexts.
      const connection = scope.get('connection') as unknown as { state: Parameters<typeof lockDisconnectedComposer>[1] }
      const sessions = harnessSessions(scope)
      scope.effect(() => {
        const surface = window.frameElement?.parentElement
        const state = {
          getSnapshot: () => surface?.getAttribute('data-arkme-source-writable') === 'true' ? connection.state.getSnapshot() : 'disconnected',
          subscribe(listener: () => void) {
            const stop = connection.state.subscribe(listener), observer = new MutationObserver(listener)
            if (surface) observer.observe(surface, { attributes: true, attributeFilter: ['data-arkme-source-writable'] })
            return () => { stop(); observer.disconnect() }
          },
        }
        return lockDisconnectedComposer(sessions, state, id =>
          (sessions.scope(id)?.get('conversation') as { blocks: ComposerBlocks } | undefined)?.blocks)
      }, 'arkme: remote composer follows source availability')
    })
  }
  ctx.effect(() => {
    const surface = window.frameElement?.parentElement
    if (surface?.getAttribute('data-arkme-owned') !== 'deepseek-harness-surface') return () => undefined
    const apiPath = document.querySelector<HTMLMetaElement>('meta[name="arkme-session-api"]')?.content
    const sessions = harnessSessions(ctx)
    if (sessions === undefined) return () => undefined
    const stopHomeComposer = installHarnessHomeComposer(surface, sessions, () => ctx.uiWorkspace.startSession(undefined, { prompt: '' }))
    // The same-origin parent preload owns the account-scoped IPC lease. The native
    // iframe has no Node access and must not select a storage path or account itself.
    const parent = window.parent as (Window & { arkmeDesktop?: { sessionSelection?: DesktopSessionSelectionBridge } }) | undefined
    const query = new URLSearchParams(window.location?.search)
    const stopPersistence = observeHarnessSessionSelection(sessions, parent?.arkmeDesktop?.sessionSelection)
    let requestedSession: string | null = null
    const restoreRequested = () => {
      if (!requestedSession || !sessions.list.getSnapshot().byId[requestedSession as SessionId]) return
      const id = requestedSession; requestedSession = null
      sessions.open(id as SessionId)
    }
    const selectRequested = (id: string | null) => {
      requestedSession = id
      restoreRequested()
    }
    let observedCurrent = sessions.list.getSnapshot().current
    const publishCatalog = () => {
      const parentDocument = surface.ownerDocument
      const ParentEvent = parentDocument?.defaultView?.Event
      if (ParentEvent) parentDocument.dispatchEvent(new ParentEvent(HARNESS_SESSION_CATALOG_EVENT))
    }
    const stopRequested = sessions.list.subscribe(() => {
      const current = sessions.list.getSnapshot().current
      if (current !== observedCurrent) { observedCurrent = current; requestedSession = null }
      ;(window as HarnessNativeWindow).__ARKME_NATIVE_DIRECTORY__?.select(current)
      restoreRequested()
      publishCatalog()
    })
    ;(window as HarnessNativeWindow).__ARKME_NATIVE_DIRECTORY__?.select(observedCurrent)
    const requested = new MutationObserver(() => selectRequested(surface.getAttribute('data-arkme-open-session')))
    requested.observe(surface, { attributes: true, attributeFilter: ['data-arkme-open-session', 'data-arkme-open-revision'] })
    selectRequested(surface.getAttribute('data-arkme-open-session') || query.get('arkme-session'))
    const frameWindow = window as HarnessSessionWindow
    let catalogSource: ReturnType<ISessions['list']['getSnapshot']> | undefined
    let catalogSnapshot: HarnessSessionCatalog
    const navigation = { catalog: { getSnapshot(): HarnessSessionCatalog {
      const list = sessions.list.getSnapshot()
      if (catalogSource !== list) {
        catalogSource = list
        catalogSnapshot = {
          ready: list.phase === 'ready', current: list.current,
          items: (list.ids ?? Object.keys(list.byId)).flatMap(id => {
            const row = list.byId[id as SessionId]
            return row && row.origin !== 'subagent' && !row.blank
              ? [{ id, title: row.displayTitle || row.title || '未命名对话' }] : []
          }),
        }
      }
      return catalogSnapshot
    } }, async has(sessionId: string) {
      if (!/^[A-Za-z0-9_.:-]{1,256}$/.test(sessionId)) throw new Error('DSH 对话标识无效')
      const remote = (ctx as unknown as { remote?: { session?: { list?: (request: object) => Promise<{
        ok: boolean; value?: { items: Array<{ sessionId: string }> }; error?: { message?: string }
      }> } } }).remote?.session
      if (typeof remote?.list !== 'function') throw new Error('当前 DSH 版本无法核验本机会话')
      // refresh() can resolve after a failed pull; only the Remote result proves absence.
      const result = await remote.list({})
      if (!result.ok) throw new Error(result.error?.message || '本机会话列表读取失败，请稍后重试')
      if (!Array.isArray(result.value?.items)) throw new Error('本机会话列表响应不完整')
      if (!result.value.items.some(item => item.sessionId === sessionId)) return false
      const refreshable = sessions as ISessions & { refresh?: () => Promise<void> }
      if (sessions.list.getSnapshot().byId[sessionId as SessionId] === undefined) {
        if (typeof refreshable.refresh !== 'function') throw new Error('本机会话列表尚未就绪，请稍后重试')
        await refreshable.refresh()
      }
      if (sessions.list.getSnapshot().byId[sessionId as SessionId] === undefined) throw new Error('本机会话列表尚未就绪，请稍后重试')
      return true
    }, open(sessionId: string) {
      if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('DSH 对话标识无效')
      if (typeof sessions.open !== 'function') throw new Error('当前 DSH 版本暂不支持打开任务')
      sessions.open(sessionId as SessionId)
      document.dispatchEvent(new Event(HARNESS_LOCAL_SESSION_OPEN))
    } }
    const accountId = surface.getAttribute('data-arkme-account-id')
    const accountScope = surface.getAttribute('data-arkme-account-scope')
    const drafts = createHarnessDraftBridge(sessions as unknown as DraftSessions, () => surface.isConnected
      && surface.getAttribute('data-arkme-account-id') === accountId
      && surface.getAttribute('data-arkme-account-scope') === accountScope, async sessionId => {
        const encoded = document.querySelector<HTMLMetaElement>('meta[name="arkme-default-workspace"]')?.content
        const workspaces = (ctx as unknown as { get(key: string): unknown }).get('workspaces') as { create(request: { path: string }): Promise<{ workspaceId: string; sessionIds: readonly string[] }>; list?: { getSnapshot(): { items: Array<{ workspaceId: string; sessionIds: readonly string[] }> } } } | undefined
        if (!encoded || !workspaces?.create) throw new Error('当前 DSH 无法选择默认工作区，请升级客户端后重试')
        // The local projection is normally already current. Refresh only when its
        // asynchronous follow has not delivered the newly created membership.
        if (sessionId) {
          const known = workspaces.list?.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))
          if (known) return known.workspaceId
        }
        const workspace = await workspaces.create({ path: decodeURIComponent(encoded) })
        if (sessionId && (!workspace.sessionIds.includes(sessionId)
          || !workspaces.list?.getSnapshot().items.some(item => item.workspaceId === workspace.workspaceId && item.sessionIds.includes(sessionId)))) {
          throw new Error('DSH 默认工作区尚未同步，请重试')
        }
        return workspace.workspaceId
      })
    ;(window as HarnessDraftWindow)[HARNESS_ATTACHMENT_DRAFT_KEY] = drafts
    frameWindow[HARNESS_SESSION_NAVIGATION_KEY] = navigation
    publishCatalog()
    const disposeNavigation = () => {
      drafts.dispose()
      if ((window as HarnessDraftWindow)[HARNESS_ATTACHMENT_DRAFT_KEY] === drafts) delete (window as HarnessDraftWindow)[HARNESS_ATTACHMENT_DRAFT_KEY]

      requestedSession = null
      stopPersistence()
      stopRequested()
      stopHomeComposer()
      requested.disconnect()
      if (frameWindow[HARNESS_SESSION_NAVIGATION_KEY] === navigation) delete frameWindow[HARNESS_SESSION_NAVIGATION_KEY]
    }
    if (apiPath === undefined || !/^\/[A-Za-z0-9/_-]+$/.test(apiPath)) return disposeNavigation
    const windowRef = crypto.randomUUID()
    let revision = 0
    let stopped = false
    let busy = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let fingerprint = ''
    let renew = false
    let focused = false
    let controller: AbortController | undefined
    const report = async (): Promise<void> => {
      if (stopped) return
      if (busy) { dirty = true; return }
      busy = true
      if (timer !== undefined) clearTimeout(timer)
      do {
        dirty = false
        const accountId = surface.getAttribute('data-arkme-account-id') ?? ''
        const current = sessions.list.getSnapshot().current
        const sessionRef = surface.getAttribute('data-arkme-follow-session') === 'true' && !surface.getAttribute('data-arkme-remote-session')
          ? current && !current.startsWith('arkme:') ? current : null : null
        renew = accountId !== '' && sessionRef !== null
        fingerprint = JSON.stringify([accountId, sessionRef])
        const reportFocus = focused
        focused = false
        if (accountId !== '') {
          controller = new AbortController()
          const deadline = setTimeout(() => { controller?.abort() }, 2_000)
          try {
            await fetch(apiPath, {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ operation: 'remote.reportCurrentSession', params: {
                accountId, windowRef, revision: ++revision, sessionRef, focused: reportFocus,
              } }), signal: controller.signal,
            })
          } catch { /* Selection hints must not affect desktop interaction. */ }
          finally { clearTimeout(deadline) }
        }
      } while (dirty && !stopped)
      busy = false
      if (!stopped && renew) timer = setTimeout(() => { void report() }, REFRESH_MS)
    }
    const changed = () => {
      const accountId = surface.getAttribute('data-arkme-account-id') ?? ''
      const current = surface.getAttribute('data-arkme-follow-session') === 'true' && !surface.getAttribute('data-arkme-remote-session')
        ? sessions.list.getSnapshot().current ?? null : null
      const localCurrent = current?.startsWith('arkme:') ? null : current
      if (JSON.stringify([accountId, localCurrent]) !== fingerprint) void report()
    }
    const onFocus = () => { focused = true; void report() }
    const clearSelection = () => {
      controller?.abort()
      if (timer !== undefined) clearTimeout(timer)
      dirty = false
      renew = false
      const accountId = surface.getAttribute('data-arkme-account-id') ?? ''
      fingerprint = JSON.stringify([accountId, null])
      if (accountId === '') return
      try {
        navigator.sendBeacon(apiPath, new Blob([JSON.stringify({
          operation: 'remote.reportCurrentSession', params: {
            accountId, windowRef, revision: ++revision, sessionRef: null,
          },
        })], { type: 'application/json' }))
      } catch { /* A crash or unavailable beacon is bounded by the Host lease. */ }
    }
    const observer = new MutationObserver(changed)
    observer.observe(surface, { attributes: true, attributeFilter: ['data-arkme-follow-session', 'data-arkme-account-id', 'data-arkme-remote-session'] })
    const unsubscribe = sessions.list.subscribe(changed)
    document.addEventListener('visibilitychange', changed)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pagehide', clearSelection)
    window.addEventListener('pageshow', changed)
    void report()
    return () => {
      disposeNavigation()
      stopped = true
      clearSelection()
      observer.disconnect()
      unsubscribe()
      document.removeEventListener('visibilitychange', changed)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pagehide', clearSelection)
      window.removeEventListener('pageshow', changed)
    }
  }, 'arkme: visible desktop DSH session')
}
