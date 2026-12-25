import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  StickerPackDetailResponse,
  StickerPackMarketListResponse,
  StickerPackSubscriptionsListResponse,
} from '../src/sticker-pack-contract.js'
import { ArkmeEmojiPicker, UNSUPPORTED_STICKER_SEND_MESSAGE } from '../src/client/ArkmeEmojiPicker.js'
import { ArkmeMarkdownBody } from '../src/client/ArkmeMarkdownBody.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { ArkmeStickerDetailModal } from '../src/client/ArkmeStickerDetailModal.js'
import { ArkmeStickerKeywordSuggestBar } from '../src/client/ArkmeStickerKeywordSuggestBar.js'
import { ArkmeStickerMarketModal } from '../src/client/ArkmeStickerMarketModal.js'
import {
  ArkmeStickerPackLaunchCard,
  createStickerPackLinkRenderer,
} from '../src/client/ArkmeStickerPackLaunchCard.js'
import { ArkmeStickerWorkshopJobCard } from '../src/client/ArkmeStickerWorkshopJobCard.js'
import { ArkmeClientError } from '../src/sdk/index.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import { ArkmePublishComposer } from '../src/client/ArkmePublishComposer.js'
import { ArkmeWorldContent } from '../src/client/ArkmeWorldSurface.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import {
  ArkmeStickerMedia,
  resolveStickerMediaState,
} from '../src/client/ArkmeStickerMedia.js'
import {
  ArkmeStickerWorkshopSheet,
  composeWorkshopSubmissionPrompt,
} from '../src/client/ArkmeStickerWorkshopSheet.js'
import {
  ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT,
  arkmeStickerPackStore,
} from '../src/client/sticker-pack-store.js'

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
  it('flat-lists latest market packs without filter toolbar, supports one-click subscribe, and closes workshop without creating blank sessions', async () => {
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
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.market.list', {
      sort: 'latest',
      limit: 20,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findAllByProps({ 'data-arkme-market-search': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-market-sort': 'popular' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-market-mode': 'all' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-market-style-tag': 'all' })).toHaveLength(0)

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

describe('ArkmeStickerMedia viewport, tab visibility, and hover playback optimization (T-M2-03)', () => {
  it('resolves static, playing, and paused URLs across hero and dense-grid modes', () => {
    // Hero animated: plays preview_url when visible, falls back to thumb_url offscreen or hidden
    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: 'https://cdn.example.com/thumb.webp',
      playAnimation: true,
      animateOnHover: false,
      inViewport: true,
      pageVisible: true,
      hoveredOrFocused: false,
    })).toEqual({
      src: 'https://cdn.example.com/anim.webp',
      playback: 'playing',
      shouldPlay: true,
      pausedWithoutStaticFrame: false,
    })

    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: 'https://cdn.example.com/thumb.webp',
      playAnimation: true,
      animateOnHover: false,
      inViewport: false,
      pageVisible: true,
      hoveredOrFocused: false,
    })).toEqual({
      src: 'https://cdn.example.com/thumb.webp',
      playback: 'paused',
      shouldPlay: false,
      pausedWithoutStaticFrame: false,
    })

    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: undefined,
      pausedFrameUrl: 'data:image/png;base64,AAAA',
      playAnimation: true,
      animateOnHover: false,
      inViewport: true,
      pageVisible: false,
      hoveredOrFocused: false,
    })).toEqual({
      src: 'data:image/png;base64,AAAA',
      playback: 'paused',
      shouldPlay: false,
      pausedWithoutStaticFrame: false,
    })

    // Paused animated sticker with NO static thumb & NO captured frame must NOT load animated preview URL (F4)
    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: undefined,
      pausedFrameUrl: undefined,
      playAnimation: true,
      animateOnHover: false,
      inViewport: false,
      pageVisible: true,
      hoveredOrFocused: false,
    })).toEqual({
      src: undefined,
      playback: 'paused',
      shouldPlay: false,
      pausedWithoutStaticFrame: true,
    })

    // Dense grid animated: static thumb by default, animates only while hovered/focused and visible
    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: 'https://cdn.example.com/thumb.webp',
      playAnimation: false,
      animateOnHover: true,
      inViewport: true,
      pageVisible: true,
      hoveredOrFocused: false,
    })).toEqual({
      src: 'https://cdn.example.com/thumb.webp',
      playback: 'paused',
      shouldPlay: false,
      pausedWithoutStaticFrame: false,
    })

    expect(resolveStickerMediaState({
      isAnimated: true,
      previewUrl: 'https://cdn.example.com/anim.webp',
      thumbUrl: 'https://cdn.example.com/thumb.webp',
      playAnimation: false,
      animateOnHover: true,
      inViewport: true,
      pageVisible: true,
      hoveredOrFocused: true,
    })).toEqual({
      src: 'https://cdn.example.com/anim.webp',
      playback: 'playing',
      shouldPlay: true,
      pausedWithoutStaticFrame: false,
    })

    // Static stickers keep static playback (HD preview in hero, thumb in dense grid)
    expect(resolveStickerMediaState({
      isAnimated: false,
      previewUrl: 'https://cdn.example.com/full.webp',
      thumbUrl: 'https://cdn.example.com/thumb.webp',
      playAnimation: true,
      animateOnHover: false,
      inViewport: true,
      pageVisible: true,
      hoveredOrFocused: false,
    })).toEqual({
      src: 'https://cdn.example.com/full.webp',
      playback: 'static',
      shouldPlay: false,
      pausedWithoutStaticFrame: false,
    })
  })

  it('switches animated hero src on IntersectionObserver and document visibilityState changes, and animates grid items on hover', async () => {
    let ioCallback: IntersectionObserverCallback | undefined
    const observed = new Set<Element>()
    const originalIO = globalThis.IntersectionObserver
    const originalDocument = globalThis.document

    class FakeIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb
      }
      observe(el: Element) { observed.add(el) }
      unobserve(el: Element) { observed.delete(el) }
      disconnect() { observed.clear() }
      takeRecords() { return [] }
      readonly root = null
      readonly rootMargin = '48px'
      readonly thresholds = [0]
    }

    const visibilityListeners = new Set<() => void>()
    let fakeVisibilityState: DocumentVisibilityState = 'visible'
    const fakeDocument = {
      get visibilityState() { return fakeVisibilityState },
      addEventListener(type: string, cb: () => void) {
        if (type === 'visibilitychange') visibilityListeners.add(cb)
      },
      removeEventListener(type: string, cb: () => void) {
        if (type === 'visibilitychange') visibilityListeners.delete(cb)
      },
    }

    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: FakeIntersectionObserver,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'document', {
      value: fakeDocument,
      configurable: true,
      writable: true,
    })

    const fakeNode = {} as Element
    try {
      await act(async () => {
        renderer = create(
          <ArkmeStickerMedia
            isAnimated
            previewUrl="https://cdn.example.com/hero-anim.webp"
            thumbUrl="https://cdn.example.com/hero-thumb.webp"
            playAnimation
            showAnimatedBadge={false}
            alt="动图测试"
            imgDataAttrs={{ 'data-test-hero-media': 'true' }}
          />,
          { createNodeMock: () => fakeNode },
        )
      })

      const heroImg = () => renderer!.root.findByProps({ 'data-test-hero-media': 'true' })
      expect(observed.has(fakeNode)).toBe(true)
      expect(heroImg().props.src).toBe('https://cdn.example.com/hero-anim.webp')
      expect(heroImg().props['data-arkme-sticker-playback']).toBe('playing')

      // Scrolled offscreen -> pauses onto static thumb_url
      await act(async () => {
        ioCallback?.([{ target: fakeNode, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      expect(heroImg().props.src).toBe('https://cdn.example.com/hero-thumb.webp')
      expect(heroImg().props['data-arkme-sticker-playback']).toBe('paused')

      // Scrolled back into viewport -> resumes animated preview_url
      await act(async () => {
        ioCallback?.([{ target: fakeNode, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      expect(heroImg().props.src).toBe('https://cdn.example.com/hero-anim.webp')
      expect(heroImg().props['data-arkme-sticker-playback']).toBe('playing')

      // Tab hidden -> pauses onto static thumb_url
      await act(async () => {
        fakeVisibilityState = 'hidden'
        for (const cb of visibilityListeners) cb()
      })
      expect(heroImg().props.src).toBe('https://cdn.example.com/hero-thumb.webp')
      expect(heroImg().props['data-arkme-sticker-playback']).toBe('paused')

      // Tab visible again -> resumes
      await act(async () => {
        fakeVisibilityState = 'visible'
        for (const cb of visibilityListeners) cb()
      })
      expect(heroImg().props.src).toBe('https://cdn.example.com/hero-anim.webp')

      await act(async () => { renderer!.unmount() })
      renderer = undefined
      expect(observed.size).toBe(0)

      // Dense grid mode: crisp "动" badge, static thumb at rest, animates on hover
      await act(async () => {
        renderer = create(
          <ArkmeStickerMedia
            isAnimated
            previewUrl="https://cdn.example.com/grid-anim.webp"
            thumbUrl="https://cdn.example.com/grid-thumb.webp"
            playAnimation={false}
            animateOnHover
            showAnimatedBadge
            alt="网格动图"
            imgDataAttrs={{ 'data-test-grid-media': 'true' }}
          />,
          { createNodeMock: () => fakeNode },
        )
      })

      const wrapper = () => renderer!.root.findByProps({ 'data-arkme-sticker-media': 'true' })
      const gridImg = () => renderer!.root.findByProps({ 'data-test-grid-media': 'true' })
      expect(renderer!.root.findByProps({ 'data-arkme-sticker-animated-badge': 'true' }).props.children).toBe('动')
      expect(gridImg().props.src).toBe('https://cdn.example.com/grid-thumb.webp')
      expect(gridImg().props['data-arkme-sticker-playback']).toBe('paused')

      await act(async () => { wrapper().props.onMouseEnter() })
      expect(gridImg().props.src).toBe('https://cdn.example.com/grid-anim.webp')
      expect(gridImg().props['data-arkme-sticker-playback']).toBe('playing')

      await act(async () => { wrapper().props.onMouseLeave() })
      expect(gridImg().props.src).toBe('https://cdn.example.com/grid-thumb.webp')
      expect(gridImg().props['data-arkme-sticker-playback']).toBe('paused')

      await act(async () => { renderer!.unmount() })
      renderer = undefined

      // F4 regression: animated sticker without thumb_url removes animated <img> when offscreen/hidden
      await act(async () => {
        renderer = create(
          <ArkmeStickerMedia
            isAnimated
            previewUrl="https://cdn.example.com/no-thumb-anim.webp"
            thumbUrl={undefined}
            playAnimation
            showAnimatedBadge={false}
            alt="无缩略图动图"
            imgDataAttrs={{ 'data-test-nothumb': 'true' }}
          />,
          { createNodeMock: () => fakeNode },
        )
      })
      expect(renderer!.root.findByProps({ 'data-test-nothumb': 'true' }).type).toBe('img')
      await act(async () => {
        ioCallback?.([{ target: fakeNode, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      const pausedPlaceholder = renderer!.root.findByProps({ 'data-arkme-sticker-paused-placeholder': 'true' })
      expect(pausedPlaceholder.type).toBe('span')
      expect(renderer!.root.findAllByType('img')).toHaveLength(0)

      // Resume when scrolled back into view
      await act(async () => {
        ioCallback?.([{ target: fakeNode, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      expect(renderer!.root.findByProps({ 'data-test-nothumb': 'true' }).type).toBe('img')

      await act(async () => { renderer!.unmount() })
      renderer = undefined

      // F3 regression: single-URL and dual-URL failures exhaust into fallback and unsubscribe observer
      const onError = vi.fn()
      await act(async () => {
        renderer = create(
          <ArkmeStickerMedia
            isAnimated
            previewUrl="https://cdn.example.com/broken-anim.webp"
            thumbUrl="https://cdn.example.com/broken-thumb.webp"
            playAnimation
            showAnimatedBadge={false}
            alt="双失败测试"
            imgDataAttrs={{ 'data-test-dual-fail': 'true' }}
            fallback={<span data-test-fallback="true">加载失败占位</span>}
            onError={onError}
          />,
          { createNodeMock: () => fakeNode },
        )
      })
      expect(observed.size).toBe(1)
      // 1st failure (preview fails -> falls back to thumb without invoking onError)
      await act(async () => { renderer!.root.findByProps({ 'data-test-dual-fail': 'true' }).props.onError({}) })
      expect(onError).not.toHaveBeenCalled()
      expect(renderer!.root.findByProps({ 'data-test-dual-fail': 'true' }).props.src).toBe('https://cdn.example.com/broken-thumb.webp')
      // 2nd failure (last URL fails -> invokes onError, renders fallback, and unsubscribes IO)
      await act(async () => { renderer!.root.findByProps({ 'data-test-dual-fail': 'true' }).props.onError({}) })
      expect(onError).toHaveBeenCalledTimes(1)
      expect(renderer!.root.findByProps({ 'data-test-fallback': 'true' })).toBeDefined()
      expect(renderer!.root.findAllByType('img')).toHaveLength(0)
      expect(observed.size).toBe(0)
    } finally {
      if (renderer !== undefined) {
        await act(async () => { renderer!.unmount() })
        renderer = undefined
      }
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: originalIO,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
        writable: true,
      })
    }
  })

  it('shows crisp "动" badge and hover-to-animate in Emoji Picker pack tray', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeEmojiPicker
        disabled={false}
        scopeKey="group:1"
        sourceRef="source:group:1"
        stickerPacksEnabled
        onSelect={() => undefined}
      />)
    })

    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' }).props.onClick() })

    const animatedTile = renderer!.root.findByProps({ 'data-arkme-pack-sticker-id': 'item_02' })
    const animatedImg = () => renderer!.root.findByProps({ 'data-arkme-pack-sticker-image': 'item_02' })
    expect(animatedTile.findByProps({ 'data-arkme-sticker-animated-badge': 'true' }).props.children).toBe('动')
    expect(animatedImg().props.src).toBe('https://cdn.example.com/cat-02-thumb.webp')
    expect(animatedImg().props['data-arkme-sticker-playback']).toBe('paused')

    await act(async () => { animatedTile.props.onMouseEnter() })
    expect(animatedImg().props.src).toBe('https://cdn.example.com/cat-02.webp')
    expect(animatedImg().props['data-arkme-sticker-playback']).toBe('playing')

    await act(async () => { animatedTile.props.onMouseLeave() })
    expect(animatedImg().props.src).toBe('https://cdn.example.com/cat-02-thumb.webp')
  })
})

describe('Author draft_version preview/submit, tier badges, single-item upgrade & author workshop (T-M2-04)', () => {
  const authorPublicLiveDetail: StickerPackDetailResponse = {
    ...fullPackDetail,
    is_author: true,
    visibility: 'public',
    version: '1.0.0',
    live_public_version: '1.0.0',
    draft_version: '1.1.0',
    draft_review_status: 'none',
    manifest: {
      ...fullPackDetail.manifest!,
      pack_mode: 'mixed',
      items: [
        fullPackDetail.manifest!.items[0]!,
        {
          ...fullPackDetail.manifest!.items[1]!,
          is_animated: true,
          animation_tier: 'sprite_4frame',
        },
      ],
    },
  }

  const authorPublicDraftDetail: StickerPackDetailResponse = {
    ...authorPublicLiveDetail,
    version: '1.1.0',
    // Simulate a draft detail response that omits draft_version to verify remembered context
    draft_version: undefined,
    draft_review_status: undefined,
    manifest: {
      ...authorPublicLiveDetail.manifest!,
      name: '打工人橘猫（草稿版）',
    },
  }

  it('displays draft banner, switches between draft preview and live public version, and submits draft_version for audit', async () => {
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        return params?.pack_version === '1.1.0' ? authorPublicDraftDetail : authorPublicLiveDetail
      }
      if (operation === 'sticker-packs.visibility.update') {
        return {
          pack_id: 'stk-cat-ok',
          live_public_version: '1.0.0',
          draft_version: '1.1.0',
          visibility: 'public',
          review_status: 'pending_review',
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Live view shows draft banner with 待提审, 预览草稿, 提交草稿审核
    const draftBanner = () => renderer!.root.findByProps({ 'data-arkme-sticker-draft-banner': 'true' })
    expect(draftBanner().props['data-arkme-sticker-draft-version']).toBe('1.1.0')
    expect(draftBanner().props['data-arkme-sticker-draft-status']).toBe('none')
    expect(draftBanner().props['data-arkme-sticker-draft-viewing']).toBe('false')
    const initialJson = JSON.stringify(renderer!.toJSON())
    expect(initialJson).toContain('草稿 v1.1.0 · 待提审')
    expect(initialJson).toContain('不影响线上公开版，过审后自动切换')

    // Click "预览草稿" -> reloads with pack_version: '1.1.0'
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.detail', {
      pack_id: 'stk-cat-ok',
      pack_version: '1.1.0',
    }, expect.any(AbortSignal))
    expect(draftBanner().props['data-arkme-sticker-draft-viewing']).toBe('true')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.children).toBe('返回线上版')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-preview-badge': 'true' })).toBeDefined()

    // Click "返回线上版" -> clears pack_version to return to live public version
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.onClick() })
    const detailCalls = callArkme.mock.calls.filter(call => call[0] === 'sticker-packs.detail')
    expect(detailCalls[detailCalls.length - 1]?.[1]).toEqual({ pack_id: 'stk-cat-ok' })
    expect(draftBanner().props['data-arkme-sticker-draft-viewing']).toBe('false')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.children).toBe('预览草稿')

    // Click "提交草稿审核" -> opens compliance dialog targeting targetVersion = '1.1.0'
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    const panel = renderer!.root.findByProps({ 'data-arkme-sticker-author-visibility-panel': 'true' })
    expect(panel.props['data-arkme-author-target-version']).toBe('1.1.0')
    expect(renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.disabled).toBe(true)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.visibility.update', expect.objectContaining({
      pack_id: 'stk-cat-ok',
      target_version: '1.1.0',
      target_visibility: 'public',
      portrait_rights_confirmed: true,
    }))

    // After pending_review response, draft status transitions to 审核中 and hides 提交草稿审核
    expect(draftBanner().props['data-arkme-sticker-draft-status']).toBe('pending_review')
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' })).toHaveLength(0)
  })

  it('loads target draft recipe (and omits recipe on load failure) instead of submitting live version prompt (R1-F1 regression)', async () => {
    const liveWithLivePrompt: StickerPackDetailResponse = {
      ...authorPublicLiveDetail,
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: {
          visible: true,
          prompt: 'LIVE_VERSION_1_0_PROMPT',
          style_tags: ['萌宠'],
        },
      },
    }
    const draftWithDifferentRecipe: StickerPackDetailResponse = {
      ...authorPublicDraftDetail,
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: {
          visible: false,
          prompt: 'DRAFT_1_1_PRIVATE_PROMPT',
          style_tags: ['萌宠'],
        },
      },
    }

    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        return params?.pack_version === '1.1.0' ? draftWithDifferentRecipe : liveWithLivePrompt
      }
      if (operation === 'sticker-packs.visibility.update') {
        return {
          pack_id: 'stk-cat-ok',
          live_public_version: '1.0.0',
          draft_version: '1.1.0',
          visibility: 'public',
          review_status: 'pending_review',
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Open draft submission directly from live 1.0.0 view
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    // Must load draft 1.1.0's own visible=false setting instead of live 1.0.0's visible=true prompt
    expect(renderer!.root.findByProps({ 'data-arkme-author-prompt-visible-toggle': 'true' }).props.checked).toBe(false)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    const submitCall = callArkme.mock.calls.find(call => call[0] === 'sticker-packs.visibility.update')
    expect(submitCall?.[1]).toMatchObject({
      pack_id: 'stk-cat-ok',
      target_version: '1.1.0',
      target_visibility: 'public',
      public_recipe_visible: false,
      portrait_rights_confirmed: true,
    })
    expect(submitCall?.[1]).not.toHaveProperty('public_recipe_prompt')
    expect(JSON.stringify(submitCall?.[1])).not.toContain('LIVE_VERSION_1_0_PROMPT')

    // Case 2: if loading draft recipe fails, submission omits optional recipe fields entirely
    await act(async () => { renderer!.unmount() })
    renderer = undefined
    callArkme.mockReset()
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_version === '1.1.0') throw new Error('network error')
        return liveWithLivePrompt
      }
      if (operation === 'sticker-packs.visibility.update') {
        return {
          pack_id: 'stk-cat-ok',
          live_public_version: '1.0.0',
          draft_version: '1.1.0',
          visibility: 'public',
          review_status: 'pending_review',
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-author-draft-recipe-preserved': 'true' })).toBeDefined()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })
    const fallbackSubmitCall = callArkme.mock.calls.find(call => call[0] === 'sticker-packs.visibility.update')
    expect(fallbackSubmitCall?.[1]).toEqual({
      pack_id: 'stk-cat-ok',
      target_version: '1.1.0',
      target_visibility: 'public',
      portrait_rights_confirmed: true,
    })
  })

  it('omits draft prompt when unpublishing live version from draft preview and refreshes detail when draft is immediately approved (R2-F1 & R2-F2 regression)', async () => {
    const liveV1: StickerPackDetailResponse = {
      ...authorPublicLiveDetail,
      version: '1.0.0',
      live_public_version: '1.0.0',
      draft_version: '1.1.0',
      draft_review_status: 'none',
      manifest: { ...authorPublicLiveDetail.manifest!, name: '打工人橘猫 v1.0' },
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: { visible: true, prompt: 'LIVE_V1_PROMPT', style_tags: ['萌宠'] },
      },
    }
    const draftV11: StickerPackDetailResponse = {
      ...authorPublicDraftDetail,
      version: '1.1.0',
      live_public_version: '1.0.0',
      draft_version: '1.1.0',
      draft_review_status: 'none',
      manifest: { ...authorPublicLiveDetail.manifest!, name: '打工人橘猫 v1.1' },
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: { visible: true, prompt: 'DRAFT_V11_PROMPT', style_tags: ['萌宠'] },
      },
    }

    // R2-F1: previewing draft 1.1.0 and clicking 下架为私有 targets live 1.0.0 WITHOUT sending DRAFT_V11_PROMPT
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        return params?.pack_version === '1.1.0' ? draftV11 : liveV1
      }
      if (operation === 'sticker-packs.visibility.update') {
        return { pack_id: 'stk-cat-ok', visibility: 'private', review_status: 'none' }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick() })

    const unpubPanel = renderer!.root.findByProps({ 'data-arkme-sticker-author-visibility-panel': 'true' })
    expect(unpubPanel.props['data-arkme-author-target-version']).toBe('1.0.0')
    expect(renderer!.root.findByProps({ 'data-arkme-author-live-unpublish-notice': 'true' })).toBeDefined()

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-author-unpublish-btn': 'true' }).props.onClick() })
    const unpubCall = callArkme.mock.calls.find(call => call[0] === 'sticker-packs.visibility.update')
    expect(unpubCall?.[1]).toEqual({
      pack_id: 'stk-cat-ok',
      target_version: '1.0.0',
      target_visibility: 'private',
      portrait_rights_confirmed: false,
    })
    expect(JSON.stringify(unpubCall?.[1])).not.toContain('DRAFT_V11_PROMPT')

    // R2-F2: from live 1.0.0, submit draft 1.1.0 -> immediately approved -> reloads 1.1.0 detail so subsequent manage targets 1.1.0
    await act(async () => { renderer!.unmount() })
    renderer = undefined
    callArkme.mockReset()

    const promotedLiveV11: StickerPackDetailResponse = {
      ...draftV11,
      version: '1.1.0',
      live_public_version: '1.1.0',
      draft_version: undefined,
      draft_review_status: undefined,
    }
    let promoted = false
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_version === '1.1.0') return promoted ? promotedLiveV11 : draftV11
        return promoted ? promotedLiveV11 : liveV1
      }
      if (operation === 'sticker-packs.visibility.update') {
        if (params?.target_visibility === 'public') {
          promoted = true
          return {
            pack_id: 'stk-cat-ok',
            live_public_version: '1.1.0',
            visibility: 'public',
            review_status: 'approved',
          }
        }
        return { pack_id: 'stk-cat-ok', visibility: 'private', review_status: 'none' }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    // Draft banner disappears and modal now displays promoted 1.1.0 manifest
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-draft-banner': 'true' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('打工人橘猫 v1.1')

    // Subsequent management action targets newly promoted 1.1.0 (not stale 1.0.0)
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick() })
    expect(
      renderer!.root.findByProps({ 'data-arkme-sticker-author-visibility-panel': 'true' }).props['data-arkme-author-target-version'],
    ).toBe('1.1.0')
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-author-unpublish-btn': 'true' }).props.onClick() })
    const visibilityCalls = callArkme.mock.calls.filter(call => call[0] === 'sticker-packs.visibility.update')
    expect(visibilityCalls[visibilityCalls.length - 1]?.[1]).toMatchObject({
      pack_id: 'stk-cat-ok',
      target_version: '1.1.0',
      target_visibility: 'private',
    })
  })

  it('preserves loaded version on promoted refresh failure, omits stale prompt on unpublish, and supports retry refresh (R3-F1 regression)', async () => {
    const liveV1: StickerPackDetailResponse = {
      ...authorPublicLiveDetail,
      version: '1.0.0',
      live_public_version: '1.0.0',
      draft_version: '1.1.0',
      draft_review_status: 'none',
      manifest: { ...authorPublicLiveDetail.manifest!, name: '打工人橘猫 v1.0' },
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: { visible: true, prompt: 'OLD_LIVE_V1_PROMPT', style_tags: ['萌宠'] },
      },
    }
    const promotedLiveV11: StickerPackDetailResponse = {
      ...authorPublicDraftDetail,
      version: '1.1.0',
      live_public_version: '1.1.0',
      draft_version: undefined,
      draft_review_status: undefined,
      manifest: { ...authorPublicLiveDetail.manifest!, name: '打工人橘猫 v1.1 新版' },
      creation_provenance: {
        ...authorPublicLiveDetail.creation_provenance!,
        public_recipe: { visible: true, prompt: 'NEW_PROMOTED_V11_PROMPT', style_tags: ['萌宠'] },
      },
    }

    // Both draft recipe load AND promoted refresh fail transiently; later retry succeeds
    let allowV11Detail = false
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_version === '1.1.0') {
          if (!allowV11Detail) throw new Error('transient network failure')
          return promotedLiveV11
        }
        return liveV1
      }
      if (operation === 'sticker-packs.visibility.update') {
        if (params?.target_visibility === 'public') {
          return {
            pack_id: 'stk-cat-ok',
            live_public_version: '1.1.0',
            visibility: 'public',
            review_status: 'approved',
          }
        }
        return { pack_id: 'stk-cat-ok', visibility: 'private', review_status: 'none' }
      }
      if (operation === 'favorite-stickers.add') {
        return { items: [], itemCount: 1, updatedAtMillis: 9 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Open draft submit (draft recipe fetch fails) -> confirm portrait rights -> submit -> approved, promoted refresh fails
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    // Stale promoted banner is shown with loaded=1.0.0 and live=1.1.0
    const staleBanner = renderer!.root.findByProps({ 'data-arkme-sticker-promoted-stale-banner': 'true' })
    expect(staleBanner.props['data-arkme-live-version']).toBe('1.1.0')
    expect(staleBanner.props['data-arkme-loaded-version']).toBe('1.0.0')

    // Favoriting still sends loaded 1.0.0 version matching the loaded 1.0.0 asset (never mismatches asset vs 1.1.0)
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-favorite-btn': 'true' }).props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('favorite-stickers.add', {
      item: expect.objectContaining({
        fileAssetUid: 'asset_cat_01',
        stickerPackVersion: '1.0.0',
      }),
    })

    // Opening manage panel targets live 1.1.0 WITHOUT exposing/submitting stale OLD_LIVE_V1_PROMPT
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick() })
    expect(
      renderer!.root.findByProps({ 'data-arkme-sticker-author-visibility-panel': 'true' }).props['data-arkme-author-target-version'],
    ).toBe('1.1.0')
    expect(renderer!.root.findByProps({ 'data-arkme-author-live-unpublish-notice': 'true' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-author-prompt-visible-toggle': 'true' })).toHaveLength(0)

    await act(async () => { renderer!.root.findByProps({ 'data-arkme-author-unpublish-btn': 'true' }).props.onClick() })
    const visibilityCalls = callArkme.mock.calls.filter(call => call[0] === 'sticker-packs.visibility.update')
    const unpubReq = visibilityCalls[visibilityCalls.length - 1]?.[1]
    expect(unpubReq).toEqual({
      pack_id: 'stk-cat-ok',
      target_version: '1.1.0',
      target_visibility: 'private',
      portrait_rights_confirmed: false,
    })
    expect(JSON.stringify(unpubReq)).not.toContain('OLD_LIVE_V1_PROMPT')

    // Now test clicking "刷新新版" recovers cleanly once network returns
    await act(async () => { renderer!.unmount() })
    renderer = undefined
    allowV11Detail = false
    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' }).props.onClick() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-promoted-retry-btn': 'true' })).toBeDefined()

    allowV11Detail = true
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-promoted-retry-btn': 'true' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-promoted-stale-banner': 'true' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('打工人橘猫 v1.1 新版')
  })

  it('clears cached pending_review draftContext when returning to live after async backend promotion (R4-F1 regression)', async () => {
    const livePendingV1: StickerPackDetailResponse = {
      ...authorPublicLiveDetail,
      version: '1.0.0',
      live_public_version: '1.0.0',
      draft_version: '1.1.0',
      draft_review_status: 'pending_review',
    }
    const draftPendingV11: StickerPackDetailResponse = {
      ...authorPublicDraftDetail,
      version: '1.1.0',
      status: 'pending_review',
      draft_version: undefined,
      draft_review_status: undefined,
    }
    const livePromotedV11: StickerPackDetailResponse = {
      ...authorPublicDraftDetail,
      version: '1.1.0',
      live_public_version: '1.1.0',
      status: 'active',
      draft_version: undefined,
      draft_review_status: undefined,
    }
    let asyncPromoted = false
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_version === '1.1.0') return draftPendingV11
        return asyncPromoted ? livePromotedV11 : livePendingV1
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-banner': 'true' }).props['data-arkme-sticker-draft-status']).toBe('pending_review')

    // Preview pending draft 1.1.0
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-banner': 'true' }).props['data-arkme-sticker-draft-viewing']).toBe('true')

    // Backend approves & promotes 1.1.0 asynchronously while author is previewing
    asyncPromoted = true

    // Click "返回线上版" -> live response now has version=1.1.0, live_public_version=1.1.0, no draft_version -> banner clears!
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-draft-toggle-btn': 'true' }).props.onClick() })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-draft-banner': 'true' })).toHaveLength(0)
  })

  it('shows tier badge on animated hero and launches structured workshop upgrade for static hero stickers', async () => {
    const onLaunchWorkshop = vi.fn()
    callArkme.mockResolvedValue(authorPublicLiveDetail)

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal
        packId="stk-cat-ok"
        initialStickerId="item_01"
        onClose={() => undefined}
        onLaunchWorkshop={onLaunchWorkshop}
      />)
    })

    // Static hero item_01 -> shows "✨ 升级动态" button
    const upgradeBtn = renderer!.root.findByProps({ 'data-arkme-sticker-upgrade-animated-btn': 'true' })
    await act(async () => { upgradeBtn.props.onClick() })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-upgrade-chooser': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-upgrade-tier-option': 'light_motion' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-upgrade-tier-option': 'sprite_4frame' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-upgrade-tier-option': 'i2v_loop' })).toBeDefined()

    // Choosing sprite_4frame launches workshop in author_edit mode with structured context & starter prompt
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-upgrade-tier-option': 'sprite_4frame' }).props.onClick()
    })
    expect(onLaunchWorkshop).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'author_edit',
      lane: 'thread',
      refPackId: 'stk-cat-ok',
      refPackVisibility: 'public',
      upgradeTarget: {
        packId: 'stk-cat-ok',
        stickerId: 'item_01',
        caption: '收到',
        animationTier: 'sprite_4frame',
      },
      initialPrompt: expect.stringContaining('sprite_4frame'),
    }))

    // Switch to animated item_02 -> renders tier badge "4帧手绘" and hides "✨ 升级动态"
    const gridCell02 = renderer!.root.findByProps({ 'data-arkme-sticker-grid-item': 'item_02' })
    expect(gridCell02.findByProps({ 'data-arkme-sticker-animated-badge': 'true' }).props.children).toBe('动')
    const gridImg02 = () => renderer!.root.findByProps({ 'data-arkme-sticker-grid-image': 'item_02' })
    expect(gridImg02().props.src).toBe('https://cdn.example.com/cat-02-thumb.webp')
    await act(async () => { gridCell02.props.onMouseEnter() })
    expect(gridImg02().props.src).toBe('https://cdn.example.com/cat-02.webp')
    await act(async () => { gridCell02.props.onMouseLeave() })
    expect(gridImg02().props.src).toBe('https://cdn.example.com/cat-02-thumb.webp')

    await act(async () => { gridCell02.props.onClick() })
    const tierBadge = renderer!.root.findByProps({ 'data-arkme-sticker-animation-tier': 'sprite_4frame' })
    expect(tierBadge.props.children).toBe('4帧手绘')
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-upgrade-animated-btn': 'true' })).toHaveLength(0)
  })

  it('shows rejected draft status with resubmit button and renders animated market card thumbs with static default + "动" badge', async () => {
    callArkme.mockResolvedValue({
      ...authorPublicLiveDetail,
      draft_review_status: 'rejected',
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    expect(JSON.stringify(renderer!.toJSON())).toContain('草稿 v1.1.0 · 审核未通过')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-draft-submit-btn': 'true' })).toBeDefined()
    await act(async () => { renderer!.unmount() })
    renderer = undefined

    callArkme.mockResolvedValue({
      items: [{
        ...sampleSubscriptions.items[0]!.summary!,
        pack_mode: 'animated',
        preview_thumbs: [{
          sticker_id: 'mkt_anim_01',
          caption: '开心',
          is_animated: true,
          thumb_url: 'https://cdn.example.com/mkt-thumb.webp',
          preview_url: 'https://cdn.example.com/mkt-anim.webp',
          file_asset_uid: 'asset_mkt_1',
        }],
      }],
      has_more: false,
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal onClose={() => undefined} />)
    })

    const mktThumbImg = () => renderer!.root.findByProps({ 'data-arkme-market-thumb-id': 'mkt_anim_01' })
    const mktWrapper = () => renderer!.root.findByProps({ 'data-arkme-sticker-media': 'true' })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-animated-badge': 'true' }).props.children).toBe('动')
    expect(mktThumbImg().props.src).toBe('https://cdn.example.com/mkt-thumb.webp')
    await act(async () => { mktWrapper().props.onMouseEnter() })
    expect(mktThumbImg().props.src).toBe('https://cdn.example.com/mkt-anim.webp')
    await act(async () => { mktWrapper().props.onMouseLeave() })
    expect(mktThumbImg().props.src).toBe('https://cdn.example.com/mkt-thumb.webp')
  })

  it('renders 3 author-edit capsules, isolated-draft reassurance banner, and deterministic upgrade prompt in ArkmeStickerWorkshopSheet', async () => {
    const onSubmitPrompt = vi.fn()
    const onClose = vi.fn()
    const context = {
      mode: 'author_edit' as const,
      lane: 'thread' as const,
      refPackId: 'stk-cat-ok',
      refPackName: '打工人橘猫',
      refPackVisibility: 'public' as const,
      styleTags: ['萌宠'],
      suggestedModels: ['豆包 Seedream 5.5'],
      upgradeTarget: {
        packId: 'stk-cat-ok',
        stickerId: 'item_01',
        caption: '收到',
        animationTier: 'light_motion' as const,
      },
      initialPrompt: '请把表情包《打工人橘猫》里的静态表情「收到」（sticker_id=item_01）升级为动态表情，动效档位选择【轻量微动效】（animation_tier=light_motion，免点数 · 约2秒），保持原有角色、画风与配文不变。',
    }

    await act(async () => {
      renderer = create(<ArkmeStickerWorkshopSheet
        context={context}
        onClose={onClose}
        onSubmitPrompt={onSubmitPrompt}
      />)
    })

    // Reassurance banner shown when editing a public pack
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-public-draft-banner': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-upgrade-target': 'item_01' }).props['data-arkme-workshop-upgrade-tier']).toBe('light_motion')

    // All 3 author-edit capsules present
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'author_add_four_stickers' }).props.children).toBe('补画 4 张新表情')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'author_upgrade_static_to_animated' }).props.children).toBe('把静态表情升级为动态')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'author_edit_caption_or_redraw' }).props.children).toBe('改文案 / 重绘单张')

    // Input is prefilled with deterministic upgrade prompt
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-input': 'true' }).props.value).toContain('animation_tier=light_motion')

    // Composed submission prompt includes structured upgrade metadata
    const composed = composeWorkshopSubmissionPrompt(context.initialPrompt, context)
    expect(composed).toContain('pack_id=stk-cat-ok')
    expect(composed).toContain('sticker_id=item_01')
    expect(composed).toContain('caption=收到')
    expect(composed).toContain('animation_tier=light_motion')

    // Clicking "补画 4 张新表情" clears stale upgradeTarget so submission does NOT carry animation_tier (R1-F2 regression)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-starter-chip': 'author_add_four_stickers' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-input': 'true' }).props.value).toContain('补画 4 张新表情')
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-upgrade-target': 'item_01' })).toHaveLength(0)

    // Submitting invokes onSubmitPrompt WITHOUT stale upgrade metadata and closes sheet
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-workshop-submit': 'true' }).props.onClick()
    })
    expect(onSubmitPrompt).toHaveBeenCalledTimes(1)
    const [submittedPrompt, submittedCtx] = onSubmitPrompt.mock.calls[0]!
    expect(submittedPrompt).not.toContain('animation_tier=')
    expect(submittedPrompt).not.toContain('sticker_id=item_01')
    expect(submittedCtx).not.toHaveProperty('upgradeTarget')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('M3-C: World sticker pack modal, bidirectional lineage, and keyword suggest bar', () => {
  it('opens ArkmeStickerDetailModal directly from ArkmeWorldContent when clicking a sticker pack publication card', async () => {
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail' && params?.pack_id === 'stk-cat-ok') {
        return fullPackDetail
      }
      if (operation === 'sticker-packs.derivatives.list') {
        return { parentPackId: 'stk-cat-ok', items: [], hasMore: false, totalCount: 0 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeWorldContent
        state={{
          status: 'success',
          items: [{
            recordRef: 'world-stk-1',
            authorName: '橘猫画师',
            headline: '',
            textContent: '发布了表情包《打工人橘猫》',
            tags: [],
            templateKind: 0,
            createdAtMillis: 1_700_000_000_000,
            publishedAtMillis: 1_700_000_000_000,
            imageRefs: [],
            imageCount: 0,
            videoCount: 0,
            voiceCount: 0,
            extendCount: 0,
            recordType: 'extension_publication',
            extensionPublication: {
              extensionId: 'stk-cat-ok',
              artifactKind: 'arkme-sticker-pack',
              version: '1.0.0',
              name: '打工人橘猫',
              description: '职场打工人必备橘猫表情',
              packMode: 'static',
              itemCount: 8,
              iconRef: 'https://cdn.example.com/cat-cover.webp',
              previewRefs: ['https://cdn.example.com/cat-01-thumb.webp'],
              visibility: 'public',
              desktopRequired: false,
              publishedAtMillis: 1_700_000_000_000,
            },
          }],
        }}
        scope="all"
        voiceprintPlayableRefs={new Set()}
        voiceprintRecordRef={undefined}
        onRefresh={() => undefined}
        onSelectScope={() => undefined}
        onOpenComposer={() => undefined}
        onOpenInteractions={() => undefined}
        onToggleVoiceprint={() => undefined}
        onOpenExtension={() => undefined}
      />)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-detail-modal': 'true' })).toHaveLength(0)

    await act(async () => {
      renderer!.root.findByProps({ 'data-world-sticker-pack-open': 'true' }).props.onClick({
        stopPropagation: vi.fn(),
      })
    })

    expect(callArkme).toHaveBeenCalledWith(
      'sticker-packs.detail',
      { pack_id: 'stk-cat-ok', pack_version: '1.0.0' },
      expect.any(AbortSignal),
    )
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['data-arkme-sticker-detail-mode']).toBe('full')
  })

  it('loads and renders bidirectional derivatives below CreationProvenanceCard, navigates on click, and silently degrades on failure', async () => {
    const derivativePackDetail: StickerPackDetailResponse = {
      ...fullPackDetail,
      pack_id: 'stk-deriv-01',
      version: '1.0.0',
      manifest: {
        ...fullPackDetail.manifest!,
        name: '赛博打工橘猫',
      },
    }

    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (params?.pack_id === 'stk-deriv-01') return derivativePackDetail
        return fullPackDetail
      }
      if (operation === 'sticker-packs.derivatives.list') {
        if (params?.parentPackId === 'stk-cat-ok') {
          return {
            parentPackId: 'stk-cat-ok',
            items: [
              {
                pack_id: 'stk-deriv-01',
                version: '1.0.0',
                name: '赛博打工橘猫',
                visibility: 'public',
                status: 'active',
                pack_mode: 'animated',
                sticker_count: 8,
                cover_preview_url: 'https://cdn.example.com/deriv-01-animated.webp',
                preview_thumbs: [
                  {
                    sticker_id: 'd1',
                    is_animated: true,
                    file_asset_uid: 'asset_d1',
                    thumb_url: 'https://cdn.example.com/deriv-01-static-thumb.webp',
                    preview_url: 'https://cdn.example.com/deriv-01-animated.webp',
                  },
                ],
                author: { user_id: 30003, nickname: '赛博画师' },
                subscriber_count: 42,
                is_subscribed: false,
              },
              {
                pack_id: 'stk-deriv-anim-only',
                version: '1.0.0',
                name: '纯动图无首帧',
                visibility: 'public',
                status: 'active',
                pack_mode: 'animated',
                sticker_count: 4,
                cover_preview_url: 'https://cdn.example.com/deriv-anim-only.webp',
                preview_thumbs: [],
                author: { user_id: 30004, nickname: '动效画师' },
                subscriber_count: 5,
                is_subscribed: false,
              },
            ],
            hasMore: false,
            totalCount: 3,
          }
        }
        // Fail for derivative pack to verify silent degradation
        throw new Error('derivatives service temporarily down')
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Section appears with total count (3) and derivative card
    const derivSection = renderer!.root.findByProps({ 'data-arkme-sticker-derivatives-section': 'true' })
    expect(derivSection.props['aria-label']).toBe('基于此灵感创作的表情包（3）')
    const derivCard = renderer!.root.findByProps({ 'data-arkme-sticker-derivative-card': 'stk-deriv-01' })
    const renderedJson = JSON.stringify(renderer!.toJSON())
    expect(renderedJson).toContain('赛博打工橘猫')
    expect(renderedJson).toContain('赛博画师')
    expect(renderedJson).toContain('8 张')
    // Animated derivative prefers static thumb over animated cover_preview_url and never auto-plays
    const derivThumb = renderer!.root.findByProps({ 'data-arkme-sticker-derivative-thumb': 'stk-deriv-01' })
    expect(derivThumb.props.src).toBe('https://cdn.example.com/deriv-01-static-thumb.webp')
    expect(derivThumb.props['data-arkme-sticker-playback']).toBe('paused')
    // Animated derivative with only animated preview (no static thumb) renders paused placeholder instead of loading animated WebP
    const animOnlyThumb = renderer!.root.findByProps({ 'data-arkme-sticker-derivative-thumb': 'stk-deriv-anim-only' })
    expect(animOnlyThumb.props['data-arkme-sticker-paused-placeholder']).toBe('true')
    expect(animOnlyThumb.props['data-arkme-sticker-playback']).toBe('paused')

    // Click derivative card switches detail modal directly to that derivative pack
    await act(async () => {
      derivCard.props.onClick()
    })
    expect(callArkme).toHaveBeenCalledWith(
      'sticker-packs.detail',
      { pack_id: 'stk-deriv-01', pack_version: '1.0.0' },
      expect.any(AbortSignal),
    )
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' }).props['aria-label']).toBe('赛博打工橘猫')
    // Derivatives error silently degrades: no derivatives section and no blocking error alert
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-derivatives-section': 'true' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })

  it('renders ArkmeStickerKeywordSuggestBar with static thumbs + animated badge, triggers onSelect, and tracks dismissedQuery', async () => {
    const onSelect = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeStickerKeywordSuggestBar
        query="摸鱼"
        subscriptions={sampleSubscriptions.items}
        onSelect={onSelect}
      />)
    })

    // Matches animated sticker item_02 ("摸鱼中") from available pack, excludes unpublished & revoked packs
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-keyword-suggest-bar': 'true' })).toBeDefined()
    const suggestBtn = renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-cat-ok:item_02' })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-animated-badge': 'true' })).toBeDefined()
    // Animated sticker stays paused on static thumb (no dense auto-play)
    expect(
      renderer!.root.findByProps({ 'data-arkme-sticker-suggest-image': 'item_02' }).props['data-arkme-sticker-playback'],
    ).toBe('paused')
    expect(
      renderer!.root.findByProps({ 'data-arkme-sticker-suggest-caption': 'true' }).props.children,
    ).toBe('摸鱼中')

    // Clicking candidate fires onSelect with full suggestion metadata
    await act(async () => { suggestBtn.props.onClick() })
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      packId: 'stk-cat-ok',
      packVersion: '1.0.0',
      sticker: expect.objectContaining({ sticker_id: 'item_02', file_asset_uid: 'asset_cat_02' }),
    }))

    // Clicking × dismisses bar for current query
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-suggest-dismiss': 'true' }).props.onClick()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-keyword-suggest-bar': 'true' })).toHaveLength(0)

    // Rerendering with identical query stays dismissed
    await act(async () => {
      renderer!.update(<ArkmeStickerKeywordSuggestBar
        query="摸鱼"
        subscriptions={sampleSubscriptions.items}
        onSelect={onSelect}
      />)
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-keyword-suggest-bar': 'true' })).toHaveLength(0)

    // Changing query re-enables suggestions
    await act(async () => {
      renderer!.update(<ArkmeStickerKeywordSuggestBar
        query="收到"
        subscriptions={sampleSubscriptions.items}
        onSelect={onSelect}
      />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-cat-ok:item_01' })).toBeDefined()
  })

  it('ignores stale out-of-order derivatives responses after switching packs in ArkmeStickerDetailModal', async () => {
    let resolveStaleDerivatives!: (value: unknown) => void
    const staleDerivativesPromise = new Promise(resolve => { resolveStaleDerivatives = resolve })
    const parentPackDetail: StickerPackDetailResponse = {
      ...fullPackDetail,
      pack_id: 'stk-root-01',
      version: '1.0.0',
      manifest: { ...fullPackDetail.manifest!, name: '初代打工猫' },
    }

    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        return params?.pack_id === 'stk-root-01' ? parentPackDetail : fullPackDetail
      }
      if (operation === 'sticker-packs.derivatives.list') {
        if (params?.parentPackId === 'stk-cat-ok') {
          return await staleDerivativesPromise
        }
        return {
          parentPackId: 'stk-root-01',
          items: [{
            pack_id: 'stk-root-child',
            version: '1.0.0',
            name: '初代衍生猫',
            visibility: 'public',
            status: 'active',
            sticker_count: 6,
            preview_thumbs: [],
            author: { user_id: 40004, nickname: '画师乙' },
            subscriber_count: 11,
            is_subscribed: false,
          }],
          hasMore: false,
          totalCount: 1,
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-cat-ok" onClose={() => undefined} />)
    })

    // Switch to parent pack before stk-cat-ok derivatives finish
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-provenance-derived-from': 'stk-root-01' }).findByType('button').props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-derivative-card': 'stk-root-child' })).toBeDefined()

    // Now resolve the stale stk-cat-ok derivatives response
    await act(async () => {
      resolveStaleDerivatives({
        parentPackId: 'stk-cat-ok',
        items: [{
          pack_id: 'stk-stale-ghost',
          version: '1.0.0',
          name: '过期衍生',
          visibility: 'public',
          status: 'active',
          sticker_count: 4,
          preview_thumbs: [],
          subscriber_count: 1,
          is_subscribed: false,
        }],
        hasMore: false,
        totalCount: 1,
      })
      await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-derivative-card': 'stk-stale-ghost' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-derivative-card': 'stk-root-child' })).toBeDefined()
  })
})

