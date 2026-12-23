import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { FileTransfers, type FileTransferPorts } from '../src/services/file-transfers.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { createArkmeUploadHandler, createArkmeLocalFileHandler } from '../src/rich-media-routes.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { createArkmeCoreToolDefinitions } from '../src/tools/index.js'

describe('file Host and external SDK transport contract', () => {
  it('stages, reads ranges, queues sends, recovers tasks, and enforces account/origin boundaries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arkme sdk files '))
    let userId = 42
    let sentLocation: unknown
    const upload = vi.fn(async (_path, file) => ({ ...file, fileAssetUid: 'asset-12345678' }))
    const directUpload = vi.fn(async (_path, file) => ({ ...file, fileAssetUid: 'direct-asset' }))
    const send = vi.fn(async input => {
      sentLocation = structuredClone(input.location)
      return { kind: 'owner_accepted' as const, result: {
        sourceRef: input.sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced' as const,
      } }
    })
    const openPath = vi.fn<NonNullable<FileTransferPorts['openPath']>>(async () => {})
    const owner = new FileTransfers(directory, { currentUser: async () => userId, retainedFileRefs: async () => [], validateSource: async () => {}, upload, send, fetchMedia: async () => { throw new Error('not expected') }, openPath }, 1000)
    const facade = {
      fileSessionUser: async () => userId, fileStage: owner.stage.bind(owner), fileReadLocal: owner.readLocal.bind(owner),
      fileCapabilities: owner.capabilities.bind(owner), fileList: owner.files.bind(owner), fileSend: owner.enqueue.bind(owner),
      fileOpenLocal: owner.openLocal.bind(owner), fileOpenLocalFolder: owner.openLocalFolder.bind(owner),
      fileSendTasks: owner.tasks.bind(owner), fileSendRetry: owner.retry.bind(owner), fileSendDiscard: owner.discard.bind(owner),
      fileSendReconcile: owner.reconcile.bind(owner), fileRemove: owner.remove.bind(owner), fileStageBytes: owner.stageBytes.bind(owner),
      uploadLocalFile: directUpload,
    }
    const options = { expectedPort: 0, allowNonLoopback: false, maxUploadBytes: 1000, temporaryDirectory: join(directory, 'temporary') }
    const stage = createArkmeUploadHandler(facade as never, options, 'stage')
    const uploadDirectly = createArkmeUploadHandler(facade as never, options)
    const read = createArkmeLocalFileHandler(facade as never, options)
    const api = createArkmeHostApi(facade as never, options)
    const server = createServer((request, response) => {
      if (request.url?.includes('/files/stage')) void stage(request, response)
      else if (request.url?.endsWith('/upload') === true) void uploadDirectly(request, response)
      else if (request.url?.includes('/files/local')) void read(request, response)
      else void api(request, response)
    })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address(); if (typeof address !== 'object' || !address) throw new Error('missing address')
    options.expectedPort = address.port
    const base = `http://127.0.0.1:${address.port}`
    const sdk = createArkmeSdk({ fetchImpl: (url, init) => fetch(new URL(String(url), base), init) })
    try {
      expect((await sdk.fileCapabilities()).version).toBe(1)
      const file = await sdk.stageFile(new Blob(['abcdefghij'], { type: 'application/pdf' }), { fileName: 'a 中文.pdf', expectedUserId: 42 })
      expect(file).toMatchObject({ fileKind: 4, size: 10 }); expect(upload).not.toHaveBeenCalled()
      const image = await sdk.stageFile(new Blob(['abcdefghij']), { fileName: 'browser-photo.jpg' })
      expect(image).toMatchObject({ fileKind: 1, mimeType: 'image/jpeg', size: 10 })
      const editFile = await sdk.stageFile(new Blob(['abcdefghij']), { fileName: 'edit.pdf', retention: 'references' })
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
      try {
        const next = await sdk.stageFile(new Blob(['abcdefghij']), { fileName: 'next.pdf' })
        await expect(owner.readLocal(editFile.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
        await expect(owner.readLocal(image.fileRef)).resolves.toMatchObject({ file: image })
        await sdk.removeLocalFile(next.fileRef)
      } finally { clock.mockRestore() }
      const invalidRetention = await fetch(`${base}/files/stage`, {
        method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-Arkme-File-Name': 'invalid.pdf', 'X-Arkme-File-Retention': 'anything' }, body: 'abcdefghij',
      })
      expect(invalidRetention.status).toBe(400)
      const directResponse = await fetch(`${base}/media/upload`, {
        method: 'POST',
        headers: { 'content-type': 'audio/mpeg', 'content-length': '10', 'x-arkme-file-name': encodeURIComponent('picked.mp3'), 'x-arkme-expected-user-id': '42' },
        body: 'abcdefghij',
      })
      expect(directResponse.status).toBe(200)
      expect(directUpload).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ fileName: 'picked.mp3', mimeType: 'audio/mpeg', fileKind: 2 }),
        expect.objectContaining({ expectedUserId: 42, signal: expect.any(AbortSignal) }),
      )
      // Images via direct /media/upload remain capped at 50 MiB even when maxUploadBytes is 500 MiB (R1-002).
      const { request: httpRequest } = await import('node:http')
      const oversizedImageStatus = await new Promise<number>((resolveStatus, rejectStatus) => {
        const req = httpRequest(`${base}/media/upload`, {
          method: 'POST',
          headers: {
            'content-type': 'image/jpeg',
            'content-length': String(50 * 1024 * 1024 + 1),
            'x-arkme-file-name': encodeURIComponent('huge.jpg'),
            'x-arkme-expected-user-id': '42',
          },
        }, res => {
          res.resume()
          resolveStatus(res.statusCode ?? 0)
        })
        req.on('error', rejectStatus)
        req.end()
      })
      expect(oversizedImageStatus).toBe(400)
      expect(directUpload).toHaveBeenCalledTimes(1)
      const range = await fetch(new URL(sdk.localFileUrl(file.fileRef), base), { headers: { Range: 'bytes=2-5' } })
      expect(range.status).toBe(206); expect(await range.text()).toBe('cdef')
      expect(range.headers.get('content-range')).toBe('bytes 2-5/10')
      const rejected = await fetch(new URL(sdk.localFileUrl(file.fileRef), base), { headers: { Origin: 'https://untrusted.invalid' } })
      expect(rejected.status).toBe(403)
      const html = await sdk.stageFile(new Blob(['<script>bad()</script>'], { type: 'text/html' }), { fileName: 'untrusted.html' })
      const htmlResponse = await fetch(new URL(sdk.localFileUrl(html.fileRef), base))
      expect(htmlResponse.headers.get('content-disposition')).toMatch(/^attachment;/)
      expect(htmlResponse.headers.get('content-security-policy')).toContain('sandbox')
      await expect(sdk.openLocalFile(file.fileRef)).resolves.toMatchObject({ opened: true, file: { fileRef: file.fileRef } })
      expect(openPath).toHaveBeenCalledOnce()
      await expect(sdk.openLocalFileFolder(file.fileRef)).resolves.toEqual({ folderOpened: true })
      expect(openPath.mock.calls[1]![0]).toBe(join(directory, '42', '.open', file.fileRef))
      let entered!: () => void
      let aborted!: () => void
      const hostEntered = new Promise<void>(resolve => { entered = resolve })
      const hostAborted = new Promise<void>(resolve => { aborted = resolve })
      openPath.mockImplementationOnce((_path, signal) => new Promise((_resolve, reject) => {
        entered()
        signal.addEventListener('abort', () => { aborted(); reject(signal.reason) }, { once: true })
      }))
      const controller = new AbortController()
      const cancelled = expect(sdk.openLocalFileFolder(file.fileRef, controller.signal)).rejects.toBeDefined()
      await hostEntered
      controller.abort()
      await cancelled
      await hostAborted

      const input = {
        sourceRef: 'source', recordUid: '00000000-0000-4000-8000-000000000001', relationUid: '00000000-0000-4000-8000-000000000002',
        fileRefs: [file.fileRef], expectedUserId: 42, content: { textContent: 'hello' },
        location: { latitude: 30.52, longitude: 114.31, capturedAtMillis: 100 },
      }
      const task = await sdk.sendFiles(input); await owner.settled()
      expect(task).not.toHaveProperty('expectedUserId')
      expect((await sdk.sendFiles(input)).taskRef).toBe(task.taskRef)
      const sentTask = (await sdk.fileSendTasks())[0]!
      expect(sentTask.state).toBe('sent')
      expect(sentTask).not.toHaveProperty('location')
      expect(sentLocation).toEqual(input.location)
      expect(upload).toHaveBeenCalledOnce(); expect(send).toHaveBeenCalledOnce()
      const restored = new FileTransfers(directory, {} as never, 1000)
      expect(restored.capabilities().maxAttachments).toBe(9)
      userId = 43
      await expect(sdk.openLocalFileFolder(file.fileRef)).rejects.toMatchObject({ body: { code: 'file-ref-invalid' } })
      expect(openPath).toHaveBeenCalledTimes(3)
      expect(await sdk.localFiles()).toEqual([])
      await expect(sdk.stageFile(new Blob(['abcdefghij']), { fileName: 'wrong-account.pdf', expectedUserId: 42 }))
        .rejects.toMatchObject({ body: { code: 'file-account-changed' } })
      await expect(sdk.upload(new Blob(['abcdefghij'], { type: 'audio/mp4' }), { fileName: 'wrong-account.m4a', expectedUserId: 42 }))
        .rejects.toMatchObject({ body: { code: 'file-account-changed' } })
      await expect(sdk.sendFiles({
        ...input,
        recordUid: '00000000-0000-4000-8000-000000000009',
      })).rejects.toMatchObject({ body: { code: 'file-account-changed' } })
      expect(await readdir(options.temporaryDirectory)).toEqual([])
      expect((await fetch(new URL(sdk.localFileUrl(file.fileRef), base))).status).toBe(400)
      userId = 42
      await sdk.discardFileSend(task.taskRef); await sdk.removeLocalFile(file.fileRef)
      expect((await sdk.localFiles()).map(value => value.fileRef)).toEqual([image.fileRef, html.fileRef])
      expect(await sdk.fileCapabilities()).toMatchObject({ textMessagesVersion: 1 })
      const textTask = await sdk.sendFiles({ ...input, fileRefs: [], content: { textContent: 'SDK 待发送文字', sendAtMillis: 1000 } })
      await owner.settled()
      expect(await sdk.fileSendTasks('source')).toMatchObject([{ taskRef: textTask.taskRef, state: 'sent', content: { sendAtMillis: 1000 } }])
      const tools = createArkmeCoreToolDefinitions(facade as never)
      const sendText = tools.find(tool => tool.name === 'arkme_files_send')!
      const result = await sendText.execute({ source_ref: 'source', file_refs: [], text: '工具待发送文字' }, { callId: 'durable-text-send' } as never)
      expect(JSON.stringify(result)).toContain('工具待发送文字')
      await owner.settled()
      expect(await sdk.fileSendTasks()).toHaveLength(2)
      expect(upload).toHaveBeenCalledOnce()
      expect(send).toHaveBeenCalledTimes(3)
    } finally {
      owner.dispose(); await owner.settled()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('drops a completed temporary body when the account changes before Host acceptance', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arkme route account fence '))
    const temporaryDirectory = join(directory, 'temporary')
    const fileStage = vi.fn()
    let sessionRead = 0
    const service = {
      fileSessionUser: async () => { sessionRead += 1; return sessionRead < 3 ? 42 : 43 },
      fileStage,
    }
    const options = { expectedPort: 0, allowNonLoopback: false, maxUploadBytes: 1000, temporaryDirectory }
    const handler = createArkmeUploadHandler(service as never, options, 'stage')
    const server = createServer((request, response) => { void handler(request, response) })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address(); if (typeof address !== 'object' || !address) throw new Error('missing address')
    options.expectedPort = address.port
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/files/stage`, {
        method: 'POST',
        headers: {
          'content-type': 'application/pdf', 'content-length': '10',
          'x-arkme-file-name': 'account-a.pdf', 'x-arkme-expected-user-id': '42',
        },
        body: 'abcdefghij',
      })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'file-account-changed' } })
      expect(fileStage).not.toHaveBeenCalled()
      expect(await readdir(temporaryDirectory)).toEqual([])
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('rejects an unsupported Host file contract and exposes a disposable polling subscription', async () => {
    const sdk = createArkmeSdk({ fetchImpl: async () => new Response(JSON.stringify({ ok: true, value: { version: 2 } })) })
    await expect(sdk.fileCapabilities()).rejects.toThrow('Unsupported Arkme file contract version 2')
    let signal: AbortSignal | null | undefined
    const reader = createArkmeSdk({ fetchImpl: async (_url, init) => { signal = init?.signal; return new Response(JSON.stringify({ ok: true, value: [] })) } })
    const listener = vi.fn()
    const dispose = reader.subscribeFileSends('source', listener)
    await new Promise(resolve => setTimeout(resolve, 5)); dispose()
    expect(listener).toHaveBeenCalledOnce(); expect(signal?.aborted).toBe(true)
  })
})
