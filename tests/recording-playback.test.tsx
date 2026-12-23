import { useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingWorkbenchItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))

import { useRecordingPlayback, type RecordingPlaybackController, type RecordingPlaybackDetachedWindowPolicy } from '../src/client/recordings/useRecordingPlayback.js'

class FakeAudio {
  readonly listeners = new Map<string, Set<() => void>>()
  readonly play = vi.fn(async () => { this.paused = false; this.emit('play') })
  readonly pause = vi.fn(() => { this.paused = true; this.emit('pause') })
  currentTime = 0
  paused = true
  constructor(readonly src: string) {}
  addEventListener(type: string, listener: () => void) {
    const listeners = this.listeners.get(type) ?? new Set<() => void>()
    listeners.add(listener); this.listeners.set(type, listeners)
  }
  removeEventListener(type: string, listener: () => void) { this.listeners.get(type)?.delete(listener) }
  emit(type: string) { for (const listener of this.listeners.get(type) ?? []) listener() }
}

const item = (itemRef: string, startAtMillis: number): ArkmeRecordingWorkbenchItem => ({
  itemId: itemRef,
  itemRef,
  speakerLabel: '说话人 1',
  speakerColorIndex: 1,
  speakerKey: 'session:1',
  canBindSpeaker: true,
  text: itemRef,
  startAtMillis,
  endAtMillis: startAtMillis + 10_000,
  isBackground: false,
})

function Harness({ expose, following, current, preserveDetachedWindow = false }: { expose(value: RecordingPlaybackController): void; following?: (last: ArkmeRecordingWorkbenchItem, signal: AbortSignal) => Promise<readonly ArkmeRecordingWorkbenchItem[]>; current?: readonly ArkmeRecordingWorkbenchItem[]; preserveDetachedWindow?: boolean | RecordingPlaybackDetachedWindowPolicy }) {
  const playback = useRecordingPlayback('/arkme-self/api/media', following, current, preserveDetachedWindow)
  useEffect(() => { expose(playback) }, [expose, playback])
  return <div>{playback.activeItemRef || 'none'}</div>
}

const tick = async () => { await Promise.resolve(); await Promise.resolve() }

