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
import { useArkmeRealtimeClientEvents } from '../src/client/realtime-client-events.js'
import { ArkmeOutgoingCallBroker } from '../src/outgoing-call-broker.js'
import { ArkmeRealtimeEvents } from '../src/realtime-events.js'
import type { ArkmeAuthSnapshot, ArkmeCallDetail, ArkmeCallHistoryItem, ArkmeChatClientEvent } from '../src/types.js'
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
    outgoingCallRealtimeSignals.reset('test:99')
    vi.unstubAllGlobals()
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

    // Disconnect while visible -> conservative backoff polling (2s, then 4s, capped at 5s).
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

    // Hidden tab on legacy/disconnected host MUST still poll with 5s cap so intents do not miss 30s TTL (R2-002).
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(claimCount).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(claimCount).toBe(4)

    // Reconnecting WS with push capability immediately wakes once and stops polling in BOTH hidden and foreground states.
    outgoingCallRealtimeSignals.setConnected(scope, true)
    await flushMicrotasks()
    expect(claimCount).toBe(5)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(5)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushMicrotasks()
    expect(claimCount).toBe(6)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(6)
  })

  it('keeps polling hidden tab for legacy Host (no capability handshake) through a transient failure within 30s TTL (R2-002)', async () => {
    const scope = 'test:42'
    const intent = {
      intentId: 'intent-hidden-legacy',
      claimToken: 'token-hidden-legacy',
      callRequestId: 'req-hidden-legacy',
      sourceRef: 'private-ref',
      displayName: '后台来电',
      mediaType: 'audio' as const,
      expiresAtMillis: Date.now() + 30_000,
    }
    let claimCount = 0
    let prepareCount = 0
    const api = vi.fn(async (operation: string) => {
      if (operation === 'calls.outgoing.intent.claim') {
        claimCount += 1
        if (claimCount === 1) return null // initial claim on mount
        if (claimCount === 2) throw new Error('transient network blip')
        return intent
      }
      if (operation === 'calls.outgoing.prepare') {
        prepareCount += 1
        return deferred<never>().promise
      }
      return undefined
    })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    const runtime = new OutgoingCallRuntime({ api, controller: new OutgoingCallUiController() })
    cleanups.push(() => runtime.dispose())
    // Legacy host: push capability never announced (isConnected stays false).
    runtime.configureReceiver(42, scope)
    runtime.mount()
    await flushMicrotasks()
    expect(claimCount).toBe(1)

    // 2s fallback hits transient error; 4s later (total 6s << 30s TTL) succeeds and prepares once.
    await vi.advanceTimersByTimeAsync(2_000)
    await flushMicrotasks()
    expect(claimCount).toBe(2)
    expect(prepareCount).toBe(0)

    await vi.advanceTimersByTimeAsync(4_000)
    await flushMicrotasks()
    expect(claimCount).toBe(3)
    expect(prepareCount).toBe(1)
  })

  it('pushes a scoped, metadata-free outgoing-call-intent wakeup strictly to the owning session without invoking authStatus on other sessions', async () => {
    vi.useRealTimers()
    const brokerA = new ArkmeOutgoingCallBroker()
    const brokerB = new ArkmeOutgoingCallBroker()
    const authStatusA = vi.fn(async () => ({ status: 'authenticated', userId: 7, environment: 'test' }))
    const authStatusB = vi.fn(async () => ({ status: 'authenticated', userId: 9, environment: 'test' }))
    const serviceA = {
      subscribeChatRealtime: (_listener: (event: ArkmeChatClientEvent) => void) => () => {},
      chatRealtimeInitialEvent: () => ({ type: 'reconcile', revision: 5, connected: true, connectionGeneration: 1 }),
      authStatus: authStatusA,
    } as unknown as ArkmeService
    const serviceB = {
      subscribeChatRealtime: (_listener: (event: ArkmeChatClientEvent) => void) => () => {},
      chatRealtimeInitialEvent: () => ({ type: 'reconcile', revision: 1, connected: true, connectionGeneration: 1 }),
      authStatus: authStatusB,
    } as unknown as ArkmeService
    const server = createServer((_req, res) => { res.end('ok') })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    const realtimeA = new ArkmeRealtimeEvents(serviceA, { expectedPort: port, allowNonLoopback: false, outgoingCallBroker: brokerA })
    const realtimeB = new ArkmeRealtimeEvents(serviceB, { expectedPort: port, allowNonLoopback: false, outgoingCallBroker: brokerB })
    server.on('upgrade', (req, socket, head) => {
      if (req.url === '/events-b') realtimeB.handler(req, socket, head)
      else realtimeA.handler(req, socket, head)
    })
    cleanups.push(async () => {
      brokerA.dispose()
      brokerB.dispose()
      realtimeA.close()
      realtimeB.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    })

    const clientA = new WebSocket(`ws://127.0.0.1:${port}/events-a`, { origin: `http://127.0.0.1:${port}` })
    const clientB = new WebSocket(`ws://127.0.0.1:${port}/events-b`, { origin: `http://127.0.0.1:${port}` })
    cleanups.push(() => { clientA.close(); clientB.close() })
    const messagesA: string[] = []
    const messagesB: string[] = []
    clientA.on('message', data => messagesA.push(data.toString()))
    clientB.on('message', data => messagesB.push(data.toString()))
    await Promise.all([once(clientA, 'open'), once(clientB, 'open')])
    await vi.waitFor(() => {
      expect(messagesA).toHaveLength(1)
      expect(messagesB).toHaveLength(1)
    })
    expect(JSON.parse(messagesA[0]!).outgoingCallIntentEvents).toBe(true)

    // Different user on brokerA must NOT wake user 7's WebSocket and must NOT touch serviceB.authStatus.
    const otherCall = brokerA.request({ userId: 8, sourceRef: 'secret-ref-8', displayName: '他人', mediaType: 'audio' })
    otherCall.catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(messagesA).toHaveLength(1)
    expect(messagesB).toHaveLength(1)
    expect(authStatusB).not.toHaveBeenCalled()

    // Matching user on brokerA wakes clientA only; serviceB.authStatus remains untouched.
    const ownCall = brokerA.request({ userId: 7, sourceRef: 'secret-ref-7', displayName: '小林', mediaType: 'video' })
    ownCall.catch(() => undefined)
    await vi.waitFor(() => expect(messagesA).toHaveLength(2))
    const parsed = JSON.parse(messagesA[1]!)
    expect(parsed.type).toBe('outgoing-call-intent')
    expect(typeof parsed.providerInstanceId).toBe('string')
    expect(messagesA[1]).not.toContain('secret-ref-7')
    expect(messagesA[1]).not.toContain('小林')
    expect(messagesA[1]).not.toContain('intentId')
    expect(messagesA[1]).not.toContain('callRequestId')
    expect(messagesB).toHaveLength(1)
    expect(authStatusB).not.toHaveBeenCalled()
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

  it('replays ended dual-perspective videos from time 0 without re-triggering play during timeupdate (R1-001)', async () => {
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
        play: vi.fn(async () => { mock.paused = false; mock.ended = false }),
        pause: vi.fn(() => { mock.paused = true }),
        removeAttribute: vi.fn(),
        load: vi.fn(),
      }
      createdVideos.push(mock)
      return mock
    }
    const selected: Pick<ArkmeCallHistoryItem, 'callRef' | 'peerDisplayName' | 'mediaType' | 'durationSeconds' | 'acceptedAtMillis' | 'summaryPreview'> = {
      callRef: 'call-r1-001',
      peerDisplayName: '小林',
      mediaType: 'video',
      durationSeconds: 60,
      acceptedAtMillis: 1_000,
      summaryPreview: '',
    }
    const detail: ArkmeCallDetail = {
      callRef: 'call-r1-001',
      stableId: 'stable-r1-001',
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
          { perspective: 'peer', videoUrl: 'https://example.com/r1-main.mp4' },
          { perspective: 'self', videoUrl: 'https://example.com/r1-inset.mp4' },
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
    await act(async () => {
      view.root.findByProps({ 'aria-label': '播放视频记录' }).props.onClick()
    })
    const mainVideoNode = view.root.findAllByType('video')[0]!
    const mainMock = createdVideos.at(-2)!
    const insetMock = createdVideos.at(-1)!
    expect(mainMock.play).toHaveBeenCalledTimes(1)
    expect(insetMock.play).toHaveBeenCalledTimes(1)

    // Both reach ended state.
    mainMock.ended = true
    mainMock.paused = true
    mainMock.currentTime = 60
    insetMock.ended = true
    insetMock.paused = true
    insetMock.currentTime = 60
    await act(async () => { mainVideoNode.props.onEnded() })

    // Explicit resume replays from 0 on both videos.
    await act(async () => {
      view.root.findByProps({ 'aria-label': '继续播放视频记录' }).props.onClick()
    })
    expect(mainMock.currentTime).toBe(0)
    expect(insetMock.currentTime).toBe(0)
    expect(mainMock.play).toHaveBeenCalledTimes(2)
    expect(insetMock.play).toHaveBeenCalledTimes(2)

    // Subsequent timeupdate ticks still do not call play() again.
    mainMock.currentTime = 0.5
    await act(async () => { mainVideoNode.props.onTimeUpdate({ currentTarget: mainMock }) })
    expect(mainMock.play).toHaveBeenCalledTimes(2)
    expect(insetMock.play).toHaveBeenCalledTimes(2)
    await act(async () => { view.unmount() })
  })

  it('keeps active video mounted when only posterUrl refreshes and releases old video when videoUrl changes (R1-002)', async () => {
    vi.useRealTimers()
    const createdVideos: Array<{
      id: number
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
        id: createdVideos.length + 1,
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
      callRef: 'call-r1-002',
      peerDisplayName: '小林',
      mediaType: 'video',
      durationSeconds: 60,
      acceptedAtMillis: 1_000,
      summaryPreview: '',
    }
    const makeDetail = (insetPosterUrl: string, insetVideoUrl: string): ArkmeCallDetail => ({
      callRef: 'call-r1-002',
      stableId: 'stable-r1-002',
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
          { perspective: 'peer', videoUrl: 'https://example.com/main-v1.mp4', posterUrl: 'https://example.com/main-p1.jpg' },
          { perspective: 'self', videoUrl: insetVideoUrl, posterUrl: insetPosterUrl },
        ],
      },
    })
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(
        createElement(ArkmeCallDetailContent, { selectedItem: selected, detail: makeDetail('https://example.com/inset-p1.jpg', 'https://example.com/inset-v1.mp4'), detailState: 'ready' }),
        { createNodeMock: node => node.type === 'video' ? makeVideoMock() : null },
      )
    })
    await act(async () => {
      view.root.findByProps({ 'aria-label': '播放视频记录' }).props.onClick()
    })
    const activeCountBefore = createdVideos.length
    const insetBefore = createdVideos.at(-1)!
    expect(insetBefore.removeAttribute).not.toHaveBeenCalled()
    expect(insetBefore.load).not.toHaveBeenCalled()

    // Updating ONLY posterUrl must keep the exact same <video> instance alive without clearing src or calling load().
    await act(async () => {
      view.update(createElement(ArkmeCallDetailContent, { selectedItem: selected, detail: makeDetail('https://example.com/inset-p2.jpg', 'https://example.com/inset-v1.mp4'), detailState: 'ready' }))
    })
    expect(createdVideos).toHaveLength(activeCountBefore)
    expect(insetBefore.removeAttribute).not.toHaveBeenCalled()
    expect(insetBefore.load).not.toHaveBeenCalled()

    // Changing videoUrl mounts a new video element and releases the old one once.
    await act(async () => {
      view.update(createElement(ArkmeCallDetailContent, { selectedItem: selected, detail: makeDetail('https://example.com/inset-p2.jpg', 'https://example.com/inset-v2.mp4'), detailState: 'ready' }))
    })
    expect(createdVideos).toHaveLength(activeCountBefore + 1)
    expect(insetBefore.pause).toHaveBeenCalledTimes(1)
    expect(insetBefore.removeAttribute).toHaveBeenCalledWith('src')
    expect(insetBefore.load).toHaveBeenCalledTimes(1)

    await act(async () => { view.unmount() })
  })

  it.each([true, false])('drains both queued intents B and C from real broker after call A ends with no further WS pushes (keepIM=%s, R2-001)', async keepIM => {
    const scope = 'test:7'
    const broker = new ArkmeOutgoingCallBroker()
    cleanups.push(() => broker.dispose())
    const receiverPrep = { accountUserId: 7, bootstrap: { sdkAppId: 123, userId: 'me', userSig: 'sig', nickName: '我', avatar: '', outgoingOnly: false } }
    const makePrepare = (callRequestId: string, displayName: string) => ({
      callRequestId, displayName, bootstrap: { ...receiverPrep.bootstrap, outgoingOnly: true },
      call: { roomId: `room-${callRequestId}`, mediaType: 'audio', calleeAccounts: ['peer'], calleeName: displayName, calleeAvatar: '', callerName: '我', callerAvatar: '', timeoutSec: 30, userData: '{}',
        offlinePushInfo: { title: '我', description: '语音邀请', extension: '{}', ignoreIOSBadge: true, iOSPushType: 1 } },
    })
    const claimedIds: string[] = []
    let claimCount = 0
    const api = vi.fn(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'calls.receiver.prepare') return structuredClone(receiverPrep)
      if (operation === 'calls.outgoing.prepare') return makePrepare(String(params?.callRequestId), String(params?.sourceRef))
      if (operation === 'calls.outgoing.intent.claim') {
        claimCount += 1
        const claimed = broker.claim(7)
        if (claimed) claimedIds.push(claimed.sourceRef)
        return claimed
      }
      if (operation === 'calls.outgoing.intent.resolve' && params?.status === 'calling') {
        broker.resolveIntent({
          userId: 7,
          intentId: String(params.intentId),
          claimToken: String(params.claimToken),
          outcome: { status: 'calling' },
        })
      }
      return undefined
    })
    const controller = new OutgoingCallUiController()
    const runtime = new OutgoingCallRuntime({ api, controller })
    cleanups.push(() => runtime.dispose())
    outgoingCallRealtimeSignals.setConnected(scope, true)
    runtime.configureReceiver(7, scope)
    runtime.mount()
    await flushMicrotasks()
    runtime.attachFrame({ contentWindow: { __JOTMO_DESKTOP_CALL_HOST__: { onHostMessage: vi.fn() } } } as unknown as HTMLIFrameElement)
    runtime.handleBridgeMessage({ type: 'ready' })
    await flushMicrotasks()
    expect(claimCount).toBe(1)

    // Call A is active/ending. Enqueue B and C on real broker while only ONE coalesced wake is delivered.
    controller.request({ sourceRef: 'call-A', displayName: 'A', mediaType: 'audio' })
    await flushMicrotasks()
    if (!keepIM) runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'test_taint' })
    runtime.handleBridgeMessage({ type: 'end' })
    expect(runtime.getSnapshot().phase).toBe('ending')

    const callB = broker.request({ userId: 7, sourceRef: 'call-B', displayName: 'B', mediaType: 'audio' })
    const callC = broker.request({ userId: 7, sourceRef: 'call-C', displayName: 'C', mediaType: 'audio' })
    callB.catch(() => undefined)
    callC.catch(() => undefined)
    outgoingCallRealtimeSignals.wake(scope)
    expect(claimCount).toBe(1)

    // A ends -> automatically claims B (keeps needsIntentReconcile=true).
    await vi.advanceTimersByTimeAsync(700)
    await flushMicrotasks()
    expect(claimedIds).toEqual(['call-B'])
    expect(claimCount).toBe(2)

    // B connects and ends -> automatically claims C with ZERO additional WS pushes!
    runtime.handleBridgeMessage({ type: 'calling' })
    await flushMicrotasks()
    await expect(callB).resolves.toMatchObject({ status: 'calling', displayName: 'B' })
    if (!keepIM) runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'test_taint' })
    runtime.handleBridgeMessage({ type: 'end' })
    await vi.advanceTimersByTimeAsync(700)
    await flushMicrotasks()
    expect(claimedIds).toEqual(['call-B', 'call-C'])
    expect(claimCount).toBe(3)

    // C connects and ends -> confirms null once and stops completely (0 idle polling afterward).
    runtime.handleBridgeMessage({ type: 'calling' })
    await flushMicrotasks()
    await expect(callC).resolves.toMatchObject({ status: 'calling', displayName: 'C' })
    if (!keepIM) runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'test_taint' })
    runtime.handleBridgeMessage({ type: 'end' })
    await vi.advanceTimersByTimeAsync(700)
    await flushMicrotasks()
    expect(claimCount).toBe(4)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(4)
  })

  it('retries transiently failed claim wakes with bounded backoff and dials exactly once (R1-004)', async () => {
    const scope = 'test:7'
    const intent = {
      intentId: 'intent-retry', claimToken: 'token-retry', callRequestId: 'req-retry',
      sourceRef: 'private-ref', displayName: '重试对象', mediaType: 'audio' as const, expiresAtMillis: Date.now() + 30_000,
    }
    let claimCount = 0
    let prepareCount = 0
    const api = vi.fn(async (operation: string) => {
      if (operation === 'calls.outgoing.intent.claim') {
        claimCount += 1
        if (claimCount === 1) return null // initial mount claim
        if (claimCount === 2) throw new Error('transient host restart')
        return intent
      }
      if (operation === 'calls.outgoing.prepare') {
        prepareCount += 1
        return deferred<never>().promise
      }
      return undefined
    })
    const runtime = new OutgoingCallRuntime({ api, controller: new OutgoingCallUiController() })
    cleanups.push(() => runtime.dispose())
    outgoingCallRealtimeSignals.setConnected(scope, true)
    runtime.configureReceiver(7, scope)
    runtime.mount()
    await flushMicrotasks()
    expect(claimCount).toBe(1)

    // Wake arrives, first claim transiently fails -> bounded retry fires at 1s and succeeds once.
    outgoingCallRealtimeSignals.wake(scope)
    await flushMicrotasks()
    expect(claimCount).toBe(2)
    expect(prepareCount).toBe(0)

    await vi.advanceTimersByTimeAsync(999)
    expect(claimCount).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(claimCount).toBe(3)
    expect(prepareCount).toBe(1)

    // No duplicate retries after intent is claimed.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCount).toBe(3)
    expect(prepareCount).toBe(1)
  })

  it('requires explicit outgoingCallIntentEvents capability handshake before disabling fallback polling (R1-005)', async () => {
    const scope = 'test:99'
    const sockets: Array<{ onopen: (() => void) | null; onmessage: ((ev: { data: string }) => void) | null; onerror: (() => void) | null; onclose: (() => void) | null; close: ReturnType<typeof vi.fn> }> = []
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((ev: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: (() => void) | null = null
      close = vi.fn()
      constructor() { sockets.push(this) }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)

    const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 99, environment: 'test' } as ArkmeAuthSnapshot
    let view!: ReactTestRenderer
    const Probe = () => { useArkmeRealtimeClientEvents(auth, 1, false); return null }
    await act(async () => { view = create(createElement(Probe)) })
    cleanups.push(() => { act(() => view.unmount()) })
    expect(sockets).toHaveLength(1)

    // Old Host opens WS and sends reconcile WITHOUT outgoingCallIntentEvents -> must stay disconnected (keep fallback polling)!
    await act(async () => {
      sockets[0]!.onopen?.()
      sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 1, connected: true, connectionGeneration: 1, providerInstanceId: 'old-host' }) })
    })
    expect(outgoingCallRealtimeSignals.isConnected(scope)).toBe(false)

    // Reconnects to new Host declaring outgoingCallIntentEvents: true -> enables push mode and disables polling!
    await act(async () => {
      sockets[0]!.onopen?.()
      sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 2, connected: true, connectionGeneration: 2, providerInstanceId: 'new-host', outgoingCallIntentEvents: true }) })
    })
    expect(outgoingCallRealtimeSignals.isConnected(scope)).toBe(true)

    // Switching back on reconnect resets support until capability is advertised again.
    await act(async () => {
      sockets[0]!.onopen?.()
    })
    expect(outgoingCallRealtimeSignals.isConnected(scope)).toBe(false)
  })

  it.each(['quarantine', 'receiverFailed'] as const)('keeps draining intent C when in-flight claim B is invalidated by %s (R3-001)', async trigger => {
    const scope = 'test:7'
    const broker = new ArkmeOutgoingCallBroker()
    cleanups.push(() => broker.dispose())
    const receiverPrep = { accountUserId: 7, bootstrap: { sdkAppId: 123, userId: 'me', userSig: 'sig', nickName: '我', avatar: '', outgoingOnly: false } }
    const makePrepare = (callRequestId: string, sourceRef: string) => ({
      callRequestId, displayName: sourceRef, bootstrap: { ...receiverPrep.bootstrap, outgoingOnly: true },
      call: { roomId: `room-${callRequestId}`, mediaType: 'audio', calleeAccounts: ['peer'], calleeName: sourceRef, calleeAvatar: '', callerName: '我', callerAvatar: '', timeoutSec: 30, userData: '{}',
        offlinePushInfo: { title: '我', description: '语音邀请', extension: '{}', ignoreIOSBadge: true, iOSPushType: 1 } },
    })
    const delayedClaimB = deferred<ReturnType<ArkmeOutgoingCallBroker['claim']>>()
    let receiverPrepCalls = 0
    let claimCalls = 0
    const claimedRefs: string[] = []
    const resolvedB: Array<Record<string, unknown>> = []
    const preparedRefs: string[] = []
    const api = vi.fn(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'calls.receiver.prepare') {
        receiverPrepCalls += 1
        // Path 'receiverFailed': fail the rebuild prepare triggered right after call A ends!
        if (trigger === 'receiverFailed' && receiverPrepCalls === 2) {
          throw new Error('receiver bootstrap temporarily unavailable')
        }
        return structuredClone(receiverPrep)
      }
      if (operation === 'calls.outgoing.prepare') {
        preparedRefs.push(String(params?.sourceRef))
        return makePrepare(String(params?.callRequestId), String(params?.sourceRef))
      }
      if (operation === 'calls.outgoing.intent.claim') {
        claimCalls += 1
        const claimed = broker.claim(7)
        if (claimed) claimedRefs.push(claimed.sourceRef)
        if (claimCalls === 2) return delayedClaimB.promise
        return claimed
      }
      if (operation === 'calls.outgoing.intent.resolve') {
        if (params?.status === 'failed') resolvedB.push(params)
        if (params?.status === 'calling') {
          broker.resolveIntent({
            userId: 7,
            intentId: String(params.intentId),
            claimToken: String(params.claimToken),
            outcome: { status: 'calling' },
          })
        }
      }
      return undefined
    })
    const controller = new OutgoingCallUiController()
    const runtime = new OutgoingCallRuntime({ api, controller })
    cleanups.push(() => runtime.dispose())
    outgoingCallRealtimeSignals.setConnected(scope, true)
    runtime.configureReceiver(7, scope)
    runtime.mount()
    await flushMicrotasks()
    runtime.attachFrame({ contentWindow: { __JOTMO_DESKTOP_CALL_HOST__: { onHostMessage: vi.fn() } } } as unknown as HTMLIFrameElement)
    runtime.handleBridgeMessage({ type: 'ready' })
    await flushMicrotasks()

    controller.request({ sourceRef: 'call-A', displayName: 'A', mediaType: 'audio' })
    await flushMicrotasks()
    if (trigger === 'receiverFailed') {
      // Force keepIM=false so finish() starts receiver prepare #2, which fails while B claim is in flight.
      runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'force_rebuild' })
    }
    runtime.handleBridgeMessage({ type: 'end' })

    const callB = broker.request({ userId: 7, sourceRef: 'call-B', displayName: 'B', mediaType: 'audio' })
    const callC = broker.request({ userId: 7, sourceRef: 'call-C', displayName: 'C', mediaType: 'audio' })
    callB.catch(() => undefined)
    callC.catch(() => undefined)
    outgoingCallRealtimeSignals.wake(scope)

    // Finish A -> starts claim #2 (delayed B).
    await vi.advanceTimersByTimeAsync(700)
    await flushMicrotasks()
    expect(claimCalls).toBe(2)
    expect(claimedRefs).toEqual(['call-B'])

    if (trigger === 'quarantine') {
      // Late media_tainted arrives on listening frame while B's claim RPC is still in flight.
      runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'late_taint' })
      await flushMicrotasks()
    }

    // Resolve delayed B -> B must be settled as failed/stale, and C MUST immediately drain with NO new push!
    delayedClaimB.resolve({
      intentId: 'stale-b', claimToken: 'stale-token-b', callRequestId: 'req-b',
      sourceRef: 'call-B', displayName: 'B', mediaType: 'audio', expiresAtMillis: Date.now() + 30_000,
    })
    await flushMicrotasks()

    expect(resolvedB).toContainEqual(expect.objectContaining({ intentId: 'stale-b', status: 'failed', code: 'call-active' }))
    expect(claimedRefs).toEqual(['call-B', 'call-C'])
    expect(preparedRefs).toContain('call-C')

    // Complete call C -> drains null once and stops completely.
    runtime.handleBridgeMessage({ type: 'calling' })
    await flushMicrotasks()
    await expect(callC).resolves.toMatchObject({ status: 'calling', displayName: 'C' })
    runtime.handleBridgeMessage({ type: 'end' })
    await vi.advanceTimersByTimeAsync(700)
    await flushMicrotasks()
    expect(claimCalls).toBe(4)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(claimCalls).toBe(4)
  })

  it.each([true, false])('immediately reconciles on legacy Host after call A ends and retries transient error within 30s TTL (keepIM=%s, R3-002)', async keepIM => {
    const scope = 'test:42'
    const broker = new ArkmeOutgoingCallBroker()
    cleanups.push(() => broker.dispose())
    const receiverPrep = { accountUserId: 42, bootstrap: { sdkAppId: 123, userId: 'me', userSig: 'sig', nickName: '我', avatar: '', outgoingOnly: false } }
    const makePrepare = (callRequestId: string, sourceRef: string) => ({
      callRequestId, displayName: sourceRef, bootstrap: { ...receiverPrep.bootstrap, outgoingOnly: true },
      call: { roomId: `room-${callRequestId}`, mediaType: 'audio', calleeAccounts: ['peer'], calleeName: sourceRef, calleeAvatar: '', callerName: '我', callerAvatar: '', timeoutSec: 30, userData: '{}',
        offlinePushInfo: { title: '我', description: '语音邀请', extension: '{}', ignoreIOSBadge: true, iOSPushType: 1 } },
    })
    let failNextPostAClaim = true
    let postAClaims = 0
    let callAActive = false
    const api = vi.fn(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'calls.receiver.prepare') return structuredClone(receiverPrep)
      if (operation === 'calls.outgoing.prepare') return makePrepare(String(params?.callRequestId), String(params?.sourceRef))
      if (operation === 'calls.outgoing.intent.claim') {
        if (callAActive) {
          postAClaims += 1
          if (failNextPostAClaim) {
            failNextPostAClaim = false
            throw new Error('transient claim error after call A')
          }
        }
        return broker.claim(42)
      }
      if (operation === 'calls.outgoing.intent.resolve' && params?.status === 'calling') {
        broker.resolveIntent({
          userId: 42,
          intentId: String(params.intentId),
          claimToken: String(params.claimToken),
          outcome: { status: 'calling' },
        })
      }
      return undefined
    })
    const controller = new OutgoingCallUiController()
    const runtime = new OutgoingCallRuntime({ api, controller })
    cleanups.push(() => runtime.dispose())
    // Legacy Host: never announces outgoingCallIntentEvents (isConnected stays false).
    runtime.configureReceiver(42, scope)
    runtime.mount()
    await flushMicrotasks()
    runtime.attachFrame({ contentWindow: { __JOTMO_DESKTOP_CALL_HOST__: { onHostMessage: vi.fn() } } } as unknown as HTMLIFrameElement)
    runtime.handleBridgeMessage({ type: 'ready' })
    await flushMicrotasks()

    // Reach 5s steady-state backoff on legacy Host.
    await vi.advanceTimersByTimeAsync(12_000)
    await flushMicrotasks()

    // Call A runs and ends; intent B is queued while A is busy.
    controller.request({ sourceRef: 'call-A', displayName: 'A', mediaType: 'audio' })
    await flushMicrotasks()
    const callB = broker.request({ userId: 42, sourceRef: 'call-B', displayName: 'B', mediaType: 'audio' })
    callB.catch(() => undefined)
    callAActive = true
    if (!keepIM) runtime.handleBridgeMessage({ type: 'media_tainted', reason: 'force_rebuild' })
    runtime.handleBridgeMessage({ type: 'end' })

    // Finishing A fires at 650ms and triggers immediate claim (no waiting for 5s fallback) -> transient failure.
    await vi.advanceTimersByTimeAsync(650)
    await flushMicrotasks()
    expect(postAClaims).toBe(1)

    // Short 1s retry succeeds well inside 30s TTL and dials B!
    await vi.advanceTimersByTimeAsync(999)
    expect(postAClaims).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(postAClaims).toBe(2)
    expect(api).toHaveBeenCalledWith('calls.outgoing.prepare', expect.objectContaining({ sourceRef: 'call-B' }))
    runtime.handleBridgeMessage({ type: 'calling' })
    await flushMicrotasks()
    await expect(callB).resolves.toMatchObject({ status: 'calling', displayName: 'B' })
  })
})
