// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeWorldFeedItem } from '../src/types.js'
import {
  ArkmeTimelinePublicNote,
  WORLD_REPLY_HOT_THRESHOLD,
  WorldStructuredDetailFallback,
  formatWorldMediaClock,
  formatWorldReplyCount,
  worldPostRelativeTime,
  worldTimelineCardLinkChip,
  worldTimelineCardMediaItems,
  worldTimelineCardVisibleText,
} from '../src/client/ArkmeTimelinePublicNote.js'
import { ArkmeWorldRecordDetail } from '../src/client/ArkmeWorldRecordDetail.js'
import { TimelineWorldCardStore } from '../src/client/timeline-world-card-store.js'
import { ArkmeClientError } from '../src/sdk/index.js'
import { callArkme } from '../src/client/api.js'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('../src/sdk/index.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/sdk/index.js')>()
  return {
    ...actual,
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
vi.mock('../src/client/world-image-cache.js', () => ({
  cachedWorldImageDataUrl: (ref: string) => `data:image/png;base64,${ref}`,
  loadWorldImageDataUrl: vi.fn(async (ref: string) => `data:image/png;base64,${ref}`),
  subscribeWorldImageInvalidation: vi.fn(() => () => {}),
  invalidateWorldImages: vi.fn(),
}))

function makeNote(overrides: Partial<ArkmeWorldFeedItem> = {}): ArkmeWorldFeedItem {
  return {
    recordRef: 'world-ref',
    authorName: '小明',
    headline: '周末徒步记录',
    textContent: '世界中的完整正文',
    tags: [],
    templateKind: 1,
    createdAtMillis: 1000,
    publishedAtMillis: Date.now() - 120_000,
    imageRefs: [],
    imageCount: 0,
    videoCount: 0,
    voiceCount: 0,
    extendCount: 3,
    ...overrides,
  }
}

describe('ArkmeTimelinePublicNote', () => {
  let host: HTMLDivElement
  let root: Root
  let store: TimelineWorldCardStore

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    mocks.read.mockReset().mockResolvedValue(makeNote())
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

  it('hydrates inline World content card in group chat with sender name, header, body, footer, and invokes onOpenDetail', async () => {
    const onOpenDetail = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="opaque-timeline-ref"
          authorName="小明"
          memberName="研发-小明"
          isGroup
          accountKey="prod:11"
          store={store}
          onOpenDetail={onOpenDetail}
        />,
      )
    })

    expect(mocks.read).toHaveBeenCalledWith('opaque-timeline-ref', expect.any(AbortSignal))
    const card = document.querySelector<HTMLButtonElement>('[data-arkme-world-timeline-card="loaded"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-world-record-ref')).toBe('world-ref')
    expect(card?.hasAttribute('data-world-detail-content')).toBe(false)
    expect(document.body.textContent).toContain('研发-小明')
    expect(document.body.textContent).toContain('发到了世界')
    expect(document.body.textContent).toContain('周末徒步记录')
    expect(document.body.textContent).toContain('世界中的完整正文')
    expect(host.querySelector('[data-arkme-world-reply-count]')?.textContent).toBe('3')
    expect(document.body.textContent).not.toContain('回应 3')
    expect(document.body.textContent).toContain('查看')

    await act(async () => card!.click())
    expect(onOpenDetail).toHaveBeenCalledWith(expect.objectContaining({ recordRef: 'world-ref', authorName: '研发-小明' }), 'opaque-timeline-ref')
  })

  it('omits top sender name for private chat and right-aligned own posts, and sanitizes legacy Arkme用户 fallback', async () => {
    mocks.read.mockResolvedValueOnce(makeNote({ isSelf: true, authorName: '我' }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="own-ref"
          authorName="我"
          memberName="我自己"
          isGroup
          isOwn
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    expect(document.body.textContent).not.toContain('我自己')
    const ownRow = host.firstElementChild as HTMLElement
    expect(ownRow.style.justifyContent).toBe('flex-end')

    mocks.read.mockResolvedValueOnce(makeNote({ authorName: 'Arkme用户', textContent: '私聊世界卡片' }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="dm-ref"
          authorName="Arkme用户"
          isGroup={false}
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    expect(document.body.textContent).toContain('私聊世界卡片')
    expect(document.body.textContent).not.toContain('Arkme用户')
  })

  it('opens seeded fallback dialog when onOpenDetail is omitted and restores focus on close', async () => {
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="opaque-timeline-ref"
          authorName="小明"
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    const card = document.querySelector<HTMLButtonElement>('[data-arkme-world-timeline-card="loaded"]')!
    card.focus()
    await act(async () => card.click())
    expect(document.querySelector('[aria-label="公开快记详情"]')).not.toBeNull()
    expect(document.body.textContent).toContain('世界中的完整正文')

    const closeBtn = document.querySelector<HTMLButtonElement>('[aria-label="关闭公开快记详情"]')!
    await act(async () => closeBtn.click())
    expect(document.querySelector('[aria-label="公开快记详情"]')).toBeNull()
    expect(document.activeElement).toBe(card)
  })

  it('renders non-clickable unavailable state on authoritative 404/10004 withdrawal without exposing content', async () => {
    mocks.read.mockRejectedValueOnce(new ArkmeClientError({ code: 'arkme-code-10004', message: '已取消公开', retryable: false }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="withdrawn-ref"
          authorName="小明"
          isGroup
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    const card = document.querySelector('[data-arkme-world-timeline-card="unavailable"]')
    expect(card).not.toBeNull()
    expect(card?.tagName).toBe('DIV')
    expect(document.body.textContent).toContain('这条内容已不可查看')
    expect(document.body.textContent).not.toContain('世界中的完整正文')
  })

  it('renders retryable error state on transient network failure and recovers on retry click', async () => {
    mocks.read
      .mockRejectedValueOnce(new Error('网络波动'))
      .mockResolvedValueOnce(makeNote({ textContent: '重试后成功加载' }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="flaky-ref"
          authorName="小明"
          isGroup
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    const alert = document.querySelector('[data-arkme-world-timeline-card="error"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('网络波动')

    const retryBtn = alert!.querySelector('button')!
    await act(async () => retryBtn.click())
    expect(document.querySelector('[data-arkme-world-timeline-card="loaded"]')).not.toBeNull()
    expect(document.body.textContent).toContain('重试后成功加载')
  })

  it('renders multi-image +N overflow, video duration badge, voice pill, music/theme/sticker chips, and empty fallback', async () => {
    mocks.read.mockResolvedValueOnce(makeNote({
      headline: '',
      textContent: '一起听歌',
      imageRefs: ['img-1', 'img-2'],
      imageCount: 2,
      videoCount: 2,
      videoPreviews: [
        { previewRef: 'vid-1', durationSeconds: 18 },
        { previewRef: 'vid-2', durationSeconds: 65 },
      ],
      voiceCount: 1,
      voiceDurations: [32],
      musicPublication: { title: '晚风', description: '傍晚的散步曲', lyricPreview: '微风吹过' },
    }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="rich-ref"
          authorName="小明"
          isGroup
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    expect(document.body.textContent).toContain('傍晚的散步曲')
    expect(document.body.textContent).toContain('AI 音乐「晚风」')
    expect(document.body.textContent).toContain('+1')
    expect(document.body.textContent).toContain('语音 0:32')

    mocks.read.mockResolvedValueOnce(makeNote({
      headline: '',
      textContent: '',
      extendCount: 0,
    }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="empty-ref"
          authorName="小明"
          isGroup
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    expect(document.body.textContent).toContain('发布了一条内容')
  })

  it('computes helper text stripping, chips, media merging, clock, and relative time accurately', () => {
    expect(formatWorldMediaClock(0)).toBe('0:00')
    expect(formatWorldMediaClock(65)).toBe('1:05')
    expect(worldPostRelativeTime(10_000, 30_000)).toBe('刚刚')
    expect(worldPostRelativeTime(0, 600_000)).toBe('')
    expect(worldPostRelativeTime(100_000, 100_000 + 5 * 60_000)).toBe('5分钟前')
    expect(worldPostRelativeTime(100_000, 100_000 + 2 * 3600_000)).toBe('2小时前')
    expect(worldPostRelativeTime(100_000, 100_000 + 3 * 86400_000)).toBe('3天前')

    const themeNote = makeNote({
      textContent: '换了个新配色\nhttps://jiwo.cc/s/abc123#theme',
      themePublication: { name: '午夜蓝', shareUrl: 'https://jiwo.cc/s/abc123#theme' },
    })
    expect(worldTimelineCardVisibleText(themeNote)).toBe('换了个新配色')
    expect(worldTimelineCardLinkChip(themeNote)).toEqual({ kind: 'theme', label: '聊天主题「午夜蓝」' })

    const musicLyricNote = makeNote({
      textContent: '发布了 AI 音乐《No Dawn》\n点击链接收听完整音乐与歌词：\nhttps://jiwo.cc/app/share/music/musshare_123',
      musicPublication: { title: 'No Dawn', description: '', lyricPreview: '' },
    })
    expect(worldTimelineCardVisibleText(musicLyricNote)).toBe('发布了 AI 音乐《No Dawn》')
    expect(worldTimelineCardLinkChip(musicLyricNote)).toEqual({ kind: 'music', label: 'AI 音乐「No Dawn」' })

    const musicWithLyric = makeNote({
      textContent: '',
      musicPublication: { title: '星河', description: '', lyricPreview: '抬头看见银河' },
    })
    expect(worldTimelineCardVisibleText(musicWithLyric)).toBe('「抬头看见银河」')
    expect(worldTimelineCardLinkChip(musicWithLyric)).toEqual({ kind: 'music', label: 'AI 音乐「星河」' })

    const aiVideoNote = makeNote({
      textContent: '🎬 发布了 AI 视频《测试图片生成视频效果》 · 电影纪实\n点击链接观看完整视频：\nhttps://jiwo.cc/app/share/video/vidshare_123',
      videoPublication: { title: '测试图片生成视频效果', description: '', aigcLabeled: true },
    })
    expect(worldTimelineCardVisibleText(aiVideoNote)).toBe('🎬 发布了 AI 视频《测试图片生成视频效果》 · 电影纪实')
    expect(worldTimelineCardLinkChip(aiVideoNote)).toEqual({ kind: 'video', label: 'AI 视频「测试图片生成视频效果」' })

    const media = worldTimelineCardMediaItems(makeNote({
      imageRefs: ['img-a'],
      imageCount: 1,
      videoCount: 2,
      videoPreviews: [{ previewRef: 'vid-a', durationSeconds: 15 }],
    }))
    expect(media).toEqual([
      { previewRef: 'img-a', isVideo: false, durationSeconds: 0 },
      { previewRef: 'vid-a', isVideo: true, durationSeconds: 15 },
      { isVideo: true, durationSeconds: 0 },
    ])
  })

  it('renders WorldStructuredDetailFallback only for pure structured publications with empty text', async () => {
    await act(async () => {
      root.render(
        <WorldStructuredDetailFallback
          item={makeNote({
            headline: '',
            textContent: '',
            imageRefs: [],
            musicPublication: { title: '星海', description: '', lyricPreview: '银河垂落窗台', coverRef: 'music-cover' },
          })}
        />,
      )
    })
    expect(host.querySelector('[data-arkme-world-structured-detail-fallback="true"]')).not.toBeNull()
    expect(host.textContent).toContain('AI 音乐「星海」')
    expect(host.textContent).toContain('「银河垂落窗台」')
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,music-cover')

    await act(async () => {
      root.render(
        <WorldStructuredDetailFallback
          item={makeNote({
            textContent: '已有正文',
            musicPublication: { title: '星海', description: '', lyricPreview: '银河垂落窗台' },
          })}
        />,
      )
    })
    expect(host.querySelector('[data-arkme-world-structured-detail-fallback="true"]')).toBeNull()
  })

  it('uses durable readRecordRef in ArkmeWorldRecordDetail and adopts refreshed live item.recordRef', async () => {
    const renderedRefs: string[] = []
    vi.mocked(callArkme).mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'world.record.read') {
        expect(params).toEqual({ recordRef: 'atw1.durable-token' })
        return makeNote({ recordRef: 'arkme-world-record-v1.fresh-live-ref', textContent: '重验成功' })
      }
      return []
    })

    await act(async () => {
      root.render(
        <ArkmeWorldRecordDetail
          item={makeNote({ recordRef: 'arkme-world-record-v1.expired-15m-ref', textContent: '缓存内容' })}
          readRecordRef="atw1.durable-token"
          onClose={() => {}}
          renderAvatar={() => null}
          renderContent={item => {
            renderedRefs.push(item.recordRef)
            return <div data-rendered-ref={item.recordRef}>{item.textContent}</div>
          }}
        />,
      )
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(renderedRefs).toContain('arkme-world-record-v1.fresh-live-ref')
    expect(host.querySelector('[data-rendered-ref]')?.getAttribute('data-rendered-ref')).toBe('arkme-world-record-v1.fresh-live-ref')
    expect(host.textContent).toContain('重验成功')
  })

  it('defers store hydration until card enters IntersectionObserver viewport margin', async () => {
    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
    class FakeIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { callbacks.push(cb) }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote
          recordRef="viewport-gated-ref"
          authorName="小八"
          avatarRef="member-avatar-offscreen"
          accountKey="prod:11"
          store={store}
        />,
      )
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    // Offscreen card must not fire world.record.read OR fallback avatar image.read before intersecting.
    expect(mocks.read).not.toHaveBeenCalled()
    expect(vi.mocked(callArkme)).not.toHaveBeenCalledWith('image.read', expect.anything(), expect.anything(), expect.anything())
    expect(host.querySelector('[data-arkme-world-timeline-card="loading"]')).not.toBeNull()

    await act(async () => {
      for (const cb of [...callbacks]) cb([{ isIntersecting: true }])
      await Promise.resolve(); await Promise.resolve()
    })
    expect(mocks.read).toHaveBeenCalledTimes(1)
    expect(mocks.read).toHaveBeenCalledWith('viewport-gated-ref', expect.any(AbortSignal))
    expect(host.querySelector('[data-arkme-world-timeline-card="loaded"]')).not.toBeNull()
  })

  it('renders calm, hot capsule, 999+ cap, and hidden zero reply counts with accessible labels', async () => {
    expect(formatWorldReplyCount(0)).toBe('0')
    expect(formatWorldReplyCount(9)).toBe('9')
    expect(formatWorldReplyCount(999)).toBe('999')
    expect(formatWorldReplyCount(1000)).toBe('999+')
    expect(formatWorldReplyCount(-4)).toBe('0')

    mocks.read.mockResolvedValueOnce(makeNote({ extendCount: 3, extendCountKnown: true }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote recordRef="calm-ref" authorName="小明" isGroup accountKey="prod:11" store={store} />,
      )
    })
    let badge = host.querySelector('[data-arkme-world-reply-count]')
    expect(badge?.getAttribute('data-arkme-world-reply-count')).toBe('3')
    expect(badge?.getAttribute('data-arkme-world-reply-heat')).toBe('normal')
    expect(badge?.textContent).toBe('3')
    expect(host.querySelector('[data-arkme-world-timeline-card="loaded"]')?.getAttribute('aria-label')).toContain('3 条回应')

    mocks.read.mockResolvedValueOnce(makeNote({ extendCount: WORLD_REPLY_HOT_THRESHOLD, extendCountKnown: true }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote recordRef="hot-ref" authorName="小明" isGroup accountKey="prod:11" store={store} />,
      )
    })
    badge = host.querySelector('[data-arkme-world-reply-count]')
    expect(badge?.getAttribute('data-arkme-world-reply-count')).toBe(String(WORLD_REPLY_HOT_THRESHOLD))
    expect(badge?.getAttribute('data-arkme-world-reply-heat')).toBe('hot')
    expect(badge?.textContent).toBe(String(WORLD_REPLY_HOT_THRESHOLD))

    mocks.read.mockResolvedValueOnce(makeNote({ extendCount: 1205, extendCountKnown: true }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote recordRef="overflow-ref" authorName="小明" isGroup accountKey="prod:11" store={store} />,
      )
    })
    badge = host.querySelector('[data-arkme-world-reply-count]')
    expect(badge?.getAttribute('data-arkme-world-reply-heat')).toBe('hot')
    expect(badge?.textContent).toBe('999+')
    expect(host.querySelector('[data-arkme-world-timeline-card="loaded"]')?.getAttribute('aria-label')).toContain('1205 条回应')

    mocks.read.mockResolvedValueOnce(makeNote({ extendCount: 0, extendCountKnown: true }))
    await act(async () => {
      root.render(
        <ArkmeTimelinePublicNote recordRef="zero-ref" authorName="小明" isGroup accountKey="prod:11" store={store} />,
      )
    })
    expect(host.querySelector('[data-arkme-world-reply-count]')).toBeNull()
    expect(host.querySelector('[data-arkme-world-timeline-card="loaded"]')?.getAttribute('aria-label')).not.toContain('条回应')
  })

  it('preserves cached count on fail-open omit, clears on authoritative zero, and fences stale revalidate responses', async () => {
    let resolveSlow!: (item: ArkmeWorldFeedItem) => void
    let resolveFresh!: (item: ArkmeWorldFeedItem) => void
    const slowStore = new TimelineWorldCardStore({
      readRecord: vi.fn()
        .mockImplementationOnce(() => new Promise<ArkmeWorldFeedItem>(resolve => { resolveSlow = resolve }))
        .mockImplementationOnce(() => new Promise<ArkmeWorldFeedItem>(resolve => { resolveFresh = resolve })),
      debounceMillis: 0,
      bindGlobals: false,
    })

    // Start initial load, then revalidate immediately before initial load resolves (simulating stale race).
    const release = slowStore.retain('prod:11', 'race-ref', { immediate: true })
    slowStore.revalidate('prod:11', 'race-ref')

    resolveFresh(makeNote({ extendCount: 12, extendCountKnown: true }))
    await Promise.resolve()
    await Promise.resolve()
    expect(slowStore.getSnapshot('prod:11', 'race-ref').item?.extendCount).toBe(12)

    // Stale first response arrives later with outdated count 2 and must be ignored.
    resolveSlow(makeNote({ extendCount: 2, extendCountKnown: true }))
    await Promise.resolve()
    await Promise.resolve()
    expect(slowStore.getSnapshot('prod:11', 'race-ref').item?.extendCount).toBe(12)

    // Transient fail-open omit (extendCountKnown: false) preserves cached count 12 across consecutive omits
    // even when initial cached item had legacy extendCountKnown: undefined.
    slowStore.recordLoaded('prod:11', 'legacy-ref', makeNote({ extendCount: 8 }))
    slowStore.recordLoaded('prod:11', 'legacy-ref', makeNote({ extendCount: 0, extendCountKnown: false }))
    expect(slowStore.getSnapshot('prod:11', 'legacy-ref').item?.extendCount).toBe(8)
    slowStore.recordLoaded('prod:11', 'legacy-ref', makeNote({ extendCount: 0, extendCountKnown: false }))
    expect(slowStore.getSnapshot('prod:11', 'legacy-ref').item?.extendCount).toBe(8)

    // Authoritative zero (extendCountKnown: true) clears cached count to 0.
    slowStore.recordLoaded('prod:11', 'legacy-ref', makeNote({ extendCount: 0, extendCountKnown: true }))
    expect(slowStore.getSnapshot('prod:11', 'legacy-ref').item?.extendCount).toBe(0)

    // Fresh unavailable entry is not re-fetched immediately by revalidate(), and orphan unmounted refs are ignored.
    slowStore.markUnavailable('prod:11', 'gone-ref')
    slowStore.revalidate('prod:11', 'gone-ref')
    expect(slowStore.getSnapshot('prod:11', 'gone-ref').status).toBe('unavailable')
    slowStore.revalidate('prod:11', 'never-mounted-ref')
    expect(slowStore.getSnapshot('prod:11', 'never-mounted-ref').status).toBe('idle')

    release()
    slowStore.dispose()

    // Batch mode: detaching one ref via revalidate lets siblings settle, and late error does not clobber recordLoaded.
    let resolveSharedBatch!: (items: (ArkmeWorldFeedItem | null)[]) => void
    let resolveRevalidated!: (items: (ArkmeWorldFeedItem | null)[]) => void
    const readRecordsBatch = vi.fn()
      .mockImplementationOnce(() => new Promise<(ArkmeWorldFeedItem | null)[]>(resolve => { resolveSharedBatch = resolve }))
      .mockImplementationOnce(() => new Promise<(ArkmeWorldFeedItem | null)[]>(resolve => { resolveRevalidated = resolve }))
    const batchStore = new TimelineWorldCardStore({
      readRecordsBatch,
      debounceMillis: 15,
      bindGlobals: false,
    })
    const releaseA = batchStore.retain('prod:11', 'batch-a', { immediate: false })
    const releaseB = batchStore.retain('prod:11', 'batch-b', { immediate: false })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(readRecordsBatch).toHaveBeenCalledTimes(1)
    expect(readRecordsBatch).toHaveBeenNthCalledWith(1, ['batch-a', 'batch-b'], expect.any(AbortSignal))
    batchStore.revalidate('prod:11', 'batch-a')
    expect(readRecordsBatch).toHaveBeenCalledTimes(2)
    resolveRevalidated([makeNote({ recordRef: 'live-a', extendCount: 15, extendCountKnown: true })])
    resolveSharedBatch([
      makeNote({ recordRef: 'stale-a', extendCount: 1, extendCountKnown: true }),
      makeNote({ recordRef: 'live-b', extendCount: 4, extendCountKnown: true }),
    ])
    await Promise.resolve()
    await Promise.resolve()
    expect(batchStore.getSnapshot('prod:11', 'batch-a').item?.extendCount).toBe(15)
    expect(batchStore.getSnapshot('prod:11', 'batch-b').item?.extendCount).toBe(4)

    // Late single-read unavailable error after recordLoaded must not overwrite loaded entry.
    let rejectStaleUnavailable!: (err: unknown) => void
    const errStore = new TimelineWorldCardStore({
      readRecord: vi.fn().mockImplementationOnce(() => new Promise<ArkmeWorldFeedItem>((_r, reject) => { rejectStaleUnavailable = reject })),
      debounceMillis: 0,
      bindGlobals: false,
    })
    const releaseErr = errStore.retain('prod:11', 'err-race', { immediate: true })
    errStore.recordLoaded('prod:11', 'err-race', makeNote({ extendCount: 11, extendCountKnown: true }))
    rejectStaleUnavailable(new ArkmeClientError({ code: 'arkme-code-10004', message: 'gone', retryable: false }))
    await Promise.resolve()
    await Promise.resolve()
    expect(errStore.getSnapshot('prod:11', 'err-race').status).toBe('loaded')
    expect(errStore.getSnapshot('prod:11', 'err-race').item?.extendCount).toBe(11)
    releaseErr()
    errStore.dispose()

    releaseA()
    releaseB()
    batchStore.dispose()
  })
})
