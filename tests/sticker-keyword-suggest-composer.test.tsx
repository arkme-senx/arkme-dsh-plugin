import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }))

const state = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async () => {
  const { emptyTimelineCacheFixture } = await import('./helpers/member-page-fixture.js')
  return {
    callArkme: emptyTimelineCacheFixture(state.callArkme),
    ArkmeClientError: class ArkmeClientError extends Error {},
  }
})

import { ArkmeSurface } from '../src/client/ArkmeSidebar.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../src/client/chat-directory-store.js'
import { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../src/client/composer-draft-store.js'
import { arkmeStickerPackStore } from '../src/client/sticker-pack-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeSourceItem } from '../src/types.js'

const chatSource: ArkmeSourceItem = {
  sourceRef: 'source-chat-suggest',
  sourceKey: 'chat:suggest',
  kind: 'group_chat',
  displayName: '表情联想群',
  activeAtMillis: 1,
  unreadCount: 0,
  latestSequence: 1,
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('ArkmeSidebar chat composer sticker keyword suggest integration', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      hasFocus: () => true,
      activeElement: null,
      body: {},
    })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    }))
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    state.callArkme.mockReset()
    arkmeStickerPackStore.reset()
    arkmeComposerDraftStore.clearAccount(42)
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount(42)
    arkmeChatTimelineDelta.activateAccount(42)
    arkmeInterwovenInvalidation.activateAccount(42)
    arkmeChatDirectory.publish([chatSource])
    arkmeUi.selectSource(chatSource)
  })

  afterEach(async () => {
    if (renderer !== undefined) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
    arkmeComposerDraftStore.clearAccount(42)
    arkmeStickerPackStore.reset()
    arkmeUi.showLogin()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('preheats pack items when subscriptions omit inline stickers, suggests on typed caption, sends sticker_meta, and clears draft', async () => {
    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') {
        return { profile: null, cachedAtMillis: 1, revision: 1 }
      }
      if (operation === 'source.timeline') {
        return { source: chatSource, items: [], hasMore: false }
      }
      if (operation === 'source.members') {
        return { source: chatSource, items: [], total: 0, activeCount: 0 }
      }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') {
        return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      }
      if (operation === 'sticker-packs.subscriptions.list') {
        // Return a subscription with summary only (no inline `stickers`) to exercise lightweight preheat!
        return {
          revision: 1,
          items: [
            {
              pack_id: 'stk-preheat-cat',
              pack_version: '1.1.0',
              availability_status: 'available',
              summary: {
                pack_id: 'stk-preheat-cat',
                version: '1.1.0',
                name: '预热橘猫',
                visibility: 'public',
                status: 'active',
                pack_mode: 'animated',
                sticker_count: 1,
                preview_thumbs: [
                  {
                    sticker_id: 'cat_hi',
                    caption: '收到',
                    is_animated: true,
                    file_asset_uid: 'asset_cat_hi',
                    thumb_url: 'https://cdn.example.com/cat-hi-thumb.webp',
                  },
                ],
                subscriber_count: 50,
                is_subscribed: true,
              },
            },
          ],
        }
      }
      if (operation === 'sticker-packs.detail' && params?.pack_id === 'stk-preheat-cat') {
        return {
          visibility_outcome: 'full',
          pack_id: 'stk-preheat-cat',
          version: '1.1.0',
          visibility: 'public',
          status: 'active',
          is_author: false,
          is_subscribed: true,
          manifest: {
            format: 'arkme-sticker-pack',
            format_version: 1,
            name: '预热橘猫',
            pack_mode: 'animated',
            cover_sticker_id: 'cat_hi',
            cover_file_asset_uid: 'asset_cat_hi',
            white_stroke_enabled: true,
            items: [
              {
                sticker_id: 'cat_hi',
                item_revision: 1,
                sort_order: 0,
                caption: '收到',
                keywords: ['ok', '收到'],
                is_animated: true,
                animation_tier: 'light_motion',
                mime_type: 'image/webp',
                width: 320,
                height: 320,
                file_size: 120_000,
                file_asset_uid: 'asset_cat_hi',
                file_sha256: 'sha_cat_hi',
                thumb_url: 'https://cdn.example.com/cat-hi-thumb.webp',
                preview_url: 'https://cdn.example.com/cat-hi.webp',
              },
            ],
          },
        }
      }
      if (operation === 'sticker-packs.send') {
        return { sourceRef: chatSource.sourceRef, itemUid: 'msg-stk-1', status: 1, sequence: 2 }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const draftKey = arkmeSourceComposerDraftKey(42, chatSource)
    arkmeComposerDraftStore.setText(draftKey, 'ok')

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} active />)
      await flushMicrotasks()
    })

    expect(state.callArkme).toHaveBeenCalledWith('sticker-packs.subscriptions.list', undefined, expect.any(AbortSignal))
    expect(state.callArkme).toHaveBeenCalledWith(
      'sticker-packs.detail',
      { pack_id: 'stk-preheat-cat', pack_version: '1.1.0' },
      expect.any(AbortSignal),
    )

    const suggestItem = renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-preheat-cat:cat_hi' })
    expect(suggestItem).toBeDefined()

    await act(async () => {
      suggestItem.props.onClick()
      await flushMicrotasks()
    })

    expect(state.callArkme).toHaveBeenCalledWith('sticker-packs.send', expect.objectContaining({
      sourceRef: 'source-chat-suggest',
      fileAssetUid: 'asset_cat_hi',
      mimeType: 'image/webp',
      stickerMeta: {
        packId: 'stk-preheat-cat',
        packVersion: '1.1.0',
        stickerId: 'cat_hi',
        caption: '收到',
        isAnimated: true,
      },
    }))
    // Composer draft is cleared after sending suggested pack sticker
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-keyword-suggest-bar': 'true' })).toHaveLength(0)
  })

  it('re-preheats a summary-only pack after remove and re-add of the same version (R1-F1 regression)', async () => {
    let subscribed = true
    let detailCalls = 0
    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') {
        return { profile: null, cachedAtMillis: 1, revision: 1 }
      }
      if (operation === 'source.timeline') return { source: chatSource, items: [], hasMore: false }
      if (operation === 'source.members') return { source: chatSource, items: [], total: 0, activeCount: 0 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sticker-packs.subscriptions.list') {
        return {
          revision: subscribed ? 2 : 1,
          items: subscribed
            ? [{
                pack_id: 'stk-readd-cat',
                pack_version: '1.0.0',
                availability_status: 'available',
                summary: {
                  pack_id: 'stk-readd-cat',
                  version: '1.0.0',
                  name: '重加橘猫',
                  visibility: 'public',
                  status: 'active',
                  sticker_count: 1,
                  preview_thumbs: [],
                  subscriber_count: 5,
                  is_subscribed: true,
                },
              }]
            : [],
        }
      }
      if (operation === 'sticker-packs.detail' && params?.pack_id === 'stk-readd-cat') {
        detailCalls += 1
        return {
          visibility_outcome: 'full',
          pack_id: 'stk-readd-cat',
          version: '1.0.0',
          visibility: 'public',
          status: 'active',
          is_author: false,
          is_subscribed: true,
          manifest: {
            format: 'arkme-sticker-pack',
            format_version: 1,
            name: '重加橘猫',
            pack_mode: 'static',
            cover_sticker_id: 'readd_1',
            cover_file_asset_uid: 'asset_readd_1',
            white_stroke_enabled: true,
            items: [{
              sticker_id: 'readd_1',
              item_revision: 1,
              sort_order: 0,
              caption: '收到',
              is_animated: false,
              animation_tier: 'none',
              mime_type: 'image/webp',
              width: 512,
              height: 512,
              file_size: 20_000,
              file_asset_uid: 'asset_readd_1',
              file_sha256: 'sha_readd_1',
              thumb_url: 'https://cdn.example.com/readd-1.webp',
            }],
          },
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const draftKey = arkmeSourceComposerDraftKey(42, chatSource)
    arkmeComposerDraftStore.setText(draftKey, '收到')

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} active />)
      await flushMicrotasks()
    })
    expect(detailCalls).toBe(1)
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-readd-cat:readd_1' })).toBeDefined()

    // Remove subscription -> cache pruned and bar hides
    subscribed = false
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
      await flushMicrotasks()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-suggest-item': 'stk-readd-cat:readd_1' })).toHaveLength(0)

    // Re-add identical version -> must re-preheat and restore suggestions
    subscribed = true
    await act(async () => {
      arkmeStickerPackStore.notifySubscriptionsChanged()
      await flushMicrotasks()
    })
    expect(detailCalls).toBe(2)
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-readd-cat:readd_1' })).toBeDefined()
  })

  it('preheats more than 12 summary-only packs without truncating the 13th pack (R1-F2 regression)', async () => {
    const packs = Array.from({ length: 14 }, (_, idx) => ({
      pack_id: `stk-many-${String(idx + 1)}`,
      pack_version: '1.0.0',
      availability_status: 'available' as const,
      summary: {
        pack_id: `stk-many-${String(idx + 1)}`,
        version: '1.0.0',
        name: `套包${String(idx + 1)}`,
        visibility: 'public',
        status: 'active',
        sticker_count: 1,
        preview_thumbs: [],
        subscriber_count: 1,
        is_subscribed: true,
      },
    }))
    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') {
        return { profile: null, cachedAtMillis: 1, revision: 1 }
      }
      if (operation === 'source.timeline') return { source: chatSource, items: [], hasMore: false }
      if (operation === 'source.members') return { source: chatSource, items: [], total: 0, activeCount: 0 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sticker-packs.subscriptions.list') return { revision: 1, items: packs }
      if (operation === 'sticker-packs.detail') {
        const packId = String(params?.pack_id ?? '')
        const isPack14 = packId === 'stk-many-14'
        return {
          visibility_outcome: 'full',
          pack_id: packId,
          version: '1.0.0',
          visibility: 'public',
          status: 'active',
          is_author: false,
          is_subscribed: true,
          manifest: {
            format: 'arkme-sticker-pack',
            format_version: 1,
            name: packId,
            pack_mode: 'static',
            cover_sticker_id: `${packId}_s1`,
            cover_file_asset_uid: `asset_${packId}_s1`,
            white_stroke_enabled: true,
            items: [{
              sticker_id: `${packId}_s1`,
              item_revision: 1,
              sort_order: 0,
              caption: isPack14 ? '第十四个' : '其他',
              is_animated: false,
              animation_tier: 'none',
              mime_type: 'image/webp',
              width: 512,
              height: 512,
              file_size: 20_000,
              file_asset_uid: `asset_${packId}_s1`,
              file_sha256: `sha_${packId}`,
              thumb_url: `https://cdn.example.com/${packId}.webp`,
            }],
          },
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const draftKey = arkmeSourceComposerDraftKey(42, chatSource)
    arkmeComposerDraftStore.setText(draftKey, '第十四个')

    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} active />)
      await flushMicrotasks()
      await flushMicrotasks()
    })

    expect(renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-many-14:stk-many-14_s1' })).toBeDefined()
  })

  it('retries only transiently failed pack preheat when re-entering chat without refetching subscriptions (R1-F3 regression)', async () => {
    const secondChat: ArkmeSourceItem = {
      ...chatSource,
      sourceRef: 'source-chat-suggest-2',
      sourceKey: 'chat:suggest-2',
      displayName: '另一个群',
    }
    arkmeChatDirectory.publish([chatSource, secondChat])
    let subCalls = 0
    let flakyDetailAttempts = 0

    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') {
        return { profile: null, cachedAtMillis: 1, revision: 1 }
      }
      if (operation === 'source.timeline') return { source: chatSource, items: [], hasMore: false }
      if (operation === 'source.members') return { source: chatSource, items: [], total: 0, activeCount: 0 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sticker-packs.subscriptions.list') {
        subCalls += 1
        return {
          revision: 1,
          items: [{
            pack_id: 'stk-flaky',
            pack_version: '1.0.0',
            availability_status: 'available',
            summary: {
              pack_id: 'stk-flaky',
              version: '1.0.0',
              name: '弱网套包',
              visibility: 'public',
              status: 'active',
              sticker_count: 1,
              preview_thumbs: [],
              subscriber_count: 2,
              is_subscribed: true,
            },
          }],
        }
      }
      if (operation === 'sticker-packs.detail' && params?.pack_id === 'stk-flaky') {
        flakyDetailAttempts += 1
        if (flakyDetailAttempts === 1) {
          throw new Error('temporary timeout')
        }
        return {
          visibility_outcome: 'full',
          pack_id: 'stk-flaky',
          version: '1.0.0',
          visibility: 'public',
          status: 'active',
          is_author: false,
          is_subscribed: true,
          manifest: {
            format: 'arkme-sticker-pack',
            format_version: 1,
            name: '弱网套包',
            pack_mode: 'static',
            cover_sticker_id: 'flaky_1',
            cover_file_asset_uid: 'asset_flaky_1',
            white_stroke_enabled: true,
            items: [{
              sticker_id: 'flaky_1',
              item_revision: 1,
              sort_order: 0,
              caption: '恢复啦',
              is_animated: false,
              animation_tier: 'none',
              mime_type: 'image/webp',
              width: 512,
              height: 512,
              file_size: 18_000,
              file_asset_uid: 'asset_flaky_1',
              file_sha256: 'sha_flaky_1',
              thumb_url: 'https://cdn.example.com/flaky-1.webp',
            }],
          },
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    })

    const draftKey1 = arkmeSourceComposerDraftKey(42, chatSource)
    const draftKey2 = arkmeSourceComposerDraftKey(42, secondChat)
    arkmeComposerDraftStore.setText(draftKey1, '恢复啦')
    arkmeComposerDraftStore.setText(draftKey2, '恢复啦')

    // First entry: detail fails transiently -> no suggestion yet
    await act(async () => {
      renderer = create(<ArkmeSurface productChrome={false} active />)
      await flushMicrotasks()
    })
    expect(subCalls).toBe(1)
    expect(flakyDetailAttempts).toBe(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-sticker-suggest-item': 'stk-flaky:flaky_1' })).toHaveLength(0)

    // Switch to second chat: subscriptions/list is NOT refetched, only failed pack detail retries and recovers!
    await act(async () => {
      arkmeUi.selectSource(secondChat)
      await flushMicrotasks()
    })
    expect(subCalls).toBe(1)
    expect(flakyDetailAttempts).toBe(2)
    expect(renderer!.root.findByProps({ 'data-arkme-sticker-suggest-item': 'stk-flaky:flaky_1' })).toBeDefined()
  })
})
