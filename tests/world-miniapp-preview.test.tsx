// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeWorldExtensionPublication, ArkmeWorldFeedItem } from '../src/types.js'
import {
  ArkmeTimelinePublicNote,
  worldTimelineCardLinkChip,
  worldTimelineCardVisibleText,
} from '../src/client/ArkmeTimelinePublicNote.js'
import {
  isWorldMiniAppPublication,
  worldMiniAppActionLabel,
  worldMiniAppCategoryLabel,
  worldMiniAppDataSourceSummary,
  worldMiniAppHasMotionPreview,
  worldMiniAppShowsSyntheticBadge,
  WorldMiniAppPreviewCard,
} from '../src/client/WorldMiniAppPreviewCard.js'
import { TimelineWorldCardStore, collectWorldItemMediaRefs } from '../src/client/timeline-world-card-store.js'
import { callArkme } from '../src/client/api.js'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  openMiniApp: vi.fn(),
}))

vi.mock('../src/sdk/index.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/sdk/index.js')>()
  return {
    ...actual,
    callArkme: (...args: Parameters<typeof callArkme>) => callArkme(...args),
    createArkmeSdk: () => ({ readWorldRecord: mocks.read }),
  }
})
vi.mock('../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/api.js')>()
  return {
    ...actual,
    callArkme: vi.fn(),
  }
})
vi.mock('../src/client/miniapp-window.js', () => ({
  openMiniAppInWindowOrFallback: (...args: unknown[]) => mocks.openMiniApp(...args),
}))
vi.mock('../src/client/world-image-cache.js', () => ({
  cachedWorldImageDataUrl: (ref: string) => `data:image/png;base64,${ref}`,
  loadWorldImageDataUrl: vi.fn(async (ref: string) => `data:image/png;base64,${ref}`),
  subscribeWorldImageInvalidation: vi.fn(() => () => {}),
  invalidateWorldImages: vi.fn(),
}))

function makeMiniAppPublication(
  overrides: Partial<ArkmeWorldExtensionPublication> = {},
): ArkmeWorldExtensionPublication {
  return {
    extensionId: 'mp-1234567890abcdef1234567890abcdef',
    version: '1.2.0',
    name: '星海消消乐',
    description: '30 秒一局轻松消除',
    artifactKind: 'arkme-miniapp',
    share: {
      ref: 'extshare_0123456789abcdef0123456789abcdef',
      url: 'https://jiwo.cc/app/share/extension/extshare_0123456789abcdef0123456789abcdef',
    },
    iconRef: 'icon_v1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    previewRefs: ['poster_1.jpg'],
    ageRating: '12+',
    previewBundle: {
      state: 'ready',
      kind: 'game_gameplay',
      source: 'auto_sandbox',
      dominantColor: '#2D5BFF',
      hookTagline: '一指连消，停不下来',
      badges: ['小游戏', '12+'],
      posterRef: 'poster_1.jpg',
      posterImageRef: 'arkme-world-image-v1.poster.sig',
      videoRef: 'loop_1.mp4',
      isSyntheticPreview: true,
      liveEligible: false,
      moderationState: 'approved',
      dataSources: [
        { scope: 'record:read', label: '快记', required: true, defaultRange: 'recent_7d' },
        { scope: 'arrangement:read', label: '日程', required: false, defaultRange: 'recent_30d' },
      ],
    },
    visibility: 'public',
    desktopRequired: false,
    publishedAtMillis: Date.now() - 60_000,
    ...overrides,
  }
}

function makeMiniAppWorldItem(
  pubOverrides: Partial<ArkmeWorldExtensionPublication> = {},
  itemOverrides: Partial<ArkmeWorldFeedItem> = {},
): ArkmeWorldFeedItem {
  return {
    recordRef: 'world-miniapp-ref',
    authorName: '小明',
    headline: '',
    textContent: '发布了小程序《星海消消乐》\nhttps://jiwo.cc/app/share/extension/extshare_0123456789abcdef0123456789abcdef',
    tags: [],
    templateKind: 1,
    createdAtMillis: 1000,
    publishedAtMillis: Date.now() - 120_000,
    imageRefs: [],
    imageCount: 0,
    videoCount: 0,
    voiceCount: 0,
    extendCount: 12,
    recordType: 'extension_publication',
    extensionPublication: makeMiniAppPublication(pubOverrides),
    ...itemOverrides,
  }
}

