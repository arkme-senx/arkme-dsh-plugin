// PARITY_SPEC: docs/feature-parity/miniapp-ai-pipelines-v2.md (跨端对齐必读：Stage 4 SDK、静态校验与桌面预览授权契约)
export const ARKME_MINIAPP_FORMAT = 'arkme-miniapp' as const
export const ARKME_MINIAPP_FORMAT_VERSION = 1 as const
export const ARKME_MINIAPP_FORMAT_VERSION_V2 = 2 as const
export const ARKME_MINIAPP_SUPPORTED_FORMAT_VERSIONS = [1, 2] as const
export type MiniAppFormatVersion = (typeof ARKME_MINIAPP_SUPPORTED_FORMAT_VERSIONS)[number]
export const ARKME_MINIAPP_SCHEME = 'arkme-mp' as const

export const ARKME_MINIAPP_LIMITS = {
  maxArchiveBytes: 2 * 1024 * 1024,
  maxExtractedBytes: 6 * 1024 * 1024,
  maxExtractedFiles: 200,
  maxPermissions: 24,
  maxStorageBytesPerApp: 1 * 1024 * 1024,
  maxStorageKeysPerApp: 500,
  maxStorageValueBytes: 64 * 1024,
  maxStorageBatchKeys: 20,
  maxStorageBatchPayloadBytes: 192 * 1024,
  maxBridgePayloadBytes: 256 * 1024,
  maxQueryPageSize: 50,
  defaultQueryPageSize: 20,
  maxWriteBatchItems: 10,
  batchUpdateConfirmThreshold: 5,
  readRatePerMinute: 60,
  writeRatePerMinute: 15,
  aiRatePerMinute: 20,
  migrationClientTimeoutMs: 5_000,
  migrationServerStagingTtlMs: 30_000,
  // Stage 4 (MiniApp 2.0) limits
  maxPipelines: 4,
  maxPipelineSteps: 8,
  maxPipelineTriggers: 3,
  maxPipelinePromptChars: 8_000,
  minPipelineDebounceMinutes: 5,
  maxPipelineDebounceMinutes: 120,
  defaultPipelineDebounceMinutes: 15,
  defaultPipelineDailyCallCap: 100,
  maxPipelineDailyCallCap: 500,
  maxVectorTextChars: 2_000,
  maxVectorSearchLimit: 50,
  maxEmbedTexts: 32,
  maxSemanticSearchLimit: 30,
  maxAllowedChatSessionUids: 200,
} as const

export const ARKME_MINIAPP_ALLOWED_EXTENSIONS = new Set([
  'html',
  'js',
  'mjs',
  'css',
  'json',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'svg',
])

export type MiniAppPermissionScope =
  | 'arrangement:read'
  | 'arrangement:write'
  | 'arrangement:delete'
  | 'storage:private'
  | 'media:pick'
  | 'media:camera'
  | 'media:microphone'
  | 'ai:complete'
  | 'ai:embed'
  | 'ai:multimodal'
  | 'ai:media_gen'
  | 'pipeline:run'
  | 'topic:read'
  | 'record:read'
  | 'record:write'
  | 'quick_note:read'
  | 'quick_note:write'
  | 'person:read'
  | 'recording:read'
  | 'call:read'
  | 'chat:read'

export type MiniAppChatPermissionRange = 'selected_chats' | 'direct_only' | 'group_only' | 'all'

export type MiniAppPermissionRange =
  | 'created_by_app'
  | 'topics'
  | 'all'
  | 'selected_chats'
  | 'direct_only'
  | 'group_only'

export const ARKME_MINIAPP_AI_SLOTS = [
  'text.fast',
  'text.balanced',
  'text.reasoning',
  'embedding',
  'multimodal.understand',
  'image.gen',
  'speech.tts',
  'music.gen',
  'video.gen',
] as const

export type MiniAppAISlot = (typeof ARKME_MINIAPP_AI_SLOTS)[number]

