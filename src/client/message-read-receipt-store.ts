// PARITY_SPEC: docs/feature-parity/team-group-read-receipts.md
import type {
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptSummary,
  ArkmeMessageReadReceiptSummaryList,
} from '../types.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS } from '../types.js'
import { callArkme } from './api.js'

const SUMMARY_DEBOUNCE_MS = 180
const SUMMARY_POLL_MS = 15_000
const SUMMARY_MAX_POLL_MS = 60_000
const DETAIL_CACHE_TTL_MS = 30_000
const MAX_CACHED_DETAILS = 100
const MAX_CACHED_SUMMARIES = 2_000

export interface ArkmeMessageReadReceiptTarget {
  sourceRef: string
  sourceKey: string
  canonicalSourceKey?: string
  accessKind?: 'personal_membership' | 'team_delegation'
  conversationKind: 'private_chat' | 'group_chat'
  itemUid: string
  sequence: number
}

export type ArkmeMessageReadReceiptEntryStatus =
  | 'unknown'
  | 'provisional'
  | 'loading'
  | 'ready'
  | 'stale'
  | 'error'

export interface ArkmeMessageReadReceiptEntry {
  target: ArkmeMessageReadReceiptTarget
  status: ArkmeMessageReadReceiptEntryStatus
  /** Local send feedback survives transport state changes until receipt truth arrives. */
  provisionalUnread?: true
  /** Non-retryable failures (e.g. revoked delegation / 403) stop background polling until explicit retry or invalidation. */
  nonRetryable?: true
  summary?: ArkmeMessageReadReceiptSummary
}

interface TrackedTarget {
  target: ArkmeMessageReadReceiptTarget
  registrations: Set<symbol>
  visibleRegistrations: Set<symbol>
}

interface DetailCacheEntry {
  target: ArkmeMessageReadReceiptTarget
  expiresAtMillis: number
  pending: Promise<ArkmeMessageReadReceiptDetail>
  value?: ArkmeMessageReadReceiptDetail
  controller: AbortController
}

export interface ArkmeMessageReadReceiptStoreOptions {
  loadSummaries?: (
    sourceRef: string,
    items: readonly { itemUid: string; sequence: number }[],
    signal: AbortSignal,
  ) => Promise<ArkmeMessageReadReceiptSummaryList>
  loadDetail?: (
    sourceRef: string,
    itemUid: string,
    sequence: number,
    signal: AbortSignal,
  ) => Promise<ArkmeMessageReadReceiptDetail>
  now?: () => number
}

function targetKey(target: Pick<ArkmeMessageReadReceiptTarget, 'sourceKey' | 'itemUid' | 'sequence'>): string {
  return JSON.stringify([target.sourceKey, target.itemUid, target.sequence])
}

function sameTarget(
  left: ArkmeMessageReadReceiptTarget,
  right: Pick<ArkmeMessageReadReceiptTarget, 'sourceRef' | 'itemUid' | 'sequence'>,
): boolean {
  return left.sourceRef === right.sourceRef && left.itemUid === right.itemUid && left.sequence === right.sequence
}

function validTarget(target: ArkmeMessageReadReceiptTarget): boolean {
  return target.sourceRef.trim() !== '' && target.sourceKey.trim() !== '' && target.itemUid.trim() !== ''
    && Number.isSafeInteger(target.sequence) && target.sequence > 0
}

function normalizeTarget(target: ArkmeMessageReadReceiptTarget): ArkmeMessageReadReceiptTarget {
  const canonicalSourceKey = target.canonicalSourceKey?.trim()
  const accessKind = target.accessKind === 'personal_membership' || target.accessKind === 'team_delegation'
    ? target.accessKind
    : undefined
  return {
    sourceRef: target.sourceRef.trim(),
    sourceKey: target.sourceKey.trim(),
    ...(canonicalSourceKey ? { canonicalSourceKey } : {}),
    ...(accessKind === undefined ? {} : { accessKind }),
    conversationKind: target.conversationKind,
    itemUid: target.itemUid.trim(),
    sequence: target.sequence,
  }
}

function matchesInvalidationKey(target: ArkmeMessageReadReceiptTarget, normalizedKey: string): boolean {
  return target.sourceKey === normalizedKey || target.canonicalSourceKey === normalizedKey
}

