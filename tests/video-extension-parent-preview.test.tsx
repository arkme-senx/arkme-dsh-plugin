import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeComposerTargetAttachments } from '../src/client/ArkmeComposerTargetAttachments.js'
import { ArkmeExtensionParentPreview } from '../src/client/ArkmeExtensionParentPreview.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { ArkmeChatTimelineDeltaStore } from '../src/client/chat-timeline-delta-store.js'
import {
  composerExtensionTarget,
  readComposerExtensionTarget,
  resolveComposerExtensionTargetBlocks,
} from '../src/client/composer-extension-target.js'
import { ArkmeMediaAccessContext } from '../src/client/media-access.js'
import { projectCommittedChatItems } from '../src/client/unified-timeline-live-tail.js'
import { rememberVideoPreviewFrame, videoPreviewAccountKey } from '../src/client/video-preview-frame.js'
import { MediaService, type ArkmeChatMediaSource } from '../src/services/media-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { ArkmeContentBlock, ArkmeTimelineExtensionParent, ArkmeTimelineItem } from '../src/types.js'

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

  it('never borrows global cached video frames even for the same account', async () => {
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => 'data:image/jpeg;base64,/9j/4AAQ',
      }),
    })
    const scope = videoPreviewAccountKey()
    rememberVideoPreviewFrame(scope, '/arkme-self/api/media?ref=vid-cached-frame', {
      readyState: 2,
      seeking: false,
      duration: 12,
      videoWidth: 320,
      videoHeight: 180,
    } as HTMLVideoElement)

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
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)

    await act(async () => {
      renderer!.update(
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

describe('GalleryVideoPreview fallback source integrity (R1-001)', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
  })

  it('uses original video mediaRef (never thumbnailRef) when video poster image fails', async () => {
    const item: ArkmeTimelineItem = {
      itemUid: 'video-with-thumb',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 1,
      title: '',
      textContent: '',
      status: 1,
      contentBlocks: [makeVideoBlock({
        mediaRef: 'actual-video-ref',
        thumbnailRef: 'image-thumb-ref',
      })],
    }
    await act(async () => {
      renderer = create(<ArkmeMessageContent item={item} />)
    })

    const posterImg = renderer!.root.findByType('img')
    expect(posterImg.props.src).toBe('/arkme-self/api/media?ref=image-thumb-ref')

    await act(async () => { posterImg.props.onError({}) })
    const video = renderer!.root.findByType('video')
    expect(video.props.src).toBe('/arkme-self/api/media?ref=actual-video-ref')
  })
})

