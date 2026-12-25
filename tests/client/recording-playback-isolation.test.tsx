import { Profiler, useEffect, useSyncExternalStore } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingWorkbenchItem } from '../../src/types.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
  ArkmeClientError: class extends Error {},
}))

import { PlaybackSubscribedRecordingTranscriptRow } from '../../src/client/ArkmeRecordingSurface.js'
import {
  useRecordingPlayback,
  type RecordingPlaybackController,
  type RecordingPlaybackPositionStore,
} from '../../src/client/recordings/useRecordingPlayback.js'

class FakeAudio {
  readonly listeners = new Map<string, Set<() => void>>()
  readonly play = vi.fn(async () => { this.paused = false; this.emit('play') })
  readonly pause = vi.fn(() => { this.paused = true; this.emit('pause') })
  currentTime = 0
  paused = true
  constructor(readonly src: string) {}
  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set<() => void>()
    set.add(listener)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, listener: () => void) { this.listeners.get(type)?.delete(listener) }
  emit(type: string) { for (const listener of this.listeners.get(type) ?? []) listener() }
}

const makeItem = (id: string, startAtMillis: number, endAtMillis: number): ArkmeRecordingWorkbenchItem => ({
  itemId: id,
  itemRef: id,
  speakerLabel: '说话人 1',
  speakerColorIndex: 1,
  speakerKey: 'speaker:1',
  canBindSpeaker: false,
  text: `段落 ${id}`,
  startAtMillis,
  endAtMillis,
  isBackground: false,
})

function PlayheadProbe({ store, onSample }: { store: RecordingPlaybackPositionStore; onSample: (value: number | undefined) => void }) {
  const value = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  onSample(value)
  return <span data-playhead={value ?? 'none'} />
}

describe('ArkmeRecordingSurface 4Hz playback progress isolation', () => {
  const audios: FakeAudio[] = []
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    audios.length = 0
    mocks.callArkme.mockReset().mockResolvedValue({
      playbackRef: 'opaque-media',
      startOffsetMillis: 0,
      endOffsetMillis: 30_000,
    })
    vi.stubGlobal('Audio', class extends FakeAudio {
      constructor(src: string) { super(src); audios.push(this) }
    })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('isolates 20 intra-segment 4Hz timeupdates with zero host or transcript row re-renders and flips only old/new rows across segments', async () => {
    const items = [
      makeItem('row-1', 100_000, 110_000),
      makeItem('row-2', 110_000, 120_000),
      makeItem('row-3', 120_000, 130_000),
    ]
    let hostRenders = 0
    const rowCommits: Record<string, number> = { 'row-1': 0, 'row-2': 0, 'row-3': 0 }
    const playheadSamples: Array<number | undefined> = []
    let playback!: RecordingPlaybackController

    function Harness() {
      hostRenders += 1
      const controller = useRecordingPlayback('/arkme-self/api/media', undefined, items, false, {
        isolatePositionState: true,
      })
      useEffect(() => { playback = controller }, [controller])
      return <div>
        <PlayheadProbe store={controller.positionStore} onSample={value => { playheadSamples.push(value) }} />
        <ul>
          {items.map(item => (
            <Profiler key={item.itemId} id={item.itemId} onRender={() => { rowCommits[item.itemId] = (rowCommits[item.itemId] ?? 0) + 1 }}>
              <PlaybackSubscribedRecordingTranscriptRow
                positionStore={controller.positionStore}
                baseSelected={false}
                item={item}
                readOnly
              />
            </Profiler>
          ))}
        </ul>
      </div>
    }

    await act(async () => {
      renderer = create(<Harness />)
    })
    await act(async () => {
      await playback.playItem(items[0]!, 100_000)
    })

    const baselineHostRenders = hostRenders
    const baselineRowCommits = { ...rowCommits }
    const baselinePlayheadCount = playheadSamples.length

    // Fire 20 separate 4Hz timeupdate turns within row-1 [100_000, 110_000).
    for (let tick = 1; tick <= 20; tick += 1) {
      await act(async () => {
        audios[0]!.currentTime = tick * 0.25
        audios[0]!.emit('timeupdate')
      })
    }

    expect(hostRenders - baselineHostRenders).toBe(0)
    expect(rowCommits['row-1']! - baselineRowCommits['row-1']!).toBe(0)
    expect(rowCommits['row-2']! - baselineRowCommits['row-2']!).toBe(0)
    expect(rowCommits['row-3']! - baselineRowCommits['row-3']!).toBe(0)
    expect(playheadSamples.length - baselinePlayheadCount).toBe(20)
    expect(playheadSamples.at(-1)).toBe(105_000)

    // Cross boundary from row-1 into row-2: ONLY row-1 and row-2 re-render; host and row-3 stay at 0.
    await act(async () => {
      audios[0]!.currentTime = 11.25
      audios[0]!.emit('timeupdate')
    })

    expect(hostRenders - baselineHostRenders).toBe(0)
    expect(rowCommits['row-1']! - baselineRowCommits['row-1']!).toBe(1)
    expect(rowCommits['row-2']! - baselineRowCommits['row-2']!).toBe(1)
    expect(rowCommits['row-3']! - baselineRowCommits['row-3']!).toBe(0)
    expect(playheadSamples.at(-1)).toBe(111_250)
  })
})
