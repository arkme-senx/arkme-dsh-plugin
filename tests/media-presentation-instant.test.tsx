// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../src/sdk/core.js'
import { TeamMessageContent, teamAttachmentNavigationEntries } from '../src/client/TeamMessageContent.js'
import { TeamExternalChats } from '../src/client/TeamExternalChatBrowser.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { WorldStructuredDetailFallback } from '../src/client/ArkmeTimelinePublicNote.js'
import { TeamWorldImages } from '../src/client/TeamWorldImages.js'
import { ArkmeAttachmentNavigationProvider } from '../src/client/attachment-preview-navigation.js'
import { closeAttachmentPreview } from '../src/client/attachment-preview-window.js'
import { bindAttachmentPreviewAccount } from '../src/client/attachment-preview-auth-binding.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { invalidateTeamMessages, refreshPublishedTeamMessages } from '../src/client/team-messaging-events.js'
import { invalidateWorldImages } from '../src/client/world-image-cache.js'
import { mediaPresentationStore, resetMediaPresentationStore, teamGalleryThumbnailUrl } from '../src/client/media-presentation-store.js'
import type { TeamMessage } from '../src/team-app-contract.js'

const call = vi.hoisted(() => vi.fn())
vi.mock('../src/client/api.js', () => ({ callArkme: call }))

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const makeTeamMessage = (key = 'm1', refSuffix = 'v1'): TeamMessage => ({
  key,
  ref: `team-app-message.${key}.${refSuffix}`,
  seq: 1,
  revision: 1,
  side: 'team',
  sender: { nickname: '同事' },
  own: false,
  state: 'published',
  createdAt: 1,
  canEdit: false,
  canDelete: false,
  version: 3,
  contentStatus: 'available',
  media: [{
    key: `asset-${key}`,
    ref: `team-app-media.${key}.${refSuffix}`,
    url: `/arkme-self/api/team/media?ref=team-app-media.${key}.${refSuffix}`,
    name: `${key}.png`,
    mimeType: 'image/png',
    size: 1024,
    kind: 1,
    width: 800,
    height: 600,
  }],
})

