// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { watchHarnessSurfaceViewport } from '../src/client/harness-surface-viewport.js'
import { conversationMenuLayer, conversationMenuPosition } from '../src/client/conversation-menu-layer.js'
import { HARNESS_MENU_POSITION } from '../src/client/harness-session-menu-bridge.js'
import { HARNESS_DOCUMENT_STARTED } from '../src/harness-embed-contract.js'
import { JSDOM } from 'jsdom'

let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined; document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const flush = async () => { await Promise.resolve(); vi.advanceTimersByTime(32); await Promise.resolve() }
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} })

function fixture(visible = true) {
  vi.useFakeTimers()
  vi.stubGlobal('innerWidth', 1400)
  let resize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {} unobserve() {} disconnect() {}
  })
  document.body.innerHTML = '<main style="overflow:hidden"><span id="seat"></span></main>'
  const seat = document.querySelector<HTMLElement>('#seat')!
  vi.spyOn(seat, 'getBoundingClientRect').mockReturnValue(rect(356, 0, 1044, 1000))
  const surface = document.createElement('section')
  surface.setAttribute('data-arkme-visible', String(visible))
  surface.style.cssText = 'position:fixed;inset:0;width:100%;height:100%'
  const frame = document.createElement('iframe')
  frame.style.cssText = 'width:100%;height:100%'
  surface.append(frame)
  conversationMenuLayer(document).append(surface)
  const native = frame.contentDocument!
  native.body.innerHTML = '<main data-arkme-session-frame><div data-arkme-session-column></div><textarea>草稿</textarea><div data-rightbar-col></div></main>'
  const column = native.querySelector<HTMLElement>('[data-arkme-session-column]')!
  vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(rect(346, 120, 320, 560))
  vi.spyOn(column, 'getClientRects').mockReturnValue([rect(346, 120, 320, 560)] as unknown as DOMRectList)
  stop = watchHarnessSurfaceViewport(surface, frame, seat)
  return { seat, surface, frame, native, column, resize }
}

it('suppresses duplicate native identity only while the parent owns the conversation header', async () => {
  const { native, surface, resize } = fixture()
  const header = document.createElement('header')
  header.setAttribute('data-arkme-owned', 'arko-harness-header')
  document.body.append(header)
  const identity = native.createElement('span')
  identity.setAttribute('data-arkme-session-identity', '')
  identity.textContent = 'Arko · 本机'
  native.body.append(identity)
  resize()
  expect(native.documentElement.hasAttribute('data-arkme-host-header')).toBe(true)
  expect(native.defaultView!.getComputedStyle(identity).display).toBe('none')
  header.remove()
  surface.setAttribute('data-arkme-visible', 'false')
  await flush()
  expect(native.documentElement.hasAttribute('data-arkme-host-header')).toBe(false)
  expect(native.defaultView!.getComputedStyle(identity).display).not.toBe('none')
  expect(identity.isConnected).toBe(true)
})

it('uses the home input seat while preserving native editor ancestry and allowing native popups outside it', async () => {
  const { surface, native, column } = fixture()
  const homeSeat = document.createElement('div')
  homeSeat.setAttribute('data-arkme-native-home-composer', '')
  vi.spyOn(homeSeat, 'getBoundingClientRect').mockReturnValue(rect(500, 450, 740, 180))
  document.querySelector('main')!.append(homeSeat)
  const editor = native.querySelector('textarea')!
  const parent = editor.parentElement
  surface.setAttribute('data-arkme-presentation', 'home-composer')
  await flush()
  expect(native.documentElement.hasAttribute('data-arkme-home-composer')).toBe(true)
  expect(surface.style.clipPath).toContain('M 500 450 H 1240 V 630')
  expect(editor.parentElement).toBe(parent)
  expect(editor.value).toBe('草稿')
  column.setAttribute('data-arkme-session-open', '')
  await flush()
  expect(surface.style.clipPath).toContain('M 346 120 H 666 V 680')
})

