import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeFileViewer } from '../src/client/ArkmeFileViewer.js'
import { writeResponseToWritable } from '../src/client/use-file-save-and-copy.js'
import {
  InlinePreviewSizeError,
  readBoundedArrayBuffer,
  readBoundedText,
} from '../src/client/use-inline-document-loader.js'
import { FileTransfers } from '../src/services/file-transfers.js'
import {
  AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES,
  AVATAR_CACHE_BATCH_MAX_REFS,
  MAX_ARKME_IMAGE_BYTES,
  MediaService,
  avatarThumbnailStorageKey,
  createAvatarThumbnail,
  normalizeWechatAvatarUrl,
  normalizeWechatImportOssKey,
  ossSignedUrlExpiresAtMillis,
} from '../src/services/media-service.js'
import { OssClientManager } from '../src/services/media-service/shared.js'
import { ServiceRuntime, type ArkmeServiceConfig, type PersistedMediaRefRecovery, type StateStore } from '../src/services/service.js'

const fsHook = vi.hoisted(() => ({
  failNextDownloadClose: undefined as Error | undefined,
}))

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (path: Parameters<typeof actual.open>[0], flags?: Parameters<typeof actual.open>[1], mode?: Parameters<typeof actual.open>[2]) => {
      const handle = await actual.open(path, flags, mode)
      if (fsHook.failNextDownloadClose !== undefined && String(path).endsWith('.download')) {
        const failure = fsHook.failNextDownloadClose
        fsHook.failNextDownloadClose = undefined
        const realClose = handle.close.bind(handle)
        Object.defineProperty(handle, 'close', {
          value: async () => {
            await realClose()
            throw failure
          },
        })
      }
      return handle
    },
  }
})

const ossSpyState = vi.hoisted(() => ({
  sharedAgent: { destroy: vi.fn() },
  sharedHttpsAgent: { destroy: vi.fn() },
  created: [] as Array<{ bucket: string; config: Record<string, unknown> }>,
}))

vi.mock('ali-oss', () => ({
  default: class FakeAliOss {
    readonly agent = ossSpyState.sharedAgent
    readonly httpsAgent = ossSpyState.sharedHttpsAgent

    constructor(private readonly config: Record<string, unknown>) {
      ossSpyState.created.push({
        bucket: String(config.bucket ?? ''),
        config,
      })
    }

    signatureUrl(objectPath: string): string {
      const bucket = String(this.config.bucket ?? 'jotmo-userfiles-test')
      return `https://${bucket}.oss-cn-hangzhou.aliyuncs.com/${objectPath}?Expires=4102444800&Signature=mock`
    }
  },
}))

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))
vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: ReactNode) => children,
}))

const tempDirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  ossSpyState.created.length = 0
  ossSpyState.sharedAgent.destroy.mockClear()
  ossSpyState.sharedHttpsAgent.destroy.mockClear()
  fsHook.failNextDownloadClose = undefined
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeConfig(): ArkmeServiceConfig {
  return {
    environment: 'test',
    authBaseUrl: 'https://auth.test',
    subjectBaseUrl: 'https://subject.test',
    recordBaseUrl: 'https://record.test',
    chatBaseUrl: 'https://chat.test',
    botBaseUrl: 'https://bot.test',
    imBaseUrl: 'https://im.test',
    webrtcBaseUrl: 'https://webrtc.test',
    worldBaseUrl: 'https://world.test',
    relationBaseUrl: 'https://relation.test',
    intelligentBaseUrl: 'https://intelligent.test',
    routePath: '/arkme-self/api',
    audioBaseUrl: 'https://audio.test',
    requestTimeoutMs: 5_000,
    maxTextLength: 20_000,
    geetestCaptchaId: 'captcha-test-id-1234567890',
    interwovenMomentsEnabled: true,
  }
}

