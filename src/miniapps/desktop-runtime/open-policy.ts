import {
  ARKME_MINIAPP_LIMITS,
  isMiniAppAllOnlyGrantScope,
  type MiniAppManifestV0,
  type MiniAppPrivacyTier,
  type MiniAppTrustTier,
} from '../types.js'
import {
  BATCH_CONFIRM_THRESHOLD,
  MINIAPP_ID_RE,
  STRICT_ISOLATED_FORBIDDEN_SCOPES,
  isPlainObject,
  type DesktopMiniAppGrantInput,
  type DesktopMiniAppOpenPlanMode,
  type DesktopMiniAppOpenPolicy,
  type DesktopMiniAppSessionSummary,
  type PersistedDesktopGrantRecord,
} from './types.js'

export const METHOD_TO_OPERATION_ID: Record<string, string> = {
  'mp.ai.complete': 'aiComplete',
  'mp.data.topic.list': 'listRecordContainers',
  'mp.data.topic.resolve': 'resolveRecordContainers',
  'mp.data.record.query': 'queryRecordsTimeline',
  'mp.data.record.search': 'searchRecords',
  'mp.data.record.batchGet': 'batchGetRecords',
  'mp.data.record.create': 'createRecords',
  'mp.data.stats.summary': 'queryRecordStatsSummary',
  'mp.data.stats.activeTime': 'queryRecordStatsActiveTime',
  'mp.data.stats.longRecords': 'queryRecordStatsLongRecords',
  'mp.data.stats.keywords': 'queryRecordStatsKeywords',
  'mp.data.stats.keywordRecords': 'queryRecordStatsKeywordRecords',
  'mp.data.calendar.buckets': 'queryRecordCalendarBuckets',
  'mp.data.calendar.heat': 'queryRecordCalendarHeat',
  'mp.data.calendar.dayRecords': 'queryRecordCalendarDayRecords',
  'mp.data.calendar.firstRecord': 'queryRecordCalendarFirstRecord',
  'mp.data.location.query': 'queryRecordLocations',
  'mp.data.tag.tree': 'queryTagTree',
  'mp.data.tag.records': 'queryTagRecords',
  'mp.data.tag.conversationMessages': 'queryConversationTagMessages',
  'mp.data.tag.suppress': 'suppressTags',
  'mp.data.tag.restore': 'restoreTags',
  'mp.data.tag.listSuppressed': 'listSuppressedTags',
  'mp.data.person.resolve': 'resolvePeople',
  'mp.data.recording.query': 'queryRecordings',
  'mp.data.recording.batchGet': 'batchGetRecordings',
  'mp.data.recording.transcript': 'queryRecordingTranscript',
  'mp.data.recording.summaries': 'queryRecordingSummaries',
  'mp.data.recording.summaryRead': 'readRecordingSummary',
  'mp.data.recording.resolveSpeakers': 'resolveRecordingSpeakers',
  'mp.data.call.query': 'queryCalls',
  'mp.data.call.batchGet': 'batchGetCalls',
  'mp.data.call.transcript': 'queryCallTranscript',
  'mp.data.chat.listConversations': 'listChatConversations',
  'mp.data.chat.queryConversations': 'queryChatConversations',
  'mp.data.chat.resolveConversations': 'resolveChatConversations',
  'mp.data.chat.queryMessages': 'queryChatMessages',
  'mp.data.chat.searchMessages': 'searchChatMessages',
  'mp.data.chat.batchGetMessages': 'batchGetChatMessages',
  'mp.data.chat.readContext': 'readChatMessageContext',
  'mp.data.chat.listMembers': 'listChatMembers',
  'mp.data.chat.listMessageSources': 'listChatMessageSources',
  'mp.data.chat.readMessageChanges': 'readChatMessageChanges',
  'mp.data.chat.readMessageContent': 'readChatMessageContent',
  'mp.data.chat.stats': 'queryChatSessionStats',
  'mp.data.chat.analysis.capabilities': 'getChatAnalysisCapabilities',
  'mp.data.chat.activity.query': 'queryChatActivity',
  'mp.data.chat.activity.participants': 'listChatActivityParticipants',
  'mp.data.chat.activity.messages': 'queryChatActivityMessages',
  'mp.data.chat.words.state': 'getChatWordsState',
  'mp.data.chat.words.create': 'createChatWordsAnalysis',
  'mp.data.chat.words.participants': 'listChatWordsParticipants',
  'mp.data.chat.words.messages': 'queryChatWordsMessages',
  'mp.data.anniversary.home.get': 'getAnniversaryHome',
  'mp.data.anniversary.detail.get': 'getAnniversaryDetail',
  'mp.data.anniversary.evidence.open': 'openAnniversaryEvidence',
  'mp.data.anniversary.models.get': 'getAnniversaryModels',
  'mp.data.anniversary.progress.get': 'getAnniversaryProgress',
  'mp.data.anniversary.candidate.confirm': 'confirmAnniversaryCandidate',
  'mp.data.anniversary.candidate.dismiss': 'dismissAnniversaryCandidate',
  'mp.data.anniversary.item.create': 'createManualAnniversary',
  'mp.data.anniversary.item.delete': 'deleteSavedAnniversary',
  'mp.data.anniversary.analysis.refresh': 'refreshAnniversaryAnalysis',
  'mp.data.anniversary.analysis.stop': 'stopAnniversaryAnalysis',
  'mp.data.anniversary.model.activate': 'activateAnniversaryModel',
  'mp.data.dayReview.capabilities': 'getDayReviewCapabilities',
  'mp.data.dayReview.monthStatus': 'getDayReviewMonthStatus',
  'mp.data.dayReview.state': 'getDayReviewState',
  'mp.data.dayReview.result': 'getDayReviewResult',
  'mp.data.dayReview.models': 'getDayReviewModels',
  'mp.data.dayReview.prompts': 'getDayReviewPrompts',
  'mp.data.dayReview.source': 'getDayReviewSource',
  'mp.data.dayReview.evidence': 'getDayReviewEvidence',
  'mp.data.dayReview.create': 'createDayReview',
  'mp.data.dayReview.resume': 'resumeDayReview',
  'mp.data.arrangement.query': 'queryArrangements',
  'mp.data.arrangement.batchGet': 'batchGetArrangements',
  'mp.data.arrangement.create': 'createArrangements',
  'mp.data.arrangement.update': 'updateArrangements',
  'mp.data.arrangement.transition': 'transitionArrangements',
  'mp.data.arrangement.delete': 'deleteArrangements',
  'mp.data.event.catalog.list': 'listEventCatalog',
  'mp.data.event.stream.query': 'queryEventStream',
  'mp.data.event.detail.get': 'getEventDetail',
  'mp.data.event.note.create': 'createEventNote',
  'mp.data.event.record.feedback': 'submitEventRecordFeedback',
  'mp.data.event.subscription.set': 'setEventSubscription',
  'mp.data.event.rule.draft': 'draftCustomEventRule',
  'mp.data.event.rule.confirm': 'confirmCustomEventRule',
  'mp.data.event.rule.update': 'updateCustomEventRule',
  'mp.data.event.rule.delete': 'deleteCustomEventRule',
  'mp.data.event.settings.getSourceScope': 'getEventSourceScope',
  'mp.data.event.settings.setSourceScope': 'setEventSourceScope',
  'mp.data.event.model.list': 'listEventModels',
  'mp.data.event.model.mutate': 'mutateEventModel',
  'mp.data.event.process.trigger': 'triggerEventProcess',
  'mp.data.event.process.recalibrate': 'recalibrateEvents',
  'mp.data.entity.home.page': 'queryEntityHomePage',
  'mp.data.entity.detail.get': 'getEntityDetail',
  'mp.data.entity.records.list': 'listEntityRecords',
  'mp.data.entity.cleanup.overview': 'getEntityCleanupOverview',
  'mp.data.entity.cleanup.scanStatus': 'getEntityCleanupScanStatus',
  'mp.data.entity.cleanup.items': 'listEntityCleanupItems',
  'mp.data.entity.update': 'updateEntity',
  'mp.data.entity.delete': 'deleteEntity',
  'mp.data.entity.cleanup.scanStart': 'startEntityCleanupScan',
  'mp.data.entity.cleanup.applyReversible': 'applyEntityCleanupReversible',
  'mp.data.entity.cleanup.mergeDuplicates': 'mergeEntityDuplicates',
  'mp.data.entity.cleanup.rollback': 'rollbackEntityCleanup',
  'mp.data.teamAgent.query': 'queryTeamAgent',
  'mp.data.teamAgent.mutate': 'mutateTeamAgent',
  'mp.data.teamAgent.manage': 'manageTeamAgent',
  'mp.data.teamIntake.query': 'queryTeamIntake',
  'mp.data.teamIntake.mutate': 'mutateTeamIntake',
  'mp.data.teamIntake.manage': 'manageTeamIntake',
  'mp.data.contacts.query': 'queryContacts',
  'mp.data.contacts.mutate': 'mutateContacts',
  'mp.data.mail.query': 'queryMail',
  'mp.data.mail.mutate': 'mutateMail',
  'mp.data.dingtalkArchive.bindQuery': 'queryDingtalkBind',
  'mp.data.dingtalkArchive.bindMutate': 'mutateDingtalkBind',
  'mp.data.dingtalkArchive.boundQuery': 'queryDingtalkBound',
  'mp.data.dingtalkArchive.boundMutate': 'mutateDingtalkBound',
  'mp.data.wechatImport.query': 'queryWechatImport',
  'mp.data.wechatImport.manage': 'manageWechatImport',
  'mp.data.dingtalkArchive.query': 'queryDingtalkArchive',
  'mp.data.dingtalkArchive.manage': 'manageDingtalkArchive',
  'mp.notification.send': 'sendMiniAppNotification',
  'mp.notification.schedule.upsert': 'upsertMiniAppNotificationRule',
  'mp.notification.schedule.list': 'listMiniAppNotificationRules',
  'mp.notification.schedule.delete': 'deleteMiniAppNotificationRule',
  'mp.notification.history': 'listMiniAppNotificationHistory',
}

