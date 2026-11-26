import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  StickerPackDetailResponse,
  StickerPackMarketListResponse,
  StickerPackSubscriptionsListResponse,
} from '../src/sticker-pack-contract.js'
import { ArkmeEmojiPicker } from '../src/client/ArkmeEmojiPicker.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { ArkmeStickerDetailModal } from '../src/client/ArkmeStickerDetailModal.js'
import { ArkmeStickerMarketModal } from '../src/client/ArkmeStickerMarketModal.js'
import { ArkmeStickerWorkshopSheet } from '../src/client/ArkmeStickerWorkshopSheet.js'
import { arkmeStickerPackStore } from '../src/client/sticker-pack-store.js'

const { callArkme } = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme }))

let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  if (renderer !== undefined) {
    await act(async () => { renderer!.unmount() })
    renderer = undefined
  }
  arkmeStickerPackStore.reset()
  callArkme.mockReset()
  vi.restoreAllMocks()
})

const sampleSubscriptions: StickerPackSubscriptionsListResponse = {
  revision: 3,
  items: [
    {
      pack_id: 'stk-cat-ok',
      pack_version: '1.0.0',
      availability_status: 'available',
      summary: {
        pack_id: 'stk-cat-ok',
        version: '1.0.0',
        name: '打工人橘猫',
        visibility: 'public',
        status: 'active',
        pack_mode: 'static',
        sticker_count: 2,
        cover_thumb_url: 'https://cdn.example.com/cat-cover.webp',
        preview_thumbs: [],
        subscriber_count: 88,
        is_subscribed: true,
      },
      stickers: [
        {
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
          file_asset_uid: 'asset_cat_01',
          file_sha256: 'sha1',
          thumb_url: 'https://cdn.example.com/cat-01-thumb.webp',
          preview_url: 'https://cdn.example.com/cat-01.webp',
        },
        {
          sticker_id: 'item_02',
          item_revision: 1,
          sort_order: 1,
          caption: '摸鱼中',
          is_animated: true,
          animation_tier: 'light_motion',
          mime_type: 'image/webp',
          width: 320,
          height: 320,
          file_size: 210000,
          file_asset_uid: 'asset_cat_02',
          file_sha256: 'sha2',
          thumb_url: 'https://cdn.example.com/cat-02-thumb.webp',
          preview_url: 'https://cdn.example.com/cat-02.webp',
        },
      ],
    },
    {
      pack_id: 'stk-unpublished',
      pack_version: '1.0.0',
      availability_status: 'author_unpublished',
      summary: {
        pack_id: 'stk-unpublished',
        name: '已下架小狗',
        visibility: 'private',
        status: 'active',
        sticker_count: 1,
        preview_thumbs: [],
        subscriber_count: 12,
        is_subscribed: true,
      },
      stickers: [
        {
          sticker_id: 'dog_01',
          item_revision: 1,
          sort_order: 0,
          caption: '汪汪',
          is_animated: false,
          animation_tier: 'none',
          mime_type: 'image/webp',
          width: 512,
          height: 512,
          file_size: 30000,
          file_asset_uid: 'asset_dog_01',
          file_sha256: 'sha3',
          thumb_url: 'https://cdn.example.com/dog-01.webp',
        },
      ],
    },
    {
      pack_id: 'stk-revoked',
      pack_version: '1.0.0',
      availability_status: 'revoked',
      summary: {
        pack_id: 'stk-revoked',
        name: '违规套包',
        visibility: 'private',
        status: 'revoked',
        sticker_count: 1,
        preview_thumbs: [],
        subscriber_count: 0,
        is_subscribed: true,
      },
    },
  ],
}

