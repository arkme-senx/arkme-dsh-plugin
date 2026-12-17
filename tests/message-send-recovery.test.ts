import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FileTransfers, type FileTransferPorts } from '../src/services/file-transfers.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig } from '../src/services/service.js'
import { ChatService } from '../src/services/chat-service.js'
import { RecordService } from '../src/services/record-service.js'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { createArkmeFileTransfers } from '../src/file-transfer-owner.js'
import { bindSentFileTaskLocals, fileTaskTimelineItem } from '../src/client/file-send-tasks.js'
import type { ArkmeFileSendTask } from '../src/file-transfer-contract.js'

const owners: FileTransfers[] = [], directories: string[] = []
afterEach(async () => { for (const owner of owners.splice(0)) owner.dispose(); vi.useRealTimers(); for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }) })
const input = { sourceRef: 'topic', recordUid: '00000000-0000-4000-8000-000000000001', relationUid: '00000000-0000-4000-8000-000000000002', fileRefs: [], content: { textContent: '保留同一条消息', sendAtMillis: 1000 } }
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'arkme message recovery ')); directories.push(directory)
  let user = 42
  const send = vi.fn<FileTransferPorts['send']>(async request => ({ kind: 'owner_accepted', result: { sourceRef: request.sourceRef, itemUid: request.recordUid, status: 1, localState: 'synced' } }))
  const reconcile = vi.fn<NonNullable<FileTransferPorts['reconcile']>>(async () => undefined)
  const ports: FileTransferPorts = { currentUser: async () => user, validateSource: async ref => ref === 'renamed-topic' ? 'topic' : ref, send, reconcile,
    upload: async () => { throw Error('文字不应上传附件') }, fetchMedia: async () => { throw Error('unexpected download') } }
  const make = () => { const owner = new FileTransfers(directory, ports, 1000); owners.push(owner); return owner }
  return { directory, make, owner: make(), ports, send, reconcile, setUser: (value: number) => { user = value } }
}
it('durably accepts text and freezes its identity/time before the first remote write', async () => {
  const f = await fixture()
  f.send.mockImplementation(async request => {
    const state = JSON.parse(await readFile(join(f.directory, '42', 'text-sends.json'), 'utf8'))
    expect(state.tasks[0]).toMatchObject({ recordUid: input.recordUid, state: 'sending', content: input.content })
    return { kind: 'owner_accepted', result: { sourceRef: request.sourceRef, itemUid: request.recordUid, status: 1, localState: 'synced' } }
  })
  const task = await f.owner.enqueue(input); await f.owner.settled()
  expect((await f.owner.tasks())[0]).toMatchObject({ taskRef: task.taskRef, state: 'sent', content: { sendAtMillis: 1000 } })
  expect(await readFile(join(f.directory, '42', 'text-sends.json'), 'utf8')).not.toContain(input.content.textContent)
  expect(await f.owner.tasks('topic', [])).toEqual([])
  expect(await f.owner.tasks('topic', [task.taskRef])).toMatchObject([{ state: 'sent', content: {} }])
  expect(await f.owner.tasks('renamed-topic')).toMatchObject([{ taskRef: task.taskRef, sourceRef: 'renamed-topic', result: { sourceRef: 'renamed-topic' } }])
  expect(await f.owner.tasks('other-topic')).toEqual([])
  await expect(f.owner.enqueue({ ...input, sourceRef: 'renamed-topic' })).resolves.toMatchObject({ taskRef: task.taskRef })
  await expect(f.owner.enqueue({ ...input, content: { textContent: '不同的内容', sendAtMillis: 1000 } })).rejects.toMatchObject({ code: 'file-send-conflict' })
  await expect(f.owner.enqueue({ ...input, recordUid: crypto.randomUUID(), content: { textContent: '' } })).rejects.toMatchObject({ code: 'file-send-invalid' })
})
it('sends text while a legacy attachment upload is blocked and polls only active status', async () => {
  const f = await fixture()
  let start!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  f.ports.upload = async () => {
    start()
    await gate
    return { fileAssetUid: 'uploaded', fileName: 'slow.txt', mimeType: 'text/plain', size: 4, fileKind: 4 }
  }
  const file = await f.owner.stageBytes(Buffer.from('slow').toString('base64'), { fileName: 'slow.txt', mimeType: 'text/plain' })
  try {
    const attachment = await f.owner.enqueue({ ...input, recordUid: crypto.randomUUID(), fileRefs: [file.fileRef] })
    await started
    const text = await f.owner.enqueue(input)
    await vi.waitFor(async () => expect((await f.owner.tasks('topic')).find(task => task.taskRef === text.taskRef)?.state).toBe('sent'))
    expect(f.send.mock.calls.map(([request]) => request.recordUid)).toEqual([text.recordUid])
    const poll = await f.owner.tasks('topic', [attachment.taskRef])
    expect(poll.map(task => [task.taskRef, task.state, task.content])).toEqual([[attachment.taskRef, 'uploading', {}]])
  } finally { release(); await f.owner.settled() }
})

it('migrates the old ledger once and keeps later text writes out of historical attachment state', async () => {
  const f = await fixture()
  const account = join(f.directory, '42')
  await mkdir(account, { recursive: true })
  const oldText = { ...input, taskRef: 'old-text', state: 'sent', files: [], createdAtMillis: 1000 }
  const oldFile = { ...input, taskRef: 'old-file', recordUid: crypto.randomUUID(), state: 'sent', files: [],
    fileRefs: ['arkme-file-v1.' + crypto.randomUUID()], createdAtMillis: 1000 }
  const fileState = join(account, 'state.json')
  const textState = join(account, 'text-sends.json')
  await writeFile(fileState, JSON.stringify({ version: 1, files: {}, originals: {}, tasks: [oldFile, oldText] }))
  expect((await f.owner.tasks()).map(task => task.taskRef)).toEqual(['old-file', 'old-text'])
  const migratedFiles = await readFile(fileState, 'utf8')
  expect(JSON.parse(migratedFiles).tasks.map((task: {taskRef: string}) => task.taskRef)).toEqual(['old-file'])
  expect(JSON.parse(await readFile(textState, 'utf8')).tasks[0]).toMatchObject({ taskRef: 'old-text', content: { sendAtMillis: 1000 } })
  await f.owner.enqueue({ ...input, recordUid: crypto.randomUUID() })
  await f.owner.settled()
  expect(await readFile(fileState, 'utf8')).toBe(migratedFiles)
  expect((await f.make().tasks()).filter(task => task.state === 'sent')).toHaveLength(3)
})

it('checks restored browser admissions without a retained local receipt before issuing a write', async () => {
  const f = await fixture()
  await expect(f.owner.enqueue(input, {})).rejects.toMatchObject({ code: 'file-send-uncertain' })
  expect(await f.owner.tasks()).toEqual([])
  f.reconcile.mockResolvedValueOnce({ sourceRef: input.sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced' })
  const recovered = await f.owner.enqueue(input, {})
  expect(recovered).toMatchObject({ state: 'sent', content: { sendAtMillis: 1000 } })
  expect(recovered.content.textContent).toBeUndefined()
  expect(f.send).not.toHaveBeenCalled()
  expect((await f.owner.enqueue(input, {})).taskRef).toBe(recovered.taskRef)
  expect(f.reconcile).toHaveBeenCalledTimes(2)
  f.reconcile.mockResolvedValueOnce(null)
  await f.owner.enqueue({ ...input, recordUid: crypto.randomUUID() }, {})
  await f.owner.settled()
  expect(f.send).toHaveBeenCalledOnce()
})

it('backs off a transient rejection and manually retries the same frozen request only once', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', message: '暂时繁忙', code: 'arkme-http-503', retryable: true })
  const task = await f.owner.enqueue(input); await f.owner.settled()
  expect(f.send).toHaveBeenCalledTimes(1)
  expect((await f.owner.tasks())[0]).toMatchObject({ state: 'failed', nextRetryAtMillis: expect.any(Number) })
  await Promise.all([f.owner.retry(task.taskRef), f.owner.retry(task.taskRef)])
  await f.owner.settled(); await vi.advanceTimersByTimeAsync(2000)
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(f.send.mock.calls[0]![0].content).toEqual(f.send.mock.calls[1]![0].content)
  expect((await f.owner.tasks())[0]!.state).toBe('sent')
})

it('waits for failure persistence before scheduling a single manual retry', async () => {
  const f = await fixture()
  f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', message: '暂时繁忙', retryable: true })
  const persistence = f.owner as unknown as { saveTask(userId: number, state: unknown, task: ArkmeFileSendTask): Promise<void> }
  const saveTask = persistence.saveTask.bind(persistence)
  const failed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(persistence, 'saveTask').mockImplementation(async (userId, state, task) => {
    if (task.state === 'failed') {
      failed.resolve()
      await release.promise
    }
    await saveTask(userId, state, task)
  })
  const task = await f.owner.enqueue(input)
  await failed.promise
  const retries = Promise.all([f.owner.retry(task.taskRef), f.owner.retry(task.taskRef)])
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect((await f.owner.tasks())[0]?.state).toBe('failed')
  } finally {
    release.resolve()
    await retries
    await f.owner.settled()
  }
  expect(f.send).toHaveBeenCalledTimes(2)
  expect((await f.owner.tasks())[0]).toMatchObject({ taskRef: task.taskRef, state: 'sent' })
})

