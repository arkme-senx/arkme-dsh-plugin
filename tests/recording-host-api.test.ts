import { once } from 'node:events'
import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { ArkmeService } from '../src/arkme-service.js'
import { createArkmeHostApi, dispatchArkmeHostOperation } from '../src/host-api.js'

describe('recording UI-only host operations', () => {
  it('passes the read scope and cancellation to the context owner', async () => {
    const recordingTranscriptContext = vi.fn(async () => ({ items: [], revisions: {} }))
    const service = { recordingTranscriptContext } as unknown as ArkmeService
    const { signal } = new AbortController()
    await dispatchArkmeHostOperation(service, 'recordings.transcript.context', {
      dateStamp: 100, startAtMillis: 200, endAtMillis: 300,
    }, undefined, undefined, undefined, undefined, signal)
    expect(recordingTranscriptContext).toHaveBeenCalledWith(100, 200, 300, signal)
  })

  it('dispatches a cancellable exact location and rejects malformed supplied versions', async () => {
    const locateRecordingTranscript = vi.fn(async () => null)
    const service = { locateRecordingTranscript } as unknown as ArkmeService
    const { signal } = new AbortController()
    const params = { dateStamp: 100, startAtMillis: 200, identityHash: 'a'.repeat(64), version: 'original' }
    await dispatchArkmeHostOperation(service, 'recordings.transcript.locate', params, undefined, undefined, undefined, undefined, signal)
    expect(locateRecordingTranscript).toHaveBeenCalledWith(100, 200, params.identityHash, 'original', signal)
    for (const version of ['', 123, null]) {
      await expect(dispatchArkmeHostOperation(service, 'recordings.transcript.locate', { ...params, version }))
        .rejects.toMatchObject({ code: 'recording-location-input-invalid' })
    }
    expect(locateRecordingTranscript).toHaveBeenCalledOnce()
  })

  it('dispatches only an explicitly selected day part and rejects invalid selectors', async () => {
    const recordingDayPart = vi.fn(async () => ({ dateStamp: 10 })), recordingDay = vi.fn()
    const service = { recordingDayPart, recordingDay } as unknown as ArkmeService
    const controller = new AbortController()
    for (const part of ['transcript', 'coverage', 'metrics', 'summary', 'timeline']) {
      await dispatchArkmeHostOperation(service, 'recordings.day', { dateStamp: 10, part }, undefined, undefined, undefined, undefined, controller.signal)
      expect(recordingDayPart).toHaveBeenLastCalledWith(10, part, controller.signal, undefined)
    }
    for (const part of ['unknown', ['transcript'], 1]) await expect(dispatchArkmeHostOperation(service, 'recordings.day', { dateStamp: 10, part })).rejects.toMatchObject({ code: 'recording-day-part-invalid' })
    expect(recordingDay).not.toHaveBeenCalled()
    expect(recordingDayPart).toHaveBeenCalledTimes(5)
  })
  it('dispatches the native strategy snapshot with its account and cancellation signal', async () => {
    const registerRecordingImportStrategies = vi.fn(async () => {})
    const controller = new AbortController(), tasks = [{ taskId: 'opaque-task', strategy: 'system-sd-asr/v1' }]
    await dispatchArkmeHostOperation({ registerRecordingImportStrategies } as unknown as ArkmeService,
      'recordings.import.strategies.register', { tasks, expectedUserId: 42 }, undefined, undefined, undefined, undefined, controller.signal)
    expect(registerRecordingImportStrategies).toHaveBeenCalledWith(tasks, 42, controller.signal)
  })
  it('routes the public page through the same owner and rejects a source/cursor type mismatch', async () => {
    const recordingTranscriptPage = vi.fn(async () => ({ items: [], nextCursor: '', viewRef: 'opaque' }))
    const service = { recordingTranscriptPage } as unknown as ArkmeService
    const controller = new AbortController()
    await dispatchArkmeHostOperation(service, 'recordings.transcript.page', { dateStamp: 100, source: 'doubao', cursor: 'sealed' }, undefined, undefined, undefined, undefined, controller.signal)
    expect(recordingTranscriptPage).toHaveBeenCalledWith(100, { source: 'doubao', cursor: 'sealed', signal: controller.signal })
    for (const bad of [{ source: 'primary' }, { cursor: 123 }]) {
      await expect(dispatchArkmeHostOperation(service, 'recordings.transcript.page', { dateStamp: 100, ...bad })).rejects.toMatchObject({ code: 'recording-page-input-invalid' })
    }
    expect(recordingTranscriptPage).toHaveBeenCalledTimes(1)
  })

  it('does not silently drop malformed selectors from a recording forward command', async () => {
    const forwardRecording = vi.fn()
    await expect(dispatchArkmeHostOperation({ forwardRecording } as unknown as ArkmeService, 'recordings.forward', {
      itemRefs: ['valid-ref', 42], targetSourceRef: 'target', requestId: 'request', recordUid: 'record', sendAtMillis: 10,
    })).rejects.toMatchObject({ code: 'recording-forward-selection-invalid' })
    expect(forwardRecording).not.toHaveBeenCalled()
  })

  it('dispatches calendar, day, and owner-backed generation operations without adding public SDK methods', async () => {
    const recordingCalendar = vi.fn(async () => ({ fromStamp: 10, toStamp: 20, days: [] }))
    const recordingDay = vi.fn(async () => ({ dateStamp: 10, totalDurationMillis: 0 }))
    const recordingSummaryModelConfig = vi.fn(async () => ({ options: [] }))
    const setRecordingSummaryModelRoute = vi.fn(async () => ({ effectiveRouteKey: 'dashscope/glm-5' }))
    const generateRecordingProjection = vi.fn(async () => ({ state: 'processing', items: [], message: '内容仍在生成' }))
    const service = {
      recordingCalendar, recordingDay, recordingSummaryModelConfig,
      setRecordingSummaryModelRoute, generateRecordingProjection,
    } as unknown as ArkmeService

    const controller = new AbortController()
    await expect(dispatchArkmeHostOperation(service, 'recordings.calendar', {
      fromStamp: 10,
      toStamp: 20,
    }, undefined, undefined, undefined, undefined, controller.signal)).resolves.toMatchObject({ fromStamp: 10, toStamp: 20 })
    await expect(dispatchArkmeHostOperation(
      service, 'recordings.day', { dateStamp: 10 }, undefined, undefined, undefined, undefined, controller.signal,
    ))
      .resolves.toMatchObject({ dateStamp: 10 })
    await expect(dispatchArkmeHostOperation(
      service, 'recordings.summary-model-config', {},
      undefined, undefined, undefined, undefined, controller.signal,
    )).resolves.toMatchObject({ options: [] })
    await expect(dispatchArkmeHostOperation(
      service, 'recordings.summary-model-config.set', { routeKey: 'dashscope/glm-5' },
      undefined, undefined, undefined, undefined, controller.signal,
    )).resolves.toMatchObject({ effectiveRouteKey: 'dashscope/glm-5' })
    await expect(dispatchArkmeHostOperation(
      service, 'recordings.generate', { dateStamp: 10, kind: 'summary', routeKey: 'dashscope/glm-5' },
      undefined, undefined, undefined, undefined, controller.signal,
    )).resolves.toMatchObject({ state: 'processing' })

    expect(recordingCalendar).toHaveBeenCalledWith(10, 20, controller.signal)
    expect(recordingDay).toHaveBeenCalledWith(10, controller.signal)
    expect(recordingSummaryModelConfig).toHaveBeenCalledWith(controller.signal, 'summary')
    expect(setRecordingSummaryModelRoute).toHaveBeenCalledWith('dashscope/glm-5', controller.signal, 'summary')
    expect(generateRecordingProjection).toHaveBeenCalledWith(10, 'summary', 'dashscope/glm-5', controller.signal)
  })

  it('does not collapse a missing recording date into the valid Unix epoch', async () => {
    const recordingCalendar = vi.fn(async () => ({ days: [] }))
    const recordingDay = vi.fn(async () => ({ totalDurationMillis: 0 }))
    const service = { recordingCalendar, recordingDay } as unknown as ArkmeService

    await dispatchArkmeHostOperation(service, 'recordings.calendar', {})
    await dispatchArkmeHostOperation(service, 'recordings.day', {})

    expect(recordingCalendar).toHaveBeenCalledWith(Number.NaN, Number.NaN, undefined)
    expect(recordingDay).toHaveBeenCalledWith(Number.NaN, undefined)
  })

  it('rejects an unknown generation kind before reaching the Audio owner facade', async () => {
    const generateRecordingProjection = vi.fn()
    const service = { generateRecordingProjection } as unknown as ArkmeService

    await expect(dispatchArkmeHostOperation(service, 'recordings.generate', {
      dateStamp: 10, kind: 'transcript',
    })).rejects.toMatchObject({ code: 'recording-generation-kind-invalid' })
    expect(generateRecordingProjection).not.toHaveBeenCalled()
  })

  it('requires the active same-origin browser before generation mutations', async () => {
    const generateRecordingProjection = vi.fn()
    const setRecordingSummaryModelRoute = vi.fn()
    const server = createServer(createArkmeHostApi({
      generateRecordingProjection, setRecordingSummaryModelRoute,
    } as unknown as ArkmeService, {
      expectedPort: 3080,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    try {
      for (const body of [
        { operation: 'recordings.import.strategies.register', params: { expectedUserId: 42, tasks: [] } },
        { operation: 'recordings.generate', params: { dateStamp: 10, kind: 'summary' } },
        { operation: 'recordings.compare.start', params: { dateStamp: 10 } },
        { operation: 'recordings.forward', params: { itemRefs: ['opaque'] } },
        { operation: 'recordings.summary-model-config.set', params: { routeKey: 'dashscope/qwen3-max' } },
      ]) {
        const response = await fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        expect(response.status).toBe(403)
        await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-required' } })
      }
      expect(generateRecordingProjection).not.toHaveBeenCalled()
      expect(setRecordingSummaryModelRoute).not.toHaveBeenCalled()
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('dispatches only opaque recording import control operations', async () => {
    const recordingImportPreflight = vi.fn(async () => ({ duplicateFileNames: ['old.m4a'] }))
    const recordingImportList = vi.fn(async () => ({ items: [], owner: { state: 'available' as const } }))
    const recordingImportStatus = vi.fn(async () => ({ importRef: 'opaque', phase: 'uploading' }))
    const retryRecordingImport = vi.fn(async () => ({ importRef: 'opaque', phase: 'failed' }))
    const cancelRecordingImport = vi.fn(async () => ({ importRef: 'opaque', phase: 'cancelled' }))
    const recordingImportHistory = vi.fn(async () => ({ items: [], offset: 0, hasMore: false }))
    const updateRecordingImportSessionStart = vi.fn(async () => undefined)
    const updateRecordingImportSessionOwnership = vi.fn(async () => undefined)
    const deleteRecordingImportSession = vi.fn(async () => undefined)
    const service = {
      recordingImportPreflight, recordingImportList, recordingImportStatus, retryRecordingImport, cancelRecordingImport,
      recordingImportHistory, updateRecordingImportSessionStart, updateRecordingImportSessionOwnership,
      deleteRecordingImportSession,
    } as unknown as ArkmeService

    await dispatchArkmeHostOperation(service, 'recordings.import.preflight', { fileNames: ['new.m4a', 'old.m4a'] })
    await dispatchArkmeHostOperation(service, 'recordings.import.list', {})
    await dispatchArkmeHostOperation(service, 'recordings.import.list', { toMillis: 20, limit: 50, offset: 50 })
    await dispatchArkmeHostOperation(service, 'recordings.import.status', { importRef: 'opaque' })
    await dispatchArkmeHostOperation(service, 'recordings.import.retry', { importRef: 'opaque', expectedRevision: 3 })
    await dispatchArkmeHostOperation(service, 'recordings.import.cancel', { importRef: 'opaque', expectedRevision: 4 })
    await dispatchArkmeHostOperation(service, 'recordings.import.history', { toMillis: 20, limit: 50, offset: 2 })
    await dispatchArkmeHostOperation(service, 'recordings.import.session.update-start', {
      sessionRef: 'session-opaque', startAtMillis: 10,
    })
    await dispatchArkmeHostOperation(service, 'recordings.import.session.update-ownership', {
      sessionRef: 'session-opaque', ownership: 'other',
    })
    await dispatchArkmeHostOperation(service, 'recordings.import.session.delete', { sessionRef: 'session-opaque' })

    expect(recordingImportPreflight).toHaveBeenCalledWith(['new.m4a', 'old.m4a'], undefined)
    expect(recordingImportList).toHaveBeenNthCalledWith(1, undefined, undefined)
    expect(recordingImportList).toHaveBeenNthCalledWith(2, undefined, { toMillis: 20, limit: 50, offset: 50 })
    expect(recordingImportStatus).toHaveBeenCalledWith('opaque')
    expect(retryRecordingImport).toHaveBeenCalledWith('opaque', 3, undefined)
    expect(cancelRecordingImport).toHaveBeenCalledWith('opaque', 4)
    expect(recordingImportHistory).toHaveBeenCalledWith({ toMillis: 20, limit: 50, offset: 2 }, undefined)
    expect(updateRecordingImportSessionStart).toHaveBeenCalledWith('session-opaque', 10, undefined, undefined)
    expect(updateRecordingImportSessionOwnership).toHaveBeenCalledWith('session-opaque', 'other', undefined)
    expect(deleteRecordingImportSession).toHaveBeenCalledWith('session-opaque', undefined)
  })

  it('dispatches opaque playback and owner-supported speaker assignment commands', async () => {
    const recordingPlayback = vi.fn(async () => ({ playbackRef: 'media-opaque' }))
    const cachedRecordingSpeakerOptions = vi.fn(async () => null)
    const recordingSpeakerOptions = vi.fn(async () => [{ speakerRef: 'speaker-opaque', label: '小林' }])
    const recordingSpeakerRecommendation = vi.fn(async () => ({ optionKey: 'candidate-key' }))
    const assignRecordingSpeaker = vi.fn(async () => ({ dateStamp: 10 }))
    const service = {
      recordingPlayback, cachedRecordingSpeakerOptions, recordingSpeakerOptions, recordingSpeakerRecommendation, assignRecordingSpeaker,
    } as unknown as ArkmeService

    await dispatchArkmeHostOperation(service, 'recordings.playback.open', { itemRef: 'item-opaque' })
    expect(await dispatchArkmeHostOperation(service, 'recordings.speaker.cached-options', {})).toBeNull()
    await dispatchArkmeHostOperation(service, 'recordings.speaker.options', {})
    await dispatchArkmeHostOperation(service, 'recordings.speaker.recommendation', { itemRef: 'item-opaque' })
    await dispatchArkmeHostOperation(service, 'recordings.speaker.assign-item', {
      itemRef: 'item-opaque', speakerRef: 'speaker-opaque', newSpeakerName: '', scope: 'speaker',
    })

    expect(recordingPlayback).toHaveBeenCalledWith('item-opaque', undefined)
    expect(cachedRecordingSpeakerOptions).toHaveBeenCalledWith(undefined)
    expect(recordingSpeakerOptions).toHaveBeenCalledWith(undefined)
    expect(recordingSpeakerRecommendation).toHaveBeenCalledWith('item-opaque', undefined)
    expect(assignRecordingSpeaker).toHaveBeenCalledWith({
      itemRef: 'item-opaque', speakerRef: 'speaker-opaque', scope: 'speaker',
    }, undefined)
  })

  it('forwards explicit independent-person creation only for a literal boolean', async()=>{
    const assignRecordingSpeaker=vi.fn(async()=>({dateStamp:10}));const service={assignRecordingSpeaker} as unknown as ArkmeService;
    for(const flag of [true,false,'true']) {
      await dispatchArkmeHostOperation(service,'recordings.speaker.assign-item',{itemRef:'item',newSpeakerName:'同名人物',scope:'item',explicitNewPerson:flag});
      expect(assignRecordingSpeaker).toHaveBeenLastCalledWith({itemRef:'item',newSpeakerName:'同名人物',scope:'item',...(flag===true?{explicitNewPerson:true}:{})},undefined);
    }
  });

  it('validates correction selectors and never forwards caller-supplied owner ids', async () => {
    const applyRecordingSpeakerCorrection = vi.fn(async () => ({ affectedCount: 1 }))
    const service = { applyRecordingSpeakerCorrection } as unknown as ArkmeService
    await expect(dispatchArkmeHostOperation(service, 'recordings.speaker.correction.apply', {
      itemRef: 'sealed', itemRefs: ['sealed', 42], detach: true,
    })).rejects.toMatchObject({ code: 'invalid-params' })
    expect(applyRecordingSpeakerCorrection).not.toHaveBeenCalled()
    await dispatchArkmeHostOperation(service, 'recordings.speaker.correction.apply', {
      itemRef: 'sealed', itemRefs: ['sealed'], detach: true, rejectCurrent: true,
      expectedVersion: 'version', idempotencyKey: 'request-id', soundSource: 'playback',
      user_id: 99, rejected_speaker_id: 'forged', child_id: 'forged',
    })
    expect(applyRecordingSpeakerCorrection).toHaveBeenCalledWith({
      itemRef: 'sealed', itemRefs: ['sealed'], detach: true, rejectCurrent: true,
      expectedVersion: 'version', idempotencyKey: 'request-id', soundSource: 'playback',
    }, undefined)
  })

  it('dispatches removal using only the sealed item, count and supported scope', async () => {
    const unassignRecordingSpeaker = vi.fn(async () => ({ affectedCount: 1 }))
    const service = { unassignRecordingSpeaker } as unknown as ArkmeService
    await dispatchArkmeHostOperation(service, 'recordings.speaker.unassign-item', {
      itemRef: 'item-opaque', scope: 'item', expectedCount: 1, expected_spk_id: 'untrusted', child_id: 'untrusted',
    })
    expect(unassignRecordingSpeaker).toHaveBeenCalledWith({ itemRef: 'item-opaque', scope: 'item', expectedCount: 1 }, undefined)
    await expect(dispatchArkmeHostOperation(service, 'recordings.speaker.unassign-item', {
      itemRef: 'item-opaque', scope: 'all', expectedCount: 1,
    })).rejects.toMatchObject({ code: 'recording-speaker-scope-invalid' })
    expect(unassignRecordingSpeaker).toHaveBeenCalledOnce()
  })

  it('rejects an unknown speaker mutation scope instead of silently treating it as one item', async () => {
    const assignRecordingSpeaker = vi.fn()
    const service = { assignRecordingSpeaker } as unknown as ArkmeService

    await expect(dispatchArkmeHostOperation(service, 'recordings.speaker.assign-item', {
      itemRef: 'item-opaque', speakerRef: 'speaker-opaque', scope: 'session',
    })).rejects.toMatchObject({ code: 'recording-speaker-scope-invalid' })
    expect(assignRecordingSpeaker).not.toHaveBeenCalled()
  })
})

describe('unified speaker directory host operations', () => {
  it.each(['Summary', 'List', 'Seen', 'Open', 'Avatars'] as const)('dispatches %s with the request signal and opaque parameters', async name => {
    const method = vi.fn(async () => ({ ok: true }))
    const controller = new AbortController(), params = { snapshotVersion: 'opaque', throughCursor: 'opaque-seen', detailRef: 'sealed' }
    const service = { [`speakerDirectory${name}`]: method } as unknown as ArkmeService
    await dispatchArkmeHostOperation(service, `speaker-directory.${name.toLowerCase()}` as never, params, undefined, undefined, undefined, undefined, controller.signal)
    expect(method).toHaveBeenCalledWith(params, controller.signal)
  })
})

describe('recording fast-load cache and instant seek host operations', () => {
  it('dispatches recordings.transcript.seek and rejects invalid source, direction, or cursor types', async () => {
    const recordingTranscriptSeek = vi.fn(async () => ({ items: [], prevCursor: '', nextCursor: '', hasMoreBefore: false, hasMoreAfter: false }))
    const service = { recordingTranscriptSeek } as unknown as ArkmeService
    const controller = new AbortController()
    await dispatchArkmeHostOperation(service, 'recordings.transcript.seek', {
      dateStamp: 1000, source: 'system', direction: 'around', targetAtMillis: 2500, beforeCount: 15, limit: 60,
    }, undefined, undefined, undefined, undefined, controller.signal)
    expect(recordingTranscriptSeek).toHaveBeenCalledWith({
      dateStamp: 1000, source: 'system', direction: 'around', targetAtMillis: 2500, beforeCount: 15, limit: 60,
    }, controller.signal)
    await expect(dispatchArkmeHostOperation(service, 'recordings.transcript.seek', {
      dateStamp: 1000, source: 'primary',
    })).rejects.toMatchObject({ code: 'recording-source-invalid' })
    await expect(dispatchArkmeHostOperation(service, 'recordings.transcript.seek', {
      dateStamp: 1000, direction: 'sideways',
    })).rejects.toMatchObject({ code: 'recording-seek-input-invalid' })
    await expect(dispatchArkmeHostOperation(service, 'recordings.transcript.seek', {
      dateStamp: 1000, cursor: 123,
    })).rejects.toMatchObject({ code: 'recording-seek-input-invalid' })
    expect(recordingTranscriptSeek).toHaveBeenCalledOnce()
  })

  it('dispatches recordings.cache.{read,calendar,surface-state} and retainedSnapshot overview options', async () => {
    const readCachedRecordingDay = vi.fn(async () => null)
    const readCachedRecordingCalendar = vi.fn(async () => null)
    const accessRecordingSurfaceState = vi.fn(async () => null)
    const recordingDayOverview = vi.fn(async () => ({ viewRef: 'v1', items: [] }))
    const service = {
      readCachedRecordingDay, readCachedRecordingCalendar, accessRecordingSurfaceState, recordingDayOverview,
    } as unknown as ArkmeService
    const controller = new AbortController()

    await dispatchArkmeHostOperation(service, 'recordings.cache.read', { dateStamp: 1000, limit: 80 }, undefined, undefined, undefined, undefined, controller.signal)
    expect(readCachedRecordingDay).toHaveBeenCalledWith(1000, undefined, 80, controller.signal)

    await dispatchArkmeHostOperation(service, 'recordings.cache.calendar', { fromStamp: 1000, toStamp: 2000, timeZone: 'Asia/Shanghai' }, undefined, undefined, undefined, undefined, controller.signal)
    expect(readCachedRecordingCalendar).toHaveBeenCalledWith(1000, 2000, controller.signal, 'Asia/Shanghai')

    const surface = { selectedDateStamp: 1000, selectedDateCivilKey: '2026-11-03', visibleMonthStamp: 500, updatedAtMillis: 1500 }
    await dispatchArkmeHostOperation(service, 'recordings.cache.surface-state', { state: surface }, undefined, undefined, undefined, undefined, controller.signal)
    expect(accessRecordingSurfaceState).toHaveBeenCalledWith(surface, controller.signal)

    await dispatchArkmeHostOperation(service, 'recordings.cache.surface-state', { state: surface, expectedAccountKey: 'test:7001' }, undefined, undefined, undefined, undefined, controller.signal)
    expect(accessRecordingSurfaceState).toHaveBeenLastCalledWith(surface, controller.signal, 'test:7001')

    await dispatchArkmeHostOperation(service, 'recordings.day.overview', {
      dateStamp: 1000, viewRef: 'v1', cursor: 'c1', retainedSnapshot: true, source: 'system',
    }, undefined, undefined, undefined, undefined, controller.signal)
    expect(recordingDayOverview).toHaveBeenCalledWith(1000, 'v1', 'c1', controller.signal, { retainedSnapshot: true, source: 'system' })
  })
})