let host: HTMLDivElement
let root: Root
let blobSeq = 0
const revokedBlobs: string[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  blobSeq = 0
  revokedBlobs.length = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:http://127.0.0.1/mock-${++blobSeq}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => { revokedBlobs.push(url) })
  resetMediaPresentationStore()
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
  call.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  resetMediaPresentationStore()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('teamGalleryThumbnailUrl', () => {
  it('appends variant=thumb strictly for real /team/media?ref= URLs and leaves synthetic/blob URLs intact', () => {
    expect(teamGalleryThumbnailUrl('/arkme-self/api/team/media?ref=abc')).toBe('/arkme-self/api/team/media?ref=abc&variant=thumb')
    expect(teamGalleryThumbnailUrl('/arkme-self/api/team/media?ref=abc&variant=thumb')).toBe('/arkme-self/api/team/media?ref=abc&variant=thumb')
    expect(teamGalleryThumbnailUrl('/authorized-a')).toBe('/authorized-a')
    expect(teamGalleryThumbnailUrl('blob:http://127.0.0.1/1')).toBe('blob:http://127.0.0.1/1')
  })
})

describe('TeamGalleryImage L1 instant display, shimmer UX, and revocation fences', () => {
  it('renders subtle shimmer without "图片加载中…" text on cold load and requests variant=thumb for real team routes', async () => {
    const observers: Array<{ cb: IntersectionObserverCallback; el?: Element }> = []
    vi.stubGlobal('IntersectionObserver', class {
      entry: { cb: IntersectionObserverCallback; el?: Element }
      constructor(cb: IntersectionObserverCallback) { this.entry = { cb }; observers.push(this.entry) }
      observe(el: Element) { this.entry.el = el }
      unobserve() {}
      disconnect() {}
    })

    await act(async () => root.render(
      <TeamMessageContent message={makeTeamMessage('m1', 'r1')} conversationRef="conv-ref" conversationKey="conv-1" />,
    ))
    const loading = host.querySelector('[data-arkme-image-loading]')!
    expect(loading).not.toBeNull()
    expect(loading.className).toContain('arkme-media-shimmer')
    expect(loading.textContent).toBe('')
    expect(loading.getAttribute('aria-label')).toBe('图片加载中…')

    await act(async () => {
      for (const o of observers) o.cb([{ target: o.el, isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver)
    })
    const img = host.querySelector('img')!
    expect(img.getAttribute('src')).toBe('/arkme-self/api/team/media?ref=team-app-media.m1.r1&variant=thumb')
  })

  it('displays L1-cached thumbnail synchronously on Frame 0 across unmount/remount and rotated ref, and wipes immediately on recall/account change', async () => {
    // Hydrate L1 via team.app.media-thumb.batch
    call.mockResolvedValueOnce([{
      mediaKey: 'asset-m1',
      mimeType: 'image/png',
      base64: TINY_PNG_B64,
      width: 800,
      height: 600,
    }])
    const hydrated = await mediaPresentationStore.hydrateTeamMessages('test:11', 'conv-1', [makeTeamMessage('m1', 'r1')])
    expect(hydrated).toBe(1)

    // Mount with a ROTATED ref & URL (simulating re-entry after timeline refresh) and WITHOUT IntersectionObserver triggering!
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    await act(async () => root.render(
      <TeamMessageContent message={makeTeamMessage('m1', 'rotated-r2')} conversationRef="conv-ref" conversationKey="conv-1" />,
    ))
    // Instant Frame 0 L1 hit: visible img with blob: URL, ZERO loading shimmer!
    const img = host.querySelector('img')!
    expect(img).not.toBeNull()
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    expect(host.querySelector('[data-arkme-image-loading]')).toBeNull()
    expect(host.querySelector('[data-arkme-image-cached="l1"]')).not.toBeNull()

    // Non-content publish event MUST NOT evict cached images in the same conversation
    await act(async () => { refreshPublishedTeamMessages('test:11', 'conv-1') })
    expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)

    // Recall / change invalidation MUST synchronously clear pixels and revoke Blob URL
    await act(async () => {
      invalidateTeamMessages('test:11', false, { kind: 'team.message.changed', conversationKeys: ['conv-1'], messageKey: 'm1' })
    })
    expect(host.querySelector('[data-arkme-image-cached="l1"]')).toBeNull()
    expect(revokedBlobs.length).toBeGreaterThanOrEqual(1)
  })

  it('clears L1 pixels synchronously on account switch', async () => {
    mediaPresentationStore.putBase64('test:11', 'team:asset-m1', ['team-conv:conv-1', 'team-msg:m1'], TINY_PNG_B64, {
      mediaType: 'image/png', width: 800, height: 600, variant: 'thumb',
    })
    await act(async () => root.render(
      <TeamMessageContent message={makeTeamMessage('m1', 'r1')} conversationRef="conv-ref" conversationKey="conv-1" />,
    ))
    expect(host.querySelector('[data-arkme-image-cached="l1"]')).not.toBeNull()

    await act(async () => arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 22 }))
    expect(host.querySelector('[data-arkme-image-cached="l1"]')).toBeNull()
    expect(revokedBlobs.length).toBeGreaterThanOrEqual(1)
  })
})

describe('Common MediaGallery L1 instant hit', () => {
  it('renders ordinary chat images synchronously on Frame 0 from L1 without waiting for admission', async () => {
    mediaPresentationStore.putBase64('test:11', 'media:file-asset-99', [], TINY_PNG_B64, {
      mediaType: 'image/png', width: 600, height: 400, variant: 'thumb',
    })
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    await act(async () => root.render(
      <ArkmeMessageContent item={{
        itemUid: 'rec-1',
        status: 1,
        isMe: false,
        senderName: 'Alice',
        sendAtMillis: 1,
        title: '',
        textContent: '',
        contentBlocks: [{
          kind: 'image',
          fileAssetUid: 'file-asset-99',
          mediaRef: 'arkme-media-v1.abc',
          fileName: 'pic.png',
          mimeType: 'image/png',
          size: 512,
          sortOrder: 0,
        }],
      }} />,
    ))
    const img = host.querySelector('img')!
    expect(img).not.toBeNull()
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    expect(host.querySelector('[data-arkme-image-loading]')).toBeNull()
  })
})