describe('W3-S3b3 streaming Save As (pipeTo)', () => {
  it('streams Save As via response.body.pipeTo(writable) without calling response.blob()', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    const written: Uint8Array[] = []
    let closed = false
    const writable = new WritableStream<Uint8Array>({
      write(chunk) { written.push(chunk.slice()) },
      close() { closed = true },
    })
    const pickerWritable = Object.assign(writable, {
      async write(data: Blob) {
        const bytes = new Uint8Array(await data.arrayBuffer())
        written.push(bytes)
      },
      async close() {
        if (!writable.locked) await writable.close()
      },
      async abort() {
        if (!writable.locked) await writable.abort()
      },
    })
    const blobSpy = vi.fn(async () => { throw new Error('response.blob() must not be called when streaming') })
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.enqueue(new Uint8Array([4, 5]))
        controller.close()
      },
    }))
    Object.defineProperty(response, 'blob', { value: blobSpy })
    const pipeToSpy = vi.spyOn(response.body!, 'pipeTo')

    vi.stubGlobal('window', {
      WritableStream,
      showSaveFilePicker: async () => ({ createWritable: async () => pickerWritable }),
    })
    vi.stubGlobal('fetch', vi.fn(async () => response))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{
              kind: 'file',
              mediaRef: '',
              fileName: 'big.bin',
              mimeType: 'application/octet-stream',
              size: 5,
              sortOrder: 0,
              localFileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
            }}
            onClose={() => {}}
          />,
        )
      })
      await act(async () => {
        view.root.findByProps({ 'aria-label': '另存为文件' }).props.onClick()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(pipeToSpy).toHaveBeenCalledOnce()
      expect(blobSpy).not.toHaveBeenCalled()
      expect(closed).toBe(true)
      expect(Array.from(Buffer.concat(written))).toEqual([1, 2, 3, 4, 5])
      expect(JSON.stringify(view.toJSON())).toContain('保存成功')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })

  it('aborts and cancels cleanly when streaming Save As fails mid-flight', async () => {
    const controller = new AbortController()
    let sourceCancelled = false
    let sinkAborted = false
    const response = new Response(new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array([1, 2]))
        ctrl.error(new Error('network reset'))
      },
      cancel() { sourceCancelled = true },
    }))
    const writable = new WritableStream<Uint8Array>({
      write() {},
      abort() { sinkAborted = true },
    }) as unknown as Parameters<typeof writeResponseToWritable>[1]

    await expect(writeResponseToWritable(response, writable, controller.signal, WritableStream)).rejects.toThrow('network reset')
    expect(sinkAborted).toBe(true)
    expect(sourceCancelled || response.body?.locked === false).toBe(true)
  })

  it('falls back to buffered write when response.body is unavailable', async () => {
    const writable = { write: vi.fn(async () => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) }
    const response = {
      ok: true,
      body: null,
      blob: vi.fn(async () => new Blob(['hello'])),
      arrayBuffer: vi.fn(async () => new TextEncoder().encode('hello').buffer),
    } as unknown as Response

    const mode = await writeResponseToWritable(response, writable, new AbortController().signal, WritableStream)
    expect(mode).toBe('buffered')
    expect(response.blob).toHaveBeenCalledOnce()
    expect(writable.write).toHaveBeenCalledOnce()
    expect(writable.close).toHaveBeenCalledOnce()
    expect(writable.abort).not.toHaveBeenCalled()
  })
})

