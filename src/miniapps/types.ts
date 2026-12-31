// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：display.layout 宽屏自适应声明、布局快照与跨端契约)
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：notification:send 强制可选、SDK 协议与防骚扰配额红线)
// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：桥接版本 2.6.0、team_channel 与 chat:common_groups.read 契约)
export const ARKME_MINIAPP_FORMAT = 'arkme-miniapp' as const
export const ARKME_MINIAPP_FORMAT_VERSION = 1 as const
export const ARKME_MINIAPP_SCHEME = 'arkme-mp' as const
export const DESKTOP_MINIAPP_BRIDGE_VERSION = '2.17.0' as const
export const ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB = 'arkme-system-online-web' as const

export type MiniAppPrivacyTier = 'standard' | 'strict_isolated'

export const ARKME_MINIAPP_LIMITS = {
  maxArchiveBytes: 4 * 1024 * 1024,
  maxExtractedBytes: 12 * 1024 * 1024,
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
  'mp3',
  'm4a',
  'wav',
  'ogg',
  'woff2',
])

export type MiniAppPermissionScope =
  | 'arrangement:read'
  | 'arrangement:write'
  | 'arrangement:delete'
  | 'storage:private'
  | 'storage:team'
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
  | 'tag:manage'
  | 'quick_note:read'
  | 'quick_note:write'
  | 'person:read'
  | 'location:attest'
  | 'event:read'
  | 'event:write'
  | 'event:manage'
  | 'anniversary:read'
  | 'anniversary:write'
  | 'anniversary:manage'
  | 'day_review:read'
  | 'day_review:write'
  | 'entity:read'
  | 'entity:write'
  | 'entity:manage'
  | 'team_agent:read'
  | 'team_agent:write'
  | 'team_agent:manage'
  | 'team_intake:read'
  | 'team_intake:write'
  | 'team_intake:manage'
  | 'dingtalk_archive:bind'
  | 'dingtalk_archive:bound_read'
  | 'recording:read'
  | 'call:read'
  | 'chat:read'
  | 'chat:common_groups.read'
  | 'room:session'
  | 'room:state'
  | 'conversation:mount'
  | 'conversation:state'
  | 'notification:send'
  | 'activity:write'
  | 'system:contacts'
  | 'system:mail'
  | 'system:docs'
  | 'system:hardware.devices'
  | 'wechat_import:read'
  | 'wechat_import:manage'
  | 'dingtalk_archive:read'
  | 'dingtalk_archive:manage'

export type MiniAppTrustTier = 'community' | 'official' | 'system'

export type MiniAppPermissionRange =
  | 'created_by_app'
  | 'topics'
  | 'all'
  | 'selected_chats'
  | 'selected_teams'
  | 'direct_only'
  | 'group_only'
  | 'room'
  | 'conversation'

export type MiniAppTeamStorageWritePolicy = 'admin_only' | 'creator_or_admin' | 'any_member'
export type MiniAppTeamStorageDeletePolicy = 'admin_only' | 'creator_only' | 'creator_or_admin' | 'any_member'

export interface MiniAppTeamStorageCollectionDecl {
  name: string
  write_policy?: MiniAppTeamStorageWritePolicy
  delete_policy?: MiniAppTeamStorageDeletePolicy
}

export interface MiniAppTeamStorageDecl {
  collections?: MiniAppTeamStorageCollectionDecl[]
}

export type MiniAppTeamDataMountAccess = 'read' | 'write' | 'read_write' | (string & {})

export interface MiniAppTeamDataMountCollectionDecl {
  name: string
  access: MiniAppTeamDataMountAccess
  delete?: boolean
  actions?: string[]
  create_if_absent?: boolean
  initial_policy?: Record<string, unknown>
  [key: string]: unknown
}

export interface MiniAppTeamDataMountDecl {
  mount_key: string
  label: string
  suggested_slug?: string
  collections: MiniAppTeamDataMountCollectionDecl[]
}

export type MiniAppConversationKind = 'direct' | 'group' | 'quick_note' | 'team_channel'
export type MiniAppConversationMountMode = 'all' | 'selected' | 'none'

export interface DesktopMiniAppConversationContext {
  kind: MiniAppConversationKind
  chatSessionUid?: string
  teamSide?: 'team' | 'external'
  title?: string
  titleHint?: string
  sourceRef?: string
  readingDate?: string
  timezone?: string
  timezoneOffsetMillis?: number
  isStandaloneEntry?: boolean
}

export interface DesktopMiniAppCommonGroupDelegation {
  team_id: string
  team_jotmo_id?: string
  team_name?: string
  membership_uid: string
  group_membership_revision: number
}

export interface DesktopMiniAppCommonGroupTarget {
  groupToken: string
  chatSessionUid: string
  title: string
  accessMode: 'personal' | 'team_delegated'
  hasPersonalMembership: boolean
  teamDelegation?: DesktopMiniAppCommonGroupDelegation
}
export type MiniAppConversationWritePolicy = 'any_member' | 'creator_or_group_owner'
export type MiniAppConversationDeletePolicy = 'any_member' | 'creator_only' | 'creator_or_group_owner'