it('delivers plain queued notes with rich media disabled and keeps rich content gated', async () => {
  const f = await fixture()
  const runtime = { config: { richMediaSendEnabled: false, maxTextLength: 20_000 }, requireSession: async () => ({ userId: 42 }) }
  const source = { openSourceRef: async () => ({ kind: 'send_to_self', ownerRef: 'self' }), sourceScopeKey: async () => 'self' }
  const createPersonalRecord = vi.fn(async () => ({ record_uid: input.recordUid, status: 1 }))
  const chat = Object.assign(Object.create(ChatService.prototype) as ChatService, {
    runtime, source, profile: {},
    record: { createPersonalRecord },
    realtime: { invalidateRecordProjection: async () => {} },
    withConfirmedSendReferences: async (result: unknown) => result,
  })
  const owner = createArkmeFileTransfers({
    directory: f.directory, maxUploadBytes: 1024, chat,
    runtime: runtime as unknown as Parameters<typeof createArkmeFileTransfers>[0]['runtime'],
    source: source as unknown as Parameters<typeof createArkmeFileTransfers>[0]['source'],
    media: {} as Parameters<typeof createArkmeFileTransfers>[0]['media'],
  })!
  owners.push(owner)
  await owner.enqueue(input)
  await owner.settled()
  expect((await owner.tasks())[0]).toMatchObject({ state: 'sent', result: { itemUid: input.recordUid } })
  expect(createPersonalRecord).toHaveBeenCalledWith('/api/v1/records/create', expect.objectContaining({
    record_uid: input.recordUid, send_at: 1000, text_content: input.content.textContent,
  }), expect.anything(), expect.any(AbortSignal), { trackWriteOutcome: true })

  const markdown = await owner.enqueue({ ...input, recordUid: crypto.randomUUID(), content: { ...input.content, textFormat: 'markdown' } })
  await owner.settled()
  expect((await owner.tasks()).find(task => task.taskRef === markdown.taskRef)).toMatchObject({
    state: 'failed', errorCode: 'rich-content-disabled', retryable: false,
  })
  await expect(chat.sendSourceRich(input.sourceRef, input.content)).rejects.toMatchObject({ code: 'rich-content-disabled' })
  expect(createPersonalRecord).toHaveBeenCalledOnce()
})
it('reconciles an acknowledged write without resending, and does not replay an inconclusive read', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValue({ kind: 'owner_outcome_unknown', code: 'arkme-network-error', message: '连接中断' })
  const task = await f.owner.enqueue(input); await f.owner.settled()
  await vi.advanceTimersByTimeAsync(2000); await f.owner.settled()
  expect(f.reconcile).toHaveBeenCalledOnce(); expect(f.send).toHaveBeenCalledOnce()
  f.reconcile.mockResolvedValue({ sourceRef: input.sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced' })
  await f.owner.retry(task.taskRef); await f.owner.settled()
  expect(f.send).toHaveBeenCalledOnce(); expect((await f.owner.tasks())[0]!.state).toBe('sent')
})
it('replays after an exact negative receipt, but preserves terminal rejection', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown', code: 'arkme-timeout' })
  f.reconcile.mockResolvedValue(null)
  await f.owner.enqueue(input); await f.owner.settled()
  await vi.advanceTimersByTimeAsync(2000); await f.owner.settled()
  expect(f.send).toHaveBeenCalledTimes(2)
  f.send.mockResolvedValue({ kind: 'owner_not_accepted', code: 'permission-denied', message: '无权发送', retryable: false })
  const task = await f.owner.enqueue({ ...input, recordUid: crypto.randomUUID() }); await f.owner.settled()
  await vi.advanceTimersByTimeAsync(120000)
  expect(f.send).toHaveBeenCalledTimes(3)
  await expect(f.owner.retry(task.taskRef)).rejects.toMatchObject({ code: 'permission-denied' })
})
it('restores queued recovery after restart and stops timers/work on account change or disposal', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true })
  await f.owner.enqueue(input); await f.owner.settled(); f.owner.dispose()
  const restarted = f.make(); await restarted.resume()
  await vi.advanceTimersByTimeAsync(2000); await restarted.settled()
  expect(f.send).toHaveBeenCalledTimes(2)
  f.send.mockResolvedValue({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true })
  await restarted.enqueue({ ...input, recordUid: crypto.randomUUID() }); await restarted.settled()
  f.setUser(99); restarted.cancelActive(); await vi.advanceTimersByTimeAsync(120000)
  expect(await restarted.tasks()).toEqual([]); expect(f.send).toHaveBeenCalledTimes(3)
  restarted.dispose(); expect(vi.getTimerCount()).toBe(0)
})
it('caps automatic recovery at six attempts and keeps unsent content for an explicit retry', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValue({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true })
  const task = await f.owner.enqueue(input); await f.owner.settled()
  for (const delay of [2000, 4000, 8000, 16000, 32000, 60000]) { await vi.advanceTimersByTimeAsync(delay); await f.owner.settled() }
  expect(f.send).toHaveBeenCalledTimes(7); expect((await f.owner.tasks())[0]).toMatchObject({ state: 'failed', content: input.content })
  await vi.advanceTimersByTimeAsync(600000); expect(f.send).toHaveBeenCalledTimes(7)
  await f.owner.retry(task.taskRef); await f.owner.settled(); expect(f.send).toHaveBeenCalledTimes(8)
})
it('wakes persisted Chat sends on reconnect and checks unknown outcomes before replay', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const chat = { ...input, sourceRef: 'private-chat' }
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown', code: 'arkme-network-error' })
  const queued = await f.owner.enqueue(chat)
  await f.owner.settled()
  f.owner.dispose()

  const restarted = f.make()
  expect(await restarted.tasks(chat.sourceRef)).toMatchObject([{
    taskRef: queued.taskRef, state: 'uncertain', content: chat.content,
  }])
  f.reconcile.mockResolvedValue(null)
  f.send.mockImplementationOnce(async request => {
    expect(request).toMatchObject(chat)
    return { kind: 'owner_accepted', result: { sourceRef: chat.sourceRef, itemUid: chat.recordUid, status: 1, localState: 'synced' } }
  })
  await restarted.resumeAfterReconnect()
  await vi.advanceTimersByTimeAsync(1)
  await restarted.settled()
  expect(f.reconcile).toHaveBeenCalledOnce()
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(await restarted.tasks(chat.sourceRef)).toMatchObject([{ taskRef: queued.taskRef, state: 'sent' }])
})

