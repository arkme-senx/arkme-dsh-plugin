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

  it('short-circuits media reads for uploading/failed snapshots, marks partial readiness unresolved, and queries v1 directly via cursor_version=2', async () => {
    const authenticatedPost = vi.fn()
    const issueSnapshotAudioMedia = vi.fn(async (requests: Array<{ recordUid: string; fileAssetUid: string }>) => new Map(
      requests.map(req => [`${req.recordUid}\0${req.fileAssetUid}`, { mediaRef: `media-ref-${req.fileAssetUid}`, durationSeconds: 4.5 }]),
    ))
    const runtime = {
      config: { richMediaSendEnabled: true, maxTextLength: 20_000 },
      requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })),
      authenticatedPost,
      authenticatedChatPost: vi.fn(),
    }
    const source = {
      openSourceRef: vi.fn(async () => ({ kind: 'send_to_self', ownerRef: 'self' })),
    }
    const media = { issueSnapshotAudioMedia }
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
    expect(uploadingDetail.backgroundSoundPlayback).toBeUndefined()
    expect(issueSnapshotAudioMedia).not.toHaveBeenCalled()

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
    expect(partialDetail.backgroundSoundPlayback?.mediaRefs).toEqual(['media-ref-srv-ready-1'])
    expect(issueSnapshotAudioMedia).toHaveBeenCalledWith(
      [{ recordUid: 'rec-partial', fileAssetUid: 'srv-ready-1' }],
      undefined,
      { cacheKeySuffix: 'v1' },
    )

    // 3. Edited creation record uses indexed cursor_version=2, limit=1 directly and reconciles creation slot without mixing later audio.
    issueSnapshotAudioMedia.mockClear()
    const revisionBodies: Record<string, unknown>[] = []
    authenticatedPost.mockImplementation(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/records/detail') {
        return {
          record_core: {
            record_uid: 'rec-edited',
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
                  sort_order: 0,
                  upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'ready', size: 9_600 },
                },
                {
                  file_asset_uid: 'srv-c-later',
                  content_file_role: 4,
                  binding_type: 4,
                  sort_order: 1,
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
          record_uid: 'rec-edited',
          items: [{
            record_uid: 'rec-edited',
            revision_uid: 'rev-1',
            version: 1,
            content_payload: {
              media_refs: [{
                file_asset_uid: '',
                content_file_role: 4,
                binding_type: 4,
                sort_order: 0,
                upload: { attachment_uid: 'pa-a', generation: 1, kind: 2, state: 'pending', size: 9_600 },
              }],
            },
          }],
        }
      }
      return {}
    })
    const editedDetail = await chat.messageSnapshotDetail('self-ref', 'rec-edited')
    expect(revisionBodies).toEqual([{ record_uid: 'rec-edited', limit: 1, cursor_version: 2 }])
    expect(editedDetail.backgroundSound).toBe('available')
    expect(editedDetail.backgroundSoundUnresolved).toBeUndefined()
    expect(editedDetail.backgroundSoundPlayback?.mediaRefs).toEqual(['media-ref-srv-a'])
    expect(issueSnapshotAudioMedia).toHaveBeenCalledWith(
      [{ recordUid: 'rec-edited', fileAssetUid: 'srv-a' }],
      undefined,
      { cacheKeySuffix: 'v60' },
    )
  })

  it('bypasses stale 1s media cache, preserves progressive playback across transient media lag/502, and rejects privacy-locked/inactive/omitted snapshots deterministically', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    type Stage =
      | 'partial-v1'
      | 'settled-v2-lag-only-a'
      | 'settled-v2-empty'
      | 'settled-v2-502'
      | 'settled-v2'
      | 'batch-locked'
      | 'batch-omitted'
      | 'detail-locked'
      | 'detail-inactive'
      | 'revision-protected'
      | 'chat-not-found'
    let stage: Stage = 'partial-v1'
    const calledPaths: string[] = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
      const batchUid = Array.isArray(body.record_uids) && typeof body.record_uids[0] === 'string' ? body.record_uids[0] : ''
      const reqRecordUid = typeof body.record_uid === 'string' && body.record_uid !== '' ? body.record_uid : batchUid || 'rec-prog'
      calledPaths.push(url.pathname)
      if (url.pathname === '/api/v1/chats/records/detail') {
        if (stage === 'chat-not-found') {
          return new Response(JSON.stringify({ code: 2001, message: '资源不存在', data: null }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            item: {
              relation: { rel_uid: String(body.rel_uid ?? 'rel-1'), record_uid: reqRecordUid, record_owner_user_id: 42, seq: 9 },
              record: { record_uid: reqRecordUid, payload: { text_content: '私密正文' } },
            },
          },
        }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/detail') {
        if (stage === 'detail-locked') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: reqRecordUid, owner_user_id: 42, status: 1, version: 3, has_manual_edit: true, content_access_state: 2, text_content: '',
              },
            },
          }), { status: 200 })
        }
        if (stage === 'detail-inactive') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: reqRecordUid, owner_user_id: 42, status: 2, version: 3, has_manual_edit: true, content_access_state: 1, text_content: '',
              },
            },
          }), { status: 200 })
        }
        if (stage === 'revision-protected') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: reqRecordUid, owner_user_id: 42, status: 1, version: 4, has_manual_edit: true, content_access_state: 1, text_content: '撤权前正文',
                location: { lat: 30.1, lon: 120.2 },
              },
            },
          }), { status: 200 })
        }
        if (stage === 'partial-v1') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_core: {
                record_uid: reqRecordUid, owner_user_id: 42, status: 1, version: 1, text_content: '多段上传',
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
              record_uid: reqRecordUid, owner_user_id: 42, status: 1, version: 2, has_manual_edit: false, text_content: '多段上传',
              location: { lat: 30.1, lon: 120.2 },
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
        return new Response(JSON.stringify({ code: 40001, message: 'record revision query target is protected', data: null }), { status: 200 })
      }
      if (url.pathname === '/api/v1/records/media/batch-list') {
        if (stage === 'batch-locked') {
          return new Response(JSON.stringify({
            code: 0,
            data: { items: [{ record_uid: reqRecordUid, content_access_state: 2, items: [] }] },
          }), { status: 200 })
        }
        if (stage === 'batch-omitted') {
          return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
        }
        if (stage === 'settled-v2-502') {
          return new Response('upstream unavailable', { status: 502 })
        }
        if (stage === 'settled-v2-empty') {
          return new Response(JSON.stringify({
            code: 0,
            data: { items: [{ record_uid: reqRecordUid, content_access_state: 1, items: [] }] },
          }), { status: 200 })
        }
        if (stage === 'partial-v1' || stage === 'settled-v2-lag-only-a') {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              items: [{
                record_uid: reqRecordUid,
                content_access_state: 1,
                items: [{ file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-a.m4a' }],
              }],
            },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: reqRecordUid,
              content_access_state: 1,
              items: [
                { file_asset_uid: 'srv-seg-a', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 4, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-a.m4a' },
                { file_asset_uid: 'srv-seg-b', content_file_role: 4, binding_type: 4, delivery_state: 1, mime_type: 'audio/mp4', duration_sec: 5, download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/seg-b.m4a' },
              ],
            }],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    }) as typeof fetch

    const runtime = new ServiceRuntime(testRuntimeConfig, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const source = { openSourceRef: vi.fn(async () => ({ kind: 'private_chat', ownerRef: 'chat-1' })) }
    const chat = new ChatService(
      runtime, source as never, {} as never, media, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(chat as never, 'openMessageActionRef' as never).mockImplementation(async (actionRef: unknown) => ({
      recordUid: String(actionRef), senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'chat_relation',
      chatSessionUid: 'chat-1', relationUid: `rel-${String(actionRef)}`, sourceSequence: 9, sendAtMillis: 1_786_000_000_000, textContent: '测试', title: '',
    }))

    // 1. Partial v1 issues playable A with backgroundSoundUnresolved=true.
    const partial = await chat.messageSnapshotDetail('chat-ref', 'rec-prog')
    expect(partial.backgroundSound).toBe('available')
    expect(partial.backgroundSoundUnresolved).toBe(true)
    expect(partial.backgroundSoundPlayback?.mediaRefs).toHaveLength(1)

    // 2. Final segment ready in detail, but batch-list only delivers A so far -> preserves A's playback AND stays unresolved for future push.
    stage = 'settled-v2-lag-only-a'
    const lagOnlyA = await chat.messageSnapshotDetail('chat-ref', 'rec-prog')
    expect(lagOnlyA.backgroundSound).toBe('available')
    expect(lagOnlyA.backgroundSoundUnresolved).toBe(true)
    expect(lagOnlyA.backgroundSoundPlayback?.mediaRefs).toEqual(partial.backgroundSoundPlayback?.mediaRefs)

    // 3. Final segment ready in detail, but batch-list returns 502 or empty items -> keeps authorized detail visible with backgroundSoundUnresolved=true (no full-dialog error).
    stage = 'settled-v2-502'
    const degraded502 = await chat.messageSnapshotDetail('chat-ref', 'rec-prog')
    expect(degraded502.textContent).toBe('多段上传')
    expect(degraded502.backgroundSound).toBe('available')
    expect(degraded502.backgroundSoundUnresolved).toBe(true)
    expect(degraded502.backgroundSoundPlayback).toBeUndefined()
    stage = 'settled-v2-empty'
    const degradedEmpty = await chat.messageSnapshotDetail('chat-ref', 'rec-prog')
    expect(degradedEmpty.textContent).toBe('多段上传')
    expect(degradedEmpty.backgroundSound).toBe('available')
    expect(degradedEmpty.backgroundSoundUnresolved).toBe(true)
    expect(degradedEmpty.backgroundSoundPlayback).toBeUndefined()

    // 4. Next immediate read succeeds with both segments [A, B] (bypassing 1s cache) and clears backgroundSoundUnresolved.
    stage = 'settled-v2'
    const settled = await chat.messageSnapshotDetail('chat-ref', 'rec-prog')
    expect(settled.backgroundSound).toBe('available')
    expect(settled.backgroundSoundUnresolved).toBeUndefined()
    expect(settled.backgroundSoundPlayback?.mediaRefs).toHaveLength(2)
    expect(settled.backgroundSoundPlayback?.durationSeconds).toBe(9)

    // 5. /media/batch-list returning content_access_state=2 or omitting record rejects non-retryable instead of returning pre-lock text/location.
    stage = 'batch-locked'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-prog')).rejects.toMatchObject({
      code: 'record-privacy-locked',
      httpStatus: 403,
      retryable: false,
    })
    stage = 'batch-omitted'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-prog')).rejects.toMatchObject({
      code: 'record-unavailable',
      httpStatus: 404,
      retryable: false,
    })

    // 6. /records/detail returning content_access_state=2 throws non-retryable record-privacy-locked without calling revisions/location/media.
    calledPaths.length = 0
    stage = 'detail-locked'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-locked')).rejects.toMatchObject({
      code: 'record-privacy-locked',
      httpStatus: 403,
      retryable: false,
    })
    expect(calledPaths).not.toContain('/api/v1/records/revisions/query')
    expect(calledPaths).not.toContain('/api/v1/records/location/context/get')
    expect(calledPaths).not.toContain('/api/v1/records/media/batch-list')

    // 7. Inactive status !== 1 throws non-retryable record-unavailable without calling revisions/location/media or projecting stale text.
    calledPaths.length = 0
    stage = 'detail-inactive'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-inactive')).rejects.toMatchObject({
      code: 'record-unavailable',
      httpStatus: 404,
      retryable: false,
    })
    expect(calledPaths).not.toContain('/api/v1/records/revisions/query')
    expect(calledPaths).not.toContain('/api/v1/records/location/context/get')
    expect(calledPaths).not.toContain('/api/v1/records/media/batch-list')

    // 8. /revisions/query 40001 protected error propagates directly (never leaks pre-revocation text/location).
    stage = 'revision-protected'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-rev-denied')).rejects.toMatchObject({
      code: 'arkme-code-40001',
    })

    // 9. /chats/records/detail 2001 error propagates directly as non-retryable.
    stage = 'chat-not-found'
    await expect(chat.messageSnapshotDetail('chat-ref', 'rec-chat-denied')).rejects.toMatchObject({
      code: 'arkme-code-2001',
      retryable: false,
    })

    // 10. When richMediaRenderEnabled is explicitly false, progressive snapshots still resolve text/metadata cleanly without throwing.
    stage = 'settled-v2'
    const disabledMediaRuntime = new ServiceRuntime({ ...testRuntimeConfig, richMediaRenderEnabled: false }, sessions, {} as StateStore, fetchImpl)
    const disabledMedia = new MediaService(disabledMediaRuntime, new ProfileService(disabledMediaRuntime), {} as never, {} as never)
    const disabledMediaChat = new ChatService(
      disabledMediaRuntime, source as never, {} as never, disabledMedia, {} as never,
      {} as never, {} as never, {} as never,
      { scheduleChatSessionProjection() {} } as never,
    )
    vi.spyOn(disabledMediaChat as never, 'openMessageActionRef' as never).mockImplementation(async (actionRef: unknown) => ({
      recordUid: String(actionRef), senderUserId: 42, recordOwnerUserId: 42, sourceKind: 'chat_relation',
      chatSessionUid: 'chat-1', relationUid: `rel-${String(actionRef)}`, sourceSequence: 9, sendAtMillis: 1_786_000_000_000, textContent: '测试', title: '',
    }))
    const noRichDetail = await disabledMediaChat.messageSnapshotDetail('chat-ref', 'rec-no-rich')
    expect(noRichDetail.textContent).toBe('多段上传')
    expect(noRichDetail.backgroundSound).toBe('available')
    expect(noRichDetail.backgroundSoundPlayback).toBeUndefined()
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
