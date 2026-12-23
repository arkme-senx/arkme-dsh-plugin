// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道私聊 L1 内存缓存、视口保持与撤权失效契约)
import type { TeamConversation, TeamMessageChangeHint, TeamTimeline } from '../team-app-contract.js'
import { withoutTeamConversationMaterial } from '../team-message-projection.js'
import type { ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import * as authStoreModule from './auth-store.js'
import * as teamMessagingEvents from './team-messaging-events.js'
import { invalidateTeamMessageRead, teamChangeAffectsConversationPreview, teamChangeInConversation } from './team-source-read.js'

export const TEAM_TIMELINE_FRESH_MS = 15_000

const MAX_ACCOUNTS = 8
const MAX_CONVERSATIONS_PER_ACCOUNT = 40
const MAX_MESSAGES_PER_CONVERSATION = 80

export interface TeamTimelineCacheEntry {
  timeline: TeamTimeline
  viewport?: ArkmeConversationViewportSnapshot | undefined
  fetchedAt: number
  dirty: boolean
  fromLocalCache: boolean
  generation: number
}

interface StoredTeamTimelineEntry {
  conversationKey: string
  entry: TeamTimelineCacheEntry
}

interface AccountBucket {
  generation: number
  entries: Map<string, StoredTeamTimelineEntry>
  conversationGenerations: Map<string, number>
}

const accounts = new Map<string, AccountBucket>()
let globalGeneration = 1
let subscribedToTeamChanges = false
let subscribedToAuthStore = false
let observedAuthScope: string | undefined

function currentAuthScope(authStore: { getSnapshot?: () => { auth?: { status?: string; environment?: string; userId?: number } } }): string | undefined {
  const auth = authStore.getSnapshot?.().auth
  return auth?.status === 'authenticated' && typeof auth.environment === 'string' && typeof auth.userId === 'number'
    ? `${auth.environment}:${auth.userId}`
    : undefined
}

function ensureTeamMessageChangeSubscription(): void {
  if (!subscribedToTeamChanges) {
    try {
      const subscribe = (teamMessagingEvents as { subscribeTeamMessageChanges?: unknown }).subscribeTeamMessageChanges
      if (typeof subscribe === 'function') {
        subscribedToTeamChanges = true
        ;(subscribe as (listener: (account: string, receiptOnly: boolean, change?: TeamMessageChangeHint) => void) => () => void)((account, receiptOnly, change) => {
          if (receiptOnly) return
          patchTeamTimelineCacheForChange(account, change)
        })
      }
    } catch {
      // Partial test mocks of team-messaging-events may omit subscribeTeamMessageChanges.
    }
  }
  if (!subscribedToAuthStore) {
    try {
      const authStore = (authStoreModule as {
        arkmeAuthStore?: {
          subscribe?: (listener: () => void) => () => void
          getSnapshot?: () => { auth?: { status?: string; environment?: string; userId?: number } }
        }
      }).arkmeAuthStore
      if (authStore && typeof authStore.subscribe === 'function') {
        subscribedToAuthStore = true
        observedAuthScope = currentAuthScope(authStore)
        authStore.subscribe(() => {
          const nextScope = currentAuthScope(authStore)
          if (nextScope !== observedAuthScope) {
            observedAuthScope = nextScope
            resetTeamTimelineCache()
          }
        })
      }
    } catch {
      // Partial test mocks of auth-store may omit arkmeAuthStore.
    }
  }
}

function entryMapKey(conversationKey: string, side: TeamConversation['side']): string {
  return `${conversationKey}\u0000${side}`
}

function getOrCreateAccount(accountKey: string): AccountBucket {
  let bucket = accounts.get(accountKey)
  if (!bucket) {
    bucket = { generation: globalGeneration, entries: new Map(), conversationGenerations: new Map() }
    accounts.set(accountKey, bucket)
    if (accounts.size > MAX_ACCOUNTS) {
      const oldest = accounts.keys().next().value
      if (oldest !== undefined && oldest !== accountKey) accounts.delete(oldest)
    }
  } else {
    accounts.delete(accountKey)
    accounts.set(accountKey, bucket)
  }
  return bucket
}

function clampTimeline(timeline: TeamTimeline): TeamTimeline {
  if (timeline.messages.length <= MAX_MESSAGES_PER_CONVERSATION) return timeline
  const messages = timeline.messages.slice(-MAX_MESSAGES_PER_CONVERSATION)
  return {
    ...timeline,
    messages,
    hasMore: true,
    beforeSeq: messages[0]?.seq ?? timeline.beforeSeq,
  }
}

export function teamTimelineCacheGeneration(accountKey: string, conversationKey?: string): number {
  ensureTeamMessageChangeSubscription()
  const bucket = accounts.get(accountKey)
  if (!bucket) return globalGeneration
  if (conversationKey === undefined) return bucket.generation
  return Math.max(bucket.generation, bucket.conversationGenerations.get(conversationKey) ?? 0)
}

export function readTeamTimelineCache(
  accountKey: string,
  conversationKey: string,
  expectedSide?: TeamConversation['side'],
): TeamTimelineCacheEntry | undefined {
  ensureTeamMessageChangeSubscription()
  if (!accountKey || !conversationKey) return undefined
  const bucket = accounts.get(accountKey)
  if (!bucket) return undefined
  const mapKey = expectedSide !== undefined
    ? entryMapKey(conversationKey, expectedSide)
    : (bucket.entries.has(entryMapKey(conversationKey, 'team'))
      ? entryMapKey(conversationKey, 'team')
      : entryMapKey(conversationKey, 'external'))
  const stored = bucket.entries.get(mapKey)
  if (!stored) return undefined
  if (expectedSide !== undefined && stored.entry.timeline.conversation.side !== expectedSide) return undefined
  // Refresh LRU recency.
  bucket.entries.delete(mapKey)
  bucket.entries.set(mapKey, stored)
  return stored.entry
}

export function writeTeamTimelineCache(
  accountKey: string,
  conversationKey: string,
  timeline: TeamTimeline,
  options: {
    fromLocalCache?: boolean
    viewport?: ArkmeConversationViewportSnapshot | undefined
    expectedGeneration?: number
  } = {},
): boolean {
  ensureTeamMessageChangeSubscription()
  if (!accountKey || !conversationKey) return false
  const bucket = getOrCreateAccount(accountKey)
  const currentGen = Math.max(bucket.generation, bucket.conversationGenerations.get(conversationKey) ?? 0)
  if (options.expectedGeneration !== undefined && options.expectedGeneration !== currentGen) return false
  const side: TeamConversation['side'] = timeline.conversation.side === 'external' ? 'external' : 'team'
  const mapKey = entryMapKey(conversationKey, side)
  const existing = bucket.entries.get(mapKey)?.entry
  // Never overwrite an authoritative network snapshot with a local-cache preview.
  if (options.fromLocalCache && existing && !existing.fromLocalCache) return false
  const nextEntry: TeamTimelineCacheEntry = {
    timeline: clampTimeline(timeline),
    viewport: options.viewport !== undefined ? options.viewport : existing?.viewport,
    fetchedAt: Date.now(),
    dirty: options.fromLocalCache === true,
    fromLocalCache: options.fromLocalCache === true,
    generation: currentGen,
  }
  bucket.entries.delete(mapKey)
  bucket.entries.set(mapKey, { conversationKey, entry: nextEntry })
  while (bucket.entries.size > MAX_CONVERSATIONS_PER_ACCOUNT) {
    const oldest = bucket.entries.keys().next().value
    if (oldest === undefined) break
    bucket.entries.delete(oldest)
  }
  return true
}

export function saveTeamTimelineViewport(
  accountKey: string,
  conversationKey: string,
  viewport: ArkmeConversationViewportSnapshot | undefined,
  side?: TeamConversation['side'],
): void {
  if (!accountKey || !conversationKey) return
  const bucket = accounts.get(accountKey)
  if (!bucket) return
  if (side !== undefined) {
    const stored = bucket.entries.get(entryMapKey(conversationKey, side))
    if (stored) stored.entry.viewport = viewport
    return
  }
  const teamEntry = bucket.entries.get(entryMapKey(conversationKey, 'team'))
  const externalEntry = bucket.entries.get(entryMapKey(conversationKey, 'external'))
  if (teamEntry && !externalEntry) teamEntry.entry.viewport = viewport
  else if (externalEntry && !teamEntry) externalEntry.entry.viewport = viewport
}

export function isTeamTimelineCacheFresh(
  entry: TeamTimelineCacheEntry | undefined,
  conversation: Pick<TeamConversation, 'lastSeq' | 'revision' | 'worldAlertAt' | 'blocked' | 'sourceOnly' | 'channel'>,
  nowMillis = Date.now(),
): boolean {
  if (!entry || entry.dirty || entry.fromLocalCache) return false
  if (nowMillis - entry.fetchedAt >= TEAM_TIMELINE_FRESH_MS) return false
  const cached = entry.timeline.conversation
  if (conversation.blocked !== cached.blocked) return false
  if (conversation.sourceOnly !== cached.sourceOnly) return false
  if (conversation.channel.enabled !== cached.channel.enabled) return false
  if (conversation.lastSeq > cached.lastSeq) return false
  if (conversation.revision > cached.revision) return false
  if ((conversation.worldAlertAt ?? 0) > (cached.worldAlertAt ?? 0)) return false
  return true
}

export function evictTeamTimelineCacheEntry(
  accountKey: string,
  conversationKey: string,
  side?: TeamConversation['side'],
): void {
  if (!accountKey || !conversationKey) return
  const bucket = getOrCreateAccount(accountKey)
  if (side !== undefined) {
    bucket.entries.delete(entryMapKey(conversationKey, side))
  } else {
    bucket.entries.delete(entryMapKey(conversationKey, 'team'))
    bucket.entries.delete(entryMapKey(conversationKey, 'external'))
  }
  const nextGen = ++globalGeneration
  bucket.conversationGenerations.set(conversationKey, nextGen)
  while (bucket.conversationGenerations.size > MAX_CONVERSATIONS_PER_ACCOUNT * 4) {
    const oldest = bucket.conversationGenerations.keys().next().value
    if (oldest === undefined) break
    bucket.conversationGenerations.delete(oldest)
  }
}

export function patchTeamTimelineCacheForChange(
  accountKey: string,
  change?: TeamMessageChangeHint,
): void {
  if (!accountKey) return
  // Fence revocation even on a cold bucket so in-flight cold reads/prewarms cannot populate L1 afterward.
  if (change?.kind === 'team.access.revoked') {
    if (!change.conversationKeys?.length) {
      resetTeamTimelineCache(accountKey)
      return
    }
    for (const key of change.conversationKeys) evictTeamTimelineCacheEntry(accountKey, key)
    return
  }
  const bucket = accounts.get(accountKey)
  if (!bucket) {
    // Also fence in-flight cold reads against mid-flight recall/delete/edit events.
    if (change?.kind === 'team.message.changed') {
      const nextGen = ++globalGeneration
      if (change.conversationKeys?.length) {
        const created = getOrCreateAccount(accountKey)
        for (const key of change.conversationKeys) created.conversationGenerations.set(key, nextGen)
      }
    }
    return
  }
  if (!change) {
    // Reconnect / unscoped change: mark all entries dirty so next open refreshes.
    for (const stored of bucket.entries.values()) stored.entry.dirty = true
    return
  }
  if (change.kind === 'team.message.published' || change.kind === 'team.recall-policy.changed'
    || change.kind === 'team.notification-policy.changed' || change.kind === 'team.channel.changed') {
    for (const stored of bucket.entries.values()) {
      if (teamChangeInConversation(change, stored.conversationKey)) stored.entry.dirty = true
    }
    return
  }
  if (change.kind === 'team.message.changed') {
    const nextGen = ++globalGeneration
    if (change.conversationKeys?.length) {
      for (const key of change.conversationKeys) bucket.conversationGenerations.set(key, nextGen)
    } else {
      bucket.generation = nextGen
    }
    for (const stored of bucket.entries.values()) {
      const key = stored.conversationKey
      if (!teamChangeInConversation(change, key)) continue
      const old = stored.entry.timeline
      const messages = old.messages.map(row => invalidateTeamMessageRead(row, change, key))
      const conversation = teamChangeAffectsConversationPreview(change, old.conversation)
        ? withoutTeamConversationMaterial(old.conversation)
        : old.conversation
      stored.entry.timeline = { ...old, conversation, messages }
      stored.entry.dirty = true
      stored.entry.generation = nextGen
      bucket.conversationGenerations.set(key, nextGen)
    }
  }
}

export function resetTeamTimelineCache(accountKey?: string): void {
  const nextGen = ++globalGeneration
  if (accountKey !== undefined) {
    const bucket = accounts.get(accountKey)
    if (bucket) {
      bucket.entries.clear()
      bucket.conversationGenerations.clear()
      bucket.generation = nextGen
    }
    return
  }
  accounts.clear()
}
