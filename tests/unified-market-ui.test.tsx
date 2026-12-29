// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APPEARANCE_PRESETS } from '../src/appearance-theme.js'
import * as clientApi from '../src/client/api.js'
import { arkmeAppearanceThemeStore } from '../src/client/appearance-theme-store.js'
import { ArkmeAppearanceSettings } from '../src/client/ArkmeAppearanceSettings.js'
import { ArkmeStickerDetailModal } from '../src/client/ArkmeStickerDetailModal.js'
import { ArkmeThemeShareDialog } from '../src/client/ArkmeThemePreviewCard.js'
import { ArkmeUnifiedMarketMusicBar } from '../src/client/ArkmeUnifiedMarketMusicBar.js'
import { ArkmeUnifiedMarketPage } from '../src/client/ArkmeUnifiedMarketPage.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const marketplaceFault = vi.hoisted(() => ({ error: undefined as Error | undefined }))
vi.mock('../src/client/ArkmeMarketplace.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/ArkmeMarketplace.js')>('../src/client/ArkmeMarketplace.js')
  return {
    ...actual,
    get ArkmeMarketplace() {
      if (marketplaceFault.error !== undefined) throw marketplaceFault.error
      return actual.ArkmeMarketplace
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

function renderNode(node: ReactNode): HTMLDivElement {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  const el = document.createElement('div')
  document.body.appendChild(el)
  container = el
  root = createRoot(el)
  act(() => { root!.render(node) })
  return el
}

async function flushPromises(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  window.localStorage.clear()
  // Stub Audio element playback for jsdom
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
})

afterEach(() => {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  container = undefined
  delete (window as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine
  marketplaceFault.error = undefined
  vi.restoreAllMocks()
  arkmeAppearanceThemeStore.resetToDefault()
})

describe('Desktop Unified Market UI', () => {
  it('renders 已上架 全部 with 4 Arko types, top-right badges, 16px author avatars, direct MiniApp open, and isolated 桌面插件 toggle', async () => {
    const blue = APPEARANCE_PRESETS.find(p => p.token === 'blue')!.theme
    const calls: Array<{ op: string; params: unknown }> = []

    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      calls.push({ op, params })
      if (op === 'extensions.updates') {
        return [{ extension_id: 'dsh-legacy-1', update_available: true, revoked: false, latest_version: '2.0.0' }]
      }
      if (op === 'sticker-packs.subscriptions.list') {
        return { items: [{ pack_id: 'stk-1', availability_status: 'available' }] }
      }
      if (op === 'appearance.theme.market.query') {
        return {
          items: [{
            recordUid: 'theme-1',
            shareSid: 'sid-1',
            shareUrl: 'https://jiwo.cc/s/sid-1#theme',
            name: '晴空雾蓝',
            theme: blue,
            author: { userId: 101, name: '林小星', avatarRef: 'av_theme' },
            publishedAtMillis: 1_760_000_400_000,
          }],
          hasMore: false,
        }
      }
      if (op === 'sticker-packs.market.list') {
        return {
          items: [{
            pack_id: 'stk-1',
            name: '摸鱼小猫',
            sticker_count: 8,
            pack_mode: 'static',
            public_published_at: 1_760_000_300_000,
            author: { user_id: 102, nickname: '小橘', avatar: 'av_stk' },
            preview_thumbs: [{ sticker_id: 's1', thumb_url: 'https://cdn.example/s1.png' }],
          }],
          has_more: false,
        }
      }
      if (op === 'extensions.catalog.list') {
        return {
          items: [
            {
              extension_id: 'mp-tomato',
              name: '番茄专注',
              description: '极简番茄工作法计时器',
              visibility: 'public',
              artifact_kind: 'arkme-miniapp',
              owner_user_id: 103,
              owner_name: '阿明',
              owner_avatar_ref: 'av_mp',
              public_published_at: 1_760_000_500_000,
              share: { url: 'https://jiwo.cc/m/mp-tomato' },
            },
            {
              extension_id: 'dsh-legacy-1',
              name: '旧桌面插件',
              description: '不应出现在统一市集小程序流中',
              visibility: 'public',
              artifact_kind: 'dsh-extension',
              owner_user_id: 104,
              owner_name: '老王',
              version: '1.0.0',
              latest_stable_version: '1.0.0',
            },
          ],
          total: 2,
        }
      }
      if (op === 'music-works.public.list') {
        return {
          items: [{
            work_id: 'mw-1',
            title: '午后咖啡馆',
            duration_ms: 125_000,
            visibility: 'public',
            status: 'active',
            listener_count: 5,
            play_count: 12,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_200_000,
            updated_at: 1_760_000_200_000,
            published_at: 1_760_000_200_000,
            audio_url: 'https://cdn.example/cafe.mp3',
            author: { user_id: 105, nick_name: '乐师小鱼', head_img: 'av_music' },
          }],
          has_more: false,
        }
      }
      if (op === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-mp-1',
          extensionId: 'mp-tomato',
          name: '番茄专注',
          version: '1.0.0',
          previewUrl: 'http://127.0.0.1:4173/mp',
          permissions: [],
          grantedPermissions: [],
        }
      }
      if (op === 'extensions.installed-list') return []
      if (op === 'extensions.my-list') return { items: [], total: 0 }
      if (op === 'extensions.quarantine.status') return { active: false, entries: [] }
      if (op === 'extensions.classification.tree') return { status: 'ready', categories: [], total_extensions: 0, total_categories: 0 }
      return {}
    })

    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises()

    // Top bar: 已上架 / 我的作品 + 5 categories + isolated 桌面插件 button with update badge = 1
    expect(el.querySelector('[data-unified-market-section="published"]')?.getAttribute('aria-selected')).toBe('true')
    expect(el.querySelector('[data-unified-market-section="mine"]')).not.toBeNull()
    expect(el.querySelectorAll('[data-unified-market-category]')).toHaveLength(5)
    expect(el.querySelector('[data-unified-market-legacy-dsh-badge="true"]')?.textContent).toBe('1')

    // All 4 Arko types rendered in 已上架 → 全部, while legacy DSH plugin is filtered out!
    expect(el.textContent).toContain('番茄专注')
    expect(el.textContent).toContain('晴空雾蓝')
    expect(el.textContent).toContain('摸鱼小猫')
    expect(el.textContent).toContain('午后咖啡馆')
    expect(el.textContent).not.toContain('旧桌面插件')

    // All 4 cards display compact top-right category badges AND 16px author mini-avatars
    expect(el.querySelectorAll('[data-unified-market-category-badge]')).toHaveLength(4)
    expect(el.querySelectorAll('[data-unified-market-author-avatar="true"]').length).toBeGreaterThanOrEqual(4)

    // MiniApp card has NO standalone "打开" button and clicking the card directly launches miniapps.desktop.open
    const miniAppCard = el.querySelector<HTMLElement>('[data-unified-market-miniapp-open="mp-tomato"]')!
    expect(miniAppCard).not.toBeNull()
    expect(miniAppCard.textContent).not.toContain('打开')
    expect(miniAppCard.querySelector('[data-unified-market-miniapp-chevron="true"]')).not.toBeNull()

    await act(async () => { miniAppCard.click() })
    await flushPromises()
    expect(calls.some(c => c.op === 'miniapps.desktop.open' && (c.params as { extensionId: string }).extensionId === 'mp-tomato')).toBe(true)

    // Switch to 已上架 → 小程序: NO AI category dropdown, NO desktop/miniapp scope switch
    const miniAppTab = el.querySelector<HTMLButtonElement>('[data-unified-market-category="miniapp"]')!
    await act(async () => { miniAppTab.click() })
    await flushPromises()
    expect(el.querySelector('[data-unified-market-miniapp-search="true"]')).not.toBeNull()
    expect(el.querySelector('[data-unified-market-miniapp-sort="published_at"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(el.querySelector('[aria-label="扩展分类"]')).toBeNull()
    expect(el.querySelector('[data-marketplace-scope-filter]')).toBeNull()

    // Switch to 已上架 → 音乐 and play -> mounts floating bottom audio bar
    const musicTab = el.querySelector<HTMLButtonElement>('[data-unified-market-category="music"]')!
    await act(async () => { musicTab.click() })
    await flushPromises()
    const playBtn = el.querySelector<HTMLButtonElement>('[data-unified-market-music-play="mw-1"]')!
    await act(async () => { playBtn.click() })
    await flushPromises()
    const playerBar = el.querySelector('[data-unified-market-music-bar="true"]')
    expect(playerBar).not.toBeNull()
    expect(playerBar?.textContent).toContain('午后咖啡馆')

    // Click isolated 🧩 桌面插件 button -> enters Legacy DSH view showing ONLY legacy DSH plugin and ← 返回市集
    const legacyBtn = el.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!
    await act(async () => { legacyBtn.click() })
    for (let i = 0; i < 50 && !el.querySelector('[data-legacy-dsh-market-header="true"]'); i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    await flushPromises(6)
    expect(el.querySelector('[data-legacy-dsh-market-header="true"]')).not.toBeNull()
    expect(el.querySelector('[data-legacy-dsh-back-to-unified="true"]')).not.toBeNull()
    expect(el.textContent).toContain('桌面插件')
    expect(el.textContent).toContain('旧版 DSH')
    expect(el.textContent).toContain('旧桌面插件')
    expect(el.textContent).not.toContain('番茄专注')

    // Click ← 返回市集 -> returns cleanly to Unified Market
    const backBtn = el.querySelector<HTMLButtonElement>('[data-legacy-dsh-back-to-unified="true"]')!
    await act(async () => { backBtn.click() })
    await flushPromises()
    expect(el.querySelector('[data-unified-market-page="true"]')).not.toBeNull()
  })

  it('supports 我的作品 1-click publish auto-jump to 已上架 → 全部 with 刚刚上架 highlight and MiniApp 1-click 下架', async () => {
    const calls: Array<{ op: string; params: unknown }> = []
    let musicPublished = false

    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      calls.push({ op, params })
      if (op === 'extensions.updates') return []
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'appearance.theme.market.query') return { items: [], hasMore: false }
      if (op === 'sticker-packs.market.list' || op === 'sticker-packs.author.list') return { items: [], has_more: false }
      if (op === 'extensions.catalog.list') return { items: [], total: 0 }
      if (op === 'extensions.mine.list') {
        return {
          items: [{
            ownedRef: 'owned-mp-1',
            name: '每日账本',
            description: '随手记账小程序',
            states: ['published'],
            halves: { host: false, client: false },
            published: {
              extensionId: 'mp-ledger',
              version: '1.0.0',
              visibility: 'public',
              status: 'active',
              artifactKind: 'arkme-miniapp',
            },
            publish: { allowed: false },
          }],
          warnings: [],
        }
      }
      if (op === 'miniapps.visibility.unpublish') {
        return {
          extension_id: 'mp-ledger',
          visibility: 'private',
          updated_at: 1_760_000_999_000,
        }
      }
      if (op === 'music-works.mine.list') {
        return {
          items: [{
            work_id: 'mw-mine-1',
            title: '星夜协奏曲',
            duration_ms: 90_000,
            visibility: musicPublished ? 'public' : 'private',
            status: 'active',
            listener_count: 0,
            play_count: 0,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100_000,
            updated_at: 1_760_000_100_000,
            author: { user_id: 742, nick_name: '创作者' },
          }],
          has_more: false,
        }
      }
      if (op === 'music-works.publish') {
        musicPublished = true
        return {
          published: true,
          audit_status: 'approved',
          work: {
            work_id: 'mw-mine-1',
            title: '星夜协奏曲',
            duration_ms: 90_000,
            visibility: 'public',
            status: 'active',
            listener_count: 0,
            play_count: 0,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_100_000,
            updated_at: 1_760_000_999_000,
            published_at: 1_760_000_999_000,
            author: { user_id: 742, nick_name: '创作者' },
          },
        }
      }
      if (op === 'music-works.public.list') {
        return {
          items: musicPublished
            ? [{
              work_id: 'mw-mine-1',
              title: '星夜协奏曲',
              duration_ms: 90_000,
              visibility: 'public',
              status: 'active',
              listener_count: 0,
              play_count: 0,
              comment_count: 0,
              derivatives_count: 0,
              created_at: 1_760_000_100_000,
              updated_at: 1_760_000_999_000,
              published_at: 1_760_000_999_000,
              author: { user_id: 742, nick_name: '创作者' },
            }]
            : [],
          has_more: false,
        }
      }
      return {}
    })

    const el = renderNode(
      <ArkmeUnifiedMarketPage
        currentUserId={742}
        initialMarketplaceIntent={{ revision: 1, section: 'mine', category: 'all' }}
      />,
    )
    await flushPromises()

    expect(el.querySelector('[data-unified-market-section="mine"]')?.getAttribute('aria-selected')).toBe('true')
    expect(el.textContent).toContain('每日账本')
    expect(el.textContent).toContain('星夜协奏曲')

    // 1-click MiniApp 下架 calls miniapps.visibility.unpublish (/api/v1/miniapps/visibility/unpublish)
    const unpubMiniAppBtn = el.querySelector<HTMLButtonElement>('[data-my-miniapp-unpublish="mp-ledger"]')!
    expect(unpubMiniAppBtn).not.toBeNull()
    await act(async () => { unpubMiniAppBtn.click() })
    await flushPromises()
    expect(calls.some(c => c.op === 'miniapps.visibility.unpublish' && (c.params as { extensionId: string }).extensionId === 'mp-ledger')).toBe(true)

    // 1-click Music 上架 -> auto-jumps to 已上架 → 全部 with 刚刚上架 highlight + banner!
    const pubMusicBtn = el.querySelector<HTMLButtonElement>('[data-my-music-publish="mw-mine-1"]')!
    expect(pubMusicBtn).not.toBeNull()
    await act(async () => { pubMusicBtn.click() })
    await flushPromises(6)

    expect(el.querySelector('[data-unified-market-section="published"]')?.getAttribute('aria-selected')).toBe('true')
    expect(el.querySelector('[data-unified-market-category="all"]')?.getAttribute('aria-selected')).toBe('true')
    expect(el.querySelector('[data-unified-market-highlight-banner="true"]')?.textContent).toContain('「星夜协奏曲」已上架，已为你置顶展示')
    expect(el.querySelector('[data-unified-market-just-published="true"]')).not.toBeNull()
  })

  it('converges Appearance Settings theme market entry and triggers auto-jump on Theme publish', async () => {
    const showMarketplaceSpy = vi.spyOn(arkmeUi, 'showMarketplace')
    const onClose = vi.fn()
    const settingsEl = renderNode(<ArkmeAppearanceSettings onRequestCloseDialog={onClose} />)

    // Old embedded theme-market-panel is gone; replaced by 前往统一市集 · 主题 →
    expect(settingsEl.querySelector('[data-arkme-owned="theme-market-panel"]')).toBeNull()
    const jumpBtn = settingsEl.querySelector<HTMLButtonElement>('[data-arkme-open-unified-theme-market="true"]')!
    expect(jumpBtn).not.toBeNull()
    expect(jumpBtn.textContent).toContain('前往统一市集 · 主题')

    await act(async () => { jumpBtn.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(showMarketplaceSpy).toHaveBeenCalledWith({ section: 'published', category: 'theme' })

    // Publishing a theme via ArkmeThemeShareDialog triggers auto-jump to 已上架 → 全部
    const blue = APPEARANCE_PRESETS.find(p => p.token === 'blue')!.theme
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async op => {
      if (op === 'appearance.theme.share.create') return { sid: 'sid_theme_jump', url: 'https://jiwo.cc/s/sid_theme_jump#theme' }
      if (op === 'appearance.theme.market.publish') return { created: true, state: 'published', recordUid: 'rec_theme_jump' }
      return {}
    })
    const onDialogClose = vi.fn()
    const dialogEl = renderNode(<ArkmeThemeShareDialog theme={{ ...blue, name: '新晴主题' }} onClose={onDialogClose} />)
    const publishBtn = [...dialogEl.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('上架市场'))!
    await act(async () => { publishBtn.click() })
    await flushPromises()

    expect(onDialogClose).toHaveBeenCalledTimes(1)
    expect(showMarketplaceSpy).toHaveBeenCalledWith({
      section: 'published',
      category: 'all',
      forceLatestSort: true,
      highlight: { category: 'theme', id: 'rec_theme_jump', title: '新晴主题' },
    })
  })

  it('auto-jumps on Sticker first private→approved public publish and respects MiniApp capability upgrade deep link', async () => {
    const showMarketplaceSpy = vi.spyOn(arkmeUi, 'showMarketplace')
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async op => {
      if (op === 'sticker-packs.detail') {
        return {
          visibility_outcome: 'full',
          pack_id: 'stk-my-new',
          version: '1.0.0',
          visibility: 'private',
          is_author: true,
          is_subscribed: false,
          manifest: {
            pack_id: 'stk-my-new',
            name: '打工猫猫套包',
            cover_sticker_id: 'st-1',
            pack_mode: 'static',
            items: [{
              sticker_id: 'st-1',
              caption: '加油',
              thumb_url: 'https://cdn.example/st1.png',
              preview_url: 'https://cdn.example/st1.png',
              is_animated: false,
            }],
          },
        }
      }
      if (op === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-my-new', items: [], hasMore: false, totalCount: 0 }
      if (op === 'sticker-packs.visibility.update') {
        return { pack_id: 'stk-my-new', visibility: 'public', review_status: 'approved' }
      }
      if (op === 'extensions.updates') return []
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'appearance.theme.market.query') return { items: [], hasMore: false }
      if (op === 'sticker-packs.author.list') return { items: [], has_more: false }
      if (op === 'music-works.mine.list') return { items: [], has_more: false }
      if (op === 'extensions.mine.list') {
        return {
          items: [{
            ownedRef: 'owned-cap-1',
            name: '习惯打卡',
            description: '每日习惯追踪',
            states: ['published'],
            halves: { host: false, client: false },
            published: {
              extensionId: 'mp-habit',
              version: '1.0.0',
              visibility: 'private',
              status: 'active',
              artifactKind: 'arkme-miniapp',
              platformCapabilities: [{
                capability_id: 'activity_semantic_v1',
                title: '应用内活动足迹',
                tier: 'recommended',
                status: 'not_adopted',
                arko_upgrade_prompt: '升级习惯打卡以适配应用内活动足迹',
              }],
              pendingCapabilityUpgrades: ['activity_semantic_v1'],
            },
            publish: { allowed: false, reason: '已发布' },
          }],
          warnings: [],
          pendingCapabilityUpgradeSummary: {
            pending_app_count: 1,
            capabilities: [{
              capability_id: 'activity_semantic_v1',
              title: '应用内活动足迹',
              tier: 'recommended',
              affected_app_count: 1,
              author_upgrade_hint: '升级后可记录应用内足迹',
            }],
          },
        }
      }
      return {}
    })

    // 1. Sticker first private -> approved public publish auto-jumps to 已上架 → 全部
    const onStickerClose = vi.fn()
    renderNode(<ArkmeStickerDetailModal packId="stk-my-new" onClose={onStickerClose} />)
    await flushPromises(6)
    const manageBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent?.includes('上架') || b.textContent?.includes('管理'),
    )
    if (manageBtn) {
      await act(async () => { manageBtn.click() })
      await flushPromises()
    }
    const portraitCheckbox = document.body.querySelector<HTMLInputElement>('[data-arkme-author-portrait-confirm="true"]')
    expect(portraitCheckbox).not.toBeNull()
    await act(async () => { portraitCheckbox!.click() })
    const publishBtn = document.body.querySelector<HTMLButtonElement>('[data-arkme-author-publish-btn="true"]')!
    await act(async () => { publishBtn.click() })
    await flushPromises(6)

    expect(onStickerClose).toHaveBeenCalledTimes(1)
    expect(showMarketplaceSpy).toHaveBeenCalledWith({
      section: 'published',
      category: 'all',
      forceLatestSort: true,
      highlight: { category: 'sticker', id: 'stk-my-new', title: '打工猫猫套包' },
    })

    // 2. NotificationCenter MiniApp capability upgrade deep link lands directly on 我的作品 → 小程序 with upgradeOnly
    const mpEl = renderNode(
      <ArkmeUnifiedMarketPage
        currentUserId={742}
        initialMarketplaceIntent={{
          revision: 9,
          tab: 'mine',
          scope: 'miniapp',
          upgradeOnly: true,
          capabilityId: 'activity_semantic_v1',
        }}
      />,
    )
    await flushPromises(6)
    expect(mpEl.querySelector('[data-unified-market-section="mine"]')?.getAttribute('aria-selected')).toBe('true')
    expect(mpEl.querySelector('[data-unified-market-category="miniapp"]')?.getAttribute('aria-selected')).toBe('true')
    expect(mpEl.querySelector('[data-miniapp-upgrade-summary="true"]')?.textContent).toContain('平台新增能力：1 个小程序可一键升级兼容')
    expect(mpEl.querySelector('[data-miniapp-upgrade-button="mp-habit"]')).not.toBeNull()
  })

  it('retries music-works.detail playback cleanly when play is clicked after an initial detail failure', async () => {
    let detailAttempts = 0
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async op => {
      if (op === 'music-works.detail') {
        detailAttempts += 1
        if (detailAttempts === 1) throw new Error('网络抖动，请重试')
        return {
          work_id: 'mw-retry-1',
          title: '海风练习曲',
          audio_url: 'https://cdn.example.com/sea-breeze.mp3',
          duration_ms: 120_000,
          visibility: 'public',
          status: 'active',
          listener_count: 1,
          play_count: 2,
          comment_count: 0,
          derivatives_count: 0,
          created_at: 1_760_000_000_000,
          updated_at: 1_760_000_000_000,
          author: { user_id: 742, nick_name: '创作者' },
        }
      }
      return {}
    })

    const work = {
      work_id: 'mw-retry-1',
      title: '海风练习曲',
      duration_ms: 120_000,
      visibility: 'public' as const,
      status: 'active' as const,
      listener_count: 1,
      play_count: 2,
      comment_count: 0,
      derivatives_count: 0,
      created_at: 1_760_000_000_000,
      updated_at: 1_760_000_000_000,
      author: { user_id: 742, nick_name: '创作者' },
    }

    let playing = true
    const renderBar = () => {
      const node = <ArkmeUnifiedMarketMusicBar
        work={work}
        queue={[work]}
        playing={playing}
        onPlayingChange={next => {
          playing = next
          act(() => { root!.render(
            <ArkmeUnifiedMarketMusicBar
              work={work}
              queue={[work]}
              playing={playing}
              onPlayingChange={n => { playing = n }}
              onSelectWork={() => undefined}
              onClose={() => undefined}
            />,
          ) })
        }}
        onSelectWork={() => undefined}
        onClose={() => undefined}
      />
      if (!root) return renderNode(node)
      act(() => { root!.render(node) })
      return container!
    }

    const el = renderBar()
    await flushPromises(6)
    expect(detailAttempts).toBe(1)
    expect(playing).toBe(false)
    expect(el.textContent).toContain('网络抖动，请重试')

    // Clicking Play again on the same track retries music-works.detail and succeeds
    playing = true
    renderBar()
    await flushPromises(6)
    expect(detailAttempts).toBe(2)
    expect(playing).toBe(true)
    expect(el.textContent).not.toContain('网络抖动，请重试')
  })

  it('clears stale post-publish highlight when a subsequent non-highlight navigation intent arrives', async () => {
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async op => {
      if (op === 'appearance.theme.market.list') return { items: [], hasMore: false }
      if (op === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'extensions.catalog.list') return { items: [], has_more: false }
      if (op === 'extensions.updates.list') return []
      if (op === 'music-works.public.list') {
        return {
          items: [{
            work_id: 'mw-hl-1',
            title: '刚上架曲目',
            duration_ms: 90_000,
            visibility: 'public',
            status: 'active',
            listener_count: 0,
            play_count: 0,
            comment_count: 0,
            derivatives_count: 0,
            created_at: 1_760_000_000_000,
            updated_at: 1_760_000_999_000,
            published_at: 1_760_000_999_000,
            author: { user_id: 742, nick_name: '创作者' },
          }],
          has_more: false,
        }
      }
      return {}
    })

    const el = renderNode(
      <ArkmeUnifiedMarketPage
        currentUserId={742}
        initialMarketplaceIntent={{
          revision: 10,
          section: 'published',
          category: 'all',
          forceLatestSort: true,
          highlight: { category: 'music', id: 'mw-hl-1', title: '刚上架曲目' },
        }}
      />,
    )
    await flushPromises(6)
    expect(el.querySelector('[data-unified-market-highlight-banner="true"]')).not.toBeNull()
    expect(el.querySelector('[data-unified-market-just-published="true"]')).not.toBeNull()

    // Subsequent ordinary navigation without highlight clears the stale banner & badge
    act(() => {
      root!.render(
        <ArkmeUnifiedMarketPage
          currentUserId={742}
          initialMarketplaceIntent={{
            revision: 11,
            section: 'published',
            category: 'all',
          }}
        />,
      )
    })
    await flushPromises(6)
    expect(el.querySelector('[data-unified-market-highlight-banner="true"]')).toBeNull()
    expect(el.querySelector('[data-unified-market-just-published="true"]')).toBeNull()
  })

  it('allows full Unified Market browsing and MiniApp opening when Harness is not-installed, gating only isolated Legacy DSH', async () => {
    const startSpy = vi.fn(async () => undefined)
    const installAndStartSpy = vi.fn(async () => undefined)
    ;(window as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine = {
      getState: () => ({
        upright: true,
        status: 'not-installed',
        installed: false,
        lazy: true,
        runtimeMode: 'desktop-upright',
        downloadSizeBytes: 146 * 1024 * 1024,
      }),
      onState: () => () => undefined,
      start: startSpy,
      installAndStart: installAndStartSpy,
      restart: async () => undefined,
      repairSafeMode: async () => undefined,
    }

    const calledOps: string[] = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async op => {
      calledOps.push(op)
      if (op === 'appearance.theme.market.list') return { items: [], hasMore: false }
      if (op === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'music-works.public.list') return { items: [], has_more: false }
      if (op === 'extensions.catalog.list') {
        return {
          items: [{
            extension_id: 'mp-free-1',
            name: '免 DSH 倒计时',
            description: '无需下载 Harness 引擎直接打开',
            visibility: 'public',
            artifact_kind: 'arkme-miniapp',
            latest_stable_version: '1.0.0',
            updated_at: 1_760_000_000_000,
            published_at: 1_760_000_000_000,
          }],
          has_more: false,
        }
      }
      if (op === 'extensions.mine.list') {
        return {
          items: [{
            ownedRef: 'cloud:mp-free-1',
            name: '免 DSH 倒计时',
            description: '我的云端小程序',
            states: ['published'],
            halves: { host: false, client: false },
            published: { extensionId: 'mp-free-1', visibility: 'public', artifactKind: 'arkme-miniapp' },
            publish: { allowed: false, reason: '已发布' },
          }],
          warnings: ['cordis-unavailable'],
        }
      }
      if (op === 'sticker-packs.author.list') return { items: [], has_more: false }
      if (op === 'music-works.mine.list') return { items: [], has_more: false }
      return {}
    })

    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(6)

    // 1. Unified Market renders directly (NOT blocked by DSH install gate), and skips extensions.updates
    expect(el.querySelector('[data-unified-market-page="true"]')).not.toBeNull()
    expect(el.textContent).toContain('免 DSH 倒计时')
    expect(el.querySelector('[data-unified-market-legacy-dsh-gate="true"]')).toBeNull()
    expect(calledOps).not.toContain('extensions.updates')
    expect(startSpy).not.toHaveBeenCalled()
    expect(installAndStartSpy).not.toHaveBeenCalled()

    // 2. Switching to 我的作品 → 小程序 shows cloud MiniApps + non-blocking inline Harness hint
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-section="mine"]')!.click()
    })
    await flushPromises(4)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-category="miniapp"]')!.click()
    })
    await flushPromises(4)
    expect(el.textContent).toContain('免 DSH 倒计时')
    const hint = el.querySelector('[data-unified-market-mine-dsh-hint="true"]')
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toContain('下载并启动引擎')

    // 3. Clicking 桌面插件 opens the isolated Legacy DSH view with Harness prompt + ← 返回市集 escape hatch (no silent download!)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!.click()
    })
    await flushPromises(4)
    expect(el.querySelector('[data-unified-market-legacy-dsh-gate="true"]')).not.toBeNull()
    expect(el.textContent).toContain('下载并启动 Harness 引擎')
    expect(installAndStartSpy).not.toHaveBeenCalled()

    // 4. Clicking ← 返回市集 returns cleanly to Unified Market
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-legacy-dsh-back="true"]')!.click()
    })
    await flushPromises(4)
    expect(el.querySelector('[data-unified-market-page="true"]')).not.toBeNull()
  })

  it('does not auto-start an idle Harness engine on Unified Market entry, only when explicitly entering 桌面插件', async () => {
    const startSpy = vi.fn(async () => undefined)
    ;(window as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine = {
      getState: () => ({
        upright: true,
        status: 'idle',
        installed: true,
        lazy: true,
        runtimeMode: 'desktop-upright',
      }),
      onState: () => () => undefined,
      start: startSpy,
      installAndStart: async () => undefined,
      restart: async () => undefined,
      repairSafeMode: async () => undefined,
    }
    vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false, has_more: false })

    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(4)
    expect(startSpy).not.toHaveBeenCalled()

    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!.click()
    })
    await flushPromises(4)
    expect(startSpy).toHaveBeenCalledTimes(1)
  })

  it('shows honest delete confirmation copy in detailOnly mode and blocks delete with guidance when DSH is not ready (R1-006/R1-010/R1-016)', async () => {
    const { ArkmeMarketplace } = await import('../src/client/ArkmeMarketplace.js')
    const onDeleted = vi.fn()
    const onClose = vi.fn()
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      if (op === 'extensions.install.preview') {
        return {
          extension_id: 'miniapp-owned-1',
          version: '1.0.0',
          manifest: { id: 'miniapp-owned-1', name: '我的小程序', description: 'desc', runtime: 'miniapp' },
        }
      }
      if (op === 'extensions.delete') return { deleted: true, restart_required: false }
      return { items: [], total: 0 }
    })
    renderNode(
      <ArkmeMarketplace
        displayMode="dialog"
        detailOnly
        allowDeleteOwnedDetail
        closeOnDetailClose
        currentUserId={742}
        initialExtensionId="miniapp-owned-1"
        initialMarketplaceIntent={{ revision: 0, tab: 'mine' }}
        onExtensionDeleted={onDeleted}
        onClose={onClose}
      />,
    )
    await flushPromises(6)
    const deleteBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除市集扩展'))
    expect(deleteBtn).toBeDefined()
    await act(async () => { deleteBtn!.click() })
    expect(document.body.textContent).toContain('完整删除会同时卸载当前设备中的本地安装')
    expect(document.body.textContent).not.toContain('不会自动卸载当前设备中的本地副本')
    const confirmBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('确认删除'))
    expect(confirmBtn).toBeDefined()
    await act(async () => { confirmBtn!.click() })
    await flushPromises(4)
    expect(clientApi.callArkme).toHaveBeenCalledWith('extensions.delete', { extensionId: 'miniapp-owned-1' })
    expect(onDeleted).toHaveBeenCalledWith('miniapp-owned-1', { restartRequired: false })
    expect(onClose).toHaveBeenCalledOnce()

    // When DSH runtime is unavailable, show guidance instead of an always-failing delete button.
    renderNode(
      <ArkmeMarketplace
        displayMode="dialog"
        detailOnly
        deleteOwnedBlockedReason="请先启动桌面插件引擎后再完全删除"
        currentUserId={742}
        initialExtensionId="miniapp-owned-1"
        initialMarketplaceIntent={{ revision: 0, tab: 'mine' }}
      />,
    )
    await flushPromises(6)
    expect([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除市集扩展'))).toBeUndefined()
    expect(document.body.textContent).toContain('请先启动桌面插件引擎后再完全删除')
  })

  it('removes deleted mini-app from allMiniApps/miniAppsItems/myMiniApps and ignores stale in-flight fetches (R1-016)', async () => {
    let resolveStaleAll!: (value: unknown) => void
    let callNum = 0
    ;(window as { arkmeDesktopEngine?: unknown }).arkmeDesktopEngine = {
      getState: () => ({ upright: false, status: 'ready', installed: true, lazy: false, runtimeMode: 'desktop' }),
      onState: () => () => undefined,
      start: async () => undefined,
      installAndStart: async () => undefined,
      restart: async () => undefined,
      repairSafeMode: async () => undefined,
    }
    const ownedItem = {
      ownedRef: 'owned-1', name: '待删小程序', description: 'desc',
      artifactKind: 'arkme-miniapp', publish: { allowed: false },
      published: { extensionId: 'mp-del-1', version: '1.0.0', visibility: 'public', artifactKind: 'arkme-miniapp' },
    }
    const catalogItem = { extension_id: 'mp-del-1', name: '待删小程序', description: 'desc', visibility: 'public', artifact_kind: 'arkme-miniapp' }
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      if (op === 'extensions.catalog.list') {
        callNum += 1
        if (callNum === 1) return { items: [catalogItem], total: 1 }
        return await new Promise(resolve => { resolveStaleAll = resolve })
      }
      if (op === 'extensions.mine.list') return { items: [ownedItem], warnings: [] }
      if (op === 'extensions.install.preview') return { extension_id: 'mp-del-1', version: '1.0.0', manifest: { id: 'mp-del-1', name: '待删小程序', description: 'desc', runtime: 'miniapp' } }
      if (op === 'extensions.delete') return { deleted: true, restart_required: false }
      return { items: [], hasMore: false, has_more: false }
    })
    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(6)
    expect(el.textContent).toContain('待删小程序')
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-section="mine"]')!.click()
    })
    await flushPromises(6)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-category="miniapp"]')!.click()
    })
    await flushPromises(6)
    const detailBtn = [...el.querySelectorAll('button')].find(b => b.textContent?.includes('详情'))
    expect(detailBtn).toBeDefined()
    await act(async () => { detailBtn!.click() })
    await flushPromises(6)
    const deleteBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除市集扩展'))
    expect(deleteBtn).toBeDefined()
    await act(async () => { deleteBtn!.click() })
    await act(async () => {
      [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('确认删除'))!.click()
    })
    await flushPromises(6)
    resolveStaleAll?.({ items: [catalogItem], total: 1 })
    await flushPromises(4)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-section="published"]')!.click()
    })
    await flushPromises(4)
    expect(el.textContent).not.toContain('待删小程序')
    expect(el.textContent).not.toContain('请手动重启 DSH')

    // Also verify restart_required: true preserves restart notice after detailOnly modal closes (R2-004).
    const ownedRestart = {
      ownedRef: 'owned-2', name: '重启小程序', description: 'desc',
      artifactKind: 'arkme-miniapp', publish: { allowed: false },
      published: { extensionId: 'mp-del-2', version: '1.0.0', visibility: 'public', artifactKind: 'arkme-miniapp' },
    }
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      if (op === 'extensions.mine.list') return { items: [ownedRestart], warnings: [] }
      if (op === 'extensions.install.preview') return { extension_id: 'mp-del-2', version: '1.0.0', manifest: { id: 'mp-del-2', name: '重启小程序', description: 'desc', runtime: 'miniapp' } }
      if (op === 'extensions.delete') return { deleted: true, restart_required: true }
      return { items: [], hasMore: false, has_more: false }
    })
    const el2 = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(6)
    await act(async () => {
      el2.querySelector<HTMLButtonElement>('[data-unified-market-section="mine"]')!.click()
    })
    await flushPromises(6)
    await act(async () => {
      el2.querySelector<HTMLButtonElement>('[data-unified-market-category="miniapp"]')!.click()
    })
    await flushPromises(6)
    await act(async () => { [...el2.querySelectorAll('button')].find(b => b.textContent?.includes('详情'))!.click() })
    await flushPromises(6)
    await act(async () => { [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除市集扩展'))!.click() })
    await act(async () => { [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('确认删除'))!.click() })
    await flushPromises(6)
    expect(el2.textContent).toContain('请手动重启 DSH')
  })

  it('mounts ArkmeSubscribedStickersModal standalone without prefetching discover or author packs (D12)', async () => {
    const { ArkmeSubscribedStickersModal } = await import('../src/client/ArkmeSubscribedStickersModal.js')
    const ops: string[] = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      ops.push(op)
      if (op === 'sticker-packs.subscriptions.list') {
        return {
          items: [{
            pack_id: 'stk-sub-only-1',
            pack_version: '1.0.0',
            availability_status: 'available',
            summary: { pack_id: 'stk-sub-only-1', name: '独立订阅贴纸', pack_mode: 'static', sticker_count: 6, subscriber_count: 10, visibility: 'public' },
          }],
        }
      }
      return { items: [], has_more: false }
    })
    const onClose = vi.fn()
    renderNode(<ArkmeSubscribedStickersModal currentUserId={742} onClose={onClose} />)
    await flushPromises(6)
    expect(document.body.textContent).toContain('独立订阅贴纸')
    expect(ops).toContain('sticker-packs.subscriptions.list')
    expect(ops).not.toContain('sticker-packs.market.list')
    expect(ops).not.toContain('sticker-packs.author.list')
  })

  it('mounts ArkmeExtensionDetailModal standalone with honest delete copy and blocked guidance (D12)', async () => {
    const { ArkmeExtensionDetailModal } = await import('../src/client/ArkmeExtensionDetailModal.js')
    const onDeleted = vi.fn()
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      if (op === 'extensions.install.preview') {
        return {
          extension_id: 'mp-standalone-1',
          version: '1.2.0',
          manifest: { id: 'mp-standalone-1', name: '独立详情小程序', description: 'standalone', runtime: 'miniapp' },
        }
      }
      if (op === 'extensions.delete') return { deleted: true, restart_required: false }
      return { items: [], total: 0 }
    })
    renderNode(
      <ArkmeExtensionDetailModal
        extensionId="mp-standalone-1"
        isOwned
        allowDeleteOwnedDetail
        currentUserId={742}
        onExtensionDeleted={onDeleted}
      />,
    )
    await flushPromises(6)
    expect(document.body.textContent).toContain('独立详情小程序')
    await act(async () => {
      [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除市集扩展'))!.click()
    })
    expect(document.body.textContent).toContain('完整删除会同时卸载当前设备中的本地安装')
    await act(async () => {
      [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('确认删除'))!.click()
    })
    await flushPromises(4)
    expect(onDeleted).toHaveBeenCalledWith('mp-standalone-1', { restartRequired: false })
  })

  it('catches lazy legacy DSH chunk 404 and network errors locally with retry and return controls (R1-001)', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      if (op === 'extensions.updates') return []
      if (op === 'extensions.installed-list') return []
      if (op === 'extensions.my-list') return { items: [], total: 0 }
      if (op === 'extensions.catalog.list') return { items: [], total: 0 }
      if (op === 'extensions.classification.tree') return { status: 'ready', categories: [], total_extensions: 0, total_categories: 0 }
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'appearance.theme.market.query') return { items: [], hasMore: false }
      return { items: [], has_more: false }
    })

    // Case 1: 404 chunk failure -> shows local error UI, retry after clearing fault recovers into legacy DSH view.
    marketplaceFault.error = new Error('Failed to fetch dynamically imported module: ArkmeMarketplace.js (404)')
    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(4)
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!.click()
    })
    for (let i = 0; i < 50 && !el.querySelector('[data-legacy-dsh-load-error="true"]'); i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    expect(el.querySelector('[data-legacy-dsh-load-error="true"]')).not.toBeNull()
    expect(el.querySelector('[data-legacy-dsh-retry="true"]')).not.toBeNull()
    expect(el.querySelector('[data-legacy-dsh-fallback-back="true"]')).not.toBeNull()

    marketplaceFault.error = undefined
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-legacy-dsh-retry="true"]')!.click()
    })
    for (let i = 0; i < 50 && !el.querySelector('[data-legacy-dsh-market-header="true"]'); i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    expect(el.querySelector('[data-legacy-dsh-market-header="true"]'), el.textContent ?? '').not.toBeNull()

    // Case 2: fresh mount with network failure -> return button restores Unified Market without unmounting outer shell
    // and clears the rejected lazy wrapper so a later re-entry succeeds once the network recovers.
    marketplaceFault.error = new TypeError('NetworkError when attempting to fetch resource')
    const el2 = renderNode(<ArkmeUnifiedMarketPage currentUserId={742} />)
    await flushPromises(4)
    await act(async () => {
      el2.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!.click()
    })
    for (let i = 0; i < 50 && !el2.querySelector('[data-legacy-dsh-load-error="true"]'); i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    expect(el2.querySelector('[data-legacy-dsh-load-error="true"]')).not.toBeNull()
    await act(async () => {
      el2.querySelector<HTMLButtonElement>('[data-legacy-dsh-fallback-back="true"]')!.click()
    })
    await flushPromises(4)
    expect(el2.querySelector('[data-unified-market-page="true"]')).not.toBeNull()

    marketplaceFault.error = undefined
    await act(async () => {
      el2.querySelector<HTMLButtonElement>('[data-unified-market-legacy-dsh-entry="true"]')!.click()
    })
    for (let i = 0; i < 50 && !el2.querySelector('[data-legacy-dsh-market-header="true"]'); i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    expect(el2.querySelector('[data-legacy-dsh-market-header="true"]')).not.toBeNull()
    consoleErrorSpy.mockRestore()
  })

  it('displays active_installer_count with top_installers avatars on MiniApp cards and opens paginated people modal without launching MiniApp', async () => {
    const openCalls: string[] = []
    const peopleCalls: Array<{ extensionId?: string; cursor?: string }> = []

    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      if (op === 'extensions.updates') return []
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'appearance.theme.market.query') return { items: [], hasMore: false }
      if (op === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (op === 'music-works.public.list') return { items: [], has_more: false }
      if (op === 'extensions.catalog.list') {
        return {
          items: [
            {
              extension_id: 'mp-attendance-official',
              name: '考勤打卡',
              description: '团队考勤打卡小程序',
              visibility: 'public',
              trust_tier: 'official',
              artifact_kind: 'arkme-miniapp',
              publisher_type: 'team',
              publisher_team_id: 2,
              author_nick_name: '即我',
              active_installer_count: 5,
              top_installers: [
                { user_id: 11, jotmo_id: 'arkmets', nick_name: 'Tison', head_img: 'av_11' },
                { user_id: 22, jotmo_id: 'alice', nick_name: 'Alice', head_img: 'av_22' },
              ],
              public_published_at: 1_760_000_500_000,
            },
          ],
          total: 1,
        }
      }
      if (op === 'miniapps.desktop.open') {
        openCalls.push(String((params as { extensionId?: string } | undefined)?.extensionId ?? ''))
        return {}
      }
      if (op === 'miniapps.installers.list') {
        const p = (params ?? {}) as { extensionId?: string; cursor?: string }
        peopleCalls.push({ extensionId: p.extensionId, cursor: p.cursor })
        if (!p.cursor) {
          return {
            extension_id: 'mp-attendance-official',
            total_installers: 5,
            items: [
              { user_id: 11, jotmo_id: 'arkmets', nick_name: 'Tison', head_img: 'av_11', installed_at: 1_760_000_500_000 },
              { user_id: 22, jotmo_id: 'alice', nick_name: 'Alice', head_img: 'av_22', installed_at: 1_760_000_400_000 },
            ],
            has_more: true,
            next_cursor: '2',
          }
        }
        return {
          extension_id: 'mp-attendance-official',
          total_installers: 5,
          items: [
            { user_id: 33, jotmo_id: 'bob', nick_name: 'Bob', installed_at: 1_760_000_300_000 },
          ],
          has_more: false,
        }
      }
      if (op === 'extensions.mine.list') {
        return {
          items: [
            {
              ownedRef: 'cloud:mp-owned-1',
              name: '我的官方小工具',
              description: '测试计数',
              states: ['published'],
              halves: { host: false, client: false },
              published: {
                extensionId: 'mp-owned-1',
                version: '1.0.0',
                visibility: 'public',
                status: 'active',
                artifactKind: 'arkme-miniapp',
                activeInstallerCount: 3,
                topInstallers: [{ user_id: 11, nick_name: 'Tison' }],
              },
              publish: { allowed: false, reason: '已发布' },
            },
          ],
          warnings: [],
        }
      }
      return { items: [], has_more: false }
    })

    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={11} />)
    await flushPromises()

    const pill = el.querySelector<HTMLButtonElement>('[data-unified-market-miniapp-people="mp-attendance-official"]')
    expect(pill).not.toBeNull()
    expect(pill?.textContent).toContain('5 人在用')

    await act(async () => { pill!.click() })
    await flushPromises()

    // Clicking the people pill MUST NOT launch the miniapp
    expect(openCalls).toHaveLength(0)
    expect(peopleCalls).toEqual([{ extensionId: 'mp-attendance-official', cursor: undefined }])
    const modal = el.querySelector('[data-miniapp-people-modal="mp-attendance-official"]')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('正在使用的人（5）')
    expect(modal?.textContent).toContain('Tison')
    expect(modal?.textContent).toContain('@arkmets')
    expect(modal?.textContent).toContain('Alice')

    const loadMoreBtn = modal!.querySelector<HTMLButtonElement>('[data-miniapp-people-load-more="true"]')
    expect(loadMoreBtn).not.toBeNull()
    await act(async () => { loadMoreBtn!.click() })
    await flushPromises()
    expect(peopleCalls).toHaveLength(2)
    expect(peopleCalls[1]).toEqual({ extensionId: 'mp-attendance-official', cursor: '2' })
    expect(modal?.textContent).toContain('Bob')

    const closeBtn = modal!.querySelector<HTMLButtonElement>('[data-miniapp-people-close="true"]')!
    await act(async () => { closeBtn.click() })
    await flushPromises()
    expect(el.querySelector('[data-miniapp-people-modal="mp-attendance-official"]')).toBeNull()

    // Switch to 我的作品 and verify MyMiniAppCard renders activeInstallerCount pill too
    const mineTab = el.querySelector<HTMLButtonElement>('[data-unified-market-section="mine"]')!
    await act(async () => { mineTab.click() })
    await flushPromises()
    const myPill = el.querySelector<HTMLButtonElement>('[data-unified-market-miniapp-people="mp-owned-1"]')
    expect(myPill).not.toBeNull()
    expect(myPill?.textContent).toContain('3 人在用')
  })

  it('handles people modal load-more error/retry, incomplete cursor notice, resolveMiniAppInstallerCount sanitization, and host-route clamping', async () => {
    const { resolveMiniAppInstallerCount } = await import('../src/client/ArkmeUnifiedMarketCards.js')
    const { ArkmeExtensionDetailModal } = await import('../src/client/ArkmeExtensionDetailModal.js')
    const { extensionsMiniAppsRemoteHostRoutes } = await import('../src/host-routes/extensions-miniapps-remote.js')

    // 1. resolveMiniAppInstallerCount prefers active_installer_count, falls back to install_user_count, and sanitizes negatives/NaN
    expect(resolveMiniAppInstallerCount({ active_installer_count: 7, install_user_count: 2 })).toBe(7)
    expect(resolveMiniAppInstallerCount({ active_installer_count: 0, install_user_count: 4 })).toBe(0)
    expect(resolveMiniAppInstallerCount({ install_user_count: 4 })).toBe(4)
    expect(resolveMiniAppInstallerCount({ active_installer_count: -3 })).toBe(0)
    expect(resolveMiniAppInstallerCount({ active_installer_count: Number.NaN })).toBe(0)

    // 2. Host-route parameter validation & clamping for miniapps.installers.list
    const routeCalls: Array<{ extension_id: string; limit?: number; cursor?: string }> = []
    const mockCtx = (params: Record<string, unknown>) => ({
      params,
      requestSignal: undefined,
      cloudMarketClient: {
        listMiniAppInstallers: async (input: { extension_id: string; limit?: number; cursor?: string }) => {
          routeCalls.push(input)
          return { extension_id: input.extension_id, total_installers: 1, items: [], has_more: false }
        },
      },
    })
    await expect(
      extensionsMiniAppsRemoteHostRoutes['miniapps.installers.list']!(mockCtx({ extensionId: '   ' }) as never),
    ).rejects.toThrow('小程序 ID 不能为空')
    await extensionsMiniAppsRemoteHostRoutes['miniapps.installers.list']!(mockCtx({ extensionId: 'mp-1', limit: 999, cursor: '   ' }) as never)
    await extensionsMiniAppsRemoteHostRoutes['miniapps.installers.list']!(mockCtx({ extensionId: 'mp-2', limit: 0, cursor: 'c2' }) as never)
    expect(routeCalls).toEqual([
      { extension_id: 'mp-1', limit: 50 },
      { extension_id: 'mp-2', limit: 1, cursor: 'c2' },
    ])

    // 3. People modal shows inline error & retry on page-2 failure, then recovers; incomplete cursor shows hint
    let page2Attempt = 0
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      if (op === 'extensions.updates') return []
      if (op === 'sticker-packs.subscriptions.list') return { items: [] }
      if (op === 'appearance.theme.market.query') return { items: [], hasMore: false }
      if (op === 'sticker-packs.market.list') return { items: [], has_more: false }
      if (op === 'music-works.public.list') return { items: [], has_more: false }
      if (op === 'extensions.catalog.list') {
        return {
          items: [{
            extension_id: 'mp-retry-test',
            name: '重试测试应用',
            description: '分页容错',
            visibility: 'public',
            artifact_kind: 'arkme-miniapp',
            active_installer_count: 4,
            top_installers: [{ user_id: 11, nick_name: 'Tison', head_img: 'av_11' }],
            public_published_at: 1_760_000_500_000,
          }],
          total: 1,
        }
      }
      if (op === 'miniapps.installers.list') {
        const p = (params ?? {}) as { cursor?: string }
        if (!p.cursor) {
          return {
            extension_id: 'mp-retry-test',
            total_installers: 4,
            items: [{ user_id: 11, nick_name: 'Tison', installed_at: 1_760_000_500_000 }],
            has_more: true,
            next_cursor: 'p2',
          }
        }
        page2Attempt += 1
        if (page2Attempt === 1) throw new Error('网络抖动')
        return {
          extension_id: 'mp-retry-test',
          total_installers: 4,
          items: [{ user_id: 22, nick_name: 'Alice', installed_at: 1_760_000_400_000 }],
          has_more: true,
          next_cursor: '',
        }
      }
      if (op === 'extensions.my-list') {
        return {
          items: [{
            extension_id: 'mp-owned-preview',
            name: '我的考勤',
            description: '描述',
            visibility: 'public',
            artifact_kind: 'arkme-miniapp',
            latest_stable_version: '1.0.0',
            active_installer_count: 9,
          }],
          total: 1,
        }
      }
      if (op === 'extensions.install.preview') {
        return {
          extension_id: 'mp-owned-preview',
          version: '1.0.0',
          manifest: { name: '我的考勤', description: '描述', version: '1.0.0', permissions: [] },
        }
      }
      if (op === 'extensions.installed-list') return []
      if (op === 'extensions.reviews.list') return { items: [], total: 0 }
      return { items: [], has_more: false }
    })

    const el = renderNode(<ArkmeUnifiedMarketPage currentUserId={11} />)
    await flushPromises()
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-unified-market-miniapp-people="mp-retry-test"]')!.click()
    })
    await flushPromises()
    const modal = el.querySelector('[data-miniapp-people-modal="mp-retry-test"]')!
    await act(async () => {
      modal.querySelector<HTMLButtonElement>('[data-miniapp-people-load-more="true"]')!.click()
    })
    await flushPromises()
    expect(modal.querySelector('[data-miniapp-people-load-more-error="true"]')?.textContent).toContain('网络抖动')
    await act(async () => {
      modal.querySelector<HTMLButtonElement>('[data-miniapp-people-retry-more="true"]')!.click()
    })
    await flushPromises()
    expect(modal.querySelector('[data-miniapp-people-load-more-error="true"]')).toBeNull()
    expect(modal.textContent).toContain('Alice')
    expect(modal.querySelector('[data-miniapp-people-incomplete="true"]')).not.toBeNull()

    // 4. F1 regression: isOwned detail modal with successful preview preserves active_installer_count metric
    renderNode(
      <ArkmeExtensionDetailModal extensionId="mp-owned-preview" isOwned onClose={() => undefined} />,
    )
    await flushPromises(6)
    expect(document.body.querySelector('[data-extension-detail-metrics="compact"]')?.textContent).toContain('9')
  }, 15_000)
})
