import type { ModelExecutionMetadata as importModelExecutionMetadata } from '../model-execution.js'
import type { ArkmeRecordingOriginKind } from '../recording-origin-shared.js'

export type ArkmeUnmarkedSpeakerInferenceState = 'pending' | 'ready' | 'failed' | 'unavailable'

export interface ArkmeUnmarkedSpeakerInference {
  state: ArkmeUnmarkedSpeakerInferenceState
  recommendedSpeakerRef?: string
  recommendedDisplayName?: string
  retryable?: boolean
}

export interface ArkmeUnmarkedSpeakerChoice {
  speakerRef: string
  displayName: string
  source: 'recommended' | 'manual'
}

/** Browser-safe detail projection for one opaque unmarked-speaker candidate ref. */
export interface ArkmeUnmarkedSpeakerOptions {
  candidateRef: string
  candidateVersion: string
  speakerToken?: string
  appearanceDays: number
  validAudioDurationMillis: number
  segmentCount: number
  latestAtMillis: number
  conversationSummaryState?: 'ready' | 'pending' | 'unavailable'
  conversationSummary?: string
  inference: ArkmeUnmarkedSpeakerInference
  speakerChoices: ArkmeUnmarkedSpeakerChoice[]
}

export interface ArkmeUnmarkedSpeakerInferenceRetry {
  candidateRef: string
  inference: ArkmeUnmarkedSpeakerInference
}

export interface ArkmeUnmarkedSpeakerSegment {
  segmentRef: string
  date: string
  sessionLabel: string
  timeRange: string
  durationMillis: number
  transcript: string
  mediaRef?: string
}

export interface ArkmeUnmarkedSpeakerSegmentPage {
  items: ArkmeUnmarkedSpeakerSegment[]
  total: number
  hasMore: boolean
  nextCursor?: string
  cursorStale?: boolean
}

export type ArkmeUnmarkedSpeakerMarkOutcome =
  | 'marked' | 'stale' | 'conflict' | 'candidate_not_found' | 'speaker_not_found'

export interface ArkmeUnmarkedSpeakerMarkResult {
  outcome: ArkmeUnmarkedSpeakerMarkOutcome
}

export interface ArkmeVoiceprintGrantItem {
  grantRef: string
  displayName: string
  avatarRef?: string
  identifyEnabled: boolean
  playEnabled: boolean
  grantedAtMillis: number
  updatedAtMillis: number
}

export interface ArkmeVoiceprintGrantPage {
  items: ArkmeVoiceprintGrantItem[]
  nextCursor: string
  hasMore: boolean
}

export type ArkmeRecognizedPersonIdentityKind = 'speaker' | 'authorized_user'

export interface ArkmeRecognizedPersonItem {
  personRef: string
  identityKind: ArkmeRecognizedPersonIdentityKind
  displayName: string
  avatarRef?: string
  playGranted: boolean
  previewAvailable: boolean
  canInvite: boolean
  inviteTargetSelectionRequired: boolean
}

export type ArkmeRecognizedPersonDetail = ArkmeRecognizedPersonItem

export interface ArkmeRecognizedPersonPage {
  items: ArkmeRecognizedPersonItem[]
  nextCursor: string
  hasMore: boolean
}

export type ArkmeRecognizedVoiceprintKind = 'local' | 'legacy' | 'authorized'

export interface ArkmeRecognizedVoiceprintItem {
  kind: ArkmeRecognizedVoiceprintKind
  hitCount: number
  createdAtMillis?: number
}

export interface ArkmeRecognizedVoiceprintLibrary {
  items: ArkmeRecognizedVoiceprintItem[]
}

export interface ArkmeVoiceprintInvitation {
  inviteUrl: string
  expiresAtMillis: number
}

export interface ArkmeVoiceprintGrantRevocation {
  revoked: true
}

export interface ArkmeVoiceprintPlaybackRestore {
  canPlay: boolean
  restored: boolean
  updatedAtMillis: number
}

export const ARKME_VOICEPRINT_ENROLLMENT_MIN_DURATION_MS = 3_000

