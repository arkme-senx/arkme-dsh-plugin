import { describe, expect, it, vi } from 'vitest'
import {
  ChatService, arkmeReconcileCreationBackgroundPayload, arkmeRichContentPayload, arkmeSnapshotBackgroundSoundState,
} from '../../src/services/chat-service.js'

const normalAudio = {
  fileAssetUid: 'asset-normal-audio',
  fileName: 'voice.m4a',
  mimeType: 'audio/mp4',
  size: 128,
  fileKind: 2 as const,
}

const backgroundAudio = {
  fileAssetUid: 'asset-background-audio',
  fileName: 'background.m4a',
  mimeType: 'audio/mp4',
  size: 256,
  fileKind: 2 as const,
}

function fixture() {
  const authenticatedChatPost = vi.fn(async () => ({ record_uid: 'record-1', audit_status: 1, seq: 9 }))
  const runtime = {
    config: { richMediaSendEnabled: true, maxTextLength: 20_000 },
    requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
    authenticatedChatPost,
  }
  const source = {
    openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })),
  }
  const chat = new ChatService(
    runtime as never, source as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never,
    { scheduleChatSessionProjection() {} } as never,
  )
  return { chat, authenticatedChatPost }
}

describe('ChatService background-sound payload owner', () => {
  it('emits hash_tags even when a rich send has no media or mention metadata', () => {
    expect(arkmeRichContentPayload({ textContent: '#项目' }, '#项目')).toEqual({
      payload_kind: 1,
      schema_version: 1,
      text_state: 1,
      hash_tags: [{ tag: '项目', start_index: 0, length: 3 }],
    })
  })

  it('merges ordinary media, mention metadata, and explicit background media once', () => {
    const payload = arkmeRichContentPayload({
      textContent: '@小林 看附件',
      assets: [normalAudio],
      backgroundSound: { assets: [backgroundAudio], amplitudes: [0, 0.4, 1] },
    }, '@小林 看附件', {
      payload_kind: 1,
      schema_version: 1,
      text_state: 1,
      mention_metadata: { schema_version: 1, source_checksum: 'checksum' },
    })

    expect(payload).toEqual({
      payload_kind: 2,
      schema_version: 1,
      text_state: 1,
      media_refs: [
        {
          file_asset_uid: 'asset-normal-audio', content_file_role: 1, render_role: 1, sort_order: 0,
          file_name: 'voice.m4a',
        },
        {
          file_asset_uid: 'asset-background-audio', content_file_role: 4,
          binding_type: 4, render_role: 1, sort_order: 1,
          file_name: 'background.m4a',
        },
      ],
      background_sound_amplitudes: [0, 0.4, 1],
      mention_metadata: { schema_version: 1, source_checksum: 'checksum' },
    })
  })

  it('keeps a text record with only background media on the plain-text template', async () => {
    const { chat, authenticatedChatPost } = fixture()

    await chat.sendSourceRich('source-ref', {
      textContent: '带背景音的文字',
      backgroundSound: { assets: [backgroundAudio], amplitudes: [0.2, 0.8] },
    }, { recordUid: 'record-1', relationUid: 'relation-1' })

    expect(authenticatedChatPost).toHaveBeenCalledWith(
      '/api/v1/chats/records/send',
      expect.objectContaining({
        template_kind: 1,
        content_payload: expect.objectContaining({
          payload_kind: 1,
          media_refs: [{
            file_asset_uid: 'asset-background-audio', content_file_role: 4,
            binding_type: 4, render_role: 1, sort_order: 0, file_name: 'background.m4a',
          }],
          background_sound_amplitudes: [0.2, 0.8],
        }),
      }),
      expect.anything(),
      undefined,
      { trackWriteOutcome: true },
    )
    const body = authenticatedChatPost.mock.calls[0]![1] as Record<string, unknown>
    expect(JSON.stringify(body.content_payload)).not.toMatch(/file_type|file_kind|mime_type|"size"/u)
  })

  it('does not infer the background role from an ordinary audio MIME', async () => {
    const { chat, authenticatedChatPost } = fixture()

    await chat.sendSourceRich('source-ref', {
      textContent: '普通音频附件',
      assets: [normalAudio],
    }, { recordUid: 'record-1', relationUid: 'relation-1' })

    const body = authenticatedChatPost.mock.calls[0]![1] as Record<string, unknown>
    expect(body.template_kind).toBe(2)
    expect(body.content_payload).toMatchObject({
      media_refs: [expect.objectContaining({ content_file_role: 1, render_role: 1 })],
    })
    expect(JSON.stringify(body.content_payload)).not.toContain('background_sound_amplitudes')
    expect(JSON.stringify(body.content_payload)).not.toContain('"binding_type":4')
    expect(JSON.stringify(body.content_payload)).not.toContain('"file_type":5')
  })

  it('requires a real identified background-media row and never treats waveform samples as availability', () => {
    expect(arkmeSnapshotBackgroundSoundState({
      background_sound_amplitudes: [0.1, 0.9],
      media_refs: [{ content_file_role: 4 }],
    })).toBe('not-recorded')
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [{ file_asset_uid: 'asset-background', content_file_role: 4 }],
    })).toBe('available')
    expect(arkmeSnapshotBackgroundSoundState({
      media_display_items: [{ uid: 'legacy-background', type: 5 }],
    })).toBe('available')
    expect(arkmeSnapshotBackgroundSoundState({
      files: [{ file_id: 81, file_type: 5 }],
    })).toBe('available')
    expect(arkmeSnapshotBackgroundSoundState({
      background_sound: { media_id: 'legacy-media-id', type: 5, amplitudes: [0.3] },
    })).toBe('available')
    expect(arkmeSnapshotBackgroundSoundState({
      files: [{ file_asset_uid: 'ordinary-audio', file_kind: 2, mime_type: 'audio/mp4', content_file_role: 1 }],
    })).toBe('not-recorded')
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [{
        file_asset_uid: '',
        content_file_role: 4,
        binding_type: 4,
        upload: { attachment_uid: 'pa-bg-1', generation: 1, kind: 2, state: 'pending', size: 12_345 },
      }],
    })).toBe('uploading')
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [{
        file_asset_uid: '',
        content_file_role: 4,
        binding_type: 4,
        upload: { attachment_uid: 'pa-bg-1', generation: 1, kind: 2, state: 'failed', failure_code: 'upload_expired', size: 12_345 },
      }],
    })).toBe('failed')
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [{
        file_asset_uid: 'srv-bg-1',
        content_file_role: 4,
        binding_type: 4,
        upload: { attachment_uid: 'pa-bg-1', generation: 1, kind: 2, state: 'ready', size: 12_345 },
      }],
    })).toBe('available')
  })

  it('keeps partial multi-segment background audio playable when at least one segment is ready', () => {
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [
        {
          file_asset_uid: 'srv-bg-ready',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 0,
          upload: { attachment_uid: 'pa-bg-1', generation: 1, kind: 2, state: 'ready', size: 10_000 },
        },
        {
          file_asset_uid: '',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 1,
          upload: { attachment_uid: 'pa-bg-2', generation: 1, kind: 2, state: 'pending', size: 10_000 },
        },
      ],
    })).toBe('available')
    expect(arkmeSnapshotBackgroundSoundState({
      media_refs: [
        {
          file_asset_uid: 'srv-bg-ready',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 0,
          upload: { attachment_uid: 'pa-bg-1', generation: 1, kind: 2, state: 'ready', size: 10_000 },
        },
        {
          file_asset_uid: '',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 1,
          upload: { attachment_uid: 'pa-bg-2', generation: 1, kind: 2, state: 'failed', failure_code: 'upload_expired', size: 10_000 },
        },
      ],
    })).toBe('available')
  })

  it('reconciles creation v1 pending background slots against latest owner payload without mixing later audio', () => {
    const v1 = {
      media_refs: [{
        file_asset_uid: '',
        content_file_role: 4,
        binding_type: 4,
        sort_order: 0,
        upload: { attachment_uid: 'pa-bg-v1', generation: 1, kind: 2, state: 'pending', size: 40_960 },
      }],
    }
    const latest = {
      media_refs: [
        {
          file_asset_uid: 'srv-bg-v1',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 0,
          upload: { attachment_uid: 'pa-bg-v1', generation: 1, kind: 2, state: 'ready', size: 40_960 },
        },
        {
          file_asset_uid: 'srv-later-bg',
          content_file_role: 4,
          binding_type: 4,
          sort_order: 1,
          upload: { attachment_uid: 'pa-later', generation: 1, kind: 2, state: 'ready', size: 40_960 },
        },
      ],
    }
    const reconciled = arkmeReconcileCreationBackgroundPayload(v1, latest)
    expect(arkmeSnapshotBackgroundSoundState(reconciled)).toBe('available')
    expect((reconciled.media_refs as unknown[]).length).toBe(1)
    expect((reconciled.media_refs as Record<string, unknown>[])[0]!.file_asset_uid).toBe('srv-bg-v1')
  })

  it('clears camelCase mediaRefs and rejects invalid size/generation/empty-ready-asset during creation reconcile', () => {
    const camelV1 = {
      mediaRefs: [{
        fileAssetUid: '',
        contentFileRole: 4,
        bindingType: 4,
        upload: { attachmentUid: 'pa-camel-1', generation: 1, kind: 2, state: 'pending', size: 8_192 },
      }],
    }
    const latestReady = {
      media_refs: [{
        file_asset_uid: 'srv-camel-1',
        content_file_role: 4,
        binding_type: 4,
        upload: { attachment_uid: 'pa-camel-1', generation: 2, kind: 2, state: 'ready', size: 8_192 },
      }],
    }
    const reconciled = arkmeReconcileCreationBackgroundPayload(camelV1, latestReady)
    expect(reconciled.mediaRefs).toBeUndefined()
    expect(arkmeSnapshotBackgroundSoundState(reconciled)).toBe('available')

    // Missing/zero size, regressed generation, or ready with empty file_asset_uid must not promote v1.
    for (const badLatest of [
      { media_refs: [{ file_asset_uid: 'srv-x', content_file_role: 4, upload: { attachment_uid: 'pa-1', generation: 1, kind: 2, state: 'ready', size: 0 } }] },
      { media_refs: [{ file_asset_uid: 'srv-x', content_file_role: 4, upload: { attachment_uid: 'pa-1', generation: 1, kind: 2, state: 'ready', size: 2_048 } }] },
      { media_refs: [{ file_asset_uid: '', content_file_role: 4, upload: { attachment_uid: 'pa-1', generation: 2, kind: 2, state: 'ready', size: 1_024 } }] },
    ]) {
      const orig = {
        media_refs: [{
          file_asset_uid: '',
          content_file_role: 4,
          upload: { attachment_uid: 'pa-1', generation: 2, kind: 2, state: 'pending', size: 1_024 },
        }],
      }
      expect(arkmeSnapshotBackgroundSoundState(arkmeReconcileCreationBackgroundPayload(orig, badLatest))).toBe('uploading')
    }
  })

  it('short-circuits media reads for uploading/failed snapshots and recovers legacy edited creation slots via creation_attachment_uid', async () => {
    const authenticatedPost = vi.fn()
    const issueSearchAudioMedia = vi.fn(async () => new Map([
      ['rec-partial\0srv-ready-1', { mediaRef: 'media-ref-ready-1', durationSeconds: 4.5 }],
    ]))
    const issueCreationBackgroundAudioMedia = vi.fn(async () => [
      { mediaRef: 'media-ref-legacy-1', durationSeconds: 3.2 },
    ])
    const runtime = {
      config: { richMediaSendEnabled: true, maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost,
      authenticatedChatPost: vi.fn(),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })),
    }
    const media = {
      issueSearchAudioMedia,
      issueCreationBackgroundAudioMedia,
    }
    const chat = new ChatService(
      runtime as never, source as never, {} as never, media as never, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async (actionRef: unknown) => ({
      recordUid: String(actionRef),
      senderUserId: 42,
      recordOwnerUserId: 42,
      sourceKind: 'record',
      chatSessionUid: '',
      relationUid: '',
      sourceSequence: 0,
      sendAtMillis: 1_786_000_000_000,
      textContent: '测试',
      title: '',
    }))

    // 1. Pending slot short-circuits media issuance.
    authenticatedPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/records/detail') {
        return {
          record_core: {
            record_uid: 'rec-uploading',
            owner_user_id: 42,
            status: 1,
            version: 1,
            text_content: '测试',
            content_payload: {
              media_refs: [{
                file_asset_uid: '',
                content_file_role: 4,
                binding_type: 4,
                upload: { attachment_uid: 'pa-up-1', generation: 1, kind: 2, state: 'pending', size: 12_000 },
              }],
            },
          },
        }
      }
      return {}
    })
    const uploadingDetail = await chat.messageSnapshotDetail('self-ref', 'rec-uploading')
    expect(uploadingDetail.backgroundSound).toBe('uploading')
    expect(uploadingDetail.backgroundSoundPlayback).toBeUndefined()
    expect(issueSearchAudioMedia).not.toHaveBeenCalled()
    expect(issueCreationBackgroundAudioMedia).not.toHaveBeenCalled()

    // 2. Partial multi-segment readiness issues only ready assets and omits failure code.
    authenticatedPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/records/detail') {
        return {
          record_core: {
            record_uid: 'rec-partial',
            owner_user_id: 42,
            status: 1,
            version: 1,
            text_content: '测试',
            content_payload: {
              media_refs: [
                {
                  file_asset_uid: 'srv-ready-1',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 0,
                  upload: { attachment_uid: 'pa-p-1', generation: 1, kind: 2, state: 'ready', size: 12_000 },
                },
                {
                  file_asset_uid: '',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 1,
                  upload: { attachment_uid: 'pa-p-2', generation: 1, kind: 2, state: 'failed', failure_code: 'upload_expired', size: 12_000 },
                },
              ],
            },
          },
        }
      }
      return {}
    })
    const partialDetail = await chat.messageSnapshotDetail('self-ref', 'rec-partial')
    expect(partialDetail.backgroundSound).toBe('available')
    expect(partialDetail.backgroundSoundFailureCode).toBeUndefined()
    expect(partialDetail.backgroundSoundPlayback?.mediaRefs).toEqual(['media-ref-ready-1'])
    expect(issueSearchAudioMedia).toHaveBeenCalledWith([{ recordUid: 'rec-partial', fileAssetUid: 'srv-ready-1' }], undefined)

    // 3. Legacy edit dropped latest upload descriptor: recover via creation_attachment_uid.
    authenticatedPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/records/detail') {
        return {
          record_core: {
            record_uid: 'rec-legacy-edit',
            owner_user_id: 42,
            status: 1,
            version: 3,
            has_manual_edit: true,
            text_content: '已编辑',
            content_payload: { media_refs: [] },
          },
        }
      }
      if (path === '/api/v1/records/revisions/query') {
        return {
          record_uid: 'rec-legacy-edit',
          items: [{
            record_uid: 'rec-legacy-edit',
            revision_uid: 'rev-1',
            version: 1,
            content_payload: {
              media_refs: [{
                file_asset_uid: '',
                content_file_role: 4,
                binding_type: 4,
                upload: { attachment_uid: 'pa-legacy-1', generation: 1, kind: 2, state: 'pending', size: 9_600 },
              }],
            },
          }],
        }
      }
      return {}
    })
    const recoveredDetail = await chat.messageSnapshotDetail('self-ref', 'rec-legacy-edit')
    expect(recoveredDetail.backgroundSound).toBe('available')
    expect(recoveredDetail.backgroundSoundPlayback?.mediaRefs).toEqual(['media-ref-legacy-1'])
    expect(issueCreationBackgroundAudioMedia).toHaveBeenCalledWith('rec-legacy-edit', ['pa-legacy-1'], undefined)
  })
})

it('sends metadata-first image/video/file slots in the same content payload without fake asset IDs', async () => {
  const { chat, authenticatedChatPost } = fixture()
  await chat.sendSourceRich('source-ref', { textContent: '#项目' }, { recordUid: 'record-1', relationUid: 'relation-1', pendingAttachments: [1, 3, 4].map((fileKind, i) => ({
    fileRef: `local-${i}`, fileName: `file-${i}`, mimeType: 'application/octet-stream', size: 10,
    fileKind: fileKind as 1 | 3 | 4, attachmentUid: `slot-${i}`, generation: 1, sortOrder: i,
  })) })
  const body = authenticatedChatPost.mock.calls[0]![1] as Record<string, any>
  expect(body.template_kind).toBe(2)
  expect(body.content_payload).toMatchObject({ payload_kind: 2, hash_tags: [{ tag: '项目' }], media_refs: [1, 3, 4].map((kind, i) => ({
    file_asset_uid: '', file_name: `file-${i}`, upload: { attachment_uid: `slot-${i}`, generation: 1, state: 'pending', kind, size: 10 },
  })) })
})
