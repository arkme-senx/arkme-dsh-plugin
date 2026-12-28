// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeWorldFeedItem } from '../types.js'
import { ArkmeClientError, callArkme } from '../sdk/index.js'
import { arkmeAuthStore } from './auth-store.js'
import { invalidateWorldImages } from './world-image-cache.js'

export interface TimelineWorldCardEntry {
  readonly status: 'idle' | 'loading' | 'loaded' | 'unavailable' | 'error'
  readonly item?: ArkmeWorldFeedItem
  readonly errorMessage?: string
  readonly updatedAtMillis: number
}

export interface TimelineWorldCardStoreOptions {
  /** Single-record reader override (used by unit tests or as fallback when batch preview is unsupported). */
  readRecord?: (recordRef: string, signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>
  /** Batch reader override returning 1:1 items (`null` means authoritatively unavailable/withdrawn). */
  readRecordsBatch?: (recordRefs: string[], signal?: AbortSignal) => Promise<(ArkmeWorldFeedItem | null)[]>
  now?: () => number
  maxEntries?: number
  maxHeights?: number
  maxQueueSize?: number
  loadedTtlMillis?: number
  unavailableTtlMillis?: number
  maxConcurrency?: number
  batchSize?: number
  debounceMillis?: number
  requestTimeoutMillis?: number
  bindGlobals?: boolean
}

const DEFAULT_MAX_ENTRIES = 128
const DEFAULT_MAX_HEIGHTS = 256
const DEFAULT_MAX_QUEUE_SIZE = 256
const DEFAULT_LOADED_TTL_MILLIS = 5 * 60 * 1000
const DEFAULT_UNAVAILABLE_TTL_MILLIS = 60 * 1000
const DEFAULT_MAX_CONCURRENCY = 3
const DEFAULT_BATCH_SIZE = 8
const MAX_BATCH_SIZE = 12
const DEFAULT_DEBOUNCE_MILLIS = 50
const DEFAULT_REQUEST_TIMEOUT_MILLIS = 15_000

const IDLE_ENTRY: TimelineWorldCardEntry = Object.freeze({ status: 'idle', updatedAtMillis: 0 })

const UNAVAILABLE_CODES = new Set([
  'world-record-unavailable',
  'world-share-unavailable',
  'arkme-code-10004',
  'arkme-code-404',
])

const TIMEOUT_ERROR_MESSAGE = '加载超时，请重试'

/** Collect all post-owned sealed media refs (excluding shared author avatars) for revocation cleanup. */
export function collectWorldItemMediaRefs(item: ArkmeWorldFeedItem | undefined): string[] {
  if (!item) return []
  const refs: string[] = [...item.imageRefs]
  if (item.videoPreviews) {
    for (const preview of item.videoPreviews) {
      if (preview.previewRef) refs.push(preview.previewRef)
    }
  }
  if (item.musicPublication?.coverRef) refs.push(item.musicPublication.coverRef)
  if (item.videoPublication?.coverRef) refs.push(item.videoPublication.coverRef)
  if (item.extensionPublication?.previewBundle?.posterImageRef) refs.push(item.extensionPublication.previewBundle.posterImageRef)
  return refs
}

/** Distinguish authoritative post withdrawal / 404 from transient network or timeout failures. */
export function isWorldRecordUnavailableError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) {
    const code = (error.body as { code?: unknown } | null | undefined)?.code
    return typeof code === 'string' && UNAVAILABLE_CODES.has(code)
  }
  if (error && typeof error === 'object') {
    const body = (error as { body?: unknown }).body
    if (body && typeof body === 'object') {
      const code = (body as { code?: unknown }).code
      if (typeof code === 'string' && UNAVAILABLE_CODES.has(code)) return true
      return false
    }
    const directCode = (error as { code?: unknown }).code
    if (typeof directCode === 'string' && UNAVAILABLE_CODES.has(directCode)) return true
  }
  if (error instanceof Error && error.name !== 'AbortError') {
    const msg = error.message
    if (/已取消公开|已不可查看|已不可用|不再公开/.test(msg)) return true
  }
  return false
}

function isBatchUnsupportedError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) {
    const code = (error.body as { code?: unknown } | null | undefined)?.code
    return code === 'operation-unknown'
  }
  if (error && typeof error === 'object') {
    const body = (error as { body?: unknown }).body
    if (body && typeof body === 'object' && (body as { code?: unknown }).code === 'operation-unknown') return true
    if ((error as { code?: unknown }).code === 'operation-unknown') return true
  }
  return false
}