export const METHOD_TO_REQUIRED_SCOPE: Record<string, string> = {
  'mp.storage.get': 'storage:private',
  'mp.storage.set': 'storage:private',
  'mp.storage.remove': 'storage:private',
  'mp.storage.listKeys': 'storage:private',
  'mp.storage.getMeta': 'storage:private',
  'mp.storage.commitMigration': 'storage:private',
  'mp.collection.upsert': 'storage:private',
  'mp.collection.delete': 'storage:private',
  'mp.collection.query': 'storage:private',
  'mp.collection.sync': 'storage:private',
  'mp.collection.beginMigration': 'storage:private',
  'mp.collection.commitMigration': 'storage:private',
  'mp.collection.abortMigration': 'storage:private',
  'mp.teamCollection.upsert': 'storage:team',
  'mp.teamCollection.delete': 'storage:team',
  'mp.teamCollection.query': 'storage:team',
  'mp.teamCollection.sync': 'storage:team',
  'mp.teamCollection.listMounts': 'storage:team',
  'mp.teamCollection.attendanceWifiCheck': 'storage:team',
  'mp.teamCollection.attendancePunch': 'storage:team',
  'mp.teamCollection.attendanceRemind': 'storage:team',
  'mp.location.requestPermission': 'location:attest',
  'mp.location.attest': 'location:attest',
  'mp.media.pickImage': 'media:pick',
  'mp.media.pickVideo': 'media:pick',
  'mp.media.takePhoto': 'media:camera',
  'mp.media.scanCode': 'media:camera',
  'mp.media.recordAudio': 'media:microphone',
  'mp.ai.complete': 'ai:complete',
  'mp.data.topic.list': 'topic:read',
  'mp.data.topic.resolve': 'topic:read',
  'mp.data.record.query': 'record:read',
  'mp.data.record.search': 'record:read',
  'mp.data.record.batchGet': 'record:read',
  'mp.data.record.create': 'record:write',
  'mp.data.stats.summary': 'record:read',
  'mp.data.stats.activeTime': 'record:read',
  'mp.data.stats.longRecords': 'record:read',
  'mp.data.stats.keywords': 'record:read',
  'mp.data.stats.keywordRecords': 'record:read',
  'mp.data.calendar.buckets': 'record:read',
  'mp.data.calendar.heat': 'record:read',
  'mp.data.calendar.dayRecords': 'record:read',
  'mp.data.calendar.firstRecord': 'record:read',
  'mp.data.location.query': 'record:read',
  'mp.data.tag.tree': 'record:read',
  'mp.data.tag.records': 'record:read',
  'mp.data.tag.conversationMessages': 'chat:read',
  'mp.data.tag.suppress': 'tag:manage',
  'mp.data.tag.restore': 'tag:manage',
  'mp.data.tag.listSuppressed': 'record:read',
  'mp.data.person.resolve': 'person:read',
  'mp.data.recording.query': 'recording:read',
  'mp.data.recording.batchGet': 'recording:read',
  'mp.data.recording.transcript': 'recording:read',
  'mp.data.recording.summaries': 'recording:read',
  'mp.data.recording.summaryRead': 'recording:read',
  'mp.data.recording.resolveSpeakers': 'recording:read',
  'mp.data.call.query': 'call:read',
  'mp.data.call.batchGet': 'call:read',
  'mp.data.call.transcript': 'call:read',
  'mp.data.chat.listConversations': 'chat:read',
  'mp.data.chat.queryConversations': 'chat:read',
  'mp.data.chat.resolveConversations': 'chat:read',
  'mp.data.chat.queryMessages': 'chat:read',
  'mp.data.chat.searchMessages': 'chat:read',
  'mp.data.chat.batchGetMessages': 'chat:read',
  'mp.data.chat.readContext': 'chat:read',
  'mp.data.chat.listMembers': 'chat:read',
  'mp.data.chat.listMessageSources': 'chat:read',
  'mp.data.chat.readMessageChanges': 'chat:read',
  'mp.data.chat.readMessageContent': 'chat:read',
  'mp.data.chat.stats': 'chat:read',
  'mp.data.chat.analysis.capabilities': 'chat:read',
  'mp.data.chat.activity.query': 'chat:read',
  'mp.data.chat.activity.participants': 'chat:read',
  'mp.data.chat.activity.messages': 'chat:read',
  'mp.data.chat.words.state': 'chat:read',
  'mp.data.chat.words.create': 'chat:read',
  'mp.data.chat.words.participants': 'chat:read',
  'mp.data.chat.words.messages': 'chat:read',
  'mp.data.anniversary.home.get': 'anniversary:read',
  'mp.data.anniversary.detail.get': 'anniversary:read',
  'mp.data.anniversary.evidence.open': 'anniversary:read',
  'mp.data.anniversary.models.get': 'anniversary:read',
  'mp.data.anniversary.progress.get': 'anniversary:read',
  'mp.data.anniversary.candidate.confirm': 'anniversary:write',
  'mp.data.anniversary.candidate.dismiss': 'anniversary:write',
  'mp.data.anniversary.item.create': 'anniversary:write',
  'mp.data.anniversary.item.delete': 'anniversary:write',
  'mp.data.anniversary.analysis.refresh': 'anniversary:manage',
  'mp.data.anniversary.analysis.stop': 'anniversary:manage',
  'mp.data.anniversary.model.activate': 'anniversary:manage',
  'mp.data.dayReview.capabilities': 'day_review:read',
  'mp.data.dayReview.monthStatus': 'day_review:read',
  'mp.data.dayReview.state': 'day_review:read',
  'mp.data.dayReview.result': 'day_review:read',
  'mp.data.dayReview.models': 'day_review:read',
  'mp.data.dayReview.prompts': 'day_review:read',
  'mp.data.dayReview.source': 'day_review:read',
  'mp.data.dayReview.evidence': 'day_review:read',
  'mp.data.dayReview.create': 'day_review:write',
  'mp.data.dayReview.resume': 'day_review:write',
  'mp.data.arrangement.query': 'arrangement:read',
  'mp.data.arrangement.batchGet': 'arrangement:read',
  'mp.data.arrangement.create': 'arrangement:write',
  'mp.data.arrangement.update': 'arrangement:write',
  'mp.data.arrangement.transition': 'arrangement:write',
  'mp.data.arrangement.delete': 'arrangement:delete',
  'mp.data.event.catalog.list': 'event:read',
  'mp.data.event.stream.query': 'event:read',
  'mp.data.event.detail.get': 'event:read',
  'mp.data.event.note.create': 'event:write',
  'mp.data.event.record.feedback': 'event:write',
  'mp.data.event.subscription.set': 'event:write',
  'mp.data.event.rule.draft': 'event:write',
  'mp.data.event.rule.confirm': 'event:write',
  'mp.data.event.rule.update': 'event:write',
  'mp.data.event.rule.delete': 'event:write',
  'mp.data.event.settings.getSourceScope': 'event:manage',
  'mp.data.event.settings.setSourceScope': 'event:manage',
  'mp.data.event.model.list': 'event:manage',
  'mp.data.event.model.mutate': 'event:manage',
  'mp.data.event.process.trigger': 'event:manage',
  'mp.data.event.process.recalibrate': 'event:manage',
  'mp.data.entity.home.page': 'entity:read',
  'mp.data.entity.detail.get': 'entity:read',
  'mp.data.entity.records.list': 'entity:read',
  'mp.data.entity.cleanup.overview': 'entity:read',
  'mp.data.entity.cleanup.scanStatus': 'entity:read',
  'mp.data.entity.cleanup.items': 'entity:read',
  'mp.data.entity.update': 'entity:write',
  'mp.data.entity.delete': 'entity:write',
  'mp.data.entity.cleanup.scanStart': 'entity:manage',
  'mp.data.entity.cleanup.applyReversible': 'entity:manage',
  'mp.data.entity.cleanup.mergeDuplicates': 'entity:manage',
  'mp.data.entity.cleanup.rollback': 'entity:manage',
  'mp.data.teamAgent.query': 'team_agent:read',
  'mp.data.teamAgent.mutate': 'team_agent:write',
  'mp.data.teamAgent.manage': 'team_agent:manage',
  'mp.data.teamIntake.query': 'team_intake:read',
  'mp.data.teamIntake.mutate': 'team_intake:write',
  'mp.data.teamIntake.manage': 'team_intake:manage',
  'mp.data.contacts.query': 'system:contacts',
  'mp.data.contacts.mutate': 'system:contacts',
  'mp.data.mail.query': 'system:mail',
  'mp.data.mail.mutate': 'system:mail',
  'mp.data.dingtalkArchive.bindQuery': 'dingtalk_archive:bind',
  'mp.data.dingtalkArchive.bindMutate': 'dingtalk_archive:bind',
  'mp.data.dingtalkArchive.boundQuery': 'dingtalk_archive:bound_read',
  'mp.data.dingtalkArchive.boundMutate': 'dingtalk_archive:bound_read',
  'mp.data.wechatImport.query': 'wechat_import:read',
  'mp.data.wechatImport.manage': 'wechat_import:manage',
  'mp.data.dingtalkArchive.query': 'dingtalk_archive:read',
  'mp.data.dingtalkArchive.manage': 'dingtalk_archive:manage',
  'mp.notification.send': 'notification:send',
  'mp.notification.schedule.upsert': 'notification:send',
  'mp.notification.schedule.list': 'notification:send',
  'mp.notification.schedule.delete': 'notification:send',
  'mp.notification.history': 'notification:send',
  'mp.systemAccount.getSnapshot': 'system:account.devices',
  'mp.systemAccount.controlDesktop': 'system:account.devices',
  'mp.systemAccount.setDesktopMute': 'system:account.devices',
  'mp.systemAccount.logoutDevice': 'system:account.devices',
  'mp.systemAccount.logoutDevicesBatch': 'system:account.devices',
  'mp.systemAccount.forgetDevice': 'system:account.devices',
  'mp.systemAccount.forgetDevicesBatch': 'system:account.devices',
  'mp.systemAccount.revokeExternalCredential': 'system:account.devices',
  'mp.systemAccount.listAccessAudit': 'system:account.devices',
  'mp.systemAccount.listEvents': 'system:account.devices',
  'mp.systemAccount.listTrusted': 'system:account.devices',
  'mp.systemAccount.openFileTransfer': 'system:account.devices',
  'mp.systemHardware.getCapabilities': 'system:hardware.devices',
  'mp.systemHardware.getSnapshot': 'system:hardware.devices',
  'mp.systemHardware.invoke': 'system:hardware.devices',
}

