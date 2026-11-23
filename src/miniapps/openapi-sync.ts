import { ARKME_MINIAPP_LIMITS } from './types.js'

/**
 * Authoritative projection of `jotmo-openapi V1` arrangement capabilities
 * (`jotmo-openapi/internal/arrangementcap/models.go` + OpenSpec c20261123).
 *
 * Used by DSH to generate deterministic `@arkme/miniapp-sdk` TypeScript types
 * and verify zero schema drift (`T-P1-13`).
 */
export const ARRANGEMENT_OPENAPI_V1_CONTRACT = {
  version: '1.0.0',
  entityIdField: 'arrangement_uid',
  statusValues: ['identified', 'following', 'completed', 'deleted'] as const,
  reminderStateValues: ['pending', 'delivered', 'cancelled', 'disabled'] as const,
  limits: {
    queryLimitMin: 1,
    queryLimitMax: ARKME_MINIAPP_LIMITS.maxQueryPageSize,
    queryLimitDefault: ARKME_MINIAPP_LIMITS.defaultQueryPageSize,
    maxBatchItems: ARKME_MINIAPP_LIMITS.maxWriteBatchItems,
    batchConfirmThreshold: ARKME_MINIAPP_LIMITS.batchUpdateConfirmThreshold,
    storageMaxBatchKeys: ARKME_MINIAPP_LIMITS.maxStorageBatchKeys,
    storageMaxBatchBytes: ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes,
    storageMaxValueBytes: ARKME_MINIAPP_LIMITS.maxStorageValueBytes,
    storageMaxTotalBytes: ARKME_MINIAPP_LIMITS.maxStorageBytesPerApp,
    storageMaxKeys: ARKME_MINIAPP_LIMITS.maxStorageKeysPerApp,
  },
  operations: [
    { bridgeMethod: 'mp.data.arrangement.query', operationId: 'queryArrangements', scope: 'arrangement:read', requiresConfirm: 'never' },
    { bridgeMethod: 'mp.data.arrangement.batchGet', operationId: 'batchGetArrangements', scope: 'arrangement:read', requiresConfirm: 'never' },
    { bridgeMethod: 'mp.data.arrangement.create', operationId: 'createArrangements', scope: 'arrangement:write', requiresConfirm: 'never' },
    { bridgeMethod: 'mp.data.arrangement.update', operationId: 'updateArrangements', scope: 'arrangement:write', requiresConfirm: 'gt_5_items' },
    { bridgeMethod: 'mp.data.arrangement.transition', operationId: 'transitionArrangements', scope: 'arrangement:write', requiresConfirm: 'gt_5_items' },
    { bridgeMethod: 'mp.data.arrangement.delete', operationId: 'deleteArrangements', scope: 'arrangement:delete', requiresConfirm: 'always' },
  ] as const,
} as const

/**
 * Generates deterministic TypeScript declarations for `@arkme/miniapp-sdk`
 * synchronized with `jotmo-openapi V1` (`T-P1-13`).
 */
export function generateMiniAppSDKTypesDTS(): string {
  const lim = ARRANGEMENT_OPENAPI_V1_CONTRACT.limits
  const statuses = ARRANGEMENT_OPENAPI_V1_CONTRACT.statusValues.map((s) => `'${s}'`).join(' | ')
  const reminderStates = ARRANGEMENT_OPENAPI_V1_CONTRACT.reminderStateValues.map((s) => `'${s}'`).join(' | ')

  return `// AUTO-GENERATED from jotmo-openapi V1 (${ARRANGEMENT_OPENAPI_V1_CONTRACT.version}) — DO NOT EDIT MANUALLY.
// Limits: query.limit=${lim.queryLimitMin}..${lim.queryLimitMax} (default ${lim.queryLimitDefault}), maxBatch=${lim.maxBatchItems}, storageChunk=${lim.storageMaxBatchKeys} keys / ${lim.storageMaxBatchBytes} bytes.

export type ArrangementStatus = ${statuses}
export type ArrangementReminderState = ${reminderStates}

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
  due_at?: number
  remind_at?: number
  reminder_enabled: boolean
  reminder_state?: ArrangementReminderState
  source_app?: string
  created_at: number
  updated_at: number
}

export interface QueryArrangementsInput {
  /** Page size: ${lim.queryLimitMin}..${lim.queryLimitMax} (default ${lim.queryLimitDefault}). */
  limit?: number
  cursor?: string
  statuses?: ArrangementStatus[]
  topic_uid?: string
  due_before?: number
  due_after?: number
  search?: string
}

export interface QueryArrangementsOutput {
  items: ArrangementItem[]
  next_cursor?: string
  has_more: boolean
}

export interface BatchGetArrangementsInput {
  /** Up to ${lim.maxBatchItems} arrangement UIDs per call. */
  arrangement_uids: string[]
}

export interface BatchGetArrangementsOutput {
  items: Array<{ arrangement_uid: string; found: boolean; arrangement?: ArrangementItem }>
}

export interface CreateArrangementsInput {
  /** Required idempotency key for safe retries. */
  idempotency_key: string
  /** 1..${lim.maxBatchItems} items per batch. */
  items: Array<{
    item_id?: string
    title: string
    description?: string
    topic_uid?: string
    due_at?: number
    remind_at?: number
    reminder_enabled?: boolean
  }>
}

export interface UpdateArrangementsInput {
  /** 1..${lim.maxBatchItems} items per batch (> ${lim.batchConfirmThreshold} triggers native confirmation). */
  items: Array<{
    arrangement_uid: string
    expected_version: number
    title?: string
    description?: string
    due_at?: number | null
    remind_at?: number | null
    reminder_enabled?: boolean
  }>
}

export interface TransitionArrangementsInput {
  /** 1..${lim.maxBatchItems} items per batch (> ${lim.batchConfirmThreshold} triggers native confirmation). */
  items: Array<{
    arrangement_uid: string
    expected_version: number
    target_status: ArrangementStatus
  }>
}

export interface DeleteArrangementsInput {
  /** 1..${lim.maxBatchItems} items per batch (ALWAYS triggers native confirmation). */
  items: Array<{
    arrangement_uid: string
    expected_version?: number
    title?: string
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
      create(params: CreateArrangementsInput): Promise<{ items: Array<{ item_id?: string; status: string; arrangement?: ArrangementItem }> }>
      update(params: UpdateArrangementsInput): Promise<{ items: Array<{ arrangement_uid: string; status: string; arrangement?: ArrangementItem }> }>
      transition(params: TransitionArrangementsInput): Promise<{ items: Array<{ arrangement_uid: string; status: string; arrangement?: ArrangementItem }> }>
      delete(params: DeleteArrangementsInput): Promise<{ items: Array<{ arrangement_uid: string; status: string }> }>
    }
  }
  onEvent(event: 'data.changed' | 'theme.changed' | 'storage.migration_required' | 'lifecycle.foreground' | 'lifecycle.background', listener: (payload: unknown) => void): () => void
}
`
}

export function verifyMiniAppSDKTypesUpToDate(actualContent: string): { ok: boolean; expected: string } {
  const expected = generateMiniAppSDKTypesDTS()
  return { ok: actualContent.trim() === expected.trim(), expected }
}
