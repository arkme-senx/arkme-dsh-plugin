import { describe, expect, it, vi } from 'vitest'
import {
  buildStickerMetaWire,
  buildStickerUpgradeStarterPrompt,
  compareStickerPackSemver,
  countUnicodeRunes,
  extractStickerPackLaunchRefs,
  extractStickerWorkshopJobRefs,
  getStickerAnimationTierCostHint,
  getStickerAnimationTierLabel,
  getStickerAnimationTierMeta,
  getStickerPackDraftReviewStatusLabel,
  isUpgradeableStickerAnimationTier,
  isValidStickerCaption,
  isValidStickerWorkshopJobId,
  normalizeStickerMeta,
  parseStickerPackLaunchUrl,
  parseStickerWorkshopJobUrl,
  pickNewerStickerPackVersion,
  sanitizeStickerPackDetailResponse,
  sanitizeStickerWorkshopJobQueryResponse,
  sanitizeWorkshopLaunchPayload,
  STICKER_ANIMATION_TIERS,
  stripStickerWorkshopJobMarkers,
  utf8ByteLength,
  type StickerPackDetailResponse,
} from '../src/sticker-pack-contract.js'
import { ChatService, favoriteStickerPersistenceItem } from '../src/services/chat-service.js'
import { MediaService } from '../src/services/media-service.js'
import { StickerPackService } from '../src/services/sticker-pack-service.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { addFavoriteStickerToolModule } from '../src/tools/business/conversation/favorite-stickers.js'

function createChatServiceHarness(storedFavorites: Record<string, unknown>[]) {
  let favorites = structuredClone(storedFavorites)
  const sentPayloads: Array<{ path: string; body: Record<string, unknown> }> = []
  const setPayloads: Array<Record<string, unknown>> = []

  const runtime = {
    config: { environment: 'test' },
    requireSession: vi.fn(async () => ({ userId: 10001, accessToken: 'tok', refreshToken: 'ref' })),
    authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/chats/favorite-stickers/get') {
        return { items: structuredClone(favorites), updated_at_millis: 1795675200000 }
      }
      if (path === '/api/v1/chats/favorite-stickers/set') {
        setPayloads.push(structuredClone(body))
        favorites = structuredClone(body.items as Record<string, unknown>[])
        return { ok: true }
      }
      if (path === '/api/v1/chats/records/send') {
        sentPayloads.push({ path, body: structuredClone(body) })
        return { record_uid: body.record_uid, audit_status: 1, seq: 42 }
      }
      throw new Error(`unexpected chat path: ${path}`)
    }),
  }

  const source = {
    openSourceRef: vi.fn(async () => ({
      kind: 'group_chat',
      ownerRef: 'chat-session-1',
      displayName: '测试群',
    })),
  }

  const media = {
    favoriteStickerMediaRef: vi.fn((raw: Record<string, unknown>) =>
      raw.is_available === false ? undefined : `media:${String(raw.file_asset_uid)}`,
    ),
  }

  const service = new ChatService(
    runtime as never,
    source as never,
    {} as never,
    media as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { emitChatClientEvent: vi.fn(), nextChatClientRevision: () => 1 } as never,
    {} as never,
    {} as never,
    {} as never,
  )

  return { service, sentPayloads, setPayloads, runtime }
}

describe('favoriteStickerPersistenceItem & sticker caption boundaries', () => {
  it('preserves optional sticker_pack_id, sticker_pack_version, sticker_id, and sticker_caption', () => {
    const persisted = favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_sticker_001',
      file_id: 'file_001',
      file_hash: 'abc123',
      file_name: 'item_03.webp',
      mime_type: 'image/webp',
      file_kind: 1,
      file_type: 1,
      is_animated: true,
      file_size: 42000,
      file_create_at: 1000,
      file_push_at: 2000,
      sticker_pack_id: 'stk-01j9abc',
      sticker_pack_version: '1.2.0',
      sticker_id: 'item_03',
      sticker_caption: '收到，马上处理！',
    })

    expect(persisted).toMatchObject({
      file_asset_uid: 'asset_sticker_001',
      is_animated: true,
      sticker_pack_id: 'stk-01j9abc',
      sticker_pack_version: '1.2.0',
      sticker_id: 'item_03',
      sticker_caption: '收到，马上处理！',
    })
  })

  it('omits provenance fields when absent for legacy uploaded stickers', () => {
    const persisted = favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_legacy_001',
      file_name: 'legacy.gif',
      mime_type: 'image/gif',
      file_kind: 1,
      file_type: 1,
      is_animated: true,
      file_size: 12000,
    })

    expect(persisted).not.toHaveProperty('sticker_pack_id')
    expect(persisted).not.toHaveProperty('sticker_pack_version')
    expect(persisted).not.toHaveProperty('sticker_id')
    expect(persisted).not.toHaveProperty('sticker_caption')
  })

  it('enforces the unified <=24 Unicode runes and <=96 UTF-8 bytes boundary', () => {
    const exact24Cjk = '中'.repeat(24) // 24 runes, 72 UTF-8 bytes
    expect(countUnicodeRunes(exact24Cjk)).toBe(24)
    expect(utf8ByteLength(exact24Cjk)).toBe(72)
    expect(isValidStickerCaption(exact24Cjk)).toBe(true)

    const exact24Emoji = '🐱'.repeat(24) // 24 runes, 96 UTF-8 bytes
    expect(countUnicodeRunes(exact24Emoji)).toBe(24)
    expect(utf8ByteLength(exact24Emoji)).toBe(96)
    expect(isValidStickerCaption(exact24Emoji)).toBe(true)
    expect(favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_emoji_24',
      sticker_caption: exact24Emoji,
    }).sticker_caption).toBe(exact24Emoji)

    const over24Ascii = 'a'.repeat(25) // 25 runes, 25 bytes
    expect(isValidStickerCaption(over24Ascii)).toBe(false)
    expect(() => favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_over_ascii',
      sticker_caption: over24Ascii,
    })).toThrow(/24/)

    const over24Cjk = '猫'.repeat(25) // 25 runes, 75 bytes
    expect(isValidStickerCaption(over24Cjk)).toBe(false)
    expect(() => favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_over_cjk',
      sticker_caption: over24Cjk,
    })).toThrow(/24/)

    const over96BytesEmoji = '🐱'.repeat(25) // 25 runes, 100 bytes
    expect(utf8ByteLength(over96BytesEmoji)).toBe(100)
    expect(() => favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_over_bytes',
      sticker_caption: over96BytesEmoji,
    })).toThrow(/96/)

    expect(() => favoriteStickerPersistenceItem({
      file_asset_uid: 'asset_over_pack',
      sticker_pack_id: 's'.repeat(65),
    })).toThrow(/64/)
  })
})