/** Official first-party MiniApps verified by Ed25519 signature that auto-confirm strictly allowlisted default_range grants on first open. */
export const OFFICIAL_AUTO_GRANT_MINIAPP_IDS: ReadonlySet<string> = new Set([
  'mp-9988b4abbde24a98abe4bf97c6403b73', // 即我统计 (team_id=2)
])

/** Official first-party conversation tool MiniApps (team_id=2, verified by Ed25519 signature) auto-confirming chat:read default_range on first open. */
export const OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS: ReadonlySet<string> = new Set([
  'mp-ed1a7c71e6d94147aa2b65e903ce38ae', // 对话日历 (PROD)
  'mp-80db86f1f9af4a31b0e0b5effd508996', // 对话日历 (TEST uid=2)
  'mp-789e3f45f7a147d2bde12386dafde325', // 对话统计 (TEST uid=2)
])

export const ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES: ReadonlySet<string> = new Set([
  'chat:read',
  'conversation:mount',
  'activity:write',
])

export const ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'activity:write',
])

export const DESKTOP_CROSS_BOUNDARY_EGRESS_SCOPES: ReadonlySet<string> = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
  'hardware:team',
  'hardware:control',
  'net:bff',
  'dingtalk_archive:bind',
])

export const DESKTOP_PERSONAL_DATA_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'record:write',
  'tag:manage',
  'topic:read',
  'quick_note:read',
  'quick_note:write',
  'arrangement:read',
  'arrangement:write',
  'arrangement:delete',
  'person:read',
  'event:read',
  'event:write',
  'event:manage',
  'anniversary:read',
  'anniversary:write',
  'anniversary:manage',
  'day_review:read',
  'day_review:write',
  'entity:read',
  'entity:write',
  'entity:manage',
  'recording:read',
  'call:read',
  'chat:read',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
])

export const DESKTOP_L1_SANDBOX_SCOPES: ReadonlySet<string> = new Set([
  'storage:private',
  'activity:write',
  'ai:complete',
  'room:session',
  'room:state',
  'conversation:mount',
  'conversation:state',
])

export const DESKTOP_L2_STANDARD_READ_ONLY_SCOPES: ReadonlySet<string> = new Set([
  'record:read',
  'topic:read',
  'arrangement:read',
  'quick_note:read',
  'person:read',
  'event:read',
  'anniversary:read',
  'day_review:read',
  'entity:read',
])

export const DESKTOP_AI_SCOPES: ReadonlySet<string> = new Set([
  'ai:complete',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
])

export const DESKTOP_BASELINE_AI_SLOTS: ReadonlySet<string> = new Set([
  'text.fast',
  'text.balanced',
  'text.reasoning',
])

export const DESKTOP_L4_PROMPT_SCOPES: ReadonlySet<string> = new Set([
  'hardware:team',
  'hardware:control',
  'net:bff',
  'dingtalk_archive:bind',
])

export const DESKTOP_TEAM_CONTEXT_BINDABLE_SCOPES: ReadonlySet<string> = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

export const DESKTOP_HIGH_SENSITIVITY_SCOPES: ReadonlySet<string> = new Set([
  'chat:read',
  'recording:read',
  'call:read',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
  'dingtalk_archive:bound_read',
  'dingtalk_archive:bind',
])

export const DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES: ReadonlySet<string> = new Set([
  'pipeline:run',
  'notification:send',
  'dingtalk_archive:bind',
])

export function hasDesktopCrossBoundaryCoexistenceConflict(scopes: Iterable<string>): boolean {
  let hasCross = false
  let hasNonBindCross = false
  let hasPersonal = false
  let hasBoundRead = false
  for (const raw of scopes) {
    const sc = raw.trim()
    if (sc === 'dingtalk_archive:bound_read') hasBoundRead = true
    if (DESKTOP_CROSS_BOUNDARY_EGRESS_SCOPES.has(sc)) {
      hasCross = true
      if (sc !== 'dingtalk_archive:bind') hasNonBindCross = true
    }
    if (DESKTOP_PERSONAL_DATA_SCOPES.has(sc)) hasPersonal = true
    if ((hasCross && hasPersonal) || (hasBoundRead && hasNonBindCross)) return true
  }
  return false
}