describe('TeamWorldImages focus non-blanking and thumbnail mode', () => {
  it('requests thumbnail=true for cards, caches in L1 without re-fetching on window focus, and clears immediately on revocation', async () => {
    call.mockResolvedValue({ mediaType: 'image/png', bytes: 67, dataBase64: TINY_PNG_B64 })
    await act(async () => root.render(<TeamWorldImages imageRefs={['team-world-image.abc']} />))
    await vi.waitFor(() => expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/))
    expect(call).toHaveBeenCalledWith('image.read', { imageRef: 'team-world-image.abc', thumbnail: true }, expect.any(AbortSignal))
    expect(call).toHaveBeenCalledTimes(1)

    // Window focus MUST NOT blank the image or re-issue image.read!
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
    expect(call).toHaveBeenCalledTimes(1)

    // Revocation clears immediately
    await act(async () => { invalidateWorldImages(['team-world-image.abc']) })
    expect(host.querySelector('img')).toBeNull()
  })

  it('evicts cached thumbnail and clears card + lightbox immediately when full preview throws real ArkmeClientError (team-world-not-accessible)', async () => {
    call.mockImplementation(async (_op: string, params: { thumbnail?: boolean }) => {
      if (params.thumbnail === true) return { mediaType: 'image/png', bytes: 67, dataBase64: TINY_PNG_B64 }
      throw new ArkmeClientError({ code: 'team-world-not-accessible', message: '无权限访问', retryable: false })
    })
    const ref = 'team-world-image.revoked-access'
    await act(async () => root.render(<TeamWorldImages imageRefs={[ref]} />))
    await vi.waitFor(() => expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/))
    expect(mediaPresentationStore.current('test:11', `team-world:${ref}`)).toBeDefined()

    // Open full preview lightbox -> real ArkmeClientError (no top-level status) revokes both lightbox and card immediately.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="预览图片 1"]')!.click() })
    await vi.waitFor(() => expect(mediaPresentationStore.current('test:11', `team-world:${ref}`)).toBeUndefined())
    expect(host.querySelector('img')).toBeNull()
    expect(host.textContent).toContain('图片暂不可访问')
  })

  it('preserves cached thumbnail when full preview encounters non-permission media-fetch-failed (e.g. 429 rate limit)', async () => {
    call.mockImplementation(async (_op: string, params: { thumbnail?: boolean }) => {
      if (params.thumbnail === true) return { mediaType: 'image/png', bytes: 67, dataBase64: TINY_PNG_B64 }
      throw new ArkmeClientError({ code: 'media-fetch-failed', message: '请求过于频繁', retryable: false })
    })
    const ref = 'team-world-image.rate-limited'
    await act(async () => root.render(<TeamWorldImages imageRefs={[ref]} />))
    await vi.waitFor(() => expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/))

    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="预览图片 1"]')!.click() })
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2))
    // Non-permission failure MUST preserve the valid cached thumbnail in L1 and keep card rendered!
    expect(mediaPresentationStore.current('test:11', `team-world:${ref}`)).toBeDefined()
    expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
  })
})

