// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasTeamDirectEntry, type TeamChannel, type TeamConversation, type TeamTimeline } from '../src/team-app-contract.js'
import { mergeTeamWorkspaceRows } from '../src/client/team-workspace-rows.js'
import { WorldSubscriptionService } from '../src/services/world-subscription-service.js'
import type { ServiceRuntime } from '../src/services/service.js'
import type { ProfileService } from '../src/services/profile-service.js'
import type { WorldSubscriptionFollowingList } from '../src/world-subscription-contract.js'
import { TeamConversationPane } from '../src/client/TeamMessagingPanel.js'
import { WorldSubscriptionManager } from '../src/client/WorldSubscriptions.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const { callArkmeMock } = vi.hoisted(() => ({ callArkmeMock: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: callArkmeMock }))
vi.mock('../src/client/ArkmeTimelinePublicNote.js', () => ({
  ArkmeTimelinePublicNote: (props: { recordRef: string; authorName: string; avatarRef?: string; fallbackPreviewText?: string; onOpenAuthor?: () => void }) => (
    <div data-testid="mock-world-card" data-record-ref={props.recordRef} data-avatar-ref={props.avatarRef ?? ''} data-preview={props.fallbackPreviewText ?? ''}>
      <span>{props.authorName}</span>
      {props.onOpenAuthor && <button type="button" data-testid="card-author-btn" onClick={props.onOpenAuthor}>打开作者世界</button>}
    </div>
  ),
}))

const sampleChannel: TeamChannel = {
  entryKey: 'folder:support',
  teamRef: 'team-ref-1',
  name: '核心团队',
  jotmoId: 'core_team',
  publicRef: 'pub-ref',
  link: 'https://www.jotmo.cc/team-message?channel=pub-ref',
  enabled: true,
  revision: 1,
  canManage: true,
}

function makeConv(overrides: Partial<TeamConversation> = {}): TeamConversation {
  return {
    entryKey: 'conv-entry-1',
    ref: 'conv-ref-1',
    key: 'conv-key-1',
    channel: sampleChannel,
    visitor: { nickname: '唯心', personRef: 'person-ref-1', personKey: 'person-key-1' },
    side: 'team',
    lastSeq: 0,
    latestTeamReplySeq: 0,
    myReadSeq: 0,
    unread: 1,
    needsReply: false,
    blocked: false,
    revision: 1,
    updatedAt: 1700000001000,
    ...overrides,
  }
}