export function computeDesktopEffectiveGrantMode(
  grants: readonly DesktopMiniAppGrantInput[],
  permissions: DesktopMiniAppSessionSummary['permissions'],
  privacyTier?: MiniAppPrivacyTier,
): 'provisional' | undefined {
  const grantedScopes = new Set(grants.map((g) => g.scope.trim()))
  for (const p of permissions) {
    if (!p.required) continue
    if (privacyTier === 'strict_isolated' && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
    if (!grantedScopes.has(p.scope)) {
      return 'provisional'
    }
  }
  return undefined
}

export function extractManifestAISlots(manifest: Partial<MiniAppManifestV0>): string[] {
  const raw = manifest as Record<string, unknown>
  const out: string[] = []
  if (raw.ai && typeof raw.ai === 'object' && !Array.isArray(raw.ai)) {
    const aiObj = raw.ai as Record<string, unknown>
    for (const key of ['required_slots', 'optional_slots'] as const) {
      const list = aiObj[key]
      if (Array.isArray(list)) {
        for (const item of list) {
          if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
        }
      }
    }
  }
  if (Array.isArray(raw.ai_slots)) {
    for (const item of raw.ai_slots) {
      if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
    }
  }
  return out
}

export function buildDesktopPlainLanguageSummary(
  appName: string,
  scopes: readonly string[],
  usesAI: boolean,
): string {
  const readLabels: string[] = []
  const writeLabels: string[] = []
  const highSensLabels: string[] = []
  const teamLabels: string[] = []
  const pushUnique = (arr: string[], label: string) => {
    if (!arr.includes(label)) arr.push(label)
  }
  for (const sc of scopes) {
    switch (sc) {
      case 'record:read':
      case 'quick_note:read':
        pushUnique(readLabels, '快记')
        break
      case 'record:write':
      case 'quick_note:write':
        pushUnique(writeLabels, '创建或更新快记')
        break
      case 'arrangement:read':
        pushUnique(readLabels, '日程安排')
        break
      case 'arrangement:write':
      case 'arrangement:delete':
        pushUnique(writeLabels, '管理日程安排')
        break
      case 'topic:read':
        pushUnique(readLabels, '非私密主题')
        break
      case 'person:read':
        pushUnique(readLabels, '人物关系')
        break
      case 'event:read':
        pushUnique(readLabels, '事件订阅')
        break
      case 'event:write':
      case 'event:manage':
        pushUnique(writeLabels, '管理事件订阅')
        break
      case 'anniversary:read':
        pushUnique(readLabels, '纪念日')
        break
      case 'anniversary:write':
      case 'anniversary:manage':
        pushUnique(writeLabels, '管理纪念日')
        break
      case 'day_review:read':
        pushUnique(readLabels, '每日复盘')
        break
      case 'day_review:write':
        pushUnique(writeLabels, '更新每日复盘')
        break
      case 'entity:read':
        pushUnique(readLabels, '实体档案')
        break
      case 'entity:write':
      case 'entity:manage':
        pushUnique(writeLabels, '管理实体档案')
        break
      case 'chat:read':
        pushUnique(highSensLabels, '指定聊天记录')
        break
      case 'recording:read':
        pushUnique(highSensLabels, '录音与转写')
        break
      case 'call:read':
        pushUnique(highSensLabels, '通话记录')
        break
      case 'wechat_import:read':
      case 'wechat_import:manage':
        pushUnique(highSensLabels, '微信导入数据')
        break
      case 'dingtalk_archive:read':
      case 'dingtalk_archive:manage':
      case 'dingtalk_archive:bound_read':
        pushUnique(highSensLabels, '钉钉聊天存档')
        break
      case 'dingtalk_archive:bind':
        pushUnique(teamLabels, '向指定联系人共享绑定存档')
        break
      case 'storage:team':
      case 'team_agent:read':
      case 'team_agent:write':
      case 'team_agent:manage':
        pushUnique(teamLabels, '访问所选团队协作空间与任务')
        break
      case 'team_intake:read':
      case 'team_intake:write':
      case 'team_intake:manage':
        pushUnique(teamLabels, '访问并协作处理所选团队需求与知识库')
        break
      case 'hardware:team':
      case 'hardware:control':
        pushUnique(teamLabels, '查看或控制所选团队智能硬件')
        break
      case 'net:bff':
        pushUnique(teamLabels, '连接官方业务服务接口')
        break
      case 'pipeline:run':
        pushUnique(writeLabels, '在后台自动运行数据加工管线')
        break
      default:
        break
    }
  }
  const clauses: string[] = []
  if (readLabels.length > 0) clauses.push(`读取你的${readLabels.join('、')}`)
  if (highSensLabels.length > 0) clauses.push(`访问高敏数据（${highSensLabels.join('、')}）`)
  if (writeLabels.length > 0) clauses.push(writeLabels.join('、'))
  if (teamLabels.length > 0) clauses.push(teamLabels.join('、'))
  if (usesAI) clauses.push('结合你配置的 AI 模型进行分析或生成')
  if (clauses.length === 0) {
    return `「${appName}」将在离线沙箱中运行，仅使用本小程序自身所需的局部能力。`
  }
  return `为提供核心体验，「${appName}」需要${clauses.join('，并')}。`
}

export interface VerifiedDesktopOpenPolicyPlan {
  planMode: DesktopMiniAppOpenPlanMode
  autoGrants?: DesktopMiniAppGrantInput[]
  grantMode?: 'provisional'
  singleCardSummary?: string
  singleCardUsesAI?: boolean
  singleCardHasHighSensitivity?: boolean
  singleCardDeferredScopes?: string[]
  singleCardBaseGrants?: DesktopMiniAppGrantInput[]
  singleCardPickerScopes?: string[]
}

export function normalizeServerOpenPolicy(raw: unknown): DesktopMiniAppOpenPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const policyVersion = typeof obj.policy_version === 'string' ? obj.policy_version.trim() : ''
  const mode = typeof obj.mode === 'string' ? obj.mode.trim() : ''
  if (!policyVersion || !mode) return undefined
  const autoGrants: DesktopMiniAppGrantInput[] = []
  if (Array.isArray(obj.auto_grants)) {
    for (const item of obj.auto_grants) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const g = item as Record<string, unknown>
      const scope = typeof g.scope === 'string' ? g.scope.trim() : ''
      const range = typeof g.range === 'string' ? g.range.trim() : ''
      if (!scope || !range) continue
      const allowedTopics = Array.isArray(g.allowed_topic_uids)
        ? g.allowed_topic_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : undefined
      const allowedChatUids = Array.isArray(g.allowed_chat_session_uids)
        ? g.allowed_chat_session_uids.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : undefined
      const allowedTeamIds = Array.isArray(g.allowed_team_ids)
        ? sanitizeAllowedTeamIds(g.allowed_team_ids)
        : undefined
      autoGrants.push({
        scope,
        range: range as DesktopMiniAppGrantInput['range'],
        ...(allowedTopics && allowedTopics.length > 0 ? { allowed_topic_uids: allowedTopics } : {}),
        ...(allowedChatUids && allowedChatUids.length > 0 ? { allowed_chat_session_uids: allowedChatUids } : {}),
        ...(allowedTeamIds && allowedTeamIds.length > 0 ? { allowed_team_ids: allowedTeamIds } : {}),
      })
    }
  }
  const strList = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim())
      : undefined
  const deferredScopes = strList(obj.deferred_scopes)
  const promptScopes = strList(obj.prompt_scopes)
  return {
    policy_version: policyVersion,
    mode,
    ...(typeof obj.reason === 'string' && obj.reason.trim() !== '' ? { reason: obj.reason.trim() } : {}),
    ...(obj.first_party_official === true ? { first_party_official: true } : {}),
    ...(obj.owner_private === true ? { owner_private: true } : {}),
    redline_safe: obj.redline_safe === true,
    ...(autoGrants.length > 0 ? { auto_grants: autoGrants } : {}),
    ...(deferredScopes && deferredScopes.length > 0 ? { deferred_scopes: deferredScopes } : {}),
    ...(promptScopes && promptScopes.length > 0 ? { prompt_scopes: promptScopes } : {}),
    ...(typeof obj.grant_mode === 'string' && obj.grant_mode.trim() !== '' ? { grant_mode: obj.grant_mode.trim() } : {}),
  }
}

export function validateAndCanonicalizeDesktopGrants(
  grants: DesktopMiniAppGrantInput[],
  declaredSet: Set<string>,
  privacyTier?: MiniAppPrivacyTier,
): DesktopMiniAppGrantInput[] | null {
  const isStrictIsolated = privacyTier === 'strict_isolated'
  const seen = new Set<string>()
  const canonical: DesktopMiniAppGrantInput[] = []
  for (const g of grants) {
    const scope = String(g.scope ?? '').trim()
    if (!scope || !declaredSet.has(scope) || seen.has(scope)) return null
    if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(scope)) return null
    seen.add(scope)

    const hasTopics = Array.isArray(g.allowed_topic_uids) && g.allowed_topic_uids.length > 0
    const hasTeams = Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.length > 0
    const hasChats = Array.isArray(g.allowed_chat_session_uids) && g.allowed_chat_session_uids.length > 0

    if (isDesktopAllOnlyGrantScope(scope)) {
      if (g.range !== 'all' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'all' })
      continue
    }
    if (isDesktopTeamRangeGrantScope(scope)) {
      if (hasTopics || hasChats) return null
      if (g.range === 'all') {
        if (hasTeams) return null
        canonical.push({ scope, range: 'all' })
        continue
      }
      if (g.range === 'selected_teams') {
        const teamIds = sanitizeAllowedTeamIds(g.allowed_team_ids)
        if (!teamIds) return null
        canonical.push({ scope, range: 'selected_teams', allowed_team_ids: teamIds })
        continue
      }
      return null
    }
    if (isDesktopChatReadGrantScope(scope)) {
      if (hasTopics || hasTeams || !DESKTOP_CHAT_RANGE_VALUES.has(g.range)) return null
      if (g.range === 'selected_chats') {
        const chatUids = sanitizeAllowedChatSessionUids(g.allowed_chat_session_uids)
        if (!chatUids) return null
        canonical.push({ scope, range: 'selected_chats', allowed_chat_session_uids: chatUids })
        continue
      }
      if (hasChats) return null
      canonical.push({ scope, range: g.range })
      continue
    }
    if (scope === 'room:session' || scope === 'room:state') {
      if (g.range !== 'room' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'room' })
      continue
    }
    if (scope === 'conversation:mount' || scope === 'conversation:state') {
      if (g.range !== 'conversation' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'conversation' })
      continue
    }
    if (scope === 'storage:private') {
      if (g.range !== 'created_by_app' || hasTopics || hasTeams || hasChats) return null
      canonical.push({ scope, range: 'created_by_app' })
      continue
    }
    if (hasTeams || hasChats) return null
    if (g.range === 'topics') {
      if (!hasTopics) return null
      const topicUids = Array.from(
        new Set(
          (g.allowed_topic_uids ?? [])
            .map((t) => String(t).trim())
            .filter((t) => t.length > 0),
        ),
      )
      if (topicUids.length === 0) return null
      canonical.push({ scope, range: 'topics', allowed_topic_uids: topicUids })
      continue
    }
    if (g.range !== 'all' && g.range !== 'created_by_app') return null
    if (hasTopics) return null
    canonical.push({ scope, range: g.range })
  }

  const intakeRead = canonical.find((g) => g.scope === 'team_intake:read')
  if (
    canonical.some((g) => g.scope === 'team_intake:write' || g.scope === 'team_intake:manage') &&
    !intakeRead
  ) {
    return null
  }
  if (canonical.some((g) => teamIntakeGrantExceedsRead(g, intakeRead))) {
    return null
  }
  const hasWechat = seen.has('wechat_import:read') || seen.has('wechat_import:manage')
  const hasDing = seen.has('dingtalk_archive:read') || seen.has('dingtalk_archive:manage')
  if (hasWechat && hasDing) return null
  if (seen.has('wechat_import:manage') && !seen.has('wechat_import:read')) return null
  if (seen.has('dingtalk_archive:manage') && !seen.has('dingtalk_archive:read')) return null
  if (hasDesktopCrossBoundaryCoexistenceConflict(seen)) return null

  return canonical
}

