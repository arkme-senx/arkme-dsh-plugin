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

export interface ArkmeMiniAppSDK {
  /** Read-only launch parameters injected by host (e.g. notification_uid, notification_route). */
  launchParams?: Readonly<Record<string, string>>
  ui: {
    toast(params: { message: string }): Promise<{ shown: boolean }>
    setTitle(params: { title: string }): Promise<{ title: string }>
    getTheme(): Promise<ArkmeThemeTokensV1>
    /** Zero-payload share: host shares fixed #miniapp card only. */
    shareMiniApp(): Promise<{ shared: boolean; extension_id: string }>
    /** Save or share a frontend-rendered PNG/JPEG data URL via native iOS sheet. */
    saveImage(params: { data_url: string; filename?: string }): Promise<{ saved: boolean }>
    close(): Promise<{ closed: boolean }>
  }
  ai: {
    /** Controlled managed-AI completion (requires ai:complete; 10/min, 60/day). */
    complete(params: {
      system?: string
      prompt?: string
      messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
      max_tokens?: number
      temperature?: number
      response_format?: 'text' | 'json_object'
    }): Promise<{
      content: string
      model: string
      finish_reason?: string
      usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
    }>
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
    set(params: { items: Record<string, string> }): Promise<{ bytes_used: number; key_count: number; stored_schema_version?: number }>
    remove(params: { keys: string[] }): Promise<{ bytes_used: number; key_count: number }>
    listKeys(params?: { prefix?: string }): Promise<{ keys: string[]; key_count: number; bytes_used: number }>
    getMeta(): Promise<StorageMeta>
    commitMigration(params: { from_version: number; to_version: number }): Promise<{ committed: boolean; stored_schema_version: number }>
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
  }
  room: {
    getContext(): Promise<MiniAppRoomContext>
    inviteToChat(params?: {
      max_seats?: number
      allow_spectators?: boolean
      auto_claim_seat?: boolean
      seat_labels?: string[]
    }): Promise<{ room_id: string; access_mode: 'chat_bound'; share_url: string; room?: MiniAppRoomSnapshot }>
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
    updateStatus(params: { room_id?: string; target_status: 'playing' | 'finished'; expected_room_version: number }): Promise<MiniAppRoomSnapshot>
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
  }
  onEvent(event: 'data.changed' | 'theme.changed' | 'storage.migration_required' | 'lifecycle.foreground' | 'lifecycle.background' | 'room.changed', listener: (payload: unknown) => void): () => void
}
`
}

export function verifyMiniAppSDKTypesUpToDate(actualContent?: string): { ok: boolean; expected: string } {
  const actual = actualContent ?? readFileSync(resolveCheckedInSDKTypesPath(), 'utf8')
  const expected = generateMiniAppSDKTypesDTS()
  return { ok: actual.trim() === expected.trim(), expected }
}