export interface MiniAppAIDecl {
  required_slots?: MiniAppAISlot[]
  optional_slots?: MiniAppAISlot[]
}

export type MiniAppPipelineTriggerType = 'manual_backfill' | 'on_data_change' | 'schedule'

export const ARKME_MINIAPP_PIPELINE_STEP_KINDS = [
  'fetch_source',
  'semantic_recall',
  'llm_extract',
  'llm_reduce',
  'collection_write',
  'notify',
] as const

export type MiniAppPipelineStepKind = (typeof ARKME_MINIAPP_PIPELINE_STEP_KINDS)[number]

export interface MiniAppPipelineScheduleDecl {
  cron: string
  timezone?: string
}

export interface MiniAppPipelineTriggerDecl {
  type: MiniAppPipelineTriggerType
  sources?: string[]
  debounce_minutes?: number
  cron?: string
  timezone?: string
  schedule?: MiniAppPipelineScheduleDecl
  default_lookback_days?: number
  default_range_days?: number
  max_lookback_days?: number
}

export interface MiniAppPipelineStepDecl {
  id: string
  kind: MiniAppPipelineStepKind
  depends_on?: string[]
  when?: string
  input?: string
  for_each?: string
  sources?: string[]
  slot?: MiniAppAISlot
  system_prompt?: string
  user_prompt_template?: string
  response_format?: 'text' | 'json_object' | 'json_schema'
  response_schema?: Record<string, unknown>
  max_tokens?: number
  temperature?: number
  collection?: string
  mode?: string
  query?: string
  query_template?: string
  limit?: number
  top_k?: number
  min_score?: number
  lookback_days?: number
  batch_size?: number
  tags?: string[]
  doc_id_template?: string
  sort_key_template?: string
  summary_template?: string
  vector_text_template?: string
  title_template?: string
  body_template?: string
  params?: Record<string, unknown>
  config?: Record<string, unknown>
}

export interface MiniAppPipelineDecl {
  id: string
  name: string
  description?: string
  triggers: MiniAppPipelineTriggerDecl[]
  steps: MiniAppPipelineStepDecl[]
}

export interface MiniAppPipelineSetting {
  enabled: boolean
  daily_call_cap?: number
}

export interface MiniAppPermissionDeclaration {
  scope: MiniAppPermissionScope
  required: boolean
  default_range?: MiniAppPermissionRange
  reason: string
}

export interface MiniAppPermissionGrant {
  scope: MiniAppPermissionScope
  range: MiniAppPermissionRange
  allowed_topic_uids?: string[]
  allowed_chat_session_uids?: string[]
}

export interface MiniAppInstallationGrant {
  installation_id: string
  extension_id: string
  version: string
  web_sha256: string
  grants: MiniAppPermissionGrant[]
  model_overrides?: Record<string, string>
  pipeline_settings?: Record<string, MiniAppPipelineSetting>
}

export interface MiniAppPageDeclaration {
  path: string
  title: string
}

/**
 * Manifest for `arkme-miniapp` (supports format_version 1 and 2).
 * Deliberately omits `id`: authoritative `extension_id` is allocated by
 * `jotmo-extension-publish` (lowercase RFC 1123 hostname characters only).
 */
export interface MiniAppManifestV0 {
  format: typeof ARKME_MINIAPP_FORMAT
  format_version: MiniAppFormatVersion
  name: string
  version: string
  min_bridge_version: string
  description: string
  entry: 'index.html'
  icon: string
  pages?: MiniAppPageDeclaration[]
  display?: {
    theme?: 'auto' | 'light' | 'dark'
    navigation_title?: string
  }
  storage?: {
    schema_version: number
  }
  ai?: MiniAppAIDecl
  pipelines?: MiniAppPipelineDecl[]
  permissions: MiniAppPermissionDeclaration[]
  allowed_external_urls: []
}