describe('W3-S3b3 bounded inline document reader', () => {
  it('rejects oversized Content-Length before reading body chunks', async () => {
    let pulled = false
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull() { pulled = true },
      cancel() { cancelled = true },
    })
    const response = new Response(body, { headers: { 'content-length': String(40 * 1024 * 1024) } })
    const arrayBufferSpy = vi.spyOn(response, 'arrayBuffer')

    await expect(readBoundedArrayBuffer(response, 30 * 1024 * 1024)).rejects.toBeInstanceOf(InlinePreviewSizeError)
    expect(pulled).toBe(false)
    expect(cancelled).toBe(true)
    expect(arrayBufferSpy).not.toHaveBeenCalled()
  })

  it('cancels the stream immediately when chunked bytes exceed maxBytes without Content-Length', async () => {
    let chunksSent = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1
        controller.enqueue(new Uint8Array(40))
      },
      cancel() { cancelled = true },
    })
    const response = new Response(body)

    await expect(readBoundedArrayBuffer(response, 100)).rejects.toBeInstanceOf(InlinePreviewSizeError)
    expect(cancelled).toBe(true)
    expect(chunksSent).toBeLessThanOrEqual(4)
  })

  it('reads multi-chunk UTF-8 text within limit and enforces limit on bodyless mock Response', async () => {
    const encoder = new TextEncoder()
    const streamResponse = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('hello '))
        controller.enqueue(encoder.encode('即我'))
        controller.close()
      },
    }))
    await expect(readBoundedText(streamResponse, 1024)).resolves.toBe('hello 即我')

    const mockBodyless = {
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new Uint8Array(200).buffer,
    } as unknown as Response
    await expect(readBoundedArrayBuffer(mockBodyless, 100)).rejects.toBeInstanceOf(InlinePreviewSizeError)
  })

  it('surfaces InlinePreviewSizeError in ArkmeFileViewer for oversized PDF streams', async () => {
    vi.stubGlobal('document', { body: {}, activeElement: null })
    let cancelled = false
    const pdfStream = new ReadableStream<Uint8Array>({
      pull() {},
      cancel() { cancelled = true },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(pdfStream, {
      headers: { 'content-length': String(31 * 1024 * 1024) },
    })))

    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(
          <ArkmeFileViewer
            block={{
              kind: 'file',
              mediaRef: '',
              fileName: 'report.pdf',
              mimeType: 'application/pdf',
              size: 1024,
              sortOrder: 0,
              localFileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000009',
            }}
            onClose={() => {}}
          />,
        )
      })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
      expect(cancelled).toBe(true)
      expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('30 MB')
    } finally {
      if (view) await act(async () => view.unmount())
    }
  })
})