function isNonRetryableReadReceiptError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { retryable?: unknown; body?: { retryable?: unknown } }
  return candidate.retryable === false || candidate.body?.retryable === false
}

function needsRefresh(entry: ArkmeMessageReadReceiptEntry | undefined): boolean {
  if (entry?.status === 'error' && entry.nonRetryable === true) return false
  return entry === undefined || entry.status === 'unknown' || entry.status === 'provisional'
    || entry.status === 'stale' || entry.status === 'error'
}

function shouldPoll(entry: ArkmeMessageReadReceiptEntry | undefined): boolean {
  if (entry?.status === 'error' && entry.nonRetryable === true) return false
  if (entry?.status !== 'ready' || entry.summary === undefined) return true
  const summary = entry.summary
  if (summary.totalMemberCount <= 0) return entry.target.accessKind !== 'team_delegation'
  return summary.status !== 'read' || summary.unreadCount > 0
}

export class ArkmeMessageReadReceiptStore {
  private readonly loadSummaries: NonNullable<ArkmeMessageReadReceiptStoreOptions['loadSummaries']>
  private readonly loadDetail: NonNullable<ArkmeMessageReadReceiptStoreOptions['loadDetail']>
  private readonly now: () => number
  private readonly listeners = new Set<() => void>()
  private readonly entries = new Map<string, ArkmeMessageReadReceiptEntry>()
  private readonly directPeerWatermarks = new Map<string, number>()
  private readonly tracked = new Map<string, TrackedTarget>()
  private readonly visible = new Set<string>()
  private readonly detailCache = new Map<string, DetailCacheEntry>()
  private readonly detailControllers = new Set<AbortController>()
  private readonly detailObservers = new Map<string, {
    target: ArkmeMessageReadReceiptTarget
    listeners: Set<() => void>
    timer: ReturnType<typeof setTimeout> | undefined
  }>()
  private accountUserId: number | undefined
  private accountScope: string | undefined
  private generation = 0
  private revision = 0
  private foreground = true
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private pollTimer: ReturnType<typeof setTimeout> | undefined
  private summaryController: AbortController | undefined
  private summaryInFlight = false
  private refreshQueued = false
  private failureCount = 0

  constructor(options: ArkmeMessageReadReceiptStoreOptions = {}) {
    this.loadSummaries = options.loadSummaries ?? (async (sourceRef, items, signal) => await callArkme(
      'source.read-receipts.summary-list', { sourceRef, items }, signal,
    ))
    this.loadDetail = options.loadDetail ?? (async (sourceRef, itemUid, sequence, signal) => await callArkme(
      'source.read-receipts.detail', { sourceRef, itemUid, sequence, basicOnly: true }, signal,
    ))
    this.now = options.now ?? Date.now
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): number => this.revision
  readonly getAccountGeneration = (): number => this.generation

  activateAccount(userId: number | undefined, scope = userId === undefined ? undefined : String(userId)): void {
    const normalized = userId !== undefined && Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
    if (this.accountUserId === normalized && this.accountScope === scope) return
    const preserveMountedTargets = this.accountUserId === undefined && normalized !== undefined
    this.accountUserId = normalized
    this.accountScope = scope
    this.generation += 1
    this.cancelScheduledWork()
    for (const controller of this.detailControllers) controller.abort()
    this.detailControllers.clear()
    this.entries.clear()
    this.directPeerWatermarks.clear()
    if (preserveMountedTargets) {
      for (const [key, item] of this.tracked) this.entries.set(key, { target: item.target, status: 'unknown' })
    } else {
      this.tracked.clear()
      this.visible.clear()
    }
    this.detailCache.clear()
    for (const observer of this.detailObservers.values()) if (observer.timer !== undefined) clearTimeout(observer.timer)
    this.detailObservers.clear()
    this.failureCount = 0
    this.publish()
    if (preserveMountedTargets) this.scheduleFlush(0)
  }