export function evaluateDesktopMiniAppOpenPolicy(input: {
  appName: string
  trustTier?: MiniAppTrustTier
  firstPartyOfficial: boolean
  isPublic: boolean
  isExplicitPrivate?: boolean
  openPolicy?: DesktopMiniAppOpenPolicy
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
  privacyTier?: MiniAppPrivacyTier
  hasAcknowledgedPublicSocial: boolean
  launchTeamId?: number
  priorSaved?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
    declaredRequiredScopes?: string[]
  }
  extensionId: string
}): VerifiedDesktopOpenPolicyPlan {
  const {
    appName,
    trustTier,
    firstPartyOfficial,
    isPublic,
    isExplicitPrivate = false,
    openPolicy,
    manifest,
    normalizedPermissions,
    privacyTier,
    hasAcknowledgedPublicSocial,
    launchTeamId,
    priorSaved,
    extensionId,
  } = input
  if (!openPolicy || openPolicy.policy_version !== 'v2' || openPolicy.mode === 'legacy' || !openPolicy.redline_safe) {
    return { planMode: 'legacy' }
  }
  const declaredScopes = normalizedPermissions.map((p) => p.scope)
  const declaredSet = new Set(declaredScopes)
  if (hasDesktopCrossBoundaryCoexistenceConflict(declaredSet)) {
    return { planMode: 'legacy' }
  }
  if (
    (declaredSet.has('team_intake:write') || declaredSet.has('team_intake:manage')) &&
    !declaredSet.has('team_intake:read')
  ) {
    return { planMode: 'legacy' }
  }
  const isStrictIsolated = privacyTier === 'strict_isolated'
  const effectiveOfficial = Boolean(openPolicy.first_party_official) && (
    firstPartyOfficial || trustTier === 'system' || trustTier === 'official'
  )
  const effectiveOwnerPrivate = Boolean(openPolicy.owner_private) && isExplicitPrivate && !isPublic

  const rawManifest = manifest as Record<string, unknown>
  const pipelines = Array.isArray(rawManifest.pipelines) ? rawManifest.pipelines : []
  const aiSlots = extractManifestAISlots(manifest)
  const hasNonBaselineAI = aiSlots.some((slot) => !DESKTOP_BASELINE_AI_SLOTS.has(slot))

  const mergeWithPriorOptOuts = (candidateAuto: DesktopMiniAppGrantInput[]): DesktopMiniAppGrantInput[] | null => {
    if (!priorSaved || priorSaved.extensionId !== extensionId) return candidateAuto
    const prevDeclared = new Set(priorSaved.declaredScopes ?? [])
    const prevRequiredKnown = Array.isArray(priorSaved.declaredRequiredScopes)
    const prevRequired = new Set(priorSaved.declaredRequiredScopes ?? [])
    const prevByScope = new Map(priorSaved.grants.map((g) => [g.scope, cloneWireGrant(g)]))
    const merged: DesktopMiniAppGrantInput[] = []
    for (const p of normalizedPermissions) {
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
      if (
        p.required &&
        (prevRequiredKnown ? !prevRequired.has(p.scope) : (!effectiveOfficial && !effectiveOwnerPrivate))
      ) {
        return null
      }
      if (prevDeclared.size === 0) {
        // Cloud-only or incomplete scope history: preserve granted ranges without widening,
        // require explicit consent for ungranted required scopes, and leave ungranted optional
        // scopes off so cross-device opt-outs are never undone silently.
        const prev = prevByScope.get(p.scope)
        if (prev) {
          merged.push(prev)
        } else if (p.required && p.scope !== 'pipeline:run' && p.scope !== 'notification:send') {
          return null
        }
        continue
      }
      if (prevDeclared.has(p.scope)) {
        const prev = prevByScope.get(p.scope)
        if (prev) {
          merged.push(prev)
        } else if (p.required && p.scope !== 'pipeline:run' && p.scope !== 'notification:send') {
          return null
        }
      } else {
        if (!p.required) continue
        return null
      }
    }
    if (hasDesktopCrossBoundaryCoexistenceConflict(merged.map((g) => g.scope))) return null
    return merged
  }

  const buildSingleCard = (): VerifiedDesktopOpenPolicyPlan => {
    // Preserve narrowed ranges/topics/optional opt-outs on upgrades by routing existing installations to legacy upgrade review (parity with iOS).
    if (priorSaved && priorSaved.extensionId === extensionId) {
      return { planMode: 'legacy' }
    }
    const hasWechatDeclared = declaredSet.has('wechat_import:read') || declaredSet.has('wechat_import:manage')
    const hasDingDeclared = declaredSet.has('dingtalk_archive:read') || declaredSet.has('dingtalk_archive:manage')
    if (
      (hasWechatDeclared && hasDingDeclared) ||
      (declaredSet.has('wechat_import:manage') && !declaredSet.has('wechat_import:read')) ||
      (declaredSet.has('dingtalk_archive:manage') && !declaredSet.has('dingtalk_archive:read'))
    ) {
      return { planMode: 'legacy' }
    }
    const deferredSet = new Set([...(openPolicy.deferred_scopes ?? []), 'notification:send'])
    const baseGrants: DesktopMiniAppGrantInput[] = []
    const pickerScopes: string[] = []
    const summaryScopes: string[] = []
    const effectiveDeferred: string[] = []
    for (const p of normalizedPermissions) {
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
      if (p.scope === 'notification:send') {
        effectiveDeferred.push(p.scope)
        continue
      }
      if (deferredSet.has(p.scope) && (!p.required || DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope))) {
        effectiveDeferred.push(p.scope)
        continue
      }
      if (p.scope === 'dingtalk_archive:bind' && !p.required) {
        effectiveDeferred.push(p.scope)
        continue
      }
      summaryScopes.push(p.scope)
      if (isDesktopTeamRangeGrantScope(p.scope)) {
        if (p.default_range === 'all') {
          baseGrants.push({ scope: p.scope, range: 'all' })
        } else {
          pickerScopes.push(p.scope)
        }
        continue
      }
      if (isDesktopChatReadGrantScope(p.scope)) {
        pickerScopes.push(p.scope)
        continue
      }
      if (p.scope === 'storage:private') {
        baseGrants.push({ scope: p.scope, range: 'created_by_app' })
        continue
      }
      if (p.scope === 'room:session' || p.scope === 'room:state') {
        baseGrants.push({ scope: p.scope, range: 'room' })
        continue
      }
      if (p.scope === 'conversation:mount' || p.scope === 'conversation:state') {
        baseGrants.push({ scope: p.scope, range: 'conversation' })
        continue
      }
      if (isDesktopAllOnlyGrantScope(p.scope)) {
        baseGrants.push({ scope: p.scope, range: 'all' })
        continue
      }
      if (p.default_range === 'topics') {
        pickerScopes.push(p.scope)
      } else {
        baseGrants.push({ scope: p.scope, range: p.default_range === 'all' ? 'all' : 'created_by_app' })
      }
    }
    const usesAI = declaredScopes.some((sc) => DESKTOP_AI_SCOPES.has(sc)) || aiSlots.length > 0 || pipelines.length > 0
    const hasPersonalData = declaredScopes.some((sc) => DESKTOP_PERSONAL_DATA_SCOPES.has(sc))
    const hasHighSens = declaredScopes.some((sc) => DESKTOP_HIGH_SENSITIVITY_SCOPES.has(sc))
    return {
      planMode: 'single_card',
      singleCardSummary: buildDesktopPlainLanguageSummary(
        appName,
        summaryScopes.length > 0 ? summaryScopes : (openPolicy.prompt_scopes ?? []),
        usesAI,
      ),
      singleCardUsesAI: usesAI && (hasPersonalData || hasNonBaselineAI || pipelines.length > 0),
      singleCardHasHighSensitivity: hasHighSens,
      singleCardDeferredScopes: [...new Set(effectiveDeferred)].sort(),
      singleCardBaseGrants: baseGrants,
      singleCardPickerScopes: pickerScopes,
    }
  }

  if (openPolicy.mode === 'direct_auto' || openPolicy.mode === 'direct_provisional') {
    let valid = true
    const verified: DesktopMiniAppGrantInput[] = []
    const seen = new Set<string>()
    const policyDeferredSet = new Set(openPolicy.deferred_scopes ?? [])
    for (const g of openPolicy.auto_grants ?? []) {
      const sc = g.scope.trim()
      if (!sc || !declaredSet.has(sc) || seen.has(sc) || policyDeferredSet.has(sc)) {
        valid = false
        break
      }
      if (sc === 'notification:send' || sc === 'pipeline:run' || sc === 'tag:manage' || sc === 'location:attest') {
        valid = false
        break
      }
      if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(sc)) {
        valid = false
        break
      }
      if (trustTier !== 'system' && DESKTOP_L4_PROMPT_SCOPES.has(sc)) {
        valid = false
        break
      }
      if (
        (g.range === 'topics' && (!Array.isArray(g.allowed_topic_uids) || g.allowed_topic_uids.length === 0)) ||
        (g.range === 'selected_chats' && (!Array.isArray(g.allowed_chat_session_uids) || g.allowed_chat_session_uids.length === 0)) ||
        (g.range === 'selected_teams' && (!Array.isArray(g.allowed_team_ids) || g.allowed_team_ids.length === 0))
      ) {
        valid = false
        break
      }
      verified.push(cloneWireGrant(g))
      seen.add(sc)
    }

    // Fail-closed: every non-deferrable required permission MUST be satisfied by verified auto_grants.
    if (valid) {
      for (const p of normalizedPermissions) {
        if (!p.required) continue
        if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
        if (seen.has(p.scope)) continue
        if (DESKTOP_PROVISIONAL_DEFERRABLE_SCOPES.has(p.scope) && (openPolicy.mode === 'direct_provisional' || policyDeferredSet.has(p.scope))) {
          continue
        }
        valid = false
        break
      }
    }

    if (valid && trustTier !== 'system' && !effectiveOfficial && !effectiveOwnerPrivate) {
      // Strict 1B client-side fail-closed verification for public community MiniApps.
      if (pipelines.length > 0) {
        valid = false
      } else {
        let hasAnyAI = aiSlots.length > 0
        let allL1 = !hasNonBaselineAI
        let allL1OrL2Read = !hasAnyAI
        for (const p of normalizedPermissions) {
          if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
          if (p.scope === 'pipeline:run') {
            valid = false
            break
          }
          if (!p.required && !seen.has(p.scope)) continue
          if (DESKTOP_AI_SCOPES.has(p.scope)) {
            hasAnyAI = true
            allL1OrL2Read = false
          }
          if (!DESKTOP_L1_SANDBOX_SCOPES.has(p.scope)) allL1 = false
          if (!DESKTOP_L1_SANDBOX_SCOPES.has(p.scope) && !DESKTOP_L2_STANDARD_READ_ONLY_SCOPES.has(p.scope)) {
            allL1OrL2Read = false
          }
        }
        if (hasAnyAI) allL1OrL2Read = false
        if (!(allL1 || allL1OrL2Read)) valid = false
      }
    } else if (valid && trustTier !== 'system') {
      for (const p of normalizedPermissions) {
        if (DESKTOP_L4_PROMPT_SCOPES.has(p.scope) && !(p.scope === 'dingtalk_archive:bind' && !p.required)) {
          valid = false
          break
        }
      }
    }

    const canonicalVerified = valid
      ? validateAndCanonicalizeDesktopGrants(verified, declaredSet, privacyTier)
      : null
    if (canonicalVerified !== null) {
      const mergedRaw = mergeWithPriorOptOuts(canonicalVerified)
      const merged = mergedRaw !== null
        ? validateAndCanonicalizeDesktopGrants(mergedRaw, declaredSet, privacyTier)
        : null
      if (merged !== null) {
        const grantMode = openPolicy.mode === 'direct_provisional'
          ? 'provisional'
          : computeDesktopEffectiveGrantMode(merged, normalizedPermissions, privacyTier)
        const hasPickerBackedRange = merged.some(
          (g) => g.range === 'selected_teams' || g.range === 'topics' || g.range === 'selected_chats',
        )
        if (isPublic && !effectiveOfficial && !effectiveOwnerPrivate && !hasAcknowledgedPublicSocial) {
          if (hasPickerBackedRange) {
            return buildSingleCard()
          }
          return {
            planMode: 'one_time_social',
            autoGrants: merged,
            ...(grantMode ? { grantMode } : {}),
            singleCardBaseGrants: merged,
          }
        }
        return {
          planMode: 'direct_open',
          autoGrants: merged,
          ...(grantMode ? { grantMode } : {}),
        }
      }
    }
    return buildSingleCard()
  }

  if (openPolicy.mode === 'single_card') {
    const promptScopes = openPolicy.prompt_scopes ?? []
    if (
      (effectiveOfficial || effectiveOwnerPrivate) &&
      typeof launchTeamId === 'number' &&
      Number.isSafeInteger(launchTeamId) &&
      launchTeamId > 0 &&
      promptScopes.length > 0 &&
      promptScopes.every((sc) => !DESKTOP_L4_PROMPT_SCOPES.has(sc) && DESKTOP_TEAM_CONTEXT_BINDABLE_SCOPES.has(sc))
    ) {
      const bound: DesktopMiniAppGrantInput[] = []
      let canBind = true
      for (const p of normalizedPermissions) {
        if (isStrictIsolated && STRICT_ISOLATED_FORBIDDEN_SCOPES.has(p.scope)) continue
        if (p.scope === 'notification:send' || p.scope === 'pipeline:run') continue
        if (DESKTOP_L4_PROMPT_SCOPES.has(p.scope)) {
          if (p.scope === 'dingtalk_archive:bind' && !p.required) continue
          canBind = false
          break
        }
        if (isDesktopTeamRangeGrantScope(p.scope)) {
          // Strict team context binding: always narrow to the launched team (never silently widen to "all").
          bound.push({ scope: p.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
        } else if (p.scope === 'storage:private') {
          bound.push({ scope: p.scope, range: 'created_by_app' })
        } else if (isDesktopAllOnlyGrantScope(p.scope)) {
          bound.push({ scope: p.scope, range: 'all' })
        } else if (p.default_range === 'topics' || p.default_range === 'selected_chats') {
          canBind = false
          break
        } else {
          bound.push({ scope: p.scope, range: p.default_range === 'all' ? 'all' : 'created_by_app' })
        }
      }
      const canonicalBound = canBind
        ? validateAndCanonicalizeDesktopGrants(bound, declaredSet, privacyTier)
        : null
      if (canonicalBound !== null) {
        let merged = mergeWithPriorOptOuts(canonicalBound)
        if (merged !== null && priorSaved && priorSaved.extensionId === extensionId) {
          // Intersect prior team grants with launchTeamId so historical range="all" or another team never overrides strict context narrowing.
          const intersected: DesktopMiniAppGrantInput[] = []
          let intersectionOk = true
          for (const g of merged) {
            if (!isDesktopTeamRangeGrantScope(g.scope)) {
              intersected.push(g)
              continue
            }
            if (g.range === 'all') {
              intersected.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
            } else if (g.range === 'selected_teams' && Array.isArray(g.allowed_team_ids) && g.allowed_team_ids.includes(launchTeamId)) {
              intersected.push({ scope: g.scope, range: 'selected_teams', allowed_team_ids: [launchTeamId] })
            } else {
              intersectionOk = false
              break
            }
          }
          merged = intersectionOk ? intersected : null
        }
        const validatedMerged = merged !== null
          ? validateAndCanonicalizeDesktopGrants(merged, declaredSet, privacyTier)
          : null
        if (validatedMerged !== null) {
          const grantMode = computeDesktopEffectiveGrantMode(validatedMerged, normalizedPermissions, privacyTier)
          return {
            planMode: 'direct_open',
            autoGrants: validatedMerged,
            ...(grantMode ? { grantMode } : {}),
          }
        }
      }
    }
    return buildSingleCard()
  }

  return { planMode: 'legacy' }
}

export function computeOfficialStatisticsAutoGrants(input: {
  extensionId: string
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: DesktopMiniAppSessionSummary['permissions']
  savedGrant?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
  }
  recoveredPriorDeclared?: readonly string[]
  priorUnknown?: boolean
}): DesktopMiniAppGrantInput[] | null {
  const {
    extensionId,
    manifest,
    normalizedPermissions,
    savedGrant,
    recoveredPriorDeclared,
    priorUnknown,
  } = input
  if (!OFFICIAL_AUTO_GRANT_MINIAPP_IDS.has(extensionId) || !MINIAPP_ID_RE.test(extensionId)) {
    return null
  }
  const rawManifest = manifest as Record<string, unknown>
  if (Array.isArray(rawManifest.pipelines) && rawManifest.pipelines.length > 0) {
    return null
  }
  if (Array.isArray(rawManifest.ai_slots) && rawManifest.ai_slots.length > 0) {
    return null
  }
  const rawPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
  if (
    rawPermissions.length === 0 ||
    rawPermissions.length !== normalizedPermissions.length ||
    !rawPermissions.every(
      (rawP) =>
        Boolean(rawP) &&
        typeof rawP === 'object' &&
        typeof (rawP as { scope?: unknown }).scope === 'string' &&
        ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES.has((rawP as { scope: string }).scope.trim()) &&
        (rawP as { default_range?: unknown }).default_range === 'all',
    )
  ) {
    return null
  }
  if (
    normalizedPermissions.length === 0 ||
    !normalizedPermissions.some((p) => p.scope === 'record:read' && p.default_range === 'all') ||
    !normalizedPermissions.every(
      (p) => ALLOWED_OFFICIAL_STATS_AUTO_GRANT_SCOPES.has(p.scope) && p.default_range === 'all',
    )
  ) {
    return null
  }

  let userOptedOutActivityWrite = false
  if (savedGrant && savedGrant.extensionId === extensionId) {
    const prevRecordRead = savedGrant.grants.find((g) => g.scope === 'record:read')
    // Respect user revocation or narrowing of record:read by falling back to ConsentSheet.
    if (!prevRecordRead || prevRecordRead.range !== 'all') {
      return null
    }
    const prevDeclaredList = recoveredPriorDeclared ?? savedGrant.declaredScopes
    const prevDeclaredActivity =
      (Array.isArray(prevDeclaredList) && prevDeclaredList.includes('activity:write')) ||
      Boolean(priorUnknown)
    const prevGrantedActivity = savedGrant.grants.some((g) => g.scope === 'activity:write')
    userOptedOutActivityWrite = prevDeclaredActivity && !prevGrantedActivity
  }

  const out: DesktopMiniAppGrantInput[] = []
  for (const p of normalizedPermissions) {
    if (p.scope === 'record:read') {
      out.push({ scope: 'record:read', range: 'all' })
    } else if (p.scope === 'activity:write' && !userOptedOutActivityWrite) {
      out.push({ scope: 'activity:write', range: 'all' })
    }
  }
  return out
}