export type MiniAppManifest = MiniAppManifestV0

export type MiniAppBridgeErrorCode =
  | 'duplicate_request'
  | 'rate_limited'
  | 'forbidden'
  | 'method_not_found'
  | 'handler_error'
  | 'payload_too_large'
  | 'owner_invalidated'
  | 'offline'
  | 'permission_denied'
  | 'invalid_request'
  | 'upstream_unavailable'
  | 'confirmation_rejected'
  | 'user_cancelled'
  | 'version_conflict'
  | 'quota_exceeded'
  | 'storage_schema_outdated'
  | 'ai_budget_exceeded'
  | 'ai_slot_unconfigured'
  | 'pipeline_busy'
  | 'pipeline_paused'
  | 'migration_timeout'
  | 'app_revoked'
  | 'bridge_unsupported'

export interface MiniAppBridgeRequestEnvelope {
  v: 1
  type: 'request' | 'ready'
  id?: string
  source: 'web'
  target?: 'host'
  method?: string
  params?: Record<string, unknown>
}

export interface MiniAppBridgeResponseEnvelope<T = unknown> {
  v: 1
  type: 'response' | 'capabilities' | 'event'
  id?: string
  source: 'host'
  target: 'web'
  /** Set on `response` and `capabilities` envelopes. */
  method?: string
  /** Set on `capabilities` envelopes (and legacy mock events). */
  params?: T
  /** Canonical event name on `event` envelopes (`data.changed`, `theme.changed`, `storage.migration_required`, `lifecycle.*`, `ai.stream.chunk`, `pipeline.progress`). */
  event?: string
  /** Canonical event payload on `event` envelopes. */
  payload?: T
  result?: {
    ok: boolean
    data: T | null
    error: { code: MiniAppBridgeErrorCode; message: string } | null
    meta: Record<string, unknown>
  }
}

export type MiniAppArrangementStatus = 'identified' | 'following' | 'completed' | 'deleted'
export type MiniAppReminderState = 'pending' | 'delivered' | 'cancelled' | 'disabled'

/** Exact projection aligned with `jotmo-openapi/internal/arrangementcap/models.go`. */
export interface MiniAppArrangementItem {
  arrangement_uid: string
  version: number
  title?: string
  description?: string
  status: MiniAppArrangementStatus
  topic_uid?: string
  due_at?: number
  remind_at?: number
  reminder_enabled: boolean
  reminder_state?: MiniAppReminderState
  source_app?: string
  created_at?: number
  updated_at: number
}

export interface MiniAppThemeTokensV1 {
  schema: 'arkme.theme.v1'
  mode: 'light' | 'dark'
  page: string
  surface: string
  primary_text: string
  secondary_text: string
  tertiary_text: string
  chip: string
  border: string
  accent: string
  corner_radius: number
}

export interface MiniAppStorageMigrationState {
  stored_schema_version: number
  target_schema_version: number
  migration_required: boolean
  migration_timeout_ms: number
}

export type MiniAppEvidenceKind = 'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'

export interface MiniAppOpenEvidenceInput {
  kind: MiniAppEvidenceKind
  uid: string
  sub_anchor?: string | Record<string, unknown>
}

export interface MiniAppOpenEvidenceOutput {
  opened: boolean
  kind: MiniAppEvidenceKind
  uid: string
  sub_anchor?: string | Record<string, unknown>
  preview_mode?: string
}

export interface MiniAppAIAttachment {
  type?: 'image' | 'audio'
  data_url?: string
  asset_ref?: string
  mime_type?: string
}

export interface MiniAppAICompleteInput {
  slot?: MiniAppAISlot
  system?: string
  prompt?: string
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  max_tokens?: number
  temperature?: number
  response_format?: 'text' | 'json_object' | 'json_schema'
  response_schema?: Record<string, unknown>
  stream?: boolean
  attachments?: MiniAppAIAttachment[]
}

