import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

const state = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }))
vi.mock('../src/client/api.js', async () => {
  const { ArkmeClientError } = await import('../src/sdk/index.js')
  return {
    ArkmeClientError,
    callArkme: state.callArkme,
  }
})

import { ArkmeConversationWindow } from '../src/client/ArkmeConversationWindow.js'
import { ArkmePersistentSidebar, selectPersistentSendToSelfSource } from '../src/client/ArkmePersistentShell.js'
import { ArkmeSurface } from '../src/client/ArkmeSidebar.js'
import { BuiltinConversationPreview } from '../src/client/BuiltinConversationPreview.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../src/client/chat-directory-store.js'
import { ArkmeConversationMemoryCache } from '../src/client/conversation-memory-cache.js'
import {
  conversationWindowTarget,
  openConversationWindow,
  type ConversationWindowTarget,
} from '../src/client/conversation-window.js'
import {
  readConversationWindowBootstrap,
  readConversationWindowContent,
  registerConversationWindowContent,
  restoreConversationWindowContent,
  type ConversationWindowBootstrap,
} from '../src/client/conversation-window-bootstrap.js'
import { useArkmeRealtimeClientEvents } from '../src/client/realtime-client-events.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import { SelfTopicDirectoryCache } from '../src/client/self-topic-directory-cache.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeSourceItem, ArkmeSourceList, ArkmeTimelinePage } from '../src/types.js'

const selfSource: ArkmeSourceItem = {
  kind: 'send_to_self',
  sourceRef: 'ref-self',
  sourceKey: 'send_to_self:all',
  displayName: '发给自己',
  activeAtMillis: 9000,
  unreadCount: 0,
}

function selfRecordItem(itemUid: string, sendAtMillis: number, textContent: string) {
  return {
    itemUid,
    sendAtMillis,
    senderName: '我',
    isMe: true,
    title: '',
    textContent,
    status: 1,
    recordVersion: 1,
  }
}

function buttonText(node: { children: ReadonlyArray<unknown> }): string {
  return node.children.map(child => typeof child === 'string' ? child : '').join('')
}

function detachedWindowTree(renderer: ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON())
}