export const ARKME_VOICEPRINT_ENROLLMENT_MAX_DURATION_MS = 60_000

export const ARKME_VOICEPRINT_ENROLLMENT_MAX_AUDIO_BYTES = 10 * 1024 * 1024

export interface ArkmeVoiceprintEnrollmentResult {
  status: 'processing'
  cloneReady: boolean
  updatedAtMillis: number
}

export interface ArkmeRecordingWindow { dateStamp: number; endStamp: number; timeZone: string; date: string }

export type ArkmeCallMediaType = 'audio' | 'video' | 'unknown'

export type ArkmeCallSummaryStatus = 'idle' | 'pending' | 'done' | 'failed'

export interface ArkmeCallHistoryOptions {
  limit?: number
  cursor?: string
  includeRecentContacts?: boolean
}

export interface ArkmeCallHistoryItem {
  /** Explicit connected members only; invitations and summary mentions are not participation. */
  connectedUserIds?: number[]
  callRef: string
  stableId: string
  peerDisplayName: string
  peerUserId?: number
  peerAvatarRef?: string
  peerPresenceRef?: string
  mediaType: ArkmeCallMediaType
  startedAtMillis: number
  acceptedAtMillis: number
  endedAtMillis: number
  durationSeconds: number
  callResult: string
  resultLabel: string
  summaryStatus: ArkmeCallSummaryStatus
  summaryPreview?: string
  /** The aggregate omitted speaker identities; visible rows resolve the detail summary. */
  summaryNeedsDetail?: boolean
  summaryUpdatedAtMillis?: number
  canOpenDetail: boolean
  canRedial: boolean
  chatSessionUid?: string
  sharedTopicId?: number
}

export interface ArkmeCallRecentContact {
  userId: number
  displayName: string
  avatarRef?: string
  presenceRef?: string
  sharedTopicId?: number
}

export interface ArkmeCallPresenceBatch {
  displayMode: string
  items: Record<string, import('./shared.js').ArkmeCounterpartPresence>
  failedRefs: string[]
}

export interface ArkmeCallHistoryPage {
  items: ArkmeCallHistoryItem[]
  recentContacts?: ArkmeCallRecentContact[]
  hasMore: boolean
  nextCursor?: string
}

export interface ArkmeCallParticipant {
  userId?: number
  displayName: string
  isCurrentUser?: boolean
  avatarRef?: string
}

export interface ArkmeCallTranscriptSegment {
 privateViewTarget?: import("../transcript-view-contract.js").TranscriptViewTarget
 privateViewVersion?: string
  /** Present only when the source supplies a stable segment identity. */
  sourceSegmentId?: string
  segmentId: string
  /** Standalone recording of this segment; playback starts at zero, not startMillis. */
  audioUrl?: string
  speakerDisplayName: string
  speakerUserId?: number
  text: string
  startMillis: number
  endMillis: number
  /** Absolute speech timestamp, when supplied by the call transcript service. */
  spokenAtMillis?: number
}

export interface ArkmeCallVideoRecord {
  available: boolean
  source: 'real' | 'sample'
  videoUrl?: string
  posterUrl?: string
  perspectives?: ArkmeCallVideoPerspective[]
}

export interface ArkmeCallVideoPerspective {
  userId?: number
  perspective: 'self' | 'peer' | 'main' | 'unknown'
  label?: string
  videoUrl?: string
  posterUrl?: string
}

/** A share is a public capability plus login, never the account-bound callRef. */
export interface ArkmeCallShareLink { url: string }

export interface ArkmeCallShareViewer { viewId: string; userId: number; displayName: string; avatarRef?: string; viewedAtMillis: number }

export interface ArkmeCallShareViewers { items: ArkmeCallShareViewer[]; nextCursor: string }

