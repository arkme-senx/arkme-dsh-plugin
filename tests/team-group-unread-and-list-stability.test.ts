// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamChannel, TeamConversation } from '../src/team-app-contract.js'
import type { TeamWorkspaceEntry, TeamWorkspaceFolder, TeamWorkspacePage } from '../src/team-group-contract.js'
import type { ArkmeSourceItem } from '../src/types.js'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../src/client/api.js', () => ({ callArkme: apiMock }))

import { ArkmeChatDirectoryStore } from '../src/client/chat-directory-store.js'
import { orderConversationDirectoryRows } from '../src/client/conversation-directory-order.js'
import {
  applyTeamGroupReadToFolders,
  applyTeamGroupReadToWorkspaceEntry,
  clearTeamGroupReadState,
  projectDelegatedSourceRead,
  projectTeamWorkspaceEntry,
  recordTeamGroupReadConfirmed,
  recordTeamGroupReadOptimistic,
  redactWorkspaceEntriesOnTransientFailure,
  redactWorkspaceFoldersOnTransientFailure,
  shouldAdvanceConversationRead,
  shouldWorkspaceReloadForGroupEvent,
  shouldWorkspaceReloadForMessageEvent,
} from '../src/client/team-group-read-sync.js'
import {
  applyTeamGroupReadAck,
  computeDelegatedTeamGroupBadgeCount,
  markTeamGroupReadOptimistic,
  mergeTeamDirectoryRows,
  readTeamDirectory,
  recordCrossDeviceTeamGroupRead,
  startTeamDirectory,
} from '../src/client/team-conversation-directory.js'
import {
  readTeamWorkspaceCache,
  resetTeamWorkspaceCache,
  updateTeamWorkspaceCachePins,
  writeTeamWorkspaceCache,
} from '../src/client/team-workspace-cache.js'
import { openedTeamConversations } from '../src/client/team-opened-conversations.js'

const teamChannel = (jotmoId: string, name = jotmoId): TeamChannel => ({
  teamRef: `ref-${jotmoId}`,
  name,
  jotmoId,
  publicRef: '',
  link: '',
  enabled: true,
  revision: 1,
  canManage: false,
})