describe('W3-S3b3 MediaService split, OSS agent lifecycle, and recovery requeue', () => {
  it('preserves all re-exported MediaService helpers and constants', () => {
    expect(MAX_ARKME_IMAGE_BYTES).toBe(2 * 1024 * 1024)
    expect(AVATAR_CACHE_BATCH_MAX_REFS).toBe(64)
    expect(AVATAR_CACHE_BATCH_DEFAULT_BUDGET_BYTES).toBe(2 * 1024 * 1024)
    expect(avatarThumbnailStorageKey('abc')).toBe('thumb128:abc')
    expect(typeof createAvatarThumbnail).toBe('function')
    expect(normalizeWechatAvatarUrl('http://wx.qlogo.cn/mmopen/a')).toBe('https://wx.qlogo.cn/mmopen/a')
    expect(normalizeWechatImportOssKey(11, '11/dir/pic.png', 'test')).toBe('11/dir/pic.png')
    expect(ossSignedUrlExpiresAtMillis('https://example.com/a?Expires=1700000000')).toBe(1_700_000_000_000)
  })

  it('never destroys shared default ali-oss agents on ephemeral signing, eviction, or dispose() and omits unused STS refresh timers', async () => {
    let generation = 0
    const runtime = {
      config: makeConfig(),
      authenticatedAuthGet: vi.fn(async () => ({
        access_key_id: 'ak',
        access_key_secret: 'sk',
        security_token: 'sts',
        expiration: new Date(Date.now() + 30 * 60_000).toISOString(),
      })),
    } as unknown as ServiceRuntime
    const manager = new OssClientManager(runtime, () => generation)

    const creds = await manager.getCredentials({ userId: 1, accessToken: 'a', refreshToken: 'rt-0' })
    await manager.withEphemeralClient({ bucket: 'jotmo-useraudio-test', credentials: creds }, client => {
      return client.signatureUrl('test/path')
    })
    expect(ossSpyState.created[0]?.config).not.toHaveProperty('refreshSTSToken')
    expect(ossSpyState.created[0]?.config).not.toHaveProperty('refreshSTSTokenInterval')
    expect(ossSpyState.sharedAgent.destroy).not.toHaveBeenCalled()
    expect(ossSpyState.sharedHttpsAgent.destroy).not.toHaveBeenCalled()

    // Evict past 16 entries and confirm LRU bound holds without destroying ali-oss shared default agents.
    for (let i = 1; i <= 17; i += 1) {
      await manager.getUserFilesClient({ userId: i, accessToken: 'a', refreshToken: `rt-${i}` })
    }
    expect(manager.credentialCache.size).toBe(16)
    expect(ossSpyState.sharedAgent.destroy).not.toHaveBeenCalled()
    expect(ossSpyState.sharedHttpsAgent.destroy).not.toHaveBeenCalled()

    generation += 1
    manager.dispose()
    expect(manager.credentialCache.size).toBe(0)
    expect(ossSpyState.sharedAgent.destroy).not.toHaveBeenCalled()
    expect(ossSpyState.sharedHttpsAgent.destroy).not.toHaveBeenCalled()
  })

  it('bounds failed media_ref_recovery retention to 256 newest without idle timers, draining <=128 per batch on retry', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const persisted = new Map<string, PersistedMediaRefRecovery>()
    let failWrites = true
    const batchSizes: number[] = []
    const saveMediaRefRecoveries = vi.fn(async (_env: 'test' | 'prod', _userId: number, entries: readonly PersistedMediaRefRecovery[]) => {
      batchSizes.push(entries.length)
      if (failWrites) throw Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' })
      for (const entry of entries) persisted.set(entry.mediaRef, entry)
    })
    const runtime = new ServiceRuntime(
      makeConfig(),
      { read: async () => ({ userId: 11, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} },
      { saveMediaRefRecoveries } as unknown as StateStore,
      vi.fn(),
    )
    const media = new MediaService(runtime, {} as never, {} as never, { recordUid: () => 'rec-1' })

    const makeRaw = (uid: string, fileName: string) => ({
      media_display_items: [{
        file_asset_uid: uid,
        file_name: fileName,
        mime_type: 'image/png',
        file_kind: 1,
        size: 10,
        download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/a.png?Expires=4102444800&Signature=sig',
      }],
    })
    const refresh = { kind: 'record' as const, recordUid: 'rec-1' }
    const blocks = Array.from({ length: 300 }, (_, index) =>
      media.richContentBlocks(makeRaw(`asset-${index}`, `v1-${index}.png`), 11, [], undefined, refresh)[0]!,
    )

    await media.flushPendingMediaRefRecovery()
    expect(saveMediaRefRecoveries).toHaveBeenCalledTimes(1)
    expect(persisted.size).toBe(0)
    // No idle retry timer may be armed after a SQLite failure.
    expect(vi.getTimerCount()).toBe(0)

    // Update one of the retained newest entries; newer metadata must win when DB recovers.
    const latestBlock = blocks[299]!
    media.richContentBlocks(makeRaw('asset-299', 'v2-299.png'), 11, [], undefined, refresh)
    failWrites = false
    await media.flushPendingMediaRefRecovery()
    expect(batchSizes[1]).toBe(128)
    await vi.runAllTimersAsync()
    await media.flushPendingMediaRefRecovery()
    expect(persisted.size).toBe(256)
    expect(persisted.has(blocks[0]!.mediaRef)).toBe(false)
    expect(persisted.get(latestBlock.mediaRef)?.fileName).toBe('v2-299.png')
    media.dispose()
  })
})

