// PARITY_SPEC: docs/feature-parity/reaction-notice-ux-and-fast-jump.md (跨端对齐必读：表态点击展开、就地分批已读、跳转非阻塞与自适应轮询)
import { callReaction, traceReactionApplied } from './reaction-transport.js'
import { reactionPreview } from './reaction-preview-store.js'
import type { ReactionNotification, ReactionNotificationPage, ReactionRequest } from '../reaction-contract.js'

type Transport = (request: ReactionRequest, signal: AbortSignal) => Promise<unknown>
export interface ReactionAckResult {
 acknowledged: number
 failed: number
 error?: string
}

const REACTION_NOTIFICATION_POLL_STEPS_MS = [2_000, 5_000, 15_000, 30_000] as const
const REACTION_ACK_BATCH_SIZE = 50
const REACTION_ACKNOWLEDGED_LIMIT = 1_000

/** One foreground inbox per account/window. Server revisions own read state. */
export class ReactionNotifications {
 private scope?: string
 private controller = new AbortController()
 private listeners = new Set<() => void>()
 private rows: ReactionNotification[] = []
 private historyRows: ReactionNotification[] = []
 private historyInflight: Promise<void> | undefined
 private historyUsers = 0
 private ackGeneration = 0
 private historyRefreshAgain = false
 private historyRefreshedAt = 0
 historyError = ''
 private version = 0
 private inflight: Promise<void> | undefined
 private refreshAgain = false
 private highlightRevision = 0
 private highlight: { revision: number; sourceKey: string | undefined; itemUid: string; rows: ReactionNotification[]; active: boolean; expressionIdentity?: string } | undefined
 private highlightTimer: ReturnType<typeof setTimeout> | undefined
 private viewing = new Map<string, number>()
 private reading = new Set<string>()
 private acking = new Map<string, number>()
 private ackChain: Promise<void> = Promise.resolve()
 private acknowledged = new Map<string, number>()
 private acknowledgedEvicted = false
 private timer: ReturnType<typeof setTimeout> | undefined
 private pollStep = 0
 private retryMillis: number = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
 private users = 0
 error = ''
 hasMore = false
 constructor(private transport: Transport = callReaction) {}
 subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
 getSnapshot = () => this.version
 private publish() { this.version++; for (const fn of this.listeners) fn() }
 private isCleared(row: Pick<ReactionNotification, 'id' | 'revision'>) {
  return Math.max(this.acknowledged.get(row.id) ?? 0, this.acking.get(row.id) ?? 0) >= row.revision
 }
 forSource(scope: string | undefined, sourceKey: string | undefined) {
  return scope === this.scope && sourceKey ? this.rows.filter(row => row.sourceKey === sourceKey && !this.isCleared(row)) : []
 }
 forAccount(scope: string | undefined) {
  return scope === this.scope ? this.rows.filter(row => !this.isCleared(row)) : []
 }
 hasMoreForScope(scope: string | undefined) {
  return scope === this.scope && this.hasMore
 }
 forHistory(scope: string | undefined) { return scope === this.scope ? [...this.historyRows] : [] }
 acquireHistory(scope: string) {
  const release = this.acquire(scope)
  this.historyUsers++
  void this.refreshHistory()
  return () => { if (scope === this.scope) this.historyUsers--; release() }
 }
 async refreshHistory(): Promise<void> {
  if (this.historyInflight) { this.historyRefreshAgain = true; return this.historyInflight }
  if (!this.scope || this.controller.signal.aborted) return
  const scope = this.scope, signal = this.controller.signal, generation = this.ackGeneration
  this.historyRefreshAgain = false
  this.historyRefreshedAt = Date.now()
  const operation = (async () => {
   try {
    const rows: ReactionNotification[] = [], cursors = new Set([''])
    let cursor = ''
    do {
     const page = await this.transport({ action: 'notifications', accountKey: scope, after_id: cursor, limit: 50, include_read: true }, signal) as ReactionNotificationPage
     if (signal.aborted) return
     rows.push(...page.items)
     if (!page.has_more) break
     if (!page.after_id || cursors.has(page.after_id)) throw new Error('表态通知加载不完整')
     cursors.add(page.after_id)
     cursor = page.after_id
    } while (true)
    if (signal.aborted) return
    if (generation !== this.ackGeneration) { this.historyRefreshAgain = true; return }
    // ACKs completed during a read must not restore the old unread marker.
    this.historyRows = rows.map(row => this.isCleared(row) ? { ...row, unread: false } : row)
    this.historyError = ''; this.publish()
   } catch {
    if (!signal.aborted) { this.historyError = '表态通知暂时无法加载，请重试'; this.publish() }
   }
  })()
  this.historyInflight = operation
  try { await operation } finally {
   if (!signal.aborted) {
    this.historyInflight = undefined
    if (this.historyRefreshAgain) await this.refreshHistory()
   }
  }
 }
 beginViewing(sourceKey: string, itemUid: string) {
  clearTimeout(this.highlightTimer); this.highlightTimer = undefined
  const activeRows = this.rows.filter(row => row.sourceKey === sourceKey && row.itemUid === itemUid && !this.isCleared(row))
  this.highlight = { revision: ++this.highlightRevision, sourceKey, itemUid, rows: activeRows, active: false }
  this.viewing.clear()
  for (const row of activeRows) this.viewing.set(row.id, row.revision)
  this.publish()
 }
 beginHistoryViewing(scope: string, sourceKey: string | undefined, itemUid: string, expressionIdentity: string) {
  if (scope !== this.scope) return
  clearTimeout(this.highlightTimer); this.highlightTimer = undefined
  this.viewing.clear()
  this.highlight = { revision: ++this.highlightRevision, sourceKey, itemUid, rows: [], active: false, expressionIdentity }
  this.publish()
 }
 hasHistoryHighlight(scope: string, sourceKey: string | undefined, itemUid: string) {
  return scope === this.scope && this.highlight?.sourceKey === sourceKey && this.highlight?.itemUid === itemUid && this.highlight.expressionIdentity !== undefined
 }
 startHighlights(scope: string, sourceKey: string | undefined, itemUid: string) {
  const highlight = this.highlight
  if (scope !== this.scope || !highlight || highlight.sourceKey !== sourceKey || highlight.itemUid !== itemUid || highlight.active) return
  highlight.active = true
  this.highlightTimer = setTimeout(() => { if (this.highlight === highlight) { this.highlight = undefined; this.publish() } }, 2300)
  this.publish()
 }
 highlights(scope: string, sourceKey: string | undefined, itemUid: string | undefined) {
  const highlight = this.highlight
  return scope === this.scope && highlight?.active && highlight.sourceKey === sourceKey && highlight.itemUid === itemUid ? highlight : undefined
 }
 canAcknowledge(scope: string, item: ReactionNotification) {
  return scope === this.scope && this.viewing.get(item.id) === item.revision
 }
 acquire(scope: string) {
  if (this.scope !== scope || this.controller.signal.aborted) {
   this.stop()
   this.scope = scope
   this.controller = new AbortController()
   this.rows = []
   this.historyRows = []
   this.historyRefreshedAt = 0
   this.historyError = ''
   this.reading.clear()
   this.acking.clear()
   this.ackChain = Promise.resolve()
   this.viewing.clear()
   this.acknowledged.clear()
   this.acknowledgedEvicted = false
   this.pollStep = 0
   this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
   this.hasMore = false
   this.error = ''
   this.publish()
  }
  this.users++
  if (this.users === 1 && typeof document !== 'undefined') { document.addEventListener('visibilitychange', this.visibility); this.visibility() }
  return () => { if (this.scope === scope && --this.users === 0) this.stop() }
 }
 private stop() {
  clearTimeout(this.highlightTimer)
  this.highlight = undefined
  this.viewing.clear()
  this.reading.clear()
  this.acking.clear()
  this.ackChain = Promise.resolve()
  clearTimeout(this.timer)
  this.timer = undefined
  this.controller.abort()
  this.inflight = undefined
  this.refreshAgain = false
  this.historyInflight = undefined
  this.historyRefreshAgain = false
  this.historyUsers = 0
  this.users = 0
  this.pollStep = 0
  this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibility)
 }
 private visibility = () => {
  clearTimeout(this.timer)
  this.timer = undefined
  if (document.hidden) return
  this.pollStep = 0
  this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
  void this.refresh()
  if (this.historyUsers) void this.refreshHistory()
 }
 async refresh(): Promise<void> {
  if (this.inflight) return this.inflight
  if (!this.scope || this.controller.signal.aborted) return
  clearTimeout(this.timer)
  this.timer = undefined
  const scope = this.scope, signal = this.controller.signal, generation = this.ackGeneration
  this.refreshAgain = false
  const operation = (async () => {
   try {
    let cursor = '', hasMore = false
    const rows: ReactionNotification[] = []
    // Keep at most 200 actor/message rows; remaining persisted reminders enter as these are read.
    for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
     const page = await this.transport({ action: 'notifications', accountKey: scope, after_id: cursor, limit: 50 }, signal) as ReactionNotificationPage
     if (signal.aborted) return
     traceReactionApplied(page, 'browser-notifications-received')
     rows.push(...page.items); hasMore = page.has_more
     if (!page.has_more) break
     if (!page.after_id || page.after_id === cursor) throw new Error('表态提醒加载不完整')
     cursor = page.after_id
    }
    if (generation !== this.ackGeneration && this.acknowledgedEvicted) {
     this.refreshAgain = true
     return
    }
    const isConfirmed = (row: Pick<ReactionNotification, 'id' | 'revision'>) =>
     (this.acknowledged.get(row.id) ?? 0) >= row.revision
    const visibleBefore = this.rows.filter(row => !this.isCleared(row))
    let next = rows.filter(row => !isConfirmed(row))
    const previous = new Map(this.rows.map(row => [row.id, row.revision]))
    const updated = next.filter(row => !this.isCleared(row) && previous.get(row.id) !== row.revision)
    // Warm known message snapshots before exposing their new notification preview.
    // No timeline reads for unknown messages; cold navigation prepares those normally.
    if (updated.length) await reactionPreview.prepareNotifications(scope, updated, signal)
    if (signal.aborted) return
    if (generation !== this.ackGeneration && this.acknowledgedEvicted) {
     this.refreshAgain = true
     return
    }
    next = next.filter(row => !isConfirmed(row))
    const visibleAfter = next.filter(row => !this.isCleared(row))
    const changed = this.error !== '' || this.hasMore !== hasMore || JSON.stringify(visibleBefore) !== JSON.stringify(visibleAfter)
    this.rows = next; this.hasMore = hasMore; this.error = ''
    if (changed || generation !== this.ackGeneration) {
     this.pollStep = 0
     this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
    } else {
     this.pollStep = Math.min(REACTION_NOTIFICATION_POLL_STEPS_MS.length - 1, this.pollStep + 1)
     this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[this.pollStep]!
    }
    if (changed) { this.publish(); if (this.historyUsers) void this.refreshHistory() }
   } catch (error) {
    if (!signal.aborted) {
     this.rows = []
     this.error = error instanceof Error ? error.message : '表态提醒暂时无法加载'
     this.pollStep = 0
     this.retryMillis = Math.min(120_000, Math.max(REACTION_NOTIFICATION_POLL_STEPS_MS[0], this.retryMillis * 2))
     this.publish()
    }
   }
  })()
  this.inflight = operation
  try { await operation } finally {
   if (!signal.aborted) {
    this.inflight = undefined
    if (this.refreshAgain) {
     this.refreshAgain = false
     void this.refresh()
    } else if (this.users && typeof document !== 'undefined' && !document.hidden) {
     this.timer = setTimeout(() => {
      void this.refresh()
      if (this.historyUsers && Date.now() - this.historyRefreshedAt >= 30_000) void this.refreshHistory()
     }, this.retryMillis)
    }
   }
  }
 }
 async seen(scope: string, items: readonly ReactionNotification[]): Promise<ReactionAckResult> {
  if (scope !== this.scope || this.controller.signal.aborted) return { acknowledged: 0, failed: 0 }
  const signal = this.controller.signal
  const frozenMap = new Map<string, number>()
  for (const item of items) {
   if (!item.id || item.revision < 1) continue
   const best = Math.max(frozenMap.get(item.id) ?? 0, item.revision)
   frozenMap.set(item.id, best)
  }
  const pending: { id: string; revision: number }[] = []
  for (const [id, revision] of frozenMap) {
   const covered = Math.max(this.acknowledged.get(id) ?? 0, this.acking.get(id) ?? 0)
   if (covered >= revision) continue
   pending.push({ id, revision })
  }
  if (!pending.length) return { acknowledged: 0, failed: 0 }
  for (const entry of pending) this.acking.set(entry.id, entry.revision)
  this.publish()

  const run = async (): Promise<ReactionAckResult> => {
   let acknowledged = 0
   let failed = 0
   let errorMessage: string | undefined
   for (let offset = 0; offset < pending.length; offset += REACTION_ACK_BATCH_SIZE) {
    const chunk = pending.slice(offset, offset + REACTION_ACK_BATCH_SIZE)
    if (signal.aborted || scope !== this.scope) {
     for (let idx = offset; idx < pending.length; idx++) {
      const entry = pending[idx]!
      if (this.acking.get(entry.id) === entry.revision) this.acking.delete(entry.id)
     }
     return { acknowledged, failed }
    }
    for (const entry of chunk) this.reading.add(entry.id)
    try {
     await this.transport({ action: 'notifications-read', accountKey: scope, items: chunk }, signal)
     if (signal.aborted || scope !== this.scope) return { acknowledged, failed }
     this.ackGeneration++
     for (const entry of chunk) {
      if (this.acking.get(entry.id) === entry.revision) this.acking.delete(entry.id)
      if (this.viewing.get(entry.id) === entry.revision) this.viewing.delete(entry.id)
      this.acknowledged.set(entry.id, Math.max(this.acknowledged.get(entry.id) ?? 0, entry.revision))
      if (this.acknowledged.size > REACTION_ACKNOWLEDGED_LIMIT) {
       this.acknowledged.delete(this.acknowledged.keys().next().value!)
       this.acknowledgedEvicted = true
      }
     }
     const chunkMap = new Map(chunk.map(entry => [entry.id, entry.revision]))
     this.historyRows = this.historyRows.map(row => (chunkMap.get(row.id) ?? 0) >= row.revision ? { ...row, unread: false } : row)
     this.rows = this.rows.filter(row => (chunkMap.get(row.id) ?? 0) < row.revision)
     acknowledged += chunk.length
    } catch (error) {
     if (signal.aborted || scope !== this.scope) return { acknowledged, failed }
     errorMessage = error instanceof Error && error.message.trim() ? error.message.trim() : '表态标记已读失败，请重试'
     for (let idx = offset; idx < pending.length; idx++) {
      const entry = pending[idx]!
      if (this.acking.get(entry.id) === entry.revision) this.acking.delete(entry.id)
      failed++
     }
     break
    } finally {
     if (!signal.aborted) for (const entry of chunk) this.reading.delete(entry.id)
    }
   }
   if (!signal.aborted && scope === this.scope) {
    this.publish()
    if (acknowledged > 0 && this.hasMore) {
     this.pollStep = 0
     this.retryMillis = REACTION_NOTIFICATION_POLL_STEPS_MS[0]
     if (this.inflight) this.refreshAgain = true
     else void this.refresh()
    }
   }
   return { acknowledged, failed, ...(errorMessage ? { error: errorMessage } : {}) }
  }

  const next = this.ackChain.then(run, run)
  this.ackChain = next.then(() => undefined, () => undefined)
  return next
 }
}
export const reactionNotifications = new ReactionNotifications()