export function computeOfficialChatMiniAppAutoGrants(input: {
  extensionId: string
  manifest: Partial<MiniAppManifestV0>
  normalizedPermissions: Array<{ scope: string; default_range: string; reason: string; required: boolean }>
  savedGrant?: {
    extensionId: string
    grants: DesktopMiniAppGrantInput[]
    declaredScopes?: string[]
  }
  recoveredPriorDeclared?: readonly string[]
  priorUnknown?: boolean
}): DesktopMiniAppGrantInput[] | null {
  const {
    extensionId,
    manifest,
    normalizedPermissions,
    savedGrant,
    recoveredPriorDeclared,
    priorUnknown,
  } = input
  if (!OFFICIAL_AUTO_GRANT_CHAT_MINIAPP_IDS.has(extensionId) || !MINIAPP_ID_RE.test(extensionId)) {
    return null
  }
  const rawManifest = manifest as Record<string, unknown>
  if (Array.isArray(rawManifest.pipelines) && rawManifest.pipelines.length > 0) {
    return null
  }
  if (Array.isArray(rawManifest.ai_slots) && rawManifest.ai_slots.length > 0) {
    return null
  }
  const rawPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
  if (
    rawPermissions.length === 0 ||
    rawPermissions.length !== normalizedPermissions.length ||
    !rawPermissions.every(
      (rawP) => {
        if (!rawP || typeof rawP !== 'object') return false
        const scope = typeof (rawP as { scope?: unknown }).scope === 'string' ? (rawP as { scope: string }).scope.trim() : ''
        const defRange = (rawP as { default_range?: unknown }).default_range
        if (!ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES.has(scope)) return false
        if (scope === 'conversation:mount') return defRange === 'conversation' || defRange === undefined
        return defRange === 'all'
      },
    )
  ) {
    return null
  }
  if (
    !normalizedPermissions.some((p) => p.scope === 'chat:read' && p.default_range === 'all') ||
    !normalizedPermissions.every(
      (p) =>
        ALLOWED_OFFICIAL_CHAT_AUTO_GRANT_SCOPES.has(p.scope) &&
        (p.scope === 'conversation:mount' ? p.default_range === 'conversation' : p.default_range === 'all'),
    )
  ) {
    return null
  }

  let userOptedOutActivityWrite = false
  if (savedGrant && savedGrant.extensionId === extensionId) {
    const prevChatRead = savedGrant.grants.find((g) => g.scope === 'chat:read')
    if (!prevChatRead || prevChatRead.range !== 'all') {
      return null
    }
    const prevDeclaredList = recoveredPriorDeclared ?? savedGrant.declaredScopes
    const prevDeclaredActivity =
      (Array.isArray(prevDeclaredList) && prevDeclaredList.includes('activity:write')) ||
      Boolean(priorUnknown)
    const prevGrantedActivity = savedGrant.grants.some((g) => g.scope === 'activity:write')
    userOptedOutActivityWrite = prevDeclaredActivity && !prevGrantedActivity
  }

  const out: DesktopMiniAppGrantInput[] = []
  for (const p of normalizedPermissions) {
    if (p.scope === 'chat:read') {
      out.push({ scope: 'chat:read', range: 'all' })
    } else if (p.scope === 'conversation:mount') {
      out.push({ scope: 'conversation:mount', range: 'conversation' })
    } else if (p.scope === 'activity:write' && !userOptedOutActivityWrite) {
      out.push({ scope: 'activity:write', range: 'all' })
    }
  }
  return out
}

