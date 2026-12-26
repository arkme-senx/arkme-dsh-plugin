// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import { measureConversationReadPhase, noteConversationRead } from '../conversation-read-diagnostics.js'
import { isSystemTimelineAnchorSource, systemTimelineAnchorCodec } from './system-timeline-anchor.js'
import type { OfflineContextService } from './offline-context-service.js'
import { TimelineCacheWorker, type TimelineCachePort, type TimelineCacheCommand, type TimelineReadLocalResult } from '../timeline-cache-port.js'
import { reconcileUnifiedTimeline } from '../unified-timeline-reconcile.js'
import { join } from 'node:path'
import { mergeLocalTimelinePage, type LocalWindowBookmark } from './local-timeline-window.js'
import { TimelineTokenCodec } from './timeline-token.js'
import { chatTimelineEventId } from './timeline-event-id.js'
import { createHmac, randomBytes } from 'node:crypto'
import type { ChatSyncCommand, ChatSyncDisplayEdge, ChatSyncLocalPage } from '../chat-message-sync.js'
import { recallChatCodec, recallPolicyEvent } from './conversation-recall-service.js'
import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelinePage } from '../types.js'
import { CHAT_TIMELINE_SOURCES, compareUnifiedTimelineEvents, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineQuery, type ArkmeUnifiedTimelineWindow, type ArkmeTimelineSourceStatus } from '../unified-chat-timeline.js'
import type { ChatService } from './chat-service.js'
import type { InterwovenService } from './interwoven-service.js'
import type { MediaService } from './media-service.js'
import type { SourceService } from './source-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, objectValue, stringValue, type ServiceRuntime } from './service.js'

import { isBackendRouteUnavailable } from './service-error.js'
type WireProtocol = 2 | 3 | 4
const route = (version: WireProtocol) => `/api/v1/chat/timeline/unified/v${version}`
function invalid(): ArkmePluginError { return new ArkmePluginError('chat-timeline-contract-invalid', '时间线响应不完整，请重试', true, 502) }

export function parseUnifiedTimelineResponse(raw: unknown, sessionUid: string, protocol: WireProtocol = 4) {
  const data = objectValue(raw)
  if (data.protocol_version !== protocol || data.chat_session_uid !== sessionUid || !Array.isArray(data.timeline_items)
    || data.timeline_items.length > 100 || !Array.isArray(data.sources) || typeof data.complete !== 'boolean'
    || typeof data.has_more !== 'boolean' || typeof data.older_has_more !== 'boolean' || typeof data.newer_has_more !== 'boolean'
    || typeof data.window_token !== 'string' || !data.window_token) throw invalid()
  const expectedSources = CHAT_TIMELINE_SOURCES.filter(source => {
    if (source === 'team_membership') return protocol >= 3
    if (source === 'dingtalk_import') return protocol >= 4
    return true
  })
  const sources: ArkmeTimelineSourceStatus[] = data.sources.map(rawSource => {
    const source = objectValue(rawSource)
    if (!expectedSources.includes(source.source as never) || !['ready', 'not_applicable', 'gap'].includes(String(source.status))
      || !Number.isSafeInteger(source.item_count) || Number(source.item_count) < 0) throw invalid()
    return { source: source.source, status: source.status, itemCount: source.item_count } as ArkmeTimelineSourceStatus
  })
  if (sources.length !== expectedSources.length || new Set(sources.map(s => s.source)).size !== expectedSources.length) throw invalid()
  if (data.complete && sources.some(s => s.status === 'gap')) throw invalid()
  for (const [more, key] of [['has_more', 'next_cursor'], ['older_has_more', 'older_cursor'], ['newer_has_more', 'newer_cursor']]) {
    if (data[more!] && !stringValue(data[key!])) throw invalid()
  }
  const ids = new Set<string>()
  const events = data.timeline_items.map(rawEvent => {
    const event = objectValue(rawEvent)
    if (!stringValue(event.event_id) || ids.has(String(event.event_id)) || !expectedSources.includes(event.source as never)
      || !Number.isSafeInteger(event.occurred_at) || Number(event.occurred_at) <= 0
      || !stringValue(event.order_tie) || !['available', 'unavailable'].includes(String(event.content_status))
      || sources.find(s => s.source === event.source)?.status === 'not_applicable') throw invalid()
    ids.add(String(event.event_id))
    return event
  })
  return { data, sources, events }
}

/** One remote structure read shared by UI, SDK and Tools. Content adapters never query structure. */
export class UnifiedChatTimelineService {
  onTimelineAccess?: (userId: number, sourceKey: string, access: 'restricted' | 'accessible', restored?: true) => void | Promise<void>
  onGroupAccessDenied?: (userId: number, groupSessionUid: string) => void
  private cache: TimelineCachePort | undefined
  private epoch = 0
  private disposed = false
  private storageRetryAt = 0
  private storageFailures = 0
  private invalidateAll = 0
  private readOrder = 0
  private readonly knownSources = new Map<string, { scope: string; canonical?:string; userId: number; revision: number; refreshRevision: number; grantedAt: number; deniedAt: number }>()
  private readonly pendingInvalidations = new Map<string, { command: TimelineCacheCommand; order?: number; settle?: (accepted: boolean, provisional?: boolean) => void | Promise<void> }>()
  private readonly pendingRefreshHints = new Map<string, { scope?: string; sourceKey: string; command: TimelineCacheCommand }>()
  private readonly retiredGenerations = new Set<string>()
  private readonly delegationRevalidations = new Map<string, { accessRef: string; promise: Promise<void>; controller: AbortController }>()
  private invalidating: Promise<void> | undefined
  private refreshingHints: Promise<void> | undefined
  private readonly unsubscribe: (() => void) | undefined
  private abortDelegationRevalidations(): void {
    for (const entry of this.delegationRevalidations.values()) entry.controller.abort()
    this.delegationRevalidations.clear()
  }
  dispose(): void { this.disposed = true; this.epoch++; this.abortDelegationRevalidations(); this.knownSources.clear(); this.pendingInvalidations.clear(); this.pendingRefreshHints.clear(); this.retiredGenerations.clear(); this.unsubscribe?.(); this.cache?.close(); this.cache = undefined }
  reset(): void { this.epoch++; this.abortDelegationRevalidations(); this.knownSources.clear() }
  constructor(private readonly runtime: ServiceRuntime, private readonly source: SourceService,
    private readonly chat: ChatService, private readonly interwoven: InterwovenService,
    private readonly createCache: (directory: string) => TimelineCachePort = directory => new TimelineCacheWorker(directory),
    private readonly offlineContexts?: Pick<OfflineContextService, 'timelineReference' | 'timelineAnchor' | 'messageAnchor' | 'messageReference'>,
    private readonly media?: Pick<MediaService, 'ensureTimelinePageMediaRecoverable'>) {
    this.unsubscribe = runtime.subscribeAccountScope?.(() => this.reset())
  }

  private noteRetiredGeneration(scope: string, generation: string): void {
    const key = JSON.stringify([scope, generation])
    this.retiredGenerations.delete(key)
    this.retiredGenerations.add(key)
    while (this.retiredGenerations.size > 512) {
      const oldest = this.retiredGenerations.values().next().value
      if (oldest === undefined) break
      this.retiredGenerations.delete(oldest)
    }
  }
  private isWindowGenerationRetired(scope: string, generation: string): boolean {
    if (this.retiredGenerations.has(JSON.stringify([scope, generation]))) return true
    for (const { command } of this.pendingInvalidations.values()) {
      if (command.kind === 'retire-windows' && command.scope === scope
        && (command.generation === undefined || command.generation === generation)) {
        return true
      }
    }
    return false
  }

