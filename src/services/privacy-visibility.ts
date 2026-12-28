// PARITY_SPEC: docs/feature-parity/desktop-send-to-self-instant-offline.md (跨端对齐必读：纯断网传输不可达与上游 5xx/畸形隐私快照 fail-closed 分诊边界)
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { SharedReadGroup } from '../shared-read-group.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

const CONTENT_ACCESS_PROTECTED = 2
const TOPIC_PRIVACY_PRIVATE = 2
const PRIVACY_SNAPSHOT_LIMIT = 100
const PRIVACY_SNAPSHOT_MAX_PAGES = 100
const PRIVACY_SNAPSHOT_TTL_MS = 30_000
const MAX_PRIVACY_SNAPSHOT_CONVERGENCE_RETRIES = 3

interface PrivacySnapshotCacheEntry {
  lockedRecordUids: ReadonlySet<string>
  epoch: string
  expiresAtMillis: number
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const item of left) {
    if (!right.has(item)) return false
  }
  return true
}

function integerLikeValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

/** A protected record must never be projected by the plugin, even if an upstream filter regresses. */
export function arkmePrivacyLockedRecord(raw: unknown): boolean {
  const item = objectValue(raw)
  const core = objectValue(item.record_core)
  const extra = objectValue(core.extra ?? item.extra)
  const accessState = core.content_access_state ?? core.contentAccessState
    ?? item.content_access_state ?? item.contentAccessState
    ?? extra.content_access_state ?? extra.contentAccessState
  return integerLikeValue(accessState) === CONTENT_ACCESS_PROTECTED
}

/** Topic list requests are public-only; retain this guard for stale or malformed responses. */
export function arkmePrivacyLockedTopic(raw: unknown): boolean {
  const item = objectValue(raw)
  const core = objectValue(item.topic_core ?? item)
  return integerLikeValue(core.privacy_state ?? core.privacyState) === TOPIC_PRIVACY_PRIVATE
}

/** Mirrors the mobile visibility snapshot: it returns only privacy metadata, never record content. */
export class ArkmePrivacyVisibilityService {
  onPrivacyChange?: (userId?: number) => void
  onPrivacySnapshotUnavailable?: (userId: number) => void
  onPrivacySnapshotVerified?: (userId: number) => void
  private readonly cache = new Map<number, PrivacySnapshotCacheEntry>()
  private readonly flights = new SharedReadGroup<{ lockedRecordUids: ReadonlySet<string>; epoch: string; expiresAtMillis: number }>()
  private readonly clearGenerations = new Map<number, number>()
  private readonly snapshotVersions = new Map<number, number>()
  private readonly lastCommittedLocks = new Map<number, ReadonlySet<string>>()
  private readonly observedLocks = new Map<number, Set<string>>()
  private readonly unavailableUsers = new Set<number>()
  private globalGeneration = 0

  constructor(private readonly runtime: ServiceRuntime) {}

  private clearToken(userId: number): string {
    return `${String(this.globalGeneration)}:${String(this.clearGenerations.get(userId) ?? 0)}`
  }

  currentEpoch(userId: number): string {
    return `${String(this.globalGeneration)}:${String(this.clearGenerations.get(userId) ?? 0)}:${String(this.snapshotVersions.get(userId) ?? 0)}`
  }

