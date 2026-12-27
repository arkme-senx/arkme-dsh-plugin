import { describe, expect, it, vi } from 'vitest'
import { APPEARANCE_PRESETS } from '../src/appearance-theme.js'
import {
  formatMusicDuration,
  resolveMusicWorkDisplayAuthor,
  type MusicWorkSummaryView,
} from '../src/music-work-contract.js'
import { MusicWorkService } from '../src/services/music-work-service.js'
import { buildServerContractManifest } from '../src/miniapps/publisher.js'
import { resolveUnifiedMarketIntent } from '../src/client/ArkmeUnifiedMarketPage.js'
import {
  computeThemeSignature,
  deleteLocalThemeRecord,
  formatMiniAppRoomBadge,
  isLegacyDshPlugin,
  isMiniAppCatalogOrOwned,
  isMiniAppGameCatalog,
  isMyExtensionGame,
  isMyExtensionMiniApp,
  matchesHighlight,
  mergeMyThemeWorks,
  mergeMyWorksEntriesSafePrefix,
  mergePublishedEntriesSafePrefix,
  syncLocalThemeLibrary,
  upsertLocalThemeSnapshot,
} from '../src/client/unified-market-model.js'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(key: string) { return store.get(key) ?? null },
    key(index: number) { return [...store.keys()][index] ?? null },
    removeItem(key: string) { store.delete(key) },
    setItem(key: string, value: string) { store.set(key, value) },
  }
}

