import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeComposerTargetAttachments } from '../src/client/ArkmeComposerTargetAttachments.js'
import { ArkmeExtensionParentPreview } from '../src/client/ArkmeExtensionParentPreview.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { ArkmeMediaAccessContext } from '../src/client/media-access.js'
import { rememberVideoPreviewFrame, videoPreviewAccountKey, videoPreviewFrame } from '../src/client/video-preview-frame.js'
import { MediaService, type ArkmeChatMediaSource } from '../src/services/media-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { ArkmeContentBlock, ArkmeTimelineExtensionParent } from '../src/types.js'

function makeVideoBlock(overrides: Partial<ArkmeContentBlock> = {}): ArkmeContentBlock {
  return {
    kind: 'video',
    mediaRef: 'vid-ref-1',
    fileAssetUid: 'vid-asset-1',
    fileName: 'demo-clip.mp4',
    mimeType: 'video/mp4',
    size: 2048,
    sortOrder: 0,
    ...overrides,
  }
}

function makeParent(overrides: Partial<ArkmeTimelineExtensionParent> = {}): ArkmeTimelineExtensionParent {
  return {
    itemUid: 'parent-1',
    senderName: '同事',
    title: '',
    textContent: '',
    contentBlocks: [makeVideoBlock()],
    ...overrides,
  }
}

function visibleText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(visibleText).join('')
  if (node && typeof node === 'object' && 'children' in node) return visibleText((node as { children: unknown }).children)
  return ''
}