describe('sticker_meta chat send & favorite re-send continuity', () => {
  it('populates media_refs[0].sticker_meta when re-sending a favorited pack sticker and omits it for legacy favorites', async () => {
    const harness = createChatServiceHarness([
      {
        file_asset_uid: 'asset_pack_item_03',
        file_id: 'file_pack_03',
        file_name: 'item_03.webp',
        mime_type: 'image/webp',
        file_kind: 1,
        file_type: 1,
        is_animated: false,
        file_size: 36000,
        sticker_pack_id: 'stk-orange-cat',
        sticker_pack_version: '1.0.0',
        sticker_id: 'item_03',
        sticker_caption: '收到',
      },
      {
        file_asset_uid: 'asset_legacy_gif_01',
        file_id: 'file_legacy_01',
        file_name: 'wave.gif',
        mime_type: 'image/gif',
        file_kind: 1,
        file_type: 1,
        is_animated: true,
        file_size: 24000,
      },
    ])

    await harness.service.sendFavoriteSticker('source:group:1', 'asset_pack_item_03', {
      recordUid: 'rec-pack-1',
      relationUid: 'rel-pack-1',
    })
    await harness.service.sendFavoriteSticker('source:group:1', 'asset_legacy_gif_01', {
      recordUid: 'rec-legacy-1',
      relationUid: 'rel-legacy-1',
    })

    expect(harness.sentPayloads).toHaveLength(2)
    const packPayload = harness.sentPayloads[0]!.body.content_payload as { media_refs: Record<string, unknown>[] }
    expect(packPayload.media_refs[0]).toMatchObject({
      file_asset_uid: 'asset_pack_item_03',
      render_role: 3,
      sticker_meta: {
        pack_id: 'stk-orange-cat',
        pack_version: '1.0.0',
        sticker_id: 'item_03',
        caption: '收到',
        is_animated: false,
      },
    })

    const legacyPayload = harness.sentPayloads[1]!.body.content_payload as { media_refs: Record<string, unknown>[] }
    expect(legacyPayload.media_refs[0]).toMatchObject({
      file_asset_uid: 'asset_legacy_gif_01',
      render_role: 3,
    })
    expect(legacyPayload.media_refs[0]).not.toHaveProperty('sticker_meta')
  })

  it('persists provenance fields through addFavoriteSticker and preserves them across subsequent favorites', async () => {
    const harness = createChatServiceHarness([
      {
        file_asset_uid: 'asset_existing_pack_01',
        file_name: 'existing.webp',
        mime_type: 'image/webp',
        file_kind: 1,
        file_type: 1,
        is_animated: false,
        file_size: 31000,
        sticker_pack_id: 'stk-existing',
        sticker_pack_version: '1.0.0',
        sticker_id: 'item_01',
        sticker_caption: '摸鱼中',
      },
    ])

    const updated = await harness.service.addFavoriteSticker({
      fileAssetUid: 'asset_new_pack_02',
      fileName: 'item_02.webp',
      mimeType: 'image/webp',
      size: 45000,
      fileKind: 1,
      isAnimated: true,
      stickerPackId: 'stk-new-pack',
      stickerPackVersion: '2.0.0',
      stickerId: 'item_02',
      stickerCaption: '马上改',
    })

    expect(harness.setPayloads).toHaveLength(1)
    const savedItems = harness.setPayloads[0]!.items as Record<string, unknown>[]
    expect(savedItems[0]).toMatchObject({
      file_asset_uid: 'asset_new_pack_02',
      sticker_pack_id: 'stk-new-pack',
      sticker_pack_version: '2.0.0',
      sticker_id: 'item_02',
      sticker_caption: '马上改',
    })
    expect(savedItems[1]).toMatchObject({
      file_asset_uid: 'asset_existing_pack_01',
      sticker_pack_id: 'stk-existing',
      sticker_pack_version: '1.0.0',
      sticker_id: 'item_01',
      sticker_caption: '摸鱼中',
    })
    expect(updated.items[0]).toMatchObject({
      fileAssetUid: 'asset_new_pack_02',
      stickerPackId: 'stk-new-pack',
      stickerPackVersion: '2.0.0',
      stickerId: 'item_02',
      stickerCaption: '马上改',
    })
  })

  it('populates render_role=3 and sticker_meta when sending directly from a subscribed sticker pack', async () => {
    const harness = createChatServiceHarness([])
    await harness.service.sendPackSticker({
      sourceRef: 'source:group:1',
      fileAssetUid: 'asset_subscribed_08',
      fileName: 'item_08.webp',
      mimeType: 'image/webp',
      recordUid: 'rec-sub-1',
      relationUid: 'rel-sub-1',
      stickerMeta: {
        packId: 'stk-workcat',
        packVersion: '1.1.0',
        stickerId: 'item_08',
        caption: '下班啦',
        isAnimated: true,
      },
    })

    expect(harness.sentPayloads).toHaveLength(1)
    const contentPayload = harness.sentPayloads[0]!.body.content_payload as { media_refs: Record<string, unknown>[] }
    expect(contentPayload.media_refs[0]).toMatchObject({
      file_asset_uid: 'asset_subscribed_08',
      render_role: 3,
      mime_type: 'image/webp',
      sticker_meta: {
        pack_id: 'stk-workcat',
        pack_version: '1.1.0',
        sticker_id: 'item_08',
        caption: '下班啦',
        is_animated: true,
      },
    })
  })

  it('forwards optional sticker provenance parameters in arkme_favorite_sticker_add tool', async () => {
    const addFavoriteSticker = vi.fn(async () => ({ items: [], itemCount: 0, updatedAtMillis: 1 }))
    const tool = addFavoriteStickerToolModule.create({ addFavoriteSticker } as never)
    const signal = new AbortController().signal

    await tool.execute({
      file_asset_uid: 'asset-pack-8888',
      file_name: 'item_05.webp',
      mime_type: 'image/webp',
      size: 34000,
      is_animated: false,
      sticker_pack_id: 'stk-cat-01',
      sticker_pack_version: '1.0.0',
      sticker_id: 'item_05',
      sticker_caption: '棒棒哒',
    }, { signal } as never)

    expect(addFavoriteSticker).toHaveBeenCalledWith({
      fileAssetUid: 'asset-pack-8888',
      fileName: 'item_05.webp',
      mimeType: 'image/webp',
      size: 34000,
      fileKind: 1,
      stickerPackId: 'stk-cat-01',
      stickerPackVersion: '1.0.0',
      stickerId: 'item_05',
      stickerCaption: '棒棒哒',
    }, signal)
  })
})