it('honors Retry-After and stops recovery when the account disappears', async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', code: 'arkme-http-429', message: 'rate limited', retryable: true, retryAfterMillis: 10_000 })
  await f.owner.enqueue(input); await f.owner.settled()
  await f.owner.resumeAfterReconnect()
  await vi.advanceTimersByTimeAsync(9999); expect(f.send).toHaveBeenCalledOnce()
  f.setUser(99); await vi.advanceTimersByTimeAsync(1); await f.owner.settled()
  expect(f.send).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0)
})
it('reconciles personal record receipts via /records/receipt/get and falls back to exact missing /records/detail on legacy servers', async () => {
  const post = vi.fn()
  const invalidateRecordProjection = vi.fn(async () => {})
  const service = {
    runtime: { requireSession: async () => ({ userId: 42 }), authenticatedPost: post },
    source: { openSourceRef: async () => ({ kind: 'topic', ownerRef: 'topic' }) },
    realtime: { invalidateRecordProjection },
  } as unknown as ChatService
  const check = () => ChatService.prototype.confirmSourceSend.call(service, input)

  // Primary receipt endpoint: not_accepted, active v1 pending (replayable), v2+/deleted pending (inconclusive), and completed (with accepted_at).
  post.mockResolvedValueOnce({ record_uid: input.recordUid, accepted: false, record_exists: false })
  await expect(check()).resolves.toBe(false)
  post.mockResolvedValueOnce({
    record_uid: input.recordUid, accepted: true, accepted_at: 1000,
    record_exists: true, record_status: 1, current_version: 1, completion_status: 'pending',
  })
  await expect(check()).resolves.toBe(false)
  post.mockResolvedValueOnce({
    record_uid: input.recordUid, accepted: true, accepted_at: 1000,
    record_exists: true, record_status: 1, current_version: 2, completion_status: 'pending',
  })
  await expect(check()).resolves.toBeUndefined()
  post.mockResolvedValueOnce({
    record_uid: input.recordUid, accepted: true, accepted_at: 1000,
    record_exists: true, record_status: 2, current_version: 1, completion_status: 'pending',
  })
  await expect(check()).resolves.toBeUndefined()
  post.mockResolvedValueOnce({
    record_uid: input.recordUid, accepted: true, accepted_at: 1000,
    record_exists: true, record_status: 1, current_version: 2, completion_status: 'completed',
  })
  await expect(check()).resolves.toMatchObject({ itemUid: input.recordUid, status: 1, sendAtMillis: 1000, contentSuperseded: true, localState: 'synced' })
  post.mockResolvedValueOnce({
    record_uid: input.recordUid, accepted: true, accepted_at: 1000,
    record_exists: true, record_status: 1, current_version: 1, completion_status: 'completed',
  })
  const activeV1 = await check()
  expect(activeV1).toMatchObject({ itemUid: input.recordUid, status: 1, sendAtMillis: 1000, localState: 'synced' })
  expect((activeV1 as { contentSuperseded?: boolean }).contentSuperseded).toBeUndefined()
  expect(invalidateRecordProjection).toHaveBeenCalledTimes(2)

  // Legacy fallback when both /records/receipt/get and /records/write-receipt/get return 404.
  const route404 = () => new ArkmePluginError('arkme-http-404', 'not found', false, 404, { upstreamStatus: 404 })
  post.mockRejectedValueOnce(route404()).mockRejectedValueOnce(route404())
    .mockRejectedValueOnce(new ArkmePluginError('arkme-code-40001', 'record is not found（服务错误码 40001）', false, 502))
  await expect(check()).resolves.toBe(false)
  post.mockRejectedValueOnce(route404()).mockRejectedValueOnce(route404())
    .mockRejectedValueOnce(new ArkmePluginError('arkme-code-40001', 'record is private', false, 502))
  await expect(check()).rejects.toMatchObject({ code: 'arkme-code-40001' })
  post.mockRejectedValueOnce(route404()).mockRejectedValueOnce(route404())
    .mockResolvedValueOnce({ record_core: { record_uid: input.recordUid, owner_user_id: 99, status: 1 } })
  await expect(check()).rejects.toMatchObject({ code: 'record-send-receipt-unverified' })
  post.mockRejectedValueOnce(route404()).mockRejectedValueOnce(route404())
    .mockResolvedValueOnce({ record_core: { record_uid: input.recordUid, owner_user_id: 42, status: 1 } })
  await expect(check()).resolves.toMatchObject({ itemUid: input.recordUid, localState: 'synced' })
})

it('refreshes stale (>5m) send_at on desktop FileTransfers send_to_self retry and replays authoritative send_at on pending completion without mutating disk task.content (R1-002)', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme self durable stale retry '))
  directories.push(directory)
  vi.useFakeTimers({ toFake: ['Date'] })
  const baseTime = 1_700_000_000_000
  vi.setSystemTime(baseTime)
  const retryTime = baseTime + 10 * 60 * 1000
  vi.setSystemTime(baseTime)

  const recordUidRefresh = '10000000-0000-4000-8000-000000000001'
  const recordUidPending = '10000000-0000-4000-8000-000000000002'
  const recordUidCompleted = '10000000-0000-4000-8000-000000000003'
  const config = {
    environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
    maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
  } as ArkmeServiceConfig
  const sessions = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const stateStore = { uniqueCode: async () => 'test-signing-key' }
  const requests: Array<{ path: string; body: Record<string, unknown>; failPhase: boolean }> = []
  let failPhase = true
  const fetchImpl = vi.fn(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    requests.push({ path, body, failPhase })
    if (path === '/api/v1/records/attachments/capability') {
      return new Response(JSON.stringify({ code: 0, data: { supported: false } }), { status: 200 })
    }
    if (path === '/api/v1/records/create') {
      if (failPhase) {
        throw new TypeError('connection dropped after server write')
      }
      return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1 } }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      if (body.record_uid === recordUidRefresh) {
        return new Response(JSON.stringify({
          code: 0, data: { record_uid: recordUidRefresh, revision_uid: '', accepted: false, record_exists: false },
        }), { status: 200 })
      }
      if (body.record_uid === recordUidPending) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: recordUidPending, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 1, completion_status: 'pending',
          },
        }), { status: 200 })
      }
      if (body.record_uid === recordUidCompleted) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: recordUidCompleted, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 2, completion_status: 'completed',
          },
        }), { status: 200 })
      }
    }
    throw new Error(`unexpected ${path}`)
  }) as typeof fetch

  const runtime = new ServiceRuntime(config, sessions, stateStore as never, fetchImpl)
  const source = {
    openSourceRef: async () => ({ kind: 'send_to_self' as const, ownerRef: 'self' }),
    sourceScopeKey: async () => 'self',
  }
  const record = new RecordService(runtime, {} as never, source as never)
  record.selfRoles = {
    prepare: vi.fn(async () => ({ role_id: 'role-1', name: '角色' })),
    acknowledge: vi.fn(async () => {}),
  } as never
  const realtime = { invalidateRecordProjection: vi.fn(async () => {}) }
  const chat = new ChatService(
    runtime, source as never, {} as never, {} as never, record, {} as never, {} as never, {} as never, realtime as never,
  )
  const owner = createArkmeFileTransfers({
    directory,
    maxUploadBytes: 1024,
    runtime,
    source: source as never,
    media: {} as never,
    chat,
  })!
  owners.push(owner)

  const makeInput = (recordUid: string, textContent: string) => ({
    sourceRef: 'self-source',
    recordUid,
    relationUid: recordUid,
    fileRefs: [],
    content: { textContent, sendAtMillis: baseTime },
  })

  // Run each case sequentially so ordered same-source text tasks never mask one another.
  for (const [uid, text, expectedResultSendAt] of [
    [recordUidRefresh, '离线超时重传快记', retryTime],
    [recordUidPending, '首发部分落库快记', baseTime],
    [recordUidCompleted, '首发已完成快记', baseTime],
  ] as const) {
    failPhase = true
    vi.setSystemTime(baseTime)
    const task = await owner.enqueue(makeInput(uid, text))
    await owner.settled()

    failPhase = false
    vi.setSystemTime(retryTime)
    await owner.retry(task.taskRef)
    await owner.settled()
    const settledTask = (await owner.tasks()).find(t => t.taskRef === task.taskRef)!
    expect(settledTask).toMatchObject({
      state: 'sent',
      createdAtMillis: baseTime,
      content: { sendAtMillis: baseTime },
      result: { sendAtMillis: expectedResultSendAt },
    })
    // R2-004: confirmed bubble uses authoritative result.sendAtMillis while disk task.content stays frozen.
    expect(fileTaskTimelineItem(settledTask).sendAtMillis).toBe(expectedResultSendAt)
  }

  const retryCreates = requests.filter(r => !r.failPhase && r.path === '/api/v1/records/create')
  expect(retryCreates.map(r => [r.body.record_uid, r.body.send_at, r.body.self_role_snapshot !== undefined])).toEqual([
    [recordUidRefresh, retryTime, true],
    [recordUidPending, baseTime, false],
  ])
  // Completed v2 record settled directly via receipt without any create replay after initial drop.
  expect(retryCreates.some(r => r.body.record_uid === recordUidCompleted)).toBe(false)

  // R2-001: admission recovery (>5m with no prior Host task) refreshes send_at when unaccepted,
  // preserves exact 5m boundary, and settles immediately with authoritative sendAtMillis when completed.
  const recoveryStaleUid = '10000000-0000-4000-8000-000000000011'
  const recoveryExactUid = '10000000-0000-4000-8000-000000000012'
  const recoveryCompletedUid = '10000000-0000-4000-8000-000000000013'
  const recoveryV2PendingUid = '10000000-0000-4000-8000-000000000014'
  let v2PendingCompleted = false
  fetchImpl.mockImplementation(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    requests.push({ path, body, failPhase: false })
    if (path === '/api/v1/records/attachments/capability') {
      return new Response(JSON.stringify({ code: 0, data: { supported: false } }), { status: 200 })
    }
    if (path === '/api/v1/records/create') {
      return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1 } }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      if (body.record_uid === recoveryCompletedUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: recoveryCompletedUid, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 1, completion_status: 'completed',
          },
        }), { status: 200 })
      }
      if (body.record_uid === recoveryV2PendingUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: recoveryV2PendingUid, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 2,
            completion_status: v2PendingCompleted ? 'completed' : 'pending',
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0, data: { record_uid: body.record_uid, revision_uid: '', accepted: false, record_exists: false },
      }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  })

  requests.length = 0
  vi.setSystemTime(retryTime)
  const recStale = await owner.enqueue(makeInput(recoveryStaleUid, '浏览器意图超时恢复'), { signal: new AbortController().signal })
  await owner.settled()
  const recStaleFinal = (await owner.tasks()).find(t => t.taskRef === recStale.taskRef)!
  expect(recStaleFinal).toMatchObject({ state: 'sent', content: { sendAtMillis: baseTime }, result: { sendAtMillis: retryTime } })
  expect(fileTaskTimelineItem(recStaleFinal).sendAtMillis).toBe(retryTime)

  vi.setSystemTime(baseTime + 5 * 60 * 1000)
  const recExact = await owner.enqueue(makeInput(recoveryExactUid, '恰好5分钟恢复'), { signal: new AbortController().signal })
  await owner.settled()
  expect((await owner.tasks()).find(t => t.taskRef === recExact.taskRef)).toMatchObject({
    state: 'sent', content: { sendAtMillis: baseTime }, result: { sendAtMillis: baseTime },
  })

  vi.setSystemTime(retryTime)
  const recCompleted = await owner.enqueue(makeInput(recoveryCompletedUid, '已落库完成恢复'), { signal: new AbortController().signal })
  await owner.settled()
  expect((await owner.tasks()).find(t => t.taskRef === recCompleted.taskRef)).toMatchObject({
    state: 'sent', content: { sendAtMillis: baseTime }, result: { sendAtMillis: baseTime },
  })

  // R2-002: admission recovery on edited v2 pending-completion stays uncertain without issuing v1 create, then settles on completed.
  await expect(owner.enqueue(makeInput(recoveryV2PendingUid, '已编辑待完成恢复'), { signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'file-send-uncertain' })
  v2PendingCompleted = true
  const recV2Done = await owner.enqueue(makeInput(recoveryV2PendingUid, '已编辑待完成恢复'), { signal: new AbortController().signal })
  await owner.settled()
  expect((await owner.tasks()).find(t => t.taskRef === recV2Done.taskRef)).toMatchObject({
    state: 'sent', result: { sendAtMillis: baseTime },
  })

  expect(requests.filter(r => r.path === '/api/v1/records/create').map(r => [r.body.record_uid, r.body.send_at])).toEqual([
    [recoveryStaleUid, retryTime],
    [recoveryExactUid, baseTime],
  ])

  // R3-001: legacy pre-upgrade ledger without any recovery marker (intent >10m old, Host createdAtMillis 1m old)
  // still refreshes send_at when unaccepted and preserves receipt accepted_at when already accepted.
  const legacyUnacceptedUid = '10000000-0000-4000-8000-000000000021'
  const legacyAcceptedUid = '10000000-0000-4000-8000-000000000022'
  const legacyDir = await mkdtemp(join(tmpdir(), 'arkme legacy stale ledger '))
  directories.push(legacyDir)
  await mkdir(join(legacyDir, '42'), { recursive: true })
  const legacyNow = baseTime + 10 * 60 * 1000
  const hostCreatedRecently = legacyNow - 60_000
  await writeFile(join(legacyDir, '42', 'text-sends.json'), JSON.stringify({
    version: 1,
    tasks: [
      {
        taskRef: 'arkme-send-v1.legacy-unaccepted',
        sourceRef: 'self-source',
        sourceKey: 'send_to_self:self',
        recordUid: legacyUnacceptedUid,
        relationUid: legacyUnacceptedUid,
        fileRefs: [],
        files: [],
        content: { textContent: '存量未受理快记', sendAtMillis: baseTime },
        createdAtMillis: hostCreatedRecently,
        state: 'failed',
        retryable: true,
        retryAttempts: 1,
        delivery: 'legacy',
      },
      {
        taskRef: 'arkme-send-v1.legacy-accepted',
        sourceRef: 'self-source',
        sourceKey: 'send_to_self:self',
        recordUid: legacyAcceptedUid,
        relationUid: legacyAcceptedUid,
        fileRefs: [],
        files: [],
        content: { textContent: '存量已受理快记', sendAtMillis: baseTime },
        createdAtMillis: hostCreatedRecently,
        state: 'failed',
        retryable: true,
        retryAttempts: 1,
        delivery: 'legacy',
      },
    ],
  }), 'utf8')
  const legacyRequests: Array<{ path: string; body: Record<string, unknown> }> = []
  fetchImpl.mockImplementation(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    legacyRequests.push({ path, body })
    if (path === '/api/v1/records/attachments/capability') {
      return new Response(JSON.stringify({ code: 0, data: { supported: false } }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      if (body.record_uid === legacyAcceptedUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: legacyAcceptedUid, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 1, completion_status: 'completed',
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0, data: { record_uid: body.record_uid, revision_uid: '', accepted: false, record_exists: false },
      }), { status: 200 })
    }
    if (path === '/api/v1/records/create') {
      return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1, version: 1, send_at: body.send_at } }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  })
  const legacyOwner = createArkmeFileTransfers({
    directory: legacyDir,
    maxUploadBytes: 1024,
    runtime,
    source: source as never,
    media: {} as never,
    chat,
  })!
  owners.push(legacyOwner)
  vi.setSystemTime(legacyNow)
  await legacyOwner.retry('arkme-send-v1.legacy-unaccepted')
  await legacyOwner.settled()
  await legacyOwner.retry('arkme-send-v1.legacy-accepted')
  await legacyOwner.settled()
  const legacyTasks = await legacyOwner.tasks()
  expect(legacyTasks.find(t => t.taskRef === 'arkme-send-v1.legacy-unaccepted')).toMatchObject({
    state: 'sent', createdAtMillis: hostCreatedRecently, content: { sendAtMillis: baseTime }, result: { sendAtMillis: legacyNow },
  })
  expect(legacyTasks.find(t => t.taskRef === 'arkme-send-v1.legacy-accepted')).toMatchObject({
    state: 'sent', createdAtMillis: hostCreatedRecently, content: { sendAtMillis: baseTime }, result: { sendAtMillis: baseTime },
  })
  expect(legacyRequests.filter(r => r.path === '/api/v1/records/create').map(r => [r.body.record_uid, r.body.send_at])).toEqual([
    [legacyUnacceptedUid, legacyNow],
    [legacyAcceptedUid, baseTime],
  ])
})