  register(target: ArkmeMessageReadReceiptTarget): { setVisible(visible: boolean): void; dispose(): void } {
    if (!validTarget(target)) return { setVisible: () => undefined, dispose: () => undefined }
    const normalized = normalizeTarget(target)
    const key = targetKey(normalized)
    const tracked = this.tracked.get(key) ?? { target: normalized, registrations: new Set<symbol>(), visibleRegistrations: new Set<symbol>() }
    const token = Symbol()
    tracked.target = normalized
    tracked.registrations.add(token)
    this.tracked.set(key, tracked)
    const entry = this.entries.get(key)
    const directWatermark = normalized.conversationKind === 'private_chat'
      ? Math.max(
          this.directPeerWatermarks.get(normalized.sourceKey) ?? 0,
          normalized.canonicalSourceKey ? (this.directPeerWatermarks.get(normalized.canonicalSourceKey) ?? 0) : 0,
        )
      : 0
    if (entry === undefined) {
      if (directWatermark > 0 && normalized.sequence <= directWatermark) {
        this.entries.set(key, {
          target: normalized,
          status: 'ready',
          summary: {
            itemUid: normalized.itemUid,
            sequence: normalized.sequence,
            readCount: 1,
            unreadCount: 0,
            totalMemberCount: 1,
            status: 'read',
          },
        })
      } else {
        this.entries.set(key, { target: normalized, status: 'unknown' })
      }
    } else if (entry.target.sourceRef !== normalized.sourceRef) {
      const { nonRetryable: _cleared, ...rest } = entry
      if (directWatermark > 0 && normalized.sequence <= directWatermark) {
        this.entries.set(key, {
          target: normalized,
          status: 'ready',
          summary: {
            itemUid: normalized.itemUid,
            sequence: normalized.sequence,
            readCount: 1,
            unreadCount: 0,
            totalMemberCount: 1,
            status: 'read',
          },
        })
      } else {
        this.entries.set(key, { ...rest, target: normalized, status: 'stale' })
      }
    } else if (entry.target.canonicalSourceKey !== normalized.canonicalSourceKey || entry.target.accessKind !== normalized.accessKind) {
      // Update metadata in place so an in-flight flush response fenced by entry identity is not discarded.
      entry.target = normalized
    }
    const setVisible = (visible: boolean) => {
      // Visibility belongs to a mounted consumer, while cached truth belongs to the message.
      if (this.tracked.get(key) !== tracked || !tracked.registrations.has(token)) return
      if (visible) tracked.visibleRegistrations.add(token)
      else tracked.visibleRegistrations.delete(token)
      if (tracked.visibleRegistrations.size > 0) {
        this.visible.add(key)
        if (needsRefresh(this.entries.get(key))) this.scheduleFlush()
      } else this.visible.delete(key)
      this.schedulePoll()
    }
    return { setVisible, dispose: () => {
      if (this.tracked.get(key) !== tracked || !tracked.registrations.has(token)) return
      setVisible(false)
      tracked.registrations.delete(token)
      if (tracked.registrations.size > 0) return
      this.tracked.delete(key)
      this.trimCache()
    } }
  }

  get(target: ArkmeMessageReadReceiptTarget): ArkmeMessageReadReceiptEntry | undefined {
    return this.entries.get(targetKey(target))
  }

  provision(target: ArkmeMessageReadReceiptTarget): void {
    if (!validTarget(target) || this.accountUserId === undefined) return
    const normalized = normalizeTarget(target)
    const key = targetKey(normalized)
    const current = this.entries.get(key)
    if (current?.provisionalUnread || (current?.summary?.totalMemberCount ?? 0) > 0
      || (current?.status === 'ready' && current.summary !== undefined && current.summary.totalMemberCount === 0 && current.target.accessKind === 'team_delegation')) return
    // This presentation hint must not invalidate an in-flight authoritative read.
    // Keep its entry identity, which flush uses to fence obsolete responses.
    if (current) current.provisionalUnread = true
    else this.entries.set(key, { target: normalized, status: 'provisional', provisionalUnread: true })
    this.trimCache()
    this.publish()
  }

  retry(target: ArkmeMessageReadReceiptTarget): void {
    const key = targetKey(target)
    const current = this.entries.get(key)
    if (current === undefined) return
    const { nonRetryable: _cleared, ...rest } = current
    this.entries.set(key, { ...rest, status: 'stale' })
    this.publish()
    if (this.visible.has(key)) this.scheduleFlush(0)
  }