export interface MiniAppConversationCollectionDecl {
  write_policy?: MiniAppConversationWritePolicy
  delete_policy?: MiniAppConversationDeletePolicy
  creator_owned_fields?: string[]
  searchable?: boolean
  search_kind?: string
  emit_chat_cards?: boolean
  emit_member_notifications?: boolean
}

export interface MiniAppConversationDecl {
  supported_kinds: MiniAppConversationKind[]
  default_mount_mode?: MiniAppConversationMountMode
  badge_collection?: string
  badge_filter_tag?: string
  collections?: Record<string, MiniAppConversationCollectionDecl>
}

export interface MiniAppRoomDecl {
  min_seats?: number
  max_seats?: number
  allow_spectators?: boolean
  allow_open_invite?: boolean
  realtime?: boolean
  default_seat_labels?: string[]
  milestone_templates?: Record<string, string>
}

const ALL_ONLY_SCOPES = new Set<MiniAppPermissionScope>([
  'recording:read',
  'call:read',
  'chat:common_groups.read',
  'tag:manage',
  'person:read',
  'location:attest',
  'event:read',
  'event:write',
  'event:manage',
  'anniversary:read',
  'anniversary:write',
  'anniversary:manage',
  'day_review:read',
  'day_review:write',
  'entity:read',
  'entity:write',
  'entity:manage',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'notification:send',
  'activity:write',
  'system:contacts',
  'system:mail',
  'system:docs',
  'system:hardware.devices',
  'dingtalk_archive:bind',
  'dingtalk_archive:bound_read',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
])