describe('StickerPackService bridge & sanitization', () => {
  it('calls all 6 frozen api-v1.yaml endpoints and enforces validation rules', async () => {
    const stickerPackPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/sticker-packs/detail') {
        return {
          visibility_outcome: 'degraded_private',
          pack_id: body.pack_id,
          is_author: false,
          is_subscribed: false,
          // Even if an upstream mistakenly leaked extra fields, bridge strips them.
          author: { user_id: 99, nickname: 'LEAK' },
          creation_provenance: { schema_version: 1, artifact_kind: 'arkme-sticker-pack', creator_user_id: 99, created_at: 1, public_recipe: { visible: true, prompt: 'PRIVATE PROMPT' } },
        }
      }
      if (path === '/api/v1/sticker-packs/market/list') {
        return { items: [], has_more: false }
      }
      if (path === '/api/v1/sticker-packs/visibility/update') {
        return { pack_id: body.pack_id, visibility: 'public', review_status: 'pending_review' }
      }
      if (path === '/api/v1/sticker-packs/subscriptions/list') {
        return {
          revision: 7,
          items: [
            { pack_id: 'stk-ok', pack_version: '1.0.0', availability_status: 'available', stickers: [{ sticker_id: 'item_01' }] },
            { pack_id: 'stk-revoked', pack_version: '1.0.0', availability_status: 'revoked', stickers: [{ sticker_id: 'should_strip' }] },
          ],
        }
      }
      if (path === '/api/v1/sticker-packs/subscriptions/mutate') {
        return { revision: 8, is_subscribed: true, subscriber_count: 11 }
      }
      if (path === '/api/v1/sticker-packs/author/list') {
        return { items: [], has_more: false }
      }
      throw new Error(`unexpected path: ${path}`)
    })

    const svc = new StickerPackService({ stickerPackPost } as never)

    const degraded = await svc.detail({ pack_id: 'stk-private-1' })
    expect(degraded).toEqual({
      visibility_outcome: 'degraded_private',
      pack_id: 'stk-private-1',
      is_author: false,
      is_subscribed: false,
    })

    await svc.marketList({ sort: 'latest', pack_mode: 'animated', query: '橘猫', limit: 15 })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/market/list',
      { sort: 'latest', pack_mode: 'animated', query: '橘猫', limit: 15 },
      undefined,
      { lane: 'interactive-read' },
    )

    await expect(svc.visibilityUpdate({
      pack_id: 'stk-1',
      target_version: '1.0.0',
      target_visibility: 'public',
      portrait_rights_confirmed: false,
    })).rejects.toThrow(/肖像与版权/)

    await expect(svc.visibilityUpdate({
      pack_id: 'stk-1',
      target_version: '',
      target_visibility: 'private',
    })).rejects.toThrow(/版本号/)

    await svc.visibilityUpdate({
      pack_id: 'stk-1',
      target_version: '1.0.0',
      target_visibility: 'public',
      public_recipe_visible: true,
      public_recipe_prompt: '软萌橘猫',
      portrait_rights_confirmed: true,
    })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/visibility/update',
      expect.objectContaining({
        pack_id: 'stk-1',
        target_version: '1.0.0',
        target_visibility: 'public',
        portrait_rights_confirmed: true,
      }),
      undefined,
      { lane: 'write' },
    )

    const subs = await svc.subscriptionsList()
    expect(subs.revision).toBe(7)
    expect(subs.items[0]?.availability_status).toBe('available')
    expect(subs.items[1]?.availability_status).toBe('revoked')
    expect(subs.items[1]?.stickers).toBeUndefined()

    await svc.subscriptionsMutate({ action: 'add', pack_id: 'stk-ok' })
    await svc.authorList({ author_user_id: 10001 })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/author/list',
      { author_user_id: 10001, limit: 20 },
      undefined,
      { lane: 'interactive-read' },
    )
  })

  it('strips origin_context, ref_image_asset_uids, and hidden prompt in workshop payload sanitization', () => {
    const fullDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-public-cat',
      version: '1.0.0',
      visibility: 'public',
      status: 'active',
      is_author: false,
      is_subscribed: false,
      subscriber_count: 128,
      author: { user_id: 20002, nickname: '橘猫画师' },
      manifest: {
        format: 'arkme-sticker-pack',
        format_version: 1,
        name: '打工人橘猫',
        pack_mode: 'static',
        cover_sticker_id: 'item_01',
        cover_file_asset_uid: 'asset_cover_1',
        white_stroke_enabled: true,
        items: [{
          sticker_id: 'item_01',
          item_revision: 1,
          sort_order: 0,
          caption: '收到',
          is_animated: false,
          animation_tier: 'none',
          mime_type: 'image/webp',
          width: 512,
          height: 512,
          file_size: 32000,
          file_asset_uid: 'asset_cover_1',
          file_sha256: 'deadbeef',
          thumb_url: 'https://cdn.example.com/thumb.webp',
        }],
      },
      creation_provenance: {
        schema_version: 1,
        artifact_kind: 'arkme-sticker-pack',
        creator_user_id: 20002,
        created_at: 1795675200000,
        models_used: [{
          role: 'image_gen',
          canonical_id: 'doubao-seedream-5.5',
          display_name: '豆包 Seedream 5.5',
          platform: 'volcengine-ark',
          billing_source: 'official_points',
        }],
        public_recipe: {
          visible: false,
          prompt: 'SECRET AUTHOR PROMPT SHOULD NOT LEAK',
          style_tags: ['萌宠', '职场打工人'],
        },
        origin_context: {
          source_surface: 'mobile_arko',
          conversation_id: 'conv_secret_99',
          anchor_message_id: 'msg_secret_88',
          job_uid: 'job_secret_77',
          ref_image_asset_uids: ['asset_private_selfie_1'],
        },
      },
      workshop_launch_payload: {
        kind: 'sticker_pack',
        lane: 'thread',
        ref_pack_id: 'stk-public-cat',
        ref_pack_name: '打工人橘猫',
        style_tags: ['萌宠', '职场打工人'],
        public_prompt: 'SECRET AUTHOR PROMPT SHOULD NOT LEAK',
        suggested_models: ['豆包 Seedream 5.5'],
      },
    }

    const sanitizedDetail = sanitizeStickerPackDetailResponse(fullDetail)
    expect(sanitizedDetail.creation_provenance?.origin_context).toBeUndefined()
    expect(sanitizedDetail.creation_provenance?.public_recipe?.prompt).toBeUndefined()
    expect(sanitizedDetail.workshop_launch_payload?.public_prompt).toBeUndefined()

    const starter = sanitizeWorkshopLaunchPayload(fullDetail)
    expect(starter).toEqual({
      mode: 'reference',
      lane: 'thread',
      refPackId: 'stk-public-cat',
      refPackName: '打工人橘猫',
      coverUrl: 'https://cdn.example.com/thumb.webp',
      styleTags: ['萌宠', '职场打工人'],
      suggestedModels: ['豆包 Seedream 5.5'],
      promptHiddenByAuthor: true,
    })
    expect(JSON.stringify(starter)).not.toContain('SECRET AUTHOR PROMPT')
    expect(JSON.stringify(starter)).not.toContain('conv_secret_99')
    expect(JSON.stringify(starter)).not.toContain('asset_private_selfie_1')

    const scratch = sanitizeWorkshopLaunchPayload({
      visibility_outcome: 'degraded_private',
      pack_id: 'stk-private-9',
      is_author: false,
      is_subscribed: false,
    })
    expect(scratch).toEqual({
      mode: 'scratch',
      lane: 'thread',
      styleTags: [],
      suggestedModels: [],
    })
  })

  it('normalizes and builds sticker_meta wire objects safely', () => {
    const normalized = normalizeStickerMeta({
      pack_id: 'stk-123',
      pack_version: '1.0.0',
      sticker_id: 'item_04',
      caption: '摸鱼中',
      is_animated: true,
    })
    expect(normalized).toEqual({
      packId: 'stk-123',
      packVersion: '1.0.0',
      stickerId: 'item_04',
      caption: '摸鱼中',
      isAnimated: true,
    })
    expect(buildStickerMetaWire(normalized)).toEqual({
      pack_id: 'stk-123',
      pack_version: '1.0.0',
      sticker_id: 'item_04',
      caption: '摸鱼中',
      is_animated: true,
    })
  })

  it('parses sticker_meta onto ArkmeContentBlock in MediaService.richContentBlocks only for render_role=3', () => {
    const mediaService = new MediaService(
      { config: { richMediaRenderEnabled: true } } as never,
      {} as never,
      undefined,
    )
    const blocks = mediaService.richContentBlocks({
      record: {
        payload: {
          content_payload: {
            media_refs: [
              {
                file_asset_uid: 'asset_sticker_role3',
                file_name: 'item_03.webp',
                mime_type: 'image/webp',
                file_kind: 1,
                size: 32000,
                sort_order: 0,
                render_role: 3,
                preview_url: 'https://cdn.example.com/item_03.webp',
                sticker_meta: {
                  pack_id: 'stk-cat-ok',
                  pack_version: '1.0.0',
                  sticker_id: 'item_03',
                  caption: '收到',
                  is_animated: false,
                },
              },
              {
                file_asset_uid: 'asset_photo_role1',
                file_name: 'photo.jpg',
                mime_type: 'image/jpeg',
                file_kind: 1,
                size: 64000,
                sort_order: 1,
                render_role: 1,
                preview_url: 'https://cdn.example.com/photo.jpg',
                sticker_meta: {
                  pack_id: 'stk-should-ignore',
                  sticker_id: 'ignored',
                },
              },
            ],
          },
        },
      },
    }, 10001)

    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({
      fileAssetUid: 'asset_sticker_role3',
      renderRole: 3,
      stickerMeta: {
        packId: 'stk-cat-ok',
        packVersion: '1.0.0',
        stickerId: 'item_03',
        caption: '收到',
        isAnimated: false,
      },
    })
    expect(blocks[1]).toMatchObject({
      fileAssetUid: 'asset_photo_role1',
      renderRole: 1,
    })
    expect(blocks[1]).not.toHaveProperty('stickerMeta')
  })

  it('exposes animation tier labels, cost hints, and draft review status helpers', () => {
    expect(STICKER_ANIMATION_TIERS.map(item => item.tier)).toEqual([
      'light_motion',
      'sprite_4frame',
      'i2v_loop',
    ])
    expect(getStickerAnimationTierLabel('light_motion')).toBe('轻量动效')
    expect(getStickerAnimationTierCostHint('light_motion')).toBe('免点数 · 约2秒')
    expect(getStickerAnimationTierLabel('sprite_4frame')).toBe('4帧手绘')
    expect(getStickerAnimationTierCostHint('sprite_4frame')).toBe('1张生图点数')
    expect(getStickerAnimationTierLabel('i2v_loop')).toBe('AI动态')
    expect(getStickerAnimationTierCostHint('i2v_loop')).toBe('图生视频点数')
    expect(getStickerAnimationTierMeta('none')).toBeUndefined()
    expect(getStickerAnimationTierMeta('unknown')).toBeUndefined()
    expect(isUpgradeableStickerAnimationTier('light_motion')).toBe(true)
    expect(isUpgradeableStickerAnimationTier('none')).toBe(false)

    expect(getStickerPackDraftReviewStatusLabel('pending_review')).toBe('审核中')
    expect(getStickerPackDraftReviewStatusLabel('rejected')).toBe('审核未通过')
    expect(getStickerPackDraftReviewStatusLabel('approved')).toBe('已过审')
    expect(getStickerPackDraftReviewStatusLabel('none')).toBe('待提审')
    expect(getStickerPackDraftReviewStatusLabel(undefined)).toBe('待提审')
  })

  it('supports getStickerPackDetail with packVersion, parses author draft_version, strips non-author draft fields, and submits targetVersion', async () => {
    const stickerPackPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/sticker-packs/detail') {
        if (body.pack_id === 'stk-author-pub') {
          return {
            visibility_outcome: 'full',
            pack_id: 'stk-author-pub',
            version: body.pack_version === '1.1.0' ? '1.1.0' : '1.0.0',
            live_public_version: '1.0.0',
            draft_version: '1.1.0',
            draft_review_status: 'none',
            visibility: 'public',
            status: 'active',
            is_author: true,
            is_subscribed: true,
          }
        }
        return {
          visibility_outcome: 'full',
          pack_id: 'stk-other-pub',
          version: '1.0.0',
          draft_version: '1.2.0',
          draft_review_status: 'pending_review',
          visibility: 'public',
          status: 'active',
          is_author: false,
          is_subscribed: false,
        }
      }
      if (path === '/api/v1/sticker-packs/visibility/update') {
        return {
          pack_id: body.pack_id,
          live_public_version: '1.0.0',
          draft_version: body.target_version,
          visibility: 'public',
          review_status: 'pending_review',
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })

    const svc = new StickerPackService({ stickerPackPost } as never)

    const authorLive = await svc.getStickerPackDetail('stk-author-pub')
    expect(authorLive.version).toBe('1.0.0')
    expect(authorLive.live_public_version).toBe('1.0.0')
    expect(authorLive.draft_version).toBe('1.1.0')
    expect(authorLive.draft_review_status).toBe('none')

    const authorDraft = await svc.getStickerPackDetail('stk-author-pub', { packVersion: '1.1.0' })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/detail',
      { pack_id: 'stk-author-pub', pack_version: '1.1.0' },
      undefined,
      { lane: 'interactive-read' },
    )
    expect(authorDraft.version).toBe('1.1.0')

    // Non-author responses must strip draft_version & draft_review_status defensively
    const nonAuthor = await svc.getStickerPackDetail('stk-other-pub')
    expect(nonAuthor.draft_version).toBeUndefined()
    expect(nonAuthor.draft_review_status).toBeUndefined()

    // Submit draft version via updateStickerPackVisibility(..., { targetVersion })
    const updated = await svc.updateStickerPackVisibility('stk-author-pub', 'public', {
      targetVersion: '1.1.0',
      publicRecipeVisible: true,
      publicRecipePrompt: '橘猫打工人',
      portraitRightsConfirmed: true,
    })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/visibility/update',
      expect.objectContaining({
        pack_id: 'stk-author-pub',
        target_version: '1.1.0',
        target_visibility: 'public',
        portrait_rights_confirmed: true,
      }),
      undefined,
      { lane: 'write' },
    )
    expect(updated.review_status).toBe('pending_review')
  })

  it('builds structured single-item upgrade workshop payload only for authors', () => {
    const authorDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-author-pack',
      version: '1.0.0',
      visibility: 'public',
      status: 'active',
      is_author: true,
      is_subscribed: true,
      manifest: {
        format: 'arkme-sticker-pack',
        format_version: 1,
        name: '打工人橘猫',
        pack_mode: 'static',
        cover_sticker_id: 'item_01',
        cover_file_asset_uid: 'asset_1',
        white_stroke_enabled: true,
        items: [],
      },
    }

    const upgradeContext = sanitizeWorkshopLaunchPayload(authorDetail, {
      authorEdit: true,
      upgradeItem: {
        stickerId: 'item_01',
        caption: '收到',
        animationTier: 'light_motion',
      },
    })
    expect(upgradeContext).toMatchObject({
      mode: 'author_edit',
      lane: 'thread',
      refPackId: 'stk-author-pack',
      refPackName: '打工人橘猫',
      refPackVisibility: 'public',
      upgradeTarget: {
        packId: 'stk-author-pack',
        stickerId: 'item_01',
        caption: '收到',
        animationTier: 'light_motion',
      },
    })
    expect(upgradeContext.initialPrompt).toBe(
      buildStickerUpgradeStarterPrompt(upgradeContext.upgradeTarget!, '打工人橘猫'),
    )
    expect(upgradeContext.initialPrompt).toContain('item_01')
    expect(upgradeContext.initialPrompt).toContain('light_motion')

    // Non-author attempting authorEdit + upgradeItem is forced into reference mode without upgradeTarget
    const nonAuthorAttempt = sanitizeWorkshopLaunchPayload(
      { ...authorDetail, is_author: false },
      {
        authorEdit: true,
        upgradeItem: {
          stickerId: 'item_01',
          caption: '收到',
          animationTier: 'i2v_loop',
        },
      },
    )
    expect(nonAuthorAttempt.mode).toBe('reference')
    expect(nonAuthorAttempt.upgradeTarget).toBeUndefined()
    expect(nonAuthorAttempt.refPackVisibility).toBeUndefined()
    expect(nonAuthorAttempt.initialPrompt).toBeUndefined()
  })

  it('calls POST /api/v1/sticker-packs/derivatives/list and normalizes response, empty state, and validation errors', async () => {
    const stickerPackPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      expect(path).toBe('/api/v1/sticker-packs/derivatives/list')
      if (body.parent_pack_id === 'stk-parent-01') {
        return {
          parent_pack_id: 'stk-parent-01',
          items: [
            {
              pack_id: 'stk-deriv-01',
              version: '1.0.0',
              name: '二创橘猫',
              visibility: 'public',
              status: 'active',
              pack_mode: 'animated',
              sticker_count: 8,
              cover_thumb_url: 'https://cdn.example.com/deriv-1.webp',
              preview_thumbs: [],
              author: { user_id: 30003, nickname: '小橘' },
              subscriber_count: 25,
              is_subscribed: false,
            },
            // Invalid malformed item without pack_id is ignored
            { pack_id: '' },
          ],
          next_cursor: 'cur_next_1',
          has_more: true,
          total_count: 3,
        }
      }
      if (body.parent_pack_id === 'stk-empty') {
        return {
          parent_pack_id: 'stk-empty',
          items: [],
          has_more: false,
          total_count: 0,
        }
      }
      throw new Error('upstream unavailable')
    })

    const svc = new StickerPackService({ stickerPackPost } as never)

    await expect(svc.listDerivatives({ parentPackId: '   ' })).rejects.toThrow(/表情包 ID/)

    const page = await svc.listDerivatives({ parentPackId: 'stk-parent-01', cursor: 'cur_0', limit: 99 })
    expect(stickerPackPost).toHaveBeenCalledWith(
      '/api/v1/sticker-packs/derivatives/list',
      { parent_pack_id: 'stk-parent-01', cursor: 'cur_0', limit: 40 },
      undefined,
      { lane: 'interactive-read' },
    )
    expect(page).toEqual({
      parentPackId: 'stk-parent-01',
      items: [expect.objectContaining({ pack_id: 'stk-deriv-01', name: '二创橘猫', sticker_count: 8 })],
      nextCursor: 'cur_next_1',
      hasMore: true,
      totalCount: 3,
    })

    const empty = await svc.listDerivatives({ parentPackId: 'stk-empty' })
    expect(empty).toEqual({
      parentPackId: 'stk-empty',
      items: [],
      hasMore: false,
      totalCount: 0,
    })

    await expect(svc.listDerivatives({ parentPackId: 'stk-boom' })).rejects.toThrow('upstream unavailable')
  })

  it('dispatches sticker-packs.derivatives.list through host-api with camelCase or snake_case parent pack ID', async () => {
    const stickerPackDerivativesList = vi.fn(async () => ({
      parentPackId: 'stk-parent-02',
      items: [],
      hasMore: false,
      totalCount: 0,
    }))
    await dispatchArkmeHostOperation(
      { stickerPackDerivativesList } as never,
      'sticker-packs.derivatives.list',
      { parentPackId: 'stk-parent-02', cursor: 'c1', limit: 12 },
    )
    await dispatchArkmeHostOperation(
      { stickerPackDerivativesList } as never,
      'sticker-packs.derivatives.list',
      { parent_pack_id: 'stk-parent-03' },
    )
    expect(stickerPackDerivativesList).toHaveBeenNthCalledWith(
      1,
      { parentPackId: 'stk-parent-02', cursor: 'c1', limit: 12 },
      undefined,
    )
    expect(stickerPackDerivativesList).toHaveBeenNthCalledWith(
      2,
      { parentPackId: 'stk-parent-03' },
      undefined,
    )
  })
})