  hydrateLocalCache(
    source: {
      readonly sourceRef: string
      readonly sourceKey: string
      readonly canonicalSourceKey?: string
      readonly accessKind?: 'personal_membership' | 'team_delegation'
      readonly conversationKind: 'private_chat' | 'group_chat'
    },
    local: {
      readonly directPeerReadSequence?: number
      readonly summaries: readonly ArkmeMessageReadReceiptSummary[]
    } | undefined,
  ): void {
    if (!local || this.accountUserId === undefined) return
    const sourceKey = source.sourceKey.trim()
    const sourceRef = source.sourceRef.trim()
    if (sourceKey === '' || sourceRef === '') return
    let changed = false
    const peerSeq = source.conversationKind === 'private_chat'
      && typeof local.directPeerReadSequence === 'number'
      && Number.isSafeInteger(local.directPeerReadSequence)
      && local.directPeerReadSequence > 0
      ? local.directPeerReadSequence
      : 0
    if (peerSeq > 0) {
      const prev = this.directPeerWatermarks.get(sourceKey) ?? 0
      if (peerSeq > prev) {
        this.directPeerWatermarks.set(sourceKey, peerSeq)
        if (source.canonicalSourceKey?.trim()) {
          const canon = source.canonicalSourceKey.trim()
          this.directPeerWatermarks.set(canon, Math.max(this.directPeerWatermarks.get(canon) ?? 0, peerSeq))
        }
      }
      // Upgrade any already-mounted/known DM entries covered by the monotonic watermark to ready immediately.
      for (const [key, entry] of this.entries) {
        if (entry.target.conversationKind !== 'private_chat') continue
        if (!matchesInvalidationKey(entry.target, sourceKey)) continue
        if (entry.target.sequence > peerSeq) continue
        if (entry.status === 'ready' && entry.summary?.status === 'read' && entry.summary.unreadCount === 0) continue
        this.entries.set(key, {
          target: entry.target,
          status: 'ready',
          summary: {
            itemUid: entry.target.itemUid,
            sequence: entry.target.sequence,
            readCount: 1,
            unreadCount: 0,
            totalMemberCount: 1,
            status: 'read',
          },
        })
        changed = true
      }
    }
    for (const summary of local.summaries) {
      const target = normalizeTarget({
        sourceRef,
        sourceKey,
        ...(source.canonicalSourceKey === undefined ? {} : { canonicalSourceKey: source.canonicalSourceKey }),
        ...(source.accessKind === undefined ? {} : { accessKind: source.accessKind }),
        conversationKind: source.conversationKind,
        itemUid: summary.itemUid,
        sequence: summary.sequence,
      })
      if (!validTarget(target)) continue
      const key = targetKey(target)
      const current = this.entries.get(key)
      // Never overwrite fresh server truth or an active in-flight fetch with disk cache.
      if (current !== undefined && (current.status === 'ready' || current.status === 'loading')) continue
      if (current?.status === 'error' && current.nonRetryable === true) continue
      const isDirectTerminalRead = source.conversationKind === 'private_chat'
        && summary.totalMemberCount === 1 && summary.unreadCount === 0 && summary.readCount === 1
      if (isDirectTerminalRead) {
        this.directPeerWatermarks.set(sourceKey, Math.max(this.directPeerWatermarks.get(sourceKey) ?? 0, summary.sequence))
      }
      const nextStatus: ArkmeMessageReadReceiptEntryStatus = isDirectTerminalRead ? 'ready' : 'stale'
      if (current?.status === nextStatus
        && current.summary?.readCount === summary.readCount
        && current.summary?.unreadCount === summary.unreadCount
        && current.summary?.totalMemberCount === summary.totalMemberCount) {
        continue
      }
      this.entries.set(key, {
        target: current?.target ?? target,
        status: nextStatus,
        summary,
      })
      changed = true
    }
    if (!changed) return
    this.trimCache()
    this.publish()
    if ([...this.visible].some(key => needsRefresh(this.entries.get(key)))) this.scheduleFlush()
    else this.schedulePoll()
  }

