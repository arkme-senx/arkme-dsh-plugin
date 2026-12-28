// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeFileSendTask } from '../../src/file-transfer-contract.js'
import type { ArkmeSourceItem, ArkmeTimelineItem, ArkmeTimelinePage } from '../../src/types.js'

vi.mock('../../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

vi.mock('../../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('@tiptap/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditor: () => null }
})

const state = vi.hoisted(() => ({ callArkme: vi.fn() }))

vi.mock('../../src/client/api.js', async () => {
  const { memberPageFixture } = await import('../helpers/member-page-fixture.js')
  const wrapped = memberPageFixture(state.callArkme)
  return {
    callArkme: wrapped,
    uploadArkmeRecording: vi.fn(),
    lookupArkmeRecordingImport: vi.fn(async () => null),
    stopRecordingSnapshotOutbox: vi.fn(),
    localRecordingSnapshot: vi.fn(() => undefined),
    connectRealtimeDictation: vi.fn(),
    ArkmeClientError: class ArkmeClientError extends Error {
      constructor(readonly body: { code: string; message: string; retryable: boolean; recovery?: { owner: string } }) {
        super(body.message)
      }
    },
  }
})

import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { ArkmeSelfCalendarChip, resetSelfCalendarChipCache } from '../../src/client/ArkmeSelfCalendarChip.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeChatDirectory } from '../../src/client/chat-directory-store.js'
import { CONVERSATION_PREWARM_IDLE_MS, ConversationCachePrewarmer } from '../../src/client/conversation-cache-prewarm.js'
import { arkmeConversationCalendarMiniAppPref } from '../../src/client/conversation-calendar-miniapp-config.js'
import { arkmeSelfPrivacyAuthority } from '../../src/client/self-privacy-authority.js'
import { resetSelfTopicDirectories, selfTopicDirectory } from '../../src/client/self-topic-directory-cache.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { runArkmeBrowserRequest } from '../../src/sdk/browser-request-admission.js'

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value })
}

function makeSelfItem(uid: string, text: string, sendAtMillis = 1_700_000_000_000): ArkmeTimelineItem {
  return {
    itemUid: uid,
    senderName: '我',
    isMe: true,
    status: 1,
    sendAtMillis,
    title: '',
    textContent: text,
    displayKind: 0,
    version: 1,
  }
}

const selfSource: ArkmeSourceItem = {
  sourceRef: 'self-ref-42',
  kind: 'send_to_self',
  displayName: '发给自己',
  activeAtMillis: 0,
  unreadCount: 0,
}

const topicSource: ArkmeSourceItem = {
  sourceRef: 'topic-ref-work',
  topicHierarchyKey: 'topic:work',
  kind: 'topic',
  displayName: '工作主题',
  activeAtMillis: 1_700_000_000_000,
  unreadCount: 0,
}

async function flushUi(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => { await Promise.resolve() })
  }
}