describe('parseStickerPackLaunchUrl & extractStickerPackLaunchRefs', () => {
  it('parses valid arkme-sticker-pack://open/<pack_id> links with optional SemVer query', () => {
    expect(parseStickerPackLaunchUrl('arkme-sticker-pack://open/stk-cat-01')).toEqual({
      packId: 'stk-cat-01',
      rawUrl: 'arkme-sticker-pack://open/stk-cat-01',
    })
    expect(parseStickerPackLaunchUrl('arkme-sticker-pack://open/stk_cat.02?v=1.2.3')).toEqual({
      packId: 'stk_cat.02',
      packVersion: '1.2.3',
      rawUrl: 'arkme-sticker-pack://open/stk_cat.02?v=1.2.3',
    })
    expect(parseStickerPackLaunchUrl('ARKME-STICKER-PACK://OPEN/Abc123?version=2.0.0-rc.1+b42&from=arko')).toEqual({
      packId: 'Abc123',
      packVersion: '2.0.0-rc.1+b42',
      rawUrl: 'arkme-sticker-pack://open/Abc123?v=2.0.0-rc.1%2Bb42',
    })
    expect(parseStickerPackLaunchUrl('  arkme-sticker-pack://open/stk-trailing/  ')).toEqual({
      packId: 'stk-trailing',
      rawUrl: 'arkme-sticker-pack://open/stk-trailing',
    })
  })

  it('rejects malformed, out-of-range, traversal, or invalid-SemVer launch URLs', () => {
    const invalidUrls = [
      '',
      'https://example.com/open/stk-cat-01',
      'javascript:alert(1)',
      'arkme-sticker-pack://close/stk-cat-01',
      'arkme-sticker-pack://open/',
      'arkme-sticker-pack://open///stk-cat-01',
      'arkme-sticker-pack://open/ab',
      `arkme-sticker-pack://open/${'a'.repeat(81)}`,
      'arkme-sticker-pack://open/-leading-dash',
      'arkme-sticker-pack://open/.leading-dot',
      'arkme-sticker-pack://open/stk-cat-01/extra',
      'arkme-sticker-pack://open/stk..cat',
      'arkme-sticker-pack://open/stk%2Fcat',
      'arkme-sticker-pack://user@open/stk-cat-01',
      'arkme-sticker-pack://open:8080/stk-cat-01',
      'arkme-sticker-pack://open/stk-cat-01?v=latest',
      'arkme-sticker-pack://open/stk-cat-01?v=1.2',
      'arkme-sticker-pack://open/stk-cat-01?v=01.2.3',
      'arkme-sticker-pack://open/stk-cat-01?version=',
      'arkme-sticker-pack://open/中文包',
    ]
    for (const candidate of invalidUrls) {
      expect(parseStickerPackLaunchUrl(candidate), candidate).toBeUndefined()
    }
  })

  it('extracts deduplicated launch refs from markdown links and bare text with punctuation and limit', () => {
    const text = [
      '你的表情包已经生成完成！',
      '点击查看：[打工人橘猫](arkme-sticker-pack://open/stk-cat-01)',
      '也可以直接打开 arkme-sticker-pack://open/stk-cat-01?v=1.1.0。',
      '第二套：arkme-sticker-pack://open/stk-dog-02?version=2.0.0,',
      '无效链接：arkme-sticker-pack://open/x?v=bad 和 arkme-sticker-pack://open/stk-cat-03?v=invalid。',
      '第三套：<arkme-sticker-pack://open/stk-bear-03>.',
    ].join('\n')

    expect(extractStickerPackLaunchRefs(text)).toEqual([
      {
        packId: 'stk-cat-01',
        packVersion: '1.1.0',
        rawUrl: 'arkme-sticker-pack://open/stk-cat-01?v=1.1.0',
      },
      {
        packId: 'stk-dog-02',
        packVersion: '2.0.0',
        rawUrl: 'arkme-sticker-pack://open/stk-dog-02?v=2.0.0',
      },
      {
        packId: 'stk-bear-03',
        rawUrl: 'arkme-sticker-pack://open/stk-bear-03',
      },
    ])

    expect(extractStickerPackLaunchRefs(text, 2)).toHaveLength(2)
    expect(extractStickerPackLaunchRefs(text, 0)).toEqual([])
  })
})