  invalidate(sourceKey: string, throughSequence: number, directPeerReadSequence?: number): void {
    const normalizedKey = sourceKey.trim()
    if (normalizedKey === '' || !Number.isSafeInteger(throughSequence) || throughSequence <= 0) return
    const peerSeq = typeof directPeerReadSequence === 'number'
      && Number.isSafeInteger(directPeerReadSequence)
      && directPeerReadSequence > 0
      ? directPeerReadSequence
      : 0
    if (peerSeq > 0) {
      this.directPeerWatermarks.set(normalizedKey, Math.max(this.directPeerWatermarks.get(normalizedKey) ?? 0, peerSeq))
    }
    let changed = false
    let needsNetworkFlush = false
    for (const [key, entry] of this.entries) {
      if (!matchesInvalidationKey(entry.target, normalizedKey) || entry.target.sequence > throughSequence) continue
      if (entry.status === 'error' && entry.nonRetryable === true) continue
      if (peerSeq > 0 && entry.target.conversationKind === 'private_chat' && entry.target.sequence <= peerSeq) {
        if (entry.status === 'ready' && entry.summary?.status === 'read' && entry.summary.unreadCount === 0) continue
        this.entries.set(key, {
          target: entry.target,
          status: 'ready',
          summary: {
            itemUid: entry.target.itemUid,
            sequence: entry.target.sequence,
            readCount: 1,
            unreadCount: 0,
            totalMemberCount: 1,
            status: 'read',
          },
        })
        changed = true
        continue
      }
      this.entries.set(key, { ...entry, status: 'stale' })
      changed = true
      needsNetworkFlush = true
    }
    for (const [key, entry] of this.detailCache) {
      if (matchesInvalidationKey(entry.target, normalizedKey) && entry.target.sequence <= throughSequence) {
        this.invalidateDetail(key)
      }
    }
    for (const [key, observer] of this.detailObservers) {
      if (matchesInvalidationKey(observer.target, normalizedKey) && observer.target.sequence <= throughSequence) this.invalidateDetail(key)
    }
    if (!changed) return
    this.publish()
    if (needsNetworkFlush) this.scheduleFlush()
    else this.schedulePoll()
  }

  reconcile(): void {
    if (this.accountUserId === undefined) return
    for (const key of this.detailObservers.keys()) this.invalidateDetail(key)
    if (this.visible.size === 0) return
    this.summaryController?.abort()
    let changed = false
    for (const key of this.visible) {
      const entry = this.entries.get(key)
      if (entry === undefined || (entry.status === 'error' && entry.nonRetryable === true)) continue
      this.entries.set(key, { ...entry, status: 'stale' })
      this.invalidateDetail(key)
      changed = true
    }
    if (changed) this.publish()
    this.scheduleFlush(0)
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return
    this.foreground = foreground
    if (!foreground) {
      if (this.pollTimer !== undefined) clearTimeout(this.pollTimer)
      this.pollTimer = undefined
      for (const key of this.detailObservers.keys()) this.invalidateDetail(key)
      return
    }
    this.reconcile()
  }

  observeDetail(target: ArkmeMessageReadReceiptTarget, listener: () => void): () => void {
    const key = targetKey(target)
    let observer = this.detailObservers.get(key)
    if (observer === undefined) {
      observer = { target, listeners: new Set(), timer: undefined }
      this.detailObservers.set(key, observer)
    }
    observer.target = target
    observer.listeners.add(listener)
    const current = observer
    return () => {
      current.listeners.delete(listener)
      if (current.listeners.size > 0 || this.detailObservers.get(key) !== current) return
      if (current.timer !== undefined) clearTimeout(current.timer)
      this.detailObservers.delete(key)
      const cached = this.detailCache.get(key)
      if (cached?.value === undefined) {
        cached?.controller.abort()
        this.detailCache.delete(key)
      }
      this.trimCache()
    }
  }

  private invalidateDetail(key: string): void {
    this.detailCache.get(key)?.controller.abort()
    this.detailCache.delete(key)
    const observer = this.detailObservers.get(key)
    if (observer === undefined) return
    if (!this.foreground) {
      if (observer.timer !== undefined) clearTimeout(observer.timer)
      observer.timer = undefined
      return
    }
    if (observer.timer !== undefined) return
    observer.timer = setTimeout(() => {
      observer.timer = undefined
      if (this.foreground && this.detailObservers.get(key) === observer) for (const listener of observer.listeners) listener()
    }, SUMMARY_DEBOUNCE_MS)
  }

