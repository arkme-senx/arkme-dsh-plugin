import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { HARNESS_HOME_SESSION_STARTED } from '../harness-embed-contract.js'
import type { HarnessSessions } from './harness-session-state.js'

/** One native main-view owner serves both the home draft and the conversation. */
export function installHarnessHomeComposer(surface: Element, sessions: Pick<HarnessSessions, 'list' | 'open'>, startSession: () => void): () => void {
  let entered = false
  let prepared = false
  let pending = false
  let homeId: SessionId | undefined
  const sync = () => {
    const home = surface.isConnected && surface.getAttribute('data-arkme-presentation') === 'home-composer'
      && surface.getAttribute('data-arkme-visible') === 'true'
    if (!home) { entered = false; prepared = false; pending = false; return }
    const list = sessions.list.getSnapshot()
    if (list.phase !== 'ready') { surface.setAttribute('data-arkme-home-ready', 'false'); return }
    const current = list.current ? list.byId[list.current] : undefined
    if (!entered) {
      entered = true
      // Native blank reuse preserves workspace, preset, text and attachments.
      if (current && !current.blank) {
        pending = true
        surface.setAttribute('data-arkme-home-ready', 'false')
        if (homeId && list.byId[homeId]?.blank) sessions.open(homeId)
        else startSession()
        return
      }
    }
    if (current?.blank) {
      homeId = current.id; prepared = true; pending = false
      surface.setAttribute('data-arkme-home-ready', 'true')
      return
    }
    if (!current) {
      if (!pending) { prepared = true; surface.setAttribute('data-arkme-home-ready', 'true') }
      return
    }
    if (!prepared || pending) return
    const doc = surface.ownerDocument
    doc.dispatchEvent(new doc.defaultView!.CustomEvent(HARNESS_HOME_SESSION_STARTED, { detail: {
      accountId: surface.getAttribute('data-arkme-account-id'),
      accountScope: surface.getAttribute('data-arkme-account-scope'),
    } }))
  }
  const observer = new MutationObserver(sync)
  observer.observe(surface, { attributes: true, attributeFilter: ['data-arkme-presentation', 'data-arkme-visible'] })
  const stop = sessions.list.subscribe(sync)
  sync()
  return () => { observer.disconnect(); stop(); surface.removeAttribute('data-arkme-home-ready') }
}
