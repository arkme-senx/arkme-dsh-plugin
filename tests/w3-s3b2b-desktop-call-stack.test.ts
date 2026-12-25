// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeService } from '../src/arkme-service.js'
import { ArkmeCallDetailContent } from '../src/client/ArkmeCallDetailContent.js'
import { OutgoingCallRuntime, outgoingCallRealtimeSignals } from '../src/client/outgoing-call-runtime.js'
import { OutgoingCallUiController } from '../src/client/outgoing-call-ui-controller.js'
import { ArkmeOutgoingCallBroker } from '../src/outgoing-call-broker.js'
import { ArkmeRealtimeEvents } from '../src/realtime-events.js'
import type { ArkmeCallDetail, ArkmeCallHistoryItem, ArkmeChatClientEvent } from '../src/types.js'
import { createVoiceVolumeDiagThrottler } from '../tools/desktop-call/src/bridge-protocol.js'

const REPO_ROOT = join(import.meta.dirname, '..')

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

async function flushMicrotasks(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

describe('W3-S3b2b desktop call stack governance', () => {
  const cleanups: Array<() => void | Promise<void>> = []

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    outgoingCallRealtimeSignals.reset('test:7')
    outgoingCallRealtimeSignals.reset('test:42')
    vi.useRealTimers()
  })

  it('eliminates 750ms idle polling when realtime channel is online, wakes immediately on push, and prevents lost wakeups', async () => {
    const scope = 'test:7'
    const intent = {
      intentId: 'intent-1',
      claimToken: 'token-1',
      callRequestId: 'req-1',
      sourceRef: 'private-ref',
      displayName: '小林',
      mediaType: 'audio' as const,
      expiresAtMillis: Date.now() + 30_000,
    }
    const firstClaim = deferred<null>()
    let claimCount = 0
    const api = vi.fn(async (operation: string) => {
      if (operation === 'calls.outgoing.intent.claim') {
        claimCount += 1
        if (claimCount === 1) return firstClaim.promise
        if (claimCount === 2) return intent
        return null
      }
      if (operation === 'calls.outgoing.prepare') return deferred<never>().promise
      return undefined
    })
    const runtime = new OutgoingCallRuntime({ api, controller: new OutgoingCallUiController() })
    cleanups.push(() => runtime.dispose())

    outgoingCallRealtimeSignals.setConnected(scope, true)
    runtime.configureReceiver(7, scope)
    runtime.mount()

    expect(claimCount).toBe(1)
    // Wake arrives while initial claim is still in flight -> must not be dropped!
    outgoingCallRealtimeSignals.wake(scope)
    // Even after 30s idle with WS connected, no background polling fires while in-flight.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(1)

    // Resolving initial claim with null immediately drains the queued wakeup!
    firstClaim.resolve(null)
    await flushMicrotasks()
    expect(claimCount).toBe(2)
    expect(runtime.getSnapshot().phase).toBe('preparing')
  })

  it('keeps idle claims at zero after initial mount while connected and falls back with backoff when disconnected and visible', async () => {
    const scope = 'test:42'
    let claimCount = 0
    const api = vi.fn(async (operation: string) => {
      if (operation === 'calls.outgoing.intent.claim') {
        claimCount += 1
        return null
      }
      return undefined
    })
    const runtime = new OutgoingCallRuntime({ api, controller: new OutgoingCallUiController() })
    cleanups.push(() => runtime.dispose())

    // Connected: 1 initial claim, 0 additional claims across 5s (no 750ms polling storm).
    outgoingCallRealtimeSignals.setConnected(scope, true)
    runtime.configureReceiver(42, scope)
    runtime.mount()
    await flushMicrotasks()
    expect(claimCount).toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(claimCount).toBe(1)

    // Disconnect while visible -> conservative backoff polling (2s, then 4s).
    outgoingCallRealtimeSignals.setConnected(scope, false)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(claimCount).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(claimCount).toBe(2)
    await vi.advanceTimersByTimeAsync(3_999)
    expect(claimCount).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(claimCount).toBe(3)

    // Hidden tab pauses fallback polling completely.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(3)

    // Reconnecting WS immediately wakes once and disables fallback timers.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    outgoingCallRealtimeSignals.setConnected(scope, true)
    await flushMicrotasks()
    expect(claimCount).toBe(4)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(4)
  })

  it('pushes a scoped, metadata-free outgoing-call-intent wakeup from broker to realtime WS', async () => {
    vi.useRealTimers()
    const broker = new ArkmeOutgoingCallBroker()
    const service = {
      subscribeChatRealtime: (_listener: (event: ArkmeChatClientEvent) => void) => () => {},
      chatRealtimeInitialEvent: () => ({ type: 'reconcile', revision: 5, connected: true, connectionGeneration: 1 }),
      authStatus: vi.fn(async () => ({ status: 'authenticated', userId: 7, environment: 'test' })),
    } as unknown as ArkmeService
    const server = createServer((_req, res) => { res.end('ok') })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    const realtime = new ArkmeRealtimeEvents(service, { expectedPort: port, allowNonLoopback: false })
    server.on('upgrade', realtime.handler)
    cleanups.push(async () => {
      broker.dispose()
      realtime.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    })

    const client = new WebSocket(`ws://127.0.0.1:${port}/events`, { origin: `http://127.0.0.1:${port}` })
    cleanups.push(() => { client.close() })
    const messages: string[] = []
    client.on('message', data => messages.push(data.toString()))
    await once(client, 'open')
    await vi.waitFor(() => expect(messages).toHaveLength(1))

    // Different user must NOT wake user 7's WebSocket.
    const otherCall = broker.request({ userId: 8, sourceRef: 'secret-ref-8', displayName: '他人', mediaType: 'audio' })
    otherCall.catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(messages).toHaveLength(1)

    // Matching user immediately receives metadata-free wakeup.
    const ownCall = broker.request({ userId: 7, sourceRef: 'secret-ref-7', displayName: '小林', mediaType: 'video' })
    ownCall.catch(() => undefined)
    await vi.waitFor(() => expect(messages).toHaveLength(2))
    const parsed = JSON.parse(messages[1]!)
    expect(parsed.type).toBe('outgoing-call-intent')
    expect(typeof parsed.providerInstanceId).toBe('string')
    expect(messages[1]).not.toContain('secret-ref-7')
    expect(messages[1]).not.toContain('小林')
    expect(messages[1]).not.toContain('intentId')
    expect(messages[1]).not.toContain('callRequestId')
  })

  it('throttles USER_VOICE_VOLUME diagnostics and suppresses duplicate silent frames', () => {
    let now = 1_000
    const throttler = createVoiceVolumeDiagThrottler({ minIntervalMs: 1_000, now: () => now })

    expect(throttler.shouldEmit(0, [])).toBe(true) // first silent emits once
    now += 100
    expect(throttler.shouldEmit(0, [])).toBe(false) // consecutive silent suppressed
    now += 50
    expect(throttler.shouldEmit(15, [])).toBe(true) // silent -> active emits immediately
    now += 200
    expect(throttler.shouldEmit(20, [])).toBe(false) // throttled within 1s
    now += 850
    expect(throttler.shouldEmit(25, [])).toBe(true) // past 1s emits again
    now += 50
    expect(throttler.shouldEmit(0, [{ userId: 'peer', volume: 0 }])).toBe(true) // active -> silent emits transition once
    now += 2_000
    expect(throttler.shouldEmit(0, [])).toBe(false) // remains silent -> still suppressed
    throttler.reset()
    expect(throttler.shouldEmit(0, [])).toBe(true) // reset restores initial emission
  })

  it('keeps desktop-call entrypoint <= 1200 lines and tracks all source modules in manifest.localSources', async () => {
    const indexSrc = await readFile(join(REPO_ROOT, 'tools/desktop-call/src/index.js'), 'utf8')
    expect(indexSrc.split('\n').length).toBeLessThanOrEqual(1_200)

    const manifest = JSON.parse(await readFile(join(REPO_ROOT, 'assets/desktop_call/manifest.json'), 'utf8')) as {
      localSources: Record<string, string>
      localSourceSha256: string
    }
    const entries = (await readdir(join(REPO_ROOT, 'tools/desktop-call/src')))
      .filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))
      .map(name => `tools/desktop-call/src/${name}`)
      .sort()
    expect(Object.keys(manifest.localSources).sort()).toEqual(entries)
    const digestLines: string[] = []
    for (const file of entries) {
      const hash = createHash('sha256').update(await readFile(join(REPO_ROOT, file))).digest('hex')
      expect(manifest.localSources[file]).toBe(hash)
      digestLines.push(`${file}:${hash}`)
    }
    const combined = createHash('sha256').update(digestLines.join('\n') + '\n').digest('hex')
    expect(manifest.localSourceSha256).toBe(combined)
  })

  it('avoids 4Hz repeated video.play() calls during timeupdate and releases video src on unmount (D08 W0-6)', async () => {
    vi.useRealTimers()
    const createdVideos: Array<{
      paused: boolean
      ended: boolean
      currentTime: number
      duration: number
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
      removeAttribute: ReturnType<typeof vi.fn>
      load: ReturnType<typeof vi.fn>
    }> = []
    const makeVideoMock = () => {
      const mock = {
        paused: true,
        ended: false,
        currentTime: 0,
        duration: 60,
        play: vi.fn(async () => { mock.paused = false }),
        pause: vi.fn(() => { mock.paused = true }),
        removeAttribute: vi.fn(),
        load: vi.fn(),
      }
      createdVideos.push(mock)
      return mock
    }
    const selected: Pick<ArkmeCallHistoryItem, 'callRef' | 'peerDisplayName' | 'mediaType' | 'durationSeconds' | 'acceptedAtMillis' | 'summaryPreview'> = {
      callRef: 'call-w0-6',
      peerDisplayName: '小林',
      mediaType: 'video',
      durationSeconds: 60,
      acceptedAtMillis: 1_000,
      summaryPreview: '',
    }
    const detail: ArkmeCallDetail = {
      callRef: 'call-w0-6',
      stableId: 'stable-w0-6',
      mediaType: 'video',
      startedAtMillis: 1_000,
      acceptedAtMillis: 1_000,
      endedAtMillis: 61_000,
      durationSeconds: 60,
      participants: [],
      transcriptSegments: [],
      videoRecord: {
        available: true,
        source: 'real',
        perspectives: [
          { perspective: 'peer', videoUrl: 'https://example.com/main.mp4' },
          { perspective: 'self', videoUrl: 'https://example.com/inset.mp4' },
        ],
      },
    }
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(
        createElement(ArkmeCallDetailContent, { selectedItem: selected, detail, detailState: 'ready' }),
        { createNodeMock: node => node.type === 'video' ? makeVideoMock() : null },
      )
    })
    // Trigger active dual-video playback.
    await act(async () => {
      view.root.findByProps({ 'aria-label': '播放视频记录' }).props.onClick()
    })
    const activeVideos = view.root.findAllByType('video')
    expect(activeVideos).toHaveLength(2)
    const mainVideoNode = activeVideos[0]!
    const mainMock = createdVideos.at(-2)!
    const insetMock = createdVideos.at(-1)!
    const initialMainPlays = mainMock.play.mock.calls.length
    const initialInsetPlays = insetMock.play.mock.calls.length
    expect(initialMainPlays).toBe(1)
    expect(initialInsetPlays).toBe(1)

    // Simulate 10 consecutive 4Hz timeupdate ticks with drift on inset video.
    for (let tick = 1; tick <= 10; tick += 1) {
      const current = tick * 0.25
      mainMock.currentTime = current
      insetMock.currentTime = 0
      await act(async () => {
        mainVideoNode.props.onTimeUpdate({ currentTarget: mainMock })
      })
    }
    // Zero repeated play() calls while already playing!
    expect(mainMock.play).toHaveBeenCalledTimes(initialMainPlays)
    expect(insetMock.play).toHaveBeenCalledTimes(initialInsetPlays)
    // Inset video time was still aligned cleanly.
    expect(insetMock.currentTime).toBe(2.5)

    // Unmount must pause, clear src, and load() every video element to release decoder resources.
    await act(async () => { view.unmount() })
    for (const v of createdVideos) {
      expect(v.pause).toHaveBeenCalled()
      expect(v.removeAttribute).toHaveBeenCalledWith('src')
      expect(v.load).toHaveBeenCalled()
    }
  })
})
