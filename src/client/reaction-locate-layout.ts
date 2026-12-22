// PARITY_SPEC: docs/feature-parity/reaction-notice-ux-and-fast-jump.md (跨端对齐必读：表态点击展开、就地分批已读、跳转非阻塞与自适应轮询)
/** Wait only for this message's first reaction result; never move the viewport after cancellation. */
export function afterReactionLayout(row: HTMLElement, locate: () => void): () => void {
  let disposed = false, frame = 0
  let observer: MutationObserver | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    observer?.disconnect(); clearTimeout(timer)
    if (disposed || frame) return
    frame = requestAnimationFrame(() => { if (!disposed) locate() })
  }
  const ready = () => row.querySelector('[data-arkme-reaction-ready="false"]') === null
  // The mounted row already has its final layout. Do not defer its highlight
  // into a cancellable frame when the notification/view updates after the click.
  if (ready()) locate()
  else if (typeof MutationObserver === 'undefined') finish()
  else {
    observer = new MutationObserver(() => { if (ready()) finish() })
    observer.observe(row, { attributes: true, attributeFilter: ['data-arkme-reaction-ready'], childList: true, subtree: true })
    // Failed/offline reads must not trap navigation indefinitely.
    timer = setTimeout(finish, 4000)
  }
  return () => { disposed = true; observer?.disconnect(); clearTimeout(timer); if (frame) cancelAnimationFrame(frame) }
}

const SCROLL_CANCEL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/**
 * Non-blocking one-shot anchor correction after an already-scrolled target row
 * finishes hydrating its reaction strip. Immediately yields to any manual user scroll.
 */
export function watchReactionLayoutCorrection(
  viewport: HTMLElement,
  row: HTMLElement,
  recenter: () => void,
  timeoutMs = 4000,
): () => void {
  const ready = () => row.querySelector('[data-arkme-reaction-ready="false"]') === null
  if (ready() || typeof MutationObserver === 'undefined') return () => {}
  let disposed = false
  let frame = 0
  let observer: MutationObserver | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const win = row.ownerDocument?.defaultView ?? (typeof window === 'undefined' ? undefined : window)
  const stop = () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    clearTimeout(timer)
    if (frame) cancelAnimationFrame(frame)
    viewport.removeEventListener('wheel', onUserScroll)
    viewport.removeEventListener('pointerdown', onUserScroll)
    viewport.removeEventListener('touchstart', onUserScroll)
    win?.removeEventListener('keydown', onKeyDown)
  }
  const onUserScroll = () => { stop() }
  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_CANCEL_KEYS.has(event.key)) stop()
  }
  const scheduleCorrection = () => {
    if (disposed || frame) return
    observer?.disconnect()
    clearTimeout(timer)
    frame = requestAnimationFrame(() => {
      frame = 0
      if (disposed) return
      stop()
      recenter()
    })
  }
  observer = new MutationObserver(() => {
    if (ready()) scheduleCorrection()
  })
  observer.observe(row, { attributes: true, attributeFilter: ['data-arkme-reaction-ready'], childList: true, subtree: true })
  viewport.addEventListener('wheel', onUserScroll, { passive: true })
  viewport.addEventListener('pointerdown', onUserScroll, { passive: true })
  viewport.addEventListener('touchstart', onUserScroll, { passive: true })
  win?.addEventListener('keydown', onKeyDown)
  timer = setTimeout(stop, timeoutMs)
  return stop
}

/** A message remains a locate target even after its last reaction is removed. */
export function afterMessageVisible(viewport: HTMLElement, row: HTMLElement, highlight: () => void): () => void {
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const doc = row.ownerDocument ?? document
  const win = doc.defaultView ?? window
  const stop = () => {
    disposed = true
    clearTimeout(timer)
    viewport.removeEventListener('scroll', update)
    doc.removeEventListener('visibilitychange', update)
    win.removeEventListener('focus', update)
    win.removeEventListener('blur', update)
  }
  const update = () => {
    clearTimeout(timer)
    if (disposed || doc.hidden || !doc.hasFocus()) return
    timer = setTimeout(() => {
      if (disposed || doc.hidden || !doc.hasFocus()) return
      const bounds = viewport.getBoundingClientRect(), target = row.getBoundingClientRect()
      if (target.bottom <= bounds.top || target.top >= bounds.bottom) return
      stop()
      highlight()
    }, 180)
  }
  viewport.addEventListener('scroll', update, { passive: true })
  doc.addEventListener('visibilitychange', update)
  win.addEventListener('focus', update)
  win.addEventListener('blur', update)
  update()
  return stop
}
