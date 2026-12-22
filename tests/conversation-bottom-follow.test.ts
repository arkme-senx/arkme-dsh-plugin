// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cancelConversationFollow, followConversationBottom, isConversationFollowing, retargetConversationScroll, scrollConversationTo } from '../src/client/conversation-bottom-follow.js'
import { arkmeConversationViewport } from '../src/client/conversation-viewport.js'
import { observeConversationResize } from '../src/client/conversation-resize-anchor.js'
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
function fixture() {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  let now = 0, height = 1500
  const frames = new Map<number, FrameRequestCallback>()
  let serial = 0
  vi.spyOn(window.performance, 'now').mockImplementation(() => now)
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++serial, callback); return serial })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  const body = document.createElement('div'); body.scrollTop = 500
  Object.defineProperties(body, { scrollHeight: { get: () => height }, clientHeight: { value: 500 } })
  return { body, frames, grow: () => { height += 100 }, frame: (millis = 16) => {
    now += millis
    const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(now))
  } }
}
it.each(['blur', 'visibilitychange'] as const)('cancels a paused %s animation and never replays it on return', event => {
  const f = fixture(); f.body.scrollTop = 1000
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  f.grow(); followConversationBottom(f.body); f.frame()
  const reading = f.body.scrollTop
  vi.mocked(document.hasFocus).mockReturnValue(false)
  if (event === 'visibilitychange') visibility.mockReturnValue('hidden')
  ;(event === 'blur' ? window : document).dispatchEvent(new Event(event))
  expect(f.frames.size).toBe(0)
  expect(isConversationFollowing(f.body)).toBe(false)
  for (let i = 0; i < 100; i++) { f.grow(); followConversationBottom(f.body) }
  f.frame(60_000)
  expect(f.body.scrollTop).toBe(reading)
  expect(f.frames.size).toBe(0)
  vi.mocked(document.hasFocus).mockReturnValue(true)
  visibility.mockReturnValue('visible')
  window.dispatchEvent(new Event('focus')); f.frame()
  expect(f.body.scrollTop).toBe(reading)
  expect(f.frames.size).toBe(0)
})

