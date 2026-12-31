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
  | 'migration_timeout'
  | 'app_revoked'
  | 'bridge_unsupported'
  | 'room_not_found'
  | 'room_access_denied'
  | 'room_kicked'
  | 'room_locked'
  | 'room_full'
  | 'room_host_only'
  | 'room_spectator_readonly'
  | 'room_read_only'
  | 'seat_taken'
  | 'milestone_limit_exceeded'
  | 'room_version_mismatch'
  | 'host_busy'
  | 'not_found'
  | 'notification_daily_limit_exceeded'
  | 'notification_rule_limit_exceeded'
  | 'team_access_denied'
  | 'miniapp_team_write_forbidden'
  | 'miniapp_team_delete_forbidden'
  | 'team_data_space_schema_locked'
  | 'team_data_space_schema_incompatible'
  | 'team_data_space_conflict'
  | 'team_data_space_not_found'
  | 'team_data_space_adopt_disabled'
  | 'team_data_space_binding_not_found'
  | 'team_data_space_binding_conflict'
  | 'team_data_space_mount_read_only'
  | 'team_data_space_write_disabled'
  | 'team_data_space_mount_write_denied'
  | 'team_data_space_mount_action_denied'
  | 'team_data_space_mount_collection_reserved'
  | 'team_data_space_binding_revision_conflict'
  | 'team_data_space_collection_conflict'
  | 'team_data_space_collection_limit_exceeded'
  | 'team_data_space_policy_revision_conflict'
  | 'team_data_space_mount_not_bound'
  | 'team_data_space_mount_reapproval_required'
  | 'team_data_space_mount_collection_denied'
  | 'team_data_space_store_unavailable'
  | 'resync_truncated'
  | 'full_resync_required'
  | 'location_unavailable'
  | 'popup_blocked'
  | 'keyword_snapshot_expired'

${renderArrangementInterfacesDTS(snap)}

export type MiniAppRoomAccessMode = 'chat_bound' | 'open_invite'
export type MiniAppRoomStatus = 'waiting' | 'playing' | 'finished' | 'archived'
export type MiniAppRoomRole = 'player' | 'spectator' | 'none'

export interface MiniAppRoomContext {
  in_room: boolean
  room_id: string
  access_mode: MiniAppRoomAccessMode | ''
}

export interface MiniAppRoomSeatInfo {
  seat_index: number
  label?: string
  occupied: boolean
  member_token?: string
  display_name?: string
  avatar_url?: string
  ready: boolean
  is_self: boolean
  is_host: boolean
  joined_at?: number
  last_seen_at?: number
}

export interface MiniAppRoomSnapshot {
  room_id: string
  extension_id: string
  extension_version: string
  extension_name?: string
  access_mode: MiniAppRoomAccessMode
  chat_kind?: 'direct' | 'group'
  room_code?: string
  status: MiniAppRoomStatus
  locked: boolean
  room_version: number
  max_seats: number
  seated_count: number
  allow_spectators: boolean
  my_member_token: string
  my_seat_index: number
  is_host: boolean
  seats: MiniAppRoomSeatInfo[]
  latest_state_seq: number
  milestone_count: number
  share_url: string
  created_at: number
  updated_at: number
}

export interface MiniAppRoomStateDocument {
  collection: string
  doc_id: string
  /** Omitted on soft-deleted tombstones (deleted: true) or empty payloads. */
  payload?: Record<string, unknown>
  tags?: string[]
  sort_key?: string
  summary?: string
  version: number
  seq: number
  updated_at?: number
  deleted?: boolean
}

export interface MiniAppRoomStateWriteResult {
  collection: string
  doc_id: string
  status: 'applied' | 'rejected'
  reason?: string
  version?: number
  current_version?: number
  seq?: number
  idempotent_replay?: boolean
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

export interface MiniAppNotificationScheduleSpec {
  kind: 'once' | 'daily' | 'interval'
  fire_at?: number
  times?: string[]
  every_minutes?: number
  window_start?: string
  window_end?: string
  weekdays?: number[]
  anchor_at?: number
  timezone?: string
}

export interface MiniAppNotificationRule {
  installation_id: string
  extension_id: string
  rule_key: string
  app_name?: string
  enabled: boolean
  paused_reason?: string
  title: string
  body?: string
  route?: string
  schedule: MiniAppNotificationScheduleSpec
  next_fire_at: number
  last_fired_at?: number
  fire_count: number
  created_at: number
  updated_at: number
}

export interface MiniAppNotificationRecord {
  notification_uid: string
  extension_id: string
  installation_id?: string
  app_name?: string
  source_kind: 'direct' | 'schedule' | 'pipeline' | string
  rule_key?: string
  pipeline_id?: string
  title: string
  body?: string
  route?: string
  created_at: number
  read_at: number
  unread: boolean
}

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
  attachments?: MiniAppAIAttachment[]
  max_tokens?: number
  temperature?: number
  response_format?: 'text' | 'json_object' | 'json_schema'
  response_schema?: Record<string, unknown>
  stream?: boolean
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
  permissions?: { can_edit: boolean; can_delete: boolean }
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
  /** Optional text (<= 2,000 chars) indexed into managed vector storage. */
  vector_text?: string
}

export interface CollectionDeleteItem {
  collection: string
  doc_id: string
  expected_version?: number
  idempotency_key?: string
}

