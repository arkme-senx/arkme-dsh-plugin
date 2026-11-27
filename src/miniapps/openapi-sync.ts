import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// Bundled as a JSON module (inlined by tsdown) so the packaged plugin never reads the
// snapshot from disk at runtime.
import snapshotJson from './openapi-v1-arrangement.snapshot.json' with { type: 'json' }

export interface OpenAPIOperationSnapshot {
  bridge_method: string
  operation_id: string
  delegate_path: string
  scope: string
  requires_confirm: 'never' | 'gt_5_items' | 'always'
  /** Go struct in jotmo-openapi/internal/arrangementcap/models.go holding the request body. */
  input_go_struct: string
  /** Go struct for each element of `items` (write operations only). */
  item_go_struct?: string
  input_fields: string[]
  input_required_fields: string[]
  item_required_fields?: string[]
  item_optional_fields?: string[]
  output_fields: string[]
}

export interface OpenAPIArrangementV1Snapshot {
  source: string
  version: string
  /** jotmo-openapi commit the field tables were last synced from. */
  source_commit: string
  entity_id_field: string
  statuses: string[]
  reminder_states: string[]
  write_statuses: string[]
  write_rejection_reasons: string[]
  arrangement_fields: { go_struct: string; required: string[]; optional: string[] }
  limits: {
    query_limit_min: number
    query_limit_max: number
    query_limit_default: number
    max_batch_items: number
    batch_confirm_threshold: number
    write_rate_per_minute: number
    bridge_max_payload_bytes: number
    storage_max_batch_keys: number
    storage_max_batch_bytes: number
    storage_max_value_bytes: number
    storage_max_total_bytes: number
    storage_max_keys: number
  }
  operations: OpenAPIOperationSnapshot[]
}

export const OPENAPI_V1_SNAPSHOT_FILENAME = 'openapi-v1-arrangement.snapshot.json'
export const SDK_TYPES_FILENAME = 'sdk-types.generated.d.ts'

/** Source-tree path of the checked-in `.d.ts` (dev/test only; resolved lazily, never at bundle load). */
export function resolveCheckedInSDKTypesPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), SDK_TYPES_FILENAME)
}

/** Returns the bundled snapshot, or parses an explicit snapshot file (tests / sync tooling). */
export function loadOpenAPIV1ArrangementSnapshot(snapshotPath?: string): OpenAPIArrangementV1Snapshot {
  if (snapshotPath === undefined) return snapshotJson as unknown as OpenAPIArrangementV1Snapshot
  return JSON.parse(readFileSync(snapshotPath, 'utf8')) as OpenAPIArrangementV1Snapshot
}

const snapshot = loadOpenAPIV1ArrangementSnapshot()


/**
 * Authoritative projection loaded directly from `openapi-v1-arrangement.snapshot.json`
 * (synced with `jotmo-openapi/internal/arrangementcap/models.go` + OpenSpec c20261123).
 */
export const ARRANGEMENT_OPENAPI_V1_CONTRACT = {
  source: snapshot.source,
  version: snapshot.version,
  entityIdField: snapshot.entity_id_field,
  statusValues: snapshot.statuses,
  reminderStateValues: snapshot.reminder_states,
  writeStatuses: snapshot.write_statuses,
  writeRejectionReasons: snapshot.write_rejection_reasons,
  limits: {
    queryLimitMin: snapshot.limits.query_limit_min,
    queryLimitMax: snapshot.limits.query_limit_max,
    queryLimitDefault: snapshot.limits.query_limit_default,
    maxBatchItems: snapshot.limits.max_batch_items,
    batchConfirmThreshold: snapshot.limits.batch_confirm_threshold,
    writeRatePerMinute: snapshot.limits.write_rate_per_minute,
    bridgeMaxPayloadBytes: snapshot.limits.bridge_max_payload_bytes,
    storageMaxBatchKeys: snapshot.limits.storage_max_batch_keys,
    storageMaxBatchBytes: snapshot.limits.storage_max_batch_bytes,
    storageMaxValueBytes: snapshot.limits.storage_max_value_bytes,
    storageMaxTotalBytes: snapshot.limits.storage_max_total_bytes,
    storageMaxKeys: snapshot.limits.storage_max_keys,
  },
  operations: snapshot.operations.map((op) => ({
    bridgeMethod: op.bridge_method,
    operationId: op.operation_id,
    delegatePath: op.delegate_path,
    scope: op.scope,
    requiresConfirm: op.requires_confirm,
  })),
} as const

/** TypeScript type for every OpenAPI V1 field name that may appear in a snapshot field table. */
const FIELD_TS_TYPES: Readonly<Record<string, string>> = {
  arrangement_uid: 'string',
  arrangement_uids: 'string[]',
  item_id: 'string',
  idempotency_key: 'string',
  title: 'string',
  description: 'string',
  status: 'ArrangementStatus',
  statuses: 'ArrangementStatus[]',
  expected_status: 'ArrangementStatus',
  target_status: 'ArrangementStatus',
  topic_uid: 'string',
  record_uid: 'string',
  due_at: 'number',
  remind_at: 'number',
  reminder_enabled: 'boolean',
  reminder_state: 'ArrangementReminderState',
  version: 'number',
  expected_version: 'number',
  created_at: 'number',
  updated_at: 'number',
  due_start_at: 'number',
  due_end_at: 'number',
  updated_start_at: 'number',
  updated_end_at: 'number',
  limit: 'number',
  page_cursor: 'string',
}

function fieldTSType(field: string): string {
  const tsType = FIELD_TS_TYPES[field]
  if (tsType === undefined) {
    throw new Error(`openapi-sync: OpenAPI V1 field "${field}" has no TypeScript mapping; extend FIELD_TS_TYPES`)
  }
  return tsType
}