export interface ArkmeCallDetail {
  connectedUserIds?: number[]
  /** Source match over the full transcript, before the bounded detail projection. */
  sourceQuoteState?: 'exact' | 'unlocated' | 'ambiguous'
  /** Stable occurrence identity; callRef is renewable and must not be used for equality. */
  stableId?: string
  callRef: string
  title: string
  mediaType: ArkmeCallMediaType
  startedAtMillis: number
  acceptedAtMillis: number
  endedAtMillis: number
  durationSeconds: number
  callResult: string
  resultLabel: string
  summaryStatus: ArkmeCallSummaryStatus
  summaryText?: string
  summaryUpdatedAtMillis?: number
  transcriptPending: boolean
  transcriptFailed: boolean
  videoRecord?: ArkmeCallVideoRecord
  participants: ArkmeCallParticipant[]
  transcriptSegments: ArkmeCallTranscriptSegment[]
  /** Actual final hangup event, not inferred from the caller or peer. */
  hangupParticipant?: ArkmeCallParticipant
}

export interface ArkmeCallSummaryRetryResult {
  status: 'submitted'
  detail: ArkmeCallDetail
}

export type ArkmeRelatedRecordingPageState = 'empty' | 'generating' | 'success' | 'partial' | 'error'

export interface ArkmeRelatedRecordingEligibility {
  allowed: boolean
}

export interface ArkmeRelatedRecordingSpeaker {
  speakerId: string
  refUserId?: number
  nickname?: string
}

export interface ArkmeRelatedRecordingParticipant {
  speakerId: string
  refUserId?: number
  nickname?: string
  displayName: string
  role: number
}

export interface ArkmeRelatedRecordingItem {
  /** Account-bound opaque identity. Browser and Agent consumers must not parse it. */
  recordingRef: string
  /** Account-bound reference for UI and Agent reads of an authorized shared transcript. */
  sharedRecordingDetailRef?: string
  /** Owner-only, account/chat-bound capability. Do not parse in the browser. */
  shareActionRef?: string
  shareStateKnown?: boolean
  isShared?: boolean
  startAtMillis: number
  endAtMillis: number
  dateStamp?: number
  timezoneOffsetMillis?: number
  timeRangeText: string
  title: string
  summary: string
  summaryStatus: number
  transcript?: string
  transcriptAvailable: boolean
  speakers: ArkmeRelatedRecordingSpeaker[]
  participants: ArkmeRelatedRecordingParticipant[]
  isSharedByOther: boolean
  sharedByUserId?: number
}

export interface ArkmeRelatedRecordingMonthBucket {
  monthKey: string
  itemCount: number
}

export interface ArkmeRelatedRecordingShareResult {
  recordingRef: string
  shareActionRef: string
  shareStateKnown: true
  isShared: boolean
  timelineItemKey: string
  sequence: number
}

export interface ArkmeRelatedRecordingPage {
  state: ArkmeRelatedRecordingPageState
  stateCode: number
  stateMessage: string
  hasEntry: boolean
  items: ArkmeRelatedRecordingItem[]
  hasMore: boolean
  nextCursor?: string
  partial: boolean
  monthBuckets?: ArkmeRelatedRecordingMonthBucket[]
  timeIndexComplete: boolean
  legacyTimeIndexFallback: boolean
}

export interface ArkmeRelatedRecordingPageOptions {
  limit?: number
  cursor?: string
  monthKey?: string
  timezoneOffsetMillis?: number
  includeTimeIndex?: boolean
  /** Host-side diagnostic classification only; browser SDK does not forward this field. */
  consumer?: 'ui' | 'tool'
  signal?: AbortSignal
}

export interface ArkmeRecordingCalendarDay {
  dateStamp: number
  durationMillis: number
  hasRecording: boolean
  unreviewedCount: number
}

export interface ArkmeRecordingCalendarMonth {
  fromStamp: number
  toStamp: number
  days: ArkmeRecordingCalendarDay[]
  totals?: import('../recording-total-metrics.js').RecordingTotalMetrics
}

export type ArkmeRecordingProjectionKind = 'summary' | 'timeline'

export type ArkmeRecordingTranscriptSource = 'system' | 'doubao'

export interface ArkmeRecordingSummaryModelRouteOption extends importModelExecutionMetadata {
  routeKey: string
  provider: string
  modelKey: string
  displayName: string
}

