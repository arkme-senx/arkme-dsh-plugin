import { groupInteractionPeers } from './chat-realtime-service.js'
import { CHAT_MESSAGE_SYNC_SESSION_ROUTE, parseChatSyncPage, type ArkmeMessageSyncProgress, type ChatSyncBatch, type ChatSyncPage, type ChatSyncPlan, type ChatSyncProjection, type ChatSyncSession, type ChatSyncUnreadPreview } from '../chat-message-sync.js'
import { chatTimelineEventId } from './timeline-event-id.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'
import { isBackendRouteUnavailable } from './service-error.js'
import type { UnifiedChatTimelineService } from './unified-chat-timeline-service.js'
import type { SourceService } from './source-service.js'
import type { ChatService } from './chat-service.js'
import type { ArkmeChatClientEvent } from '../types.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'

const ROUTE = '/api/v1/chat/sync/account'
const idle = (accountKey = ''): ArkmeMessageSyncProgress => ({ accountKey, cycle: 0, revision: 0, phase: 'idle', completed: 0, total: 0, pending: 0, terminal: 0 })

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
  private scopedSyncUnavailable = false
  private readonly restrictedSources = new Set<string>()
  private readonly unsubscribe?: () => void
  constructor(private readonly runtime: ServiceRuntime, private readonly timeline: UnifiedChatTimelineService,
    private readonly source: SourceService, private readonly chat: ChatService,
    private readonly publish: (progress: ArkmeMessageSyncProgress, sourceKeys?: string[], projections?: ChatSyncProjection[], interactionSourceKeys?: string[]) => void | Promise<void>,
    private readonly refreshUnread?: (session: ArkmeSessionCredentials, previews: ChatSyncUnreadPreview[], signal: AbortSignal) => Promise<void>,
    private readonly resolveInteractionSources?: (userId: number, peers: readonly number[]) => string[] | undefined) {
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
    this.preferredConversation = undefined; this.scopedSyncUnavailable = false; this.restrictedSources.clear()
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
    else if (event.type === 'sessions-delta' || event.type === 'timeline-changed' || event.type === 'members-invalidated') this.wake(5000, 'realtime')
  }
  preferConversation(userId: number, uid?: string): void {
    this.preferredConversation = uid ? { userId, uid } : undefined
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
      const project = () => this.chat.chatTimelineItems({ items: raw }, session, entry.uid, entry.kind === 2 ? 'group_chat' : 'private_chat', undefined, signal)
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
      if (plan.progress.phase === 'discovering') {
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
            plan = await this.timeline.sync<ChatSyncPlan>({ action: 'manifest', account, epoch: plan.epoch, expectedCheckpoint: plan.checkpoint, page: stored, ticket, now: Date.now() })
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
        plan = await this.timeline.sync<ChatSyncPlan>({ action: 'freeze', account, epoch: plan.epoch })
        this.assert(generation, signal); this.update(plan.progress)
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
      if (plan.progress.pending > 0) {
        this.trigger = 'catchup'
        this.update({ ...plan.progress, phase: 'paused' })
        this.scheduleRetry(Math.max(2000, (plan.progress.retryAtMillis ?? 0) - Date.now()))
      } else {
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
