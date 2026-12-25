import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memo, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlaybackSubscribedRecordingTranscriptRow } from '../src/client/ArkmeRecordingSurface.js'
import { downloadRecordingText } from '../src/client/recordings/recording-surface-export.js'
import { useRecordingDayPolling } from '../src/client/recordings/useRecordingDayPolling.js'
import type { RecordingPlaybackPositionStore } from '../src/client/recordings/useRecordingPlayback.js'
import type { ArkmeConfig, ArkmeSessionStore } from '../src/keychain-store.js'
import { RecordingCacheStore, recordingDayCacheKey } from '../src/recording-cache-store.js'
import type { RecordingImportGateway } from '../src/recording-import-coordinator.js'
import type { RecordingImportOwnerGateway, RecordingImportSource } from '../src/recording-import-contract.js'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ServiceRuntime } from '../src/services/service.js'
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

  it('invalidates only touched days on single-session mutations while keeping unrelated cached days warm', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b2a-cache-'))
    const store = new ArkmeStateStore(root)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {},
      async delete() {},
    }
    const oldDay = new Date(2026, 5, 15, 0, 0, 0).getTime()
    const newDay = new Date(2026, 5, 16, 0, 0, 0).getTime()
    const unrelatedDay = new Date(2026, 5, 5, 0, 0, 0).getTime()

    const cacheWriter = new RecordingCacheStore(root)
    for (const [stamp, viewRef] of [[oldDay, 'v-old'], [newDay, 'v-new'], [unrelatedDay, 'v-keep']] as const) {
      const day = makeDay(stamp, viewRef)
      cacheWriter.writeDayPart('test', 42, recordingDayCacheKey(stamp), stamp, {
        dateStamp: stamp,
        totalDurationMillis: 60_000,
        transcript: day.transcript,
      })
      cacheWriter.writeDayOverview('test', 42, recordingDayCacheKey(stamp), stamp, viewRef, {
        viewRef,
        items: [],
      })
    }
    cacheWriter.dispose()

    const ownerGateway: Partial<RecordingImportOwnerGateway> = {
      async listOwnerTasks() {
        return {
          tasks: [{
            session: {
              sessionId: 'sess-move',
              ownership: 'self',
              fileName: 'move.wav',
              fileSize: 16_044,
              parsedSize: 16_044,
              durationMillis: 60_000,
              startAtMillis: oldDay + 10 * 3600_000,
              endAtMillis: oldDay + 10 * 3600_000 + 60_000,
              createdAtMillis: oldDay + 10 * 3600_000,
              updatedAtMillis: oldDay + 10 * 3600_000,
              hasFinishedUpload: true,
            },
            processingCompleted: true,
          }],
          hasMore: false,
        }
      },
      async loadOwnerSession({ sessionId }) {
        return {
          sessionId,
          ownership: 'self',
          fileName: 'move.wav',
          fileSize: 16_044,
          parsedSize: 16_044,
          durationMillis: 60_000,
          startAtMillis: oldDay + 10 * 3600_000,
          endAtMillis: oldDay + 10 * 3600_000 + 60_000,
          createdAtMillis: oldDay + 10 * 3600_000,
          updatedAtMillis: oldDay + 10 * 3600_000,
          hasFinishedUpload: true,
        }
      },
      async updateOwnerSessionStart() {},
    }

    const service = new RecordingService(
      new ServiceRuntime(makeConfig(root), sessions, store),
      makeDeps({ ownerGateway }),
    )
    try {
      const before = await service.readCachedRecordingDay(unrelatedDay)
      expect(before?.day.transcript.viewRef).toBe('v-keep')
      const list = await service.recordingImportList()
      const sessionRef = list.items.find(item => item.kind === 'owner')?.sessionRef
      expect(sessionRef).toBeTruthy()
      await service.updateRecordingImportSessionStart(sessionRef!, newDay + 11 * 3600_000)

      await expect(service.readCachedRecordingDay(oldDay)).resolves.toBeNull()
      await expect(service.readCachedRecordingDay(newDay)).resolves.toBeNull()
      const kept = await service.readCachedRecordingDay(unrelatedDay)
      expect(kept?.day.transcript.viewRef).toBe('v-keep')

      // Account reset & dispose must be safe and clear retry state idempotently.
      service.clearAccountState()
      expect(service.hasActiveRecordingImports()).toBe(false)
    } finally {
      service.dispose()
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

    // 12 rapid 4Hz ticks across rows 0 -> 1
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