it('rechecks focus in a frame even if the browser has not delivered its blur event', () => {
  const f = fixture(); f.body.scrollTop = 1000
  f.grow(); followConversationBottom(f.body)
  vi.mocked(document.hasFocus).mockReturnValue(false)
  f.frame(60_000)
  expect(f.body.scrollTop).toBe(1000)
  expect(f.frames.size).toBe(0)
  expect(isConversationFollowing(f.body)).toBe(false)
})
it('moves retained rows continuously instead of snapping an entire incoming row in one frame', () => {
  const f = fixture()
  f.body.scrollTop = 1000
  f.grow(); followConversationBottom(f.body)
  expect(f.body.scrollTop).toBe(1000)
  f.frame()
  expect(f.body.scrollTop).toBeGreaterThan(1000)
  expect(f.body.scrollTop).toBeLessThan(1050)
  expect(isConversationFollowing(f.body)).toBe(true)
  for (let i = 0; i < 12; i++) f.frame()
  expect(f.body.scrollTop).toBe(1100)
  expect(f.frames.size).toBe(0)
  cancelConversationFollow(f.body)
})
it('keeps one frame and one listener set while retargeting continuous arrivals', () => {
  const f = fixture()
  f.body.scrollTop = 1000
  const listen = vi.spyOn(f.body, 'addEventListener')
  try {
    followConversationBottom(f.body)
    for (let i = 0; i < 100; i++) {
      f.grow(); followConversationBottom(f.body)
      const before = f.body.scrollTop
      followConversationBottom(f.body)
      expect(f.body.scrollTop).toBe(before)
      expect(f.frames.size).toBe(1)
      f.frame()
      expect(f.body.scrollTop).toBeGreaterThan(before)
      expect(arkmeConversationViewport(f.body).stickToBottom).toBe(true)
    }
    for (let i = 0; i < 2000 && f.frames.size; i++) f.frame()
    expect(f.body.scrollTop).toBe(f.body.scrollHeight - 500)
    expect(listen).toHaveBeenCalledTimes(4)
    expect(f.frames.size).toBe(0)
    expect(isConversationFollowing(f.body)).toBe(true)
  } finally { cancelConversationFollow(f.body) }
})
it('finishes on time even when resize and commit repeat the unchanged target each frame', () => {
  const f = fixture(); f.body.scrollTop = 1000
  f.grow(); followConversationBottom(f.body)
  for (let i = 0; i < 14; i++) { followConversationBottom(f.body); f.frame() }
  expect(f.body.scrollTop).toBe(1100)
  expect(f.frames.size).toBe(0)
  cancelConversationFollow(f.body)
})
it('does not skip the motion when commit or an unrelated main-thread task delays a frame', () => {
  const f = fixture(); f.body.scrollTop = 1000
  f.grow(); followConversationBottom(f.body)
  f.frame(140)
  expect(f.body.scrollTop).toBeGreaterThan(1000)
  expect(f.body.scrollTop).toBeLessThan(1040)
  const previous = f.body.scrollTop
  f.frame(100)
  expect(f.body.scrollTop - previous).toBeLessThan(40)
  for (let i = 0; i < 12; i++) f.frame()
  expect(f.body.scrollTop).toBe(1100)
  expect(f.frames.size).toBe(0)
  cancelConversationFollow(f.body)
})
it.each([2, 3, 30])('finishes %i coalesced rows with at most one screen of short animation', count => {
  const f = fixture(); f.body.scrollTop = 1000
  for (let i = 0; i < count; i++) f.grow()
  followConversationBottom(f.body)
  expect(1000 + count * 100 - f.body.scrollTop).toBeLessThanOrEqual(500)
  let frames = 0
  for (let i = 0; i < 60 && f.frames.size; i++) {
    f.frame(i === 1 ? 120 : 16)
    frames++
  }
  expect(frames).toBeLessThanOrEqual(12)
  expect(f.body.scrollTop).toBe(1000 + count * 100)
  expect(f.frames.size).toBe(0)
  cancelConversationFollow(f.body)
})
it('honors reduced motion without leaving any animation work', () => {
  const f = fixture(); f.body.scrollTop = 1000
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  f.grow(); followConversationBottom(f.body)
  expect(f.body.scrollTop).toBe(1100)
  expect(f.frames.size).toBe(0)
  cancelConversationFollow(f.body)
})
it('retargets delayed layout continuously and stops when the reader scrolls into history', () => {
  const f = fixture()
  let resize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const content = document.createElement('ul')
  content.getBoundingClientRect = () => ({ height: f.body.scrollHeight }) as DOMRect
  const dispose = observeConversationResize(f.body, undefined, content)
  try {
    f.body.scrollTop = 1000
    followConversationBottom(f.body)
    dispose.commit(true)
    f.grow(); resize()
    expect(f.body.scrollTop).toBe(1000)
    for (let i = 0; i < 14; i++) f.frame()
    expect(f.body.scrollTop).toBe(1100)
    f.body.dispatchEvent(new Event('wheel'))
    f.body.scrollTop = 100; f.body.dispatchEvent(new Event('scroll'))
    f.grow(); resize(); f.frame()
    expect(f.body.scrollTop).toBe(100)
    expect(f.frames.size).toBe(0)
  } finally { dispose(); cancelConversationFollow(f.body) }
})
it.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])('yields immediately to %s and leaves the reading position alone', type => {
  const f = fixture()
  followConversationBottom(f.body); f.frame()
  const interrupted = vi.fn()
  f.body.addEventListener('scroll', interrupted)
  f.body.dispatchEvent(new Event(type))
  expect(interrupted).toHaveBeenCalledOnce()
  f.body.scrollTop = 100; f.grow(); f.frame()
  expect(f.body.scrollTop).toBe(100)
  expect(isConversationFollowing(f.body)).toBe(false)
  expect(f.frames.size).toBe(0)
  expect(arkmeConversationViewport(f.body).stickToBottom).toBe(false)
})
it('cancels all work on scope disposal', () => {
  const f = fixture()
  const remove = vi.spyOn(f.body, 'removeEventListener')
  const dispatch = vi.spyOn(f.body, 'dispatchEvent')
  const removeWindow = vi.spyOn(window, 'removeEventListener')
  const removeDocument = vi.spyOn(document, 'removeEventListener')
  followConversationBottom(f.body); cancelConversationFollow(f.body)
  expect(f.frames.size).toBe(0)
  expect(remove).toHaveBeenCalledTimes(4)
  expect(removeWindow).toHaveBeenCalledWith('blur', expect.any(Function))
  expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  expect(dispatch).not.toHaveBeenCalled()
})
it('rebases an active motion after a retained window slides without replaying old coordinates', () => {
  const f = fixture(); f.body.scrollTop = 1000
  f.grow(); followConversationBottom(f.body); f.frame()
  f.body.scrollTop -= 100
  const afterSlide = f.body.scrollTop
  followConversationBottom(f.body, true); f.frame()
  expect(f.body.scrollTop).toBeGreaterThan(afterSlide)
  expect(f.body.scrollTop).toBeLessThan(afterSlide + 50)
  for (let i = 0; i < 60 && f.frames.size; i++) f.frame()
  expect(f.body.scrollTop).toBe(1100)
  cancelConversationFollow(f.body)
})