const TEAM_SCOPES = new Set<MiniAppPermissionScope>([
  'storage:team',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

const TEAM_RANGES = new Set<MiniAppPermissionRange>([
  'selected_teams',
  'all',
])

const CHAT_READ_RANGES = new Set<MiniAppPermissionRange>([
  'selected_chats',
  'direct_only',
  'group_only',
  'all',
])

const STANDARD_DATA_RANGES = new Set<MiniAppPermissionRange>([
  'created_by_app',
  'topics',
  'all',
])

export function isMiniAppAllOnlyGrantScope(scope: string): boolean {
  return ALL_ONLY_SCOPES.has(scope as MiniAppPermissionScope) || scope === 'system:account.devices'
}

export function isValidMiniAppGrantRangeForScope(scope: MiniAppPermissionScope, range: string): boolean {
  if (scope === 'room:session' || scope === 'room:state') {
    return range === 'room'
  }
  if (scope === 'conversation:mount' || scope === 'conversation:state') {
    return range === 'conversation'
  }
  if (scope === 'chat:read') {
    return CHAT_READ_RANGES.has(range as MiniAppPermissionRange)
  }
  if (TEAM_SCOPES.has(scope)) {
    return TEAM_RANGES.has(range as MiniAppPermissionRange)
  }
  if (scope === 'ai:complete') {
    return range === 'all' || range === 'created_by_app'
  }
  if (ALL_ONLY_SCOPES.has(scope)) {
    return range === 'all'
  }
  return STANDARD_DATA_RANGES.has(range as MiniAppPermissionRange)
}

export function defaultMiniAppGrantRangeForScope(scope: MiniAppPermissionScope): MiniAppPermissionRange {
  if (scope === 'room:session' || scope === 'room:state') return 'room'
  if (scope === 'conversation:mount' || scope === 'conversation:state') return 'conversation'
  if (scope === 'chat:read') return 'selected_chats'
  if (TEAM_SCOPES.has(scope)) return 'selected_teams'
  if (scope === 'ai:complete' || ALL_ONLY_SCOPES.has(scope)) return 'all'
  return 'created_by_app'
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

export type MiniAppDisplayLayout = 'compact' | 'responsive'
export type MiniAppViewportSizeClass = 'compact' | 'medium' | 'expanded'

export const MINIAPP_VIEWPORT_BREAKPOINTS = {
  medium: 640,
  expanded: 1024,
} as const

export function classifyMiniAppViewportSizeClass(widthPx: number): MiniAppViewportSizeClass {
  if (widthPx >= MINIAPP_VIEWPORT_BREAKPOINTS.expanded) return 'expanded'
  if (widthPx >= MINIAPP_VIEWPORT_BREAKPOINTS.medium) return 'medium'
  return 'compact'
}

export interface MiniAppDisplayDeclaration {
  ui_kit?: 'arkme-v1' | 'none'
  pull_to_refresh?: boolean
  theme?: 'auto' | 'light' | 'dark'
  navigation_title?: string
  immersive?: boolean
  scroll_policy?: 'explicit'
  orientation?: 'portrait' | 'landscape' | 'auto'
  disable_bounce?: boolean
  disable_selection?: boolean
  allow_zoom?: boolean
  horizontal_scroll?: boolean
  allow_selection?: boolean
  presentation?: 'fullscreen' | 'sheet'
  sheet_expandable?: boolean
  layout?: MiniAppDisplayLayout
  boot_cache?: 'swr' | 'none'
}

/**
 * Single source of truth for whether host pull-to-refresh is active across Desktop, validator, and live audit.
 * Legacy immersive apps (omitted `scroll_policy`) disable pull-to-refresh; custom-topbar apps declaring
 * `scroll_policy: 'explicit'` opt back in unless landscape, horizontal_scroll, or disable_bounce is set.
 */
export function isMiniAppPullToRefreshEffective(display?: MiniAppDisplayDeclaration | null): boolean {
  if (!display || display.pull_to_refresh !== true) return false
  const explicitScroll = display.scroll_policy === 'explicit'
  return (
    (display.immersive !== true || explicitScroll)
    && display.orientation !== 'landscape'
    && display.horizontal_scroll !== true
    && display.disable_bounce !== true
  )
}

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

export interface MiniAppAIDeclaration {
  required_slots?: MiniAppAISlot[]
  optional_slots?: MiniAppAISlot[]
}

export const ARKME_MINIAPP_PIPELINE_STEP_KINDS = [
  'fetch_source',
  'semantic_recall',
  'llm_extract',
  'llm_reduce',
  'collection_write',
  'notify',
] as const

export type MiniAppPipelineStepKind = (typeof ARKME_MINIAPP_PIPELINE_STEP_KINDS)[number]

export interface MiniAppPipelineTriggerDeclaration {
  type: 'manual_backfill' | 'on_data_change' | 'schedule'
  cron?: string
  timezone?: string
  schedule?: { cron?: string; timezone?: string }
  debounce_minutes?: number
  sources?: string[]
  default_lookback_days?: number
  max_lookback_days?: number
  default_range_days?: number
  max_range_days?: number
  [key: string]: unknown
}

export interface MiniAppPipelineStepDeclaration {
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
  [key: string]: unknown
}

export interface MiniAppPipelineDeclaration {
  id: string
  name: string
  description?: string
  triggers: MiniAppPipelineTriggerDeclaration[]
  steps: MiniAppPipelineStepDeclaration[]
  [key: string]: unknown
}

export type MiniAppActivitySpecMode = 'semantic' | 'lifecycle_only'
export type MiniAppActivityMetricAggMode = 'delta_sum' | 'count' | 'max' | 'last' | 'none'

export interface MiniAppActivityMetricSpecEntry {
  key: string
  label?: string
  unit?: string
  agg?: MiniAppActivityMetricAggMode
}

export type MiniAppActivityMetricSpecItem = string | MiniAppActivityMetricSpecEntry

export interface MiniAppActivitySpecEntry {
  kind: string
  label: string
  metrics?: MiniAppActivityMetricSpecItem[]
  metric_keys?: string[]
}

export interface MiniAppActivityActionSpecEntry {
  kind: string
  label: string
  activity_kind?: string
  metrics?: MiniAppActivityMetricSpecItem[]
  metric_keys?: string[]
}

export interface MiniAppActivitySpecDeclaration {
  spec_version: 1
  mode: MiniAppActivitySpecMode
  activities?: MiniAppActivitySpecEntry[]
  actions?: MiniAppActivityActionSpecEntry[]
  metric_agg?: Record<string, MiniAppActivityMetricAggMode>
}

export interface MiniAppOnlineWebDecl {
  entry_url: string
  trusted_origins: string[]
  hide_arko_companion?: boolean
}

/**
 * Manifest for `arkme-miniapp` (format_version 1 or 2).
 * Deliberately omits `id`: authoritative `extension_id` is allocated by
 * `jotmo-extension-publish` (lowercase RFC 1123 hostname characters only).
 */
export interface MiniAppManifestV0 {
  format: typeof ARKME_MINIAPP_FORMAT
  format_version: 1 | 2
  name: string
  version: string
  min_bridge_version: string
  description: string
  entry: 'index.html'
  icon: string
  miniapp_kind?: 'app' | 'game'
  age_rating?: '4+' | '9+' | '12+' | '17+'
  privacy_tier?: MiniAppPrivacyTier
  pages?: MiniAppPageDeclaration[]
  display?: MiniAppDisplayDeclaration
  online_web?: MiniAppOnlineWebDecl
  storage?: {
    schema_version: number
  }
  team_storage?: MiniAppTeamStorageDecl
  team_data_mounts?: MiniAppTeamDataMountDecl[]
  room?: MiniAppRoomDecl
  conversation?: MiniAppConversationDecl
  permissions: MiniAppPermissionDeclaration[]
  activity_spec?: MiniAppActivitySpecDeclaration
  ai?: MiniAppAIDeclaration
  pipelines?: MiniAppPipelineDeclaration[]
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
  | 'conversation_write_forbidden'
  | 'conversation_delete_forbidden'
  | 'conversation_not_found'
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
  | 'not_authority'
  | 'not_seated'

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
  source_kind: 'direct' | 'schedule' | 'pipeline' | 'platform' | (string & {})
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
