// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeWorldFeedItem } from '../types.js'
import { ArkmeClientError, createArkmeSdk } from '../sdk/index.js'
import { arkmeAuthStore } from './auth-store.js'
import { invalidateWorldImages } from './world-image-cache.js'

export interface TimelineWorldCardEntry {
  readonly status: 'idle' | 'loading' | 'loaded' | 'unavailable' | 'error'
  readonly item?: ArkmeWorldFeedItem
  readonly errorMessage?: string
  readonly updatedAtMillis: number
}

export interface TimelineWorldCardStoreOptions {
  readRecord?: (recordRef: string, signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>
  now?: () => number
  maxEntries?: number
  maxHeights?: number
  maxQueueSize?: number
  loadedTtlMillis?: number
  unavailableTtlMillis?: number
  maxConcurrency?: number
  debounceMillis?: number
  bindGlobals?: boolean
}

const DEFAULT_MAX_ENTRIES = 128
const DEFAULT_MAX_HEIGHTS = 256
const DEFAULT_MAX_QUEUE_SIZE = 256
const DEFAULT_LOADED_TTL_MILLIS = 5 * 60 * 1000
const DEFAULT_UNAVAILABLE_TTL_MILLIS = 60 * 1000
const DEFAULT_MAX_CONCURRENCY = 3
const DEFAULT_DEBOUNCE_MILLIS = 150

const IDLE_ENTRY: TimelineWorldCardEntry = Object.freeze({ status: 'idle', updatedAtMillis: 0 })

const UNAVAILABLE_CODES = new Set([
  'world-record-unavailable',
  'world-share-unavailable',
  'arkme-code-10004',
  'arkme-code-404',
])

const defaultSdk = createArkmeSdk()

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

function currentAuthAccountKey(): string {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
}

interface QueuedRead {
  recordRef: string
  priority: () => number
  enqueuedOrder: number
}

interface InFlightRead {
  controller: AbortController
  generation: number
}

/**
 * Single-owner, memory-only hydration store for chat timeline World cards.
 * - Never writes World bodies or media to SQLite / localStorage.
 * - Scoped strictly by accountKey; clears entries, heights, queues, and aborts in-flight reads on account switch.
 * - Deduplicates single-flight requests, bounds concurrency, prioritizes viewport-closest cards,
 *   debounces rapid scroll mounts, and immediately evicts withdrawn posts + cached World images.
 */
export class TimelineWorldCardStore {
  private readonly readRecord: (recordRef: string, signal?: AbortSignal) => Promise<ArkmeWorldFeedItem>
  private readonly now: () => number
  private readonly maxEntries: number
  private readonly maxHeights: number
  private readonly maxQueueSize: number
  private readonly loadedTtlMillis: number
  private readonly unavailableTtlMillis: number
  private readonly maxConcurrency: number
  private readonly debounceMillis: number
  private readonly bindGlobals: boolean

  private accountKey = ''
  private generation = 0
  private enqueueSeq = 0

  private readonly entries = new Map<string, TimelineWorldCardEntry>()
  private readonly heights = new Map<string, number>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly consumers = new Map<string, Map<symbol, () => number>>()
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly queue = new Map<string, QueuedRead>()
  private readonly inFlight = new Map<string, InFlightRead>()

  private globalsBound = false
  private unsubscribeAuth: (() => void) | undefined
  private onPublicationsChanged: (() => void) | undefined

  constructor(options: TimelineWorldCardStoreOptions = {}) {
    this.readRecord = options.readRecord ?? ((ref, signal) => defaultSdk.readWorldRecord(ref, signal))
    this.now = options.now ?? (() => Date.now())
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES)
    this.maxHeights = Math.max(1, options.maxHeights ?? DEFAULT_MAX_HEIGHTS)
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE)
    this.loadedTtlMillis = Math.max(0, options.loadedTtlMillis ?? DEFAULT_LOADED_TTL_MILLIS)
    this.unavailableTtlMillis = Math.max(0, options.unavailableTtlMillis ?? DEFAULT_UNAVAILABLE_TTL_MILLIS)
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
    this.debounceMillis = Math.max(0, options.debounceMillis ?? DEFAULT_DEBOUNCE_MILLIS)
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

  private resetScope(nextAccountKey: string): void {
    this.generation += 1
    this.accountKey = nextAccountKey
    for (const timer of this.debounceTimers.values()) clearTimeout(timer)
    this.debounceTimers.clear()
    this.queue.clear()
    for (const active of this.inFlight.values()) active.controller.abort()
    this.inFlight.clear()
    this.entries.clear()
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
    this.clearDebounce(recordRef)
    if (this.inFlight.has(recordRef)) return
    this.enqueue(recordRef)
  }

