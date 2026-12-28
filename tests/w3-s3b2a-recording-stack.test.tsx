import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memo, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const clientMocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  authSnapshot: {
    status: 'authenticated' as const,
    environment: 'test' as const,
    userId: 42,
    busy: false,
    config: { recordingWorkbenchEnabled: true, mediaPath: '/arkme-self/api/media' },
    auth: { status: 'authenticated' as const, environment: 'test' as const, userId: 42 },
  },
}))

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: clientMocks.callArkme,
}))

vi.mock('../src/client/auth-store.js', async original => {
  const mod = await original<typeof import('../src/client/auth-store.js')>()
  return {
    ...mod,
    arkmeAuthStore: {
      ...mod.arkmeAuthStore,
      subscribe: () => () => undefined,
      getSnapshot: () => clientMocks.authSnapshot,
    },
  }
})

import { ArkmeRecordingSurface, PlaybackSubscribedRecordingTranscriptRow } from '../src/client/ArkmeRecordingSurface.js'
import { RecordingComparisonMenu } from '../src/client/recordings/RecordingComparisonMenu.js'
import { downloadRecordingText } from '../src/client/recordings/recording-surface-export.js'
import { useRecordingDayPolling } from '../src/client/recordings/useRecordingDayPolling.js'
import type { RecordingPlaybackPositionStore } from '../src/client/recordings/useRecordingPlayback.js'
import type { ArkmeConfig, ArkmeSessionStore } from '../src/keychain-store.js'
import { RecordingCacheStore, recordingDayCacheKey } from '../src/recording-cache-store.js'
import type { RecordingImportGateway } from '../src/recording-import-coordinator.js'
import type { RecordingImportOwnerGateway, RecordingImportSource } from '../src/recording-import-contract.js'
import { recordingZonedWindow } from '../src/recording-time.js'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ArkmePluginError, ServiceRuntime } from '../src/services/service.js'
import { ArkmeStateStore } from '../src/state-store.js'
import type { ArkmeRecordingDay, ArkmeRecordingWorkbenchItem } from '../src/types.js'

function makeConfig(fileStateDirectory: string): ArkmeConfig {
  return {
    environment: 'test',
    apiBaseUrl: 'https://example.invalid',
    wsBaseUrl: 'wss://example.invalid',
    fileStateDirectory,
    recordingWorkbenchEnabled: true,
  } as unknown as ArkmeConfig
}

function makeDeps(overrides: {
  source?: Partial<RecordingImportSource>
  ownerGateway?: Partial<RecordingImportOwnerGateway>
  gateway?: Partial<RecordingImportGateway>
} = {}): RecordingServiceDependencies {
  const source: RecordingImportSource = {
    async list() { return [] },
    async inspect() {
      return {
        fileName: 'dup.wav',
        mimeType: 'audio/wav',
        fileSize: 16_044,
        sha256: 'a'.repeat(64),
        durationMillis: 1_000,
      }
    },
    async prepare() {
      return {
        sourceHandle: 'handle-dup-1',
        fileName: 'dup.wav',
        mimeType: 'audio/wav',
        fileSize: 16_044,
        sha256: 'a'.repeat(64),
        durationMillis: 1_000,
        startAtMillis: 1_725_000_000_000,
        endAtMillis: 1_725_000_001_000,
      }
    },
    async readChunk() { return new Uint8Array() },
    async discard() {},
    ...overrides.source,
  } as unknown as RecordingImportSource

  const ownerGateway: RecordingImportOwnerGateway = {
    async listOwnerTasks() { return { tasks: [], hasMore: false } },
    async loadOwnerSession({ sessionId }) {
      const start = new Date(2026, 5, 15, 10, 0, 0).getTime()
      return {
        sessionId,
        ownership: 'self',
        fileName: 'owner.wav',
        fileSize: 16_044,
        parsedSize: 16_044,
        durationMillis: 60_000,
        startAtMillis: start,
        endAtMillis: start + 60_000,
        createdAtMillis: start,
        updatedAtMillis: start,
        hasFinishedUpload: true,
      }
    },
    async updateOwnerSessionStart() {},
    async updateOwnerSessionOwnership() {},
    async deleteOwnerSession() {},
    ...overrides.ownerGateway,
  }

  const gateway: RecordingImportGateway = {
    async checkExisting() { return { exists: false } },
    async uploadChunk() { throw new Error('unused') },
    async finalize() { throw new Error('unused') },
    ...overrides.gateway,
  } as unknown as RecordingImportGateway

  return {
    recordingImportGateway: gateway,
    recordingImportOwnerGateway: ownerGateway,
    recordingImportSource: source,
    forwardGateway: {
      async capabilities() { return { recordTargetsSupported: false } },
      async forward() { throw new Error('unused') },
    },
  }
}