  async detail(target: ArkmeMessageReadReceiptTarget, force = false): Promise<ArkmeMessageReadReceiptDetail> {
    if (this.accountUserId === undefined) throw new Error('登录后才能查看已读详情')
    if (!validTarget(target) || target.conversationKind !== 'group_chat') throw new Error('该消息不支持成员已读详情')
    const key = targetKey(target)
    const cached = this.detailCache.get(key)
    if (cached !== undefined && sameTarget(target, cached.target)
      && (cached.value === undefined || (!force && cached.expiresAtMillis > this.now()))) {
      return cached.value ?? await cached.pending
    }
    cached?.controller.abort()
    const generation = this.generation
    const controller = new AbortController()
    this.detailControllers.add(controller)
    const entry: DetailCacheEntry = {
      target,
      controller,
      expiresAtMillis: this.now() + DETAIL_CACHE_TTL_MS,
      pending: Promise.resolve(undefined as never),
    }
    entry.pending = this.loadDetail(target.sourceRef, target.itemUid, target.sequence, controller.signal)
      .then(result => {
        if (generation !== this.generation || controller.signal.aborted || this.detailCache.get(key) !== entry
          || !sameTarget(target, result)) throw new Error('已读详情已失效')
        entry.value = result
        entry.expiresAtMillis = this.now() + DETAIL_CACHE_TTL_MS
        const summary: ArkmeMessageReadReceiptSummary = {
          itemUid: result.itemUid, sequence: result.sequence, readCount: result.readCount,
          unreadCount: result.unreadCount, totalMemberCount: result.totalMemberCount,
          status: result.totalMemberCount === 0 ? 'unread' : result.unreadCount === 0 ? 'read' : result.readCount === 0 ? 'unread' : 'partially_read',
        }
        this.entries.set(key, { target, status: 'ready', summary })
        this.publish()
        this.trimCache()
        return result
      })
      .catch(error => {
        if (this.detailCache.get(key) === entry) this.detailCache.delete(key)
        throw error
      })
      .finally(() => { this.detailControllers.delete(controller) })
    this.detailCache.set(key, entry)
    this.trimCache()
    return await entry.pending
  }

