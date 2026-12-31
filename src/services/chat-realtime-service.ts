import { groupInteractionTrace, groupInteractionTraceKey, groupInteractionTraceEnabled } from '../group-interaction-diagnostics.js'
import { arkmeMentionMetadataFromRecord } from '../mention-metadata.js'
import { arkmeChatActivityPreview } from '../chat-activity-preview.js'
import {
  ArkmeChatRealtimeRuntime,
  type ArkmeChatRealtimeNotice,
  type ArkmeChatReceiveHint,
  type ArkmeChatPolicyUpdatedHint,
  type ArkmeConversationListPreferenceUpdatedHint,
} from '../chat-realtime.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeChatClientEvent,
  ArkmeChatPinProjection,
  ArkmeChatAttentionSummary,
  ArkmeChatRealtimeState,
  ArkmeSourceItem,
  ArkmeTimelineItem,
} from '../types.js'
import { arkmeTimelineConversationPreview, SourceService } from './source-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'
import { arkmeEmojiPlainText, arkmeEmojiTokenSafePrefix } from '../arkme-emoji-text.js'
import {
  ArkmeDesktopAttentionBridge,
  type ArkmeDesktopNotificationDispatchResult,
  type ArkmeDesktopNotificationPayload,
} from './desktop-attention-bridge.js'

export interface ArkmeChatProjectionReader {
  invalidateSelfFeed?(userId: number, recordUids?: readonly string[]): void
  interactionSourceKeys?(userId: number, peerUserIds: readonly number[]): string[] | undefined
  chatTimelineItems(
    data: Record<string, unknown>,
    session: ArkmeSessionCredentials,
    chatSessionUid: string,
    sourceKind?: 'private_chat' | 'group_chat',
    bundle?: Record<string, unknown>,
  ): Promise<ArkmeTimelineItem[]>
}

export interface ArkmeNativeAttentionDispatcher {
  showNotification(payload: ArkmeDesktopNotificationPayload): Promise<ArkmeDesktopNotificationDispatchResult>
  applyBadgeSummary(summary: { count: number; revision: number }): Promise<boolean>
  resetBadgeCount?(): Promise<boolean>
}

const MAX_PROJECTION_RETRIES = 5
const MAX_ATTENTION_SUMMARY_RETRY_DELAY_MS = 30_000
const MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ = 50
const NOTIFICATION_EXPIRY_MILLIS = 5 * 60_000
const CHAT_NOTIFICATION_DIAGNOSTICS = process.env.ARKME_CHAT_NOTIFICATION_DIAGNOSTICS === '1'

function notificationDiagnostic(event: string, details: Record<string, unknown>): void {
  if (CHAT_NOTIFICATION_DIAGNOSTICS) console.info(`dsh-arkme: ${event}`, details)
}

type ArkmeMessageNotification = Extract<ArkmeChatClientEvent, { type: 'message-notification' }>['notification']

function notificationExpired(candidate: PendingChatNotificationHint, now = Date.now()): boolean {
  return now > candidate.hint.eventAtMillis + NOTIFICATION_EXPIRY_MILLIS
}

function notificationRetryDelay(attempts: number): number {
  if (attempts <= 4) return 200
  return Math.min(5_000, 500 * 2 ** Math.min(4, attempts - 5))
}

export interface PendingChatNotificationHint {
  hint: ArkmeChatReceiveHint
  connectionGeneration: number
  attempts: number
  receivedAtMillis?: number | undefined
  accountUserId?: number | undefined
  accountOwnerGeneration?: number | undefined
  baselinePassed?: boolean | undefined
  resolvedNotification?: ArkmeMessageNotification | undefined
  nextAttemptAtMillis?: number | undefined
}

export interface PendingChatProjection {
  latestSequence: number
  notificationHints: PendingChatNotificationHint[]
  refreshSource?: boolean | undefined
  /** A read-cursor change updates directory facts without changing message bodies. */
  refreshTimeline?: boolean | undefined
  interactionReadCursorChanged?: boolean | undefined
  /** Server-confirmed read cursor from SSE readCursorAdvanced (never populated from unconfirmed local failure recovery). */
  confirmedReadSequence?: number | undefined
  /** Same-sequence content changes need the authoritative preview, not a forward-only tail. */
  refreshPreview?: boolean | undefined
  accountUserId?: number | undefined
  accountOwnerGeneration?: number | undefined
  minimumActivityAtMillis?: number | undefined
  previewUpdatedAtMillis?: number | undefined
}

interface ArkmeTimelineNotificationIdentity {
  relationUid: string
  itemUid: string
  sequence: number
  senderUserId: number
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function timelineNotificationIdentities(data: Record<string, unknown>): ArkmeTimelineNotificationIdentity[] {
  return listValue(data.items).flatMap(raw => {
    const item = objectValue(raw)
    const relation = objectValue(item.relation)
    const payload = objectValue(objectValue(item.record).payload)
    const identity = {
      relationUid: stringValue(relation.rel_uid ?? relation.relUid).trim(),
      itemUid: stringValue(relation.record_uid ?? relation.recordUid ?? payload.record_uid ?? payload.recordUid).trim(),
      sequence: numberValue(relation.seq ?? relation.sequence),
      senderUserId: numberValue(relation.sender_user_id ?? relation.senderUserId),
    }
    return identity.itemUid !== '' && Number.isSafeInteger(identity.sequence) && identity.sequence > 0
      && Number.isSafeInteger(identity.senderUserId) && identity.senderUserId > 0
      ? [identity] : []
  })
}

/** Only replace directory reconciliation when the live group tail covers the change. */
export function groupInteractionPeers(
  data: Record<string, unknown>, viewerUserId: number, afterSequence: number, throughSequence: number,
): number[] | undefined {
  if (throughSequence <= afterSequence) return undefined
  const covered = new Set<number>()
  const peers = new Set<number>()
  for (const raw of listValue(data.items)) {
    const item = objectValue(raw)
    const relation = objectValue(item.relation)
    const sequence = numberValue(relation.seq ?? relation.sequence)
    if (!Number.isSafeInteger(sequence) || sequence <= 0) return undefined
    if (sequence <= afterSequence || sequence > throughSequence) continue
    const sender = numberValue(relation.sender_user_id)
    const record = objectValue(item.record)
    const payload = objectValue(record.payload)
    if (!Number.isSafeInteger(sender) || sender <= 0 || record.status !== 1 || Object.keys(payload).length === 0) return undefined
    covered.add(sequence)
    const metadata = arkmeMentionMetadataFromRecord(record, payload)
    const mentions = metadata.human_mentions ?? metadata.humanMentions
    if (mentions !== undefined && !Array.isArray(mentions)) return undefined
    for (const rawMention of listValue(mentions)) {
      const mention = objectValue(rawMention)
      const target = mention.user_id ?? mention.userId
      if (typeof target !== 'number' || !Number.isSafeInteger(target) || target < 0) return undefined
      if (target === 0 || sender === target) continue
      if (sender === viewerUserId) peers.add(target)
      else if (target === viewerUserId) peers.add(sender)
    }
  }
  if (throughSequence - afterSequence > covered.size) return undefined
  for (let seq = afterSequence + 1; seq <= throughSequence; seq++) {
    if (!covered.has(seq)) return undefined
  }
  return [...peers]
}

export function groupInteractionCoverageKey(
  bundle: unknown, sequence: number, projectedSequence: number | undefined, refreshPreview: boolean | undefined,
): string | undefined {
  if (refreshPreview || !Number.isSafeInteger(sequence) || sequence <= 0 || sequence !== projectedSequence) return undefined
  const snapshot = objectValue(bundle)
  const unread = objectValue(snapshot.unread_snapshot)
  const policy = objectValue(snapshot.current_policy)
  if (unread.session_last_seq !== sequence || !Number.isSafeInteger(unread.read_seq)) return undefined
  return JSON.stringify([sequence, unread.read_seq, unread.unread_attention_count, unread.has_unread_attention, unread.unread_attention_kind, policy.update_at])
}

function notificationTimelineItem(
  items: readonly ArkmeTimelineItem[],
  identities: readonly ArkmeTimelineNotificationIdentity[],
  hint: ArkmeChatReceiveHint,
): ArkmeTimelineItem | undefined {
  const relationUid = hint.relationUid.trim()
  const exact = relationUid === '' ? undefined : identities.find(candidate =>
    candidate.relationUid === relationUid && candidate.senderUserId === hint.senderUserId)
  const identity = exact ?? identities.find(candidate =>
    (relationUid === '' || candidate.relationUid === '')
      && candidate.sequence === hint.latestSequence
      && candidate.senderUserId === hint.senderUserId)
  return identity === undefined ? undefined : items.find(item => item.itemUid === identity.itemUid
    && item.sequence === identity.sequence && !item.isMe)
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return '未知错误'
}

export class ChatRealtimeService {
  teamPublication?: (notice: ArkmeChatRealtimeNotice) => void
  teamChange?: (hint:import('../chat-realtime.js').ArkmeTeamChangeHint,actor:number)=>Promise<import('../team-app-contract.js').TeamMessageChangeHint>
  directoryInvalidation?: (hint: ArkmeChatPolicyUpdatedHint | ArkmeConversationListPreferenceUpdatedHint) => Promise<void>
  directoryAttention?: (retry: boolean) => Promise<ArkmeChatAttentionSummary>
  directoryBaseline?: () => Promise<import('../types.js').ArkmeSourceList>
  selfPrivacyState?: (userId?: number) => import('../types.js').ArkmeSelfPrivacyState | undefined
  private disposed = false
  private readonly chatRealtime: ArkmeChatRealtimeRuntime
  private readonly chatClientListeners = new Set<(event: ArkmeChatClientEvent) => void>()
  private readonly memberJoinEvents = new Set<string>()
  private readonly pendingChatProjections = new Map<string, PendingChatProjection>()
  private readonly projectionRetryCounts = new Map<string, number>()
  private readonly localReadCursors = new Map<string, { confirmed: number; pending: Map<symbol, number> }>()
  private projectionTimer: ReturnType<typeof setTimeout> | undefined
  private projectionTimerDueAtMillis = 0
  private projectionInFlight: symbol | undefined
  private preferredProjectionInFlight: symbol | undefined
  private readonly projectingSessions = new Map<string, symbol>()
  private readonly pendingBodyWaiters = new Map<string, () => void>()
  private readonly nativeNotificationFlights = new Map<string, { ticket: symbol; events: Set<string> }>()
  private preferredProjection: { userId: number; sessionUid: string; expiresAt: number } | undefined
  private readonly projectionRetryAt = new Map<string, number>()
  private notificationBaselineGeneration = 0
  private notificationBaselineUserId: number | undefined
  private readonly groupInteractionCoverage = new Map<string, string>()
  private notificationBaselineOwnerGeneration = 0
  private readonly notificationBaselineSequences = new Map<string, number>()
  private connectionBaselineRetryTimer: ReturnType<typeof setTimeout> | undefined
  private connectionBaselineRetryCount = 0
  private chatClientRevision = 0
  private attentionSummaryVersion = 0
  private attentionSummaryFingerprint = ''
  private latestAttentionSummary: ArkmeChatAttentionSummary | undefined
  private attentionOwnerGeneration = 0
  private attentionOwnerUserId: number | undefined
  private attentionRefreshInFlight: Promise<void> | undefined
  private attentionRefreshStarted = false
  private attentionRefreshDirty = false
  private attentionRetryTimer: ReturnType<typeof setTimeout> | undefined
  private attentionRetryCount = 0
  private attentionStale = true
  private attentionStopped = false
  private realtimeStarted = false
  private attentionController = new AbortController()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly projectionReader: ArkmeChatProjectionReader,
    private readonly nativeAttention: ArkmeNativeAttentionDispatcher = new ArkmeDesktopAttentionBridge(),
  ) {
    this.chatRealtime = new ArkmeChatRealtimeRuntime({
      imBaseUrl: runtime.config.imBaseUrl,
      readSession: async () => await runtime.sessionStore.read(),
      refreshSession: async session => {
        try { return await runtime.refreshAccessToken(session) }
        catch (error) {
          const activeSession = await runtime.sessionStore.read().catch(() => undefined)
          if (activeSession === undefined || activeSession.userId !== session.userId) {
            this.clearAttentionOwner()
            console.warn('dsh-arkme: Chat SSE credential refresh paused:', safeFailureMessage(error))
            return undefined
          }
          const permanentAuthFailure = error instanceof ArkmePluginError
            && ['login-expired', 'account-unavailable', 'arkme-code-1004', 'auth-http-401', 'auth-http-403'].includes(error.code)
          if (permanentAuthFailure) {
            console.warn('dsh-arkme: Chat SSE credential refresh paused:', safeFailureMessage(error))
            return undefined
          }
          console.warn('dsh-arkme: Chat SSE credential refresh will retry:', safeFailureMessage(error))
          throw error
        }
      },
      fetchImpl: runtime.fetchImpl,
      diagnostic: (event, details) => { console.info(`dsh-arkme: ${event}`, details) },
    })
  }

