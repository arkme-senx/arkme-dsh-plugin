import { HARNESS_MENU_POSITION, harnessMenuLayers } from './harness-session-menu-bridge.js'
import { conversationMenuLayer } from './conversation-menu-layer.js'
import { CONVERSATION_MENU_SURFACE } from './conversation-selector-style.js'
import { watchHarnessDocument } from './harness-document.js'

type PaintRect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

/** Subtract the iframe's painted areas, including overlapping native portals. */
function uncoveredRects(bounds: PaintRect, painted: PaintRect[]): PaintRect[] {
  return painted.reduce<PaintRect[]>((remaining, cover) => remaining.flatMap(area => {
    const left = Math.max(area.left, cover.left), right = Math.min(area.right, cover.right)
    const top = Math.max(area.top, cover.top), bottom = Math.min(area.bottom, cover.bottom)
    if (left >= right || top >= bottom) return [area]
    return [
      { left: area.left, top: area.top, right: area.right, bottom: top },
      { left: area.left, top: bottom, right: area.right, bottom: area.bottom },
      { left: area.left, top, right: left, bottom },
      { left: right, top, right: area.right, bottom },
    ].filter(rect => rect.left < rect.right && rect.top < rect.bottom)
  }), [bounds])
}

/**
 * The one native iframe stays in the page-level layer for its entire lifetime.
 * Only its visible region changes when a menu opens; the conversation seat and
 * the iframe viewport never move or resize in response to hover.
 */
