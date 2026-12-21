import { describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import {
  ChatService, arkmeReconcileCreationBackgroundPayload, arkmeRichContentPayload, arkmeSnapshotBackgroundSoundState,
} from '../../src/services/chat-service.js'
import { MediaService } from '../../src/services/media-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'

const testRuntimeConfig: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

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

  it('short-circuits media reads for uploading/failed snapshots, marks partial readiness unresolved, queries v1 directly via cursor_version=2, and merges ordered direct + creation-recovered slots', async () => {
    const authenticatedPost = vi.fn()
    const issueSnapshotBackgroundAudioMedia = vi.fn(async (_recordUid: string, assetUids: readonly string[]) => ({
      access: 'available' as const,
      mediaByAssetUid: new Map(
        assetUids.map(uid => [uid, { mediaRef: `media-ref-${uid}`, durationSeconds: 4.5 }]),
      ),
    }))
    const issueCreationBackgroundAudioMedia = vi.fn(async (_recordUid: string, slotUids: readonly string[]) => ({
      access: 'available' as const,
      recoveredBySlotUid: new Map(
        slotUids.map(uid => [uid, { fileAssetUid: `srv-recovered-${uid}`, media: { mediaRef: `media-ref-recovered-${uid}`, durationSeconds: 3.2 } }]),
      ),
    }))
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
      issueSnapshotBackgroundAudioMedia,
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

    // 1. Pending slot short-circuits media issuance and flags unresolved.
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
    expect(uploadingDetail.backgroundSoundUnresolved).toBe(true)
    expect(uploadingDetail.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(uploadingDetail.backgroundSoundPlayback).toBeUndefined()
    expect(issueSnapshotBackgroundAudioMedia).not.toHaveBeenCalled()
    expect(issueCreationBackgroundAudioMedia).not.toHaveBeenCalled()

    // 2. Partial multi-segment readiness issues only ready assets, omits failure code, and preserves backgroundSoundUnresolved=true.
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
    expect(partialDetail.backgroundSoundUnresolved).toBe(true)
    expect(partialDetail.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(partialDetail.backgroundSoundPlayback?.mediaRefs).toEqual(['media-ref-srv-ready-1'])
    expect(issueSnapshotBackgroundAudioMedia).toHaveBeenCalledWith(
      'rec-partial',
      ['srv-ready-1'],
      undefined,
      { recordVersion: 1, bypassCache: true },
    )

    // 3. Mixed edited creation record: B (sort_order=0) needs creation_attachment_uid recovery,
    //    A (sort_order=1) resolves directly via latest payload, C is later-added same-size audio (must be excluded),
    //    and revision lookup uses indexed cursor_version=2, limit=1 directly.
    issueSnapshotBackgroundAudioMedia.mockClear()
    issueCreationBackgroundAudioMedia.mockClear()
    const revisionBodies: Record<string, unknown>[] = []
    authenticatedPost.mockImplementation(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/records/detail') {
        return {
          record_core: {
            record_uid: 'rec-mixed-edit',
            owner_user_id: 42,
            status: 1,
            version: 60,
            has_manual_edit: true,
            text_content: '已编辑多次',
            content_payload: {
              media_refs: [
                {
                  file_asset_uid: 'srv-a',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 1,
                  upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 9_600 },
                },
                {
                  file_asset_uid: 'srv-c-later',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 2,
                  upload: { attachment_uid: 'pa-c-later', generation: 1, kind: 2, state: 'ready', size: 9_600 },
                },
              ],
            },
          },
        }
      }
      if (path === '/api/v1/records/revisions/query') {
        revisionBodies.push(body)
        return {
          record_uid: 'rec-mixed-edit',
          items: [{
            record_uid: 'rec-mixed-edit',
            revision_uid: 'rev-1',
            version: 1,
            content_payload: {
              media_refs: [
                {
                  file_asset_uid: '',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 0,
                  upload: { attachment_uid: 'pa-b-lost', generation: 1, kind: 2, state: 'pending', size: 9_600 },
                },
                {
                  file_asset_uid: '',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 1,
                  upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'pending', size: 9_600 },
                },
              ],
            },
          }],
        }
      }
      return {}
    })
    const mixedDetail = await chat.messageSnapshotDetail('self-ref', 'rec-mixed-edit')
    expect(revisionBodies).toEqual([{ record_uid: 'rec-mixed-edit', limit: 1, cursor_version: 2 }])
    expect(mixedDetail.backgroundSound).toBe('available')
    expect(mixedDetail.backgroundSoundUnresolved).toBeUndefined()
    expect(mixedDetail.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(mixedDetail.backgroundSoundPlayback?.mediaRefs).toEqual([
      'media-ref-recovered-pa-b-lost',
      'media-ref-srv-a',
    ])
    expect(issueSnapshotBackgroundAudioMedia).toHaveBeenCalledWith(
      'rec-mixed-edit',
      ['srv-a'],
      undefined,
      { recordVersion: 60, bypassCache: true },
    )
    expect(issueCreationBackgroundAudioMedia).toHaveBeenCalledWith('rec-mixed-edit', ['pa-b-lost'], undefined, { recordVersion: 60 })
  })

  it('routes /media/batch-list and /media/list separately through the real RequestCoordinator and bypasses stale 1s media cache when final segment settles', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calledPaths: string[] = []
    let stage: 'mixed-edit' | 'partial-v1' | 'settled-v2' | 'settled-v2-transient-media-fail' = 'mixed-edit'
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      calledPaths.push(url.pathname)
      if (url.pathname === '/api/v1/records/detail') {
        if (stage === 'mixed-edit') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: 'rec-real-1', owner_user_id: 42, status: 1, version: 5, has_manual_edit: true, text_content: '混合编辑',
                content_payload: {
                  media_refs: [
                    { file_asset_uid: 'srv-a', content_file_role: 4, binding_type: 4, sort_order: 1, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 1000 } },
                    { file_asset_uid: 'srv-b', content_file_role: 4, binding_type: 4, sort_order: 0 },
                  ],
                },
              },
            },
          }), { status: 200 })
        }
        if (stage === 'partial-v1') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: 'rec-real-2', owner_user_id: 42, status: 1, version: 1, text_content: '多段上传',
                content_payload: {
                  media_refs: [
                    { file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 1000 } },
                    { file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 1, upload: { attachment_uid: 'pa-b', generation: 1, kind: 2, state: 'pending', size: 1000 } },
                  ],
                },
              },
            },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_core: {
              record_uid: 'rec-real-2', owner_user_id: 42, status: 1, version: 2, has_manual_edit: false, text_content: '多段上传',
              content_payload: {
                media_refs: [
                  { file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 1000 } },
                  { file_asset_uid: 'srv-seg-b', content_file_role: 4, binding_type: 4, sort_order: 1, upload: { attachment_uid: 'pa-b', generation: 1, kind: 2, state: 'ready', size: 1000 } },
                ],
              },
            },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/revisions/query') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: 'rec-real-1',
            items: [{
              record_uid: 'rec-real-1', revision_uid: 'rev-1', version: 1,
              content_payload: {
                media_refs: [
                  { file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-b-lost', generation: 1, kind: 2, state: 'pending', size: 1000 } },
                  { file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 1, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'pending', size: 1000 } },
                ],
              },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/batch-list') {
        if (stage === 'mixed-edit') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              items: [{
                record_uid: 'rec-real-1',
                items: [{ file_asset_uid: 'srv-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/a.m4a' }],
              }],
            },
          }), { status: 200 })
        }
        if (stage === 'partial-v1') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              items: [{
                record_uid: 'rec-real-2',
                items: [{ file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-a.m4a' }],
              }],
            },
          }), { status: 200 })
        }
        if (stage === 'settled-v2-transient-media-fail') {
          return new Response('upstream error', { status: 502 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'rec-real-2',
              items: [
                { file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-a.m4a' },
                { file_asset_uid: 'srv-seg-b', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 5, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-b.m4a' },
              ],
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/list') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: 'rec-real-1',
            content_access_state: 1,
            items: [{
              file_asset_uid: 'srv-b', creation_attachment_uid: 'pa-b-lost', content_file_role: 4, binding_type: 4, delivery_state: 1,
              mime_type: 'audio/mp4', duration_sec: 3, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/b.m4a',
            }],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    }) as typeof fetch

    const runtime = new ServiceRuntime(testRuntimeConfig, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })) }
    const chat = new ChatService(
      runtime, source as never, {} as never, media, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async (actionRef: unknown) => ({
      recordUid: String(actionRef), senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'record',
      chatSessionUid: '', relationUid: '', sourceSequence: 0, sendAtMillis: 1_786_000_000_000, textContent: '测试', title: '',
    }))

    // R2-002: real RequestCoordinator executes BOTH `/media/batch-list` and `/media/list` without key collision -> [B, A].
    const mixed = await chat.messageSnapshotDetail('self-ref', 'rec-real-1')
    expect(calledPaths).toContain('/api/v1/records/media/batch-list')
    expect(calledPaths).toContain('/api/v1/records/media/list')
    expect(mixed.backgroundSound).toBe('available')
    expect(mixed.backgroundSoundUnresolved).toBeUndefined()
    expect(mixed.backgroundSoundPlayback?.mediaRefs).toHaveLength(2)
    expect(mixed.backgroundSoundPlayback?.durationSeconds).toBe(7)

    // R2-001 + R3-003: partial v1 sets backgroundSoundUnresolved=true (event-driven only, NOT mediaIncomplete).
    stage = 'partial-v1'
    const partial = await chat.messageSnapshotDetail('self-ref', 'rec-real-2')
    expect(partial.backgroundSound).toBe('available')
    expect(partial.backgroundSoundUnresolved).toBe(true)
    expect(partial.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(partial.backgroundSoundPlayback?.mediaRefs).toHaveLength(1)

    // Transient 502 on confirmed-available media read sets backgroundSoundMediaIncomplete=true (triggers bounded retry).
    stage = 'settled-v2-transient-media-fail'
    const transientFail = await chat.messageSnapshotDetail('self-ref', 'rec-real-2')
    expect(transientFail.backgroundSound).toBe('available')
    expect(transientFail.backgroundSoundUnresolved).toBeUndefined()
    expect(transientFail.backgroundSoundMediaIncomplete).toBe(true)

    // Next immediate read succeeds with both segments [A, B] and clears both flags.
    stage = 'settled-v2'
    const settled = await chat.messageSnapshotDetail('self-ref', 'rec-real-2')
    expect(settled.backgroundSound).toBe('available')
    expect(settled.backgroundSoundUnresolved).toBeUndefined()
    expect(settled.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(settled.backgroundSoundPlayback?.mediaRefs).toHaveLength(2)
    expect(settled.backgroundSoundPlayback?.durationSeconds).toBe(9)
  })

  it('clears playback, disables retry flags, and revokes cached mediaRefs immediately when privacy lock engages on /media/batch-list, /media/list, or /records/detail (R3-001/R3-002)', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let mode: 'unlocked' | 'locked-batch' | 'locked-list' | 'locked-detail' = 'unlocked'
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
      if (url.pathname === '/api/v1/records/detail') {
        const recordUid = String(body.record_uid)
        if (mode === 'locked-detail') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: recordUid, owner_user_id: 42, status: 1, version: 2, content_access_state: 2, text_content: '已上锁',
                content_payload: {
                  media_refs: [{ file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 1000 } }],
                },
              },
            },
          }), { status: 200 })
        }
        if (recordUid === 'rec-lock-edit') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: 'rec-lock-edit', owner_user_id: 42, status: 1, version: 4, has_manual_edit: true, content_access_state: 1, text_content: '编辑锁测试',
                content_payload: { media_refs: [{ file_asset_uid: 'srv-edit-bg', content_file_role: 4, binding_type: 4, sort_order: 0 }] },
              },
            },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_core: {
              record_uid: 'rec-lock-batch', owner_user_id: 42, status: 1, version: 1, content_access_state: 1, text_content: '批读锁测试',
              content_payload: {
                media_refs: [
                  { file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 1000 } },
                  { file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 1, upload: { attachment_uid: 'pa-b', generation: 1, kind: 2, state: 'pending', size: 1000 } },
                ],
              },
            },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/revisions/query') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: 'rec-lock-edit',
            items: [{
              record_uid: 'rec-lock-edit', revision_uid: 'rev-1', version: 1,
              content_payload: {
                media_refs: [{ file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-lost', generation: 1, kind: 2, state: 'pending', size: 1000 } }],
              },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/batch-list') {
        if (mode === 'locked-batch') {
          return new Response(JSON.stringify({
            code: 0,
            data: { items: [{ record_uid: 'rec-lock-batch', content_access_state: 2, items: [] }] },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'rec-lock-batch',
              content_access_state: 1,
              items: [{ file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-a.m4a' }],
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/list') {
        if (mode === 'locked-list') {
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: 'rec-lock-edit', content_access_state: 2, items: [] },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: 'rec-lock-edit',
            content_access_state: 1,
            items: [{ file_asset_uid: 'srv-edit-bg', creation_attachment_uid: 'pa-lost', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 3, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/edit-bg.m4a' }],
          },
        }), { status: 200 })
      }
      return new Response('audio-stream', { status: 200, headers: { 'content-type': 'audio/mp4' } })
    }) as typeof fetch

    const runtime = new ServiceRuntime(testRuntimeConfig, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })) }
    const chat = new ChatService(
      runtime, source as never, {} as never, media, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async (actionRef: unknown) => ({
      recordUid: String(actionRef), senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'record',
      chatSessionUid: '', relationUid: '', sourceSequence: 0, sendAtMillis: 1_786_000_000_000, textContent: '测试', title: '',
    }))

    // 1. Unlocked batch record issues playable refA; subsequent /media/batch-list content_access_state=2 clears playback and revokes refA.
    const unlockedBatch = await chat.messageSnapshotDetail('self-ref', 'rec-lock-batch')
    const refA = unlockedBatch.backgroundSoundPlayback!.mediaRefs[0]!
    await expect((await media.fetchMedia(refA)).response.text()).resolves.toBe('audio-stream')

    mode = 'locked-batch'
    const lockedBatch = await chat.messageSnapshotDetail('self-ref', 'rec-lock-batch')
    expect(lockedBatch.backgroundSoundPlayback).toBeUndefined()
    expect(lockedBatch.backgroundSoundUnresolved).toBeUndefined()
    expect(lockedBatch.backgroundSoundMediaIncomplete).toBeUndefined()
    await expect(media.fetchMedia(refA)).rejects.toMatchObject({ code: 'media-ref-invalid' })

    // 2. Unlocked edited creation record issues refB via /media/list; subsequent content_access_state=2 clears playback and revokes refB.
    mode = 'unlocked'
    const unlockedEdit = await chat.messageSnapshotDetail('self-ref', 'rec-lock-edit')
    const refB = unlockedEdit.backgroundSoundPlayback!.mediaRefs[0]!
    await expect((await media.fetchMedia(refB)).response.text()).resolves.toBe('audio-stream')

    mode = 'locked-list'
    const lockedEdit = await chat.messageSnapshotDetail('self-ref', 'rec-lock-edit')
    expect(lockedEdit.backgroundSoundPlayback).toBeUndefined()
    expect(lockedEdit.backgroundSoundUnresolved).toBeUndefined()
    expect(lockedEdit.backgroundSoundMediaIncomplete).toBeUndefined()
    await expect(media.fetchMedia(refB)).rejects.toMatchObject({ code: 'media-ref-invalid' })

    // 3. /records/detail itself returning content_access_state=2 also revokes previously issued refs and returns no playback or retry flags.
    mode = 'unlocked'
    const unlockedAgain = await chat.messageSnapshotDetail('self-ref', 'rec-lock-batch')
    const refA2 = unlockedAgain.backgroundSoundPlayback!.mediaRefs[0]!
    mode = 'locked-detail'
    const lockedDetail = await chat.messageSnapshotDetail('self-ref', 'rec-lock-batch')
    expect(lockedDetail.backgroundSoundPlayback).toBeUndefined()
    expect(lockedDetail.backgroundSoundUnresolved).toBeUndefined()
    expect(lockedDetail.backgroundSoundMediaIncomplete).toBeUndefined()
    await expect(media.fetchMedia(refA2)).rejects.toMatchObject({ code: 'media-ref-invalid' })
  })

  it('revokes cached refs and clears playback on HTTP-200 business denial responses from revisions/query, media/list, records/detail, and chats/records/detail (R4-002/R4-003)', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    type Scenario = 'unlocked' | 'revision-protected' | 'revision-generic-40001' | 'media-list-not-found' | 'detail-not-found' | 'chat-not-found'
    let scenario: Scenario = 'unlocked'
    const calledPaths: string[] = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
      const reqRecordUid = typeof body.record_uid === 'string' && body.record_uid !== '' ? body.record_uid : 'rec-biz-1'
      calledPaths.push(url.pathname)
      if (url.pathname === '/api/v1/chats/records/detail') {
        if (scenario === 'chat-not-found') {
          return new Response(JSON.stringify({ code: 2001, message: '资源不存在', data: null }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            item: {
              relation: { rel_uid: String(body.rel_uid ?? 'rel-biz-1'), record_uid: reqRecordUid, record_owner_user_id: 42, seq: 9 },
              record: { record_uid: reqRecordUid, payload: { text_content: '业务错误测试' } },
            },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/detail') {
        if (scenario === 'detail-not-found') {
          return new Response(JSON.stringify({ code: 40001, message: 'record is not found', data: null }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_core: {
              record_uid: reqRecordUid, owner_user_id: 42, status: 1, version: 4, has_manual_edit: true, content_access_state: 1, text_content: '业务错误测试',
              content_payload: { media_refs: [{ file_asset_uid: 'srv-biz-bg', content_file_role: 4, binding_type: 4, sort_order: 0 }] },
            },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/revisions/query') {
        if (scenario === 'revision-protected') {
          return new Response(JSON.stringify({ code: 40001, message: 'record revision query target is protected', data: null }), { status: 200 })
        }
        if (scenario === 'revision-generic-40001') {
          return new Response(JSON.stringify({ code: 40001, message: 'cursor_version must be positive', data: null }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: reqRecordUid,
            items: [{
              record_uid: reqRecordUid, revision_uid: 'rev-1', version: 1,
              content_payload: {
                media_refs: [{ file_asset_uid: '', content_file_role: 4, binding_type: 4, sort_order: 0, upload: { attachment_uid: 'pa-biz-lost', generation: 1, kind: 2, state: 'pending', size: 1000 } }],
              },
            }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/list') {
        if (scenario === 'media-list-not-found') {
          return new Response(JSON.stringify({ code: 40001, message: 'record is not found', data: null }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            record_uid: reqRecordUid,
            content_access_state: 1,
            items: [{ file_asset_uid: 'srv-biz-bg', creation_attachment_uid: 'pa-biz-lost', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/biz-bg.m4a' }],
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/location/context/get') {
        return new Response(JSON.stringify({ code: 0, data: { record_uid: reqRecordUid } }), { status: 200 })
      }
      return new Response('biz-audio', { status: 200, headers: { 'content-type': 'audio/mp4' } })
    }) as typeof fetch

    const runtime = new ServiceRuntime(testRuntimeConfig, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(
      runtime, source as never, {} as never, media, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async () => ({
      recordUid: 'rec-biz-1', senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'chat_relation',
      chatSessionUid: 'chat-1', relationUid: 'rel-biz-1', sourceSequence: 9, sendAtMillis: 1_786_000_000_000, textContent: '业务错误测试', title: '',
    }))

    // 1. Initial unlocked read issues playable ref.
    const initial = await chat.messageSnapshotDetail('chat-ref', 'act-biz')
    const ref1 = initial.backgroundSoundPlayback!.mediaRefs[0]!
    await expect((await media.fetchMedia(ref1)).response.text()).resolves.toBe('biz-audio')

    // 2. Generic 40001 on revisions/query does NOT falsely revoke ref1 and still throws upstream error.
    scenario = 'revision-generic-40001'
    await expect(chat.messageSnapshotDetail('chat-ref', 'act-biz')).rejects.toMatchObject({ code: 'arkme-code-40001' })
    await expect((await media.fetchMedia(ref1)).response.text()).resolves.toBe('biz-audio')

    // 3. Protected 40001 on revisions/query immediately clears playback, skips location context, and revokes ref1.
    calledPaths.length = 0
    scenario = 'revision-protected'
    const revProtected = await chat.messageSnapshotDetail('chat-ref', 'act-biz')
    expect(revProtected.backgroundSoundPlayback).toBeUndefined()
    expect(revProtected.backgroundSoundUnresolved).toBeUndefined()
    expect(revProtected.backgroundSoundMediaIncomplete).toBeUndefined()
    expect(calledPaths).not.toContain('/api/v1/records/location/context/get')
    await expect(media.fetchMedia(ref1)).rejects.toMatchObject({ code: 'media-ref-invalid' })

    // 4. Re-issue unlocked ref2, then /media/list returning HTTP 200 code 40001 "record is not found" clears playback & revokes ref2.
    scenario = 'unlocked'
    const ref2 = (await chat.messageSnapshotDetail('chat-ref', 'act-biz')).backgroundSoundPlayback!.mediaRefs[0]!
    scenario = 'media-list-not-found'
    const listNotFound = await chat.messageSnapshotDetail('chat-ref', 'act-biz')
    expect(listNotFound.backgroundSoundPlayback).toBeUndefined()
    expect(listNotFound.backgroundSoundUnresolved).toBeUndefined()
    expect(listNotFound.backgroundSoundMediaIncomplete).toBeUndefined()
    await expect(media.fetchMedia(ref2)).rejects.toMatchObject({ code: 'media-ref-invalid' })

    // 5. Re-issue unlocked ref3, then /records/detail returning HTTP 200 code 40001 "record is not found" revokes ref3 & throws message-snapshot-access-revoked.
    scenario = 'unlocked'
    const ref3 = (await chat.messageSnapshotDetail('chat-ref', 'act-biz')).backgroundSoundPlayback!.mediaRefs[0]!
    scenario = 'detail-not-found'
    await expect(chat.messageSnapshotDetail('chat-ref', 'act-biz')).rejects.toMatchObject({ code: 'message-snapshot-access-revoked', httpStatus: 403, retryable: false })
    await expect(media.fetchMedia(ref3)).rejects.toMatchObject({ code: 'media-ref-invalid' })

    // 6. Test /chats/records/detail returning HTTP 200 code 2001 on a fresh relation revokes its ref & throws message-snapshot-access-revoked.
    scenario = 'unlocked'
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async () => ({
      recordUid: 'rec-biz-2', senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'chat_relation',
      chatSessionUid: 'chat-2', relationUid: 'rel-biz-2', sourceSequence: 10, sendAtMillis: 1_786_000_000_000, textContent: '业务错误测试', title: '',
    }))
    const ref4 = (await chat.messageSnapshotDetail('chat-ref', 'act-biz-2')).backgroundSoundPlayback!.mediaRefs[0]!
    scenario = 'chat-not-found'
    await expect(chat.messageSnapshotDetail('chat-ref', 'act-biz-2')).rejects.toMatchObject({ code: 'message-snapshot-access-revoked', httpStatus: 403, retryable: false })
    await expect(media.fetchMedia(ref4)).rejects.toMatchObject({ code: 'media-ref-invalid' })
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