export interface MiniAppAICompleteOutput {
  request_id?: string
  slot?: MiniAppAISlot
  route?: string
  route_source?: string
  billing_source?: string
  content: string
  parsed_json?: unknown
  model: string
  finish_reason?: string
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

export interface MiniAppAIEmbedInput {
  texts: string[]
  encoding?: 'float32' | 'base64_f32'
  slot?: 'embedding'
}

export interface MiniAppAIEmbedOutput {
  request_id?: string
  model: string
  dimensions: number
  encoding: 'float32' | 'base64_f32'
  vectors?: number[][]
  vectors_b64?: string[]
}

export interface MiniAppCollectionDoc {
  collection: string
  doc_id: string
  version: number
  seq: number
  sort_key?: string
  tags?: string[]
  summary?: string
  ref_topic_uid?: string
  ref_arrangement_uid?: string
  payload?: Record<string, unknown>
  vector_hash?: string
  deleted: boolean
  created_at?: number
  updated_at: number
}

export interface MiniAppCollectionUpsertItem {
  collection: string
  doc_id: string
  expected_version?: number
  idempotency_key?: string
  sort_key?: string
  tags?: string[]
  summary?: string
  ref_topic_uid?: string
  ref_arrangement_uid?: string
  payload: Record<string, unknown>
  /** Optional text (<= 2,000 chars) indexed into managed 1024-dim vector storage. */
  vector_text?: string
}

export interface MiniAppCollectionVectorSearchInput {
  collection: string
  query_text?: string
  query_vector_b64?: string
  tags?: string[]
  limit?: number
  min_score?: number
}

export interface MiniAppCollectionVectorHit {
  doc: MiniAppCollectionDoc
  score: number
}

export interface MiniAppCollectionVectorSearchOutput {
  stored_schema_version: number
  latest_seq: number
  items: MiniAppCollectionVectorHit[]
}

export interface MiniAppCollectionWriteItemResult {
  collection: string
  doc_id: string
  status: 'applied' | 'rejected'
  reason?: string
  version?: number
  current_version?: number
  seq?: number
  idempotent_replay?: boolean
}

export interface MiniAppCollectionWriteOutput {
  stored_schema_version: number
  latest_seq: number
  doc_count: number
  total_bytes: number
  results: MiniAppCollectionWriteItemResult[]
}

export interface MiniAppCollectionQueryOutput {
  stored_schema_version: number
  latest_seq: number
  items: MiniAppCollectionDoc[]
  has_more: boolean
  next_cursor?: string
}

export interface MiniAppCollectionSyncOutput {
  stored_schema_version: number
  latest_seq: number
  min_available_seq: number
  items: MiniAppCollectionDoc[]
  has_more: boolean
  full_resync_required: boolean
}

export interface MiniAppCollectionMigrationBeginOutput {
  migration_token: string
  from_schema_version: number
  to_schema_version: number
  expires_at: number
}

export interface MiniAppCollectionMigrationCommitOutput {
  stored_schema_version: number
  latest_seq: number
  doc_count: number
  total_bytes: number
}

export type MiniAppSemanticSource = 'record' | 'recording' | 'chat'

export interface MiniAppSemanticSearchInput {
  query: string
  sources: MiniAppSemanticSource[]
  limit?: number
  start_at?: number
  end_at?: number
  min_score?: number
}

export interface MiniAppSemanticSearchItem {
  source_type: MiniAppSemanticSource
  uid: string
  score: number
  snippet: string
  occurred_at?: number
  meta?: Record<string, unknown>
}

export interface MiniAppSemanticSearchOutput {
  items: MiniAppSemanticSearchItem[]
  backend: 'milvus_verified' | 'registry_recall' | string
}

export interface MiniAppRecordingItem {
  recording_uid: string
  name?: string
  start_at: number
  end_at?: number
  duration_ms: number
  source: string
  ingest_origin: string
  sealed: boolean
  transcript_state: string
  version: number
}

export interface MiniAppRecordingQueryOutput {
  items: MiniAppRecordingItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppRecordingBatchGetOutput {
  items: Array<{ recording_uid: string; found: boolean; recording?: MiniAppRecordingItem }>
}

export interface MiniAppRecordingTranscriptOutput {
  recording_uid: string
  found: boolean
  transcript_state?: string
  speakers: Array<{ kind: string; display_name: string; user_ref?: string }>
  utterances: Array<{
    start_offset_ms: number
    end_offset_ms: number
    speaker_index: number
    text: string
    truncated: boolean
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppRecordingSummaryItem {
  summary_uid: string
  kind: string
  content_origin: string
  generation_state: string
  start_at: number
  end_at: number
  day_start_at: number
  created_at: number
  updated_at: number
  model_display_name?: string
}

export interface MiniAppRecordingSummariesOutput {
  items: MiniAppRecordingSummaryItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppRecordingSummaryReadOutput {
  summary_uid: string
  found: boolean
  summary?: MiniAppRecordingSummaryItem
  content_state?: string
  format?: string
  text: string
  text_start_offset: number
  text_end_offset: number
  text_total_length: number
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppRecordingResolveSpeakersOutput {
  items: Array<{
    item_id: string
    candidates: Array<{ speaker_uid: string; display_name: string; user_ref?: string }>
    has_more: boolean
    next_page_cursor?: string
  }>
}

export interface MiniAppCallItem {
  call_uid: string
  started_at: string
  duration_ms: number
  direction: string
  connection_state: string
  media_type: string
  result: string
  participants: Array<{
    user_ref: string
    display_name: string
    role: string
    connected: boolean
    is_self: boolean
  }>
  participants_truncated: boolean
  transcript_state: string
  summary_state: string
  summary?: { text: string; source: string; truncated: boolean }
}

export interface MiniAppCallQueryOutput {
  items: MiniAppCallItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppCallBatchGetOutput {
  items: Array<{ call_uid: string; found: boolean; call?: MiniAppCallItem }>
}

export interface MiniAppCallTranscriptOutput {
  call_uid: string
  found: boolean
  transcript_state?: string
  speakers: Array<{ display_name: string; resolution: string; user_ref?: string }>
  utterances: Array<{
    start_ms: number
    end_ms: number
    speaker_index: number
    text: string
    truncated: boolean
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatConversationItem {
  chat_session_uid: string
  kind: 'direct' | 'group' | string
  scopes: string[]
  display_name?: string
  participant_user_ref?: string
}

export interface MiniAppChatActiveConversationItem extends MiniAppChatConversationItem {
  last_message_at: number
}

export interface MiniAppChatMessageSender {
  sender_kind: string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
}

export interface MiniAppChatMessageEvidence {
  sequence: number
  sender_index: number
  message_at: number
  record_state: string
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export interface MiniAppChatMessageExact {
  chat_session_uid: string
  sequence: number
  sender_kind: string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
  message_at: number
  record_state: string
  record_uid?: string
  record_version?: number
  mutable?: boolean
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export interface MiniAppChatListConversationsOutput {
  items: MiniAppChatConversationItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatQueryConversationsOutput {
  items: MiniAppChatActiveConversationItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatResolveConversationsOutput {
  items: Array<{
    item_id: string
    candidates: MiniAppChatConversationItem[]
    has_more: boolean
    next_page_cursor?: string
  }>
}

export interface MiniAppChatQueryMessagesOutput {
  items: Array<{
    chat_session_uid: string
    senders: MiniAppChatMessageSender[]
    messages: MiniAppChatMessageEvidence[]
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatSearchMessagesOutput {
  items: Array<{
    chat_session_uid: string
    sequence: number
    sender_kind: string
    sender_user_ref?: string
    sender_bot_uid?: string
    sender_name?: string
    message_at: number
    matched_fields: string[]
    snippet: string
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatBatchGetMessagesOutput {
  items: Array<{
    item_id: string
    lookup_status: string
    message?: MiniAppChatMessageExact
  }>
}

export interface MiniAppChatReadContextOutput {
  chat_session_uid: string
  senders: MiniAppChatMessageSender[]
  messages: MiniAppChatMessageEvidence[]
  anchor_sequences: number[]
}

export interface MiniAppChatListMembersOutput {
  items: Array<{
    user_ref: string
    display_name?: string
    role: string
    joined_at: number
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatListMessageSourcesOutput {
  items: Array<{
    chat_session_uid: string
    kind: string
    accessible: boolean
    version: string
    last_sequence: number
  }>
  has_more: boolean
  next_page_cursor?: string
}

export interface MiniAppChatReadMessageChangesOutput {
  state: string
  mode: string
  items: Array<{
    sequence: number
    revision: number
    state: string
    reasons: string[]
  }>
  has_more: boolean
  checkpoint?: string
}

export interface MiniAppChatReadMessageContentOutput {
  chat_session_uid: string
  sequence: number
  revision?: string
  text: string
  offset: number
  next_offset: number
  total_runes: number
  has_more: boolean
}

export type MiniAppPipelineRunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'paused_budget'

export type MiniAppPipelineTriggerMode =
  | 'incremental'
  | 'backfill'
  | 'manual_backfill'
  | 'full'
  | 'schedule'

export interface MiniAppPipelineTriggerInput {
  pipeline_id: string
  mode?: MiniAppPipelineTriggerMode
  range_days?: number
  reset_watermark?: boolean
  async?: true
  idempotency_key?: string
}

export interface MiniAppPipelineRun {
  run_id: string
  user_id?: number
  installation_id?: string
  extension_id?: string
  pipeline_id: string
  mode: MiniAppPipelineTriggerMode | string
  status: MiniAppPipelineRunStatus
  progress_pct: number
  processed_items: number
  total_items: number
  llm_calls: number
  new_docs_count: number
  range_days?: number
  idempotency_key?: string
  cancel_requested?: boolean
  has_more_backlog?: boolean
  backlog_deferred_until_ms?: number
  error_code?: string
  error_message?: string
  started_at: number
  finished_at?: number
  updated_at: number
}

/** Backwards-compatible alias for `MiniAppPipelineRun`. */
export type MiniAppPipelineRunState = MiniAppPipelineRun

export interface MiniAppPipelineState {
  user_id?: number
  installation_id?: string
  extension_id?: string
  pipeline_id: string
  enabled: boolean
  daily_call_cap: number
  daily_calls_used: number
  daily_bucket_utc: string
  notify_bucket_utc?: string
  notify_count_today?: number
  consecutive_failures: number
  paused_reason?: string
  watermarks?: Record<string, Record<string, unknown>>
  lease_id?: string
  lease_expires_at?: number
  lease_epoch?: number
  timezone?: string
  timezone_source?: string
  last_run_id?: string
  last_run_status?: string
  last_run_at?: number
  next_schedule_at?: number
  has_backlog?: boolean
  backlog_next_wake_at?: number
  total_docs_written: number
  version: number
  updated_at: number
}

export interface MiniAppPipelineSummary {
  pipeline_id: string
  name?: string
  state: MiniAppPipelineState
  latest_run?: MiniAppPipelineRun
}

export interface MiniAppPipelineListOutput {
  pipelines: MiniAppPipelineSummary[]
}

export interface MiniAppPipelineTriggerOutput {
  run: MiniAppPipelineRun
}

export interface MiniAppPipelineCancelOutput {
  run: MiniAppPipelineRun
}

export interface MiniAppPipelineStatusOutput {
  run?: MiniAppPipelineRun
  state?: MiniAppPipelineState
  runs?: MiniAppPipelineRun[]
}
