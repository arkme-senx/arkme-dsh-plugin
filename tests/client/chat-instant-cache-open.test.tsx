// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineWindow } from '../../src/unified-chat-timeline.js'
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

vi.mock('../../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.js')>()
  const { memberPageFixture } = await import('../helpers/member-page-fixture.js')
  const wrapped = memberPageFixture(state.callArkme)
  return {
    ...actual,
    callArkme: wrapped,
    ArkmeClientError: class ArkmeClientError extends Error {
      constructor(readonly body: { code: string; message: string; retryable: boolean; recovery?: { owner: string } }) {
        super(body.message)
      }
    },
  }
})

import { ArkmeClientError } from '../../src/client/api.js'
import { ArkmeSurface } from '../../src/client/ArkmeSidebar.js'
import { ArkmeChatCalendar } from '../../src/client/ArkmeChatCalendar.js'
import { raceInitialConversationCache } from '../../src/client/conversation-timeline-refresh.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeCalendarMonths } from '../../src/client/calendar-month-cache.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta } from '../../src/client/chat-directory-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

function makeMessage(sequence: number, text = `cached-msg-${sequence}`): ArkmeTimelineItem {
  return {
    itemUid: `msg-${sequence}`,
    sequence,
    recordOwnerUserId: 7,
    senderName: 'Alice',
    isMe: false,
    status: 1,
    sendAtMillis: 1_700_000_000_000 + sequence * 1000,
    title: '',
    textContent: text,
    timelineEventId: `msg-${sequence}`,
    timelineOrderTie: String(sequence).padStart(12, '0'),
    timelineItemKey: `key-${sequence}`,
  }
}

function makePage(source: ArkmeSourceItem, items: ArkmeTimelineItem[], opts: {
  origin?: 'local' | 'remote'
  stale?: boolean
  olderHasMore?: boolean
  newerHasMore?: boolean
} = {}): ArkmeTimelinePage {
  const unified: ArkmeUnifiedTimelineWindow = {
    protocolVersion: 2,
    events: items.map(item => ({
      kind: 'message' as const,
      eventId: item.itemUid,
      source: 'messages' as const,
      occurredAtMillis: item.sendAtMillis,
      orderTie: String(item.sequence ?? 0).padStart(12, '0'),
      windowToken: 'tok-1',
      contentStatus: 'available' as const,
      item: { ...item, timelineEventId: item.itemUid },
    })),
    sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready' as const, itemCount: src === 'messages' ? items.length : 0 })),
    complete: true,
    windowTokens: ['tok-1'],
    hasMore: opts.olderHasMore ?? false,
    olderHasMore: opts.olderHasMore ?? false,
    newerHasMore: opts.newerHasMore ?? false,
  }
  return {
    source,
    items,
    hasMore: opts.olderHasMore ?? false,
    cache: { origin: opts.origin ?? 'local', persistence: 'committed', stale: opts.stale ?? false },
    unified,
  }
}

const cacheMiss = () => new ArkmeClientError({ code: 'chat-timeline-cache-miss', message: 'cache miss', retryable: false })

