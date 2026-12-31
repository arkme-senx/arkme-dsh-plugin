import { favoriteChanges } from './recording-favorite-client.js'
import { outgoingCallRealtimeSignals } from './outgoing-call-runtime.js'
import { recordingRealtimeSignals } from './recordings/recording-realtime-signal.js'
import { groupInteractionTrace, groupInteractionTraceKey, groupInteractionTraceEnabled } from '../group-interaction-diagnostics.js'
import { wakeArkmeFileTask } from './file-send-tasks.js'
import { publishThoughtInvalidation } from './thought-invalidations.js'
import { COMMON_GROUPS_AVATARS_UPDATED_EVENT } from '../common-groups.js'
import { createTeamMessageNotificationPresenter } from './team-message-notifications.js'
import { invalidateMessageQuoteSources } from './message-quote-invalidations.js'
import { invalidateMessageMarks } from './message-mark-invalidations.js'
import { publishNativeAnnotationInvalidation } from './native-annotation-invalidation.js'
import { arkmeMessageSync } from './message-sync-store.js'
import { callArkme } from './api.js'
import type { ArkmeMessageSyncProgress } from '../chat-message-sync.js'
import { officialNotifications } from './official-notification-store.js'
import { miniAppNotifications } from './miniapp-notification-store.js'
import { publishMiniAppHostEvent } from './miniapp-window.js'
import { docsNotifications } from './docs-notification-store.js'
import { invalidateTeamMessages, invalidateTeamWorkspace, notifyTeamMemberNicknameChanged } from './team-messaging-events.js'
import { applyTeamGroupReadAck, hasTeamWorkspaceGroup, hasTeamWorkspaceGroupUnread, recordCrossDeviceTeamGroupRead } from './team-conversation-directory.js'
import { getTeamGroupConfirmedCursor, teamGroupScopeKey } from './team-group-read-sync.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { homeTourDiagnostic } from './home-tour-diagnostics.js'
import { arkmeConversationMembers } from './conversation-members-store.js'
import { arkmeGroupMemberPresence } from './group-member-presence-store.js'
import { arkmeTeamMemberPresence } from './team-member-presence-store.js'
import { ARKME_PRESENCE_REFRESH_INTERVAL_MS } from '../presence.js'
import { useEffect, useRef } from 'react'
import { publishMemberEventHint } from './member-event-hints.js'
import { arkmeMemberEvents } from './member-event-cache.js'
import { invalidateDirectMessageAdmission } from './direct-message-admission.js'
import { privateChatActions } from './private-chat-actions-store.js'
import type { ArkmeAuthSnapshot, ArkmeBotSummary, ArkmeChatClientEvent } from '../types.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeCalendarInvalidations } from './calendar-invalidation-store.js'
import { arkmeCalendarMonths } from './calendar-month-cache.js'
import { activateSelfTopicDirectoryAccount, invalidateSelfTopicDirectories, resetSelfTopicDirectories } from './self-topic-directory-cache.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import {
  reconcileSelfPrivacyHardInvalidation,
  reconcileSelfPrivacyHostState,
  resetSelfPrivacyForProviderInstanceChange,
} from './self-privacy-coordinator.js'
import { arkmeAttentionSummary } from './attention-summary-store.js'
import {
  arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation,
} from './chat-directory-store.js'
import { arkmeDesktopNotifications } from './desktop-notification-runtime.js'
import { forgetNavigationProviderInstance } from './navigation-cache.js'
import { arkmeMessageReadReceipts } from './message-read-receipt-store.js'
import { clearAllTeamReceiptStores } from './team-read-receipts.js'
import { arkmeMessagePreparing } from './message-preparing-store.js'
import {
  reconcileArkmeProviderInstance, recoverArkmeProviderInstanceDirectory,
} from './provider-instance-runtime.js'
import { arkmeChatSourceIdentityKey } from './source-identity.js'
import { arkmeUi } from './ui-controller.js'
import { connectArkmeRealtime } from './realtime-connection.js'
import { publishLoginDeviceChange } from './login-device-events.js'
import { publishProfileChange } from './profile-change-store.js'
import { notifyContactRemarksInvalidated } from './contact-remark-events.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'

export function arkmeSelectedBotAffectedByChatDelta(
  selectedBot: ArkmeBotSummary | undefined,
  update: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }>,
): boolean {
  if (selectedBot?.conversationProjection !== 'chat' || selectedBot.chatSourceKey === undefined) return false
  return update.updates.some(item => item.source.kind === 'private_chat'
    && item.sourceKey === selectedBot.chatSourceKey)
}

function chatDeltaSourceKey(item: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }>['updates'][number]): string {
  return arkmeChatSourceIdentityKey({
    sourceRef: item.source.sourceRef,
    ...((item.sourceKey ?? item.source.sourceKey) === undefined ? {} : { sourceKey: item.sourceKey ?? item.source.sourceKey }),
  })
}

export function arkmeChatDeltaSourceKeys(
  update: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }>,
): string[] {
  return [...new Set(update.updates.map(chatDeltaSourceKey))]
}

export function arkmeChatDeltaCalendarDateStamps(
  update: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }>,
): number[] {
  return [...new Set(update.updates.flatMap(item => [
    item.source.activeAtMillis,
    ...item.timelineItems.map(timelineItem => timelineItem.sendAtMillis),
  ]).filter(value => Number.isFinite(value) && value > 0))]
}