/** Audio-owner model configuration; intentionally distinct from the Arko model catalog. */
export interface ArkmeRecordingSummaryModelConfig {
  defaultRouteKey: string
  effectiveRouteKey: string
  personalRouteKey?: string
  options: ArkmeRecordingSummaryModelRouteOption[]
}

export interface ArkmeRecordingSummaryModelRouteUpdate {
  effectiveRouteKey: string
}

export interface ArkmeRecordingTranscriptItem {
 privateViewVersion?: string
  /** Confirmed acoustic source, independent of who the voice belongs to. */
  soundSource?: ArkmeRecordingSoundSource
  /** Includes a confirmed playback subrange after provider resegmentation. */
  containsPlayback?: boolean
  itemId: string
  sessionId: string
  childId: string
  asrItemIndex: number
  transcriptSource: ArkmeRecordingTranscriptSource
  startAtMillis: number
  endAtMillis: number
  speakerNumber: number
  speakerColorIndex: number
  speakerLabel: string
  /** Opaque image reference for a speaker already associated with an Arkme user. */
  speakerAvatarRef?: string
  /** True while local diarization tracks await cross-recording speaker clustering/matching. */
  speakerProvisional?: boolean
  isSelf: boolean
  isBackground: boolean
  text: string
}

/** Browser-safe day projection. Audio owner ids remain sealed in itemRef. */
export interface ArkmeRecordingWorkbenchItem {
  /** Opaque playback-only reference for a retained row without a current editable owner target. */
  retainedPlaybackRef?: string
  /** Boolean on retained rows. Legacy projections derive playback from itemRef. */
  playable?: boolean
  /** Effective absolute intervals of a retained utterance after partial overwrite. */
  activeRanges?: Array<{ startAtMillis: number; endAtMillis: number }>
  activeRangesComplete?: boolean
 privateViewVersion?: string
  /** Available only for complete projections; paged reads obtain counts when editing. */
  sameSpeakerItemCount?: number
  /** User-confirmed source, independent of the speaker identity. */
  soundSource?: ArkmeRecordingSoundSource
  /** Includes a confirmed playback subrange after provider resegmentation. */
  containsPlayback?: boolean
  /** Read-only precise search locator; never an authorization reference. */
  searchIdentityHash?: string
  searchVersion?: string
  itemId: string
  itemRef: string
  transcriptSource: ArkmeRecordingTranscriptSource
  sessionKey: string
  /** Authoritative parent recording session start timestamp (ms) when known from transcript metadata. */
  sessionStartAtMillis?: number
  /** Opaque account-bound recording device/source identifier. */
  originKey?: string
  /** Exact imported filename for manual-import rows (shown on hover). */
  originFileName?: string
  startAtMillis: number
  endAtMillis: number
  speakerNumber: number
  speakerKey: string
  /** Candidate identity of the assignment in this transcript snapshot. */
  assignedSpeakerOptionKey?: string
  speakerColorIndex: number
  speakerLabel: string
  speakerAvatarRef?: string
  /** True while local diarization tracks await cross-recording speaker clustering/matching. */
  speakerProvisional?: boolean
  canBindSpeaker: boolean
  isSelf: boolean
  /** Explicit recording attribution, independent of isSelf (speaker identity). Optional for legacy payloads. */
  recordingBelongsToViewer?: boolean
  isBackground: boolean
  text: string
  /** Unicode code-point coordinates within the exact owner utterance. */
  textStartOffset: number
  textEndOffset: number
  textTotalLength: number
}

export interface ArkmeRecordingPlayback {
  playbackRef: string
  mimeType: string
  startOffsetMillis: number
  endOffsetMillis: number
  /** Optional recording origin kind projected by jotmo-audio for client-side playback loudness normalization. */
  originKind?: ArkmeRecordingOriginKind
}

export interface ArkmeRecordingSpeakerCandidate {
  /** Stable candidate identity; never an authorization or mutation reference. */
  optionKey: string
  /** Opaque person identity for grouping multiple speaker records bound to one account. */
  personKey?: string
  speakerRef: string
  label: string
  avatarRef?: string
  kind: 'arkme-user' | 'speaker'
  isCurrentUser: boolean
}