const fullPackDetail: StickerPackDetailResponse = {
  visibility_outcome: 'full',
  pack_id: 'stk-cat-ok',
  version: '1.0.0',
  visibility: 'public',
  status: 'active',
  is_author: false,
  is_subscribed: false,
  subscriber_count: 128,
  author: {
    user_id: 20002,
    nickname: '橘猫画师',
    avatar_url: 'https://cdn.example.com/author-avatar.png',
  },
  manifest: {
    format: 'arkme-sticker-pack',
    format_version: 1,
    name: '打工人橘猫',
    description: '职场打工人必备橘猫表情',
    pack_mode: 'static',
    cover_sticker_id: 'item_01',
    cover_file_asset_uid: 'asset_cat_01',
    white_stroke_enabled: true,
    items: [
      {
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
        file_asset_uid: 'asset_cat_01',
        file_sha256: 'sha1',
        thumb_url: 'https://cdn.example.com/cat-01-thumb.webp',
        preview_url: 'https://cdn.example.com/cat-01.webp',
      },
      {
        sticker_id: 'item_02',
        item_revision: 1,
        sort_order: 1,
        caption: '摸鱼中',
        is_animated: false,
        animation_tier: 'none',
        mime_type: 'image/webp',
        width: 512,
        height: 512,
        file_size: 34000,
        file_asset_uid: 'asset_cat_02',
        file_sha256: 'sha2',
        thumb_url: 'https://cdn.example.com/cat-02-thumb.webp',
        preview_url: 'https://cdn.example.com/cat-02.webp',
      },
    ],
  },
  creation_provenance: {
    schema_version: 1,
    artifact_kind: 'arkme-sticker-pack',
    creator_user_id: 20002,
    created_at: 1795675200000,
    models_used: [
      {
        role: 'image_gen',
        canonical_id: 'doubao-seedream-5.5',
        display_name: '豆包 Seedream 5.5',
        platform: 'volcengine-ark',
        billing_source: 'official_points',
      },
    ],
    public_recipe: {
      visible: true,
      prompt: '软萌手绘橘猫戴小圆眼镜与工牌，粗线条扁平赛璐璐风格',
      style_tags: ['萌宠', '职场打工人'],
      pack_mode: 'static',
    },
    derived_from: {
      parent_id: 'stk-root-01',
      parent_version: '1.0.0',
      parent_author_id: 10099,
      parent_name_snapshot: '初代打工猫',
      root_id: 'stk-root-01',
    },
  },
  workshop_launch_payload: {
    kind: 'sticker_pack',
    lane: 'thread',
    ref_pack_id: 'stk-cat-ok',
    ref_pack_name: '打工人橘猫',
    style_tags: ['萌宠', '职场打工人'],
    public_prompt: '软萌手绘橘猫戴小圆眼镜与工牌，粗线条扁平赛璐璐风格',
    suggested_models: ['豆包 Seedream 5.5'],
  },
}