  async lockedRecordUidsSnapshot(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ lockedRecordUids: ReadonlySet<string>; epoch: string; expiresAtMillis: number }> {
    for (let attempt = 0; attempt <= MAX_PRIVACY_SNAPSHOT_CONVERGENCE_RETRIES; attempt += 1) {
      signal?.throwIfAborted()
      const cached = this.cache.get(session.userId)
      if (cached !== undefined && cached.expiresAtMillis > Date.now()
        && cached.epoch === this.currentEpoch(session.userId)) {
        return { lockedRecordUids: cached.lockedRecordUids, epoch: cached.epoch, expiresAtMillis: cached.expiresAtMillis }
      }
      const capturedClearToken = this.clearToken(session.userId)
      try {
        const snapshot = await this.flights.run(String(session.userId), async (innerSignal, isCurrent) => {
          let locked: ReadonlySet<string>
          try {
            locked = await this.loadLockedRecordUids(session, innerSignal)
          } catch (error) {
            const isAbort = innerSignal.aborted
              || (error instanceof DOMException && error.name === 'AbortError')
              || (error instanceof Error && error.name === 'AbortError')
            // Pure transport-unreachable failure (no upstream HTTP status, e.g. offline/DNS)
            // must not poison local lock-filtered SelfFeedCache into hard withdrawal.
            // Authoritative failures (HTTP 5xx, timeout, malformed/incomplete snapshot) still fail closed.
            const isPureTransportUnreachable = error instanceof ArkmePluginError
              && error.code === 'arkme-network-error'
              && error.upstreamStatus === undefined
            if (!isAbort && !isPureTransportUnreachable && !this.hasFreshSnapshot(session.userId)) {
              this.unavailableUsers.add(session.userId)
              this.onPrivacySnapshotUnavailable?.(session.userId)
            }
            throw error
          }
          innerSignal.throwIfAborted()
          if (!isCurrent() || capturedClearToken !== this.clearToken(session.userId)) {
            throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
          }
          const previousLocks = this.lastCommittedLocks.get(session.userId)
          const lockSetChanged = previousLocks !== undefined && !sameStringSet(previousLocks, locked)
          const coldStartWithLocks = previousLocks === undefined && locked.size > 0
          if (lockSetChanged || coldStartWithLocks) {
            this.snapshotVersions.set(session.userId, (this.snapshotVersions.get(session.userId) ?? 0) + 1)
          }
          const committedEpoch = this.currentEpoch(session.userId)
          const expiresAtMillis = Date.now() + PRIVACY_SNAPSHOT_TTL_MS
          this.lastCommittedLocks.set(session.userId, locked)
          this.observedLocks.delete(session.userId)
          this.runtime.stateStore.selfFeed?.updateLocks(this.runtime.config.environment, session.userId, locked)
          this.cache.set(session.userId, {
            lockedRecordUids: locked,
            epoch: committedEpoch,
            expiresAtMillis,
          })
          this.unavailableUsers.delete(session.userId)
          this.onPrivacySnapshotVerified?.(session.userId)
          if (lockSetChanged || coldStartWithLocks) {
            this.onPrivacyChange?.(session.userId)
          }
          return { lockedRecordUids: locked, epoch: committedEpoch, expiresAtMillis }
        }, signal)
        if (snapshot.epoch !== this.currentEpoch(session.userId)) {
          throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
        }
        return snapshot
      } catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'privacy-snapshot-changed') {
          signal?.throwIfAborted()
          if (attempt < MAX_PRIVACY_SNAPSHOT_CONVERGENCE_RETRIES) continue
        }
        throw error
      }
    }
    throw new ArkmePluginError('privacy-snapshot-changed', '内容正在同步，请稍后重试', true, 409)
  }

  async lockedRecordUids(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ReadonlySet<string>> {
    return (await this.lockedRecordUidsSnapshot(session, signal)).lockedRecordUids
  }

  knownLocks(userId: number): ReadonlySet<string> | undefined { return this.cache.get(userId)?.lockedRecordUids }

  /** True only when the cached privacy lock snapshot matches the current epoch and has not expired. */
  hasFreshSnapshot(userId: number): boolean {
    const cached = this.cache.get(userId)
    return cached !== undefined && cached.expiresAtMillis > Date.now() && cached.epoch === this.currentEpoch(userId)
  }

  /** True only when the privacy visibility snapshot explicitly failed to refresh and has not yet recovered. */
  isSnapshotUnavailable(userId: number): boolean {
    return this.unavailableUsers.has(userId) && !this.hasFreshSnapshot(userId)
  }

  observeProtectedRecords(userId: number, recordUids: readonly string[]): boolean {
    const cached = this.cache.get(userId)
    const activeCache = cached !== undefined && cached.expiresAtMillis > Date.now() ? cached : undefined
    const knownBaseline = activeCache?.lockedRecordUids ?? this.lastCommittedLocks.get(userId)
    const previouslyObserved = this.observedLocks.get(userId)
    const additions: string[] = []
    const seenAdditions = new Set<string>()
    for (const rawUid of recordUids) {
      const uid = rawUid.trim()
      if (uid === '' || seenAdditions.has(uid) || knownBaseline?.has(uid) || previouslyObserved?.has(uid)) continue
      seenAdditions.add(uid)
      additions.push(uid)
    }
    if (additions.length === 0) return false
    this.snapshotVersions.set(userId, (this.snapshotVersions.get(userId) ?? 0) + 1)
    const nextEpoch = this.currentEpoch(userId)
    const selfFeed = this.runtime.stateStore.selfFeed
    if (selfFeed?.addLocks) {
      selfFeed.addLocks(this.runtime.config.environment, userId, additions)
    } else if (activeCache !== undefined) {
      const mergedForFallback = new Set(activeCache.lockedRecordUids)
      for (const uid of additions) mergedForFallback.add(uid)
      selfFeed?.updateLocks(this.runtime.config.environment, userId, mergedForFallback)
    }
    if (activeCache !== undefined) {
      const merged = new Set(activeCache.lockedRecordUids)
      for (const uid of additions) merged.add(uid)
      this.lastCommittedLocks.set(userId, merged)
      this.cache.set(userId, {
        lockedRecordUids: merged,
        epoch: nextEpoch,
        expiresAtMillis: activeCache.expiresAtMillis,
      })
    } else {
      const observed = previouslyObserved ?? new Set<string>()
      for (const uid of additions) observed.add(uid)
      this.observedLocks.set(userId, observed)
      this.cache.delete(userId)
    }
    this.flights.invalidate(key => key === String(userId))
    this.onPrivacyChange?.(userId)
    return true
  }

  clear(userId?: number, options?: { resetBaseline?: boolean }): void {
    if (userId === undefined) {
      this.globalGeneration += 1
      this.clearGenerations.clear()
      this.snapshotVersions.clear()
      this.lastCommittedLocks.clear()
      this.observedLocks.clear()
      this.unavailableUsers.clear()
      this.flights.invalidate(() => true)
      this.cache.clear()
      return
    }
    this.clearGenerations.set(userId, (this.clearGenerations.get(userId) ?? 0) + 1)
    if (options?.resetBaseline === true) {
      this.lastCommittedLocks.delete(userId)
      this.unavailableUsers.delete(userId)
    }
    this.observedLocks.delete(userId)
    this.flights.invalidate(key => key === String(userId))
    this.cache.delete(userId)
  }

  private async loadLockedRecordUids(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ReadonlySet<string>> {
    const locked = new Set<string>()
    let cursorUpdateAt: number | undefined
    let cursorRecordUid: string | undefined
    let complete = false
    for (let page = 0; page < PRIVACY_SNAPSHOT_MAX_PAGES; page += 1) {
      const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/records/privacy/visibility-snapshot',
        {
          limit: PRIVACY_SNAPSHOT_LIMIT,
          ...(cursorUpdateAt === undefined ? {} : { cursor_update_at: cursorUpdateAt }),
          ...(cursorRecordUid === undefined ? {} : { cursor_record_uid: cursorRecordUid }),
        },
        session,
        signal,
        { lane: 'interactive-read' },
      )
      if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') {
        throw new ArkmePluginError('privacy-visibility-snapshot-invalid', '隐私锁快记状态不完整，已停止显示快记', true, 502)
      }
      for (const raw of data.items) {
        const item = objectValue(raw)
        const recordUid = stringValue(item.record_uid).trim()
        // The owner enumerates locked UIDs only. An unidentifiable entry
        // invalidates the snapshot; publishing it would unlock old local data.
        if (!recordUid) throw new ArkmePluginError('privacy-visibility-snapshot-invalid', '隐私锁快记状态不完整，已停止显示快记', true, 502)
        locked.add(recordUid)
      }
      if (data.has_more !== true) {
        complete = true
        break
      }
      const nextUpdateAt = integerLikeValue(data.next_update_at)
      const nextRecordUid = stringValue(data.next_record_uid).trim()
      if (nextUpdateAt <= 0 || nextRecordUid === '') {
        throw new ArkmePluginError('privacy-visibility-snapshot-invalid', '隐私锁快记状态不完整，已停止显示快记', true, 502)
      }
      cursorUpdateAt = nextUpdateAt
      cursorRecordUid = nextRecordUid
    }
    if (!complete) {
      throw new ArkmePluginError('privacy-visibility-snapshot-incomplete', '隐私锁快记过多，已停止显示快记', true, 502)
    }
    return locked
  }
}