export interface ArkmeRecordingSpeakerPresence {
  state: 'building' | 'fresh' | 'stale' | 'failed'
  scope: 'all-history'
  version?: string
  items: Array<{ optionKey: string; dayCount: number; lastSeenAt: number }>
  updatedAt?: number
  retryAfterMs?: number
}

export interface ArkmeRecordingSpeakerMembers {
  state: ArkmeRecordingSpeakerPresence['state']
  scope: 'all-history'
  version?: string
  retryAfterMs?: number
  dayCount: number
  lastSeenAt: number
  items: Array<{ identityKey: string; token: string; dayCount: number; lastSeenAt: number }>
}

export interface ArkmeRecordingSpeakerRecommendation {
  groupItemCount?: number
  optionKey?: string
}

/** Read-only, interval-bound evidence. Distances are never recognition probabilities. */
export interface ArkmeRecordingSpeakerEvidenceInput {
  crossDateSelection?: boolean
  itemRefs: string[]
  referenceA: string[]
  referenceB: string[]
}

export interface ArkmeRecordingSpeakerConsistencyInput {
  anchorRefs: string[]
  /** Optional current-page intervals; allowed only with one group anchor. */
  itemRefs: string[]
}

export interface ArkmeRecordingSpeakerConsistencyGroup {
  anchorRef: string
  version: string
  modelVersion: string
  scoreDefinition: string
  referenceMethod: string
  state: 'ready' | 'partial' | 'building' | 'insufficient'
  score: number | null
  analyzedCount: number
  totalCount: number
  reviewCount: number | null
  suspectedVoices?: number
  items: Array<{ itemRef: string; deviation: number | null; status: 'ready' | 'insufficient'; reason?: string }>
}

export type ArkmeRecordingSpeakerConsistency = { supported: false } | { supported: true; groups: ArkmeRecordingSpeakerConsistencyGroup[] }

export type ArkmeRecordingSpeakerEvidence = { supported: false } | {
  supported: true
  version: string
  modelVersion: string
  metric: 'cosine_distance'
  aggregation: 'nearest_reference' | 'mean_reference' | 'centroid'
  state: 'ready' | 'building'
  reviewThreshold?: number
  ambiguityMargin?: number
  items: Array<{
    itemRef: string
    status: 'ready' | 'insufficient'
    distanceA: number | null
    distanceB: number | null
    effectiveSpeechMillis: number | null
    reason?: string
  }>
}

export interface ArkmeRecordingSpeakerOption extends ArkmeRecordingSpeakerCandidate {
  currentAssignment: boolean
  recommended: boolean
}

export interface ArkmeRecordingSpeakerMutationResult {
  scope: 'item' | 'speaker'
  changedClusters: number
  changedItems: number
  day: ArkmeRecordingDay
  warning?: string
}

export type ArkmeRecordingSoundSource = 'unknown' | 'in_person' | 'playback'

export interface ArkmeRecordingCorrectionRange {
  startOffsetMillis: number
  endOffsetMillis: number
  label: string
  human: boolean
  soundSource: ArkmeRecordingSoundSource
}

export type ArkmeRecordingSpeakerCorrectionContext = { supported: false } | {
  supported: true
  version: string
  maxItems: number
  soundSource: ArkmeRecordingSoundSource
  /** optionKey is empty for an excluded person no longer present in the directory. */
  excludedSpeakers: Array<{ optionKey: string; label: string }>
  undoRef?: string
  learningRef?: string
  ranges?: ArkmeRecordingCorrectionRange[]
  undoRanges?: Array<{ occurredAt: number; startOffsetMillis: number; endOffsetMillis: number; before: ArkmeRecordingCorrectionRange[]; after: ArkmeRecordingCorrectionRange[] }>
}

export interface ArkmeRecordingSpeakerCorrectionPreview {
  affectedCount: number
  intentToken: string
  expiresAt: number
  selectionVersion: string
  evidenceVersion: string
}

