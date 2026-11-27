// AUTO-GENERATED from jotmo-openapi/internal/arrangementcap/models.go (1.0.0) — DO NOT EDIT MANUALLY.
// Limits: query.limit=1..50 (default 20), maxBatch=10, writeRate=15/min, bridgeCap=262144B, storageChunk=20 keys / 196608B.

export type ArrangementStatus = 'identified' | 'following' | 'completed' | 'deleted'
export type ArrangementReminderState = 'pending' | 'delivered' | 'cancelled' | 'disabled'
export type ArrangementWriteStatus = 'succeeded' | 'rejected'
export type ArrangementWriteRejectionReason = 'not_found' | 'state_changed' | 'version_changed'

export type MiniAppErrorCode =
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

export type MiniAppAISlot =
  | 'text.fast'
  | 'text.balanced'
  | 'text.reasoning'
  | 'embedding'
  | 'multimodal.understand'
  | 'image.gen'
  | 'speech.tts'
  | 'music.gen'
  | 'video.gen'

export type MiniAppEvidenceKind = 'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'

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
  /** 1..32 non-empty texts to embed. */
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

export interface CollectionDoc {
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

export interface CollectionUpsertItem {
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

export interface CollectionVectorSearchInput {
  collection: string
  query_text?: string
  query_vector_b64?: string
  tags?: string[]
  /** 1..50 matched documents. */
  limit?: number
  min_score?: number
}

export interface CollectionVectorSearchOutput {
  stored_schema_version: number
  latest_seq: number
  items: Array<{ doc: CollectionDoc; score: number }>
}

export type SemanticSearchSource = 'record' | 'recording' | 'chat'

export interface SemanticSearchInput {
  query: string
  sources: SemanticSearchSource[]
  /** 1..30 ranked hits. */
  limit?: number
  start_at?: number
  end_at?: number
  min_score?: number
}

export interface SemanticSearchOutput {
  items: Array<{
    source_type: SemanticSearchSource
    uid: string
    score: number
    snippet: string
    occurred_at?: number
    meta?: Record<string, unknown>
  }>
  backend: 'milvus_verified' | 'registry_recall' | string
}

export interface RecordingItem {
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

export interface CallItem {
  call_uid: string
  started_at: string
  duration_ms: number
  direction: string
  connection_state: string
  media_type: string
  result: string
  participants: Array<{ user_ref: string; display_name: string; role: string; connected: boolean; is_self: boolean }>
  participants_truncated: boolean
  transcript_state: string
  summary_state: string
  summary?: { text: string; source: string; truncated: boolean }
}

export interface ChatConversationItem {
  chat_session_uid: string
  kind: 'direct' | 'group' | string
  scopes: string[]
  display_name?: string
  participant_user_ref?: string
}

export interface ChatMessageSender {
  sender_kind: string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
}

export interface ChatMessageEvidence {
  sequence: number
  sender_index: number
  message_at: number
  record_state: string
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export interface ChatMessageExact {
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

export type PipelineRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'paused_budget'

export type PipelineTriggerMode = 'incremental' | 'backfill' | 'manual_backfill' | 'full' | 'schedule'

export interface PipelineRun {
  run_id: string
  user_id?: number
  installation_id?: string
  extension_id?: string
  pipeline_id: string
  mode: PipelineTriggerMode | string
  status: PipelineRunStatus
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

export type PipelineRunState = PipelineRun

export interface PipelineState {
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

export interface PipelineSummary {
  pipeline_id: string
  name?: string
  state: PipelineState
  latest_run?: PipelineRun
}

export interface ArrangementItem {
  arrangement_uid: string
  status: ArrangementStatus
  reminder_enabled: boolean
  version: number
  updated_at: number
  title?: string
  description?: string
  topic_uid?: string
  due_at?: number
  remind_at?: number
  reminder_state?: ArrangementReminderState
  created_at?: number
}

export interface ArrangementWriteResult {
  item_id: string
  status: ArrangementWriteStatus
  reason?: ArrangementWriteRejectionReason
  arrangement?: ArrangementItem
}

export interface QueryArrangementsInput {
  statuses?: ArrangementStatus[]
  arrangement_uids?: string[]
  topic_uid?: string
  record_uid?: string
  due_start_at?: number
  due_end_at?: number
  updated_start_at?: number
  updated_end_at?: number
  /** Page size: 1..50 (default 20). */
  limit?: number
  page_cursor?: string
}

export interface QueryArrangementsOutput {
  items: ArrangementItem[]
  has_more: boolean
  next_page_cursor?: string
}

export interface BatchGetArrangementsInput {
  /** 1..10 arrangement UIDs per call. */
  arrangement_uids: string[]
}

export interface BatchGetArrangementsOutput {
  items: Array<{ arrangement_uid: string; found: boolean; arrangement?: ArrangementItem }>
}

export interface CreateArrangementsInput {
  /** 1..10 items per batch; OpenAPI V1 requires per-item item_id and idempotency_key. */
  items: Array<{
    item_id: string
    idempotency_key: string
    title: string
    description?: string
    topic_uid?: string
    due_at?: number
  }>
}

export interface UpdateArrangementsInput {
  /** 1..10 items per batch (> 5 triggers native confirmation). */
  items: Array<{
    item_id: string
    arrangement_uid: string
    expected_version: number
    title?: string
    description?: string
    due_at?: number
  }>
}

export interface TransitionArrangementsInput {
  /** 1..10 items per batch (> 5 triggers native confirmation). */
  items: Array<{
    item_id: string
    arrangement_uid: string
    expected_status: ArrangementStatus
    target_status: ArrangementStatus
  }>
}

export interface DeleteArrangementsInput {
  /** 1..10 items per batch (ALWAYS triggers native confirmation). */
  items: Array<{
    item_id: string
    arrangement_uid: string
    expected_status: ArrangementStatus
  }>
}

export interface ArkmeThemeTokensV1 {
  schema: 'arkme.theme.v1'
  mode: 'light' | 'dark'
  scheme?: 'light' | 'dark'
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

export interface StorageMeta {
  stored_schema_version: number
  target_schema_version: number
  migration_required: boolean
  key_count: number
  bytes_used: number
  max_bytes: number
  max_keys: number
}

export interface ArkmeMiniAppSDK {
  ui: {
    toast(params: { message: string }): Promise<{ shown: boolean }>
    setTitle(params: { title: string }): Promise<{ title: string }>
    getTheme(): Promise<ArkmeThemeTokensV1>
    /** Zero-payload share: host shares fixed #miniapp card only. */
    shareMiniApp(): Promise<{ shared: boolean; extension_id: string }>
    /** Save or share a frontend-rendered PNG/JPEG data URL via native iOS sheet. */
    saveImage(params: { data_url: string; filename?: string }): Promise<{ saved: boolean }>
    /** Read-only host deep-link navigation to an original evidence entity. */
    openEvidence(params: { kind: MiniAppEvidenceKind; uid: string; sub_anchor?: string | Record<string, unknown> }): Promise<{ opened: boolean; kind: MiniAppEvidenceKind; uid: string; sub_anchor?: string | Record<string, unknown> }>
    close(): Promise<{ closed: boolean }>
  }
  ai: {
    /** Unified multi-slot AI completion (text slots require ai:complete; multimodal.understand / attachments require ai:multimodal). */
    complete(params: MiniAppAICompleteInput): Promise<MiniAppAICompleteOutput>
    /** Batch text embeddings via jotmo-emb (requires ai:embed; 1..32 texts, 1024 dims). */
    embed(params: MiniAppAIEmbedInput): Promise<MiniAppAIEmbedOutput>
  }
  storage: {
    get(params: { keys: string[] }): Promise<{ items: Record<string, string | null>; stored_schema_version?: number }>
    set(params: { items: Record<string, string> }): Promise<{ bytes_used: number; key_count: number; stored_schema_version?: number }>
    remove(params: { keys: string[] }): Promise<{ bytes_used: number; key_count: number }>
    listKeys(params?: { prefix?: string }): Promise<{ keys: string[]; key_count: number; bytes_used: number }>
    getMeta(): Promise<StorageMeta>
    commitMigration(params: { from_version: number; to_version: number }): Promise<{ committed: boolean; stored_schema_version: number }>
  }
  collection: {
    upsert(params: { items: CollectionUpsertItem[]; client_schema_version?: number; migration_token?: string }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number; results: Array<{ collection: string; doc_id: string; status: 'applied' | 'rejected'; reason?: string; version?: number; current_version?: number; seq?: number }> }>
    delete(params: { items: Array<{ collection: string; doc_id: string; expected_version?: number; idempotency_key?: string }>; client_schema_version?: number; migration_token?: string }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number; results: Array<{ collection: string; doc_id: string; status: 'applied' | 'rejected'; reason?: string; version?: number; seq?: number }> }>
    query(params: { collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string }): Promise<{ stored_schema_version: number; latest_seq: number; items: CollectionDoc[]; has_more: boolean; next_cursor?: string }>
    sync(params: { collection?: string; since_seq: number; limit?: number }): Promise<{ stored_schema_version: number; latest_seq: number; min_available_seq: number; items: CollectionDoc[]; has_more: boolean; full_resync_required: boolean }>
    resync(params: { collection: string; limit?: number; anchor_seq?: number }): Promise<{ items: CollectionDoc[]; latest_seq: number; stored_schema_version: number }>
    /** Namespace-isolated exact cosine similarity search over managed collection vectors (Track B). */
    vectorSearch(params: CollectionVectorSearchInput): Promise<CollectionVectorSearchOutput>
    beginMigration(params: { from_schema_version: number; to_schema_version: number }): Promise<{ migration_token: string; from_schema_version: number; to_schema_version: number; expires_at: number }>
    commitMigration(params: { migration_token: string }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number }>
    abortMigration(params: { migration_token: string }): Promise<{ aborted: boolean }>
  }
  media: {
    pickImage(): Promise<{ url: string; mime_type: string; width: number; height: number; byte_size: number }>
  }
  data: {
    arrangement: {
      query(params?: QueryArrangementsInput): Promise<QueryArrangementsOutput>
      batchGet(params: BatchGetArrangementsInput): Promise<BatchGetArrangementsOutput>
      create(params: CreateArrangementsInput): Promise<{ items: ArrangementWriteResult[] }>
      update(params: UpdateArrangementsInput): Promise<{ items: ArrangementWriteResult[] }>
      transition(params: TransitionArrangementsInput): Promise<{ items: ArrangementWriteResult[] }>
      delete(params: DeleteArrangementsInput): Promise<{ items: ArrangementWriteResult[] }>
    }
    topic: {
      list(params?: { limit?: number; page_cursor?: string }): Promise<{ items: Array<{ container: { kind: 'topic'; topic_uid: string }; parent_topic_uid?: string; title: string; display_path: string; created_at?: number }>; has_more: boolean; next_page_cursor?: string }>
      resolve(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ container: { kind: 'topic'; topic_uid: string }; title: string; display_path: string }>; has_more: boolean; next_page_cursor?: string }> }>
    }
    record: {
      query(params?: { limit?: number; page_cursor?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string }; order?: 'asc' | 'desc'; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number; container?: { kind: string; topic_uid?: string } }>; has_more: boolean; next_page_cursor?: string }>
      search(params: { query: string; limit?: number; page_cursor?: string; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record: { record_uid: string; state: string; title?: string; text_content?: string }; snippet: string }>; has_more: boolean; next_page_cursor?: string; refinement_required: boolean }>
      batchGet(params: { record_uids: string[] }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number }> }>
      create(params: { items: Array<{ item_id: string; idempotency_key: string; text_content: string; send_at: number; title?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string } }> }): Promise<{ items: Array<{ item_id: string; record_uid: string; container: { kind: string; topic_uid?: string } }> }>
    }
    person: {
      /** Read-only visible people resolution (requires person:read; returns display_name, user_ref, jotmo_id, relationships only — never phone/email PII). */
      resolve(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ user_ref: string; display_name: string; jotmo_id?: string; relationships: Array<'self' | 'contact' | 'private_chat' | 'shared_group'> }>; has_more: boolean; next_page_cursor?: string }> }>
    }
    semantic: {
      /** Track A multi-source semantic recall across authorized native personal sources (record:read / recording:read / chat:read). */
      search(params: SemanticSearchInput): Promise<SemanticSearchOutput>
    }
    recording: {
      query(params?: { order?: 'asc' | 'desc'; speaker_user_refs?: string[]; speaker_uids?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string }): Promise<{ items: RecordingItem[]; has_more: boolean; next_page_cursor?: string }>
      batchGet(params: { recording_uids: string[] }): Promise<{ items: Array<{ recording_uid: string; found: boolean; recording?: RecordingItem }> }>
      transcript(params: { recording_uid: string; limit?: number; page_cursor?: string; text_mode?: 'bounded' | 'full'; start_at?: number; end_at?: number }): Promise<{ recording_uid: string; found: boolean; transcript_state?: string; speakers: Array<{ kind: string; display_name: string; user_ref?: string }>; utterances: Array<{ start_offset_ms: number; end_offset_ms: number; speaker_index: number; text: string; truncated: boolean }>; has_more: boolean; next_page_cursor?: string }>
      summaries(params?: { kinds?: string[]; generation_states?: string[]; start_at?: number; end_at?: number; order?: 'asc' | 'desc'; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ summary_uid: string; kind: string; content_origin: string; generation_state: string; start_at: number; end_at: number; day_start_at: number; created_at: number; updated_at: number; model_display_name?: string }>; has_more: boolean; next_page_cursor?: string }>
      summaryRead(params: { summary_uid: string; limit?: number; page_cursor?: string }): Promise<{ summary_uid: string; found: boolean; content_state?: string; format?: string; text: string; text_start_offset: number; text_end_offset: number; text_total_length: number; has_more: boolean; next_page_cursor?: string }>
      resolveSpeakers(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ speaker_uid: string; display_name: string; user_ref?: string }>; has_more: boolean; next_page_cursor?: string }> }>
    }
    call: {
      query(params?: { start_at?: number; end_at?: number; directions?: string[]; connection_states?: string[]; media_types?: string[]; results?: string[]; chat_session_uids?: string[]; participant_user_refs?: string[]; limit?: number; page_cursor?: string }): Promise<{ items: CallItem[]; has_more: boolean; next_page_cursor?: string }>
      batchGet(params: { call_uids: string[] }): Promise<{ items: Array<{ call_uid: string; found: boolean; call?: CallItem }> }>
      transcript(params: { call_uid: string; limit?: number; page_cursor?: string }): Promise<{ call_uid: string; found: boolean; transcript_state?: string; speakers: Array<{ display_name: string; resolution: string; user_ref?: string }>; utterances: Array<{ start_ms: number; end_ms: number; speaker_index: number; text: string; truncated: boolean }>; has_more: boolean; next_page_cursor?: string }>
    }
    chat: {
      listConversations(params?: { scopes?: string[]; participant_user_ref?: string; limit?: number; page_cursor?: string }): Promise<{ items: ChatConversationItem[]; has_more: boolean; next_page_cursor?: string }>
      queryConversations(params: { scopes?: string[]; participant_user_ref?: string; last_message_from: number; last_message_before?: number; limit?: number; page_cursor?: string }): Promise<{ items: Array<ChatConversationItem & { last_message_at: number }>; has_more: boolean; next_page_cursor?: string }>
      resolveConversations(params: { items: Array<{ item_id: string; query: string; scopes?: string[]; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: ChatConversationItem[]; has_more: boolean; next_page_cursor?: string }> }>
      queryMessages(params: { chat_session_uids: string[]; sender_user_refs?: string[]; start_at: number; end_at: number; order: 'asc' | 'desc'; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; senders: ChatMessageSender[]; messages: ChatMessageEvidence[] }>; has_more: boolean; next_page_cursor?: string }>
      searchMessages(params: { keyword: string; chat_session_uids: string[]; sender_user_refs?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; sequence: number; sender_kind: string; sender_user_ref?: string; sender_bot_uid?: string; sender_name?: string; message_at: number; matched_fields: string[]; snippet: string }>; has_more: boolean; next_page_cursor?: string }>
      batchGetMessages(params: { items: Array<{ item_id: string; chat_session_uid: string; sequence: number }> }): Promise<{ items: Array<{ item_id: string; lookup_status: string; message?: ChatMessageExact }> }>
      readContext(params: { chat_session_uid: string; sequences: number[]; snapshot_at?: number }): Promise<{ chat_session_uid: string; senders: ChatMessageSender[]; messages: ChatMessageEvidence[]; anchor_sequences: number[] }>
      listMembers(params: { chat_session_uid: string; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ user_ref: string; display_name?: string; role: string; joined_at: number }>; has_more: boolean; next_page_cursor?: string }>
      listMessageSources(params?: { page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; kind: string; accessible: boolean; version: string; last_sequence: number }>; has_more: boolean; next_page_cursor?: string }>
      readMessageChanges(params: { chat_session_uid: string; checkpoint?: string; limit?: number; tail_only?: boolean }): Promise<{ state: string; mode: string; items: Array<{ sequence: number; revision: number; state: string; reasons: string[] }>; has_more: boolean; checkpoint?: string }>
      readMessageContent(params: { chat_session_uid: string; sequence: number; revision?: string; part?: string; offset?: number; limit?: number }): Promise<{ chat_session_uid: string; sequence: number; revision?: string; text?: string; offset?: number; next_offset?: number; total_runes?: number; has_more?: boolean }>
    }
  }
  pipeline: {
    list(): Promise<{ pipelines: PipelineSummary[] }>
    trigger(params: { pipeline_id: string; mode?: PipelineTriggerMode; range_days?: number; reset_watermark?: boolean; async?: true; idempotency_key?: string }): Promise<{ run: PipelineRun }>
    cancel(params: { pipeline_id?: string; run_id?: string }): Promise<{ run: PipelineRun }>
    getStatus(params?: { pipeline_id?: string; run_id?: string; limit?: number }): Promise<{ run?: PipelineRun; state?: PipelineState; runs?: PipelineRun[] }>
  }
  onEvent(event: 'data.changed' | 'theme.changed' | 'storage.migration_required' | 'lifecycle.foreground' | 'lifecycle.background' | 'ai.stream.chunk' | 'pipeline.progress', listener: (payload: unknown) => void): () => void
}