function renderFieldLines(
  required: readonly string[],
  optional: readonly string[],
  indent: string,
  docs: Readonly<Record<string, string>> = {},
): string {
  const out: string[] = []
  const push = (field: string, isOptional: boolean): void => {
    const doc = docs[field]
    if (doc !== undefined) out.push(`${indent}/** ${doc} */`)
    out.push(`${indent}${field}${isOptional ? '?' : ''}: ${fieldTSType(field)}`)
  }
  for (const field of required) push(field, false)
  for (const field of optional) push(field, true)
  return out.join('\n')
}

function inputInterfaceName(operationId: string): string {
  return `${operationId.charAt(0).toUpperCase()}${operationId.slice(1)}Input`
}

function itemsDoc(op: OpenAPIOperationSnapshot, snap: OpenAPIArrangementV1Snapshot): string {
  const lim = snap.limits
  if (op.operation_id === 'createArrangements') {
    return `1..${lim.max_batch_items} items per batch; OpenAPI V1 requires per-item item_id and idempotency_key.`
  }
  if (op.requires_confirm === 'always') return `1..${lim.max_batch_items} items per batch (ALWAYS triggers native confirmation).`
  if (op.requires_confirm === 'gt_5_items') {
    return `1..${lim.max_batch_items} items per batch (> ${lim.batch_confirm_threshold} triggers native confirmation).`
  }
  return `1..${lim.max_batch_items} items per batch.`
}

/** Output shapes keyed by operation (emitted right after the matching input interface). */
const OPERATION_OUTPUT_DTS: Readonly<Record<string, string>> = {
  queryArrangements: `export interface QueryArrangementsOutput {
  items: ArrangementItem[]
  has_more: boolean
  next_page_cursor?: string
}`,
  batchGetArrangements: `export interface BatchGetArrangementsOutput {
  items: Array<{ arrangement_uid: string; found: boolean; arrangement?: ArrangementItem }>
}`,
}

/** Renders ArrangementItem plus every operation input interface from the snapshot field tables. */
export function renderArrangementInterfacesDTS(snap: OpenAPIArrangementV1Snapshot): string {
  const lim = snap.limits
  const blocks: string[] = []
  blocks.push(`export interface ArrangementItem {
${renderFieldLines(snap.arrangement_fields.required, snap.arrangement_fields.optional, '  ')}
}`)
  blocks.push(`export interface ArrangementWriteResult {
  item_id: string
  status: ArrangementWriteStatus
  reason?: ArrangementWriteRejectionReason
  arrangement?: ArrangementItem
}`)
  for (const op of snap.operations) {
    const name = inputInterfaceName(op.operation_id)
    if (op.item_go_struct !== undefined) {
      if (op.input_fields.length !== 1 || op.input_fields[0] !== 'items') {
        throw new Error(`openapi-sync: ${op.operation_id} has item fields but input_fields is not ["items"]`)
      }
      blocks.push(`export interface ${name} {
  /** ${itemsDoc(op, snap)} */
  items: Array<{
${renderFieldLines(op.item_required_fields ?? [], op.item_optional_fields ?? [], '    ')}
  }>
}`)
    } else {
      const required = op.input_required_fields
      const optional = op.input_fields.filter((f) => !required.includes(f))
      const docs: Record<string, string> = op.operation_id === 'batchGetArrangements'
        ? { arrangement_uids: `1..${lim.max_batch_items} arrangement UIDs per call.` }
        : { limit: `Page size: ${lim.query_limit_min}..${lim.query_limit_max} (default ${lim.query_limit_default}).` }
      blocks.push(`export interface ${name} {
${renderFieldLines(required, optional, '  ', docs)}
}`)
    }
    const output = OPERATION_OUTPUT_DTS[op.operation_id]
    if (output !== undefined) blocks.push(output)
  }
  return blocks.join('\n\n')
}


/**
 * Generates deterministic TypeScript declarations for `@arkme/miniapp-sdk`
 * directly from the committed `openapi-v1-arrangement.snapshot.json` (`T-P1-13`).
 */
export function generateMiniAppSDKTypesDTS(snap: OpenAPIArrangementV1Snapshot = snapshot): string {
  const lim = snap.limits
  const statuses = snap.statuses.map((s) => `'${s}'`).join(' | ')
  const reminderStates = snap.reminder_states.map((s) => `'${s}'`).join(' | ')
  const writeStatuses = snap.write_statuses.map((s) => `'${s}'`).join(' | ')
  const rejectReasons = snap.write_rejection_reasons.map((s) => `'${s}'`).join(' | ')

  return `// AUTO-GENERATED from ${snap.source} (${snap.version}) — DO NOT EDIT MANUALLY.
// Limits: query.limit=${lim.query_limit_min}..${lim.query_limit_max} (default ${lim.query_limit_default}), maxBatch=${lim.max_batch_items}, writeRate=${lim.write_rate_per_minute}/min, bridgeCap=${lim.bridge_max_payload_bytes}B, storageChunk=${lim.storage_max_batch_keys} keys / ${lim.storage_max_batch_bytes}B.

export type ArrangementStatus = ${statuses}
export type ArrangementReminderState = ${reminderStates}
export type ArrangementWriteStatus = ${writeStatuses}
export type ArrangementWriteRejectionReason = ${rejectReasons}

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

${renderArrangementInterfacesDTS(snap)}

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
`
}

export function verifyMiniAppSDKTypesUpToDate(actualContent?: string): { ok: boolean; expected: string } {
  const actual = actualContent ?? readFileSync(resolveCheckedInSDKTypesPath(), 'utf8')
  const expected = generateMiniAppSDKTypesDTS()
  return { ok: actual.trim() === expected.trim(), expected }
}