it('paints the original native sidebar toggle in the shared top header without moving its owner', async () => {
  const { surface, native, resize } = fixture()
  const toggleSeat = document.createElement('span')
  toggleSeat.setAttribute('data-arkme-native-sidebar-toggle-seat', '')
  vi.spyOn(toggleSeat, 'getBoundingClientRect').mockReturnValue(rect(1300, 18, 28, 28))
  document.body.append(toggleSeat)
  const toggle = native.createElement('button')
  toggle.setAttribute('aria-label', '打开右侧边栏')
  native.querySelector('main')!.append(toggle)
  const parent = toggle.parentElement
  resize()
  await flush()
  expect(toggle.hasAttribute('data-arkme-host-sidebar-toggle')).toBe(true)
  expect(toggle.parentElement).toBe(parent)
  expect(surface.style.clipPath).toContain('M 1300 18 H 1328 V 46')
  expect(native.documentElement.style.getPropertyValue('--arkme-harness-toggle-top')).toBe('18px')
})

it('exposes original native utilities at the top and releases their seat when unavailable', async () => {
  const { surface, native, resize } = fixture()
  const utilitiesSeat = document.createElement('span')
  utilitiesSeat.setAttribute('data-arkme-native-utilities-seat', '')
  vi.spyOn(utilitiesSeat, 'getBoundingClientRect').mockReturnValue(rect(1200, 18, 78, 28))
  document.body.append(utilitiesSeat)
  const header = native.createElement('header')
  header.innerHTML = '<div><div data-slot="conversation.session.header.utilities"><button aria-label="更多操作">…</button></div></div>'
  native.querySelector('main')!.append(header)
  const utilities = header.firstElementChild as HTMLElement
  const button = utilities.querySelector('button')!
  const openMenu = vi.fn()
  button.addEventListener('click', openMenu)
  vi.spyOn(utilities, 'getBoundingClientRect').mockReturnValue(rect(1000, 80, 77.5, 28))
  resize()
  await flush()
  expect(utilities.hasAttribute('data-arkme-host-header-utilities')).toBe(true)
  expect(utilitiesSeat.style.getPropertyValue('--arkme-native-utilities-width')).toBe('78px')
  expect(surface.style.clipPath).toContain('M 1200 18 H 1278 V 46')
  expect(button.closest('header')).toBe(header)
  button.click()
  expect(openMenu).toHaveBeenCalledOnce()
  header.remove()
  resize()
  expect(utilities.hasAttribute('data-arkme-host-header-utilities')).toBe(false)
  expect(utilitiesSeat.style.getPropertyValue('--arkme-native-utilities-width')).toBe('0px')
})

it('skips stale resize callbacks during iframe navigation and resumes after load', () => {
  const { frame, native, resize } = fixture()
  const positioned = vi.fn()
  native.addEventListener(HARNESS_MENU_POSITION, positioned)
  resize()
  expect(positioned).toHaveBeenCalledTimes(1)
  const detached = vi.spyOn(native, 'defaultView', 'get').mockReturnValue(null)
  expect(() => resize()).not.toThrow()
  expect(positioned).toHaveBeenCalledTimes(1)
  detached.mockRestore()
  frame.dispatchEvent(new Event('load'))
  resize()
  expect(positioned).toHaveBeenCalledTimes(2)
})

it('ignores a resize callback already queued when the observer was disposed', () => {
  const { native, resize } = fixture()
  const positioned = vi.fn()
  native.addEventListener(HARNESS_MENU_POSITION, positioned)
  stop?.(); stop = undefined
  expect(() => resize()).not.toThrow()
  expect(positioned).not.toHaveBeenCalled()
})