describe('P0 UI Closure: 3-tab market modal, Arko launch card, and unified emoji picker', () => {
  it('supports simplified 发现市场 pagination, 已添加 reorder/detail/remove, and 我的创作 auto-reload/badges/pagination/refresh', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    let authorCalls = 0
    const myPackPage1 = {
      items: [
        {
          pack_id: 'stk-mine-draft',
          version: '1.0.0',
          draft_version: '1.1.0',
          draft_review_status: 'pending_review',
          name: '我的公开草稿猫',
          visibility: 'public',
          status: 'active',
          pack_mode: 'mixed',
          sticker_count: 8,
          cover_thumb_url: 'https://cdn.example.com/mine-cover.webp',
          preview_thumbs: [
            {
              sticker_id: 'm1',
              caption: '加油',
              is_animated: true,
              thumb_url: 'https://cdn.example.com/m1-thumb.webp',
              preview_url: 'https://cdn.example.com/m1.webp',
              file_asset_uid: 'asset_m1',
            },
          ],
          subscriber_count: 25,
          is_subscribed: true,
        },
        {
          pack_id: 'stk-mine-priv',
          version: '1.0.0',
          name: '我的私有小狗',
          visibility: 'private',
          status: 'active',
          pack_mode: 'static',
          sticker_count: 4,
          preview_thumbs: [],
          subscriber_count: 1,
          is_subscribed: false,
        },
      ],
      next_cursor: 'cursor-page-2',
      has_more: true,
    }
    const myPackPage2 = {
      items: [
        {
          pack_id: 'stk-mine-p2',
          version: '1.0.0',
          name: '第二页创作',
          visibility: 'private',
          status: 'active',
          pack_mode: 'static',
          sticker_count: 6,
          preview_thumbs: [],
          subscriber_count: 0,
          is_subscribed: false,
        },
      ],
      has_more: false,
    }

    const onLaunchWorkshop = vi.fn()
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.market.list') {
        if (params?.cursor === 'market-page-2') {
          return {
            items: [{
              ...sampleSubscriptions.items[0]!.summary!,
              pack_id: 'stk-market-p2',
              name: '第二页公开包',
            }],
            has_more: false,
          }
        }
        return {
          items: [sampleSubscriptions.items[0]!.summary!],
          next_cursor: 'market-page-2',
          has_more: true,
        }
      }
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return { revision: 9, is_subscribed: params?.action === 'add', subscriber_count: 10 }
      }
      if (operation === 'sticker-packs.author.list') {
        authorCalls += 1
        return params?.cursor === 'cursor-page-2' ? myPackPage2 : myPackPage1
      }
      if (operation === 'sticker-packs.detail') {
        return { ...fullPackDetail, pack_id: String(params?.pack_id ?? 'stk-cat-ok'), is_author: true }
      }
      if (operation === 'sticker-packs.derivatives.list') {
        return { parentPackId: String(params?.parentPackId ?? ''), items: [], hasMore: false, totalCount: 0 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal onClose={() => undefined} onLaunchWorkshop={onLaunchWorkshop} />)
    })

    // Tab counts populate on mount & Discover requests sort='latest' with no filter toolbar
    expect(renderer!.root.findByProps({ 'data-arkme-market-tab': 'subscribed' }).props.children).toBe('已添加 (3)')
    expect(renderer!.root.findByProps({ 'data-arkme-market-tab': 'mine' }).props.children).toBe('我的创作 (2)')
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.market.list', {
      sort: 'latest',
      limit: 20,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findAllByProps({ 'data-arkme-market-style-tag': '像素风' })).toHaveLength(0)

    // Discover pagination ("加载更多") passes sort='latest' + cursor
    await act(async () => {
      renderer!.root.findByProps({ children: '加载更多' }).props.onClick()
    })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.market.list', {
      sort: 'latest',
      cursor: 'market-page-2',
      limit: 20,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-card': 'stk-market-p2' })).toBeDefined()

    // Header CTA ("✨ 我也要做表情包") launches workshop
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-make-mine': 'true' }).props.onClick()
    })
    expect(onLaunchWorkshop).toHaveBeenCalledTimes(1)

    // Switch to 已添加 tab: verify status badges, reorder, detail, and remove
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'subscribed' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-status': 'author_unpublished' }).props.children).toBe('作者已下架')
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-status': 'revoked' }).props.children).toBe('已违规下线')

    // Move first pack down -> reorder mutate with swapped order
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-move-down': 'stk-cat-ok' }).props.onClick()
    })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'reorder',
      ordered_pack_ids: ['stk-unpublished', 'stk-cat-ok', 'stk-revoked'],
    })

    // Move it back up
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-move-up': 'stk-cat-ok' }).props.onClick()
    })
    expect(callArkme).toHaveBeenLastCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'reorder',
      ordered_pack_ids: ['stk-cat-ok', 'stk-unpublished', 'stk-revoked'],
    })

    // Remove a subscribed pack -> updates badge count to (2)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': 'stk-revoked' }).props.onClick()
    })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'remove',
      pack_id: 'stk-revoked',
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': 'stk-revoked' })).toHaveLength(0)

    // Switch to 我的创作 tab: auto-reloads fresh author list, verifies badges, pagination, detail modal open & close refresh
    const authorCallsBeforeSwitch = authorCalls
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'mine' }).props.onClick()
    })
    expect(authorCalls).toBe(authorCallsBeforeSwitch + 1)
    expect(renderer!.root.findByProps({ 'data-arkme-my-pack-visibility': 'public' }).props.children).toBe('已公开')
    expect(renderer!.root.findByProps({ 'data-arkme-my-pack-visibility': 'private' }).props.children).toBe('私有 · 可上架市场')
    expect(renderer!.root.findByProps({ 'data-arkme-my-pack-draft': '1.1.0' }).props.children).toContain('草稿 v1.1.0')

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-my-packs-load-more': 'true' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-my-pack': 'stk-mine-p2' })).toBeDefined()

    // Open detail from 我的创作 and close -> triggers author list refresh
    const callsBeforeDetail = authorCalls
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-my-pack-open': 'stk-mine-draft' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' })).toBeDefined()
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '关闭表情详情' }).props.onClick()
    })
    expect(authorCalls).toBeGreaterThan(callsBeforeDetail)
  })

  it('renders empty states in 已添加 and 我的创作 tabs with working CTAs', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    const onLaunchWorkshop = vi.fn()
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') return { revision: 1, items: [] }
      if (operation === 'sticker-packs.author.list') return { items: [], has_more: false }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="subscribed" onClose={() => undefined} onLaunchWorkshop={onLaunchWorkshop} />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-empty': 'true' })).toBeDefined()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-goto-discover': 'true' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-market-tab': 'discover' }).props['aria-selected']).toBe(true)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'mine' }).props.onClick()
    })
    const createBtn = renderer!.root.findByProps({ 'data-arkme-my-packs-empty-create': 'true' })
    expect(createBtn.props.children).toBe('✨ 创作第一套表情包')
    await act(async () => { createBtn.props.onClick() })
    expect(onLaunchWorkshop).toHaveBeenCalledTimes(1)
  })

  it('does not loop retries when 已添加 tab fails to load and recovers on explicit retry', async () => {
    let subCalls = 0
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') {
        subCalls += 1
        if (subCalls <= 2) throw new Error('subscriptions offline')
        return sampleSubscriptions
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="discover" onClose={() => undefined} />)
    })
    // Silent prefetch on discover failed -> no error banner on discover
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)

    // Switch to 已添加 -> single foreground attempt fails cleanly without looping
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'subscribed' }).props.onClick()
    })
    expect(subCalls).toBe(2)
    expect(renderer!.root.findByProps({ role: 'alert' })).toBeDefined()

    // Explicit retry succeeds
    await act(async () => {
      renderer!.root.findByProps({ role: 'alert' }).findByType('button').props.onClick()
    })
    expect(subCalls).toBe(3)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': 'stk-cat-ok' })).toBeDefined()
  })

  it('renders unified multi-tab ArkmeEmojiPicker in mode="text" with Option B feedback and pack header 详情 ›', async () => {
    const onOpenStickerDetail = vi.fn()
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.detail') return fullPackDetail
      if (operation === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-cat-ok', items: [], hasMore: false, totalCount: 0 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeEmojiPicker
        mode="text"
        stickerPacksEnabled
        disabled={false}
        scopeKey="arko:1"
        onSelect={() => undefined}
        onOpenStickerDetail={onOpenStickerDetail}
      />)
    })

    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'aria-label': '默认表情' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'aria-label': '收藏表情' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' })).toBeDefined()

    // Clicking a pack sticker in non-chat mode shows Option B inline notice and never sends
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-pack-sticker-id': 'item_01' }).props.onClick() })
    expect(callArkme).not.toHaveBeenCalledWith('sticker-packs.send', expect.anything())
    expect(renderer!.root.findByProps({ 'data-arkme-emoji-picker-notice': 'true' }).props.children)
      .toBe(UNSUPPORTED_STICKER_SEND_MESSAGE)

    // Clicking pack header "详情 ›" closes picker and calls onOpenStickerDetail
    const detailBtn = renderer!.root.findByProps({ 'data-arkme-sticker-pack-detail-trigger': 'stk-cat-ok' })
    expect(detailBtn.props.children).toBe('详情 ›')
    await act(async () => { detailBtn.props.onClick() })
    expect(onOpenStickerDetail).toHaveBeenCalledWith('stk-cat-ok', '1.0.0')
    expect(renderer!.root.findAllByProps({ 'data-arkme-emoji-panel': true })).toHaveLength(0)

    // Without custom onOpenStickerDetail, built-in ArkmeStickerDetailModal opens directly
    await act(async () => { renderer!.unmount() })
    renderer = undefined
    await act(async () => {
      renderer = create(<ArkmeEmojiPicker
        mode="text"
        stickerPacksEnabled
        disabled={false}
        scopeKey="world:1"
        onSelect={() => undefined}
      />)
    })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' }).props.onClick() })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-pack-detail-trigger': 'stk-cat-ok' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' })).toBeDefined()

    // Clicking "+" in mode="text" opens ArkmeStickerMarketModal directly
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '关闭表情详情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-modal': 'true' })).toBeDefined()
  })

  it('wires ArkmePublishComposer unified emoji picker to open market and detail modals cleanly', async () => {
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'emoji.recent.list') return []
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.detail') return fullPackDetail
      if (operation === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-cat-ok', items: [], hasMore: false, totalCount: 0 }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmePublishComposer
        value=""
        onChange={() => undefined}
        disabled={false}
        canPublish={false}
        onPublish={() => undefined}
        onAdd={() => undefined}
        identity={<span>我</span>}
        destination="世界"
        accountKey="test:20002"
      />)
    })

    await act(async () => { renderer!.root.findByProps({ 'aria-label': '选择表情' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-pack-tab': 'stk-cat-ok' })).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'data-arkme-sticker-market-trigger': 'true' }).props.onClick() })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-market-modal': 'true' })).toBeDefined()
  })

  it('renders ArkmeStickerPackLaunchCard across viewer/author-private/author-draft/error states and intercepts markdown links', async () => {
    const onOpenDetail = vi.fn()
    let failFirst = true
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        if (failFirst) {
          failFirst = false
          throw new Error('network error')
        }
        if (params?.pack_id === 'stk-draft') {
          return {
            ...fullPackDetail,
            pack_id: 'stk-draft',
            is_author: true,
            visibility: 'public',
            draft_version: '1.1.0',
            draft_review_status: 'none',
          }
        }
        if (params?.pack_id === 'stk-priv') {
          return {
            ...fullPackDetail,
            pack_id: 'stk-priv',
            is_author: true,
            visibility: 'private',
            is_subscribed: false,
          }
        }
        return { ...fullPackDetail, is_author: false, is_subscribed: false }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return { revision: 12, is_subscribed: params?.action === 'add', subscriber_count: 129 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    // 1. Error fallback -> retry -> ready (author private)
    await act(async () => {
      renderer = create(<ArkmeStickerPackLaunchCard packId="stk-priv" packVersion="1.0.0" onOpenDetail={onOpenDetail} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-priv' }).props['data-state']).toBe('error')
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-retry': 'stk-priv' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-priv' }).props['data-state']).toBe('ready')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-priv' }).props.children).toBe('查看详情 / 上架市场')

    // Primary opens detail
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-priv' }).props.onClick()
    })
    expect(onOpenDetail).toHaveBeenCalledWith('stk-priv', '1.0.0')

    // Secondary toggles subscription
    const subBtn = () => renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-priv' })
    expect(subBtn().props.children).toBe('添加到表情栏')
    await act(async () => { subBtn().props.onClick() })
    expect(callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.mutate', {
      action: 'add',
      pack_id: 'stk-priv',
    })
    expect(subBtn().props.children).toBe('已添加')

    // 2. Author draft CTA label
    await act(async () => {
      renderer!.update(<ArkmeStickerPackLaunchCard packId="stk-draft" packVersion="1.1.0" onOpenDetail={onOpenDetail} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-draft' }).props.children).toBe('预览草稿 / 提审')
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-badge': 'draft' }).props.children).toContain('草稿 v1.1.0')

    // 3. Markdown link & bare URL interception via ArkmeMarkdownBody + createStickerPackLinkRenderer
    await act(async () => { renderer!.unmount() })
    renderer = undefined
    const onLinkOpen = vi.fn()
    const linkRenderer = createStickerPackLinkRenderer(onLinkOpen)
    await act(async () => {
      renderer = create(<ArkmeMarkdownBody
        text={'完成啦！[查看橘猫套包](arkme-sticker-pack://open/stk-cat-01?v=1.0.0) 或直接打开 arkme-sticker-pack://open/stk-cat-02'}
        highlightMentions={false}
        renderLink={linkRenderer}
      />)
    })
    // No external <a> navigating away for arkme-sticker-pack:// links
    expect(renderer!.root.findAllByType('a')).toHaveLength(0)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-link': 'stk-cat-01' }).props.onClick({
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      })
    })
    expect(onLinkOpen).toHaveBeenCalledWith('stk-cat-01', '1.0.0')
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-link': 'stk-cat-02' }).props.onClick({
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      })
    })
    expect(onLinkOpen).toHaveBeenCalledWith('stk-cat-02', undefined)
  })

  it('renders native ArkmeStickerPackLaunchCard inside ArkmeArkoThreadPane and opens detail modal on click', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'arko.messages') {
        return {
          items: [{
            messageId: 701,
            sessionId: 9001,
            role: 'assistant',
            text: '表情包做好了！[立即查看](arkme-sticker-pack://open/stk-cat-ok?v=1.0.0)',
            reasoning: '',
            status: 1,
            createdAtMillis: 1795675200000,
            createdRecordUids: [],
          }],
        }
      }
      if (operation === 'sticker-packs.detail') return fullPackDetail
      if (operation === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-cat-ok', items: [], hasMore: false, totalCount: 0 }
      if (operation === 'arko.workrooms.list' || operation === 'arko.conversations') return { items: [], hasMore: false }
      return {}
    })

    await act(async () => {
      renderer = create(<ArkmeArkoThreadPane sessionId={9001} title="表情包工坊" embeddedSplit />)
    })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' })).toBeDefined()
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-cat-ok' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-detail-modal': 'true' })).toBeDefined()
  })

  it('preserves interleaved concurrent removes and blocks reorder while removing in 已添加 tab (Codex F2 regression)', async () => {
    let resolveRemoveA!: (value: unknown) => void
    let resolveRemoveB!: (value: unknown) => void
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
      if (operation === 'sticker-packs.subscriptions.mutate' && params?.action === 'remove') {
        if (params.pack_id === 'stk-cat-ok') {
          return await new Promise(resolve => { resolveRemoveA = resolve })
        }
        if (params.pack_id === 'stk-unpublished') {
          return await new Promise(resolve => { resolveRemoveB = resolve })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="subscribed" onClose={() => undefined} />)
    })

    // Start removing pack A, then concurrently start removing pack B before A completes
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': 'stk-cat-ok' }).props.onClick()
    })
    // Reorder buttons must be disabled while any remove is in-flight
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-move-up': 'stk-revoked' }).props.disabled).toBe(true)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': 'stk-unpublished' }).props.onClick()
    })

    const revBefore = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    // Resolve A first, then B (interleaved completion)
    await act(async () => {
      resolveRemoveA({ revision: 11, is_subscribed: false, subscriber_count: 87 })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': 'stk-cat-ok' })).toHaveLength(0)

    await act(async () => {
      resolveRemoveB({ revision: 12, is_subscribed: false, subscriber_count: 11 })
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': 'stk-unpublished' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': 'stk-revoked' })).toHaveLength(1)
    expect(arkmeStickerPackStore.getSnapshot().subscriptionsRevision).toBe(revBefore + 2)
  })

  it('keeps concurrent launch-card subscribe mutations consistent across sibling notifications (Codex F3 regression)', async () => {
    let resolveSubA!: (value: unknown) => void
    let resolveSubB!: (value: unknown) => void
    const subscribedOnServer = new Set<string>()
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.detail') {
        const id = String(params?.pack_id ?? '')
        return {
          ...fullPackDetail,
          pack_id: id,
          is_subscribed: subscribedOnServer.has(id),
        }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        const id = String(params?.pack_id ?? '')
        if (id === 'stk-card-a') {
          return await new Promise(resolve => { resolveSubA = resolve })
        }
        if (id === 'stk-card-b') {
          return await new Promise(resolve => { resolveSubB = resolve })
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<>
        <ArkmeStickerPackLaunchCard packId="stk-card-a" onOpenDetail={() => undefined} />
        <ArkmeStickerPackLaunchCard packId="stk-card-b" onOpenDetail={() => undefined} />
      </>)
    })

    // Click subscribe on both cards concurrently
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-card-a' }).props.onClick()
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-card-b' }).props.onClick()
    })

    // A completes first and broadcasts subscriptionsRevision while B is still in-flight
    subscribedOnServer.add('stk-card-a')
    await act(async () => {
      resolveSubA({ revision: 21, is_subscribed: true, subscriber_count: 129 })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-card-a' }).props.children).toBe('已添加')

    const revAfterA = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    // Now B completes: must NOT be dropped and must update B to 已添加 & notify store
    subscribedOnServer.add('stk-card-b')
    await act(async () => {
      resolveSubB({ revision: 22, is_subscribed: true, subscriber_count: 130 })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-card-b' }).props.children).toBe('已添加')
    expect(arkmeStickerPackStore.getSnapshot().subscriptionsRevision).toBe(revAfterA + 1)
  })

  it('transitions to error with retry if initial launch-card load is superseded by a failing background refresh (Codex F4 regression)', async () => {
    let callCount = 0
    let rejectReplacement!: (error: Error) => void
    callArkme.mockImplementation(async (operation: string, _params?: unknown, signal?: AbortSignal) => {
      if (operation !== 'sticker-packs.detail') throw new Error(`unexpected operation: ${operation}`)
      callCount += 1
      if (callCount === 1) {
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }
      if (callCount === 2) {
        return await new Promise((_resolve, reject) => { rejectReplacement = reject })
      }
      return fullPackDetail
    })

    await act(async () => {
      renderer = create(<ArkmeStickerPackLaunchCard packId="stk-cat-ok" onOpenDetail={() => undefined} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' }).props['data-state']).toBe('loading')

    // Trigger external subscriptions notification before first detail load resolves
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
    })
    // Replacement fetch fails -> must transition cleanly to error state with retry button
    await act(async () => {
      rejectReplacement(new Error('backend temporary failure'))
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' }).props['data-state']).toBe('error')

    // Clicking retry recovers cleanly
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-retry': 'stk-cat-ok' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' }).props['data-state']).toBe('ready')
  })

  it('clears subscribedLoading when removing the last item aborts an in-flight refresh (Codex R2-F1 regression)', async () => {
    let subCalls = 0
    const singleSub = {
      revision: 1,
      items: [sampleSubscriptions.items[0]!],
    }
    callArkme.mockImplementation(async (operation: string, _params?: unknown, signal?: AbortSignal) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') {
        subCalls += 1
        if (subCalls === 1) return singleSub
        // Second call (triggered by external subscriptionsRevision) stays pending until aborted
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return { revision: 2, is_subscribed: false, subscriber_count: 87 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="subscribed" onClose={() => undefined} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': 'stk-cat-ok' })).toBeDefined()

    // External notification kicks off a foreground refresh (sets subscribedLoading = true)
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
    })

    // While that refresh is still in-flight, remove the last remaining item
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': 'stk-cat-ok' }).props.onClick()
    })

    // Must render empty state cleanly — NOT stuck on loading spinner
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-empty': 'true' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
  })

  it('replays skipped subscription sync after a failed mutate on a duplicate launch card (Codex R2-F2 regression)', async () => {
    let resolveCardA!: (value: unknown) => void
    let rejectCardB!: (error: Error) => void
    let mutateCalls = 0
    let serverSubscribed = false
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') {
        return { ...fullPackDetail, pack_id: 'stk-dup', is_subscribed: serverSubscribed }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        mutateCalls += 1
        if (mutateCalls === 1) return await new Promise(resolve => { resolveCardA = resolve })
        return await new Promise((_resolve, reject) => { rejectCardB = reject })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<>
        <ArkmeStickerPackLaunchCard packId="stk-dup" onOpenDetail={() => undefined} />
        <ArkmeStickerPackLaunchCard packId="stk-dup" onOpenDetail={() => undefined} />
      </>)
    })

    const subBtns = () => renderer!.root.findAllByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-dup' })
    expect(subBtns()).toHaveLength(2)

    // Both cards initiate subscribe concurrently
    await act(async () => {
      subBtns()[0]!.props.onClick()
      subBtns()[1]!.props.onClick()
    })

    // Card A succeeds first & broadcasts while Card B is still busy
    serverSubscribed = true
    await act(async () => {
      resolveCardA({ revision: 30, is_subscribed: true, subscriber_count: 129 })
      await Promise.resolve()
    })
    expect(subBtns()[0]!.props.children).toBe('已添加')

    // Card B fails -> must replay skipped sync and catch up to serverSubscribed === true
    await act(async () => {
      rejectCardB(new Error('duplicate subscribe conflict'))
      await Promise.resolve()
    })
    expect(subBtns()[1]!.props.children).toBe('已添加')
  })

  it('replays aborted external subscription refresh after local remove finishes (Codex R3-F1 regression)', async () => {
    let subCalls = 0
    const packA = sampleSubscriptions.items[0]!
    const packB = sampleSubscriptions.items[1]!
    callArkme.mockImplementation(async (operation: string, _params?: unknown, signal?: AbortSignal) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') {
        subCalls += 1
        if (subCalls === 1) return { revision: 1, items: [packA] }
        if (subCalls === 2) {
          // External refresh triggered when B is added externally; stays pending until local remove A aborts it
          return await new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
          })
        }
        // Final replay fetch after A removed returns { packB }
        return { revision: 3, items: [packB] }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return { revision: 3, is_subscribed: false, subscriber_count: 87 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="subscribed" onClose={() => undefined} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': packA.pack_id })).toBeDefined()

    // External add of B triggers refresh #2 (pending)
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
    })

    // Local remove of A aborts refresh #2; after remove commits, modal MUST replay refresh #3 to include B
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packA.pack_id }).props.onClick()
    })
    expect(subCalls).toBe(3)
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': packA.pack_id })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': packB.pack_id })).toBeDefined()
  })

  it('replays external removal received while an earlier add response is delayed on launch card (Codex R3-F2 regression)', async () => {
    let resolveDelayedAdd!: (value: unknown) => void
    let serverSubscribed = false
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') {
        return { ...fullPackDetail, pack_id: 'stk-race', is_subscribed: serverSubscribed }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return await new Promise(resolve => { resolveDelayedAdd = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerPackLaunchCard packId="stk-race" onOpenDetail={() => undefined} />)
    })
    const subBtn = () => renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-race' })
    expect(subBtn().props.children).toBe('添加到表情栏')

    // Start delayed add from the card
    await act(async () => { subBtn().props.onClick() })

    // Meanwhile, detail modal completes a newer removal on the server and broadcasts
    serverSubscribed = false
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
    })

    // Now the earlier delayed add response arrives; card MUST replay sync in finally and converge to server state (false)
    await act(async () => {
      resolveDelayedAdd({ revision: 40, is_subscribed: true, subscriber_count: 129 })
      await Promise.resolve()
    })
    expect(subBtn().props.children).toBe('添加到表情栏')
  })

  it('replays sync when detail modal re-adds a pack while an earlier remove response is still delayed (Codex R4-F1 regression)', async () => {
    let resolveDelayedRemove!: (value: unknown) => void
    const packA = sampleSubscriptions.items[0]!
    let serverHasA = true
    let subListCalls = 0
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (operation === 'sticker-packs.subscriptions.list') {
        subListCalls += 1
        return { revision: subListCalls, items: serverHasA ? [packA] : [] }
      }
      if (operation === 'sticker-packs.detail') {
        return { ...fullPackDetail, pack_id: packA.pack_id, is_subscribed: serverHasA }
      }
      if (operation === 'sticker-packs.derivatives.list') {
        return { parentPackId: packA.pack_id, items: [], hasMore: false, totalCount: 0 }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        if (params?.action === 'remove') {
          serverHasA = false
          return await new Promise(resolve => { resolveDelayedRemove = resolve })
        }
        if (params?.action === 'add') {
          serverHasA = true
          return { revision: 51, is_subscribed: true, subscriber_count: 88 }
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="subscribed" onClose={() => undefined} />)
    })
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': packA.pack_id })).toBeDefined()

    // 1. Start delayed remove of A from 已添加 tab
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packA.pack_id }).props.onClick()
    })

    // 2. While remove is still in-flight, user opens A's detail modal and re-adds A (triggers onSubscriptionChanged)
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-detail': packA.pack_id }).props.onClick()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-subscribe-btn': 'true' }).props.onClick()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '关闭表情详情' }).props.onClick()
    })

    // 3. Delayed earlier remove response arrives -> modal MUST replay refresh and restore A from server truth
    await act(async () => {
      resolveDelayedRemove({ revision: 50, is_subscribed: false, subscriber_count: 87 })
      await Promise.resolve()
    })
    expect(subListCalls).toBeGreaterThanOrEqual(2)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-pack': packA.pack_id })).toBeDefined()
  })

  it('replays sync when an author-revision refresh runs during a delayed subscribe response on launch card (Codex R4-F2 regression)', async () => {
    let resolveDelayedAdd!: (value: unknown) => void
    let serverSubscribed = false
    let detailCalls = 0
    callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'sticker-packs.detail') {
        detailCalls += 1
        return { ...fullPackDetail, pack_id: 'stk-author-race', is_subscribed: serverSubscribed }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        return await new Promise(resolve => { resolveDelayedAdd = resolve })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerPackLaunchCard packId="stk-author-race" onOpenDetail={() => undefined} />)
    })
    const subBtn = () => renderer!.root.findByProps({ 'data-arkme-sticker-launch-subscribe': 'stk-author-race' })
    expect(subBtn().props.children).toBe('添加到表情栏')

    // 1. Start delayed add from the card
    await act(async () => { subBtn().props.onClick() })

    // 2. External removal + visibility.update broadcasts both subscriptionsRevision and authorPacksRevision,
    // triggering a mid-flight detail refresh that reads serverSubscribed === false
    serverSubscribed = false
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
      arkmeStickerPackStore.notifyAuthorPacksChanged()
    })
    expect(detailCalls).toBe(2)

    // 3. Delayed add response arrives -> must NOT leave card stuck at 已添加; must replay detail refresh
    await act(async () => {
      resolveDelayedAdd({ revision: 60, is_subscribed: true, subscriber_count: 129 })
      await Promise.resolve()
    })
    expect(detailCalls).toBe(3)
    expect(subBtn().props.children).toBe('添加到表情栏')
  })
})