it('normalizes topic creation record_status for active v1 tags/action refs and marks v2+/deleted topic replay contentSuperseded (R4-001/R4-002/R4-003)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const baseTime = 1_700_000_000_000
  vi.setSystemTime(baseTime)
  const retryTime = baseTime + 10 * 60 * 1000
  const topicActiveUid = '10000000-0000-4000-8000-000000000031'
  const topicDeletedReplayUid = '10000000-0000-4000-8000-000000000032'
  const config = {
    environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
    maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
  } as ArkmeServiceConfig
  const sessions = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const stateStore = { uniqueCode: async () => 'test-signing-key' }
  const topicRequests: Array<{ path: string; body: Record<string, unknown> }> = []
  const fetchImpl = vi.fn(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    topicRequests.push({ path, body })
    if (path === '/api/v1/topics/records/create') {
      const uid = String(body.record_uid)
      if (uid === topicActiveUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: uid,
            record_status: 1,
            topic_uid: 'topic-1',
            rel_uid: 'rel-1',
            relation_status: 1,
            version: 1,
            send_at: baseTime,
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          record_uid: uid,
          record_status: 2,
          topic_uid: 'topic-1',
          rel_uid: 'rel-2',
          relation_status: 2,
          version: 2,
          send_at: baseTime,
        },
      }), { status: 200 })
    }
    if (path === '/api/v1/records/tags/set') {
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          record_uid: body.record_uid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 1, completion_status: 'pending',
        },
      }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  }) as typeof fetch
  const runtime = new ServiceRuntime(config, sessions, stateStore as never, fetchImpl)
  const topicSource = {
    openSourceRef: async () => ({ kind: 'topic' as const, ownerRef: 'topic-1' }),
    sourceScopeKey: async () => 'topic:topic-1',
  }
  const record = new RecordService(runtime, {} as never, topicSource as never)
  const realtime = { invalidateRecordProjection: vi.fn(async () => {}) }
  const topicChat = new ChatService(
    runtime, topicSource as never, {} as never, {} as never, record, {} as never, {} as never, {} as never, realtime as never,
  )
  vi.setSystemTime(baseTime)
  const activeTopicRes = await topicChat.sendSourceRich(
    'topic-source',
    { textContent: '#项目 主题笔记', sendAtMillis: baseTime },
    { recordUid: topicActiveUid, relationUid: topicActiveUid, allowPlainText: true },
  )
  expect(activeTopicRes).toMatchObject({ itemUid: topicActiveUid, status: 1, sendAtMillis: baseTime, localState: 'synced' })
  expect(activeTopicRes.messageActionRef).toBeTruthy()
  expect(activeTopicRes.recordTopicAssignmentRef).toBeTruthy()
  expect(activeTopicRes.contentSuperseded).toBeUndefined()
  expect(topicRequests.filter(r => r.path === '/api/v1/records/tags/set')).toHaveLength(1)

  topicRequests.length = 0
  vi.setSystemTime(retryTime)
  const deletedReplayRes = await topicChat.sendSourceRich(
    'topic-source',
    { textContent: '#旧标签 待重放主题', sendAtMillis: baseTime },
    { recordUid: topicDeletedReplayUid, relationUid: topicDeletedReplayUid, allowPlainText: true, refreshStalePersonalSendAt: true },
  )
  expect(deletedReplayRes).toMatchObject({
    itemUid: topicDeletedReplayUid, status: 2, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced',
  })
  expect(deletedReplayRes.messageActionRef).toBeUndefined()
  expect(topicRequests.filter(r => r.path === '/api/v1/records/tags/set')).toHaveLength(0)

  // R4-002: bindSentFileTaskLocals must not bind old pre-edit local file blocks when contentSuperseded is true.
  const supersededTask: ArkmeFileSendTask = {
    taskRef: 'arkme-send-v1.superseded-file',
    sourceRef: 'self-source',
    recordUid: topicDeletedReplayUid,
    relationUid: topicDeletedReplayUid,
    fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000099'],
    files: [{
      fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000099',
      fileName: 'old.png',
      mimeType: 'image/png',
      size: 128,
      fileKind: 1,
      progress: { phase: 'ready', sentBytes: 128, totalBytes: 128 },
      asset: { fileAssetUid: 'asset-old', fileName: 'old.png', mimeType: 'image/png', size: 128, fileKind: 1 },
    }],
    content: { textContent: 'old caption', sendAtMillis: baseTime },
    createdAtMillis: baseTime,
    state: 'sent',
    result: deletedReplayRes,
  }
  const v2Item = {
    itemUid: topicDeletedReplayUid,
    textContent: 'edited caption',
    sendAtMillis: baseTime,
    senderName: '我',
    isMe: true,
    status: 1,
    contentBlocks: [{ kind: 'image' as const, mediaRef: 'remote', fileAssetUid: 'asset-old', fileName: 'old.png', mimeType: 'image/png', size: 128, sortOrder: 0 }],
  }
  expect(bindSentFileTaskLocals(v2Item, [supersededTask])).toBe(v2Item)
})

