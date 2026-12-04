import { recordingImportBatchID } from '../src/recording-workflow-contract.js'
const testBatchID = recordingImportBatchID()
import { describe, expect, it, vi } from 'vitest'
import { RecordingImportContractError, type RecordingImportJob } from '../src/recording-import-contract.js'
import { AudioRecordingImportGateway } from '../src/services/recording-import-gateway.js'
import type { ServiceRuntime } from '../src/services/service.js'

function job(overrides: Partial<RecordingImportJob> = {}): RecordingImportJob {
  return {
    jobId: 'job-1', userId: 42, revision: 4, phase: 'uploading',
    fileName: 'meeting.m4a', mimeType: 'audio/mp4', fileSize: 1024,
    durationMillis: 60_000, sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000,
    belongUserId: 42, recordingKind: 3, timeZone: 'UTC', sourceHandle: '/private/job-1.upload', uploadedBytes: 0,
    createdAtMillis: 1_725_000_000_100, updatedAtMillis: 1_725_000_000_100,
    ...overrides,
  }
}

function ownerRow(sessionId: string, finishedUpload = true, processingCompleted = false): Record<string, unknown> {
  return {
    id: sessionId, source: 2, orig_name: `${sessionId}.wav`, source_size: 1_024, size: 1_024,
    duration: 1_000, start_at: 1_725_000_000_000, end_at: 1_725_000_001_000,
    create_at: 1_725_000_000_000, update_at: 1_725_000_001_000, belong_usr: 42,
    has_finish_spk: finishedUpload,
    has_done_child: processingCompleted,
  }
}

function gatewayForOwnerProgress(itemLs: Array<Record<string, unknown>>): AudioRecordingImportGateway {
  const runtime = {
    async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
      if (path.endsWith('/get-session-ls')) {
        const scoped = itemLs.filter(item => {
          const statuses = Array.isArray(item.child_status_ls)
            ? item.child_status_ls.map(child => Number((child as Record<string, unknown>).status))
            : []
          const completed = statuses.length > 0 && statuses.every(status => status === 5 || status === 6)
          return (body.task_scope === 'completed') === completed
        })
        return { session_ls: scoped.map(item => ownerRow(
          String(item.session_id),
          true,
          body.task_scope === 'completed',
        )) }
      }
      if (path.endsWith('/get-session-deal-status')) return { item_ls: itemLs }
      throw new Error(`unexpected owner request: ${path}`)
    },
  } as unknown as ServiceRuntime
  return new AudioRecordingImportGateway(runtime)
}

