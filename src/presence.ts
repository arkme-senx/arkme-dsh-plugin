// PARITY_SPEC: docs/feature-parity/online-presence.md
import type {
  ArkmeCounterpartPresence,
  ArkmeGroupMemberPresenceBatch,
  ArkmePresenceActivityBucket,
  ArkmePresenceTier,
} from './types.js'

export const ARKME_PRESENCE_TTL_MS = 60_000
export const ARKME_PRESENCE_REFRESH_INTERVAL_MS = 45_000
export const ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS = 150
export const ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS = 300
export const ARKME_PRESENCE_BATCH_CHUNK_SIZE = 100

/** Matches iOS NativePresenceStatusDot actual SwiftUI colors. */
export const ARKME_PRESENCE_DOT_COLORS = {
  online: '#22c55e',
  push_reachable: '#38bdf8',
} as const

export interface ArkmePresenceEntry {
  presence: ArkmeCounterpartPresence
  updatedAtMillis: number
}

const VALID_TIERS = new Set<ArkmePresenceTier>(['online', 'push_reachable', 'uncertain'])
const VALID_BUCKETS = new Set<ArkmePresenceActivityBucket>(['now', 'today', 'recent_3d', 'recent_15d', 'none'])
const ACTIVE_DISPLAY_MODES = new Set(['full', 'chat_only'])

export function isArkmePresenceDisplayModeActive(displayMode: string | undefined): boolean {
  if (displayMode === undefined) return true
  const normalized = displayMode.trim()
  if (normalized === '') return true
  return ACTIVE_DISPLAY_MODES.has(normalized)
}

export function parseArkmeCounterpartPresence(raw: unknown): ArkmeCounterpartPresence | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const rawTier = typeof record.tier === 'string' ? record.tier.trim() : ''
  if (!VALID_TIERS.has(rawTier as ArkmePresenceTier)) return undefined
  const rawBucketValue = record.activity_bucket ?? record.activityBucket
  const rawBucket = typeof rawBucketValue === 'string' ? rawBucketValue.trim() : ''
  const activityBucket: ArkmePresenceActivityBucket = VALID_BUCKETS.has(rawBucket as ArkmePresenceActivityBucket)
    ? rawBucket as ArkmePresenceActivityBucket
    : 'none'
  return { tier: rawTier as ArkmePresenceTier, activityBucket }
}

export function cloneArkmeCounterpartPresence(
  value: ArkmeCounterpartPresence | null | undefined,
): ArkmeCounterpartPresence | null | undefined {
  if (value === undefined || value === null) return value
  return { tier: value.tier, activityBucket: value.activityBucket }
}

export function isArkmePresenceDotVisible(
  presence: ArkmeCounterpartPresence | null | undefined,
): presence is ArkmeCounterpartPresence & { tier: 'online' | 'push_reachable' } {
  return presence !== undefined && presence !== null
    && (presence.tier === 'online' || presence.tier === 'push_reachable')
}

export function sameArkmeCounterpartPresence(
  left: ArkmeCounterpartPresence | null | undefined,
  right: ArkmeCounterpartPresence | null | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || left === null || right === undefined || right === null) return false
  return left.tier === right.tier && left.activityBucket === right.activityBucket
}

/**
 * Strips transient presence fields before SQLite persistence and on cold-start
 * recovery so offline contacts never flash stale online dots.
 */
export function stripArkmeSourceTransientPresence<
  T extends { counterpartPresence?: ArkmeCounterpartPresence | null; presenceObservedAtMillis?: number },
>(item: T): T {
  if (item.counterpartPresence === undefined && item.presenceObservedAtMillis === undefined) return item
  const copy = { ...item }
  delete copy.counterpartPresence
  delete copy.presenceObservedAtMillis
  return copy
}

/**
 * Tri-state presence merge:
 * - incoming.counterpartPresence is object -> authoritative observation
 * - incoming.counterpartPresence is null -> authoritative clear (offline / hidden / off)
 * - incoming.counterpartPresence is undefined -> sparse non-presence update (preserve previous without bumping timestamp)
 */
export function mergeArkmeSourcePresence(
  previous: { counterpartPresence?: ArkmeCounterpartPresence | null; presenceObservedAtMillis?: number } | undefined,
  incoming: { counterpartPresence?: ArkmeCounterpartPresence | null; presenceObservedAtMillis?: number },
): { counterpartPresence?: ArkmeCounterpartPresence | null; presenceObservedAtMillis?: number } {
  if (incoming.counterpartPresence !== undefined) {
    const incomingAt = incoming.presenceObservedAtMillis ?? 0
    const previousAt = previous?.presenceObservedAtMillis ?? 0
    if (previous?.counterpartPresence !== undefined && previousAt > 0 && incomingAt > 0 && incomingAt < previousAt) {
      return {
        counterpartPresence: cloneArkmeCounterpartPresence(previous.counterpartPresence) ?? null,
        presenceObservedAtMillis: previousAt,
      }
    }
    return {
      counterpartPresence: cloneArkmeCounterpartPresence(incoming.counterpartPresence) ?? null,
      ...(incoming.presenceObservedAtMillis === undefined ? {} : { presenceObservedAtMillis: incoming.presenceObservedAtMillis }),
    }
  }
  if (previous?.counterpartPresence === undefined) return {}
  return {
    counterpartPresence: cloneArkmeCounterpartPresence(previous.counterpartPresence) ?? null,
    ...(previous.presenceObservedAtMillis === undefined ? {} : { presenceObservedAtMillis: previous.presenceObservedAtMillis }),
  }
}

