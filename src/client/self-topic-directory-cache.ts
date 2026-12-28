// PARITY_SPEC: docs/feature-parity/desktop-send-to-self-instant-offline.md (跨端对齐必读：自空间主题目录离线保护、冷启零未核验预览与联网自动恢复)
import type { ArkmeEnvironment, ArkmeSourceItem, ArkmeSourceList } from '../types.js'
import { sanitizeSelfFeedErrorMessage, selfFeedTransientRace } from '../self-feed-cursor.js'
import { callArkme } from './api.js'
import { arkmeCalendarInvalidations } from './calendar-invalidation-store.js'
import { clearAllNavigationSelfTopicCaches, readNavigationCache, writeNavigationCache, type ArkmeNavigationCache } from './navigation-cache.js'
import { withArkmeReadDeadline } from './read-deadline.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { arkmeUi } from './ui-controller.js'

export interface SelfTopicDirectorySnapshot {
  sources: ArkmeSourceItem[]
  complete: boolean
  loading: boolean
  error: string
  refreshedAtMillis: number
}
const FRESH_MS = 60_000
const RETAIN_MS = 7 * 86_400_000
const identity = (source: ArkmeSourceItem) => source.topicHierarchyKey ?? source.sourceRef
function stripPersonalTopicPreview(source: ArkmeSourceItem): ArkmeSourceItem {
  if ((source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic')
    || source.latestPreview === undefined) return source
  const copy: ArkmeSourceItem = { ...source }
  delete copy.latestPreview
  return copy
}
export function mergeSelfTopicSources(current: readonly ArkmeSourceItem[], incoming: readonly ArkmeSourceItem[]): ArkmeSourceItem[] {
  const byKey = new Map(current.map(source => [identity(source), source]))
  for (const source of incoming) byKey.set(identity(source), source)
  return [...byKey.values()]
}

/** One account-owned read survives menu unmounts; complete snapshots are replaced atomically. */
export class SelfTopicDirectoryCache {
  private readonly lifetime = new AbortController()
  readonly signal = this.lifetime.signal
  private snapshot: SelfTopicDirectorySnapshot
  private visibleSnapshot: SelfTopicDirectorySnapshot
  private archiveRemovals = new Map<string, { keys: Set<string>; confirmed: boolean }>()
  private listeners = new Set<() => void>()
  private pending: Promise<void> | undefined
  private controller: AbortController | undefined
  private dirty = false
  private raceRetries = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private patches = new Map<string, ArkmeSourceItem>()
  private verifiedPrivacyInstanceGeneration: number | undefined
  private verifiedPrivacyEpoch: string | undefined
  constructor(
    readonly userId: number,
    readonly environment: ArkmeEnvironment,
    private readonly readPage: (cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>
      = (cursor, signal, refresh) => withArkmeReadDeadline(inner => callArkme('sources.list', {
        directory: 'send_to_self', limit: 100, ...(cursor ? { cursor } : {}), ...(refresh ? { refresh: true } : {}),
      }, inner), signal),
    private readonly readCache = readNavigationCache,
    private readonly writeCache = writeNavigationCache,
    private readonly now = Date.now,
  ) {
    const cached = readCache(userId)
    const metadata = cached?.selfTopics
    const accountScope = `${environment}:${String(userId)}`
    const authorityEpoch = arkmeSelfPrivacyAuthority.currentEpoch(accountScope)
    const epochMatchesAuthority = authorityEpoch === undefined
      || (metadata?.privacyEpoch !== undefined && metadata.privacyEpoch === authorityEpoch)
    const valid = metadata?.environment === environment && metadata.refreshedAtMillis <= now()
      && now() - metadata.refreshedAtMillis < RETAIN_MS
      && arkmeSelfPrivacyAuthority.canUseLocalSelfCache(accountScope)
      && epochMatchesAuthority
    // Cold start restores only fixed personal entries without latestPreview and never exposes
    // unverified topic rows or complete=true before the first current-Host verification succeeds.
    const fixedColdEntries = valid
      ? (cached?.sources.send_to_self ?? [])
        .filter(item => item.kind === 'send_to_self' || item.kind === 'default_category')
        .map(stripPersonalTopicPreview)
      : []
    this.snapshot = { sources: fixedColdEntries,
      complete: false, refreshedAtMillis: 0,
      loading: false, error: '' }
    this.visibleSnapshot = this.snapshot
  }
  readonly getSnapshot = () => this.visibleSnapshot
  /** Navigation persistence and selection reconciliation must not treat pending intent as server truth. */
  readonly getConfirmedSnapshot = () => ({ ...this.snapshot, sources: this.withoutArchived(this.snapshot.sources, true) })
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private publish(patch: Partial<SelfTopicDirectorySnapshot> = {}): void {
    this.snapshot = { ...this.snapshot, ...patch }
    this.visibleSnapshot = { ...this.snapshot, sources: this.withoutArchived(this.snapshot.sources) }
    for (const listener of this.listeners) listener()
  }
  private subtreeKeys(sources: readonly ArkmeSourceItem[], roots: Iterable<string>): Set<string> {
    const byRef = new Map(sources.map(source => [source.sourceRef, identity(source)]))
    const children = new Map<string, string[]>()
    for (const source of sources) {
      const parent = source.parentTopicHierarchyKey ?? (source.parentSourceRef && byRef.get(source.parentSourceRef))
      if (parent) children.set(parent, [...children.get(parent) ?? [], identity(source)])
    }
    const hidden = new Set(roots)
    for (const key of hidden) for (const child of children.get(key) ?? []) hidden.add(child)
    return hidden
  }
  private withoutArchived(sources: ArkmeSourceItem[], confirmedOnly = false): ArkmeSourceItem[] {
    if (!this.archiveRemovals.size) return sources
    const roots = [...this.archiveRemovals.values()].filter(entry => !confirmedOnly || entry.confirmed).flatMap(entry => [...entry.keys])
    const hidden = this.subtreeKeys(sources, roots)
    return sources.filter(source => !hidden.has(identity(source)))
  }
  /** An account-scoped optimistic removal. Overlapping trees roll back independently. */
  beginArchive(source: ArkmeSourceItem): ((confirmed: boolean) => void) | undefined {
    const key = identity(source)
    if (this.archiveRemovals.has(key)) return undefined
    const entry = { keys: this.subtreeKeys(this.snapshot.sources, [key]), confirmed: false }
    this.archiveRemovals.set(key, entry)
    this.publish()
    return confirmed => {
      if (this.archiveRemovals.get(key) !== entry) return
      if (confirmed) entry.confirmed = true
      else this.archiveRemovals.delete(key)
      this.publish()
      if (confirmed) this.persist()
    }
  }
  private persist(): void {
    const previous = this.readCache(this.userId)
    this.writeCache({ ...(previous ?? { version: 1, userId: this.userId, directory: 'root', sources: {} }),
      sources: { ...previous?.sources, send_to_self: this.getConfirmedSnapshot().sources.map(stripPersonalTopicPreview) }, updatedAtMillis: this.now(),
      selfTopics: {
        environment: this.environment,
        complete: this.snapshot.complete,
        refreshedAtMillis: this.snapshot.refreshedAtMillis,
        ...(this.verifiedPrivacyEpoch === undefined ? {} : { privacyEpoch: this.verifiedPrivacyEpoch }),
      },
    } satisfies ArkmeNavigationCache)
  }
  ensure(force = false): Promise<void> {
    if (this.signal.aborted) return Promise.resolve()
    if (this.pending) { this.dirty ||= force; return this.pending }
    const accountScope = `${this.environment}:${String(this.userId)}`
    const currentInstanceGeneration = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
    const authorityEpoch = arkmeSelfPrivacyAuthority.currentEpoch(accountScope)
    const verifiedInCurrentInstance = this.verifiedPrivacyInstanceGeneration === currentInstanceGeneration
      && arkmeSelfPrivacyAuthority.canUseLocalSelfCache(accountScope)
      && (authorityEpoch === undefined
        ? this.verifiedPrivacyEpoch === undefined
        : this.verifiedPrivacyEpoch === authorityEpoch)
    if (!force && !this.dirty && this.snapshot.complete && verifiedInCurrentInstance
      && this.now() - this.snapshot.refreshedAtMillis < FRESH_MS) return Promise.resolve()
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
      this.dirty = true
      if (!this.snapshot.complete) {
        this.publish({ loading: false, error: '离线时无法加载主题列表' })
      }
      return Promise.resolve()
    }
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    this.dirty = false
    const controller = new AbortController()
    this.controller = controller
    const current = () => this.controller === controller && !controller.signal.aborted
    // Only a read started after acknowledgement may retire a confirmed removal.
    const acknowledged = [...this.archiveRemovals].filter(([, entry]) => entry.confirmed)
    this.publish({ loading: true, error: '' })
    const errorCode = (error: unknown): string => {
      const record = error as { body?: { code?: string }; code?: string } | undefined
      return record?.body?.code ?? record?.code ?? ''
    }
    const task = async () => {
      let loaded: ArkmeSourceItem[] = []
      let scanForce = force
      try {
        const accountScope = `${this.environment}:${String(this.userId)}`
        let verifiedScanInstanceGeneration: number | undefined
        let verifiedScanEpoch: string | undefined
        for (let scanAttempt = 0; scanAttempt < 3; scanAttempt += 1) {
          let readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
          verifiedScanInstanceGeneration = readPrivacyToken.instanceGeneration
          verifiedScanEpoch = undefined
          loaded = []
          let cursor: string | undefined
          const visited = new Set<string>()
          let restartFromFirstPage = false
          for (let index = 0; index < 100; index++) {
            let page: ArkmeSourceList
            try {
              page = await this.readPage(cursor, controller.signal, scanForce)
            } catch (pageError) {
              if (!current()) return
              const pageCode = errorCode(pageError)
              if (cursor !== undefined && pageCode === 'privacy-snapshot-changed' && scanAttempt + 1 < 3) {
                this.patches.clear()
                this.verifiedPrivacyInstanceGeneration = undefined
                this.verifiedPrivacyEpoch = undefined
                this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
                this.persist()
                scanForce = true
                restartFromFirstPage = true
                break
              }
              throw pageError
            }
            if (!current()) return
            if (page.providerInstanceId !== undefined) {
              const instance = arkmeSelfPrivacyAuthority.observeProviderInstance(page.providerInstanceId)
              if (instance.stale) {
                this.patches.clear()
                this.verifiedPrivacyInstanceGeneration = undefined
                this.verifiedPrivacyEpoch = undefined
                this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
                this.persist()
                if (scanAttempt + 1 < 3) {
                  scanForce = true
                  restartFromFirstPage = true
                  break
                }
                throw Object.assign(new Error('内容正在同步，请稍后重试'), { code: 'privacy-snapshot-changed' })
              }
              if (instance.changed) {
                readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
                verifiedScanInstanceGeneration = readPrivacyToken.instanceGeneration
                this.patches.clear()
                this.verifiedPrivacyInstanceGeneration = undefined
                this.verifiedPrivacyEpoch = undefined
                this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
                this.persist()
                arkmeSelfPrivacyAuthority.notifyWithdrawalListeners(this.userId)
                arkmeCalendarInvalidations.publishAll({ hard: true })
                arkmeUi.topicDirectoryChanged()
                arkmeUi.selfPrivacyChanged()
                if (!current()) return
                if (cursor !== undefined) {
                  if (scanAttempt + 1 < 3) {
                    scanForce = true
                    restartFromFirstPage = true
                    break
                  }
                  throw Object.assign(new Error('内容正在同步，请稍后重试'), { code: 'privacy-snapshot-changed' })
                }
              }
            }
            if (page.selfPrivacyEpoch !== undefined) {
              const verification = arkmeSelfPrivacyAuthority.markNetworkTimelineVerified(
                accountScope,
                page.selfPrivacyEpoch,
                readPrivacyToken,
              )
              if (!verification.accepted) {
                this.patches.clear()
                this.verifiedPrivacyInstanceGeneration = undefined
                this.verifiedPrivacyEpoch = undefined
                this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
                this.persist()
                if (scanAttempt + 1 < 3) {
                  scanForce = true
                  restartFromFirstPage = true
                  break
                }
                throw Object.assign(new Error('内容正在同步，请稍后重试'), { code: 'privacy-snapshot-changed' })
              }
              verifiedScanEpoch = page.selfPrivacyEpoch
              if (verification.epochChanged) {
                // Page 1 itself legitimately advanced hardGeneration; clear stale complete/persisted state immediately
                // before broadcasting withdrawal and continuing pagination on the new epoch.
                readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
                verifiedScanInstanceGeneration = readPrivacyToken.instanceGeneration
                this.patches.clear()
                this.verifiedPrivacyInstanceGeneration = undefined
                this.verifiedPrivacyEpoch = undefined
                this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
                this.persist()
                arkmeSelfPrivacyAuthority.notifyWithdrawalListeners(this.userId)
                arkmeCalendarInvalidations.publishAll({ hard: true })
                arkmeUi.topicDirectoryChanged()
                arkmeUi.selfPrivacyChanged()
                if (!current()) return
                if (cursor !== undefined) {
                  if (scanAttempt + 1 < 3) {
                    scanForce = true
                    restartFromFirstPage = true
                    break
                  }
                  throw Object.assign(new Error('内容正在同步，请稍后重试'), { code: 'privacy-snapshot-changed' })
                }
              }
            } else if (arkmeSelfPrivacyAuthority.hasEstablishedEpoch(accountScope)
              || arkmeSelfPrivacyAuthority.isUnverified(accountScope)) {
              this.patches.clear()
              this.verifiedPrivacyInstanceGeneration = undefined
              this.verifiedPrivacyEpoch = undefined
              this.publish({ sources: [], complete: false, refreshedAtMillis: 0, error: '' })
              this.persist()
              if (scanAttempt + 1 < 3) {
                scanForce = true
                restartFromFirstPage = true
                break
              }
              throw Object.assign(new Error('内容正在同步，请稍后重试'), { code: 'privacy-snapshot-changed' })
            }
            const pageItems = cursor === undefined ? page.items : page.items.filter(item => item.kind === 'topic')
            loaded = mergeSelfTopicSources(loaded, pageItems)
            if (!this.snapshot.complete) this.publish({ sources: mergeSelfTopicSources(loaded, [...this.patches.values()]) })
            if (!page.hasMore) break
            if (!page.nextCursor || visited.has(page.nextCursor) || index === 99) throw Error('主题加载未完成，请重试')
            cursor = page.nextCursor; visited.add(cursor)
          }
          if (!restartFromFirstPage) break
        }
        if (!loaded.some(source => source.kind === 'send_to_self') || !loaded.some(source => source.kind === 'default_category')) {
          throw Error('未找到发给自己或未分类，请重试')
        }
        for (const [key, entry] of acknowledged) if (this.archiveRemovals.get(key) === entry) this.archiveRemovals.delete(key)
        this.raceRetries = 0
        this.verifiedPrivacyInstanceGeneration = verifiedScanInstanceGeneration
        this.verifiedPrivacyEpoch = verifiedScanEpoch
        this.publish({ sources: mergeSelfTopicSources(loaded, [...this.patches.values()]), complete: true, refreshedAtMillis: this.now() })
        this.persist()
      } catch (error) {
        if (!current()) return
        const code = errorCode(error)
        const accountScope = `${this.environment}:${String(this.userId)}`
        if (/privacy|login-required|account-changed|source-invalid|ref-invalid/.test(code)
          || arkmeSelfPrivacyAuthority.isUnverified(accountScope)) {
          this.verifiedPrivacyInstanceGeneration = undefined
          this.verifiedPrivacyEpoch = undefined
          this.publish({ sources: [], complete: false, refreshedAtMillis: 0 }); this.persist()
        }
        if (selfFeedTransientRace(code) && this.listeners.size > 0 && this.raceRetries < 2) {
          this.raceRetries += 1
          this.dirty = true
          this.publish({ error: '' })
          return
        }
        this.raceRetries = 0
        const rawMessage = error instanceof Error ? error.message : String(error)
        this.publish({ error: sanitizeSelfFeedErrorMessage(code, rawMessage) })
      } finally {
        if (current()) {
          this.controller = undefined; this.pending = undefined; this.patches.clear()
          this.publish({ loading: false })
          if (this.dirty && this.listeners.size) this.schedule()
        }
      }
    }
    this.pending = Promise.resolve().then(task)
    return this.pending
  }
  /** Use confirmed mutation results, never guessed count deltas. Preserve them against an older read. */
  upsert(source: ArkmeSourceItem, relatedSources: readonly ArkmeSourceItem[] = []): void {
    if (this.signal.aborted) return
    const next = { ...this.snapshot.sources.find(item => identity(item) === identity(source)), ...source }
    const incoming = [...relatedSources, next]
    if (this.pending) for (const item of incoming) this.patches.set(identity(item), item)
    this.publish({ sources: mergeSelfTopicSources(this.snapshot.sources, incoming) })
    this.persist()
  }
  /** Join older reads, then coalesce mutations into one authoritative background refresh. */
  async refreshAfterMutation(): Promise<void> {
    this.dirty = true
    if (this.pending) await this.pending
    if (this.dirty && !this.signal.aborted) await this.ensure(true)
  }
  invalidate(hard = false): void {
    this.dirty = true
    if (hard) {
      this.raceRetries = 0
      this.verifiedPrivacyInstanceGeneration = undefined
      this.verifiedPrivacyEpoch = undefined
      this.controller?.abort(); this.controller = undefined; this.pending = undefined; this.patches.clear()
      this.publish({ sources: [], complete: false, loading: false, error: '', refreshedAtMillis: 0 }); this.persist()
    }
    if (this.listeners.size) this.schedule()
  }
  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; if (this.listeners.size) void this.ensure(true) }, 250)
  }
  dispose(): void {
    this.lifetime.abort()
    this.controller?.abort(); this.controller = undefined; this.pending = undefined
    this.archiveRemovals.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }
}