export interface CollectionItemResult {
  collection: string
  doc_id: string
  status: 'applied' | 'rejected'
  reason?: string
  version?: number
  current_version?: number
  seq?: number
  idempotent_replay?: boolean
}

export interface CollectionWriteResult {
  stored_schema_version: number
  latest_seq: number
  doc_count: number
  total_bytes: number
  results: CollectionItemResult[]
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

export type ChatConversationScope = 'contact' | 'private_chat' | 'group_chat'

export interface ChatConversationItem {
  chat_session_uid: string
  kind: 'direct' | 'pending' | 'group' | string
  scopes: ChatConversationScope[]
  display_name?: string
  participant_user_ref?: string
}

export interface ChatMessageSender {
  sender_kind: 'user' | 'bot' | string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
}

export interface ChatMessageEvidence {
  sequence: number
  sender_index: number
  message_at: number
  record_state: 'available' | 'missing' | 'unavailable' | 'protected' | string
  title?: string
  text_content?: string
  content_truncated?: boolean
}

export interface ChatMessageExact {
  chat_session_uid: string
  sequence: number
  sender_kind: 'user' | 'bot' | string
  sender_user_ref?: string
  sender_bot_uid?: string
  sender_name?: string
  message_at: number
  record_state: 'available' | 'missing' | 'unavailable' | 'protected' | string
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

export type MiniAppActivityMetricScalar = string | number | boolean
export type MiniAppActivityMetricAggMode = 'delta_sum' | 'count' | 'max' | 'last' | 'none'

export interface MiniAppActivityCapabilities {
  supported: boolean
  version: number
  granted: boolean
  paused: boolean
}

export interface MiniAppActivityBeginInput {
  kind: string
  operation_key?: string
  summary?: string
  metrics?: Record<string, MiniAppActivityMetricScalar>
  metric_agg?: Record<string, MiniAppActivityMetricAggMode>
  tags?: string[]
}

export interface MiniAppActivityBeginResult {
  ok: boolean
  activity_id?: string
  queued: boolean
  granted: boolean
  reason?: string
}

export interface MiniAppActivityEmitInput {
  activity_id?: string
  action_key?: string
  kind: string
  summary?: string
  duration_ms?: number
  metrics?: Record<string, MiniAppActivityMetricScalar>
  metric_agg?: Record<string, MiniAppActivityMetricAggMode>
  tags?: string[]
}

export interface MiniAppActivityEmitResult {
  ok: boolean
  queued: boolean
  seq?: number
  granted: boolean
  reason?: string
}

export interface MiniAppActivityEndInput {
  activity_id: string
  status?: 'completed' | 'abandoned' | 'failed' | (string & {})
  summary?: string
  duration_ms?: number
  metrics?: Record<string, MiniAppActivityMetricScalar>
  metric_agg?: Record<string, MiniAppActivityMetricAggMode>
  tags?: string[]
}

export interface MiniAppActivityEndResult {
  ok: boolean
  activity_id: string
  queued: boolean
  total_actions?: number
  granted: boolean
  reason?: string
}

export interface MiniAppDeviceLayoutSnapshot {
  viewport_width: number
  viewport_height: number
  safe_area: { top: number; bottom: number; left: number; right: number }
  capsule_rect: { x: number; y: number; width: number; height: number }
  orientation: 'portrait' | 'landscape'
  immersive: boolean
  size_class: 'compact' | 'medium' | 'expanded'
  host_kind: 'ios' | 'android' | 'desktop' | 'web' | (string & {})
  layout_mode: 'compact' | 'responsive'
  size_mode?: 'compact' | 'wide' | 'maximized' | (string & {})
}

export interface MiniAppDeviceInfo {
  platform: string
  host_kind: 'ios' | 'android' | 'desktop' | 'web' | (string & {})
  os_version: string
  screen_width: number
  screen_height: number
  dpr: number
  language: string
  timezone: string
  online: boolean
  dark_mode: boolean
  reduced_motion: boolean
  pointer: 'fine' | 'coarse'
  hover: boolean
  size_class: 'compact' | 'medium' | 'expanded'
}

export interface ArkmeMiniAppSDK {
  /** Read-only launch parameters injected by host (e.g. notification_uid, notification_route). */
  launchParams?: Readonly<Record<string, string>>
  ui: {
    confirm(params: { title?: string; message?: string; confirm_text?: string; cancel_text?: string; destructive?: boolean }): Promise<{ confirmed: boolean }>
    actionSheet(params: { title?: string; options: Array<{ id: string; label: string; destructive?: boolean }>; cancel_text?: string }): Promise<{ cancelled: true } | { cancelled: false; value: string }>
    pickTime(params?: { title?: string; value?: string; minute_interval?: number }): Promise<{ cancelled: true } | { cancelled: false; value: string }>
    pickDate(params?: { title?: string; value?: string; min?: string; max?: string }): Promise<{ cancelled: true } | { cancelled: false; value: string }>
    pickOption(params: { title?: string; options: Array<{ id: string; label: string }>; value?: string }): Promise<{ cancelled: true } | { cancelled: false; value: string }>
    setBackButton(params: { visible: boolean }): Promise<{ visible: boolean }>
    stopPullRefresh(): Promise<{ stopped: boolean }>
    setOrientation?(params: { orientation: 'portrait' | 'landscape' | 'auto' } | 'portrait' | 'landscape' | 'auto'): Promise<{ orientation: 'portrait' | 'landscape' | 'auto'; applied: boolean }>

    toast(params: { message: string }): Promise<{ shown: boolean }>
    setTitle(params: { title: string }): Promise<{ title: string }>
    getTheme(): Promise<ArkmeThemeTokensV1>
    /** Zero-payload share: host shares fixed #miniapp card only. */
    shareMiniApp(): Promise<{ shared: boolean; extension_id: string }>
    /** Save or share a frontend-rendered PNG/JPEG data URL via native iOS sheet. */
    saveImage(params: { data_url: string; filename?: string }): Promise<{ saved: boolean }>
    /** Open an evidence item (e.g. a non-private personal record) in the host detail drawer. */
    openEvidence?(params: { kind: 'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'; uid?: string; [key: string]: unknown }): Promise<{ opened: boolean }>
    /** Launch another published MiniApp by extension_id with optional launch_params. */
    openMiniApp?(params: { extension_id: string; version?: string; launch_params?: Record<string, string> }): Promise<{ opened: boolean }>
    /** Open a trusted Jotmo task collection form (\`/f/<code>\`) via host navigation (no permission required). */
    openTaskForm?(params: { code: string }): Promise<{ opened: boolean; code?: string; url?: string }>
    close(): Promise<{ closed: boolean }>
  }
  ai: {
    /** Controlled managed-AI completion (requires ai:complete; multimodal slot or attachments requires ai:multimodal). */
    complete(params: MiniAppAICompleteInput): Promise<MiniAppAICompleteOutput>
    /** Controlled text embedding generation (requires ai:embed). */
    embed(params: MiniAppAIEmbedInput): Promise<MiniAppAIEmbedOutput>
    /** Controlled asynchronous AI media generation (requires ai:media_gen). */
    media: {
      submit(params: { slot?: 'image.gen' | 'speech.tts' | 'music.gen' | 'video.gen'; kind?: 'image' | 'audio_tts' | (string & {}); prompt: string; [key: string]: unknown }): Promise<{ job_id: string; status: string }>
      getJob(params: { job_id: string }): Promise<{ job_id: string; status: string; url?: string; error?: string; [key: string]: unknown }>
      cancelJob(params: { job_id: string }): Promise<{ job_id: string; cancelled: boolean }>
    }
  }
  collection: {
    upsert(params: { items: CollectionUpsertItem[]; client_schema_version?: number; migration_token?: string }): Promise<CollectionWriteResult>
    delete(params: { items: CollectionDeleteItem[]; client_schema_version?: number; migration_token?: string }): Promise<CollectionWriteResult>
    query(params: { collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string }): Promise<{ stored_schema_version: number; latest_seq: number; items: CollectionDoc[]; has_more: boolean; next_cursor?: string }>
    sync(params: { collection?: string; since_seq: number; limit?: number }): Promise<{ stored_schema_version: number; latest_seq: number; min_available_seq: number; items: CollectionDoc[]; has_more: boolean; full_resync_required: boolean }>
    resync(params: { collection: string; limit?: number; anchor_seq?: number }): Promise<{ items: CollectionDoc[]; latest_seq: number; stored_schema_version: number }>
    /** Vector similarity search over collection records (requires storage:private + ai:embed). */
    vectorSearch(params: CollectionVectorSearchInput): Promise<CollectionVectorSearchOutput>
    beginMigration(params: { from_schema_version: number; to_schema_version: number }): Promise<{ migration_token: string; from_schema_version: number; to_schema_version: number; expires_at: number }>
    commitMigration(params: { migration_token: string }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number }>
    abortMigration(params: { migration_token: string }): Promise<{ aborted: boolean }>
  }
  /** Team-shared structured collections (requires storage:team, range=selected_teams|all; mutually exclusive with room:* and conversation:*). */
  teamCollection?: {
    upsert(params: { team_id: number; mount?: string; items: CollectionUpsertItem[]; client_schema_version?: number }): Promise<CollectionWriteResult>
    delete(params: { team_id: number; mount?: string; items: CollectionDeleteItem[]; client_schema_version?: number }): Promise<CollectionWriteResult>
    query(params: { team_id: number; mount?: string; collection: string; sort_start?: string; sort_end?: string; tags?: string[]; order?: 'asc' | 'desc'; limit?: number; cursor?: string }): Promise<{ stored_schema_version: number; latest_seq: number; acl_version?: string; items: CollectionDoc[]; has_more: boolean; next_cursor?: string }>
    sync(params: { team_id: number; mount?: string; acl_version?: string; collection?: string; since_seq: number; limit?: number }): Promise<{ stored_schema_version: number; latest_seq: number; scanned_seq?: number; acl_version?: string; min_available_seq: number; items: CollectionDoc[]; has_more: boolean; full_resync_required: boolean }>
    listMounts(params: { team_id: number }): Promise<{ team_id: number; mounts: Array<{ mount_key: string; label: string; suggested_slug?: string; status: 'bound' | 'unbound' | 'reapproval_required'; space_id?: string; space_slug?: string; space_display_name?: string; policy_revision?: number; binding_revision?: number; write_enabled?: boolean; granted_collections: string[]; granted_collection_permissions?: Record<string, { read: boolean; write: boolean; delete: boolean; actions?: string[] }> }> }>
    attendanceWifiCheck(params: { team_id: number; mount?: string }): Promise<Record<string, unknown>>
    attendancePunch(params: { team_id: number; mount?: string; punch_type: 'wifi' | 'field'; direction?: 'in' | 'out' | 'auto'; note?: string; field_location_label?: string; idempotency_key?: string; client_schema_version?: number }): Promise<Record<string, unknown>>
    attendanceRemind(params: { team_id: number; mount?: string; target_user_id: number; date: string; slot: 'in' | 'out'; kind?: 'punch' | 'makeup' | '' }): Promise<Record<string, unknown>>
    resync(params: { team_id: number; mount?: string; acl_version?: string; collection: string; limit?: number; anchor_seq?: number; stored_schema_version?: number }): Promise<{ team_id: number; items: CollectionDoc[]; latest_seq: number; scanned_seq: number; stored_schema_version: number; acl_version?: string }>
  }
  /** Optional foreground location attestation (location:attest, Bridge >= 2.12.0; unsupported on Desktop). */
  location?: {
    getPermissionStatus(): Promise<{ declared: boolean; granted: boolean; miniapp_granted: boolean; os_status: string; supported: boolean }>
    requestPermission(params?: { reason?: string }): Promise<{ granted: boolean; os_status: string }>
    attest(params?: Record<string, unknown>): Promise<Record<string, unknown>>
  }
  pipeline: {
    /** Manage background analysis pipelines declared in manifest.json#pipelines (requires pipeline:run + storage:private). */
    list(): Promise<{ pipelines: PipelineSummary[] }>
    trigger(params: { pipeline_id: string; mode?: PipelineTriggerMode; range_days?: number; reset_watermark?: boolean; async?: true; idempotency_key?: string }): Promise<{ run: PipelineRun }>
    cancel(params: { pipeline_id?: string; run_id?: string }): Promise<{ run: PipelineRun }>
    getStatus(params?: { pipeline_id?: string; run_id?: string; limit?: number }): Promise<{ run?: PipelineRun; state?: PipelineState; runs?: PipelineRun[] }>
  }
  notification: {
    /** Query current notification permission status (no grant required). */
    getPermissionStatus(): Promise<{ status: 'granted' | 'denied'; declared: boolean; system_push_enabled: boolean }>
    /** Trigger unforgeable native permission consent modal (requires manifest declaration; session cooldown on decline). */
    requestPermission(params?: { reason?: string }): Promise<{ granted: boolean; status: 'granted' | 'denied'; cooldown?: boolean; system_push_enabled: boolean }>
    /** Send immediate notification to unified 「通知」 conversation (requires notification:send; max 3/hour, 12/day). */
    send(params: { title: string; body?: string; route?: string; dedupe_key?: string }): Promise<{
      sent: boolean
      deduplicated?: boolean
      notification_uid: string
      notification?: MiniAppNotificationRecord
      daily_sent_today: number
      daily_quota: number
    }>
    schedule: {
      upsert(params: {
        rule_key: string
        title: string
        body?: string
        route?: string
        enabled?: boolean
        schedule: MiniAppNotificationScheduleSpec
      }): Promise<{ rule: MiniAppNotificationRule }>
      list(): Promise<{ rules: MiniAppNotificationRule[]; daily_sent_today: number; daily_quota: number }>
      delete(params: { rule_key: string }): Promise<{ deleted: boolean }>
    }
    history(params?: { limit?: number; cursor?: string }): Promise<{ items: MiniAppNotificationRecord[]; next_cursor: string; unread_count: number }>
  }
  storage: {
    get(params: { keys: string[] }): Promise<{ items: Record<string, string | null>; stored_schema_version?: number }>
    set(params: { items: Record<string, string>; client_schema_version?: number }): Promise<{ bytes_used: number; key_count: number; stored_schema_version?: number }>
    remove(params: { keys: string[] }): Promise<{ bytes_used: number; key_count: number }>
    listKeys(params?: { prefix?: string }): Promise<{ keys: string[]; key_count: number; bytes_used: number }>
    getMeta(): Promise<StorageMeta>
    commitMigration(params: { from_version: number; to_version: number }): Promise<{ committed: boolean; stored_schema_version: number }>
  }
  media: {
    pickImage(): Promise<{ url: string; mime_type: string; width: number; height: number; byte_size: number }>
    pickVideo(): Promise<{ url: string; mime_type: string; duration_ms?: number; byte_size: number }>
    takePhoto(): Promise<{ url: string; mime_type: string; width: number; height: number; byte_size: number }>
    scanCode(): Promise<{ value: string; format?: string }>
    recordAudio(params?: { max_duration_seconds?: number; transcribe?: boolean }): Promise<{ url?: string; transcript?: string; duration_ms?: number; mime_type?: string }>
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
      query(params?: { limit?: number; page_cursor?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string }; order?: 'asc' | 'desc'; start_date?: string; end_date?: string; start_at?: number; end_at?: number; timezone?: string }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number; container?: { kind: string; topic_uid?: string } }>; has_more: boolean; next_page_cursor?: string }>
      search(params: { query: string; limit?: number; page_cursor?: string; start_date?: string; end_date?: string; timezone?: string }): Promise<{ items: Array<{ record: { record_uid: string; state: string; title?: string; text_content?: string }; snippet: string }>; has_more: boolean; next_page_cursor?: string; refinement_required: boolean }>
      batchGet(params: { record_uids: string[] }): Promise<{ items: Array<{ record_uid: string; state: string; title?: string; text_content?: string; send_at?: number }> }>
      create(params: { items: Array<{ item_id: string; idempotency_key: string; text_content: string; send_at: number; title?: string; container?: { kind: 'topic' | 'unclassified'; topic_uid?: string } }> }): Promise<{ items: Array<{ item_id: string; record_uid: string; container: { kind: string; topic_uid?: string } }> }>
    }
    quickNote: {
      query(params?: { limit?: number; page_cursor?: string; topic_uid?: string }): Promise<{ items: Array<Record<string, unknown>>; has_more: boolean; next_page_cursor?: string }>
      batchGet(params: { record_uids: string[] }): Promise<{ items: Array<Record<string, unknown>> }>
      search(params: { query: string; limit?: number; page_cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; has_more: boolean; next_page_cursor?: string }>
      create(params: { items: Array<Record<string, unknown>> }): Promise<{ items: Array<Record<string, unknown>> }>
      update(params: { items: Array<Record<string, unknown>> }): Promise<{ items: Array<Record<string, unknown>> }>
      move(params: { items: Array<Record<string, unknown>> }): Promise<{ items: Array<Record<string, unknown>> }>
    }
    stats: {
      summary(params?: { from_at?: number; to_at?: number; compare_from_at?: number; compare_to_at?: number; start_date?: string; end_date?: string; timezone?: string; tz_offset_minutes?: number }): Promise<Record<string, unknown>>
      activeTime(params?: { from_at?: number; to_at?: number; max_points?: number; bucket_minutes?: number; start_date?: string; end_date?: string; timezone?: string; tz_offset_minutes?: number }): Promise<Record<string, unknown>>
      longRecords(params?: { from_at?: number; to_at?: number; offset?: number; start_date?: string; end_date?: string; limit?: number; timezone?: string; tz_offset_minutes?: number }): Promise<Record<string, unknown>>
      keywords(params?: { from_at?: number; to_at?: number; start_date?: string; end_date?: string; limit?: number; timezone?: string; tz_offset_minutes?: number }): Promise<Record<string, unknown>>
      keywordRecords(params: { snapshot_id: string; keyword_id: string; from_at?: number; to_at?: number; tz_offset_minutes?: number; cursor?: string; limit?: number }): Promise<Record<string, unknown>>
    }
    calendar: {
      buckets(params: { start_date: string; end_date: string; topic_uid?: string; include_descendants?: boolean; granularity?: 'day' | 'week' | 'month'; timezone?: string }): Promise<Record<string, unknown>>
    }
    person: {
      /** Read-only visible people resolution (requires person:read; returns display_name, user_ref, jotmo_id, relationships only — never phone/email PII). */
      resolve(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: Array<{ user_ref: string; display_name: string; jotmo_id?: string; relationships: Array<'self' | 'contact' | 'private_chat' | 'shared_group'> }>; has_more: boolean; next_page_cursor?: string }> }>
    }
    recording: {
      query(params?: { order?: 'asc' | 'desc'; speaker_user_refs?: string[]; speaker_uids?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; has_more: boolean; next_page_cursor?: string }>
      batchGet(params: { recording_uids: string[] }): Promise<{ items: Array<Record<string, unknown>> }>
      transcript(params: { recording_uid: string; limit?: number; page_cursor?: string; text_mode?: 'bounded' | 'full'; start_at?: number; end_at?: number }): Promise<Record<string, unknown>>
      summaries(params?: { kinds?: string[]; generation_states?: string[]; start_at?: number; end_at?: number; order?: 'asc' | 'desc'; limit?: number; page_cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; has_more: boolean; next_page_cursor?: string }>
      summaryRead(params: { summary_uid: string; limit?: number; page_cursor?: string }): Promise<Record<string, unknown>>
      resolveSpeakers(params: { items: Array<{ item_id: string; query: string; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<Record<string, unknown>> }>
    }
    call: {
      query(params?: { start_at?: number; end_at?: number; directions?: string[]; connection_states?: string[]; media_types?: string[]; results?: string[]; chat_session_uids?: string[]; participant_user_refs?: string[]; limit?: number; page_cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; has_more: boolean; next_page_cursor?: string }>
      batchGet(params: { call_uids: string[] }): Promise<{ items: Array<Record<string, unknown>> }>
      transcript(params: { call_uid: string; limit?: number; page_cursor?: string }): Promise<Record<string, unknown>>
    }
    chat: {
      listConversations(params?: { scopes?: ChatConversationScope[]; participant_user_ref?: string; limit?: number; page_cursor?: string }): Promise<{ items: ChatConversationItem[]; has_more: boolean; next_page_cursor?: string }>
      queryConversations(params: { scopes?: ChatConversationScope[]; participant_user_ref?: string; last_message_from: number; last_message_before?: number; limit?: number; page_cursor?: string }): Promise<{ items: Array<ChatConversationItem & { last_message_at: number }>; has_more: boolean; next_page_cursor?: string }>
      resolveConversations(params: { items: Array<{ item_id: string; query: string; scopes?: ChatConversationScope[]; limit?: number; page_cursor?: string }> }): Promise<{ items: Array<{ item_id: string; candidates: ChatConversationItem[]; has_more: boolean; next_page_cursor?: string }> }>
      queryMessages(params: { chat_session_uids: string[]; sender_user_refs?: string[]; start_at: number; end_at: number; order: 'session_time_asc' | 'session_time_desc'; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; senders: ChatMessageSender[]; messages: ChatMessageEvidence[] }>; has_more: boolean; next_page_cursor?: string }>
      searchMessages(params: { keyword: string; chat_session_uids: string[]; sender_user_refs?: string[]; start_at?: number; end_at?: number; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; sequence: number; sender_kind: 'user' | 'bot' | string; sender_user_ref?: string; sender_bot_uid?: string; sender_name?: string; message_at: number; matched_fields: Array<'title' | 'body' | string>; snippet: string }>; has_more: boolean; next_page_cursor?: string }>
      batchGetMessages(params: { items: Array<{ item_id: string; chat_session_uid: string; sequence: number }> }): Promise<{ items: Array<{ item_id: string; lookup_status: 'found' | 'not_found' | string; message?: ChatMessageExact }> }>
      readContext(params: { chat_session_uid: string; sequences: number[]; snapshot_at?: number }): Promise<{ chat_session_uid: string; senders: ChatMessageSender[]; messages: ChatMessageEvidence[]; anchor_sequences: number[] }>
      listMembers(params: { chat_session_uid: string; limit?: number; page_cursor?: string }): Promise<{ items: Array<{ user_ref: string; display_name?: string; role: 'owner' | 'admin' | 'participant' | string; joined_at: number }>; has_more: boolean; next_page_cursor?: string }>
      listMessageSources(params?: { page_cursor?: string }): Promise<{ items: Array<{ chat_session_uid: string; kind: 'direct' | 'group' | 'pending' | string; accessible: boolean; version: string; last_sequence: number }>; has_more: boolean; next_page_cursor?: string }>
      readMessageChanges(params: { chat_session_uid: string; checkpoint?: string; limit?: number; tail_only?: boolean }): Promise<{ state: 'available' | 'revoked' | 'reset_required' | string; mode: 'snapshot' | 'changes' | 'baseline' | string; items: Array<{ sequence: number; revision: number; state: 'current' | 'removed' | 'pending' | string; reasons: string[] }>; has_more: boolean; checkpoint?: string }>
      readMessageContent(params: { chat_session_uid: string; sequence: number; revision?: string; part?: string; offset?: number; limit?: number }): Promise<{ state: string; revision?: string; reasons?: string[]; content?: Record<string, unknown> }>
      stats(params: { chat_session_uid: string; tz_offset_millis?: number; start_date?: string; end_date?: string; timezone?: string }): Promise<Record<string, unknown>>
    }
    semantic: {
      /** Cross-domain semantic search; sources determines required read scopes (record -> record:read, recording -> recording:read, chat -> chat:read). */
      search(params: { query: string; sources: Array<'record' | 'recording' | 'chat'>; limit?: number; start_at?: number; end_at?: number; min_score?: number }): Promise<{ items: Array<Record<string, unknown>>; backend?: string }>
    }
    teamAgent: {
      /** Read-only Team AI Ops queries (requires team_agent:read, range=selected_teams|all). */
      query(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Team AI Ops operational mutations such as alert triage, nickname, and device toggle (requires team_agent:write, range=selected_teams|all). */
      mutate(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** High-sensitivity Team AI governance mutations such as SOP policies, invites, and cost calibration (requires team_agent:manage, range=selected_teams|all). */
      manage(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
    teamIntake: {
      /** Read-only Team Intake & Knowledge Hub queries (requires team_intake:read, range=selected_teams|all). */
      query(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Team Intake collaborative triage mutations such as confirming, updating, transitioning, and merging items (requires team_intake:write + team_intake:read, range=selected_teams|all). */
      mutate(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** High-sensitivity Team Intake administration mutations such as projects, knowledge docs, intake specs, form bindings, and connector tokens (requires team_intake:manage + team_intake:read, range=selected_teams|all; team admins only). */
      manage(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
    contacts: {
      /** Official system Contacts read-only queries (requires trust_tier="system", system_slug="contacts", scope="system:contacts", range="all"). */
      query(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Official system Contacts mutations (requires trust_tier="system", system_slug="contacts", scope="system:contacts", range="all"). */
      mutate(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
    mail: {
      /** Official system Mail read-only queries (requires trust_tier="system", system_slug="mail", scope="system:mail", range="all"). */
      query(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Official system Mail mutations (requires trust_tier="system", system_slug="mail", scope="system:mail", range="all"). */
      mutate(params: { action: string; payload?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
    wechatImport: {
      /** Read-only queries against the signed-in account's imported WeChat archive (requires wechat_import:read, range=all). */
      query(params: { action: string; params?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Management operations for imported WeChat archive batches (requires wechat_import:manage + wechat_import:read, range=all). */
      manage(params: { action: string; params?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
    dingtalkArchive: {
      /** Read-only queries against the signed-in account's strict_isolated DingTalk archive (requires dingtalk_archive:read, range=all). */
      query(params: { action: string; params?: Record<string, unknown> }): Promise<Record<string, unknown>>
      /** Management operations such as two-step rollback preview/execute on DingTalk archive batches (requires dingtalk_archive:manage + dingtalk_archive:read, range=all). */
      manage(params: { action: string; params?: Record<string, unknown> }): Promise<Record<string, unknown>>
    }
  }
  host?: {
    getSupportedActions(): Promise<{ actions: string[] }>
    dispatchAction(params: { action: string; payload?: Record<string, unknown>; dismiss?: boolean }): Promise<{ status: string; invalidated_scopes?: string[] }>
  }
  /** Official personal hardware devices bridge (requires trust_tier="system", system_slug="hardware-devices", scope="system:hardware.devices", range="all", bridge >= 2.17.0). */
  systemHardware?: {
    getCapabilities(): Promise<Record<string, unknown>>
    getSnapshot(params?: { refresh?: boolean; probe_usb?: boolean; case_id?: string }): Promise<Record<string, unknown>>
    invoke(params: { action: string; payload?: Record<string, unknown>; op_id?: string }): Promise<Record<string, unknown>>
  }
  room: {
    getContext(): Promise<MiniAppRoomContext>
    inviteToChat(params?: {
      max_seats?: number
      allow_spectators?: boolean
      auto_claim_seat?: boolean
      seat_labels?: string[]
    }): Promise<{ room_id: string; access_mode: 'chat_bound'; share_url: string; room?: MiniAppRoomSnapshot }>
    shareCurrentRoom(params?: { room_id?: string }): Promise<{
      shared: boolean
      room_id: string
      access_mode: 'chat_bound' | 'open_invite'
      room_code?: string
      share_url: string
      room?: MiniAppRoomSnapshot
    }>
    createOpenRoom(params?: {
      max_seats?: number
      allow_spectators?: boolean
      auto_claim_seat?: boolean
      seat_labels?: string[]
    }): Promise<{
      room_id: string
      room_code: string
      share_url: string
      access_mode: 'open_invite'
      room: MiniAppRoomSnapshot
    }>
    getSnapshot(params?: { room_id?: string }): Promise<MiniAppRoomSnapshot>
    claimSeat(params: { room_id?: string; seat_index?: number; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
    leaveSeat(params: { room_id?: string; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
    setReady(params: { room_id?: string; ready: boolean; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
    updateStatus(params: { room_id?: string; target_status: 'waiting' | 'playing' | 'finished'; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
    emitMilestone(params: {
      room_id?: string
      kind: 'match_result' | 'coop_achievement' | 'group_highlight'
      template_key: string
      winner_member_token?: string
      winner_seat_index?: number
      stats?: Record<string, number>
      snapshot_doc_ref?: string
      idempotency_key: string
    }): Promise<{
      milestone_id: string
      room_id: string
      extension_id: string
      kind: string
      template_key: string
      rendered_summary: string
      milestone_count: number
      occurred_at: number
      created_at: number
    }>
    host: {
      kick(params: { room_id?: string; target_member_token: string; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
      lock(params: { room_id?: string; locked: boolean; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
    }
    state: {
      upsert(params: {
        room_id?: string
        client_schema_version?: number
        items: Array<{
          collection: string
          doc_id: string
          payload: Record<string, unknown>
          tags?: string[]
          sort_key?: string
          summary?: string
          expected_version?: number
          idempotency_key?: string
        }>
      }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number; results: MiniAppRoomStateWriteResult[] }>
      delete(params: {
        room_id?: string
        client_schema_version?: number
        items: Array<{ collection: string; doc_id: string; expected_version?: number; idempotency_key?: string }>
      }): Promise<{ stored_schema_version: number; latest_seq: number; doc_count: number; total_bytes: number; results: MiniAppRoomStateWriteResult[] }>
      query(params: {
        room_id?: string
        collection: string
        sort_start?: string
        sort_end?: string
        tags?: string[]
        order?: 'asc' | 'desc'
        limit?: number
        cursor?: string
      }): Promise<{ items: MiniAppRoomStateDocument[]; latest_seq: number; has_more: boolean; next_cursor?: string }>
      sync(params: {
        room_id?: string
        collection?: string
        since_seq: number
        limit?: number
      }): Promise<{ items: MiniAppRoomStateDocument[]; latest_seq: number; has_more: boolean; full_resync_required?: boolean }>
    }
    realtime?: {
      connect(params?: { room_id?: string; transport?: 'ws' | 'sse' }): Promise<Record<string, unknown>>
      send(params: { kind: 'input' | 'state' | 'event'; target?: 'all' | 'others' | 'authority'; seq?: number; payload: Record<string, unknown> }): Promise<{ ok: boolean; transport?: 'ws' | 'sse'; relay_seq?: number; authority_seat?: number; authority_epoch?: number }>
      disconnect(): Promise<{ ok: boolean; state: string }>
      getStatus(): Promise<{ state: string; transport: string; room_id?: string; conn_id?: string; authority_seat: number; authority_epoch: number; connected_seats: number[]; seat_index: number; is_host: boolean }>
    }
  }
  device?: {
    haptic(params?: { style?: 'light' | 'medium' | 'heavy' | 'selection' | 'success' | 'warning' | 'error' } | string): Promise<{ ok?: boolean; supported?: boolean }>
    /** Query current viewport geometry, size class, host kind, and layout mode (no permission required). */
    getLayout?(): Promise<MiniAppDeviceLayoutSnapshot>
    /** Query current host device capabilities, pointer/hover mode, and size class (no permission required). */
    getInfo?(): Promise<MiniAppDeviceInfo>
  }
  audio?: {
    playSfx(params?: { preset?: string; volume?: number } | string): Promise<{ ok?: boolean; supported?: boolean }>
  }
  local?: {
    get(params: { keys: string[] } | string[] | string): Promise<{ items: Record<string, string | null> }>
    set(params: { items: Record<string, string> } | string, value?: string): Promise<{ key_count: number; bytes_used: number; max_bytes: number; max_keys: number }>
    remove(params: { keys: string[] } | string[] | string): Promise<{ key_count: number; bytes_used: number }>
    listKeys(params?: { prefix?: string }): Promise<{ keys: string[]; key_count: number; bytes_used: number }>
    getMeta(): Promise<{ key_count: number; bytes_used: number; max_bytes: number; max_keys: number }>
    clear(): Promise<{ cleared: boolean; key_count: number; bytes_used: number }>
  }
  activity?: {
    /** Query host activity telemetry capabilities, grant state, and global pause state (no permission required). */
    capabilities(): Promise<MiniAppActivityCapabilities>
    /** Begin a semantic activity session (optional activity:write; gracefully returns ok=false when denied/paused). */
    begin(params: MiniAppActivityBeginInput): Promise<MiniAppActivityBeginResult>
    /** Emit a step-by-step action within an activity (optional activity:write; gracefully returns ok=false when denied/paused). */
    emit(params: MiniAppActivityEmitInput): Promise<MiniAppActivityEmitResult>
    /** End an activity and flush its summary and action chunks (optional activity:write; gracefully returns ok=false when denied/paused). */
    end(params: MiniAppActivityEndInput): Promise<MiniAppActivityEndResult>
  }
  conversation?: {
    getContext(): Promise<{
      mounted_in_conversation: boolean
      conversation_kind?: 'direct' | 'group' | 'quick_note' | (string & {})
      space_id?: string
      title_hint?: string
      self?: {
        member_token: string
        display_name: string
        avatar_url?: string
        role?: string
        is_group_owner?: boolean
        is_self?: boolean
      } | null
    }>
    getMountSettings(): Promise<Record<string, unknown>>
    openMountPicker(): Promise<Record<string, unknown>>
    pickContext(params?: { kind?: 'direct' | 'group' | 'quick_note' | 'team_channel' | (string & {}) }): Promise<{ selected: boolean; cancelled?: boolean; conversation_kind?: string; space_id?: string; title_hint?: string }>
    listSpaces(params?: { kind?: string; limit?: number }): Promise<{ items: Array<Record<string, unknown>> }>
    listMembers(params?: { space_id?: string; cursor?: string; limit?: number }): Promise<{ items: Array<Record<string, unknown>>; next_cursor?: string; has_more?: boolean; total_count?: number }>
    listCommonGroups(params?: { after?: string; known_group_tokens?: string[] }): Promise<{
      conversation_kind: 'direct' | 'team_channel' | string
      viewer_side?: 'team' | 'external' | string
      items: Array<{
        group_token: string
        title: string
        member_count: number
        avatar_url?: string
        access_mode: 'personal' | 'team_delegated' | string
        has_personal_membership: boolean
        via_team_name?: string
      }>
      removed: string[]
      has_more: boolean
      next_after?: string
    }>
    collection: {
      query(params: {
        collection: string
        space_id?: string
        tags?: string[]
        sort_start?: string
        sort_end?: string
        order?: 'asc' | 'desc'
        limit?: number
        cursor?: string
      }): Promise<{ items: Array<Record<string, unknown>>; latest_seq: number; has_more: boolean; next_cursor?: string }>
      upsert(params: {
        collection: string
        doc_id: string
        payload: Record<string, unknown>
        space_id?: string
        sort_key?: string
        tags?: string[]
        expected_version?: number
        idempotency_key?: string
        search?: Record<string, unknown>
        chat_card?: Record<string, unknown>
        member_notification?: Record<string, unknown>
      }): Promise<Record<string, unknown>>
      delete(params: {
        collection: string
        doc_id: string
        space_id?: string
        expected_version?: number
        idempotency_key?: string
      }): Promise<Record<string, unknown>>
      sync(params: {
        since_seq: number
        collection?: string
        space_id?: string
        limit?: number
      }): Promise<{ changes: Array<Record<string, unknown>>; latest_seq: number; full_resync_required?: boolean }>
      resync(params: {
        collection: string
        space_id?: string
        limit?: number
      }): Promise<{ items: Array<Record<string, unknown>>; latest_seq: number }>
    }
  }
  onEvent(event: 'data.changed' | 'theme.changed' | 'layout.changed' | 'storage.migration_required' | 'lifecycle.foreground' | 'lifecycle.background' | 'ai.stream.chunk' | 'pipeline.progress' | 'room.changed' | 'room.realtime' | 'conversation.changed' | 'nav.back' | 'ui.pullRefresh', listener: (payload: unknown) => void): () => void
}

export type ArkmeMiniAppUI = Pick<ArkmeMiniAppSDK['ui'], 'confirm' | 'actionSheet' | 'pickTime' | 'pickDate' | 'pickOption' | 'setBackButton' | 'stopPullRefresh'> & {
  readonly version: 'arkme-v1'
  onBack(listener: (event: { source: 'button' | 'edge_swipe' }) => void): () => void
}

declare global {
  interface Window {
    mp?: ArkmeMiniAppSDK
    arkmeUI?: ArkmeMiniAppUI
  }
}
`
}

export function verifyMiniAppSDKTypesUpToDate(actualContent?: string): { ok: boolean; expected: string } {
  const actual = actualContent ?? readFileSync(resolveCheckedInSDKTypesPath(), 'utf8')
  const expected = generateMiniAppSDKTypesDTS()
  return { ok: actual.trim() === expected.trim(), expected }
}
