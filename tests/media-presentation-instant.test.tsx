// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TeamMessageContent } from '../src/client/TeamMessageContent.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { TeamWorldImages } from '../src/client/TeamWorldImages.js'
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
})