describe('hasTeamDirectEntry & mergeTeamWorkspaceRows', () => {
  it('recognizes world-alert-only and team_subscription conversations as direct entries', () => {
    expect(hasTeamDirectEntry(makeConv({ lastSeq: 0 }))).toBe(false)
    expect(hasTeamDirectEntry(makeConv({ lastSeq: 0, worldAlertAt: 1700000005000 }))).toBe(true)
    expect(hasTeamDirectEntry(makeConv({ lastSeq: 0, worldAlertPreview: '[世界动态] 冬至' }))).toBe(true)
    expect(hasTeamDirectEntry(makeConv({ lastSeq: 0, channelKind: 'team_subscription' }))).toBe(true)
  })

  it('keeps fresher conversations and team_subscription channels when hasPage is true', () => {
    const staleCached = makeConv({ key: 'k-weixin', updatedAt: 100, hasGroupSources: true })
    const fresherLive = makeConv({ key: 'k-weixin', updatedAt: 500, worldAlertAt: 500, worldAlertPreview: '[世界动态] 冬至' })
    const subChannel = makeConv({
      key: 'k-sub',
      channelKind: 'team_subscription',
      peerTeam: { teamId: '888', name: '设计团队', jotmoId: 'design_team' },
      updatedAt: 400,
      worldAlertAt: 400,
    })
    const merged = mergeTeamWorkspaceRows({
      channel: sampleChannel,
      rows: [{ kind: 'customer', key: 'k-weixin', activityAt: 100, conversation: staleCached }],
      conversations: [fresherLive, subChannel],
      opened: [],
      hasPage: true,
      preferences: {},
      canPresent: () => true,
    })
    expect(merged.map(r => r.key)).toEqual(['k-weixin', 'k-sub'])
    const first = merged[0]!
    expect(first.kind).toBe('customer')
    if (first.kind === 'customer') {
      expect(first.activityAt).toBe(500)
      expect(first.conversation.worldAlertPreview).toBe('[世界动态] 冬至')
      expect(first.conversation.hasGroupSources).toBe(true)
    }
  })

  it('does not resurrect cleared worldAlert fields from older fallback row (LWW)', () => {
    const staleWithAlert = makeConv({
      key: 'k-read',
      updatedAt: 100,
      worldAlertAt: 100,
      worldAlertUnread: 2,
      worldAlertPreview: '[世界动态] 已过期提醒',
      hasGroupSources: true,
    })
    const fresherCleared = makeConv({
      key: 'k-read',
      updatedAt: 500,
      unread: 0,
    })
    const merged = mergeTeamWorkspaceRows({
      channel: sampleChannel,
      rows: [{ kind: 'customer', key: 'k-read', activityAt: 100, conversation: staleWithAlert }],
      conversations: [fresherCleared],
      opened: [],
      hasPage: true,
      preferences: {},
      canPresent: () => true,
    })
    expect(merged).toHaveLength(1)
    const row = merged[0]!
    expect(row.kind).toBe('customer')
    if (row.kind === 'customer') {
      expect(row.conversation.worldAlertPreview).toBeUndefined()
      expect(row.conversation.worldAlertAt).toBeUndefined()
      expect(row.conversation.worldAlertUnread).toBeUndefined()
      expect(row.conversation.hasGroupSources).toBe(true)
    }
  })
})

describe('WorldSubscriptionService V2 following & batch-set', () => {
  it('returns team following items with subscribedBy operator and fallback name', async () => {
    const post = vi.fn(async (path: string) => {
      if (path.endsWith('/following')) {
        return {
          items: [
            {
              target: { kind: 'person', id: '7968', name: '唯心', available: true },
              subscribed_at: 1700000100000,
              subscribed_by: { kind: 'person', id: '11', name: 'Arkme用户', available: false },
            },
          ],
          total_count: 1,
          has_more: false,
        }
      }
      return { personal_subscribed: false, subscribed_count: 0 }
    })
    const runtime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 11 }),
      stateStore: { uniqueCode: async () => 'secret-key' },
      authenticatedWorldPost: post,
      authenticatedTeamPost: vi.fn(),
    } as unknown as ServiceRuntime
    const profiles = { publicProfileSummariesByUserIds: vi.fn(async () => new Map()) } as unknown as ProfileService
    const svc = new WorldSubscriptionService(runtime, profiles, {
      teams: async () => [],
      teamID: async () => '501',
      project: async () => [],
    })
    const res = await svc.execute({
      accountKey: 'test:11',
      action: 'following',
      subscriber: { kind: 'team', teamRef: 'team-ref-501' },
    }) as WorldSubscriptionFollowingList
    expect(res.items).toHaveLength(1)
    expect(res.items[0]!.target.name).toBe('唯心')
    expect(res.items[0]!.target.userId).toBe(7968)
    expect(res.items[0]!.subscribedBy?.name).toBe('即我用户')

    await svc.execute({
      accountKey: 'test:11',
      action: 'batch-set',
      target: { kind: 'person', userId: 7968 },
      identities: [{ kind: 'team', teamRef: 'team-ref-501', active: false }],
      requestUid: 'req-unsub-0000000001',
    })
    expect(post).toHaveBeenLastCalledWith(
      '/api/v1/world/subscriptions/batch-set',
      {
        request_uid: 'req-unsub-0000000001',
        target: { kind: 'person', id: '7968' },
        identities: [{ kind: 'team', id: '501', active: false }],
      },
      expect.anything(),
      undefined,
      expect.anything(),
    )
  })

  it('defaults available to true when omitted and omits malformed subscribed_by without failing page', async () => {
    const post = vi.fn(async () => ({
      items: [
        {
          target: { kind: 'person', id: '7968', name: '唯心' },
          subscribed_at: 1700000100000,
          subscribed_by: { broken: true },
        },
      ],
      total_count: 1,
      has_more: false,
    }))
    const runtime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 11 }),
      stateStore: { uniqueCode: async () => 'secret-key' },
      authenticatedWorldPost: post,
      authenticatedTeamPost: vi.fn(),
    } as unknown as ServiceRuntime
    const profiles = { publicProfileSummariesByUserIds: vi.fn(async () => new Map()) } as unknown as ProfileService
    const svc = new WorldSubscriptionService(runtime, profiles, {
      teams: async () => [],
      teamID: async () => '501',
      project: async () => [],
    })
    const res = await svc.execute({
      accountKey: 'test:11',
      action: 'following',
      subscriber: { kind: 'team', teamRef: 'team-ref-501' },
    }) as WorldSubscriptionFollowingList
    expect(res.items).toHaveLength(1)
    expect(res.items[0]!.target.available).toBe(true)
    expect(res.items[0]!.subscribedBy).toBeUndefined()
  })
})