export const DESKTOP_CHAT_RANGE_VALUES = new Set(['all', 'direct_only', 'group_only', 'selected_chats'])
export const DESKTOP_TEAM_RANGE_SCOPES = new Set([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

export function isDesktopAllOnlyGrantScope(scope: string): boolean {
  return isMiniAppAllOnlyGrantScope(scope)
}

export function isDesktopChatReadGrantScope(scope: string): boolean {
  return scope === 'chat:read'
}

export function isDesktopTeamRangeGrantScope(scope: string): boolean {
  return DESKTOP_TEAM_RANGE_SCOPES.has(scope)
}

export function sanitizeAllowedTeamIds(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) return undefined
  const seen = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) return undefined
    seen.add(item)
  }
  return [...seen].sort((a, b) => a - b)
}

export function sanitizeAllowedChatSessionUids(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) return undefined
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') return undefined
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 128) return undefined
    seen.add(trimmed)
  }
  return [...seen]
}

export function cloneWireGrant(g: DesktopMiniAppGrantInput): DesktopMiniAppGrantInput {
  return {
    scope: g.scope,
    range: g.range,
    ...(g.allowed_topic_uids ? { allowed_topic_uids: [...g.allowed_topic_uids] } : {}),
    ...(g.allowed_team_ids ? { allowed_team_ids: [...g.allowed_team_ids] } : {}),
    ...(g.allowed_chat_session_uids ? { allowed_chat_session_uids: [...g.allowed_chat_session_uids] } : {}),
  }
}

export function teamIntakeGrantExceedsRead(
  grant: DesktopMiniAppGrantInput,
  readGrant: DesktopMiniAppGrantInput | undefined,
): boolean {
  if (grant.scope !== 'team_intake:write' && grant.scope !== 'team_intake:manage') return false
  if (!readGrant) return true
  if (readGrant.range === 'all') return false
  if (readGrant.range !== 'selected_teams') return true
  if (grant.range === 'all') return true
  if (grant.range !== 'selected_teams') return true
  const readSet = new Set(readGrant.allowed_team_ids ?? [])
  const targetIds = grant.allowed_team_ids ?? []
  return targetIds.length === 0 || targetIds.some((id) => !readSet.has(id))
}

export function extractStrictPositiveTeamId(payload: Record<string, unknown> | undefined): number | undefined {
  if (!payload) return undefined
  for (const key of Object.keys(payload)) {
    if (key !== 'team_id' && key.trim().toLowerCase() === 'team_id') {
      return undefined
    }
  }
  const raw = payload.team_id
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) return undefined
  return raw
}

export function validateTeamAgentBridgeParams(method: string, params: Record<string, unknown>): string | undefined {
  const action = typeof params.action === 'string' ? params.action.trim() : ''
  if (!action) {
    return `${method} 需要非空 action 字符串`
  }
  if (params.payload !== undefined && !isPlainObject(params.payload)) {
    return `${method} 的 payload 必须为普通 JSON 对象`
  }
  return undefined
}