export interface ArkmeRecordingSpeakerCorrectionInput {
  /** Explicit selections only, capped at 100; never whole-account expansion. */
  crossDateSelection?: boolean
  intentToken?: string
  /** Offsets within the explicitly selected parent rows; Host resolves storage coordinates. */
  selections?: import('../recording-evidence-contract.js').RecordingEvidenceSelection[]
  target?: { kind: 'unknown' | 'anonymous' } | { kind: 'existing'; speakerRef: string } | { kind: 'new'; name: string }
  itemRef: string
  itemRefs: string[]
  expectedVersion: string
  idempotencyKey: string
  rejectedSpeakerRef?: string
  rejectedCandidateItemRef?: string
  preserveAssignment?: boolean
  rejectCurrent?: boolean
  soundSource?: ArkmeRecordingSoundSource
  /** Clear the assignment; must be false when assigning an existing or new target. */
  detach: boolean
}

export interface ArkmeRecordingSpeakerCorrectionUndoInput {
  itemRef: string
  undoRef: string
  expectedVersion: string
  idempotencyKey: string
}

export interface ArkmeRecordingSpeakerCorrectionResult {
  learningStateAtCommit?: 'not_requested' | 'ineligible' | 'awaiting_evidence' | 'reference_ready' | 'reconciled'
  affectedCount: number
  version: string
  undoRef?: string
  learningRef?: string
  day?: ArkmeRecordingDay
  /** Fresh transcript from the corrected source; day remains the system day. */
  transcript?: ArkmeRecordingDay['transcript']
  warning?: string
}

export interface ArkmeRecordingSpeakerCorrectionResultQuery {
  itemRef: string
  action: 'apply' | 'undo'
  idempotencyKey: string
}

export interface ArkmeRecordingTimelineDialoguePoint {
  speakerName: string
  summary: string
  quote: string
  roleDescription: string
  isSelf: boolean
}

export interface ArkmeRecordingTimelineDetailItem {
  label: string
  value: string
}

export interface ArkmeRecordingTimelineEvent {
  eventId: string
  startAt: string
  endAt: string
  timeRange: string
  title: string
  description: string
  scene: string
  emotion: string
  todo: string
  tags: string[]
  participants: string[]
  rawText: string
  periodLabel?: string
  durationText?: string
  relatedToMe?: boolean
  positionNote?: string
  environmentNote?: string
  praise?: string
  praisePoint?: number
  speakerNote?: string
  dialoguePoints?: ArkmeRecordingTimelineDialoguePoint[]
  otherInfo?: ArkmeRecordingTimelineDetailItem[]
}

export type ArkmeRecordingVersionStatus = 'processing' | 'done' | 'failed'

export type ArkmeRecordingSectionState = 'ready' | 'empty' | 'processing' | 'failed' | 'error'

export interface ArkmeRecordingVersion {
  sourceState?: 'current' | 'stale' | 'unknown'
  continuationAvailable?: boolean
  id: string
  status: ArkmeRecordingVersionStatus
  selectable: boolean
  generationStage: number
  generatedAtMillis: number
  modelDisplayName: string
  content: string
  timelineEvents: ArkmeRecordingTimelineEvent[]
  error: string
}

export interface ArkmeRecordingSection<T> {
  state: ArkmeRecordingSectionState
  items: T[]
  message: string
}

export interface ArkmeRecordingStorageMetrics {
  /** Recorded VAD archive + playback clip bytes, not live OSS retained-object inventory. */
  bytes: number
  archiveBytes: number
  clipBytes: number
  state: 'ready' | 'partial' | 'processing' | 'unavailable'
  confirmedCount: number
  pendingCount: number
  unknownCount: number
}

