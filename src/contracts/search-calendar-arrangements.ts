import type { RecordOwnerId } from '../record-owner-id.js'
import type { ArkmeDshInputOrigin, ArkmeRecordLocationObservation, ArkmeUploadedAsset } from './shared.js'
import type { ArkmeSelfRoleSnapshot } from './auth-account.js'
import type { ArkmeCallDetail, ArkmeRecordingWindow, ArkmeRecordingWorkbenchItem } from './recordings-calls.js'
import type { ArkmeRecordCursor, ArkmeSelfRecordItem, ArkmeSelfSummary, ArkmeSourceItem, ArkmeTimelineItem } from './chat-records.js'

// 'self' is the account-wide calendar (including chat and DSH inputs).
export type ArkmeCalendarScopeKind = 'self' | 'send_to_self' | 'topic' | 'uncategorized' | 'private_chat' | 'group_chat'

export interface ArkmeCalendarAnchor {
  recordUid: string
  sendAtMillis: number
  recordOwnerUserId?: RecordOwnerId
}

/** Client-projected interaction target; contextAnchor is always a private-chat record, never a group record. */
export interface ArkmeCalendarMomentAnchor {
  momentId: string
  occurredAtMillis: number
  contextAnchor?: ArkmeCalendarAnchor
}

export interface ArkmeCalendarBucketDay {
  bucketDate: string
  count: number
  protectedCount: number
  hasRecords: boolean
  firstSendAtMillis?: number
  anchor?: ArkmeCalendarAnchor
  momentAnchor?: ArkmeCalendarMomentAnchor
  conversationCounts?: { messages: number; interactions: number }
  /** Source-presence markers used by the multi-source personal day calendar. */
  activityMarkers?: { chat?: boolean; call?: boolean; recording?: boolean; arko?: boolean; bot?: boolean }
}

export interface ArkmeCalendarBucketPage {
  scope: ArkmeCalendarScopeKind
  startDate: string
  endDate: string
  timezone: string
  refreshedAtMillis: number
  days: ArkmeCalendarBucketDay[]
  /** Present only when the server supplied the complete conversation date index. */
  totalDayCount?: number
  /** Present on direct/group chat session statistics when returned by /api/v1/chats/session/statistics. */
  mutualActiveDays?: number
}

export type ArkmeCalendarContentAccessState = 'available' | 'protected' | 'unknown'

export interface ArkmeCalendarRecordCursor {
  sendAtMillis: number
  recordUid: string
}

export interface ArkmeCalendarRecordItem extends ArkmeCalendarAnchor {
  locationSummary?: { label?: string; capturedAtMillis?: number }
  /** Device-captured observation, never a shared place or an inferred stay. */
  locationObservation?: ArkmeRecordLocationObservation
  /** Short-lived, account-bound capability for an explicit location detail read. */
  locationRef?: string
  /** Viewer-authorized source presentation shared with conversation navigation. */
  source?: ArkmeSourceItem
  /** Authorized rich projection shared by calendar UI, SDK and Tools; no storage URLs. */
  content?: ArkmeTimelineItem
  recordUid: string
  sendAtMillis: number
  accessState: ArkmeCalendarContentAccessState
  title: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
  preview: string
  topicTitle?: string
  sourceKind: 'self' | 'topic' | 'chat' | 'team' | 'unknown'
  /** Team origin identity; optional label/navigation is resolved by Team under current authority. */
  teamConversationUid?: string
  creationSource: number
  templateKind: number
  displayKind: number
  protected: boolean
  isUncategorized?: boolean
  hasManualEdit?: boolean
  hasPolish?: boolean
}

export interface ArkmeCalendarDayRecordPage {
  scope: ArkmeCalendarScopeKind
  bucketDate: string
  timezone: string
  refreshedAtMillis: number
  items: ArkmeCalendarRecordItem[]
  hasMore: boolean
  nextCursor?: ArkmeCalendarRecordCursor
}

export type ArkmeArrangementStatus = 'identified' | 'following' | 'completed' | 'unknown'

export type ArkmeArrangementListStatus = Exclude<ArkmeArrangementStatus, 'unknown'> | 'all'

export interface ArkmeArrangementDateContext {
  /** Calendar fallback only. Explicit dates in the user's text take precedence. */
  defaultDate: string
  timezone: string
}

export interface ArkmeArrangementCreateInput {
  requestId: string
  texts: string[]
  dateContext?: ArkmeArrangementDateContext
}