it('gives latest motion exclusive anchoring and restores the browser history anchor on input', () => {
  const f = fixture(); f.body.scrollTop = 1000
  followConversationBottom(f.body)
  expect(f.body.style.overflowAnchor).toBe('none')
  f.grow(); followConversationBottom(f.body)
  for (let i = 0; i < 14; i++) f.frame()
  // Keep ownership between arrivals, not only while an animation frame is queued.
  expect(f.body.style.overflowAnchor).toBe('none')
  f.body.dispatchEvent(new Event('wheel'))
  expect(f.body.style.overflowAnchor).toBe('')
  expect(isConversationFollowing(f.body)).toBe(false)
})
it('restores an existing inline anchor policy on scope disposal without leaking it into another conversation', () => {
  const f = fixture(); f.body.style.setProperty('overflow-anchor', 'auto', 'important')
  followConversationBottom(f.body)
  expect(f.body.style.overflowAnchor).toBe('none')
  cancelConversationFollow(f.body)
  expect(f.body.style.overflowAnchor).toBe('auto')
  expect(f.body.style.getPropertyPriority('overflow-anchor')).toBe('important')
})

it.each([false, true])('returns immediately and survives deferred layout before/after the scroll event (scroll first: %s)', scrollFirst => {
  const f = fixture()
  let resize = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback } observe() {} disconnect() {} })
  const content = document.createElement('ul'), row = document.createElement('li')
  row.dataset.arkmeConversationRow = 'message:old-reading-row'
  f.body.append(content); content.append(row)
  f.body.getBoundingClientRect = () => new DOMRect(0, 0, 600, 500)
  content.getBoundingClientRect = () => new DOMRect(0, -f.body.scrollTop, 600, f.body.scrollHeight)
  row.getBoundingClientRect = () => new DOMRect(0, 500-f.body.scrollTop, 600, 100)
  const dispose = observeConversationResize(f.body, undefined, content)
  try {
    for(let i=0;i<300;i++)f.grow()
    followConversationBottom(f.body, false, 'instant')
    expect(f.body.scrollTop).toBe(f.body.scrollHeight-500)
    expect(f.frames.size).toBe(0)
    if(scrollFirst)f.body.dispatchEvent(new Event('scroll'))
    for(let i=0;i<10;i++){f.grow();resize();expect(f.body.scrollTop).toBe(f.body.scrollHeight-500)}
    expect(f.frames.size).toBe(0)
    expect(isConversationFollowing(f.body)).toBe(true)
    expect(arkmeConversationViewport(f.body).stickToBottom).toBe(true)
    f.body.dispatchEvent(new Event('wheel'))
    f.body.scrollTop=500;f.body.dispatchEvent(new Event('scroll'))
    f.grow();resize()
    expect(f.body.scrollTop).toBe(500)
    expect(isConversationFollowing(f.body)).toBe(false)
  } finally {dispose();cancelConversationFollow(f.body)}
})

