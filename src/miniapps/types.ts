// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：notification:send 强制可选、SDK 协议与防骚扰配额红线)
export const ARKME_MINIAPP_FORMAT = 'arkme-miniapp' as const
export const ARKME_MINIAPP_FORMAT_VERSION = 1 as const
export const ARKME_MINIAPP_SCHEME = 'arkme-mp' as const

export const ARKME_MINIAPP_LIMITS = {
  maxArchiveBytes: 2 * 1024 * 1024,
  maxExtractedBytes: 6 * 1024 * 1024,
  maxExtractedFiles: 200,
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
  aiRatePerMinute: 5,
  migrationClientTimeoutMs: 5_000,
  migrationServerStagingTtlMs: 30_000,
  maxDailyNotificationsPerApp: 12,
  maxHourlyDirectSendsPerApp: 3,
  maxActiveNotificationRules: 10,
  minNotificationIntervalMinutes: 30,
  maxNotificationIntervalMinutes: 1440,
  maxNotificationTitleChars: 60,
  maxNotificationBodyChars: 200,
  maxNotificationRouteBytes: 256,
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
  | 'topic:read'
  | 'record:read'
  | 'record:write'
  | 'quick_note:read'
  | 'quick_note:write'
  | 'person:read'
  | 'room:session'
  | 'room:state'
  | 'notification:send'

export type MiniAppPermissionRange = 'created_by_app' | 'topics' | 'all' | 'room'

export interface MiniAppRoomDecl {
  min_seats?: number
  max_seats?: number
  allow_spectators?: boolean
  allow_open_invite?: boolean
  default_seat_labels?: string[]
  milestone_templates?: Record<string, string>
}

export interface MiniAppPermissionDeclaration {
  scope: MiniAppPermissionScope
  required: boolean
  default_range?: MiniAppPermissionRange
  reason: string
}

export interface MiniAppPageDeclaration {
  path: string
  title: string
}

/**
 * Manifest v0 for `arkme-miniapp`.
 * Deliberately omits `id`: authoritative `extension_id` is allocated by
 * `jotmo-extension-publish` (lowercase RFC 1123 hostname characters only).
 */
export interface MiniAppManifestV0 {
  format: typeof ARKME_MINIAPP_FORMAT
  format_version: typeof ARKME_MINIAPP_FORMAT_VERSION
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
  room?: MiniAppRoomDecl
  permissions: MiniAppPermissionDeclaration[]
  allowed_external_urls: []
}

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
  | 'migration_timeout'
  | 'app_revoked'
  | 'bridge_unsupported'
  | 'room_not_found'
  | 'room_access_denied'
  | 'room_kicked'
  | 'room_locked'
  | 'room_full'
  | 'seat_taken'
  | 'room_spectator_readonly'
  | 'room_read_only'
  | 'room_host_only'
  | 'milestone_limit_exceeded'
  | 'room_version_mismatch'
  | 'host_busy'
  | 'not_found'
  | 'notification_daily_limit_exceeded'
  | 'notification_rule_limit_exceeded'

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
  /** Canonical event name on `event` envelopes (`data.changed`, `theme.changed`, `storage.migration_required`, `lifecycle.*`). */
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

export type MiniAppNotificationScheduleKind = 'once' | 'daily' | 'interval'

export interface MiniAppNotificationScheduleSpec {
  kind: MiniAppNotificationScheduleKind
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
  user_id?: number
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
  user_id?: number
  extension_id: string
  installation_id?: string
  app_name?: string
  source_kind: 'direct' | 'schedule' | 'pipeline' | (string & {})
  rule_key?: string
  pipeline_id?: string
  title: string
  body?: string
  route?: string
  created_at: number
  read_at: number
  unread: boolean
}

export interface MiniAppNotificationPermissionStatus {
  status: 'granted' | 'denied'
  declared: boolean
  system_push_enabled: boolean
}

export interface MiniAppNotificationRequestPermissionResult {
  granted: boolean
  status: 'granted' | 'denied'
  cooldown?: boolean
  system_push_enabled: boolean
}