function currentAuthAccountKey(): string {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
}

interface QueuedRead {
  recordRef: string
  priority: () => number
  enqueuedOrder: number
}

interface InFlightBatch {
  refs: Set<string>
  refVersions: Map<string, number>
  controller: AbortController
  generation: number
  timeoutId?: ReturnType<typeof setTimeout> | undefined
  timedOut: boolean
  settled: boolean
}

function mergeHydratedWorldItem(previous: ArkmeWorldFeedItem | undefined, next: ArkmeWorldFeedItem): ArkmeWorldFeedItem {
  if (
    next.extendCountKnown === false
    && previous !== undefined
    && previous.extendCountKnown !== false
    && previous.extendCount > 0
  ) {
    return {
      ...next,
      extendCount: previous.extendCount,
      extendCountKnown: true,
    }
  }
  return next
}

/**
 * Single-owner, memory-only hydration store for chat timeline World cards.
 * - Never writes World bodies or media to SQLite / localStorage.
 * - Scoped strictly by accountKey; clears entries, heights, queues, and aborts in-flight reads on account switch.
 * - Coalesces visible cards via a single shared flush timer, ranks by live viewport distance,
 *   batches up to 8 cards into one `world.record.previews` call (with single-read fallback for older Hosts),
 *   enforces bounded timeouts and concurrency, and immediately evicts withdrawn posts + cached World images.
 */