describe('P1 UX Closure: Workshop Job Live Progress Card, Auto-Transition, Deduplication & Market Auto-Refresh', () => {
  it('polls workshop job every 3s -> renders progress & 4-col static thumbs -> transitions to ArkmeStickerPackLaunchCard & notifies store/market', async () => {
    vi.useFakeTimers()
    try {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
      let pollCount = 0
      let authorListCalls = 0
      const onOpenDetail = vi.fn()

      callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
        if (operation === 'sticker-workshop.jobs.query') {
          expect(params).toEqual({ job_uid: 'swj_live_01' })
          pollCount += 1
          if (pollCount === 1) {
            return {
              job_uid: 'swj_live_01',
              pack_name: '打工人橘猫',
              status: 'running',
              pack_mode: 'static',
              publish_status: 'none',
              has_pending_regenerations: false,
              is_preview_draft: false,
              items: [
                { sticker_id: 's1', sort_order: 0, caption: '收到', status: 'ready', thumb_url: 'https://cdn.example.com/s1.webp' },
                { sticker_id: 's2', sort_order: 1, caption: '摸鱼中', status: 'ready', thumb_url: 'https://cdn.example.com/s2.webp' },
              ],
            }
          }
          if (pollCount === 2) {
            return {
              job_uid: 'swj_live_01',
              pack_name: '打工人橘猫',
              status: 'ready',
              pack_mode: 'static',
              publish_status: 'publishing',
              has_pending_regenerations: false,
              is_preview_draft: false,
              items: [
                { sticker_id: 's1', sort_order: 0, caption: '收到', status: 'ready', thumb_url: 'https://cdn.example.com/s1.webp' },
                { sticker_id: 's2', sort_order: 1, caption: '摸鱼中', status: 'ready', thumb_url: 'https://cdn.example.com/s2.webp' },
              ],
            }
          }
          return {
            job_uid: 'swj_live_01',
            pack_name: '打工人橘猫',
            status: 'ready',
            pack_mode: 'static',
            pack_id: 'stk-cat-ok',
            published_version: '1.0.0',
            publish_status: 'succeeded',
            has_pending_regenerations: false,
            is_preview_draft: false,
            items: [],
          }
        }
        if (operation === 'sticker-packs.detail') return fullPackDetail
        if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
        if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
        if (operation === 'sticker-packs.author.list') {
          authorListCalls += 1
          return { items: [], has_more: false }
        }
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer = create(<>
          <ArkmeStickerMarketModal initialTab="mine" onClose={() => undefined} />
          <ArkmeStickerWorkshopJobCard
            jobId="swj_live_01"
            label="打工人橘猫"
            expectedCount={8}
            onOpenDetail={onOpenDetail}
          />
        </>)
      })

      // Poll 1: in-progress with 2/8 progress and 2 static preview thumbnails
      expect(pollCount).toBe(1)
      expect(authorListCalls).toBe(1)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_live_01' }).props['data-state']).toBe('in_progress')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-title': 'true' }).props.children).toBe('✨ 正在制作 · 打工人橘猫')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-progress': 'swj_live_01' }).props.children).toBe('已完成 2/8 张')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-thumb-id': 's1' }).props.src).toBe('https://cdn.example.com/s1.webp')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-thumb-id': 's2' }).props.src).toBe('https://cdn.example.com/s2.webp')

      // Advance 3s -> Poll 2: publishing state
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(pollCount).toBe(2)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_live_01' }).props['data-state']).toBe('publishing')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-progress': 'swj_live_01' }).props.children).toBe('生成完成，正在写入「我的创作」…')

      // Advance 3s -> Poll 3: publish-ready -> auto-transitions in-place to ArkmeStickerPackLaunchCard & refreshes open market modal
      const prevSubRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(pollCount).toBe(3)
      expect(arkmeStickerPackStore.getSnapshot().subscriptionsRevision).toBe(prevSubRev + 1)
      expect(authorListCalls).toBe(2)
      expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_live_01' })).toHaveLength(0)
      expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' }).props['data-state']).toBe('ready')

      // Polling stopped permanently after publish-ready
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12000)
      })
      expect(pollCount).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles failed/canceled workshop jobs by stopping polling and supports bounded error retry + manual retry', async () => {
    vi.useFakeTimers()
    try {
      let failedPolls = 0
      callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
        if (operation !== 'sticker-workshop.jobs.query') throw new Error(`unexpected operation: ${operation}`)
        if (params?.job_uid === 'swj_fail') {
          failedPolls += 1
          return {
            job_uid: 'swj_fail',
            pack_name: '失败测试包',
            status: 'failed',
            error_message: '图像生成额度不足',
            items: [],
          }
        }
        if (params?.job_uid === 'swj_cancel') {
          return {
            job_uid: 'swj_cancel',
            pack_name: '取消测试包',
            status: 'canceled',
            items: [],
          }
        }
        throw new Error('网络抖动')
      })

      // 1. Failed state stops polling
      await act(async () => {
        renderer = create(<ArkmeStickerWorkshopJobCard jobId="swj_fail" onOpenDetail={() => undefined} />)
      })
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_fail' }).props['data-state']).toBe('failed')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-error': 'true' }).props.children).toBe('图像生成额度不足')
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
      expect(failedPolls).toBe(1)

      // 2. Canceled state
      await act(async () => {
        renderer!.update(<ArkmeStickerWorkshopJobCard jobId="swj_cancel" onOpenDetail={() => undefined} />)
      })
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_cancel' }).props['data-state']).toBe('canceled')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-status': 'canceled' }).props.children).toBe('已取消')

      // 3. Bounded network retries -> error state -> manual retry recovers
      let flakyCalls = 0
      callArkme.mockImplementation(async (operation: string) => {
        if (operation === 'sticker-workshop.jobs.query') {
          flakyCalls += 1
          if (flakyCalls <= 2) throw new Error('上游暂时不可用')
          return {
            job_uid: 'swj_flaky',
            pack_name: '重试恢复包',
            status: 'running',
            items: [{ sticker_id: 'f1', sort_order: 0, status: 'ready', thumb_url: 'https://cdn.example.com/f1.webp' }],
          }
        }
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer!.update(<ArkmeStickerWorkshopJobCard
          jobId="swj_flaky"
          expectedCount={4}
          maxConsecutiveErrors={2}
          onOpenDetail={() => undefined}
        />)
      })
      expect(flakyCalls).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(flakyCalls).toBe(2)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_flaky' }).props['data-state']).toBe('error')
      // Stopped auto-polling after hitting bound
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
      expect(flakyCalls).toBe(2)

      // Manual retry button resumes & recovers
      await act(async () => {
        renderer!.root.findByProps({ 'data-arkme-workshop-job-retry': 'swj_flaky' }).props.onClick()
      })
      expect(flakyCalls).toBe(3)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_flaky' }).props['data-state']).toBe('in_progress')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-progress': 'swj_flaky' }).props.children).toBe('已完成 1/4 张')
    } finally {
      vi.useRealTimers()
    }
  })

  it('strips raw arkme://sticker-workshop/job markers in ArkmeMarkdownBody and deduplicates against explicit launch cards in ArkmeArkoThreadPane', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })

    // 1. ArkmeMarkdownBody strips both markdown link and bare job markers cleanly
    await act(async () => {
      renderer = create(<ArkmeMarkdownBody
        text={'正在制作啦！\n\n[打工人橘猫](arkme://sticker-workshop/job/swj_strip_1?count=8)\narkme://sticker-workshop/job/swj_strip_2'}
        highlightMentions={false}
      />)
    })
    const renderedMd = JSON.stringify(renderer!.toJSON())
    expect(renderedMd).toContain('正在制作啦！')
    expect(renderedMd).not.toContain('arkme://sticker-workshop/job/')
    expect(renderer!.root.findAllByType('a')).toHaveLength(0)

    await act(async () => { renderer!.unmount() })
    renderer = undefined

    // 2. ArkmeArkoThreadPane deduplicates a publish-ready job card whose pack_id matches an explicit launch card in the same message
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'arko.messages') {
        return {
          items: [
            {
              messageId: 801,
              sessionId: 9002,
              role: 'assistant',
              text: '制作完成！\n[进度](arkme://sticker-workshop/job/swj_dedup?count=8)\n[打工人橘猫](arkme-sticker-pack://open/stk-cat-ok?v=1.0.0)',
              reasoning: '',
              status: 1,
              createdAtMillis: 1795675200000,
              createdRecordUids: [],
            },
            {
              messageId: 802,
              sessionId: 9002,
              role: 'assistant',
              text: '[仅进度标记](arkme://sticker-workshop/job/swj_only?count=4)',
              reasoning: '',
              status: 1,
              createdAtMillis: 1795675201000,
              createdRecordUids: [],
            },
          ],
        }
      }
      if (operation === 'sticker-workshop.jobs.query') {
        if (params?.job_uid === 'swj_dedup') {
          return {
            job_uid: 'swj_dedup',
            pack_name: '打工人橘猫',
            status: 'ready',
            pack_mode: 'static',
            pack_id: 'stk-cat-ok',
            published_version: '1.0.0',
            publish_status: 'succeeded',
            has_pending_regenerations: false,
            is_preview_draft: false,
            items: [],
          }
        }
        return {
          job_uid: 'swj_only',
          pack_name: '软萌小兔',
          status: 'running',
          pack_mode: 'static',
          publish_status: 'none',
          items: [],
        }
      }
      if (operation === 'sticker-packs.detail') return fullPackDetail
      if (operation === 'arko.workrooms.list' || operation === 'arko.conversations') return { items: [], hasMore: false }
      return {}
    })

    await act(async () => {
      renderer = create(<ArkmeArkoThreadPane sessionId={9002} title="表情包工坊" embeddedSplit />)
    })

    // Only ONE launch card for stk-cat-ok (job card deduplicated cleanly)
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_dedup' })).toHaveLength(0)
    // Marker-only message renders live job card without an empty assistant bubble
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_only' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-bubble-role': 'assistant' })).toHaveLength(1)
  })

  it('refreshes open ArkmeStickerMarketModal immediately upon external workshop job completion window event', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    let authorCalls = 0
    const listeners = new Map<string, Set<(event: Event) => void>>()
    const fakeWindow = {
      addEventListener: vi.fn((name: string, fn: (event: Event) => void) => {
        const set = listeners.get(name) ?? new Set()
        set.add(fn)
        listeners.set(name, set)
      }),
      removeEventListener: vi.fn((name: string, fn: (event: Event) => void) => {
        listeners.get(name)?.delete(fn)
      }),
      dispatchEvent: vi.fn((event: Event) => {
        for (const fn of listeners.get(event.type) ?? []) fn(event)
        return true
      }),
    }
    vi.stubGlobal('window', fakeWindow)
    try {
      callArkme.mockImplementation(async (operation: string) => {
        if (operation === 'sticker-packs.market.list') return { items: [], has_more: false }
        if (operation === 'sticker-packs.subscriptions.list') return sampleSubscriptions
        if (operation === 'sticker-packs.author.list') {
          authorCalls += 1
          return { items: [], has_more: false }
        }
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer = create(<ArkmeStickerMarketModal initialTab="mine" onClose={() => undefined} />)
      })
      expect(authorCalls).toBe(1)

      await act(async () => {
        fakeWindow.dispatchEvent({ type: ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT, detail: { jobUid: 'swj_ext', packId: 'stk-ext' } } as unknown as Event)
      })
      expect(authorCalls).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('pauses ArkmeStickerWorkshopJobCard polling while document is hidden and resumes immediately when visible', async () => {
    vi.useFakeTimers()
    const docListeners = new Map<string, Set<() => void>>()
    const fakeDocument = {
      visibilityState: 'hidden' as DocumentVisibilityState,
      addEventListener: vi.fn((name: string, fn: () => void) => {
        const set = docListeners.get(name) ?? new Set()
        set.add(fn)
        docListeners.set(name, set)
      }),
      removeEventListener: vi.fn((name: string, fn: () => void) => {
        docListeners.get(name)?.delete(fn)
      }),
    }
    vi.stubGlobal('document', fakeDocument)
    try {
      let pollCalls = 0
      callArkme.mockImplementation(async (operation: string) => {
        if (operation === 'sticker-workshop.jobs.query') {
          pollCalls += 1
          return {
            job_uid: 'swj_vis_01',
            pack_name: '可见性测试包',
            status: 'running',
            items: [],
          }
        }
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer = create(<ArkmeStickerWorkshopJobCard jobId="swj_vis_01" expectedCount={4} onOpenDetail={() => undefined} />)
      })
      // Hidden on mount -> zero polls even as time advances
      await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
      expect(pollCalls).toBe(0)

      // Become visible -> immediately polls once and resumes 3s schedule
      fakeDocument.visibilityState = 'visible'
      await act(async () => {
        for (const fn of docListeners.get('visibilitychange') ?? []) fn()
      })
      expect(pollCalls).toBe(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(pollCalls).toBe(2)

      // Become hidden again -> cancels scheduled poll
      fakeDocument.visibilityState = 'hidden'
      await act(async () => {
        for (const fn of docListeners.get('visibilitychange') ?? []) fn()
        await vi.advanceTimersByTimeAsync(9000)
      })
      expect(pollCalls).toBe(2)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('stops polling and shows partial_failed state for unpublishable partial_ready jobs (<4 stickers), while continuing publishable edit jobs (Codex R1-F2 regression)', async () => {
    vi.useFakeTimers()
    try {
      let unpublishablePolls = 0
      let editPolls = 0
      callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
        if (operation === 'sticker-workshop.jobs.query') {
          if (params?.job_uid === 'swj_partial_2of8') {
            unpublishablePolls += 1
            return {
              job_uid: 'swj_partial_2of8',
              pack_name: '仅成功两张包',
              status: 'partial_ready',
              pack_mode: 'static',
              publish_status: '',
              has_pending_regenerations: false,
              is_preview_draft: false,
              failed_count: 6,
              items: [
                { sticker_id: 's1', sort_order: 0, caption: '收到', status: 'ready', thumb_url: 'https://cdn.example.com/p1.webp' },
                { sticker_id: 's2', sort_order: 1, caption: '摸鱼', status: 'ready', thumb_url: 'https://cdn.example.com/p2.webp' },
                { sticker_id: 's3', sort_order: 2, status: 'failed' },
                { sticker_id: 's4', sort_order: 3, status: 'failed' },
                { sticker_id: 's5', sort_order: 4, status: 'failed' },
                { sticker_id: 's6', sort_order: 5, status: 'failed' },
                { sticker_id: 's7', sort_order: 6, status: 'failed' },
                { sticker_id: 's8', sort_order: 7, status: 'failed' },
              ],
            }
          }
          if (params?.job_uid === 'swj_edit_publishable') {
            editPolls += 1
            if (editPolls === 1) {
              return {
                job_uid: 'swj_edit_publishable',
                pack_name: '已有套包补画',
                status: 'partial_ready',
                pack_id: 'stk-cat-ok',
                publish_status: 'publishing',
                has_pending_regenerations: false,
                is_preview_draft: false,
                failed_count: 2,
                base_items: [
                  { sticker_id: 'b1', status: 'ready' },
                  { sticker_id: 'b2', status: 'ready' },
                  { sticker_id: 'b3', status: 'ready' },
                  { sticker_id: 'b4', status: 'ready' },
                ],
                items: [
                  { sticker_id: 'n1', sort_order: 0, status: 'ready', thumb_url: 'https://cdn.example.com/n1.webp' },
                  { sticker_id: 'n2', sort_order: 1, status: 'failed' },
                ],
              }
            }
            return {
              job_uid: 'swj_edit_publishable',
              pack_name: '已有套包补画',
              status: 'partial_ready',
              pack_id: 'stk-cat-ok',
              published_version: '1.1.0',
              publish_status: 'succeeded',
              has_pending_regenerations: false,
              is_preview_draft: false,
              items: [],
            }
          }
        }
        if (operation === 'sticker-packs.detail') return fullPackDetail
        throw new Error(`unexpected operation: ${operation}`)
      })

      // 1. New pack partial_ready with only 2/8 ready -> stops polling immediately and renders partial_failed
      await act(async () => {
        renderer = create(<ArkmeStickerWorkshopJobCard jobId="swj_partial_2of8" expectedCount={8} onOpenDetail={() => undefined} />)
      })
      expect(unpublishablePolls).toBe(1)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_partial_2of8' }).props['data-state']).toBe('partial_failed')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-status': 'partial_failed' }).props.children).toBe('部分失败')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-error': 'true' }).props.children).toContain('2/8')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-error': 'true' }).props.children).toContain('4')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-thumb-id': 's1' }).props.src).toBe('https://cdn.example.com/p1.webp')
      await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
      expect(unpublishablePolls).toBe(1)

      // 2. Existing pack edit with base_items(4) + 1 ready + publish_status='publishing' -> keeps polling and transitions cleanly
      await act(async () => {
        renderer!.update(<ArkmeStickerWorkshopJobCard jobId="swj_edit_publishable" onOpenDetail={() => undefined} />)
      })
      expect(editPolls).toBe(1)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_edit_publishable' }).props['data-state']).toBe('publishing')
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(editPolls).toBe(2)
      expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' })).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps >4 workshop jobs accessible via expand button in ArkmeArkoThreadPane without losing stripped markers (Codex R1-F3 regression)', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    const queriedIds: string[] = []
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'arko.messages') {
        return {
          items: [{
            messageId: 805,
            sessionId: 9003,
            role: 'assistant',
            text: [
              '已同时发起 5 个表情包制作任务：',
              '[任务1](arkme://sticker-workshop/job/swj_many_1?count=4)',
              '[任务2](arkme://sticker-workshop/job/swj_many_2?count=4)',
              '[任务3](arkme://sticker-workshop/job/swj_many_3?count=4)',
              '[任务4](arkme://sticker-workshop/job/swj_many_4?count=4)',
              '[任务5](arkme://sticker-workshop/job/swj_many_5?count=4)',
            ].join('\n'),
            reasoning: '',
            status: 1,
            createdAtMillis: 1795675200000,
            createdRecordUids: [],
          }],
        }
      }
      if (operation === 'sticker-workshop.jobs.query') {
        const id = String(params?.job_uid ?? '')
        queriedIds.push(id)
        return { job_uid: id, pack_name: `套包-${id}`, status: 'running', items: [] }
      }
      if (operation === 'arko.workrooms.list' || operation === 'arko.conversations') return { items: [], hasMore: false }
      return {}
    })

    await act(async () => {
      renderer = create(<ArkmeArkoThreadPane sessionId={9003} title="多任务工坊" embeddedSplit />)
    })

    // First 4 rendered immediately; 5th gated behind expand button
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_many_1' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_many_4' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_many_5' })).toHaveLength(0)
    expect(queriedIds).not.toContain('swj_many_5')
    const expandBtn = renderer!.root.findByProps({ 'data-arkme-workshop-jobs-expand': 'true' })
    expect(expandBtn.props.children).toBe('展开其余 1 个制作任务')

    await act(async () => {
      expandBtn.props.onClick({ stopPropagation: () => undefined })
    })
    expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_many_5' })).toBeDefined()
    expect(queriedIds).toContain('swj_many_5')
  })

  it('upgrades explicit launch card to newly published version when edit job completes in the same message (Codex R2-F1 regression)', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    const detailRequests: Array<{ pack_id: string; pack_version?: string }> = []
    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'arko.messages') {
        return {
          items: [{
            messageId: 808,
            sessionId: 9004,
            role: 'assistant',
            text: [
              '正在基于旧版补画草稿：',
              '[旧版套包](arkme-sticker-pack://open/stk-cat-ok?v=1.0.0)',
              '[补画任务](arkme://sticker-workshop/job/swj_upgrade_draft?count=4)',
            ].join('\n'),
            reasoning: '',
            status: 1,
            createdAtMillis: 1795675200000,
            createdRecordUids: [],
          }],
        }
      }
      if (operation === 'sticker-workshop.jobs.query') {
        return {
          job_uid: 'swj_upgrade_draft',
          pack_name: '打工人橘猫',
          status: 'ready',
          pack_id: 'stk-cat-ok',
          published_version: '1.1.0-draft.1',
          publish_status: 'succeeded',
          has_pending_regenerations: false,
          is_preview_draft: false,
          items: [],
        }
      }
      if (operation === 'sticker-packs.detail') {
        const version = typeof params?.pack_version === 'string' ? params.pack_version : undefined
        detailRequests.push({
          pack_id: String(params?.pack_id ?? ''),
          ...(version === undefined ? {} : { pack_version: version }),
        })
        return {
          ...fullPackDetail,
          is_author: true,
          version: version ?? '1.0.0',
          ...(version === '1.1.0-draft.1' ? { draft_version: '1.1.0-draft.1', draft_review_status: 'none' } : {}),
        }
      }
      if (operation === 'sticker-packs.derivatives.list') {
        return { parentPackId: 'stk-cat-ok', items: [], hasMore: false, totalCount: 0 }
      }
      if (operation === 'arko.workrooms.list' || operation === 'arko.conversations') return { items: [], hasMore: false }
      return {}
    })

    await act(async () => {
      renderer = create(<ArkmeArkoThreadPane sessionId={9004} title="编辑草稿工坊" embeddedSplit />)
    })

    // Single deduplicated launch card upgraded to the new published draft version
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-workshop-job-card': 'swj_upgrade_draft' })).toHaveLength(0)
    expect(detailRequests).toContainEqual({ pack_id: 'stk-cat-ok', pack_version: '1.1.0-draft.1' })

    // Clicking primary opens detail modal targeting the NEW version 1.1.0-draft.1
    detailRequests.length = 0
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-cat-ok' }).props.onClick()
    })
    expect(detailRequests).toContainEqual({ pack_id: 'stk-cat-ok', pack_version: '1.1.0-draft.1' })
  })

  it('shows publishing state when backend returns publish_status="pending" together with has_pending_regenerations=true (Codex R2-F2 regression)', async () => {
    vi.useFakeTimers()
    try {
      let polls = 0
      callArkme.mockImplementation(async (operation: string) => {
        if (operation === 'sticker-workshop.jobs.query') {
          polls += 1
          if (polls === 1) {
            return {
              job_uid: 'swj_pending_flag',
              pack_name: '真实后端待写入包',
              status: 'ready',
              pack_mode: 'static',
              publish_status: 'pending',
              has_pending_regenerations: true,
              is_preview_draft: false,
              items: [
                { sticker_id: 'p1', sort_order: 0, status: 'ready', thumb_url: 'https://cdn.example.com/p1.webp' },
              ],
            }
          }
          return {
            job_uid: 'swj_pending_flag',
            pack_name: '真实后端待写入包',
            status: 'ready',
            pack_mode: 'static',
            pack_id: 'stk-cat-ok',
            published_version: '1.0.0',
            publish_status: 'succeeded',
            has_pending_regenerations: false,
            is_preview_draft: false,
            items: [],
          }
        }
        if (operation === 'sticker-packs.detail') return fullPackDetail
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer = create(<ArkmeStickerWorkshopJobCard jobId="swj_pending_flag" expectedCount={4} onOpenDetail={() => undefined} />)
      })

      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_pending_flag' }).props['data-state']).toBe('publishing')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-status': 'publishing' }).props.children).toBe('写入中')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-progress': 'swj_pending_flag' }).props.children).toBe('生成完成，正在写入「我的创作」…')

      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(renderer!.root.findByProps({ 'data-arkme-sticker-launch-card': 'stk-cat-ok' })).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps monotonic highest SemVer across out-of-order multi-job completions and never downgrades a newer explicit ref (Codex R3-F1 regression)', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 })
    let resolveOlderJob!: (value: unknown) => void
    const openedVersions: Array<string | undefined> = []

    callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'arko.messages') {
        return {
          items: [
            {
              messageId: 809,
              sessionId: 9005,
              role: 'assistant',
              text: [
                '同一套包两次修订任务：',
                '[基准版本](arkme-sticker-pack://open/stk-cat-ok?v=1.0.0)',
                '[旧任务](arkme://sticker-workshop/job/swj_older_110?count=4)',
                '[新任务](arkme://sticker-workshop/job/swj_newer_120?count=4)',
              ].join('\n'),
              reasoning: '',
              status: 1,
              createdAtMillis: 1795675200000,
              createdRecordUids: [],
            },
            {
              messageId: 810,
              sessionId: 9005,
              role: 'assistant',
              text: [
                '已有新版链接与历史旧任务：',
                '[新版套包](arkme-sticker-pack://open/stk-newer-explicit?v=2.0.0)',
                '[历史任务](arkme://sticker-workshop/job/swj_stale_100?count=4)',
              ].join('\n'),
              reasoning: '',
              status: 1,
              createdAtMillis: 1795675201000,
              createdRecordUids: [],
            },
          ],
        }
      }
      if (operation === 'sticker-workshop.jobs.query') {
        if (params?.job_uid === 'swj_newer_120') {
          return {
            job_uid: 'swj_newer_120',
            pack_name: '打工人橘猫',
            status: 'ready',
            pack_id: 'stk-cat-ok',
            published_version: '1.2.0',
            publish_status: 'succeeded',
            has_pending_regenerations: false,
            is_preview_draft: false,
            items: [],
          }
        }
        if (params?.job_uid === 'swj_older_110') {
          return await new Promise(resolve => { resolveOlderJob = resolve })
        }
        if (params?.job_uid === 'swj_stale_100') {
          return {
            job_uid: 'swj_stale_100',
            pack_name: '新版套包',
            status: 'ready',
            pack_id: 'stk-newer-explicit',
            published_version: '1.0.0',
            publish_status: 'succeeded',
            has_pending_regenerations: false,
            is_preview_draft: false,
            items: [],
          }
        }
      }
      if (operation === 'sticker-packs.detail') {
        const version = typeof params?.pack_version === 'string' ? params.pack_version : undefined
        openedVersions.push(`${String(params?.pack_id)}@${version ?? 'latest'}`)
        return {
          ...fullPackDetail,
          pack_id: String(params?.pack_id ?? 'stk-cat-ok'),
          is_author: true,
          version: version ?? '1.0.0',
        }
      }
      if (operation === 'sticker-packs.derivatives.list') {
        return { parentPackId: String(params?.parentPackId ?? ''), items: [], hasMore: false, totalCount: 0 }
      }
      if (operation === 'arko.workrooms.list' || operation === 'arko.conversations') return { items: [], hasMore: false }
      return {}
    })

    await act(async () => {
      renderer = create(<ArkmeArkoThreadPane sessionId={9005} title="乱序版本防回退" embeddedSplit />)
    })

    // Newer job 1.2.0 finished first -> launch card upgraded to 1.2.0
    expect(openedVersions).toContain('stk-cat-ok@1.2.0')
    // Stale job 1.0.0 must NEVER downgrade explicit 2.0.0 link
    expect(openedVersions).toContain('stk-newer-explicit@2.0.0')
    expect(openedVersions).not.toContain('stk-newer-explicit@1.0.0')

    // Now older job 1.1.0 finishes late -> MUST NOT downgrade stk-cat-ok from 1.2.0 back to 1.1.0
    openedVersions.length = 0
    await act(async () => {
      resolveOlderJob({
        job_uid: 'swj_older_110',
        pack_name: '打工人橘猫',
        status: 'ready',
        pack_id: 'stk-cat-ok',
        published_version: '1.1.0',
        publish_status: 'succeeded',
        has_pending_regenerations: false,
        is_preview_draft: false,
        items: [],
      })
      await Promise.resolve()
    })

    expect(openedVersions).not.toContain('stk-cat-ok@1.1.0')
    // Clicking primary opens detail targeting 1.2.0 (never regressed to 1.1.0)
    openedVersions.length = 0
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-launch-primary': 'stk-cat-ok' }).props.onClick()
    })
    expect(openedVersions).toContain('stk-cat-ok@1.2.0')
  })

  it('stops polling immediately on first non-retryable ArkmeClientError (body.retryable === false) (Codex R3-F2 regression)', async () => {
    vi.useFakeTimers()
    try {
      let queryCalls = 0
      callArkme.mockImplementation(async (operation: string) => {
        if (operation === 'sticker-workshop.jobs.query') {
          queryCalls += 1
          throw new ArkmeClientError({
            code: 'sticker-workshop-job-not-found',
            message: '任务不存在或无权访问',
            retryable: false,
          })
        }
        throw new Error(`unexpected operation: ${operation}`)
      })

      await act(async () => {
        renderer = create(<ArkmeStickerWorkshopJobCard jobId="swj_forbidden" onOpenDetail={() => undefined} />)
      })

      expect(queryCalls).toBe(1)
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-card': 'swj_forbidden' }).props['data-state']).toBe('error')
      expect(renderer!.root.findByProps({ 'data-arkme-workshop-job-error': 'true' }).props.children).toBe('任务不存在或无权访问')

      // Must NOT auto-retry after non-retryable ArkmeClientError
      await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
      expect(queryCalls).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shares a single busyPackIds source across Discover and Subscribed tabs to block duplicate remove and reorder races (R1-003/R1-004)', async () => {
    const packA = {
      pack_id: 'stk-race-a',
      name: '竞态包 A',
      pack_mode: 'static' as const,
      sticker_count: 4,
      subscriber_count: 10,
      visibility: 'public' as const,
      is_subscribed: true,
      preview_thumbs: [],
    }
    const packB = {
      pack_id: 'stk-race-b',
      name: '竞态包 B',
      pack_mode: 'static' as const,
      sticker_count: 3,
      subscriber_count: 8,
      visibility: 'public' as const,
      is_subscribed: true,
      preview_thumbs: [],
    }
    let mutateCalls = 0
    const pendingMutates: Array<{ packId: string; resolve: (val: unknown) => void }> = []
    callArkme.mockImplementation(async (operation: string, params?: { pack_id?: string; action?: string }) => {
      if (operation === 'sticker-packs.market.list') {
        return { items: [packA, packB], has_more: false }
      }
      if (operation === 'sticker-packs.subscriptions.list') {
        return {
          items: [
            { pack_id: packA.pack_id, pack_version: '1.0.0', availability_status: 'available', summary: packA },
            { pack_id: packB.pack_id, pack_version: '1.0.0', availability_status: 'available', summary: packB },
          ],
        }
      }
      if (operation === 'sticker-packs.author.list') {
        return { items: [], has_more: false }
      }
      if (operation === 'sticker-packs.subscriptions.mutate') {
        mutateCalls += 1
        return await new Promise(resolve => {
          pendingMutates.push({ packId: String(params?.pack_id ?? ''), resolve })
        })
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerMarketModal initialTab="discover" onClose={() => undefined} />)
      await Promise.resolve()
    })

    // Case 1: Start removing packA on Discover, switch to Subscribed -> remove & reorder must be disabled.
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-subscribe': packA.pack_id }).props.onClick()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'subscribed' }).props.onClick()
    })
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packA.pack_id }).props.disabled).toBe(true)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-move-down': packA.pack_id }).props.disabled).toBe(true)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-move-up': packB.pack_id }).props.disabled).toBe(true)
    // Different packB remains independently removable in parallel.
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packB.pack_id }).props.disabled).toBe(false)
    expect(mutateCalls).toBe(1)

    await act(async () => {
      pendingMutates.shift()!.resolve({ is_subscribed: false, subscriber_count: 9 })
      await Promise.resolve()
    })
    // After resolve, packA is removed and packB is unlocked.
    expect(renderer!.root.findAllByProps({ 'data-arkme-subscribed-pack': packA.pack_id })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packB.pack_id }).props.disabled).toBe(false)

    // Case 2: Start removing packB on Subscribed, switch to Discover -> packB button must be busy/disabled.
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-subscribed-remove': packB.pack_id }).props.onClick()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-market-tab': 'discover' }).props.onClick()
    })
    const discoverBtnB = renderer!.root.findByProps({ 'data-arkme-market-subscribe': packB.pack_id })
    expect(discoverBtnB.props.disabled).toBe(true)
    expect(discoverBtnB.props.children).toBe('处理中…')
    expect(mutateCalls).toBe(2)

    await act(async () => {
      pendingMutates.shift()!.resolve({ is_subscribed: false, subscriber_count: 7 })
      await Promise.resolve()
    })
    const discoverBtnBAfter = renderer!.root.findByProps({ 'data-arkme-market-subscribe': packB.pack_id })
    expect(discoverBtnBAfter.props.disabled).toBe(false)
    expect(discoverBtnBAfter.props.children).toBe('添加整套')
  })
})