export function arkmePresenceContactLabel(
  presence: ArkmeCounterpartPresence | null | undefined,
  translate: (text: string) => string,
): { text: string; tone: 'online' | 'reachable' } | undefined {
  if (!isArkmePresenceDotVisible(presence)) return undefined
  if (presence.tier === 'online') return { text: translate('在线'), tone: 'online' }
  if (presence.activityBucket === 'today') return { text: translate('今日活跃'), tone: 'reachable' }
  return { text: translate('可收通知'), tone: 'reachable' }
}

export function arkmePresenceDotLabel(
  presence: ArkmeCounterpartPresence,
  translate: (text: string) => string,
): string {
  if (presence.tier === 'online') return translate('在线')
  if (presence.tier === 'push_reachable') {
    return presence.activityBucket === 'today'
      ? translate('今日活跃 · 可收通知')
      : translate('可收通知')
  }
  return ''
}

export function isArkmePresenceEntryFresh(
  updatedAtMillis: number,
  nowMillis: number,
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): boolean {
  if (!Number.isFinite(updatedAtMillis) || updatedAtMillis <= 0) return false
  return nowMillis - updatedAtMillis < ttlMs
}

export function isArkmeObservedPresenceFresh(
  presenceObservedAtMillis: number | undefined,
  nowMillis: number = Date.now(),
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): boolean {
  if (presenceObservedAtMillis === undefined) return true
  return isArkmePresenceEntryFresh(presenceObservedAtMillis, nowMillis, ttlMs)
}

export function effectiveArkmeCounterpartPresence(
  presence: ArkmeCounterpartPresence | null | undefined,
  presenceObservedAtMillis: number | undefined,
  nowMillis: number = Date.now(),
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): ArkmeCounterpartPresence | undefined {
  if (!isArkmePresenceDotVisible(presence)) return undefined
  if (!isArkmeObservedPresenceFresh(presenceObservedAtMillis, nowMillis, ttlMs)) return undefined
  return presence
}

export function pruneExpiredPresenceEntries(
  current: ReadonlyMap<string, ArkmePresenceEntry>,
  nowMillis: number,
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): { next: Map<string, ArkmePresenceEntry>; changed: boolean; earliestUpdatedAtMillis: number | undefined } {
  const next = new Map<string, ArkmePresenceEntry>()
  let changed = false
  let earliestUpdatedAtMillis: number | undefined
  for (const [ref, entry] of current) {
    if (!isArkmePresenceEntryFresh(entry.updatedAtMillis, nowMillis, ttlMs)) {
      changed = true
      continue
    }
    next.set(ref, entry)
    if (earliestUpdatedAtMillis === undefined || entry.updatedAtMillis < earliestUpdatedAtMillis) {
      earliestUpdatedAtMillis = entry.updatedAtMillis
    }
  }
  return { next, changed, earliestUpdatedAtMillis }
}

export function applyGroupMemberPresenceBatch(
  current: ReadonlyMap<string, ArkmePresenceEntry>,
  requestedRefs: readonly string[],
  activeEligibleRefs: ReadonlySet<string>,
  batch: ArkmeGroupMemberPresenceBatch,
  observedAtMillis: number,
  nowMillis: number = observedAtMillis,
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): { next: Map<string, ArkmePresenceEntry>; disabled: boolean; earliestUpdatedAtMillis: number | undefined } {
  if (!isArkmePresenceDisplayModeActive(batch.displayMode)) {
    return { next: new Map(), disabled: true, earliestUpdatedAtMillis: undefined }
  }
  const requestedSet = new Set(requestedRefs)
  const failedSet = new Set(batch.failedMemberRefs)
  const next = new Map<string, ArkmePresenceEntry>()

  // Retain unexpired cached entries for active eligible members outside this request
  // (e.g. members beyond the 300-target cap that were previously observed) without
  // mutating their original per-member timestamp.
  for (const [ref, entry] of current) {
    if (!activeEligibleRefs.has(ref) || requestedSet.has(ref)) continue
    if (isArkmePresenceEntryFresh(entry.updatedAtMillis, nowMillis, ttlMs)) {
      next.set(ref, entry)
    }
  }

  for (const ref of requestedRefs) {
    if (!activeEligibleRefs.has(ref)) continue
    if (failedSet.has(ref)) {
      // Partial failure: keep unexpired entry with its ORIGINAL per-member timestamp.
      const existing = current.get(ref)
      if (existing !== undefined && isArkmePresenceEntryFresh(existing.updatedAtMillis, nowMillis, ttlMs)) {
        next.set(ref, existing)
      }
      continue
    }
    const fresh = batch.items[ref]
    if (fresh !== undefined) {
      next.set(ref, { presence: { tier: fresh.tier, activityBucket: fresh.activityBucket }, updatedAtMillis: observedAtMillis })
    }
  }

  let earliestUpdatedAtMillis: number | undefined
  for (const entry of next.values()) {
    if (earliestUpdatedAtMillis === undefined || entry.updatedAtMillis < earliestUpdatedAtMillis) {
      earliestUpdatedAtMillis = entry.updatedAtMillis
    }
  }
  return { next, disabled: false, earliestUpdatedAtMillis }
}