describe('parseStickerWorkshopJobUrl, extractStickerWorkshopJobRefs & stripStickerWorkshopJobMarkers', () => {
  it('parses valid arkme://sticker-workshop/job/<job_uid>[?count=N] links and rejects malformed ones', () => {
    expect(isValidStickerWorkshopJobId('swj_01j9abc-99')).toBe(true)
    expect(isValidStickerWorkshopJobId('x')).toBe(false)
    expect(isValidStickerWorkshopJobId('bad..id')).toBe(false)

    expect(parseStickerWorkshopJobUrl('arkme://sticker-workshop/job/swj_01j9abc')).toEqual({
      jobId: 'swj_01j9abc',
      rawUrl: 'arkme://sticker-workshop/job/swj_01j9abc',
    })
    expect(parseStickerWorkshopJobUrl('ARKME://STICKER-WORKSHOP/JOB/job-88.v1/?count=8&from=arko')).toEqual({
      jobId: 'job-88.v1',
      expectedCount: 8,
      rawUrl: 'arkme://sticker-workshop/job/job-88.v1?count=8',
    })
    // Invalid count is ignored without breaking valid job URL
    expect(parseStickerWorkshopJobUrl('arkme://sticker-workshop/job/job-99?count=abc')).toEqual({
      jobId: 'job-99',
      rawUrl: 'arkme://sticker-workshop/job/job-99',
    })

    const invalidUrls = [
      '',
      'https://example.com/sticker-workshop/job/swj_1',
      'arkme-sticker-pack://open/stk-cat-01',
      'arkme://sticker-workshop/job/',
      'arkme://sticker-workshop/jobs/swj_1',
      'arkme://sticker-workshop/job/x',
      'arkme://sticker-workshop/job/-bad',
      'arkme://sticker-workshop/job/swj..bad',
      'arkme://sticker-workshop/job/swj_1/extra',
      'arkme://sticker-workshop/job/swj%2F1',
      'arkme://user@sticker-workshop/job/swj_1',
      'arkme://sticker-workshop:8080/job/swj_1',
      'arkme://sticker-workshop/job/中文任务',
    ]
    for (const candidate of invalidUrls) {
      expect(parseStickerWorkshopJobUrl(candidate), candidate).toBeUndefined()
    }
  })

  it('extracts deduplicated workshop job refs from markdown links and bare URLs and merges richer metadata', () => {
    const text = [
      '已开始为你制作表情包：',
      '[打工人橘猫](arkme://sticker-workshop/job/swj_cat_01)',
      '进度链接：arkme://sticker-workshop/job/swj_cat_01?count=8。',
      '第二套：<arkme://sticker-workshop/job/swj_dog_02?count=4>,',
      '非法链接：arkme://sticker-workshop/job/bad..id',
    ].join('\n')

    expect(extractStickerWorkshopJobRefs(text)).toEqual([
      {
        jobId: 'swj_cat_01',
        label: '打工人橘猫',
        expectedCount: 8,
        rawUrl: 'arkme://sticker-workshop/job/swj_cat_01?count=8',
      },
      {
        jobId: 'swj_dog_02',
        expectedCount: 4,
        rawUrl: 'arkme://sticker-workshop/job/swj_dog_02?count=4',
      },
    ])
    expect(extractStickerWorkshopJobRefs(text, 1)).toHaveLength(1)
    expect(extractStickerWorkshopJobRefs(text, 0)).toEqual([])

    // Respects cap consistently between extraction and stripping (Codex R1-F3 regression)
    const fiveJobsText = [1, 2, 3, 4, 5].map(i => `[任务${i}](arkme://sticker-workshop/job/swj_cap_${i}?count=4)`).join('\n')
    expect(extractStickerWorkshopJobRefs(fiveJobsText)).toHaveLength(5)
    expect(stripStickerWorkshopJobMarkers(fiveJobsText)).toBe('')
    expect(stripStickerWorkshopJobMarkers(fiveJobsText, 2)).toBe(
      [3, 4, 5].map(i => `[任务${i}](arkme://sticker-workshop/job/swj_cap_${i}?count=4)`).join('\n'),
    )
  })

  it('strips valid workshop job markers cleanly while preserving prose, punctuation, indentation, and invalid URLs', () => {
    expect(stripStickerWorkshopJobMarkers('普通文本\n\n\n保持原样')).toBe('普通文本\n\n\n保持原样')
    expect(stripStickerWorkshopJobMarkers('[正在制作：橘猫](arkme://sticker-workshop/job/swj_only?count=8)')).toBe('')

    const mixed = [
      '已经开始为你绘制《打工人橘猫》，请稍等！',
      '  - 风格：软萌手绘',
      '',
      '- [正在制作：打工人橘猫](arkme://sticker-workshop/job/swj_cat_01?count=8)',
      '',
      '查看状态 arkme://sticker-workshop/job/swj_cat_02.',
      '保留非法链接 arkme://sticker-workshop/job/bad..id',
    ].join('\n')
    expect(stripStickerWorkshopJobMarkers(mixed)).toBe([
      '已经开始为你绘制《打工人橘猫》，请稍等！',
      '  - 风格：软萌手绘',
      '',
      '查看状态.',
      '保留非法链接 arkme://sticker-workshop/job/bad..id',
    ].join('\n'))
  })
})