describe('ArkmeExtensionParentPreview video thumbnails', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
  })

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    arkmeAuthStore.setAuth({ status: 'logged-out' })
  })

  it('renders posterUrl image with play badge instead of filename and keeps click navigation passive', async () => {
    const onSelect = vi.fn()
    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            contentBlocks: [makeVideoBlock({
              videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-1' },
            })],
          })}
          isMe
          onSelect={onSelect}
        />,
      )
    })

    const preview = renderer!.root.findByProps({ 'data-arkme-extension-parent-preview': 'parent-1' })
    expect(preview.props.title).toBe('demo-clip.mp4')
    expect(preview.findAllByType('video')).toHaveLength(0)
    expect(preview.findAllByType('button')).toHaveLength(0)
    expect(visibleText(renderer!.toJSON())).not.toContain('demo-clip.mp4')
    const img = preview.findByType('img')
    expect(img.props.src).toBe('/arkme-self/api/media?ref=poster-1')
    expect(img.props.alt).toBe('demo-clip.mp4')
    expect(preview.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
    preview.props.onClick()
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('falls back from failed posterUrl to thumbnailRef and then to a play-badged placeholder', async () => {
    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            contentBlocks: [makeVideoBlock({
              thumbnailRef: 'thumb-1',
              videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-broken' },
            })],
          })}
          isMe={false}
        />,
      )
    })

    const firstImg = renderer!.root.findByType('img')
    expect(firstImg.props.src).toBe('/arkme-self/api/media?ref=poster-broken')

    await act(async () => { firstImg.props.onError({}) })
    const secondImg = renderer!.root.findByType('img')
    expect(secondImg.props.src).toBe('/arkme-self/api/media?ref=thumb-1')

    await act(async () => { secondImg.props.onError({}) })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
    expect(visibleText(renderer!.toJSON())).not.toContain('demo-clip.mp4')
  })

  it('uses thumbnailRef directly when videoVariants.posterUrl is absent', async () => {
    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            contentBlocks: [makeVideoBlock({ thumbnailRef: 'thumb-direct' })],
          })}
          isMe={false}
        />,
      )
    })

    const img = renderer!.root.findByType('img')
    expect(img.props.src).toBe('/arkme-self/api/media?ref=thumb-direct')
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
  })

  it('reuses cached first-frame poster for the same account and clears it on load error', async () => {
    const posterDataUrl = 'data:image/jpeg;base64,/9j/4AAQ'
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => posterDataUrl,
      }),
    })
    const scope = videoPreviewAccountKey()
    const videoSrc = '/arkme-self/api/media?ref=vid-cached-frame'
    rememberVideoPreviewFrame(scope, videoSrc, {
      readyState: 2,
      seeking: false,
      duration: 12,
      videoWidth: 320,
      videoHeight: 180,
    } as HTMLVideoElement)
    expect(videoPreviewFrame(scope, videoSrc)?.poster).toBe(posterDataUrl)

    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            contentBlocks: [makeVideoBlock({ mediaRef: 'vid-cached-frame' })],
          })}
          isMe
        />,
      )
    })

    const img = renderer!.root.findByType('img')
    expect(img.props.src).toBe(posterDataUrl)
    await act(async () => { img.props.onError({}) })
    expect(videoPreviewFrame(scope, videoSrc)).toBeUndefined()
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
  })

  it('never borrows cached frame or builds /api/media thumbnail URLs inside an independent read-state scope', async () => {
    const posterDataUrl = 'data:image/jpeg;base64,/9j/4AAQ'
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => posterDataUrl,
      }),
    })
    const scope = videoPreviewAccountKey()
    rememberVideoPreviewFrame(scope, '/arkme-self/api/media?ref=vid-scoped', {
      readyState: 2,
      seeking: false,
      duration: 8,
      videoWidth: 320,
      videoHeight: 180,
    } as HTMLVideoElement)

    await act(async () => {
      renderer = create(
        <ArkmeMediaAccessContext.Provider value={{
          url: () => '/arkme-self/api/team/media?ref=vid-scoped',
          subscribeReadState: () => () => undefined,
        }}>
          <ArkmeExtensionParentPreview
            parent={makeParent({
              contentBlocks: [makeVideoBlock({ mediaRef: 'vid-scoped', thumbnailRef: 'should-not-use' })],
            })}
            isMe={false}
          />
        </ArkmeMediaAccessContext.Provider>,
      )
    })

    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
  })

  it('clears cached frame visibility across account switch', async () => {
    const posterDataUrl = 'data:image/jpeg;base64,/9j/4AAQ'
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => posterDataUrl,
      }),
    })
    const scope = videoPreviewAccountKey()
    rememberVideoPreviewFrame(scope, '/arkme-self/api/media?ref=vid-account-switch', {
      readyState: 2,
      seeking: false,
      duration: 6,
      videoWidth: 320,
      videoHeight: 180,
    } as HTMLVideoElement)

    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            contentBlocks: [makeVideoBlock({ mediaRef: 'vid-account-switch' })],
          })}
          isMe
        />,
      )
    })
    expect(renderer!.root.findByType('img').props.src).toBe(posterDataUrl)

    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 99 })
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
  })

  it('preserves unavailable/recalled quote guard, non-video file names, and mixed image+video rows', async () => {
    await act(async () => {
      renderer = create(
        <ArkmeExtensionParentPreview
          parent={makeParent({ quoteState: 'unavailable' })}
          isMe
        />,
      )
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-thumbnail': 'true' })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('原消息已撤回或不可查看')

    await act(async () => {
      renderer!.update(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            textContent: '',
            contentBlocks: [{
              kind: 'file',
              mediaRef: 'doc-1',
              fileName: 'report.pdf',
              mimeType: 'application/pdf',
              size: 100,
              sortOrder: 0,
            }],
          })}
          isMe={false}
        />,
      )
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('report.pdf')

    await act(async () => {
      renderer!.update(
        <ArkmeExtensionParentPreview
          parent={makeParent({
            textContent: '看看这两条',
            contentBlocks: [
              { kind: 'image', mediaRef: 'img-1', fileName: 'photo.jpg', mimeType: 'image/jpeg', size: 10, sortOrder: 0 },
              makeVideoBlock({ sortOrder: 1, videoVariants: { posterUrl: '/arkme-self/api/media?ref=vid-poster' } }),
            ],
          })}
          isMe
        />,
      )
    })
    const imgs = renderer!.root.findAllByType('img')
    expect(imgs.map(img => img.props.src)).toEqual([
      '/arkme-self/api/media?ref=img-1',
      '/arkme-self/api/media?ref=vid-poster',
    ])
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
  })
})

describe('ArkmeComposerTargetAttachments video thumbnails', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
  })

  it('renders video poster thumbnail with play badge, safe fallback for custom video URLs, and filename for plain files', async () => {
    await act(async () => {
      renderer = create(
        <ArkmeComposerTargetAttachments
          blocks={[
            makeVideoBlock({ sortOrder: 0, videoVariants: { posterUrl: '/arkme-self/api/media?ref=composer-poster' } }),
            { kind: 'file', mediaRef: 'f-1', fileName: 'notes.pdf', mimeType: 'application/pdf', size: 50, sortOrder: 1 },
          ]}
        />,
      )
    })
    expect(renderer!.root.findByType('img').props.src).toBe('/arkme-self/api/media?ref=composer-poster')
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).toContain('notes.pdf')

    await act(async () => {
      renderer!.update(
        <ArkmeComposerTargetAttachments
          blocks={[makeVideoBlock({ mediaRef: 'team-vid' })]}
          url={() => '/arkme-self/api/team/media?ref=team-vid'}
        />,
      )
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
  })
})

