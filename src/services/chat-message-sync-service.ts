import { groupInteractionPeers } from './chat-realtime-service.js'
import {
  CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE,
  CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE,
  CHAT_MESSAGE_SYNC_SESSION_ROUTE,
  parseChatAccountDiffPage,
  parseChatSessionDiffPage,
  parseChatSyncPage,
  type ArkmeMessageSyncProgress,
  type ChatAccountDiffPage,
  type ChatSessionDiffPage,
  type ChatSyncBatch,
  type ChatSyncPage,
  type ChatSyncPlan,
  type ChatSyncProjection,
  type ChatSyncSession,
  type ChatSyncSessionDualTrackCursor,
  type ChatSyncUnreadPreview,
} from '../chat-message-sync.js'
import { chatTimelineEventId } from './timeline-event-id.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'
import { isBackendRouteUnavailable } from './service-error.js'
import type { UnifiedChatTimelineService } from './unified-chat-timeline-service.js'
import type { SourceService } from './source-service.js'
import type { ChatService } from './chat-service.js'
import type { ArkmeChatClientEvent } from '../types.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'

const ROUTE = '/api/v1/chat/sync/account'
const DUAL_TRACK_UNAVAILABLE_COOLDOWN_MS = 300_000
const RESET_COOLDOWN_MS = 30_000
const MAX_RECHECK_SESSIONS_PER_DRAIN = 8
const MAX_DIFF_PAGES = 1000
const idle = (accountKey = ''): ArkmeMessageSyncProgress => ({ accountKey, cycle: 0, revision: 0, phase: 'idle', completed: 0, total: 0, pending: 0, terminal: 0 })

function isAuthoritativeChatDetailDenial(error: unknown): boolean {
  if (!(error instanceof ArkmePluginError)) return false
  if ([
    'auth-http-401',
    'auth-http-403',
    'login-expired',
    'login-required',
    'account-unavailable',
    'device-verification-required',
  ].includes(error.code)) {
    return false
  }
  return error.code === 'arkme-code-1004'
    || error.code === 'arkme-code-2001'
    || error.code === 'arkme-code-2002'
    || error.code === 'arkme-code-403'
    || error.code === 'arkme-code-404'
    || [403, 404, 410].includes(error.httpStatus)
    || [403, 404, 410].includes(error.upstreamStatus ?? 0)
}