export function watchHarnessSurfaceViewport(surface: HTMLElement, frame: HTMLIFrameElement, seat: HTMLElement): () => void {
  const win = surface.ownerDocument.defaultView!
  let native: Document | undefined
  let nativeObserver: MutationObserver | undefined
  let viewportStyle: HTMLStyleElement | undefined
  let contentFrame: HTMLElement | undefined
  let sessionHeader: HTMLElement | undefined
  let sidebarToggle: HTMLElement | undefined
  let nativeUtilities: HTMLElement | undefined
  let utilitiesSeat: HTMLElement | undefined
  let homeSeat: HTMLElement | undefined
  let composerStack: HTMLElement | undefined
  let scheduled = 0
  let disposed = false
  const shadow = surface.ownerDocument.createElement('div')
  shadow.setAttribute('data-arkme-harness-menu-shadow', '')
  shadow.setAttribute('aria-hidden', 'true')
  Object.assign(shadow.style, { position: 'fixed', pointerEvents: 'none', zIndex: '10019',
    borderRadius: `${CONVERSATION_MENU_SURFACE.borderRadius}px`, boxShadow: CONVERSATION_MENU_SURFACE.boxShadow })
  const set = (node: HTMLElement, key: string, value: string) => {
    if (node.style.getPropertyValue(key) !== value) node.style.setProperty(key, value)
  }
  const rectPath = (left: number, top: number, right: number, bottom: number) =>
    `M ${left} ${top} H ${right} V ${bottom} H ${left} Z`
  function sync() {
    scheduled = 0
    if (disposed) return
    const home = surface.getAttribute('data-arkme-presentation') === 'home-composer'
    const nextHomeSeat = home ? surface.ownerDocument.querySelector<HTMLElement>('[data-arkme-native-home-composer]') ?? undefined : undefined
    if (nextHomeSeat !== homeSeat) {
      if (homeSeat) resize?.unobserve(homeSeat)
      homeSeat = nextHomeSeat
      if (homeSeat) resize?.observe(homeSeat)
    }
    const rect = (homeSeat ?? seat).getBoundingClientRect()
    for (const [key, value] of Object.entries({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })) {
      set(surface, `--arkme-harness-content-${key}`, `${value}px`)
    }
    const visible = surface.getAttribute('data-arkme-visible') === 'true'
    if (!native) {
      const feedback = visible && surface.hasAttribute('data-arkme-boot-feedback')
      set(surface, 'clip-path', feedback ? `path("${rectPath(rect.left, rect.top, rect.right, rect.bottom)}")` : 'inset(100%)')
      set(surface, 'visibility', feedback ? 'visible' : 'hidden')
      set(surface, 'pointer-events', feedback ? 'auto' : 'none')
      return
    }
    const viewport = native.documentElement
    if (home) viewport.setAttribute('data-arkme-home-composer', '')
    else viewport.removeAttribute('data-arkme-home-composer')
    viewport.setAttribute('data-arkme-home-ready', surface.getAttribute('data-arkme-home-ready') ?? 'true')
    // The parent owns identity and the centered session trigger in embedded mode.
    // Hide only our native presentation copies, preserving all native menu owners.
    if (visible && (home || surface.ownerDocument.querySelector('[data-arkme-owned="arko-harness-header"]'))) viewport.setAttribute('data-arkme-host-header', '')
    else viewport.removeAttribute('data-arkme-host-header')
    for (const [key, value] of Object.entries({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })) {
      set(viewport, `--arkme-harness-content-${key}`, `${value}px`)
    }
    if (visible) viewport.removeAttribute('data-arkme-session-preview')
    else if (!viewport.hasAttribute('data-arkme-session-preview')) viewport.setAttribute('data-arkme-session-preview', '')
    const nextContent = native.querySelector<HTMLElement>('[data-arkme-session-frame]')
      ?? native.querySelector<HTMLElement>('[data-rightbar-col]')?.parentElement ?? native.body ?? undefined
    if (nextContent !== contentFrame) {
      contentFrame?.removeAttribute('data-arkme-harness-content-frame')
      contentFrame = nextContent
      contentFrame?.setAttribute('data-arkme-harness-content-frame', '')
    }
    // Keep the native React owners and their event handlers. Only position their
    // blank-session composer and sidebar control in the host's reserved seats.
    const stack = native.querySelector('[data-slot="conversation.composer.bar"]')?.parentElement ?? undefined
    if (stack !== composerStack) {
      if (composerStack) resize?.unobserve(composerStack)
      composerStack = stack
      if (composerStack) resize?.observe(composerStack)
    }
    if (visible && home && homeSeat?.parentElement && stack) {
      const height = Math.max(194, Math.ceil(stack.getBoundingClientRect().height + 8))
      set(homeSeat.parentElement, '--arkme-native-home-height', `${height}px`)
    }
    const brand = stack && [...stack.children].find(child => child.querySelector('[data-slot="conversation.hero.brand.mark"]'))
    brand?.setAttribute('data-arkme-native-home-brand', '')
    native.querySelector('[data-slot="conversation.composer"]')?.parentElement?.setAttribute('data-arkme-native-home-input', '')
    const toggleSeat = visible && !home ? surface.ownerDocument.querySelector<HTMLElement>('[data-arkme-native-sidebar-toggle-seat]') : null
    const nextToggle = toggleSeat ? [...native.querySelectorAll<HTMLElement>('button[aria-label]')].find(button =>
      ['打开右侧边栏', '收起右侧边栏', 'Open right sidebar', 'Collapse right sidebar'].includes(button.getAttribute('aria-label') ?? '')) : undefined
    if (sidebarToggle !== nextToggle) {
      sidebarToggle?.removeAttribute('data-arkme-host-sidebar-toggle')
      sidebarToggle = nextToggle
      sidebarToggle?.setAttribute('data-arkme-host-sidebar-toggle', '')
    }
    const toggleRect = toggleSeat && sidebarToggle ? toggleSeat.getBoundingClientRect() : undefined
    if (toggleRect) {
      set(viewport, '--arkme-harness-toggle-left', `${toggleRect.left}px`)
      set(viewport, '--arkme-harness-toggle-top', `${toggleRect.top}px`)
    }
    const nextUtilitiesSeat = visible && !home
      ? surface.ownerDocument.querySelector<HTMLElement>('[data-arkme-native-utilities-seat]') ?? undefined : undefined
    if (utilitiesSeat !== nextUtilitiesSeat) {
      utilitiesSeat?.style.removeProperty('--arkme-native-utilities-width')
      utilitiesSeat = nextUtilitiesSeat
    }
    const utilitiesCandidate = utilitiesSeat
      ? contentFrame?.querySelector<HTMLElement>('[data-slot="conversation.session.header.utilities"]')?.parentElement : undefined
    const nextUtilities = utilitiesCandidate?.closest('header') && utilitiesCandidate.tagName !== 'HEADER'
      ? utilitiesCandidate : undefined
    if (nativeUtilities !== nextUtilities) {
      nativeUtilities?.removeAttribute('data-arkme-host-header-utilities')
      if (nativeUtilities) resize?.unobserve(nativeUtilities)
      nativeUtilities = nextUtilities
      nativeUtilities?.setAttribute('data-arkme-host-header-utilities', '')
      if (nativeUtilities) resize?.observe(nativeUtilities)
    }
    if (utilitiesSeat && !nativeUtilities) set(utilitiesSeat, '--arkme-native-utilities-width', '0px')
    let utilitiesRect: DOMRect | undefined
    if (nativeUtilities && utilitiesSeat) {
      // The native slot owns both its width and its buttons. Reserve that width
      // in the shared header; no copied controls or React node reparenting.
      set(utilitiesSeat, '--arkme-native-utilities-width', `${Math.ceil(nativeUtilities.getBoundingClientRect().width)}px`)
      utilitiesRect = utilitiesSeat.getBoundingClientRect()
      set(viewport, '--arkme-harness-utilities-left', `${utilitiesRect.left}px`)
      set(viewport, '--arkme-harness-utilities-top', `${utilitiesRect.top}px`)
    }
    const nextHeader = contentFrame?.querySelector<HTMLElement>('[data-slot="conversation.session.header"] > header, header:has([data-conversation-header-leading])') ?? undefined
    if (nextHeader !== sessionHeader) {
      if (sessionHeader) resize?.unobserve(sessionHeader)
      sessionHeader = nextHeader
      if (sessionHeader) resize?.observe(sessionHeader)
    }
    // Native fullscreen panels are fixed to the iframe viewport, which is
    // intentionally wider than the visible conversation seat (for menus).
    // Keep their entire contents inside that seat, below the live task header.
    const headerBottom = sessionHeader?.getAttribute('aria-hidden') !== 'true'
      ? sessionHeader?.getBoundingClientRect().bottom ?? rect.top : rect.top
    const panelTop = Math.min(rect.bottom, Math.max(rect.top, headerBottom))
    set(viewport, '--arkme-harness-panel-top', `${panelTop}px`)
    set(viewport, '--arkme-harness-panel-height', `${Math.max(0, rect.bottom - panelTop)}px`)
    // about:blank and an empty mount are not a painted native client. Keep the
    // host's theme visible; still expose native loading/error content promptly.
    const ready = contentFrame !== undefined && (contentFrame !== native.body || [...native.body.childNodes].some(node =>
      node.nodeType === 3 ? Boolean(node.textContent?.trim())
        : node.nodeType === 1 && !['SCRIPT', 'STYLE', 'LINK', 'META'].includes((node as Element).tagName)
          && (Boolean(node.textContent?.trim()) || (node as Element).children.length > 0)))
    const layers = ready ? harnessMenuLayers(native) : []
    // A native modal owns its full-window mask and outside-click handling.
    // Cropping it to the conversation and card bounds cuts that mask into blocks.
    // Non-modal session selectors also use role=dialog, so check aria-modal.
    const modalOpen = layers.some(layer => layer.getAttribute('aria-modal') === 'true')
    let menuRect: PaintRect | undefined
    const painted: PaintRect[] = modalOpen ? [{ left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }]
      : visible && (ready || surface.hasAttribute('data-arkme-boot-feedback')) ? [rect] : []
    if (toggleRect) painted.push(toggleRect)
    if (utilitiesRect) painted.push(utilitiesRect)
    for (const layer of layers) {
      const r = layer.getBoundingClientRect()
      const isMenu = layer.hasAttribute('data-arkme-session-column')
      if (isMenu) {
        menuRect = r
        for (const [key, value] of Object.entries({ left: r.left, top: r.top, width: r.width, height: r.height })) set(shadow, key, `${value}px`)
        if (!shadow.isConnected) conversationMenuLayer(surface.ownerDocument).append(shadow)
      }
      // Native menus and their shadows stay inside the iframe. Only the list's
      // clipped-off shadow is painted outside, without intercepting clicks.
      const inset = isMenu ? 0 : 40
      painted.push({ left: Math.max(0, r.left - inset), top: Math.max(0, r.top - inset),
        right: Math.min(win.innerWidth, r.right + inset), bottom: Math.min(win.innerHeight, r.bottom + inset) })
    }
    if (!menuRect) shadow.remove()
    else {
      // Never put the list shadow over a native action menu. The native column
      // paints it inside the iframe; this underlay fills only the exposed gaps,
      // so translucent areas do not receive a second, darker copy of it.
      const origin = menuRect
      const outside = uncoveredRects({ left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }, painted)
      set(shadow, 'clip-path', outside.length ? `path("${outside.map(r => rectPath(r.left - origin.left, r.top - origin.top, r.right - origin.left, r.bottom - origin.top)).join(' ')}")` : 'inset(100%)')
    }
    const paths = painted.map(r => rectPath(r.left, r.top, r.right, r.bottom))
    set(surface, 'clip-path', paths.length ? `path("${paths.join(' ')}")` : 'inset(100%)')
    set(surface, 'visibility', paths.length ? 'visible' : 'hidden')
    set(surface, 'pointer-events', paths.length ? 'auto' : 'none')
    set(surface, 'z-index', layers.length ? '10020' : '5')
    if (paths.length) surface.removeAttribute('aria-hidden')
    else surface.setAttribute('aria-hidden', 'true')
  }
  function schedule() { if (!disposed && !scheduled) scheduled = win.requestAnimationFrame(sync) }
  function attach() {
    nativeObserver?.disconnect()
    viewportStyle?.remove()
    contentFrame?.removeAttribute('data-arkme-harness-content-frame')
    contentFrame = undefined
    if (sessionHeader) resize?.unobserve(sessionHeader)
    sessionHeader = undefined
    native?.documentElement.removeAttribute('data-arkme-harness-viewport')
    try { native = frame.contentDocument ?? undefined } catch { native = undefined }
    if (!native) return
    native.documentElement.setAttribute('data-arkme-harness-viewport', '')
    viewportStyle = native.createElement('style')
    viewportStyle.textContent = `
      html[data-arkme-harness-viewport], html[data-arkme-harness-viewport] body {
        background: transparent !important; width: 100%; height: 100%; margin: 0;
        overflow: hidden !important; overscroll-behavior: none;
      }
      html[data-arkme-host-header] [data-arkme-session-identity],
      html[data-arkme-host-header] [data-arkme-session-anchor] { display: none !important; }
      [data-arkme-host-sidebar-toggle] {
        position: fixed !important; left: var(--arkme-harness-toggle-left) !important; top: var(--arkme-harness-toggle-top) !important;
        width: 28px !important; height: 28px !important; margin: 0 !important; z-index: 100;
      }
      [data-arkme-host-header-utilities] {
        position: fixed !important; left: var(--arkme-harness-utilities-left) !important; top: var(--arkme-harness-utilities-top) !important;
        width: max-content !important; max-width: none !important; height: 28px !important;
        margin: 0 !important; display: flex !important; align-items: center; flex-wrap: nowrap !important; z-index: 100;
      }
      html[data-arkme-host-header] header:has([data-conversation-header-leading]):not(:has([data-slot="conversation.session.header.actions"])) {
        height: 0 !important; min-height: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important;
      }
      html[data-arkme-home-composer] [data-slot="conversation.header"],
      html[data-arkme-home-composer] [data-rightbar-col],
      html[data-arkme-home-composer] [data-arkme-native-home-brand] { display: none !important; }
      html[data-arkme-home-composer] [data-arkme-session-frame] { grid-template-columns: 0px minmax(0, 1fr) 0px !important; }
      html[data-arkme-home-composer] [data-arkme-native-home-input] {
        position: absolute !important; inset: 0 !important; width: 100% !important; max-width: none !important; margin: 0 !important; padding: 0 !important;
      }
      html[data-arkme-home-composer] [data-slot="conversation.composer.bar"] { width: 100%; }
      html[data-arkme-home-composer][data-arkme-home-ready="false"] [data-arkme-native-home-input] { visibility: hidden !important; }
      html[data-arkme-home-composer][data-arkme-home-ready="false"] [data-arkme-harness-content-frame]::after {
        content: '正在准备本机会话…'; position: absolute; inset: 0; display: grid; place-items: center; font-size: 13px;
      }
      [data-arkme-harness-content-frame] {
        position: absolute !important; left: var(--arkme-harness-content-left) !important; top: var(--arkme-harness-content-top) !important;
        width: var(--arkme-harness-content-width) !important; height: var(--arkme-harness-content-height) !important;
        box-sizing: border-box;
      }
      [data-arkme-harness-content-frame] [data-sidebar-right-panel="fullscreen"] {
        left: var(--arkme-harness-content-left) !important; right: auto !important;
        top: var(--arkme-harness-panel-top) !important; bottom: auto !important;
        width: var(--arkme-harness-content-width) !important;
        height: var(--arkme-harness-panel-height) !important;
      }
    `
    native.head.append(viewportStyle)
    nativeObserver = new win.MutationObserver(schedule)
    nativeObserver.observe(native.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'aria-modal', 'role', 'data-arkme-session-open', 'data-arkme-session-frame'] })
    sync()
  }
  const position = () => {
    // A queued resize can outlive the iframe document or this observer.
    if (disposed) return
    if (!native) { sync(); return }
    const nativeWindow = native?.defaultView
    if (!nativeWindow) return
    sync()
    native?.dispatchEvent(new nativeWindow.Event(HARNESS_MENU_POSITION))
  }
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(position) : undefined
  resize?.observe(seat)
  const visibility = new win.MutationObserver(sync)
  visibility.observe(surface, { attributes: true, attributeFilter: ['data-arkme-visible', 'data-arkme-boot-feedback', 'data-arkme-presentation', 'data-arkme-home-ready'] })
  const stopDocument = watchHarnessDocument(frame, attach)
  win.addEventListener('resize', position)
  win.addEventListener('scroll', position, true)
  sync()
  return () => {
    disposed = true
    win.cancelAnimationFrame(scheduled)
    nativeObserver?.disconnect(); visibility.disconnect(); resize?.disconnect()
    viewportStyle?.remove()
    contentFrame?.removeAttribute('data-arkme-harness-content-frame')
    shadow.remove()
    stopDocument()
    win.removeEventListener('resize', position)
    win.removeEventListener('scroll', position, true)
    native?.documentElement.removeAttribute('data-arkme-harness-viewport')
    native?.documentElement.removeAttribute('data-arkme-host-header')
    native?.documentElement.removeAttribute('data-arkme-home-composer')
    native?.documentElement.removeAttribute('data-arkme-home-ready')
    native?.querySelectorAll('[data-arkme-native-home-brand], [data-arkme-native-home-input], [data-arkme-host-sidebar-toggle]').forEach(node => {
      node.removeAttribute('data-arkme-native-home-brand'); node.removeAttribute('data-arkme-native-home-input'); node.removeAttribute('data-arkme-host-sidebar-toggle')
    })
    nativeUtilities?.removeAttribute('data-arkme-host-header-utilities')
    utilitiesSeat?.style.removeProperty('--arkme-native-utilities-width')
    native?.documentElement.removeAttribute('data-arkme-session-preview')
    for (const key of ['left', 'top', 'width', 'height']) native?.documentElement.style.removeProperty(`--arkme-harness-content-${key}`)
    for (const key of ['left', 'top', 'width', 'height']) surface.style.removeProperty(`--arkme-harness-content-${key}`)
    for (const key of ['top', 'height']) native?.documentElement.style.removeProperty(`--arkme-harness-panel-${key}`)
    for (const group of ['toggle', 'utilities']) for (const key of ['left', 'top']) native?.documentElement.style.removeProperty(`--arkme-harness-${group}-${key}`)
  }
}