it.each(['private_chat', 'group_chat'])('holds scalar %s messages until a lost receipt resolves across restart', async kind => {
  const f = await fixture()
  const first = { ...input, sourceRef: kind + ':one' }
  const later = { ...first, recordUid: crypto.randomUUID() }
  const other = { ...first, sourceRef: kind + ':two', recordUid: crypto.randomUUID() }
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown', code: 'arkme-network-error' })
  const uncertain = await f.owner.enqueue(first)
  await f.owner.settled()
  f.owner.dispose()
  const owner = f.make()
  await owner.resume()
  await owner.enqueue(later)
  await owner.enqueue(other)
  await vi.waitFor(async () => expect((await owner.tasks(other.sourceRef))[0]?.state).toBe('sent'))
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, other.recordUid])
  f.reconcile.mockResolvedValue({ sourceRef: first.sourceRef, itemUid: first.recordUid, status: 1, localState: 'synced' })
  await owner.reconcile(uncertain.taskRef)
  await owner.settled()
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, other.recordUid, later.recordUid])
})

it('retries reading the original ledger after a temporary load failure and resumes it in the same Host', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true })
  const task = await f.owner.enqueue(input)
  await f.owner.settled()
  f.owner.dispose()
  const path = join(f.directory, '42', 'text-sends.json')
  const saved = await readFile(path, 'utf8')
  await writeFile(path, '{')
  const owner = f.make()
  await expect(owner.resume()).rejects.toMatchObject({ code: 'file-state-invalid' })
  expect(f.send).toHaveBeenCalledOnce()
  await writeFile(path, saved)
  await owner.resume()
  await vi.advanceTimersByTimeAsync(2001)
  await owner.settled()
  expect(await owner.tasks()).toMatchObject([{ taskRef: task.taskRef, state: 'sent' }])
  expect(f.send).toHaveBeenCalledTimes(2)
})

it('checkpoints a reconnect once per changed ledger and preserves retry deadlines after a failed write', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  f.send.mockResolvedValue({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true })
  for (let i = 0; i < 10; i++) await f.owner.enqueue({ ...input, recordUid: crypto.randomUUID() })
  await f.owner.settled()
  const before = await f.owner.tasks()
  const persistence = f.owner as unknown as { writeState(user: number, name: string, state: object): Promise<void> }
  const writes = vi.spyOn(persistence, 'writeState')
  writes.mockRejectedValueOnce(new Error('volume unavailable'))
  await expect(f.owner.resumeAfterReconnect()).rejects.toThrow('volume unavailable')
  expect(await f.owner.tasks()).toEqual(before)
  writes.mockClear()
  await f.owner.resumeAfterReconnect()
  expect(writes.mock.calls.map(call => call[1])).toEqual(['text-sends.json'])
  expect((await f.owner.tasks()).every(task => task.nextRetryAtMillis === Date.now())).toBe(true)
})

it('releases the next scalar chat message after reconciliation reports a permanent rejection', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const first = { ...input, sourceRef: 'group_chat:one' }
  const later = { ...first, recordUid: crypto.randomUUID() }
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
  await f.owner.enqueue(first)
  await f.owner.settled()
  await f.owner.enqueue(later)
  f.reconcile.mockRejectedValueOnce(new ArkmePluginError('team-identity-receipt-conflict', '身份不同', false, 409))
  await vi.advanceTimersByTimeAsync(2001)
  await f.owner.settled()
  expect((await f.owner.tasks()).map(task => [task.recordUid, task.state])).toEqual([
    [first.recordUid, 'uncertain'], [later.recordUid, 'sent'],
  ])
  expect((await f.owner.tasks())[0]?.retryable).toBe(false)
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, later.recordUid])
})

it('keeps the original scalar message first when a user retries after receipt checks are exhausted', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const first = { ...input, sourceRef: 'private_chat:one' }
  const later = { ...first, recordUid: crypto.randomUUID() }
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
  const original = await f.owner.enqueue(first)
  await f.owner.settled()
  for (const delay of [2000, 4000, 8000, 16000, 32000, 60000]) {
    await vi.advanceTimersByTimeAsync(delay)
    await f.owner.settled()
  }
  expect((await f.owner.tasks())[0]?.nextRetryAtMillis).toBeUndefined()
  await f.owner.enqueue(later)
  f.reconcile.mockResolvedValueOnce(null)
  await Promise.all([f.owner.retry(original.taskRef), f.owner.retry(original.taskRef)])
  await f.owner.settled()
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, first.recordUid, later.recordUid])
})

it('retains an uncertain task when disk persistence fails during a manual exact-negative retry', async () => {
  const f = await fixture()
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
  const task = await f.owner.enqueue(input)
  await f.owner.settled()
  const before = await f.owner.tasks()
  f.reconcile.mockResolvedValue(null)
  const persistence = f.owner as unknown as { writeState(user: number, name: string, state: object): Promise<void> }
  vi.spyOn(persistence, 'writeState').mockRejectedValueOnce(new Error('volume unavailable'))
  await expect(f.owner.retry(task.taskRef)).rejects.toThrow('volume unavailable')
  expect(await f.owner.tasks()).toEqual(before)
  expect(f.send).toHaveBeenCalledOnce()
  await f.owner.retry(task.taskRef)
  await f.owner.settled()
  expect(await f.owner.tasks()).toMatchObject([{ taskRef: task.taskRef, state: 'sent' }])
})

it.each(['admission', 'receipt claim'])('recovers a transient disk failure at automatic %s without stranding a chat or refilling the budget', async stage => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const first = { ...input, sourceRef: 'private_chat:one' }
  const later = { ...first, recordUid: crypto.randomUUID() }
  const other = { ...input, sourceRef: 'group_chat:two', recordUid: crypto.randomUUID() }
  const offline = { kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true } as const
  f.send.mockResolvedValueOnce(stage === 'admission' ? offline : { kind: 'owner_outcome_unknown', code: 'arkme-network-error' })
  const original = await f.owner.enqueue(first)
  await f.owner.settled()
  f.reconcile.mockResolvedValue(null)
  await f.owner.enqueue(later)
  let failedCheckpoint = false
  const persistence = f.owner as unknown as { saveTask(user: number, state: unknown, task: ArkmeFileSendTask): Promise<void> }
  const save = persistence.saveTask.bind(persistence)
  vi.spyOn(persistence, 'saveTask').mockImplementation(async (user, state, task) => {
    if (!failedCheckpoint && task.taskRef === original.taskRef && task.state === (stage === 'admission' ? 'queued' : 'uncertain')) {
      failedCheckpoint = true
      throw new Error('temporary disk failure')
    }
    return save(user, state, task)
  })
  await vi.advanceTimersByTimeAsync(2001)
  await vi.waitFor(() => expect(failedCheckpoint).toBe(true))
  const receipt = await f.owner.enqueue(other)
  await vi.waitFor(async () => expect((await f.owner.tasks()).find(task => task.taskRef === receipt.taskRef)?.state).toBe('sent'))
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, other.recordUid])
  for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(1000)
  await vi.waitFor(async () => expect((await f.owner.tasks()).every(task => task.state === 'sent')).toBe(true))
  expect(f.send.mock.calls.map(([req]) => req.recordUid)).toEqual([first.recordUid, other.recordUid, first.recordUid, later.recordUid])
  expect((await f.owner.tasks()).find(task => task.taskRef === original.taskRef)?.retryAttempts).toBe(1)
})