describe('ArkmeEmojiPicker multi-tab & availability_status behavior', () => {
  it('renders [+ 表情包市场], default, favorites, and subscribed pack tabs with availability_status handling', async () => {
    const onStickerSent = vi.fn()
    const onOpenStickerMarket = vi.fn()
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      if (operation === 'sticker-packs.send') return { sourceRef: 'source:group:1', itemUid: 'rec-1', status: 1, sequence: 10 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeEmojiPicker
        disabled={false}
        scopeKey="group:1"
        sourceRef="source:group:1"
        stickerPacksEnabled
        onSelect={() => undefined}
        onOpenStickerMarket={onOpenStickerMarket}
        onStickerSent={onStickerSent}
      />)
    })

    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })

    // Verify bottom tab bar order: [+ 表情包市场] [小黄脸] [红心收藏] [subscribed packs...]
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'aria-label': '默认表情' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'aria-label': '收藏表情' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' }).props['data-availability-status']).toBe('available')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-unpublished' }).props['data-availability-status']).toBe('author_unpublished')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-revoked' }).props['data-availability-status']).toBe('revoked')

    // 1. available pack -> interactive grid sending with stickerMeta
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-pack-sticker-id': 'item_02' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.send', expect.objectContaining({
      sourceRef: 'source:group:1',
      fileAssetUid: 'asset_cat_02',
      stickerMeta: {
        packId: 'stk-cat-ok',
        packVersion: '1.0.0',
        stickerId: 'item_02',
        caption: '摸鱼中',
        isAnimated: true,
      },
    }))
    expect(onStickerSent).toHaveBeenCalledTimes(1)

    // Reopen and verify author_unpublished -> muted notice & sending disabled
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-unpublished' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-unpublished': 'true' })).toBeDefined()
    const unpublishedTile = renderer!.root.findByProps({ 'data-arkme-pack-sticker-id': 'dog_01' })
    expect(unpublishedTile.props.disabled).toBe(true)
    const sendCallsBefore = callArkme.mock.calls.filter(call => call[0] === 'sticker-packs.send').length
    await act(async () => { unpublishedTile.props.onClick() })
    expect(callArkme.mock.calls.filter(call => call[0] === 'sticker-packs.send')).toHaveLength(sendCallsBefore)

    // Verify revoked -> blocked ("资源已违规下线") and zero sendable sticker tiles
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-revoked' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-revoked': 'true' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-pack-sticker-id': 'dog_01' })).toHaveLength(0)

    // Verify [+ 表情包市场] button triggers market callback
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' }).props.onClick() })
    expect(onOpenStickerMarket).toHaveBeenCalledTimes(1)
  })

  it('aborts and ignores stale subscription responses after accountKey switches (F1 regression)', async () => {
    let resolveAccountA!: (value: StickerPackSubscriptionsListResponse) => void
    let accountASignal: AbortSignal | undefined
    let callCount = 0
    callArkme.mockImplementation(async (operation: string, _params?: unknown, signal?: AbortSignal) => {
      if (operation === 'emoji.recent.list') return []
      if (operation === 'sticker-packs.subscriptions.list') {
        callCount += 1
        if (callCount === 1) {
          accountASignal = signal
          return await new Promise<StickerPackSubscriptionsListResponse>(resolve => { resolveAccountA = resolve })
        }
        return {
          revision: 9,
          items: [{
            pack_id: 'stk-account-b',
            pack_version: '1.0.0',
            availability_status: 'available',
            summary: {
              pack_id: 'stk-account-b',
              name: '账号B专属包',
              visibility: 'public',
              status: 'active',
              sticker_count: 1,
              preview_thumbs: [],
              subscriber_count: 3,
              is_subscribed: true,
            },
            stickers: [],
          }],
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeEmojiPicker
        disabled={false}
        accountKey="prod:1001"
        scopeKey="group:1"
        sourceRef="source:group:1"
        stickerPacksEnabled
        onSelect={() => undefined}
      />)
    })

    // Account A opens picker -> subscription load is in flight
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    expect(callCount).toBe(1)

    // Switch to Account B while Account A's request is still pending
    await act(async () => {
      renderer!.update(<ArkmeEmojiPicker
        disabled={false}
        accountKey="prod:2002"
        scopeKey="group:2"
        sourceRef="source:group:2"
        stickerPacksEnabled
        onSelect={() => undefined}
      />)
    })
    expect(accountASignal?.aborted).toBe(true)

    // Delayed Account A response resolves late
    await act(async () => { resolveAccountA(sampleSubscriptions) })

    // Opening picker on Account B must fetch B's packs and never display A's packs
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    expect(callCount).toBe(2)
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-account-b' })).toBeDefined()
  })
})