const delegatedGroupSource = (overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem => ({
  kind: 'group_chat',
  sourceRef: 'delegated-ref-1',
  sourceKey: 'arkme-group-scope-v1.delegated-1',
  canonicalChatSourceKey: 'arkme-chat-v1.group-1',
  accessKind: 'team_delegation',
  displayName: '团队核心群',
  activeAtMillis: 1_000,
  unreadCount: 3,
  badgeUnreadCount: 3,
  readSequence: 7,
  latestSequence: 10,
  ...overrides,
})

const personalGroupSource = (overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem => ({
  kind: 'group_chat',
  sourceRef: 'personal-ref-1',
  sourceKey: 'arkme-chat-v1.group-1',
  accessKind: 'personal_membership',
  displayName: '团队核心群',
  activeAtMillis: 1_000,
  unreadCount: 3,
  badgeUnreadCount: 3,
  readSequence: 7,
  latestSequence: 10,
  ...overrides,
})

let stops: Array<() => void> = []

beforeEach(() => {
  apiMock.mockReset()
  resetTeamWorkspaceCache({ clearPersisted: true })
  localStorage.clear()
  openedTeamConversations.reset()
})

afterEach(() => {
  for (const stop of stops) stop()
  stops = []
  resetTeamWorkspaceCache({ clearPersisted: true })
  localStorage.clear()
  openedTeamConversations.reset()
  vi.restoreAllMocks()
})

describe('team-group-read-sync pure invariants', () => {
  it('clears folder unread optimistically only when covered, respects newer frontier on late ACK, and syncs multi-team folders', () => {
    const folders: TeamWorkspaceFolder[] = [
      {
        channel: teamChannel('team-a', '团队A'),
        activityAt: 2000,
        preview: '未读消息',
        unread: 5,
        effectiveUnread: 3,
        hasMutedUnread: true,
        groupCount: 2,
        hasPublished: true,
        groups: [
          { sourceKey: 'arkme-chat-v1.group-1', unread: 3, effectiveUnread: 3, lastSeq: 10, hasPersonalMembership: false, isOwnerTeam: true },
          { sourceKey: 'arkme-chat-v1.group-muted', unread: 2, effectiveUnread: 0, lastSeq: 5, muted: true, hasPersonalMembership: false },
        ],
      },
      {
        channel: teamChannel('team-b', '团队B'),
        activityAt: 1500,
        unread: 3,
        effectiveUnread: 3,
        hasMutedUnread: false,
        groupCount: 1,
        hasPublished: true,
        groups: [
          { sourceKey: 'arkme-chat-v1.group-1', unread: 3, effectiveUnread: 3, lastSeq: 10, hasPersonalMembership: false },
        ],
      },
    ]

    // Partial optimistic read (seq 8 < lastSeq 10) must not wipe unread prematurely.
    const partialOpt = applyTeamGroupReadToFolders(folders, 'arkme-chat-v1.group-1', {
      readSequence: 8,
      unreadCount: 0,
      optimistic: true,
    })
    expect(partialOpt).toBe(folders)

    // Full optimistic read (seq 10 >= lastSeq 10) zeroes group-1 in BOTH teams while preserving muted group unread.
    const fullOpt = applyTeamGroupReadToFolders(folders, 'arkme-chat-v1.group-1', {
      readSequence: 10,
      unreadCount: 0,
      optimistic: true,
    })
    expect(fullOpt[0]).toMatchObject({ unread: 2, effectiveUnread: 0, hasMutedUnread: true })
    expect(fullOpt[0]!.groups[0]).toMatchObject({ unread: 0, effectiveUnread: 0 })
    expect(fullOpt[1]).toMatchObject({ unread: 0, effectiveUnread: 0, hasMutedUnread: false })

    // Late authoritative ACK with older latestSequence (9 < lastSeq 10) must not overwrite newer group state.
    const staleAck = applyTeamGroupReadToFolders(folders, 'arkme-chat-v1.group-1', {
      readSequence: 9,
      unreadCount: 0,
      latestSequence: 9,
    })
    expect(staleAck).toBe(folders)

    // Fresh authoritative ACK advances lastSeq and clears unread accurately.
    const freshAck = applyTeamGroupReadToFolders(folders, 'arkme-chat-v1.group-1', {
      readSequence: 11,
      unreadCount: 0,
      latestSequence: 11,
    })
    expect(freshAck[0]!.groups[0]).toMatchObject({ unread: 0, effectiveUnread: 0, lastSeq: 11 })
    expect(freshAck[1]).toMatchObject({ unread: 0, effectiveUnread: 0 })
  })

  it('patches workspace group entries without forging readSequence optimistically or wiping newer arrivals on stale ACK', () => {
    const entry: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-group-1',
      activityAt: 1000,
      source: delegatedGroupSource({ readSequence: 7, latestSequence: 10, unreadCount: 3, hasUnreadMention: true, unreadMentionKind: 'direct' }),
      entryKey: 'ek-1',
      entryRef: 'er-1',
      isOwner: true,
    }

    const opt = applyTeamGroupReadToWorkspaceEntry(entry, 'arkme-chat-v1.group-1', {
      readSequence: 10,
      unreadCount: 0,
      optimistic: true,
    })
    expect(opt.kind === 'group' && opt.source.unreadCount).toBe(0)
    expect(opt.kind === 'group' && opt.source.hasUnreadMention).toBe(false)
    // Optimistic update keeps server-authoritative readSequence intact until ACK arrives.
    expect(opt.kind === 'group' && opt.source.readSequence).toBe(7)

    // Stale ACK (latestSequence 9 < current 10) advances readSequence monotonically without wiping unread.
    const stale = applyTeamGroupReadToWorkspaceEntry(entry, 'arkme-chat-v1.group-1', {
      readSequence: 9,
      unreadCount: 0,
      latestSequence: 9,
    })
    expect(stale.kind === 'group' && stale.source.readSequence).toBe(9)
    expect(stale.kind === 'group' && stale.source.unreadCount).toBe(3)

    // Authoritative ACK clears unread & advances readSequence/latestSequence.
    const acked = applyTeamGroupReadToWorkspaceEntry(entry, 'arkme-chat-v1.group-1', {
      readSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
      mention: { hasUnreadMention: false },
    })
    expect(acked.kind === 'group' && acked.source).toMatchObject({
      readSequence: 10,
      latestSequence: 10,
      unreadCount: 0,
      badgeUnreadCount: 0,
      hasUnreadMention: false,
    })
  })

  it('unblocks team_delegation read advancement for new arrivals while open without spamming idle groups', () => {
    // Open with unread=0 and known readSequence=10; new message seq=11 arrives while staying in group.
    expect(shouldAdvanceConversationRead({
      readSequence: 11,
      accessKind: 'team_delegation',
      confirmedReadSequence: 10,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(true)

    // Already confirmed at 11 -> no duplicate call.
    expect(shouldAdvanceConversationRead({
      readSequence: 11,
      accessKind: 'team_delegation',
      confirmedReadSequence: 11,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 11,
    })).toBe(false)

    // Older backend without read_seq, opened at unread=0 latestSequence=10:
    // viewing seq=10 does not spam mark-read, but new arrival seq=11 DOES advance.
    expect(shouldAdvanceConversationRead({
      readSequence: 10,
      accessKind: 'team_delegation',
      confirmedReadSequence: 0,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(false)
    expect(shouldAdvanceConversationRead({
      readSequence: 11,
      accessKind: 'team_delegation',
      confirmedReadSequence: 0,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(true)

    // Personal chat/group with stale unread=0 also advances when an incoming row surpasses confirmed cursor,
    // while still refusing to re-submit when readSequence <= confirmedReadSequence or idle at confirmed=0.
    expect(shouldAdvanceConversationRead({
      readSequence: 11,
      accessKind: 'personal_membership',
      confirmedReadSequence: 10,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(true)
    expect(shouldAdvanceConversationRead({
      readSequence: 10,
      accessKind: 'personal_membership',
      confirmedReadSequence: 10,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(false)
    expect(shouldAdvanceConversationRead({
      readSequence: 10,
      accessKind: 'personal_membership',
      confirmedReadSequence: 0,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(false)
  })

  it('filters unrelated team group and message events precisely', () => {
    const owned = new Set(['arkme-chat-v1.group-1'])
    expect(shouldWorkspaceReloadForGroupEvent({
      canonicalGroupKey: 'arkme-chat-v1.other-team-group',
      changeKind: 'timeline',
      hasPage: true,
      currentTeamGroupCanonicalKeys: owned,
    })).toEqual({ reloadWorkspace: false, reloadInvites: false })

    expect(shouldWorkspaceReloadForGroupEvent({
      canonicalGroupKey: 'arkme-chat-v1.group-1',
      changeKind: 'read',
      hasPage: true,
      currentTeamGroupCanonicalKeys: owned,
    })).toEqual({ reloadWorkspace: false, reloadInvites: false })

    expect(shouldWorkspaceReloadForGroupEvent({
      canonicalGroupKey: 'arkme-chat-v1.newly-joined-group',
      changeKind: 'membership',
      hasPage: true,
      currentTeamGroupCanonicalKeys: owned,
    })).toEqual({ reloadWorkspace: true, reloadInvites: true })

    expect(shouldWorkspaceReloadForMessageEvent({
      receiptOnly: false,
      conversationKeys: ['other-team-conv'],
      currentTeamConversationKeys: new Set(['my-team-conv']),
      knownOtherConversationKeys: new Set(['other-team-conv']),
    })).toEqual({ reloadWorkspace: false, reloadInvites: false })

    expect(shouldWorkspaceReloadForMessageEvent({
      receiptOnly: true,
      conversationKeys: ['my-team-conv'],
      currentTeamConversationKeys: new Set(['my-team-conv']),
      knownOtherConversationKeys: new Set(['other-team-conv']),
    })).toEqual({ reloadWorkspace: true, reloadInvites: false })
  })

  it('redacts transient folder previews without dropping folding keys', () => {
    const folder: TeamWorkspaceFolder = {
      channel: teamChannel('team-a'),
      activityAt: 100,
      preview: '机密正文',
      unread: 2,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.group-1', unread: 2, lastSeq: 4, isOwnerTeam: true }],
    }
    const redacted = redactWorkspaceFoldersOnTransientFailure([folder])
    expect(redacted[0]!.preview).toBeUndefined()
    expect(redacted[0]!.groups).toEqual(folder.groups)
  })
})

describe('ArkmeChatDirectoryStore single write gate for team_delegation', () => {
  it('never injects delegated group rows via upsertMany or markReadOptimistic, and mirrors dual-membership reads safely without ref pollution', async () => {
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => ({
        items: [personalGroupSource({ sourceRef: 'personal-ref-1', unreadCount: 3, readSequence: 7, latestSequence: 10 })],
        hasMore: false,
      }),
    })
    store.activateAccount('test:1')
    await store.refreshRoot({ force: true })

    // Pure delegated group (not in personal store): upsertMany and markReadOptimistic both reject injection.
    const pureDelegated = delegatedGroupSource({
      sourceRef: 'pure-delegated-ref',
      sourceKey: 'arkme-group-scope-v1.pure',
      canonicalChatSourceKey: 'arkme-chat-v1.pure-group',
    })
    store.upsertMany([pureDelegated])
    expect(store.getSnapshot().sources.map(s => s.sourceKey)).toEqual(['arkme-chat-v1.group-1'])
    expect(store.markReadOptimistic(pureDelegated, pureDelegated.sourceKey, 10)).toBe(false)
    expect(store.getSnapshot().sources.map(s => s.sourceKey)).toEqual(['arkme-chat-v1.group-1'])

    // Dual-membership delegated group: markReadOptimistic updates the existing personal row in place without inserting a delegated row.
    const dualDelegated = delegatedGroupSource({
      sourceRef: 'delegated-ref-1',
      sourceKey: 'arkme-group-scope-v1.dual',
      canonicalChatSourceKey: 'arkme-chat-v1.group-1',
    })
    expect(store.markReadOptimistic(dualDelegated, dualDelegated.sourceKey, 10)).toBe(true)
    expect(store.getSnapshot().sources).toHaveLength(1)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'personal-ref-1',
      sourceKey: 'arkme-chat-v1.group-1',
      unreadCount: 0,
    })

    // Delegated read-ack updates personal row by canonical sourceKey without mapping delegated sourceRef into sourceKeysByRef.
    store.updateReadAck('delegated-ref-1', 'arkme-chat-v1.group-1', 10, 0, 10, { hasUnreadMention: false }, { delegated: true })
    expect(store.getSnapshot().sources).toHaveLength(1)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'personal-ref-1',
      readSequence: 10,
      unreadCount: 0,
    })
    // Delegated read-ack with partial unread must NOT copy delegated unreadCount/mention onto the personal row,
    // while advancing the shared readSequence only.
    const store2 = new ArkmeChatDirectoryStore({
      loadPage: async () => ({
        items: [personalGroupSource({ sourceRef: 'personal-ref-2', sourceKey: 'arkme-chat-v1.group-2', unreadCount: 6, readSequence: 4, latestSequence: 10, hasUnreadMention: false })],
        hasMore: false,
      }),
    })
    store2.activateAccount('test:1')
    await store2.refreshRoot({ force: true })
    const partialDelegated = delegatedGroupSource({
      sourceRef: 'delegated-ref-2',
      sourceKey: 'arkme-group-scope-v1.dual-2',
      canonicalChatSourceKey: 'arkme-chat-v1.group-2',
      unreadCount: 6,
      readSequence: 4,
      latestSequence: 10,
    })
    // Partial optimistic read (6 < 10) must NOT mutate personal row unreadCount.
    expect(store2.markReadOptimistic(partialDelegated, partialDelegated.sourceKey, 6, [], 2)).toBe(false)
    expect(store2.getSnapshot().sources[0]?.unreadCount).toBe(6)
    // Partial delegated ACK advances readSequence to 6 without overwriting personal unreadCount (6) or mention.
    store2.updateReadAck('delegated-ref-2', 'arkme-chat-v1.group-2', 6, 2, 10, { hasUnreadMention: true, unreadMentionKind: 'direct' }, { delegated: true })
    expect(store2.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'personal-ref-2',
      readSequence: 6,
      unreadCount: 6,
      hasUnreadMention: false,
    })
    // Unrelated delegated ref must not have been aliased onto personal-ref-1's canonical key.
    expect(store.unreadCount('delegated-ref-1')).toBe(0)
  })
})

describe('end-to-end team group read sync across folders, L1/L2 workspace cache, and deterministic list ordering', () => {
  it('optimistically clears folder + Dock + L1 cache, rolls back cleanly on failure, and deduplicates HTTP + SSE ACK folder refreshes', async () => {
    const account = 'test:team-read-sync'
    const ch = teamChannel('team-a', '即我')
    let serverUnread = 3
    apiMock.mockImplementation(async (op: string, params: { side?: string }) => {
      if (op === 'team.app.workspace.request') {
        return [{
          channel: ch,
          activityAt: 2000,
          preview: '群新消息',
          unread: serverUnread,
          effectiveUnread: serverUnread,
          hasMutedUnread: false,
          groupCount: 1,
          hasPublished: true,
          groups: [{
            sourceKey: 'arkme-chat-v1.group-1',
            unread: serverUnread,
            effectiveUnread: serverUnread,
            lastSeq: 10,
            hasPersonalMembership: false,
            isOwnerTeam: true,
          }],
        }] satisfies TeamWorkspaceFolder[]
      }
      if (op.startsWith('team.app.entries.')) return { schemaVersion: 2, items: [], hasMore: false }
      return { items: [], hasMore: false }
    })

    stops.push(startTeamDirectory(account))
    await vi.waitFor(() => expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(3))

    // Seed L1 workspace cache with the same group at unread=3.
    const page: TeamWorkspacePage = {
      items: [{
        kind: 'group',
        key: 'w-group-1',
        activityAt: 2000,
        source: delegatedGroupSource({ unreadCount: 3, badgeUnreadCount: 3, readSequence: 7, latestSequence: 10 }),
        entryKey: 'ek-1',
        entryRef: 'er-1',
        isOwner: true,
      }],
      hasMore: false,
      complete: true,
      resetRequired: false,
      unavailableSources: [],
    }
    writeTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef, { rows: page.items, page, source: 'foreground' })

    // Optimistic read clears folder unread, Dock badge supplement, and SSOT projected workspace row immediately,
    // without mutating raw L1 cache or persisting unconfirmed zeroes to L2 localStorage.
    const rollback = markTeamGroupReadOptimistic(account, 'arkme-chat-v1.group-1', 10, { latestSequence: 10, scopeKey: 'team:team-a' })
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    expect(computeDelegatedTeamGroupBadgeCount(readTeamDirectory(account).workspaceFolders, new Set())).toBe(0)
    const cachedOpt = readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)!
    const projectedOpt = projectTeamWorkspaceEntry(account, cachedOpt.rows[0]!, { teamJotmoId: ch.jotmoId, includeOptimistic: true })
    expect(projectedOpt.kind === 'group' && projectedOpt.source.unreadCount).toBe(0)

    // Rollback on failure restores both folder and projected workspace entry cleanly.
    rollback()
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(3)
    expect(computeDelegatedTeamGroupBadgeCount(readTeamDirectory(account).workspaceFolders, new Set())).toBe(3)
    const projectedRolledBack = projectTeamWorkspaceEntry(account, cachedOpt.rows[0]!, { teamJotmoId: ch.jotmoId, includeOptimistic: true })
    expect(projectedRolledBack.kind === 'group' && projectedRolledBack.source.unreadCount).toBe(3)

    // Confirmed ACK (called twice: HTTP response + Host SSE read-ack) triggers exactly ONE lightweight folders refresh
    // and zero 1v1 conversations refreshes.
    apiMock.mockClear()
    serverUnread = 0
    applyTeamGroupReadAck(account, 'arkme-chat-v1.group-1', {
      effectiveReadSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
    }, { forceRefreshFolders: true, scopeKey: 'team:team-a' })
    applyTeamGroupReadAck(account, 'arkme-chat-v1.group-1', {
      effectiveReadSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
    }, { forceRefreshFolders: true, scopeKey: 'team:team-a' })

    await vi.waitFor(() => {
      const folderCalls = apiMock.mock.calls.filter(([op]) => op === 'team.app.workspace.request')
      expect(folderCalls).toHaveLength(1)
    })
    expect(apiMock.mock.calls.filter(([op]) => op === 'team.app.conversations')).toHaveLength(0)
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    const projectedAfterAck = projectTeamWorkspaceEntry(account, readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)!.rows[0]!, { teamJotmoId: ch.jotmoId, includeOptimistic: false })
    expect(projectedAfterAck.kind === 'group' && projectedAfterAck.source).toMatchObject({
      readSequence: 10,
      unreadCount: 0,
    })
  })

  it('isolates per-scope partial unreads across multi-team & personal audiences and enforces monotonic ACK order', () => {
    const account = 'test:scope-isolation'
    clearTeamGroupReadState(account)

    const sourceTeamA = delegatedGroupSource({
      sourceRef: 'ref-a',
      sourceKey: 'scope-a',
      canonicalChatSourceKey: 'arkme-chat-v1.shared',
      teamWorkspace: { ref: 'team-ref-a', jotmoId: 'team-a' },
      readSequence: 4,
      latestSequence: 10,
      unreadCount: 6,
      hasUnreadMention: true,
      unreadMentionKind: 'direct',
    })
    const sourceTeamB = delegatedGroupSource({
      sourceRef: 'ref-b',
      sourceKey: 'scope-b',
      canonicalChatSourceKey: 'arkme-chat-v1.shared',
      teamWorkspace: { ref: 'team-ref-b', jotmoId: 'team-b' },
      readSequence: 4,
      latestSequence: 10,
      unreadCount: 2,
      hasUnreadMention: false,
    })

    // Partial read in team-a (seq 6 < 10, unread=4, mention=true) MUST NOT overwrite team-b's unreadCount (2) or mention (false).
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.shared', {
      readSequence: 6,
      latestSequence: 10,
      unreadCount: 4,
      mention: { hasUnreadMention: true, unreadMentionKind: 'direct' },
      scopeKey: 'team:team-a',
    })
    const projA = projectDelegatedSourceRead(account, sourceTeamA, { includeOptimistic: true })
    const projB = projectDelegatedSourceRead(account, sourceTeamB, { includeOptimistic: true })
    expect(projA).toMatchObject({ readSequence: 6, unreadCount: 4, hasUnreadMention: true })
    expect(projB).toMatchObject({ readSequence: 6, unreadCount: 2, hasUnreadMention: false })

    // Personal partial read (seq 7 < 10, unread=3) MUST NOT overwrite team-a (4) or team-b (2).
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.shared', {
      readSequence: 7,
      latestSequence: 10,
      unreadCount: 3,
      scopeKey: 'personal',
    })
    expect(projectDelegatedSourceRead(account, sourceTeamA, { includeOptimistic: true })).toMatchObject({ readSequence: 7, unreadCount: 4 })
    expect(projectDelegatedSourceRead(account, sourceTeamB, { includeOptimistic: true })).toMatchObject({ readSequence: 7, unreadCount: 2 })

    // Full frontier read (seq 10 >= 10) mathematically zeroes ALL scopes.
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.shared', {
      readSequence: 10,
      latestSequence: 10,
      unreadCount: 0,
      scopeKey: 'team:team-a',
    })
    expect(projectDelegatedSourceRead(account, sourceTeamA, { includeOptimistic: true })).toMatchObject({ readSequence: 10, unreadCount: 0, hasUnreadMention: false })
    expect(projectDelegatedSourceRead(account, sourceTeamB, { includeOptimistic: true })).toMatchObject({ readSequence: 10, unreadCount: 0, hasUnreadMention: false })

    // Late lower-cursor ACK at the SAME latestSequence (readSequence=8 < 10, unreadCount=2) MUST be rejected.
    const lateRes = recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.shared', {
      readSequence: 8,
      latestSequence: 10,
      unreadCount: 2,
      scopeKey: 'team:team-a',
    })
    expect(lateRes.changed).toBe(false)
    expect(projectDelegatedSourceRead(account, sourceTeamA, { includeOptimistic: true })).toMatchObject({ readSequence: 10, unreadCount: 0 })
  })

  it('isolates concurrent per-group rollbacks, never resurrects revoked pinRows, and never persists unconfirmed optimistic zeroes', () => {
    const account = 'test:concurrent-rollback'
    resetTeamWorkspaceCache({ clearPersisted: true })
    const ch = teamChannel('team-a', 'A团队')
    const groupA: TeamWorkspaceEntry = {
      kind: 'group', key: 'g-a', activityAt: 200, entryKey: 'ek-a', entryRef: 'er-a',
      source: delegatedGroupSource({ sourceRef: 'ra', sourceKey: 'sa', canonicalChatSourceKey: 'arkme-chat-v1.a', teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId }, unreadCount: 2, readSequence: 8, latestSequence: 10 }),
    }
    const groupB: TeamWorkspaceEntry = {
      kind: 'group', key: 'g-b', activityAt: 190, entryKey: 'ek-b', entryRef: 'er-b',
      source: delegatedGroupSource({ sourceRef: 'rb', sourceKey: 'sb', canonicalChatSourceKey: 'arkme-chat-v1.b', teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId }, unreadCount: 5, readSequence: 15, latestSequence: 20 }),
    }
    const revokedPin: TeamWorkspaceEntry = {
      kind: 'group', key: 'g-pin', activityAt: 300, entryKey: 'ek-pin', entryRef: 'er-pin',
      source: delegatedGroupSource({ sourceRef: 'rp', sourceKey: 'sp', canonicalChatSourceKey: 'arkme-chat-v1.pin', displayName: '已撤权置顶群', latestPreview: '敏感正文', unreadCount: 1, readSequence: 1, latestSequence: 2 }),
    }
    const page: TeamWorkspacePage = { items: [groupA, groupB], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] }
    writeTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef, { rows: page.items, page, pinRows: [revokedPin], source: 'foreground' })

    // Concurrent optimistic reads on A and B.
    const rollbackA = markTeamGroupReadOptimistic(account, 'arkme-chat-v1.a', 10, { scopeKey: 'team:team-a' })
    const rollbackB = markTeamGroupReadOptimistic(account, 'arkme-chat-v1.b', 20, { scopeKey: 'team:team-a' })
    expect(projectTeamWorkspaceEntry(account, groupA, { teamJotmoId: ch.jotmoId, includeOptimistic: true }).kind === 'group' && (projectTeamWorkspaceEntry(account, groupA, { teamJotmoId: ch.jotmoId, includeOptimistic: true }) as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(0)
    expect(projectTeamWorkspaceEntry(account, groupB, { teamJotmoId: ch.jotmoId, includeOptimistic: true }).kind === 'group' && (projectTeamWorkspaceEntry(account, groupB, { teamJotmoId: ch.jotmoId, includeOptimistic: true }) as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(0)

    // Meanwhile, authoritative resolve-entries revokes the pinned group.
    updateTeamWorkspaceCachePins(account, ch.jotmoId, ch.teamRef, [])

    // Group A confirms -> L2 persistence writes A=0 but MUST keep unconfirmed optimistic group B at authoritative unread=5!
    applyTeamGroupReadAck(account, 'arkme-chat-v1.a', { effectiveReadSequence: 10, unreadCount: 0, latestSequence: 10 }, { scopeKey: 'team:team-a' })
    const persistedRaw = JSON.parse(localStorage.getItem(`dsh-arkme:team-workspace:v1:${account}`)!)
    const persistedRows = persistedRaw.teams['jotmo:team-a'].rows as TeamWorkspaceEntry[]
    expect((persistedRows.find(r => r.key === 'g-a') as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(0)
    expect((persistedRows.find(r => r.key === 'g-b') as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(5)

    // Group B fails & rolls back independently -> B returns to 5, A stays 0, revoked pin NEVER resurrects!
    rollbackB()
    rollbackA() // already confirmed; no-op
    expect((projectTeamWorkspaceEntry(account, groupB, { teamJotmoId: ch.jotmoId, includeOptimistic: true }) as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(5)
    expect((projectTeamWorkspaceEntry(account, groupA, { teamJotmoId: ch.jotmoId, includeOptimistic: true }) as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.unreadCount).toBe(0)
    expect(readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)?.pinRows).toEqual([])

    // Verify transient entry redaction strips plaintext previews cleanly.
    const redactedPins = redactWorkspaceEntriesOnTransientFailure([revokedPin])
    expect((redactedPins[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.latestPreview).toBeUndefined()
  })

  it('catches cold-start cross-device team.group.read.changed arriving before initial folders resolve and coalesces bursty ACK refreshes', async () => {
    const account = 'test:cold-start-fence'
    const ch = teamChannel('team-cold', '冷启团队')
    let folderCalls = 0
    let releaseFirstFolders: ((folders: TeamWorkspaceFolder[]) => void) | undefined
    const makeFolder = (unread: number): TeamWorkspaceFolder => ({
      channel: ch,
      activityAt: 2000,
      preview: '消息',
      unread,
      effectiveUnread: unread,
      hasMutedUnread: false,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.cold-group', unread, effectiveUnread: unread, lastSeq: 10, hasPersonalMembership: false, isOwnerTeam: true }],
    })
    apiMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.workspace.request') {
        folderCalls += 1
        if (folderCalls === 1) return new Promise<TeamWorkspaceFolder[]>(resolve => { releaseFirstFolders = resolve })
        return [makeFolder(0)]
      }
      if (op.startsWith('team.app.entries.')) return { schemaVersion: 2, items: [], hasMore: false }
      return { items: [], hasMore: false }
    })

    stops.push(startTeamDirectory(account))
    await vi.waitFor(() => expect(folderCalls).toBe(1))

    // Cross-device read event arrives WHILE initial folders fetch is still in flight (hasTeamWorkspaceGroup is false!).
    recordCrossDeviceTeamGroupRead(account, 'arkme-chat-v1.cold-group', 10)

    // Initial folders fetch finally resolves with stale unread=3.
    releaseFirstFolders?.([makeFolder(3)])

    // Immediately projected as unread=0 (no stale flash) AND cold-start fence triggers 1 authoritative trailing refresh!
    await vi.waitFor(() => expect(folderCalls).toBe(2))
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)

    // Active delegated conversation source opened at unread=3 with mention also immediately reflects cross-device read=10 -> unread=0!
    const openedSource = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.cold-group',
      teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
      readSequence: 7,
      latestSequence: 10,
      unreadCount: 3,
      hasUnreadMention: true,
      unreadMentionKind: 'direct',
    })
    expect(projectDelegatedSourceRead(account, openedSource, { includeOptimistic: true })).toMatchObject({
      readSequence: 10,
      unreadCount: 0,
      hasUnreadMention: false,
    })

    // Burst of 5 distinct ACKs while 1 folder refresh is in flight coalesces to single-flight + 1 trailing run (never aborts/storms).
    let releaseBurstFirst: ((folders: TeamWorkspaceFolder[]) => void) | undefined
    const callsBeforeBurst = folderCalls
    apiMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.workspace.request') {
        folderCalls += 1
        if (folderCalls === callsBeforeBurst + 1) return new Promise<TeamWorkspaceFolder[]>(resolve => { releaseBurstFirst = resolve })
        return [makeFolder(0)]
      }
      if (op.startsWith('team.app.entries.')) return { schemaVersion: 2, items: [], hasMore: false }
      return { items: [], hasMore: false }
    })
    for (let seq = 11; seq <= 15; seq += 1) {
      applyTeamGroupReadAck(account, 'arkme-chat-v1.cold-group', { effectiveReadSequence: seq, unreadCount: 0, latestSequence: seq }, { forceRefreshFolders: true, scopeKey: 'team:team-cold' })
    }
    expect(folderCalls).toBe(callsBeforeBurst + 1)
    releaseBurstFirst?.([makeFolder(0)])
    await vi.waitFor(() => expect(folderCalls).toBe(callsBeforeBurst + 2))
    expect(folderCalls).toBe(callsBeforeBurst + 2)
  })

  it('never lets stale scopeConfirmed overwrite fresher base cursor (R2-004), reconciles prewarm authority (R2-003), and preserves muted effectiveUnread mentions (R2-005)', async () => {
    const account = 'test:r2-monotonic-and-muted'
    resetTeamWorkspaceCache({ clearPersisted: true })
    const ch = teamChannel('team-m', '静音团队')

    // 1) R2-004: Record older scopeConfirmed (readSeq=5, latestSeq=10, unread=5), then project a fresher
    // authoritative source at the SAME frontier (readSeq=8, latestSeq=10, unread=2) -> fresher base MUST win.
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r2-g1', {
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
      mention: { hasUnreadMention: true, unreadMentionKind: 'direct' },
      scopeKey: 'team:team-m',
    })
    const fresherBase = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r2-g1',
      teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
      readSequence: 8,
      latestSequence: 10,
      unreadCount: 2,
      hasUnreadMention: false,
    })
    expect(projectDelegatedSourceRead(account, fresherBase, { includeOptimistic: false })).toMatchObject({
      readSequence: 8,
      latestSequence: 10,
      unreadCount: 2,
      hasUnreadMention: false,
    })

    // Prewarm reconciles authoritative entries into SSOT so persisted & sidebar snapshots use the fresher facts.
    const { prewarmTeamWorkspacePages } = await import('../src/client/team-workspace-cache.js')
    const controller = new AbortController()
    await prewarmTeamWorkspacePages(account, [{
      channel: ch,
      activityAt: 2000,
      unread: 2,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.r2-g1', unread: 2, lastSeq: 10 }],
    }], controller.signal, async () => ({
      items: [{ kind: 'group', key: 'w-r2-g1', activityAt: 2000, source: fresherBase, entryKey: 'ek-r2', entryRef: 'er-r2' }],
      hasMore: false,
      complete: true,
      resetRequired: false,
      unavailableSources: [],
    }))
    // Re-projecting even an older snapshot now reflects the prewarm-reconciled readSeq=8, unread=2!
    const olderBase = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r2-g1',
      teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
    })
    expect(projectDelegatedSourceRead(account, olderBase, { includeOptimistic: false })).toMatchObject({
      readSequence: 8,
      unreadCount: 2,
    })

    // 2) R2-005: Muted group with server-authoritative effectiveUnread=1 (@mention) MUST NOT be zeroed by projection
    // when folders/query returns unread=2, effectiveUnread=1 without explicit mention field; only clears when mention is read or unread=0.
    const mutedFolder = (unread: number, effectiveUnread: number): TeamWorkspaceFolder => ({
      channel: ch,
      activityAt: 3000,
      unread,
      effectiveUnread,
      hasMutedUnread: unread > effectiveUnread,
      groupCount: 1,
      hasPublished: true,
      groups: [{
        sourceKey: 'arkme-chat-v1.muted-mention',
        unread,
        effectiveUnread,
        lastSeq: 20,
        muted: true,
      }],
    })
    // Track partial read cursor without explicit mention metadata (e.g. cross-device cursor advance to 18 < 20).
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.muted-mention', { readSequence: 18 })
    const { projectTeamWorkspaceFolders, reconcileTeamGroupFoldersAuthoritative, getTeamGroupReadRevision } = await import('../src/client/team-group-read-sync.js')
    reconcileTeamGroupFoldersAuthoritative(account, [mutedFolder(2, 1)], getTeamGroupReadRevision(account))
    const projectedMuted = projectTeamWorkspaceFolders(account, [mutedFolder(2, 1)], { includeOptimistic: true })
    expect(projectedMuted[0]?.groups[0]).toMatchObject({ unread: 2, effectiveUnread: 1 })
    expect(projectedMuted[0]?.effectiveUnread).toBe(1)

    // Once user reads past the @mention (scope ACK confirms hasUnreadMention=false, unread=1), effectiveUnread clears to 0.
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.muted-mention', {
      readSequence: 19,
      latestSequence: 20,
      unreadCount: 1,
      mention: { hasUnreadMention: false },
      scopeKey: 'team:team-m',
    })
    const projectedClearedMention = projectTeamWorkspaceFolders(account, [mutedFolder(2, 1)], { includeOptimistic: true })
    expect(projectedClearedMention[0]?.groups[0]).toMatchObject({ unread: 1, effectiveUnread: 0 })
    expect(projectedClearedMention[0]?.effectiveUnread).toBe(0)

    // R3-005: When muted group receives a new message with confirmed unread mention (latestSeq=22, unread=3, hasUnreadMention=true),
    // effectiveUnread MUST equal full unreadCount (3) per jotmo-chat/internal/chat/team_group_folders.go:627, NOT clamped to old baseEffective (1).
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.muted-mention', {
      readSequence: 19,
      latestSequence: 22,
      unreadCount: 3,
      mention: { hasUnreadMention: true, unreadMentionKind: 'direct' },
      scopeKey: 'team:team-m',
    })
    const projectedMentionExpanded = projectTeamWorkspaceFolders(account, [mutedFolder(2, 1)], { includeOptimistic: true })
    expect(projectedMentionExpanded[0]?.groups[0]).toMatchObject({ unread: 3, effectiveUnread: 3, lastSeq: 22 })

    // R3-001: Cross-device partial read advances shared cursor (readSeq=8 < latestSeq=10) BEFORE scope-exact revalidation lands.
    // Even if a base snapshot was created/persisted before revalidation, once scope-exact authoritative result returns at the SAME
    // readSequence=8 with corrected unreadCount=1 and mention=false, projection MUST update active conversation & persistence!
    const rawBeforeCrossRead = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r3-same-cursor',
      teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
      hasUnreadMention: true,
      unreadMentionKind: 'direct',
    })
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r3-same-cursor', { readSequence: 8, scopeKey: 'personal' })
    // Non-optimistic persistence projection must NOT fabricate (readSeq=8 + stale unread=5) before scope revalidation.
    const persistedBeforeReval = projectDelegatedSourceRead(account, rawBeforeCrossRead, { includeOptimistic: false })
    expect(persistedBeforeReval).toMatchObject({ readSequence: 5, unreadCount: 5 })
    // Even if a synthetic base had readSequence=8, unreadCount=5, authoritative scope-exact result at readSequence=8 corrects it.
    const syntheticBase = { ...rawBeforeCrossRead, readSequence: 8, unreadCount: 5, hasUnreadMention: true as const }
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r3-same-cursor', {
      readSequence: 8,
      latestSequence: 10,
      unreadCount: 1,
      mention: { hasUnreadMention: false },
      scopeKey: 'team:team-m',
    })
    expect(projectDelegatedSourceRead(account, rawBeforeCrossRead, { includeOptimistic: true })).toMatchObject({
      readSequence: 8,
      unreadCount: 1,
      hasUnreadMention: false,
    })
    expect(projectDelegatedSourceRead(account, syntheticBase, { includeOptimistic: true })).toMatchObject({
      readSequence: 8,
      unreadCount: 1,
      hasUnreadMention: false,
    })

    // R4-002: When an exact team scopeConfirmed ALREADY exists (readSeq=5, unread=5), a cross-scope partial read (readSeq=7 < 10)
    // must NOT cause non-optimistic persistence to synthesize (readSeq=7 + stale unread=5) before revalidation completes!
    const existingScopeRaw = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r4-existing-scope',
      teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
    })
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r4-existing-scope', {
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
      scopeKey: 'team:team-m',
    })
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r4-existing-scope', {
      readSequence: 7,
      scopeKey: 'personal',
    })
    // Before scope revalidation lands, non-optimistic persistence keeps paired verified (readSeq=5, unread=5).
    expect(projectDelegatedSourceRead(account, existingScopeRaw, { includeOptimistic: false })).toMatchObject({
      readSequence: 5,
      unreadCount: 5,
    })
    // Once authoritative scope revalidation lands at readSeq=7, unread=2, persistence updates cleanly to (readSeq=7, unread=2).
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r4-existing-scope', {
      readSequence: 7,
      latestSequence: 10,
      unreadCount: 2,
      scopeKey: 'team:team-m',
    })
    expect(projectDelegatedSourceRead(account, existingScopeRaw, { includeOptimistic: false })).toMatchObject({
      readSequence: 7,
      unreadCount: 2,
    })

    // R3-004: Dirty multi-page foreground L1 cache MUST NOT be truncated by a late shorter first-page prewarm write.
    const { markTeamWorkspaceCacheDirty } = await import('../src/client/team-workspace-cache.js')
    const gA: TeamWorkspaceEntry = { kind: 'group', key: 'gA', activityAt: 200, entryKey: 'ekA', entryRef: 'erA', source: fresherBase }
    const gB: TeamWorkspaceEntry = { kind: 'group', key: 'gB', activityAt: 100, entryKey: 'ekB', entryRef: 'erB', source: rawBeforeCrossRead }
    writeTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef, {
      rows: [gA, gB],
      page: { items: [gA, gB], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] },
      source: 'foreground',
    })
    markTeamWorkspaceCacheDirty(account, 'arkme-chat-v1.r2-g1', { readOnly: true })
    const overwritten = writeTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef, {
      rows: [gA],
      page: { items: [gA], hasMore: true, nextCursor: 'c2', complete: true, resetRequired: false, unavailableSources: [] },
      source: 'prewarm',
    })
    expect(overwritten).toBe(false)
    expect(readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)?.rows).toHaveLength(2)
  })

  it('folds owned team groups by canonicalChatSourceKey and produces deterministic tie ordering', () => {
    const folderA: TeamWorkspaceFolder = {
      channel: teamChannel('team-a', 'A团队'),
      activityAt: 1000,
      unread: 0,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.group-1', unread: 0, lastSeq: 5, isOwnerTeam: true }],
    }
    const folderB: TeamWorkspaceFolder = {
      channel: teamChannel('team-b', 'B团队'),
      activityAt: 1000,
      unread: 0,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.group-2', unread: 0, lastSeq: 5, isOwnerTeam: true }],
    }
    const ordinary = [
      { kind: 'source' as const, source: delegatedGroupSource({ activeAtMillis: 1000 }), activeAtMillis: 1000, pinned: false },
      { kind: 'source' as const, source: personalGroupSource({ sourceKey: 'arkme-chat-v1.other', activeAtMillis: 1000 }), activeAtMillis: 1000, pinned: false },
    ]
    // Even if a delegated source somehow appears in ordinary input, canonicalChatSourceKey folding removes it.
    const merged1 = mergeTeamDirectoryRows(ordinary, [], true, {}, [folderB, folderA])
    const merged2 = mergeTeamDirectoryRows(ordinary, [], true, {}, [folderA, folderB])
    expect(merged1.map(row => row.kind === 'team-folder' ? `folder:${row.group.key}` : `source:${row.source.sourceKey}`)).toEqual([
      'source:arkme-chat-v1.other',
      'folder:team-a',
      'folder:team-b',
    ])
    expect(merged2.map(row => row.kind === 'team-folder' ? `folder:${row.group.key}` : `source:${row.source.sourceKey}`)).toEqual(
      merged1.map(row => row.kind === 'team-folder' ? `folder:${row.group.key}` : `source:${row.source.sourceKey}`),
    )

    // orderConversationDirectoryRows breaks equal/zero timestamp ties deterministically when sortKey is provided.
    const a = { pinned: false, activeAtMillis: 0, sortKey: 'source:a' }
    const b = { pinned: false, activeAtMillis: 0, sortKey: 'team-folder:b' }
    expect(orderConversationDirectoryRows([b, a])).toEqual([a, b])
    expect(orderConversationDirectoryRows([a, b])).toEqual([a, b])
  })

  it('restores unread and allows retry when failed local read recovery emits team.group.read.changed without sequence, while real SSE sequence still advances cursor (R6-002)', async () => {
    const { getTeamGroupConfirmedCursor } = await import('../src/client/team-group-read-sync.js')
    const account = 'test:r6-failed-read-recovery'
    const ch = teamChannel('team-r6', '失败恢复团队')
    let serverUnread = 3
    let folderCalls = 0
    const makeFolder = (): TeamWorkspaceFolder => ({
      channel: ch,
      activityAt: 2000,
      preview: '新消息',
      unread: serverUnread,
      effectiveUnread: serverUnread,
      hasMutedUnread: false,
      groupCount: 1,
      hasPublished: true,
      groups: [{
        sourceKey: 'arkme-chat-v1.r6-pure-team',
        unread: serverUnread,
        effectiveUnread: serverUnread,
        lastSeq: 18,
        hasPersonalMembership: false,
        isOwnerTeam: true,
      }],
    })
    apiMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.workspace.request') {
        folderCalls += 1
        return [makeFolder()]
      }
      if (op.startsWith('team.app.entries.')) return { schemaVersion: 2, items: [], hasMore: false }
      return { items: [], hasMore: false }
    })

    stops.push(startTeamDirectory(account))
    await vi.waitFor(() => expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(3))

    // Seed previously confirmed readSequence=15.
    recordTeamGroupReadConfirmed(account, 'arkme-chat-v1.r6-pure-team', {
      readSequence: 15,
      latestSequence: 18,
      unreadCount: 3,
      scopeKey: `team:${ch.jotmoId}`,
    })

    // 1) Optimistic local read to 18 starts, fails before server commit -> rollback + Host emits recovery WITHOUT sequence.
    const rollback = markTeamGroupReadOptimistic(account, 'arkme-chat-v1.r6-pure-team', 18, {
      latestSequence: 18,
      scopeKey: `team:${ch.jotmoId}`,
    })
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    rollback()
    const callsBeforeRecovery = folderCalls
    recordCrossDeviceTeamGroupRead(account, 'arkme-chat-v1.r6-pure-team', undefined)
    await vi.waitFor(() => expect(folderCalls).toBeGreaterThan(callsBeforeRecovery))

    // Unread MUST stay 3, confirmed cursor MUST stay 15 (NOT 18), and retry of sequence 18 MUST be allowed!
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(3)
    expect(getTeamGroupConfirmedCursor(account, 'arkme-chat-v1.r6-pure-team')).toBe(15)
    expect(shouldAdvanceConversationRead({
      readSequence: 18,
      accessKind: 'team_delegation',
      confirmedReadSequence: getTeamGroupConfirmedCursor(account, 'arkme-chat-v1.r6-pure-team'),
      unreadCount: 3,
      hasUnreadMention: false,
      knownLatestSequence: 18,
    })).toBe(true)

    // 2) Real cross-device SSE event WITH confirmed sequence=18 advances cursor, clears unread to 0, and syncs L2 persisted workspace cache!
    const persistedEntry: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-r6-pure',
      activityAt: 2000,
      entryKey: 'ek-r6-pure',
      entryRef: 'er-r6-pure',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.r6-pure-team',
        teamWorkspace: { ref: ch.teamRef, jotmoId: ch.jotmoId },
        readSequence: 15,
        latestSequence: 18,
        unreadCount: 3,
      }),
    }
    writeTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef, {
      rows: [persistedEntry],
      page: { items: [persistedEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] },
      source: 'foreground',
    })
    serverUnread = 0
    recordCrossDeviceTeamGroupRead(account, 'arkme-chat-v1.r6-pure-team', 18)
    expect(getTeamGroupConfirmedCursor(account, 'arkme-chat-v1.r6-pure-team')).toBe(18)
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    // Simulate restart (clear L1 + read overlay, re-hydrate from L2 persisted storage) -> unread stays 0!
    resetTeamWorkspaceCache({ clearPersisted: false })
    const rehydrated = readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)
    const rehydratedGroup = rehydrated?.rows[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }> | undefined
    expect(rehydratedGroup?.source.unreadCount).toBe(0)
    expect(rehydratedGroup?.source.readSequence).toBe(18)
  })

  it('syncs workspace L2 on authoritative partial folder refresh (R1-001), guards partial optimistic count against new arrivals (R1-002), rejects mismatched cursor/count pairing on out-of-order ACKs (R1-004), and fences stale prewarms before mutating read SSOT (R1-013)', async () => {
    const {
      needsTeamGroupScopeRevalidate,
      reconcileTeamWorkspaceEntriesAuthoritative,
      getTeamGroupReadRevision,
    } = await import('../src/client/team-group-read-sync.js')
    const {
      beginTeamWorkspaceAuthorityRead,
      commitTeamWorkspacePageAuthority,
      markTeamWorkspaceCacheDirty,
      readCachedTeamWorkspaceFolders,
    } = await import('../src/client/team-workspace-cache.js')

    // 1) R1-001: Cross-device partial read (seq 5 -> 8, remaining unread 2) while workspace is closed
    // MUST sync BOTH folders L2 AND workspace L2 after authoritative folders refresh completes.
    const account1 = 'test:r1-001-partial-l2'
    const ch1 = teamChannel('team-p1', '部分已读持久团队')
    let folderUnread = 5
    let folderCalls = 0
    const makeFolder1 = (): TeamWorkspaceFolder => ({
      channel: ch1,
      activityAt: 2000,
      preview: '消息',
      unread: folderUnread,
      effectiveUnread: folderUnread,
      hasMutedUnread: false,
      groupCount: 1,
      hasPublished: true,
      groups: [{ sourceKey: 'arkme-chat-v1.r1-p1', unread: folderUnread, effectiveUnread: folderUnread, lastSeq: 10, hasPersonalMembership: false, isOwnerTeam: true }],
    })
    apiMock.mockImplementation(async (op: string) => {
      if (op === 'team.app.workspace.request') {
        folderCalls += 1
        return [makeFolder1()]
      }
      if (op.startsWith('team.app.entries.')) return { schemaVersion: 2, items: [], hasMore: false }
      return { items: [], hasMore: false }
    })
    stops.push(startTeamDirectory(account1))
    await vi.waitFor(() => expect(folderCalls).toBeGreaterThanOrEqual(1))

    const initialEntry: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-r1-p1',
      activityAt: 2000,
      entryKey: 'ek-r1-p1',
      entryRef: 'er-r1-p1',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.r1-p1',
        teamWorkspace: { ref: ch1.teamRef, jotmoId: ch1.jotmoId },
        readSequence: 5,
        latestSequence: 10,
        unreadCount: 5,
      }),
    }
    writeTeamWorkspaceCache(account1, ch1.jotmoId, ch1.teamRef, {
      rows: [initialEntry],
      page: { items: [initialEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] },
      source: 'foreground',
    })
    recordTeamGroupReadConfirmed(account1, 'arkme-chat-v1.r1-p1', {
      readSequence: 5,
      latestSequence: 10,
      unreadCount: 5,
      scopeKey: `team:${ch1.jotmoId}`,
    })
    // Cross-device partial read to 8 arrives; folders refresh returns authoritative remaining unread=2.
    folderUnread = 2
    const callsBeforeCross = folderCalls
    recordCrossDeviceTeamGroupRead(account1, 'arkme-chat-v1.r1-p1', 8)
    await vi.waitFor(() => expect(folderCalls).toBeGreaterThan(callsBeforeCross))

    // Simulate full restart (clear memory L1 + read store) -> BOTH L2 snapshots MUST restore unread=2!
    resetTeamWorkspaceCache({ clearPersisted: false })
    expect(readCachedTeamWorkspaceFolders(account1)?.[0]?.unread).toBe(2)
    const rehydratedWorkspace = readTeamWorkspaceCache(account1, ch1.jotmoId, ch1.teamRef)
    const rehydratedRow = rehydratedWorkspace?.rows[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }> | undefined
    expect(rehydratedRow?.source.unreadCount).toBe(2)
    expect(rehydratedRow?.source.readSequence).toBe(8)

    // 2) R1-002: Partial optimistic unreadCount computed at latestSequence=10 MUST NOT mask a newly arrived seq=11 message!
    const account2 = 'test:r1-002-opt-frontier'
    const rollbackOpt = markTeamGroupReadOptimistic(account2, 'arkme-chat-v1.r1-opt', 6, {
      latestSequence: 10,
      scopeKey: 'team:team-opt',
      partialUnreadCount: 4,
    })
    const sameFrontierSource = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r1-opt',
      teamWorkspace: { ref: 'ref-opt', jotmoId: 'team-opt' },
      readSequence: 4,
      latestSequence: 10,
      unreadCount: 6,
    })
    expect(projectDelegatedSourceRead(account2, sameFrontierSource, { includeOptimistic: true }).unreadCount).toBe(4)
    const newerArrivalSource = { ...sameFrontierSource, latestSequence: 11, unreadCount: 7 }
    expect(projectDelegatedSourceRead(account2, newerArrivalSource, { includeOptimistic: true }).unreadCount).toBe(7)
    rollbackOpt()

    // 3) R1-004: Out-of-order delayed ACK (readSeq=6, latestSeq=10, unread=4) AND late workspace entry (readSeq=6, latestSeq=12, unread=6)
    // arriving AFTER shared confirmed cursor 8 MUST NOT fabricate a verified (readSeq=8, unread=4/6) pair in persistence!
    const account4 = 'test:r1-004-ooo-ack'
    recordTeamGroupReadConfirmed(account4, 'arkme-chat-v1.r1-ooo', { readSequence: 8 })
    recordTeamGroupReadConfirmed(account4, 'arkme-chat-v1.r1-ooo', {
      readSequence: 6,
      latestSequence: 10,
      unreadCount: 4,
      scopeKey: 'team:team-ooo',
    })
    expect(needsTeamGroupScopeRevalidate(account4, 'arkme-chat-v1.r1-ooo', 'team:team-ooo')).toBe(true)
    const persistedAfterOooAck = projectDelegatedSourceRead(account4, delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r1-ooo',
      teamWorkspace: { ref: 'ref-ooo', jotmoId: 'team-ooo' },
      readSequence: 4,
      latestSequence: 10,
      unreadCount: 6,
    }), { includeOptimistic: false })
    expect(persistedAfterOooAck).toMatchObject({ readSequence: 6, unreadCount: 4 })

    // Late workspace entry with newer frontier (12) but older cursor (6) also keeps truthful pair (6, 6) & needsRevalidate=true.
    reconcileTeamWorkspaceEntriesAuthoritative(account4, 'team-ooo', [{
      kind: 'group',
      key: 'w-ooo',
      activityAt: 3000,
      entryKey: 'ek-ooo',
      entryRef: 'er-ooo',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.r1-ooo',
        teamWorkspace: { ref: 'ref-ooo', jotmoId: 'team-ooo' },
        readSequence: 6,
        latestSequence: 12,
        unreadCount: 6,
      }),
    }], getTeamGroupReadRevision(account4))
    expect(needsTeamGroupScopeRevalidate(account4, 'arkme-chat-v1.r1-ooo', 'team:team-ooo')).toBe(true)
    const persistedAfterLateEntry = projectDelegatedSourceRead(account4, delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.r1-ooo',
      teamWorkspace: { ref: 'ref-ooo', jotmoId: 'team-ooo' },
      readSequence: 6,
      latestSequence: 12,
      unreadCount: 6,
    }), { includeOptimistic: false })
    expect(persistedAfterLateEntry).toMatchObject({ readSequence: 6, unreadCount: 6 })

    // 4) R1-013: Stale prewarm started BEFORE structural cache invalidation MUST be rejected BEFORE mutating read SSOT!
    const account13 = 'test:r1-013-stale-prewarm'
    const ch13 = teamChannel('team-13', '预热围栏团队')
    const stalePrewarmToken = beginTeamWorkspaceAuthorityRead(account13)
    markTeamWorkspaceCacheDirty(account13) // structural invalidation bumps generation!
    const revBefore = getTeamGroupReadRevision(account13)
    const staleEntry: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-13',
      activityAt: 1000,
      entryKey: 'ek-13',
      entryRef: 'er-13',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.r1-13',
        teamWorkspace: { ref: ch13.teamRef, jotmoId: ch13.jotmoId },
        readSequence: 1,
        latestSequence: 5,
        unreadCount: 4,
      }),
    }
    const staleCommit = commitTeamWorkspacePageAuthority({
      accountKey: account13,
      jotmoId: ch13.jotmoId,
      teamRef: ch13.teamRef,
      token: stalePrewarmToken,
      page: { items: [staleEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] },
      source: 'prewarm',
    })
    expect(staleCommit.accepted).toBe(false)
    expect(staleCommit.cacheWritten).toBe(false)
    expect(getTeamGroupReadRevision(account13)).toBe(revBefore)
    expect(readTeamWorkspaceCache(account13, ch13.jotmoId, ch13.teamRef)).toBeUndefined()
  })

  it('keeps truthful readSequence on folder unread=0, preserves group avatars across single-group/pin revalidation, and blocks stale equal-length prewarm after readOnly dirty', async () => {
    const {
      beginTeamWorkspaceAuthorityRead,
      commitTeamWorkspacePageAuthority,
      commitTeamWorkspacePinsAuthority,
      commitTeamWorkspaceSingleGroupAuthority,
      markTeamWorkspaceCacheDirty,
    } = await import('../src/client/team-workspace-cache.js')
    const {
      getTeamGroupReadRevision,
      reconcileTeamGroupFoldersAuthoritative,
    } = await import('../src/client/team-group-read-sync.js')

    // 1) R1-001: Folder unread=0 at lastSeq=15 when true server readSequence=10 (e.g. self-sent / pending moderation messages)
    // MUST show unread=0 WITHOUT fabricating readSequence=15 in memory or L2 persistence!
    const acc1 = 'test:merge-r1-001-folder-zero'
    const ch1 = teamChannel('team-m1', '零未读游标保真团队')
    recordTeamGroupReadConfirmed(acc1, 'arkme-chat-v1.m1-group', {
      readSequence: 10,
      latestSequence: 10,
      unreadCount: 0,
      scopeKey: `team:${ch1.jotmoId}`,
    })
    const folderReqRev = getTeamGroupReadRevision(acc1)
    reconcileTeamGroupFoldersAuthoritative(acc1, [{
      channel: ch1,
      unread: 0,
      effectiveUnread: 0,
      hasUnreadMention: false,
      activityAt: 2_000,
      groups: [{
        sourceKey: 'arkme-chat-v1.m1-group',
        displayName: '测试群',
        unread: 0,
        effectiveUnread: 0,
        lastSeq: 15,
        activityAt: 2_000,
      }],
    }], folderReqRev)
    const baseSource = delegatedGroupSource({
      canonicalChatSourceKey: 'arkme-chat-v1.m1-group',
      teamWorkspace: { ref: ch1.teamRef, jotmoId: ch1.jotmoId },
      readSequence: 10,
      latestSequence: 15,
      unreadCount: 0,
    })
    const projected = projectDelegatedSourceRead(acc1, baseSource, { includeOptimistic: false })
    expect(projected.unreadCount).toBe(0)
    expect(projected.readSequence).toBe(10)
    expect(shouldAdvanceConversationRead({
      readSequence: 15,
      accessKind: 'team_delegation',
      confirmedReadSequence: projected.readSequence,
      unreadCount: 1,
      hasOptimisticRead: false,
      knownLatestSequence: projected.latestSequence,
    })).toBe(true)

    // 2) R1-002: Single-group and sparse-pin resolve-entries returning bare group source MUST preserve resolved groupAvatar/avatarRefs
    // across UI, L1, and L2 persistence, while revocation still deletes the group row.
    const acc2 = 'test:merge-r1-002-avatar-keep'
    const ch2 = teamChannel('team-m2', '头像保活团队')
    const resolvedAvatar = {
      slots: [{ slotIndex: 0, memberRef: 'm-1', avatarRef: 'av-1' }],
      version: 'v1',
    } as NonNullable<ArkmeSourceItem['groupAvatar']>
    const withAvatarEntry: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-m2',
      activityAt: 3_000,
      entryKey: 'ek-m2',
      entryRef: 'er-m2',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.m2-group',
        teamWorkspace: { ref: ch2.teamRef, jotmoId: ch2.jotmoId },
        groupAvatar: resolvedAvatar,
        avatarRefs: ['av-1'],
        readSequence: 4,
        latestSequence: 10,
        unreadCount: 6,
      }),
    }
    const pageToken = beginTeamWorkspaceAuthorityRead(acc2)
    commitTeamWorkspacePageAuthority({
      accountKey: acc2,
      jotmoId: ch2.jotmoId,
      teamRef: ch2.teamRef,
      token: pageToken,
      page: { items: [withAvatarEntry], hasMore: false, complete: true, resetRequired: false, unavailableSources: [] },
      source: 'foreground',
    })
    const bareEntry: TeamWorkspaceEntry = {
      ...withAvatarEntry,
      source: {
        ...withAvatarEntry.source,
        groupAvatar: undefined,
        avatarRefs: undefined,
        readSequence: 7,
        unreadCount: 3,
      },
    }
    const singleToken = beginTeamWorkspaceAuthorityRead(acc2)
    const singleCommit = commitTeamWorkspaceSingleGroupAuthority({
      accountKey: acc2,
      jotmoId: ch2.jotmoId,
      teamRef: ch2.teamRef,
      groupEntryKey: 'ek-m2',
      canonicalGroupKey: 'arkme-chat-v1.m2-group',
      token: singleToken,
      currentRows: [withAvatarEntry],
      currentPinRows: [withAvatarEntry],
      outcome: { kind: 'resolved', entry: bareEntry },
    })
    expect(singleCommit.accepted).toBe(true)
    const updatedRow = singleCommit.rows[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }>
    expect(updatedRow.source.groupAvatar).toEqual(resolvedAvatar)
    expect(updatedRow.source.avatarRefs).toEqual(['av-1'])
    expect(updatedRow.source.readSequence).toBe(7)
    // Verify L2 persistence preserved avatar too
    resetTeamWorkspaceCache({ clearPersisted: false })
    const rehydrated2 = readTeamWorkspaceCache(acc2, ch2.jotmoId, ch2.teamRef)
    const rehydratedRow2 = rehydrated2?.rows[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }> | undefined
    expect(rehydratedRow2?.source.groupAvatar).toEqual(resolvedAvatar)

    // Batch pin revalidation also preserves avatar on resolved entries and still deletes on revocation.
    const pinToken = beginTeamWorkspaceAuthorityRead(acc2)
    const pinCommit = commitTeamWorkspacePinsAuthority({
      accountKey: acc2,
      jotmoId: ch2.jotmoId,
      teamRef: ch2.teamRef,
      token: pinToken,
      currentPinRows: [withAvatarEntry],
      currentRows: [withAvatarEntry],
      requestedGroupEntryKeys: ['ek-m2'],
      outcome: { kind: 'resolved', entries: [bareEntry] },
    })
    expect((pinCommit.pinRows[0] as Extract<TeamWorkspaceEntry, { kind: 'group' }>).source.groupAvatar).toEqual(resolvedAvatar)

    const revokeToken = beginTeamWorkspaceAuthorityRead(acc2)
    const revokeCommit = commitTeamWorkspaceSingleGroupAuthority({
      accountKey: acc2,
      jotmoId: ch2.jotmoId,
      teamRef: ch2.teamRef,
      groupEntryKey: 'ek-m2',
      canonicalGroupKey: 'arkme-chat-v1.m2-group',
      token: revokeToken,
      currentRows: [withAvatarEntry],
      currentPinRows: [withAvatarEntry],
      outcome: { kind: 'revoked' },
    })
    expect(revokeCommit.rows).toHaveLength(0)
    expect(revokeCommit.pinRows).toHaveLength(0)

    // 3) R1-004: Stale equal-length prewarm started BEFORE a newer foreground commit MUST NOT overwrite L1/L2
    // even after a readOnly dirty mark preserves structural generation.
    const acc4 = 'test:merge-r1-004-prewarm-seq'
    const ch4 = teamChannel('team-m4', '预热序号围栏团队')
    const stalePrewarmToken = beginTeamWorkspaceAuthorityRead(acc4)
    const fgToken = beginTeamWorkspaceAuthorityRead(acc4)
    const fgRow: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-m4-new',
      activityAt: 5_000,
      entryKey: 'ek-m4-new',
      entryRef: 'er-m4-new',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.m4-new',
        teamWorkspace: { ref: ch4.teamRef, jotmoId: ch4.jotmoId },
      }),
    }
    const oldPrewarmRow: TeamWorkspaceEntry = {
      kind: 'group',
      key: 'w-m4-old',
      activityAt: 1_000,
      entryKey: 'ek-m4-old',
      entryRef: 'er-m4-old',
      source: delegatedGroupSource({
        canonicalChatSourceKey: 'arkme-chat-v1.m4-old',
        teamWorkspace: { ref: ch4.teamRef, jotmoId: ch4.jotmoId },
      }),
    }
    const fgCommit = commitTeamWorkspacePageAuthority({
      accountKey: acc4,
      jotmoId: ch4.jotmoId,
      teamRef: ch4.teamRef,
      token: fgToken,
      page: { items: [fgRow], hasMore: true, nextCursor: 'cursor-new', complete: true, resetRequired: false, unavailableSources: [] },
      source: 'foreground',
    })
    expect(fgCommit.accepted).toBe(true)
    markTeamWorkspaceCacheDirty(acc4, 'arkme-chat-v1.m4-new', { readOnly: true })
    const latePrewarm = commitTeamWorkspacePageAuthority({
      accountKey: acc4,
      jotmoId: ch4.jotmoId,
      teamRef: ch4.teamRef,
      token: stalePrewarmToken,
      page: { items: [oldPrewarmRow], hasMore: true, nextCursor: 'cursor-old', complete: true, resetRequired: false, unavailableSources: [] },
      source: 'prewarm',
    })
    expect(latePrewarm.accepted).toBe(false)
    expect(latePrewarm.cacheWritten).toBe(false)
    const cached4 = readTeamWorkspaceCache(acc4, ch4.jotmoId, ch4.teamRef)
    expect(cached4?.rows[0]?.key).toBe('w-m4-new')
    expect(cached4?.page.nextCursor).toBe('cursor-new')
  })
})
