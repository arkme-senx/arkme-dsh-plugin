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