it('uses the same top-level host and leaves the clipped workspace without moving native nodes', async () => {
  const { surface, frame, native, column } = fixture()
  const draft = native.querySelector('textarea')
  expect(surface.closest('main')).toBeNull()
  expect(conversationMenuLayer(document)).toBe(surface.parentElement)
  const frameStyle = frame.style.cssText
  const bounds = native.documentElement.style.cssText
  column.setAttribute('data-arkme-session-open', '')
  await flush()
  expect(surface.style.clipPath).toContain('M 346 120 H 666 V 680')
  const shadow = document.querySelector<HTMLElement>('[data-arkme-harness-menu-shadow]')!
  expect(shadow.style.left).toBe('346px')
  expect(shadow.style.pointerEvents).toBe('none') // Shadow never blocks the underlying card.
  expect(shadow.style.boxShadow).not.toBe('none')
  expect(surface.style.clipPath).toContain('M 356 0 H 1400 V 1000')
  expect(frame.style.cssText).toBe(frameStyle)
  expect(native.documentElement.style.cssText).toBe(bounds)
  column.removeAttribute('data-arkme-session-open')
  await flush()
  expect(surface.style.clipPath).not.toContain('M 346 120')
  expect(shadow.isConnected).toBe(false)
  expect(native.querySelector('textarea')).toBe(draft)
  expect(native.documentElement.style.cssText).toBe(bounds)
})

it('exposes only the menu while DSH is inactive, without activating or reloading its conversation', async () => {
  const { surface, frame, native, column } = fixture(false)
  expect(surface.style.visibility).toBe('hidden')
  column.setAttribute('data-arkme-session-open', '')
  await flush()
  expect(surface.style.visibility).toBe('visible')
  expect(surface.style.clipPath).not.toContain('M 356 0 H 1400')
  expect(native.documentElement.hasAttribute('data-arkme-session-preview')).toBe(true)
  expect(surface.getAttribute('data-arkme-visible')).toBe('false')
  column.removeAttribute('data-arkme-session-open')
  await flush()
  expect(surface.style.visibility).toBe('hidden')
  expect(frame.contentDocument).toBe(native)
})

it.each([true, false])('exposes the complete native modal mask and restores clipping when it closes (active: %s)', async visible => {
  const { native, surface, frame } = fixture(visible)
  const draft = native.querySelector('textarea'), frameStyle = frame.style.cssText
  const dialog = native.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(rect(280, 100, 800, 600))
  vi.spyOn(dialog, 'getClientRects').mockReturnValue([rect(280, 100, 800, 600)] as unknown as DOMRectList)
  native.body.append(dialog)
  await flush()
  const wholeWindow = `M 0 0 H ${window.innerWidth} V ${window.innerHeight} H 0 Z`
  expect(surface.style.clipPath).toContain(wholeWindow)
  expect(surface.style.pointerEvents).toBe('auto')
  expect(frame.style.cssText).toBe(frameStyle)
  expect(native.querySelector('textarea')).toBe(draft)
  // A non-modal dialog (such as the session chooser) must remain a local layer.
  dialog.setAttribute('aria-modal', 'false')
  await flush()
  expect(surface.style.clipPath).not.toContain(wholeWindow)
  dialog.setAttribute('aria-modal', 'true')
  await flush()
  expect(surface.style.clipPath).toContain(wholeWindow)
  dialog.remove()
  await flush()
  expect(surface.style.clipPath).not.toContain(wholeWindow)
  expect(surface.style.visibility).toBe(visible ? 'visible' : 'hidden')
  expect(frame.style.cssText).toBe(frameStyle)
  expect(native.querySelector('textarea')).toBe(draft)
})