/** Browser-safe Arrangement projection. Stable owner UIDs stay inside the Provider. */
export interface ArkmeArrangementCreationSource {
  kind: 'quick-note' | 'input' | 'none'
  items: { text: string; createdAtMillis?: number }[]
  unavailableCount: number
}

/** Only explicit recording provenance can provide a return link. */
export type ArkmeArrangementRecordingSource =
  | { kind: 'daily-summary'; state: 'unavailable' }
  | { kind: 'daily-summary'; state: 'ready'; dateStamp: number; tzOffsetMillis: number; summaryVersionId?: string }

export interface ArkmeRecordingArrangementQuery {
  dateStamp: number
  tzOffsetMillis: number
  limit?: number
  offset?: number
  snapshotVersion?: string
}

export type ArkmeRecordingArrangementPage =
  | { state: 'unavailable'; items: []; total: null; hasMore: false }
  | { state: 'ready' | 'processing' | 'partial'; items: ArkmeArrangementItem[]; total: number; hasMore: boolean; nextOffset?: number; snapshotVersion: string; coverageReasons?: string[] }

export interface ArkmeArrangementEvidence {
  id: string
  kind: 'record' | 'team_message' | 'audio_summary' | 'call' | 'input' | 'voice_input' | 'agent' | 'manual'
  role: 'initial' | 'supplement' | 'related'
  text: string
  canOpen: boolean
  /** Read protected source text only while the arrangement detail is expanded. */
  readOnExpand?: boolean
  sourceDate?: string
  createdAtMillis?: number
  unavailableReason?: string
}

export type ArrangementQuoteState = 'exact' | 'unlocated' | 'ambiguous' | 'version_changed' | 'pending'

export type ArkmeArrangementSourceRead =
  | { evidenceId: string; state: 'ready'; text: string; conversation?: ArkmeArrangementSourceConversation; teamConversation?: { conversation: import('../team-app-contract.js').TeamConversation; message: import('../team-app-contract.js').TeamMessage }; quoteState?: ArrangementQuoteState }
  | { evidenceId: string; state: 'unavailable'; reason: string }

export interface ArkmeArrangementSourceConversation {
  source: ArkmeSourceItem
  itemUid: string
  recordOwnerUserId: number
  sendAtMillis: number
  sender?: string
}

export interface ArkmeConversationArrangement {
  id: string
  relatedRef: string
  title: string
  description: string
  status: ArkmeArrangementStatus
  dueAtMillis?: number
  /** Present only for the signed-in owner's existing management path. */
  arrangementRef?: string
  sources: { itemUid: string; recordOwnerUserId: number; sender: string; sendAtMillis: number; text: string }[]
}

export interface ArkmeConversationArrangementPage {
  items: ArkmeConversationArrangement[]
  hasMore: boolean
  nextCursor: string
}

export type ArkmeArrangementSourceTarget =
  | { kind: 'team_conversation'; conversation: import('../team-app-contract.js').TeamConversation; message: import('../team-app-contract.js').TeamMessage }
  | { kind: 'document'; title: string; text: string }
  | { kind: 'record'; item: ArkmeTimelineItem }
  | { kind: 'conversation'; source: ArkmeSourceItem; itemUid: string; sendAtMillis: number; recordOwnerUserId?: number }
  | { kind: 'call'; detail: ArkmeCallDetail; startMillis?: number; quote: string; quoteState?: ArrangementQuoteState }
  | { kind: 'audio_summary'; dateStamp: number; tzOffsetMillis: number; summaryId: string }

export interface ArkmeArrangementEditInput {
  arrangementRef: string
  expectedVersion: number
  title?: string
  remindAtMillis?: number
}

export interface ArkmeArrangementEditResult {
  state: 'applied' | 'conflict'
  item: ArkmeArrangementItem
}

export interface ArkmeArrangementItem {
  version?: number
  provenance?: ArkmeArrangementEvidence[]
  sourceType?: number
  recognitionState?: string

  creationSource?: ArkmeArrangementCreationSource
  recordingSource?: ArkmeArrangementRecordingSource
  arrangementRef: string
  title: string
  description: string
  status: ArkmeArrangementStatus
  reminderEnabled: boolean
  reminderState: string
  createdAtMillis: number
  updatedAtMillis: number
  dueAtMillis?: number
  remindAtMillis?: number
}

export interface ArkmeArrangementBoardVersion {
  supported: boolean
  version: string
}

export interface ArkmeArrangementReorderInput {
  arrangementRef: string
  status: Exclude<ArkmeArrangementStatus, 'unknown'>
  /** Insert immediately before this project (the next neighbour). */
  beforeRef?: string
  /** Insert immediately after this project (the previous neighbour). */
  afterRef?: string
  boardVersion: string
  requestId: string
}