describe('Client R1 security and UX regression guards', () => {
  it('isolates TeamExternalChatBrowser items that share synthetic fileAssetUid media-0 across messages and clears L1 on 403', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    // Pre-populate L1 ONLY for item-a
    mediaPresentationStore.putBase64('test:11', 'team-ext:share-1:item-a:1:0:media-0', ['team-ext:share-1', 'team-ext-item:item-a'], TINY_PNG_B64, {
      mediaType: 'image/png', width: 200, height: 150, variant: 'thumb',
    })
    call.mockImplementation(async (op: string) => {
      if (op === 'team.app.external.list') {
        return {
          items: [{
            key: 'share-1', ref: 'share-ref-1', sharerKey: 's1', sharerName: 'Alice', peerName: 'Bob', own: true,
          }],
          hasMore: false,
        }
      }
      if (op === 'team.app.external.page') {
        return {
          hasMore: false,
          beforeSeq: 0,
          mediaUrls: {
            'ext-ref-a': '/arkme-self/api/team/media?ref=ext-ref-a',
            'ext-ref-b': '/arkme-self/api/team/media?ref=ext-ref-b',
          },
          items: [
            {
              itemUid: 'item-b', status: 1, version: 1, isMe: false, senderSide: 'peer', senderName: 'Bob', sendAtMillis: 2000, title: '', textContent: '',
              contentBlocks: [{ kind: 'image', fileAssetUid: 'media-0', mediaRef: 'ext-ref-b', fileName: 'b.png', mimeType: 'image/png', size: 100, sortOrder: 0 }],
            },
            {
              itemUid: 'item-a', status: 1, version: 1, isMe: false, senderSide: 'sharer', senderName: 'Alice', sendAtMillis: 1000, title: '', textContent: '',
              contentBlocks: [{ kind: 'image', fileAssetUid: 'media-0', mediaRef: 'ext-ref-a', fileName: 'a.png', mimeType: 'image/png', size: 100, sortOrder: 0 }],
            },
          ],
        }
      }
      return {}
    })

    await act(async () => root.render(<TeamExternalChats teamRef="team-ref" teamKey="team-1" teamName="Team" onClose={() => {}} />))
    await vi.waitFor(() => expect(document.querySelectorAll('article[data-message-key]').length).toBe(2))

    const articleA = document.querySelector('article[data-message-key="item-a"]')!
    const articleB = document.querySelector('article[data-message-key="item-b"]')!
    expect(articleA.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
    expect(articleA.querySelector('[data-arkme-image-loading]')).toBeNull()
    expect(articleB.querySelector('img')?.getAttribute('src')).toBeNull()
    expect(articleB.querySelector('[data-arkme-image-loading]')).not.toBeNull()
  })

  it('hands off both variant=thumb and L1 blob mounted team images across click and prev/next standalone preview navigation', async () => {
    const unbind = bindAttachmentPreviewAccount()
    vi.stubGlobal('arkmeAttachmentPreview', { version: 1, focus() {}, close() {} })
    const doc = document.implementation.createHTMLDocument('preview')
    const events = new EventTarget()
    const child = {
      document: doc,
      closed: false,
      focus() {},
      close() { this.closed = true; events.dispatchEvent(new Event('beforeunload')) },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    }
    vi.spyOn(window, 'open').mockReturnValue(child as unknown as Window)
    const draw = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as never)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

    const pending: Array<{ resolve: (v: unknown) => void }> = []
    call.mockImplementation(() => new Promise(resolve => pending.push({ resolve })))

    const msgA = makeTeamMessage('a', 'r1')
    const msgB = makeTeamMessage('b', 'r1')
    // Pre-populate L1 blob for msgB; msgA loads live /team/media?ref=...&variant=thumb.
    mediaPresentationStore.putBase64('test:11', 'team:asset-b', ['team-conv:conv-1', 'team-msg:b'], TINY_PNG_B64, {
      mediaType: 'image/png', width: 800, height: 600, variant: 'thumb',
    })

    const conversation = { key: 'conv-1', ref: 'conv-ref' }
    await act(async () => root.render(
      <ArkmeAttachmentNavigationProvider scopeKey="test:11:conv-1" entries={teamAttachmentNavigationEntries([msgA, msgB], conversation, 'test:11')}>
        <TeamMessageContent message={msgA} conversationRef="conv-ref" conversationKey="conv-1" attachmentNavigationKey="a" />
        <TeamMessageContent message={msgB} conversationRef="conv-ref" conversationKey="conv-1" attachmentNavigationKey="b" />
      </ArkmeAttachmentNavigationProvider>,
    ))

    const imgA = host.querySelector<HTMLImageElement>('img[alt="a.png"]')!
    const imgB = host.querySelector<HTMLImageElement>('img[alt="b.png"]')!
    expect(imgA.getAttribute('src')).toBe('/arkme-self/api/team/media?ref=team-app-media.a.r1&variant=thumb')
    expect(imgB.getAttribute('src')).toMatch(/^blob:/)
    for (const img of [imgA, imgB]) {
      Object.defineProperties(img, {
        complete: { configurable: true, value: true },
        naturalWidth: { configurable: true, value: 800 },
        naturalHeight: { configurable: true, value: 600 },
        currentSrc: { configurable: true, get() { return img.src } },
      })
    }

    try {
      await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="预览图片 a.png"]')!.click() })
      expect(draw).toHaveBeenLastCalledWith(imgA, 0, 0, 640, 480)
      await act(async () => {
        pending[0]!.resolve([msgA])
        doc.querySelector<HTMLImageElement>('img[alt="a.png"]')!.dispatchEvent(new Event('load'))
      })

      await act(async () => { doc.querySelector<HTMLButtonElement>('button[aria-label="下一个媒体"]')!.click() })
      expect(doc.querySelector('[data-arkme-presented-image]')?.getAttribute('aria-label')).toBe('b.png')
      expect(draw).toHaveBeenLastCalledWith(imgB, 0, 0, 640, 480)
    } finally {
      await act(async () => { closeAttachmentPreview(); unbind() })
    }
  })

  it('rejects stale pre-switch fences across A -> B -> A account round-trips', async () => {
    const staleFence = mediaPresentationStore.captureFence('test:11', ['team-conv:conv-1'], 'team:asset-m1')
    expect(mediaPresentationStore.isFenceValid(staleFence)).toBe(true)

    await act(async () => arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 22 }))
    await act(async () => arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 }))

    expect(mediaPresentationStore.isFenceValid(staleFence)).toBe(false)
    expect(mediaPresentationStore.putBase64('test:11', 'team:asset-m1', ['team-conv:conv-1'], TINY_PNG_B64, {
      mediaType: 'image/png', width: 100, height: 100, variant: 'thumb',
    }, staleFence)).toBeUndefined()
  })

  it('invalidates per-item fences via invalidateItem even while hydrateTeamMessages is in flight', async () => {
    const fenceA = mediaPresentationStore.captureFence('test:11', ['team-conv:conv-1'], 'team:asset-m1')
    const fenceB = mediaPresentationStore.captureFence('test:11', ['team-conv:conv-1'], 'team:asset-m2')
    mediaPresentationStore.invalidateItem('test:11', 'team:asset-m1')
    expect(mediaPresentationStore.isFenceValid(fenceA)).toBe(false)
    expect(mediaPresentationStore.isFenceValid(fenceB)).toBe(true)

    let resolveBatch!: (v: unknown) => void
    call.mockImplementationOnce(() => new Promise(resolve => { resolveBatch = resolve }))
    const hydratePromise = mediaPresentationStore.hydrateTeamMessages('test:11', 'conv-1', [
      makeTeamMessage('m1', 'r1'),
      makeTeamMessage('m2', 'r1'),
    ])
    // Invalidate ONLY m1 while batch request is in flight (hydrateTeamMessages iterates newest-first: [m2, m1])
    mediaPresentationStore.invalidateItem('test:11', 'team:asset-m1')
    resolveBatch([
      { mediaKey: 'asset-m2', mimeType: 'image/png', base64: TINY_PNG_B64, width: 100, height: 100 },
      { mediaKey: 'asset-m1', mimeType: 'image/png', base64: TINY_PNG_B64, width: 100, height: 100 },
    ])
    const count = await hydratePromise
    expect(count).toBe(1)
    expect(mediaPresentationStore.current('test:11', 'team:asset-m1')).toBeUndefined()
    expect(mediaPresentationStore.current('test:11', 'team:asset-m2')).toBeDefined()
  })

  it('invalidates pre-compaction fences when scopeGenerations exceeds 4096 entries', () => {
    const earlyFence = mediaPresentationStore.captureFence('test:11', ['team-conv:target'], 'team:asset-x')
    expect(mediaPresentationStore.isFenceValid(earlyFence)).toBe(true)
    for (let i = 0; i < 4100; i += 1) {
      mediaPresentationStore.invalidateScope('test:11', `ephemeral-scope-${String(i)}`)
    }
    expect(mediaPresentationStore.isFenceValid(earlyFence)).toBe(false)
  })

  it('renders ArkmeTimelinePublicNote loading placeholder with arkme-media-shimmer and no inline background override', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    await act(async () => root.render(
      <WorldStructuredDetailFallback item={{
        recordRef: 'world-rec-1',
        authorName: 'Alice',
        occurredAtMillis: 1000,
        headline: '',
        textContent: '',
        imageRefs: [],
        replyCount: 0,
        musicPublication: {
          title: 'Song',
          description: '',
          lyricPreview: '',
          coverRef: 'world-cover-ref-1',
        },
      } as never} />,
    ))
    const shimmer = host.querySelector<HTMLElement>('.arkme-media-shimmer')!
    expect(shimmer).not.toBeNull()
    expect(shimmer.style.background).toBe('')
  })
})