describe('Desktop send-to-self instant local open & full offline read/write', () => {
  let host: HTMLDivElement | undefined
  let root: Root | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    if (typeof HTMLDialogElement !== 'undefined') {
      HTMLDialogElement.prototype.close ??= function close() { this.open = false }
      HTMLDialogElement.prototype.showModal ??= function showModal() { this.open = true }
    }
    if (typeof HTMLElement !== 'undefined') {
      HTMLElement.prototype.scrollTo ??= () => {}
    }
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    })
    setNavigatorOnline(true)
    localStorage.clear()
    resetSelfCalendarChipCache()
    arkmeSelfPrivacyAuthority.reset()
    resetSelfTopicDirectories()
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('prod:42')
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 42 })
    arkmeUi.authChanged(true, true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    setNavigatorOnline(true)
    if (root) {
      await act(async () => { root?.unmount() })
    }
    host?.remove()
    host = undefined
    root = undefined
    arkmeChatDirectory.activateAccount(undefined)
    arkmeSelfPrivacyAuthority.reset()
    resetSelfTopicDirectories()
    vi.unstubAllGlobals()
  })

  it('opens send_to_self immediately via local sources.self-target + SQLite cacheOnly even when sources.list and remote timeline hang indefinitely', async () => {
    const cachedPage: ArkmeTimelinePage = {
      source: selfSource,
      items: [makeSelfItem('self-cached-1', '本地秒开快记正文')],
      hasMore: false,
      cache: { origin: 'local', persistence: 'committed', stale: true },
    }
    const never = () => new Promise<never>(() => {})

    state.callArkme.mockImplementation((operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return Promise.resolve(selfSource)
      if (operation === 'sources.list') return never()
      if (operation === 'source.timeline') {
        const cursor = params?.cursor as { unified?: { cacheOnly?: boolean } } | undefined
        if (cursor?.unified?.cacheOnly) return Promise.resolve(cachedPage)
        return never()
      }
      if (operation === 'files.capabilities') {
        return Promise.resolve({ version: 1, maxFileBytes: 100_000_000, maxImageBytes: 20_000_000, maxAttachments: 9, textMessagesVersion: 1, admissionRecoveryVersion: 1 })
      }
      if (operation === 'files.send.tasks') return Promise.resolve([])
      if (operation === 'conversation.viewport.read') return Promise.resolve({ entries: {} })
      if (operation === 'archives.records.uids') return Promise.resolve({ recordUids: [] })
      if (operation === 'sticker-packs.subscriptions.list') return Promise.resolve({ items: [] })
      if (operation === 'calendar.self-statistics') return Promise.resolve({ totalDayCount: 1, days: [] })
      if (operation === 'self-roles.list') return Promise.resolve([])
      if (operation === 'record.input-policy') return Promise.resolve({ markdownQuickNotesEnabled: false, backgroundSoundSupported: false })
      if (operation === 'provider.instance') return Promise.resolve({ instanceId: 'inst-1' })
      return Promise.resolve({})
    })

    arkmeUi.focusSendToSelf()
    await act(async () => {
      root!.render(<ArkmeSurface active productChrome={false} productNavigation={false} />)
    })
    await flushUi(10)

    expect(host!.textContent).toContain('本地秒开快记正文')
    expect(host!.textContent).not.toContain('正在加载发给自己的内容…')
    const composer = host!.querySelector('[data-arkme-rich-composer]') as HTMLElement | null
    expect(composer).not.toBeNull()
    expect(composer?.getAttribute('contenteditable')).toBe('true')
  })

  it('works completely offline: falls back from topic to send_to_self cache, renders cached notes, sends offline note, shows calm offline status, and wakes sync on online event', async () => {
    // Remember a topic while online, then go completely offline.
    arkmeUi.selectSource(topicSource)
    setNavigatorOnline(false)
    arkmeUi.resumeSendToSelf()
    // Offline resumeSendToSelf should land on aggregate send_to_self (selectedSource cleared).
    expect(arkmeUi.getSnapshot().selectedSource).toBeUndefined()

    const cachedPage: ArkmeTimelinePage = {
      source: selfSource,
      items: [makeSelfItem('self-offline-old', '离线前已缓存的笔记', 1_700_000_000_000)],
      hasMore: false,
      cache: { origin: 'local', persistence: 'committed', stale: true },
    }
    const storedTasks: ArkmeFileSendTask[] = []
    let sourcesListCalls = 0
    let wakeCalls = 0
    let cloudTimelineCalls = 0

    state.callArkme.mockImplementation((operation: string, params?: Record<string, unknown>) => {
      if (operation === 'sources.self-target') return Promise.resolve(selfSource)
      if (operation === 'sources.list') {
        sourcesListCalls += 1
        return Promise.reject(new Error('should not call remote sources.list while offline'))
      }
      if (operation === 'source.timeline') {
        const cursor = params?.cursor as { unified?: { cacheOnly?: boolean } } | undefined
        if (cursor?.unified?.cacheOnly) return Promise.resolve(cachedPage)
        cloudTimelineCalls += 1
        return Promise.resolve({ ...cachedPage, cache: undefined })
      }
      if (operation === 'files.capabilities') {
        return Promise.resolve({ version: 1, maxFileBytes: 100_000_000, maxImageBytes: 20_000_000, maxAttachments: 9, textMessagesVersion: 1, admissionRecoveryVersion: 1 })
      }
      if (operation === 'files.send') {
        const task: ArkmeFileSendTask = {
          taskRef: `task-${String(storedTasks.length + 1)}`,
          sourceRef: String(params?.sourceRef ?? selfSource.sourceRef),
          recordUid: String(params?.recordUid ?? 'rec-offline-new'),
          relationUid: String(params?.relationUid ?? 'rel-offline-new'),
          fileRefs: [],
          files: [],
          content: { textContent: String(params?.textContent ?? ''), sendAtMillis: Number(params?.sendAtMillis ?? Date.now()) },
          createdAtMillis: Date.now(),
          state: 'failed',
          errorCode: 'arkme-network-error',
          error: '无法连接Arkme 服务',
          retryable: true,
          retryAttempts: 6,
        }
        storedTasks.push(task)
        return Promise.resolve(task)
      }
      if (operation === 'files.send.tasks') {
        if (params?.wake === true) wakeCalls += 1
        return Promise.resolve([...storedTasks])
      }
      if (operation === 'conversation.viewport.read') return Promise.resolve({ entries: {} })
      if (operation === 'archives.records.uids') return Promise.resolve({ recordUids: [] })
      if (operation === 'sticker-packs.subscriptions.list') return Promise.resolve({ items: [] })
      if (operation === 'calendar.self-statistics') return Promise.resolve({ totalDayCount: 1, days: [] })
      if (operation === 'self-roles.list') return Promise.resolve([])
      if (operation === 'record.input-policy') return Promise.resolve({ markdownQuickNotesEnabled: false, backgroundSoundSupported: false })
      if (operation === 'provider.instance') return Promise.resolve({ instanceId: 'inst-1' })
      return Promise.resolve({})
    })

    await act(async () => {
      root!.render(<ArkmeSurface active productChrome={false} productNavigation={false} />)
    })
    await flushUi(10)

    expect(sourcesListCalls).toBe(0)
    expect(cloudTimelineCalls).toBe(0)
    expect(host!.textContent).toContain('离线前已缓存的笔记')

    // Type and send a new message while completely offline.
    const composer = host!.querySelector('[data-arkme-rich-composer]') as HTMLElement | null
    expect(composer).not.toBeNull()
    await act(async () => {
      composer!.textContent = '断网时随手记的一条想法'
      composer!.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '断网时随手记的一条想法' }))
    })
    const sendButton = host!.querySelector('button[aria-label="发送消息"]') as HTMLButtonElement
    expect(sendButton).not.toBeNull()
    expect(sendButton.disabled).toBe(false)
    await act(async () => { sendButton.click() })
    await flushUi(10)

    expect(storedTasks).toHaveLength(1)
    expect(storedTasks[0]!.content.textContent).toBe('断网时随手记的一条想法')
    expect(host!.textContent).toContain('断网时随手记的一条想法')
    expect(host!.textContent).toContain('已存本机，联网后同步')

    // Reconnect network -> online event wakes file send recovery & refreshes cloud timeline.
    setNavigatorOnline(true)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await flushUi(10)

    expect(wakeCalls).toBeGreaterThanOrEqual(1)
    expect(cloudTimelineCalls).toBeGreaterThanOrEqual(1)
  })

  it('prewarms cold send_to_self once via setSelfSource, skips remote when SQLite already committed, and respects privacy authority', async () => {
    vi.useFakeTimers()
    const localProbes: string[] = []
    const remoteWarms: string[] = []
    let committed = false

    const prewarmer = new ConversationCachePrewarmer({
      isOnline: () => true,
      isVisible: () => true,
      readLocalCache: async sourceRef => {
        localProbes.push(sourceRef)
        return {
          source: selfSource,
          items: committed ? [makeSelfItem('s1', 'cached')] : [],
          hasMore: false,
          ...(committed ? { cache: { origin: 'local' as const, persistence: 'committed' as const, stale: true } } : {}),
        }
      },
      warmRemote: async sourceRef => {
        remoteWarms.push(sourceRef)
        committed = true
        return { source: selfSource, items: [makeSelfItem('s1', 'cached')], hasMore: false }
      },
    })

    // 1) Cold SelfFeedCache -> warms once after idle.
    prewarmer.setAccount('prod:42')
    prewarmer.setSelfSource(selfSource)
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 100)
    expect(localProbes).toEqual(['self-ref-42'])
    expect(remoteWarms).toEqual(['self-ref-42'])

    // 2) Already committed in SQLite on next account session -> 0 remote calls.
    prewarmer.setAccount('prod:43')
    prewarmer.setSelfSource(selfSource)
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 100)
    expect(localProbes).toEqual(['self-ref-42', 'self-ref-42'])
    expect(remoteWarms).toEqual(['self-ref-42'])

    // 3) Blocked by privacy authority -> skipped completely.
    committed = false
    arkmeSelfPrivacyAuthority.markHardInvalidated('prod:44')
    prewarmer.setAccount('prod:44')
    prewarmer.setSelfSource(selfSource)
    await vi.advanceTimersByTimeAsync(CONVERSATION_PREWARM_IDLE_MS + 100)
    expect(localProbes).toEqual(['self-ref-42', 'self-ref-42'])
    expect(remoteWarms).toEqual(['self-ref-42'])

    prewarmer.dispose()
  })

  it('defers ArkmeSelfCalendarChip prefetch until first paint settles and skips remote calls while offline', async () => {
    vi.useFakeTimers()
    const calendarCalls: string[] = []
    vi.spyOn(arkmeConversationCalendarMiniAppPref, 'resolveExtensionId').mockReturnValue('ext-cal')
    vi.spyOn(arkmeConversationCalendarMiniAppPref, 'isUninstalled').mockReturnValue(false)
    state.callArkme.mockImplementation((operation: string) => {
      if (operation === 'calendar.self-statistics') {
        calendarCalls.push(operation)
        return Promise.resolve({ totalDayCount: 5, days: [] })
      }
      return Promise.resolve({})
    })

    // Deferred while first paint is loading -> 0 calls.
    await act(async () => {
      root!.render(
        <ArkmeSelfCalendarChip
          accountKey="prod:42"
          active
          source={selfSource}
          deferPrefetch
          onOpenSidebar={() => {}}
        />,
      )
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(calendarCalls).toHaveLength(0)

    // Still 0 calls when offline even after deferPrefetch clears.
    setNavigatorOnline(false)
    await act(async () => {
      root!.render(
        <ArkmeSelfCalendarChip
          accountKey="prod:42"
          active
          source={selfSource}
          deferPrefetch={false}
          onOpenSidebar={() => {}}
        />,
      )
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(calendarCalls).toHaveLength(0)

    // Fires once back online (respecting 350ms debounce on revision bump).
    setNavigatorOnline(true)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await vi.advanceTimersByTimeAsync(400)
    expect(calendarCalls).toHaveLength(1)
  })

  it('routes sources.self-target and files.capabilities through the reserved localFast loopback lane even when oss slots are full', async () => {
    const releases: Array<() => void> = []
    const blockers = Array.from({ length: 4 }, () =>
      runArkmeBrowserRequest('sources.list', undefined, () => new Promise<void>(resolve => { releases.push(resolve) })),
    )
    // Wait a microtask so all 4 oss slots are occupied.
    await Promise.resolve()

    const fastResults = await Promise.all([
      runArkmeBrowserRequest('sources.self-target', undefined, async () => 'self-ok'),
      runArkmeBrowserRequest('files.capabilities', undefined, async () => 'cap-ok'),
    ])
    expect(fastResults).toEqual(['self-ok', 'cap-ok'])

    for (const release of releases) release()
    await Promise.all(blockers)
  })

  it('blocks localSelfTarget fallback and unmounts composer when online sources.list fails authoritatively (e.g. login-required)', async () => {
    arkmeChatDirectory.publish([], { sendToSelf: selfSource })
    state.callArkme.mockImplementation((operation: string) => {
      if (operation === 'sources.self-target') return Promise.resolve(selfSource)
      if (operation === 'sources.list') {
        return Promise.reject(Object.assign(new Error('请重新登录'), { body: { code: 'login-required' } }))
      }
      if (operation === 'files.capabilities') return Promise.resolve({ version: 1, maxFileBytes: 100_000_000, maxImageBytes: 20_000_000, maxAttachments: 9 })
      if (operation === 'files.send.tasks') return Promise.resolve([])
      if (operation === 'conversation.viewport.read') return Promise.resolve({ entries: {} })
      if (operation === 'record.input-policy') return Promise.resolve({ markdownQuickNotesEnabled: false, backgroundSoundSupported: false })
      return Promise.resolve({})
    })

    arkmeUi.focusSendToSelf()
    await act(async () => {
      root!.render(<ArkmeSurface active productChrome={false} productNavigation={false} />)
    })
    await flushUi(12)

    expect(host!.textContent).toContain('请重新登录')
    expect(host!.querySelector('[data-arkme-rich-composer]')).toBeNull()
  })

  it('clears armed SelfTopicDirectoryCache debounce timer when offline ensure runs and avoids doomed sources.list calls', async () => {
    vi.useFakeTimers()
    let sourcesListCalls = 0
    state.callArkme.mockImplementation((operation: string) => {
      if (operation === 'sources.list') {
        sourcesListCalls += 1
        return Promise.resolve({ items: [], hasMore: false })
      }
      return Promise.resolve({})
    })

    const dir = selfTopicDirectory(42, 'prod')
    const unsub = dir.subscribe(() => {})
    try {
      // Arm a 250ms debounce timer while online, then go offline before it fires.
      dir.invalidate(false)
      setNavigatorOnline(false)
      await dir.ensure(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(sourcesListCalls).toBe(0)
      expect(dir.getSnapshot().error).toBe('离线时无法加载主题列表')
    } finally {
      unsub()
    }
  })
})
