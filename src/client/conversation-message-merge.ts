import { matchesConversationSend } from './conversation-send-identity.js'
import type { ArkmeSourceSendResult, ArkmeTimelineItem } from '../types.js'
import type { ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
import { ConfirmedSendRetentionOwner } from './confirmed-send-retention.js'
import { ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS } from './conversation-memory-cache.js'
import { compareTimelineMessages } from './timeline-message-order.js'
import { retainPartialTimelineMedia } from './timeline-media.js'

// UI-only metadata survives immutable item updates but is never serialized to Host/cache APIs.
const presentationKey = Symbol('conversation-message-presentation')
const sendFailure = Symbol('conversation-message-send-failure')
const localSubmission = Symbol('conversation-message-local-submission')
interface SendFailure { state: 'failed' | 'uncertain'; message: string }
type PresentedMessage = ArkmeTimelineItem & { [presentationKey]?: string; [sendFailure]?: SendFailure | undefined; [localSubmission]?: true | undefined }
function messagePresentation(item: ArkmeTimelineItem): Pick<PresentedMessage, typeof presentationKey | typeof localSubmission> {
  const key = (item as PresentedMessage)[presentationKey]
  return key === undefined ? {} : { [presentationKey]: key, [localSubmission]: (item as PresentedMessage)[localSubmission] }
}
export function conversationMessageRenderKey(item: ArkmeTimelineItem): string {
  return (item as PresentedMessage)[presentationKey] ?? `message:${item.timelineEventId ?? item.itemUid}`
}
export function retainFileMessageRenderKey(item: ArkmeTimelineItem): ArkmeTimelineItem {
  if (!item.timelineEventId || (item as PresentedMessage)[presentationKey] !== undefined) return item
  return { ...item, [presentationKey]: `message:${item.itemUid}` } as PresentedMessage
}
export function conversationMessageSendFailure(item: ArkmeTimelineItem): SendFailure | undefined {
  return (item as PresentedMessage)[sendFailure]
}
export function conversationMessageAuditDisposition(item: Pick<ArkmeTimelineItem, 'auditStatus'>): 'pending' | 'rejected' | 'public' {
  if (item.auditStatus === 1) return 'pending'
  if (item.auditStatus === 3) return 'rejected'
  return 'public'
}
export function isConversationMessagePubliclyVisible(item: Pick<ArkmeTimelineItem, 'auditStatus'>): boolean {
  return conversationMessageAuditDisposition(item) === 'public'
}
function isAuthoritativeTimelineItem(item: ArkmeTimelineItem): boolean {
  return item.timelineEventId !== undefined || item.messageActionRef !== undefined
}
interface SupersededWatermark {
  readonly deleted: boolean
  readonly recordVersion?: number
  readonly expiresAtMillis: number
}
function positiveRecordVersion(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
function isPendingOrAwaitingProjection(item: ArkmeTimelineItem): boolean {
  return item.status === 0
    || item.awaitingTimelineProjection === true
    || item.localState === 'pending'
    || item.localState === 'failed'
}
function shouldEvictForSuperseded(item: ArkmeTimelineItem, watermark: SupersededWatermark): boolean {
  if (isPendingOrAwaitingProjection(item)) return true
  const itemVersion = positiveRecordVersion(item.recordVersion ?? item.version)
  if (watermark.deleted) {
    if (watermark.recordVersion !== undefined) {
      return itemVersion === undefined || itemVersion <= watermark.recordVersion
    }
    return itemVersion === undefined || itemVersion <= 1
  }
  if (watermark.recordVersion !== undefined) {
    return itemVersion === undefined || itemVersion < watermark.recordVersion
  }
  return itemVersion === undefined || itemVersion <= 1
}
export function conversationMessageDefaultUnread(item: ArkmeTimelineItem): boolean {
  return (item as PresentedMessage)[localSubmission] === true && item.status >= 0
    && isConversationMessagePubliclyVisible(item)
    && conversationMessageSendFailure(item) === undefined
}

export function mergeConversationMessages(current: ArkmeTimelineItem[], incoming: ArkmeTimelineItem[]): ArkmeTimelineItem[] {
  const identity = (item: ArkmeTimelineItem) => item.timelineEventId ?? item.itemUid
  const map = new Map<string, PresentedMessage>(current.map(item => [identity(item), item]))
  for (const item of incoming) {
    const key = identity(item)
    const candidate = map.get(item.itemUid)
    const previous = map.get(key) ?? (candidate && matchesConversationSend(candidate, item) ? candidate : undefined)
    const version = item.recordVersion ?? item.version ?? 0
    const previousVersion = previous?.recordVersion ?? previous?.version ?? 0
    // Live deltas and reads may arrive out of order. Keep the authoritative
    // record snapshot and its matching action reference together.
    if (previous?.status === 1 && item.status === 1 && version > 0 && previousVersion > 0
      && previousVersion > version) continue
    if (previous && identity(previous) !== key) map.delete(identity(previous))
    map.set(key, {
      ...retainPartialTimelineMedia(previous, item),
      ...messagePresentation(previous ?? item),
      [sendFailure]: item.status === 1 ? undefined : sendFailure in item ? conversationMessageSendFailure(item)
        : previous ? conversationMessageSendFailure(previous) : undefined,
      ...(previous?.aiPolish !== undefined && item.aiPolish === undefined ? { aiPolish: previous.aiPolish } : {}),
      ...(previous?.recordDurationMillis !== undefined && item.recordDurationMillis === undefined
        ? { recordDurationMillis: previous.recordDurationMillis } : {}),
      ...(previous?.editDurationMillis !== undefined && item.editDurationMillis === undefined
        ? { editDurationMillis: previous.editDurationMillis } : {}),
      ...(previous?.captureContext !== undefined && item.captureContext === undefined
        ? { captureContext: previous.captureContext } : {}),
      ...(previous?.locationCapture !== undefined && item.locationCapture === undefined
        ? { locationCapture: previous.locationCapture } : {}),
      ...(previous?.messageActionRef !== undefined && item.messageActionRef === undefined
        ? { messageActionRef: previous.messageActionRef } : {}),
      ...(previous?.mentions !== undefined && item.mentions === undefined
        ? { mentions: previous.mentions } : {}),
      ...(previous?.selfRole !== undefined && item.selfRole === undefined
        ? { selfRole: previous.selfRole } : {}),
      ...(previous?.auditStatus !== undefined && item.auditStatus === undefined && !isAuthoritativeTimelineItem(item)
        ? { auditStatus: previous.auditStatus } : {}),
    })
  }
  return [...map.values()].sort(compareTimelineMessages)
}

export function applyConversationSendResult(
  current: ArkmeTimelineItem[],
  optimisticItemUid: string,
  result: ArkmeSourceSendResult,
  fallback?: ArkmeTimelineItem,
): ArkmeTimelineItem[] {
  const returned = current.find(item => item.itemUid === result.itemUid)
  const optimistic = current.find(item => item.itemUid === optimisticItemUid)
  const candidate = returned ?? optimistic ?? fallback
  if (candidate === undefined) return current
  const { aiPolish: _optimisticAiPolish, auditStatus: previousAuditStatus, ...candidateBase } = candidate
  const base = {
    ...candidateBase,
    ...(result.status !== 1 && previousAuditStatus !== undefined ? { auditStatus: previousAuditStatus } : {}),
    ...(candidate.recordDurationMillis === undefined && optimistic?.recordDurationMillis !== undefined
      ? { recordDurationMillis: optimistic.recordDurationMillis } : {}),
    ...(candidate.editDurationMillis === undefined && optimistic?.editDurationMillis !== undefined
      ? { editDurationMillis: optimistic.editDurationMillis } : {}),
    ...(candidate.captureContext === undefined && optimistic?.captureContext !== undefined
      ? { captureContext: optimistic.captureContext } : {}),
    ...(candidate.mentions === undefined && optimistic?.mentions !== undefined
      ? { mentions: optimistic.mentions } : {}),
    ...(candidate.selfRole === undefined && optimistic?.selfRole !== undefined
      ? { selfRole: optimistic.selfRole } : {}),
  }
  const confirmed: PresentedMessage = {
    ...base,
    [localSubmission]: result.localState === 'failed' ? undefined : (base as PresentedMessage)[localSubmission],
    itemUid: result.itemUid,
    status: result.status,
    ...(result.sendAtMillis === undefined ? {} : { sendAtMillis: result.sendAtMillis }),
    ...(result.auditStatus === undefined ? {} : { auditStatus: result.auditStatus }),
    ...(result.messageActionRef === undefined ? {} : { messageActionRef: result.messageActionRef }),
    ...(result.recordTopicAssignmentRef === undefined ? {} : { recordTopicAssignmentRef: result.recordTopicAssignmentRef }),
    ...(result.sequence === undefined ? {} : { sequence: result.sequence }),
    ...(result.localState !== 'synced' || result.representation === undefined ? {} : { representation: result.representation }),
    ...(result.aiPolish === undefined ? {} : {
      aiPolish: result.aiPolish,
      ...(result.aiPolish.state === 'polished' && result.aiPolish.polishedText !== undefined
        ? { textContent: result.aiPolish.polishedText }
        : {}),
    }),
  }
  return mergeConversationMessages(
    current.filter(item => item.itemUid !== optimisticItemUid && item.itemUid !== result.itemUid),
    [confirmed],
  )
}


interface Submission {
  sourceKey: string
  originalUid: string
  relationUid?: string
  item: ArkmeTimelineItem
  pending: boolean
  removed?: boolean
  expiresAtMillis: number
}

/** One account-scoped merge owner for local sends, receipts, live deltas and read snapshots. */
export class ArkmeConversationMessageMergeOwner extends ConfirmedSendRetentionOwner<ArkmeTimelineItem> {
  private readonly submissions = new Map<string, Submission>()
  private readonly supersededWatermarks = new Map<string, SupersededWatermark>()
  constructor(private readonly capacity = 64) {
    super({ maxItems: capacity, ttlMillis: ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4,
      key: item => item.itemUid, canRetain: item => item.isMe && item.status >= 0,
      isAuthoritative: item => item.messageActionRef !== undefined, merge: mergeConversationMessages })
  }

  assertCanBegin(now = Date.now()): void {
    this.prune(now)
    if (this.submissions.size >= this.capacity && [...this.submissions.values()].every(entry => entry.pending)) {
      throw new Error('正在发送的消息较多，请等待发送完成后再试')
    }
  }

  begin(sourceKey: string, item: ArkmeTimelineItem, relationUid?: string): ArkmeTimelineItem {
    this.assertCanBegin()
    while (this.submissions.size >= this.capacity) {
      const completed = [...this.submissions].find(([, entry]) => !entry.pending)
      if (!completed) break
      this.submissions.delete(completed[0])
    }
    const previous = this.submissions.get(`${sourceKey}\0${item.itemUid}`)
    const presented = { ...item, ...(relationUid ? { timelineOrderTie: relationUid } : {}), [presentationKey]: conversationMessageRenderKey(previous?.item ?? item), [sendFailure]: undefined, [localSubmission]: true as const }
    this.submissions.set(`${sourceKey}\0${item.itemUid}`, {
      sourceKey, originalUid: item.itemUid, item: presented, pending: true, expiresAtMillis: Infinity,
      ...(relationUid === undefined ? {} : { relationUid }),
    })
    return presented
  }

  /** ACK can arrive after a read or live delta. Always upsert and keep newer record content. */
  confirm(sourceKey: string, originalUid: string, result: ArkmeSourceSendResult,
    fallback: ArkmeTimelineItem, current: ArkmeTimelineItem[]): ArkmeTimelineItem[] {
    const entry = this.submissions.get(`${sourceKey}\0${originalUid}`)
    if (entry?.removed) { this.submissions.delete(`${sourceKey}\0${originalUid}`); return current }
    const local = entry ? mergeConversationMessages([fallback], [entry.item])[0]! : fallback
    const updated = applyConversationSendResult([local], local.itemUid, result, fallback)[0]!
    const existing = current.find(item => local.timelineEventId
      ? item.timelineEventId === local.timelineEventId
      : item.itemUid === result.itemUid && (!entry?.relationUid || item.timelineOrderTie === entry.relationUid))
    const canonical = existing?.timelineEventId ? existing : local.timelineEventId ? local : undefined
    const confirmed = canonical ? mergeConversationMessages([updated], [canonical])[0]! : updated
    if (entry) {
      entry.item = confirmed
      entry.pending = false
      entry.expiresAtMillis = Date.now() + ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4
    } else if (result.localState === 'synced') super.retain(sourceKey, confirmed)
    return mergeConversationMessages(current.filter(item => item.timelineEventId
      || item.itemUid !== originalUid && item.itemUid !== result.itemUid), [confirmed])
  }

  /** Transfer to the durable file owner, or cancel a failed/cancelled request. */
  releasePending(sourceKey: string, originalUid: string): void {
    const key = `${sourceKey}\0${originalUid}`
    if (this.submissions.get(key)?.pending) this.submissions.delete(key)
  }

  /** Read-only check for whether a live canonical delta has already confirmed a pending submission. */
  confirmedSubmission(
    sourceKey: string,
    originalUid: string,
    relationUid?: string,
  ): ArkmeTimelineItem | undefined {
    const entry = this.submissions.get(`${sourceKey}\0${originalUid}`)
    if (entry === undefined || entry.removed) return undefined
    const relationMatches = !relationUid || !entry.item.timelineOrderTie || entry.item.timelineOrderTie === relationUid
    return entry.item.status === 1 && entry.item.timelineEventId !== undefined && relationMatches
      ? entry.item
      : undefined
  }

  /** Settle a definitely-not-written send without erasing a canonical live delta that arrived first. */
  settleNotWritten(
    sourceKey: string,
    originalUid: string,
    relationUid?: string,
  ): { confirmed: boolean; item?: ArkmeTimelineItem } {
    const key = `${sourceKey}\0${originalUid}`
    const entry = this.submissions.get(key)
    if (entry === undefined || entry.removed) {
      this.submissions.delete(key)
      return { confirmed: false }
    }
    const relationMatches = !relationUid || !entry.item.timelineOrderTie || entry.item.timelineOrderTie === relationUid
    if (entry.item.status === 1 && entry.item.timelineEventId !== undefined && relationMatches) {
      entry.pending = false
      entry.expiresAtMillis = Date.now() + ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4
      return { confirmed: true, item: entry.item }
    }
    this.submissions.delete(key)
    return { confirmed: false }
  }

  /** Discard only a local failed/uncertain submission without touching confirmed rows or other relations. */
  discardFailedSubmission(sourceKey: string, originalUid: string, relationUid?: string): boolean {
    const key = `${sourceKey}\0${originalUid}`
    const entry = this.submissions.get(key)
    if (entry === undefined || entry.pending || conversationMessageSendFailure(entry.item) === undefined) return false
    if (relationUid !== undefined && entry.relationUid !== undefined && entry.relationUid !== relationUid) return false
    this.submissions.delete(key)
    return true
  }

  fail(sourceKey: string, originalUid: string, message: string, uncertain: boolean, current: ArkmeTimelineItem[]): ArkmeTimelineItem[] {
    const entry = this.submissions.get(`${sourceKey}\0${originalUid}`)
    if (!entry || entry.removed) { this.releasePending(sourceKey, originalUid); return current }
    entry.pending = false
    // A live canonical message is stronger evidence than a lost HTTP response.
    if (entry.item.status !== 1 || !entry.item.timelineEventId) {
      entry.item = { ...entry.item, [sendFailure]: { state: uncertain ? 'uncertain' : 'failed', message } } as PresentedMessage
    }
    entry.expiresAtMillis = entry.item.status === 1 ? Date.now() + ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4 : Infinity
    return mergeConversationMessages(current, [entry.item])
  }

  override forget(sourceKey: string, ids: readonly string[]): void {
    super.forget(sourceKey, ids)
    const removed = new Set(ids)
    for (const [key, entry] of this.submissions) {
      if (entry.sourceKey === sourceKey && (removed.has(entry.originalUid) || removed.has(entry.item.itemUid))) {
        if (entry.pending) entry.removed = true
        else this.submissions.delete(key)
      }
    }
  }

  /**
   * Reconciles a send receipt whose server record was already edited (v2+) or deleted/non-active.
   * Always drops local optimistic submission state, retained pre-edit overlays, and awaiting-projection copies.
   * Applies monotonic version rules (shared across cache, view, refreshes, and late pagination):
   * - Active v2+ receipt (`status === 1`): evicts pending/unversioned/lower-version copies; keeps `itemVersion >= receiptVersion`.
   * - Deleted/non-active receipt (`status !== 1`): evicts copies through `receiptVersion`; keeps newer restored records (`itemVersion > receiptVersion`).
   */
  settleSuperseded(
    sourceKey: string,
    originalUid: string,
    result: Pick<ArkmeSourceSendResult, 'itemUid' | 'status' | 'recordVersion'>,
    current: readonly ArkmeTimelineItem[],
    now = Date.now(),
  ): ArkmeTimelineItem[] {
    this.prune(now)
    this.releasePending(sourceKey, originalUid)
    this.forget(sourceKey, [originalUid, result.itemUid])
    const recordVersion = positiveRecordVersion(result.recordVersion)
    const watermark: SupersededWatermark = {
      deleted: result.status !== 1,
      ...(recordVersion === undefined ? {} : { recordVersion }),
      expiresAtMillis: now + ARKME_CONVERSATION_TIMELINE_FRESH_MILLIS * 4,
    }
    for (const uid of new Set([originalUid, result.itemUid])) {
      this.recordSupersededWatermark(sourceKey, uid, watermark)
    }
    return this.filterSuperseded(sourceKey, current, now)
  }

  filterSuperseded(sourceKey: string, items: readonly ArkmeTimelineItem[], now = Date.now()): ArkmeTimelineItem[] {
    this.prune(now)
    if (this.supersededWatermarks.size === 0) return [...items]
    return items.filter(item => {
      const watermark = this.supersededWatermarks.get(`${sourceKey}\0${item.itemUid}`)
      if (watermark === undefined) return true
      return !shouldEvictForSuperseded(item, watermark)
    })
  }

  private recordSupersededWatermark(sourceKey: string, uid: string, next: SupersededWatermark): void {
    const key = `${sourceKey}\0${uid}`
    const existing = this.supersededWatermarks.get(key)
    if (existing !== undefined) {
      if (existing.recordVersion !== undefined && next.recordVersion !== undefined) {
        if (next.recordVersion < existing.recordVersion) return
        if (next.recordVersion === existing.recordVersion) {
          this.supersededWatermarks.set(key, {
            deleted: existing.deleted || next.deleted,
            recordVersion: existing.recordVersion,
            expiresAtMillis: Math.max(existing.expiresAtMillis, next.expiresAtMillis),
          })
          return
        }
      } else if (existing.recordVersion !== undefined && next.recordVersion === undefined) {
        return
      }
    }
    const maxWatermarks = this.capacity * 2
    while (this.supersededWatermarks.size >= maxWatermarks && !this.supersededWatermarks.has(key)) {
      const oldest = this.supersededWatermarks.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.supersededWatermarks.delete(oldest)
    }
    this.supersededWatermarks.set(key, next)
  }

  removeOccurrences(sourceKey: string, keys: ReadonlySet<string>): void {
    for (const [key, entry] of this.submissions) {
      if (entry.sourceKey === sourceKey && keys.has(entry.item.timelineItemKey ?? '')) {
        super.forget(sourceKey, [entry.originalUid, entry.item.itemUid])
        if (entry.pending) entry.removed = true
        else this.submissions.delete(key)
      }
    }
  }

  override clear(): void { super.clear(); this.submissions.clear(); this.supersededWatermarks.clear() }

  override merge(sourceKey: string, incoming: ArkmeTimelineItem[], now = Date.now(),
    previous: readonly ArkmeTimelineItem[] = [], window?: ArkmeUnifiedTimelineWindow): ArkmeTimelineItem[] {
    this.prune(now)
    const filteredIncoming = this.filterSuperseded(sourceKey, incoming, now)
    const filteredPrevious = this.filterSuperseded(sourceKey, previous, now)
    const incomingIds = new Set(filteredIncoming.map(item => item.timelineEventId ?? item.itemUid))
    const matchingPrevious = filteredPrevious.filter(item => incomingIds.has(item.timelineEventId ?? item.itemUid))
    const authoritative = mergeConversationMessages(matchingPrevious, filteredIncoming)
    const byEvent = new Map(authoritative.map(item => [item.timelineEventId, item]))
    const byRelation = new Map(authoritative.filter(item => item.timelineOrderTie).map(item => [item.timelineOrderTie, item]))
    const byUid = new Map<string, ArkmeTimelineItem | undefined>()
    for (const item of authoritative) byUid.set(item.itemUid, byUid.has(item.itemUid) ? undefined : item)
    const local: ArkmeTimelineItem[] = []
    const ready = window?.sources.some(source => source.source === 'messages' && source.status === 'ready')
    const sequences = filteredIncoming.flatMap(item => (item.sequence ?? 0) > 0 ? [item.sequence!] : [])
    const first = Math.min(...sequences), last = Math.max(0, ...sequences)
    for (const [key, entry] of this.submissions) {
      if (entry.sourceKey !== sourceKey || entry.removed) continue
      const fallback = byUid.get(entry.item.itemUid) ?? byUid.get(entry.originalUid)
      const match = entry.item.timelineEventId ? byEvent.get(entry.item.timelineEventId)
        : (entry.relationUid ? byRelation.get(entry.relationUid) : undefined)
          ?? (fallback && matchesConversationSend({ ...entry.item, itemUid: fallback.itemUid }, fallback) ? fallback : undefined)
      if (match) {
        const merged = mergeConversationMessages([{ ...entry.item, itemUid: match.itemUid }], [match])[0]!
        entry.item = merged
        const index = authoritative.indexOf(match)
        authoritative[index] = merged
      } else {
        // A stale tail is not deletion. Only complete coverage or an explicit removal can retire it.
        const sequence = entry.item.sequence ?? 0
        if (!entry.pending && ready && sequence > 0 && sequence >= first && sequence <= last) {
          super.forget(sourceKey, [entry.originalUid, entry.item.itemUid])
          this.submissions.delete(key)
          continue
        }
        // This is a local receipt overlay, not an additional canonical/history window.
        const { timelineEventId: _event, ...overlay } = entry.item
        local.push(overlay)
      }
    }
    return this.filterSuperseded(sourceKey, mergeConversationMessages(local, super.merge(sourceKey, authoritative, now)), now)
  }

  private prune(now: number): void {
    for (const [key, entry] of this.submissions) if (!entry.pending && entry.expiresAtMillis <= now) this.submissions.delete(key)
    for (const [key, entry] of this.supersededWatermarks) if (entry.expiresAtMillis <= now) this.supersededWatermarks.delete(key)
  }
}