  reconnect(): void {
    void this.refreshAttentionSummary()
    this.chatRealtime.reconnect()
  }

  dispose(): void {
    this.disposed = true
    this.attentionOwnerGeneration += 1
    this.attentionController.abort()
    if (this.projectionTimer !== undefined) clearTimeout(this.projectionTimer)
    if (this.connectionBaselineRetryTimer !== undefined) clearTimeout(this.connectionBaselineRetryTimer)
    if (this.attentionRetryTimer !== undefined) clearTimeout(this.attentionRetryTimer)
    this.projectionTimer = undefined
    this.projectionTimerDueAtMillis = 0
    this.connectionBaselineRetryTimer = undefined
    this.attentionRetryTimer = undefined
    this.groupInteractionCoverage.clear()
    this.localReadCursors.clear()
    this.preferredProjection = undefined
    this.projectingSessions.clear()
    for (const wake of this.pendingBodyWaiters.values()) wake()
    this.pendingBodyWaiters.clear()
    this.nativeNotificationFlights.clear()
    this.projectionInFlight = undefined
    this.preferredProjectionInFlight = undefined
    this.pendingChatProjections.clear()
    this.memberJoinEvents.clear()
    this.projectionRetryCounts.clear()
    this.projectionRetryAt.clear()
    this.notificationBaselineSequences.clear()
    this.notificationBaselineGeneration = 0
    this.notificationBaselineUserId = undefined
    this.notificationBaselineOwnerGeneration = 0
    this.chatClientListeners.clear()
  }

  offlineContextInvalidation?: () => Promise<void>
  selfRoleInvalidation?: () => Promise<void>
  contactRemarkInvalidation?: (userId: number) => void

  startChatRealtime(): () => void {
    this.attentionStopped = false
    this.realtimeStarted = true
    if (this.attentionController.signal.aborted) this.attentionController = new AbortController()
    void this.refreshAttentionSummary()
    const unsubscribe = this.chatRealtime.subscribe(notice => { this.handleChatRealtimeNotice(notice) })
    const stop = this.chatRealtime.start()
    return () => {
      this.attentionStopped = true
      this.attentionOwnerGeneration += 1
      this.attentionController.abort()
      unsubscribe()
      stop()
      if (this.projectionTimer !== undefined) clearTimeout(this.projectionTimer)
      if (this.connectionBaselineRetryTimer !== undefined) clearTimeout(this.connectionBaselineRetryTimer)
      if (this.attentionRetryTimer !== undefined) clearTimeout(this.attentionRetryTimer)
      this.projectionTimer = undefined
      this.projectionTimerDueAtMillis = 0
      this.connectionBaselineRetryTimer = undefined
      this.attentionRetryTimer = undefined
      this.groupInteractionCoverage.clear()
      this.localReadCursors.clear()
      this.preferredProjection = undefined
      this.projectingSessions.clear()
      for (const wake of this.pendingBodyWaiters.values()) wake()
      this.pendingBodyWaiters.clear()
      this.nativeNotificationFlights.clear()
      this.projectionInFlight = undefined
      this.preferredProjectionInFlight = undefined
      this.pendingChatProjections.clear()
      this.memberJoinEvents.clear()
      this.projectionRetryCounts.clear()
      this.projectionRetryAt.clear()
      this.notificationBaselineSequences.clear()
      this.notificationBaselineGeneration = 0
      this.notificationBaselineUserId = undefined
      this.notificationBaselineOwnerGeneration = 0
    }
  }

  chatRealtimeState(): ArkmeChatRealtimeState {
    return this.chatRealtime.state()
  }

  subscribeChatRealtime(listener: (event: ArkmeChatClientEvent) => void): () => void {
    this.chatClientListeners.add(listener)
    return () => { this.chatClientListeners.delete(listener) }
  }

  chatRealtimeInitialEvent(): ArkmeChatClientEvent {
    const state = this.chatRealtime.state()
    const selfPrivacy = this.selfPrivacyState?.(this.attentionOwnerUserId)
    return {
      type: 'reconcile', revision: this.chatClientRevision, connected: state.connected,
      connectionGeneration: state.connectionGeneration,
      refresh: 'if-stale',
      ...(this.latestAttentionSummary === undefined ? {} : { attentionSummary: { ...this.latestAttentionSummary } }),
      ...(selfPrivacy === undefined ? {} : { selfPrivacy }),
    }
  }