describe('MediaService.richContentBlocks video poster normalization', () => {
  function createMediaFixture(fetchImpl: typeof fetch = vi.fn(async () => new Response('ok', { status: 200 })) as typeof fetch) {
    const sessions = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {},
      async delete() {},
    }
    const runtime = new ServiceRuntime(
      { environment: 'test', recordBaseUrl: 'https://record.example', authBaseUrl: 'https://auth.example', requestTimeoutMs: 1000 } as ArkmeServiceConfig,
      sessions,
      { uniqueCode: async () => 'fake-key' } as StateStore,
      fetchImpl,
    )
    return new MediaService(runtime, {} as never, {} as never, { recordUid: () => 'rec-video' })
  }

  it('derives videoVariants.posterUrl from preview_url (including OSS video/snapshot) with accurate MIME and rejects raw video URLs', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as typeof fetch
    const media = createMediaFixture(fetchImpl)
    const webpPoster = 'https://jotmo-media.senguo.me/v/cover.webp?auth_key=9999999999-0-0-a'
    const ossSnapshot = 'https://jotmo-media.senguo.me/v/clip.mp4?x-oss-process=video/snapshot,t_100,f_png&auth_key=9999999999-0-0-b'
    const rawVideo = 'https://jotmo-media.senguo.me/v/clip.mp4?auth_key=9999999999-0-0-c'

    const blocks = media.richContentBlocks({ record_uid: 'rec-video' }, 42, [
      {
        file_asset_uid: 'v-webp',
        file_name: 'a.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: webpPoster,
        video_variants: { poster_url: 'https://untrusted.invalid/cover.jpg' },
      },
      {
        file_asset_uid: 'v-oss-snap',
        file_name: 'b.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: ossSnapshot,
      },
      {
        file_asset_uid: 'v-same-url',
        file_name: 'c.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: rawVideo,
      },
      {
        file_asset_uid: 'v-raw-mp4-preview',
        file_name: 'd.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: 'https://jotmo-media.senguo.me/v/other.mp4?auth_key=9999999999-0-0-d',
      },
    ])

    const byUid = new Map(blocks.map(block => [block.fileAssetUid, block]))
    const webpUrl = byUid.get('v-webp')?.videoVariants?.posterUrl
    expect(webpUrl).toMatch(/^\/arkme-self\/api\/media\?ref=/)
    const webpFetched = await media.fetchMedia(new URL(`http://127.0.0.1${webpUrl!}`).searchParams.get('ref')!)
    expect(webpFetched.descriptor.mimeType).toBe('image/webp')

    const snapUrl = byUid.get('v-oss-snap')?.videoVariants?.posterUrl
    expect(snapUrl).toMatch(/^\/arkme-self\/api\/media\?ref=/)
    const snapFetched = await media.fetchMedia(new URL(`http://127.0.0.1${snapUrl!}`).searchParams.get('ref')!)
    expect(snapFetched.descriptor.mimeType).toBe('image/png')

    expect(byUid.get('v-same-url')?.videoVariants?.posterUrl).toBeUndefined()
    expect(byUid.get('v-raw-mp4-preview')?.videoVariants?.posterUrl).toBeUndefined()
    media.dispose()
  })

  it('issues source-bound thumbnailRef for videos in controlled groupDelegation mode only when attachment matches', () => {
    const media = createMediaFixture()
    const source: ArkmeChatMediaSource = {
      accessRef: 'group-access-ref',
      chatSessionUid: 'group-1',
      relationUid: 'rel-1',
      recordOwnerUserId: 7,
      recordUid: 'rec-video',
      version: 2,
      audienceKey: 'aud-1',
    }
    const video = {
      file_asset_uid: 'vid-asset',
      file_name: 'clip.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 1024,
      source_attachment_ref: 'a'.repeat(64),
    }
    const preview = {
      file_asset_uid: 'vid-thumb',
      preview_for_attachment_uid: 'slot-1',
      mime_type: 'image/webp',
      size: 4096,
      source_attachment_ref: 'b'.repeat(64),
    }
    const validRaw = {
      media_display_items: [video, preview],
      content_payload: {
        media_refs: [{
          file_asset_uid: 'vid-asset',
          file_name: 'clip.mp4',
          upload: { attachment_uid: 'slot-1', preview_asset_uid: 'vid-thumb' },
        }],
      },
    }
    const mismatchRaw = {
      ...validRaw,
      media_display_items: [video, { ...preview, preview_for_attachment_uid: 'wrong-slot' }],
    }

    const validBlock = media.richContentBlocks(validRaw, 42, [], source)[0]!
    expect(validBlock.thumbnailRef).toBeDefined()
    expect(validBlock.thumbnailRef).not.toBe(validBlock.originalRef)
    expect(media.richContentBlocks(mismatchRaw, 42, [], source)[0]?.thumbnailRef).toBeUndefined()
    media.dispose()
  })
})