  recordLoaded(accountKey: string, recordRef: string, item: ArkmeWorldFeedItem): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    this.touchEntry(recordRef, { status: 'loaded', item, updatedAtMillis: this.now() })
    this.notify(recordRef)
  }

  markUnavailable(accountKey: string, recordRef: string): void {
    if (!this.ensureAccountScope(accountKey) || !recordRef) return
    const previous = this.entries.get(recordRef)
    const mediaRefs = collectWorldItemMediaRefs(previous?.item)
    if (mediaRefs.length > 0) invalidateWorldImages(mediaRefs)
    this.clearDebounce(recordRef)
    this.queue.delete(recordRef)
    const active = this.inFlight.get(recordRef)
    if (active) {
      active.controller.abort()
      this.inFlight.delete(recordRef)
    }
    this.touchEntry(recordRef, { status: 'unavailable', updatedAtMillis: this.now() })
    this.notify(recordRef)
    if (active) this.pump()
  }

  invalidateAll(): void {
    if (this.accountKey === '') return
    this.generation += 1
    for (const timer of this.debounceTimers.values()) clearTimeout(timer)
    this.debounceTimers.clear()
    this.queue.clear()
    for (const active of this.inFlight.values()) active.controller.abort()
    this.inFlight.clear()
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
      this.maybeScheduleFetch(ref, true)
    }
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
      timers: this.debounceTimers.size,
      consumers: this.consumers.size,
      listeners: this.listeners.size,
    }
  }

  private clearDebounce(recordRef: string): void {
    const timer = this.debounceTimers.get(recordRef)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.debounceTimers.delete(recordRef)
    }
  }

  private cancelPendingIfUnused(recordRef: string): void {
    if (this.consumers.has(recordRef)) return
    this.clearDebounce(recordRef)
    this.queue.delete(recordRef)
    const active = this.inFlight.get(recordRef)
    if (active) {
      active.controller.abort()
      this.inFlight.delete(recordRef)
    }
    const current = this.entries.get(recordRef)
    if (current?.status === 'loading') {
      this.entries.delete(recordRef)
    }
    if (active) this.pump()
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
    if (this.inFlight.has(recordRef) || this.queue.has(recordRef)) return
    if (!existing) {
      this.touchEntry(recordRef, { status: 'loading', updatedAtMillis: now })
      this.notify(recordRef)
    }
    if (immediate || this.debounceMillis === 0) {
      this.clearDebounce(recordRef)
      this.enqueue(recordRef)
      return
    }
    if (this.debounceTimers.has(recordRef)) return
    const generation = this.generation
    const timer = setTimeout(() => {
      this.debounceTimers.delete(recordRef)
      if (generation !== this.generation) return
      if (!this.consumers.has(recordRef)) {
        const cur = this.entries.get(recordRef)
        if (cur?.status === 'loading') this.entries.delete(recordRef)
        return
      }
      this.enqueue(recordRef)
    }, this.debounceMillis)
    this.debounceTimers.set(recordRef, timer)
  }

  private enqueue(recordRef: string): void {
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
    this.pump()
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

  private pump(): void {
    while (this.inFlight.size < this.maxConcurrency && this.queue.size > 0) {
      let best: QueuedRead | undefined
      let bestPriority = Number.POSITIVE_INFINITY
      for (const candidate of this.queue.values()) {
        const p = candidate.priority()
        if (
          best === undefined
          || p < bestPriority
          || (p === bestPriority && candidate.enqueuedOrder < best.enqueuedOrder)
        ) {
          best = candidate
          bestPriority = p
        }
      }
      if (!best) break
      this.queue.delete(best.recordRef)
      this.startFetch(best.recordRef)
    }
  }

  private startFetch(recordRef: string): void {
    const generation = this.generation
    const controller = new AbortController()
    this.inFlight.set(recordRef, { controller, generation })

    void this.readRecord(recordRef, controller.signal)
      .then(item => {
        if (controller.signal.aborted || generation !== this.generation) return
        this.inFlight.delete(recordRef)
        this.touchEntry(recordRef, { status: 'loaded', item, updatedAtMillis: this.now() })
        this.notify(recordRef)
        this.pump()
      })
      .catch(error => {
        if (controller.signal.aborted || generation !== this.generation) return
        this.inFlight.delete(recordRef)
        const previous = this.entries.get(recordRef)
        if (isWorldRecordUnavailableError(error)) {
          const mediaRefs = collectWorldItemMediaRefs(previous?.item)
          if (mediaRefs.length > 0) invalidateWorldImages(mediaRefs)
          this.touchEntry(recordRef, { status: 'unavailable', updatedAtMillis: this.now() })
          this.notify(recordRef)
        } else if (previous?.status === 'loaded' && previous.item !== undefined) {
          // Stale-while-revalidate transient transport failure: keep previously valid card without wiping it.
          this.touchEntry(recordRef, { ...previous, updatedAtMillis: this.now() })
          this.notify(recordRef)
        } else {
          const message = error instanceof Error && error.message.trim() !== '' ? error.message : '加载失败'
          this.touchEntry(recordRef, { status: 'error', errorMessage: message, updatedAtMillis: this.now() })
          this.notify(recordRef)
        }
        this.pump()
      })
  }
}

export const timelineWorldCardStore = new TimelineWorldCardStore()