it.each([true, false])('keeps list shadow below overlapping native menus without double painting (DSH visible: %s)', async visible => {
  const { surface, frame, native, column } = fixture(visible)
  column.setAttribute('data-arkme-session-open', '')
  await flush()
  const shadow = document.querySelector<HTMLElement>('[data-arkme-harness-menu-shadow]')!
  const before = shadow.style.clipPath
  const frameStyle = frame.style.cssText
  const menus = [rect(640, 180, 218, 128), rect(800, 210, 218, 128)].map(bounds => {
    const menu = native.createElement('div')
    menu.setAttribute('role', 'menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(bounds)
    vi.spyOn(menu, 'getClientRects').mockReturnValue([bounds] as unknown as DOMRectList)
    native.body.append(menu)
    return menu
  })
  await flush()
  expect(Number(shadow.style.zIndex)).toBeLessThan(Number(surface.style.zIndex))
  expect(shadow.style.pointerEvents).toBe('none')
  // The external shadow fills only the iframe's unpainted regions. Overlapping
  // action menus must not create holes that re-enable the shadow over them.
  const paths = [...shadow.style.clipPath.matchAll(/M (-?[\d.]+) (-?[\d.]+) H (-?[\d.]+) V (-?[\d.]+) H -?[\d.]+ Z/g)]
  const paints = (x: number, y: number) => paths.some(match => {
    const [left, top, right, bottom] = match.slice(1).map(Number)
    return x - 346 > left! && x - 346 < right! && y - 120 > top! && y - 120 < bottom!
  })
  expect(paints(680, 200)).toBe(false)
  expect(paints(820, 250)).toBe(false)
  expect(paints(690, 600)).toBe(!visible)
  expect(frame.style.cssText).toBe(frameStyle)
  expect(surface.getAttribute('data-arkme-visible')).toBe(String(visible))
  menus.forEach(menu => menu.remove())
  await flush()
  expect(shadow.style.clipPath).toBe(before)
})

it('shares right-side placement, left-side fallback and viewport clamping for both menus', () => {
  expect(conversationMenuPosition(rect(58, 120, 280, 52), 320, 560, { width: 1400, height: 1000 })).toEqual({ left: 346, top: 120 })
  expect(conversationMenuPosition(rect(500, 700, 280, 52), 320, 560, { width: 900, height: 800 })).toEqual({ left: 172, top: 228 })
  expect(conversationMenuPosition(rect(10, 0, 200, 52), 280, 400, { width: 304, height: 424 })).toEqual({ left: 12, top: 12 })
})

it('keeps the native shell visible if the optional dropdown adapter stops recognizing its layout', async () => {
  const { native, surface } = fixture()
  const content = native.querySelector<HTMLElement>('[data-arkme-session-frame]')!
  content.removeAttribute('data-arkme-session-frame')
  await flush()
  expect(surface.style.visibility).toBe('visible')
  expect(content.hasAttribute('data-arkme-harness-content-frame')).toBe(true)
  expect(surface.style.clipPath).toContain('M 356 0 H 1400 V 1000')
  stop?.(); stop = undefined
  expect(content.hasAttribute('data-arkme-harness-content-frame')).toBe(false)
})

it('bounds native fullscreen sidebars below the task header without moving the iframe or native content', async () => {
  const { native, frame, seat, resize } = fixture()
  const shell = native.querySelector('[data-arkme-session-frame]')!
  const draft = native.querySelector('textarea')!
  const headerSlot = native.createElement('div')
  headerSlot.setAttribute('data-slot', 'conversation.session.header')
  const header = native.createElement('header')
  headerSlot.append(header); shell.prepend(headerSlot)
  vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(rect(356, 0, 1044, 73))
  const panel = native.createElement('div')
  panel.setAttribute('data-sidebar-right-panel', 'fullscreen')
  panel.style.width = '100%'
  panel.textContent = 'Files'
  shell.querySelector('[data-rightbar-col]')!.append(panel)
  const frameStyle = frame.style.cssText
  await flush()
  const value = (key: string) => native.documentElement.style.getPropertyValue(`--arkme-harness-${key}`)
  expect(value('panel-top')).toBe('73px')
  expect(value('panel-height')).toBe('927px')
  // Resize and reposition the embedding seat, not the iframe viewport.
  vi.mocked(seat.getBoundingClientRect).mockReturnValue(rect(184, 20, 536, 800))
  vi.mocked(header.getBoundingClientRect).mockReturnValue(rect(184, 20, 536, 96))
  resize()
  expect(value('content-left')).toBe('184px')
  expect(value('content-width')).toBe('536px')
  expect(value('panel-top')).toBe('116px')
  expect(value('panel-height')).toBe('704px')
  const css = [...native.querySelectorAll('style')].map(style => style.textContent).join('')
  expect(css).toContain('[data-arkme-harness-content-frame] [data-sidebar-right-panel="fullscreen"]')
  expect(css).toContain('width: var(--arkme-harness-content-width) !important')
  expect(css).not.toContain('[data-sidebar-right-panel="push"]')
  expect(frame.style.cssText).toBe(frameStyle)
  expect(native.querySelector('textarea')).toBe(draft)
  expect(panel.textContent).toBe('Files')
  header.setAttribute('aria-hidden', 'true')
  await flush()
  expect(value('panel-top')).toBe('20px')
  expect(value('panel-height')).toBe('800px')
  headerSlot.remove(); await flush()
  expect(value('panel-top')).toBe('20px')
  stop?.(); stop = undefined
  expect(value('panel-top')).toBe('')
  expect(value('panel-height')).toBe('')
  expect(native.querySelector('style')).toBeNull()
  expect(native.querySelector('textarea')).toBe(draft)
})

it('keeps native boot and error content visible before the session layout exists', async () => {
  const { native, surface } = fixture()
  native.body.innerHTML = '<main>Native loading or connection error</main>'
  await flush()
  expect(surface.style.visibility).toBe('visible')
  expect(surface.style.clipPath).toContain('M 356 0 H 1400 V 1000')
  expect(native.body.hasAttribute('data-arkme-harness-content-frame')).toBe(true)
  native.body.innerHTML = '<main><div data-rightbar-col></div></main>'
  await flush()
  expect(native.body.hasAttribute('data-arkme-harness-content-frame')).toBe(false)
  expect(native.querySelector('main')?.hasAttribute('data-arkme-harness-content-frame')).toBe(true)
})

it('keeps an empty document or root clipped until native loading or error UI has painted', async () => {
  const { native, surface } = fixture()
  native.body.innerHTML = '<script>boot()</script><div id="root"></div>'
  await flush()
  expect(surface.style.visibility).toBe('hidden')
  expect(surface.style.clipPath).toBe('inset(100%)')
  native.querySelector('#root')!.innerHTML = '<main data-dsh-boot>Loading plugins…</main>'
  await flush()
  expect(surface.style.visibility).toBe('visible')
  native.querySelector('#root')!.innerHTML = '<p role="alert">Connection failed</p>'
  await flush()
  expect(surface.style.visibility).toBe('visible')
})

it('keeps host feedback visible while the native document is empty, then positions early content before load', async () => {
  const { frame, surface, native } = fixture()
  surface.setAttribute('data-arkme-boot-feedback', 'loading')
  native.body.replaceChildren()
  await flush()
  expect(surface.style.visibility).toBe('visible')
  expect(surface.style.getPropertyValue('--arkme-harness-content-left')).toBe('356px')
  const next = new JSDOM('<main data-arkme-session-frame><textarea>draft</textarea></main>', { url: `${location.origin}/arkme-self/harness-frame` })
  vi.spyOn(frame, 'contentDocument', 'get').mockReturnValue(next.window.document)
  window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: location.origin, data: { type: HARNESS_DOCUMENT_STARTED } }))
  expect(next.window.document.documentElement.style.getPropertyValue('--arkme-harness-content-width')).toBe('1044px')
  expect(next.window.document.querySelector('main')?.hasAttribute('data-arkme-harness-content-frame')).toBe(true)
  stop?.(); stop = undefined
  next.window.close()
})

it('positions visible feedback even before the iframe has a document', () => {
  const { frame, surface, seat } = fixture()
  stop?.()
  surface.setAttribute('data-arkme-boot-feedback', 'loading')
  surface.style.clipPath = 'inset(100%)'
  vi.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null)
  stop = watchHarnessSurfaceViewport(surface, frame, seat)
  expect(surface.style.visibility).toBe('visible')
  expect(surface.style.clipPath).toContain('M 356 0 H 1400 V 1000')
  expect(surface.style.getPropertyValue('--arkme-harness-content-left')).toBe('356px')
  surface.setAttribute('data-arkme-visible', 'false')
  window.dispatchEvent(new Event('resize'))
  expect(surface.style.visibility).toBe('hidden')
})