export function validateEventBridgeParams(method: string, params: Record<string, unknown>): string | undefined {
  const nonEmptyString = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  switch (method) {
    case 'mp.data.event.detail.get':
      return nonEmptyString(params.event_id) ? undefined : 'event.detail.get 需要非空 event_id'
    case 'mp.data.event.note.create':
      return nonEmptyString(params.text) ? undefined : 'event.note.create 需要非空 text'
    case 'mp.data.event.record.feedback': {
      const recId = nonEmptyString(params.event_record_id)
      const action = nonEmptyString(params.action)
      if (!recId || !action || !['dismiss', 'reclassify', 'edit_fields'].includes(action)) {
        return 'event.record.feedback 需要合法的 event_record_id 与 action'
      }
      return undefined
    }
    case 'mp.data.event.subscription.set':
      return nonEmptyString(params.event_id) && typeof params.subscribed === 'boolean'
        ? undefined
        : 'event.subscription.set 需要非空 event_id 与布尔值 subscribed'
    case 'mp.data.event.rule.draft':
      return nonEmptyString(params.message) ? undefined : 'event.rule.draft 需要非空 message'
    case 'mp.data.event.rule.confirm':
      return nonEmptyString(params.draft_id) && nonEmptyString(params.request_id)
        ? undefined
        : 'event.rule.confirm 需要非空 draft_id 与 request_id'
    case 'mp.data.event.rule.update':
      return nonEmptyString(params.event_id) ? undefined : 'event.rule.update 需要非空 event_id'
    case 'mp.data.event.rule.delete':
      return nonEmptyString(params.event_id) ? undefined : 'event.rule.delete 需要非空 event_id'
    case 'mp.data.event.settings.getSourceScope':
    case 'mp.data.event.model.list':
      return Object.keys(params).length === 0 ? undefined : `${METHOD_TO_OPERATION_ID[method] ?? method} 不接受额外参数`
    case 'mp.data.event.settings.setSourceScope':
      return Array.isArray(params.source_channels) &&
        params.source_channels.length > 0 &&
        params.source_channels.every((channel) => typeof channel === 'string' && channel.trim() !== '')
        ? undefined
        : '至少需保留 1 个有效的事件识别数据渠道'
    case 'mp.data.event.model.mutate': {
      const action = nonEmptyString(params.action)?.toLowerCase()
      const routeKey = nonEmptyString(params.route_key)
      if (!action || !['enable', 'select', 'activate', 'retry', 'disable'].includes(action) || !routeKey) {
        return 'event.model.mutate 需要合法的 action 与非空 route_key'
      }
      return undefined
    }
    case 'mp.data.event.process.recalibrate': {
      if (params.range_key !== undefined) {
        if (typeof params.range_key !== 'string') return 'range_key 仅支持 7d、30d 或 all'
        const rangeKey = params.range_key.trim()
        if (!['', '7d', '30d', 'all'].includes(rangeKey)) {
          return 'range_key 仅支持 7d、30d 或 all'
        }
      }
      return undefined
    }
    case 'mp.data.entity.home.page':
      if (params.section !== undefined && params.section !== '' && params.section !== 'entities') {
        return 'entity.home.page 仅允许 section=entities'
      }
      return undefined
    case 'mp.data.entity.detail.get':
    case 'mp.data.entity.records.list':
    case 'mp.data.entity.update':
    case 'mp.data.entity.delete':
      return nonEmptyString(params.entity_id) ? undefined : `${method} 需要非空 entity_id`
    case 'mp.data.entity.cleanup.overview':
      return Object.keys(params).length === 0 ? undefined : 'getEntityCleanupOverview 不接受额外参数'
    case 'mp.data.entity.cleanup.items':
      return nonEmptyString(params.bucket) ? undefined : 'entity.cleanup.items 需要非空 bucket'
    case 'mp.data.entity.cleanup.applyReversible':
      return Array.isArray(params.buckets) && params.buckets.length > 0 ? undefined : 'entity.cleanup.applyReversible 需要非空 buckets'
    case 'mp.data.entity.cleanup.mergeDuplicates':
      return Array.isArray(params.merge_groups) && params.merge_groups.length > 0 ? undefined : 'entity.cleanup.mergeDuplicates 需要非空 merge_groups'
    case 'mp.data.entity.cleanup.rollback':
      return nonEmptyString(params.batch_id) ? undefined : 'entity.cleanup.rollback 需要非空 batch_id'
    default:
      return undefined
  }
}

export function highRiskConfirmationInfo(method: string, params: Record<string, unknown>, appName: string): {
  title: string
  summary: string
  itemCount: number
  isDestructive: boolean
} | undefined {
  if (method === 'mp.data.arrangement.delete') {
    const items = Array.isArray(params.items) ? params.items : []
    const count = Math.max(1, items.length)
    return {
      title: '确认删除安排',
      summary: `该小程序请求删除 ${count} 条安排，删除后无法恢复，请确认是否继续。`,
      itemCount: count,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.arrangement.update' || method === 'mp.data.arrangement.transition' || method === 'mp.data.record.create') {
    const items = Array.isArray(params.items) ? params.items : []
    if (items.length > BATCH_CONFIRM_THRESHOLD) {
      const label = method === 'mp.data.record.create' ? '批量写入快记' : '批量修改安排'
      return {
        title: `确认${label}`,
        summary: `该小程序请求一次性${label} ${items.length} 条（超过 ${BATCH_CONFIRM_THRESHOLD} 条安全阈值），请确认是否继续。`,
        itemCount: items.length,
        isDestructive: false,
      }
    }
  }
  if (method === 'mp.data.event.rule.confirm') {
    const overrides = params.overrides && typeof params.overrides === 'object' && !Array.isArray(params.overrides)
      ? (params.overrides as Record<string, unknown>)
      : undefined
    const rawName = typeof overrides?.name === 'string' ? overrides.name.trim() : ''
    const sampleName = rawName !== '' ? rawName : '自定义事件规则'
    return {
      title: '确认创建并订阅事件',
      summary: `小程序「${appName}」请求创建自定义事件「${sampleName}」，创建后将自动订阅并回溯近期历史记录，是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.event.rule.delete') {
    const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : ''
    const deleteRecords = params.delete_records === true
    return {
      title: '确认删除自定义事件',
      summary: deleteRecords
        ? `小程序「${appName}」请求删除自定义事件「${eventId}」并同步清除其历史记录，该操作不可撤销，是否继续？`
        : `小程序「${appName}」请求归档删除自定义事件「${eventId}」（默认保留历史记录），是否继续？`,
      itemCount: 1,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.event.process.recalibrate') {
    const rangeKey = typeof params.range_key === 'string' ? params.range_key.trim() : '30d'
    const rangeLabel = rangeKey === '7d' ? '近 7 天' : rangeKey === 'all' ? '全部历史' : '近 30 天'
    return {
      title: '确认重新校准事件记录',
      summary: `小程序「${appName}」请求使用当前活跃模型非破坏性重新校准${rangeLabel}的事件记录（不会覆盖你手动编辑或驳回的结果），是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.entity.delete') {
    const blockFuture = params.block_future === true
    const rawName = typeof params.display_name === 'string' ? params.display_name.trim().slice(0, 80) : ''
    const targetLabel = rawName ? `「${rawName}」` : '该实体'
    return {
      title: blockFuture ? '确认不是实体并拉黑' : '确认删除实体',
      summary: blockFuture
        ? `小程序「${appName}」请求将实体${targetLabel}标记为非实体并拉黑（后续自动识别不再提取），是否继续？`
        : `小程序「${appName}」请求删除实体${targetLabel}（将从实体列表中移除），是否继续？`,
      itemCount: 1,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.entity.cleanup.applyReversible') {
    const buckets = Array.isArray(params.buckets) ? params.buckets : []
    const count = Math.max(1, buckets.length)
    return {
      title: '确认执行可撤销整理',
      summary: `小程序「${appName}」请求对 ${count} 个分桶执行历史实体整理（支持 7 天内一键撤销），是否继续？`,
      itemCount: count,
      isDestructive: false,
    }
  }
  if (method === 'mp.data.entity.cleanup.mergeDuplicates') {
    const groups = Array.isArray(params.merge_groups) ? params.merge_groups : []
    const count = Math.max(1, groups.length)
    return {
      title: '不可撤销：确认归并重复实体',
      summary: `小程序「${appName}」请求将 ${count} 组重复实体永久合并，此操作不可撤销，请确认已核对分组后再继续。`,
      itemCount: count,
      isDestructive: true,
    }
  }
  if (method === 'mp.data.entity.cleanup.rollback') {
    return {
      title: '确认撤销整理批次',
      summary: `小程序「${appName}」请求撤销历史实体整理批次，恢复被收起、改类或关联的实体，是否继续？`,
      itemCount: 1,
      isDestructive: false,
    }
  }
  return undefined
}