describe('Unified Market Model & MusicWorkService', () => {
  it('classifies MiniApps vs legacy DSH desktop plugins cleanly', () => {
    expect(isMiniAppCatalogOrOwned({ artifact_kind: 'arkme-miniapp', extension_id: 'mp-1' })).toBe(true)
    expect(isLegacyDshPlugin({ artifact_kind: 'arkme-miniapp', extension_id: 'mp-1' })).toBe(false)

    expect(isMiniAppCatalogOrOwned({ artifact_kind: 'dsh-bundle-tgz', extension_id: 'dsh-1' })).toBe(false)
    expect(isLegacyDshPlugin({ artifact_kind: 'dsh-bundle-tgz', extension_id: 'dsh-1' })).toBe(true)

    expect(isMyExtensionMiniApp({
      ownedRef: 'owned-1',
      name: '专注时钟',
      description: '',
      states: ['published'],
      halves: { host: false, client: false },
      published: { extensionId: 'mp-1', visibility: 'public', artifactKind: 'arkme-miniapp' },
      publish: { allowed: false, reason: '已发布' },
    })).toBe(true)

    expect(isMyExtensionMiniApp({
      ownedRef: 'owned-2',
      name: '老桌面插件',
      description: '',
      states: ['published'],
      halves: { host: true, client: true },
      published: { extensionId: 'dsh-1', visibility: 'public', artifactKind: 'dsh-bundle-tgz' },
      publish: { allowed: false, reason: '已发布' },
    })).toBe(false)
  })

  it('resolves music authors without leaking numeric user IDs and formats durations', () => {
    const baseWork: MusicWorkSummaryView = {
      work_id: 'mw-1',
      title: '夜雨霓虹',
      duration_ms: 132_000,
      visibility: 'public',
      status: 'active',
      listener_count: 10,
      play_count: 25,
      comment_count: 0,
      derivatives_count: 0,
      created_at: 1_760_000_000,
      updated_at: 1_760_000_000,
      published_at: 1_760_000_500,
      author: { user_id: 9527, nick_name: '9527', head_img: 'av_1' },
    }
    const resolved = resolveMusicWorkDisplayAuthor(baseWork)
    expect(resolved.name).toBe('即我创作者')
    expect(resolved.avatarRef).toBe('av_1')
    expect(resolved.isTeam).toBe(false)

    const teamWork: MusicWorkSummaryView = {
      ...baseWork,
      work_id: 'mw-2',
      publisher_type: 'team',
      publisher_team_id: 88,
      publisher_team_name: '森果乐队',
      author: { author_type: 'team', user_id: 9527, nick_name: '森果乐队', head_img: 'team_av' },
    }
    expect(resolveMusicWorkDisplayAuthor(teamWork)).toMatchObject({
      name: '森果乐队',
      avatarRef: 'team_av',
      isTeam: true,
      teamId: 88,
    })

    expect(formatMusicDuration(132_000)).toBe('2:12')
    expect(formatMusicDuration(5_000)).toBe('0:05')
    expect(formatMusicDuration(0)).toBe('')
  })

  it('wires MusicWorkService RPC requests against live jotmo-world endpoints', async () => {
    const authenticatedWorldPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/public/v1/music-works/list') {
        return {
          items: [{
            work_id: 'mw-10',
            title: '海风漫步',
            duration_ms: 95_000,
            visibility: 'public',
            status: 'active',
            listener_count: 1,
            play_count: 2,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100,
            updated_at: 1_760_000_100,
            author: { nick_name: '创作者' },
          }],
          next_cursor: 'cur_2',
          has_more: true,
        }
      }
      if (path === '/api/v1/music-works/author/list') {
        return { items: [], has_more: false }
      }
      if (path === '/api/v1/music-works/detail') {
        return {
          work: {
            work_id: String(body.work_id),
            title: '海风漫步',
            duration_ms: 95_000,
            visibility: 'public',
            status: 'active',
            listener_count: 1,
            play_count: 2,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100,
            updated_at: 1_760_000_100,
            author: { nick_name: '创作者' },
            audio_url: 'https://cdn.example/a.mp3',
          },
        }
      }
      if (path === '/api/v1/music-works/publish') {
        return {
          published: true,
          audit_status: 'approved',
          work: {
            work_id: String(body.work_id),
            title: '海风漫步',
            duration_ms: 95_000,
            visibility: 'public',
            status: 'active',
            listener_count: 1,
            play_count: 2,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100,
            updated_at: 1_760_000_100,
            author: { nick_name: '创作者' },
          },
        }
      }
      if (path === '/api/v1/music-works/unpublish') {
        return {
          work: {
            work_id: String(body.work_id),
            title: '海风漫步',
            duration_ms: 95_000,
            visibility: 'private',
            status: 'active',
            listener_count: 1,
            play_count: 2,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100,
            updated_at: 1_760_000_100,
            author: { nick_name: '创作者' },
          },
        }
      }
      throw new Error(`unexpected path ${path}`)
    })

    const service = new MusicWorkService({ authenticatedWorldPost } as never)
    const pub = await service.listPublic({ sort: 'latest', limit: 15 })
    expect(pub.items).toHaveLength(1)
    expect(pub.next_cursor).toBe('cur_2')
    expect(pub.has_more).toBe(true)
    expect(authenticatedWorldPost.mock.calls[0]?.slice(0, 2)).toEqual([
      '/api/public/v1/music-works/list',
      { sort: 'latest', limit: 15 },
    ])

    const detail = await service.detail('mw-10')
    expect(detail.audio_url).toBe('https://cdn.example/a.mp3')

    const pubRes = await service.publish({ work_id: 'mw-10' })
    expect(pubRes.published).toBe(true)
    expect(pubRes.audit_status).toBe('approved')

    const unpubRes = await service.unpublish('mw-10')
    expect(unpubRes.visibility).toBe('private')
  })

  it('merges Published All safely using chronological watermark and pins highlighted just-published work', () => {
    const blue = APPEARANCE_PRESETS.find(p => p.token === 'blue')!.theme
    const page = mergePublishedEntriesSafePrefix({
      themes: [
        {
          recordUid: 'th-old',
          shareSid: 'sid-old',
          shareUrl: 'https://jiwo.cc/s/sid-old#theme',
          name: '旧主题',
          theme: blue as unknown as Record<string, unknown>,
          author: { userId: 1, name: '小美' },
          publishedAtMillis: 1_760_000_100_000,
        },
      ],
      themesHasMore: false,
      stickers: [
        {
          pack_id: 'stk-new',
          name: '打工人猫猫',
          cover_thumb_url: 'https://cdn.example/cat.png',
          sticker_count: 8,
          pack_mode: 'static',
          public_published_at: 1_760_000_500_000,
          preview_thumbs: [],
        },
        {
          pack_id: 'stk-older',
          name: '早安小狗',
          cover_thumb_url: 'https://cdn.example/dog.png',
          sticker_count: 6,
          pack_mode: 'static',
          public_published_at: 1_760_000_200_000,
          preview_thumbs: [],
        },
      ],
      stickersHasMore: true, // watermark = 1_760_000_200_000
      miniApps: [
        {
          extension_id: 'mp-1',
          name: '番茄时钟',
          description: '专注计时',
          visibility: 'public',
          artifact_kind: 'arkme-miniapp',
          public_published_at: 1_760_000_400_000,
        },
      ],
      miniAppsHasMore: false,
      music: [
        {
          work_id: 'mw-just',
          title: '刚刚上架的曲子',
          duration_ms: 60_000,
          visibility: 'public',
          status: 'active',
          listener_count: 0,
          play_count: 0,
          comment_count: 0,
          derivatives_count: 0,
          created_at: 1_760_000_050_000,
          updated_at: 1_760_000_050_000,
          published_at: 1_760_000_050_000,
          author: { nick_name: '乐师' },
        },
      ],
      musicHasMore: false,
      highlight: { category: 'music', id: 'mw-just', title: '刚刚上架的曲子' },
    })

    // Highlighted work is pinned strictly at index 0 even if its timestamp is below the watermark
    expect(page.entries[0]?.kind).toBe('music')
    expect(matchesHighlight(page.entries[0]!, { category: 'music', id: 'mw-just', title: '刚刚上架的曲子' })).toBe(true)
    // Items >= watermark (stk-new 500s, mp-1 400s, stk-older 200s) come next in strict desc order;
    // th-old (100s) is held back safely behind hasMore=true because stickers still has more pages!
    expect(page.entries.map(i => i.key)).toEqual([
      'music:mw-just',
      'sticker:stk-new',
      'miniapp:mp-1',
      'sticker:stk-older',
    ])
    expect(page.hasMore).toBe(true)
  })

  it('tracks MyThemeLibrary with v2 tombstones, canonical signature dedup, and preserves snapshot on unlist', () => {
    const storage = createMemoryStorage()
    const blue = APPEARANCE_PRESETS.find(p => p.token === 'blue')!.theme
    const custom = { ...blue, name: '我的深海蓝' }
    const sig = computeThemeSignature(custom)

    const env1 = syncLocalThemeLibrary({
      accountKey: 'prod:7',
      activeTheme: custom,
      arkoPreviews: [],
      storage,
    })
    expect(env1.items.some(r => r.signature === sig)).toBe(true)

    // Delete locally -> tombstone prevents auto-resurrection from same active theme
    const env2 = deleteLocalThemeRecord('prod:7', sig, storage)
    expect(env2.items.some(r => r.signature === sig)).toBe(false)
    expect(env2.deletedSignatures).toContain(sig)

    const env3 = syncLocalThemeLibrary({
      accountKey: 'prod:7',
      activeTheme: custom,
      arkoPreviews: [],
      storage,
    })
    expect(env3.items.some(r => r.signature === sig)).toBe(false)

    // Explicit snapshot upsert (e.g. before unlisting a published theme) resurrects it cleanly
    const env4 = upsertLocalThemeSnapshot({
      accountKey: 'prod:7',
      theme: custom,
      source: 'unlisted',
      storage,
    })
    expect(env4.items.some(r => r.signature === sig)).toBe(true)

    // Merge local + remote published deduplicates by canonical signature
    const merged = mergeMyThemeWorks(env4.items, [
      {
        recordUid: 'rec-1',
        shareSid: 'sid-1',
        shareUrl: 'https://jiwo.cc/s/sid-1#theme',
        name: '我的深海蓝',
        theme: custom as unknown as Record<string, unknown>,
        author: { userId: 7, name: '作者' },
        publishedAtMillis: 1_760_002_000_000,
      },
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.isPublished).toBe(true)
    expect(merged[0]?.publishedItem?.recordUid).toBe('rec-1')

    const myAll = mergeMyWorksEntriesSafePrefix({
      themes: merged,
      stickers: [],
      stickersHasMore: false,
      miniApps: [],
      music: [],
      musicHasMore: false,
    })
    expect(myAll.entries).toHaveLength(1)
    expect(myAll.entries[0]?.kind).toBe('theme')
  })

  it('resolves navigation intents cleanly between Unified Market and isolated Legacy DSH mode', () => {
    expect(resolveUnifiedMarketIntent({})).toEqual({
      legacyDshMode: false,
      section: 'published',
      category: 'all',
      upgradeOnly: false,
      forceLatestSort: false,
    })

    expect(resolveUnifiedMarketIntent({
      intent: { revision: 1, tab: 'mine', scope: 'miniapp', upgradeOnly: true, capabilityId: 'activity_semantic_v1' },
    })).toEqual({
      legacyDshMode: false,
      section: 'mine',
      category: 'miniapp',
      upgradeOnly: true,
      capabilityId: 'activity_semantic_v1',
      forceLatestSort: false,
    })

    expect(resolveUnifiedMarketIntent({
      intent: { revision: 2, legacyDsh: true, legacyTab: 'installed' },
    }).legacyDshMode).toBe(true)

    expect(resolveUnifiedMarketIntent({
      intent: { revision: 3, tab: 'updates' },
    }).legacyDshMode).toBe(true)

    expect(resolveUnifiedMarketIntent({
      initialAuthorFilter: { ownerUserId: 9, ownerName: '泡泡' },
    }).legacyDshMode).toBe(true)
  })

  it('classifies games vs apps and enforces direct-chat spectator badge redline', () => {
    expect(isMiniAppGameCatalog({ miniapp_kind: 'game' })).toBe(true)
    expect(isMiniAppGameCatalog({ room_summary: { min_seats: 2, max_seats: 2 } })).toBe(true)
    expect(isMiniAppGameCatalog({ miniapp_kind: 'app' })).toBe(false)
    // Explicit miniapp_kind='app' takes precedence over room_summary fallback
    expect(isMiniAppGameCatalog({ miniapp_kind: 'app', room_summary: { min_seats: 2, max_seats: 2 } })).toBe(false)
    expect(isMyExtensionGame({
      ownedRef: 'cloud:mp-1', name: '五子棋', description: '', states: ['published'],
      halves: { host: false, client: false },
      published: { extensionId: 'mp-1', visibility: 'public', miniappKind: 'game', roomSummary: { min_seats: 2, max_seats: 2, allow_spectators: true } },
      publish: { allowed: false, reason: '' },
    })).toBe(true)
    expect(isMyExtensionGame({
      ownedRef: 'cloud:mp-2', name: '工具', description: '', states: ['published'],
      halves: { host: false, client: false },
      published: { extensionId: 'mp-2', visibility: 'public', miniappKind: 'app', roomSummary: { min_seats: 2, max_seats: 2 } },
      publish: { allowed: false, reason: '' },
    })).toBe(false)

    expect(formatMiniAppRoomBadge(undefined, { isGame: true })).toBe('单人小游戏')
    expect(formatMiniAppRoomBadge(undefined, { isGame: false })).toBe('')
    expect(formatMiniAppRoomBadge({ min_seats: 2, max_seats: 2, allow_spectators: true, realtime: false }, { isGame: true }))
      .toBe('2人对战 · 可观战')
    // Direct chat MUST NEVER advertise spectators, and never fabricates "2人对战" for non-2-seat rooms
    const directLabel = formatMiniAppRoomBadge({ min_seats: 2, max_seats: 2, allow_spectators: true, realtime: false }, { isGame: true, chatKind: 'direct' })
    expect(directLabel).toBe('2人对战 · 回合制')
    expect(directLabel).not.toContain('观战')
    expect(formatMiniAppRoomBadge({ min_seats: 3, max_seats: 6, allow_spectators: true, realtime: false }, { isGame: true, chatKind: 'direct' }))
      .toBe('3-6人同局 · 回合制')
    expect(formatMiniAppRoomBadge({ min_seats: 3, max_seats: 6, allow_spectators: true, realtime: true }, { isGame: true, chatKind: 'group' }))
      .toBe('3-6人同局 · 实时 · 群友可观战')

    // buildServerContractManifest preserves declared miniapp_kind='game'
    const serverManifest = buildServerContractManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '测试小游戏',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '单人休闲小游戏',
      entry: 'index.html',
      icon: 'icon.png',
      miniapp_kind: 'game',
      permissions: [],
      allowed_external_urls: [],
    })
    expect(serverManifest.miniapp_kind).toBe('game')
  })
})