function makeDay(dateStamp: number, viewRef: string): ArkmeRecordingDay {
  return {
    dateStamp,
    coverage: { state: 'ready', intervals: [] },
    totalDurationMillis: 60_000,
    transcript: {
      dateStamp,
      transcriptSource: 'system',
      viewRef,
      nextCursor: '',
      state: 'ready',
      items: [],
      message: '',
      totalDurationMillis: 60_000,
      processingCount: 0,
    },
    summary: { state: 'empty', items: [], message: '' },
    timeline: { state: 'empty', items: [], message: '' },
  }
}

function makeItem(id: string, start: number, end: number): ArkmeRecordingWorkbenchItem {
  return {
    itemId: id,
    itemRef: `ref-${id}`,
    transcriptSource: 'system',
    sessionKey: `sess-${id}`,
    startAtMillis: start,
    endAtMillis: end,
    speakerNumber: 1,
    speakerKey: 'speaker:1',
    speakerColorIndex: 0,
    speakerLabel: 'Speaker 1',
    canBindSpeaker: true,
    isSelf: false,
    isBackground: false,
    text: `text ${id}`,
    textStartOffset: 0,
    textEndOffset: 6,
    textTotalLength: 6,
  }
}

describe('w3-s3b2a recording stack regressions', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clientMocks.callArkme.mockReset()
  })

  it('discards staged sourceHandle when acceptRecordingImport hits duplicate-file-name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b2a-dup-'))
    const store = new ArkmeStateStore(root)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const discard = vi.fn(async () => undefined)
    vi.spyOn(store, 'admitRecordingImportJob').mockResolvedValue({ kind: 'duplicate-file-name' })
    const service = new RecordingService(
      new ServiceRuntime(makeConfig(root), sessions, store),
      makeDeps({ source: { discard } }),
    )
    try {
      await expect(service.acceptRecordingImport('handle-dup-1', {
        fileName: 'dup.wav',
        mimeType: 'audio/wav',
        fileSize: 16_044,
        sha256: 'a'.repeat(64),
        startAtMillis: new Date(2026, 5, 15, 10, 0, 0).getTime(),
        belongUserId: 42,
      }, 42)).rejects.toMatchObject({ code: 'recording-import-duplicate-in-progress' })
      expect(discard).toHaveBeenCalledTimes(1)
      expect(discard).toHaveBeenCalledWith('handle-dup-1')
    } finally {
      service.dispose()
    }
  })

  it('invalidates cross-timezone cached snapshots after simulated restart on delete and move without stale echo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b2a-cache-tz-'))
    const store = new ArkmeStateStore(root)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const shanghaiTarget = recordingZonedWindow('2026-06-15', 'Asia/Shanghai')
    const shanghaiPlus1 = recordingZonedWindow('2026-06-16', 'Asia/Shanghai')
    const shanghaiPlus3 = recordingZonedWindow('2026-06-18', 'Asia/Shanghai')
    const localDay = new Date(2026, 5, 5, 0, 0, 0).getTime()

    const writeSnapshots = (suffix: string) => {
      const cacheWriter = new RecordingCacheStore(root)
      for (const [dateStamp, window, viewRef] of [
        [shanghaiTarget.dateStamp, shanghaiTarget, `v-sh15-${suffix}`],
        [shanghaiPlus1.dateStamp, shanghaiPlus1, `v-sh16-${suffix}`],
        [shanghaiPlus3.dateStamp, shanghaiPlus3, `v-sh18-${suffix}`],
        [localDay, undefined, `v-local-${suffix}`],
      ] as const) {
        const day = makeDay(dateStamp, viewRef)
        const key = recordingDayCacheKey(dateStamp, window)
        cacheWriter.writeDayPart('test', 42, key, dateStamp, {
          dateStamp,
          totalDurationMillis: 60_000,
          transcript: day.transcript,
        })
        cacheWriter.writeDayOverview('test', 42, key, dateStamp, viewRef, { viewRef, items: [] })
      }
      cacheWriter.dispose()
    }

    const loadOwnerSession = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      sessionId,
      ownership: 'self' as const,
      fileName: 'move.wav',
      fileSize: 16_044,
      parsedSize: 16_044,
      durationMillis: 60_000,
      startAtMillis: shanghaiTarget.dateStamp + 10 * 3600_000,
      endAtMillis: shanghaiTarget.dateStamp + 10 * 3600_000 + 60_000,
      createdAtMillis: shanghaiTarget.dateStamp + 10 * 3600_000,
      updatedAtMillis: shanghaiTarget.dateStamp + 10 * 3600_000,
      hasFinishedUpload: true,
    }))
    const listOwnerTasks = vi.fn(async () => ({
      tasks: [{
        session: await loadOwnerSession({ sessionId: 'sess-tz' }),
        processingCompleted: true,
      }],
      hasMore: false,
    }))

    // 1) Write Shanghai-zoned + local snapshots, close cache to simulate Host restart, then delete session.
    writeSnapshots('del')
    const serviceAfterRestartDelete = new RecordingService(
      new ServiceRuntime(makeConfig(root), sessions, store),
      makeDeps({ ownerGateway: { listOwnerTasks, loadOwnerSession } }),
    )
    try {
      const list = await serviceAfterRestartDelete.recordingImportList()
      const sessionRef = list.items.find(item => item.kind === 'owner')?.sessionRef
      expect(sessionRef).toBeTruthy()
      loadOwnerSession.mockClear()
      expect((await serviceAfterRestartDelete.readCachedRecordingDay(shanghaiTarget.dateStamp, shanghaiTarget))?.day.transcript.viewRef).toBe('v-sh15-del')

      await serviceAfterRestartDelete.deleteRecordingImportSession(sessionRef!)
      expect(loadOwnerSession).not.toHaveBeenCalled()
      await expect(serviceAfterRestartDelete.readCachedRecordingDay(shanghaiTarget.dateStamp, shanghaiTarget)).resolves.toBeNull()
      await expect(serviceAfterRestartDelete.readCachedRecordingDay(shanghaiPlus1.dateStamp, shanghaiPlus1)).resolves.toBeNull()
      await expect(serviceAfterRestartDelete.readCachedRecordingDay(shanghaiPlus3.dateStamp, shanghaiPlus3)).resolves.toBeNull()
      await expect(serviceAfterRestartDelete.readCachedRecordingDay(localDay)).resolves.toBeNull()
    } finally {
      serviceAfterRestartDelete.dispose()
    }

    // 2) Re-seed snapshots, simulate second Host restart, then move session and verify all touched days (incl. +3d recompute) are cleared.
    writeSnapshots('move')
    const serviceAfterRestartMove = new RecordingService(
      new ServiceRuntime(makeConfig(root), sessions, store),
      makeDeps({ ownerGateway: { listOwnerTasks, loadOwnerSession } }),
    )
    try {
      const list = await serviceAfterRestartMove.recordingImportList()
      const sessionRef = list.items.find(item => item.kind === 'owner')?.sessionRef
      expect(sessionRef).toBeTruthy()
      await serviceAfterRestartMove.updateRecordingImportSessionStart(sessionRef!, shanghaiPlus1.dateStamp + 11 * 3600_000)
      await expect(serviceAfterRestartMove.readCachedRecordingDay(shanghaiTarget.dateStamp, shanghaiTarget)).resolves.toBeNull()
      await expect(serviceAfterRestartMove.readCachedRecordingDay(shanghaiPlus1.dateStamp, shanghaiPlus1)).resolves.toBeNull()
      await expect(serviceAfterRestartMove.readCachedRecordingDay(shanghaiPlus3.dateStamp, shanghaiPlus3)).resolves.toBeNull()
      await expect(serviceAfterRestartMove.readCachedRecordingDay(localDay)).resolves.toBeNull()

      serviceAfterRestartMove.clearAccountState()
      expect(serviceAfterRestartMove.hasActiveRecordingImports()).toBe(false)
    } finally {
      serviceAfterRestartMove.dispose()
    }
  })

  it('keeps authorize() flush against deleteOwnerSession with zero get-session-by-id pre-reads and isolates 503s', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b2a-del-auth-'))
    const store = new ArkmeStateStore(root)
    let activeUserId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: activeUserId, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const callOrder: string[] = []
    const loadOwnerSession = vi.fn(async () => {
      callOrder.push('loadOwnerSession')
      throw new ArkmePluginError('upstream-503', 'Service Unavailable', true, 503)
    })
    const deleteOwnerSession = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      callOrder.push(`delete:${sessionId}`)
    })
    const updateOwnerSessionOwnership = vi.fn(async () => {
      callOrder.push('ownership')
    })
    const runtime = new ServiceRuntime(makeConfig(root), sessions, store)
    const audioPost = vi.spyOn(runtime, 'authenticatedAudioPost').mockImplementation(async (path: string) => {
      callOrder.push(`post:${path}`)
      return {}
    })
    const service = new RecordingService(
      runtime,
      makeDeps({
        ownerGateway: {
          listOwnerTasks: async () => ({
            tasks: [{
              session: {
                sessionId: 'sess-1',
                ownership: 'self',
                fileName: 'a.wav',
                fileSize: 16_044,
                parsedSize: 16_044,
                durationMillis: 60_000,
                startAtMillis: Date.UTC(2026, 5, 15, 10),
                endAtMillis: Date.UTC(2026, 5, 15, 10, 1),
                createdAtMillis: Date.UTC(2026, 5, 15, 10),
                updatedAtMillis: Date.UTC(2026, 5, 15, 10),
                hasFinishedUpload: true,
              },
              processingCompleted: true,
            }],
            hasMore: false,
          }),
          loadOwnerSession,
          deleteOwnerSession,
          updateOwnerSessionOwnership,
        },
      }),
    )
    try {
      const list = await service.recordingImportList()
      const sessionRef = list.items.find(item => item.kind === 'owner')?.sessionRef
      expect(sessionRef).toBeTruthy()

      // Revoked authorization must block delete without calling deleteOwnerSession or loadOwnerSession.
      await expect(service.deleteRecordingImportSession(sessionRef!, undefined, async () => {
        callOrder.push('authorize-revoked')
        throw new ArkmePluginError('auth-revoked', '授权已失效', false, 403)
      })).rejects.toMatchObject({ code: 'auth-revoked' })
      expect(deleteOwnerSession).not.toHaveBeenCalled()
      expect(loadOwnerSession).not.toHaveBeenCalled()

      // Batch deletions call authorize() immediately before deleteOwnerSession with zero get-session-by-id 503 hits.
      callOrder.length = 0
      for (const id of ['b1', 'b2', 'b3', 'b4', 'b5']) {
        await service.deleteRecordingFromConfirmedSelection(id, 'test:42', async () => {
          callOrder.push(`authorize:${id}`)
        })
      }
      expect(callOrder).toEqual([
        'authorize:b1', 'delete:b1',
        'authorize:b2', 'delete:b2',
        'authorize:b3', 'delete:b3',
        'authorize:b4', 'delete:b4',
        'authorize:b5', 'delete:b5',
      ])
      expect(loadOwnerSession).not.toHaveBeenCalled()

      // Reassign and retry succeed with zero loadOwnerSession reads even when get-session-by-id returns 503.
      await service.updateRecordingImportSessionOwnership(sessionRef!, 'other')
      await service.retryRecordingTranscription(sessionRef!)
      expect(loadOwnerSession).not.toHaveBeenCalled()
      expect(updateOwnerSessionOwnership).toHaveBeenCalledTimes(1)
      expect(audioPost).toHaveBeenCalledWith(
        '/api/v1/audio/retry-transcription',
        { session_id: 'sess-1' },
        expect.objectContaining({ userId: 42 }),
        undefined,
        { lane: 'write', bypassCache: true },
      )

      // Account switch during local mutation-safety check must abort retry before sending the write POST.
      audioPost.mockClear()
      vi.spyOn(store, 'listRecordingImportJobs').mockImplementationOnce(async () => {
        activeUserId = 99
        return []
      })
      await expect(service.retryRecordingTranscription(sessionRef!)).rejects.toMatchObject({ code: 'recording-ref-account-mismatch' })
      expect(audioPost).not.toHaveBeenCalled()
    } finally {
      service.dispose()
    }
  })

  it('aborts pending comparison request immediately on workbench unmount and on calendar date switch', async () => {
    const origWindow = globalThis.window
    const origDocument = globalThis.document
    const stubWindow = { addEventListener() {}, removeEventListener() {}, innerWidth: 1440, location: { href: 'http://localhost/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } }
    const stubDocument = { hidden: false, visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, createElement: () => ({ setAttribute() {}, removeAttribute() {}, click() {} }) }
    vi.stubGlobal('window', stubWindow)
    vi.stubGlobal('document', stubDocument)
    try {
      const signals: AbortSignal[] = []
      clientMocks.callArkme.mockImplementation(async (operation: string, params: Record<string, unknown>, signal?: AbortSignal) => {
        if (operation === 'recordings.cache.surface-state') return null
        if (operation === 'recordings.cache.calendar') return null
        if (operation === 'recordings.calendar') return { days: [] }
        if (operation === 'recordings.cache.read') return null
        if (operation === 'recordings.summary-model-config') return { effectiveRouteKey: '', options: [] }
        if (operation === 'recordings.strategies') {
          return params.action === 'recordings'
            ? { items: [{ sessionRef: 'owned' }] }
            : { items: [{ sourceRef: 'source', fileName: 'history.wav', startAtMillis: params.startAtMillis, availability: { strategy: 'available', doubao: 'available' } }] }
        }
        if (operation === 'recordings.compare') {
          if (signal) signals.push(signal)
          return await new Promise(() => {})
        }
        if (operation === 'recordings.day') {
          const stamp = Number(params.dateStamp ?? 0)
          return makeDay(stamp, 'v1')
        }
        return {}
      })

      // 1) Unmount aborts the in-flight comparison immediately.
      let renderer!: ReactTestRenderer
      await act(async () => { renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />) })
      await act(async () => { renderer.root.findByType(RecordingComparisonMenu).props.onDoubao() })
      expect(signals).toHaveLength(1)
      expect(signals[0]!.aborted).toBe(false)
      await act(async () => { renderer.unmount() })
      expect(signals[0]!.aborted).toBe(true)

      // 2) Switching calendar date aborts the in-flight comparison immediately.
      await act(async () => { renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />) })
      await act(async () => { renderer.root.findByType(RecordingComparisonMenu).props.onDoubao() })
      expect(signals).toHaveLength(2)
      expect(signals[1]!.aborted).toBe(false)
      const today = new Date()
      const targetDay = today.getDate() === 1 ? 2 : 1
      const dayButton = renderer.root.findAllByType('button').find(node =>
        String(node.props['aria-label'] ?? '').includes(`${today.getMonth() + 1}月${targetDay}日`),
      )
      expect(dayButton).toBeDefined()
      await act(async () => { dayButton!.props.onClick() })
      expect(signals[1]!.aborted).toBe(true)
      await act(async () => { renderer.unmount() })
    } finally {
      vi.stubGlobal('window', origWindow)
      vi.stubGlobal('document', origDocument)
    }
  })

  it('dispatches surface-state, calendar, and primary day requests before model config on cold start', async () => {
    const origWindow = globalThis.window
    const origDocument = globalThis.document
    const origAuth = clientMocks.authSnapshot
    clientMocks.authSnapshot = {
      ...origAuth,
      userId: 777,
      auth: { ...origAuth.auth, userId: 777 },
    }
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, innerWidth: 1440, location: { href: 'http://localhost/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } })
    vi.stubGlobal('document', { hidden: false, visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, createElement: () => ({ setAttribute() {}, removeAttribute() {}, click() {} }) })
    try {
      const order: string[] = []
      clientMocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
        order.push(params?.part ? `${operation}:${String(params.part)}` : operation)
        if (operation === 'recordings.summary-model-config') {
          return await new Promise(() => {})
        }
        if (operation === 'recordings.cache.surface-state') return null
        if (operation === 'recordings.cache.calendar') return null
        if (operation === 'recordings.calendar') return { days: [] }
        if (operation === 'recordings.cache.read') return null
        if (operation === 'recordings.day') return makeDay(Number(params?.dateStamp ?? 0), 'v1')
        return {}
      })

      let renderer!: ReactTestRenderer
      await act(async () => {
        renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      })
      const modelIndex = order.indexOf('recordings.summary-model-config')
      expect(modelIndex).toBeGreaterThan(-1)
      for (const op of ['recordings.cache.surface-state', 'recordings.cache.calendar', 'recordings.cache.read', 'recordings.day:transcript']) {
        const idx = order.indexOf(op)
        expect(idx).toBeGreaterThan(-1)
        expect(idx).toBeLessThan(modelIndex)
      }
      await act(async () => { renderer.unmount() })
    } finally {
      clientMocks.authSnapshot = origAuth
      vi.stubGlobal('window', origWindow)
      vi.stubGlobal('document', origDocument)
    }
  })

  it('defers URL.revokeObjectURL during downloadRecordingText and skips empty exports', () => {
    vi.useFakeTimers()
    const createObjectURL = vi.fn(() => 'blob:arkme-test-url')
    const revokeObjectURL = vi.fn()
    const click = vi.fn()
    const origURL = globalThis.URL
    const origDocument = globalThis.document
    vi.stubGlobal('URL', Object.assign(function URL() {}, origURL, { createObjectURL, revokeObjectURL }))
    vi.stubGlobal('document', { createElement: () => ({ href: '', download: '', click }) })
    try {
      expect(downloadRecordingText('', 'empty.txt')).toBe(false)
      expect(createObjectURL).not.toHaveBeenCalled()

      expect(downloadRecordingText('hello transcript', 'ok.txt')).toBe(true)
      expect(click).toHaveBeenCalledTimes(1)
      expect(revokeObjectURL).not.toHaveBeenCalled()

      vi.advanceTimersByTime(59_999)
      expect(revokeObjectURL).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(revokeObjectURL).toHaveBeenCalledTimes(1)
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:arkme-test-url')
    } finally {
      vi.stubGlobal('URL', origURL)
      vi.stubGlobal('document', origDocument)
    }
  })

  it('isolates 4Hz playhead ticks inside PlaybackSubscribedRecordingTranscriptRow without re-rendering host or untouched rows', async () => {
    let position: number | undefined
    const listeners = new Set<() => void>()
    const store: RecordingPlaybackPositionStore = {
      getSnapshot: () => position,
      subscribe: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    const emit = (next: number) => {
      position = next
      for (const listener of [...listeners]) listener()
    }
    const items = [
      makeItem('row-0', 0, 1_000),
      makeItem('row-1', 1_000, 2_000),
      makeItem('row-2', 2_000, 3_000),
    ]
    let hostRenders = 0
    const noop = () => undefined
    const Host = memo(function Host() {
      hostRenders += 1
      return <ul>{items.map(item => <PlaybackSubscribedRecordingTranscriptRow
        key={item.itemId}
        positionStore={store}
        baseSelected={false}
        item={item}
        onEditSpeaker={noop}
        onSelect={noop}
      />)}</ul>
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<Host />)
    })
    expect(hostRenders).toBe(1)

    for (const ms of [100, 350, 600, 850, 1100, 1350, 1600, 1850]) {
      await act(async () => { emit(ms) })
    }
    expect(hostRenders).toBe(1)
    const rows = renderer.root.findAllByType('li')
    expect(String(rows[0]!.props.style?.background ?? '')).not.toContain('--dsw-specific-input-major')
    expect(String(rows[1]!.props.style?.background ?? '')).toContain('--dsw-specific-input-major')
    expect(String(rows[2]!.props.style?.background ?? '')).not.toContain('--dsw-specific-input-major')
    await act(async () => { renderer.unmount() })
  })

  it('backs off staleSyncOwnsTranscript polling instead of spinning at 1500ms forever', async () => {
    vi.useFakeTimers()
    const scheduled: number[] = []
    const origSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      scheduled.push(Number(ms ?? 0))
      return origSetTimeout(fn, ms)
    }) as typeof setTimeout)

    const day = makeDay(1_725_000_000_000, 'v1')
    function Probe() {
      const dayRef = useRef<ArkmeRecordingDay | undefined>(day)
      const readPartsRef = useRef(undefined)
      const dayScopeRef = useRef('scope-1')
      const dayReadRevisionRef = useRef(0)
      const speakerMutationRevisionRef = useRef(0)
      const pendingStaleOverviewSyncRef = useRef({ scope: 'scope-1', token: 99 })
      const overviewProvisionalRef = useRef(false)
      const originSpeakerSyncRef = useRef({})
      useRecordingDayPolling({
        active: true,
        dayLoaded: true,
        dayScope: 'scope-1',
        currentDayScopeRef: dayScopeRef,
        dateStamp: day.dateStamp,
        dayWindow: undefined,
        awaitingCoverageSync: false,
        awaitingAsrInputMetrics: false,
        dayNeedsRefresh: true,
        coverageProcessing: false,
        watchOwnsTranscriptDiscovery: true,
        pagesUpdating: false,
        filteredPagesUpdating: false,
        hasProvisionalSpeakers: false,
        originFilterLoading: false,
        notificationWindow: undefined,
        targetSummaryVersionId: undefined,
        targetTimelineVersionId: undefined,
        dayRef,
        readPartsRef,
        dayReadRevisionRef,
        speakerMutationRevisionRef,
        pendingStaleOverviewSyncRef,
        overviewProvisionalRef,
        originSpeakerSyncRef,
        refreshTranscriptPages: async () => undefined,
        retryOriginFilter: () => undefined,
        publishDayPart: () => undefined,
        setDay: () => undefined,
        setDayRefreshError: () => undefined,
        setSummaryVersionId: () => undefined,
        setTimelineVersionId: () => undefined,
        recordingRefreshRevision: 0,
        fileRefreshRevision: 0,
        dayRetryRevision: 0,
        dayViewRef: 'v1',
      })
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<Probe />) })
    for (let i = 0; i < 12; i++) {
      await act(async () => { vi.runOnlyPendingTimers() })
    }
    expect(scheduled.slice(0, 10).every(ms => ms === 1500)).toBe(true)
    expect(scheduled.slice(10).some(ms => ms >= 3000)).toBe(true)
    await act(async () => { renderer.unmount() })
  })
})