describe('ArkmeStickerDetailModal full vs degraded & provenance & workshop launch', () => {
  it('renders full mode with provenance card, 4-column grid switching preview, subscribe, and workshop launch', async () => {
    const onLaunchWorkshop = vi.fn()
    const onOpenAuthorProfile = vi.fn()
    const onForward = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })

    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') return fullPackDetail
      if (operation === 'sticker-packs.subscriptions.mutate') return { revision: 4, is_subscribed: true, subscriber_count: 129 }
      if (operation === 'favorite-stickers.add') return { items: [], itemCount: 1, updatedAtMillis: 2 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        packId="stk-cat-ok"
        initialStickerId="item_01"
        onClose={() => undefined}
        onForward={onForward}
        onOpenAuthorProfile={onOpenAuthorProfile}
        onLaunchWorkshop={onLaunchWorkshop}
      />)
    })

    const modal = renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' })
    expect(modal.props['data-arkme-sticker-detail-mode']).toBe('full')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-preview-caption': 'true' }).props.children).toBe('收到')
    expect(renderer!.root.findByProps({ 'data-arkme-provenance-model-badge': 'doubao-seedream-5.5' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-provenance-derived-from': 'stk-root-01' })).toBeDefined()

    // Click copy prompt button
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-provenance-copy-prompt': 'true' }).props.onClick() })
    expect(writeText).toHaveBeenCalledWith('软萌手绘橘猫戴小圆眼镜与工牌，粗线条扁平赛璐璐风格')

    // Click author opens author profile
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-provenance-author': 'true' }).props.onClick() })
    expect(onOpenAuthorProfile).toHaveBeenCalledWith(fullPackDetail.author)

    // Click second grid cell switches top HD preview
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-grid-item': 'item_02' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-preview-caption': 'true' }).props.children).toBe('摸鱼中')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-preview-image': 'true' }).props.src).toBe('https://cdn.example.com/cat-02.webp')

    // Favorite sticker preserves sticker_pack_id / sticker_id / sticker_caption
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-favorite-btn': 'true' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('favorite-stickers.add', {
      item: expect.objectContaining({
        fileAssetUid: 'asset_cat_02',
        stickerPackId: 'stk-cat-ok',
        stickerPackVersion: '1.0.0',
        stickerId: 'item_02',
        stickerCaption: '摸鱼中',
      }),
    })

    // Subscribe to full pack
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-subscribe-btn': 'true' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'add',
      pack_id: 'stk-cat-ok',
    })

    // Launch workshop with sanitized context
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-make-mine': 'true' }).props.onClick() })
    expect(onLaunchWorkshop).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'reference',
      lane: 'thread',
      refPackId: 'stk-cat-ok',
      refPackName: '打工人橘猫',
      styleTags: ['萌宠', '职场打工人'],
      suggestedModels: ['豆包 Seedream 5.5'],
    }))
  })

  it('hides prompt and renders soft notice when public_recipe.visible is false', async () => {
    const onLaunchWorkshop = vi.fn()
    callArkme.mockResolvedValue({
      ...fullPackDetail,
      creation_provenance: {
        ...fullPackDetail.creation_provenance!,
        public_recipe: {
          visible: false,
          prompt: 'MUST_NOT_APPEAR',
          style_tags: ['萌宠'],
        },
      },
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        packId="stk-cat-ok"
        onClose={() => undefined}
        onLaunchWorkshop={onLaunchWorkshop}
      />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-provenance-prompt-hidden': 'true' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-provenance-copy-prompt': 'true' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('MUST_NOT_APPEAR')

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-make-mine': 'true' }).props.onClick() })
    expect(onLaunchWorkshop).toHaveBeenCalledWith(expect.objectContaining({
      promptHiddenByAuthor: true,
    }))
    expect(onLaunchWorkshop.mock.calls[0]?.[0]).not.toHaveProperty('publicPrompt')
  })

  it('renders strict minimal-whitelist degraded mode for degraded_private with zero metadata leakage', async () => {
    const onLaunchWorkshop = vi.fn()
    callArkme.mockResolvedValue({
      visibility_outcome: 'degraded_private',
      pack_id: 'stk-secret-private',
      is_author: false,
      is_subscribed: false,
      // Simulate defensive strip even if unexpected properties were present
      author: { user_id: 99, nickname: 'SECRET_AUTHOR' },
      manifest: { name: 'SECRET_PACK_NAME', items: [] },
      creation_provenance: { public_recipe: { visible: true, prompt: 'SECRET_PRIVATE_PROMPT' } },
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        block={{
          kind: 'image',
          mediaRef: 'media:private',
          fileAssetUid: 'asset_private_1',
          fileName: 'sticker.webp',
          mimeType: 'image/webp',
          size: 20000,
          sortOrder: 0,
          renderRole: 3,
          stickerMeta: { packId: 'stk-secret-private', stickerId: 'item_01' },
        }}
        stickerSrc="https://cdn.example.com/single-sticker.webp"
        onClose={() => undefined}
        onForward={() => undefined}
        onLaunchWorkshop={onLaunchWorkshop}
      />)
    })

    const modal = renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' })
    expect(modal.props['data-arkme-sticker-detail-mode']).toBe('degraded')
    expect(modal.props['data-degraded-reason']).toBe('degraded_private')
    const serialized = JSON.stringify(renderer!.toJSON())
    expect(serialized).not.toContain('SECRET_AUTHOR')
    expect(serialized).not.toContain('SECRET_PACK_NAME')
    expect(serialized).not.toContain('SECRET_PRIVATE_PROMPT')
    expect(renderer!.root.findAllByProps({ 'data-arkme-creation-provenance-card': 'true' })).toHaveLength(0)

    // Clicking "我也要做表情包" launches scratch workshop with zero private reference
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-make-mine': 'true' }).props.onClick() })
    expect(onLaunchWorkshop).toHaveBeenCalledWith({
      mode: 'scratch',
      lane: 'thread',
      styleTags: [],
      suggestedModels: [],
    })
  })

  it('requires portrait rights confirmation before publishing from author controls', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') {
        return { ...fullPackDetail, visibility: 'private', is_author: true }
      }
      if (operation === 'sticker-packs.visibility.update') {
        return { pack_id: 'stk-cat-ok', visibility: 'private', review_status: 'pending_review' }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick() })
    const publishBtn = renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' })
    expect(publishBtn.props.disabled).toBe(true)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    expect(callArkme).toHaveBeenCalledWith('sticker-packs.visibility.update', expect.objectContaining({
      pack_id: 'stk-cat-ok',
      target_version: '1.0.0',
      target_visibility: 'public',
      portrait_rights_confirmed: true,
    }))
  })

  it('ignores out-of-order subscription mutation results after switching to another pack (F2 regression)', async () => {
    let resolvePackASubscribe!: (value: { revision: number; is_subscribed: boolean; subscriber_count: number }) => void
    const packBDetail: StickerPackDetailResponse = {
      ...fullPackDetail,
      pack_id: 'stk-root-01',
      is_subscribed: false,
      subscriber_count: 5,
      manifest: {
        ...fullPackDetail.manifest!,
        name: '初代打工猫',
      },
    }

    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        return params?.pack_id === 'stk-root-01' ? packBDetail : fullPackDetail
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return await new Promise(resolve => { resolvePackASubscribe = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Start subscribing pack A (in-flight)
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-subscribe-btn': 'true' }).props.onClick() })

    // Switch to derived parent pack B before pack A's mutation settles
    const derivedRow = renderer!.root.findByProps({ 'data-arkme-provenance-derived-from': 'stk-root-01' })
    await act(async () => { derivedRow.findByType('button').props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-subscribe-btn': 'true' }).props.children).toBe('添加整套表情')

    // Pack A's mutation resolves late -> MUST NOT flip pack B to "已添加"
    await act(async () => {
      resolvePackASubscribe({ revision: 10, is_subscribed: true, subscriber_count: 77777 })
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-subscribe-btn': 'true' }).props.children).toBe('添加整套表情')
    const serializedPackB = JSON.stringify(renderer!.toJSON())
    expect(serializedPackB).toContain('已有 5 人添加')
    expect(serializedPackB).not.toContain('77777')
  })

  it('preserves chat block stickerMeta when favoriting in degraded_private or loading state (F3 regression)', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') {
        return {
          visibility_outcome: 'degraded_private',
          pack_id: 'stk-now-private',
          is_author: false,
          is_subscribed: false,
          author: { user_id: 99, nickname: 'SHOULD_STAY_STRIPPED' },
        }
      }
      if (operation === 'favorite-stickers.add') {
        return { items: [], itemCount: 1, updatedAtMillis: 3 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        block={{
          kind: 'image',
          mediaRef: 'media:chat-sticker-private',
          fileAssetUid: 'asset_private_msg_01',
          fileName: 'item_01.webp',
          mimeType: 'image/webp',
          size: 28000,
          sortOrder: 0,
          renderRole: 3,
          stickerMeta: {
            packId: 'stk-now-private',
            packVersion: '1.0.0',
            stickerId: 'item_01',
            caption: '收到',
            isAnimated: false,
          },
        }}
        stickerSrc="https://cdn.example.com/private-msg-01.webp"
        onClose={() => undefined}
      />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['data-arkme-sticker-detail-mode']).toBe('degraded')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('SHOULD_STAY_STRIPPED')

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-favorite-btn': 'true' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('favorite-stickers.add', {
      item: expect.objectContaining({
        fileAssetUid: 'asset_private_msg_01',
        stickerPackId: 'stk-now-private',
        stickerPackVersion: '1.0.0',
        stickerId: 'item_01',
        stickerCaption: '收到',
      }),
    })
  })

  it('clears stale pack detail while loading a switched pack and blocks stale favorite/workshop actions (R2-F1 regression)', async () => {
    let resolvePackB!: (value: StickerPackDetailResponse) => void
    const onLaunchWorkshop = vi.fn()
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_id === 'stk-root-01') {
          return await new Promise<StickerPackDetailResponse>(resolve => { resolvePackB = resolve })
        }
        return { ...fullPackDetail, is_author: true }
      }
      if (operation === 'favorite-stickers.add') return { items: [], itemCount: 1, updatedAtMillis: 4 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        block={{
          kind: 'image',
          mediaRef: 'media:chat-a',
          fileAssetUid: 'asset_cat_01',
          fileName: 'item_01.webp',
          mimeType: 'image/webp',
          size: 32000,
          sortOrder: 0,
          renderRole: 3,
          stickerMeta: { packId: 'stk-cat-ok', packVersion: '1.0.0', stickerId: 'item_01', caption: '收到' },
        }}
        stickerSrc="https://cdn.example.com/cat-01.webp"
        onClose={() => undefined}
        onLaunchWorkshop={onLaunchWorkshop}
      />)
    })

    // Navigate from pack A to derived pack B -> pack B is still loading
    const derivedRow = renderer!.root.findByProps({ 'data-arkme-provenance-derived-from': 'stk-root-01' })
    await act(async () => { derivedRow.findByType('button').props.onClick() })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['data-arkme-sticker-detail-mode']).toBe('loading')
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-author-edit-btn': 'true' })).toHaveLength(0)

    const favoriteBtn = renderer!.root.findByProps({ 'data-arkme-sticker-favorite-btn': 'true' })
    expect(favoriteBtn.props.disabled).toBe(true)
    await act(async () => { favoriteBtn.props.onClick() })
    expect(callArkme).not.toHaveBeenCalledWith('favorite-stickers.add', expect.anything())

    const makeMineBtn = renderer!.root.findByProps({ 'data-arkme-sticker-make-mine': 'true' })
    expect(makeMineBtn.props.disabled).toBe(true)
    await act(async () => { makeMineBtn.props.onClick() })
    expect(onLaunchWorkshop).not.toHaveBeenCalled()

    // Once pack B resolves, actions target pack B
    await act(async () => {
      resolvePackB({
        ...fullPackDetail,
        pack_id: 'stk-root-01',
        manifest: { ...fullPackDetail.manifest!, name: '初代打工猫' },
      })
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['data-arkme-sticker-detail-mode']).toBe('full')
  })

  it('shows original-message forward button only when previewing the original chat sticker (R2-F2 regression)', async () => {
    const onForward = vi.fn()
    callArkme.mockResolvedValue(fullPackDetail)

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        block={{
          kind: 'image',
          mediaRef: 'media:chat-a',
          fileAssetUid: 'asset_cat_01',
          fileName: 'item_01.webp',
          mimeType: 'image/webp',
          size: 32000,
          sortOrder: 0,
          renderRole: 3,
          stickerMeta: { packId: 'stk-cat-ok', packVersion: '1.0.0', stickerId: 'item_01', caption: '收到' },
        }}
        stickerSrc="https://cdn.example.com/cat-01.webp"
        onClose={() => undefined}
        onForward={onForward}
      />)
    })

    // Original sticker (item_01) -> forward button is visible and invokes onForward
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-forward-btn': 'true' })).toHaveLength(1)
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-forward-btn': 'true' }).props.onClick() })
    expect(onForward).toHaveBeenCalledTimes(1)

    // Switch preview to second sticker (item_02) -> original-message forward button hides so it never forwards item_01
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-grid-item': 'item_02' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-forward-btn': 'true' })).toHaveLength(0)

    // Switching back to original sticker (item_01) restores forward button
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-grid-item': 'item_01' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-forward-btn': 'true' })).toHaveLength(1)
  })
})