/** One lifecycle per Host; a UI mount, Tool call or SDK consumer never owns a second pump. */
export class ChatMessageSyncService {
  private progress = idle()
  private started = false
  private disposed = false
  private generation = 0
  private revision = 0
  private controller = new AbortController()
  private running: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerKind: 'realtime' | 'catchup' | 'transport-retry' | 'retry' | undefined
  private dirty = false
  private trigger: 'realtime' | 'catchup' = 'catchup'
  private pendingTrigger: 'realtime' | 'catchup' | undefined
  private failures = 0
  private transportProbeUsed = false
  private preferredConversation: { userId: number; uid: string } | undefined
  private activeConversationAtTail = true
  private pendingSessionDiffOnTail = false
  private scopedSyncUnavailable = false
  private dualTrackUnavailableUntil = 0
  private sessionDiffUnavailableUntil = 0
  private accountDiffConsecutiveResets = 0
  private accountDiffResetCooldownUntil = 0
  private readonly sessionDiffResets = new Map<string, { consecutive: number; cooldownUntil: number }>()
  private readonly pendingRealtimeSourceKeys = new Map<string, number>()
  private realtimeHintGeneration = 0
  private readonly restrictedSources = new Set<string>()
  private readonly unsubscribe?: () => void
  constructor(private readonly runtime: ServiceRuntime, private readonly timeline: UnifiedChatTimelineService,
    private readonly source: SourceService, private readonly chat: ChatService,
    private readonly publish: (progress: ArkmeMessageSyncProgress, sourceKeys?: string[], projections?: ChatSyncProjection[], interactionSourceKeys?: string[]) => void | Promise<void>,
    private readonly refreshUnread?: (session: ArkmeSessionCredentials, previews: ChatSyncUnreadPreview[], signal: AbortSignal) => Promise<void>,
    private readonly resolveInteractionSources?: (userId: number, peers: readonly number[]) => string[] | undefined,
    private readonly onSessionBaselineRebuild?: (userId: number, uid: string, signal: AbortSignal) => Promise<void>) {
    this.unsubscribe = runtime.subscribeAccountScope?.(() => { this.reset(); if (this.started) this.wake(0) })
  }
  private update(progress: ArkmeMessageSyncProgress, sourceKeys?: string[], projections?: ChatSyncProjection[], interactionSourceKeys?: string[]): void | Promise<void> {
    this.progress = { ...progress, trigger: this.trigger, revision: ++this.revision }
    for (const projection of projections ?? []) {
      if (projection.reset === 'restricted') this.restrictedSources.add(projection.sourceKey)
      if (projection.reset === 'accessible') this.restrictedSources.delete(projection.sourceKey)
    }
    return this.publish(this.progress, sourceKeys, projections, interactionSourceKeys)
  }
  publishTimelineAccess(userId: number, sourceKey: string, access: NonNullable<ChatSyncProjection['reset']>, restored?: true): void | Promise<void> {
    const account = `${this.runtime.config.environment}:${userId}`
    if (this.disposed || this.progress.accountKey && this.progress.accountKey !== account) return
    if (!restored && this.restrictedSources.has(sourceKey) === (access === 'restricted')) return
    if (access === 'restricted') this.restrictedSources.add(sourceKey)
    else this.restrictedSources.delete(sourceKey)
    const progress = { ...(this.progress.accountKey ? this.progress : idle(account)), trigger: this.trigger, revision: ++this.revision }
    // A foreground read can precede start(). Keep status() able to read its existing SQLite progress.
    if (this.progress.accountKey) this.progress = progress
    return this.publish(progress, undefined, [{ sourceKey, reset: access, changes: [] }])
  }
  start(): () => void {
    if (!this.started && !this.disposed) { this.started = true; this.wake(0) }
    return () => { this.started = false; this.reset() }
  }
  reset(): void {
    this.generation++; this.controller.abort(); this.controller = new AbortController()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined; this.timerKind = undefined; this.dirty = false; this.failures = 0
    this.trigger = 'catchup'; this.pendingTrigger = undefined; this.transportProbeUsed = false
    this.preferredConversation = undefined; this.activeConversationAtTail = true; this.pendingSessionDiffOnTail = false
    this.scopedSyncUnavailable = false; this.dualTrackUnavailableUntil = 0; this.sessionDiffUnavailableUntil = 0
    this.accountDiffConsecutiveResets = 0; this.accountDiffResetCooldownUntil = 0
    this.sessionDiffResets.clear(); this.pendingRealtimeSourceKeys.clear(); this.realtimeHintGeneration = 0; this.restrictedSources.clear()
    if (this.progress.accountKey) this.update(idle())
    else this.progress = idle()
  }
  dispose(): void { this.disposed = true; this.started = false; this.reset(); this.unsubscribe?.() }
  accept(event: ArkmeChatClientEvent): void {
    if (!this.started || this.disposed) return
    if (event.type === 'read-ack' && event.sourceKey && this.progress.accountKey) {
      void this.timeline.sync({ action: 'ack', account: this.progress.accountKey, sourceKey: event.sourceKey, through: event.effectiveReadSequence }).catch(() => undefined)
      this.wake(5000, 'realtime')
    }
    if (event.type === 'reconcile' && event.connected) {
      if (!event.resumed) this.wake(0)
    }
    // One trailing account check per bounded burst, never one request per message.
    else if (event.type === 'sessions-delta' || event.type === 'timeline-changed' || event.type === 'members-invalidated') {
      const keys = event.type === 'sessions-delta'
        ? event.updates.map(u => u.sourceKey ?? u.source.sourceKey).filter((k): k is string => Boolean(k))
        : event.sourceKey ? [event.sourceKey] : []
      let overflow = false
      for (const k of keys) {
        if (this.pendingRealtimeSourceKeys.size >= 64 && !this.pendingRealtimeSourceKeys.has(k)) {
          overflow = true
          break
        }
        this.pendingRealtimeSourceKeys.set(k, ++this.realtimeHintGeneration)
      }
      if (overflow) {
        this.pendingRealtimeSourceKeys.clear()
        this.wake(5000, 'catchup')
      } else {
        this.wake(5000, 'realtime')
      }
    }
  }
  preferConversation(userId: number, uid?: string, atTail = true): void {
    const previousUid = this.preferredConversation?.uid
    const wasAtTail = this.activeConversationAtTail
    this.preferredConversation = uid ? { userId, uid } : undefined
    this.activeConversationAtTail = uid ? atTail : true
    const hadDeferred = this.pendingSessionDiffOnTail
    if (!uid || previousUid !== uid) this.pendingSessionDiffOnTail = false
    // Returning from a historical anchor to the live tail (or leaving the historical conversation)
    // wakes deferred session-diff hints without triggering a full-account catchup scan.
    if (uid && atTail && (hadDeferred || previousUid !== uid || !wasAtTail)) {
      this.pendingSessionDiffOnTail = false
      if (this.started && !this.disposed) this.wake(0, 'realtime')
    } else if (hadDeferred && (!uid || previousUid !== uid) && this.pendingRealtimeSourceKeys.size > 0) {
      if (this.started && !this.disposed) this.wake(0, 'realtime')
    }
  }
  /** A successful Chat read can prove recovery before the realtime stream reopens. */
  resumeTransport(): void {
    if (this.timerKind !== 'transport-retry' || this.transportProbeUsed) return
    this.transportProbeUsed = true
    this.wake(0)
  }
  private wake(delay: number, trigger: 'realtime' | 'catchup' = 'catchup'): void {
    if (this.disposed || !this.started || this.progress.phase === 'unsupported') return
    this.dirty = true
    // Recovery wins a coalesced burst; live traffic must not silence an active catch-up.
    if (trigger === 'catchup') {
      this.pendingTrigger = 'catchup'
      if (this.running && this.trigger !== 'catchup') { this.trigger = 'catchup'; this.update(this.progress) }
    } else this.pendingTrigger ??= 'realtime'
    if (this.running) return
    if (this.timer) {
      // Reconnect can promote a routine check. A server or failure backoff still applies.
      if (delay !== 0 || trigger !== 'catchup' || (this.timerKind !== 'realtime' && this.timerKind !== 'transport-retry')) return
      clearTimeout(this.timer)
    }
    this.timerKind = trigger
    this.timer = setTimeout(() => { this.timer = undefined; this.timerKind = undefined; void this.launch() }, delay)
    this.timer.unref?.()
  }
  private async launch(): Promise<void> {
    if (this.running || !this.started || this.disposed) return
    this.dirty = false
    this.trigger = this.pendingTrigger ?? 'catchup'; this.pendingTrigger = undefined
    const generation = this.generation, signal = this.controller.signal
    const task = this.run(generation, signal)
    this.running = task
    try { await task } finally {
      if (this.running === task) this.running = undefined
      if (this.dirty && this.started && !this.disposed && !this.timer) this.wake(generation === this.generation && this.pendingTrigger !== 'catchup' ? 5000 : 0, this.pendingTrigger ?? 'catchup')
    }
  }
  private assert(generation: number, signal: AbortSignal): void {
    signal.throwIfAborted()
    if (generation !== this.generation || this.disposed) throw new Error('message-sync-stale')
  }
  async status(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    const session = await this.runtime.requireSession(); signal?.throwIfAborted()
    const account = `${this.runtime.config.environment}:${session.userId}`
    if (this.progress.accountKey === account) return { ...this.progress }
    try {
      const plan = await this.timeline.sync<ChatSyncPlan>({ action: 'status', account })
      signal?.throwIfAborted()
      if ((await this.runtime.requireSession()).userId !== session.userId) throw new Error('message-sync-stale')
      return { ...plan.progress, revision: this.revision }
    } catch (error) {
      if (error instanceof Error && error.message === 'message-sync-account-missing') return idle(account)
      throw error
    }
  }
  async retry(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    const current = await this.status(signal)
    if (current.phase === 'unsupported') return current
    if (this.running) {
      if (this.trigger !== 'catchup') { this.trigger = 'catchup'; this.update(current); return { ...this.progress } }
      return current
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined; this.timerKind = undefined; this.failures = 0; this.started = true
    this.wake(0)
    return current
  }
  private async request(body: Record<string, unknown>, session: ArkmeSessionCredentials, signal: AbortSignal, route = ROUTE): Promise<ChatSyncPage> {
    const raw = await this.runtime.authenticatedChatPost<unknown>(route, body, session, signal, {
      lane: 'background-read', traffic: 'message-sync', cancelWhenUnobserved: true,
      key: `${route}:${JSON.stringify(body)}`,
    })
    const page = parseChatSyncPage(raw, body.mode === 'unread_manifest')
    if (!signal.aborted) this.transportProbeUsed = false
    return page
  }
  private async requestAccountDiff(afterAccountPts: number, limit: number, session: ArkmeSessionCredentials, signal: AbortSignal): Promise<ChatAccountDiffPage> {
    const body = { after_account_pts: afterAccountPts, limit }
    const raw = await this.runtime.authenticatedChatPost<unknown>(CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE, body, session, signal, {
      lane: 'background-read', traffic: 'message-sync', cancelWhenUnobserved: true,
      key: `${CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE}:${afterAccountPts}:${limit}`,
    })
    const page = parseChatAccountDiffPage(raw)
    if (!signal.aborted) this.transportProbeUsed = false
    return page
  }
  private async requestSessionDiff(
    uid: string,
    afterSessionPts: number,
    membershipRevision: number | null,
    limit: number,
    session: ArkmeSessionCredentials,
    signal: AbortSignal,
    lane: 'background-read' | 'interactive-read',
  ): Promise<ChatSessionDiffPage> {
    const body: Record<string, unknown> = {
      chat_session_uid: uid,
      after_session_pts: afterSessionPts,
      limit,
      ...(membershipRevision !== null ? { membership_revision: membershipRevision } : {}),
    }
    const raw = await this.runtime.authenticatedChatPost<unknown>(CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE, body, session, signal, {
      lane, traffic: 'message-sync', cancelWhenUnobserved: true,
      key: `${CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE}:${uid}:${afterSessionPts}:${membershipRevision ?? 'none'}:${limit}`,
    })
    const page = parseChatSessionDiffPage(raw)
    if (!signal.aborted) this.transportProbeUsed = false
    return page
  }
  private async runLegacyManifest(
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<ChatSyncPlan> {
    let ranges: Record<string, unknown> = plan.checkpoint ? {} : await this.timeline.sync({ action: 'ranges', account, epoch: plan.epoch })
    let priority = this.trigger === 'catchup' && !this.scopedSyncUnavailable && this.preferredConversation?.userId === session.userId
      ? this.preferredConversation.uid : undefined
    // Each page yields network admission and the writer before the next read.
    for (let pages = 0; ; pages++) {
      this.assert(generation, signal)
      if (pages >= 10000) throw new Error('message-sync-capacity')
      const ticket = await this.timeline.syncTicket()
      const uid = priority
      priority = undefined
      const args = { mode: 'unread_manifest', limit: uid ? 100 : 1000, checkpoint: plan.checkpoint, ...ranges }
      let page: ChatSyncPage
      try {
        page = await this.request(uid ? { ...args, chat_session_uid: uid } : args, session, signal, uid ? CHAT_MESSAGE_SYNC_SESSION_ROUTE : ROUTE)
      } catch (error) {
        this.assert(generation, signal)
        if (!uid || !isBackendRouteUnavailable(error)) throw error
        this.scopedSyncUnavailable = true
        continue
      }
      this.assert(generation, signal)
      if (uid && page.sessions.some(entry => entry.uid !== uid)) throw new Error('message-sync-session-mismatch')
      const needsCache = page.sessions.some(entry => entry.cacheRequired)
      // The server requests cached ranges only when the request omitted them.
      // Repeating that handshake cannot advance discovery, even with a newly encoded checkpoint.
      if (needsCache && 'cached' in ranges) throw new Error('message-sync-checkpoint-stale')
      if (needsCache) this.trigger = 'catchup'
      if (!uid && page.hasMore && !page.retry && page.checkpoint === plan.checkpoint && !needsCache) throw new Error('message-sync-checkpoint-stale')
      try {
        await this.identify(page, session, key, signal)
        this.assert(generation, signal)
        const { bodies: _bodies, ...stored } = page
        plan = await this.timeline.sync<ChatSyncPlan>({
          action: 'manifest',
          account,
          epoch: plan.epoch,
          expectedCheckpoint: plan.checkpoint,
          page: stored,
          ticket,
          now: Date.now(),
          scoped: uid !== undefined,
        })
        this.assert(generation, signal)
        const projections = plan.projections ?? []
        if (this.restrictedSources.size) {
          // The foreground can revoke access before this conversation ever enters the sync manifest.
          const confirmed = new Set(projections.filter(change => change.reset).map(change => change.sourceKey))
          for (const entry of page.sessions) {
            if (entry.accessible && entry.sourceKey && this.restrictedSources.has(entry.sourceKey) && !confirmed.has(entry.sourceKey)) {
              projections.push({ sourceKey: entry.sourceKey, reset: 'accessible', changes: [] })
            }
          }
        }
        if (projections.length) await this.update(plan.progress, undefined, projections)
        if (needsCache) {
          ranges = await this.timeline.sync({ action: 'ranges', account, epoch: plan.epoch })
          priority = uid
        }
        ranges = 'cached' in ranges ? { cached: ranges.cached } : {}
        if (page.retry) throw new Error('message-sync-upstream-pending')
        if (!uid && !page.hasMore) break
        // Each committed manifest page authorizes a bounded body batch.
        // Publish it before scanning other membership windows.
        if (page.sessions.some(entry => entry.accessible && entry.work.some(work => work.state === 'available'))) {
          const ready = await this.timeline.sync<ChatSyncBatch[]>({
            action: 'pending', account, epoch: plan.epoch, now: Date.now(), limit: 100, ...(uid === undefined ? {} : { uid }),
          })
          if (ready.length) plan = await this.hydratePending(ready, plan, account, session, key, generation, signal)
        }
      } catch (error) {
        this.assert(generation, signal)
        // Live invalidations can win the SQLite fence while this optional
        // read is in flight. The account scan can continue at its committed checkpoint.
        if (!uid || !(error instanceof Error) || error.message !== 'message-sync-stale') throw error
      }
    }
    return plan
  }
  private async drainAccountDiff(
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<{ plan: ChatSyncPlan; needsRebuild: boolean; cooledDown: boolean; fellBackToLegacy: boolean }> {
    const now = Date.now()
    if (now < this.accountDiffResetCooldownUntil) {
      this.scheduleRetry(Math.max(200, this.accountDiffResetCooldownUntil - now))
      return { plan, needsRebuild: false, cooledDown: true, fellBackToLegacy: false }
    }
    if (this.accountDiffResetCooldownUntil > 0) {
      this.accountDiffResetCooldownUntil = 0
      this.accountDiffConsecutiveResets = 0
    }
    for (let pages = 0; pages < MAX_DIFF_PAGES; pages++) {
      this.assert(generation, signal)
      const dt = plan.dualTrack
      if (!dt?.accountPtsReady) return { plan, needsRebuild: true, cooledDown: false, fellBackToLegacy: false }
      const ticket = await this.timeline.syncTicket()
      let page: ChatAccountDiffPage
      try {
        page = await this.requestAccountDiff(dt.accountPts, 100, session, signal)
      } catch (error) {
        this.assert(generation, signal)
        if (isBackendRouteUnavailable(error)) {
          this.dualTrackUnavailableUntil = Date.now() + DUAL_TRACK_UNAVAILABLE_COOLDOWN_MS
          return { plan, needsRebuild: false, cooledDown: false, fellBackToLegacy: true }
        }
        throw error
      }
      this.assert(generation, signal)
      if (page.resetRequired) {
        this.accountDiffConsecutiveResets++
        plan = await this.timeline.sync<ChatSyncPlan>({
          action: 'stage-account-anchor',
          account,
          epoch: plan.epoch,
          anchorHead: page.headAccountPts,
          rebuildBaseline: true,
        })
        this.assert(generation, signal)
        if (this.accountDiffConsecutiveResets >= 2) {
          this.accountDiffResetCooldownUntil = Date.now() + RESET_COOLDOWN_MS
          this.scheduleRetry(RESET_COOLDOWN_MS)
          return { plan, needsRebuild: false, cooledDown: true, fellBackToLegacy: false }
        }
        return { plan, needsRebuild: true, cooledDown: false, fellBackToLegacy: false }
      }
      this.accountDiffConsecutiveResets = 0
      const resolved: Record<string, { scope: string; sourceKey: string }> = Object.create(null)
      const workIds: Record<string, { eventId: string; itemKey: string }> = Object.create(null)
      for (const change of page.changes) {
        this.assert(generation, signal)
        const uid = change.chatSessionUid
        if (!resolved[uid]) {
          resolved[uid] = {
            scope: JSON.stringify([this.runtime.config.environment, session.userId, uid]),
            sourceKey: await this.source.chatDirectorySourceKey(session.userId, uid),
          }
        }
        if (change.relationUid && !workIds[`${uid}:${change.relationUid}`]) {
          workIds[`${uid}:${change.relationUid}`] = {
            eventId: chatTimelineEventId(key, session.userId, this.runtime.config.environment, uid, `message:${uid}:${change.relationUid}`),
            itemKey: await this.source.chatTimelineItemKey(session.userId, uid, change.relationUid),
          }
        }
      }
      this.assert(generation, signal)
      plan = await this.timeline.sync<ChatSyncPlan>({
        action: 'commit-account-diff',
        account,
        epoch: plan.epoch,
        expectedAccountPts: dt.accountPts,
        expectedAccountPtsReady: dt.accountPtsReady,
        page,
        resolved,
        workIds,
        ticket,
        now: Date.now(),
      })
      this.assert(generation, signal)
      if (plan.projections?.length || plan.affectedSourceKeys?.length) {
        await this.update(plan.progress, plan.affectedSourceKeys, plan.projections)
      }
      if (!page.hasMore) return { plan, needsRebuild: false, cooledDown: false, fellBackToLegacy: false }
    }
    throw new Error('message-sync-capacity')
  }
  private async rebuildSessionBaseline(
    uid: string,
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<{ plan: ChatSyncPlan; rebuilt: boolean; accessible: boolean; lastTicket?: number }> {
    if (this.onSessionBaselineRebuild) {
      await this.onSessionBaselineRebuild(session.userId, uid, signal)
      this.assert(generation, signal)
      return { plan, rebuilt: true, accessible: true }
    }
    if (this.scopedSyncUnavailable) return { plan, rebuilt: false, accessible: true }
    const pickRanges = (
      raw: { resume?: Record<string, unknown>; cached?: Record<string, unknown> },
      hasCheckpoint: boolean,
      alwaysIncludeCached: boolean,
    ): Record<string, unknown> => {
      const targetCached = raw.cached && uid in raw.cached ? { [uid]: raw.cached[uid] } : (alwaysIncludeCached ? {} : undefined)
      if (hasCheckpoint) return targetCached !== undefined ? { cached: targetCached } : {}
      return { ...(raw.resume ? { resume: raw.resume } : {}), ...(targetCached !== undefined ? { cached: targetCached } : {}) }
    }
    let ranges: Record<string, unknown> = plan.checkpoint
      ? {}
      : pickRanges(
        await this.timeline.sync<{ resume?: Record<string, unknown>; cached?: Record<string, unknown> }>({ action: 'ranges', account, epoch: plan.epoch, uid }),
        false,
        false,
      )
    let lastTicket: number | undefined
    for (let pages = 0; pages < 100; pages++) {
      this.assert(generation, signal)
      const ticket = await this.timeline.syncTicket()
      let page: ChatSyncPage
      try {
        page = await this.request(
          { mode: 'unread_manifest', limit: 100, checkpoint: plan.checkpoint, chat_session_uid: uid, ...ranges },
          session,
          signal,
          CHAT_MESSAGE_SYNC_SESSION_ROUTE,
        )
      } catch (error) {
        this.assert(generation, signal)
        if (isBackendRouteUnavailable(error)) {
          this.scopedSyncUnavailable = true
          return { plan, rebuilt: false, accessible: true }
        }
        throw error
      }
      this.assert(generation, signal)
      if (page.sessions.some(entry => entry.uid !== uid)) throw new Error('message-sync-session-mismatch')
      const needsCache = page.sessions.some(entry => entry.cacheRequired)
      if (needsCache && 'cached' in ranges) throw new Error('message-sync-checkpoint-stale')
      await this.identify(page, session, key, signal)
      this.assert(generation, signal)
      const { bodies: _bodies, ...stored } = page
      plan = await this.timeline.sync<ChatSyncPlan>({
        action: 'manifest',
        account,
        epoch: plan.epoch,
        expectedCheckpoint: plan.checkpoint,
        page: stored,
        ticket,
        now: Date.now(),
        scoped: true,
      })
      this.assert(generation, signal)
      lastTicket = ticket
      if (plan.projections?.length) await this.update(plan.progress, undefined, plan.projections)
      // If authoritative scoped rebuild confirmed access denial, stop immediately and never commit an older anchor.
      if (page.sessions.some(entry => entry.uid === uid && !entry.accessible)) {
        return { plan, rebuilt: false, accessible: false, lastTicket }
      }
      if (needsCache) {
        const nextRanges = await this.timeline.sync<{ resume?: Record<string, unknown>; cached?: Record<string, unknown> }>({ action: 'ranges', account, epoch: plan.epoch, uid })
        // Always pass `cached` (even `{}`) after cache_required so backend `arg.Cached != nil` completes handshake;
        // omit `resume` whenever checkpoint is non-empty.
        ranges = pickRanges(nextRanges, Boolean(plan.checkpoint), true)
        continue
      }
      if (page.retry) throw new Error('message-sync-upstream-pending')
      if (!page.hasMore) return { plan, rebuilt: true, accessible: true, lastTicket }
      ranges = 'cached' in ranges ? { cached: ranges.cached } : {}
    }
    throw new Error('message-sync-capacity')
  }
  private async syncSessionDiffInternal(
    uid: string,
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
    lane: 'background-read' | 'interactive-read',
  ): Promise<{ plan: ChatSyncPlan; outcome: 'settled' | 'unavailable' | 'cooled-down' | 'revoked' }> {
    if (Date.now() < this.sessionDiffUnavailableUntil) return { plan, outcome: 'unavailable' }
    const resetState = this.sessionDiffResets.get(uid)
    if (resetState && Date.now() < resetState.cooldownUntil) {
      this.scheduleRetry(Math.max(200, resetState.cooldownUntil - Date.now()))
      return { plan, outcome: 'cooled-down' }
    }
    if (resetState && resetState.cooldownUntil > 0) {
      // Cooldown expired: allow a fresh rebuild attempt instead of staying latched forever.
      this.sessionDiffResets.delete(uid)
    }
    const scope = JSON.stringify([this.runtime.config.environment, session.userId, uid])
    const sourceKey = await this.source.chatDirectorySourceKey(session.userId, uid)
    // Claim this session's realtime hint generation BEFORE issuing the network read;
    // release it only after its cursor commits so newer in-flight hints are never dropped.
    const claimedRealtimeGen = this.pendingRealtimeSourceKeys.get(sourceKey)
    const releaseSessionHint = (): void => {
      if (claimedRealtimeGen !== undefined && this.pendingRealtimeSourceKeys.get(sourceKey) === claimedRealtimeGen) {
        this.pendingRealtimeSourceKeys.delete(sourceKey)
      }
    }
    for (let pages = 0; pages < MAX_DIFF_PAGES; pages++) {
      this.assert(generation, signal)
      const cursor = await this.timeline.sync<ChatSyncSessionDualTrackCursor>({ action: 'session-cursor', account, uid })
      this.assert(generation, signal)
      if (cursor.accessible === false && !cursor.membershipRecheckPending) {
        releaseSessionHint()
        return { plan, outcome: 'revoked' }
      }
      // Reserve write ticket BEFORE issuing the network read so stale responses cannot beat newer foreground verdicts.
      const ticket = await this.timeline.syncTicket()
      let page: ChatSessionDiffPage
      try {
        page = await this.requestSessionDiff(uid, cursor.ready ? cursor.sessionPts : 0, cursor.membershipRevision, 100, session, signal, lane)
      } catch (error) {
        this.assert(generation, signal)
        if (isBackendRouteUnavailable(error)) {
          this.sessionDiffUnavailableUntil = Date.now() + DUAL_TRACK_UNAVAILABLE_COOLDOWN_MS
          return { plan, outcome: 'unavailable' }
        }
        throw error
      }
      this.assert(generation, signal)
      if (page.resetRequired && page.accessible) {
        const prevConsecutive = this.sessionDiffResets.get(uid)?.consecutive ?? 0
        if (prevConsecutive >= 1) {
          this.sessionDiffResets.set(uid, { consecutive: prevConsecutive + 1, cooldownUntil: Date.now() + RESET_COOLDOWN_MS })
          this.scheduleRetry(RESET_COOLDOWN_MS)
          return { plan, outcome: 'cooled-down' }
        }
        const rebuild = await this.rebuildSessionBaseline(uid, plan, account, session, key, generation, signal)
        plan = rebuild.plan
        if (!rebuild.accessible) {
          releaseSessionHint()
          return { plan, outcome: 'revoked' }
        }
        if (!rebuild.rebuilt) {
          // Never advance session_pts without a real authoritative baseline rebuild; fall back to account manifest.
          const claimedBeforeManifest = new Map(this.pendingRealtimeSourceKeys)
          plan = await this.runLegacyManifest(plan, account, session, key, generation, signal)
          this.releaseClaimedRealtimeKeys(claimedBeforeManifest)
          return { plan, outcome: 'settled' }
        }
        // Use the rebuild's final pre-request write ticket so self-written fences from the rebuild do not reject
        // this anchor, while any newer external foreground revocation after the rebuild still fences it out.
        const anchorTicket = rebuild.lastTicket ?? ticket
        plan = await this.timeline.sync<ChatSyncPlan>({
          action: 'commit-session-anchor',
          account,
          epoch: plan.epoch,
          uid,
          scope,
          sourceKey,
          sessionKind: page.sessionKind,
          headSessionPts: page.headSessionPts,
          membershipRevision: page.membershipRevision,
          expectedSessionPts: cursor.sessionPts,
          expectedMembershipRevision: cursor.membershipRevision,
          expectedAuthRevision: cursor.authRevision,
          clearRecheck: cursor.membershipRecheckPending,
          ticket: anchorTicket,
        })
        this.assert(generation, signal)
        releaseSessionHint()
        // Record consecutive reset only after rebuild + anchor commit succeeded.
        this.sessionDiffResets.set(uid, { consecutive: prevConsecutive + 1, cooldownUntil: 0 })
        if (plan.projections?.length) await this.update(plan.progress, undefined, plan.projections)
        return { plan, outcome: 'settled' }
      }
      this.sessionDiffResets.delete(uid)
      const workIds: Record<string, { eventId: string; itemKey: string }> = Object.create(null)
      for (const change of page.changes) {
        this.assert(generation, signal)
        if (!workIds[`${uid}:${change.relationUid}`]) {
          workIds[`${uid}:${change.relationUid}`] = {
            eventId: chatTimelineEventId(key, session.userId, this.runtime.config.environment, uid, `message:${uid}:${change.relationUid}`),
            itemKey: await this.source.chatTimelineItemKey(session.userId, uid, change.relationUid),
          }
        }
      }
      this.assert(generation, signal)
      plan = await this.timeline.sync<ChatSyncPlan>({
        action: 'commit-session-diff',
        account,
        epoch: plan.epoch,
        expectedCursor: cursor,
        page,
        scope,
        sourceKey,
        workIds,
        ticket,
        now: Date.now(),
      })
      this.assert(generation, signal)
      if (plan.projections?.length) await this.update(plan.progress, undefined, plan.projections)
      if (!page.accessible) {
        releaseSessionHint()
        return { plan, outcome: 'revoked' }
      }
      if (!page.hasMore) {
        releaseSessionHint()
        return { plan, outcome: 'settled' }
      }
    }
    throw new Error('message-sync-capacity')
  }
  private async recheckViaChatDetailFallback(
    pending: Array<{ uid: string; sourceKey: string }>,
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    generation: number,
    signal: AbortSignal,
  ): Promise<{ plan: ChatSyncPlan; progressed: boolean; sawTransient: boolean }> {
    let progressed = false
    let sawTransient = false
    for (const item of pending) {
      this.assert(generation, signal)
      const cursor = await this.timeline.sync<ChatSyncSessionDualTrackCursor>({ action: 'session-cursor', account, uid: item.uid })
      this.assert(generation, signal)
      if (!cursor.membershipRecheckPending) continue
      const ticket = await this.timeline.syncTicket()
      let accessible: boolean
      try {
        const raw = await this.runtime.authenticatedChatPost<{ current_member?: { status?: number } }>(
          '/api/v1/chats/detail',
          { chat_session_uid: item.uid },
          session,
          signal,
          { lane: 'background-read', traffic: 'message-sync', cancelWhenUnobserved: true, key: `recheck-detail:${item.uid}` },
        )
        this.assert(generation, signal)
        accessible = raw?.current_member?.status === 1
      } catch (error) {
        this.assert(generation, signal)
        if (isAuthoritativeChatDetailDenial(error)) {
          accessible = false
        } else {
          // Transient error: continue checking remaining sessions in the batch and schedule exponential backoff.
          sawTransient = true
          continue
        }
      }
      const scope = JSON.stringify([this.runtime.config.environment, session.userId, item.uid])
      try {
        plan = await this.timeline.sync<ChatSyncPlan>({
          action: 'resolve-recheck',
          account,
          epoch: plan.epoch,
          uid: item.uid,
          scope,
          sourceKey: item.sourceKey,
          accessible,
          expectedAuthRevision: cursor.authRevision,
          ticket,
        })
        this.assert(generation, signal)
        progressed = true
        if (plan.projections?.length) await this.update(plan.progress, undefined, plan.projections)
      } catch (error) {
        this.assert(generation, signal)
        if (error instanceof Error && error.message === 'message-sync-stale') {
          sawTransient = true
          continue
        }
        throw error
      }
    }
    if (sawTransient) {
      const backoff = Math.min(30_000, 5000 * 2 ** Math.min(3, this.failures++))
      const cooldownRemaining = this.sessionDiffUnavailableUntil - Date.now()
      this.scheduleRetry(cooldownRemaining > 0 ? Math.min(backoff, Math.max(5000, cooldownRemaining)) : backoff)
    }
    return { plan, progressed, sawTransient }
  }
  private async recheckPendingMemberships(
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<ChatSyncPlan> {
    for (let batch = 0; batch < 8; batch++) {
      this.assert(generation, signal)
      const pending = await this.timeline.sync<Array<{ uid: string; sourceKey: string }>>({
        action: 'pending-rechecks',
        account,
        limit: MAX_RECHECK_SESSIONS_PER_DRAIN,
      })
      if (!pending.length) return plan
      if (Date.now() < this.sessionDiffUnavailableUntil) {
        const fb = await this.recheckViaChatDetailFallback(pending, plan, account, session, generation, signal)
        plan = fb.plan
        if (!fb.progressed || fb.sawTransient || pending.length < MAX_RECHECK_SESSIONS_PER_DRAIN) return plan
        continue
      }
      let progressed = false
      let sawStale = false
      let sawUnavailable = false
      for (const item of pending) {
        this.assert(generation, signal)
        try {
          const res = await this.syncSessionDiffInternal(item.uid, plan, account, session, key, generation, signal, 'background-read')
          plan = res.plan
          if (res.outcome === 'unavailable') {
            sawUnavailable = true
            break
          }
          if (res.outcome === 'settled' || res.outcome === 'revoked') progressed = true
        } catch (error) {
          this.assert(generation, signal)
          if (error instanceof Error && error.message === 'message-sync-stale') {
            sawStale = true
            continue
          }
          throw error
        }
      }
      if (sawUnavailable) {
        const fb = await this.recheckViaChatDetailFallback(pending, plan, account, session, generation, signal)
        plan = fb.plan
        if (!fb.progressed || fb.sawTransient || pending.length < MAX_RECHECK_SESSIONS_PER_DRAIN) return plan
        continue
      }
      if (sawStale && !progressed) {
        // Bounded short retry so a foreground fence collision never leaves membership_recheck_pending stranded.
        this.scheduleRetry(1000)
        return plan
      }
      if (!progressed || pending.length < MAX_RECHECK_SESSIONS_PER_DRAIN) {
        if (sawStale) this.scheduleRetry(1000)
        return plan
      }
    }
    // More recheck batches remain beyond the bounded per-run budget; schedule immediate continuation.
    this.dirty = true
    return plan
  }
  private releaseClaimedRealtimeKeys(claimed: ReadonlyMap<string, number>): void {
    for (const [k, gen] of claimed) {
      if (this.pendingRealtimeSourceKeys.get(k) === gen) this.pendingRealtimeSourceKeys.delete(k)
    }
  }
  private async drainRealtimeGroupSessions(
    plan: ChatSyncPlan,
    account: string,
    session: ArkmeSessionCredentials,
    key: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<ChatSyncPlan> {
    if (!this.pendingRealtimeSourceKeys.size || Date.now() < this.dualTrackUnavailableUntil) return plan
    const snapshot = new Map(this.pendingRealtimeSourceKeys)
    const batchKeys = [...snapshot.keys()]
    const touchedUids = await this.timeline.sync<string[]>({ action: 'resolve-uids', account, sourceKeys: batchKeys })
    if (!touchedUids.length) {
      this.releaseClaimedRealtimeKeys(snapshot)
      return plan
    }
    const activeUid = this.preferredConversation?.userId === session.userId ? this.preferredConversation.uid : undefined
    const resolvedSourceKeys = new Set<string>()
    const deferredSourceKeys = new Set<string>()
    for (const uid of touchedUids) {
      const sk = await this.source.chatDirectorySourceKey(session.userId, uid)
      resolvedSourceKeys.add(sk)
      if (uid === activeUid && !this.activeConversationAtTail) {
        deferredSourceKeys.add(sk)
        this.pendingSessionDiffOnTail = true
        continue
      }
      this.assert(generation, signal)
      const res = await this.syncSessionDiffInternal(uid, plan, account, session, key, generation, signal, 'background-read').catch(error => {
        this.assert(generation, signal)
        if (error instanceof Error && error.message === 'message-sync-stale') return { plan, outcome: 'cooled-down' as const }
        throw error
      })
      plan = res.plan
      if (res.outcome === 'unavailable') {
        const claimedBeforeManifest = new Map(this.pendingRealtimeSourceKeys)
        plan = await this.runLegacyManifest(plan, account, session, key, generation, signal)
        this.releaseClaimedRealtimeKeys(claimedBeforeManifest)
        break
      }
    }
    // Release only keys that did not resolve to any known session; resolved sessions release per-session inside syncSessionDiffInternal.
    for (const [k, gen] of snapshot) {
      if (!resolvedSourceKeys.has(k) && this.pendingRealtimeSourceKeys.get(k) === gen) {
        this.pendingRealtimeSourceKeys.delete(k)
      }
    }
    let hasActionableRemaining = false
    for (const k of this.pendingRealtimeSourceKeys.keys()) {
      if (!deferredSourceKeys.has(k)) {
        hasActionableRemaining = true
        break
      }
    }
    if (hasActionableRemaining) {
      this.dirty = true
      this.pendingTrigger ??= 'realtime'
    }
    return plan
  }
  private async identify(page: ChatSyncPage, session: ArkmeSessionCredentials, key: string, signal: AbortSignal): Promise<void> {
    for (const entry of page.sessions) {
      signal.throwIfAborted()
      entry.scope = JSON.stringify([this.runtime.config.environment, session.userId, entry.uid])
      entry.sourceKey = await this.source.chatDirectorySourceKey(session.userId, entry.uid)
      for (const work of entry.work) {
        work.eventId = chatTimelineEventId(key, session.userId, this.runtime.config.environment, entry.uid, `message:${entry.uid}:${work.id}`)
        work.itemKey = await this.source.chatTimelineItemKey(session.userId, entry.uid, work.id)
      }
      if (page.manifest || !entry.accessible) continue
      const raw = (page.bodies.get(entry.uid) ?? []).filter(body => body.state === 'available')
      if (!raw.length) continue
      // Reuse the same body projection as the live tail. No directory scan or read ACK.
      const project = () => this.chat.chatTimelineItems(
        { items: raw },
        session,
        entry.uid,
        entry.kind === 2 ? 'group_chat' : 'private_chat',
        undefined,
        signal,
        { prefetchHistoricalAvatars: false, backgroundMediaProjection: true },
      )
      const items = await this.runtime.runBackgroundMessageProjection(project)
      const byKey = new Map(items.map(item => [item.timelineItemKey, item]))
      for (const work of entry.work) {
        if (work.state !== 'available') continue
        const item = byKey.get(work.itemKey)
        if (!item) throw new Error('message-sync-body-incomplete')
        work.event = { kind: 'message', source: 'messages', eventId: work.eventId!, occurredAtMillis: item.sendAtMillis,
          orderTie: work.id, contentStatus: 'available', item: { ...item, timelineEventId: work.eventId! } }
      }
    }
  }
  private async run(generation: number, signal: AbortSignal): Promise<void> {
    let plan: ChatSyncPlan | undefined, account = ''
    try {
      const session = await this.runtime.accountScopedSession()
      this.assert(generation, signal)
      if (!session) return
      account = `${this.runtime.config.environment}:${session.userId}`
      plan = await this.timeline.sync<ChatSyncPlan>({ action: 'begin', account })
      this.assert(generation, signal); this.update(plan.progress)
      const key = await this.runtime.stateStore.uniqueCode()
      const dualTrackAvailable = () => Date.now() >= this.dualTrackUnavailableUntil
      let cooledDown = false
      if (plan.progress.phase === 'discovering') {
        const runBaselineAndPostDiff = async (currentPlan: ChatSyncPlan): Promise<ChatSyncPlan> => {
          let activePlan = currentPlan
          for (let attempt = 0; attempt < 2; attempt++) {
            const claimedBeforeManifest = new Map(this.pendingRealtimeSourceKeys)
            activePlan = await this.runLegacyManifest(activePlan, account, session, key, generation, signal)
            // A full account manifest covers only realtime group hints claimed before the scan began.
            this.releaseClaimedRealtimeKeys(claimedBeforeManifest)
            if (!dualTrackAvailable() || !activePlan.dualTrack?.postAnchorDiffPending) return activePlan
            const post = await this.drainAccountDiff(activePlan, account, session, key, generation, signal)
            activePlan = post.plan
            cooledDown = post.cooledDown
            if (cooledDown || !post.needsRebuild) return activePlan
          }
          // Bounded rebuild cap reached while still requesting rebuild; keep discovering=1 and retry after cooldown.
          cooledDown = true
          this.scheduleRetry(RESET_COOLDOWN_MS)
          return activePlan
        }
        if (dualTrackAvailable() && plan.dualTrack?.accountPtsReady && plan.dualTrack.pendingAccountPtsAnchor < 0) {
          const outcome = await this.drainAccountDiff(plan, account, session, key, generation, signal)
          plan = outcome.plan
          cooledDown = outcome.cooledDown
          // Startup and non-resumed reconnects (`catchup`) still perform bounded incremental manifest catch-up
          // so non-active group chats (excluded from account_pts by backend contract) recover missed messages.
          if (!cooledDown && (outcome.fellBackToLegacy || outcome.needsRebuild || this.trigger === 'catchup')) {
            plan = await runBaselineAndPostDiff(plan)
          }
        } else if (dualTrackAvailable()) {
          if ((plan.dualTrack?.pendingAccountPtsAnchor ?? -1) < 0) {
            try {
              const probe = await this.requestAccountDiff(0, 1, session, signal)
              this.assert(generation, signal)
              plan = await this.timeline.sync<ChatSyncPlan>({
                action: 'stage-account-anchor',
                account,
                epoch: plan.epoch,
                anchorHead: probe.headAccountPts,
                rebuildBaseline: true,
              })
              this.assert(generation, signal)
            } catch (error) {
              this.assert(generation, signal)
              if (isBackendRouteUnavailable(error)) {
                this.dualTrackUnavailableUntil = Date.now() + DUAL_TRACK_UNAVAILABLE_COOLDOWN_MS
              } else {
                throw error
              }
            }
          }
          plan = await runBaselineAndPostDiff(plan)
        } else {
          const claimedBeforeManifest = new Map(this.pendingRealtimeSourceKeys)
          plan = await this.runLegacyManifest(plan, account, session, key, generation, signal)
          this.releaseClaimedRealtimeKeys(claimedBeforeManifest)
        }
        if (!cooledDown) {
          if (this.preferredConversation?.userId === session.userId && dualTrackAvailable()) {
            if (!this.activeConversationAtTail) {
              this.pendingSessionDiffOnTail = true
            } else {
              const res = await this.syncSessionDiffInternal(
                this.preferredConversation.uid,
                plan,
                account,
                session,
                key,
                generation,
                signal,
                'interactive-read',
              )
              plan = res.plan
            }
          }
          plan = await this.timeline.sync<ChatSyncPlan>({ action: 'freeze', account, epoch: plan.epoch })
          this.assert(generation, signal); this.update(plan.progress)
        }
      }
      // Run durable membership rechecks and queued non-active group catch-ups independently of the
      // discovery phase so frozen cycles can never drop group wakeups or deadlock body hydration.
      plan = await this.recheckPendingMemberships(plan, account, session, key, generation, signal)
      if (!cooledDown) {
        plan = await this.drainRealtimeGroupSessions(plan, account, session, key, generation, signal)
      }
      // At most 400 identities resident, 2 HTTP responses and one writer commit.
      for (;;) {
        this.assert(generation, signal)
        const pending = await this.timeline.sync<ChatSyncBatch[]>({ action: 'pending', account, epoch: plan.epoch, now: Date.now(), limit: 400 })
        if (!pending.length) break
        plan = await this.hydratePending(pending, plan, account, session, key, generation, signal)
      }
      plan = await this.timeline.sync<ChatSyncPlan>({ action: 'status', account })
      this.assert(generation, signal)
      const remainingRechecks = await this.timeline.sync<Array<{ uid: string; sourceKey: string }>>({ action: 'pending-rechecks', account, limit: 1 })
      this.assert(generation, signal)
      if (plan.progress.pending > 0 || remainingRechecks.length > 0) {
        this.trigger = 'catchup'
        this.update({ ...plan.progress, phase: 'paused' })
        if (!this.timer) this.scheduleRetry(Math.max(2000, (plan.progress.retryAtMillis ?? 0) - Date.now()))
      } else if (!cooledDown) {
        plan = await this.timeline.sync<ChatSyncPlan>({ action: 'finish', account, epoch: plan.epoch })
        this.assert(generation, signal); this.update(plan.progress); this.failures = 0
      }
    } catch (error) {
      if (signal.aborted || generation !== this.generation || this.disposed) return
      if (error instanceof ArkmePluginError && error.upstreamStatus === 404) { this.update({ ...idle(account), phase: 'unsupported' }); return }
      const message = error instanceof Error ? error.message : ''
      const reason: ArkmeMessageSyncProgress['reason'] = message.includes('capacity') ? 'capacity'
        : /storage|Timeline storage|SQLITE/.test(message) ? 'storage'
          : error instanceof ArkmePluginError && (error.upstreamStatus === 401 || error.code === 'login-expired') ? 'authentication' : 'network'
      const delay = Math.max(error instanceof ArkmePluginError ? error.retryAfterMillis ?? 0 : 0, Math.min(60000, 2000 * 2 ** Math.min(5, this.failures++)))
      this.trigger = 'catchup'
      this.update({ ...(plan?.progress ?? (this.progress.accountKey === account ? this.progress : idle(account))), phase: 'paused', reason, retryAtMillis: Date.now() + delay })
      const transport = error instanceof ArkmePluginError && error.code === 'arkme-network-error'
        && error.retryAfterMillis === undefined
      // A newly accepted stream can wake a failed transport read once.
      // Upstream Retry-After, overload and durable-work backoff still apply.
      if (reason !== 'authentication' && !(transport && this.pendingTrigger === 'catchup' && this.dirty)) {
        this.scheduleRetry(delay, transport)
      }
    }
  }
  private async hydratePending(pending: ChatSyncBatch[], plan: ChatSyncPlan, account: string,
    session: ArkmeSessionCredentials, key: string, generation: number, signal: AbortSignal): Promise<ChatSyncPlan> {
    const batches: Record<string, string[]>[] = []; let wanted: Record<string, string[]> = {}, count = 0
    for (const entry of pending) for (const work of entry.work) {
      if (count === 100 || !(entry.uid in wanted) && Object.keys(wanted).length === 50) { batches.push(wanted); wanted = {}; count = 0 }
      ;(wanted[entry.uid] ??= []).push(work.id); count++
    }
    if (count) batches.push(wanted)
    let next = 0
    type Flight = { wanted: Record<string, string[]>; ticket: number; response: Promise<ChatSyncPage> }
    const flights: Flight[] = []
    const launch = async () => {
      while (flights.length < 2 && next < batches.length) {
        this.assert(generation, signal)
        const ticket = await this.timeline.syncTicket(), wanted = batches[next++]!
        const response = this.request({ mode: 'bodies', checkpoint: plan.checkpoint, bodies: wanted }, session, signal)
        void response.catch(() => undefined)
        flights.push({ wanted, ticket, response })
      }
    }
    try {
      await launch()
      while (flights.length) {
        const flight = flights.shift()!, page = await flight.response
        this.assert(generation, signal)
        this.validateBodies(page.sessions, flight.wanted)
        if (page.sessions.some(s => s.accessible && s.membership !== Number(s.position.membership_version))) this.dirty = true
        // Permit the next I/O while preparing/committing this bounded page.
        await launch()
        await this.identify(page, session, key, signal)
        this.assert(generation, signal)
        const { bodies: _bodies, ...stored } = page
        plan = await this.timeline.sync<ChatSyncPlan>({ action: 'commit', account, epoch: plan.epoch, expectedCheckpoint: plan.checkpoint, page: stored, ticket: flight.ticket, now: Date.now() })
        this.assert(generation, signal)
        // Notify only after commit. Consumers reread durable bodies, never
        // publish the HTTP payload that may have lost an invalidation race.
        const peers = new Set<number>()
        if (this.trigger === 'catchup' && this.resolveInteractionSources && plan.committedGroupBodies) {
          for (const entry of page.sessions) {
            if (entry.kind !== 2 || !entry.accessible) continue
            const committed = new Set(plan.committedGroupBodies[entry.uid] ?? [])
            for (const body of page.bodies.get(entry.uid) ?? []) {
              if (typeof body.rel_uid !== 'string' || !committed.has(body.rel_uid)) continue
              const sequence = Number((body.relation as { seq?: number } | undefined)?.seq)
              for (const peer of groupInteractionPeers({ items: [body] }, session.userId, sequence - 1, sequence) ?? []) peers.add(peer)
            }
          }
        }
        const interactionSourceKeys = peers.size ? this.resolveInteractionSources?.(session.userId, [...peers]) : undefined
        await this.update(plan.progress, page.sessions.flatMap(entry => entry.sourceKey ? [entry.sourceKey] : []), plan.projections, interactionSourceKeys)
        if (this.trigger === 'catchup' && plan.unreadPreviews?.length) {
          void this.refreshUnread?.(session, plan.unreadPreviews, signal).catch(() => undefined)
        }
      }
    } finally { await Promise.allSettled(flights.map(f => f.response)) }
    return plan
  }
  private scheduleRetry(delay: number, transport = false): void {
    this.pendingTrigger = 'catchup'
    if (this.timer) clearTimeout(this.timer)
    this.timerKind = transport ? 'transport-retry' : 'retry'
    this.timer = setTimeout(() => { this.timer = undefined; this.timerKind = undefined; void this.launch() }, delay)
    this.timer.unref?.()
  }
  private validateBodies(sessions: ChatSyncSession[], wanted: Record<string, string[]>): void {
    if (sessions.length !== Object.keys(wanted).length) throw new Error('message-sync-body-incomplete')
    for (const session of sessions) {
      const ids = wanted[session.uid]
      if (!ids || session.accessible && (ids.length !== session.work.length || session.work.some(work => !ids.includes(work.id)))) throw new Error('message-sync-body-incomplete')
    }
  }
}