export class TimelineWorldCardStore {
  private readonly readRecord: (recordRef: string, signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>
  private readonly readRecordsBatch: ((recordRefs: string[], signal?: AbortSignal) => Promise<(ArkmeWorldFeedItem | null)[]>) | undefined
  private readonly now: () => number
  private readonly maxEntries: number
  private readonly maxHeights: number
  private readonly maxQueueSize: number
  private readonly loadedTtlMillis: number
  private readonly unavailableTtlMillis: number
  private readonly maxConcurrency: number
  private readonly batchSize: number
  private readonly debounceMillis: number
  private readonly requestTimeoutMillis: number
  private readonly bindGlobals: boolean

  private accountKey = ''
  private generation = 0
  private enqueueSeq = 0
  private batchUnsupported = false

  private readonly entries = new Map<string, TimelineWorldCardEntry>()
  private readonly refVersions = new Map<string, number>()
  private readonly heights = new Map<string, number>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly consumers = new Map<string, Map<symbol, () => number>>()
  private readonly queue = new Map<string, QueuedRead>()
  private readonly inFlight = new Map<string, InFlightBatch>()
  private readonly activeBatches = new Set<InFlightBatch>()
  private flushTimer: ReturnType<typeof setTimeout> | undefined

  private globalsBound = false
  private unsubscribeAuth: (() => void) | undefined
  private onPublicationsChanged: (() => void) | undefined

  constructor(options: TimelineWorldCardStoreOptions = {}) {
    this.readRecord = options.readRecord ?? ((recordRef, signal) =>
      callArkme<ArkmeWorldFeedItem>('world.record.read', { recordRef }, signal))
    // When a caller injects only `readRecord` (e.g. unit tests), run in single-record mode
    // unless `readRecordsBatch` is also provided. Default production transport uses batch previews.
    this.readRecordsBatch = options.readRecordsBatch !== undefined
      ? options.readRecordsBatch
      : options.readRecord !== undefined
        ? undefined
        : ((recordRefs, signal) =>
          callArkme<(ArkmeWorldFeedItem | null)[]>('world.record.previews', { recordRefs }, signal))
    this.now = options.now ?? (() => Date.now())
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES)
    this.maxHeights = Math.max(1, options.maxHeights ?? DEFAULT_MAX_HEIGHTS)
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE)
    this.loadedTtlMillis = Math.max(0, options.loadedTtlMillis ?? DEFAULT_LOADED_TTL_MILLIS)
    this.unavailableTtlMillis = Math.max(0, options.unavailableTtlMillis ?? DEFAULT_UNAVAILABLE_TTL_MILLIS)
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
    this.batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE))
    this.debounceMillis = Math.max(0, options.debounceMillis ?? DEFAULT_DEBOUNCE_MILLIS)
    this.requestTimeoutMillis = Math.max(0, options.requestTimeoutMillis ?? DEFAULT_REQUEST_TIMEOUT_MILLIS)
    this.bindGlobals = options.bindGlobals ?? true
  }

  private ensureAccountScope(accountKey: string): boolean {
    if (!accountKey) {
      if (this.accountKey !== '') this.resetScope('')
      return false
    }
    if (this.accountKey !== accountKey) {
      this.resetScope(accountKey)
    }
    return true
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
  }

  private abortAllInFlight(): void {
    for (const batch of this.activeBatches) {
      batch.settled = true
      if (batch.timeoutId !== undefined) clearTimeout(batch.timeoutId)
      batch.controller.abort()
    }
    this.activeBatches.clear()
    this.inFlight.clear()
  }

  private resetScope(nextAccountKey: string): void {
    this.generation += 1
    this.accountKey = nextAccountKey
    this.clearFlushTimer()
    this.queue.clear()
    this.abortAllInFlight()
    this.entries.clear()
    this.refVersions.clear()
    this.heights.clear()
    this.notifyAll()
  }

  private maybeBindGlobals(): void {
    if (!this.bindGlobals || this.globalsBound) return
    this.globalsBound = true
    this.unsubscribeAuth = arkmeAuthStore.subscribe(() => {
      const next = currentAuthAccountKey()
      if (next !== this.accountKey) this.resetScope(next)
    })
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const handler = () => { this.invalidateAll() }
      this.onPublicationsChanged = handler
      window.addEventListener('arkme-world-publications-changed', handler)
      window.addEventListener('arkme-reaction-policy-changed', handler)
    }
  }

  private maybeUnbindGlobals(): void {
    if (!this.globalsBound) return
    if (this.listeners.size > 0 || this.consumers.size > 0 || this.entries.size > 0 || this.heights.size > 0) return
    this.unbindGlobals()
  }

  private unbindGlobals(): void {
    if (!this.globalsBound) return
    this.globalsBound = false
    this.unsubscribeAuth?.()
    this.unsubscribeAuth = undefined
    if (this.onPublicationsChanged && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('arkme-world-publications-changed', this.onPublicationsChanged)
      window.removeEventListener('arkme-reaction-policy-changed', this.onPublicationsChanged)
    }
    this.onPublicationsChanged = undefined
  }

  private touchEntry(recordRef: string, entry: TimelineWorldCardEntry): void {
    if (this.entries.has(recordRef)) this.entries.delete(recordRef)
    this.entries.set(recordRef, entry)
    this.trimEntries(recordRef)
  }

  private trimEntries(protectedRef?: string): void {
    while (this.entries.size > this.maxEntries) {
      let evictedKey: string | undefined
      for (const candidate of this.entries.keys()) {
        if (candidate !== protectedRef && !this.consumers.has(candidate) && !this.inFlight.has(candidate)) {
          evictedKey = candidate
          break
        }
      }
      if (evictedKey === undefined) break
      this.entries.delete(evictedKey)
      this.refVersions.delete(evictedKey)
    }
  }

  private notify(recordRef: string): void {
    const subs = this.listeners.get(recordRef)
    if (!subs) return
    for (const listener of [...subs]) listener()
  }

  private notifyAll(): void {
    for (const subs of [...this.listeners.values()]) {
      for (const listener of [...subs]) listener()
    }
  }

  getSnapshot(accountKey: string, recordRef: string): TimelineWorldCardEntry {
    if (!accountKey || this.accountKey !== accountKey) return IDLE_ENTRY
    return this.entries.get(recordRef) ?? IDLE_ENTRY
  }

  subscribe(accountKey: string, recordRef: string, listener: () => void): () => void {
    this.maybeBindGlobals()
    if (accountKey && this.accountKey === '') this.accountKey = accountKey
    let set = this.listeners.get(recordRef)
    if (!set) {
      set = new Set()
      this.listeners.set(recordRef, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(recordRef)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(recordRef)
      this.maybeUnbindGlobals()
    }
  }

  getMeasuredHeight(accountKey: string, recordRef: string): number | undefined {
    if (!accountKey || this.accountKey !== accountKey) return undefined
    return this.heights.get(recordRef)
  }

  recordMeasuredHeight(accountKey: string, recordRef: string, height: number): void {
    if (!this.ensureAccountScope(accountKey)) return
    const rounded = Math.round(height)
    if (!Number.isFinite(rounded) || rounded < 40 || rounded > 1200) return
    if (this.heights.has(recordRef)) this.heights.delete(recordRef)
    this.heights.set(recordRef, rounded)
    while (this.heights.size > this.maxHeights) {
      const oldest = this.heights.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.heights.delete(oldest)
    }
  }

  retain(
    accountKey: string,
    recordRef: string,
    options: { priority?: () => number; immediate?: boolean } = {},
  ): () => void {
    this.maybeBindGlobals()
    if (!this.ensureAccountScope(accountKey) || !recordRef) {
      return () => { this.maybeUnbindGlobals() }
    }
    const token = Symbol('timeline-world-card-consumer')
    const priority = options.priority ?? (() => 0)
    let map = this.consumers.get(recordRef)
    if (!map) {
      map = new Map()
      this.consumers.set(recordRef, map)
    }
    map.set(token, priority)
    this.maybeScheduleFetch(recordRef, options.immediate === true)

    return () => {
      const current = this.consumers.get(recordRef)
      if (current) {
        current.delete(token)
        if (current.size === 0) {
          this.consumers.delete(recordRef)
          this.cancelPendingIfUnused(recordRef)
          this.trimEntries()
        }
      }
      this.maybeUnbindGlobals()
    }
  }

  retry(accountKey: string, recordRef: string): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    const existing = this.entries.get(recordRef)
    if (existing?.status === 'unavailable' || existing?.status === 'error') {
      this.entries.delete(recordRef)
    }
    if (this.inFlight.has(recordRef)) return
    this.enqueue(recordRef, true)
  }

  recordLoaded(accountKey: string, recordRef: string, item: ArkmeWorldFeedItem): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    this.bumpRefVersion(recordRef)
    this.queue.delete(recordRef)
    const freedBatch = this.detachFromInFlight(recordRef)
    const previous = this.entries.get(recordRef)?.item
    const merged = mergeHydratedWorldItem(previous, item)
    this.touchEntry(recordRef, { status: 'loaded', item: merged, updatedAtMillis: this.now() })
    this.notify(recordRef)
    if (freedBatch) this.pump()
  }

  /**
   * Authoritatively re-fetch a single timeline World card (e.g. after replying or closing detail)
   * while keeping existing loaded content visible (stale-while-revalidate, zero skeleton flash)
   * and fencing out older in-flight responses via per-ref version tokens.
   */
  revalidate(accountKey: string, recordRef: string): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    const existing = this.entries.get(recordRef)
    if (!this.consumers.has(recordRef) && existing === undefined) return
    if (existing?.status === 'unavailable' && this.now() - existing.updatedAtMillis < this.unavailableTtlMillis) {
      return
    }
    this.bumpRefVersion(recordRef)
    this.queue.delete(recordRef)
    const freedBatch = this.detachFromInFlight(recordRef)
    if (existing?.status === 'loaded') {
      this.touchEntry(recordRef, { ...existing, updatedAtMillis: 0 })
    } else if (existing?.status === 'unavailable' || existing?.status === 'error') {
      this.entries.delete(recordRef)
    }
    this.enqueue(recordRef, true)
    if (freedBatch) this.pump()
  }

  private detachFromInFlight(recordRef: string): boolean {
    const batch = this.inFlight.get(recordRef)
    if (!batch) return false
    this.inFlight.delete(recordRef)
    batch.refs.delete(recordRef)
    if (batch.refs.size === 0) {
      batch.settled = true
      if (batch.timeoutId !== undefined) clearTimeout(batch.timeoutId)
      batch.controller.abort()
      this.activeBatches.delete(batch)
      return true
    }
    return false
  }

  private isCurrentRefVersion(batch: InFlightBatch, recordRef: string): boolean {
    return (this.refVersions.get(recordRef) ?? 0) === (batch.refVersions.get(recordRef) ?? 0)
  }

  private bumpRefVersion(recordRef: string): number {
    const next = (this.refVersions.get(recordRef) ?? 0) + 1
    this.refVersions.set(recordRef, next)
    return next
  }

  markUnavailable(accountKey: string, recordRef: string): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    const previous = this.entries.get(recordRef)
    const mediaRefs = collectWorldItemMediaRefs(previous?.item)
    if (mediaRefs.length > 0) invalidateWorldImages(mediaRefs)
    this.queue.delete(recordRef)
    const batch = this.inFlight.get(recordRef)
    let freedBatch = false
    if (batch) {
      this.inFlight.delete(recordRef)
      batch.refs.delete(recordRef)
      if (batch.refs.size === 0) {
        batch.settled = true
        if (batch.timeoutId !== undefined) clearTimeout(batch.timeoutId)
        batch.controller.abort()
        this.activeBatches.delete(batch)
        freedBatch = true
      }
    }
    this.touchEntry(recordRef, { status: 'unavailable', updatedAtMillis: this.now() })
    this.notify(recordRef)
    if (freedBatch) this.pump()
  }

  invalidateAll(): void {
    if (this.accountKey === '') return
    this.generation += 1
    this.clearFlushTimer()
    this.queue.clear()
    this.abortAllInFlight()
    const affected: string[] = []
    for (const [ref, entry] of [...this.entries.entries()]) {
      if (!this.consumers.has(ref) || entry.status !== 'loaded') {
        this.entries.delete(ref)
        affected.push(ref)
      } else {
        this.entries.set(ref, { ...entry, updatedAtMillis: 0 })
        affected.push(ref)
      }
    }
    for (const ref of affected) this.notify(ref)
    for (const ref of this.consumers.keys()) {
      this.maybeScheduleFetch(ref, false)
    }
    if (this.queue.size > 0 && this.flushTimer === undefined) this.pump()
    this.maybeUnbindGlobals()
  }

  clear(): void {
    this.resetScope('')
  }

  dispose(): void {
    this.resetScope('')
    this.listeners.clear()
    this.consumers.clear()
    this.unbindGlobals()
  }

  /** Diagnostic snapshot for unit tests verifying bounded resource invariants. */
  stats(): {
    accountKey: string
    entries: number
    heights: number
    queued: number
    inFlight: number
    timers: number
    consumers: number
    listeners: number
  } {
    return {
      accountKey: this.accountKey,
      entries: this.entries.size,
      heights: this.heights.size,
      queued: this.queue.size,
      inFlight: this.inFlight.size,
      timers: this.flushTimer !== undefined ? 1 : 0,
      consumers: this.consumers.size,
      listeners: this.listeners.size,
    }
  }

  private cancelPendingIfUnused(recordRef: string): void {
    if (this.consumers.has(recordRef)) return
    this.queue.delete(recordRef)
    if (this.queue.size === 0) this.clearFlushTimer()
    const batch = this.inFlight.get(recordRef)
    let freedBatch = false
    if (batch) {
      const stillObserved = [...batch.refs].some(ref => this.consumers.has(ref))
      if (!stillObserved) {
        batch.settled = true
        if (batch.timeoutId !== undefined) clearTimeout(batch.timeoutId)
        batch.controller.abort()
        this.activeBatches.delete(batch)
        for (const ref of batch.refs) {
          this.inFlight.delete(ref)
          const entry = this.entries.get(ref)
          if (entry?.status === 'loading') this.entries.delete(ref)
        }
        batch.refs.clear()
        freedBatch = true
      }
    }
    const current = this.entries.get(recordRef)
    if (current?.status === 'loading' && !this.inFlight.has(recordRef)) {
      this.entries.delete(recordRef)
    }
    if (freedBatch) this.pump()
  }

  private computePriority(recordRef: string): number {
    const map = this.consumers.get(recordRef)
    if (!map || map.size === 0) return Number.POSITIVE_INFINITY
    let best = Number.POSITIVE_INFINITY
    for (const fn of map.values()) {
      try {
        const value = fn()
        if (Number.isFinite(value) && value < best) best = value
      } catch { /* ignore detached DOM measurements */ }
    }
    return best
  }

  private maybeScheduleFetch(recordRef: string, immediate: boolean): void {
    const now = this.now()
    const existing = this.entries.get(recordRef)
    if (existing) {
      if (existing.status === 'loaded' && now - existing.updatedAtMillis < this.loadedTtlMillis) return
      if (existing.status === 'unavailable' && now - existing.updatedAtMillis < this.unavailableTtlMillis) return
    }
    if (this.inFlight.has(recordRef)) return
    if (this.queue.has(recordRef)) {
      if (immediate) this.pump()
      return
    }
    this.enqueue(recordRef, immediate)
  }

  private enqueue(recordRef: string, immediate: boolean): void {
    if (this.inFlight.has(recordRef)) return
    const existing = this.entries.get(recordRef)
    if (!existing || existing.status === 'idle' || existing.status === 'error') {
      this.touchEntry(recordRef, { status: 'loading', updatedAtMillis: this.now() })
      this.notify(recordRef)
    }
    this.queue.set(recordRef, {
      recordRef,
      priority: () => this.computePriority(recordRef),
      enqueuedOrder: ++this.enqueueSeq,
    })
    this.enforceQueueBound()
    if (immediate || this.debounceMillis === 0) {
      this.clearFlushTimer()
      this.pump()
      return
    }
    this.scheduleFlush()
  }

  /** Single shared flush timer so all cards mounting together are ranked by live viewport distance before dispatch. */
  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return
    const generation = this.generation
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      if (generation !== this.generation) return
      this.pump()
    }, this.debounceMillis)
  }

  private enforceQueueBound(): void {
    if (this.queue.size <= this.maxQueueSize) return
    const ranked = [...this.queue.values()].sort((left, right) => {
      const lp = left.priority()
      const rp = right.priority()
      if (lp !== rp) return lp - rp
      return left.enqueuedOrder - right.enqueuedOrder
    })
    for (const drop of ranked.slice(this.maxQueueSize)) {
      this.queue.delete(drop.recordRef)
      const current = this.entries.get(drop.recordRef)
      if (current?.status === 'loading') {
        this.entries.delete(drop.recordRef)
        this.notify(drop.recordRef)
      }
    }
  }

  private useBatchMode(): boolean {
    return !this.batchUnsupported && this.readRecordsBatch !== undefined
  }

  private popRankedRefs(limit: number): string[] {
    if (this.queue.size === 0 || limit <= 0) return []
    const ranked = [...this.queue.values()]
      .map(item => ({ item, priority: item.priority() }))
      .sort((left, right) => {
        if (left.priority !== right.priority) return left.priority - right.priority
        return left.item.enqueuedOrder - right.item.enqueuedOrder
      })
    const picked: string[] = []
    for (const { item } of ranked) {
      if (picked.length >= limit) break
      this.queue.delete(item.recordRef)
      picked.push(item.recordRef)
    }
    return picked
  }

  private pump(): void {
    if (this.queue.size === 0) return
    if (this.useBatchMode()) {
      const maxBatches = Math.min(this.maxConcurrency, 2)
      while (this.activeBatches.size < maxBatches && this.queue.size > 0) {
        const refs = this.popRankedRefs(this.batchSize)
        if (refs.length === 0) break
        this.startBatchFetch(refs)
      }
      return
    }
    while (this.activeBatches.size < this.maxConcurrency && this.queue.size > 0) {
      const refs = this.popRankedRefs(1)
      if (refs.length === 0) break
      this.startSingleFetch(refs[0]!)
    }
  }

  private createBatch(refs: readonly string[]): InFlightBatch {
    const controller = new AbortController()
    const refVersions = new Map<string, number>()
    for (const ref of refs) refVersions.set(ref, this.refVersions.get(ref) ?? 0)
    const batch: InFlightBatch = {
      refs: new Set(refs),
      refVersions,
      controller,
      generation: this.generation,
      timedOut: false,
      settled: false,
    }
    if (this.requestTimeoutMillis > 0) {
      batch.timeoutId = setTimeout(() => {
        if (batch.settled || batch.generation !== this.generation) return
        batch.settled = true
        batch.timedOut = true
        controller.abort()
        this.finishBatch(batch)
        for (const ref of batch.refs) {
          if (!this.isCurrentRefVersion(batch, ref)) continue
          this.applyTransientFailure(ref, TIMEOUT_ERROR_MESSAGE)
        }
        batch.refs.clear()
        this.pump()
      }, this.requestTimeoutMillis)
    }
    this.activeBatches.add(batch)
    for (const ref of refs) this.inFlight.set(ref, batch)
    return batch
  }

  private finishBatch(batch: InFlightBatch): void {
    if (batch.timeoutId !== undefined) {
      clearTimeout(batch.timeoutId)
      batch.timeoutId = undefined
    }
    this.activeBatches.delete(batch)
    for (const ref of batch.refs) {
      if (this.inFlight.get(ref) === batch) this.inFlight.delete(ref)
    }
  }

  private applyTransientFailure(recordRef: string, message: string): void {
    const previous = this.entries.get(recordRef)
    if (previous?.status === 'loaded' && previous.item !== undefined) {
      // Stale-while-revalidate transient transport failure: keep previously valid card without wiping it.
      this.touchEntry(recordRef, { ...previous, updatedAtMillis: this.now() })
      this.notify(recordRef)
      return
    }
    this.touchEntry(recordRef, { status: 'error', errorMessage: message, updatedAtMillis: this.now() })
    this.notify(recordRef)
  }

  private applyUnavailable(recordRef: string): void {
    const previous = this.entries.get(recordRef)
    const mediaRefs = collectWorldItemMediaRefs(previous?.item)
    if (mediaRefs.length > 0) invalidateWorldImages(mediaRefs)
    this.touchEntry(recordRef, { status: 'unavailable', updatedAtMillis: this.now() })
    this.notify(recordRef)
  }

  private startBatchFetch(batchRefs: string[]): void {
    const readBatch = this.readRecordsBatch
    if (!readBatch) {
      for (const ref of batchRefs) this.startSingleFetch(ref)
      return
    }
    const batch = this.createBatch(batchRefs)
    const { controller, generation } = batch

    void readBatch([...batchRefs], controller.signal)
      .then(items => {
        if (batch.settled || generation !== this.generation || controller.signal.aborted) return
        batch.settled = true
        this.finishBatch(batch)
        if (!Array.isArray(items) || items.length !== batchRefs.length) {
          for (const ref of batch.refs) {
            if (!this.isCurrentRefVersion(batch, ref)) continue
            this.applyTransientFailure(ref, '加载失败')
          }
          this.pump()
          return
        }
        const now = this.now()
        for (let i = 0; i < batchRefs.length; i++) {
          const ref = batchRefs[i]!
          if (!batch.refs.has(ref)) continue
          if (!this.isCurrentRefVersion(batch, ref)) continue
          const item = items[i]
          if (item === null || item === undefined) {
            this.applyUnavailable(ref)
          } else {
            const merged = mergeHydratedWorldItem(this.entries.get(ref)?.item, item)
            this.touchEntry(ref, { status: 'loaded', item: merged, updatedAtMillis: now })
            this.notify(ref)
          }
        }
        this.pump()
      })
      .catch(error => {
        if (batch.settled || generation !== this.generation || controller.signal.aborted) return
        batch.settled = true
        this.finishBatch(batch)
        if (isBatchUnsupportedError(error)) {
          this.batchUnsupported = true
          for (const ref of batch.refs) {
            if (!this.inFlight.has(ref)) {
              this.queue.set(ref, {
                recordRef: ref,
                priority: () => this.computePriority(ref),
                enqueuedOrder: ++this.enqueueSeq,
              })
            }
          }
          this.enforceQueueBound()
          this.pump()
          return
        }
        const message = error instanceof Error && error.message.trim() !== '' ? error.message : '加载失败'
        for (const ref of batch.refs) {
          if (!this.isCurrentRefVersion(batch, ref)) continue
          this.applyTransientFailure(ref, message)
        }
        this.pump()
      })
  }

  private startSingleFetch(recordRef: string): void {
    const batch = this.createBatch([recordRef])
    const { controller, generation } = batch

    void this.readRecord(recordRef, controller.signal)
      .then(item => {
        if (batch.settled || generation !== this.generation || controller.signal.aborted) return
        batch.settled = true
        this.finishBatch(batch)
        if (!batch.refs.has(recordRef) || !this.isCurrentRefVersion(batch, recordRef)) {
          this.pump()
          return
        }
        const merged = mergeHydratedWorldItem(this.entries.get(recordRef)?.item, item)
        this.touchEntry(recordRef, { status: 'loaded', item: merged, updatedAtMillis: this.now() })
        this.notify(recordRef)
        this.pump()
      })
      .catch(error => {
        if (batch.settled || generation !== this.generation || controller.signal.aborted) return
        batch.settled = true
        this.finishBatch(batch)
        if (!batch.refs.has(recordRef) || !this.isCurrentRefVersion(batch, recordRef)) {
          this.pump()
          return
        }
        if (isWorldRecordUnavailableError(error)) {
          this.applyUnavailable(recordRef)
        } else {
          const message = error instanceof Error && error.message.trim() !== '' ? error.message : '加载失败'
          this.applyTransientFailure(recordRef, message)
        }
        this.pump()
      })
  }
}

export const timelineWorldCardStore = new TimelineWorldCardStore()