export interface ArkmeRecordingDailyMetrics {
  /** New upload-scoped storage contract; old hosts cannot supply it. */
  storage?: ArkmeRecordingStorageMetrics
  /** System ASR input in uploaded recordings, clipped to the day; includes recorded retries. */
  asrInputDurationMillis: number
  asrInputState: 'ready' | 'partial' | 'processing' | 'unavailable'
  asrInputEstimatedCount: number
  asrInputConfirmedCount: number
  asrInputPendingCount: number
  asrInputUnknownCount: number
  /** Completed children whose API explicitly lacks historical input telemetry. */
  asrInputMissingHistoryCount?: number
  /** Confirmed retained speech bytes: accepted playback packs or historical VAD archives, never upload/temporary ASR input size. */
  archiveBytes: number
  archiveState: 'ready' | 'partial' | 'processing' | 'unavailable'
  confirmedCount: number
  pendingCount: number
  unknownCount: number
  /** Unicode code points in this transcript payload, excluding whitespace; paged consumers aggregate before showing whole-day totals. */
  textCount: number
}

export interface ArkmeRecordingTranscriptSection<T = ArkmeRecordingTranscriptItem> extends ArkmeRecordingSection<T> {
  dailyMetrics?: ArkmeRecordingDailyMetrics
  identityCoverage?: 'complete' | 'partial'
  totalDurationMillis: number
  processingCount: number
  /** Present when the day contains device captures. Independent of ASR work. */
  captureCoverage?: { receiving: number; interrupted: number }
}

export interface ArkmeRecordingTranscriptVersionPage {
  supported: boolean
  versions: Array<{ versionRef: string; createdAtMillis: number }>
  nextCursor: string
}

export interface ArkmeRecordingTranscriptPage extends ArkmeRecordingTranscriptSection<ArkmeRecordingWorkbenchItem> {
  retainedSnapshot?: true
  /** First-page display metadata can change while the transcript body is unchanged. */
  presentationRef?: string
  versionRef?: string
  /** Original civil-day window of import notifications; retained on refresh. */
  window?: ArkmeRecordingWindow
  dateStamp: number
  transcriptSource: ArkmeRecordingTranscriptSource
  /** Opaque identity of all recording revisions in this read snapshot. */
  viewRef: string
  /** Empty only when this snapshot has been read completely. */
  nextCursor: string
  /** Full day recording origin catalog (preserved even when originKeys filters items). */
  origins?: import('../recording-origin-shared.js').ArkmeRecordingOriginSummary[]
}

export interface ArkmeRecordingTranscriptPageOptions {
  versionRef?: string
  window?: ArkmeRecordingWindow
  source?: ArkmeRecordingTranscriptSource
  cursor?: string
  /** Optional opaque originKey filter tokens from a prior transcript page. */
  originKeys?: readonly string[]
  signal?: AbortSignal | undefined
}

export interface ArkmeRecordingTranscriptSeekPage {
  dateStamp: number
  transcriptSource: ArkmeRecordingTranscriptSource
  viewRef: string
  retainedSnapshot?: true
  window?: ArkmeRecordingWindow
  items: ArkmeRecordingWorkbenchItem[]
  focusItemId?: string
  prevCursor: string
  nextCursor: string
  hasMoreBefore: boolean
  hasMoreAfter: boolean
  totalItems?: number
  fromCache?: boolean
}

export interface ArkmeRecordingCachedDaySnapshot {
  day?: ArkmeRecordingDay
  overview?: ArkmeRecordingDayOverview
  itemsComplete: boolean
  totalCachedItems: number
  cachedAtMillis: number
}

export interface ArkmeRecordingSurfaceDayViewState {
  tab: 'transcript' | 'summary' | 'timeline' | 'files'
  summaryVersionId: string
  timelineVersionId: string
  scrollTop?: number
  anchorItemId?: string
  anchorTime?: number
  anchorOffset?: number
}

export interface ArkmeRecordingSurfaceState {
  selectedDateStamp: number
  selectedDateCivilKey: string
  visibleMonthStamp: number
  timeZone?: string
  dayViews?: Record<string, ArkmeRecordingSurfaceDayViewState>
  updatedAtMillis: number
}