const caches = new Map<string, SelfTopicDirectoryCache>()
export function activateSelfTopicDirectoryAccount(account: string): void {
  for (const [key, cache] of caches) {
    if (key === account) continue
    cache.dispose(); caches.delete(key)
  }
}
export function selfTopicDirectory(userId: number, environment: ArkmeEnvironment): SelfTopicDirectoryCache {
  const key = `${environment}:${String(userId)}`
  let cache = caches.get(key)
  if (!cache) { cache = new SelfTopicDirectoryCache(userId, environment); caches.set(key, cache) }
  return cache
}
export function invalidateSelfTopicDirectories(hard = false, userId?: number): void {
  let matchedMounted = false
  for (const cache of caches.values()) {
    if (userId !== undefined && cache.userId !== userId) continue
    matchedMounted = true
    cache.invalidate(hard)
  }
  if (hard && userId === undefined) {
    clearAllNavigationSelfTopicCaches()
  } else if (hard && userId !== undefined && !matchedMounted) {
    const previous = readNavigationCache(userId)
    if (previous !== undefined && (previous.sources.send_to_self !== undefined || previous.selfTopics !== undefined)) {
      const nextSources = { ...previous.sources }
      delete nextSources.send_to_self
      const nextCache: ArkmeNavigationCache = { ...previous, sources: nextSources, updatedAtMillis: Date.now() }
      delete nextCache.selfTopics
      writeNavigationCache(nextCache)
    }
  }
}
export function resetSelfTopicDirectories(): void {
  for (const cache of caches.values()) { cache.dispose() }
  caches.clear()
}
