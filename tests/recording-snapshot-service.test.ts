import { expect, it, vi } from 'vitest'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import type { ServiceRuntime } from '../src/services/service.js'

function fixture() {
  let userId = 42
  const post = vi.fn(async () => ({ status: 'unknown' }))
  const job = vi.fn(async () => ({ sessionId: 'audio-id' }))
  const runtime = { config: { environment: 'test', interwovenMomentsEnabled: true }, subscribeAccountScope: () => () => {}, requireSession: async () => ({ userId }), authenticatedAudioPost: post, stateStore: { getRecordingImportJob: job } } as unknown as ServiceRuntime
  const service = new RecordingService(runtime, {} as RecordingServiceDependencies)
  const openSession = vi.spyOn(service as any, 'openRecordingImportSessionRef').mockImplementation(async (ref) => {
    if (ref === 'foreign') throw new Error('foreign account ref')
    return { sessionId: 'audio-id' }
  })
  vi.spyOn(service as any, 'openRecordingImportRef').mockResolvedValue({ userId: 42, jobId: 'job' })
  return { service, post, job, openSession, changeAccount: () => { userId = 43 } }
}
it('queries owned opaque session refs without deriving historical metadata', async () => {
  const f = fixture()
  expect(await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)).toEqual({ status: 'unknown' })
  expect(f.post).toHaveBeenCalledWith('/api/v1/audio/get-recording-snapshot', { session_id: 'audio-id' }, { userId: 42 }, undefined, { bypassCache: true })
})
it('resolves durable import refs for independent snapshot writes', async () => {
  const f = fixture(), location = { status: 'timeout' as const, coordinate_system: 'wgs84' as const }
  await f.service.recordingSnapshot({ accountKey: 'test:42', importRef: 'local', upload_location: location }, true)
  expect(f.job).toHaveBeenCalledWith(42, 'job')
  expect(f.post).toHaveBeenCalledWith('/api/v1/audio/recording-snapshot', { session_id: 'audio-id', upload_location: location }, { userId: 42 }, undefined, { bypassCache: true })
})
it('rejects foreign account and refs before reaching Audio', async () => {
  const f = fixture()
  await expect(f.service.recordingSnapshot({ accountKey: 'test:9', sessionRef: 'owned' }, true)).rejects.toThrow('账号已切换')
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'foreign' }, false)).rejects.toThrow('foreign')
  expect(f.post).not.toHaveBeenCalled()
})
it('makes absent remote session retryable without touching the upload job', async () => {
  const f = fixture(); f.job.mockResolvedValueOnce({} as any)
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', importRef: 'local' }, true)).rejects.toMatchObject({ code: 'recording-snapshot-pending', retryable: true })
  expect(f.post).not.toHaveBeenCalled()
})
it('discards a detail response if account changes in flight', async () => {
  const f = fixture(); f.post.mockImplementationOnce(async () => { f.changeAccount(); return { status: 'uploaded' } })
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)).rejects.toThrow('账号已切换')
})