describe('W3-S3b3 FileTransfers split and toolStaging quota lock release', () => {
  it('releases reservedBytes and inFlightOps cleanly on failed snapshot, concurrent discard, and corrupt commit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b3-ft-'))
    tempDirs.push(dir)
    const transfers = new FileTransfers(dir, {
      currentUser: async () => 42,
      retainedFileRefs: async () => [],
      validateSource: async () => 'send_to_self:self',
      upload: async () => { throw new Error('unused') },
      send: async () => ({ kind: 'owner_not_accepted', message: 'unused' }),
      fetchMedia: async () => { throw new Error('unused') },
    }, 500 * 1024 * 1024)

    try {
      const batchId1 = '11111111-1111-4111-8111-111111111111'
      async function* overflowSource() {
        yield new Uint8Array(64)
        yield new Uint8Array(64)
      }
      await expect(transfers.createToolStagingSnapshot(42, batchId1, overflowSource(), { maxBytes: 100 }))
        .rejects.toMatchObject({ code: 'file-input-invalid' })
      expect(await readdir(join(dir, '.tool-staging', '42')).catch(() => [])).toEqual([])

      // Concurrent discard while snapshot stream is paused must remove the detached snapshot file.
      const batchId2 = '22222222-2222-4222-8222-222222222222'
      let releaseSecondChunk!: () => void
      const gate = new Promise<void>(resolve => { releaseSecondChunk = resolve })
      async function* pausedSource() {
        yield new Uint8Array(10)
        await gate
        yield new Uint8Array(10)
      }
      const inFlight = transfers.createToolStagingSnapshot(42, batchId2, pausedSource(), { maxBytes: 100 })
      await new Promise(resolve => setTimeout(resolve, 10))
      await transfers.discardToolStagingBatch(42, batchId2)
      releaseSecondChunk()
      await inFlight
      expect(await readdir(join(dir, '.tool-staging', '42')).catch(() => [])).toEqual([])

      // Corrupt sha256 commit must release inFlightOps and allow subsequent batch staging.
      const batchId3 = '33333333-3333-4333-8333-333333333333'
      const created = await transfers.createToolStagingSnapshot(42, batchId3, new Uint8Array([1, 2, 3]), { maxBytes: 100 })
      await expect(transfers.commitToolStagingSnapshot({
        version: 1,
        expectedUserId: 42,
        batchId: batchId3,
        expiresAtMillis: Date.now() + 60_000,
        items: [{
          snapshotId: created.snapshotId,
          fileName: 'bad.bin',
          mimeType: 'application/octet-stream',
          size: 3,
          sha256: '0'.repeat(64),
        }],
      })).rejects.toMatchObject({ code: 'file-stage-snapshot-corrupt' })

      const batchId4 = '44444444-4444-4444-8444-444444444444'
      const followUp = await transfers.createToolStagingSnapshot(42, batchId4, new Uint8Array([7, 8, 9]), { maxBytes: 100 })
      const committed = await transfers.commitToolStagingSnapshot({
        version: 1,
        expectedUserId: 42,
        batchId: batchId4,
        expiresAtMillis: Date.now() + 60_000,
        items: [{
          snapshotId: followUp.snapshotId,
          fileName: 'ok.bin',
          mimeType: 'application/octet-stream',
          size: followUp.size,
          sha256: followUp.sha256,
        }],
      })
      expect(committed).toHaveLength(1)
      expect(committed[0]?.fileName).toBe('ok.bin')
    } finally {
      transfers.dispose()
      await transfers.settled()
    }
  })

  it('fails reception without publishing local file when FileHandle.close() throws EIO, and succeeds on retry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-w3-s3b3-eio-'))
    tempDirs.push(dir)
    const mediaRef = 'arkme-media-v1.55555555-5555-4555-8555-555555555555'
    const transfers = new FileTransfers(dir, {
      currentUser: async () => 42,
      retainedFileRefs: async () => [],
      validateSource: async () => 'send_to_self:self',
      upload: async () => { throw new Error('unused') },
      send: async () => ({ kind: 'owner_not_accepted', message: 'unused' }),
      fetchMedia: async () => ({
        response: new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-length': '4', 'content-type': 'application/octet-stream' },
        }),
        descriptor: { fileName: 'data.bin', mimeType: 'application/octet-stream', size: 4 },
      }),
    }, 500 * 1024 * 1024)

    try {
      fsHook.failNextDownloadClose = Object.assign(new Error('I/O error on close'), { code: 'EIO' })
      await transfers.reception(mediaRef, true)
      await transfers.settled()
      const failed = await transfers.reception(mediaRef, false)
      expect(failed.state).toBe('failed')
      expect(await transfers.files()).toEqual([])

      // Retry without close failure succeeds and publishes the original mapping.
      await transfers.reception(mediaRef, true)
      await transfers.settled()
      const ready = await transfers.reception(mediaRef, false)
      expect(ready.state).toBe('ready')
      expect(ready.file?.size).toBe(4)
      expect(await transfers.files()).toHaveLength(1)
    } finally {
      transfers.dispose()
      await transfers.settled()
    }
  })
})