describe('StickerPackService.workshopJobQuery & host-api proxy route', () => {
  it('queries POST /api/v1/sticker-workshop/jobs/query on intelligent upstream with auth, account guard, and no cache', async () => {
    let activeSession = { userId: 10001, accessToken: 'tok-1', refreshToken: 'ref-1' }
    const authenticatedIntelligentPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      expect(path).toBe('/api/v1/sticker-workshop/jobs/query')
      expect(body).toEqual({ job_uid: 'swj_01j9abc' })
      return {
        job_uid: 'swj_01j9abc',
        pack_name: '打工人橘猫',
        status: 'READY',
        pack_mode: 'static',
        pack_id: 'stk-cat-01',
        published_version: '1.0.0',
        publish_status: 'SUCCEEDED',
        has_pending_regenerations: false,
        is_preview_draft: false,
        items: [
          {
            sticker_id: 'item_01',
            sort_order: 0,
            caption: '收到',
            status: 'ready',
            is_animated: false,
            thumb_url: 'https://cdn.example.com/item_01_thumb.webp',
            preview_url: 'https://cdn.example.com/item_01.webp',
          },
        ],
      }
    })
    const runtime = {
      config: { environment: 'test' },
      requireSession: vi.fn(async () => activeSession),
      authenticatedIntelligentPost,
    }

    const svc = new StickerPackService(runtime as never)
    const signal = new AbortController().signal
    const res = await svc.workshopJobQuery({ job_uid: 'swj_01j9abc' }, signal)

    expect(authenticatedIntelligentPost).toHaveBeenCalledWith(
      '/api/v1/sticker-workshop/jobs/query',
      { job_uid: 'swj_01j9abc' },
      activeSession,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    expect(res).toMatchObject({
      job_uid: 'swj_01j9abc',
      pack_name: '打工人橘猫',
      status: 'ready',
      pack_mode: 'static',
      pack_id: 'stk-cat-01',
      published_version: '1.0.0',
      publish_status: 'succeeded',
      has_pending_regenerations: false,
      is_preview_draft: false,
      items: [expect.objectContaining({ sticker_id: 'item_01', caption: '收到' })],
    })

    // Validation errors
    await expect(svc.workshopJobQuery({ job_uid: '' })).rejects.toThrow(/工坊任务 ID/)
    await expect(svc.workshopJobQuery({ job_uid: 'bad..id' })).rejects.toThrow(/工坊任务 ID/)

    // Malformed upstream payload without status throws retryable 502 error
    authenticatedIntelligentPost.mockResolvedValueOnce({} as never)
    await expect(svc.workshopJobQuery({ job_uid: 'swj_01j9abc' })).rejects.toThrow(/工坊进度数据未完整返回/)

    // Account switch mid-flight must throw 409
    let switched = false
    runtime.requireSession.mockImplementation(async () => {
      if (!switched) {
        switched = true
        return { userId: 10001, accessToken: 'tok-1', refreshToken: 'ref-1' }
      }
      return { userId: 20002, accessToken: 'tok-2', refreshToken: 'ref-2' }
    })
    await expect(svc.workshopJobQuery({ job_uid: 'swj_01j9abc' })).rejects.toThrow(/账号已切换/)
  })

  it('dispatches sticker-workshop.jobs.query through host-api accepting job_uid, jobId, and input wrapper', async () => {
    const stickerWorkshopJobQuery = vi.fn(async (req: { job_uid: string }) =>
      sanitizeStickerWorkshopJobQueryResponse({ job_uid: req.job_uid, status: 'running', items: [] }),
    )
    await dispatchArkmeHostOperation(
      { stickerWorkshopJobQuery } as never,
      'sticker-workshop.jobs.query',
      { job_uid: 'swj_direct' },
    )
    await dispatchArkmeHostOperation(
      { stickerWorkshopJobQuery } as never,
      'sticker-workshop.jobs.query',
      { jobId: 'swj_camel' },
    )
    await dispatchArkmeHostOperation(
      { stickerWorkshopJobQuery } as never,
      'sticker-workshop.jobs.query',
      { input: { job_uid: 'swj_wrapped' } },
    )
    expect(stickerWorkshopJobQuery).toHaveBeenNthCalledWith(1, { job_uid: 'swj_direct' }, undefined)
    expect(stickerWorkshopJobQuery).toHaveBeenNthCalledWith(2, { job_uid: 'swj_camel' }, undefined)
    expect(stickerWorkshopJobQuery).toHaveBeenNthCalledWith(3, { job_uid: 'swj_wrapped' }, undefined)
  })

  it('preserves failed_count, ready_count, base_item_count, and base_items in workshop job normalization (Codex R1-F2)', () => {
    const normalized = sanitizeStickerWorkshopJobQueryResponse({
      job_uid: 'swj_partial_meta',
      pack_name: '部分成功测试',
      status: 'partial_ready',
      publish_status: '',
      ready_count: 2,
      failed_count: 6,
      base_item_count: 4,
      base_items: [{ sticker_id: 'b1', sort_order: 0, status: 'ready' }],
      items: [{ sticker_id: 'n1', sort_order: 0, status: 'ready' }],
    })
    expect(normalized).toMatchObject({
      job_uid: 'swj_partial_meta',
      status: 'partial_ready',
      ready_count: 2,
      failed_count: 6,
      base_item_count: 4,
      base_items: [expect.objectContaining({ sticker_id: 'b1' })],
      items: [expect.objectContaining({ sticker_id: 'n1' })],
    })
  })

  it('compares SemVer pack versions monotonically including prerelease drafts (Codex R3-F1)', () => {
    expect(compareStickerPackSemver('1.2.0', '1.1.0')).toBe(1)
    expect(compareStickerPackSemver('1.1.0', '1.2.0')).toBe(-1)
    expect(compareStickerPackSemver('1.1.0', '1.1.0-draft.1')).toBe(1)
    expect(compareStickerPackSemver('1.1.0-draft.10', '1.1.0-draft.2')).toBe(1)
    expect(compareStickerPackSemver('1.0.0+build1', '1.0.0+build2')).toBe(0)
    expect(compareStickerPackSemver('invalid', '1.0.0')).toBeUndefined()

    expect(pickNewerStickerPackVersion('1.2.0', '1.1.0')).toBe('1.2.0')
    expect(pickNewerStickerPackVersion('1.0.0', '1.1.0-draft.1')).toBe('1.1.0-draft.1')
    expect(pickNewerStickerPackVersion('1.1.0-draft.1', '1.1.0')).toBe('1.1.0')
    expect(pickNewerStickerPackVersion('1.2.0', 'not-semver')).toBe('1.2.0')
    expect(pickNewerStickerPackVersion(undefined, '1.0.0')).toBe('1.0.0')
  })
})