describe('Composer extension target draft preservation and recall clearing (R1-003, R1-004)', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(async () => {
    if (renderer) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
  })

  it('strips video poster refs from persisted drafts while displaying live authorized posters and clearing on restart/recall/deletion (R3-001)', async () => {
    const sourceItem: ArkmeTimelineItem = {
      itemUid: 'msg-1',
      timelineItemKey: 'tl-key-1',
      messageActionRef: 'action-ref-1',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 100,
      title: '',
      textContent: '发个视频',
      status: 1,
      contentBlocks: [makeVideoBlock({
        mediaRef: 'vid-draft-ref',
        thumbnailRef: 'thumb-draft-ref',
        videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-draft-ref' },
      })],
    }
    const drafted = composerExtensionTarget(sourceItem)
    const restored = readComposerExtensionTarget(JSON.parse(JSON.stringify(drafted)))
    expect(restored?.item.timelineItemKey).toBe('tl-key-1')
    expect(restored?.item.contentBlocks?.[0]?.thumbnailRef).toBeUndefined()
    expect(restored?.item.contentBlocks?.[0]?.videoVariants).toBeUndefined()

    // Even if a legacy persisted draft still contains stale poster fields, readComposerExtensionTarget strips them.
    const legacyPoisoned = {
      ...drafted,
      item: {
        ...drafted.item,
        contentBlocks: [makeVideoBlock({
          thumbnailRef: 'stale-thumb-ref',
          localFileRef: 'stale-local-ref',
          videoVariants: { posterUrl: '/arkme-self/api/media?ref=stale-poster-ref' },
        })],
      },
    }
    expect(readComposerExtensionTarget(legacyPoisoned)?.item.contentBlocks?.[0]?.thumbnailRef).toBeUndefined()
    expect(readComposerExtensionTarget(legacyPoisoned)?.item.contentBlocks?.[0]?.localFileRef).toBeUndefined()
    expect(readComposerExtensionTarget(legacyPoisoned)?.item.contentBlocks?.[0]?.videoVariants).toBeUndefined()

    // Simulate client restart with fresh delta store and no live message (deletion tombstone already consumed):
    // neither restored draft nor raw legacy draft may mount an <img> poster.
    const restartedStore = new ArkmeChatTimelineDeltaStore()
    const coldBlocks = resolveComposerExtensionTargetBlocks(
      legacyPoisoned.item,
      [],
      restartedStore.getSnapshotForSource('chat:group-1'),
    )
    expect(coldBlocks[0]?.thumbnailRef).toBeUndefined()
    expect(coldBlocks[0]?.videoVariants).toBeUndefined()
    await act(async () => {
      renderer = create(<ArkmeComposerTargetAttachments blocks={coldBlocks} />)
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)

    // Once the live authorized timeline confirms the message exists, its poster renders normally.
    const liveBlocks = resolveComposerExtensionTargetBlocks(restored!.item, [sourceItem], {
      items: [],
      removedItemKeys: [],
    })
    await act(async () => {
      renderer!.update(<ArkmeComposerTargetAttachments blocks={liveBlocks} />)
    })
    expect(renderer!.root.findByType('img').props.src).toBe('/arkme-self/api/media?ref=poster-draft-ref')
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-play-badge': 'true' })).toHaveLength(1)

    // Recall via delta.removedItemKeys clears attachments immediately while preserving draft text elsewhere.
    expect(resolveComposerExtensionTargetBlocks(restored!.item, [sourceItem], {
      items: [],
      removedItemKeys: ['tl-key-1'],
    })).toEqual([])
    // Live recalled status clears attachments immediately.
    expect(resolveComposerExtensionTargetBlocks(restored!.item, [{ ...sourceItem, status: 2 }], {
      items: [],
      removedItemKeys: [],
    })).toEqual([])
    // Restricted sync reset clears attachments immediately.
    expect(resolveComposerExtensionTargetBlocks(restored!.item, [sourceItem], {
      syncReset: { access: 'restricted' },
      items: [],
      removedItemKeys: [],
    })).toEqual([])
    // Live update supplies fresh posterUrl even if draft snapshot was older.
    const liveFresh = { ...sourceItem, contentBlocks: [makeVideoBlock({ videoVariants: { posterUrl: '/arkme-self/api/media?ref=fresh-live-poster' } })] }
    expect(resolveComposerExtensionTargetBlocks(restored!.item, [liveFresh], {
      items: [],
      removedItemKeys: [],
    })[0]?.videoVariants?.posterUrl).toBe('/arkme-self/api/media?ref=fresh-live-poster')
  })

  it('clears composer video poster on cross-device personal deletion tombstone and during recheck->accessible handoff (R2-001)', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    const sourceKey = 'chat:group-r2'
    const sourceItem: ArkmeTimelineItem = {
      itemUid: 'rec-video-del',
      timelineItemKey: 'tl-video-del',
      messageActionRef: 'action-del',
      senderName: '同事',
      isMe: false,
      sendAtMillis: 1700000000000,
      title: '',
      textContent: '跨设备删除测试',
      status: 1,
      recordVersion: 1,
      contentBlocks: [makeVideoBlock({
        thumbnailRef: 'thumb-del',
        videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-del' },
      })],
    }
    const draftItem = composerExtensionTarget(sourceItem).item

    // Cross-device personal delete arrives as a tombstone projection without `item`.
    store.applySyncProjections([{
      sourceKey,
      changes: [{ itemKey: 'tl-video-del', revision: 0, version: 0 }],
    }])
    const tombstoneDelta = store.getSnapshotForSource(sourceKey)
    expect(projectCommittedChatItems([sourceItem], tombstoneDelta.syncChanges, new Set(tombstoneDelta.removedItemKeys))).toEqual([])
    expect(resolveComposerExtensionTargetBlocks(draftItem, [sourceItem], tombstoneDelta)).toEqual([])

    // Recheck -> accessible handoff: hide before sidebar applies reset, keep hidden after old window clears,
    // and only restore once the authoritative page re-confirms the message.
    store.applySyncProjections([{ sourceKey, reset: 'recheck', changes: [] }])
    expect(resolveComposerExtensionTargetBlocks(draftItem, [sourceItem], store.getSnapshotForSource(sourceKey))).toEqual([])

    store.applySyncProjections([{ sourceKey, reset: 'accessible', changes: [] }])
    const accessibleDelta = store.getSnapshotForSource(sourceKey)
    expect(resolveComposerExtensionTargetBlocks(draftItem, [sourceItem], accessibleDelta, true)).toEqual([])
    expect(resolveComposerExtensionTargetBlocks(draftItem, [], accessibleDelta, false)).toEqual([])
    expect(resolveComposerExtensionTargetBlocks(draftItem, [sourceItem], accessibleDelta, false)[0]?.videoVariants?.posterUrl)
      .toBe('/arkme-self/api/media?ref=poster-del')
  })

  it('matches live blocks by timelineItemKey instead of shared itemUid and requires uniqueness for legacy drafts (R2-003)', () => {
    const firstInstance: ArkmeTimelineItem = {
      itemUid: 'shared-rec-uid',
      timelineItemKey: 'tl-inst-1',
      sequence: 10,
      messageActionRef: 'act-1',
      senderName: '甲',
      isMe: false,
      sendAtMillis: 1700000000000,
      title: '',
      textContent: '实例1',
      status: 1,
      contentBlocks: [makeVideoBlock({ videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-inst-1' } })],
    }
    const secondInstance: ArkmeTimelineItem = {
      ...firstInstance,
      timelineItemKey: 'tl-inst-2',
      sequence: 20,
      messageActionRef: 'act-2',
      contentBlocks: [makeVideoBlock({ videoVariants: { posterUrl: '/arkme-self/api/media?ref=poster-inst-2' } })],
    }
    const secondDraft = composerExtensionTarget(secondInstance).item

    // Recall/update of first instance must not leak into or clear second instance's poster.
    const resolved = resolveComposerExtensionTargetBlocks(secondDraft, [secondInstance, { ...firstInstance, status: 2 }], {
      items: [{ ...firstInstance, status: 2 }],
      removedItemKeys: ['tl-inst-1'],
    })
    expect(resolved[0]?.videoVariants?.posterUrl).toBe('/arkme-self/api/media?ref=poster-inst-2')

    // Legacy draft without timelineItemKey must not guess when two instances share itemUid (nor borrow another sequence).
    const { timelineItemKey: _omitted, ...legacyDraft } = secondDraft
    expect(resolveComposerExtensionTargetBlocks({ ...legacyDraft, sequence: undefined }, [firstInstance, secondInstance], {
      items: [],
      removedItemKeys: [],
    })[0]?.videoVariants).toBeUndefined()
    expect(resolveComposerExtensionTargetBlocks(legacyDraft, [firstInstance], {
      items: [],
      removedItemKeys: [],
    })[0]?.videoVariants).toBeUndefined()
    // When only one candidate exists for a legacy draft, live status still applies.
    expect(resolveComposerExtensionTargetBlocks(legacyDraft, [{ ...secondInstance, status: 2 }], {
      items: [],
      removedItemKeys: [],
    })).toEqual([])
  })

  it('renders safe fallback for custom Team video URLs and filename for plain files', async () => {
    await act(async () => {
      renderer = create(
        <ArkmeComposerTargetAttachments
          blocks={[
            makeVideoBlock({ mediaRef: 'team-vid', sortOrder: 0 }),
            { kind: 'file', mediaRef: 'f-1', fileName: 'notes.pdf', mimeType: 'application/pdf', size: 50, sortOrder: 1 },
          ]}
          url={() => '/arkme-self/api/team/media?ref=team-vid'}
        />,
      )
    })
    expect(renderer!.root.findAllByType('img')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-video-poster-fallback': 'true' })).toHaveLength(1)
    expect(JSON.stringify(renderer!.toJSON())).toContain('notes.pdf')
  })
})

describe('MediaService video poster normalization, iOS JPEG companion, and refresh safety (R1-005..R1-008)', () => {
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

  it('derives videoVariants.posterUrl from preview_url/previewUrl (including OSS video/snapshot) and rejects raw video URLs including ogv', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/webp' } })) as typeof fetch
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
        previewUrl: ossSnapshot,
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
        file_asset_uid: 'v-raw-ogv-preview',
        file_name: 'd.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: 'https://jotmo-media.senguo.me/v/other.ogv?auth_key=9999999999-0-0-d',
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
    expect(byUid.get('v-raw-ogv-preview')?.videoVariants?.posterUrl).toBeUndefined()
    media.dispose()
  })

  it('short-circuits video poster selection on the highest-priority trusted candidate without overwriting its descriptor (R2-002)', async () => {
    const requestedUrls: string[] = []
    const fetchImpl = vi.fn(async (input: URL | string | Request) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      requestedUrls.push(urlStr)
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }) as typeof fetch

    const media = createMediaFixture(fetchImpl)
    const freshTs = Math.floor(Date.now() / 1000) + 3600
    const explicitJpeg = `https://jotmo-media.senguo.me/v/explicit.jpg?auth_key=${freshTs}-0-0-exp`
    const fallbackWebp = `https://jotmo-media.senguo.me/v/fallback.webp?auth_key=${freshTs}-0-0-fb`
    const rawVideo = `https://jotmo-media.senguo.me/v/clip.mp4?auth_key=${freshTs}-0-0-vid`

    const blocks = media.richContentBlocks({ record_uid: 'rec-video' }, 42, [
      {
        file_asset_uid: 'v-priority',
        file_name: 'priority.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: fallbackWebp,
        video_variants: { poster_url: explicitJpeg },
      },
      {
        file_asset_uid: 'v-untrusted-explicit',
        file_name: 'fallback.mp4',
        file_kind: 3,
        mime_type: 'video/mp4',
        size: 100,
        download_url: rawVideo,
        preview_url: fallbackWebp,
        video_variants: { poster_url: 'https://untrusted.invalid/cover.jpg' },
      },
    ])

    const byUid = new Map(blocks.map(block => [block.fileAssetUid, block]))
    const priorityRef = new URL(`http://127.0.0.1${byUid.get('v-priority')!.videoVariants!.posterUrl!}`).searchParams.get('ref')!
    const fetchedPriority = await media.fetchMedia(priorityRef)
    expect(fetchedPriority.descriptor.mimeType).toBe('image/jpeg')
    expect(requestedUrls.at(-1)).toBe(explicitJpeg)

    const fallbackRef = new URL(`http://127.0.0.1${byUid.get('v-untrusted-explicit')!.videoVariants!.posterUrl!}`).searchParams.get('ref')!
    const fetchedFallback = await media.fetchMedia(fallbackRef)
    expect(fetchedFallback.descriptor.mimeType).toBe('image/webp')
    expect(requestedUrls.at(-1)).toBe(fallbackWebp)
    media.dispose()
  })

  it('replaces a longer-lived fallback WebP when a preferred JPEG poster arrives for the same stable ref, while preserving newer expiry for the same resource (R3-002)', async () => {
    const requestedUrls: string[] = []
    const fetchImpl = vi.fn(async (input: URL | string | Request) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      requestedUrls.push(urlStr)
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }) as typeof fetch

    const media = createMediaFixture(fetchImpl)
    const nowSec = Math.floor(Date.now() / 1000)
    const longFallbackWebp = `https://jotmo-media.senguo.me/v/fallback.webp?auth_key=${nowSec + 7200}-0-0-fb`
    const shorterPreferredJpeg = `https://jotmo-media.senguo.me/v/explicit.jpg?auth_key=${nowSec + 1800}-0-0-exp`
    const evenShorterSameJpeg = `https://jotmo-media.senguo.me/v/explicit.jpg?auth_key=${nowSec + 900}-0-0-old`
    const rawVideo = `https://jotmo-media.senguo.me/v/clip.mp4?auth_key=${nowSec + 3600}-0-0-vid`
    const ctx = { kind: 'record' as const, recordUid: 'rec-video' }

    const first = media.richContentBlocks({ record_uid: 'rec-video' }, 42, [{
      file_asset_uid: 'v-stable',
      file_name: 'stable.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: rawVideo,
      preview_url: longFallbackWebp,
    }], undefined, ctx)
    const second = media.richContentBlocks({ record_uid: 'rec-video' }, 42, [{
      file_asset_uid: 'v-stable',
      file_name: 'stable.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: rawVideo,
      preview_url: longFallbackWebp,
      video_variants: { poster_url: shorterPreferredJpeg },
    }], undefined, ctx)
    expect(second[0]!.videoVariants!.posterUrl).toBe(first[0]!.videoVariants!.posterUrl)

    const ref = new URL(`http://127.0.0.1${second[0]!.videoVariants!.posterUrl!}`).searchParams.get('ref')!
    const fetchedPreferred = await media.fetchMedia(ref)
    expect(fetchedPreferred.descriptor.mimeType).toBe('image/jpeg')
    expect(requestedUrls.at(-1)).toBe(shorterPreferredJpeg)

    // Re-issuing the exact same resource with an older expiry keeps the longer-lived signature.
    media.richContentBlocks({ record_uid: 'rec-video' }, 42, [{
      file_asset_uid: 'v-stable',
      file_name: 'stable.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: rawVideo,
      video_variants: { poster_url: evenShorterSameJpeg },
    }], undefined, ctx)
    await media.fetchMedia(ref)
    expect(requestedUrls.at(-1)).toBe(shorterPreferredJpeg)

    // Re-projecting an already-expired different fallback WebP must not clobber the valid JPEG or its MIME type.
    const expiredFallbackWebp = `https://jotmo-media.senguo.me/v/fallback.webp?auth_key=${nowSec - 60}-0-0-exp`
    media.richContentBlocks({ record_uid: 'rec-video' }, 42, [{
      file_asset_uid: 'v-stable',
      file_name: 'stable.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: rawVideo,
      preview_url: expiredFallbackWebp,
    }], undefined, ctx)
    const afterExpiredFallback = await media.fetchMedia(ref)
    expect(afterExpiredFallback.descriptor.mimeType).toBe('image/jpeg')
    expect(requestedUrls.at(-1)).toBe(shorterPreferredJpeg)
    media.dispose()
  })

  it('prevents expired poster refresh from falling back to MP4/OGV and rejects video/* proxy responses', async () => {
    const expiredTs = Math.floor(Date.now() / 1000) - 60
    const freshTs = Math.floor(Date.now() / 1000) + 3600
    const requestedUrls: string[] = []
    let refreshedPreviewUrl = `https://jotmo-media.senguo.me/v/raw.ogv?auth_key=${freshTs}-0-0-ogv`
    let assetResponseContentType = 'image/jpeg'

    const fetchImpl = vi.fn(async (input: URL | string | Request) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      requestedUrls.push(urlStr)
      if (urlStr.includes('/api/v1/records/media/batch-list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'rec-video',
              items: [{
                file_asset_uid: 'vid-refresh',
                download_url: `https://jotmo-media.senguo.me/v/orig.mp4?auth_key=${freshTs}-0-0-orig`,
                preview_url: refreshedPreviewUrl,
              }],
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('body', { status: 200, headers: { 'content-type': assetResponseContentType } })
    }) as typeof fetch

    const media = createMediaFixture(fetchImpl)
    const blocks = media.richContentBlocks({ record_uid: 'rec-video' }, 42, [{
      file_asset_uid: 'vid-refresh',
      file_name: 'clip.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: `https://jotmo-media.senguo.me/v/orig.mp4?auth_key=${expiredTs}-0-0-orig`,
      preview_url: `https://jotmo-media.senguo.me/v/poster.jpg?auth_key=${expiredTs}-0-0-old`,
    }], undefined, { kind: 'record', recordUid: 'rec-video' })

    const posterRef = new URL(`http://127.0.0.1${blocks[0]!.videoVariants!.posterUrl!}`).searchParams.get('ref')!
    // Refreshed preview_url is .ogv -> refresh ignores it and proxy rejects unexpected video/* bytes.
    assetResponseContentType = 'video/mp4'
    await expect(media.fetchMedia(posterRef)).rejects.toMatchObject({ httpStatus: 502 })
    expect(requestedUrls.some(u => u.includes('raw.ogv'))).toBe(false)

    // Refreshed preview_url is valid OSS snapshot webp -> updates descriptor MIME to image/webp.
    refreshedPreviewUrl = `https://jotmo-media.senguo.me/v/orig.mp4?x-oss-process=video/snapshot,t_100,f_webp&auth_key=${freshTs}-0-0-snap`
    assetResponseContentType = 'image/webp'
    const refreshed = await media.fetchMedia(posterRef)
    expect(refreshed.descriptor.mimeType).toBe('image/webp')
    expect(requestedUrls.some(u => u.includes('video/snapshot'))).toBe(true)
    media.dispose()
  })

  it('issues source-bound thumbnailRef for iOS JPEG (<=1 MiB via source-stream) and WebP (<=512 KiB fast path) in groupDelegation mode', async () => {
    const requestedUrls: string[] = []
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const webpBytes = Buffer.from('524946460400000057454250', 'hex')
    const fetchImpl = vi.fn(async (input: URL | string | Request) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      requestedUrls.push(urlStr)
      if (urlStr.endsWith('/source-thumbnail')) {
        return new Response(webpBytes, {
          status: 200,
          headers: {
            'content-type': 'image/webp',
            'content-length': String(webpBytes.length),
            'X-Jotmo-Source-Stream': '1',
            etag: `"${'a'.repeat(64)}"`,
          },
        })
      }
      return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': String(jpegBytes.length), 'X-Jotmo-Source-Stream': '1' } })
    }) as typeof fetch

    const media = createMediaFixture(fetchImpl)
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
    const jpegPreview = {
      file_asset_uid: 'vid-thumb-jpeg',
      preview_for_attachment_uid: 'slot-1',
      mime_type: 'image/jpeg',
      size: 900 * 1024,
      source_attachment_ref: 'b'.repeat(64),
    }
    const webpPreview = {
      file_asset_uid: 'vid-thumb-webp',
      preview_for_attachment_uid: 'slot-1',
      mime_type: 'image/webp',
      size: webpBytes.length,
      source_attachment_ref: 'c'.repeat(64),
    }
    const rawFor = (preview: Record<string, unknown>) => ({
      media_display_items: [video, preview],
      content_payload: {
        media_refs: [{
          file_asset_uid: 'vid-asset',
          file_name: 'clip.mp4',
          upload: { attachment_uid: 'slot-1', preview_asset_uid: preview.file_asset_uid },
        }],
      },
    })

    const jpegBlock = media.richContentBlocks(rawFor(jpegPreview), 42, [], source)[0]!
    expect(jpegBlock.thumbnailRef).toBeDefined()
    expect(jpegBlock.thumbnailRef).not.toBe(jpegBlock.originalRef)
    const jpegRes = await media.fetchMedia(jpegBlock.thumbnailRef!)
    expect(Buffer.from(await jpegRes.response.arrayBuffer())).toEqual(jpegBytes)
    expect(requestedUrls.at(-1)?.endsWith('/source-stream')).toBe(true)

    const webpBlock = media.richContentBlocks(rawFor(webpPreview), 42, [], source)[0]!
    expect(webpBlock.thumbnailRef).toBeDefined()
    const webpRes = await media.fetchMedia(webpBlock.thumbnailRef!)
    expect(Buffer.from(await webpRes.response.arrayBuffer())).toEqual(webpBytes)
    expect(requestedUrls.at(-1)?.endsWith('/source-thumbnail')).toBe(true)

    // Mismatched slot or oversized (>1 MiB) companion is rejected.
    expect(media.richContentBlocks(rawFor({ ...jpegPreview, preview_for_attachment_uid: 'wrong-slot' }), 42, [], source)[0]?.thumbnailRef).toBeUndefined()
    expect(media.richContentBlocks(rawFor({ ...jpegPreview, size: 1024 * 1024 + 1 }), 42, [], source)[0]?.thumbnailRef).toBeUndefined()
    media.dispose()
  })
})