describe('AudioRecordingImportGateway', () => {
  describe('directory import owner lookup', () => {
    function setup(reply: (body: Record<string, unknown>) => unknown) {
      const authenticatedAudioPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
        expect(path).toBe('/api/v1/audio/get-session-ls')
        return reply(body)
      })
      const runtime = {
        async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        authenticatedAudioPost,
      } as unknown as ServiceRuntime
      return { gateway: new AudioRecordingImportGateway(runtime), authenticatedAudioPost }
    }

    const lookup = {
      viewerUserId: 42, fileNames: ['meeting.wav'],
      fromMillis: 1_725_000_000_000, toMillis: 1_725_000_010_000,
    }

    it.each([0, 42, 77])('preserves exact recording ownership %s independently of display categories', async belongUserId => {
      const { gateway } = setup(() => ({ session_ls: [{ ...ownerRow('match'), orig_name: 'meeting.wav', belong_usr: belongUserId }] }))
      const matches = await gateway.findDirectoryImportSessions(lookup)
      expect(matches).toEqual([expect.objectContaining({ belongUserId })])
      expect(matches[0]).not.toHaveProperty('ownership')
    })

    it.each([undefined, null, '0', '', -1, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid precise recording ownership %s', async belongUserId => {
      const { gateway } = setup(() => ({ session_ls: [{ ...ownerRow('match'), orig_name: 'meeting.wav', belong_usr: belongUserId }] }))
      await expect(gateway.findDirectoryImportSessions(lookup)).rejects.toMatchObject({ code: 'recording-import-session-invalid' })
    })

    it('does not request Audio for empty file names', async () => {
      const { gateway, authenticatedAudioPost } = setup(() => ({ session_ls: [] }))

      await expect(gateway.findDirectoryImportSessions({ ...lookup, fileNames: [] })).resolves.toEqual([])
      await expect(gateway.findDirectoryImportSessions({ ...lookup, fileNames: [' ', ''] })).resolves.toEqual([])
      expect(authenticatedAudioPost).not.toHaveBeenCalled()
    })

    it('keeps every same-name owner session and its upload facts across unscoped pages', async () => {
      const firstPage = Array.from({ length: 100 }, (_, index) => ({
        ...ownerRow(`session-${String(index)}`), start_at: lookup.toMillis - index - 1,
        orig_name: index === 0 ? 'MEETING.WAV' : `unrelated-${String(index)}.wav`,
      }))
      const secondPage = [
        { ...ownerRow('same-name-pending', false), orig_name: 'meeting.wav', belong_usr: 0 },
        { ...ownerRow('another-source'), source: 1, orig_name: 'meeting.wav' },
      ]
      const signal = new AbortController().signal
      const { gateway, authenticatedAudioPost } = setup(body => ({
        session_ls: body.offset === 0 ? firstPage : secondPage,
      }))

      await expect(gateway.findDirectoryImportSessions({ ...lookup, signal })).resolves.toEqual([
        expect.objectContaining({ sessionId: 'session-0', fileName: 'MEETING.WAV', hasFinishedUpload: true }),
        expect.objectContaining({ sessionId: 'same-name-pending', hasFinishedUpload: false, belongUserId: 0 }),
      ])
      expect(authenticatedAudioPost.mock.calls.map(call => call[1])).toEqual([
        { to_stamp: lookup.toMillis, limit: 100, offset: 0, query_new: false },
        { to_stamp: lookup.toMillis, limit: 100, offset: 100, query_new: false },
      ])
      expect(authenticatedAudioPost).toHaveBeenLastCalledWith(
        '/api/v1/audio/get-session-ls', expect.any(Object),
        { userId: 42, accessToken: 'access', refreshToken: 'refresh' }, signal, {},
      )
    })

    it('includes the lower time boundary and stops when a full page reaches older sessions', async () => {
      const rows = Array.from({ length: 100 }, (_, index) => ({
        ...ownerRow(`session-${String(index)}`), orig_name: 'meeting.wav', start_at: lookup.fromMillis - index,
      }))
      const { gateway, authenticatedAudioPost } = setup(() => ({ session_ls: rows }))

      await expect(gateway.findDirectoryImportSessions(lookup)).resolves.toEqual([
        expect.objectContaining({ sessionId: 'session-0', startAtMillis: lookup.fromMillis }),
      ])
      expect(authenticatedAudioPost).toHaveBeenCalledOnce()
    })

    it.each([undefined, null, {}, { session_ls: null }, { session_ls: {} }])(
      'rejects a non-array session response instead of returning an empty match: %j', async response => {
        const { gateway } = setup(() => response)

        await expect(gateway.findDirectoryImportSessions(lookup)).rejects.toBeInstanceOf(RecordingImportContractError)
      },
    )

    it.each([{ id: '' }, { duration: -1 }, { start_at: '1725000000000' }, { end_at: -1 }])(
      'rejects invalid same-name owner evidence instead of returning partial matches: %j', async invalid => {
        const { gateway } = setup(() => ({ session_ls: [
          { ...ownerRow('valid'), orig_name: 'meeting.wav' },
          { ...ownerRow('invalid'), orig_name: 'meeting.wav', ...invalid },
        ] }))

        await expect(gateway.findDirectoryImportSessions(lookup)).rejects.toBeInstanceOf(RecordingImportContractError)
      },
    )

    it('rejects repeated pages without progress instead of returning partial matches', async () => {
      const rows = Array.from({ length: 100 }, (_, index) => ({
        ...ownerRow(`session-${String(index)}`), orig_name: 'meeting.wav',
      }))
      const { gateway, authenticatedAudioPost } = setup(() => ({ session_ls: rows }))

      await expect(gateway.findDirectoryImportSessions(lookup)).rejects.toMatchObject({
        name: 'RecordingImportContractError', retryable: true,
      })
      expect(authenticatedAudioPost).toHaveBeenCalledTimes(2)
    })

    it('rejects an unfinished scan at its bounded limit', async () => {
      const { gateway, authenticatedAudioPost } = setup(body => ({
        session_ls: Array.from({ length: Number(body.limit) }, (_, index) => ({
          ...ownerRow(`session-${String(Number(body.offset) + index)}`), orig_name: 'meeting.wav',
        })),
      }))

      await expect(gateway.findDirectoryImportSessions(lookup)).rejects.toMatchObject({
        name: 'RecordingImportContractError', retryable: true,
      })
      expect(authenticatedAudioPost).toHaveBeenCalledTimes(100)
    })

    it('rechecks the active account before every directory lookup page', async () => {
      let currentUserId = 42
      const authenticatedAudioPost = vi.fn(async () => {
        currentUserId = 77
        return { session_ls: Array.from({ length: 100 }, (_, index) => ownerRow(`session-${String(index)}`)) }
      })
      const runtime = {
        async requireSession() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
        authenticatedAudioPost,
      } as unknown as ServiceRuntime

      await expect(new AudioRecordingImportGateway(runtime).findDirectoryImportSessions(lookup))
        .rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
      expect(authenticatedAudioPost).toHaveBeenCalledOnce()
    })
  })

  it('keeps Audio duplicate lookup batching behind the owner gateway', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        const names = body.orig_names as string[]
        return { exist_names: names.filter((_name, index) => index === 0) }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)
    const names = Array.from({ length: 205 }, (_, index) => `recording-${String(index)}.wav`)

    await expect(gateway.findExistingFileNames({ viewerUserId: 42, fileNames: names })).resolves.toEqual([
      'recording-0.wav', 'recording-100.wav', 'recording-200.wav',
    ])
    expect(posts).toEqual([
      { path: '/api/v1/audio/check-exist-same-orig', body: { orig_names: names.slice(0, 100) } },
      { path: '/api/v1/audio/check-exist-same-orig', body: { orig_names: names.slice(100, 200) } },
      { path: '/api/v1/audio/check-exist-same-orig', body: { orig_names: names.slice(200) } },
    ])
  })

  it.each([undefined, null, {}, { exist_names: null }, { exist_names: 'meeting.wav' }, { exist_names: [null] }, { exist_names: [42] }, { exist_names: [''] }, { exist_names: ['another.wav'] }])(
    'rejects malformed owner duplicate results without assuming no matching recording: %j', async response => {
      const runtime = {
        async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async authenticatedAudioPost() { return response },
      } as unknown as ServiceRuntime

      await expect(new AudioRecordingImportGateway(runtime).findExistingFileNames({
        viewerUserId: 42, fileNames: ['meeting.wav'],
      })).rejects.toBeInstanceOf(RecordingImportContractError)
    },
  )

  it('accepts the empty array returned by Audio when no duplicate exists', async () => {
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost() { return { exist_names: [] } },
    } as unknown as ServiceRuntime

    await expect(new AudioRecordingImportGateway(runtime).findExistingFileNames({
      viewerUserId: 42, fileNames: ['meeting.wav'],
    })).resolves.toEqual([])
  })

  it('rejects owner reads when the active account changes after business scope capture', async () => {
    const authenticatedAudioPost = vi.fn(async () => ({ session_ls: [ownerRow('wrong-account')] }))
    const runtime = {
      async requireSession() { return { userId: 77, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost,
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    }))
      .rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    expect(authenticatedAudioPost).not.toHaveBeenCalled()
  })

  it('rechecks the active account before every batched duplicate lookup', async () => {
    let currentUserId = 42
    const authenticatedAudioPost = vi.fn(async () => {
      currentUserId = 77
      return { exist_names: [] }
    })
    const runtime = {
      async requireSession() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost,
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.findExistingFileNames({
      viewerUserId: 42,
      fileNames: Array.from({ length: 101 }, (_, index) => `recording-${String(index)}.wav`),
    })).rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    expect(authenticatedAudioPost).toHaveBeenCalledOnce()
  })

  it('rechecks the active account before every owner page', async () => {
    let currentUserId = 42
    const authenticatedAudioPost = vi.fn(async () => {
      currentUserId = 77
      return {
        session_ls: Array.from({ length: 100 }, (_, index) => ownerRow(`session-${String(index)}`, false)),
      }
    })
    const runtime = {
      async requireSession() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost,
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 101, offset: 0,
    })).rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    expect(authenticatedAudioPost).toHaveBeenCalledOnce()
  })

  it('does not downgrade an account switch into optional owner-progress unavailability', async () => {
    let currentUserId = 42
    const authenticatedAudioPost = vi.fn(async (path: string) => {
      if (path.endsWith('/get-session-ls')) {
        currentUserId = 77
        return { session_ls: [ownerRow('session-1')] }
      }
      return { item_ls: [] }
    })
    const runtime = {
      async requireSession() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost,
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })).rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    expect(authenticatedAudioPost).toHaveBeenCalledOnce()
  })

  it('does not substitute terminal child statuses for the Audio owner processing-completion fact', async () => {
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        if (path.endsWith('/get-session-ls')) return { session_ls: body.task_scope === 'completed' ? [] : [{
          ...ownerRow('sealed-but-aggregating'),
          has_done_child: false,
        }] }
        if (path.endsWith('/get-session-deal-status')) return { item_ls: [{
          session_id: 'sealed-but-aggregating',
          timing_state: 'processing',
          child_status_ls: [{ status: 5 }],
        }] }
        throw new Error(`unexpected owner request: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    const active = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    const completed = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })

    expect(active.tasks.map(item => item.session.sessionId)).toEqual(['sealed-but-aggregating'])
    expect(completed.tasks).toEqual([])
  })

  it('partitions only PC-upload sessions by processing terminality instead of upload sealing', async () => {
    const owner = (id: string, source: number, finishedUpload: boolean, processingCompleted: boolean) => ({
      id, source, orig_name: `${id}.wav`, source_size: 1_024, size: 1_024,
      duration: 1_000, start_at: 1_725_000_000_000, end_at: 1_725_000_001_000,
      create_at: 1_725_000_000_000, update_at: 1_725_000_001_000, belong_usr: 42,
      has_finish_spk: finishedUpload,
      has_done_child: processingCompleted,
    })
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        if (path.endsWith('/get-session-ls')) return { session_ls: [
          owner('uploading', 2, false, false),
          owner('processing', 2, true, false),
          owner('completed', 2, true, true),
          owner('failed', 2, true, true),
          owner('long-recording', 1, false, false),
          owner('voiceprint', 3, true, true),
        ].filter(item => item.source === body.source && (body.task_scope === 'completed') === item.has_done_child) }
        if (path.endsWith('/get-session-deal-status')) return { item_ls: [
          { session_id: 'processing', timing_state: 'processing', child_status_ls: [{ status: 4 }] },
          { session_id: 'completed', timing_state: 'completed', child_status_ls: [{ status: 5 }] },
          { session_id: 'failed', timing_state: 'completed', child_status_ls: [{ status: 6 }] },
        ] }
        throw new Error(`unexpected owner request: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    const active = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    const completed = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })

    expect(active.tasks.map(item => item.session.sessionId)).toEqual(['uploading', 'processing'])
    expect(completed.tasks.map(item => item.session.sessionId)).toEqual(['completed', 'failed'])
  })

  it('projects the desktop import_progress contract without treating model telemetry as the business timeline', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: body.task_scope === 'completed' ? [{
          id: 'session-1', source: 2, orig_name: 'meeting.m4a', source_size: 1_024, size: 512,
          duration: 60_000, start_at: 1_725_000_000_000, end_at: 1_725_000_060_000,
          create_at: 1_725_000_000_100, update_at: 1_725_000_018_100, belong_usr: 42,
          has_finish_spk: true, has_done_child: true,
        }] : [{
          id: 'session-active', source: 2, orig_name: 'active.wav', source_size: 2_048, size: 1_024,
          duration: 30_000, start_at: 1_725_000_100_000, end_at: 1_725_000_130_000,
          create_at: 1_725_000_100_100, update_at: 1_725_000_101_100, belong_usr: 0,
          has_finish_spk: false, has_done_child: false,
        }] }
        if (path.endsWith('get-session-deal-status')) return { item_ls: [{
          session_id: 'session-1', timing_state: 'completed', child_status_ls: [{ status: 5 }],
          processing_timing_ls: [{
            stage: 'vad', outcome: 'success', started_at_ms: 1_725_000_004_100,
            ended_at_ms: 1_725_000_012_100, duration_ms: 8_000, provider: 'sensevoice',
            model: 'silero-vad', model_version: 'v1',
          }],
          import_progress: {
            status: 3,
            total_duration_ms: 21_000,
            server_now_ms: 1_725_000_021_100,
            row_ls: [{
              code: 'upload', status: 3, started_at_ms: 1_725_000_000_100,
              ended_at_ms: 1_725_000_004_100, duration_ms: 4_000,
              provider: '', model: '', model_version: '', model_duration_ms: 0,
              next_relation: 'wait', relation_duration_ms: 2_000,
            }, {
              code: 'primary_transcript', status: 3, started_at_ms: 1_725_000_006_100,
              ended_at_ms: 1_725_000_021_100, duration_ms: 15_000,
              provider: 'sensevoice', model: 'sensevoice-small', model_version: 'v2',
              model_duration_ms: 13_000, next_relation: 'sidecar', relation_duration_ms: 0,
            }, {
              code: 'not-a-desktop-stage', status: 3, duration_ms: 2_000,
            }],
          },
        }] }
        throw new Error(`unexpected owner request: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 50, offset: 0,
    })).resolves.toEqual({
      total: 1,
      hasMore: false,
      tasks: [{
        processingCompleted: true,
        session: expect.objectContaining({
          sessionId: 'session-1', fileName: 'meeting.m4a', fileSize: 1_024, parsedSize: 512,
          startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_060_000,
          hasFinishedUpload: true, ownership: 'self',
        }),
        progress: {
          displayStatus: 'completed',
          importProgress: {
            status: 'completed', totalDurationMillis: 21_000,
            serverNowMillis: 1_725_000_021_100,
            observedAtMillis: expect.any(Number),
            rows: [
              expect.objectContaining({
                code: 'upload', status: 'completed', durationMillis: 4_000,
                nextRelation: 'wait', relationDurationMillis: 2_000,
              }),
              expect.objectContaining({
                code: 'primary_transcript', status: 'completed', durationMillis: 15_000,
                modelDurationMillis: 13_000, nextRelation: 'sidecar',
              }),
            ],
          },
        },
      }],
    })
    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 50, offset: 0,
    })).resolves.toEqual({
      total: 1,
      hasMore: false,
      tasks: [{ processingCompleted: false, session: expect.objectContaining({
        sessionId: 'session-active', fileName: 'active.wav', hasFinishedUpload: false, ownership: 'other',
      }) }],
    })
    expect(posts).toEqual([
      { path: '/api/v1/audio/get-session-ls', body: { to_stamp: 1_725_100_000_000, limit: 50, offset: 0, query_new: false, task_scope: 'completed', source: 2 } },
      { path: '/api/v1/audio/get-session-deal-status', body: { session_ids: ['session-1'] } },
      { path: '/api/v1/audio/get-session-ls', body: { to_stamp: 1_725_100_000_000, limit: 50, offset: 0, query_new: false, task_scope: 'active', source: 2 } },
      { path: '/api/v1/audio/get-session-deal-status', body: { session_ids: ['session-active'] } },
    ])
  })

  it('filters business source on the server before paging the completed fold', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const owner = (id: string, source: number) => ({
      id, source, orig_name: `${id}.wav`, source_size: 1_024, size: 1_024,
      duration: 1_000, start_at: 1_725_000_000_000, end_at: 1_725_000_001_000,
      create_at: 1_725_000_000_000, update_at: 1_725_000_001_000, belong_usr: 42,
      has_finish_spk: true, has_done_child: true,
    })
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        requests.push({ path, body })
        if (path.endsWith('/get-session-deal-status')) {
          return { item_ls: (body.session_ids as string[]).map(sessionId => ({
            session_id: sessionId, timing_state: 'completed', child_status_ls: [{ status: 5 }],
          })) }
        }
        expect(body.source).toBe(2)
        return { total: 3, session_ls: [owner('completed-1', 2), owner('completed-2', 2), owner('completed-3', 2)].slice(Number(body.offset), Number(body.offset) + Number(body.limit)) }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 2, offset: 0,
    })).resolves.toEqual({
      tasks: [
        expect.objectContaining({ session: expect.objectContaining({ sessionId: 'completed-1' }) }),
        expect.objectContaining({ session: expect.objectContaining({ sessionId: 'completed-2' }) }),
      ],
      total: 3,
      hasMore: true,
    })
    expect(requests).toEqual([
      { path: '/api/v1/audio/get-session-ls', body: { to_stamp: 1_725_100_000_000, limit: 2, offset: 0, query_new: false, task_scope: 'completed', source: 2 } },
      { path: '/api/v1/audio/get-session-deal-status', body: { session_ids: ['completed-1', 'completed-2'] } },
    ])
  })

  it('bounds current owner reads once the visible active rows are filled', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        requests.push({ path, body })
        if (path.endsWith('/get-session-deal-status')) return { item_ls: [] }
        return { session_ls: Array.from({ length: Number(body.limit) }, (_, index) => ({
          id: `session-${String(index)}`, source: 2, orig_name: `recording-${String(index)}.wav`,
          source_size: 1_024, size: 1_024, duration: 1_000,
          start_at: 1_725_000_000_000 - index, end_at: 1_725_000_001_000 - index,
          create_at: 1_725_000_000_000 - index, update_at: 1_725_000_001_000 - index,
          belong_usr: 42, has_finish_spk: index >= 20, has_done_child: false,
        })) }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    const page = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })

    expect(page.tasks).toHaveLength(20)
    expect(page).not.toHaveProperty('total')
    expect(requests).toHaveLength(2)
  })

  it('keeps completed-task edits and deletion behind the Audio owner gateway', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body }); return {}
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await gateway.updateOwnerSessionStart({
      viewerUserId: 42, sessionId: 'session-1', startAtMillis: 1_725_000_000_000,
    })
    await gateway.updateOwnerSessionOwnership({
      viewerUserId: 42, sessionId: 'session-1', belongUserId: 0,
    })
    await gateway.deleteOwnerSession({ viewerUserId: 42, sessionId: 'session-1' })

    expect(posts).toEqual([
      { path: '/api/v1/audio/modify-session-start', body: expect.objectContaining({ session_id: 'session-1', start_at: 1_725_000_000_000 }) },
      { path: '/api/v1/audio/modify-session-belong-usr', body: { session_id: 'session-1', belong_usr: 0 } },
      { path: '/api/v1/audio/del-session', body: { session_id: 'session-1' } },
    ])
  })

  it('loads the current Audio owner fact before validating a start-time mutation', async () => {
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        expect(path).toBe('/api/v1/audio/get-session-by-id')
        expect(body).toEqual({ session_id: 'session-1' })
        return {
          id: 'session-1', source: 2, orig_name: 'meeting.m4a', source_size: 1_024, size: 1_024,
          duration: 60_000, start_at: 1_725_000_000_000, end_at: 1_725_000_060_000,
          create_at: 1_725_000_000_100, update_at: 1_725_000_060_100,
          belong_usr: 42, has_finish_spk: true,
        }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.loadOwnerSession({ viewerUserId: 42, sessionId: 'session-1' })).resolves.toMatchObject({
      sessionId: 'session-1', durationMillis: 60_000, ownership: 'self', hasFinishedUpload: true,
    })
  })

  it('rejects owner media intervals that cannot be represented as safe timestamps', async () => {
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost() {
        return {
          id: 'session-unsafe', source: 2, orig_name: 'unsafe.wav',
          duration: Number.MAX_SAFE_INTEGER, start_at: 1_725_000_000_000,
          belong_usr: 42, has_finish_spk: true,
        }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.loadOwnerSession({ viewerUserId: 42, sessionId: 'session-unsafe' })).rejects.toMatchObject({
      code: 'recording-import-session-invalid', retryable: true,
    })
  })

  it('counts quota-paused children independently from completed and active children', async () => {
    const gateway = gatewayForOwnerProgress([{ session_id: 'session-1', child_status_ls: [
      { status: 5 }, { status: 3, quota_status: 'recording_transcription_quota_exhausted' }, { status: 4 },
    ] }])
    const page = await gateway.listOwnerTasks({ viewerUserId: 42, scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0 })
    expect(page.tasks[0]?.progress).toMatchObject({ pausedCount: 1, completedCount: 1 })
  })

  it('keeps owner status available while business-progress rows are temporarily absent', async () => {
    const gateway = gatewayForOwnerProgress([{
      session_id: 'session-1', timing_state: 'processing', child_status_ls: [{ status: 4 }],
      processing_timing_ls: [],
    }])

    const page = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    expect(page.tasks[0]?.progress).toEqual({
      displayStatus: 'transcribing',
    })
  })

  it('does not downgrade request cancellation into optional owner-progress unavailability', async () => {
    const controller = new AbortController()
    const cancelled = new Error('owner progress request cancelled')
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        if (path.endsWith('/get-session-ls')) return { session_ls: [ownerRow('session-1')] }
        controller.abort(cancelled)
        throw cancelled
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
      signal: controller.signal,
    })).rejects.toBe(cancelled)
  })

  it('fails malformed child statuses closed and ignores unrelated model-timing telemetry', async () => {
    const gateway = gatewayForOwnerProgress([{
      session_id: 'session-1', timing_state: 'completed',
      child_status_ls: [{ status: 5 }, { status: 7 }],
      processing_timing_ls: [{
        stage: 'asr', outcome: 'success', started_at_ms: 1_725_000_004_100,
        ended_at_ms: 1_725_000_017_100, duration_ms: -1, provider: 'sensevoice',
        model: 'sensevoice', model_version: 'v1',
      }],
    }])

    const page = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'active', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    expect(page.tasks[0]?.progress).toEqual({
      displayStatus: 'unavailable',
    })
  })

  it('keeps valid business stages and clamps malformed duration values like desktop', async () => {
    const gateway = gatewayForOwnerProgress([{
      session_id: 'session-1', timing_state: 'completed', child_status_ls: [{ status: 5 }],
      import_progress: { status: 3, total_duration_ms: 8_000, server_now_ms: 1_725_000_012_100, row_ls: [{
        code: 'voice_recognition', status: 3, started_at_ms: 1_725_000_004_100,
        ended_at_ms: 1_725_000_012_100, duration_ms: -1, provider: 'sensevoice', model: 'fsmn-campplus',
      }, {
        code: 'legacy_asr', status: 3, duration_ms: 9_000,
      }] },
    }])

    const page = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    expect(page.tasks[0]?.progress).toEqual({
      displayStatus: 'completed',
      importProgress: expect.objectContaining({
        status: 'completed', totalDurationMillis: 8_000,
        rows: [expect.objectContaining({ code: 'voice_recognition', durationMillis: 0 })],
      }),
    })
  })

  it('keeps Audio child terminal outcomes distinct instead of treating status 5 and 6 as processing', async () => {
    const gateway = gatewayForOwnerProgress([
      { session_id: 'done', timing_state: 'completed', child_status_ls: [{ status: 5 }] },
      { session_id: 'failed', timing_state: 'completed', child_status_ls: [{ status: 6 }] },
      { session_id: 'partial', timing_state: 'completed', child_status_ls: [{ status: 5 }, { status: 6 }] },
    ])

    const page = await gateway.listOwnerTasks({
      viewerUserId: 42,
      scope: 'completed', toMillis: 1_725_100_000_000, limit: 20, offset: 0,
    })
    expect(page.tasks.map(task => task.progress?.displayStatus)).toEqual(['completed', 'failed', 'partial'])
  })

  it('uses the desktop Audio owner contract and delegates cloud-neutral upload inside the Host', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-by-id')) return {
          id: 'session-1', source: 2, start_at: 1_725_000_000_000,
          orig_name: 'meeting.m4a', belong_usr: 42, has_finish_spk: false,
        }
        if (path.endsWith('check-exist-same-orig')) return { exist_names: [] }
        if (path.endsWith('new-session')) return { session_id: 'session-1' }
        if (path.endsWith('new-child')) return { child_id: 'child-1', err_flag: 0 }
        return { err_flag: 0 }
      },
    } as unknown as ServiceRuntime
    const uploadFile = vi.fn(async (_job, post, progress, assertAccount) => {
      await assertAccount()
      await post('/api/v1/audio/uploads/begin', { child_id: _job.childId })
      await progress(512, { upload_id: 'upload-1' })
      await progress(1024, { upload_id: 'upload-1' })
    })
    const gateway = new AudioRecordingImportGateway(runtime, uploadFile)
    const current = job({ sessionId: 'session-1', childId: 'child-1' })

    await expect(gateway.ensureSession(current)).resolves.toBe('session-1')
    await expect(gateway.createChild(current)).resolves.toBe('child-1')
    const progress = vi.fn(async () => undefined)
    await gateway.upload(current, progress)
    await gateway.finishChild(current)
    await gateway.finishSession(current)

    expect(posts.map(item => item.path)).toEqual([
      '/api/v1/audio/get-session-by-id',
      '/api/v1/audio/new-child',
      '/api/v1/audio/renew-upload',
      '/api/v1/audio/uploads/begin',
      '/api/v1/audio/child-upload-finish',
      '/api/v1/audio/finish-session',
    ])
    expect(posts[1]?.body).toMatchObject({
      session_id: 'session-1', start_at: 0, duration: 60_000,
      file_name: 'arkme_job-1_0.m4a', expected_size: 1024,
    })
    expect(uploadFile).toHaveBeenCalledWith(current, expect.any(Function), progress, expect.any(Function), expect.any(AbortSignal), undefined)
    expect(progress).toHaveBeenLastCalledWith(1024, { upload_id: 'upload-1' })
    expect(JSON.stringify(posts)).not.toContain('access_key_secret')
  })

  it.each([0, 1, 3] as const)('keeps recording kind %s on the new-session owner request', async recordingKind => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: [] }
        if (path.endsWith('check-exist-same-orig')) return { exist_names: [] }
        if (path.endsWith('new-session')) return { session_id: 'session-1' }
        return {}
      },
    } as unknown as ServiceRuntime

    await expect(new AudioRecordingImportGateway(runtime).ensureSession(job({ recordingKind }))).resolves.toBe('session-1')
    expect(posts.find(item => item.path.endsWith('/new-session'))?.body).toMatchObject({ recording_kind: recordingKind })
    expect(posts.find(item => item.path.endsWith('/new-session'))?.body).not.toHaveProperty('strategy')
  })

  it('passes the durable batch identity atomically with cloud session creation', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: [] }
        if (path.endsWith('check-exist-same-orig')) return { exist_names: [] }
        if (path.endsWith('new-session')) return { session_id: 'session-1' }
        return {}
      },
    } as unknown as ServiceRuntime

    await expect(new AudioRecordingImportGateway(runtime).ensureSession(job({ batch: { batchId: testBatchID, itemIndex: 1, itemCount: 2, timeZone: 'Asia/Shanghai' } }))).resolves.toBe('session-1')
    expect(posts.find(item => item.path.endsWith('/new-session'))?.body).toMatchObject({ import_batch: { batch_id: testBatchID, item_index: 1, item_count: 2, time_zone: 'Asia/Shanghai' } })
  })

  it('rejects names returned by the owner using the conservative local conflict key', async () => {
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        if (path.endsWith('/get-session-ls')) return { session_ls: [] }
        if (path.endsWith('/check-exist-same-orig')) return { exist_names: ['Meeting.M4A'] }
        throw new Error(`must not create a duplicate owner session: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).rejects.toMatchObject({
      code: 'recording-import-duplicate',
      retryable: false,
    })
  })

  it.each([{}, null, { exist_names: null }, { exist_names: 'meeting.m4a' },
    { exist_names: [null] }, { exist_names: [''] }, { exist_names: ['unrelated.m4a'] },
  ])('does not create an owner session from an invalid final duplicate response: %j', async response => {
    const posts: string[] = []
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('/get-session-ls')) return { session_ls: [] }
        if (path.endsWith('/check-exist-same-orig')) return response
        return { session_id: 'must-not-create' }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).rejects.toMatchObject({
      code: 'recording-import-duplicate-response-invalid', retryable: true,
    })
    expect(posts).toEqual(['/api/v1/audio/get-session-ls', '/api/v1/audio/check-exist-same-orig'])
  })

  it.each([{}, null, { session_ls: null }, { session_ls: {} }, { session_ls: [null] }, { session_ls: ['session'] },
  ])('does not treat an invalid session recovery response as a missing checkpoint: %j', async response => {
    const posts: string[] = []
    const runtime = {
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('/get-session-ls')) return response
        if (path.endsWith('/check-exist-same-orig')) return { exist_names: [] }
        return { session_id: 'must-not-create' }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).rejects.toMatchObject({
      code: 'recording-import-session-recovery-invalid', retryable: true,
    })
    expect(posts).toEqual(['/api/v1/audio/get-session-ls'])
  })

  it('recovers its exact session checkpoint before duplicate-name rejection', async () => {
    const posts: string[] = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('get-session-ls')) return { session_ls: [{
          id: 'recovered-session', source: 2, operate_at: 1_725_000_000_100,
          start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
        }] }
        throw new Error('must not create a duplicate')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).resolves.toBe('recovered-session')
    expect(posts).toEqual(['/api/v1/audio/get-session-ls'])
  })

  it('moves an imported recording to other ownership through the owner mutation contract', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: [] }
        if (path.endsWith('check-exist-same-orig')) return { exist_names: [] }
        if (path.endsWith('new-session')) return { session_id: 'session-other' }
        if (path.endsWith('modify-session-belong-usr')) return {}
        throw new Error(`unexpected owner request: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job({ belongUserId: 0 }))).resolves.toBe('session-other')
    expect(posts).toEqual([
      {
        path: '/api/v1/audio/get-session-ls',
        body: { to_stamp: 1_725_000_000_001, limit: 500, offset: 0, query_new: false },
      },
      { path: '/api/v1/audio/check-exist-same-orig', body: { orig_names: ['meeting.m4a'] } },
      {
        path: '/api/v1/audio/new-session',
        body: expect.not.objectContaining({ belong_usr: expect.anything() }),
      },
      {
        path: '/api/v1/audio/modify-session-belong-usr',
        body: { session_id: 'session-other', belong_usr: 0 },
      },
    ])
  })

  it('recovers a response-lost other import before ownership mutation and does not create again', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: [{
          id: 'recovered-other', source: 2, operate_at: 1_725_000_000_100,
          start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
        }] }
        if (path.endsWith('modify-session-belong-usr')) return {}
        throw new Error('response-loss recovery must not create another session')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job({ belongUserId: 0 }))).resolves.toBe('recovered-other')
    expect(posts).toEqual([
      {
        path: '/api/v1/audio/get-session-ls',
        body: { to_stamp: 1_725_000_000_001, limit: 500, offset: 0, query_new: false },
      },
      {
        path: '/api/v1/audio/modify-session-belong-usr',
        body: { session_id: 'recovered-other', belong_usr: 0 },
      },
    ])
  })

  it('does not mutate ownership while compensating a response-lost cancelled import', async () => {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        posts.push({ path, body })
        if (path.endsWith('get-session-ls')) return { session_ls: [{
          id: 'recovered-other', source: 2, operate_at: 1_725_000_000_100,
          start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
        }] }
        if (path.endsWith('del-session')) return {}
        throw new Error(`unexpected owner request: ${path}`)
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await gateway.deleteSession(job({ belongUserId: 0, phase: 'failed', failedFromPhase: 'prepared' }))
    expect(posts.map(item => item.path)).toEqual([
      '/api/v1/audio/get-session-ls',
      '/api/v1/audio/del-session',
    ])
  })

  it('rejects an account switch at the actual owner request boundary', async () => {
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 77, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost: vi.fn(),
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).rejects.toMatchObject({
      code: 'recording-import-account-mismatch',
      retryable: true,
    })
    expect(runtime.authenticatedAudioPost).not.toHaveBeenCalled()
  })

  it('recovers beyond the legacy fifty-item window without unstable same-timestamp pagination', async () => {
    const requests: Array<Record<string, unknown>> = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
        if (!path.endsWith('get-session-ls')) throw new Error('must not create a duplicate session')
        requests.push(body)
        return { session_ls: [
          ...Array.from({ length: 100 }, (_, index) => ({
            id: `other-${String(index)}`, source: 2, operate_at: index,
            start_at: 1_725_000_000_000, orig_name: `other-${String(index)}.m4a`, belong_usr: 42,
          })),
          {
            id: 'recovered-session', source: 2, operate_at: 1_725_000_000_100,
            start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
          },
        ] }
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).resolves.toBe('recovered-session')
    expect(requests).toEqual([{
      to_stamp: 1_725_000_000_001, limit: 500, offset: 0, query_new: false,
    }])
  })

  it('recovers and deletes a session whose create response was lost', async () => {
    const posts: string[] = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('get-session-ls')) return { session_ls: [{
          id: 'recovered-session', source: 2, operate_at: 1_725_000_000_100,
          start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
        }] }
        return {}
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await gateway.deleteSession(job({ phase: 'failed', failedFromPhase: 'prepared', sessionId: undefined }))
    expect(posts).toEqual(['/api/v1/audio/get-session-ls', '/api/v1/audio/del-session'])
  })

  it('refuses cancellation when Audio has already sealed the recovered session', async () => {
    const posts: string[] = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('get-session-by-id')) return {
          id: 'session-1', source: 2, start_at: 1_725_000_000_000,
          orig_name: 'meeting.m4a', belong_usr: 42, has_finish_spk: true,
        }
        throw new Error('sealed owner data must not be deleted')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.deleteSession(job({ phase: 'failed', failedFromPhase: 'finalizing', sessionId: 'session-1' })))
      .rejects.toMatchObject({ code: 'recording-import-already-accepted' })
    expect(posts).toEqual(['/api/v1/audio/get-session-by-id'])
  })

  it('fails closed when a stored session checkpoint resolves to different owner data', async () => {
    const posts: string[] = []
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        posts.push(path)
        if (path.endsWith('get-session-by-id')) return {
          id: 'session-1', source: 2, start_at: 1_725_000_000_000,
          orig_name: 'different.m4a', belong_usr: 42, has_finish_spk: false,
        }
        throw new Error('conflicting owner data must not be deleted')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.deleteSession(job({ sessionId: 'session-1' })))
      .rejects.toMatchObject({ code: 'recording-import-session-conflict' })
    expect(posts).toEqual(['/api/v1/audio/get-session-by-id'])
  })

  it('fails closed when response-loss recovery finds more than one exact session', async () => {
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        if (path.endsWith('get-session-ls')) return { session_ls: ['a', 'b'].map(id => ({
          id, source: 2, operate_at: 1_725_000_000_100,
          start_at: 1_725_000_000_000, orig_name: 'meeting.m4a', belong_usr: 42,
        })) }
        throw new Error('ambiguous recovery must not create a new session')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job()))
      .rejects.toMatchObject({ code: 'recording-import-session-ambiguous' })
  })

  it('fails closed when the bounded same-timestamp recovery window is exhausted', async () => {
    const runtime = {
      config: { environment: 'test' },
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedAudioPost(path: string) {
        if (path.endsWith('get-session-ls')) return { session_ls: Array.from({ length: 500 }, (_, index) => ({
          id: `other-${String(index)}`, source: 2, operate_at: index,
          start_at: 1_725_000_000_000, orig_name: `other-${String(index)}.m4a`, belong_usr: 42,
        })) }
        throw new Error('incomplete recovery must not create a new session')
      },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    await expect(gateway.ensureSession(job())).rejects.toMatchObject({
      code: 'recording-import-session-recovery-incomplete', retryable: true,
    })
  })

  it('carries cancellation to the cloud-neutral transport without exposing cloud state', async () => {
    const runtime = {config:{environment:'test'},async requireSession(){return {userId:42,accessToken:'access',refreshToken:'refresh'}},async authenticatedAudioPost(){return {}}} as unknown as ServiceRuntime
    const controller = new AbortController()
    const uploadFile = vi.fn(async (_job, _post, _progress, _account, signal) => {
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new RecordingImportContractError('recording-import-cancelled', '录音导入已取消')), { once: true })
      })
    })
    const gateway = new AudioRecordingImportGateway(runtime, uploadFile)
    const uploading = gateway.upload(job({ sessionId: 'session-1', childId: 'child-1' }), async () => undefined, controller.signal)
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))
    controller.abort()
    await expect(uploading).rejects.toMatchObject({ code: 'recording-import-cancelled' })
    expect(uploadFile).toHaveBeenCalledTimes(1)
  })
})
it('replays new batch creation without a filename scan after an unknown result', async () => {
  const posts: Array<{path: string; body: Record<string, unknown>}> = []
  const runtime = {
    async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async authenticatedAudioPost(path: string, body: Record<string, unknown>) {
      if (path.endsWith('/strategies')) return [{id:'baseline-sd-asr/20261026'}]
      posts.push({ path, body })
      if (path.endsWith('/new-session')) return { session_id: 'session-1' }
      throw new Error(`unexpected request ${path}`)
    },
  } as unknown as ServiceRuntime
  const input = job({ strategy: 'baseline-sd-asr/20261026', createRequestUID: '0199f000-1234-7123-8123-0123456789ab', batch: { batchId: testBatchID, itemIndex: 0, itemCount: 1, timeZone: 'America/New_York' } })
  const gateway = new AudioRecordingImportGateway(runtime)
  await gateway.ensureSession(input); await gateway.ensureSession(input)
  expect(posts).toHaveLength(2)
  expect(posts[0]).toEqual(posts[1])
  expect(posts[0]!.path).toBe('/api/v1/audio/import-batches/new-session')
  expect(posts[0]!.body).toMatchObject({ strategy: input.strategy, create_request_uid: input.createRequestUID, import_batch: { contract_version: 2, file_sha256: input.sha256, file_size: input.fileSize } })
})

it('never retries a batch admission as an ordinary upload when the backend route disappears', async () => {
  const unavailable = new Error('404 batch admission route unavailable')
  const post = vi.fn().mockRejectedValue(unavailable)
  const runtime = { requireSession: async () => ({ userId: 42 }), authenticatedAudioPost: post } as unknown as ServiceRuntime
  const input = job({ createRequestUID: '0199f000-1234-7123-8123-0123456789ab', batch: { batchId: testBatchID, itemIndex: 0, itemCount: 1, timeZone: 'Asia/Shanghai' } })
  await expect(new AudioRecordingImportGateway(runtime).ensureSession(input)).rejects.toBe(unavailable)
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0]![0]).toBe('/api/v1/audio/import-batches/new-session')
})

it('preserves terminal failure facts when the optional model detail request fails', async () => {
  const gateway = new AudioRecordingImportGateway({
    requireSession: async () => ({userId:42}),
    authenticatedAudioPost: async (path: string) => {
      if (path.endsWith('/get-session-ls')) return {total:1, session_ls:[{...ownerRow('failed', true, true),has_failed_child:true}]}
      throw new Error('model details temporarily unavailable')
    },
  } as unknown as ServiceRuntime)
  const page = await gateway.listOwnerTasks({viewerUserId:42,scope:'completed',toMillis:1725100000000,limit:20,offset:0})
  expect(page.tasks[0].session).toMatchObject({hasFailedChildren:true})
  expect(page.tasks[0].progress).toBeUndefined()
})

describe('bounded owner pagination', () => {
  it('reads a distant page without loading predecessor recordings or their model progress', async () => {
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path.endsWith('/get-session-ls')) return {
        total: 2000,
        session_ls: Array.from({ length: Number(body.limit) }, (_, i) => ownerRow(`session-${Number(body.offset) + i}`, true, true)),
      }
      return { item_ls: [] }
    })
    const gateway = new AudioRecordingImportGateway({ requireSession: async () => ({ userId: 42 }), authenticatedAudioPost: post } as unknown as ServiceRuntime)
    const page = await gateway.listOwnerTasks({ viewerUserId: 42, scope: 'completed', toMillis: 1_725_100_000_000, limit: 20, offset: 900 })
    expect(page.tasks).toHaveLength(20)
    expect(page.tasks[0].session.sessionId).toBe('session-900')
    expect(post.mock.calls.filter(([path]) => path.endsWith('/get-session-ls'))).toHaveLength(1)
    const progress = post.mock.calls.filter(([path]) => path.endsWith('/get-session-deal-status'))
    expect(progress).toHaveLength(1)
    expect(progress[0][1].session_ids).toHaveLength(20)
  })
  function fixture() {
    let viewer = 42
    const rows = Array.from({ length: 205 }, (_, i) => ownerRow(`session-${i}`, true, true))
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path.endsWith('/get-session-ls')) {
        const filtered = rows.filter(row => row.source === body.source)
        return { total: filtered.length, session_ls: filtered.slice(Number(body.offset), Number(body.offset) + Number(body.limit)) }
      }
      return { item_ls: [] }
    })
    const gateway = new AudioRecordingImportGateway({
      async requireSession() { return { userId: viewer, accessToken: 'access', refreshToken: 'refresh' } },
      authenticatedAudioPost: post,
    } as unknown as ServiceRuntime)
    const read = (offset: number) => gateway.listOwnerTasks({ viewerUserId: 42, scope: 'completed', toMillis: 1_725_100_000_000, limit: 50, offset })
    const offsets = () => post.mock.calls.filter(([path]) => path.endsWith('/get-session-ls')).map(([, body]) => body.offset)
    return { rows, gateway, read, offsets, setViewer: (value: number) => { viewer = value } }
  }

  it('does not claim another page when completion changed between count and read', async () => {
    const post = vi.fn(async () => ({ total: 40, session_ls: [] }))
    const gateway = new AudioRecordingImportGateway({ requireSession: async () => ({userId:42}), authenticatedAudioPost:post } as unknown as ServiceRuntime)
    const page = await gateway.listOwnerTasks({viewerUserId:42,scope:'active',toMillis:1725100000000,limit:20,offset:20})
    expect(page.tasks).toEqual([])
    expect(page.hasMore).toBe(false)
    expect(post).toHaveBeenCalledOnce()
  })

  it('reads bounded server-filtered pages without retaining earlier tasks', async () => {
    const f = fixture()
    f.rows[5].source = 1
    const ids: string[] = []
    let offset = 0
    while (true) {
      const page = await f.read(offset)
      ids.push(...page.tasks.map(task => task.session.sessionId))
      offset += page.tasks.length
      if (!page.hasMore) break
    }
    expect(ids).toHaveLength(204)
    expect(new Set(ids).size).toBe(204)
    expect(ids).not.toContain('session-5')
    expect(f.offsets()).toEqual([0, 50, 100, 150, 200])
  })

  it('reads the current server offset after deletion without a stale prefix cache', async () => {
    const f = fixture()
    await f.read(0)
    await f.gateway.deleteOwnerSession({ viewerUserId: 42, sessionId: 'session-0' })
    f.rows.shift()
    const page = await f.read(49)
    expect(page.tasks[0].session.sessionId).toBe('session-50')
    expect(f.offsets()).toEqual([0, 49])
  })

  it('checks account ownership before every requested page', async () => {
    const f = fixture()
    await f.read(0)
    await f.read(50)
    f.setViewer(43)
    await expect(f.read(100)).rejects.toMatchObject({ code: 'recording-import-account-mismatch' })
    expect(f.offsets()).toEqual([0, 50])
  })
})

it('does not silently create the default when an older Audio lacks the selected strategy',async()=>{
 const post=vi.fn(async()=>[])
 const runtime={requireSession:async()=>({userId:42}),authenticatedAudioPost:post} as unknown as ServiceRuntime
 const input=job({strategy:'baseline-sd-asr/20261026',createRequestUID:'0199f000-1234-7123-8123-0123456789ab'})
 await expect(new AudioRecordingImportGateway(runtime).ensureSession(input)).rejects.toMatchObject({code:'recording-strategy-unavailable'})
 expect(post.mock.calls).toHaveLength(1)
})

it('checks names once then replays a registered single-file task after losing the create reply', async () => {
  const taskId = recordingImportBatchID()
  const task = { task_id:taskId, registered:true, createStarted:false }
  const tasks = { [taskId]: task }
  let attempts = 0
  const post = vi.fn(async (path: string) => {
    if (path.endsWith('/check-exist-same-orig')) return {exist_names:[]}
    if (path.endsWith('/new-session')) { if (++attempts === 1) throw new Error('reply lost'); return {session_id:'stable-session'} }
    throw new Error(`Unexpected ${path}`)
  })
  const runtime = { config:{environment:'test'}, requireSession:async () => ({userId:42}), authenticatedAudioPost:post,
    stateStore:{importTasks:async (_scope:string, mutate?: (tasks:unknown) => void) => { mutate?.(tasks); return structuredClone(tasks) }},
  } as unknown as ServiceRuntime
  const gateway = new AudioRecordingImportGateway(runtime), input = job({clientTaskId:taskId})
  await expect(gateway.ensureSession(input)).rejects.toThrow('reply lost')
  expect(task.createStarted).toBe(true)
  expect(await gateway.ensureSession(input)).toBe('stable-session')
  expect(post.mock.calls.filter(call => call[0].endsWith('/check-exist-same-orig'))).toHaveLength(1)
  expect(post.mock.calls.filter(call => call[0].endsWith('/new-session'))).toHaveLength(2)
})

it('includes phone long recordings only for the file surface and advances across filtered voiceprint rows', async () => {
  const rows = [2, 3, 1].map((source, index) => ({ id: `source-${source}`, source, orig_name: `file-${source}.wav`, source_size: 1024, size: 1024, duration: 3000, start_at: 1000, end_at: 4000, create_at: 1000 + index, update_at: 4000, belong_usr: 42, has_finish_spk: true, has_done_child: true }))
  const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (path.endsWith('/get-session-deal-status')) return { item_ls: [] }
    expect(body.source).toBe(0)
    return { total: rows.length, session_ls: rows.slice(Number(body.offset), Number(body.offset) + Number(body.limit)) }
  })
  const gateway = new AudioRecordingImportGateway({ requireSession: async () => ({ userId: 42 }), authenticatedAudioPost: post } as unknown as ServiceRuntime)
  const first = await gateway.listOwnerTasks({ viewerUserId: 42, scope: 'completed', toMillis: 10000, offset: 0, limit: 2, includeLongRecordings: true })
  expect(first.tasks.map(row => row.session.sessionId)).toEqual(['source-2'])
  expect(first).toMatchObject({ hasMore: true, nextOffset: 2 })
  const second = await gateway.listOwnerTasks({ viewerUserId: 42, scope: 'completed', toMillis: 10000, offset: first.nextOffset!, limit: 2, includeLongRecordings: true })
  expect(second.tasks.map(row => row.session.sessionId)).toEqual(['source-1'])
  expect(second).toMatchObject({ hasMore: false, nextOffset: 3 })
})

it('uses an explicit archive zone without workflow support and pauses an uncreated legacy file job with no zone',async()=>{
 const posts:Array<{path:string;body:Record<string,unknown>}>=[]
 const runtime={config:{environment:'test'},requireSession:async()=>({userId:42,accessToken:'access',refreshToken:'refresh'}),
  authenticatedAudioPost:async(path:string,body:Record<string,unknown>)=>{posts.push({path,body});if(path.endsWith('get-session-ls'))return{session_ls:[]};if(path.endsWith('check-exist-same-orig'))return{exist_names:[]};if(path.endsWith('new-session'))return{session_id:'new'};return{}}} as unknown as ServiceRuntime
 const gateway=new AudioRecordingImportGateway(runtime)
 await gateway.ensureSession(job({timeZone:'Asia/Shanghai',startAtMillis:Date.parse('2026-12-03T01:50:21Z')}))
 expect(posts.find(p=>p.path.endsWith('/new-session'))?.body).toMatchObject({tz_offset:8*3600_000,start_at:Date.parse('2026-12-03T01:50:21Z')})
 posts.length=0
 const legacy=job();delete legacy.timeZone
 await expect(gateway.ensureSession(legacy)).rejects.toMatchObject({code:'recording-import-zone-required'})
 expect(posts.some(p=>p.path.endsWith('/new-session'))).toBe(false)
})
