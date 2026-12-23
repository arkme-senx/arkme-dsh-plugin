// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError, callArkme } from '../../src/client/api.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { clearLastNavigationCache } from '../../src/client/navigation-cache.js'
import { socialAccessStore } from '../../src/client/social-access-store.js'
import { invalidateTeamMessages, revokeTeamConversationRead } from '../../src/client/team-messaging-events.js'
import { TeamConversationPane } from '../../src/client/TeamMessagingPanel.js'
import { readTeamTimelineCache, resetTeamTimelineCache, writeTeamTimelineCache } from '../../src/client/team-timeline-cache.js'
import type { TeamConversation, TeamMessage, TeamTimeline } from '../../src/team-app-contract.js'

vi.mock('../../src/client/api.js', async original => ({
  ...await original<typeof import('../../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

const mockCallArkme = vi.mocked(callArkme)

const sampleConversation: TeamConversation = {
  ref: 'team-conv-ref-1',
  key: 'team-conv-key-1',
  side: 'team',
  channel: {
    teamRef: 'team-ref-1',
    name: '产品团队',
    jotmoId: 'product',
    publicRef: 'pub-product',
    link: '',
    enabled: true,
    revision: 1,
    canManage: true,
  },
  visitor: { nickname: '客户小李' },
  lastSeq: 2,
  latestTeamReplySeq: 1,
  myReadSeq: 1,
  unread: 1,
  needsReply: true,
  blocked: false,
  revision: 2,
  updatedAt: 1_700_000_000_000,
  hasGroupSources: true,
}

function makeMessage(seq: number, text: string): TeamMessage {
  return {
    ref: `team-msg-ref-${seq}`,
    key: `team-msg-key-${seq}`,
    seq,
    revision: 1,
    side: 'external',
    sender: { nickname: '客户小李' },
    own: false,
    state: 'published',
    createdAt: 1_700_000_000_000 + seq * 1000,
    canEdit: false,
    canDelete: false,
    canRecall: false,
    version: 1,
    contentStatus: 'available',
    content: { text_content: text, template_kind: 1 },
    media: [],
  }
}

describe('Team Channel DM instant cache open (L1 + L2 SQLite race + anti-flash skeleton + invalidation)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    localStorage.clear()
    resetTeamTimelineCache()
    mockCallArkme.mockReset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
    socialAccessStore.confirm('test:11', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    resetTeamTimelineCache()
    socialAccessStore.activate(undefined)
    vi.unstubAllGlobals()
  })

  it('paints L2 SQLite cache immediately before slow network settles, then opens at 0ms from L1 after remount', async () => {
    let resolveNetwork!: (page: TeamTimeline) => void
    const cachedPage: TeamTimeline = {
      conversation: sampleConversation,
      messages: [makeMessage(1, '来自本地 SQLite 的秒开消息')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'local', stale: true },
    }
    const freshPage: TeamTimeline = {
      conversation: { ...sampleConversation, lastSeq: 2, revision: 3 },
      messages: [makeMessage(1, '来自本地 SQLite 的秒开消息'), makeMessage(2, '来自远端的新消息')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'network', stale: false },
    }

    mockCallArkme.mockImplementation((op: string, params?: Record<string, unknown>) => {
      if (op === 'team.app.timeline') {
        if (params?.cacheOnly === true) return Promise.resolve(cachedPage)
        return new Promise<TeamTimeline>(resolve => { resolveNetwork = resolve })
      }
      if (op === 'team.app.send.tasks') return Promise.resolve([])
      if (op === 'team.app.sources.cards') return Promise.resolve({ items: [], hasMore: false })
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<TeamConversationPane conversation={sampleConversation} accountKey="test:11" />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // L2 SQLite message is already visible while network is still pending — zero skeleton!
    expect(host.textContent).toContain('来自本地 SQLite 的秒开消息')
    expect(host.querySelector('[data-team-timeline-skeleton="true"]')).toBeNull()

    // TeamGroupSourceCards deferred until first timeline paint and uses background priority.
    const cardsCall = mockCallArkme.mock.calls.find(([op]) => op === 'team.app.sources.cards')
    expect(cardsCall?.[3]).toEqual({ priority: 'background' })

    // Network settles seamlessly and updates L1 memory cache.
    await act(async () => {
      resolveNetwork(freshPage)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).toContain('来自远端的新消息')
    expect(readTeamTimelineCache('test:11', sampleConversation.key)?.timeline.messages).toHaveLength(2)

    // Unmount (simulate switching to a Team Group Chat or another DM) and remount with pending network!
    await act(async () => root.unmount())
    root = createRoot(host)
    mockCallArkme.mockImplementation((op: string) => {
      if (op === 'team.app.timeline') return new Promise(() => {})
      if (op === 'team.app.send.tasks') return Promise.resolve([])
      return Promise.resolve({})
    })

    // Synchronous 0ms first-frame render from L1 memory cache before any network call resolves!
    await act(async () => {
      root.render(<TeamConversationPane conversation={sampleConversation} accountKey="test:11" />)
    })
    expect(host.textContent).toContain('来自远端的新消息')
    expect(host.querySelector('[data-team-timeline-skeleton="true"]')).toBeNull()
  })

  it('shows anti-flash bubble skeleton only after 120ms on genuine cold miss, and still paints late L2 cache before network settles', async () => {
    vi.useFakeTimers()
    let resolveLateLocal!: (page: TeamTimeline) => void
    const lateLocalPage: TeamTimeline = {
      conversation: sampleConversation,
      messages: [makeMessage(1, '迟到但抢先于网络的本地缓存')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'local', stale: true },
    }
    const timelineSignals: Array<{ cacheOnly?: boolean; signal?: AbortSignal }> = []

    mockCallArkme.mockImplementation((op: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'team.app.timeline') {
        timelineSignals.push({ cacheOnly: params?.cacheOnly as boolean | undefined, signal })
        if (params?.cacheOnly === true) {
          return new Promise<TeamTimeline>(resolve => { resolveLateLocal = resolve })
        }
        return new Promise(() => {})
      }
      if (op === 'team.app.send.tasks') return Promise.resolve([])
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<TeamConversationPane conversation={sampleConversation} accountKey="test:11" />)
    })
    // Before 120ms: no skeleton flash and no old white-screen text.
    expect(host.querySelector('[data-team-timeline-skeleton="true"]')).toBeNull()
    expect(host.textContent).not.toContain('正在加载对话…')

    // At 120ms: bubble skeleton appears, network starts, AND in-flight cacheOnly read is NOT aborted!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(125)
    })
    expect(host.querySelector('[data-team-timeline-skeleton="true"]')).not.toBeNull()
    expect(timelineSignals.length).toBe(2)
    expect(timelineSignals[0]!.cacheOnly).toBe(true)
    expect(timelineSignals[0]!.signal?.aborted).toBe(false)
    expect(timelineSignals[1]!.cacheOnly).toBeUndefined()

    // Late local arrival dismisses skeleton and paints messages while network is still pending.
    await act(async () => {
      resolveLateLocal(lateLocalPage)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).toContain('迟到但抢先于网络的本地缓存')
    expect(host.querySelector('[data-team-timeline-skeleton="true"]')).toBeNull()
  })

  it('sanitizes recalled messages and evicts revoked/logged-out conversations from L1 even while unmounted', async () => {
    const freshPage: TeamTimeline = {
      conversation: sampleConversation,
      messages: [makeMessage(1, '稍后会被撤回的敏感内容')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'network', stale: false },
    }
    mockCallArkme.mockImplementation((op: string, params?: Record<string, unknown>) => {
      if (op === 'team.app.timeline') {
        if (params?.cacheOnly === true) {
          return Promise.reject(new ArkmeClientError({ code: 'team-timeline-cache-miss', message: 'miss', retryable: false }))
        }
        return Promise.resolve(freshPage)
      }
      if (op === 'team.app.send.tasks') return Promise.resolve([])
      return Promise.resolve({})
    })

    await act(async () => {
      root.render(<TeamConversationPane conversation={sampleConversation} accountKey="test:11" />)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(readTeamTimelineCache('test:11', sampleConversation.key)?.timeline.messages[0]?.content?.text_content).toBe('稍后会被撤回的敏感内容')

    // Unmount pane (user navigated away), then SSE message change arrives.
    await act(async () => root.unmount())
    root = createRoot(host)

    invalidateTeamMessages('test:11', false, {
      kind: 'team.message.changed',
      conversationKeys: [sampleConversation.key],
      messageKey: 'team-msg-key-1',
    })
    const sanitized = readTeamTimelineCache('test:11', sampleConversation.key)
    expect(sanitized?.dirty).toBe(true)
    expect(sanitized?.timeline.messages[0]?.content).toBeUndefined()

    // SSE revocation evicts off-screen L1 entry completely.
    revokeTeamConversationRead('test:11', sampleConversation.key)
    expect(readTeamTimelineCache('test:11', sampleConversation.key)).toBeUndefined()

    // Logout / clearLastNavigationCache also resets L1 cache cleanly.
    await act(async () => {
      root.render(<TeamConversationPane conversation={sampleConversation} accountKey="test:11" />)
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(readTeamTimelineCache('test:11', sampleConversation.key)).toBeDefined()
    clearLastNavigationCache()
    expect(readTeamTimelineCache('test:11', sampleConversation.key)).toBeUndefined()
  })

  it('physically isolates team and external sides in L1 cache even when sharing a conversationKey', () => {
    resetTeamTimelineCache()
    const sharedKey = 'shared-conv-key'
    const teamPage: TeamTimeline = {
      conversation: { ...sampleConversation, key: sharedKey, side: 'team' },
      messages: [makeMessage(1, '团队侧消息')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'network', stale: false },
    }
    const externalPage: TeamTimeline = {
      conversation: { ...sampleConversation, key: sharedKey, side: 'external' },
      messages: [makeMessage(2, '外部访客侧消息')],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: 'network', stale: false },
    }
    expect(writeTeamTimelineCache('test:11', sharedKey, teamPage)).toBe(true)
    expect(writeTeamTimelineCache('test:11', sharedKey, externalPage)).toBe(true)
    expect(readTeamTimelineCache('test:11', sharedKey, 'team')?.timeline.messages[0]?.content?.text_content).toBe('团队侧消息')
    expect(readTeamTimelineCache('test:11', sharedKey, 'external')?.timeline.messages[0]?.content?.text_content).toBe('外部访客侧消息')
    // Logout via arkmeAuthStore automatically clears L1 cache even without calling clearLastNavigationCache.
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    expect(readTeamTimelineCache('test:11', sharedKey, 'team')).toBeUndefined()
    expect(readTeamTimelineCache('test:11', sharedKey, 'external')).toBeUndefined()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
    expect(writeTeamTimelineCache('test:11', sharedKey, teamPage)).toBe(true)
    expect(writeTeamTimelineCache('test:11', sharedKey, externalPage)).toBe(true)
    revokeTeamConversationRead('test:11', sharedKey)
    expect(readTeamTimelineCache('test:11', sharedKey, 'team')).toBeUndefined()
    expect(readTeamTimelineCache('test:11', sharedKey, 'external')).toBeUndefined()
  })
})
