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

export interface ArrangementItem {
  arrangement_uid: string
  version: number
  title: string
  description?: string
  status: ArrangementStatus
  topic_uid?: string
  record_uid?: string
  due_at?: number
  remind_at?: number
  reminder_enabled: boolean
  reminder_state?: ArrangementReminderState
  source_app?: string
  created_at: number
  updated_at: number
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
    close(): Promise<{ closed: boolean }>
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
  }
  onEvent(event: 'data.changed' | 'theme.changed' | 'storage.migration_required' | 'lifecycle.foreground' | 'lifecycle.background', listener: (payload: unknown) => void): () => void
}