export function arkmeRealtimeTimelineDeliveryAllowed(
  visibilityState: DocumentVisibilityState | undefined,
  hasFocus = true,
): boolean {
  return visibilityState !== 'hidden' && hasFocus
}

export function useArkmeRealtimeClientEvents(
  auth: ArkmeAuthSnapshot | undefined,
  authRevision: number,
  refreshDirectoryBaseline: boolean,
  { ownsMessagePreparing = false, ownsNotifications = true }: { ownsMessagePreparing?: boolean; ownsNotifications?: boolean } = {},
): void {
  useEffect(() => {
    void arkmeAuthStore.refresh().catch(() => undefined)
  }, [authRevision])

  // Notification lifetime follows the account, not token refresh or transport
  // reconnection. A routine auth revision must not dismiss an unread notice.
  const teamNotifications = useRef<ReturnType<typeof createTeamMessageNotificationPresenter> | undefined>(undefined)
  useEffect(() => {
    if (auth?.status !== 'authenticated' || auth.userId === undefined) return
    const userId = auth.userId, environment = auth.environment
    const presenter = createTeamMessageNotificationPresenter(() => {
      const current = arkmeAuthStore.getSnapshot().auth
      return current?.status === 'authenticated' && current.userId === userId && current.environment === environment
    })
    teamNotifications.current = presenter
    return () => {
      presenter.dispose()
      if (teamNotifications.current === presenter) teamNotifications.current = undefined
    }
  }, [auth?.environment, auth?.status, auth?.userId])

  useEffect(() => {
    if (auth?.status !== 'authenticated' || auth.userId === undefined) {
      resetSelfTopicDirectories()
      arkmeMessageSync.activateAccount(undefined)
      arkmeCalendarMonths.activateAccount(undefined)
      privateChatActions.activateAccount(undefined)
      arkmeConversationMembers.activateAccount(undefined)
      arkmeGroupMemberPresence.activateAccount(undefined)
      arkmeTeamMemberPresence.activateAccount(undefined)
      arkmeMemberEvents.activateAccount(undefined)
      arkmeChatDirectory.activateAccount(undefined)
      arkmeChatTimelineDelta.activateAccount(undefined)
      arkmeInterwovenInvalidation.activateAccount(undefined)
      arkmeAttentionSummary.activateAccount(undefined)
      arkmeMessageReadReceipts.activateAccount(undefined)
      clearAllTeamReceiptStores()
      recordingRealtimeSignals.reset()
      outgoingCallRealtimeSignals.reset()
      if (ownsMessagePreparing) arkmeMessagePreparing.activateAccount(undefined)
      return
    }
    const authenticatedUserId = auth.userId
    const authenticatedAccountScope = `${auth.environment}:${String(authenticatedUserId)}`
    activateSelfTopicDirectoryAccount(authenticatedAccountScope)
    arkmeMessageSync.activateAccount(authenticatedAccountScope)
    arkmeCalendarMonths.activateAccount(authenticatedAccountScope)
    privateChatActions.activateAccount(authenticatedAccountScope)
    arkmeConversationMembers.activateAccount(authenticatedAccountScope)
    arkmeGroupMemberPresence.activateAccount(authenticatedAccountScope)
    arkmeTeamMemberPresence.activateAccount(authenticatedAccountScope)
    arkmeMemberEvents.activateAccount(authenticatedAccountScope)
    arkmeChatDirectory.activateAccount(authenticatedAccountScope)
    arkmeChatTimelineDelta.activateAccount(authenticatedAccountScope)
    arkmeInterwovenInvalidation.activateAccount(authenticatedAccountScope)
    arkmeAttentionSummary.activateAccount(authenticatedUserId, authenticatedAccountScope)
    arkmeMessageReadReceipts.activateAccount(authenticatedUserId, authenticatedAccountScope)
    clearAllTeamReceiptStores(authenticatedAccountScope)
    // Only the persistent runtime owns transient presence; optional surfaces must not clear it.
    if (ownsMessagePreparing) arkmeMessagePreparing.activateAccount(authenticatedAccountScope)
    let stopped = false
    const recordingSignalSource = Symbol('realtime-client-events')
    const callSignalSource = Symbol('outgoing-call-realtime-events')
    let observedRevision: number | undefined
    let connectedOnce = false
    let initialConnection: Promise<void> | undefined
    let providerInstanceId: string | undefined
    let awaitingBaseline = false
    let receivedBaseline = false
    let connectionGeneration = 0
    let handledInstanceGeneration = 0
    let localReconnectGap = false
    let recoveryController: AbortController | undefined
    let lastAttentionDiagnosticAt = 0
    const diagnoseAttention = (reason: string, update: ArkmeChatClientEvent) => {
      if (update.type !== 'attention-summary' && update.type !== 'reconcile') return
      try {
        if (typeof localStorage === 'undefined' || localStorage.getItem('arkme:attention-diagnostics') !== '1') return
        const now = Date.now()
        if (now - lastAttentionDiagnosticAt < 1000) return
        lastAttentionDiagnosticAt = now
        const summary = update.type === 'attention-summary' ? update.summary : update.attentionSummary
        console.info('dsh-arkme: attention_browser', { reason, accountScope: authenticatedAccountScope,
          providerInstanceId: update.providerInstanceId, revision: update.revision,
          summaryVersion: summary?.summaryVersion, badgeCount: summary?.badgeCount,
          directoryBadgeCount: arkmeChatDirectory.totalBadgeUnreadCount(authenticatedAccountScope) })
      } catch { /* Optional diagnostics cannot affect event delivery. */ }
    }
    let events: ReturnType<typeof connectArkmeRealtime> | undefined
    const updateForeground = () => {
      const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
      arkmeConversationMembers.setForeground(visible)
      arkmeGroupMemberPresence.setForeground(visible)
      arkmeTeamMemberPresence.setForeground(visible)
      arkmeMessageReadReceipts.setForeground(visible)
    }
    const reconcileReceipts = () => { arkmeMessageReadReceipts.reconcile() }
    const browserDocument = typeof document === 'undefined' ? undefined : document
    const browserWindow = typeof window === 'undefined' ? undefined : window
    let teamGroupRootRefreshTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleTeamGroupRootRefresh = () => {
      if (stopped || teamGroupRootRefreshTimer !== undefined) return
      teamGroupRootRefreshTimer = setTimeout(() => {
        teamGroupRootRefreshTimer = undefined
        if (stopped) return
        void arkmeChatDirectory.refreshRoot({ force: true, silent: true }).catch(() => undefined)
      }, 300)
    }
    const refreshUnread = async (force = false) => {
      await arkmeChatDirectory.refreshRoot({ force })
    }
    if (refreshDirectoryBaseline) void refreshUnread().catch(() => undefined)
    const handleOpen = () => {
      if (stopped) return
      outgoingCallRealtimeSignals.setConnected(authenticatedAccountScope, false, callSignalSource)
      homeTourDiagnostic('realtime-open', { accountKey: authenticatedAccountScope, ownsMessagePreparing, refreshDirectoryBaseline })
      const generation = ++connectionGeneration
      localReconnectGap = observedRevision !== undefined
      recoveryController?.abort()
      const recovery = new AbortController()
      recoveryController = recovery
      awaitingBaseline = true
      if (ownsMessagePreparing) arkmeMessagePreparing.reset()
      reconcileReceipts()
      arkmeConversationMembers.refreshActive()
      arkmeGroupMemberPresence.refreshActive()
      arkmeTeamMemberPresence.refreshActive()
      invalidateDirectMessageAdmission()
      // The first generation already checks the instance before any directory read.
      // Joining it avoids treating its initial check as a later invalidation.
      if (!connectedOnce) {
        if (initialConnection !== undefined) return
        initialConnection = arkmeChatDirectory.prepareRoot().then(async () => {
          if (stopped) return
          if (refreshDirectoryBaseline) await refreshUnread()
          connectedOnce = true
        }).catch(() => { connectedOnce = false }).finally(() => { initialConnection = undefined })
        return
      }
      void reconcileArkmeProviderInstance()
        .then(async changed => {
          homeTourDiagnostic('realtime-provider-result', { accountKey: authenticatedAccountScope, changed, stopped })
          if (!changed || stopped || generation !== connectionGeneration || recovery.signal.aborted) return
          if (handledInstanceGeneration === generation) return
          if (providerInstanceId !== undefined && !awaitingBaseline) {
            // A stamped baseline already established the current owner; only revalidate its cache.
            await refreshUnread(true)
            return
          }
          observedRevision = undefined
          arkmeConversationMembers.reset()
          arkmeGroupMemberPresence.reset()
          arkmeTeamMemberPresence.reset()
          try {
            await recoverArkmeProviderInstanceDirectory({
              accountScope: authenticatedAccountScope,
              signal: recovery.signal,
              activateAccount: scope => { arkmeChatDirectory.activateAccount(scope) },
              refreshRoot: async force => { await refreshUnread(force) },
              onRefreshed: () => {
                if (stopped || recovery.signal.aborted || generation !== connectionGeneration) return
                arkmeCalendarInvalidations.publishAll()
                arkmeGroupMemberPresence.refreshActive()
                arkmeTeamMemberPresence.refreshActive()
                arkmeUi.chatChanged()
              },
            })
          } catch (error) {
            if (!stopped && !recovery.signal.aborted && generation === connectionGeneration) forgetNavigationProviderInstance()
            throw error
          }
        })
        .catch(() => undefined)
    }
    const handleMessage = (event: MessageEvent<string>) => {
      if (stopped) return
      try {
        const raw = JSON.parse(event.data) as { type?: unknown; providerInstanceId?: unknown }
        if (raw.providerInstanceId !== undefined && (typeof raw.providerInstanceId !== 'string'
          || raw.providerInstanceId.length === 0 || raw.providerInstanceId.length > 160)) return
        if (raw.type === 'outgoing-call-intent') {
          if (raw.providerInstanceId !== undefined) {
            if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(raw.providerInstanceId)) return
            if (providerInstanceId !== undefined && raw.providerInstanceId !== providerInstanceId) return
          }
          outgoingCallRealtimeSignals.wake(authenticatedAccountScope)
          return
        }
        const update = raw as ArkmeChatClientEvent
        if (!Number.isSafeInteger(update.revision) || update.revision < 0) return
        if (update.providerInstanceId !== undefined) {
          if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(update.providerInstanceId)) {
            diagnoseAttention('old-instance', update)
            return
          }
          if (awaitingBaseline || providerInstanceId === undefined) {
            if (update.type !== 'reconcile') { diagnoseAttention('awaiting-baseline', update); return }
            if (providerInstanceId !== update.providerInstanceId) {
              const hadLocalInstance = providerInstanceId !== undefined
              const instance = resetSelfPrivacyForProviderInstanceChange(update.providerInstanceId)
              if (instance.stale) { diagnoseAttention('old-instance', update); return }
              if (hadLocalInstance || instance.changed) {
                handledInstanceGeneration = connectionGeneration
                arkmeChatDirectory.activateAccount(undefined)
                arkmeChatDirectory.activateAccount(authenticatedAccountScope)
                void refreshUnread(true).catch(() => undefined)
              }
              observedRevision = undefined
              arkmeAttentionSummary.clear()
              arkmeMessageSync.activateAccount(authenticatedAccountScope, true)
            }
            providerInstanceId = update.providerInstanceId
            awaitingBaseline = false
            const supportsCallPush = (raw as { outgoingCallIntentEvents?: unknown }).outgoingCallIntentEvents === true
            outgoingCallRealtimeSignals.setConnected(authenticatedAccountScope, supportsCallPush, callSignalSource)
            const deviceConnection = update.loginDevicesConnection
            const connected = deviceConnection?.accountScope === authenticatedAccountScope && typeof deviceConnection.connected === 'boolean'
              ? deviceConnection.connected : undefined
            if (receivedBaseline || connected !== undefined) publishLoginDeviceChange(authenticatedAccountScope, connected)
            if (typeof update.connected === 'boolean' && (observedRevision === undefined || update.revision >= observedRevision)) {
              recordingRealtimeSignals.setConnected(authenticatedAccountScope, update.connected, recordingSignalSource)
            }
            receivedBaseline = true
          } else if (update.providerInstanceId !== providerInstanceId) { diagnoseAttention('old-instance', update); return }
        } else if (awaitingBaseline && update.type === 'reconcile') {
          awaitingBaseline = false
          const supportsCallPush = (raw as { outgoingCallIntentEvents?: unknown }).outgoingCallIntentEvents === true
          outgoingCallRealtimeSignals.setConnected(authenticatedAccountScope, supportsCallPush, callSignalSource)
          if (typeof update.connected === 'boolean' && (observedRevision === undefined || update.revision >= observedRevision)) {
            recordingRealtimeSignals.setConnected(authenticatedAccountScope, update.connected, recordingSignalSource)
          }
        }
        if (observedRevision !== undefined && update.revision <= observedRevision) { diagnoseAttention('old-revision', update); return }
        observedRevision = update.revision
        if (update.type === 'login-devices-changed') {
          if (update.accountScope === authenticatedAccountScope && typeof update.connected === 'boolean') {
            publishLoginDeviceChange(authenticatedAccountScope, update.connected)
          }
          return
        }
        if (update.type === 'file-send-progress') {
          wakeArkmeFileTask(update.userId, update.taskRef, update.task)
          return
        }
        diagnoseAttention('accepted', update)
        if (update.type === 'thought-invalidated') {
          if (update.accountScope === authenticatedAccountScope) publishThoughtInvalidation(update)
          return
        }
        if (update.type === 'message-sync-progress') {
          arkmeMessageSync.apply(update.progress)
          if (update.progress.accountKey === authenticatedAccountScope) {
            if (update.projections?.length) {
              arkmeChatTimelineDelta.applySyncProjections(update.projections)
              arkmeChatDirectory.applySyncAccessProjections(update.projections)
              arkmeInterwovenInvalidation.applyGroupAccess(update.projections)
            }
            if (update.interactionSourceKeys?.length) {
              groupInteractionTrace('catchup-interaction-contacts', { count: update.interactionSourceKeys.length })
              arkmeInterwovenInvalidation.invalidate(undefined, update.interactionSourceKeys)
            }
            if (update.sourceKeys?.length) arkmeChatTimelineDelta.localCacheUpdated(update.sourceKeys)
          }
          return
        }
        if (update.type === 'team-invalidated' && update.change?.kind === 'team.group.read.changed') {
          const canonicalKey = update.change.canonicalChatSourceKey
          if (canonicalKey) {
            recordCrossDeviceTeamGroupRead(authenticatedAccountScope, canonicalKey, update.change.sequence)
          }
          return
        }
        if (update.type === 'team-invalidated' && update.change?.kind === 'team.member.nickname.changed') {
          if (update.change.teamKey) {
            notifyTeamMemberNicknameChanged({
              accountKey: authenticatedAccountScope,
              teamKey: update.change.teamKey,
            })
          }
          return
        }
        if(update.type==='team-invalidated'&&(update.change?.kind==='team.group.changed'||update.change?.kind==='team.group.source.changed'||update.change?.kind==='team.group.timeline.changed')) {
          const changeKind = update.change.kind === 'team.group.changed'
            ? 'membership'
            : update.change.kind === 'team.group.source.changed'
              ? 'source'
              : 'timeline'
          invalidateTeamWorkspace(authenticatedAccountScope,update.change.canonicalChatSourceKey,changeKind)
          if(update.change.canonicalChatSourceKey)arkmeInterwovenInvalidation.invalidate(update.change.canonicalChatSourceKey, undefined, false, 'team-group-event')
          if(update.change.kind==='team.group.changed'){scheduleTeamGroupRootRefresh()}
          return
        }
        // A subscription snapshot is not an upstream reconnect. Only a gap
        // or the Host's explicit reconcile invalidates already authorized Team content.
        const teamReconcile = update.type === 'reconcile' && (!update.resumed || localReconnectGap) && (update.refresh !== 'if-stale' || localReconnectGap)
        if (teamReconcile && (!update.selfPrivacy || update.selfPrivacy.accountScope === authenticatedAccountScope)) {
          publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: authenticatedAccountScope })
        }
        if(teamReconcile||update.type==='team-invalidated'&&!update.change&&!update.receiptOnly)invalidateTeamWorkspace(authenticatedAccountScope)
        if (update.type === 'team-invalidated' || teamReconcile) invalidateTeamMessages(authenticatedAccountScope, update.type === 'team-invalidated' && update.receiptOnly === true,update.type==='team-invalidated'?update.change:undefined)
        if (update.type === 'team-invalidated') return
        if (update.type === 'self-profile-updated') {
          if (update.accountScope === authenticatedAccountScope) publishProfileChange(update.snapshot)
          return
        }
        if (update.type === 'directory-update') {
          void arkmeChatDirectory.receiveHostPage(update.page).catch(() => undefined)
          if (update.page.projection?.avatarRefs !== undefined && update.page.projection.avatarRefs.length > 0) {
            if (arkmeAvatarImages.syncActiveFromCache !== undefined) {
              void arkmeAvatarImages.syncActiveFromCache(update.page.projection.avatarRefs)
            } else {
              void arkmeAvatarImages.revalidateActive(update.page.projection.avatarRefs)
            }
          }
          return
        }
        if (update.type === 'members-invalidated') {
          arkmeInterwovenInvalidation.invalidate(update.sourceKey, undefined, true, 'members-changed')
          arkmeConversationMembers.invalidate(authenticatedAccountScope, { sourceKey: update.sourceKey, sourceRef: '' })
          return
        }
        if (update.type === 'member-events-invalidated') {
          arkmeInterwovenInvalidation.invalidate(update.sourceKey, undefined, true, 'member-event')
          arkmeConversationMembers.invalidate(authenticatedAccountScope, { sourceKey: update.sourceKey, sourceRef: '' })
          publishMemberEventHint({ account:authenticatedAccountScope, sourceKey:update.sourceKey,
            eventId:update.eventId, occurredAtMillis:update.occurredAtMillis })
          return
        }
        if (update.type === 'common-groups-avatars-updated') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(COMMON_GROUPS_AVATARS_UPDATED_EVENT, { detail: { sourceKey: update.sourceKey } }))
          }
          return
        }
        if (update.type === 'message-preparing') {
          if (ownsMessagePreparing) arkmeMessagePreparing.apply(update)
          return
        }
        if (update.type === 'message-arrived') {
          if (ownsMessagePreparing) arkmeMessagePreparing.messageArrived(update)
          return
        }
        if (update.type === 'realtime-connection-state') {
          recordingRealtimeSignals.setConnected(authenticatedAccountScope, update.connected, recordingSignalSource)
          return
        }
        if (update.type === 'reconcile') {
          if (typeof update.connected === 'boolean') {
            recordingRealtimeSignals.setConnected(authenticatedAccountScope, update.connected, recordingSignalSource)
          }
          if (update.selfPrivacy !== undefined && update.selfPrivacy.accountScope === authenticatedAccountScope) {
            reconcileSelfPrivacyHostState(update.selfPrivacy, {
              userId: authenticatedUserId,
              providerInstanceId: update.providerInstanceId,
            })
          }
          if (update.resumed === true && !localReconnectGap) {
            if (update.attentionSummary !== undefined) arkmeAttentionSummary.apply(update.attentionSummary)
            return
          }
          recordingRealtimeSignals.wake(authenticatedAccountScope, 'reconcile')
          publishThoughtInvalidation({ accountScope: authenticatedAccountScope })
          invalidateMessageQuoteSources()
          invalidateMessageMarks(true)
          publishNativeAnnotationInvalidation(authenticatedAccountScope)
          void callArkme<ArkmeMessageSyncProgress>('chat.sync.status', {}).then(progress => { if (!stopped) arkmeMessageSync.apply(progress) }).catch(() => undefined)
          officialNotifications.invalidate(authenticatedAccountScope)
          miniAppNotifications.invalidate(authenticatedAccountScope)
          docsNotifications.invalidate(authenticatedAccountScope)
          favoriteChanges.publish(authenticatedAccountScope)
          if (ownsMessagePreparing) arkmeMessagePreparing.reset()
          if (update.attentionSummary !== undefined) arkmeAttentionSummary.apply(update.attentionSummary)
          arkmeInterwovenInvalidation.invalidate(undefined, undefined, false, 'realtime-reconcile')
          reconcileReceipts()
          invalidateDirectMessageAdmission()
          if (update.refresh === 'none') return
          if (update.refresh === 'if-stale' && localReconnectGap && handledInstanceGeneration !== connectionGeneration) {
            // A short local connection gap may lose deltas even while the Browser's time-based cache is fresh.
            // Read the Host's current cached directory; the Host already owns upstream reconciliation.
            arkmeChatDirectory.invalidateRoot()
          }
          localReconnectGap = false
          void refreshUnread(update.refresh === 'force')
            .then(() => {
              if (stopped) return
              arkmeCalendarInvalidations.publishAll()
              arkmeUi.chatChanged()
            })
            .catch(() => undefined)
          return
        }
        if (update.type === 'read-ack') {
          arkmeInterwovenInvalidation.invalidate(update.sourceKey, update.sourceKind === 'private_chat' ? [] : undefined, false, 'read-ack')
          arkmeChatDirectory.updateReadAck(
            update.sourceRef,
            update.sourceKey,
            update.effectiveReadSequence,
            update.unreadCount,
            update.latestSequence,
            update.mention,
            { delegated: update.delegated },
          )
          if ((update.sourceKind === 'group_chat' || update.delegated === true) && update.sourceKey) {
            const scopeKey = update.delegated === true
              ? teamGroupScopeKey(update.teamJotmoId, update.delegatedSourceKey)
              : 'personal'
            applyTeamGroupReadAck(authenticatedAccountScope, update.sourceKey, {
              effectiveReadSequence: update.effectiveReadSequence,
              unreadCount: update.unreadCount,
              latestSequence: update.latestSequence,
              mention: update.mention,
            }, { forceRefreshFolders: update.delegated === true, scopeKey })
          }
          return
        }
        if (update.type === 'attention-summary') {
          arkmeAttentionSummary.apply(update.summary)
          return
        }
        if (update.type === 'team-message-notification') {
          if (ownsNotifications) teamNotifications.current?.show(update.notification)
          return
        }
        if (update.type === 'message-notification') {
          if (ownsNotifications) void arkmeDesktopNotifications.show(update.notification)
          return
        }
        if (update.type === 'projection-invalidated' && update.projection === 'recording_favorites') { favoriteChanges.publish(authenticatedAccountScope); return }
        if (update.type === 'projection-invalidated' && update.projection === 'recording_day_changed') { recordingRealtimeSignals.wake(authenticatedAccountScope, 'recording_day_changed'); return }
        if (update.type === 'projection-invalidated' && update.projection === 'official_notification') { officialNotifications.invalidate(authenticatedAccountScope); return }
        if (update.type === 'projection-invalidated' && update.projection === 'miniapp_notifications') { miniAppNotifications.invalidate(authenticatedAccountScope); return }
        if (update.type === 'projection-invalidated' && update.projection === 'miniapp_team_data') {
          if (update.accountScope !== authenticatedAccountScope) return
          publishMiniAppHostEvent({ type: 'team-data-changed', accountKey: update.accountScope })
          return
        }
        if (update.type === 'projection-invalidated' && update.projection === 'docs_notifications') { docsNotifications.invalidate(authenticatedAccountScope); return }
        if (update.type === 'projection-invalidated' && update.projection === 'contact_remark') {
          if (update.accountScope !== undefined && update.accountScope !== authenticatedAccountScope) return
          arkmeContactsTab.invalidateDirectoryCache()
          if (arkmeContactsTab.getSnapshot().accountKey === authenticatedAccountScope) arkmeContactsTab.refresh()
          arkmeChatDirectory.invalidateRoot()
          void arkmeChatDirectory.refreshRoot({ force: true, silent: true }).catch(() => undefined)
          notifyContactRemarksInvalidated({ accountScope: authenticatedAccountScope, origin: 'realtime' })
          return
        }
        if (update.type === 'projection-invalidated' && update.projection === 'chat_extensions') { invalidateMessageQuoteSources(); return }
        if (update.type === 'projection-invalidated' && update.projection === 'message_annotations') { invalidateMessageMarks(); return }
        if (update.type === 'projection-invalidated') {
          if (update.projection === 'record') publishThoughtInvalidation({ accountScope: authenticatedAccountScope })
          if (update.projection === 'dsh_annotations') { publishNativeAnnotationInvalidation(authenticatedAccountScope); return }
          if (update.projection === 'offline_context') {
            const active = arkmeUi.getSnapshot().selectedSource
            arkmeChatTimelineDelta.invalidateWindows(active ? [active.sourceKey ?? active.sourceRef] : [])
            return
          }
          if (update.projection === 'record') invalidateMessageQuoteSources()
          invalidateMessageMarks(true)
          if (update.projection === 'self_role') { window.dispatchEvent(new Event('arkme-self-roles-changed')); return }
          if (update.projection === 'chat.direct_message_admission') { invalidateDirectMessageAdmission(); return }
          if (update.projection === 'topic-directory') {
            if (update.accountScope !== undefined && update.accountScope !== authenticatedAccountScope) return
            if (update.hard === true) {
              reconcileSelfPrivacyHardInvalidation(authenticatedAccountScope, update.selfPrivacy, {
                userId: authenticatedUserId,
              })
            } else {
              invalidateSelfTopicDirectories()
              arkmeUi.topicDirectoryChanged()
            }
            return
          }
          if (update.projection !== 'record') return
          // A metadata-only hint does not identify a removed/locked topic. Reconcile
          // the existing directory atomically; account changes and access errors still clear it.
          invalidateSelfTopicDirectories()
          if (!update.recordReconnect) arkmeInterwovenInvalidation.invalidate(undefined, undefined, false, 'record-projection')
          // Includes privacy/hierarchy changes: never retain an old visible count.
          arkmeCalendarInvalidations.publishAll({ hard: true })
          arkmeUi.recordChanged()
          return
        }
        if (update.type === 'read-receipts-invalidated') {
          arkmeMessageReadReceipts.invalidate(update.sourceKey, update.throughSequence, update.directPeerReadSequence)
          return
        }
        if (update.type === 'timeline-items') {
          arkmeChatTimelineDelta.publish([{ source: update.source, items: update.items }])
          return
        }
        if (update.type === 'recall-policy-changed') {
          arkmeInterwovenInvalidation.invalidate(update.sourceKey, [], false, 'recall-policy-changed')
          return
        }
        if (update.type === 'timeline-changed') {
          if (!arkmeChatTimelineDelta.applyTimelineChange(update)) return
          publishThoughtInvalidation({ accountScope: authenticatedAccountScope, sourceKey: update.sourceKey, timelineItemKey: update.timelineItemKey, clear: update.changeKind !== 'extended' })
          invalidateMessageQuoteSources(update.sourceKey)
          invalidateMessageMarks(true)
          const sourceKind = update.changeKind === 'deleted' ? update.sourceKind
            ?? arkmeChatDirectory.getSnapshot().sources.find(source => source.sourceKey === update.sourceKey)?.kind : undefined
          const reason = sourceKind === 'group_chat' ? 'timeline-deleted'
            : sourceKind === 'private_chat' ? 'timeline-private-deleted' : 'timeline-changed'
          arkmeInterwovenInvalidation.invalidate(update.sourceKey, undefined, true, reason)
          arkmeCalendarInvalidations.publishAll()
          return
        }
        if (update.type === 'chat-pins-reconciled') {
          arkmeChatDirectory.reconcilePins(update.pins)
          return
        }
        if (update.type === 'chat-policy-invalidated') {
          invalidateMessageQuoteSources()
          arkmeInterwovenInvalidation.invalidate(undefined, undefined, true, 'chat-policy')
          if (update.refresh === 'none') return
          arkmeChatDirectory.invalidateRoot()
          void arkmeChatDirectory.refreshRoot({ force: true, silent: true }).catch(() => undefined)
          return
        }
        if (update.type === 'conversation-list-preference-invalidated') {
          arkmeInterwovenInvalidation.invalidate(undefined, undefined, true, 'list-preference')
          if (update.refresh === 'none') return
          arkmeUi.chatChanged()
          return
        }
        if (update.type !== 'sessions-delta') return
        const privateDeltas = new Map(update.updates.filter(item => item.source.kind === 'private_chat')
          .map(item => [chatDeltaSourceKey(item), item.source]))
        const existingPrivateKeys = new Set<string>()
        if (privateDeltas.size > 0) {
          for (const source of arkmeChatDirectory.getSnapshot().sources) {
            if (source.kind !== 'private_chat') continue
            const key = arkmeChatSourceIdentityKey(source)
            const incoming = privateDeltas.get(key)
            if (incoming !== undefined && incoming.peerUserId === source.peerUserId) existingPrivateKeys.add(key)
            if (existingPrivateKeys.size === privateDeltas.size) break
          }
        }
        arkmeChatDirectory.upsertMany(update.updates.map(item => ({
          source: item.source,
          ...(item.sourceKey === undefined ? {} : { sourceKey: item.sourceKey }),
        })))
        const timelineUpdates = update.updates
          .filter(item => item.timelineItems.length > 0)
          .map(item => {
            const sourceKey = item.sourceKey ?? item.source.sourceKey
            return {
              source: {
                sourceRef: item.source.sourceRef,
                ...(sourceKey === undefined ? {} : { sourceKey }),
                ...(item.source.latestSequence === undefined ? {} : { latestSequence: item.source.latestSequence }),
              },
              items: item.timelineItems,
            }
          })
        const foreground = arkmeRealtimeTimelineDeliveryAllowed(
          browserDocument?.visibilityState,
          browserDocument?.hasFocus?.() ?? true,
        )
        // Retain delivered bodies in the bounded account cache even while unfocused.
        // Read acknowledgement has its own visible/focused conversation guard.
        if (timelineUpdates.length > 0) arkmeChatTimelineDelta.publish(timelineUpdates)
        for (const dateStamp of arkmeChatDeltaCalendarDateStamps(update)) {
          arkmeCalendarInvalidations.publish({ dateStamp })
        }
        if (foreground && arkmeSelectedBotAffectedByChatDelta(arkmeUi.getSnapshot().selectedBot, update)) arkmeUi.chatChanged()
        for (const item of update.updates) {
          const sourceKey = chatDeltaSourceKey(item)
          const peers = item.source.kind === 'private_chat' && existingPrivateKeys.has(sourceKey) ? [] : item.interactionSourceKeys
          if (groupInteractionTraceEnabled() && (item.source.kind === 'group_chat' || item.source.kind === 'private_chat')) {
            groupInteractionTrace('browser-delta-received', {
              ...(item.source.kind === 'group_chat' ? { group: groupInteractionTraceKey(sourceKey) } : { contact: groupInteractionTraceKey(sourceKey) }),
              sourceKind: item.source.kind, sequence: item.source.latestSequence, timelineItems: item.timelineItems.length,
              targets: peers?.map(groupInteractionTraceKey).join(','),
              mode: peers === undefined ? 'directory' : 'targeted',
            })
          }
          arkmeInterwovenInvalidation.invalidate(sourceKey, peers, false,
            peers === undefined && item.source.kind === 'group_chat' ? 'group-session-delta-unscoped' : 'session-delta-unscoped')
          if (
            item.source.kind === 'group_chat'
            && item.source.readSequence !== undefined
            && hasTeamWorkspaceGroup(authenticatedAccountScope, sourceKey)
            && (
              item.source.readSequence > getTeamGroupConfirmedCursor(authenticatedAccountScope, sourceKey)
              || (item.source.unreadCount === 0 && hasTeamWorkspaceGroupUnread(authenticatedAccountScope, sourceKey))
            )
          ) {
            applyTeamGroupReadAck(authenticatedAccountScope, sourceKey, {
              effectiveReadSequence: item.source.readSequence,
              unreadCount: item.source.unreadCount,
              latestSequence: item.source.latestSequence,
              ...(item.source.hasUnreadMention !== undefined
                ? { mention: { hasUnreadMention: item.source.hasUnreadMention, unreadMentionKind: item.source.unreadMentionKind } }
                : {}),
            }, { scopeKey: 'personal' })
          }
          if (item.reconcileInteractionRead) arkmeInterwovenInvalidation.refreshDirectory('group-read-cursor')
        }
      } catch { /* Ignore malformed local frames; transport keeps the channel alive. */ }
    }
    const disconnectEvents = () => {
      events?.close()
      events = undefined
    }
    const connectEvents = () => {
      if (stopped || events !== undefined) return
      events = connectArkmeRealtime({
        onOpen: handleOpen,
        onMessage: handleMessage,
        onDisconnect: () => {
          if (stopped) return
          outgoingCallRealtimeSignals.setConnected(authenticatedAccountScope, false, callSignalSource)
          recordingRealtimeSignals.setConnected(authenticatedAccountScope, false, recordingSignalSource)
          publishLoginDeviceChange(authenticatedAccountScope, false)
          if (ownsMessagePreparing) arkmeMessagePreparing.reset()
        },
      })
    }
    const handleVisibilityChange = () => {
      updateForeground()
      connectEvents()
      if (browserDocument?.visibilityState !== 'hidden') {
        reconcileReceipts()
        void refreshUnread(true)
          .then(() => { if (!stopped) arkmeUi.chatChanged() })
          .catch(() => undefined)
      }
    }
    updateForeground()
    connectEvents()
    browserDocument?.addEventListener('visibilitychange', handleVisibilityChange)
    const recoverDirectory = () => {
      if (!ownsMessagePreparing) return
      if (browserWindow?.navigator?.onLine === false) return
      void refreshUnread(true).catch(() => undefined)
    }
    const handleOnline = () => {
      if (!ownsMessagePreparing || browserWindow?.navigator?.onLine === false) return
      const joinedPreReconnectRead = arkmeChatDirectory.getSnapshot().isRefreshing
      void refreshUnread(true).catch(() => {
        if (joinedPreReconnectRead && !stopped) recoverDirectory()
      })
      void callArkme('files.send.tasks', { wake: true }).catch(() => undefined)
      arkmeConversationMembers.refreshActive()
      arkmeGroupMemberPresence.refreshActive()
      arkmeTeamMemberPresence.refreshActive()
      reconcileReceipts()
    }
    browserWindow?.addEventListener('online', handleOnline)
    const handleWindowFocus = () => {
      if (ownsMessagePreparing) recoverDirectory()
      arkmeConversationMembers.refreshActive()
      arkmeGroupMemberPresence.refreshActive()
      arkmeTeamMemberPresence.refreshActive()
      reconcileReceipts()
      arkmeUi.chatChanged()
    }
    browserWindow?.addEventListener('focus', handleWindowFocus)
    // Keep foreground conversation-list presence fresh and prune stale (>60s) dots on offline/failure.
    const presenceRefreshTimer = ownsMessagePreparing
      ? setInterval(() => {
          if (stopped) return
          if (browserDocument?.visibilityState === 'hidden') return
          if (browserWindow?.navigator?.onLine === false) {
            arkmeChatDirectory.pruneExpiredPresence()
            return
          }
          void refreshUnread(true).catch(() => {
            if (!stopped) arkmeChatDirectory.pruneExpiredPresence()
          })
        }, ARKME_PRESENCE_REFRESH_INTERVAL_MS)
      : undefined
    const presencePruneTimer = ownsMessagePreparing
      ? setInterval(() => {
          if (stopped) return
          arkmeChatDirectory.pruneExpiredPresence()
        }, 15_000)
      : undefined
    return () => {
      stopped = true
      if (teamGroupRootRefreshTimer !== undefined) { clearTimeout(teamGroupRootRefreshTimer); teamGroupRootRefreshTimer = undefined }
      if (presenceRefreshTimer !== undefined) clearInterval(presenceRefreshTimer)
      if (presencePruneTimer !== undefined) clearInterval(presencePruneTimer)
      recoveryController?.abort()
      if (ownsMessagePreparing) arkmeMessagePreparing.reset()
      outgoingCallRealtimeSignals.setConnected(authenticatedAccountScope, false, callSignalSource)
      recordingRealtimeSignals.setConnected(authenticatedAccountScope, false, recordingSignalSource)
      disconnectEvents()
      browserDocument?.removeEventListener('visibilitychange', handleVisibilityChange)
      browserWindow?.removeEventListener('focus', handleWindowFocus)
      browserWindow?.removeEventListener('online', handleOnline)
    }
  }, [auth?.environment, auth?.status, auth?.userId, authRevision, refreshDirectoryBaseline, ownsMessagePreparing, ownsNotifications])
}