  handleChatRealtimeNotice(notice: ArkmeChatRealtimeNotice): void {
    if (notice.cause === 'team-message-published') { this.teamPublication?.(notice); return }
    if (notice.cause === 'team-invalidation') {
      void this.runtime.accountScopedSession().then(async session => {
        if (!session || session.userId !== notice.connectionUserId || notice.connectionSignal?.aborted) return
        if (notice.teamChange?.kind === 'chat.recall-policy.changed' && notice.teamChange.groupUid) {
          const sourceKey = await this.source.chatDirectorySourceKey(session.userId, notice.teamChange.groupUid)
          const current = await this.runtime.accountScopedSession()
          if (current?.userId === session.userId && current.refreshToken === session.refreshToken && !notice.connectionSignal?.aborted) {
            this.scheduleChatSessionProjection(
              notice.teamChange.groupUid,
              0,
              undefined,
              false,
              true,
              0,
              notice.teamEventAtMillis ?? Date.now(),
            )
            this.emitChatClientEvent({ type: 'recall-policy-changed', revision: this.nextChatClientRevision(), sourceKey })
          }
          return
        }
        if(notice.teamChange?.kind==='team.group.changed'&&notice.teamChange.groupUid) {
          const sourceKey=await this.source.chatDirectorySourceKey(session.userId,notice.teamChange.groupUid)
          if(notice.connectionSignal?.aborted)return
          this.emitChatClientEvent({type:'members-invalidated',revision:this.nextChatClientRevision(),sourceKey})
        }
        const change=notice.teamChange&&this.teamChange?await this.teamChange(notice.teamChange,session.userId).catch(()=>undefined):undefined
        const current=await this.runtime.accountScopedSession()
        if(current?.userId!==session.userId || current.refreshToken!==session.refreshToken || notice.connectionSignal?.aborted)return
        this.emitChatClientEvent({type:'team-invalidated',revision:this.nextChatClientRevision(),...(notice.teamReceiptOnly?{receiptOnly:true}:{}),...(change?{change}:{})})
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'chat-policy-invalidation' && notice.policyUpdated !== undefined) {
      void this.invalidateChatPolicyForCurrentSession(notice)
      return
    }
    if (notice.cause === 'chat-hint' && (notice.memberEvent !== undefined || notice.memberJoined !== undefined)) {
      void this.handleMemberEvent(notice)
      return
    }
    if (notice.thoughtChanged) {
      void this.handleThoughtChanged(notice).catch(() => undefined)
      return
    }
    if (notice.cause === 'disconnected') {
      this.emitChatClientEvent({
        type: 'realtime-connection-state',
        revision: this.nextChatClientRevision(),
        connected: false,
        connectionGeneration: notice.state.connectionGeneration,
      })
      return
    }
    if (notice.cause === 'reconcile') {
      const generation = notice.state.connectionGeneration
      const canSkipBaselineReconcile = notice.resumed === true
        && notice.connectionUserId !== undefined
        && this.notificationBaselineUserId === notice.connectionUserId
        && this.notificationBaselineGeneration > 0
        && this.notificationBaselineOwnerGeneration === this.attentionOwnerGeneration
      if (canSkipBaselineReconcile) {
        this.notificationBaselineGeneration = generation
        this.connectionBaselineRetryCount = 0
        if (this.connectionBaselineRetryTimer !== undefined) clearTimeout(this.connectionBaselineRetryTimer)
        this.connectionBaselineRetryTimer = undefined
        console.info('dsh-arkme: sse_resumed', { connectionGeneration: generation })
        const selfPrivacy = this.selfPrivacyState?.(notice.connectionUserId ?? this.attentionOwnerUserId)
        this.emitChatClientEvent({
          type: 'reconcile', revision: this.nextChatClientRevision(), connected: notice.state.connected,
          resumed: true,
          connectionGeneration: generation,
          refresh: 'none',
          ...(selfPrivacy === undefined ? {} : { selfPrivacy }),
        })
        if (this.pendingChatProjections.size > 0) this.scheduleProjectionFlush(0)
        return
      }
      void this.selfRoleInvalidation?.().catch(() => undefined)
      if (notice.connectionUserId !== undefined) this.activateAttentionOwner(notice.connectionUserId)
      this.notificationBaselineGeneration = 0
      this.notificationBaselineUserId = undefined
      this.notificationBaselineOwnerGeneration = 0
      this.notificationBaselineSequences.clear()
      this.connectionBaselineRetryCount = 0
      if (this.connectionBaselineRetryTimer !== undefined) clearTimeout(this.connectionBaselineRetryTimer)
      this.connectionBaselineRetryTimer = undefined
      const selfPrivacy = this.selfPrivacyState?.(notice.connectionUserId ?? this.attentionOwnerUserId)
      this.emitChatClientEvent({
        type: 'reconcile', revision: this.nextChatClientRevision(), connected: notice.state.connected,
        connectionGeneration: generation,
        refresh: 'none',
        ...(selfPrivacy === undefined ? {} : { selfPrivacy }),
      })
      void this.reconcileChatConnectionBaseline(generation, notice.connectionUserId)
      void this.refreshAttentionSummary()
      void this.invalidateRecordProjection({ reconnect: true })
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'chat_extensions') {
      void this.runtime.accountScopedSession().then(session => {
        if (!this.disposed && session?.userId === notice.connectionUserId && !notice.connectionSignal?.aborted)
          this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'chat_extensions', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'message_annotations') {
      void this.runtime.accountScopedSession().then(session => {
        if (session?.userId === notice.connectionUserId && !notice.connectionSignal?.aborted) this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'message_annotations', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'offline_context') {
      void this.invalidateOfflineContextProjection(notice.connectionUserId, notice.connectionSignal)
      return
    }
    if (notice.cause === 'projection-invalidation'
      && notice.projectionInvalidation?.projection === 'chat.direct_message_admission') {
      this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'chat.direct_message_admission', revision: this.nextChatClientRevision() })
      return
    }
    if (notice.cause === 'projection-invalidation'
      && notice.projectionInvalidation?.projection === 'entity_archive') {
      void this.invalidateTopicDirectoryProjection()
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'self_role') {
      void this.selfRoleInvalidation?.().then(() => this.emitChatClientEvent({type:'projection-invalidated',projection:'self_role',revision:this.nextChatClientRevision()})).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'dsh_annotations') {
      void this.runtime.accountScopedSession().then(session => {
        if (this.disposed || notice.connectionSignal?.aborted || !session || session.userId !== notice.connectionUserId) return
        this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'dsh_annotations', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'recording_favorites') {
      void this.runtime.accountScopedSession().then(session => {
        if (!this.disposed && session?.userId === notice.connectionUserId && !notice.connectionSignal?.aborted)
          this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'recording_favorites', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'recording_day_changed') {
      void this.runtime.accountScopedSession().then(session => {
        if (!this.disposed && session?.userId === notice.connectionUserId && !notice.connectionSignal?.aborted)
          this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'recording_day_changed', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && (
      notice.projectionInvalidation?.projection === 'official_notification'
      || notice.projectionInvalidation?.projection === 'governance_notice'
      || notice.projectionInvalidation?.projection === 'chat_governance_notice'
    )) {
      void this.runtime.sessionStore.read().then(session => {
        if (!session || notice.connectionSignal?.aborted || (notice.connectionUserId !== undefined && notice.connectionUserId !== session.userId)) return
        this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'owner-read:official-notifications:')
        this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'official_notification', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'miniapp_notifications') {
      void this.runtime.sessionStore.read().then(session => {
        if (!session || notice.connectionSignal?.aborted || (notice.connectionUserId !== undefined && notice.connectionUserId !== session.userId)) return
        this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'owner-read:miniapp-notifications:')
        this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'miniapp_notifications', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'miniapp_team_data') {
      void this.runtime.accountScopedSession().then(session => {
        if (!this.disposed && session !== undefined && session.userId === notice.connectionUserId && !notice.connectionSignal?.aborted) {
          this.emitChatClientEvent({
            type: 'projection-invalidated',
            projection: 'miniapp_team_data',
            revision: this.nextChatClientRevision(),
            accountScope: `${this.runtime.config.environment}:${session.userId}`,
          })
        }
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'docs_notifications') {
      void this.runtime.sessionStore.read().then(session => {
        if (!session || notice.connectionSignal?.aborted || (notice.connectionUserId !== undefined && notice.connectionUserId !== session.userId)) return
        this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'owner-read:docs-notifications:')
        this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'docs_notifications', revision: this.nextChatClientRevision() })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation' && notice.projectionInvalidation?.projection === 'contact_remark') {
      void this.runtime.accountScopedSession().then(session => {
        if (this.disposed || notice.connectionSignal?.aborted || !session || session.userId !== notice.connectionUserId) return
        this.contactRemarkInvalidation?.(session.userId)
        this.emitChatClientEvent({
          type: 'projection-invalidated',
          projection: 'contact_remark',
          revision: this.nextChatClientRevision(),
          accountScope: `${this.runtime.config.environment}:${session.userId}`,
        })
      }).catch(() => undefined)
      return
    }
    if (notice.cause === 'projection-invalidation'
      && notice.projectionInvalidation?.projection === 'record') {
      void this.invalidateRecordProjection()
      return
    }
    if (notice.cause === 'conversation-list-preference-invalidation'
      && notice.conversationListPreferenceUpdated !== undefined) {
      void this.invalidateConversationListPreferenceForCurrentSession(
        notice.conversationListPreferenceUpdated.userId,
        notice.conversationListPreferenceUpdated,
      )
      return
    }
    if (notice.cause === 'chat-hint' && notice.readCursorAdvanced !== undefined) {
      void this.handleReadCursorAdvanced(notice.readCursorAdvanced)
      return
    }
    if (notice.cause === 'chat-hint' && notice.timelineChanged !== undefined) {
      void this.handleTimelineChanged(notice)
      return
    }
    if (notice.cause === 'chat-hint' && notice.messagePreparing !== undefined) {
      void this.handleChatActorHint(notice)
      return
    }
    if (notice.cause === 'chat-hint' && notice.hint !== undefined) {
      void this.handleChatActorHint(notice)
      this.scheduleMessageNotificationProjection(notice, notice.hint)
    }
  }

  private scheduleMessageNotificationProjection(
    notice: ArkmeChatRealtimeNotice,
    hint: ArkmeChatReceiveHint,
  ): void {
    const receivedAtMillis = Date.now()
    const accountUserId = notice.connectionUserId
    if (accountUserId !== undefined) this.activateAttentionOwner(accountUserId)
    const arrivedAfterConnection = notice.connectionStartedAtMillis !== undefined
      && hint.eventAtMillis >= notice.connectionStartedAtMillis
    const baselinePassed = accountUserId !== undefined
      && (arrivedAfterConnection || (
        this.notificationBaselineUserId === accountUserId
        && this.notificationBaselineOwnerGeneration === this.attentionOwnerGeneration
        && this.notificationBaselineGeneration === notice.state.connectionGeneration
        && hint.latestSequence > (this.notificationBaselineSequences.get(hint.chatSessionUid) ?? 0)
      ))
    notificationDiagnostic('notification_hint_received', {
      eventUid: hint.eventUid,
      connectionGeneration: notice.state.connectionGeneration,
      attempt: 0,
      receivedAtMillis,
    })
    this.scheduleChatSessionProjection(
      hint.chatSessionUid,
      hint.latestSequence,
      accountUserId === undefined ? undefined : {
        hint,
        connectionGeneration: notice.state.connectionGeneration,
        attempts: 0,
        receivedAtMillis,
        accountUserId,
        accountOwnerGeneration: this.attentionOwnerGeneration,
        baselinePassed,
      },
    )
  }

  private async handleChatActorHint(notice: ArkmeChatRealtimeNotice): Promise<void> {
    const hint = notice.messagePreparing ?? notice.hint
    const signal = notice.connectionSignal
    const connectionUserId = notice.connectionUserId
    if (hint === undefined || signal === undefined || connectionUserId === undefined
      || !notice.state.connected || signal.aborted || this.disposed) return
    try {
      const session = await this.runtime.sessionStore.read()
      if (session?.userId !== connectionUserId || signal.aborted || this.disposed) return
      const actorUserId = notice.messagePreparing?.actorUserId ?? notice.hint!.senderUserId
      if (actorUserId === session.userId) return
      const [sourceKey, presentation] = await Promise.all([
        this.source.chatDirectorySourceKey(session.userId, hint.chatSessionUid),
        notice.messagePreparing === undefined
          ? this.source.chatPreparingActorKey(session.userId, hint.chatSessionUid, actorUserId)
            .then(actorKey => ({ actorKey }))
          : this.source.chatPreparingActorPresentation(session.userId, hint.chatSessionUid, actorUserId),
      ])
      if (signal.aborted || this.disposed) return
      const activeSession = await this.runtime.sessionStore.read()
      if (activeSession?.userId !== connectionUserId || signal.aborted || this.disposed) return
      if (notice.messagePreparing !== undefined) {
        const preparing = notice.messagePreparing
        this.emitChatClientEvent({
          type: 'message-preparing', revision: this.nextChatClientRevision(), sourceKey, ...presentation,
          prepareAtMillis: preparing.prepareAtMillis, expireAtMillis: preparing.expireAtMillis,
          preparingState: preparing.preparingState, stateVersion: preparing.stateVersion,
          eventAtMillis: preparing.eventAtMillis,
          chatConnectionGeneration: notice.state.connectionGeneration,
          chatRevision: notice.state.revision,
        })
      } else {
        this.emitChatClientEvent({
          type: 'message-arrived', revision: this.nextChatClientRevision(), sourceKey,
          actorKey: presentation.actorKey, eventAtMillis: hint.eventAtMillis,
          chatConnectionGeneration: notice.state.connectionGeneration,
          chatRevision: notice.state.revision,
        })
      }
    } catch {
      console.warn('dsh-arkme: Chat preparing identity projection failed')
    }
  }

  private async handleThoughtChanged(notice: ArkmeChatRealtimeNotice): Promise<void> {
    const hint = notice.thoughtChanged
    if (!hint || notice.connectionSignal?.aborted || this.disposed) return
    const session = await this.runtime.sessionStore.read()
    if (!session || session.userId !== notice.connectionUserId) return
    const [sourceKey, timelineItemKey] = await Promise.all([
      this.source.chatDirectorySourceKey(session.userId, hint.chatSessionUid),
      this.source.chatTimelineItemKey(session.userId, hint.chatSessionUid, hint.relationUid),
    ])
    if (notice.connectionSignal?.aborted || this.disposed || (await this.runtime.sessionStore.read())?.userId !== session.userId) return
    this.emitChatClientEvent({ type: 'thought-invalidated', revision: this.nextChatClientRevision(),
      accountScope: `${this.runtime.config.environment}:${session.userId}`, sourceKey, timelineItemKey, clear: hint.status === 4 })
  }

  private async handleTimelineChanged(
    notice: ArkmeChatRealtimeNotice,
  ): Promise<void> {
    const hint = notice.timelineChanged
    if (hint === undefined) return
    const connectionAborted = () => notice.connectionSignal?.aborted === true
    try {
      const session = await this.runtime.sessionStore.read()
      if (session === undefined || connectionAborted() || this.disposed
        || notice.connectionUserId !== undefined && notice.connectionUserId !== session.userId) return
      const [sourceKey, timelineItemKey] = await Promise.all([
        this.source.chatDirectorySourceKey(session.userId, hint.chatSessionUid),
        this.source.chatTimelineItemKey(session.userId, hint.chatSessionUid, hint.relationUid),
      ])
      const activeSession = await this.runtime.sessionStore.read()
      if (activeSession?.userId !== session.userId || connectionAborted() || this.disposed) return
      const kind = this.source.cachedChatSourceByKey?.(`${session.userId}:${hint.chatSessionUid}`)?.kind
      if (hint.changeKind === 'deleted' || hint.relationTerminal) {
        try { this.runtime.stateStore.readReceipts?.purgeChatSnapshots(this.runtime.config.environment, session.userId, hint.chatSessionUid) } catch {}
      }
      this.emitChatClientEvent({
        type: 'timeline-changed',
        ...(kind === 'private_chat' || kind === 'group_chat' ? { sourceKind: kind } : {}),
        revision: this.nextChatClientRevision(),
        sourceKey,
        timelineItemKey,
        changeKind: hint.changeKind,
        changeVersion: hint.changeVersion,
        relationTerminal: hint.relationTerminal,
        throughSequence: hint.latestSequence,
      })
      if (hint.changeKind === 'extended') {
        this.scheduleMessageNotificationProjection(notice, {
          eventUid: hint.eventUid,
          chatSessionUid: hint.chatSessionUid,
          relationUid: hint.relationUid,
          latestSequence: hint.latestSequence,
          senderUserId: hint.actorUserId,
          eventAtMillis: hint.eventAtMillis,
        })
      } else {
        this.scheduleChatSessionProjection(hint.chatSessionUid, hint.latestSequence, undefined, false, true, 0, hint.eventAtMillis)
      }
      void this.refreshAttentionSummary()
    } catch (error) {
      console.warn('dsh-arkme: Chat timeline invalidation failed:', safeFailureMessage(error))
    }
  }

  private async handleMemberEvent(notice: ArkmeChatRealtimeNotice): Promise<void> {
    const hint = notice.memberJoined ?? notice.memberEvent
    if (this.disposed || hint === undefined || notice.connectionSignal?.aborted) return
    try {
      const session = await this.runtime.sessionStore.read()
      if (session === undefined || (notice.connectionUserId !== undefined && notice.connectionUserId !== session.userId)) return
      this.runtime.invalidateMemberCache?.()
      try { this.runtime.stateStore.readReceipts?.purgeChatSnapshots(this.runtime.config.environment, session.userId, hint.chatSessionUid) } catch {}
      const sourceKey = await this.source.chatDirectorySourceKey(session.userId, hint.chatSessionUid)
      if (this.disposed || notice.connectionSignal?.aborted || (await this.runtime.sessionStore.read())?.userId !== session.userId) return
      if (notice.memberJoined !== undefined) {
        this.activateAttentionOwner(session.userId)
        const key = `${session.userId}:${hint.eventUid}`
        if (this.memberJoinEvents.has(key)) return
        this.memberJoinEvents.add(key)
        if (this.memberJoinEvents.size > 1024) this.memberJoinEvents.delete(this.memberJoinEvents.values().next().value!)
        this.scheduleChatSessionProjection(hint.chatSessionUid, 0, undefined, false, true, hint.joinAtMillis ?? hint.eventAtMillis)
      } else if (notice.memberEvent !== undefined) {
        this.scheduleChatSessionProjection(hint.chatSessionUid, 0, undefined, false, true, 0, hint.eventAtMillis)
      }
      if (notice.memberJoined !== undefined) this.emitChatClientEvent({ type: 'members-invalidated', revision: this.nextChatClientRevision(), sourceKey })
      else this.emitChatClientEvent({ type:'member-events-invalidated', revision:this.nextChatClientRevision(),
        sourceKey, eventId:hint.eventUid, occurredAtMillis:hint.eventAtMillis })
    } catch (error) { console.warn('dsh-arkme: member event hint failed:', safeFailureMessage(error)) }
  }

  /** Suppress only cursor echoes already covered by a local write or its validated ACK. */
  beginLocalReadCursor(userId: number, sessionUid: string, sequence: number): (confirmedSequence?: number) => void {
    // Tracking is optional and must never activate or replace an account owner.
    if (this.disposed || this.attentionOwnerUserId !== userId) return () => {}
    const generation = this.attentionOwnerGeneration
    let entry = this.localReadCursors.get(sessionUid)
    if (!entry) {
      if (this.localReadCursors.size >= 512) {
        const idle = [...this.localReadCursors].find(([, value]) => !value.pending.size)
        if (idle) this.localReadCursors.delete(idle[0])
        else return () => {} // Ordinary bounded directory reconciliation remains the fallback.
      }
      entry = { confirmed: 0, pending: new Map() }
      this.localReadCursors.set(sessionUid, entry)
    }
    const owner = entry
    if (owner.pending.size >= 128) return () => {}
    const ticket = Symbol()
    owner.pending.set(ticket, sequence)
    return confirmedSequence => {
      if (!owner.pending.delete(ticket) || this.disposed || generation !== this.attentionOwnerGeneration) return
      if (confirmedSequence !== undefined) owner.confirmed = Math.max(owner.confirmed, confirmedSequence)
      else this.scheduleChatSessionProjection(sessionUid, sequence, undefined, false)
    }
  }

  private async handleReadCursorAdvanced(hint: NonNullable<ArkmeChatRealtimeNotice['readCursorAdvanced']>): Promise<void> {
    try {
      const session = await this.runtime.sessionStore.read()
      if (session === undefined) return
      if (hint.readerUserId === session.userId) {
        const local = session.userId === this.attentionOwnerUserId ? this.localReadCursors.get(hint.chatSessionUid) : undefined
        if (local && (local.confirmed >= hint.readSequence || [...local.pending.values()].some(sequence => sequence >= hint.readSequence))) return
        this.scheduleChatSessionProjection(hint.chatSessionUid, hint.readSequence, undefined, false)
        const pending = this.pendingChatProjections.get(hint.chatSessionUid.trim())
        if (pending !== undefined && Number.isSafeInteger(hint.readSequence) && hint.readSequence > 0) {
          pending.confirmedReadSequence = Math.max(pending.confirmedReadSequence ?? 0, hint.readSequence)
        }
        return
      }
      const kind = this.source.cachedChatSourceByKey?.(`${session.userId}:${hint.chatSessionUid}`)?.kind
      let directPeerReadSequence: number | undefined
      if (kind === 'private_chat' && Number.isSafeInteger(hint.readSequence) && hint.readSequence > 0) {
        directPeerReadSequence = hint.readSequence
        try {
          this.runtime.stateStore.readReceipts?.bumpDirectPeerWatermark(
            this.runtime.config.environment,
            session.userId,
            hint.chatSessionUid,
            hint.readSequence,
          )
        } catch {}
      }
      this.emitChatClientEvent({
        type: 'read-receipts-invalidated',
        revision: this.nextChatClientRevision(),
        sourceKey: await this.source.chatDirectorySourceKey(session.userId, hint.chatSessionUid),
        throughSequence: hint.readSequence,
        ...(directPeerReadSequence === undefined ? {} : { directPeerReadSequence }),
      })
    } catch (error) {
      console.warn('dsh-arkme: Chat read receipt invalidation failed:', safeFailureMessage(error))
    }
  }

  async invalidateOfflineContextProjection(userId: number | undefined, signal?: AbortSignal): Promise<void> {
    try {
      const session = await this.runtime.sessionStore.read()
      if (this.disposed || signal?.aborted || !session || session.userId !== userId) return
      await this.offlineContextInvalidation?.()
      const current = await this.runtime.sessionStore.read()
      if (this.disposed || signal?.aborted || current?.userId !== userId || current.refreshToken !== session.refreshToken) return
      this.emitChatClientEvent({ type: 'projection-invalidated', projection: 'offline_context', revision: this.nextChatClientRevision() })
    } catch (error) {
      console.warn('dsh-arkme: Offline context invalidation failed:', safeFailureMessage(error))
    }
  }

  /** Archive changes directory membership, not record content, privacy or calendar. */
  async invalidateTopicDirectoryProjection(): Promise<void> {
    try {
      const session = await this.runtime.sessionStore.read()
      if (session === undefined) return
      this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'owner-read:archives:')
      this.source.invalidateSourceListCache(session.userId, 'send_to_self')
      this.emitChatClientEvent({
        type: 'projection-invalidated', projection: 'topic-directory',
        revision: this.nextChatClientRevision(),
      })
    } catch (error) {
      console.warn('dsh-arkme: Topic directory invalidation failed:', safeFailureMessage(error))
    }
  }

  async invalidateRecordProjection(options: { contentOnly?: boolean; reconnect?: boolean; appended?: boolean; recordUids?: readonly string[]; expectedUserId?: number } = {}): Promise<void> {
    try {
      const session = await this.runtime.sessionStore.read()
      if (session === undefined || options.expectedUserId !== undefined && session.userId !== options.expectedUserId) return
      // Local creates/forwards add records. Remote generic invalidations have
      // no identity and can represent a privacy/membership/deletion change.
      if (options.recordUids || !options.contentOnly && !options.reconnect && !options.appended) {
        this.projectionReader.invalidateSelfFeed?.(session.userId, options.recordUids)
      }
      this.source.invalidateSourceListCache(session.userId, 'send_to_self')
      this.runtime.invalidateKey(this.runtime.requestScope(session.userId), 'calendar:')
      this.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: this.nextChatClientRevision(),
        projection: 'record',
        ...(options.contentOnly ? { retainTopicCounts: true } : {}),
        ...(options.reconnect ? { recordReconnect: true } : {}),
      })
    } catch (error) {
      console.warn('dsh-arkme: Record projection invalidation failed:', safeFailureMessage(error))
    }
  }

  async refreshAttentionSummary(retry = false): Promise<void> {
    if (this.disposed || this.attentionStopped) return
    const readGeneration = this.attentionOwnerGeneration
    let session: ArkmeSessionCredentials | undefined
    try { session = await this.runtime.sessionStore.read() }
    catch (error) {
      if (this.disposed || this.attentionStopped || readGeneration !== this.attentionOwnerGeneration) return
      this.attentionStale = true
      if (this.attentionRetryCount < 2) console.warn('dsh-arkme: attention session read failed:', safeFailureMessage(error))
      this.scheduleAttentionSummaryRetry()
      return
    }
    if (this.disposed || this.attentionStopped || readGeneration !== this.attentionOwnerGeneration) return
    if (session === undefined) {
      this.clearAttentionOwner()
      this.clearAttentionSummaryRetry()
      return
    }
    this.activateAttentionOwner(session.userId)
    this.attentionStale = true
    const existing = this.attentionRefreshInFlight
    if (existing !== undefined) {
      if (this.attentionRefreshStarted) this.attentionRefreshDirty = true
      await existing
      return
    }
    // Defer the first read by one microtask so same-turn callers coalesce into
    // one upstream request. Triggers arriving while any read is active mark a
    // trailing refresh; looping until clean guarantees the last raced mutation
    // is covered even when it arrives during a prior trailing read.
    const pending = Promise.resolve().then(async () => {
      do {
        this.attentionRefreshDirty = false
        this.attentionStale = true
        this.attentionRefreshStarted = true
        await this.refreshAttentionSummarySerial(this.attentionOwnerGeneration, retry)
        this.attentionRefreshStarted = false
      } while (this.attentionRefreshDirty && !this.disposed && !this.attentionStopped)
    })
    this.attentionRefreshInFlight = pending
    try { await pending }
    finally {
      if (this.attentionRefreshInFlight === pending) {
        this.attentionRefreshInFlight = undefined
        this.attentionRefreshStarted = false
        this.attentionRefreshDirty = false
      }
    }
  }

  private async refreshAttentionSummarySerial(ownerGeneration: number, retry: boolean): Promise<void> {
    const isCurrent = () => !this.disposed && !this.attentionStopped && ownerGeneration === this.attentionOwnerGeneration
    try {
      const session = await this.runtime.sessionStore.read()
      if (!isCurrent()) return
      if (session === undefined) {
        this.clearAttentionSummaryRetry()
        return
      }
      const summary = this.directoryAttention === undefined
        ? await this.source.chatUnreadBadgeSummary(this.attentionController.signal)
        : await this.directoryAttention(retry)
      if (!isCurrent()) return
      const currentSession = await this.runtime.sessionStore.read()
      if (!isCurrent() || currentSession?.userId !== this.attentionOwnerUserId) return
      notificationDiagnostic('attention_summary_received', { ownerGeneration, summaryVersion: summary.summaryVersion, badgeCount: summary.badgeCount })
      const fingerprint = JSON.stringify(summary)
      if (summary.summaryVersion < this.attentionSummaryVersion) {
        const latest = this.latestAttentionSummary
        if (latest !== undefined) {
          const applied = await this.nativeAttention.applyBadgeSummary({
            count: latest.badgeCount,
            revision: latest.summaryVersion,
          })
          if (this.disposed || ownerGeneration !== this.attentionOwnerGeneration) return
          // A stale read cannot acknowledge the latest invalidation, even if native accepted its last good count.
          this.scheduleAttentionSummaryRetry()
        }
        return
      }
      if (summary.summaryVersion === this.attentionSummaryVersion
        && fingerprint === this.attentionSummaryFingerprint) {
        // Browser already owns this snapshot, but native may have returned
        // native-failed. Reusing the exact generation/revision/count is the
        // idempotent retry contract for the client bridge.
        const applied = await this.nativeAttention.applyBadgeSummary({ count: summary.badgeCount, revision: summary.summaryVersion })
        if (this.disposed || ownerGeneration !== this.attentionOwnerGeneration) return
        if (applied && summary.stale !== true) this.clearAttentionSummaryRetry()
        else this.scheduleAttentionSummaryRetry(summary.stale ? MAX_ATTENTION_SUMMARY_RETRY_DELAY_MS : 0)
        return
      }
      this.attentionSummaryVersion = summary.summaryVersion
      this.attentionSummaryFingerprint = fingerprint
      this.latestAttentionSummary = { ...summary }
      this.emitChatClientEvent({
        type: 'attention-summary',
        revision: this.nextChatClientRevision(),
        summary,
      })
      const applied = await this.nativeAttention.applyBadgeSummary({ count: summary.badgeCount, revision: summary.summaryVersion })
      if (this.disposed || ownerGeneration !== this.attentionOwnerGeneration) return
      if (applied && summary.stale !== true) this.clearAttentionSummaryRetry()
      else this.scheduleAttentionSummaryRetry(summary.stale ? MAX_ATTENTION_SUMMARY_RETRY_DELAY_MS : 0)
    } catch (error) {
      if (!isCurrent()) return
      const currentSession = await this.runtime.sessionStore.read().catch(() => null)
      if (!isCurrent()) return
      if (currentSession === undefined) {
        this.clearAttentionOwner()
        this.clearAttentionSummaryRetry()
        return
      }
      // Attention projection is best-effort and must never make Chat reads,
      // writes, or SSE reconciliation fail.
      if (this.attentionRetryCount < 2 || this.attentionRetryCount % 10 === 0) {
        console.warn('dsh-arkme: Chat attention summary refresh failed:', safeFailureMessage(error))
      }
      this.scheduleAttentionSummaryRetry()
    }
  }

  private clearAttentionSummaryRetry(): void {
    if (this.attentionRetryTimer !== undefined) clearTimeout(this.attentionRetryTimer)
    this.attentionRetryTimer = undefined
    this.attentionRetryCount = 0
    this.attentionStale = false
  }

  private scheduleAttentionSummaryRetry(minimumDelayMs = 0): void {
    if (this.disposed || this.attentionStopped || this.attentionRetryTimer !== undefined || !this.attentionStale) return
    this.attentionRetryCount = Math.min(1000, this.attentionRetryCount + 1)
    const delay = Math.max(minimumDelayMs, Math.min(MAX_ATTENTION_SUMMARY_RETRY_DELAY_MS, 1_000 * 2 ** Math.min(5, this.attentionRetryCount - 1)))
    this.attentionRetryTimer = setTimeout(() => {
      this.attentionRetryTimer = undefined
      // The existing IM reconnect and Browser online/foreground hooks resume stale work.
      if (this.realtimeStarted && !this.chatRealtime.state().connected) return
      void this.refreshAttentionSummary(true)
    }, delay)
    this.attentionRetryTimer.unref?.()
  }

  private activateAttentionOwner(userId: number): void {
    if (this.attentionOwnerUserId === userId) return
    if (this.attentionOwnerUserId !== undefined) this.resetAttentionSummary()
    this.attentionOwnerUserId = userId
  }

  private clearAttentionOwner(): void {
    if (this.attentionOwnerUserId === undefined) return
    this.resetAttentionSummary()
  }

  resetAttentionSummary(): void {
    this.attentionController.abort()
    this.attentionController = new AbortController()
    this.clearAttentionSummaryRetry()
    void this.nativeAttention.resetBadgeCount?.()
    this.attentionOwnerGeneration += 1
    this.attentionOwnerUserId = undefined
    if (this.projectionTimer !== undefined) clearTimeout(this.projectionTimer)
    this.projectionTimer = undefined
    this.projectionTimerDueAtMillis = 0
    this.groupInteractionCoverage.clear()
    this.localReadCursors.clear()
    this.preferredProjection = undefined
    this.projectingSessions.clear()
    for (const wake of this.pendingBodyWaiters.values()) wake()
    this.pendingBodyWaiters.clear()
    this.nativeNotificationFlights.clear()
    this.projectionInFlight = undefined
    this.preferredProjectionInFlight = undefined
    this.pendingChatProjections.clear()
    this.memberJoinEvents.clear()
    this.projectionRetryCounts.clear()
    this.projectionRetryAt.clear()
    this.notificationBaselineSequences.clear()
    this.notificationBaselineGeneration = 0
    this.notificationBaselineUserId = undefined
    this.notificationBaselineOwnerGeneration = 0
    this.connectionBaselineRetryCount = 0
    if (this.connectionBaselineRetryTimer !== undefined) clearTimeout(this.connectionBaselineRetryTimer)
    this.connectionBaselineRetryTimer = undefined
    const resetVersion = Math.max(Date.now(), this.attentionSummaryVersion + 1)
    this.emitChatClientEvent({
      type: 'attention-summary',
      revision: this.nextChatClientRevision(),
      summary: {
        badgeCount: 0,
        mutedUnreadCount: 0,
        sessionCountWithUnread: 0,
        hasAttention: false,
        summaryVersion: resetVersion,
        updatedAtMillis: resetVersion,
      },
    })
    this.attentionSummaryVersion = 0
    this.attentionSummaryFingerprint = ''
    this.latestAttentionSummary = undefined
  }

  private async invalidateChatPolicyForCurrentSession(notice: ArkmeChatRealtimeNotice): Promise<void> {
    const hint = notice.policyUpdated
    if (this.disposed || hint === undefined || notice.connectionSignal?.aborted
      || notice.connectionUserId !== hint.userId) return
    try {
      const session = await this.runtime.sessionStore.read()
      if (this.disposed || notice.connectionSignal?.aborted || session?.userId !== hint.userId) return
      this.source.invalidateSourceListCache(session.userId, 'root')
      if (this.directoryInvalidation !== undefined) await this.directoryInvalidation(hint)
      if (this.disposed || notice.connectionSignal?.aborted) return
      this.emitChatClientEvent({ type: 'chat-policy-invalidated', revision: this.nextChatClientRevision(),
        ...(this.directoryInvalidation === undefined ? {} : { refresh: 'none' as const }) })
    } catch (error) {
      console.warn('dsh-arkme: Chat policy invalidation failed:', safeFailureMessage(error))
    }
  }

  /** Browser invalidation only; raw source/Bot caches belong to different projections. */
  async invalidateConversationListPreferenceForCurrentSession(expectedUserId?: number, hint?: ArkmeConversationListPreferenceUpdatedHint): Promise<void> {
    try {
      const session = await this.runtime.sessionStore.read()
      if (this.disposed || session === undefined
        || expectedUserId !== undefined && session.userId !== expectedUserId) return
      const managed = hint !== undefined && this.directoryInvalidation !== undefined
      if (managed) await this.directoryInvalidation!(hint)
      if (this.disposed) return
      this.emitChatClientEvent({
        type: 'conversation-list-preference-invalidated',
        revision: this.nextChatClientRevision(),
        ...(managed ? { refresh: 'none' as const } : {}),
      })
    } catch (error) {
      console.warn('dsh-arkme: Conversation-list preference invalidation failed:', safeFailureMessage(error))
    }
  }

  private async reconcileChatConnectionBaseline(
    connectionGeneration: number,
    expectedUserId?: number,
  ): Promise<void> {
    if (this.disposed) return
    try {
      const session = await this.runtime.requireSession()
      if (this.disposed || (expectedUserId !== undefined && session.userId !== expectedUserId)) return
      const initialState = this.chatRealtime.state()
      if (!initialState.connected || initialState.connectionGeneration !== connectionGeneration) return
      expectedUserId = session.userId
      this.activateAttentionOwner(session.userId)
      const ownerGeneration = this.attentionOwnerGeneration
      this.notificationBaselineSequences.clear()
      const sequences = new Map<string, number>()
      const pins: ArkmeChatPinProjection[] = []
      const shared = this.directoryBaseline === undefined ? undefined : await this.directoryBaseline()
      let cursor: string | undefined
      const visited = new Set<string>()
      while (true) {
        const page = shared ?? await this.source.listSources('root', {
          limit: 20, refresh: true, ...(cursor === undefined ? {} : { cursor }),
        })
        const activeSession = await this.runtime.sessionStore.read()
        const state = this.chatRealtime.state()
        if (this.disposed || !state.connected || state.connectionGeneration !== connectionGeneration
          || activeSession?.userId !== session.userId || ownerGeneration !== this.attentionOwnerGeneration) return
        for (const item of page.items) {
          if (item.kind !== 'private_chat' && item.kind !== 'group_chat') continue
          const source = await this.source.openSourceRef(item.sourceRef, session.userId)
          sequences.set(source.ownerRef, item.latestSequence ?? 0)
          if (item.sourceKey !== undefined && item.isPinned !== undefined
            && item.chatPolicyUpdatedAtMillis !== undefined) {
            pins.push({
              sourceKey: item.sourceKey,
              pinned: item.isPinned,
              ...(item.privacyLocked === undefined ? {} : { privacyLocked: item.privacyLocked }),
              policyUpdatedAtMillis: item.chatPolicyUpdatedAtMillis,
            })
          }
        }
        if (shared !== undefined || !page.hasMore) break
        if (page.nextCursor === undefined || visited.has(page.nextCursor)) throw new Error('Notification directory cursor is invalid')
        cursor = page.nextCursor
        visited.add(cursor)
      }
      const activeSession = await this.runtime.sessionStore.read()
      const state = this.chatRealtime.state()
      if (this.disposed || !state.connected || state.connectionGeneration !== connectionGeneration
        || activeSession?.userId !== session.userId
        || ownerGeneration !== this.attentionOwnerGeneration) return
      this.notificationBaselineSequences.clear()
      for (const [uid, sequence] of sequences) this.notificationBaselineSequences.set(uid, sequence)
      this.notificationBaselineGeneration = connectionGeneration
      this.notificationBaselineUserId = session.userId
      this.notificationBaselineOwnerGeneration = ownerGeneration
      this.connectionBaselineRetryCount = 0
      if (pins.length > 0) this.emitChatClientEvent({ type: 'chat-pins-reconciled', revision: this.nextChatClientRevision(), pins })
      console.info('dsh-arkme: reconcile_completed', {
        connectionGeneration,
        sessionCount: sequences.size,
      })
      if (this.pendingChatProjections.size > 0) this.scheduleProjectionFlush(0)
    } catch (error) {
      const activeSession = await this.runtime.sessionStore.read().catch(() => undefined)
      const state = this.chatRealtime.state()
      if (this.disposed || !state.connected || state.connectionGeneration !== connectionGeneration
        || expectedUserId === undefined || activeSession?.userId !== expectedUserId) return
      this.connectionBaselineRetryCount += 1
      const delay = Math.min(15_000, 1_000 * 2 ** Math.min(4, this.connectionBaselineRetryCount - 1))
      console.warn('dsh-arkme: Chat reconnect reconciliation failed:', safeFailureMessage(error))
      this.connectionBaselineRetryTimer = setTimeout(() => {
        this.connectionBaselineRetryTimer = undefined
        void this.reconcileChatConnectionBaseline(connectionGeneration, expectedUserId)
      }, delay)
    }
  }

  scheduleChatSessionProjection(
    chatSessionUid: string,
    latestSequence: number,
    notificationHint?: PendingChatNotificationHint,
    refreshTimeline = true,
    refreshPreview = false,
    minimumActivityAtMillis = 0,
    previewUpdatedAtMillis = 0,
  ): void {
    const uid = chatSessionUid.trim()
    if (uid === '') return
    const current = this.pendingChatProjections.get(uid)
    if (latestSequence > (current?.latestSequence ?? 0)) {
      this.projectionRetryCounts.delete(uid)
      this.projectionRetryAt.delete(uid)
    }
    const notificationHints = current === undefined ? [] : [...current.notificationHints]
    if (notificationHint !== undefined
      && !notificationHints.some(item => item.hint.eventUid === notificationHint.hint.eventUid)) {
      notificationHints.push(notificationHint)
      if (notificationHints.length > 256) notificationHints.splice(0, notificationHints.length - 256)
    }
    this.pendingChatProjections.set(uid, {
      latestSequence: Math.max(latestSequence, current?.latestSequence ?? 0),
      notificationHints,
      refreshSource: true,
      refreshTimeline: refreshTimeline || current !== undefined && current.refreshTimeline !== false,
      ...(!refreshTimeline && !refreshPreview || current?.interactionReadCursorChanged === true ? { interactionReadCursorChanged: true } : {}),
      ...(current?.confirmedReadSequence !== undefined ? { confirmedReadSequence: current.confirmedReadSequence } : {}),
      refreshPreview: refreshPreview || current?.refreshPreview === true,
      minimumActivityAtMillis: Math.max(minimumActivityAtMillis, current?.minimumActivityAtMillis ?? 0),
      previewUpdatedAtMillis: Math.max(previewUpdatedAtMillis, current?.previewUpdatedAtMillis ?? 0),
      accountUserId: notificationHint?.accountUserId ?? current?.accountUserId ?? this.attentionOwnerUserId,
      accountOwnerGeneration: notificationHint?.accountOwnerGeneration ?? current?.accountOwnerGeneration ?? (this.attentionOwnerUserId === undefined ? undefined : this.attentionOwnerGeneration),
    })
    this.pendingBodyWaiters.get(uid)?.()
    this.scheduleProjectionFlush(0)
  }

  /** Scheduling hint only: a read grants neither activation nor read-ACK authority. */
  preferChatProjection(userId: number, sessionUid: string): void {
    if (this.disposed || this.attentionOwnerUserId !== undefined && this.attentionOwnerUserId !== userId) return
    this.preferredProjection = { userId, sessionUid, expiresAt: Date.now() + 30_000 }
    if (this.pendingChatProjections.size) this.scheduleProjectionFlush(0)
  }

  private preferredProjectionUid(): string | undefined {
    const preferred = this.preferredProjection
    return preferred && preferred.expiresAt > Date.now()
      && (this.attentionOwnerUserId === undefined || preferred.userId === this.attentionOwnerUserId) ? preferred.sessionUid : undefined
  }

  private scheduleProjectionFlush(delayMillis: number): void {
    if (this.disposed) return
    const eligibleDelay = this.pendingProjectionRetryDelay()
    if (!Number.isFinite(eligibleDelay)) return
    const delay = Math.max(eligibleDelay, Math.max(0, Math.trunc(delayMillis)))
    const dueAtMillis = Date.now() + delay
    if (this.projectionTimer !== undefined && this.projectionTimerDueAtMillis <= dueAtMillis) return
    if (this.projectionTimer !== undefined) clearTimeout(this.projectionTimer)
    this.projectionTimerDueAtMillis = dueAtMillis
    this.projectionTimer = setTimeout(() => {
      this.projectionTimer = undefined
      this.projectionTimerDueAtMillis = 0
      void this.flushChatSessionProjections()
    }, delay)
  }

  private projectionReadyAt(uid: string, projection: PendingChatProjection, now: number): number {
    const live = projection.notificationHints.filter(candidate => !notificationExpired(candidate, now))
    const next = projection.refreshSource !== false || live.length === 0 ? now
      : Math.min(...live.filter(candidate => candidate.resolvedNotification === undefined
        || this.canDispatchNativeNotifications(uid)).map(candidate => candidate.nextAttemptAtMillis ?? now))
    return Math.max(next, this.projectionRetryAt.get(uid) ?? 0)
  }

  private canDispatchNativeNotifications(uid: string): boolean {
    return !this.nativeNotificationFlights.has(uid) && this.nativeNotificationFlights.size < 3
  }

  private pendingProjectionRetryDelay(): number {
    const now = Date.now()
    const preferredUid = this.preferredProjectionUid()
    let delay = Number.POSITIVE_INFINITY
    for (const [uid, projection] of this.pendingChatProjections) {
      if (this.projectingSessions.has(uid)
        || (uid === preferredUid ? this.preferredProjectionInFlight : this.projectionInFlight)) continue
      delay = Math.min(delay, Math.max(0, this.projectionReadyAt(uid, projection, now) - now))
    }
    return delay
  }

  private async flushChatSessionProjections(): Promise<void> {
    if (this.pendingChatProjections.size === 0 || this.disposed) return
    const now = Date.now()
    const preferredUid = this.preferredProjectionUid()
    const preferredPending = preferredUid === undefined ? undefined : this.pendingChatProjections.get(preferredUid)
    const preferred = preferredUid !== undefined && preferredPending !== undefined
      && !this.preferredProjectionInFlight && !this.projectingSessions.has(preferredUid)
      && this.projectionReadyAt(preferredUid, preferredPending, now) <= now
    if (!preferred && this.projectionInFlight) { this.scheduleProjectionFlush(0); return }
    const pending: Array<[string, PendingChatProjection]> = []
    for (const [uid, projection] of [...this.pendingChatProjections]) {
      if (this.projectingSessions.has(uid) || (preferred ? uid !== preferredUid : uid === preferredUid)
        || this.projectionReadyAt(uid, projection, now) > now) continue
      const liveHints = projection.notificationHints.filter(candidate => !notificationExpired(candidate, now))
      const dueHints = liveHints.filter(candidate => (candidate.nextAttemptAtMillis ?? 0) <= now
        && (candidate.resolvedNotification === undefined || this.canDispatchNativeNotifications(uid)))
      const unresolvedDueEventUids = new Set(dueHints
        .filter(candidate => candidate.resolvedNotification === undefined)
        .sort((left, right) => left.hint.latestSequence - right.hint.latestSequence)
        .slice(0, MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ)
        .map(candidate => candidate.hint.eventUid))
      const notificationHints = dueHints.filter(candidate => candidate.resolvedNotification !== undefined
        || unresolvedDueEventUids.has(candidate.hint.eventUid))
      const selectedEventUids = new Set(notificationHints.map(candidate => candidate.hint.eventUid))
      const deferredHints = liveHints.filter(candidate => !selectedEventUids.has(candidate.hint.eventUid))
      if (projection.refreshSource === false && notificationHints.length === 0) {
        if (liveHints.length === 0) this.pendingChatProjections.delete(uid)
        else this.pendingChatProjections.set(uid, { ...projection, notificationHints: liveHints })
        continue
      }
      this.pendingChatProjections.delete(uid)
      if (deferredHints.length > 0) {
        this.pendingChatProjections.set(uid, {
          ...projection,
          notificationHints: deferredHints,
          refreshSource: false,
        })
      }
      pending.push([uid, { ...projection, notificationHints }])
      if (pending.length >= 50) break
    }
    if (pending.length === 0) {
      if (this.pendingChatProjections.size > 0) this.scheduleProjectionFlush(0)
      return
    }
    const ticket = Symbol()
    if (preferred) this.preferredProjectionInFlight = ticket
    else this.projectionInFlight = ticket
    for (const [uid] of pending) this.projectingSessions.set(uid, ticket)
    // One preferred flight and one bounded background batch can progress independently.
    // The existing transport coordinator still owns all concurrency/rate budgets.
    if (this.pendingChatProjections.size) this.scheduleProjectionFlush(this.pendingProjectionRetryDelay())
    const isCurrent = () => !this.disposed
      && (this.projectionInFlight === ticket || this.preferredProjectionInFlight === ticket)
    try {
      const failed = await this.refreshChatSessionProjectionBatch(pending, true)
      if (!isCurrent()) return
      for (const [uid] of pending) {
        if (!failed.some(([failedUid]) => failedUid === uid)) {
          this.projectionRetryCounts.delete(uid)
          this.projectionRetryAt.delete(uid)
        }
      }
      this.requeueProjectionFailures(failed)
    } catch (error) {
      if (!isCurrent()) return
      console.warn('dsh-arkme: Chat incremental projection failed:', safeFailureMessage(error))
      this.requeueProjectionFailures(pending)
    } finally {
      if (CHAT_NOTIFICATION_DIAGNOSTICS) notificationDiagnostic('timeline_body_stage', {
        stage: 'projection-released', atMillis: Date.now(),
        latestSequence: Math.max(0, ...pending.map(([, value]) => value.latestSequence)),
      })
      if (this.projectionInFlight === ticket) this.projectionInFlight = undefined
      if (this.preferredProjectionInFlight === ticket) this.preferredProjectionInFlight = undefined
      for (const [uid] of pending) if (this.projectingSessions.get(uid) === ticket) this.projectingSessions.delete(uid)
      if (this.pendingChatProjections.size > 0) this.scheduleProjectionFlush(this.pendingProjectionRetryDelay())
    }
  }

  private requeueProjectionFailures(failed: Array<[string, PendingChatProjection]>): void {
    for (const [uid, projection] of failed) {
      if (projection.accountUserId !== undefined
        && (projection.accountUserId !== this.attentionOwnerUserId
          || projection.accountOwnerGeneration !== this.attentionOwnerGeneration)) continue
      const retries = (this.projectionRetryCounts.get(uid) ?? 0) + 1
      const notificationHints = projection.notificationHints.filter(candidate => !notificationExpired(candidate))
      if (retries > MAX_PROJECTION_RETRIES && notificationHints.length === 0) {
        this.projectionRetryCounts.delete(uid)
        this.projectionRetryAt.delete(uid)
        console.warn('dsh-arkme: Chat projection retry exhausted for one session')
        continue
      }
      this.projectionRetryCounts.set(uid, Math.min(MAX_PROJECTION_RETRIES, retries))
      // A failed background session must not back off fresh arrivals in another chat.
      const newer = this.pendingChatProjections.get(uid)
      if (newer === undefined || newer.latestSequence <= projection.latestSequence) {
        const delay = Math.min(5_000, 500 * 2 ** Math.min(3, retries - 1))
        this.projectionRetryAt.set(uid, Date.now() + Math.round(delay * (0.8 + Math.random() * 0.4)))
      }
      this.mergePendingChatProjection(uid, { ...projection, notificationHints })
    }
  }

  private mergePendingChatProjection(uid: string, incoming: PendingChatProjection): void {
    if (incoming.accountUserId !== undefined
      && (incoming.accountUserId !== this.attentionOwnerUserId
        || incoming.accountOwnerGeneration !== this.attentionOwnerGeneration)) return
    const current = this.pendingChatProjections.get(uid)
    if (current === undefined) {
      this.pendingChatProjections.set(uid, {
        latestSequence: incoming.latestSequence,
        notificationHints: [...incoming.notificationHints],
        refreshSource: incoming.refreshSource,
        refreshTimeline: incoming.refreshTimeline,
        interactionReadCursorChanged: incoming.interactionReadCursorChanged,
        ...(incoming.confirmedReadSequence !== undefined ? { confirmedReadSequence: incoming.confirmedReadSequence } : {}),
        refreshPreview: incoming.refreshPreview,
        minimumActivityAtMillis: incoming.minimumActivityAtMillis,
        previewUpdatedAtMillis: incoming.previewUpdatedAtMillis,
        accountUserId: incoming.accountUserId,
        accountOwnerGeneration: incoming.accountOwnerGeneration,
      })
      return
    }
    if (current.accountUserId !== undefined && incoming.accountUserId !== undefined
      && current.accountUserId !== incoming.accountUserId) {
      this.pendingChatProjections.set(uid, {
        latestSequence: incoming.latestSequence,
        notificationHints: [...incoming.notificationHints],
        refreshSource: incoming.refreshSource,
        refreshTimeline: incoming.refreshTimeline,
        interactionReadCursorChanged: incoming.interactionReadCursorChanged,
        ...(incoming.confirmedReadSequence !== undefined ? { confirmedReadSequence: incoming.confirmedReadSequence } : {}),
        refreshPreview: incoming.refreshPreview,
        minimumActivityAtMillis: incoming.minimumActivityAtMillis,
        previewUpdatedAtMillis: incoming.previewUpdatedAtMillis,
        accountUserId: incoming.accountUserId,
        accountOwnerGeneration: incoming.accountOwnerGeneration,
      })
      return
    }
    const byEventUid = new Map(current.notificationHints.map(item => [item.hint.eventUid, item]))
    for (const item of incoming.notificationHints) {
      const existing = byEventUid.get(item.hint.eventUid)
      byEventUid.set(item.hint.eventUid, existing === undefined ? item : {
        ...existing,
        attempts: Math.max(existing.attempts, item.attempts),
        baselinePassed: existing.baselinePassed === true || item.baselinePassed === true,
        accountUserId: existing.accountUserId ?? item.accountUserId,
        accountOwnerGeneration: existing.accountOwnerGeneration ?? item.accountOwnerGeneration,
        receivedAtMillis: existing.receivedAtMillis ?? item.receivedAtMillis,
        resolvedNotification: existing.resolvedNotification ?? item.resolvedNotification,
        nextAttemptAtMillis: Math.max(existing.nextAttemptAtMillis ?? 0, item.nextAttemptAtMillis ?? 0) || undefined,
      })
    }
    const mergedConfirmedReadSeq = Math.max(current.confirmedReadSequence ?? 0, incoming.confirmedReadSequence ?? 0)
    this.pendingChatProjections.set(uid, {
      latestSequence: Math.max(current.latestSequence, incoming.latestSequence),
      interactionReadCursorChanged: current.interactionReadCursorChanged === true || incoming.interactionReadCursorChanged === true,
      ...(mergedConfirmedReadSeq > 0 ? { confirmedReadSequence: mergedConfirmedReadSeq } : {}),
      notificationHints: [...byEventUid.values()].slice(-256),
      refreshSource: current.refreshSource !== false || incoming.refreshSource !== false,
      refreshTimeline: current.refreshTimeline !== false || incoming.refreshTimeline !== false,
      refreshPreview: current.refreshPreview === true || incoming.refreshPreview === true,
      minimumActivityAtMillis: Math.max(current.minimumActivityAtMillis ?? 0, incoming.minimumActivityAtMillis ?? 0),
      previewUpdatedAtMillis: Math.max(current.previewUpdatedAtMillis ?? 0, incoming.previewUpdatedAtMillis ?? 0),
      accountUserId: current.accountUserId ?? incoming.accountUserId,
      accountOwnerGeneration: current.accountOwnerGeneration ?? incoming.accountOwnerGeneration,
    })
  }

  async refreshChatSessionProjectionBatch(
    pending: Array<[string, PendingChatProjection]>,
    releaseBeforeNativeCompletion = false,
  ): Promise<Array<[string, PendingChatProjection]>> {
    const projectionStartedAt = Date.now()
    const session = await this.runtime.requireSession()
    this.activateAttentionOwner(session.userId)
    const ownerGeneration = this.attentionOwnerGeneration
    if (CHAT_NOTIFICATION_DIAGNOSTICS) notificationDiagnostic('timeline_body_stage', {
      stage: 'session-ready', atMillis: Date.now(), millis: Date.now() - projectionStartedAt,
      latestSequence: Math.max(0, ...pending.map(([, value]) => value.latestSequence)),
    })
    pending = pending.filter(([, projection]) => {
      projection.accountUserId ??= projection.notificationHints.find(item => item.accountUserId !== undefined)
        ?.accountUserId ?? session.userId
      projection.accountOwnerGeneration ??= projection.notificationHints
        .find(item => item.accountOwnerGeneration !== undefined)?.accountOwnerGeneration ?? ownerGeneration
      return projection.accountUserId === session.userId
        && projection.accountOwnerGeneration === ownerGeneration
    })
    if (pending.length === 0) return []
    for (const [uid, projection] of pending) {
      if (projection.refreshSource === false
        && this.source.cachedChatSourceByKey(`${String(session.userId)}:${uid}`) === undefined) {
        projection.refreshSource = true
      }
    }
    const sourcePending = pending.filter(([, projection]) => projection.refreshSource !== false && !projection.refreshPreview)
    const currentPrivacyEpoch = (): number | undefined => this.source.currentPrivacyEpoch?.(session.userId)
    const isPrivacyEpochCurrent = (expectedEpoch: number | undefined): boolean =>
      expectedEpoch === undefined || currentPrivacyEpoch() === expectedEpoch
    // Capture account privacy epoch BEFORE launching display-snapshots so any concurrent
    // privacy eviction, policy change, or unverified-preview clear invalidates this flight.
    const batchPrivacyEpoch = currentPrivacyEpoch()
    const preferredUid = this.preferredProjectionUid()
    const interactive = (uid: string, projection: PendingChatProjection) => projection.notificationHints.length > 0
      && (preferredUid === undefined || uid === preferredUid)
    const displayStartedAt = Date.now()
    let displayMillis = 0
    let displaySettled = false
    const displayReady = (async () => {
      const bundles = new Map<string, Record<string, unknown>>()
      if (sourcePending.length > 0) {
        const sessionUids = sourcePending.map(([uid]) => uid).sort()
        const projectionBatchKey = sessionUids.join('|')
        const displayData = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/display-snapshots', { chat_session_uids: sessionUids }, session,
          undefined,
          {
            lane: sourcePending.some(([uid, projection]) => interactive(uid, projection))
              ? 'interactive-read' : 'background-read',
            key: `projection:display:${projectionBatchKey}`,
            traffic: 'message-sync',
          },
        )
        for (const raw of listValue(displayData.items)) {
          const bundle = objectValue(raw)
          const uid = stringValue(objectValue(bundle.session).chat_session_uid).trim()
          if (uid !== '') bundles.set(uid, bundle)
        }
      }
      displayMillis = Date.now() - displayStartedAt
      return bundles
    })().catch(() => undefined).then(value => { displaySettled = true; return value })
    const failed: Array<[string, PendingChatProjection]> = []
    // Three notification lanes preserve per-session order without occupying
    // the three body-projection workers. The batch owns and awaits both groups.
    const notificationLanes = Array.from({ length: 3 }, () => Promise.resolve())
    let nextNotificationLane = 0
    const project = async ([uid, projection]: [string, PendingChatProjection]) => {
      const usesBatchDisplay = projection.refreshSource !== false && !projection.refreshPreview
      const capturedPrivacyEpoch = usesBatchDisplay ? batchPrivacyEpoch : currentPrivacyEpoch()
      if (!isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
      let timelineProjection: {
        items: ArkmeTimelineItem[]
        notificationIdentities: ArkmeTimelineNotificationIdentity[]
        interactionSourceKeys?: string[]
      } | undefined
      const previewBundle = projection.refreshSource !== false && projection.refreshPreview
        ? await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/detail', { chat_session_uid: uid }, session, undefined,
          { lane: uid === preferredUid ? 'interactive-read' : 'background-read', key: `projection:preview:${uid}`, traffic: 'message-sync', bypassCache: true },
        ) : undefined
      if (previewBundle !== undefined && stringValue(objectValue(previewBundle.session).chat_session_uid) !== uid) {
        throw new Error('Chat preview snapshot identity is invalid')
      }
      if (ownerGeneration !== this.attentionOwnerGeneration || this.disposed
        || !isPrivacyEpochCurrent(capturedPrivacyEpoch)
        || (await this.runtime.sessionStore.read())?.userId !== session.userId) return []
      if ((projection.minimumActivityAtMillis ?? 0) > (arkmeChatActivityPreview(previewBundle ?? {}, session.userId).latestActivityAtMillis ?? 0)) {
        throw new Error('Chat activity snapshot does not cover the member join')
      }
      const cached = this.source.cachedChatSourceByKey(`${String(session.userId)}:${uid}`)
      const earlySource = uid === preferredUid && cached?.kind === 'private_chat'
        && cached.directMessageAdmissionApplicable === true ? cached : undefined
      const needsTail = projection.refreshSource !== false && projection.refreshTimeline !== false
        || projection.notificationHints.some(candidate => candidate.resolvedNotification === undefined)
      if (needsTail || earlySource !== undefined) {
        const unresolvedHints = projection.notificationHints
          .filter(candidate => candidate.resolvedNotification === undefined)
        const firstHintSequence = unresolvedHints.reduce(
          (minimum, item) => Math.min(minimum, item.hint.latestSequence),
          projection.latestSequence,
        )
        const requiredAfterSequence = Math.max(0, firstHintSequence - 1)
        const afterSequence = Math.max(0, Math.min(cached?.latestSequence ?? requiredAfterSequence, requiredAfterSequence))
        const notificationAttempt = unresolvedHints.reduce(
          (maximum, item) => Math.max(maximum, item.attempts),
          0,
        )
        const tailStartedAt = Date.now()
        if (CHAT_NOTIFICATION_DIAGNOSTICS) notificationDiagnostic('timeline_body_stage', {
          stage: 'tail-start', atMillis: tailStartedAt, latestSequence: projection.latestSequence,
          hintWaitMillis: tailStartedAt - Math.min(tailStartedAt,
            ...unresolvedHints.map(candidate => candidate.receivedAtMillis ?? tailStartedAt)),
        })
        const data = needsTail ? await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chat/timeline/tail', { chat_session_uid: uid, after_seq: afterSequence, limit: 50 }, session,
          undefined,
          {
            lane: interactive(uid, projection) ? 'interactive-read' : 'background-read',
            key: `projection:tail:${uid}:${String(afterSequence)}:${String(notificationAttempt)}`,
          },
        ) : { items: [] }
        const tailMillis = Date.now() - tailStartedAt
        // Human direct bodies carry their own actor snapshots. A directory read
        // must not hold a confirmed body while fetching unrelated unread/title facts.
        // Unknown sessions and Bot/group profile projection retain the bundle path.
        let earlyItems: ArkmeTimelineItem[] | undefined
        let identities = timelineNotificationIdentities(data)
        if (earlySource !== undefined) {
          earlyItems = []
          const sourceKey = earlySource.sourceKey ?? await this.source.chatDirectorySourceKey(session.userId, uid)
          const publishBody = async (raw: Record<string, unknown>) => {
            const items = await this.projectionReader.chatTimelineItems(raw, session, uid, 'private_chat')
            if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) return
            const byId = new Map(earlyItems!.map(item => [item.itemUid, item]))
            for (const item of items) byId.set(item.itemUid, item)
            earlyItems = [...byId.values()].slice(-MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ)
            if (CHAT_NOTIFICATION_DIAGNOSTICS) notificationDiagnostic('timeline_body_stage', {
              stage: 'body-ready', atMillis: Date.now(), itemCount: items.length,
              latestSequence: Math.max(0, ...items.map(item => item.sequence ?? 0)),
            })
            if (items.length > 0) this.emitChatClientEvent({
              type: 'timeline-items', revision: this.nextChatClientRevision(),
              source: { sourceRef: earlySource.conversationRef ?? earlySource.sourceRef, sourceKey,
                latestSequence: Math.max(...items.map(item => item.sequence ?? 0)) }, items,
            })
          }
          if (needsTail) await publishBody(data)
          // The same body worker continues on new hints while the independent
          // display request retries. No polling, extra flight, or unbounded buffer.
          while (!displaySettled && ownerGeneration === this.attentionOwnerGeneration
            && isPrivacyEpochCurrent(capturedPrivacyEpoch)
            && earlyItems.length < MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ
            && projection.notificationHints.length < MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ) {
            const queued = this.pendingChatProjections.get(uid)
            const fresh = queued?.notificationHints.filter(candidate => candidate.attempts === 0
              && candidate.resolvedNotification === undefined && !notificationExpired(candidate))
              .slice(0, MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ - projection.notificationHints.length) ?? []
            if (queued && fresh.length) {
              const selected = new Set(fresh.map(candidate => candidate.hint.eventUid))
              this.pendingChatProjections.set(uid, { ...queued, refreshSource: true, refreshTimeline: false,
                notificationHints: queued.notificationHints.filter(candidate => !selected.has(candidate.hint.eventUid)) })
              projection.notificationHints.push(...fresh)
              projection.latestSequence = Math.max(projection.latestSequence, queued.latestSequence)
              const missing = fresh.filter(candidate => !identities.some(identity => identity.relationUid === candidate.hint.relationUid))
              if (!missing.length) continue
              const frontier = Math.max(afterSequence, ...earlyItems.map(item => item.sequence ?? 0))
              const after = Math.min(frontier, ...missing.map(candidate => candidate.hint.latestSequence - 1))
              const extra = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
                '/api/v1/chat/timeline/tail', { chat_session_uid: uid, after_seq: Math.max(0, after),
                  limit: MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ - earlyItems.length }, session, undefined,
                { lane: 'interactive-read', key: `projection:tail:${uid}:${String(after)}:0` })
              identities = [...identities, ...timelineNotificationIdentities(extra)].slice(-MAX_NOTIFICATION_HINTS_PER_TIMELINE_READ)
              await publishBody(extra)
              continue
            }
            let wake!: () => void
            const arrived = new Promise<void>(resolve => { wake = resolve })
            this.pendingBodyWaiters.set(uid, wake)
            try { await Promise.race([displayReady, arrived]) }
            finally { if (this.pendingBodyWaiters.get(uid) === wake) this.pendingBodyWaiters.delete(uid) }
          }
          if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
        }
        const bundles = await displayReady
        if (!isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
        const projectStartedAt = Date.now()
        if (bundles === undefined && previewBundle === undefined && projection.refreshSource !== false) throw new Error('Chat display projection failed')
        const bundle = previewBundle ?? bundles?.get(uid)
        const sessionKind = numberValue(objectValue(bundle).session_kind
          ?? objectValue(objectValue(bundle).session).session_kind)
        const sourceKind = sessionKind === 2 ? 'group_chat'
          : sessionKind === 1 || sessionKind === 3 ? 'private_chat'
            : cached?.kind === 'group_chat' || cached?.kind === 'private_chat' ? cached.kind : undefined
        if (sourceKind === 'group_chat' && groupInteractionTraceEnabled()) {
          const group = groupInteractionTraceKey(await this.source.chatDirectorySourceKey(session.userId, uid))
          for (const identity of identities) groupInteractionTrace('group-tail-result', {
            group, message: groupInteractionTraceKey(identity.itemUid), sequence: identity.sequence,
            tailStartedAt, tailMs: tailMillis, displayStartedAt, displayMs: displayMillis, projectionSequence: projection.latestSequence,
          })
        }
        const interactionPeers = sourceKind === 'group_chat' && needsTail && !projection.refreshPreview
          ? groupInteractionPeers(data, session.userId, afterSequence, projection.latestSequence)
          : undefined
        const interactionSourceKeys = interactionPeers?.length === 0 ? []
          : interactionPeers === undefined ? undefined : this.projectionReader.interactionSourceKeys?.(session.userId, interactionPeers)
        timelineProjection = {
          ...(interactionSourceKeys === undefined ? {} : { interactionSourceKeys }),
          items: earlyItems ?? await this.projectionReader.chatTimelineItems(
            data,
            session,
            uid,
            sourceKind,
            bundle,
          ),
          notificationIdentities: identities,

        }
        if (CHAT_NOTIFICATION_DIAGNOSTICS) notificationDiagnostic('timeline_projection_timing', { tailMillis, displayMillis, projectMillis: Date.now() - projectStartedAt,
          itemCount: timelineProjection.items.length, stats: JSON.stringify(this.runtime.requestStats()) })
      }
      if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
      const bundles = await displayReady
      if (!isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
      const updates: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }>['updates'] = []
      const sidebarNotificationHints: Array<{ uid: string; candidate: PendingChatNotificationHint }> = []
      const notifications: Array<{
        notification: ArkmeMessageNotification
        candidate: PendingChatNotificationHint
        uid: string
        latestSequence: number
      }> = []
        const bundle = previewBundle ?? bundles?.get(uid)
        if (projection.refreshSource !== false && bundle === undefined) {
          // Pure team-delegated groups are absent from personal /chats/display-snapshots;
          // once display-snapshots succeeds without a personal bundle for a read-cursor-only hint,
          // emit a targeted team.group.read.changed event instead of retrying 3 times.
          if (
            bundles !== undefined
            && projection.refreshPreview !== true
            && projection.refreshTimeline === false
            && projection.interactionReadCursorChanged === true
            && projection.notificationHints.length === 0
          ) {
            if (typeof this.source.chatDirectorySourceKey === 'function') {
              const canonicalChatSourceKey = await this.source.chatDirectorySourceKey(session.userId, uid)
              if (!this.disposed && ownerGeneration === this.attentionOwnerGeneration) {
                const confirmedSequence = projection.confirmedReadSequence
                this.emitChatClientEvent({
                  type: 'team-invalidated',
                  revision: this.nextChatClientRevision(),
                  receiptOnly: true,
                  change: {
                    kind: 'team.group.read.changed',
                    canonicalChatSourceKey,
                    ...(confirmedSequence !== undefined && Number.isSafeInteger(confirmedSequence) && confirmedSequence > 0
                      ? { sequence: confirmedSequence }
                      : {}),
                  },
                })
              }
            }
            return []
          }
          return [[uid, projection] as [string, PendingChatProjection]]
        }
        const cacheKey = `${String(session.userId)}:${uid}`
        const timelineItems = timelineProjection?.items ?? []
        try {
          const cachedSource = this.source.cachedChatSourceByKey(cacheKey)
          const source = projection.refreshSource === false
            ? cachedSource
            : await this.source.chatSourceFromBundle(bundle!, session, cachedSource, timelineItems, { previewSnapshot: previewBundle !== undefined, ...(projection.previewUpdatedAtMillis ? { previewUpdatedAtMillis: projection.previewUpdatedAtMillis } : {}) })
          if (source === undefined) {
            if (!isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
            this.mergePendingChatProjection(uid, { ...projection, refreshSource: true })
            return [[uid, projection] as [string, PendingChatProjection]]
          }
          const sourceKey = source.sourceKey ?? await this.source.chatDirectorySourceKey(session.userId, uid)
          if (this.disposed || ownerGeneration !== this.attentionOwnerGeneration
            || !isPrivacyEpochCurrent(capturedPrivacyEpoch)
            || (await this.runtime.sessionStore.read())?.userId !== session.userId) return []
          if (projection.refreshSource !== false) {
            if (this.source.setChatSourceByKey(cacheKey, source, capturedPrivacyEpoch) === false) return []
          }
          if (projection.refreshSource !== false) {
            let interactionSourceKeys = timelineProjection?.interactionSourceKeys
            const reconcileGroupRead = source.kind === 'group_chat' && projection.interactionReadCursorChanged === true
            if (reconcileGroupRead) {
              this.groupInteractionCoverage.delete(sourceKey)
            } else if (source.kind === 'group_chat') {
              const coverage = groupInteractionCoverageKey(bundle, projection.latestSequence, source.latestSequence, projection.refreshPreview)
              if (coverage !== undefined && interactionSourceKeys !== undefined) {
                this.groupInteractionCoverage.delete(sourceKey)
                this.groupInteractionCoverage.set(sourceKey, coverage)
                if (this.groupInteractionCoverage.size > 512) this.groupInteractionCoverage.delete(this.groupInteractionCoverage.keys().next().value!)
              } else if (coverage !== undefined && coverage === this.groupInteractionCoverage.get(sourceKey)) {
                interactionSourceKeys = []
              } else {
                this.groupInteractionCoverage.delete(sourceKey)
              }
            }
            if (groupInteractionTraceEnabled() && (source.kind === 'group_chat' || source.kind === 'private_chat')) {
              groupInteractionTrace('host-delta-ready', {
                ...(source.kind === 'group_chat' ? { group: groupInteractionTraceKey(sourceKey) } : { contact: groupInteractionTraceKey(sourceKey) }),
                sourceKind: source.kind, sequence: projection.latestSequence, timelineItems: timelineItems.length,
                refreshPreview: projection.refreshPreview === true, refreshTimeline: projection.refreshTimeline !== false,
                targets: interactionSourceKeys?.map(groupInteractionTraceKey).join(','),
                mode: interactionSourceKeys === undefined ? 'directory' : 'targeted',
              })
            }
            updates.push({ sourceKey, source, timelineItems,
              ...(interactionSourceKeys === undefined ? {} : { interactionSourceKeys }),
              ...(reconcileGroupRead && interactionSourceKeys !== undefined ? { reconcileInteractionRead: true } : {}),
            })
            for (const candidate of projection.notificationHints.filter(item => item.attempts === 0)) {
              sidebarNotificationHints.push({ uid, candidate })
            }
          }
          if (source.kind === 'private_chat' || source.kind === 'group_chat') {
            for (const candidate of projection.notificationHints
              .sort((left, right) => left.hint.latestSequence - right.hint.latestSequence)) {
              const state = this.chatRealtime.state()
              let liveCandidate = candidate
              if (candidate.baselinePassed === true) {
                if (candidate.accountUserId !== session.userId
                  || candidate.accountOwnerGeneration !== ownerGeneration) continue
              } else {
                if (candidate.accountUserId !== undefined && candidate.accountUserId !== session.userId) continue
                if (candidate.connectionGeneration !== state.connectionGeneration) continue
                if (this.notificationBaselineGeneration !== candidate.connectionGeneration
                  || this.notificationBaselineUserId !== session.userId) {
                  this.mergePendingChatProjection(uid, {
                    latestSequence: projection.latestSequence,
                    notificationHints: [{ ...candidate, nextAttemptAtMillis: Date.now() + 200 }],
                    refreshSource: false,
                    accountUserId: session.userId,
                    accountOwnerGeneration: ownerGeneration,
                  })
                  continue
                }
                const baselineSequence = this.notificationBaselineSequences.get(uid) ?? 0
                if (candidate.hint.latestSequence <= baselineSequence) continue
                liveCandidate = {
                  ...candidate,
                  accountUserId: session.userId,
                  accountOwnerGeneration: ownerGeneration,
                  baselinePassed: true,
                }
              }
              if (candidate.hint.senderUserId === session.userId || source.notificationAllowed !== true) continue
              let notification = liveCandidate.resolvedNotification
              if (notification === undefined) {
                const message = notificationTimelineItem(
                  timelineItems,
                  timelineProjection?.notificationIdentities ?? [],
                  candidate.hint,
                )
                if (message === undefined) {
                  const attempts = candidate.attempts + 1
                  this.mergePendingChatProjection(uid, {
                    latestSequence: projection.latestSequence,
                    notificationHints: [{
                      ...liveCandidate,
                      attempts,
                      nextAttemptAtMillis: Date.now() + notificationRetryDelay(attempts),
                    }],
                    refreshSource: false,
                    accountUserId: session.userId,
                    accountOwnerGeneration: ownerGeneration,
                  })
                  continue
                }
                const richPreview = arkmeTimelineConversationPreview(message)
                const body = arkmeEmojiTokenSafePrefix(arkmeEmojiPlainText(
                  source.kind === 'group_chat' ? `${message.senderName}：${richPreview}` : richPreview,
                ), 120)
                notification = {
                  eventUid: candidate.hint.eventUid,
                  sourceRef: source.sourceRef,
                  sourceKey,
                  sourceKind: source.kind,
                  title: source.displayName,
                  body,
                  eventAtMillis: candidate.hint.eventAtMillis,
                }
                liveCandidate = { ...liveCandidate, resolvedNotification: notification }
              }
              notifications.push({ notification, candidate: liveCandidate, uid, latestSequence: projection.latestSequence })
            }
          }
        } catch {
          return [[uid, projection] as [string, PendingChatProjection]]
        }
      if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
      if (updates.length > 0) {
        const hasPrivacyLocked = updates.some(update => update.source.privacyLocked === true)
        this.source.invalidateSourceListCache(
          session.userId,
          'root',
          hasPrivacyLocked ? undefined : { preservePrivacyEpoch: true },
        )
        this.runtime.invalidateCalendarDates(this.runtime.requestScope(session.userId), updates.flatMap(update => [
          update.source.activeAtMillis, ...update.timelineItems.map(item => item.sendAtMillis),
        ]))
        this.emitChatClientEvent({
          type: 'sessions-delta',
          revision: this.nextChatClientRevision(),
          updates,
        })
        const emittedAtMillis = Date.now()
        for (const { candidate } of sidebarNotificationHints) {
          notificationDiagnostic('notification_sidebar_delta_emitted', {
            eventUid: candidate.hint.eventUid,
            connectionGeneration: candidate.connectionGeneration,
            attempt: candidate.attempts,
            emittedAtMillis,
            ...(candidate.receivedAtMillis === undefined ? {} : {
              durationFromHintMillis: Math.max(0, emittedAtMillis - candidate.receivedAtMillis),
            }),
          })
        }
        void this.refreshAttentionSummary()
      }
      if (notifications.length > 0) {
        const dispatch = async () => {
          const deliveries: Array<{
            entry: (typeof notifications)[number]
            fallbackToBrowser: boolean
            outcome: ArkmeDesktopNotificationDispatchResult['outcome'] | 'exception'
          }> = []
          for (let offset = 0; offset < notifications.length; offset += 1) {
            const chunk = notifications.slice(offset, offset + 1)
            deliveries.push(...await Promise.all(chunk.map(async entry => {
              const { notification, candidate } = entry
              if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) {
                return { entry, fallbackToBrowser: false, outcome: 'exception' as const }
              }
              const dispatchStartedAtMillis = Date.now()
              try {
                const outcome = await this.nativeAttention.showNotification({
                  idempotencyKey: notification.eventUid,
                  kind: 'chat.message',
                  occurredAtMillis: notification.eventAtMillis,
                  expiresAtMillis: notification.eventAtMillis + NOTIFICATION_EXPIRY_MILLIS,
                  presentation: { title: notification.title, body: notification.body },
                  activation: {
                    kind: 'chat-source',
                    sourceRef: notification.sourceRef,
                    sourceKey: notification.sourceKey,
                  },
                })
                const completedAtMillis = Date.now()
                notificationDiagnostic('notification_native_dispatch_completed', {
                  eventUid: notification.eventUid,
                  connectionGeneration: candidate.connectionGeneration,
                  attempt: candidate.attempts,
                  outcome: outcome.outcome,
                  completedAtMillis,
                  dispatchDurationMillis: Math.max(0, completedAtMillis - dispatchStartedAtMillis),
                  ...(candidate.receivedAtMillis === undefined ? {} : {
                    durationFromHintMillis: Math.max(0, completedAtMillis - candidate.receivedAtMillis),
                  }),
                })
                return { entry, fallbackToBrowser: outcome.fallbackToBrowser, outcome: outcome.outcome }
              } catch {
                // Retry only the same idempotency key; an uncertain native attempt must
                // never fan out into a second Browser delivery.
                const completedAtMillis = Date.now()
                notificationDiagnostic('notification_native_dispatch_completed', {
                  eventUid: notification.eventUid,
                  connectionGeneration: candidate.connectionGeneration,
                  attempt: candidate.attempts,
                  outcome: 'exception',
                  completedAtMillis,
                  dispatchDurationMillis: Math.max(0, completedAtMillis - dispatchStartedAtMillis),
                  ...(candidate.receivedAtMillis === undefined ? {} : {
                    durationFromHintMillis: Math.max(0, completedAtMillis - candidate.receivedAtMillis),
                  }),
                })
                return { entry, fallbackToBrowser: false, outcome: 'exception' as const }
              }
            })))
          }
          if (ownerGeneration !== this.attentionOwnerGeneration || !isPrivacyEpochCurrent(capturedPrivacyEpoch)) return []
          for (const { entry, fallbackToBrowser, outcome } of deliveries) {
            const { notification, candidate, uid, latestSequence } = entry
            if (outcome === 'native-failed' || outcome === 'rate-limited' || outcome === 'exception') {
              if (!notificationExpired(candidate)) {
                const attempts = candidate.attempts + 1
                this.mergePendingChatProjection(uid, {
                  latestSequence,
                  notificationHints: [{
                    ...candidate,
                    attempts,
                    nextAttemptAtMillis: Date.now() + notificationRetryDelay(attempts),
                  }],
                  refreshSource: false,
                  accountUserId: session.userId,
                  accountOwnerGeneration: ownerGeneration,
                })
              }
              continue
            }
            if (!fallbackToBrowser) continue
            this.emitChatClientEvent({
              type: 'message-notification',
              revision: this.nextChatClientRevision(),
              notification,
            })
          }
        }
        if (releaseBeforeNativeCompletion) {
          if (!this.canDispatchNativeNotifications(uid)) {
            const active = this.nativeNotificationFlights.get(uid)
            this.mergePendingChatProjection(uid, {
              ...projection, refreshSource: false, refreshTimeline: false,
              notificationHints: notifications.filter(entry => !active?.events.has(entry.notification.eventUid))
                .map(entry => entry.candidate),
            })
          } else {
            const ticket = Symbol()
            this.nativeNotificationFlights.set(uid, { ticket,
              events: new Set(notifications.map(entry => entry.notification.eventUid)) })
            // Native delivery keeps its existing bounded pending-hint store and
            // three slots, but cannot occupy the body-projection flight. Completion
            // wakes blocked resolved hints; no retry timer spins while slots are busy.
            void dispatch().catch(() => {
              if (ownerGeneration === this.attentionOwnerGeneration) this.requeueProjectionFailures([[uid, projection]])
            }).finally(() => {
              if (this.nativeNotificationFlights.get(uid)?.ticket !== ticket) return
              this.nativeNotificationFlights.delete(uid)
              if (this.pendingChatProjections.size) this.scheduleProjectionFlush(0)
            })
          }
        } else {
          const lane = nextNotificationLane++ % notificationLanes.length
          notificationLanes[lane] = notificationLanes[lane]!.then(dispatch)
            .then(() => undefined).catch(() => { failed.push([uid, projection]) })
        }
      }
      return []
    }
    let next = 0
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
      while (next < pending.length && ownerGeneration === this.attentionOwnerGeneration) {
        const entry = pending[next++]!
        try { failed.push(...await project(entry)) } catch { failed.push(entry) }
      }
    }))
    await Promise.all(notificationLanes)
    return failed
  }

  emitChatClientEvent(event: ArkmeChatClientEvent): void {
    if (event.type === 'timeline-changed' || event.type === 'members-invalidated' || event.type === 'member-events-invalidated'
      || event.type === 'read-ack') {
      if (event.sourceKey) this.groupInteractionCoverage.delete(event.sourceKey)
    } else if (event.type === 'reconcile' || event.type === 'chat-policy-invalidated' || event.type === 'conversation-list-preference-invalidated'
      || event.type === 'projection-invalidated' && event.projection === 'record') {
      this.groupInteractionCoverage.clear()
    }
    for (const listener of [...this.chatClientListeners]) listener(event)
    if(['timeline-changed','members-invalidated','member-events-invalidated','message-arrived','message-preparing','thought-invalidated'].includes(event.type)&&'sourceKey' in event&&event.sourceKey) {
      for(const sourceKey of this.audienceSourceAliases?.(event.sourceKey)??[]) {
        const scoped={...event,sourceKey,revision:this.nextChatClientRevision()}
        for(const listener of [...this.chatClientListeners])listener(scoped)
      }
    }
  }

  audienceSourceAliases?: (sourceKey:string)=>string[]

  nextChatClientRevision(): number {
    this.chatClientRevision += 1
    return this.chatClientRevision
  }
}