describe('desktop chat instant cache open — Client SWR race, unread non-blocking preview, and calendar deferral', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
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
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    localStorage.clear()
    state.callArkme.mockReset()
    arkmeCalendarMonths.activateAccount(undefined)
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:11')
    arkmeChatTimelineDelta.activateAccount(undefined)
    arkmeChatTimelineDelta.activateAccount('test:11')
    arkmeUi.showLogin()
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    arkmeCalendarMonths.activateAccount(undefined)
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatTimelineDelta.activateAccount(undefined)
    arkmeUi.showLogin()
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps local cache read alive past the 120ms head-start without aborting so late local data still dismisses skeleton before slow network settles', async () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    let localSignalAborted = false
    const localGate = Promise.withResolvers<string>()

    const race = raceInitialConversationCache(signal => {
      signal.addEventListener('abort', () => { localSignalAborted = true }, { once: true })
      return localGate.promise
    }, parent.signal, false, 120)

    // At 120ms head-start: fastResult resolves undefined so caller fires foreground network,
    // while the underlying local read signal is NOT aborted!
    await vi.advanceTimersByTimeAsync(125)
    await expect(race.fastResult).resolves.toBeUndefined()
    expect(localSignalAborted).toBe(false)

    // At 180ms (still before slow network finishes): late local resolves via lateResult!
    localGate.resolve('late-local-page')
    await expect(race.lateResult).resolves.toBe('late-local-page')

    // Calling cancel() on a second race DOES abort its underlying local read cleanly when network settles first.
    let secondAborted = false
    const race2 = raceInitialConversationCache(signal => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        secondAborted = true
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    }), parent.signal, false, 120)
    await vi.advanceTimersByTimeAsync(125)
    await expect(race2.fastResult).resolves.toBeUndefined()
    race2.cancel()
    expect(secondAborted).toBe(true)
    await expect(race2.lateResult).resolves.toBeUndefined()
  })

  it('paints cached local messages immediately during large-unread (>20) locate, keeps read-ack locked, and switches banner to click-to-jump without yanking scroll after manual wheel', async () => {
    const group: ArkmeSourceItem = {
      sourceRef: 'group-102-ref',
      sourceKey: 'group_chat:102',
      kind: 'group_chat',
      displayName: '新用户群102',
      unreadCount: 35,
      readSequence: 100,
      latestSequence: 135,
    }
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group, false, { seekUnread: true })

    const firstUnreadGate = Promise.withResolvers<ArkmeTimelinePage>()
    const markReadCalls: unknown[] = []
    const aroundCalls: unknown[] = []

    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'sticker-packs.subscriptions.list') return { packs: [] }
      if (operation === 'calendar.chat-statistics') return { scope: 'group_chat', startDate: '2026-01-01', endDate: '2026-12-31', timezone: 'Asia/Shanghai', refreshedAtMillis: 1, totalDayCount: 0, days: [] }
      if (operation === 'source.mark-read') {
        markReadCalls.push(params)
        return { ok: true }
      }
      if (operation === 'source.timeline-around') {
        aroundCalls.push(params)
        return makePage(group, [makeMessage(101, 'first-unread-body')], { origin: 'remote' })
      }
      if (operation === 'source.timeline' && (params?.cursor as { unified?: { cacheOnly?: boolean } } | undefined)?.unified?.cacheOnly) {
        return makePage(group, [makeMessage(134, 'local-cached-latest-body'), makeMessage(135, 'local-cached-newest')], { origin: 'local', stale: true })
      }
      if (operation === 'source.timeline' && (params?.cursor as { firstUnread?: boolean } | undefined)?.firstUnread) {
        return await firstUnreadGate.promise
      }
      if (operation === 'source.timeline') {
        return makePage(group, [makeMessage(134, 'local-cached-latest-body'), makeMessage(135, 'local-cached-newest')], { origin: 'remote' })
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // 1. Local cached messages are visible immediately (NO skeleton) AND locating banner is displayed!
    expect(host.textContent).toContain('local-cached-latest-body')
    expect(host.querySelector('[data-arkme-unread-locate-banner="locating"]')?.textContent).toContain('正在定位未读消息')
    // Read-ack MUST remain locked while locating deep unread!
    expect(markReadCalls).toHaveLength(0)

    // 2. Simulate user scrolling manually while locate is still in flight.
    const body = host.querySelector('.arkme-conversation-body') as HTMLDivElement
    expect(body).not.toBeNull()
    await act(async () => {
      body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 }))
    })

    // 3. Remote locate finishes: MUST NOT yank scroll via showConversationTarget / timeline-around,
    // and instead switches banner to clickable '已定位到首条未读' + '点击跳转'!
    await act(async () => {
      firstUnreadGate.resolve(makePage(group, [makeMessage(101, 'first-unread-body')], { origin: 'remote' }))
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(aroundCalls).toHaveLength(0)
    const readyBanner = host.querySelector('[data-arkme-unread-locate-banner="ready"]')
    expect(readyBanner?.textContent).toContain('已定位到首条未读')
    expect(readyBanner?.textContent).toContain('点击跳转')

    // 4. Clicking '点击跳转' explicitly jumps via source.timeline-around and clears the banner.
    const jumpButton = [...readyBanner!.querySelectorAll('button')].find(btn => btn.textContent === '点击跳转')!
    await act(async () => {
      jumpButton.click()
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(aroundCalls).toHaveLength(1)
    expect(host.querySelector('[data-arkme-unread-locate-banner]')).toBeNull()
  })

  it('previews local latest with viewport-restore banner when saved historical anchor misses local SQLite, without losing saved viewport restoration', async () => {
    const chat: ArkmeSourceItem = {
      sourceRef: 'private-99-ref',
      sourceKey: 'private_chat:99',
      kind: 'private_chat',
      displayName: 'Bob',
      unreadCount: 0,
    }
    arkmeChatDirectory.publish([chat])
    // Seed a saved historical viewport (stickToBottom: false, anchorId: 'message:msg-10').
    const savedEntry = ['private_chat:99', {
      scrollTop: 320,
      stickToBottom: false,
      anchorId: 'message:msg-10',
      anchorOffset: 12,
      messageAnchor: { itemUid: 'msg-10', recordOwnerUserId: 7 },
    }]
    localStorage.setItem('arkme:reading:v1:main', JSON.stringify({
      account: 'test:11',
      entries: [savedEntry],
    }))
    arkmeUi.selectSource(chat, false, { seekUnread: false })

    const remoteGate = Promise.withResolvers<ArkmeTimelinePage>()
    const remoteCalls: Array<Record<string, unknown>> = []

    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'conversation.viewports.get') return { entries: [savedEntry] }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: chat, items: [], total: 0, activeCount: 0 }
      if (operation === 'sticker-packs.subscriptions.list') return { packs: [] }
      if (operation === 'calendar.chat-statistics') return { scope: 'private_chat', startDate: '2026-01-01', endDate: '2026-12-31', timezone: 'Asia/Shanghai', refreshedAtMillis: 1, totalDayCount: 0, days: [] }
      if (operation === 'source.timeline') {
        const unified = (params?.cursor as { unified?: { cacheOnly?: boolean; anchorId?: string } } | undefined)?.unified
        if (unified?.cacheOnly) {
          if (unified.anchorId === 'message:msg-10') throw cacheMiss()
          // Fallback preview of local latest succeeds!
          return makePage(chat, [makeMessage(80, 'local-latest-preview-msg')], { origin: 'local', stale: true })
        }
        remoteCalls.push(params ?? {})
        return await remoteGate.promise
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    // Local latest preview renders immediately instead of skeleton, accompanied by viewport-restore banner.
    expect(host.textContent).toContain('local-latest-preview-msg')
    expect(host.querySelector('[data-arkme-viewport-restore-banner="true"]')?.textContent).toContain('正在恢复上次阅读位置')
    // Foreground network STILL requests the saved historical anchor ('msg-10') via mode:'around' rather than overwriting it!
    expect(remoteCalls.length).toBeGreaterThanOrEqual(1)
    expect(remoteCalls[0]?.cursor).toMatchObject({ unified: { mode: 'around', itemUid: 'msg-10', recordOwnerUserId: 7 } })

    await act(async () => {
      remoteGate.resolve(makePage(chat, [makeMessage(10, 'restored-historical-msg')], { origin: 'remote', newerHasMore: true }))
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(host.querySelector('[data-arkme-viewport-restore-banner="true"]')).toBeNull()
    expect(host.textContent).toContain('restored-historical-msg')
  })

  it('defers ArkmeChatCalendar prefetch until first paint finishes and suppresses closed header spinner with background=true', async () => {
    const calendarGate = Promise.withResolvers<Record<string, unknown>>()
    const calendarCalls: Array<{ params: unknown; opts: unknown }> = []
    state.callArkme.mockImplementation(async (operation: string, params?: unknown, _signal?: AbortSignal, opts?: unknown) => {
      if (operation === 'calendar.chat-statistics') {
        calendarCalls.push({ params, opts })
        return await calendarGate.promise
      }
      return {}
    })

    // 1. While deferPrefetch=true (first paint in flight), ZERO calendar requests fire and NO header spinner shows.
    await act(async () => {
      root.render(<ArkmeChatCalendar
        sourceRef="grp-cal"
        scopeKey="group_chat:cal"
        accountScope="test:11"
        deferPrefetch
        backgroundPrefetch
        getReadingDate={() => undefined}
        onSelect={() => {}}
        onOpen={() => {}}
      />)
    })
    expect(calendarCalls).toHaveLength(0)
    expect(host.querySelector('[aria-label="正在加载日历"]')).toBeNull()

    // 2. Once first paint finishes (deferPrefetch=false), calendar prefetches with background=true and STILL suppresses the closed header spinner!
    await act(async () => {
      root.render(<ArkmeChatCalendar
        sourceRef="grp-cal"
        scopeKey="group_chat:cal"
        accountScope="test:11"
        deferPrefetch={false}
        backgroundPrefetch
        getReadingDate={() => undefined}
        onSelect={() => {}}
        onOpen={() => {}}
      />)
    })
    expect(calendarCalls).toHaveLength(1)
    expect(calendarCalls[0]?.params).toMatchObject({ sourceRef: 'grp-cal', background: true })
    expect(host.querySelector('[aria-label="正在加载日历"]')).toBeNull()

    // 3. Opening the calendar dialog while still loading DOES show loading feedback inside the popover.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button')!.click()
    })
    expect(document.body.textContent).toContain('正在加载日历')

    await act(async () => {
      calendarGate.resolve({
        scope: 'group_chat',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        timezone: 'Asia/Shanghai',
        refreshedAtMillis: Date.now(),
        totalDayCount: 1,
        days: [{ bucketDate: '2026-12-22', count: 3, hasRecords: true, protectedCount: 0, anchor: { recordUid: 'm1', recordOwnerUserId: 11, sendAtMillis: 1_700_000_000_000 } }],
      })
    })
  })

  it('uses cacheOnly + firstPaint on cold return-to-latest fallback after unread locate returns empty', async () => {
    const group: ArkmeSourceItem = {
      sourceRef: 'group-202-ref',
      sourceKey: 'group_chat:202',
      kind: 'group_chat',
      displayName: '新用户群202',
      unreadCount: 30,
      readSequence: 100,
      latestSequence: 130,
    }
    arkmeChatDirectory.publish([group])
    arkmeUi.selectSource(group, false, { seekUnread: true })

    const timelineParams: Array<Record<string, unknown>> = []
    state.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'user.profile' || operation === 'user.profile.refresh') return { profile: null, cachedAtMillis: 1, revision: 1 }
      if (operation === 'files.send.tasks') return []
      if (operation === 'source.interwoven-moments') return { state: 'disabled', moments: [], preparedAtMillis: 1 }
      if (operation === 'source.members') return { source: group, items: [], total: 0, activeCount: 0 }
      if (operation === 'sticker-packs.subscriptions.list') return { packs: [] }
      if (operation === 'calendar.chat-statistics') return { scope: 'group_chat', startDate: '2026-01-01', endDate: '2026-12-31', timezone: 'Asia/Shanghai', refreshedAtMillis: 1, totalDayCount: 0, days: [] }
      if (operation === 'source.timeline') {
        timelineParams.push(params ?? {})
        const cursor = params?.cursor as { firstUnread?: boolean; unified?: { cacheOnly?: boolean } } | undefined
        if (cursor?.unified?.cacheOnly) throw cacheMiss()
        if (cursor?.firstUnread) return { source: group, items: [], hasMore: false }
        return makePage(group, [makeMessage(130, 'fallback-latest-body')], { origin: 'remote' })
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeSurface productChrome={false} productNavigation={false} />)
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    // Cold fallback after empty firstUnread must attempt cacheOnly AND send firstPaint: true on the remote read!
    const networkLatest = timelineParams.find(p => {
      const c = p.cursor as { firstUnread?: boolean; unified?: { cacheOnly?: boolean } } | undefined
      return !c?.firstUnread && !c?.unified?.cacheOnly
    })
    expect(networkLatest).toMatchObject({ firstPaint: true })
    expect(host.textContent).toContain('fallback-latest-body')
  })
})