export interface ArkmeArrangementReorderResult {
  board: ArkmeArrangementBoardVersion
}

export interface ArkmeArrangementPage {
  board?: ArkmeArrangementBoardVersion
  items: ArkmeArrangementItem[]
  total: number
  hasMore: boolean
  nextOffset?: number
}

export type ArkmeArrangementDetail = ArkmeArrangementItem & {
  /** Requested opaque reference, set only after the Host verifies a merge redirect. */
  resolvedFromRef?: string
}

export interface ArkmeArrangementRestoreInput {
  arrangementRef: string
  requestId: string
  expectedVersion: number
}

export interface ArkmeArrangementRestoreResult {
  state: 'completed' | 'superseded' | 'conflict' | 'unknown'
  item?: ArkmeArrangementItem
}

/** Deleted items use a dedicated version-bound restore command. */
export type ArkmeDeletedArrangementItem = Omit<ArkmeArrangementItem, 'status'> & { status: 'deleted'; restore?: { expectedVersion: number; targetStatus: 'identified' | 'following' | 'completed'; historicalFallback: boolean } }

export type ArkmeDeletedArrangementPage = Omit<ArkmeArrangementPage, 'items'> & { items: ArkmeDeletedArrangementItem[] }

/** Reminder-event identity is intentionally separate from Arrangement identity. */
export interface ArkmeArrangementReminderEvent {
  eventRef: string
  arrangementRef: string
  title: string
  description: string
  eventKind: string
  eventAtMillis: number
  dueAtMillis?: number
  remindAtMillis?: number
  read: boolean
  readAtMillis?: number
  reminderState: string
  createdAtMillis: number
  updatedAtMillis: number
}

export interface ArkmeArrangementReminderPage {
  items: ArkmeArrangementReminderEvent[]
  total: number
  hasMore: boolean
  nextOffset?: number
}

export interface ArkmeArrangementReminderSummary {
  unreadCount: number
  latestUnread?: ArkmeArrangementReminderEvent
  latestEvent?: ArkmeArrangementReminderEvent
  nextReminder?: ArkmeArrangementReminderEvent
}

export type ArkmeArrangementMutationIntent =
  | 'start-follow'
  | 'cancel-follow'
  | 'complete'
  | 'cancel-complete'
  | 'delete'

export type ArkmeArrangementMutationOutcome = 'confirmed' | 'reconciled' | 'unknown'

export interface ArkmeArrangementMutationResult {
  arrangementRef: string
  intent: ArkmeArrangementMutationIntent
  outcome: ArkmeArrangementMutationOutcome
  item?: ArkmeArrangementItem
  deleted?: boolean
}

export interface ArkmeArrangementReminderToggleResult {
  arrangementRef: string
  enabled: boolean
  outcome: ArkmeArrangementMutationOutcome
  item?: ArkmeArrangementItem
}

export interface ArkmeArrangementReminderWriteResult {
  outcome: ArkmeArrangementMutationOutcome
  updatedCount?: number
}

export interface ArkmeCachedSnapshot {
  items: ArkmeSelfRecordItem[]
  hasMore: boolean
  nextCursor?: ArkmeRecordCursor
  summary?: ArkmeSelfSummary
  cachedAtMillis: number
  revision: number
}

export interface ArkmeCachedQueryResult {
  items: ArkmeSelfRecordItem[]
  cacheComplete: boolean
  cachedAtMillis: number
  revision: number
}

export type ArkmeSearchSceneKind = 'audio' | 'link' | 'image_video' | 'file' | 'long_article'

export type ArkmeLongArticleBrowseScope = 'recent' | 'shared_by_me' | 'shared_with_me'

export interface ArkmeSearchQueryGuard {
  state: string
  reason?: string
}

export interface ArkmeSearchHistoryItem {
  searchHistoryUid: string
  keyword: string
  searchedAtMillis: number
}

