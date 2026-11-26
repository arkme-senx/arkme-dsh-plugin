// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { HARNESS_HOME_SESSION_STARTED } from '../src/harness-embed-contract.js'
import { installHarnessHomeComposer } from '../src/client/harness-home-composer.js'
import type { HarnessSessionList } from '../src/client/harness-session-state.js'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren() })

function fixture(blank: boolean) {
  const surface = document.createElement('section')
  surface.setAttribute('data-arkme-visible', 'true')
  surface.setAttribute('data-arkme-presentation', 'home-composer')
  surface.setAttribute('data-arkme-account-id', '42')
  surface.setAttribute('data-arkme-account-scope', 'prod:42')
  document.body.append(surface)
  let state = { phase: 'ready', current: 'draft', byId: { draft: { id: 'draft', blank } } } as unknown as HarnessSessionList
  const listeners = new Set<() => void>()
  const sessions = {
    open: vi.fn(),
    list: { getSnapshot: () => state, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } } },
  }
  const start = vi.fn()
  const started = vi.fn()
  document.addEventListener(HARNESS_HOME_SESSION_STARTED, started)
  const stop = installHarnessHomeComposer(surface, sessions, start)
  dispose = () => { stop(); document.removeEventListener(HARNESS_HOME_SESSION_STARTED, started) }
  return { surface, start, started, sessions, update(next: HarnessSessionList) { state = next; listeners.forEach(fn => fn()) }, current: () => state }
}

it('retains the native blank across cloud/local toggles and reveals its conversation on submission', async () => {
  const f = fixture(true)
  expect(f.start).not.toHaveBeenCalled()
  f.surface.setAttribute('data-arkme-visible', 'false')
  await Promise.resolve()
  f.surface.setAttribute('data-arkme-visible', 'true')
  await Promise.resolve()
  expect(f.start).not.toHaveBeenCalled()
  expect(f.sessions.open).not.toHaveBeenCalled()
  f.update({ ...f.current(), byId: { ...f.current().byId, draft: { ...f.current().byId.draft!, blank: false } } } as HarnessSessionList)
  expect(f.started).toHaveBeenCalledOnce()
  expect((f.started.mock.calls[0]![0] as CustomEvent).detail).toEqual({ accountId: '42', accountScope: 'prod:42' })
})

it('does not mistake an old conversation for a submission while native blank creation is pending', () => {
  const f = fixture(false)
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.surface.getAttribute('data-arkme-home-ready')).toBe('false')
  f.update({ ...f.current() })
  expect(f.started).not.toHaveBeenCalled()
  f.update({ ...f.current(), current: 'new', byId: { ...f.current().byId, new: { id: 'new', blank: true } } } as unknown as HarnessSessionList)
  expect(f.surface.getAttribute('data-arkme-home-ready')).toBe('true')
  expect(f.started).not.toHaveBeenCalled()
  f.update({ ...f.current(), byId: { ...f.current().byId, new: { ...f.current().byId.new!, blank: false } } } as HarnessSessionList)
  expect(f.started).toHaveBeenCalledOnce()
})

it('ignores hidden native session activity', async () => {
  const f = fixture(true)
  f.surface.setAttribute('data-arkme-visible', 'false')
  await Promise.resolve()
  f.update({ ...f.current(), byId: { draft: { ...f.current().byId.draft!, blank: false } } } as HarnessSessionList)
  expect(f.started).not.toHaveBeenCalled()
})