  private storage(): TimelineCachePort | undefined {
    if (this.cache?.isClosed) this.failedStorage(this.cache)
    if (!this.cache && !this.disposed && Date.now() >= this.storageRetryAt && this.runtime.config.fileStateDirectory) {
      try { this.cache = this.createCache(join(this.runtime.config.fileStateDirectory, 'timeline')) }
      catch { this.backoffStorage() }
    }
    return this.cache
  }
  private backoffStorage(): void {
    this.storageRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(5, this.storageFailures++))
  }
  private failedStorage(cache: TimelineCachePort): void {
    // An old request must never tear down its replacement.
    if (this.cache !== cache) return
    this.cache = undefined; cache.close(); this.backoffStorage()
  }
  private async callStorage<T>(cache: TimelineCachePort, command: TimelineCacheCommand): Promise<T> {
    try {
      const value = await cache.call<T>(command)
      if (this.cache === cache) this.storageFailures = 0
      return value
    } catch (error) {
      if (cache.isClosed !== false) this.failedStorage(cache)
      throw error
    }
  }
  private hasSyncBlockingInvalidations(): boolean {
    if (this.invalidateAll) return true
    for (const { command } of this.pendingInvalidations.values()) {
      if (command.kind !== 'retire-windows') return true
    }
    return false
  }
  private async readyStorage(): Promise<TimelineCachePort | undefined> {
    await this.drainInvalidations()
    // No offline projection may bypass an undelivered revocation or window retirement.
    return this.invalidateAll || this.pendingInvalidations.size ? undefined : this.storage()
  }
  private async readySyncStorage(): Promise<TimelineCachePort | undefined> {
    await this.drainInvalidations()
    // Window retirements only affect projections, never independently synced native message bodies.
    return this.hasSyncBlockingInvalidations() ? undefined : this.storage()
  }
  async sync<T>(command: ChatSyncCommand): Promise<T> {
    const storage = await this.readySyncStorage()
    if (!storage) throw new Error('message-sync-storage')
    return await this.callStorage<T>(storage, { kind: 'sync', command })
  }
  restrictedSources(userId: number, sourceKeys: readonly string[]): Promise<string[]> {
    if (!sourceKeys.length) return Promise.resolve([])
    return this.sync({ action: 'restricted-sources', account: `${this.runtime.config.environment}:${userId}`, sourceKeys })
  }
  directoryAccess(userId: number, sourceKeys: readonly string[]): Promise<import('../chat-message-sync.js').ChatSyncDirectoryAccess> {
    if (!sourceKeys.length) return Promise.resolve({ restricted: [], pendingRecheck: [] })
    return this.sync({ action: 'directory-access', account: `${this.runtime.config.environment}:${userId}`, sourceKeys })
  }
  async syncTicket(): Promise<number> {
    const storage = await this.readySyncStorage()
    if (!storage) throw new Error('message-sync-storage')
    return await this.callStorage<number>(storage, { kind: 'reserve' })
  }

  /** Directory arrivals request catch-up; they do not revoke a confirmed snapshot. */
  async refreshKnownWindows(): Promise<void> {
    for (const sourceKey of [...this.knownSources.keys()]) await this.refreshHint(sourceKey)
  }
  audienceAliases(sourceKey:string):string[] {
    return [...this.knownSources].flatMap(([key,state])=>state.canonical===sourceKey&&key!==sourceKey?[key]:[])
  }

  async refreshHint(sourceKey: string): Promise<void> {
    await this.queueInvalidation(sourceKey, undefined, false, true)
  }

  async invalidate(sourceKey: string, timelineItemKey?: string, terminal = false): Promise<void> {
    await this.queueInvalidation(sourceKey, timelineItemKey, terminal, false)
  }

  private hasPendingRefreshHint(scope: string, sourceKey: string): boolean {
    for (const entry of this.pendingRefreshHints.values()) {
      if (entry.scope === scope || entry.sourceKey === sourceKey) return true
    }
    return false
  }

  private async drainRefreshHints(): Promise<void> {
    if (!this.pendingRefreshHints.size) return
    this.refreshingHints ??= Promise.resolve().then(async () => {
      try {
        while (this.pendingRefreshHints.size && !this.disposed) {
          if (this.invalidating) await this.invalidating
          const cache = this.storage()
          if (!cache) return
          if (cache.supportsBatchRefreshHints) {
            const batch = [...this.pendingRefreshHints.entries()]
            const items = batch.map(([, entry]) => entry.scope ? { scope: entry.scope } : { sourceKey: entry.sourceKey })
            await this.callStorage(cache, { kind: 'refresh-hints', items })
            for (const [id, entry] of batch) {
              if (this.pendingRefreshHints.get(id) === entry) this.pendingRefreshHints.delete(id)
            }
          } else {
            const [id, entry] = this.pendingRefreshHints.entries().next().value!
            await this.callStorage(cache, entry.command)
            if (this.pendingRefreshHints.get(id) === entry) this.pendingRefreshHints.delete(id)
          }
        }
      } catch { /* callStorage owns failure/replacement of the exact worker. */ }
      finally {
        this.refreshingHints = undefined
      }
    })
    await this.refreshingHints
  }

  private async queueInvalidation(sourceKey: string, timelineItemKey: string | undefined, terminal: boolean, refreshOnly: boolean,
    denial?: { scope: string; userId: number; order: number; ticket: number | undefined; settle: (accepted: boolean, provisional?: boolean) => void | Promise<void> },
    retireWindow?: { scope: string; ticket: number | undefined; generation?: string }): Promise<void> {
    if (this.disposed) return
    const known = this.knownSources.get(sourceKey)
    if (known) {
      if (!refreshOnly && !denial && !retireWindow) known.revision++
      if (!retireWindow) known.refreshRevision++
      this.runtime.invalidateKey?.(this.runtime.requestScope(known.userId), 'unified-timeline:')
    }
    // Arrival-only refresh hints only affect `stale` freshness, never access security.
    // Keep them out of `pendingInvalidations` so foreground `cacheOnly` reads never
    // wait behind a directory/sessions-delta hint burst.
    if (refreshOnly && !terminal && !timelineItemKey && !denial && !retireWindow) {
      const hintKey = known ? `scope:${known.scope}` : `source:${sourceKey}`
      if (!this.pendingRefreshHints.has(hintKey) && this.pendingRefreshHints.size >= 512) return
      const command: TimelineCacheCommand = known
        ? { kind: 'invalidate', scope: known.scope, terminal: false, refreshOnly: true }
        : { kind: 'invalidate-source', sourceKey, terminal: false, refreshOnly: true }
      this.pendingRefreshHints.set(hintKey, { ...(known ? { scope: known.scope } : {}), sourceKey, command })
      await this.drainRefreshHints()
      return
    }
    const key = retireWindow !== undefined
      ? JSON.stringify(['retire-windows', retireWindow.scope, retireWindow.generation ?? null])
      : JSON.stringify([sourceKey, timelineItemKey ?? '', terminal, refreshOnly, denial?.scope])
    if (!this.pendingInvalidations.has(key) && this.pendingInvalidations.size >= 512) {
      // Never serve potentially revoked data when revocations alone overflow.
      // A global projection reset cannot replace an authoritative membership denial.
      for (const [id, { command }] of this.pendingInvalidations) {
        if (command.kind !== 'deny-scope') this.pendingInvalidations.delete(id)
      }
      this.invalidateAll++; this.epoch++
    }
    let command: TimelineCacheCommand
    if (denial) {
      command = { kind: 'deny-scope', scope: denial.scope, identity: { account: `${this.runtime.config.environment}:${denial.userId}`, sourceKey }, ...(denial.ticket === undefined ? {} : { ticket: denial.ticket }) }
    } else if (retireWindow !== undefined) {
      if (retireWindow.generation !== undefined) this.noteRetiredGeneration(retireWindow.scope, retireWindow.generation)
      const existing = this.pendingInvalidations.get(key)?.command
      const existingTicket = existing?.kind === 'retire-windows' ? existing.ticket : undefined
      const mergedTicket = existingTicket !== undefined && retireWindow.ticket !== undefined
        ? Math.max(existingTicket, retireWindow.ticket)
        : retireWindow.ticket ?? existingTicket
      command = {
        kind: 'retire-windows',
        scope: retireWindow.scope,
        ...(mergedTicket === undefined ? {} : { ticket: mergedTicket }),
        ...(retireWindow.generation === undefined ? {} : { generation: retireWindow.generation }),
      }
    } else {
      command = { ...(known ? { kind: 'invalidate' as const, scope: known.scope } : { kind: 'invalidate-source' as const, sourceKey }),
        ...(timelineItemKey ? { timelineItemKey } : {}), terminal, ...(refreshOnly ? { refreshOnly: true } : {}) }
    }
    if (denial && (this.pendingInvalidations.get(key)?.order ?? 0) > denial.order) {
      await this.drainInvalidations()
      return
    }
    const queued = { command, ...(denial ? { order: denial.order, settle: denial.settle } : {}) }
    this.pendingInvalidations.set(key, queued)
    // A sessions delta can contain hundreds of sources. Coalesce duplicate hints
    // and drain sequentially instead of overflowing the shared Worker admission queue.
    await this.drainInvalidations()
    // Cover an unavailable worker immediately. A later retry can recognize a newer durable grant.
    if (this.pendingInvalidations.get(key) === queued) await queued.settle?.(true, true)
  }

  private async drainInvalidations(): Promise<void> {
    if (!this.invalidateAll && !this.pendingInvalidations.size) return
    this.invalidating ??= Promise.resolve().then(async () => {
      const notifications: Array<() => void | Promise<void>> = []
      try {
        while ((this.invalidateAll || this.pendingInvalidations.size) && !this.disposed) {
          const cache = this.storage()
          if (!cache) return
          if (this.invalidateAll) {
            const invalidation = this.invalidateAll
            await this.callStorage(cache, { kind: 'invalidate-all' })
            if (this.invalidateAll === invalidation) this.invalidateAll = 0
            continue
          }
          const [id, queued] = this.pendingInvalidations.entries().next().value!
          const accepted = await this.callStorage(cache, queued.command)
          if (this.pendingInvalidations.get(id) === queued) {
            this.pendingInvalidations.delete(id)
            if (queued.settle) notifications.push(() => queued.settle!(accepted !== false))
          }
        }
      } catch { /* callStorage owns failure/replacement of the exact worker. */ }
      finally {
        this.invalidating = undefined
        // A directory notification may read this same SQLite owner after the membership change.
        for (const notify of notifications) {
          const settled = notify()
          if (settled) await settled
        }
      }
    })
    await this.invalidating
  }

  async read(sourceRef: string, query: ArkmeUnifiedTimelineQuery = {}, signal?: AbortSignal, background = false, firstPaint = false, deferBotProfiles = false): Promise<ArkmeTimelinePage> {
    if (!query || typeof query !== 'object' || Array.isArray(query)) throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    const operation = (shared: AbortSignal) => this.readOwned(sourceRef, query,
      AbortSignal.any([shared, AbortSignal.timeout(Math.min(this.runtime.config.requestTimeoutMs ?? 30000, 30000))]), background, firstPaint, deferBotProfiles)
    // SQLite has its own bounded Worker admission and epoch/commit fences. It must
    // never wait behind an unrelated conversation's network/recovery deadline.
    return !query.cacheOnly && this.runtime.runCompositeOwnerRead
      ? await this.runtime.runCompositeOwnerRead('chat.timeline.window', { sourceRef, query, ...(firstPaint ? { firstPaint } : {}), ...(deferBotProfiles ? { deferBotProfiles } : {}) }, operation, signal,
        background || query.mode === 'refresh' ? 'background-read' : 'interactive-read')
      : await operation(signal ?? new AbortController().signal)
  }

  private async readOwned(sourceRef: string, query: ArkmeUnifiedTimelineQuery, signal: AbortSignal, background: boolean, firstPaint: boolean, deferBotProfiles: boolean): Promise<ArkmeTimelinePage> {
    if (!query || typeof query !== 'object') throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    const epoch = this.epoch
    const { session, source } = await measureConversationReadPhase('scope', async () => {
      const session = await this.runtime.requireSession()
      return { session, source: await this.source.openSourceRef(sourceRef, session.userId) }
    })
    signal?.throwIfAborted()
    if (this.disposed || this.epoch !== epoch) throw new ArkmePluginError('chat-timeline-stale', '账号状态已变化', false, 409)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('chat-timeline-source-invalid', '仅私聊和群聊支持统一时间线', false)
    const mode = query.mode ?? 'initial'
    if (!['initial', 'older', 'newer', 'around', 'refresh'].includes(mode)
      || query.cacheOnly !== undefined && typeof query.cacheOnly !== 'boolean'
      || query.optimisticDelegationPreview !== undefined && (typeof query.optimisticDelegationPreview !== 'boolean' || query.optimisticDelegationPreview && !query.cacheOnly)
      || query.anchorId !== undefined && (!query.cacheOnly || typeof query.anchorId !== 'string' || !query.anchorId || query.anchorId.length > 1024)
      || query.reconcile !== undefined && typeof query.reconcile !== 'boolean'
      || query.reconcile && (mode !== 'refresh' || query.cacheOnly || query.cursor !== undefined || !query.windowTokens?.length)
      || query.newerCursor !== undefined && (!query.reconcile || typeof query.newerCursor !== 'string' || !query.newerCursor || query.newerCursor.length > 32768)
      || query.limit !== undefined && (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100)
      || query.windowTokens !== undefined && (!Array.isArray(query.windowTokens) || query.windowTokens.length > 500
        || query.windowTokens.some(token => typeof token !== 'string' || !token || token.length > 32768))
      || query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor || query.cursor.length > 32768)
      || ['older', 'newer'].includes(mode) && !query.cursor
      || mode === 'refresh' && !query.cursor && !query.windowTokens?.length
      || (query.messageRef !== undefined || query.contextRef !== undefined) && !this.offlineContexts
      || query.systemRef !== undefined && (mode !== 'around' || typeof query.systemRef !== 'string' || !query.systemRef || query.systemRef.length > 32768 || query.contextRef !== undefined || query.messageRef !== undefined || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || query.messageRef !== undefined && (mode !== 'around' || typeof query.messageRef !== 'string' || !query.messageRef || query.messageRef.length > 32768 || query.contextRef !== undefined || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || query.contextRef !== undefined && (mode !== 'around' || typeof query.contextRef !== 'string' || !query.contextRef || query.contextRef.length > 32768 || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || mode === 'around' && !query.systemRef && !query.contextRef && !query.messageRef && (typeof query.itemUid !== 'string' || !query.itemUid.trim() || !recordOwnerId(query.recordOwnerUserId))) {
      throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    }
    const key = await this.runtime.stateStore.uniqueCode()
    if (this.disposed || this.epoch !== epoch) throw new ArkmePluginError('chat-timeline-stale', '账号状态已变化', false, 409)
    const sourceItem = await this.source.sourceItem(source)
    const scope = JSON.stringify([this.runtime.config.environment, session.userId, source.ownerRef,...(source.groupDelegation?[sourceItem.sourceKey]:[])])
    const codec = new TimelineTokenCodec(key,scope)
    const sourceKey = sourceItem.sourceKey ?? sourceRef
    const state = this.knownSources.get(sourceKey) ?? { scope,...(source.groupDelegation?{canonical:await this.source.chatDirectorySourceKey(session.userId,source.ownerRef)}:{}), userId: session.userId, revision: 0, refreshRevision: 0, grantedAt: 0, deniedAt: 0 }
    this.knownSources.delete(sourceKey); this.knownSources.set(sourceKey, state)
    while (this.knownSources.size > 512) this.knownSources.delete(this.knownSources.keys().next().value!)
    const accessState = () => this.knownSources.get(sourceKey) ?? state
    const revision = state.revision
    const refreshRevision = state.refreshRevision
    const requestKey = createHmac('sha256', key).update('projection:8\0').update(JSON.stringify({ ...query, cacheOnly: undefined, optimisticDelegationPreview: undefined, anchorId: undefined })).digest('hex')
    const invalidating = this.invalidating
    if (invalidating) await new Promise<void>((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      invalidating.then(() => { signal.removeEventListener('abort', abort); resolve() }, error => {
        signal.removeEventListener('abort', abort); reject(error)
      })
      if (signal.aborted) abort()
    })
    const cache = await measureConversationReadPhase('storage-ready', () => this.readyStorage())
    const order = ++this.readOrder
    const isDelegationAccessDenied = (caught: unknown): boolean => {
      if (!(caught instanceof ArkmePluginError)) return false
      return ['team-source-access-changed', 'team_group_forbidden', 'team-not_accessible', 'arkme-code-1004', 'arkme-code-2001', 'auth-http-401', 'auth-http-403'].includes(caught.code)
        || caught.httpStatus === 401 || caught.httpStatus === 403
    }
    const assertLocalCurrent = async () => {
      signal.throwIfAborted()
      const currentSession = await this.runtime.requireSession()
      if (this.disposed || this.epoch !== epoch || state.revision !== revision || Math.max(state.deniedAt, accessState().deniedAt) > order || currentSession.userId !== session.userId || currentSession.refreshToken !== session.refreshToken) throw new ArkmePluginError('chat-timeline-stale', '账号或会话状态已变化，请重试', true, 409)
    }
    const denyDelegatedScope = async (denyOrder: number, ticket?: number) => {
      const current = await this.runtime.requireSession().catch(() => undefined)
      if (this.disposed || this.epoch !== epoch || accessState().grantedAt > denyOrder
        || current?.userId !== session.userId || current?.refreshToken !== session.refreshToken) return
      let provisional = false
      await this.queueInvalidation(sourceKey, undefined, true, false, {
        scope,
        ticket,
        order: denyOrder,
        userId: session.userId,
        settle: (accepted, pending) => {
          const active = accessState()
          if (this.disposed || this.epoch !== epoch || Math.max(active.grantedAt, active.deniedAt) > denyOrder) return
          if (accepted) {
            state.deniedAt = active.deniedAt = Math.max(active.deniedAt, denyOrder)
            const notify = !provisional
            provisional = pending === true
            if (notify) {
              if (source.kind === 'group_chat') this.onGroupAccessDenied?.(session.userId, source.ownerRef)
              return this.onTimelineAccess?.(session.userId, sourceKey, 'restricted')
            }
          } else if (provisional) {
            state.deniedAt = active.deniedAt = 0
            return this.onTimelineAccess?.(session.userId, sourceKey, 'accessible')
          }
        },
      })
    }
    const scheduleDelegationRevalidation = () => {
      if (!source.groupDelegation || this.disposed || this.epoch !== epoch) return
      const accessRef = source.groupDelegation.accessRef
      const existing = this.delegationRevalidations.get(sourceKey)
      if (existing && existing.accessRef === accessRef) return
      const controller = new AbortController()
      const revalidateOrder = order
      const promise = (async () => {
        try {
          await this.source.authorizeGroupDelegation(source, session, controller.signal)
          if (!this.disposed && this.epoch === epoch && !controller.signal.aborted) {
            const active = accessState()
            if (active.deniedAt <= revalidateOrder) {
              state.grantedAt = active.grantedAt = Math.max(active.grantedAt, revalidateOrder)
            }
          }
        } catch (caught) {
          if (controller.signal.aborted || this.disposed || this.epoch !== epoch) return
          if (isDelegationAccessDenied(caught)) {
            await denyDelegatedScope(revalidateOrder).catch(() => undefined)
          }
          throw caught
        } finally {
          if (this.delegationRevalidations.get(sourceKey)?.controller === controller) {
            this.delegationRevalidations.delete(sourceKey)
          }
        }
      })()
      // Prevent unhandled rejection when no foreground caller joins this background revalidation.
      promise.catch(() => undefined)
      this.delegationRevalidations.set(sourceKey, { accessRef, promise, controller })
      while (this.delegationRevalidations.size > 64) {
        const oldestKey = this.delegationRevalidations.keys().next().value
        if (oldestKey === undefined || oldestKey === sourceKey) break
        const oldest = this.delegationRevalidations.get(oldestKey)
        oldest?.controller.abort()
        this.delegationRevalidations.delete(oldestKey)
      }
    }
    const authorizeDelegationOnce = async (authSignal: AbortSignal = signal, ticket?: number) => {
      if (!source.groupDelegation) return
      try {
        await this.source.authorizeGroupDelegation(source, session, authSignal)
      } catch (caught) {
        if (!authSignal.aborted && isDelegationAccessDenied(caught)) {
          await denyDelegatedScope(order, ticket).catch(() => undefined)
        }
        throw caught
      }
    }
    // Keep SQLite pages.metadata/entries.token strictly in v3.0.123-compatible 3-tuple format
    // so in-place runtime rollback can always refresh and paginate cached windows, while attaching
    // the generation from `page_generations` only on Host<->Client boundaries.
    const rewriteToken = (token: string, purpose: string, generation?: string): string => {
      try {
        const value = codec.open(token, purpose)
        let parsed: unknown
        try { parsed = JSON.parse(value) } catch { return token }
        if (!Array.isArray(parsed) || parsed[0] !== 'wire'
          || (parsed.length !== 3 && parsed.length !== 4)
          || ![2, 3, 4].includes(parsed[1])
          || typeof parsed[2] !== 'string' || !parsed[2]) {
          return token
        }
        return codec.seal(JSON.stringify(generation ? ['wire', parsed[1], parsed[2], generation] : ['wire', parsed[1], parsed[2]]), purpose)
      } catch {
        return token
      }
    }
    const rewritePageTokens = (page: ArkmeTimelinePage, generation?: string): ArkmeTimelinePage => {
      if (!page.unified) return page
      const nextCursorMode = page.nextCursor?.unified?.mode ?? (mode === 'initial' || mode === 'around' ? 'older' : mode)
      const nextUnifiedCursor = page.unified.nextCursor
        ? rewriteToken(page.unified.nextCursor, nextCursorMode, generation)
        : undefined
      return {
        ...page,
        unified: {
          ...page.unified,
          windowTokens: page.unified.windowTokens.map(token => rewriteToken(token, 'window', generation)),
          ...(page.unified.olderCursor ? { olderCursor: rewriteToken(page.unified.olderCursor, 'older', generation) } : {}),
          ...(page.unified.newerCursor ? { newerCursor: rewriteToken(page.unified.newerCursor, 'newer', generation) } : {}),
          ...(nextUnifiedCursor ? { nextCursor: nextUnifiedCursor } : {}),
          events: page.unified.events.map(event => (
            event.windowToken ? { ...event, windowToken: rewriteToken(event.windowToken, 'window', generation) } : event
          )),
        },
        ...(page.nextCursor?.unified && nextUnifiedCursor
          ? { nextCursor: { ...page.nextCursor, unified: { ...page.nextCursor.unified, cursor: nextUnifiedCursor } } }
          : {}),
      }
    }
    if (query.cacheOnly) {
      const optimisticDelegation = Boolean(source.groupDelegation) && query.optimisticDelegationPreview === true
      await measureConversationReadPhase('access', async () => {
        await assertLocalCurrent()
        if (optimisticDelegation) {
          const active = accessState()
          if (active.deniedAt > 0 && active.deniedAt >= active.grantedAt) {
            throw new ArkmePluginError('team-source-access-changed', '团队群资格已变化，请重新打开', false, 403)
          }
        } else {
          await authorizeDelegationOnce(signal)
        }
      })
      const cacheMiss = () => new ArkmePluginError('chat-timeline-cache-miss', '没有已确认的本地时间线', false, 404)
      let bookmark: LocalWindowBookmark | undefined
      if (mode === 'older' && query.cursor) {
        try { bookmark = JSON.parse(codec.open(query.cursor, 'local-window')) as LocalWindowBookmark } catch { /* Single-source or remote cursor. */ }
      }
      const latestLocal = mode === 'initial' && !query.anchorId && !query.cursor
      const canUseSyncFallback = ['initial', 'around', 'older'].includes(mode)
      const normalizedAnchor = query.anchorId?.replace(/^(message|moment|notice|external|world-public):/, '')
      let syncCursorBefore: number | undefined
      let syncDisplayBefore: true | false | ChatSyncDisplayEdge | undefined = bookmark?.bodyBefore ?? (latestLocal || (query.anchorId ?? (mode === 'around' ? query.itemUid : undefined)) ? true : undefined)
      let syncCursorInvalid = false
      if (canUseSyncFallback && query.cursor && !bookmark) {
        try {
          const value = codec.open(query.cursor, 'local-message')
          if (value.startsWith('[')) syncDisplayBefore = JSON.parse(value) as ChatSyncDisplayEdge
          else syncCursorBefore = Number(value) // Previously issued sequence cursor.
        } catch { syncCursorInvalid = true }
      }
      if (syncCursorBefore !== undefined && (!Number.isSafeInteger(syncCursorBefore) || syncCursorBefore <= 0)) throw invalid()
      let cached: ArkmeTimelinePage | undefined
      let local: ChatSyncLocalPage | undefined
      let combinedReadUsed = false
      if (cache?.supportsCombinedLocalRead && canUseSyncFallback && !syncCursorInvalid) {
        combinedReadUsed = true
        const syncAnchor = (query.anchorId ?? (mode === 'around' ? query.itemUid : undefined))?.replace(/^(message|moment|notice|external|world-public):/, '')
        let combined: TimelineReadLocalResult | undefined
        try {
          combined = await measureConversationReadPhase('projection', () => this.callStorage<TimelineReadLocalResult>(cache, {
            kind: 'read-local',
            scope,
            request: requestKey,
            ...(normalizedAnchor ? { anchorId: normalizedAnchor } : {}),
            latest: Boolean(bookmark) || latestLocal,
            ...(syncDisplayBefore === false ? {} : {
              sync: {
                limit: query.limit ?? 40,
                ...(syncAnchor === undefined ? {} : { anchorId: syncAnchor }),
                ...(syncCursorBefore === undefined ? {} : { before: syncCursorBefore }),
                ...(syncDisplayBefore ? { displayBefore: syncDisplayBefore } : {}),
                ...(latestLocal ? { latestLocal: true } : {}),
                ...(bookmark ? { bookmarkRevision: bookmark.windowRevision } : {}),
              },
            }),
          }))
          cached = combined?.cached
          local = combined?.local
          noteConversationRead('cache-result', !cached ? 'window-missing' : cached.cache?.stale ? 'window-stale' : 'window-found')
        } catch { noteConversationRead('cache-result', 'storage-error') }
        if (bookmark && combined?.syncError) throw new Error(combined.syncError)
      } else {
        try { cached = cache ? await measureConversationReadPhase('projection', () => this.callStorage<ArkmeTimelinePage | undefined>(cache, { kind: 'read', scope, request: requestKey,
          ...(normalizedAnchor ? { anchorId: normalizedAnchor } : {}),
          latest: Boolean(bookmark) || mode === 'initial' && !query.anchorId })) : undefined
          noteConversationRead('cache-result', !cache ? 'storage-unavailable' : !cached ? 'window-missing' : cached.cache?.stale ? 'window-stale' : 'window-found')
        } catch { noteConversationRead('cache-result', 'storage-error') }
      }
      // Window coverage and synced bodies have independent commit clocks. An old
      // latest window must not hide a newer, already durable local message tail.
      const retiredMessages = cached?.unified?.sources.some(source => source.source === 'messages' && source.status === 'not_applicable')
      if (bookmark && (!cached?.unified?.events.length || cached.cache?.revision !== bookmark.windowRevision || retiredMessages)) throw cacheMiss()
      if (!cached || (latestLocal || bookmark) && !retiredMessages) {
        if (!canUseSyncFallback || syncCursorInvalid) throw cacheMiss()
        const windowRevision = (bookmark || latestLocal) && cached?.unified?.events.length ? cached.cache?.revision : undefined
        if (!combinedReadUsed) {
          const anchor = query.anchorId ?? (mode === 'around' ? query.itemUid : undefined)
          local = syncDisplayBefore === false ? undefined : await measureConversationReadPhase('message-bodies', () => this.sync<ChatSyncLocalPage | undefined>({
            action: 'read', scope, limit: query.limit ?? 40, ...(anchor === undefined ? {} : { anchorId: anchor.replace(/^(message|moment|notice|external|world-public):/, '') }),
            ...(syncCursorBefore ? { before: syncCursorBefore } : {}), ...(syncDisplayBefore ? { displayBefore: syncDisplayBefore } : {}), ...(windowRevision === undefined ? {} : { excludeWindowRevision: windowRevision }),
          })).catch(error => { if (bookmark) throw error; return undefined })
        }
        if (windowRevision !== undefined && cached?.unified && (bookmark || local?.events.length)) {
          cached = mergeLocalTimelinePage(cached, local, query.limit ?? 40,
            bookmark ?? { windowRevision, bodyBefore: true },
            next => codec.seal(JSON.stringify(next), 'local-window'))
        } else if (local?.events.length) {
          const localEvents = local.events
          const oldest = localEvents[0]!
          const edge = syncDisplayBefore ? JSON.stringify([oldest.occurredAtMillis, oldest.orderTie, oldest.eventId]) : String(local.before)
          const cursor = local.before !== undefined ? codec.seal(edge, 'local-message') : undefined
          cached = { source: sourceItem, items: localEvents.flatMap(e => e.kind === 'message' ? [e.item] : []),
            cache: { origin: 'local', persistence: 'committed', revision: local.revision, stale: true },
            unified: { protocolVersion: 2, events: localEvents, sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'gap', itemCount: source === 'messages' ? localEvents.length : 0 })),
              complete: false, windowTokens: [], olderHasMore: Boolean(cursor), newerHasMore: false, hasMore: Boolean(cursor), ...(cursor ? { olderCursor: cursor, nextCursor: cursor } : {}) },
            hasMore: Boolean(cursor), ...(cursor ? { nextCursor: { unified: { mode: 'older', cacheOnly: true, cursor } } } : {}) }
        }
      }
      if (!cached) throw new ArkmePluginError('chat-timeline-cache-miss', '没有已确认的本地时间线', false, 404)
      await measureConversationReadPhase('access', assertLocalCurrent)
      if (optimisticDelegation) scheduleDelegationRevalidation()
      const cachedGeneration = cached.cache?.windowGeneration
      let hydrated = cachedGeneration ? rewritePageTokens(cached, cachedGeneration) : cached
      let hasUnrecoverableMedia = false
      if (this.media !== undefined) {
        const mediaCheck = await this.media.ensureTimelinePageMediaRecoverable(session.userId, hydrated, {
          chatSessionUid: source.ownerRef,
          isDelegation: Boolean(source.groupDelegation),
        }).catch(() => ({ page: hydrated, hasUnrecoverable: false }))
        signal.throwIfAborted()
        await measureConversationReadPhase('access', assertLocalCurrent)
        hydrated = mediaCheck.page
        hasUnrecoverableMedia = mediaCheck.hasUnrecoverable
      }
      const hasPendingRefresh = this.hasPendingRefreshHint(scope, sourceKey)
      const publicCache = hydrated.cache
        ? (() => {
          const { windowGeneration: _ignoredGeneration, ...rest } = hydrated.cache
          return { ...rest, stale: optimisticDelegation || hasUnrecoverableMedia || rest.stale === true || hasPendingRefresh || state.refreshRevision !== refreshRevision || hydrated.unified?.complete === false }
        })()
        : (optimisticDelegation || hasUnrecoverableMedia ? { origin: 'local' as const, persistence: 'committed' as const, stale: true } : undefined)
      return { ...hydrated, source: sourceItem, ...(publicCache ? { cache: publicCache } : {}) }
    }
    const durable = mode !== 'refresh' || query.reconcile === true
    // Reserve before the remote read so a later removal can fence this result.
    // The worker acknowledgement can arrive while the network read is running.
    const confirmsAccess = mode === 'initial' || mode === 'refresh'
    const ticketSource = cache ?? this.storage()
    const ticketPromise = ticketSource && (durable || confirmsAccess)
      ? this.callStorage<number>(ticketSource, { kind: 'reserve' }).catch(() => undefined)
      : undefined
    await assertLocalCurrent()
    const pageAbort = source.groupDelegation ? new AbortController() : undefined
    const networkSignal = pageAbort ? AbortSignal.any([signal, pageAbort.signal]) : signal
    // A continuation belongs to the wire protocol and window generation that issued it.
    // Published v2 tokens contained the upstream string directly; legacy v3 tokens used a 3-tuple.
    const open = (token: string, purpose: string): { protocol: WireProtocol; token: string; generation?: string } => {
      const value = codec.open(token, purpose)
      let parsed: unknown
      try { parsed = JSON.parse(value) } catch { /* Opaque published v2 token. */ }
      if (Array.isArray(parsed) && parsed[0] === 'wire') {
        if ((parsed.length !== 3 && parsed.length !== 4)
          || ![2, 3, 4].includes(parsed[1])
          || typeof parsed[2] !== 'string' || !parsed[2]
          || (parsed.length === 4 && (typeof parsed[3] !== 'string' || !parsed[3] || parsed[3].length > 64))) {
          throw invalid()
        }
        return { protocol: parsed[1] as WireProtocol, token: parsed[2], ...(parsed.length === 4 ? { generation: parsed[3] as string } : {}) }
      }
      return { protocol: source.groupDelegation ? 3 : 2, token: value }
    }
    let windowGeneration: string
    let retirementGeneration: string | undefined
    if (mode === 'initial' || mode === 'around') {
      windowGeneration = randomBytes(9).toString('base64url')
      retirementGeneration = undefined
    } else {
      const openedInputs = [
        ...(query.cursor ? [open(query.cursor, mode)] : []),
        ...(query.windowTokens?.map(token => open(token, 'window')) ?? []),
        ...(query.reconcile && query.newerCursor ? [open(query.newerCursor, 'newer')] : []),
      ]
      const generations = new Set(openedInputs.map(entry => entry.generation ?? ''))
      if (generations.size > 1) throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
      windowGeneration = [...generations][0] ?? ''
      retirementGeneration = windowGeneration
    }
    let joinProfileTimedOut = false
    const readPage = async (pageQuery: ArkmeUnifiedTimelineQuery): Promise<ArkmeTimelinePage> => {
    const mode = pageQuery.mode ?? 'initial'
    const cursor = pageQuery.cursor ? open(pageQuery.cursor, mode) : undefined
    const windows = pageQuery.windowTokens?.map(token => open(token, 'window'))
    const protocols = new Set([...(cursor ? [cursor.protocol] : []), ...(windows?.map(w => w.protocol) ?? [])])
    const pageGenerations = new Set([...(cursor ? [cursor.generation ?? ''] : []), ...(windows?.map(w => w.generation ?? '') ?? [])])
    if (protocols.size > 1 || source.groupDelegation && protocols.has(2)
      || pageGenerations.size > 1
      || pageGenerations.size === 1 && !pageGenerations.has(windowGeneration)) {
      throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
    }
    let protocol: WireProtocol = cursor?.protocol ?? windows?.[0]?.protocol ?? (source.groupDelegation ? 3 : 4)
    const body = { chat_session_uid: source.ownerRef, mode, limit: pageQuery.limit ?? 40,
      ...(cursor ? { cursor: cursor.token } : {}),
      ...(windows ? { window_tokens: windows.map(w => w.token) } : {}),
      ...(mode === 'around' && pageQuery.systemRef ? systemTimelineAnchorCodec(key, this.runtime.config.environment, session.userId, source.ownerRef, source.groupDelegation ? sourceItem.sourceKey : undefined).open(pageQuery.systemRef) : {}),
      ...(mode === 'around' && pageQuery.contextRef ? { anchor_source: 'offline_context', anchor_id: await this.offlineContexts?.timelineAnchor(pageQuery.contextRef, source.ownerRef) } : {}),
      ...(mode === 'around' && pageQuery.messageRef ? await this.offlineContexts?.messageAnchor(pageQuery.messageRef, source.ownerRef) : {}),
      ...(mode === 'around' && !pageQuery.systemRef && !pageQuery.contextRef && !pageQuery.messageRef ? { record_uid: pageQuery.itemUid, record_owner_user_id: recordOwnerId(pageQuery.recordOwnerUserId) } : {}) }
    const post = () => measureConversationReadPhase('upstream', () => this.runtime.authenticatedChatPost(route(protocol),
      protocol >= 3 && !source.groupDelegation ? { ...body, recall_policy_cards: true } : body, session, networkSignal, {
      ...(source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {}),
      ...(protocol >= 3 ? {
        extraHeaders: {
          'X-Jotmo-Team-Membership-Version': '2',
          ...(source.groupDelegation ? {} : { 'X-Jotmo-Self-Public-Records': '1' }),
        },
      } : {}),
      chatMessageActionsV2: true,
      lane: background || mode === 'refresh' ? 'background-read' : 'interactive-read',
      key: `unified-timeline:v${protocol}:${JSON.stringify(body)}`, cancelWhenUnobserved: true,
    }))
    let raw: unknown
    try {
      try { raw = await post() }
      catch (error) {
        if (source.groupDelegation || protocols.size || !['initial', 'around'].includes(mode) || !isBackendRouteUnavailable(error)) throw error
        if (protocol === 4) {
          protocol = 3
          try { raw = await post() }
          catch (err3) {
            if (!isBackendRouteUnavailable(err3)) throw err3
            protocol = 2
            raw = await post()
          }
        } else {
          protocol = 2
          raw = await post()
        }
      }
    } catch (error) {
      const upstreamReason = error instanceof ArkmeUpstreamResponseError
        ? stringValue(objectValue(error.responseData).reason).trim()
        : ''
      // An active member's missing single `around` anchor carries an explicit backend reason.
      // Preserve the confirmed local timeline cache and forward the scoped reason to the client.
      if (mode === 'around' && error instanceof ArkmeUpstreamResponseError
        && error.code === 'arkme-code-2001'
        && upstreamReason === 'chat_timeline_anchor_not_found') {
        throw new ArkmePluginError(error.code, error.message, false, error.httpStatus, {
          reason: 'chat_timeline_anchor_not_found',
          ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
        })
      }
      // The chat membership gate is authoritative on every timeline read (including `around`
      // without `chat_timeline_anchor_not_found`), so bare 2001/1004 denies the persistent cache.
      if (error instanceof ArkmePluginError
        && ['arkme-code-1004', 'arkme-code-2001'].includes(error.code)) {
        const current = await this.runtime.requireSession().catch(() => undefined)
        if (!this.disposed && !signal.aborted && this.epoch === epoch && accessState().grantedAt < order
          && current?.userId === session.userId && current?.refreshToken === session.refreshToken) {
          const ticket = await ticketPromise
          if (!this.disposed && !signal.aborted && this.epoch === epoch && accessState().grantedAt < order) {
            let provisional = false
            await this.queueInvalidation(sourceKey, undefined, true, false, { scope, ticket, order, userId: session.userId, settle: (accepted, pending) => {
              const active = accessState()
              if (this.disposed || this.epoch !== epoch || Math.max(active.grantedAt, active.deniedAt) > order) return
              if (accepted) {
                state.deniedAt = active.deniedAt = order
                const notify = !provisional
                provisional = pending === true
                if (notify) {
                  if (source.kind === 'group_chat') this.onGroupAccessDenied?.(session.userId, source.ownerRef)
                  return this.onTimelineAccess?.(session.userId, sourceKey, 'restricted')
                }
              } else if (provisional) {
                state.deniedAt = active.deniedAt = 0
                return this.onTimelineAccess?.(session.userId, sourceKey, 'accessible')
              }
            } })
          }
        }
      }
      if (error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-2002'
        && objectValue(error.responseData).reason === 'chat_timeline_window_invalid') {
        if (!this.disposed && this.epoch === epoch && retirementGeneration !== undefined) {
          this.noteRetiredGeneration(scope, retirementGeneration)
        }
        const current = await this.runtime.requireSession().catch(() => undefined)
        if (!this.disposed && this.epoch === epoch
          && current?.userId === session.userId && current?.refreshToken === session.refreshToken) {
          const ticket = await ticketPromise
          if (!this.disposed && this.epoch === epoch) {
            await this.queueInvalidation(sourceKey, undefined, false, false, undefined, {
              scope,
              ticket,
              ...(retirementGeneration === undefined ? {} : { generation: retirementGeneration }),
            })
          }
        }
        throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
      }
      throw error
    }
    const seal = (value: string, purpose: string) => codec.seal(JSON.stringify(windowGeneration ? ['wire', protocol, value, windowGeneration] : ['wire', protocol, value]), purpose)
    const { data, sources, events } = parseUnifiedTimelineResponse(raw, source.ownerRef, protocol)
    // Only missing/protected and recall are access verdicts; incomplete reads cannot replace a committed window.
    if (events.some(event => {
      if (event.source === 'messages' && event.kind === 'message_recalled') return false
      const status = objectValue(objectValue(event.payload).record).status
      return event.content_status === 'unavailable' && (status === 3 || event.source === 'messages' && status !== 2 && status !== 4)
        || event.source === 'messages' && event.kind === 'message' && status === 3
    })) {
      throw new ArkmePluginError('chat-timeline-content-pending', '消息加载失败，请重试', true, 503)
    }
    const eventId = (value: string) => chatTimelineEventId(key, session.userId, this.runtime.config.environment, source.ownerRef, value)
    const native = events.filter(event => event.source === 'messages' && event.kind !== 'message_recalled' && event.content_status === 'available')
    const groups = events.filter(event => event.source === 'interwoven' && event.content_status === 'available')
    const joins = events.filter(event => event.source === 'group_metadata' && event.kind === 'member_join' && event.content_status === 'available')
    const deferHumanAvatars = firstPaint && (mode === 'initial' || mode === 'around') || mode === 'newer' || mode === 'older'
    const [messages, moments, joinPresentations] = await measureConversationReadPhase('network-projection', () => Promise.all([
      this.chat.projectChatTimelineItems(native.map(event => event.payload), source, session, networkSignal,
        deferBotProfiles && !source.groupDelegation
          ? { deferBotProfiles: true, deferHumanAvatars }
          : deferHumanAvatars ? { deferHumanAvatars: true } : undefined),
      groups.length ? this.interwoven.projectUnifiedGroups({ groups: groups.map(e => e.payload), prepared_at: data.prepared_at }, source, session, 0, networkSignal).then(page => page.moments) : [],
      joins.length ? this.chat.projectUnifiedMemberJoins(
        joins.map(event => ({ ...objectValue(event.payload), join_at: event.occurred_at })),
        source, session, networkSignal,
        mode === 'newer' && !query.reconcile ? 30 : 400,
        () => { joinProfileTimedOut = true },
      ) : [],
    ]))
    const messageByRelation = new Map(messages.map(item => [item.timelineItemKey, item]))
    const momentById = new Map(moments.map(moment => [moment.momentId, moment]))
    const joinByEvent = new Map(joins.map((event, index) => [event.event_id, joinPresentations[index]!]))
    const systemAnchor = systemTimelineAnchorCodec(key, this.runtime.config.environment, session.userId,
      source.ownerRef, source.groupDelegation ? sourceItem.sourceKey : undefined)
    const recallScope = { kind: source.kind as 'private_chat' | 'group_chat', uid: source.ownerRef }
    const recallCodec = !source.groupDelegation ? recallChatCodec(key, this.runtime.config.environment, session.userId, source.ownerRef) : undefined
    const projected: ArkmeUnifiedTimelineEvent[] = []
    for (const event of events) {
      signal?.throwIfAborted()
      const payload = objectValue(event.payload)
      const recallRelation = event.source === 'messages' && event.kind === 'message_recalled' ? stringValue(payload.rel_uid) : ''
      // A recall and its original message occupy the same row identity.
      const id = recallRelation ? `message:${source.ownerRef}:${recallRelation}` : String(event.event_id)
      const order = { eventId: eventId(id), source: event.source as ArkmeTimelineSourceStatus['source'],
        occurredAtMillis: Number(event.occurred_at), orderTie: String(event.order_tie),
        contentStatus: event.content_status as 'available' | 'unavailable', windowToken: seal(String(data.window_token), 'window'),
        ...(event.content_status === 'available' && id.length <= 1024 && isSystemTimelineAnchorSource(String(event.source))
          ? { systemRef: systemAnchor.seal(event.source, id) } : {}) }
      if (event.source === 'offline_context') {
        if (!this.offlineContexts || !stringValue(payload.association_id) || !Number.isSafeInteger(payload.revision) || Number(payload.revision) < 1) throw invalid()
        projected.push({ ...order, kind: 'offline-context',
          entryRef: await this.offlineContexts.timelineReference(String(payload.association_id), source.ownerRef, source.kind as 'private_chat' | 'group_chat', source.displayName),
          revision: String(payload.revision), title: stringValue(payload.title), summary: stringValue(payload.summary) })
      } else if (event.source === 'messages' && event.kind === 'message_recalled') {
        const isOwnerRecall = stringValue(payload.recalled_by_role).trim() === 'owner'
        const governanceOperationId = stringValue(payload.governance_operation_id).trim()
        const recallSender = !isOwnerRecall && source.kind === 'group_chat' && recordOwnerId(payload.sender_user_id)
          ? await this.chat.projectChatRecallSender(payload, source, session, key) : undefined
        const own = !isOwnerRecall && payload.own === true
        const timelineItemKey = recallRelation ? await this.source.chatTimelineItemKey(session.userId, source.ownerRef, recallRelation, key) : undefined
        const snapshotRef = !isOwnerRecall && own && payload.can_view_snapshot === true && recallRelation && recallCodec
          && String(recordOwnerId(payload.sender_user_id)) === String(session.userId) ? recallCodec.seal(recallRelation, 'snapshot') : undefined
        projected.push({ ...order, kind: 'notice',
          recall: {
            own,
            ...(timelineItemKey ? { timelineItemKey } : {}),
            ...(snapshotRef ? { snapshotRef } : {}),
            ...(isOwnerRecall ? { recalledByRole: 'owner' as const } : {}),
            ...(governanceOperationId ? { governanceOperationId } : {}),
          },
          text: isOwnerRecall ? '消息已被群主撤回' : payload.own === true ? '你撤回了一条消息' : recallSender ? `${recallSender.senderName}撤回了一条消息` : '对方撤回了一条消息',
          ...(recallSender ? { recallSender } : {}) })
      } else if (event.source === 'group_metadata' && event.kind === 'recall_policy') {
        if (recallCodec) projected.push({ ...order, kind: 'notice', text: '',
          recallPolicy: recallPolicyEvent(payload, recallScope, session.userId, recallCodec) })
      } else if (order.contentStatus === 'unavailable') {
        if (event.source === 'dingtalk_import') {
          projected.push({ ...order, kind: 'external', title: '来自钉钉历史', text: '历史内容暂不可用' })
          continue
        }
        const relation = objectValue(payload.relation)
        const uid = stringValue(relation.record_uid)
        const status = objectValue(payload.record).status
        if (event.source !== 'messages' && status !== 2 && status !== 4) {
          sources.find(source => source.source === event.source)!.status = 'gap'
          projected.push({ ...order, kind: 'notice', text: '关联内容加载失败', retryable: true })
          continue
        }
        const protectedContent = status === 4
        const text = event.source === 'messages'
          ? protectedContent ? '此消息受隐私保护' : '原消息未找到'
          : protectedContent ? '关联内容受隐私保护' : '关联内容未找到'
        if (event.source === 'messages' && uid) {
          projected.push({ ...order, kind: 'message', item: {
            itemUid: uid, timelineEventId: order.eventId,
            timelineItemKey: await this.source.chatTimelineItemKey(session.userId, source.ownerRef, stringValue(relation.rel_uid), key),
            senderName: '', isMe: false, sendAtMillis: order.occurredAtMillis, title: '', textContent: text,
            status: 0, quickNoteDetailsSupported: false,
            ...(Number.isSafeInteger(relation.seq) ? { sequence: Number(relation.seq) } : {}),
          } })
        } else projected.push({ ...order, kind: 'notice', text, hidden: true })
      } else if (event.source === 'messages') {
        const relation = objectValue(payload.relation)
        const item = messageByRelation.get(await this.source.chatTimelineItemKey(session.userId, source.ownerRef, stringValue(relation.rel_uid), key))
        if (!item) throw invalid()
        const owner = recordOwnerId(relation.record_owner_user_id)
        const offlineContextMessageRef = owner && this.offlineContexts
          ? await this.offlineContexts.messageReference(source.ownerRef, stringValue(relation.rel_uid), item.itemUid, owner) : undefined
        projected.push({ ...order, kind: 'message', item: { ...item, timelineEventId: order.eventId, sendAtMillis: order.occurredAtMillis,
          ...(data.message_actions_v2 === true ? { messageActionsV2: true } : {}),
          ...(owner ? { recordOwnerUserId: owner } : {}),
          ...(offlineContextMessageRef ? { offlineContextMessageRef } : {}) } })
      } else if (event.source === 'interwoven') {
        const preview = Array.isArray(payload.group_preview_items) ? objectValue(payload.group_preview_items[0]) : {}
        const moment = momentById.get(await this.interwoven.interwovenStableMomentId(stringValue(preview.moment_id)))
        if (!moment) throw invalid()
        projected.push({ ...order, kind: 'moment', item: moment })
      } else if (event.source === 'member_left') {
        const id = stringValue(payload.event_id)
        if (!id || payload.chat_session_uid !== source.ownerRef || payload.event_type !== 'left') throw invalid()
        projected.push({ ...order, kind: 'member-event', item: { eventId: id, type: 'left', occurredAtMillis: order.occurredAtMillis,
          displayName: stringValue(payload.display_name_snapshot) || '群成员' } })
      } else if (event.source === 'group_metadata') {
        const join = joinByEvent.get(event.event_id)
        if (join) { projected.push({ ...order, kind: 'member-join', item: join }); continue }
        projected.push({ ...order, kind: 'notice', text: event.kind === 'group_invite' ? '群聊已创建'
          : '群成员加入了群聊' })
      } else if(event.source==='team_membership') {
        if(payload.chat_session_uid!==source.ownerRef)throw invalid()
        const kind=String(payload.kind??'')
        const teamName=stringValue(payload.team_name).trim()
        const actorName=stringValue(payload.actor_display_name).trim()
        const labels:Record<string,string>={joined:'加入了群聊',left:'退出了群聊',removed:'已被移出群聊'}
        if(kind==='owner_transferred_to_team') {
          projected.push({...order,kind:'notice',text:`群主已变更为「${teamName||'即我团队'}」团队`})
        } else if(kind==='owner_transferred_to_user') {
          const teamLabel=teamName?`「${teamName}」团队`:'原团队'
          projected.push({...order,kind:'notice',text:actorName?`群主已由${teamLabel}变更为 ${actorName}`:`群主已由${teamLabel}变更为个人群主`})
        } else if(labels[kind]) {
          if(!teamName)continue
          projected.push({...order,kind:'notice',text:`${teamName}团队${labels[kind]}`})
        } else {
          // Forward-compatible: silently ignore unrecognized future team_membership event kinds.
          continue
        }
      } else if (event.source === 'ai_polish') {
        const actor = stringValue(payload.actor_display_name_snapshot)
        const rule = stringValue(payload.rule_name) || stringValue(payload.rule_text)
        projected.push({ ...order, kind: 'notice', text: `${actor}${payload.notice_kind === 1 ? '开启了' : '修改了'} AI 润色：${rule}` })
      } else if (event.source === 'world_public') {
        const recordUid = stringValue(payload.record_uid)
        if (!recordUid) throw invalid()
        const worldCodec = new TimelineTokenCodec(key, JSON.stringify([this.runtime.config.environment, session.userId]))
        const authorUserId = recordOwnerId(payload.user_id)
        const isOwn = !source.groupDelegation && typeof authorUserId === 'number' && authorUserId > 0 && authorUserId === session.userId
        const memberRef = typeof authorUserId === 'number' && authorUserId > 0 && typeof this.chat.timelineMemberRef === 'function'
          ? await this.chat.timelineMemberRef(session.userId, source.ownerRef, authorUserId, key)
          : undefined
        const authorName = stringValue(payload.nick_name).trim()
          || (source.kind === 'private_chat' ? source.displayName : '')
          || (isOwn ? '我' : '即我用户')
        projected.push({
          ...order,
          kind: 'world-public',
          recordRef: worldCodec.seal(recordUid, 'world-record'),
          authorName,
          ...(isOwn ? { isOwn: true } : {}),
          ...(memberRef ? { memberRef } : {}),
        })
      } else if (event.source === 'dingtalk_import') {
        const bindingId = stringValue(payload.binding_id).trim()
        const mid = stringValue(payload.mid).trim()
        const senderName = stringValue(payload.sender).trim()
        const rawSide = stringValue(payload.sender_side).trim()
        const senderSide = rawSide === 'self' || rawSide === 'peer' ? rawSide : 'neutral'
        const attachmentCount = typeof payload.attachment_count === 'number' && Number.isSafeInteger(payload.attachment_count) && payload.attachment_count > 0 ? payload.attachment_count : 0
        const dingtalkChatName = stringValue(payload.dingtalk_chat_name).trim()
        const text = (stringValue(payload.text) || (attachmentCount > 0 ? `[${stringValue(payload.typ) || '附件'} · ${attachmentCount} 个附件]` : `[${stringValue(payload.typ) || '消息'}]`))
          .slice(0, 20000)
        projected.push({
          ...order,
          kind: 'external',
          title: senderName ? `来自钉钉历史 · ${senderName}` : '来自钉钉历史',
          text,
          ...(bindingId && mid ? { dingtalk: { bindingId, mid, senderName, senderSide, attachmentCount, dingtalkChatName } } : {}),
        })
      } else {
        projected.push({ ...order, kind: 'external', title: event.source === 'world_public' ? '公开快记' : '微信导入',
          text: (stringValue(payload.text_content) || stringValue(payload.content) || stringValue(payload.headline)).slice(0, 20000) })
      }
    }
    signal?.throwIfAborted()
    const unified: ArkmeUnifiedTimelineWindow = { protocolVersion: 2,
      ...(data.recall_policy_v1 === true && recallCodec ? { recallPolicyV1: true } : {}), events: projected.sort(compareUnifiedTimelineEvents), sources,
      complete: data.complete === true && sources.every(source => source.status !== 'gap'), windowTokens: [seal(String(data.window_token), 'window')],
      ...(stringValue(data.older_cursor) ? { olderCursor: seal(String(data.older_cursor), 'older') } : {}),
      ...(stringValue(data.newer_cursor) ? { newerCursor: seal(String(data.newer_cursor), 'newer') } : {}),
      ...(stringValue(data.next_cursor) ? { nextCursor: seal(String(data.next_cursor), mode === 'initial' || mode === 'around' ? 'older' : mode) } : {}),
      olderHasMore: data.older_has_more as boolean, newerHasMore: data.newer_has_more as boolean, hasMore: data.has_more as boolean }
    const result: ArkmeTimelinePage = { source: await this.source.sourceItem(source), items: projected.flatMap(event => event.kind === 'message' ? [event.item] : []),
      unified, hasMore: unified.hasMore, ...(unified.nextCursor ? { nextCursor: { unified: { mode: mode === 'initial' || mode === 'around' ? 'older' : mode, cursor: unified.nextCursor } } } : {}) }
    signal?.throwIfAborted()
    if (this.disposed || this.epoch !== epoch || (await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-timeline-stale', '账号或会话状态已变化', false, 409)
    return result
    }
    let result: ArkmeTimelinePage
    if (source.groupDelegation) {
      const authAbort = new AbortController()
      const authSignal = AbortSignal.any([signal, authAbort.signal])
      let authFailed = false
      const authTask = (async () => {
        try {
          const inFlight = this.delegationRevalidations.get(sourceKey)
          if (inFlight && inFlight.accessRef === source.groupDelegation!.accessRef && !inFlight.controller.signal.aborted) {
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => reject(authSignal.reason)
              if (authSignal.aborted) { onAbort(); return }
              authSignal.addEventListener('abort', onAbort, { once: true })
              inFlight.promise.then(
                () => { authSignal.removeEventListener('abort', onAbort); resolve() },
                err => { authSignal.removeEventListener('abort', onAbort); reject(err) },
              )
            })
          } else {
            await this.source.authorizeGroupDelegation(source, session, authSignal)
          }
        } catch (caught) {
          authFailed = !authAbort.signal.aborted
          if (authFailed) pageAbort!.abort(caught)
          throw caught
        }
      })()
      const pageTask = (query.reconcile ? reconcileUnifiedTimeline(query, readPage, networkSignal) : readPage(query))
        .catch(caught => {
          if (!pageAbort!.signal.aborted) authAbort.abort(caught)
          throw caught
        })
      const [authResult, pageResult] = await Promise.allSettled([authTask, pageTask])
      if (authFailed && authResult.status === 'rejected') {
        if (!signal.aborted && isDelegationAccessDenied(authResult.reason)) {
          const denyTicket = await ticketPromise
          await denyDelegatedScope(order, denyTicket).catch(() => undefined)
        }
        throw authResult.reason
      }
      if (pageResult.status === 'rejected') throw pageResult.reason
      if (authResult.status === 'rejected') throw authResult.reason
      result = pageResult.value
    } else {
      result = query.reconcile ? await reconcileUnifiedTimeline(query, readPage, signal) : await readPage(query)
    }
    const ticket = await ticketPromise
    await assertLocalCurrent()
    if (this.isWindowGenerationRetired(scope, windowGeneration)) {
      throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
    }
    const persistPage = durable && !joinProfileTimedOut
    let committed = false, restored = false
    if (persistPage && cache && ticket !== undefined) {
      let persisted: ArkmeTimelinePage | { restoredAccess: true; page: ArkmeTimelinePage | undefined } | false | undefined
      const storagePage = rewritePageTokens(result, undefined)
      const storageRefreshTokens = query.reconcile ? query.windowTokens!.map(token => rewriteToken(token, 'window', undefined)) : undefined
      try { persisted = await measureConversationReadPhase('cache-commit', () => this.callStorage<typeof persisted>(cache, { kind: 'write', scope, request: requestKey, page: storagePage, readBack: true,
        options: { ticket, confirmAccess: confirmsAccess, latest: (mode === 'initial' || query.reconcile === true && !!query.newerCursor) && !result.unified!.newerHasMore,
          generation: windowGeneration,
          ...(storageRefreshTokens ? { refreshTokens: storageRefreshTokens } : {}) } })) } catch { /* The previous committed window survives. */ }
      if (persisted === false) throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
      if (persisted && 'restoredAccess' in persisted) {
        restored = true
        persisted = persisted.page
      }
      if (persisted) {
        committed = true
        const persistedGeneration = persisted.cache?.windowGeneration
        result = persistedGeneration ? rewritePageTokens(persisted, persistedGeneration) : persisted
      }
    } else if (durable && joinProfileTimedOut && mode === 'initial' && cache && ticket !== undefined
      && result.unified && result.unified.events.some(event => event.source !== 'group_metadata')) {
      // Never commit generic fallback join names, and never overwrite an existing committed window,
      // but seed the non-join messages on cold groups so subsequent opens still render locally.
      const seedEvents = result.unified.events.filter(event => event.source !== 'group_metadata')
      const seedPage = rewritePageTokens({
        ...result,
        items: seedEvents.flatMap(event => event.kind === 'message' ? [event.item] : []),
        unified: {
          ...result.unified,
          events: seedEvents,
          sources: result.unified.sources.map(entry => entry.source === 'group_metadata'
            ? { ...entry, status: 'gap' as const, itemCount: 0 }
            : entry),
          complete: false,
        },
      }, undefined)
      try {
        await measureConversationReadPhase('cache-commit', () => this.callStorage<boolean>(cache, {
          kind: 'write',
          scope,
          request: requestKey,
          page: seedPage,
          options: {
            ticket,
            confirmAccess: false,
            latest: !result.unified!.newerHasMore,
            generation: windowGeneration,
            onlyIfMissing: true,
          },
        }))
      } catch { /* Best-effort cold seed; response remains deferred with memberProfilesPending. */ }
    }
    await assertLocalCurrent()
    if (confirmsAccess) {
      if (!committed && cache && ticket !== undefined) {
        const accepted = await this.callStorage<boolean | 'restored'>(cache, { kind: 'confirm-access', scope, ticket }).catch(() => undefined)
        restored ||= accepted === 'restored'
        if (accepted === false) throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
        await assertLocalCurrent()
      }
      state.grantedAt = accessState().grantedAt = Math.max(order, accessState().grantedAt)
      const settled = restored ? this.onTimelineAccess?.(session.userId, sourceKey, 'accessible', true)
        : this.onTimelineAccess?.(session.userId, sourceKey, 'accessible')
      if (settled) await settled
    }
    return { ...result, cache: { origin: 'network', persistence: !persistPage ? 'deferred' : committed ? 'committed' : 'unavailable',
      ...(committed ? { revision: result.cache?.revision ?? ticket! } : {}),
      stale: joinProfileTimedOut || state.refreshRevision !== refreshRevision || result.cache?.stale === true || !result.unified!.complete,
      ...(joinProfileTimedOut ? { memberProfilesPending: true } : {}) } }
  }
}