it('preserves the sixth automatic resend when its negative receipt succeeds but the enqueue checkpoint fails', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
  const initial = await f.owner.enqueue(input)
  await f.owner.settled()
  for (const delay of [2000, 4000, 8000, 16000, 32000]) {
    await vi.advanceTimersByTimeAsync(delay)
    await f.owner.settled()
  }
  expect((await f.owner.tasks())[0]?.retryAttempts).toBe(5)
  f.reconcile.mockResolvedValueOnce(null)
  const persistence = f.owner as unknown as { saveTask(user: number, state: unknown, task: ArkmeFileSendTask): Promise<void> }
  const save = persistence.saveTask.bind(persistence)
  let fail = true
  vi.spyOn(persistence, 'saveTask').mockImplementation(async (user, state, task) => {
    if (fail && task.state === 'queued') { fail = false; throw new Error('temporarily offline volume') }
    await save(user, state, task)
  })
  await vi.advanceTimersByTimeAsync(60000)
  await f.owner.settled()
  expect(await f.owner.tasks()).toMatchObject([{ state: 'failed', retryAttempts: 5 }])
  expect(f.send).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(60000)
  await f.owner.settled()
  expect(await f.owner.tasks()).toMatchObject([{ taskRef: initial.taskRef, state: 'sent', retryAttempts: 6 }])
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(f.reconcile).toHaveBeenCalledTimes(6)
})

it('propagates contentSuperseded and authoritative sendAtMillis on direct sendSourceText for send_to_self and topic (R5-001)', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme direct text superseded '))
  directories.push(directory)
  vi.useFakeTimers({ toFake: ['Date'] })
  const baseTime = 1_700_000_000_000
  vi.setSystemTime(baseTime)
  const retryTime = baseTime + 10 * 60 * 1000
  const selfV2Uid = '20000000-0000-4000-8000-000000000001'
  const selfDeletedUid = '20000000-0000-4000-8000-000000000002'
  const selfRefreshedV1Uid = '20000000-0000-4000-8000-000000000003'
  const topicActiveUid = '20000000-0000-4000-8000-000000000004'
  const topicV2Uid = '20000000-0000-4000-8000-000000000005'
  const config = {
    environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
    maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
  } as ArkmeServiceConfig
  const sessions = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
  const stateStore = db
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  let failFirstCreate = true
  const fetchImpl = vi.fn(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    requests.push({ path, body })
    if (path === '/api/v1/records/create') {
      if (failFirstCreate) {
        return new Response(JSON.stringify({ code: 50000, message: 'temporary offline' }), { status: 500 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: { record_uid: body.record_uid, status: 1, version: 1, send_at: body.send_at },
      }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      const uid = String(body.record_uid)
      if (uid === selfV2Uid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 2, completion_status: 'completed',
          },
        }), { status: 200 })
      }
      if (uid === selfDeletedUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1,
            accepted_at: baseTime, record_exists: true, record_status: 2, current_version: 2, completion_status: 'completed',
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: { record_uid: uid, accepted: false, record_exists: false },
      }), { status: 200 })
    }
    if (path === '/api/v1/topics/records/create') {
      const uid = String(body.record_uid)
      if (uid === topicActiveUid) {
        return new Response(JSON.stringify({
          code: 0,
          data: { record_uid: uid, record_status: 1, version: 1, send_at: retryTime + 5_000 },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: { record_uid: uid, record_status: 1, version: 2, send_at: baseTime },
      }), { status: 200 })
    }
    if (path === '/api/v1/records/tags/set') {
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  }) as typeof fetch

  try {
    const runtime = new ServiceRuntime(config, sessions, stateStore, fetchImpl)
    const sourcePort = {
      openSourceRef: async (ref: string) => ref === 'topic-source'
        ? { kind: 'topic' as const, ownerRef: 'topic-1' }
        : { kind: 'send_to_self' as const, ownerRef: 'self' },
      sourceScopeKey: async (s: { kind: string; ownerRef: string }) => `${s.kind}:${s.ownerRef}`,
    }
    const record = new RecordService(runtime, {} as never, sourcePort as never)
    const realtime = { invalidateRecordProjection: vi.fn(async () => {}) }
    const chat = new ChatService(
      runtime, sourcePort as never, {} as never, {} as never, record, {} as never, {} as never, {} as never, realtime as never,
    )

    vi.setSystemTime(baseTime)
    await expect(chat.sendSourceText('self-source', '#旧标签 已编辑直发', { recordUid: selfV2Uid })).resolves.toMatchObject({ localState: 'failed' })
    await expect(chat.sendSourceText('self-source', '#旧标签 已删除直发', { recordUid: selfDeletedUid })).resolves.toMatchObject({ localState: 'failed' })
    await expect(chat.sendSourceText('self-source', '#活跃 刷新时间直发', { recordUid: selfRefreshedV1Uid })).resolves.toMatchObject({ localState: 'failed' })

    failFirstCreate = false
    requests.length = 0
    vi.setSystemTime(retryTime)

    const v2Res = await chat.sendSourceText('self-source', '#旧标签 已编辑直发', { recordUid: selfV2Uid })
    expect(v2Res).toMatchObject({
      itemUid: selfV2Uid, status: 1, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced',
    })
    expect(v2Res.messageActionRef).toBeUndefined()
    expect(v2Res.recordTopicAssignmentRef).toBeUndefined()

    const delRes = await chat.sendSourceText('self-source', '#旧标签 已删除直发', { recordUid: selfDeletedUid })
    expect(delRes).toMatchObject({
      itemUid: selfDeletedUid, status: 2, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced',
    })
    expect(delRes.messageActionRef).toBeUndefined()
    expect(delRes.recordTopicAssignmentRef).toBeUndefined()

    const activeV1Res = await chat.sendSourceText('self-source', '#活跃 刷新时间直发', { recordUid: selfRefreshedV1Uid })
    expect(activeV1Res).toMatchObject({
      itemUid: selfRefreshedV1Uid, status: 1, sendAtMillis: retryTime, localState: 'synced',
    })
    expect(activeV1Res.contentSuperseded).toBeUndefined()
    expect(activeV1Res.messageActionRef).toBeTruthy()
    expect(activeV1Res.recordTopicAssignmentRef).toBeTruthy()

    // Stale v2/deleted pending rows discarded; active v1 promoted to synced cache with refreshed time.
    expect(await stateStore.listPending(42)).toEqual([])
    expect(requests.filter(r => r.path === '/api/v1/records/tags/set').map(r => r.body.record_uid)).toEqual([selfRefreshedV1Uid])

    // Topic direct sendSourceText reads real record_status + version + send_at.
    requests.length = 0
    const topicActive = await chat.sendSourceText('topic-source', '#主题标签 活跃正文', { recordUid: topicActiveUid })
    expect(topicActive).toMatchObject({
      itemUid: topicActiveUid, status: 1, sendAtMillis: retryTime + 5_000, localState: 'synced',
    })
    expect(topicActive.contentSuperseded).toBeUndefined()
    expect(topicActive.messageActionRef).toBeTruthy()
    expect(topicActive.recordTopicAssignmentRef).toBeTruthy()

    const topicV2 = await chat.sendSourceText('topic-source', '#旧主题标签 已编辑正文', { recordUid: topicV2Uid })
    expect(topicV2).toMatchObject({
      itemUid: topicV2Uid, status: 1, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced',
    })
    expect(topicV2.messageActionRef).toBeUndefined()
    expect(topicV2.recordTopicAssignmentRef).toBeUndefined()
    expect(requests.filter(r => r.path === '/api/v1/records/tags/set').map(r => r.body.record_uid)).toEqual([topicActiveUid])
  } finally {
    db.close()
  }
})