export function pruneExpiredAbsentEntries(
  current: ReadonlyMap<string, number>,
  nowMillis: number,
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): Map<string, number> {
  const next = new Map<string, number>()
  for (const [key, observedAtMillis] of current) {
    if (isArkmePresenceEntryFresh(observedAtMillis, nowMillis, ttlMs)) {
      next.set(key, observedAtMillis)
    }
  }
  return next
}

/**
 * Pure reducer for shared scoped presence caches (group chat & team channel/roster).
 * Supports authoritative scope_revoked clearing, negative caching (absentEntries) so
 * hidden/exited/uncertain senders do not storm batch-get on scroll, and per-member 60s TTL
 * preservation across partial chunk failures without extending original timestamps.
 */
export function applyScopedPresenceBatch(
  current: ReadonlyMap<string, ArkmePresenceEntry>,
  currentAbsent: ReadonlyMap<string, number>,
  requestedKeys: readonly string[],
  activeEligibleKeys: ReadonlySet<string>,
  batch: ArkmeGroupMemberPresenceBatch,
  observedAtMillis: number,
  nowMillis: number = observedAtMillis,
  ttlMs: number = ARKME_PRESENCE_TTL_MS,
): {
  next: Map<string, ArkmePresenceEntry>
  nextAbsent: Map<string, number>
  disabled: boolean
  scopeRevoked: boolean
  earliestUpdatedAtMillis: number | undefined
} {
  if (batch.scopeRevoked === true) {
    return {
      next: new Map(),
      nextAbsent: new Map(),
      disabled: false,
      scopeRevoked: true,
      earliestUpdatedAtMillis: undefined,
    }
  }
  if (!isArkmePresenceDisplayModeActive(batch.displayMode)) {
    return {
      next: new Map(),
      nextAbsent: new Map(),
      disabled: true,
      scopeRevoked: false,
      earliestUpdatedAtMillis: undefined,
    }
  }
  const requestedSet = new Set(requestedKeys)
  const failedSet = new Set(batch.failedMemberRefs)
  const next = new Map<string, ArkmePresenceEntry>()
  const nextAbsent = new Map<string, number>()

  for (const [key, entry] of current) {
    if (requestedSet.has(key)) continue
    if (isArkmePresenceEntryFresh(entry.updatedAtMillis, nowMillis, ttlMs)) {
      next.set(key, entry)
    }
  }
  for (const [key, observedAt] of currentAbsent) {
    if (requestedSet.has(key)) continue
    if (isArkmePresenceEntryFresh(observedAt, nowMillis, ttlMs)) {
      nextAbsent.set(key, observedAt)
    }
  }

  for (const key of requestedKeys) {
    if (!activeEligibleKeys.has(key)) continue
    if (failedSet.has(key)) {
      // Partial failure: keep unexpired entry with its ORIGINAL per-member timestamp.
      const existing = current.get(key)
      if (existing !== undefined && isArkmePresenceEntryFresh(existing.updatedAtMillis, nowMillis, ttlMs)) {
        next.set(key, existing)
      } else {
        const existingAbsent = currentAbsent.get(key)
        if (existingAbsent !== undefined && isArkmePresenceEntryFresh(existingAbsent, nowMillis, ttlMs)) {
          nextAbsent.set(key, existingAbsent)
        }
      }
      continue
    }
    const fresh = batch.items[key]
    if (fresh !== undefined && isArkmePresenceDotVisible(fresh)) {
      next.set(key, { presence: { tier: fresh.tier, activityBucket: fresh.activityBucket }, updatedAtMillis: observedAtMillis })
    } else {
      // Authoritatively absent / uncertain / exited / hidden in a succeeded chunk:
      // hide dot and record negative cache with 60s TTL to suppress redundant scroll fetches.
      nextAbsent.set(key, observedAtMillis)
    }
  }

  let earliestUpdatedAtMillis: number | undefined
  for (const entry of next.values()) {
    if (earliestUpdatedAtMillis === undefined || entry.updatedAtMillis < earliestUpdatedAtMillis) {
      earliestUpdatedAtMillis = entry.updatedAtMillis
    }
  }
  return { next, nextAbsent, disabled: false, scopeRevoked: false, earliestUpdatedAtMillis }
}