describe('Detached personal timeline hard privacy withdrawal', () => {
  let renderer: ReactTestRenderer | undefined
  let socket: { onmessage: ((event: MessageEvent<string>) => void) | null; close: () => void } | undefined

  beforeEach(() => {
    socket = undefined
    const eventWindow = Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      location: { protocol: 'http:', host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' },
    }) as EventTarget & Record<string, unknown>
    eventWindow.top = eventWindow
    eventWindow.parent = eventWindow
    eventWindow.window = eventWindow
    vi.stubGlobal('window', eventWindow)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      hasFocus: () => true,
      activeElement: null,
      body: {},
      documentElement: { getBoundingClientRect: () => ({ width: 1200 }) },
    }))
    class FakeWebSocket {
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() { socket = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    state.callArkme.mockReset()
    arkmeSelfPrivacyAuthority.reset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeChatDirectory.activateAccount('test:42')
    arkmeChatTimelineDelta.activateAccount('test:42')
    arkmeInterwovenInvalidation.activateAccount('test:42')
    arkmeUi.selectSource(selfSource)
  })

  afterEach(async () => {
    if (renderer !== undefined) await act(async () => { renderer?.unmount() })
    renderer = undefined
    arkmeUi.showLogin()
    arkmeChatDirectory.activateAccount(undefined)
    arkmeSelfPrivacyAuthority.reset()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('withdraws locked records immediately in an open detached self window on one hard topic-directory event without bumping recordRevision or reading stale local cache', async () => {
    const timelineCalls: Array<{ cursor?: unknown }> = []
    let releaseReload: ((page: ArkmeTimelinePage) => void) | undefined
    let reloadPhase: 'initial' | 'hold' | 'fail' = 'initial'
    state.callArkme.mockImplementation(async (operation: string, payload?: { cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'sources.list') return { directory: 'send_to_self', items: [selfSource], hasMore: false }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.timeline') {
        timelineCalls.push({ cursor: payload?.cursor })
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-secret', 9000, '待锁定快记正文')],
            hasMore: false,
          }
        }
        if (reloadPhase === 'initial') {
          return {
            source: selfSource,
            items: [
              selfRecordItem('rec-secret', 9000, '待锁定快记正文'),
              selfRecordItem('rec-public', 5000, '剩余公开正文'),
            ],
            hasMore: false,
          }
        }
        if (reloadPhase === 'hold') {
          return await new Promise<ArkmeTimelinePage>(resolve => { releaseReload = resolve })
        }
        throw new Error('上游快照暂不可用')
      }
      return {}
    })

    function DetachedSelfWindow() {
      const auth = arkmeAuthStore.getSnapshot().auth
      useArkmeRealtimeClientEvents(auth, 0, false, { ownsMessagePreparing: true, ownsNotifications: false })
      return <ArkmeSurface productChrome={false} ownsQrLogin={false} />
    }

    await act(async () => {
      renderer = create(<DetachedSelfWindow />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('待锁定快记正文')
    })

    const recordRevisionBefore = arkmeUi.getRecordRevision()
    timelineCalls.length = 0
    reloadPhase = 'hold'

    // Deliver ONE hard topic-directory privacy invalidation (no projection:'record').
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          revision: 1,
          hard: true,
          accountScope: 'test:42',
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
    })

    // 1) Locked record is immediately withdrawn even while the reload is still in flight.
    expect(detachedWindowTree(renderer!)).not.toContain('待锁定快记正文')
    // 2) Reload skips cacheOnly local SQLite read and hits network directly.
    await vi.waitFor(() => { expect(releaseReload).toBeDefined() })
    expect(timelineCalls).toHaveLength(1)
    expect(timelineCalls[0]?.cursor).toBeUndefined()
    // 3) recordRevision is unchanged so ArkmePersistentShell does not reset its retry counter.
    expect(arkmeUi.getRecordRevision()).toBe(recordRevisionBefore)

    // 4) Reload settles with only the unlocked record.
    await act(async () => {
      releaseReload!({
        source: selfSource,
        items: [selfRecordItem('rec-public', 5000, '剩余公开正文')],
        hasMore: false,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(detachedWindowTree(renderer!)).not.toContain('待锁定快记正文')
    expect(detachedWindowTree(renderer!)).toContain('剩余公开正文')

    // 5) On a subsequent hard invalidation where network reload fails, local cache is NOT resurrected.
    reloadPhase = 'fail'
    timelineCalls.length = 0
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          revision: 2,
          hard: true,
          accountScope: 'test:42',
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(timelineCalls).toHaveLength(1)
    expect(timelineCalls[0]?.cursor).toBeUndefined()
    expect(detachedWindowTree(renderer!)).not.toContain('剩余公开正文')
    expect(detachedWindowTree(renderer!)).not.toContain('待锁定快记正文')
    expect(detachedWindowTree(renderer!)).toContain('上游快照暂不可用')

    // 6) Even if another foreground/focus event fires while reload is still unsettled after the 502,
    // local SQLite cacheOnly must NOT be read or resurrect stale records.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(timelineCalls.some(call => (call.cursor as { unified?: { cacheOnly?: boolean } } | undefined)?.unified?.cacheOnly === true)).toBe(false)
    expect(detachedWindowTree(renderer!)).not.toContain('待锁定快记正文')
  })

  it('withdraws plaintext immediately in an open BuiltinConversationPreview SelfPreview on hard invalidation and blocks SQLite cacheOnly across 502 retries and remounts until 200 recovers', async () => {
    const timelineCalls: Array<{ cursor?: unknown }> = []
    let mode: 'initial' | 'fail' | 'recovered' = 'initial'
    state.callArkme.mockImplementation(async (operation: string, payload?: { cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'source.timeline') {
        timelineCalls.push({ cursor: payload?.cursor })
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-secret', 9000, '预览弹窗旧明文')],
            hasMore: false,
            cache: { origin: 'local', persistence: 'committed', stale: true },
          }
        }
        if (mode === 'initial') {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-secret', 9000, '预览弹窗旧明文')],
            hasMore: false,
            selfPrivacyEpoch: '0:0:0',
          }
        }
        if (mode === 'fail') {
          throw new Error('502 上游快照不可用')
        }
        return {
          source: selfSource,
          items: [selfRecordItem('rec-public', 5000, '预览恢复后公开正文')],
          hasMore: false,
          selfPrivacyEpoch: '0:0:1',
        }
      }
      return {}
    })

    function PreviewHost({ open }: { open: boolean }) {
      const auth = arkmeAuthStore.getSnapshot().auth
      useArkmeRealtimeClientEvents(auth, 0, false, { ownsMessagePreparing: true, ownsNotifications: false })
      return open ? <BuiltinConversationPreview kind="self" name="发给自己" selfSource={selfSource} onClose={() => {}} /> : null
    }

    await act(async () => {
      renderer = create(<PreviewHost open />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('预览弹窗旧明文')
    })

    // Hard invalidation arrives while network stays 502: plaintext is withdrawn and NO cacheOnly read occurs.
    mode = 'fail'
    timelineCalls.length = 0
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          revision: 1,
          hard: true,
          accountScope: 'test:42',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: false, unverified: true },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(detachedWindowTree(renderer!)).not.toContain('预览弹窗旧明文')
    expect(timelineCalls.some(call => (call.cursor as { unified?: { cacheOnly?: boolean } } | undefined)?.unified?.cacheOnly === true)).toBe(false)

    // Close & remount the preview dialog while Host is STILL 502: must NOT resurrect SQLite cacheOnly rows.
    timelineCalls.length = 0
    await act(async () => {
      renderer!.update(<PreviewHost open={false} />)
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.update(<PreviewHost open />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(detachedWindowTree(renderer!)).not.toContain('预览弹窗旧明文')
    expect(timelineCalls.some(call => (call.cursor as { unified?: { cacheOnly?: boolean } } | undefined)?.unified?.cacheOnly === true)).toBe(false)

    // Once network recovers (200), retrying displays the verified unlocked record.
    mode = 'recovered'
    await act(async () => {
      const retryButton = renderer!.root.findAllByType('button').find(btn => buttonText(btn).includes('重试'))
      retryButton?.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('预览恢复后公开正文')
    })
    expect(detachedWindowTree(renderer!)).not.toContain('预览弹窗旧明文')
  })

  it('withholds stale pre-lock bootstrap items while preserving viewport on detached ArkmeConversationWindow reload via bridge.context(), and withdraws on resumed WS reconcile when selfPrivacy epoch advances', async () => {
    // 1) Unit check: restoreConversationWindowContent with allowTimeline: false preserves viewport without storing timeline.
    const cache = new ArkmeConversationMemoryCache()
    restoreConversationWindowContent(cache, 'ref-self', {
      timeline: { mode: 'latest', items: [selfRecordItem('rec-secret', 9000, '引导旧明文')], aiPolishNotices: [], hasMore: false },
      viewport: { scrollTop: 320, stickToBottom: false },
    }, { allowTimeline: false })
    expect(cache.getTimeline('ref-self')).toBeUndefined()
    expect(cache.getViewport('ref-self')).toEqual({ scrollTop: 320, stickToBottom: false })

    // 2) Real ArkmeConversationWindow reload via bridge.context() returning the opening-time bootstrap.
    let releaseReload: ((page: ArkmeTimelinePage) => void) | undefined
    let phase: 'hold-after-reload' | 'after-reconcile' = 'hold-after-reload'
    const detachedSelfSource: ArkmeSourceItem = {
      kind: 'send_to_self',
      sourceRef: 'ref-self',
      displayName: '发给自己',
      activeAtMillis: 9000,
      unreadCount: 0,
    }
    const openingBootstrap: ConversationWindowBootstrap = {
      version: 1,
      accountKey: 'test:42',
      sourceKey: 'ref-self',
      auth: { status: 'authenticated', environment: 'test', userId: 42 },
      content: {
        timeline: {
          mode: 'latest',
          items: [selfRecordItem('rec-secret', 9000, '开窗引导旧明文')],
          aiPolishNotices: [],
          hasMore: false,
        },
        viewport: { scrollTop: 320, stickToBottom: false },
      },
    }
    vi.stubGlobal('arkmeConversation', {
      version: 1,
      bootstrapVersion: 1,
      context: vi.fn(async () => ({
        accountKey: 'test:42',
        sourceKey: 'ref-self',
        source: detachedSelfSource,
        bootstrap: structuredClone(openingBootstrap),
      })),
      active: vi.fn(async () => true),
    })
    state.callArkme.mockImplementation(async (operation: string, payload?: { cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:1', fresh: true, unverified: false },
        }
      }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'sources.list') return { directory: 'send_to_self', items: [detachedSelfSource], hasMore: false }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: detachedSelfSource, items: [], hasMore: false }
        }
        if (phase === 'hold-after-reload') {
          return await new Promise<ArkmeTimelinePage>(resolve => { releaseReload = resolve })
        }
        return {
          source: detachedSelfSource,
          items: [selfRecordItem('rec-after-reconcile', 4000, '重连后公开正文')],
          hasMore: false,
          selfPrivacyEpoch: '0:0:2',
        }
      }
      return {}
    })

    // Simulate fresh renderer reload (auth store starts logged-out/unchecked and privacy authority is unverified).
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    arkmeSelfPrivacyAuthority.reset()
    await act(async () => {
      renderer = create(<ArkmeConversationWindow />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Stale pre-lock bootstrap plaintext MUST NOT be rendered while network verification is pending.
    expect(detachedWindowTree(renderer!)).not.toContain('开窗引导旧明文')
    await vi.waitFor(() => { expect(releaseReload).toBeDefined() })

    // Settle initial verified timeline at epoch 0:0:1.
    await act(async () => {
      releaseReload!({
        source: detachedSelfSource,
        items: [selfRecordItem('rec-v1', 7000, '代次一待锁正文')],
        hasMore: false,
        selfPrivacyEpoch: '0:0:1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('代次一待锁正文')
    })

    // 3) Simulate WS disconnect + resumed reconcile carrying advanced selfPrivacy epoch 0:0:2.
    phase = 'after-reconcile'
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          revision: 2,
          connected: true,
          resumed: true,
          connectionGeneration: 2,
          refresh: 'none',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:2', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('重连后公开正文')
    })
    expect(detachedWindowTree(renderer!)).not.toContain('代次一待锁正文')
  })

  it('resets loadingOlder pagination state when hard privacy invalidation interrupts an in-flight older history request so pagination works after recovery', async () => {
    let olderCallCount = 0
    let firstPagePhase: 'initial' | 'after-hard' = 'initial'
    let olderRequestAborted = false
    const olderCursors: unknown[] = []
    state.callArkme.mockImplementation(async (operation: string, payload?: { cursor?: { itemUid?: string; sendAtMillis?: number; unified?: { cacheOnly?: boolean } } }, signal?: AbortSignal) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'sources.list') return { directory: 'send_to_self', items: [selfSource], hasMore: false }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: selfSource, items: [], hasMore: false }
        }
        if (payload?.cursor?.itemUid) {
          olderCallCount += 1
          olderCursors.push(payload.cursor)
          if (olderCallCount === 1) {
            return await new Promise<ArkmeTimelinePage>((_resolve, reject) => {
              signal?.addEventListener('abort', () => {
                olderRequestAborted = true
                const err = new Error('aborted')
                err.name = 'AbortError'
                reject(err)
              }, { once: true })
            })
          }
          return {
            source: selfSource,
            items: [selfRecordItem('rec-older-ok', 2000, '更早公开历史记录')],
            hasMore: false,
            selfPrivacyEpoch: '0:0:1',
          }
        }
        if (firstPagePhase === 'initial') {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-p1', 9000, '首屏旧记录')],
            hasMore: true,
            nextCursor: { itemUid: 'rec-p1', sendAtMillis: 9000 },
            selfPrivacyEpoch: '0:0:0',
          }
        }
        return {
          source: selfSource,
          items: [selfRecordItem('rec-p1-new', 8000, '硬失效后新首屏')],
          hasMore: true,
          nextCursor: { itemUid: 'rec-p1-new', sendAtMillis: 8000 },
          selfPrivacyEpoch: '0:0:1',
        }
      }
      return {}
    })

    function DetachedSelfWindow() {
      const auth = arkmeAuthStore.getSnapshot().auth
      useArkmeRealtimeClientEvents(auth, 0, false, { ownsMessagePreparing: true, ownsNotifications: false })
      return <ArkmeSurface productChrome={false} ownsQrLogin={false} />
    }

    await act(async () => {
      renderer = create(<DetachedSelfWindow />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('首屏旧记录')
    })

    // 1) Start an older history pagination request (held in flight -> loadingOlder = true).
    const findLoadOlderButton = () => renderer!.root.findAllByType('button').find(btn => {
      const label = buttonText(btn)
      return label.includes('更早') || label.includes('历史')
    })
    const initialOlderBtn = findLoadOlderButton()
    expect(initialOlderBtn).toBeDefined()
    await act(async () => {
      initialOlderBtn!.props.onClick()
      await Promise.resolve()
    })
    expect(olderCallCount).toBe(1)

    // 2) Deliver hard privacy invalidation while older pagination is in flight.
    firstPagePhase = 'after-hard'
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          revision: 1,
          hard: true,
          accountScope: 'test:42',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:1', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(olderRequestAborted).toBe(true)
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('硬失效后新首屏')
    })

    // 3) loadingOlder MUST be reset so clicking load-older again succeeds and renders the older page!
    const recoveredOlderBtn = findLoadOlderButton()
    expect(recoveredOlderBtn).toBeDefined()
    expect(recoveredOlderBtn!.props.disabled).not.toBe(true)
    await act(async () => {
      recoveredOlderBtn!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('更早公开历史记录')
    })
    expect(olderCallCount).toBe(2)
    expect(olderCursors[1]).toEqual({ itemUid: 'rec-p1-new', sendAtMillis: 8000 })
  })

  it('strips personal timeline plaintext from readConversationWindowBootstrap IPC payload while preserving viewport, and rejects stale in-flight auth.status responses started before hard invalidation', async () => {
    const cache = new ArkmeConversationMemoryCache()
    cache.storeTimeline('ref-self', {
      mode: 'latest',
      items: [selfRecordItem('rec-ipc-secret', 9000, '不得跨IPC传递的个人正文')],
      aiPolishNotices: [],
      hasMore: false,
    })
    cache.storeViewport('ref-self', { scrollTop: 420, stickToBottom: false })
    const unregister = registerConversationWindowContent('test:42', sourceKey => readConversationWindowContent(cache, sourceKey))
    try {
      const bootstrap = readConversationWindowBootstrap('test:42', 'ref-self', selfSource)
      expect(bootstrap).toBeDefined()
      expect(JSON.stringify(bootstrap)).not.toContain('不得跨IPC传递的个人正文')
      expect(bootstrap?.content?.timeline.items).toEqual([])
      expect(bootstrap?.content?.viewport).toEqual({ scrollTop: 420, stickToBottom: false })
    } finally {
      unregister()
    }

    // Stale in-flight auth.status started BEFORE a hard invalidation must NOT re-authorize local cache.
    let resolveStaleAuth!: (value: unknown) => void
    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'auth.status') return await new Promise(resolve => { resolveStaleAuth = resolve })
      if (operation === 'auth.config') return { environment: 'test' }
      return {}
    })
    const staleRefresh = arkmeAuthStore.refresh()
    await vi.waitFor(() => { expect(resolveStaleAuth).toBeDefined() })
    arkmeSelfPrivacyAuthority.markHardInvalidated('test:42', {
      accountScope: 'test:42', epoch: '0:0:0', fresh: false, unverified: true,
    })
    resolveStaleAuth({
      status: 'authenticated',
      environment: 'test',
      userId: 42,
      selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
    })
    await staleRefresh
    expect(arkmeSelfPrivacyAuthority.isUnverified('test:42')).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canUseLocalSelfCache('test:42')).toBe(false)

    // R5-007: undefined selfPrivacyEpoch must NOT unlock local cache or clear unverified state.
    arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', undefined)
    expect(arkmeSelfPrivacyAuthority.isUnverified('test:42')).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canUseLocalSelfCache('test:42')).toBe(false)
    arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:1')
    expect(arkmeSelfPrivacyAuthority.isUnverified('test:42')).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canUseLocalSelfCache('test:42')).toBe(true)
  })

  it('withdraws main sidebar sendToSelf summary immediately when WS misses directory-update and only auth.status delivers privacy revocation', async () => {
    const projectedWithSecret: ArkmeSourceItem = {
      ...selfSource,
      latestPreview: '锁前旧摘要',
    }
    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 1,
        cachedAtMillis: 1,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: projectedWithSecret,
      },
    })
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBe('锁前旧摘要')

    const localBeforeRevocation = {
      userId: 42,
      source: { ...selfSource, latestPreview: '本地列表旧摘要' },
      baselineProjected: arkmeChatDirectory.getSnapshot().projection?.sendToSelf,
      privacyRevision: arkmeUi.getSelfPrivacyRevision(),
    }
    expect(selectPersistentSendToSelfSource(
      localBeforeRevocation,
      arkmeChatDirectory.getSnapshot().projection?.sendToSelf,
      42,
      arkmeUi.getSelfPrivacyRevision(),
      arkmeSelfPrivacyAuthority.isUnverified('test:42'),
    )?.latestPreview).toBe('本地列表旧摘要')

    // Deliver privacy revocation ONLY via auth.status (no WS directory-update received).
    const revBefore = arkmeUi.getSelfPrivacyRevision()
    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true },
        }
      }
      if (operation === 'auth.config') return { environment: 'test' }
      return {}
    })
    await arkmeAuthStore.refresh()

    // Both root projection AND sidebar selector immediately strip the stale summary.
    expect(arkmeUi.getSelfPrivacyRevision()).toBe(revBefore + 1)
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()
    expect(selectPersistentSendToSelfSource(
      localBeforeRevocation,
      arkmeChatDirectory.getSnapshot().projection?.sendToSelf,
      42,
      arkmeUi.getSelfPrivacyRevision(),
      arkmeSelfPrivacyAuthority.isUnverified('test:42'),
    )?.latestPreview).toBeUndefined()
    // Even if a stale projection still held latestPreview while unverified, selector strips it.
    expect(selectPersistentSendToSelfSource(
      undefined,
      projectedWithSecret,
      42,
      arkmeUi.getSelfPrivacyRevision(),
      arkmeSelfPrivacyAuthority.isUnverified('test:42'),
    )?.latestPreview).toBeUndefined()
  })

  it('discards in-flight refreshRoot() HTTP responses and stale same-revision or old-epoch directory-update pushes after privacy revocation, and signals epoch change on sources.list', async () => {
    const { ArkmeChatDirectoryStore } = await import('../src/client/chat-directory-store.js')
    let resolveInFlightRoot!: (page: unknown) => void
    const directory = new ArkmeChatDirectoryStore({
      loadPage: async () => await new Promise(resolve => { resolveInFlightRoot = resolve }) as never,
    })
    directory.activateAccount('test:42')
    directory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 5,
        cachedAtMillis: 1,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '旧根目录摘要' },
        sendToSelfPrivacyEpoch: '0:0:0',
      },
    })
    arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:0')

    // 1) Start an in-flight refreshRoot() BEFORE privacy revocation.
    const rootRefresh = directory.refreshRoot({ force: true })
    await vi.waitFor(() => { expect(resolveInFlightRoot).toBeDefined() })

    // 2) Privacy revocation invalidates in-flight root reads and clears preview.
    arkmeSelfPrivacyAuthority.markHardInvalidated('test:42', {
      accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
    })
    directory.invalidateRoot()
    directory.clearSendToSelfPreview()
    expect(directory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()

    // 3) Post-revocation sources.list verifies epoch 0:0:1 (clearing unverified) while baselineProjected is the cleared projection.
    const baselineAfterRevoke = directory.getSnapshot().projection?.sendToSelf
    const localVerified = {
      userId: 42,
      source: { ...selfSource, latestPreview: '新核验列表摘要' },
      baselineProjected: baselineAfterRevoke,
      privacyRevision: arkmeUi.getSelfPrivacyRevision(),
    }
    const verifyResult = arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:1')
    expect(verifyResult).toEqual({ accepted: true, epochChanged: false })

    // 4) Stale in-flight refreshRoot() HTTP resolves AFTER unverified cleared -> MUST be discarded!
    resolveInFlightRoot({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 6,
        cachedAtMillis: 2,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '在途复活旧摘要' },
        sendToSelfPrivacyEpoch: '0:0:0',
      },
    })
    await rootRefresh
    expect(directory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()

    // 5) Stale same-revision (rev 5) AND stale old-epoch (rev 6, epoch 0:0:0) WS directory-updates MUST NOT resurrect old preview or clobber localVerified!
    directory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 5,
        cachedAtMillis: 3,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '同版本旧推送摘要' },
      },
    })
    directory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 6,
        cachedAtMillis: 4,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '旧代次推送摘要' },
        sendToSelfPrivacyEpoch: '0:0:0',
      },
    })
    expect(directory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()
    expect(selectPersistentSendToSelfSource(
      localVerified,
      directory.getSnapshot().projection?.sendToSelf,
      42,
      arkmeUi.getSelfPrivacyRevision(),
      arkmeSelfPrivacyAuthority.isUnverified('test:42'),
    )?.latestPreview).toBe('新核验列表摘要')

    // 6) Fresh post-revocation directory-update (rev 7, epoch 0:0:1) IS accepted cleanly.
    directory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 7,
        cachedAtMillis: 5,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '核验后根目录新摘要' },
        sendToSelfPrivacyEpoch: '0:0:1',
      },
    })
    expect(directory.getSnapshot().projection?.sendToSelf?.latestPreview).toBe('核验后根目录新摘要')

    // 7) Observing a newer epoch via sources.list signals accepted & epochChanged: true so caller triggers full revocation.
    expect(arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:2')).toEqual({ accepted: true, epochChanged: true })
  })

  it('strips latestPreview from send_to_self target.source passed to bridge.open() and from legacy bridge.context() on detached window reload', async () => {
    let openedTarget: ConversationWindowTarget | undefined
    let openedBootstrap: ConversationWindowBootstrap | undefined
    const bridge = {
      version: 1,
      bootstrapVersion: 1,
      account: vi.fn(async () => true),
      open: vi.fn(async (target: ConversationWindowTarget, bootstrap?: ConversationWindowBootstrap) => {
        openedTarget = structuredClone(target)
        openedBootstrap = bootstrap ? structuredClone(bootstrap) : undefined
        return true
      }),
      context: vi.fn(async () => ({
        accountKey: 'test:42',
        sourceKey: 'ref-self',
        source: { ...selfSource, latestPreview: '旧端残留摘要' },
        bootstrap: openedBootstrap,
      })),
      active: vi.fn(async () => true),
    }
    vi.stubGlobal('arkmeConversation', bridge)

    const cache = new ArkmeConversationMemoryCache()
    cache.storeTimeline('ref-self', {
      mode: 'latest',
      items: [selfRecordItem('rec-s1', 9000, '敏感正文')],
      aiPolishNotices: [],
      hasMore: false,
    })
    const unregister = registerConversationWindowContent('test:42', sourceKey => readConversationWindowContent(cache, sourceKey))
    try {
      await openConversationWindow({ ...selfSource, latestPreview: '敏感短快记摘要' })
    } finally {
      unregister()
    }
    expect(openedTarget).toBeDefined()
    expect(JSON.stringify(openedTarget)).not.toContain('敏感短快记摘要')
    expect(openedTarget?.source.latestPreview).toBeUndefined()
    expect(JSON.stringify(openedBootstrap)).not.toContain('敏感正文')
    expect(JSON.stringify(openedBootstrap)).not.toContain('敏感短快记摘要')

    // Ordinary chat targets retain their full source object unchanged.
    const chatSource: ArkmeSourceItem = {
      kind: 'group_chat',
      sourceRef: 'ref-chat',
      sourceKey: 'group_chat:1',
      displayName: '测试群',
      activeAtMillis: 9000,
      unreadCount: 2,
      latestPreview: '普通群摘要',
    }
    expect(conversationWindowTarget('test:42', chatSource)?.source.latestPreview).toBe('普通群摘要')

    // Even if a legacy desktop context() still carries latestPreview on send_to_self, ArkmeConversationWindow strips it on mount.
    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'sources.list') return { directory: 'send_to_self', items: [selfSource], hasMore: false }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.timeline') return { source: selfSource, items: [], hasMore: false, selfPrivacyEpoch: '0:0:1' }
      return {}
    })
    await act(async () => {
      renderer = create(<ArkmeConversationWindow />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeUi.getSnapshot().selectedSource?.latestPreview).toBeUndefined()
  })

  it('prevents late pre-revocation sources.list and root directory-update responses from rolling back selfPrivacyEpoch or restoring pre-lock summary when WS revocation lags behind timeline verification', async () => {
    let allowFreshSourcesList = false
    const pendingStaleSourcesLists: Array<(page: ArkmeSourceList) => void> = []
    let releaseNewTimeline!: (page: ArkmeTimelinePage) => void
    state.callArkme.mockImplementation(async (operation: string, payload?: { directory?: string; cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'provider.instance') return { instanceId: 'host-1' }
      if (operation === 'sources.list' && payload?.directory === 'send_to_self') {
        if (!allowFreshSourcesList) {
          // Started before lock -> will resolve LATE with epoch 0:0:0 and pre-lock summary!
          return await new Promise<ArkmeSourceList>(resolve => { pendingStaleSourcesLists.push(resolve) })
        }
        return {
          directory: 'send_to_self',
          items: [
            { ...selfSource, latestPreview: '锁后新公开摘要' },
            { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
          ],
          hasMore: false,
          selfPrivacyEpoch: '0:0:1',
        }
      }
      if (operation === 'sources.list') {
        return { directory: 'root', items: [], hasMore: false }
      }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: selfSource, items: [], hasMore: false }
        }
        return await new Promise<ArkmeTimelinePage>(resolve => { releaseNewTimeline = resolve })
      }
      return {}
    })

    // Seed initial client state at epoch 0:0:0 with root directory pre-lock summary.
    arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:0')
    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 1,
        cachedAtMillis: 1,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '根目录锁前旧摘要' },
        sendToSelfPrivacyEpoch: '0:0:0',
      },
    })

    const fakeUseSessions = <T,>(selector: (state: { byId: Record<string, { displayTitle: string; updatedAt: number }> }) => T): T => (
      selector({ byId: {} })
    )
    function CombinedMainWorkspace() {
      const auth = arkmeAuthStore.getSnapshot().auth
      useArkmeRealtimeClientEvents(auth, 0, false, { ownsMessagePreparing: true, ownsNotifications: false })
      return <>
        <ArkmePersistentSidebar
          collapsed={false}
          useSessions={fakeUseSessions as never}
          renderSlot={((_slot: string, props?: { renderEntry?: () => unknown }) => props?.renderEntry?.() ?? null) as never}
          collapseSidebar={() => {}}
          closeDetails={() => {}}
        />
        <ArkmeSurface productChrome={false} ownsQrLogin={false} />
      </>
    }

    await act(async () => {
      renderer = create(<CombinedMainWorkspace />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(pendingStaleSourcesLists.length).toBeGreaterThanOrEqual(1)
      expect(releaseNewTimeline).toBeDefined()
    })
    const privacyRevBefore = arkmeUi.getSelfPrivacyRevision()

    // 1) Server locks the record -> WS revocation is DELAYED, while timeline verifies epoch 0:0:1 first!
    allowFreshSourcesList = true
    await act(async () => {
      releaseNewTimeline!({
        source: selfSource,
        items: [selfRecordItem('rec-public-only', 5000, '锁后公开正文')],
        hasMore: false,
        selfPrivacyEpoch: '0:0:1',
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Timeline discovering 0:0:1 MUST publish unified withdrawal: bump selfPrivacyRevision and strip old root preview!
    expect(arkmeUi.getSelfPrivacyRevision()).toBe(privacyRevBefore + 1)
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()
    expect(detachedWindowTree(renderer!)).toContain('锁后公开正文')

    // 2) Pre-revocation sources.list calls (started BEFORE lock) now resolve LATE with epoch 0:0:0 and pre-lock summary!
    await act(async () => {
      for (const resolveStale of pendingStaleSourcesLists) {
        resolveStale({
          directory: 'send_to_self',
          items: [
            { ...selfSource, latestPreview: '迟到列表锁前旧摘要' },
            { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
          ],
          hasMore: false,
          selfPrivacyEpoch: '0:0:0',
        })
      }
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Authority MUST NOT roll back to 0:0:0, and sidebar MUST NOT show the stale pre-lock summary!
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:0', false)).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)
    expect(detachedWindowTree(renderer!)).not.toContain('迟到列表锁前旧摘要')
    expect(detachedWindowTree(renderer!)).not.toContain('根目录锁前旧摘要')
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('锁后新公开摘要')
    })

    // 3) Pre-revocation delayed root directory-update (higher rev 2, old epoch 0:0:0) arrives AFTER late sources.list -> MUST still be rejected!
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'directory-update',
          revision: 1,
          page: {
            directory: 'root',
            items: [],
            hasMore: false,
            projection: {
              phase: 'complete',
              revision: 2,
              cachedAtMillis: 2,
              pendingChanges: false,
              bots: [],
              visibility: [],
              sendToSelf: { ...selfSource, latestPreview: '迟到根目录推送锁前旧摘要' },
              sendToSelfPrivacyEpoch: '0:0:0',
            },
          },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()
    expect(detachedWindowTree(renderer!)).not.toContain('迟到根目录推送锁前旧摘要')
    expect(detachedWindowTree(renderer!)).toContain('锁后新公开摘要')

    // 4) Stale direct authority rollback call (0:0:0 after 0:0:1) is monotonically rejected without mutating state.
    expect(arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:0')).toEqual({ accepted: false, epochChanged: false })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:0', false)).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)
  })

  it('enforces monotonic selfPrivacyEpoch across BuiltinConversationPreview, auth.status, delayed WS events, SelfTopicDirectoryCache, and resets on Host restart', async () => {
    // 1) BuiltinConversationPreview SelfPreview discovering 0:0:1 withdraws root directory preview and rejects stale 0:0:0;
    //    older pagination discovering 0:0:2 wipes 0:0:1 page 1 and reloads page 1 cleanly.
    let previewInitialCalls = 0
    let previewOlderCalls = 0
    let hostRestarted = false
    state.callArkme.mockImplementation(async (operation: string, payload?: { cursor?: { itemUid?: string; unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'provider.instance') return { instanceId: hostRestarted ? 'host-b-restarted' : 'host-a' }
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
        }
      }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: selfSource, items: [], hasMore: false }
        }
        if (hostRestarted) {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-restarted', 9500, '重启后新实例正文')],
            hasMore: false,
            selfPrivacyEpoch: '0:0:0',
          }
        }
        if (payload?.cursor?.itemUid) {
          previewOlderCalls += 1
          return {
            source: selfSource,
            items: [selfRecordItem('rec-older-v2', 4000, '代次二更早公开')],
            hasMore: false,
            selfPrivacyEpoch: '0:0:2',
          }
        }
        previewInitialCalls += 1
        if (previewInitialCalls === 1) {
          return {
            source: selfSource,
            items: [selfRecordItem('rec-v1', 9000, '预览代次一正文')],
            hasMore: true,
            nextCursor: { itemUid: 'rec-v1', sendAtMillis: 9000 },
            selfPrivacyEpoch: '0:0:1',
          }
        }
        return {
          source: selfSource,
          items: [selfRecordItem('rec-v2', 8000, '预览代次二新首屏')],
          hasMore: false,
          selfPrivacyEpoch: '0:0:2',
        }
      }
      return {}
    })

    arkmeChatDirectory.applyHostPage({
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 1,
        cachedAtMillis: 1,
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: { ...selfSource, latestPreview: '预览前旧根目录摘要' },
        sendToSelfPrivacyEpoch: '0:0:0',
      },
    })
    expect(arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('test:42', '0:0:0')).toEqual({ accepted: true, epochChanged: false })
    const revBeforePreview = arkmeUi.getSelfPrivacyRevision()

    function PreviewWithRealtime() {
      const auth = arkmeAuthStore.getSnapshot().auth
      useArkmeRealtimeClientEvents(auth, 0, false, { ownsMessagePreparing: true, ownsNotifications: false })
      return <BuiltinConversationPreview kind="self" name="发给自己" selfSource={selfSource} onClose={() => {}} />
    }

    await act(async () => {
      renderer = create(<PreviewWithRealtime />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('预览代次一正文')
    })
    // BuiltinConversationPreview discovering 0:0:1 bumped selfPrivacyRevision and withdrew 0:0:0 root preview without re-fetching page 1!
    expect(arkmeUi.getSelfPrivacyRevision()).toBe(revBeforePreview + 1)
    expect(previewInitialCalls).toBe(1)
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()

    // 2) Stale auth.status (0:0:0) MUST NOT roll back authority from 0:0:1!
    await arkmeAuthStore.refresh()
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:0', false)).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)

    // 3) Delayed WS reconcile (0:0:0) and delayed WS projection-invalidated (0:0:0) MUST NOT roll back 0:0:1!
    await act(async () => {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          providerInstanceId: 'host-a',
          revision: 1,
          connected: true,
          resumed: true,
          connectionGeneration: 1,
          refresh: 'none',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'projection-invalidated',
          providerInstanceId: 'host-a',
          projection: 'topic-directory',
          revision: 2,
          hard: true,
          accountScope: 'test:42',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: false, unverified: true },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(arkmeSelfPrivacyAuthority.isUnverified('test:42')).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:0', false)).toBe(false)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)

    // 4) Older pagination in BuiltinConversationPreview discovers 0:0:2 -> MUST wipe 0:0:1 page 1 and reload clean 0:0:2 page 1!
    const loadMoreBtn = renderer!.root.findAllByType('button').find(btn => buttonText(btn).includes('加载更早消息'))
    expect(loadMoreBtn).toBeDefined()
    await act(async () => {
      loadMoreBtn!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('预览代次二新首屏')
    })
    expect(previewOlderCalls).toBe(1)
    expect(detachedWindowTree(renderer!)).not.toContain('预览代次一正文')

    // 5) SelfTopicDirectoryCache rejects stale 0:0:0 page when authority is already at 0:0:2 and restarts to fetch 0:0:2!
    let topicCacheCalls = 0
    const topicCache = new SelfTopicDirectoryCache(
      42,
      'test',
      async () => {
        topicCacheCalls += 1
        if (topicCacheCalls === 1) {
          return {
            directory: 'send_to_self',
            items: [
              { ...selfSource, latestPreview: '主题缓存迟到旧摘要' },
              { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
            ],
            hasMore: false,
            selfPrivacyEpoch: '0:0:0',
          }
        }
        return {
          directory: 'send_to_self',
          items: [
            { ...selfSource, latestPreview: '主题缓存代次二摘要' },
            { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
          ],
          hasMore: false,
          selfPrivacyEpoch: '0:0:2',
        }
      },
      () => undefined,
      () => {},
    )
    await topicCache.ensure(true)
    expect(topicCacheCalls).toBe(2)
    expect(topicCache.getSnapshot().sources.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('主题缓存代次二摘要')
    topicCache.dispose()

    // 6) Host restart (WS reconnect + new providerInstanceId on reconcile) resets privacy authority so restarted Host epoch 0:0:0 is accepted!
    hostRestarted = true
    await act(async () => {
      socket?.onopen?.()
      socket?.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          providerInstanceId: 'host-b-restarted',
          revision: 1,
          connected: true,
          resumed: false,
          connectionGeneration: 2,
          refresh: 'none',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('重启后新实例正文')
    })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:0', false)).toBe(true)
  })

  it('rejects a late pre-restart auth.status response carrying a numerically higher epoch from the previous Host instance after Host restart establishes 0:0:1', async () => {
    let resolveOldAuthConfig!: (value: unknown) => void
    let hostRestarted = false
    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: hostRestarted ? '0:0:1' : '0:2:3', fresh: true, unverified: false },
        }
      }
      if (operation === 'auth.config') {
        if (!hostRestarted) return await new Promise(resolve => { resolveOldAuthConfig = resolve })
        return { environment: 'test' }
      }
      return {}
    })

    // 1) Start auth.status against OLD Host instance (epoch 0:2:3 returned, waiting on auth.config).
    const oldRefresh = arkmeAuthStore.refresh()
    await vi.waitFor(() => { expect(resolveOldAuthConfig).toBeDefined() })

    // 2) Host restarts -> resets privacy authority across instance boundary -> NEW Host establishes 0:0:1!
    hostRestarted = true
    const { resetSelfPrivacyForProviderInstanceChange, reconcileSelfPrivacyNetworkEpoch } = await import('../src/client/self-privacy-coordinator.js')
    resetSelfPrivacyForProviderInstanceChange()
    expect(reconcileSelfPrivacyNetworkEpoch('test:42', '0:0:1')).toMatchObject({ accepted: true, epochChanged: false })
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)

    // 3) OLD Host's auth.config now finishes so old auth.status (0:2:3) lands AFTER restart!
    resolveOldAuthConfig({ environment: 'test' })
    await oldRefresh

    // New Host's 0:0:1 MUST NOT be overwritten by old Host's 0:2:3!
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:0:1', false)).toBe(true)
    expect(arkmeSelfPrivacyAuthority.canAcceptProjectionPreview('test:42', '0:2:3', false)).toBe(false)
    expect(reconcileSelfPrivacyNetworkEpoch('test:42', '0:0:1')).toMatchObject({ accepted: true, epochChanged: false })
    expect(reconcileSelfPrivacyNetworkEpoch('test:42', '0:0:2')).toMatchObject({ accepted: true, epochChanged: true })
  })

  it('closes an open personal-timeline forward dialog and clears its pre-lock record preview snapshot when privacy revocation arrives without switching conversations', async () => {
    let locked = false
    const recordItem = {
      ...selfRecordItem('rec-forward-secret', 9000, '锁前待转发秘密正文'),
      messageActionRef: 'action-rec-forward-secret',
    }
    const publicItem = {
      ...selfRecordItem('rec-forward-public', 5000, '公开快记正文'),
      messageActionRef: 'action-rec-forward-public',
    }
    state.callArkme.mockImplementation(async (operation: string, payload?: { directory?: string }) => {
      if (operation === 'auth.status') return { status: 'authenticated', environment: 'test', userId: 42 }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sources.self-target') return selfSource
      if (operation === 'sources.list') {
        if (payload?.directory === 'root') {
          return {
            directory: 'root',
            items: [],
            hasMore: false,
            projection: {
              phase: 'complete',
              revision: locked ? 2 : 1,
              cachedAtMillis: 1,
              pendingChanges: false,
              bots: [],
              visibility: [],
              sendToSelf: locked ? selfSource : { ...selfSource, latestPreview: '目录锁前摘要' },
              sendToSelfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
            },
          }
        }
        return {
          directory: 'send_to_self',
          items: [
            locked ? { ...selfSource, latestPreview: '公开快记正文' } : { ...selfSource, latestPreview: '目录锁前摘要' },
            { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
          ],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      if (operation === 'source.timeline') {
        return {
          source: selfSource,
          items: locked ? [publicItem] : [recordItem, publicItem],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      if (operation === 'team.conversations.list' || operation === 'teams.conversations.list') {
        return { supported: false, items: [], hasMore: false }
      }
      return { items: [], hasMore: false }
    })

    await act(async () => {
      renderer = create(<ArkmeSurface active />, {
        createNodeMock: element => element.type === 'section' && element.props?.className === 'arkme-conversation-panel'
          ? {
              getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
              contains: () => false,
              focus() {},
            }
          : null,
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('锁前待转发秘密正文')
    })

    const extractText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (Array.isArray(node)) return node.map(extractText).join('')
      if (node !== null && typeof node === 'object' && 'children' in node) {
        return extractText((node as { children: unknown }).children)
      }
      return ''
    }
    // 1) Attach real composer extension quote ('延展') on the pre-lock record, then open Forward dialog on it.
    const openMenuOnRecord = async () => {
      const target = renderer!.root.findAll(node => typeof node.props.onContextMenu === 'function'
        && extractText(node).includes('锁前待转发秘密正文'))[0]
      expect(target).toBeDefined()
      await act(async () => {
        target!.props.onContextMenu({
          preventDefault() {},
          stopPropagation() {},
          clientX: 120,
          clientY: 120,
          currentTarget: { getBoundingClientRect: () => ({ left: 100, top: 100, right: 300, bottom: 160 }) },
        })
        await Promise.resolve()
      })
    }
    await openMenuOnRecord()
    const extendMenuBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('延展'))
    expect(extendMenuBtn).toBeDefined()
    await act(async () => {
      extendMenuBtn!.props.onClick()
      await Promise.resolve()
    })

    await openMenuOnRecord()
    const forwardMenuBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('转发'))
    expect(forwardMenuBtn).toBeDefined()
    await act(async () => {
      forwardMenuBtn!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Select a target inside the forward dialog so the footer renders previewSubtitle with the pre-lock record text.
    let selfRowBtn: ReturnType<ReactTestRenderer['root']['findAllByType']>[number] | undefined
    await vi.waitFor(() => {
      selfRowBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('发给自己') && btn.props['aria-pressed'] !== undefined)
      expect(selfRowBtn).toBeDefined()
    })
    await act(async () => {
      selfRowBtn!.props.onClick()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      const dialog = renderer!.root.findAll(node => node.props.role === 'dialog')
      expect(dialog.length).toBeGreaterThan(0)
      expect(extractText(dialog)).toContain('锁前待转发秘密正文')
    })

    // Stay on the exact same personal conversation and deliver a privacy revocation event!
    locked = true
    const { reconcileSelfPrivacyHardInvalidation } = await import('../src/client/self-privacy-coordinator.js')
    await act(async () => {
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
      }, { userId: 42 })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Both the open forward dialog AND the composer quote banner MUST be cleared immediately without switching conversations.
    await vi.waitFor(() => {
      expect(renderer!.root.findAll(node => node.props.role === 'dialog')).toHaveLength(0)
      expect(detachedWindowTree(renderer!)).not.toContain('锁前待转发秘密正文')
      expect(detachedWindowTree(renderer!)).toContain('公开快记正文')
    })
  })

  it('closes a personal-note world publish dialog on privacy revocation while preserving an open Codex or chat world publish draft', async () => {
    const { useWorldPublishHost } = await import('../src/client/WorldPublishHost.js')
    const { openWorldPublish } = await import('../src/client/world-publish-entry.js')
    const { publishSelfPrivacyWithdrawal } = await import('../src/client/self-privacy-coordinator.js')

    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'world.publish.prepare' || operation === 'world.draft.prepare') {
        return { title: '草稿标题', content: '正在编辑内容', tags: [], visibility: 'public', attachments: [] }
      }
      if (operation === 'team.list' || operation === 'teams.list') return { items: [] }
      return {}
    })

    function HostHarness() {
      const dialog = useWorldPublishHost({
        accountKey: 'test:42',
        navigationKey: 'source:send_to_self:all',
        actorName: '我',
        onPublished: () => {},
      })
      return <div data-has-publish-dialog={dialog !== null ? 'yes' : 'no'}>{dialog}</div>
    }

    await act(async () => {
      renderer = create(<HostHarness />)
      await Promise.resolve()
    })

    // 1) Open a Codex (non-personal) world publish dialog and trigger a personal privacy event -> MUST stay open!
    await act(async () => {
      openWorldPublish({
        accountKey: 'test:42',
        origin: {
          kind: 'local',
          sourceRef: 'codex-session-1',
          itemUid: 'codex-event-1',
          sourceLabel: 'Codex · 任务',
          textContent: 'Codex 在编世界草稿',
          sendAtMillis: 1000,
          hasAttachments: false,
        },
      })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'yes' })).toBeDefined()

    await act(async () => {
      publishSelfPrivacyWithdrawal(42)
      await Promise.resolve()
    })
    // Codex publish dialog MUST remain mounted so in-progress draft is never lost!
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'yes' })).toBeDefined()

    // 2) Open a personal quick-note world publish dialog (privacyScope: 'self') -> privacy event MUST close it!
    await act(async () => {
      openWorldPublish({
        accountKey: 'test:42',
        privacyScope: 'self',
        origin: { sourceRef: 'ref-self', itemUid: 'rec-secret-1' },
      })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'yes' })).toBeDefined()

    await act(async () => {
      publishSelfPrivacyWithdrawal(42)
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'no' })).toBeDefined()
  })

  it('handles same-batch open-and-revoke and self-to-Codex replacement-and-revoke in WorldPublishHost', async () => {
    const { useWorldPublishHost } = await import('../src/client/WorldPublishHost.js')
    const { openWorldPublish } = await import('../src/client/world-publish-entry.js')
    const { publishSelfPrivacyWithdrawal } = await import('../src/client/self-privacy-coordinator.js')

    state.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'world.publish.prepare' || operation === 'world.draft.prepare') {
        return { title: '草稿标题', content: '正在编辑内容', tags: [], visibility: 'public', attachments: [] }
      }
      if (operation === 'team.list' || operation === 'teams.list') return { items: [] }
      return {}
    })

    function HostHarness() {
      const dialog = useWorldPublishHost({
        accountKey: 'test:42',
        navigationKey: 'source:send_to_self:all',
        actorName: '我',
        onPublished: () => {},
      })
      return <div data-has-publish-dialog={dialog !== null ? 'yes' : 'no'}>{dialog}</div>
    }

    await act(async () => {
      renderer = create(<HostHarness />)
      await Promise.resolve()
    })

    // Case 1: Same batch — open personal publish dialog AND fire privacy withdrawal before React re-renders.
    await act(async () => {
      openWorldPublish({
        accountKey: 'test:42',
        privacyScope: 'self',
        origin: { sourceRef: 'ref-self', itemUid: 'rec-batch-secret' },
      })
      publishSelfPrivacyWithdrawal(42)
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'no' })).toBeDefined()

    // Case 2: Open personal publish dialog (committed), then in ONE batch replace it with Codex publish AND fire withdrawal.
    await act(async () => {
      openWorldPublish({
        accountKey: 'test:42',
        privacyScope: 'self',
        origin: { sourceRef: 'ref-self', itemUid: 'rec-batch-secret-2' },
      })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'yes' })).toBeDefined()

    await act(async () => {
      openWorldPublish({
        accountKey: 'test:42',
        origin: {
          kind: 'local',
          sourceRef: 'codex-session-batch',
          itemUid: 'codex-event-batch',
          sourceLabel: 'Codex · 同批切换',
          textContent: 'Codex 同批世界草稿',
          sendAtMillis: 2000,
          hasAttachments: false,
        },
      })
      publishSelfPrivacyWithdrawal(42)
      await Promise.resolve()
    })
    // Codex publish dialog MUST stay open!
    expect(renderer!.root.findByProps({ 'data-has-publish-dialog': 'yes' })).toBeDefined()
  })

  it('aborts in-flight personal extension send if privacy withdrawal arrives during desktop consumed wait without rendering revoked parent plaintext', async () => {
    const { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    const { reconcileSelfPrivacyHardInvalidation } = await import('../src/client/self-privacy-coordinator.js')
    const secretItem = {
      ...selfRecordItem('rec-extend-secret', 9000, '锁前待延展秘密父正文'),
      messageActionRef: 'opaque-self-extend-action',
    }
    const publicItem = selfRecordItem('rec-extend-public', 8000, '公开快记正文')
    let locked = false
    const extendCalls: unknown[] = []
    state.callArkme.mockImplementation(async (operation: string, payload?: { directory?: string; cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: locked ? '0:0:1' : '0:0:0', fresh: true, unverified: false },
        }
      }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'provider.capabilities') return { features: { markdownLongArticles: false } }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sources.self-target') return selfSource
      if (operation === 'team.conversations.list' || operation === 'teams.conversations.list') return { supported: false, items: [], hasMore: false }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: selfSource, items: [], hasMore: false }
        }
        return {
          source: selfSource,
          items: locked ? [publicItem] : [secretItem, publicItem],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      if (operation === 'source.message-extension.extend') {
        extendCalls.push(payload)
        return { sourceRef: selfSource.sourceRef, recordUid: 'sent-rec-1', status: 1, sequence: 99, localState: 'synced' }
      }
      if (operation === 'sources.list') {
        if (payload?.directory === 'root') {
          return {
            directory: 'root',
            items: [],
            hasMore: false,
            projection: {
              phase: 'complete', revision: 1, cachedAtMillis: 1, pendingChanges: false, bots: [], visibility: [],
              sendToSelf: selfSource, sendToSelfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
            },
          }
        }
        return {
          directory: 'send_to_self',
          items: [selfSource, { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 }],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      return { items: [], hasMore: false }
    })

    let resolveConsumed!: () => void
    let consumedReached = false
    const consumedPromise = new Promise<void>(resolve => { resolveConsumed = resolve })
    const bridge = {
      version: 1,
      draftPersistence: 1,
      open: async () => true,
      account: async () => true,
      context: async () => null,
      active: async () => true,
      close: async () => {},
      focusMain: async () => true,
      requestCall: async () => true,
      snapshot: async () => [],
      publish: async () => true,
      acquire: async () => true,
      consumed: async () => { consumedReached = true; await consumedPromise },
      release: async () => {},
      onEvent: () => () => {},
    }
    vi.stubGlobal('arkmeConversation', bridge)

    const extractText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (Array.isArray(node)) return node.map(extractText).join('')
      if (node !== null && typeof node === 'object' && 'children' in node) {
        return extractText((node as { children: unknown }).children)
      }
      return ''
    }

    const selfDraftKey = arkmeSourceComposerDraftKey(42, selfSource)!
    arkmeComposerDraftStore.clearAccount(42)
    arkmeUi.selectSource(selfSource)
    await act(async () => {
      renderer = create(<ArkmeSurface active />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('锁前待延展秘密父正文')
    })

    // Set personal extension target and type user text.
    await act(async () => {
      arkmeComposerDraftStore.setExtensionTarget(selfDraftKey, secretItem)
      arkmeComposerDraftStore.setText(selfDraftKey, '用户输入补充说明')
      await Promise.resolve()
    })

    // Trigger send by clicking the composer send button.
    const sendBtn = renderer!.root.findAllByType('button').find(btn =>
      btn.props['aria-label'] === '发送消息' || btn.props['aria-label'] === '发送' || extractText(btn).trim() === '发送',
    )
    expect(sendBtn).toBeDefined()
    let sendDone = false
    await act(async () => {
      const promise = Promise.resolve(sendBtn!.props.onClick()).finally(() => { sendDone = true })
      await vi.waitFor(() => { expect(consumedReached).toBe(true) })
      // Privacy withdrawal arrives WHILE awaiting desktop consumed()!
      locked = true
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
      }, { userId: 42 })
      resolveConsumed()
      await promise
      await Promise.resolve()
    })

    await vi.waitFor(() => { expect(sendDone).toBe(true) })
    // Extension RPC MUST NOT fire, revoked parent plaintext MUST NOT appear in timeline,
    // and user text MUST be preserved in composer without the revoked extensionTarget!
    expect(extendCalls).toHaveLength(0)
    expect(detachedWindowTree(renderer!)).not.toContain('锁前待延展秘密父正文')
    expect(arkmeComposerDraftStore.get(selfDraftKey).extensionTarget).toBeUndefined()
    expect(arkmeComposerDraftStore.get(selfDraftKey).text).toBe('用户输入补充说明')
    arkmeComposerDraftStore.clearAccount(42)
  })

  it('keeps an open native forward picker interactive when privacy withdrawal fires while viewing a personal source', async () => {
    const { openLocalSnapshotForward } = await import('../src/client/local-snapshot-forward.js')
    const { reconcileSelfPrivacyHardInvalidation } = await import('../src/client/self-privacy-coordinator.js')
    const publicItem = selfRecordItem('rec-native-pub', 8000, '公开快记正文')
    let locked = false
    state.callArkme.mockImplementation(async (operation: string, payload?: { directory?: string; cursor?: { unified?: { cacheOnly?: boolean } } }) => {
      if (operation === 'auth.status') {
        return {
          status: 'authenticated',
          environment: 'test',
          userId: 42,
          selfPrivacy: { accountScope: 'test:42', epoch: locked ? '0:0:1' : '0:0:0', fresh: true, unverified: false },
        }
      }
      if (operation === 'auth.config') return { environment: 'test' }
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'self-roles.list') return []
      if (operation === 'records.archive.list' || operation === 'record.archive.list') return { items: [], hasMore: false }
      if (operation === 'files.send.tasks' || operation === 'file.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'sources.self-target') return selfSource
      if (operation === 'team.conversations.list' || operation === 'teams.conversations.list') return { supported: false, items: [], hasMore: false }
      if (operation === 'source.timeline') {
        if (payload?.cursor?.unified?.cacheOnly === true) {
          return { source: selfSource, items: [], hasMore: false }
        }
        return {
          source: selfSource,
          items: [publicItem],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      if (operation === 'sources.list') {
        if (payload?.directory === 'root') {
          return {
            directory: 'root',
            items: [
              { kind: 'private_chat', sourceRef: 'chat-ref-1', sourceKey: 'chat:u1', displayName: '外部好友', activeAtMillis: 5000, unreadCount: 0 },
            ],
            hasMore: false,
            projection: {
              phase: 'complete', revision: 1, cachedAtMillis: 1, pendingChanges: false, bots: [], visibility: [],
              sendToSelf: selfSource, sendToSelfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
            },
          }
        }
        return {
          directory: 'send_to_self',
          items: [selfSource, { kind: 'default_category', sourceRef: 'ref-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 }],
          hasMore: false,
          selfPrivacyEpoch: locked ? '0:0:1' : '0:0:0',
        }
      }
      return { items: [], hasMore: false }
    })

    const extractText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (Array.isArray(node)) return node.map(extractText).join('')
      if (node !== null && typeof node === 'object' && 'children' in node) {
        return extractText((node as { children: unknown }).children)
      }
      return ''
    }

    arkmeUi.selectSource(selfSource)
    await act(async () => {
      renderer = create(<ArkmeSurface active />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(detachedWindowTree(renderer!)).toContain('公开快记正文')
    })

    // Open a native/local snapshot forward picker (e.g., Codex message forward) while viewing a personal source.
    const abortController = new AbortController()
    let forwardPromise: Promise<unknown> | undefined
    await act(async () => {
      forwardPromise = openLocalSnapshotForward({
        userId: 42,
        preview: { title: 'Codex · 外部转发', subtitle: 'Codex 消息正文' },
        delivery: { kind: 'text', text: 'Codex 消息正文' },
      }, abortController.signal)
      await Promise.resolve()
      await Promise.resolve()
    })

    let targetBtn: ReturnType<ReactTestRenderer['root']['findAllByType']>[number] | undefined
    await vi.waitFor(() => {
      targetBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('发给自己') && btn.props['aria-pressed'] !== undefined)
      expect(targetBtn).toBeDefined()
    })

    // Fire a personal privacy withdrawal while the native forward picker is open!
    locked = true
    await act(async () => {
      reconcileSelfPrivacyHardInvalidation('test:42', {
        accountScope: 'test:42', epoch: '0:0:1', fresh: false, unverified: true,
      }, { userId: 42 })
      await Promise.resolve()
      await Promise.resolve()
    })

    // Native forward picker MUST remain open AND clicking a target MUST toggle aria-pressed to true!
    const refreshedTargetBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('发给自己') && btn.props['aria-pressed'] !== undefined)
    expect(refreshedTargetBtn).toBeDefined()
    expect(refreshedTargetBtn!.props['aria-pressed']).toBe(false)
    await act(async () => {
      refreshedTargetBtn!.props.onClick()
      await Promise.resolve()
    })
    const toggledBtn = renderer!.root.findAllByType('button').find(btn => extractText(btn).includes('发给自己') && btn.props['aria-pressed'] !== undefined)
    expect(toggledBtn?.props['aria-pressed']).toBe(true)

    abortController.abort()
    await forwardPromise?.catch(() => undefined)
  })
})