describe('ArkmeStickerMarketModal & ArkmeStickerWorkshopSheet', () => {
  it('filters market packs, supports one-click subscribe, and closes workshop without creating blank sessions', async () => {
    const marketPage: StickerPackMarketListResponse = {
      items: [sampleSubscriptions.items[0]!.summary!],
      has_more: false,
    }
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.market.list') return marketPage
      if (operation === 'sticker-packs.subscriptions.mutate') return { revision: 5, is_subscribed: false, subscriber_count: 87 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal onClose={() => undefined} />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-card': 'stk-cat-ok' })).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-market-sort': 'latest' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.market.list', expect.objectContaining({
      sort: 'latest',
      pack_mode: 'all',
    }), expect.any(AbortSignal))

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-market-subscribe': 'stk-cat-ok' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'remove',
      pack_id: 'stk-cat-ok',
    })
    await act(async () => { renderer!.unmount() })
    renderer = undefined

    // Workshop sheet: 3 starter chips, zero session created if closed without sending
    callArkme.mockClear()
    const onClose = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeStickerWorkshopSheet
        context={{
          mode: 'reference',
          lane: 'thread',
          refPackId: 'stk-cat-ok',
          refPackName: '打工人橘猫',
          styleTags: ['萌宠'],
          publicPrompt: '手绘橘猫',
          suggestedModels: ['豆包 Seedream 5.5'],
        }}
        onClose={onClose}
      />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'same_style_my_character' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'same_style_new_captions' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'custom_from_scratch' })).toBeDefined()

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'same_style_my_character' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-input': 'true' }).props.value).toContain('打工人橘猫')

    // Closing without submitting creates zero sessions
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '关闭工坊' }).props.onClick()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(callArkme).not.toHaveBeenCalled()
  })

  it('opens ArkmeStickerDetailModal when clicking a render_role=3 chat sticker in ArkmeMessageContent', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') return fullPackDetail
      throw new Error(`unexpected operation: ${operation}`)
    })
    const stopPropagation = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeMessageContent
        item={{
          itemUid: 'msg-sticker-1',
          status: 1,
          isMe: false,
          senderName: '同事A',
          sendAtMillis: 1795675200000,
          title: '',
          textContent: '',
          contentBlocks: [{
            kind: 'image',
            mediaRef: 'media:chat-sticker-1',
            fileAssetUid: 'asset_cat_01',
            fileName: 'item_01.webp',
            mimeType: 'image/webp',
            size: 32000,
            sortOrder: 0,
            renderRole: 3,
            stickerMeta: {
              packId: 'stk-cat-ok',
              packVersion: '1.0.0',
              stickerId: 'item_01',
              caption: '收到',
              isAnimated: false,
            },
          }],
        }}
      />)
    })

    const stickerImg = renderer!.root.findByProps({ 'data-arkme-chat-sticker': 'true' })
    expect(stickerImg.props['data-arkme-sticker-pack-id']).toBe('stk-cat-ok')
    await act(async () => { stickerImg.props.onClick({ stopPropagation }) })
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.detail', {
      pack_id: 'stk-cat-ok',
      pack_version: '1.0.0',
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['data-arkme-sticker-detail-mode']).toBe('full')
  })
})