  private trimCache(): void {
    for (const [key, entry] of this.detailCache) {
      if (this.detailObservers.has(key) || entry.value === undefined) continue
      if (entry.expiresAtMillis <= this.now() || this.detailCache.size > MAX_CACHED_DETAILS) this.detailCache.delete(key)
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_CACHED_SUMMARIES) break
      if (!this.tracked.has(key) && !this.detailObservers.has(key)) this.entries.delete(key)
    }
  }

  private publish(): void {
    this.revision += 1
    for (const listener of this.listeners) listener()
  }

  private cancelScheduledWork(): void {
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer)
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer)
    this.flushTimer = undefined
    this.pollTimer = undefined
    this.summaryController?.abort()
    this.summaryController = undefined
    this.summaryInFlight = false
    this.refreshQueued = false
  }

  private scheduleFlush(delay = SUMMARY_DEBOUNCE_MS): void {
    if (this.accountUserId === undefined || !this.foreground || this.visible.size === 0) return
    if (this.summaryInFlight) {
      this.refreshQueued = true
      return
    }
    if (this.flushTimer !== undefined) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, delay)
  }

  private async flush(): Promise<void> {
    if (this.summaryInFlight || this.accountUserId === undefined || !this.foreground) return
    const requested = [...this.visible]
      .map(key => ({ key, tracked: this.tracked.get(key), entry: this.entries.get(key) }))
      .filter((item): item is {
        key: string
        tracked: TrackedTarget
        entry: ArkmeMessageReadReceiptEntry
      } => item.tracked !== undefined && item.entry !== undefined && needsRefresh(item.entry))
    if (requested.length === 0) {
      this.schedulePoll()
      return
    }
    this.summaryInFlight = true
    this.refreshQueued = false
    const generation = this.generation
    const controller = new AbortController()
    this.summaryController = controller
    const loadingEntries = new Map<string, ArkmeMessageReadReceiptEntry>()
    for (const item of requested) {
      const loading: ArkmeMessageReadReceiptEntry = { ...item.entry, status: 'loading' }
      loadingEntries.set(item.key, loading)
      this.entries.set(item.key, loading)
    }
    this.publish()
    const groups = new Map<string, typeof requested>()
    for (const item of requested) {
      const groupKey = JSON.stringify([item.tracked.target.sourceKey, item.tracked.target.sourceRef])
      const group = groups.get(groupKey) ?? []
      group.push(item)
      groups.set(groupKey, group)
    }
    let failed = false
    let succeeded = false
    try {
      for (const group of groups.values()) {
        for (let index = 0; index < group.length; index += ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS) {
          const chunk = group.slice(index, index + ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS)
          try {
            const sourceRef = chunk[0]?.tracked.target.sourceRef
            if (sourceRef === undefined) continue
            const result = await this.loadSummaries(sourceRef, chunk.map(item => ({
              itemUid: item.tracked.target.itemUid,
              sequence: item.tracked.target.sequence,
            })), controller.signal)
            if (generation !== this.generation || controller.signal.aborted) return
            const summaries = new Map(result.items.map(item => [JSON.stringify([item.itemUid, item.sequence]), item]))
            for (const item of chunk) {
              const current = loadingEntries.get(item.key)
              if (current === undefined || this.entries.get(item.key) !== current) continue
              // Preserve metadata updated in place on the loading entry across dispose->register churn.
              const target = current.target
              const summary = result.sourceRef === target.sourceRef
                ? summaries.get(JSON.stringify([target.itemUid, target.sequence]))
                : undefined
              this.entries.set(item.key, summary === undefined
                ? { ...current, status: 'error' }
                : (summary.totalMemberCount > 0 || target.accessKind === 'team_delegation')
                  ? { target, status: 'ready', summary }
                  : { ...current, target, status: 'stale', summary: current.summary ?? summary })
              if (summary !== undefined && target.conversationKind === 'private_chat'
                && summary.totalMemberCount === 1 && summary.unreadCount === 0 && summary.readCount === 1) {
                this.directPeerWatermarks.set(target.sourceKey, Math.max(this.directPeerWatermarks.get(target.sourceKey) ?? 0, target.sequence))
              }
              if (summary !== undefined && item.entry.summary !== undefined
                && (summary.readCount !== item.entry.summary.readCount || summary.totalMemberCount !== item.entry.summary.totalMemberCount)) {
                this.invalidateDetail(item.key)
              }
              if (summary === undefined) failed = true
              else succeeded = true
            }
          } catch (error) {
            if (generation !== this.generation || controller.signal.aborted) return
            const nonRetryable = isNonRetryableReadReceiptError(error)
            if (!nonRetryable) failed = true
            for (const item of chunk) {
              const current = loadingEntries.get(item.key)
              if (current !== undefined && this.entries.get(item.key) === current) {
                const { nonRetryable: _cleared, ...rest } = current
                this.entries.set(item.key, { ...rest, status: 'error', ...(nonRetryable ? { nonRetryable: true as const } : {}) })
              }
            }
          }
        }
      }
      if (generation === this.generation) {
        if (failed) this.failureCount = Math.min(this.failureCount + 1, 3)
        else if (succeeded) this.failureCount = 0
        this.publish()
      }
    } finally {
      if (this.summaryController !== controller) return
      this.summaryController = undefined
      this.summaryInFlight = false
      if (generation === this.generation && this.refreshQueued) this.scheduleFlush(0)
      else this.schedulePoll()
    }
  }

  private schedulePoll(): void {
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer)
    this.pollTimer = undefined
    if (!this.foreground || this.accountUserId === undefined || this.visible.size === 0) return
    if (![...this.visible].some(key => shouldPoll(this.entries.get(key)))) return
    const delay = Math.min(SUMMARY_MAX_POLL_MS, SUMMARY_POLL_MS * 2 ** this.failureCount)
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      for (const key of this.visible) {
        const entry = this.entries.get(key)
        if (entry !== undefined && shouldPoll(entry)) this.entries.set(key, { ...entry, status: 'stale' })
      }
      this.publish()
      this.scheduleFlush(0)
    }, delay)
  }
}

export const arkmeMessageReadReceipts = new ArkmeMessageReadReceiptStore()