it('preserves contentSuperseded across progressive attachment queued/uploading/failed states while still uploading surviving v2 slots (R5-001)', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme progressive superseded '))
  directories.push(directory)
  vi.useFakeTimers({ toFake: ['Date'] })
  const baseTime = 1_700_000_000_000
  vi.setSystemTime(baseTime)
  const uid = '20000000-0000-4000-8000-000000000011'
  const config = {
    environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
    maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
  } as ArkmeServiceConfig
  const sessions = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const stateStore = { uniqueCode: async () => 'test-signing-key' }
  let receiptReconciled = false
  const fetchImpl = vi.fn(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    if (path === '/api/v1/records/attachments/capability') {
      return new Response(JSON.stringify({ code: 0, data: { supported: true, max_attachments: 20 } }), { status: 200 })
    }
    if (path === '/api/v1/records/create') {
      throw new ArkmePluginError('arkme-network-error', 'connection reset after send', true, 502, { writeOutcomeUnknown: true })
    }
    if (path === '/api/v1/records/receipt/get') {
      receiptReconciled = true
      return new Response(JSON.stringify({
        code: 0,
        data: {
          record_uid: body.record_uid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 2, completion_status: 'completed',
        },
      }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  }) as typeof fetch

  const runtime = new ServiceRuntime(config, sessions, stateStore as never, fetchImpl)
  const sourcePort = {
    openSourceRef: async () => ({ kind: 'send_to_self' as const, ownerRef: 'self' }),
    sourceScopeKey: async () => 'send_to_self:self',
  }
  const record = new RecordService(runtime, {} as never, sourcePort as never)
  const realtime = { invalidateRecordProjection: vi.fn(async () => {}) }
  const chat = new ChatService(
    runtime, sourcePort as never, {} as never, {} as never, record, {} as never, {} as never, {} as never, realtime as never,
  )

  let reconcileAttachmentsAttempt = 0
  const uploadedTargets: Array<{ record_uid: string; attachment_uid: string }> = []
  let uploadingSnapshot: ArkmeFileSendTask | undefined
  let expectedAttachmentUid = ''
  const owner = new FileTransfers(directory, {
    currentUser: async () => 42,
    validateSource: async () => 'self',
    upload: async () => { throw new Error('should use progressive upload') },
    fetchMedia: async () => { throw new Error('unexpected download') },
    progressive: {
      supported: async () => true,
      reconcile: async () => {
        reconcileAttachmentsAttempt += 1
        if (reconcileAttachmentsAttempt === 1) {
          uploadingSnapshot = (await owner.tasks('self-source')).find(t => t.recordUid === uid)
          throw new ArkmePluginError('attachment-reconcile-temp', '附件核对暂时失败', true, 502)
        }
        return [{
          attachmentUid: expectedAttachmentUid,
          generation: 1,
          state: reconcileAttachmentsAttempt === 2 ? 'pending' : 'ready',
          ...(reconcileAttachmentsAttempt >= 3 ? { fileAssetUid: 'asset-surviving-v2' } : {}),
        }]
      },
      retry: async () => [],
      upload: async (_path, file, _onProgress, _userId, _signal, target) => {
        uploadedTargets.push({ record_uid: target.record_uid, attachment_uid: target.attachment_uid })
        return { fileAssetUid: 'asset-surviving-v2', fileName: file.fileName, mimeType: file.mimeType, size: file.size, fileKind: file.fileKind }
      },
    },
    send: async (sendInput, assets, backgroundSound, _userId, signal, pending) => {
      try {
        const result = await chat.sendSourceRich(sendInput.sourceRef, {
          ...sendInput.content,
          assets,
          ...(backgroundSound === undefined ? {} : { backgroundSound }),
          ...(pending === undefined ? {} : { pendingAttachments: pending }),
        }, {
          recordUid: sendInput.recordUid,
          relationUid: sendInput.relationUid,
          allowPlainText: true,
          refreshStalePersonalSendAt: true,
          ...(signal === undefined ? {} : { signal }),
        })
        return { kind: 'owner_accepted', result }
      } catch (error) {
        if (error instanceof ArkmePluginError && error.writeOutcomeUnknown) {
          return { kind: 'owner_outcome_unknown', code: error.code, message: error.message }
        }
        throw error
      }
    },
    reconcile: async (task, signal) => {
      const confirmed = await chat.confirmSourceSend(task, signal)
      if (confirmed === false) return null
      return confirmed ?? undefined
    },
  })
  owners.push(owner)

  vi.setSystemTime(baseTime)
  const staged = await owner.stageBytes(Buffer.from('fake-png-bytes').toString('base64'), { fileName: 'surviving.png', mimeType: 'image/png' })
  expectedAttachmentUid = `pa-${createHash('sha256').update(`${uid}:${staged.fileRef}`).digest('hex')}`
  const enqueued = await owner.enqueue({
    sourceRef: 'self-source',
    recordUid: uid,
    relationUid: uid,
    fileRefs: [staged.fileRef],
    content: {
      textContent: '旧版渐进附件正文',
      sendAtMillis: baseTime,
    },
  })
  await owner.settled()
  expect((await owner.tasks('self-source'))[0]?.state).toBe('uncertain')

  // Reconcile gets completed v2 receipt -> contentSuperseded: true in queued -> uploading -> failed!
  const queuedTask = await owner.reconcile(enqueued.taskRef)
  expect(queuedTask.state).toBe('queued')
  expect(queuedTask.result).toMatchObject({ itemUid: uid, status: 1, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced' })
  await owner.settled()
  expect(receiptReconciled).toBe(true)
  expect(uploadingSnapshot?.state).toBe('uploading')
  expect(uploadingSnapshot?.result).toMatchObject({ itemUid: uid, status: 1, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced' })
  const failedTask = (await owner.tasks('self-source'))[0]!
  expect(failedTask.state).toBe('failed')
  expect(failedTask.result).toMatchObject({ itemUid: uid, status: 1, sendAtMillis: baseTime, contentSuperseded: true, localState: 'synced' })

  // Retrying the progressive task uploads the surviving v2 attachment slot without re-sending the record body.
  await owner.retry(enqueued.taskRef)
  await owner.settled()
  const finalTask = (await owner.tasks('self-source'))[0]!
  expect(finalTask.state).toBe('sent')
  expect(finalTask.result).toMatchObject({ itemUid: uid, status: 1, sendAtMillis: baseTime, recordVersion: 2, contentSuperseded: true, localState: 'synced' })
  expect(uploadedTargets).toEqual([{ record_uid: uid, attachment_uid: expectedAttachmentUid }])
})

it('preserves backend 40001 rejection on conflicting body/topic sends while settling verified frozen replays via server equality check or stale-version receipt (R7-003)', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme 40001 conflict guard '))
  directories.push(directory)
  vi.useFakeTimers({ toFake: ['Date'] })
  const baseTime = 1_700_000_000_000
  vi.setSystemTime(baseTime)
  const retryWithin5m = baseTime + 60 * 1000
  const retryAfter5m = baseTime + 10 * 60 * 1000
  const existingTopicAUid = '30000000-0000-4000-8000-000000000001'
  const selfWithin5mV2Uid = '30000000-0000-4000-8000-000000000004'
  const selfConflictNewUid = '30000000-0000-4000-8000-000000000005'
  const topicRaceExactUid = '30000000-0000-4000-8000-000000000006'
  const topicRaceConflictUid = '30000000-0000-4000-8000-000000000007'
  const topicForwardRejectedUid = '30000000-0000-4000-8000-000000000008'
  const config = {
    environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
    maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
  } as ArkmeServiceConfig
  const sessions = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  let failSelfInitial = true
  // Simulate real jotmo-record server store: validates exact (origin/topic_uid, text_content, send_at) on active v1,
  // and returns ErrRecordStaleVersion ("record version is stale") on v2+.
  const serverRecords = new Map<string, { topicUid: string; text: string; sendAt: number; status: number; version: number }>([
    [existingTopicAUid, { topicUid: 'topic-A', text: '主题A原正文', sendAt: baseTime, status: 1, version: 1 }],
    [selfConflictNewUid, { topicUid: '', text: '服务端原正文', sendAt: baseTime, status: 1, version: 1 }],
  ])
  const precheckCounts = new Map<string, number>()

  const fetchImpl = vi.fn(async (urlInput, init) => {
    const path = new URL(String(urlInput)).pathname
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    requests.push({ path, body })
    const uid = String(body.record_uid ?? '')
    if (path === '/api/v1/records/create' || path === '/api/v1/topics/records/create') {
      if (uid === selfWithin5mV2Uid && failSelfInitial) {
        return new Response(JSON.stringify({ code: 50000, message: 'lost initial response' }), { status: 500 })
      }
      // Race simulation: record lands on server AFTER precheck saw not_accepted and BEFORE create arrives.
      if (uid === topicRaceExactUid && !serverRecords.has(uid)) {
        serverRecords.set(uid, { topicUid: 'topic-A', text: '#重放 正确正文', sendAt: baseTime, status: 1, version: 1 })
      }
      if (uid === topicRaceConflictUid && !serverRecords.has(uid)) {
        serverRecords.set(uid, { topicUid: 'topic-A', text: '主题A的另一条正文', sendAt: baseTime, status: 1, version: 1 })
      }
      const existing = serverRecords.get(uid)
      if (existing) {
        if (existing.version > 1 || existing.status !== 1) {
          return new Response(JSON.stringify({ code: 40001, message: 'record version is stale' }), { status: 200 })
        }
        const incomingTopic = path === '/api/v1/topics/records/create' ? String(body.topic_uid ?? '') : ''
        if (existing.topicUid === incomingTopic && existing.text === String(body.text_content ?? '') && existing.sendAt === Number(body.send_at)) {
          return new Response(JSON.stringify({
            code: 0,
            data: path === '/api/v1/topics/records/create'
              ? { record_uid: uid, record_status: existing.status, topic_uid: incomingTopic, version: existing.version, send_at: existing.sendAt }
              : { record_uid: uid, status: existing.status, version: existing.version, send_at: existing.sendAt },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 40001, message: 'record core has conflict in same version' }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 40001, message: 'record core has conflict in same version' }), { status: 200 })
    }
    if (path === '/api/v1/records/receipt/get') {
      const count = (precheckCounts.get(uid) ?? 0) + 1
      precheckCounts.set(uid, count)
      const existing = serverRecords.get(uid)
      if (!existing) {
        return new Response(JSON.stringify({ code: 0, data: { record_uid: uid, accepted: false, record_exists: false } }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: existing.sendAt, record_exists: true, record_status: existing.status,
          current_version: existing.version, completion_status: 'completed',
        },
      }), { status: 200 })
    }
    if (path === '/api/v1/records/tags/set') {
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    }
    throw new Error(`unexpected ${path}`)
  }) as typeof fetch

  try {
    const runtime = new ServiceRuntime(config, sessions, db, fetchImpl)
    const sourcePort = {
      openSourceRef: async (ref: string) => ref === 'topic-A'
        ? { kind: 'topic' as const, ownerRef: 'topic-A' }
        : ref === 'topic-B'
          ? { kind: 'topic' as const, ownerRef: 'topic-B' }
          : { kind: 'send_to_self' as const, ownerRef: 'self' },
      sourceScopeKey: async (s: { kind: string; ownerRef: string }) => `${s.kind}:${s.ownerRef}`,
    }
    const record = new RecordService(runtime, {} as never, sourcePort as never)
    const realtime = { invalidateRecordProjection: vi.fn(async () => {}) }
    const chat = new ChatService(
      runtime, sourcePort as never, {} as never, {} as never, record, {} as never, {} as never, {} as never, realtime as never,
    )

    // Seed <5m frozen pending self note whose first response was lost, then edited to v2 on server.
    vi.setSystemTime(baseTime)
    await expect(chat.sendSourceText('self-source', '#标签 五分钟内被编辑', { recordUid: selfWithin5mV2Uid }))
      .resolves.toMatchObject({ localState: 'failed' })
    failSelfInitial = false
    serverRecords.set(selfWithin5mV2Uid, { topicUid: '', text: '他端新版v2正文', sendAt: baseTime, status: 1, version: 2 })

    requests.length = 0
    vi.setSystemTime(retryWithin5m)

    // 1. Conflicting direct sends with existing Topic A UID (different body in Topic A, or moved to Topic B) MUST reject with 40001 and NEVER sign refs or sync tags.
    await expect(chat.sendSourceText('topic-A', '#冲突 改了正文', { recordUid: existingTopicAUid }))
      .rejects.toMatchObject({ code: 'arkme-code-40001' })
    await expect(chat.sendSourceText('topic-B', '主题A原正文', { recordUid: existingTopicAUid }))
      .rejects.toMatchObject({ code: 'arkme-code-40001' })
    const richAsset = { fileAssetUid: 'asset-direct-rich-1', fileName: 'direct.png', mimeType: 'image/png', size: 128, fileKind: 1 as const }
    await expect(chat.sendSourceRich('topic-B', { textContent: '主题A原正文', assets: [richAsset] }, { recordUid: existingTopicAUid }))
      .rejects.toMatchObject({ code: 'arkme-code-40001' })
    // Brand-new self send reusing an existing UID with conflicting body must NOT mark local text synced!
    const conflictedSelf = await chat.sendSourceText('self-source', '#冲突 改写本地正文', { recordUid: selfConflictNewUid })
    expect(conflictedSelf).toMatchObject({ itemUid: selfConflictNewUid, status: 0, localState: 'failed' })
    expect(conflictedSelf.messageActionRef).toBeUndefined()
    expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === selfConflictNewUid && i.localState === 'synced')).toBeUndefined()
    expect(requests.filter(r => r.path === '/api/v1/records/receipt/get')).toEqual([])

    // 2. Frozen <5m retries hitting ErrRecordStaleVersion ("record version is stale") reconcile cleanly
    //    with contentSuperseded (for both RecordService self text and durable FileTransfers sendSourceRich),
    //    while <5m durable sendSourceRich hitting same-version body/topic conflict still rejects with 40001.
    const selfV2 = await chat.sendSourceText('self-source', '#标签 五分钟内被编辑', { recordUid: selfWithin5mV2Uid })
    expect(selfV2).toMatchObject({
      itemUid: selfWithin5mV2Uid, status: 1, sendAtMillis: baseTime, recordVersion: 2, contentSuperseded: true, localState: 'synced',
    })
    expect(selfV2.messageActionRef).toBeUndefined()
    expect((await db.listPending(42)).find(i => i.recordUid === selfWithin5mV2Uid)).toBeUndefined()

    const durableWithin5mV2 = await chat.sendSourceRich('self-source', { textContent: '#标签 五分钟内被编辑', sendAtMillis: baseTime }, {
      recordUid: selfWithin5mV2Uid, allowPlainText: true, refreshStalePersonalSendAt: true,
    })
    expect(durableWithin5mV2).toMatchObject({
      itemUid: selfWithin5mV2Uid, status: 1, sendAtMillis: baseTime, recordVersion: 2, contentSuperseded: true, localState: 'synced',
    })
    expect(durableWithin5mV2.messageActionRef).toBeUndefined()
    await expect(chat.sendSourceRich('topic-B', { textContent: '主题A原正文', sendAtMillis: baseTime }, {
      recordUid: existingTopicAUid, allowPlainText: true, refreshStalePersonalSendAt: true,
    })).rejects.toMatchObject({ code: 'arkme-code-40001' })

    // 3. >5m refreshed durable retry race against active v1:
    //    - Exact command replay succeeds because server verifies identical (topic_uid, text, accepted_at).
    //    - Conflicting target topic (Topic B vs Topic A) STILL rejects with 40001 on replay and NEVER signs refs or syncs tags.
    requests.length = 0
    vi.setSystemTime(retryAfter5m)
    const exactRaceRes = await chat.sendSourceRich('topic-A', { textContent: '#重放 正确正文', sendAtMillis: baseTime }, {
      recordUid: topicRaceExactUid, allowPlainText: true, refreshStalePersonalSendAt: true,
    })
    expect(exactRaceRes).toMatchObject({ itemUid: topicRaceExactUid, status: 1, sendAtMillis: baseTime, recordVersion: 1, localState: 'synced' })
    expect(exactRaceRes.messageActionRef).toBeTruthy()
    expect(exactRaceRes.recordTopicAssignmentRef).toBeTruthy()
    expect(requests.filter(r => r.path === '/api/v1/records/tags/set').map(r => r.body.record_uid)).toEqual([topicRaceExactUid])

    requests.length = 0
    await expect(chat.sendSourceRich('topic-B', { textContent: '#冲突 换了主题', sendAtMillis: baseTime }, {
      recordUid: topicRaceConflictUid, allowPlainText: true, refreshStalePersonalSendAt: true,
    })).rejects.toMatchObject({ code: 'arkme-code-40001' })
    expect(requests.filter(r => r.path === '/api/v1/records/tags/set')).toEqual([])

    // 3b. >5m precheck directly hitting an existing active v1 record in Topic A STILL replays create(accepted_at)
    //     so Topic B / conflicting body is rejected by jotmo-record instead of settling from UID receipt alone (R8-002).
    requests.length = 0
    vi.setSystemTime(retryAfter5m + 5_000)
    await expect(chat.sendSourceRich('topic-B', { textContent: '#预查冲突 主题B复用主题A的UID', sendAtMillis: baseTime }, {
      recordUid: existingTopicAUid, allowPlainText: true, refreshStalePersonalSendAt: true,
    })).rejects.toMatchObject({ code: 'arkme-code-40001' })
    expect(requests.filter(r => r.path === '/api/v1/topics/records/create').map(r => [r.body.topic_uid, r.body.send_at])).toEqual([
      ['topic-B', baseTime],
    ])
    expect(requests.filter(r => r.path === '/api/v1/records/tags/set')).toEqual([])

    // 4. Forwarded topic excerpt hitting 40001 does NOT query receipt and preserves frozen rejection semantics.
    requests.length = 0
    const quote = '原文片段'
    const forwardText = `${quote}\n\n附言`
    const frozenDigest = createHash('sha256').update(quote).digest('hex')
    await expect(chat.sendSourceExcerpt('topic-A', forwardText, {
      schema_version: 1,
      kind: 'forward',
      quote_start: 0,
      quote_end: quote.length,
      note_start: quote.length + 2,
      frozen_digest: frozenDigest,
      source: { kind: 'record', record_uid: '00000000-0000-4000-8000-000000000099', owner_user_id: 42 },
    }, { recordUid: topicForwardRejectedUid, sendAtMillis: baseTime, expectedUserId: 42 }))
      .rejects.toMatchObject({ code: 'arkme-code-40001' })
    expect(requests.filter(r => r.path === '/api/v1/records/receipt/get')).toEqual([])
  } finally {
    db.close()
  }
})
