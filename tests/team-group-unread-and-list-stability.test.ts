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
  startTeamDirectory,
} from '../src/client/team-conversation-directory.js'
import {
  patchTeamWorkspaceGroupRead,
  readTeamWorkspaceCache,
  resetTeamWorkspaceCache,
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

    // Personal group with unread=0 keeps existing guard.
    expect(shouldAdvanceConversationRead({
      readSequence: 11,
      accessKind: 'personal_membership',
      confirmedReadSequence: 10,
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
    })).toEqual({ reloadWorkspace: true, reloadInvites: false })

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

    // Optimistic read clears folder unread, Dock badge supplement, and L1 cache immediately.
    const rollback = markTeamGroupReadOptimistic(account, 'arkme-chat-v1.group-1', 10, 10)
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    expect(computeDelegatedTeamGroupBadgeCount(readTeamDirectory(account).workspaceFolders, new Set())).toBe(0)
    const cachedOpt = readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)
    expect(cachedOpt?.rows[0]?.kind === 'group' && cachedOpt.rows[0].source.unreadCount).toBe(0)
    expect(cachedOpt?.dirty).toBe(true)

    // Rollback on failure restores both folder and L1 cache.
    rollback()
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(3)
    expect(computeDelegatedTeamGroupBadgeCount(readTeamDirectory(account).workspaceFolders, new Set())).toBe(3)
    const cachedRolledBack = readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)
    expect(cachedRolledBack?.rows[0]?.kind === 'group' && cachedRolledBack.rows[0].source.unreadCount).toBe(3)

    // Confirmed ACK (called twice: HTTP response + Host SSE read-ack) triggers exactly ONE lightweight folders refresh
    // and zero 1v1 conversations refreshes.
    apiMock.mockClear()
    serverUnread = 0
    applyTeamGroupReadAck(account, 'arkme-chat-v1.group-1', {
      effectiveReadSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
    }, { forceRefreshFolders: true })
    applyTeamGroupReadAck(account, 'arkme-chat-v1.group-1', {
      effectiveReadSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
    }, { forceRefreshFolders: true })

    await vi.waitFor(() => {
      const folderCalls = apiMock.mock.calls.filter(([op]) => op === 'team.app.workspace.request')
      expect(folderCalls).toHaveLength(1)
    })
    expect(apiMock.mock.calls.filter(([op]) => op === 'team.app.conversations')).toHaveLength(0)
    expect(readTeamDirectory(account).workspaceFolders[0]?.unread).toBe(0)
    const cachedAfterAck = readTeamWorkspaceCache(account, ch.jotmoId, ch.teamRef)
    expect(cachedAfterAck?.rows[0]?.kind === 'group' && cachedAfterAck.rows[0].source).toMatchObject({
      readSequence: 10,
      unreadCount: 0,
    })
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
})