it('upgrades existing animation to an instant return, then animates actual new arrivals normally', () => {
  const f=fixture()
  followConversationBottom(f.body);f.frame()
  expect(f.frames.size).toBe(1)
  followConversationBottom(f.body,false,'instant')
  expect(f.body.scrollTop).toBe(1000)
  expect(f.frames.size).toBe(0)
  f.grow();followConversationBottom(f.body,false,'animated')
  f.frame()
  expect(f.body.scrollTop).toBeGreaterThan(1000)
  expect(f.body.scrollTop).toBeLessThan(1050)
  cancelConversationFollow(f.body)
  expect(f.frames.size).toBe(0)
})


it.each([100, 1400])('bounds an explicit jump to %s and releases its animation owner', top => {
  const f = fixture()
  for (let i = 0; i < 30; i++) f.grow()
  f.body.scrollTop = top === 100 ? 3900 : 0
  const add = vi.spyOn(f.body, 'addEventListener'), remove = vi.spyOn(f.body, 'removeEventListener')
  const finished = vi.fn()
  scrollConversationTo(f.body, top, finished)
  expect(finished).not.toHaveBeenCalled()
  expect(Math.abs(f.body.scrollTop - top)).toBeLessThanOrEqual(500)
  expect(isConversationFollowing(f.body)).toBe(false)
  let frameCount = 0
  while (f.frames.size && frameCount < 60) { f.frame(); frameCount++ }
  expect(f.body.scrollTop).toBe(top)
  expect(frameCount).toBeLessThanOrEqual(12)
  expect(f.frames.size).toBe(0)
  expect(finished).toHaveBeenCalledOnce()
  cancelConversationFollow(f.body)
  expect(finished).toHaveBeenCalledOnce()
  expect(remove.mock.calls.map(([event]) => event)).toEqual(add.mock.calls.map(([event]) => event))
})


it.each(['same', 'reduced', 'hidden', 'cancelled'] as const)('finishes and cleans up an explicit %s navigation exactly once', mode => {
  const f = fixture(), finished = vi.fn()
  if (mode === 'reduced') vi.stubGlobal('matchMedia', () => ({ matches: true }))
  if (mode === 'hidden') vi.mocked(document.hasFocus).mockReturnValue(false)
  scrollConversationTo(f.body, mode === 'same' ? 500 : 100, finished)
  if (mode === 'cancelled') f.body.dispatchEvent(new Event('wheel'))
  expect(f.frames.size).toBe(0)
  expect(finished).toHaveBeenCalledOnce()
  cancelConversationFollow(f.body)
  expect(finished).toHaveBeenCalledOnce()
})

it('retargets an active scrollConversationTo animation while preserving its finished callback', () => {
  const f = fixture(), finished = vi.fn()
  f.body.scrollTop = 0
  scrollConversationTo(f.body, 200, finished)
  f.frame()
  expect(finished).not.toHaveBeenCalled()
  // Simulated async reaction hydration shifts the anchor row down before the initial scroll finishes.
  expect(retargetConversationScroll(f.body, 260)).toBe(true)
  expect(finished).not.toHaveBeenCalled()
  let frameCount = 0
  while (f.frames.size && frameCount < 60) { f.frame(); frameCount++ }
  expect(f.body.scrollTop).toBe(260)
  expect(finished).toHaveBeenCalledOnce()
  // Once finished, retargeting is a no-op returning false.
  expect(retargetConversationScroll(f.body, 300)).toBe(false)
})

it('does not retarget an active bottom-follow animation', () => {
  const f = fixture()
  f.grow()
  followConversationBottom(f.body, false, 'animated')
  expect(isConversationFollowing(f.body)).toBe(true)
  expect(retargetConversationScroll(f.body, 120)).toBe(false)
  expect(isConversationFollowing(f.body)).toBe(true)
  cancelConversationFollow(f.body)
})