export interface ArkmeSearchHistoryResult {
  items: ArkmeSearchHistoryItem[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeSearchAssetItem {
  fileAssetUid: string
  /** Opaque browser-safe reference for streaming this search asset through the plugin media proxy. */
  mediaRef?: string
  fileUid?: string
  fileName?: string
  mimeType?: string
  fileKind?: number
  size?: number
  durationMillis?: number
}

/** Browser-safe image projection used by the desktop search image library. */
/** Current-account owned resources selectable by a composer. */
export interface ArkmeComposerResource {
  key: string
  recordUid: string
  asset: ArkmeUploadedAsset
  mediaRef?: string
  thumbnailRef?: string
  sendAtMillis: number
}

export interface ArkmeComposerResourcePage {
  items: ArkmeComposerResource[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeImageSearchItem {
  itemKey: string
  mediaRef: string
  recordUid: string
  sendAtMillis: number
  fileName: string
  mimeType: string
  size: number
  recordTitle: string
  sourceTitle?: string
}

export interface ArkmeImageSearchResult {
  items: ArkmeImageSearchItem[]
  hasMore: boolean
  nextCursor?: string
  queryGuard: ArkmeSearchQueryGuard
}

export interface ArkmeSearchRecordItem {
  messageActionRef?: string
  selfRole?: ArkmeSelfRoleSnapshot
  /** DSH input identity resolved from local public session events; never persisted by record sync. */
  dshOrigin?: ArkmeDshInputOrigin
  /** Local lookup could not inspect every session; never proof of absence. */
  dshOriginUnverified?: true
  recordUid: string
  /** Record owner required by Chat's exact timeline locator; never the current viewer. */
  recordOwnerUserId?: RecordOwnerId
  recordCreatorUserId?: RecordOwnerId
  sourceKind: number
  sourceUid?: string
  routeTargetKind: string
  routeTargetUid?: string
  sendAtMillis: number
  title: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
  snippet: string
  nickname?: string
  templateKind?: number
  displayKind?: number
  creationSource?: number
  sourceTitle?: string
  media: ArkmeSearchAssetItem[]
  files: ArkmeSearchAssetItem[]
  voice?: ArkmeSearchAssetItem
  linkUrl?: string
  /** Deduplicated safe links extracted before the search text excerpt is clipped. */
  linkUrls?: string[]
  recordDurationMillis?: number
  sceneItemCount?: number
  sceneItemSize?: number
  /** Current-account navigation target for opening this hit in its owning Arkme conversation. */
  targetSource?: ArkmeSourceItem
}

export interface ArkmeSearchSourceMatch {
  sourceKind: number
  sourceUid: string
  title: string
  nickname?: string
  targetSource?: ArkmeSourceItem
}

export interface ArkmeConversationNameSearchResult {
  items: ArkmeSearchSourceMatch[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeSearchSourceAggregate extends ArkmeSearchSourceMatch {
  routeTargetKind: string
  routeTargetUid?: string
  matchedRecordCount: number
  matchedRecordCountExact: boolean
}

export interface ArkmeRecordSearchResult {
  appliedArticleScope?: ArkmeLongArticleBrowseScope
  items: ArkmeSearchRecordItem[]
  sourceAggregates: ArkmeSearchSourceAggregate[]
  hasMore: boolean
  nextCursor?: string
  queryGuard: ArkmeSearchQueryGuard
  itemCount?: number
  itemSize?: number
}

export interface ArkmeRecordingSearchIdentity {
  sessionId: string
  childId: string
  itemIndex: number
  transcriptSource: 'system'
  transcriptVersion: string
}

export interface ArkmeRecordingSearchSegment extends ArkmeRecordingSearchIdentity {
  startAtMillis: number
  endAtMillis: number
  text: string
  speaker?: { speakerId: string; userId?: number; label: string; avatarRef?: string; colorIndex?: number }
}

export interface ArkmeRecordingTarget {
  identityHash?: string
  window?: ArkmeRecordingWindow
  revision?: number
  dateStamp: number
  startAtMillis: number
  segment?: ArkmeRecordingSearchIdentity
  transcriptSearchQuery?: string
  summary?: { versionId?: string }
  timeline?: { versionId?: string }
}

export interface ArkmeRecordingTranscriptContext {
  items: ArkmeRecordingWorkbenchItem[]
  revisions?: Record<string, string>
}

export interface ArkmeRecordingTranscriptLocation extends ArkmeRecordingTranscriptContext {
  focusItemId: string
}

export interface ArkmeRecordingDaySearchCandidate {
  identityHash: string
  startAtMillis: number
  snippet: string
}

export interface ArkmeRecordingSearchItem {
  match: ArkmeRecordingSearchSegment
  previous?: ArkmeRecordingSearchSegment
  next?: ArkmeRecordingSearchSegment
  highlightRanges: Array<{ start: number; length: number }>
  sessionId: string
  recordUid?: string
  dateStamp: number
  startAtMillis: number
  snippet: string
  score: number
}

export interface ArkmeRecordingSearchResult {
  items: ArkmeRecordingSearchItem[]
  hasMore: boolean
  nextCursor?: string
  queryGuard: ArkmeSearchQueryGuard
}
