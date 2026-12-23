import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { DingTalkArchiveService } from '../src/services/dingtalk-archive-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../src/services/service.js'
import { dingTalkImportingPercent, isDingTalkImportStalled } from '../src/client/dingtalk-archive-store.js'
import {
  DINGTALK_IMAGE_PREVIEW_MAX_BYTES,
  isDingTalkImageAttachmentCandidate,
  sniffDingTalkImageMimeType,
  type ArkmeDingTalkArchiveSummary,
} from '../src/dingtalk-archive-contract.js'

const HEX_SCOPE = 'a'.repeat(64)
const HEX_CID = 'b'.repeat(64)
const HEX_MID = 'c'.repeat(64)
const HEX_SHA = 'd'.repeat(64)

function createMockRuntime(authenticatedDataPost: ReturnType<typeof vi.fn>) {
  return {
    requireSession: vi.fn().mockResolvedValue({ userId: 11, accessToken: 'tok', refreshToken: 'ref' }),
    requestScope: vi.fn().mockReturnValue('prod:11'),
    authenticatedDataPost,
  } as unknown as ServiceRuntime
}

describe('DingTalkArchiveService', () => {
  it('returns disabled summary silently when backend responds archive_disabled', async () => {
    const post = vi.fn().mockRejectedValue(
      new ArkmeUpstreamResponseError('arkme-code-400', 'invalid', false, 502, { error_code: 'archive_disabled' }),
    )
    const service = new DingTalkArchiveService(createMockRuntime(post))
    const summary = await service.summary()
    expect(summary.state).toBe('disabled')
    expect(summary.hasArchive).toBe(false)
    expect(post).toHaveBeenCalledWith(
      '/api/v1/import/dingtalk/summary',
      { owner_id: 11 },
      expect.objectContaining({ userId: 11 }),
      undefined,
      expect.objectContaining({ key: 'dingtalk-archive-summary' }),
    )
  })

  it('maps importing summary, progressive chats, messages, and files_pending accurately', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({
        state: 'importing',
        has_archive: true,
        server_time: 1766390100000,
        active_batches: [{
          batch_id: '65f000000000000000000001',
          status: 'uploading',
          digest: HEX_SHA,
          scope: HEX_SCOPE,
          cutoff: '2026-12-12T00:00:00+08:00',
          gaps: 0,
          include_files: true,
          total: 1000,
          part_count: 5,
          created_at: 1766390000000,
          updated_at: 1766390005000,
          received: 250,
          added: 250,
          existing: 0,
          placeholders: 0,
          files: 3,
          bytes: 1024,
        }],
        completed_batches: 0,
        deleting_batches: 0,
        completed_messages: 0,
        completed_messages_exact: true,
        uploading_received: 250,
        uploading_total: 1000,
        uploading_added: 250,
        can_read_progressive: true,
      })
      .mockResolvedValueOnce({
        items: [{
          scope: HEX_SCOPE,
          cid: HEX_CID,
          kind: 'group',
          chat: '研发群',
          count: 12,
          last_at: 1766300000000,
          last_sender: '张三',
          last_sender_key: HEX_MID,
          last_text: '请查收最新排期',
          last_typ: 'text',
          last_display: 'text',
        }],
        cursor: 'c1',
        self_sender_by_scope: {
          [HEX_SCOPE]: HEX_SHA,
          'not-a-hex-scope': HEX_MID,
        },
      })
      .mockResolvedValueOnce({
        items: [{
          scope: HEX_SCOPE,
          cid: HEX_CID,
          mid: HEX_MID,
          chat: '研发群',
          kind: 'group',
          sent_at: 1766300000000,
          typ: 'file',
          sender: '张三',
          text: '请查收',
          display: 'media',
          files_available: false,
          files_pending: true,
          assets: [{ sha256: HEX_SHA, size: 120, name: 'spec.pdf', gap: '' }],
        }],
        cursor: '',
      })

    const service = new DingTalkArchiveService(createMockRuntime(post))
    const summary = await service.summary()
    expect(summary.state).toBe('importing')
    expect(dingTalkImportingPercent(summary)).toBe(25)
    expect(isDingTalkImportStalled(summary)).toBe(true)

    const chats = await service.chats({ kind: 'group', q: '研发' })
    expect(post.mock.calls[1]![1]).toEqual({ owner_id: 11, include_uploading: true, kind: 'group', q: '研发' })
    expect(chats.items).toHaveLength(1)
    expect(chats.items[0]).toMatchObject({
      lastSender: '张三',
      lastSenderKey: HEX_MID,
      lastText: '请查收最新排期',
      lastTyp: 'text',
      lastDisplay: 'text',
    })
    expect(chats.selfSenderByScope).toEqual({ [HEX_SCOPE]: HEX_SHA })
    expect(chats.cursor).toBe('c1')

    const msgs = await service.messages({ scope: HEX_SCOPE, cid: HEX_CID })
    expect(post.mock.calls[2]![1]).toEqual({ owner_id: 11, include_uploading: true, scope: HEX_SCOPE, cid: HEX_CID })
    expect(msgs.items[0]!.attachments[0]).toMatchObject({
      available: false,
      pending: true,
      reason: '原件待核验完成后可下载',
    })
  })

  it('sanitizes stale_preview and rejects invalid download offsets before hitting upstream', async () => {
    const post = vi.fn().mockRejectedValue(
      new ArkmeUpstreamResponseError('arkme-code-400', 'sensitive-debug-payload', false, 502, { error_code: 'stale_preview' }),
    )
    const service = new DingTalkArchiveService(createMockRuntime(post))
    await expect(service.messages({ cursor: 'old' })).rejects.toMatchObject({
      code: 'dingtalk-archive-stale',
      message: expect.stringContaining('从头刷新'),
    })
    await expect(service.downloadChunk(HEX_SHA, 123)).rejects.toBeInstanceOf(ArkmePluginError)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('clamps importing percent to 99 until completed', () => {
    const almost: ArkmeDingTalkArchiveSummary = {
      state: 'importing',
      hasArchive: true,
      serverTime: 1000,
      activeBatches: [],
      completedBatches: 0,
      deletingBatches: 0,
      completedMessages: 0,
      completedMessagesExact: true,
      uploadingReceived: 1000,
      uploadingTotal: 1000,
      uploadingAdded: 1000,
      canReadProgressive: true,
    }
    expect(dingTalkImportingPercent(almost)).toBe(99)
  })

  it('classifies safe image preview candidates and rejects SVG/HEIC/oversized/non-image payloads', () => {
    const base = { sha256: HEX_SHA, size: 2048, gap: '', available: true, pending: false }
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'photo.jpg' }, 'image')).toBe(true)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'screenshot.PNG' }, 'reply')).toBe(true)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'inline.webp' }, 'richText')).toBe(true)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'no_extension_image' }, 'image')).toBe(true)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'no_extension_doc' }, 'file')).toBe(false)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'vector.svg' }, 'image')).toBe(false)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'iphone.heic' }, 'image')).toBe(false)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'huge.png', size: DINGTALK_IMAGE_PREVIEW_MAX_BYTES + 1 }, 'image')).toBe(false)
    expect(isDingTalkImageAttachmentCandidate({ ...base, name: 'pending.png', available: false, pending: true }, 'image')).toBe(false)

    expect(sniffDingTalkImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffDingTalkImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffDingTalkImageMimeType(new TextEncoder().encode('GIF89a......'))).toBe('image/gif')
    expect(sniffDingTalkImageMimeType(new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBP'))).toBe('image/webp')
    expect(sniffDingTalkImageMimeType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeUndefined()
    expect(sniffDingTalkImageMimeType(new TextEncoder().encode('<html><body>xss</body></html>'))).toBeUndefined()
  })

  it('mints previewMediaRef for eligible image attachments and serves verified image bytes via MediaService with caching, dedup, busy retry, and isolation', async () => {
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ])
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const svgBytes = new TextEncoder().encode('<svg onload=alert(1)></svg>')
    const svgSha = createHash('sha256').update(svgBytes).digest('hex')
    const badHashSha = 'e'.repeat(64)

    let activeUserId = 11
    let pngFetchCalls = 0
    const post = vi.fn().mockImplementation(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/import/dingtalk/messages') {
        return {
          items: [{
            scope: HEX_SCOPE,
            cid: HEX_CID,
            mid: HEX_MID,
            chat: '研发群',
            kind: 'group',
            sent_at: 1766300000000,
            typ: 'reply',
            sender: '张三',
            text: '看截图',
            display: 'media',
            files_available: true,
            files_pending: false,
            assets: [
              { sha256: pngSha, size: pngBytes.byteLength, name: 'screen.png', gap: '' },
              { sha256: svgSha, size: svgBytes.byteLength, name: 'disguised.png', gap: '' },
              { sha256: badHashSha, size: pngBytes.byteLength, name: 'corrupted.png', gap: '' },
              { sha256: HEX_SHA, size: 1024, name: 'spec.pdf', gap: '' },
            ],
          }],
          cursor: '',
        }
      }
      if (path === '/api/v1/import/dingtalk/download') {
        const sha = String(body.sha256 ?? '')
        if (sha === pngSha) {
          pngFetchCalls += 1
          if (pngFetchCalls === 1) {
            throw new ArkmeUpstreamResponseError('arkme-code-429', 'busy', true, 429, { error_code: 'archive_busy' })
          }
          return { offset: pngBytes.byteLength, data: Buffer.from(pngBytes).toString('base64') }
        }
        if (sha === svgSha) {
          return { offset: svgBytes.byteLength, data: Buffer.from(svgBytes).toString('base64') }
        }
        if (sha === badHashSha) {
          return { offset: pngBytes.byteLength, data: Buffer.from(pngBytes).toString('base64') }
        }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const runtime = {
      config: { environment: 'test' as const },
      requireSession: vi.fn(async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref' })),
      requestScope: vi.fn((uid: number) => `test:${String(uid)}`),
      authenticatedDataPost: post,
    } as unknown as ServiceRuntime

    let media!: MediaService
    const archiveService = new DingTalkArchiveService(runtime, () => media)
    media = new MediaService(runtime, {} as never, {} as never, {} as never, undefined, undefined, archiveService)

    const page = await archiveService.messages({ scope: HEX_SCOPE, cid: HEX_CID })
    const attachments = page.items[0]!.attachments
    expect(attachments[0]!.previewMediaRef).toMatch(/^arkme-media-v1\./)
    expect(attachments[1]!.previewMediaRef).toMatch(/^arkme-media-v1\./)
    expect(attachments[2]!.previewMediaRef).toMatch(/^arkme-media-v1\./)
    expect(attachments[3]!.previewMediaRef).toBeUndefined()

    // Concurrent single-flight fetch + archive_busy retry recovers cleanly and returns sniffed image/png
    const [resA, resB] = await Promise.all([
      media.fetchMedia(attachments[0]!.previewMediaRef!),
      media.fetchMedia(attachments[0]!.previewMediaRef!),
    ])
    expect(resA.response.status).toBe(200)
    expect(resA.response.headers.get('content-type')).toBe('image/png')
    expect(resA.response.headers.get('cache-control')).toBe('no-store')
    expect(resA.response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await resA.response.arrayBuffer())).toEqual(pngBytes)
    expect(new Uint8Array(await resB.response.arrayBuffer())).toEqual(pngBytes)
    // 1 busy error + 1 successful fetch (single-flight dedup shared by both callers)
    expect(pngFetchCalls).toBe(2)

    // Subsequent fetch hits in-memory LRU cache without another upstream chunk call
    const resCached = await media.fetchMedia(attachments[0]!.previewMediaRef!)
    expect(resCached.response.status).toBe(200)
    expect(pngFetchCalls).toBe(2)

    // Disguised SVG masquerading as .png is rejected with 415
    await expect(media.fetchMedia(attachments[1]!.previewMediaRef!)).rejects.toMatchObject({
      httpStatus: 415,
    })

    // Corrupted digest mismatch is rejected
    await expect(media.fetchMedia(attachments[2]!.previewMediaRef!)).rejects.toMatchObject({
      code: 'dingtalk-archive-checksum-failed',
    })

    // Cross-account replay must be rejected
    activeUserId = 22
    await expect(media.fetchMedia(attachments[0]!.previewMediaRef!)).rejects.toMatchObject({
      httpStatus: 404,
    })

    media.dispose()
  })

  it('streams multi-chunk 512 KiB aligned payloads, rejects unaligned mid-stream chunks, and forwards caller AbortSignal (R3 F2/F5)', async () => {
    const chunkSize = 512 * 1024
    const pngBytes = new Uint8Array(chunkSize + 16)
    pngBytes.set([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ], 0)
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const runtime = {
      config: { environment: 'test' as const },
      requireSession: vi.fn(async () => ({ userId: 11, accessToken: 'tok', refreshToken: 'ref' })),
      requestScope: vi.fn(() => 'test:11'),
    } as unknown as ServiceRuntime

    let receivedSignal: AbortSignal | undefined
    const alignedReader = {
      downloadChunk: vi.fn(async (_sha: string, offset: number, signal?: AbortSignal) => {
        receivedSignal = signal
        const nextOffset = Math.min(offset + chunkSize, pngBytes.byteLength)
        return {
          offset: nextOffset,
          data: Buffer.from(pngBytes.subarray(offset, nextOffset)).toString('base64'),
        }
      }),
    }

    const media = new MediaService(runtime, {} as never, {} as never, {} as never, undefined, undefined, alignedReader)
    const ref = media.issueDingTalkArchiveImageRef(11, {
      sha256: pngSha,
      size: pngBytes.byteLength,
      fileName: 'multi-chunk.png',
      mimeType: 'image/png',
    })!
    const res = await media.fetchMedia(ref)
    expect(res.response.status).toBe(200)
    expect(alignedReader.downloadChunk).toHaveBeenCalledTimes(2)
    expect(receivedSignal).toBeDefined()
    expect(new Uint8Array(await res.response.arrayBuffer())).toEqual(pngBytes)

    // Unaligned non-final chunk is rejected with clear chunk error before requesting invalid offset
    const badChunkReader = {
      downloadChunk: vi.fn(async () => ({
        offset: 6,
        data: Buffer.from(pngBytes.subarray(0, 6)).toString('base64'),
      })),
    }
    const badMedia = new MediaService(runtime, {} as never, {} as never, {} as never, undefined, undefined, badChunkReader)
    const badRef = badMedia.issueDingTalkArchiveImageRef(11, {
      sha256: pngSha,
      size: pngBytes.byteLength,
      fileName: 'bad-chunk.png',
      mimeType: 'image/png',
    })!
    await expect(badMedia.fetchMedia(badRef)).rejects.toMatchObject({
      code: 'dingtalk-archive-download-invalid',
    })
    expect(badChunkReader.downloadChunk).toHaveBeenCalledTimes(1)

    media.dispose()
    badMedia.dispose()
  })
})
