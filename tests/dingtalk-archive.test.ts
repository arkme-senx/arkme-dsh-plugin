import { describe, expect, it, vi } from 'vitest'
import { DingTalkArchiveService } from '../src/services/dingtalk-archive-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../src/services/service.js'
import { dingTalkImportingPercent, isDingTalkImportStalled } from '../src/client/dingtalk-archive-store.js'
import type { ArkmeDingTalkArchiveSummary } from '../src/dingtalk-archive-contract.js'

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
})