describe('TeamConversationPane world posts & entry points', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    callArkmeMock.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('renders world_posts cards, loading state, and header World entry button', async () => {
    const showUserWorld = vi.spyOn(arkmeUi, 'showUserWorld').mockImplementation(() => {})
    const conv = makeConv({ worldAlertAt: 1700000002000, worldAlertPreview: '[世界动态] 冬至' })
    const timeline: TeamTimeline = {
      conversation: conv,
      messages: [],
      worldPosts: [
        { recordRef: 'atw1.rec1', authorKind: 'person', authorName: '唯心', publishedAt: 1700000002000, previewText: '[世界动态] 冬至', alertSeq: 1 },
        { recordRef: 'atw1.rec2', authorKind: 'person', authorName: '唯心', publishedAt: 1700000003000, previewText: '[世界动态] 第二条', alertSeq: 2 },
      ],
      hasMore: false,
      beforeSeq: 0,
    }
    callArkmeMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return timeline
      if (op === 'team.app.visitor.world-target') return { userId: 7968 }
      if (op === 'team.app.send.tasks') return []
      if (op === 'team.app.people.remarks') return { items: [] }
      return {}
    })
    await act(async () => {
      root.render(<TeamConversationPane accountKey="test:11" conversation={conv} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const cards = host.querySelectorAll('[data-testid="mock-world-card"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.getAttribute('data-record-ref')).toBe('atw1.rec1')
    expect(cards[1]!.getAttribute('data-record-ref')).toBe('atw1.rec2')

    const headerWorldBtn = host.querySelector<HTMLButtonElement>('[data-team-open-world="true"]')
    expect(headerWorldBtn).not.toBeNull()
    await act(async () => {
      headerWorldBtn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(showUserWorld).toHaveBeenCalledWith(expect.objectContaining({ userId: 7968, displayName: '唯心' }))
  })

  it('hides composer and shows read-only footer with team world link for team_subscription channel', async () => {
    const showTeamWorld = vi.spyOn(arkmeUi, 'showTeamWorld').mockImplementation(() => {})
    const subConv = makeConv({
      channel: { ...sampleChannel, imageRef: 'own-team-avatar-ref' },
      channelKind: 'team_subscription',
      peerTeam: { teamId: '888', name: '设计团队', jotmoId: 'design_team', imageRef: 'peer-team-avatar-ref' },
      visitor: { nickname: '设计团队' },
    })
    const timeline: TeamTimeline = {
      conversation: subConv,
      messages: [],
      worldPosts: [
        { recordRef: 'atw1.team1', authorKind: 'team', authorName: '设计团队', publishedAt: 1700000004000, previewText: '[世界动态] 团队公告', alertSeq: 1 },
      ],
      readOnly: true,
      hasMore: false,
      beforeSeq: 0,
    }
    callArkmeMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.timeline') return timeline
      if (op === 'team.app.send.tasks') return []
      if (op === 'team.app.people.remarks') return { items: [] }
      return {}
    })
    await act(async () => {
      root.render(<TeamConversationPane accountKey="test:11" conversation={subConv} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-team-readonly-channel="true"]')).not.toBeNull()
    expect(host.querySelector('textarea')).toBeNull()
    const card = host.querySelector('[data-testid="mock-world-card"]')
    expect(card?.getAttribute('data-avatar-ref')).toBe('peer-team-avatar-ref')
    const btn = [...host.querySelectorAll('button')].find(b => b.textContent === '进入团队的世界')
    expect(btn).toBeTruthy()
    await act(async () => { btn!.click() })
    expect(showTeamWorld).toHaveBeenCalledWith(expect.objectContaining({ jotmoId: 'design_team', name: '设计团队' }))
  })

  it('merges worldPosts across loadOlder pages without dropping newer cards', async () => {
    const conv = makeConv({ lastSeq: 0, channelKind: 'team_subscription', worldAlertAt: 1700000005000 })
    const newerPage: TeamTimeline = {
      conversation: conv,
      messages: [],
      worldPosts: [
        { recordRef: 'atw1.newer', authorKind: 'person', authorName: '唯心', publishedAt: 1700000005000, previewText: '[世界动态] 新卡', alertSeq: 2 },
      ],
      readOnly: true,
      hasMore: true,
      beforeSeq: 2,
    }
    const olderPage: TeamTimeline = {
      conversation: conv,
      messages: [],
      worldPosts: [
        { recordRef: 'atw1.older', authorKind: 'person', authorName: '唯心', publishedAt: 1700000001000, previewText: '[世界动态] 旧卡', alertSeq: 1 },
      ],
      readOnly: true,
      hasMore: false,
      beforeSeq: 0,
    }
    callArkmeMock.mockImplementation(async (op: string, params?: { beforeSeq?: number }) => {
      if (op === 'team.app.timeline') return params?.beforeSeq ? olderPage : newerPage
      if (op === 'team.app.send.tasks') return []
      if (op === 'team.app.people.remarks') return { items: [] }
      return {}
    })
    await act(async () => {
      root.render(<TeamConversationPane accountKey="test:11" conversation={conv} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect([...host.querySelectorAll('[data-testid="mock-world-card"]')].map(el => el.getAttribute('data-record-ref'))).toEqual(['atw1.newer'])
    const loadOlderBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('更早'))
    expect(loadOlderBtn).toBeTruthy()
    await act(async () => {
      loadOlderBtn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect([...host.querySelectorAll('[data-testid="mock-world-card"]')].map(el => el.getAttribute('data-record-ref'))).toEqual(['atw1.older', 'atw1.newer'])
  })

  it('shows explicit alert instead of silently falling back to another team when initialTeam is unavailable', async () => {
    vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
      auth: { status: 'authenticated', environment: 'test', userId: 11 },
    } as ReturnType<typeof arkmeAuthStore.getSnapshot>)
    callArkmeMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.teams') {
        return [{ teamRef: 'ref-other', jotmoId: 'other_team', name: '其他团队', currentUserRole: 'member' }]
      }
      return { items: [], totalCount: 0, hasMore: false }
    })
    await act(async () => {
      root.render(<WorldSubscriptionManager account="test:11" initialTeam="revoked_team" initialTab="team-following" onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('暂不可用或权限已变化')
    expect(callArkmeMock).not.toHaveBeenCalledWith('world.subscriptions', expect.objectContaining({ action: 'following' }), expect.anything())
  })
})