export type ArkmeRecordingOverviewItem = Pick<ArkmeRecordingWorkbenchItem,
  'itemId' | 'itemRef' | 'originKey' | 'sessionStartAtMillis' | 'startAtMillis' | 'endAtMillis' | 'speakerKey' | 'speakerLabel' | 'speakerColorIndex' | 'speakerAvatarRef' | 'speakerProvisional' | 'isBackground' | 'recordingBelongsToViewer' | 'playable' | 'activeRanges' | 'activeRangesComplete' | 'retainedPlaybackRef'> & {
    sessionKey?: string
    textPreview?: string
    textCount?: number
  }

export interface ArkmeRecordingDayOverview {
  viewRef: string
  items: ArkmeRecordingOverviewItem[]
  metrics?: ArkmeRecordingDailyMetrics & { speakerTextCounts: Readonly<Record<string, number>> }
}

/** Recording coverage is independent of ASR: silence and pending ASR still have audio. */
export interface ArkmeRecordingCoverageInterval {
  startAtMillis: number
  endAtMillis: number
  sourceLabel: string
  status: 'saved' | 'processing' | 'local' | 'submitted' | 'recording'
  originKey?: string
  originDisplayName?: string
}

export interface ArkmeRecordingCoverage {
  state: 'ready' | 'partial' | 'error'
  intervals: ArkmeRecordingCoverageInterval[]
}

export interface ArkmeRecordingDay {
  dateStamp: number
  totalDurationMillis: number
  coverage?: ArkmeRecordingCoverage
  /** Independently loaded storage/input metrics; textCount is not a day total. */
  metrics?: ArkmeRecordingDailyMetrics
  transcript: ArkmeRecordingTranscriptPage
  summary: ArkmeRecordingSection<ArkmeRecordingVersion>
  timeline: ArkmeRecordingSection<ArkmeRecordingVersion>
}

/** Independent workbench reads. Omitted sections have not been requested. */
export type ArkmeRecordingDayPart = 'transcript' | 'coverage' | 'metrics' | 'summary' | 'timeline'

export type ArkmeRecordingDayPartial = Pick<ArkmeRecordingDay, 'dateStamp'> & Partial<Omit<ArkmeRecordingDay, 'dateStamp'>>

export interface ArkmeRecordingComparison {
  dateStamp: number
  system: ArkmeRecordingTranscriptPage
  doubao: ArkmeRecordingTranscriptPage
  candidateCount: number
  failedCount: number
  silentCount: number
}

export type ArkmeAiVideoTranscriptSource = 'system' | 'doubao'

export interface ArkmeRecordingMaterialUtterance {
  startOffsetMillis: number
  endOffsetMillis: number
  text: string
}

export interface ArkmeAiVideoSegmentSelector {
  childId: string
  asrItemIndex: number
  transcriptSource: ArkmeAiVideoTranscriptSource
}

export interface ArkmeAiVideoPreflightResult {
  allowed: boolean
  message: string
  selectedDurationMillis: number
  minimumDurationMillis: number
  selectedSegmentCount: number
  selectedTextCount?: number
  retryable: boolean
  reasonCode?: string
  proof?: string
}

export type ArkmeAiVideoJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export interface ArkmeAiVideoJob {
  jobId: string
  status: ArkmeAiVideoJobStatus
  stage: string
  progress: number
  selectedSegmentCount: number
  selectedTextCount?: number
  retryable: boolean
  videoAssetUid?: string
  coverAssetUid?: string
  videoDurationMillis?: number
  errorCode?: string
  errorMessage?: string
  failureStage?: string
}

export interface ArkmeAiVideoListItem {
  jobId: string
  sessionId: string
  status: ArkmeAiVideoJobStatus
  stage: string
  progress: number
  title: string
  sourceStartedAtMillis: number
  selectedDurationMillis: number
  selectedSegmentCount: number
  retryable: boolean
  createdAtMillis: number
  updatedAtMillis: number
  coverAssetUid?: string
  videoAssetUid?: string
  videoDurationMillis?: number
  errorCode?: string
  errorMessage?: string
}

export interface ArkmeAiVideoListResult {
  items: ArkmeAiVideoListItem[]
  hasMore: boolean
  nextCursor?: string
}
