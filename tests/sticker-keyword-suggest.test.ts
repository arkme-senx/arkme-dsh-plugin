import { describe, expect, it } from 'vitest'
import type { StickerPackItem } from '../src/sticker-pack-contract.js'
import {
  matchSubscribedStickerSuggestions,
  normalizeSubscribedStickerPacks,
  type SubscribedStickerPackInput,
} from '../src/client/sticker-keyword-suggest.js'

function makeSticker(
  stickerId: string,
  caption: string,
  options: {
    sortOrder?: number
    keywords?: string[]
    isAnimated?: boolean
    fileAssetUid?: string
  } = {},
): StickerPackItem {
  return {
    sticker_id: stickerId,
    item_revision: 1,
    sort_order: options.sortOrder ?? 0,
    caption,
    ...(options.keywords === undefined ? {} : { keywords: options.keywords }),
    is_animated: options.isAnimated === true,
    animation_tier: options.isAnimated ? 'light_motion' : 'none',
    mime_type: 'image/webp',
    width: 512,
    height: 512,
    file_size: 24_000,
    file_asset_uid: options.fileAssetUid ?? `asset_${stickerId}`,
    file_sha256: `sha_${stickerId}`,
    thumb_url: `https://cdn.example.com/${stickerId}-thumb.webp`,
    preview_url: `https://cdn.example.com/${stickerId}.webp`,
  }
}