describe('WorldMiniAppPreviewCard & chat timeline MiniApp world card', () => {
  let host: HTMLDivElement
  let root: Root
  let store: TimelineWorldCardStore

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    mocks.read.mockReset().mockResolvedValue(makeMiniAppWorldItem())
    mocks.openMiniApp.mockReset().mockResolvedValue({ ok: true })
    vi.mocked(callArkme).mockReset().mockResolvedValue({ items: [], total: 0, hasMore: false } as never)
    store = new TimelineWorldCardStore({
      readRecord: (ref, signal) => mocks.read(ref, signal),
      debounceMillis: 0,
      bindGlobals: false,
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    store.dispose()
    host.remove()
    vi.unstubAllGlobals()
  })

  it('classifies miniapp vs sticker pack vs desktop plugin and computes preview metadata accurately', () => {
    const gamePub = makeMiniAppPublication()
    expect(isWorldMiniAppPublication(gamePub)).toBe(true)
    expect(worldMiniAppCategoryLabel(gamePub)).toBe('小游戏')
    expect(worldMiniAppShowsSyntheticBadge(gamePub)).toBe(true)
    expect(worldMiniAppHasMotionPreview(gamePub)).toBe(true)
    expect(worldMiniAppDataSourceSummary(gamePub)).toBe('快记 · 日程')
    expect(worldMiniAppActionLabel(gamePub, true)).toBe('试玩')
    expect(worldMiniAppActionLabel(gamePub, false)).toBe('立即试玩')

    const stickerPub = makeMiniAppPublication({ artifactKind: 'arkme-sticker-pack', extensionId: 'stk-abc' })
    expect(isWorldMiniAppPublication(stickerPub)).toBe(false)

    const desktopPluginPub = makeMiniAppPublication({ artifactKind: '', extensionId: 'ext-abc', desktopRequired: true })
    expect(isWorldMiniAppPublication(desktopPluginPub)).toBe(false)

    const restrictedPub = makeMiniAppPublication({
      previewBundle: {
        ...makeMiniAppPublication().previewBundle!,
        state: 'restricted',
      },
    })
    expect(worldMiniAppShowsSyntheticBadge(restrictedPub)).toBe(false)
    expect(worldMiniAppHasMotionPreview(restrictedPub)).toBe(false)
    expect(worldMiniAppDataSourceSummary(restrictedPub)).toBeUndefined()
    expect(worldMiniAppActionLabel(restrictedPub, true)).toBe('查看')

    // Revocation media cleanup collects sealed MiniApp poster ref
    const refs = collectWorldItemMediaRefs(makeMiniAppWorldItem())
    expect(refs).toContain('arkme-world-image-v1.poster.sig')

    // Visible text & chip helpers reflect MiniApp hook and category instead of legacy plugin boilerplate
    const item = makeMiniAppWorldItem()
    expect(worldTimelineCardVisibleText(item)).toBe('一指连消，停不下来')
    expect(worldTimelineCardLinkChip(item)).toEqual({ kind: 'plugin', label: '小游戏「星海消消乐」' })
  })

  it('renders perceivable preview card in group chat with sibling detail/play/datasource buttons and hot reply count', async () => {
    const onOpenDetail = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="opaque-miniapp-ref"
          authorName="小明"
          memberName="研发-小明"
          isGroup
          accountKey="prod:11"
          store={store}
          onOpenDetail={onOpenDetail}
        />,
      )
    })

    const card = host.querySelector('[data-arkme-world-timeline-card="loaded"]')
    expect(card?.tagName).toBe('DIV')
    expect(host.querySelector('[data-world-miniapp-preview-card="mp-1234567890abcdef1234567890abcdef"]')).not.toBeNull()
    expect(host.querySelector('[data-world-miniapp-synthetic-badge]')?.textContent).toBe('示例效果')
    expect(host.querySelector('[data-world-miniapp-category-badge]')?.textContent).toContain('小游戏 · 12+')
    expect(host.querySelector('[data-world-miniapp-name]')?.textContent).toBe('星海消消乐')
    expect(host.querySelector('[data-world-miniapp-hook]')?.textContent).toBe('一指连消，停不下来')
    expect(host.querySelector('[data-arkme-world-reply-count="12"]')?.getAttribute('data-arkme-world-reply-heat')).toBe('hot')
    // Must NOT render nested buttons
    expect(host.querySelector('button button')).toBeNull()

    // Toggle data sources explanation inline without opening detail or launching miniapp
    const dsTrigger = host.querySelector<HTMLButtonElement>('[data-world-miniapp-datasources-trigger]')
    expect(dsTrigger).not.toBeNull()
    await act(async () => dsTrigger!.click())
    expect(host.querySelector('[data-world-miniapp-datasources-panel]')?.textContent).toContain('快记')
    expect(onOpenDetail).not.toHaveBeenCalled()
    expect(mocks.openMiniApp).not.toHaveBeenCalled()

    // Click sibling "详情" button -> opens World detail
    const detailBtn = host.querySelector<HTMLButtonElement>('[data-world-miniapp-detail]')
    await act(async () => detailBtn!.click())
    expect(onOpenDetail).toHaveBeenCalledTimes(1)

    // Click sibling "试玩" CTA -> launches MiniApp directly without opening World detail again
    const playBtn = host.querySelector<HTMLButtonElement>('[data-world-miniapp-play]')
    await act(async () => playBtn!.click())
    expect(mocks.openMiniApp).toHaveBeenCalledWith(expect.objectContaining({
      extensionId: 'mp-1234567890abcdef1234567890abcdef',
      version: '1.2.0',
      launchSource: 'chat_world_card',
      accountKey: 'prod:11',
    }))
    expect(onOpenDetail).toHaveBeenCalledTimes(1)
  })

  it('renders World variant preview card and hides poster/badges when moderation_state is rejected', async () => {
    const rejectedPub = makeMiniAppPublication({
      previewBundle: {
        ...makeMiniAppPublication().previewBundle!,
        moderationState: 'rejected',
      },
    })
    await act(async () => {
      root.render(<WorldMiniAppPreviewCard publication={rejectedPub} variant="world" />)
    })
    expect(host.querySelector('[data-world-miniapp-variant="world"]')).not.toBeNull()
    expect(host.querySelector('img[src*="arkme-world-image-v1"]')).toBeNull()
    expect(host.querySelector('[data-world-miniapp-synthetic-badge]')).toBeNull()
  })

  it('never launches restricted MiniApps from any button, routes to detail when available, hides CTA in detail drawer, and collapses data sources on transition', async () => {
    const onOpenDetail = vi.fn()
    const normalPub = makeMiniAppPublication()
    const restrictedPub = makeMiniAppPublication({
      previewBundle: {
        ...normalPub.previewBundle!,
        state: 'restricted',
      },
    })

    // 1) Open data sources panel on normal card, then transition to restricted in-place -> panel must close
    await act(async () => {
      root.render(<WorldMiniAppPreviewCard publication={normalPub} variant="chat" onOpenDetail={onOpenDetail} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-world-miniapp-datasources-trigger]')?.click()
    })
    expect(host.querySelector('[data-world-miniapp-datasources-panel]')).not.toBeNull()

    await act(async () => {
      root.render(<WorldMiniAppPreviewCard publication={restrictedPub} variant="chat" onOpenDetail={onOpenDetail} />)
    })
    expect(host.querySelector('[data-world-miniapp-datasources-panel]')).toBeNull()
    expect(host.querySelector('[data-world-miniapp-datasources-trigger]')).toBeNull()

    // 2) Clicking stage, identity, detail, and CTA on restricted chat card must NEVER launch MiniApp
    for (const selector of ['[data-world-miniapp-stage-trigger]', '[data-world-miniapp-detail]', '[data-world-miniapp-play]']) {
      await act(async () => {
        host.querySelector<HTMLButtonElement>(selector)?.click()
      })
    }
    expect(mocks.openMiniApp).not.toHaveBeenCalled()
    expect(onOpenDetail).toHaveBeenCalledTimes(3)

    // 3) Restricted world card inside detail drawer (no onOpenDetail) hides launch CTA and shows restricted notice
    onOpenDetail.mockClear()
    await act(async () => {
      root.render(<WorldMiniAppPreviewCard publication={restrictedPub} variant="world" />)
    })
    expect(host.querySelector('[data-world-miniapp-play]')).toBeNull()
    expect(host.querySelector('[data-world-miniapp-restricted-notice]')?.textContent).toContain('隐私保护')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-world-miniapp-stage-trigger]')?.click()
    })
    expect(mocks.openMiniApp).not.toHaveBeenCalled()
  })
})