describe('recording playback controller', () => {
  const audios: FakeAudio[] = []
  let renderer: ReactTestRenderer
  let playback: RecordingPlaybackController

  beforeEach(async () => {
    audios.length = 0
    mocks.callArkme.mockReset().mockResolvedValue({
      playbackRef: 'opaque-media', startOffsetMillis: 2_000, endOffsetMillis: 12_000,
    })
    vi.stubGlobal('Audio', class extends FakeAudio {
      constructor(src: string) { super(src); audios.push(this) }
    })
    await act(async () => {
      renderer = create(<Harness expose={value => { playback = value }} />)
      await tick()
    })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount(); await tick() })
    vi.unstubAllGlobals(); vi.restoreAllMocks()
  })

  it('stops subrange audition at its end while preserving the original owner locator', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000), 101_200, 103_400) })
    expect(mocks.callArkme.mock.calls[0]![1]).toEqual({ itemRef: 'item-a' })
    expect(audios[0]!.currentTime).toBe(3.2)
    await act(async () => { audios[0]!.currentTime = 5.4; audios[0]!.emit('timeupdate') })
    expect(playback.isPlaying).toBe(false)
    expect(audios).toHaveLength(1)
  })

  it('continues across a page boundary once even when timeupdate and ended arrive together', async () => {
    const first = item('item-a', 100_000), second = item('item-b', 200_000)
    const pending = Promise.withResolvers<readonly ArkmeRecordingWorkbenchItem[]>()
    const following = vi.fn(async () => await pending.promise)
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={following} />) })
    await act(async () => { await playback.playAt([first], first.startAtMillis) })
    await act(async () => { audios[0]!.currentTime = 12; audios[0]!.emit('timeupdate'); audios[0]!.emit('ended') })
    expect(following).toHaveBeenCalledTimes(1)
    expect(playback.isLoading).toBe(true)
    await act(async () => { pending.resolve([first, second]); await tick() })
    expect(playback.activeItemRef).toBe(second.itemRef)
    expect(audios).toHaveLength(2)
  })

  it('skips transcript-only rows on the next page and keeps playing', async () => {
    const first = item('item-a', 100_000), gone = { ...item('item-gone', 150_000), playable: false }, second = item('item-b', 200_000)
    const following = vi.fn(async () => [first, gone, second])
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={following} />) })
    await act(async () => { await playback.playAt([first], first.startAtMillis) })
    await act(async () => { audios[0]!.emit('ended'); await tick() })
    expect(playback.activeItemRef).toBe(second.itemRef)
    expect(mocks.callArkme.mock.calls.map(call => call[1])).toEqual([{ itemRef: 'item-a' }, { itemRef: 'item-b' }])
  })

  it('reads past a page of only transcript-only rows, and stops quietly at the end', async () => {
    const first = item('item-a', 100_000), gone = { ...item('item-gone', 150_000), playable: false }, second = item('item-b', 200_000)
    const pages = [[first, gone], [first, gone, second]]
    const following = vi.fn(async () => pages.shift() ?? [first, gone, second])
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={following} />) })
    await act(async () => { await playback.playAt([first], first.startAtMillis) })
    await act(async () => { audios[0]!.emit('ended'); await tick(); await tick() })
    expect(following.mock.calls.map(call => (call as unknown as [ArkmeRecordingWorkbenchItem])[0].itemId)).toEqual(['item-a', 'item-gone'])
    expect(playback.activeItemRef).toBe(second.itemRef)

    const last = vi.fn(async () => [second, { ...item('item-tail', 250_000), playable: false }])
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={last} />) })
    await act(async () => { audios[1]!.emit('ended'); await tick(); await tick() })
    expect(last).toHaveBeenCalledTimes(2)
    expect(playback.activeItemRef).toBe('')
    expect(playback.error).toBe('')
    expect(playback.isLoading).toBe(false)
  })

  it('skips a transcript-only row in the refreshed list instead of stopping there', async () => {
    const first = item('item-a', 100_000), second = item('item-b', 200_000), gone = { ...item('item-gone', 150_000), playable: false }
    await act(async () => { await playback.playAt([first, second], first.startAtMillis) })
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} current={[first, gone, second]} />); await tick() })
    await act(async () => { audios[0]!.emit('ended'); await tick() })
    expect(playback.activeItemRef).toBe(second.itemRef)
  })

  it('pauses a pending queue continuation and does not play its late next item', async () => {
    const first = item('item-a', 100_000), pending = Promise.withResolvers<readonly ArkmeRecordingWorkbenchItem[]>()
    const following = vi.fn(async () => await pending.promise)
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={following} />) })
    await act(async () => { await playback.playAt([first], first.startAtMillis); audios[0]!.emit('ended') })
    const signal = following.mock.calls[0]?.[1] as unknown as AbortSignal
    await act(async () => { playback.pause() })
    expect(signal.aborted).toBe(true)
    await act(async () => { pending.resolve([first, item('late', 200_000)]); await tick() })
    expect(audios).toHaveLength(1)
    expect(playback.isPlaying).toBe(false)
    expect(playback.isLoading).toBe(false)
  })

  it('stops once on a failed page and reports it without replaying the previous clip', async () => {
    const following = vi.fn(async () => { throw new Error('录音版本已变化') })
    await act(async () => { renderer.update(<Harness expose={value => { playback = value }} following={following} />) })
    await act(async () => { await playback.playAt([item('item-a', 100_000)], 100_000); audios[0]!.emit('ended'); await tick() })
    expect(following).toHaveBeenCalledTimes(1)
    expect(audios).toHaveLength(1)
    expect(playback.error).toBe('录音版本已变化')
    expect(playback.isPlaying).toBe(false)
  })

  it('maps owner offsets to the workbench playhead and stops at the bounded segment end', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000), 103_000); await tick() })
    expect(audios[0]?.src).toBe('/arkme-self/api/media?ref=opaque-media')
    expect(audios[0]?.currentTime).toBe(5)
    expect(playback.activeItemRef).toBe('item-a')
    expect(playback.isPlaying).toBe(true)

    await act(async () => { audios[0]!.currentTime = 8; audios[0]!.emit('timeupdate'); await tick() })
    expect(playback.positionAtMillis).toBe(106_000)

    await act(async () => { audios[0]!.currentTime = 12; audios[0]!.emit('timeupdate'); await tick() })
    expect(audios[0]?.pause).toHaveBeenCalled()
    expect(playback.activeItemRef).toBe('')
  })

  it('releases listeners and ignores stale media events after switching items', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000)); await tick() })
    const first = audios[0]!
    await act(async () => { await playback.playItem(item('item-b', 200_000)); await tick() })
    expect(first.pause).toHaveBeenCalled()
    expect([...first.listeners.values()].every(listeners => listeners.size === 0)).toBe(true)
    await act(async () => { first.currentTime = 12; first.emit('timeupdate'); first.emit('error'); await tick() })
    expect(playback.activeItemRef).toBe('item-b')
    expect(playback.error).toBe('')
  })

  it('releases the active item when the browser reports natural media completion', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000)); await tick() })
    const audio = audios[0]!

    await act(async () => { audio.emit('ended'); await tick() })

    expect(audio.pause).toHaveBeenCalled()
    expect(playback.activeItemRef).toBe('')
    expect(playback.positionAtMillis).toBe(100_000)
    expect(playback.isPlaying).toBe(false)
    expect([...audio.listeners.values()].every(listeners => listeners.size === 0)).toBe(true)
  })

  it('aborts a superseded opaque playback request instead of leaving owner work running', async () => {
    let firstSignal: AbortSignal | undefined
    let resolveFirst!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async (_operation, _params, signal?: AbortSignal) => {
      firstSignal = signal
      return await new Promise(resolve => { resolveFirst = resolve })
    })

    let firstRequest!: Promise<void>
    await act(async () => { firstRequest = playback.playItem(item('item-a', 100_000)); await tick() })
    await act(async () => { await playback.playItem(item('item-b', 200_000)); await tick() })

    expect(firstSignal?.aborted).toBe(true)
    await act(async () => {
      resolveFirst({ playbackRef: 'opaque-stale', startOffsetMillis: 0, endOffsetMillis: 10_000 })
      await firstRequest; await tick()
    })
    expect(audios).toHaveLength(1)
    expect(playback.activeItemRef).toBe('item-b')
  })

  it('stops the current Audio immediately while the next opaque playback ref is loading', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000)); await tick() })
    const first = audios[0]!
    let resolveNext!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => await new Promise(resolve => { resolveNext = resolve }))

    let pending!: Promise<void>
    await act(async () => { pending = playback.playItem(item('item-b', 200_000)); await tick() })
    expect(first.pause).toHaveBeenCalled()
    expect(playback.activeItemRef).toBe('item-b')
    expect(audios).toHaveLength(1)

    await act(async () => {
      resolveNext({ playbackRef: 'opaque-next', startOffsetMillis: 0, endOffsetMillis: 10_000 })
      await pending; await tick()
    })
    expect(audios).toHaveLength(2)
    expect(playback.activeItemRef).toBe('item-b')
  })

  it('stops and releases the active Audio instance on unmount', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000)); await tick() })
    const audio = audios[0]!
    await act(async () => { renderer.unmount(); await tick() })
    expect(audio.pause).toHaveBeenCalled()
    expect([...audio.listeners.values()].every(listeners => listeners.size === 0)).toBe(true)
  })

  it('surfaces a resume failure and releases the unusable Audio instance', async () => {
    await act(async () => { await playback.playItem(item('item-a', 100_000)); await tick() })
    const audio = audios[0]!
    await act(async () => { playback.pause(); await tick() })
    audio.play.mockRejectedValueOnce(new Error('browser denied playback'))

    await act(async () => { await playback.toggle(); await tick() })

    expect(playback.error).toBe('browser denied playback')
    expect(playback.activeItemRef).toBe('')
    expect([...audio.listeners.values()].every(listeners => listeners.size === 0)).toBe(true)
  })

  it('starts from the item containing the selected time and continues with the next playable item', async () => {
    const items = [item('item-a', 100_000), item('item-b', 120_000)]

    await act(async () => { await playback.playAt(items, 103_000); await tick() })
    expect(playback.activeItemRef).toBe('item-a')
    expect(audios[0]?.currentTime).toBe(5)

    await act(async () => { audios[0]!.currentTime = 12; audios[0]!.emit('timeupdate'); await tick() })
    expect(mocks.callArkme).toHaveBeenCalledTimes(2)
    expect(playback.activeItemRef).toBe('item-b')
    expect(audios[1]?.currentTime).toBe(2)
  })

  it('does not start playback when the selected time has no containing item', async () => {
    await act(async () => { await playback.playAt([item('item-a', 100_000)], 115_000); await tick() })

    expect(mocks.callArkme).not.toHaveBeenCalled()
    expect(playback.activeItemRef).toBe('')
    expect(playback.positionAtMillis).toBe(115_000)
  })
  it('seeks within the active item using owner offsets without reopening media', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    await act(async () => { await playback.selectAt(items, 107_000) })
    expect(audios).toHaveLength(1)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(audios[0]!.currentTime).toBe(9)
    await act(async () => { audios[0]!.emit('timeupdate') })
    expect(playback.positionAtMillis).toBe(107_000)
    expect(playback.isPlaying).toBe(true)
    await act(async () => { audios[0]!.currentTime = 12; audios[0]!.emit('timeupdate'); await tick() })
    expect(playback.activeItemRef).toBe('b')
  })

  it('switches to another item at the exact selected time and rejects old progress', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    const old = audios[0]!
    const lateProgress = [...old.listeners.get('timeupdate')!][0]!
    await act(async () => { await playback.selectAt(items, 125_000) })
    expect(audios[1]!.currentTime).toBe(7)
    await act(async () => { old.currentTime = 6; lateProgress() })
    expect(playback.positionAtMillis).toBe(125_000)
    expect(playback.activeItemRef).toBe('b')
  })

  it('keeps paused selection silent and ignores the released media progress', async () => {
    const items = [item('a', 100_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    const old = audios[0]!
    await act(async () => { playback.pause(); await playback.selectAt(items, 107_000) })
    await act(async () => { old.emit('timeupdate') })
    expect(playback.isPlaying).toBe(false)
    expect(playback.positionAtMillis).toBe(107_000)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    await act(async () => { await playback.playAt(items, 107_000) })
    expect(audios[1]!.currentTime).toBe(9)
  })

  it('selects an empty time while playing by stopping without snapping to a later item', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    await act(async () => { await playback.selectAt(items, 110_000) })
    expect(playback.positionAtMillis).toBe(110_000)
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
  })

  it('replaces a loading selection and keeps the latest autoplay intent', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    let resolveOld!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => new Promise(resolve => { resolveOld = resolve }))
    let old!: Promise<void>
    await act(async () => { old = playback.playAt(items, 101_000); await tick() })
    expect(playback.isLoading).toBe(true)
    expect(playback.positionAtMillis).toBe(101_000)
    await act(async () => { await playback.selectAt(items, 125_000) })
    await act(async () => { resolveOld({ playbackRef: 'stale', startOffsetMillis: 0, endOffsetMillis: 10_000 }); await old })
    expect(audios).toHaveLength(1)
    expect(playback.positionAtMillis).toBe(125_000)
    expect(playback.isPlaying).toBe(true)
    expect(playback.isLoading).toBe(false)
  })

  it.each(['pause', 'stop'] as const)('cancels a pending open with %s and never plays its late response', async action => {
    let resolveOpen!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => new Promise(resolve => { resolveOpen = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = playback.playAt([item('a', 100_000)], 103_000); await tick() })
    const signal = mocks.callArkme.mock.calls[0]![2] as AbortSignal
    await act(async () => { playback[action]() })
    expect(signal.aborted).toBe(true)
    expect(playback.isLoading).toBe(false)
    await act(async () => { resolveOpen({ playbackRef: 'stale', startOffsetMillis: 0, endOffsetMillis: 10_000 }); await pending })
    expect(audios).toHaveLength(0)
    expect(playback.isPlaying).toBe(false)
  })

  it('preserves a failed selection for retry without resuming the old item', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    mocks.callArkme.mockRejectedValueOnce(new Error('owner denied'))
    await act(async () => { await playback.selectAt(items, 125_000) })
    expect(playback.positionAtMillis).toBe(125_000)
    expect(playback.error).toBe('owner denied')
    expect(playback.isPlaying).toBe(false)
    await act(async () => { await playback.playAt(items, 125_000) })
    expect(playback.isPlaying).toBe(true)
    expect(playback.error).toBe('')
  })

  it('ignores a superseded failure while a newer selection is still loading', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    let rejectOld!: (reason: Error) => void
    let resolveNew!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => new Promise((_resolve, reject) => { rejectOld = reject }))
    mocks.callArkme.mockImplementationOnce(async () => new Promise(resolve => { resolveNew = resolve }))
    let old!: Promise<void>; let next!: Promise<void>
    await act(async () => { old = playback.playAt(items, 101_000); await tick() })
    await act(async () => { next = playback.selectAt(items, 125_000); await tick() })
    await act(async () => { rejectOld(new Error('stale failure')); await old })
    expect(playback.error).toBe('')
    expect(playback.isLoading).toBe(true)
    expect(playback.positionAtMillis).toBe(125_000)
    await act(async () => { resolveNew({ playbackRef: 'new', startOffsetMillis: 2_000, endOffsetMillis: 12_000 }); await next })
    expect(playback.isPlaying).toBe(true)
  })

  it('does not let an obsolete queue transition block or advance a new queue', async () => {
    const items = [item('a', 100_000), item('b', 120_000), item('c', 140_000), item('d', 160_000)]
    await act(async () => { await playback.playAt(items, 101_000) })
    let resolveOld!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => new Promise(resolve => { resolveOld = resolve }))
    const first = audios[0]!
    await act(async () => { first.currentTime = 12; first.emit('timeupdate'); first.emit('ended'); await tick() })
    await act(async () => { await playback.selectAt(items, 145_000) })
    await act(async () => { audios[1]!.currentTime = 12; audios[1]!.emit('timeupdate'); audios[1]!.emit('ended'); await tick() })
    expect(playback.activeItemRef).toBe('d')
    await act(async () => { resolveOld({ playbackRef: 'stale-b', startOffsetMillis: 0, endOffsetMillis: 10_000 }); await tick() })
    expect(playback.activeItemRef).toBe('d')
    expect(audios).toHaveLength(3)
    expect(mocks.callArkme).toHaveBeenCalledTimes(4)
  })

  it('invalidates the media promise when paused before browser play resolves', async () => {
    const items = [item('a', 100_000)]
    let resolvePlay!: () => void
    let pending!: Promise<void>
    // Delay the owner so the next Audio can be intercepted before play is called.
    mocks.callArkme.mockImplementationOnce(async () => ({ playbackRef: 'a', startOffsetMillis: 0, endOffsetMillis: 10_000 }))
    vi.stubGlobal('Audio', class extends FakeAudio {
      constructor(src: string) {
        super(src); audios.push(this)
        this.play.mockImplementationOnce(async () => new Promise<void>(resolve => { resolvePlay = resolve }))
      }
    })
    await act(async () => { pending = playback.playAt(items, 101_000); await tick() })
    expect(playback.isLoading).toBe(true)
    await act(async () => { playback.pause() })
    await act(async () => { resolvePlay(); await pending })
    expect(playback.isLoading).toBe(false)
    expect(playback.isPlaying).toBe(false)
    expect(playback.positionAtMillis).toBe(101_000)
    expect(audios[0]!.pause).toHaveBeenCalled()
  })

  it('handles rapid play then cancel without waiting for a React render', async () => {
    let resolveOpen!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => new Promise(resolve => { resolveOpen = resolve }))
    const items = [item('a', 100_000)]
    let pending!: Promise<void>
    await act(async () => {
      pending = playback.toggleAt(items, 103_000)
      await playback.toggleAt(items, 103_000)
    })
    await act(async () => { resolveOpen({ playbackRef: 'cancelled', startOffsetMillis: 0, endOffsetMillis: 10_000 }); await pending })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(audios).toHaveLength(0)
    expect(playback.isLoading).toBe(false)
  })

  it('clears loading intent on a browser media error before play settles', async () => {
    let finishPlay!: () => void
    vi.stubGlobal('Audio', class extends FakeAudio {
      constructor(src: string) {
        super(src); audios.push(this)
        this.play.mockImplementationOnce(async () => new Promise<void>(resolve => { finishPlay = resolve }))
      }
    })
    const items = [item('a', 100_000)]
    let pending!: Promise<void>
    await act(async () => { pending = playback.playAt(items, 101_000); await tick() })
    await act(async () => { audios[0]!.emit('error'); await tick() })
    expect(playback.isLoading).toBe(false)
    expect(playback.error).toBe('录音播放失败')
    await act(async () => { await playback.selectAt(items, 105_000) })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    await act(async () => { finishPlay(); await pending })
    expect(playback.positionAtMillis).toBe(105_000)
    expect(playback.isPlaying).toBe(false)
  })

  it('does not advance the queue from a final timeupdate delivered after pause', async () => {
    const items = [item('a', 100_000), item('b', 120_000)]
    await act(async () => { await playback.playAt(items, 109_000) })
    await act(async () => {
      playback.pause()
      audios[0]!.currentTime = 12
      audios[0]!.emit('timeupdate')
      await tick()
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
    expect(playback.isPlaying).toBe(false)
    expect(playback.isLoading).toBe(false)
    expect(playback.positionAtMillis).toBe(110_000)
  })

  it('does not reuse media when an opaque item ref has a different time interval', async () => {
    const first = item('same-ref', 100_000)
    const replacement = item('same-ref', 120_000)
    await act(async () => { await playback.playAt([first], 103_000) })
    await act(async () => { await playback.selectAt([replacement], 124_000) })
    expect(mocks.callArkme).toHaveBeenCalledTimes(2)
    expect(audios).toHaveLength(2)
    expect(audios[1]!.currentTime).toBe(6)
    expect(playback.positionAtMillis).toBe(124_000)
  })

  it('playClip resolves missing itemRef lazily with strict 4-field identity check and survives currentItems changes', async () => {
    const stub: ArkmeRecordingWorkbenchItem = { ...item('', 200_000), itemId: 'clip-1', sessionKey: 'sk-clip', itemRef: '' }
    const wrongResolved: ArkmeRecordingWorkbenchItem = { ...stub, itemRef: 'wrong-ref', sessionKey: 'sk-other' }
    await act(async () => { await playback.playClip(stub, async () => wrongResolved) })
    expect(mocks.callArkme).not.toHaveBeenCalled()
    expect(playback.error).toContain('暂不可播放')

    const validResolved: ArkmeRecordingWorkbenchItem = { ...stub, itemRef: 'valid-ref' }
    await act(async () => { await playback.playClip(stub, async () => validResolved) })
    expect(mocks.callArkme).toHaveBeenCalledWith('recordings.playback.open', { itemRef: 'valid-ref' }, expect.any(AbortSignal))
    expect(playback.isPlaying).toBe(true)

    // Updating currentItems with unrelated rows must NOT stop isolated playClip playback.
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[item('unrelated', 300_000)]} />)
      await tick()
    })
    expect(playback.isPlaying).toBe(true)
    expect(playback.activeItemRef).toBe('valid-ref')

    // Natural completion of an isolated playClip releases media, listeners, and activeItemRef cleanly.
    const audio = audios[0]!
    await act(async () => {
      audio.emit('ended')
      await tick()
    })
    expect(audio.pause).toHaveBeenCalled()
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')
    expect([...audio.listeners.values()].every(listeners => listeners.size === 0)).toBe(true)
  })

  it('keeps playing when preserveDetachedWindow is true and a seek window pans outside the active item span, while still stopping if missing inside the span', async () => {
    const playingItem = item('item-early', 100_000)
    const farLaterItem = item('item-far', 900_000)
    const following = vi.fn(async () => [playingItem, item('item-next', 120_000)])
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} following={following} current={[playingItem]} preserveDetachedWindow />)
      await tick()
    })
    await act(async () => { await playback.playAt([playingItem], 100_000); await tick() })
    expect(playback.isPlaying).toBe(true)

    // Sliding seek window refreshes around farLaterItem (900_000..910_000), outside playingItem (100_000): MUST keep playing!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} following={following} current={[farLaterItem]} preserveDetachedWindow />)
      await tick()
    })
    expect(playback.isPlaying).toBe(true)
    expect(playback.activeItemRef).toBe('item-early')

    // When playingItem naturally finishes, `following` continues from playingItem's own next sentence!
    await act(async () => { audios[0]!.emit('ended'); await tick() })
    expect(following).toHaveBeenCalledTimes(1)
    expect(playback.activeItemRef).toBe('item-next')

    // If a refreshed window covers playing item's span (110_000..150_000) without containing item-next (deleted!), playback stops!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} following={following} current={[item('before', 110_000), item('after', 150_000)]} preserveDetachedWindow />)
      await tick()
    })
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')
  })

  it('stops both active and paused playback when authoritative seek boundary or removedSessionKeys confirms the recording vanished (R17-F4)', async () => {
    const amItem: ArkmeRecordingWorkbenchItem = { ...item('item-am', 100_000), sessionKey: 'sk-am' }
    const pmItem: ArkmeRecordingWorkbenchItem = { ...item('item-pm', 900_000), sessionKey: 'sk-pm' }
    const midItem: ArkmeRecordingWorkbenchItem = { ...item('item-mid', 500_000), sessionKey: 'sk-mid' }

    // 1) Actively playing last recording (pmItem): replacement window has hasMoreAfter=false -> MUST stop immediately!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[pmItem]} preserveDetachedWindow={{ hasMoreBefore: true, hasMoreAfter: false }} />)
      await tick()
    })
    await act(async () => { await playback.playAt([pmItem], 900_000); await tick() })
    expect(playback.isPlaying).toBe(true)
    const activeAudio = audios[0]!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[amItem]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    expect(activeAudio.pause).toHaveBeenCalled()
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')

    // 2) Paused on last recording (pmItem): replacement window has hasMoreAfter=false -> MUST clear audio so toggle() cannot resume!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[pmItem]} preserveDetachedWindow={{ hasMoreBefore: true, hasMoreAfter: false }} />)
      await tick()
    })
    await act(async () => { await playback.playAt([pmItem], 900_000); await tick() })
    await act(async () => { playback.pause(); await tick() })
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('item-pm')
    const pausedAudio = audios[1]!
    const playCallsBeforeDelete = pausedAudio.play.mock.calls.length
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[amItem]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    expect(playback.activeItemRef).toBe('')
    await act(async () => { await playback.toggle(); await tick() })
    expect(pausedAudio.play.mock.calls.length).toBe(playCallsBeforeDelete)
    expect(playback.isPlaying).toBe(false)

    // 3) First recording deleted (amItem) while replacement starts at pmItem with hasMoreBefore=false -> MUST stop!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[amItem]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: true }} />)
      await tick()
    })
    await act(async () => { await playback.playAt([amItem], 100_000); await tick() })
    expect(playback.isPlaying).toBe(true)
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[pmItem]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')

    // 4) Even when sliding edges are unread (hasMoreBefore/hasMoreAfter both true), removedSessionKeys immediately stops deleted session,
    //    whereas a genuine scroll away with empty removedSessionKeys preserves playback!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[midItem]} preserveDetachedWindow={{ hasMoreBefore: true, hasMoreAfter: true }} />)
      await tick()
    })
    await act(async () => { await playback.playAt([midItem], 500_000); await tick() })
    expect(playback.isPlaying).toBe(true)
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[amItem]} preserveDetachedWindow={{ hasMoreBefore: true, hasMoreAfter: true }} />)
      await tick()
    })
    expect(playback.isPlaying).toBe(true)
    expect(playback.activeItemRef).toBe('item-mid')
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[amItem]} preserveDetachedWindow={{ hasMoreBefore: true, hasMoreAfter: true, removedSessionKeys: new Set(['sk-mid']) }} />)
      await tick()
    })
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')
  })

  it('stops isolated playClip (playing, paused, resolving) and full-day stale rows immediately when removedSessionKeys confirms deletion (R18-F1)', async () => {
    const clipItem: ArkmeRecordingWorkbenchItem = { ...item('clip-1', 100_000), sessionKey: 'sk-clip' }
    const stubItem: ArkmeRecordingWorkbenchItem = { ...item('', 200_000), itemId: 'clip-2', sessionKey: 'sk-clip-resolve' }

    // 1) Isolated playClip while actively playing -> removedSessionKeys stops & releases media immediately!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    await act(async () => { await playback.playClip(clipItem); await tick() })
    expect(playback.isPlaying).toBe(true)
    const clipAudio1 = audios[0]!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false, removedSessionKeys: new Set(['sk-clip']) }} />)
      await tick()
    })
    expect(clipAudio1.pause).toHaveBeenCalled()
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')

    // 2) Isolated playClip while paused -> removedSessionKeys releases audio so toggle() cannot resume!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    await act(async () => { await playback.playClip(clipItem); await tick() })
    await act(async () => { playback.pause(); await tick() })
    const clipAudio2 = audios[1]!
    const playCallsBefore = clipAudio2.play.mock.calls.length
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false, removedSessionKeys: new Set(['sk-clip']) }} />)
      await tick()
    })
    expect(playback.activeItemRef).toBe('')
    await act(async () => { await playback.toggle(); await tick() })
    expect(clipAudio2.play.mock.calls.length).toBe(playCallsBefore)

    // 3) Isolated playClip mid-resolve -> removedSessionKeys aborts resolve signal and never opens audio!
    let resolveAborted = false
    const pendingResolve = Promise.withResolvers<ArkmeRecordingWorkbenchItem | undefined>()
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    const clipPromise = playback.playClip(stubItem, signal => {
      signal.addEventListener('abort', () => { resolveAborted = true }, { once: true })
      return pendingResolve.promise
    })
    await tick()
    const audioCountBefore = audios.length
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false, removedSessionKeys: new Set(['sk-clip-resolve']) }} />)
      await tick()
    })
    expect(resolveAborted).toBe(true)
    expect(playback.isLoading).toBe(false)
    pendingResolve.resolve({ ...stubItem, itemRef: 'late-resolved-ref' })
    await act(async () => { await clipPromise; await tick() })
    expect(audios.length).toBe(audioCountBefore)

    // 4) Normal full-day view where stale row stays in currentItems (e.g. transcript refresh failed 503) ->
    //    removedSessionKeys STILL stops playback immediately!
    const dayRow: ArkmeRecordingWorkbenchItem = { ...item('day-row-1', 300_000), sessionKey: 'sk-day-deleted' }
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[dayRow]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false }} />)
      await tick()
    })
    await act(async () => { await playback.playAt([dayRow], 300_000); await tick() })
    expect(playback.isPlaying).toBe(true)
    const dayAudio = audios.at(-1)!
    await act(async () => {
      renderer.update(<Harness expose={value => { playback = value }} current={[dayRow]} preserveDetachedWindow={{ hasMoreBefore: false, hasMoreAfter: false, removedSessionKeys: new Set(['sk-day-deleted']) }} />)
      await tick()
    })
    expect(dayAudio.pause).toHaveBeenCalled()
    expect(playback.isPlaying).toBe(false)
    expect(playback.activeItemRef).toBe('')
  })
})