describe('matchSubscribedStickerSuggestions', () => {
  const activePack: SubscribedStickerPackInput = {
    pack_id: 'stk-active',
    pack_version: '1.0.0',
    availability_status: 'available',
    sortOrder: 0,
    summary: {
      pack_id: 'stk-active',
      version: '1.0.0',
      name: '打工人橘猫',
      visibility: 'public',
      status: 'active',
      sticker_count: 4,
      preview_thumbs: [],
      subscriber_count: 100,
      is_subscribed: true,
    },
    stickers: [
      makeSticker('cat_exact', '收到', { sortOrder: 2, keywords: ['OK', '好的'] }),
      makeSticker('cat_prefix', '收到啦', { sortOrder: 0, keywords: ['马上处理'] }),
      makeSticker('cat_contains', '已经收到咯', { sortOrder: 1, keywords: ['回复'] }),
      makeSticker('cat_emoji', '🐱🐱🐱🐱🐱🐱🐱🐱', { sortOrder: 3, keywords: ['八只猫'] }),
      makeSticker('cat_8cjk', '一二三四五六七八', { sortOrder: 4 }),
      makeSticker('cat_9cjk', '一二三四五六七八九', { sortOrder: 5 }),
    ],
  }

  it('enforces the 1-8 Unicode character gate for CJK and emoji, rejects newlines, and blocks / and @ prefixes', () => {
    // Empty / whitespace
    expect(matchSubscribedStickerSuggestions('', [activePack])).toEqual([])
    expect(matchSubscribedStickerSuggestions('   ', [activePack])).toEqual([])

    // Single CJK char hits
    expect(matchSubscribedStickerSuggestions('收', [activePack]).length).toBeGreaterThan(0)

    // Exact 8 CJK chars hits
    expect(matchSubscribedStickerSuggestions('一二三四五六七八', [activePack]).map(s => s.sticker.sticker_id)).toEqual([
      'cat_8cjk',
      'cat_9cjk',
    ])

    // 9 CJK chars rejected
    expect(matchSubscribedStickerSuggestions('一二三四五六七八九', [activePack])).toEqual([])

    // Exact 8 surrogate-pair emoji chars (length 16 in UTF-16, 8 via Array.from) hits!
    expect('🐱'.repeat(8).length).toBe(16)
    expect(Array.from('🐱'.repeat(8)).length).toBe(8)
    expect(matchSubscribedStickerSuggestions('🐱'.repeat(8), [activePack]).map(s => s.sticker.sticker_id)).toEqual([
      'cat_emoji',
    ])

    // 9 emoji chars rejected
    expect(matchSubscribedStickerSuggestions('🐱'.repeat(9), [activePack])).toEqual([])

    // Trimmed whitespace still allowed if trimmed length in [1, 8]
    expect(matchSubscribedStickerSuggestions('  收到  ', [activePack])[0]?.sticker.sticker_id).toBe('cat_exact')

    // Newline (LF / CR / CRLF) rejected even if trimmed length <= 8
    expect(matchSubscribedStickerSuggestions('收到\n', [activePack])).toEqual([])
    expect(matchSubscribedStickerSuggestions('收\n到', [activePack])).toEqual([])
    expect(matchSubscribedStickerSuggestions('收到\r\n', [activePack])).toEqual([])
    expect(matchSubscribedStickerSuggestions('\n收到', [activePack])).toEqual([])

    // Slash command and @mention prefixes blocked (with or without leading space)
    const slashAndMentionPack: SubscribedStickerPackInput = {
      ...activePack,
      pack_id: 'stk-special',
      stickers: [
        makeSticker('cmd_1', '/help', { keywords: ['/help'] }),
        makeSticker('at_1', '@阿森', { keywords: ['@阿森'] }),
      ],
    }
    expect(matchSubscribedStickerSuggestions('/help', [slashAndMentionPack])).toEqual([])
    expect(matchSubscribedStickerSuggestions(' /help', [slashAndMentionPack])).toEqual([])
    expect(matchSubscribedStickerSuggestions('@阿森', [slashAndMentionPack])).toEqual([])
    expect(matchSubscribedStickerSuggestions(' @阿森', [slashAndMentionPack])).toEqual([])
  })

  it('strictly excludes grayed-out (author_unpublished / isGrayedOut) and revoked packs', () => {
    const unpublishedPack: SubscribedStickerPackInput = {
      pack_id: 'stk-unpublished',
      availability_status: 'author_unpublished',
      stickers: [makeSticker('unpub_1', '收到')],
    }
    const grayedFlagPack: SubscribedStickerPackInput = {
      pack_id: 'stk-grayed-flag',
      availability_status: 'available',
      isGrayedOut: true,
      stickers: [makeSticker('gray_1', '收到')],
    }
    const revokedPack: SubscribedStickerPackInput = {
      pack_id: 'stk-revoked',
      availability_status: 'revoked',
      stickers: [makeSticker('rev_1', '收到')],
    }
    const revokedFlagPack: SubscribedStickerPackInput = {
      pack_id: 'stk-revoked-flag',
      availability_status: 'available',
      isRevoked: true,
      stickers: [makeSticker('rev_2', '收到')],
    }

    const matches = matchSubscribedStickerSuggestions('收到', [
      unpublishedPack,
      grayedFlagPack,
      revokedPack,
      revokedFlagPack,
      activePack,
    ])
    expect(matches.every(item => item.packId === 'stk-active')).toBe(true)
    expect(matches.map(item => item.sticker.sticker_id)).toEqual(['cat_exact', 'cat_prefix', 'cat_contains'])
  })

  it('ranks exact (3) > prefix (2) > contains (1) case-insensitively, then pack sortOrder asc, then sticker sortOrder asc', () => {
    const packLater: SubscribedStickerPackInput = {
      pack_id: 'stk-pack-b',
      pack_version: '2.0.0',
      availability_status: 'available',
      sortOrder: 5,
      stickers: [
        makeSticker('b_exact_kw', '干杯', { sortOrder: 0, keywords: ['OK'] }),
        makeSticker('b_prefix', 'okay', { sortOrder: 1 }),
      ],
    }
    const packEarlier: SubscribedStickerPackInput = {
      pack_id: 'stk-pack-a',
      pack_version: '1.0.0',
      availability_status: 'available',
      sortOrder: 1,
      stickers: [
        makeSticker('a_contains', 'not ok yet', { sortOrder: 0 }),
        makeSticker('a_exact_caption', 'Ok', { sortOrder: 3 }),
        makeSticker('a_exact_lower_order', 'ok', { sortOrder: 1 }),
        makeSticker('a_prefix', 'ok啦', { sortOrder: 2 }),
      ],
    }

    const results = matchSubscribedStickerSuggestions('oK', [packLater, packEarlier])
    expect(results.map(item => ({
      packId: item.packId,
      stickerId: item.sticker.sticker_id,
      score: item.score,
    }))).toEqual([
      { packId: 'stk-pack-a', stickerId: 'a_exact_lower_order', score: 3 },
      { packId: 'stk-pack-a', stickerId: 'a_exact_caption', score: 3 },
      { packId: 'stk-pack-b', stickerId: 'b_exact_kw', score: 3 },
      { packId: 'stk-pack-a', stickerId: 'a_prefix', score: 2 },
      { packId: 'stk-pack-b', stickerId: 'b_prefix', score: 2 },
      { packId: 'stk-pack-a', stickerId: 'a_contains', score: 1 },
    ])
  })

  it('resolves pack items from packItemsById (Map or Record) when subscriptions omit inline stickers', () => {
    const summaryOnlyPack: SubscribedStickerPackInput = {
      pack_id: 'stk-hydrated',
      pack_version: '1.2.0',
      availability_status: 'available',
      summary: {
        pack_id: 'stk-hydrated',
        name: '缓存预热套包',
        visibility: 'public',
        status: 'active',
        sticker_count: 2,
        preview_thumbs: [
          {
            sticker_id: 'hyd_1',
            caption: '摸鱼',
            is_animated: false,
            file_asset_uid: 'asset_hyd_1',
          },
        ],
        subscriber_count: 10,
        is_subscribed: true,
      },
    }
    const hydratedItems = [
      makeSticker('hyd_1', '摸鱼', { sortOrder: 0, keywords: ['偷懒', '休息'] }),
      makeSticker('hyd_2', '努力摸鱼中', { sortOrder: 1 }),
    ]

    // Map lookup
    const fromMap = matchSubscribedStickerSuggestions(
      '偷懒',
      [summaryOnlyPack],
      new Map([['stk-hydrated', hydratedItems]]),
    )
    expect(fromMap).toHaveLength(1)
    expect(fromMap[0]).toMatchObject({
      packId: 'stk-hydrated',
      packVersion: '1.2.0',
      packName: '缓存预热套包',
      score: 3,
      sticker: { sticker_id: 'hyd_1' },
    })

    // Record lookup
    const fromRecord = matchSubscribedStickerSuggestions(
      '摸鱼',
      [summaryOnlyPack],
      { 'stk-hydrated': hydratedItems },
    )
    expect(fromRecord.map(item => item.sticker.sticker_id)).toEqual(['hyd_1', 'hyd_2'])
  })

  it('deduplicates by (packId, stickerId) keeping highest score and caps results at 8', () => {
    const manyStickers = Array.from({ length: 12 }, (_, idx) =>
      makeSticker(`item_${String(idx)}`, `加油${String(idx)}`, { sortOrder: idx }),
    )
    // Duplicate (stk-many, item_5) with an exact match should win and appear only once
    const dupPack: SubscribedStickerPackInput = {
      pack_id: 'stk-many',
      availability_status: 'available',
      sortOrder: 0,
      stickers: [
        ...manyStickers,
        makeSticker('item_5', '加油', { sortOrder: 99 }),
      ],
    }

    const results = matchSubscribedStickerSuggestions('加油', [dupPack])
    expect(results).toHaveLength(8)
    expect(results[0]?.sticker.sticker_id).toBe('item_5')
    expect(results[0]?.score).toBe(3)
    const uniqueKeys = new Set(results.map(item => `${item.packId}:${item.sticker.sticker_id}`))
    expect(uniqueKeys.size).toBe(8)
  })

  it('normalizes subscriptions list payloads and strips stickers from revoked packs', () => {
    const normalized = normalizeSubscribedStickerPacks({
      revision: 5,
      items: [
        {
          pack_id: ' stk-ok ',
          pack_version: ' 1.0.0 ',
          availability_status: 'available',
          stickers: [makeSticker('s1', '好')],
        },
        {
          pack_id: 'stk-revoked',
          availability_status: 'revoked',
          stickers: [makeSticker('s_secret', '违规')],
        },
        {
          pack_id: '',
          availability_status: 'available',
        },
      ],
    })
    expect(normalized).toHaveLength(2)
    expect(normalized[0]?.pack_id).toBe('stk-ok')
    expect(normalized[0]?.stickers).toHaveLength(1)
    expect(normalized[1]?.pack_id).toBe('stk-revoked')
    expect(normalized[1]?.stickers).toBeUndefined()
  })
})
