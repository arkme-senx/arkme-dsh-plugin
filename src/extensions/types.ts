// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：平台能力演进与存量小程序兼容升级契约)
export const ARKME_EXTENSION_FORMAT = 'arkme-cordis-extension' as const
export const ARKME_EXTENSION_FORMAT_VERSION = 1 as const
export const ARKME_EXTENSION_MAX_BYTES = 100 * 1024 * 1024
export const ARKME_EXTENSION_ICON_MAX_BYTES = 2 * 1024 * 1024
export const ARKME_EXTENSION_PREVIEW_MAX_BYTES = 5 * 1024 * 1024
export const ARKME_EXTENSION_PREVIEW_MAX_ITEMS = 20

export type ArkmeExtensionVisibility = 'private' | 'unlisted' | 'public' | 'team'
export type ArkmeExtensionEditableVisibility = 'private' | 'public'

export interface ArkmeMiniAppPublishTeamResult {
  extension_id: string
  version: string
  visibility: ArkmeExtensionVisibility
  ownership_type?: 'person' | 'team'
  release_state?: 'private' | 'team' | 'public' | 'offline' | 'review' | 'trashed' | 'system'
  age_rating?: string
  publisher_type: 'team' | 'person'
  team_id?: number
  team_ref?: string
  latest_stable_version: string
  latest_draft_version?: string
  published: boolean
  updated_at: number
}

export interface ArkmeMiniAppPublishPublicResult {
  extension_id: string
  version: string
  visibility: ArkmeExtensionVisibility
  ownership_type?: 'person' | 'team'
  release_state?: 'private' | 'team' | 'public' | 'offline' | 'review' | 'trashed' | 'system'
  age_rating?: string
  publisher_type?: 'team' | 'person'
  team_id?: number
  team_ref?: string
  latest_stable_version?: string
  latest_draft_version?: string
  published: boolean
  audit_status?: string
  audit_reason?: string
}

export interface ArkmeMiniAppUnpublishResult {
  extension_id: string
  visibility: ArkmeExtensionVisibility
  ownership_type?: 'person' | 'team'
  release_state?: 'private' | 'team' | 'public' | 'offline' | 'review' | 'trashed' | 'system'
  publisher_type?: 'team' | 'person'
  team_id?: number
  team_ref?: string
  status: string
  updated_at: number
}

export type ArkmeTeamMiniAppStateFilter = 'all' | 'published' | 'offline' | 'review' | 'trashed'

export interface ArkmeMiniAppCapabilityFlags {
  can_manage_team?: boolean
  can_update_team?: boolean
  can_read_source?: boolean
  can_edit_metadata?: boolean
  can_manage_media?: boolean
  can_push_draft?: boolean
  can_publish_team?: boolean
  can_publish_public?: boolean
  can_unpublish?: boolean
  can_rotate_share?: boolean
  can_trash?: boolean
  can_restore?: boolean
  can_purge?: boolean
  can_customize?: boolean
}

export interface ArkmeMiniAppDetailWire extends ArkmeMiniAppCapabilityFlags {
  extension_id: string
  name: string
  description?: string
  icon_ref?: string
  visibility: ArkmeExtensionVisibility | 'system'
  status: string
  ownership_type?: 'person' | 'team'
  release_state?: string
  visibility_revision?: number
  publisher_type?: 'person' | 'team'
  publisher_team_id?: number
  publisher_team_name?: string
  latest_version?: string
  latest_draft_version?: string
  age_rating?: string
  is_owner?: boolean
  moderation_hold?: boolean
  moderation_hold_reason?: string
  created_at?: number
  updated_at?: number
}

/** Safe projected MiniApp detail view for Renderer UI, DSH Tools, and Public SDK (zero raw publisher_team_id). */
export interface ArkmeMiniAppDetailView extends Omit<ArkmeMiniAppDetailWire, 'publisher_team_id'> {
  team_ref?: string
}

export interface ArkmeTeamManagedMiniAppItemWire extends ArkmeMiniAppCapabilityFlags {
  extension_id: string
  name: string
  description?: string
  icon_ref?: string
  visibility: ArkmeExtensionVisibility | 'system'
  status: string
  ownership_type: 'person' | 'team'
  release_state: string
  trust_tier?: string
  age_rating?: string
  publisher_type: 'person' | 'team'
  publisher_team_id?: number
  latest_version?: string
  latest_draft_version?: string
  visibility_revision?: number
  moderation_hold?: boolean
  moderation_hold_reason?: string
  created_at: number
  updated_at: number
  trashed_at?: number
  purge_after_at?: number
  remaining_days?: number
  pending_capability_upgrades?: string[]
}

export interface ArkmeTeamManagedMiniAppItemView extends Omit<ArkmeTeamManagedMiniAppItemWire, 'publisher_team_id'> {
  team_ref: string
}

export interface ArkmeTeamManagedMiniAppsListWire {
  team_id?: number
  team_name?: string
  state_filter: ArkmeTeamMiniAppStateFilter
  total: number
  items: ArkmeTeamManagedMiniAppItemWire[]
  has_more: boolean
}

export interface ArkmeTeamManagedMiniAppsListResult {
  team_ref: string
  team_name?: string
  state_filter: ArkmeTeamMiniAppStateFilter
  total: number
  items: ArkmeTeamManagedMiniAppItemView[]
  has_more: boolean
}

export interface ArkmeMiniAppTrashResult {
  extension_id: string
  status: string
  trashed_at?: number
  purge_after_at?: number
  remaining_days?: number
}

export interface ArkmeMiniAppTrashedItemWire {
  extension_id: string
  name: string
  description?: string
  icon_ref?: string
  latest_version?: string
  ownership_type?: 'person' | 'team'
  publisher_type?: 'person' | 'team'
  publisher_team_id?: number
  trashed_at?: number
  purge_after_at?: number
  remaining_days?: number
  created_at?: number
}

export interface ArkmeMiniAppTrashedItemView extends Omit<ArkmeMiniAppTrashedItemWire, 'publisher_team_id'> {
  team_ref?: string
}

export interface ArkmeMiniAppTrashListWire {
  total: number
  items: ArkmeMiniAppTrashedItemWire[]
  has_more?: boolean
}

export interface ArkmeMiniAppTrashListResult {
  team_ref?: string
  total: number
  items: ArkmeMiniAppTrashedItemView[]
  has_more: boolean
}

export interface ArkmeMiniAppRestoreResult {
  extension_id: string
  status: string
  visibility: ArkmeExtensionVisibility
  ownership_type?: 'person' | 'team'
  release_state?: string
  publisher_type?: 'person' | 'team'
  team_id?: number
  team_ref?: string
  restored_at?: number
}

export interface ArkmeMiniAppPurgeResult {
  purged_ids: string[]
  purged: number
}

export interface ArkmeMiniAppIconRegenerateResult {
  extension_id: string
  icon_ref: string
  updated_at?: number
}

export interface ArkmeTeamDataSpaceCapabilities {
  allow_hardware_attendance_merge?: boolean
  allow_attendance_actions?: boolean
  allow_native_wifi_bssid?: boolean
  enterprise_quota?: boolean
}

export interface ArkmeTeamDataSpaceStats {
  stored_schema_version: number
  committed_seq: number
  doc_count: number
  total_bytes: number
}

export interface ArkmeTeamDataSpaceCollectionGrant {
  read?: boolean
  write?: boolean
  delete?: boolean
  actions?: string[]
  extra?: Record<string, unknown>
}

export interface ArkmeTeamDataSpaceCollectionGrantSpec {
  name: string
  owner_extension_id?: string
  can_grant_read: boolean
  can_grant_write: boolean
  can_grant_delete: boolean
  available_actions?: string[]
  write_policy: string
  delete_policy: string
  visibility_mode: string
  server_only_write?: boolean
  mountable: boolean
  write_enabled_in_env: boolean
}

/** Host-internal wire model from `jotmo-extension-publish` (NEVER send raw to renderer/tools/SDK). */
export interface ArkmeTeamDataSpaceWire {
  space_id: string
  team_id?: number
  team_epoch?: number
  slug: string
  display_name: string
  description?: string
  backing_namespace_key?: string
  source_extension_id?: string
  adopted_from_version?: string
  schema_version: number
  policy_revision: number
  status: string
  collection_names: string[]
  collection_policies?: Record<string, Record<string, unknown>>
  grantable_collections?: ArkmeTeamDataSpaceCollectionGrantSpec[]
  capabilities?: ArkmeTeamDataSpaceCapabilities
  stats?: ArkmeTeamDataSpaceStats
  created_by_user_id?: number
  created_at: number
  updated_at: number
}

/** Host-internal wire model from `jotmo-extension-publish` (NEVER send raw to renderer/tools/SDK). */
export interface ArkmeTeamDataSpaceBindingWire {
  binding_id: string
  team_id?: number
  team_epoch?: number
  space_id: string
  extension_id: string
  mount_key: string
  collection_grants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
  approved_version?: string
  approved_manifest_sha256?: string
  binding_revision: number
  status: string
  granted_by_user_id?: number
  extra?: Record<string, unknown>
  created_at: number
  updated_at: number
}

export interface ArkmeTeamDataSpacesListWire {
  team_id?: number
  can_manage_team: boolean
  items: ArkmeTeamDataSpaceWire[]
  has_more: boolean
  next_cursor?: string
}

export interface ArkmeTeamDataSpaceGetWire {
  team_id?: number
  can_manage_team: boolean
  space: ArkmeTeamDataSpaceWire
}

export interface ArkmeTeamDataSpaceAdoptWire {
  space: ArkmeTeamDataSpaceWire
  created: boolean
  already_adopted: boolean
}

export interface ArkmeTeamDataSpaceBindingGrantWire {
  team_id?: number
  created: boolean
  binding: ArkmeTeamDataSpaceBindingWire
}

export interface ArkmeTeamDataSpaceBindingRevokeWire {
  team_id?: number
  revoked: boolean
  binding: ArkmeTeamDataSpaceBindingWire
}

export interface ArkmeTeamDataSpaceBindingsListWire {
  team_id?: number
  can_manage_team: boolean
  items: ArkmeTeamDataSpaceBindingWire[]
  has_more: boolean
  next_cursor?: string
}

/** Safe projected view exposed to Renderer UI, DSH Tools, and Public Arkme SDK (zero raw team_id / backing_namespace_key / user IDs). */
export interface ArkmeTeamDataSpaceView {
  space_id: string
  team_ref: string
  slug: string
  display_name: string
  description?: string
  source_extension_id?: string
  adopted_from_version?: string
  schema_version: number
  policy_revision: number
  status: string
  collection_names: string[]
  grantable_collections?: ArkmeTeamDataSpaceCollectionGrantSpec[]
  capabilities?: ArkmeTeamDataSpaceCapabilities
  stats?: ArkmeTeamDataSpaceStats
  created_at: number
  updated_at: number
}

/** Safe projected binding view exposed to Renderer UI, DSH Tools, and Public Arkme SDK (zero raw team_id / granted_by_user_id). */
export interface ArkmeTeamDataSpaceBindingView {
  binding_id: string
  team_ref: string
  space_id: string
  extension_id: string
  mount_key: string
  collection_grants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
  approved_version?: string
  approved_manifest_sha256?: string
  binding_revision: number
  status: string
  extra?: Record<string, unknown>
  created_at: number
  updated_at: number
}

export interface ArkmeTeamDataSpacesListResult {
  team_ref: string
  can_manage_team: boolean
  items: ArkmeTeamDataSpaceView[]
  has_more: boolean
  next_cursor?: string
}

export interface ArkmeTeamDataSpaceGetResult {
  team_ref: string
  can_manage_team: boolean
  space: ArkmeTeamDataSpaceView
}

export interface ArkmeTeamDataSpaceAdoptResult {
  space: ArkmeTeamDataSpaceView
  created: boolean
  already_adopted: boolean
}

export interface ArkmeTeamDataSpaceBindingGrantResult {
  team_ref: string
  created: boolean
  binding: ArkmeTeamDataSpaceBindingView
}

export interface ArkmeTeamDataSpaceBindingRevokeResult {
  team_ref: string
  revoked: boolean
  binding: ArkmeTeamDataSpaceBindingView
}

export interface ArkmeTeamDataSpaceBindingsListResult {
  team_ref: string
  can_manage_team: boolean
  items: ArkmeTeamDataSpaceBindingView[]
  has_more: boolean
  next_cursor?: string
}
export type ArkmeExtensionChannel = 'stable' | 'beta'
export type ArkmeNativeCapability =
  | 'runtime_dependencies'
  | 'optional_dependencies'
  | 'bundled_dependencies'
  | 'peer_dependencies'
  | 'lifecycle_scripts'
  | 'bin'
  | 'native_addon'
  | 'profile_patch_override'
  | 'external_package_reference'
export type ArkmeExtensionCatalogSort = 'published_at' | 'rating' | 'comments' | 'opens' | 'created_at' | 'chat_fit'
export type MiniAppCatalogKind = 'app' | 'game'

export interface MiniAppRoomSummary {
  min_seats: number
  max_seats: number
  allow_spectators?: boolean
  realtime?: boolean
}
export type ArkmeExtensionClassificationStatus = 'unavailable' | 'building' | 'ready' | 'failed' | 'empty'
export type ArkmeExtensionPublisherRole = 'author' | 'importer'

export type MiniAppPlatformCapabilityTier = 'recommended' | 'optional' | 'required_migration'
export type MiniAppPlatformCapabilityStatus = 'supported' | 'not_adopted'

export interface MiniAppPlatformCapability {
  capability_id: string
  title: string
  tier: MiniAppPlatformCapabilityTier
  status: MiniAppPlatformCapabilityStatus
  introduced_at?: string
  summary?: string
  user_missing_hint?: string
  author_upgrade_hint?: string
  arko_upgrade_prompt?: string
}

export interface MiniAppCapabilityUpgradeOverview {
  capability_id: string
  title: string
  tier: MiniAppPlatformCapabilityTier
  affected_app_count: number
  author_upgrade_hint?: string
}

export interface MiniAppPendingCapabilityUpgradeSummary {
  pending_app_count: number
  capabilities?: MiniAppCapabilityUpgradeOverview[]
}

const KNOWN_MINIAPP_CAPABILITY_TITLES: Readonly<Record<string, string>> = {
  activity_semantic_v1: '应用内活动足迹',
  notification_v1: '小程序通知',
  native_ui_kit_v2: '原生交互组件 Kit v2',
  session_room_v1: '多人会话房间',
}

export function normalizePendingCapabilityUpgrades(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function resolvePendingCapabilityDetails(
  pendingIds: readonly string[] | undefined,
  platformCapabilities: readonly MiniAppPlatformCapability[] | undefined,
): MiniAppPlatformCapability[] {
  const capabilities = platformCapabilities ?? []
  if (pendingIds === undefined) {
    return capabilities.filter(
      cap => cap.status === 'not_adopted' && (cap.tier === 'recommended' || cap.tier === 'required_migration'),
    )
  }
  const normalizedIds = normalizePendingCapabilityUpgrades(pendingIds) ?? []
  if (normalizedIds.length === 0) return []
  const byId = new Map(capabilities.map(cap => [cap.capability_id, cap]))
  return normalizedIds.map(id => byId.get(id) ?? {
    capability_id: id,
    title: KNOWN_MINIAPP_CAPABILITY_TITLES[id] ?? id,
    tier: 'recommended',
    status: 'not_adopted',
  })
}

export function mergeFreshCapabilityCompat(
  fresh: {
    platform_capabilities?: MiniAppPlatformCapability[] | undefined
    pending_capability_upgrades?: readonly string[] | undefined
  },
  cached?: {
    platform_capabilities?: MiniAppPlatformCapability[] | undefined
    pending_capability_upgrades?: readonly string[] | undefined
  },
): {
  platform_capabilities?: MiniAppPlatformCapability[]
  pending_capability_upgrades?: string[]
} {
  const freshEvaluated = fresh.platform_capabilities !== undefined || fresh.pending_capability_upgrades !== undefined
  if (freshEvaluated) {
    const pendingUpgrades = fresh.pending_capability_upgrades !== undefined
      ? (normalizePendingCapabilityUpgrades(fresh.pending_capability_upgrades) ?? [])
      : []
    return {
      ...(fresh.platform_capabilities === undefined ? {} : { platform_capabilities: fresh.platform_capabilities }),
      pending_capability_upgrades: pendingUpgrades,
    }
  }
  const cachedPlatformCapabilities = cached?.platform_capabilities
  const cachedPendingUpgrades = cached?.pending_capability_upgrades !== undefined
    ? (normalizePendingCapabilityUpgrades(cached.pending_capability_upgrades) ?? [])
    : (cachedPlatformCapabilities !== undefined ? [] : undefined)
  return {
    ...(cachedPlatformCapabilities === undefined ? {} : { platform_capabilities: cachedPlatformCapabilities }),
    ...(cachedPendingUpgrades === undefined ? {} : { pending_capability_upgrades: cachedPendingUpgrades }),
  }
}

export interface ArkmeExtensionRatingSummary {
  average: number
  count: number
  /** Index 0..4 corresponds to 1..5 stars. */
  histogram: [number, number, number, number, number]
}

export interface ArkmeExtensionSource {
	type: 'github_repository'
	url: string
	label: string
	verification: 'publisher_attested'
}

export interface ArkmeExtensionShare {
	ref: string
	url: string
}

export interface ArkmeSharedExtensionPreview {
	preview_ref: string
	width: number
	height: number
}

/** Link-capability projection. It intentionally contains no extension_id or install facts. */
export interface ArkmeSharedExtensionDetail {
	name: string
	description: string
	visibility: 'private' | 'public'
	share_scope: 'link_readonly'
	latest_stable_version: string
	icon_ref?: string
	preview_images: ArkmeSharedExtensionPreview[]
	rating_summary: ArkmeExtensionRatingSummary
	source?: ArkmeExtensionSource
}

/** Optional author projection returned by GitHub-imported marketplace entries. */
export interface ArkmeExtensionSourceAuthor {
  name?: string
  avatar_url?: string
  profile_url?: string
}

export interface ArkmeExtensionManifest {
  format: typeof ARKME_EXTENSION_FORMAT
  format_version: typeof ARKME_EXTENSION_FORMAT_VERSION
  name: string
  description: string
  version: string
  runtime: {
    dsh: string
    arkme_provider_contract: number
  }
  halves: { host: boolean; client: boolean }
  permissions: string[]
  entrypoints: { host?: 'host.js'; client?: 'client.js' }
}

export interface ArkmeExtensionArtifact {
  bytes: Uint8Array
  artifactSha256: string
  manifestSha256: string
  manifest: ArkmeExtensionManifest
}

export interface ArkmeExtensionLatestPublish {
  publish_session_id?: string
  version?: string
  status: 'published' | 'validating' | 'pending_review' | 'uploading' | 'audit_rejected' | 'rejected' | 'expired' | 'revoked' | 'suspended' | string
  execution_state?: string
  error_code?: string
  error_message?: string
  validation_error_code?: string
  validation_error_message?: string
  audit_status?: string
  audit_risk_level?: string
  audit_reason?: string
  audit_categories?: string[]
  audit_evidence?: string[]
  revocation_reason?: string
  can_resume?: boolean
  updated_at?: number
}

export interface ArkmeExtensionCatalogItem {
  extension_id: string
  name: string
  description: string
  owner_user_id?: number
  owner_name?: string
  owner_arkme_id?: string
  owner_avatar_ref?: string
  owner_avatar_fallback?: ArkmeExtensionReviewAvatarFallback
  author_nick_name?: string
  author_head_img?: string
  publisher_type?: 'person' | 'team' | string
  publisher_team_id?: number
  public_published_at?: number
  source_author?: ArkmeExtensionSourceAuthor
  publisher_role?: ArkmeExtensionPublisherRole
  visibility: ArkmeExtensionVisibility
  status?: 'active' | 'pending_review' | 'audit_rejected' | 'suspended' | 'revoked' | 'trashed' | 'deleted'
  revocation_reason?: string
  latest_stable_version?: string
  version?: string
  channel?: ArkmeExtensionChannel
  manifest?: ArkmeExtensionManifest
  updated_at?: number
  created_at?: number
  latest_publish?: ArkmeExtensionLatestPublish
  comment_count?: number
  open_count?: number
  view_count?: number
  install_user_count?: number
  active_installer_count?: number
  top_installers?: ArkmeMiniAppTopInstallerPreview[]
  trust_tier?: 'community' | 'official' | 'system' | string
  installed_version?: string
  update_available?: boolean
  package_name?: string
  artifact_contract_version?: 2 | 3 | 4
  artifact_kind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz' | 'arkme-miniapp'
  miniapp_kind?: MiniAppCatalogKind
  miniapp_kind_source?: string
  room_summary?: MiniAppRoomSummary
  execution_model?: 'arkme-sandboxed' | 'dsh-native' | 'arkme-miniapp-webview' | 'arkme-system-online-web'
  native_capabilities?: ArkmeNativeCapability[]
  icon_ref?: string
  preview_cover_ref?: string
  preview_count?: number
  preview_images?: ArkmeExtensionPreviewItem[]
  preview_revision?: number
  rating_summary?: ArkmeExtensionRatingSummary
  platform_capabilities?: MiniAppPlatformCapability[]
  pending_capability_upgrades?: string[]
	source?: ArkmeExtensionSource
	share?: ArkmeExtensionShare
}

export interface ArkmeMiniAppTopInstallerPreview {
  user_id: number
  jotmo_id?: string
  nick_name?: string
  head_img?: string
}

export interface ArkmeMiniAppInstallerItem {
  user_id: number
  jotmo_id?: string
  nick_name?: string
  head_img?: string
  installed_at?: number
}

export interface ArkmeMiniAppInstallersPage {
  extension_id: string
  total_installers: number
  items: ArkmeMiniAppInstallerItem[]
  has_more: boolean
  next_cursor?: string
}

export interface ArkmeExtensionMetadataUpdateInput {
  name: string
  description: string
  visibility: ArkmeExtensionEditableVisibility
  clientMutationId: string
}

export interface ArkmeExtensionMetadataUpdateResult {
  extension: ArkmeExtensionCatalogItem
}

export interface ArkmeExtensionCatalogPage {
  publication_capabilities?: { publish_recovery?: boolean }
  items: ArkmeExtensionCatalogItem[]
  total: number
  next_cursor?: string
  pending_capability_upgrade_summary?: MiniAppPendingCapabilityUpgradeSummary
  capabilities?: {
    sorts: ArkmeExtensionCatalogSort[]
    cursor: boolean
  }
}

export interface ArkmeExtensionClassificationCategory {
  category_id: string
  name: string
  description?: string
  extension_count: number
  level?: number
}

export interface ArkmeExtensionClassificationTree {
  status: ArkmeExtensionClassificationStatus
  categories: ArkmeExtensionClassificationCategory[]
  total_extensions: number
  total_categories: number
  updated_at?: number
  message?: string
  progress?: {
    total: number
    processed: number
    percentage: number
    stage?: string
  }
}

export interface ArkmeExtensionClassificationPage extends ArkmeExtensionCatalogPage {
  category_id: string
  category_name?: string
  status?: ArkmeExtensionClassificationStatus
  limit: number
  offset: number
}

export type ArkmeExtensionAuditTrigger = 'market_detail' | 'tool'
export type ArkmeExtensionAuditVerdict = 'pass' | 'review' | 'reject'
export type ArkmeExtensionAuditRiskLevel = 'low' | 'medium' | 'high' | 'critical'

export interface ArkmeExtensionAuditResult {
  extension_id: string
  version?: string
  trigger: ArkmeExtensionAuditTrigger
  verdict: ArkmeExtensionAuditVerdict
  risk_level: ArkmeExtensionAuditRiskLevel
  summary: string
  reasons: string[]
  recommendations: string[]
  source_reviewed: boolean
  source_scope: 'public_detail_only' | 'public_source_reference' | 'published_source_snapshot'
  model?: {
    provider: string
    model: string
    name?: string
  }
  audited_at_millis: number
}

/** Browser/SDK-safe extension review projection. Record UIDs remain inside the Host. */
export interface ArkmeExtensionReviewAvatarFallback {
  kind: 'phone_default'
  colorIndex: number
  label: string
}

export interface ArkmeExtensionReviewItem {
  reviewRef: string
  parentReviewRef?: string
  authorName: string
  authorArkmeId?: string
  authorAvatarRef?: string
  authorAvatarFallback?: ArkmeExtensionReviewAvatarFallback
  textContent: string
  rating: number
  createdAtMillis: number
}

export interface ArkmeExtensionReviewPage {
  items: ArkmeExtensionReviewItem[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
  nextOffset?: number
  ratingSummary: ArkmeExtensionRatingSummary
}

export interface ArkmeExtensionReviewCreateResult {
  review: ArkmeExtensionReviewItem
  ratingSummary: ArkmeExtensionRatingSummary
  idempotentReplay: boolean
}

export interface ArkmeExtensionReviewCreateInput {
  extensionId: string
  textContent: string
  rating?: number
  parentReviewRef?: string
  clientMutationId: string
}

export type ArkmeExtensionReviewOperationState = 'record_pending' | 'registry_pending' | 'failed'

/** Host-only durable operation; adapters must never expose record UIDs. */
export interface ArkmeExtensionReviewOperation {
  extensionId: string
  recordUid: string
  parentReviewId?: string
  textContent: string
  rating?: number
  clientMutationId: string
  state: ArkmeExtensionReviewOperationState
  attempts: number
  createdAtMillis: number
  lastError?: string
}

export interface ArkmeExtensionReviewWireItem {
  extension_id: string
  review_id: string
  parent_review_id?: string
  user_id: number
  text_content: string
  rating: number
  created_at: number
}

export interface ArkmeExtensionReviewWirePage {
  items: ArkmeExtensionReviewWireItem[]
  total: number
  limit: number
  offset: number
  has_more: boolean
  rating_summary: ArkmeExtensionRatingSummary
}

export interface ArkmeExtensionReviewWireCreateResult {
  review: ArkmeExtensionReviewWireItem
  rating_summary: ArkmeExtensionRatingSummary
  idempotent_replay: boolean
}

export interface ArkmeExtensionPublishSession {
  publish_session_id: string
  extension_id: string
  upload_url: string
  upload_method?: 'PUT'
  upload_headers?: Record<string, string>
  expires_at: string | number
  version?: string
  status?: string
  idempotent_replay?: boolean
}

export interface ArkmeExtensionUploadSlot {
  url: string
  method: 'PUT'
  headers?: Record<string, string>
  expires_at: string | number
}

export interface ArkmeBundlePublishSession {
  publish_session_id: string
  extension_id: string
  version?: string
  status?: string
  idempotent_replay?: boolean
  share?: ArkmeExtensionShare
  bundle_upload?: ArkmeExtensionUploadSlot
  source_upload?: ArkmeExtensionUploadSlot
}

export interface ArkmeExtensionPublishResult {
  publish_session_id?: string
  extension_id: string
  version: string
  status: 'uploading' | 'validating' | 'published' | 'rejected' | 'audit_rejected' | 'revoked' | 'expired'
  execution_state?: 'uploading' | 'running' | 'failed' | 'interrupted' | 'published' | 'rejected' | 'audit_rejected' | 'revoked' | 'expired' | 'unknown'
  phase?: string
  error_code?: string
  error_message?: string
  can_resume?: boolean
  retry_after_millis?: number
  attempt_deadline?: number
  recovery_expires_at?: number
  audit_checked_at?: number | string
  audit_model?: string
  signature?: string
  signing_key_id?: string
  published_at?: number
  artifact_sha256?: string
  manifest_sha256?: string
  artifact_contract_version?: 2 | 3
  artifact_kind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz'
  package_name?: string
  execution_model?: 'arkme-sandboxed' | 'dsh-native'
  bundle_sha256?: string
  package_json_sha256?: string
  source_sha256?: string
  native_capabilities?: ArkmeNativeCapability[]
  validation_error_code?: string
  validation_error_message?: string
	source?: ArkmeExtensionSource
	share?: ArkmeExtensionShare
}

export interface ArkmeExtensionPublishPage {
  items: ArkmeExtensionPublishResult[]
  limit: number
  offset: number
  has_more: boolean
}

export interface ArkmeExtensionDeleteResult {
  extension_id: string
  status: 'deleted'
  deleted_at: number
}

/** Complete user-visible deletion result after cloud soft-delete and local reference cleanup. */
export interface ArkmeExtensionCompleteDeleteResult extends ArkmeExtensionDeleteResult {
  installed: false
  active: false
  references_removed: true
  removed_source_count: number
  restart_required: boolean
  message: string
}

export type ArkmeExtensionIconMediaType = 'image/png' | 'image/jpeg' | 'image/webp'

export interface ArkmeExtensionIconUploadSession {
  icon_upload_session_id: string
  extension_id: string
  status: 'uploading' | 'applied' | 'rejected' | 'expired'
  icon_ref?: string
  upload_url?: string
  upload_method?: 'PUT'
  upload_headers?: Record<string, string>
  expires_at: string | number
  idempotent_replay?: boolean
}

export interface ArkmeExtensionIconResult {
  icon_upload_session_id: string
  extension_id: string
  status: 'applied'
  icon_ref: string
  content_type: ArkmeExtensionIconMediaType
  icon_size: number
  icon_sha256: string
  width?: number
  height?: number
  updated_at: number
}

export interface ArkmeExtensionIconResolution {
  extension_id: string
  icon_ref: string
  content_type: ArkmeExtensionIconMediaType
  icon_size: number
  icon_sha256: string
  width: number
  height: number
  download_url: string
  download_headers?: Record<string, string>
  expires_at: string | number
}

export interface ArkmeExtensionIconBytes {
  extensionId: string
  iconRef: string
  mediaType: ArkmeExtensionIconMediaType
  data: Uint8Array
}

export type ArkmeExtensionPreviewMediaType = 'image/png' | 'image/jpeg' | 'image/webp'

export interface ArkmeExtensionPreviewItem {
  preview_ref: string
  content_type: ArkmeExtensionPreviewMediaType
  preview_size: number
  width: number
  height: number
  created_at: number
}

export interface ArkmeExtensionPreviewGallery {
  extension_id: string
  applied_preview_ref?: string
  preview_images: ArkmeExtensionPreviewItem[]
  preview_revision: number
}

export interface ArkmeExtensionPreviewUploadSession {
  preview_upload_session_id: string
  extension_id: string
  status: 'uploading' | 'applied' | 'rejected' | 'expired'
  preview_ref?: string
  upload_url?: string
  upload_method?: 'PUT'
  upload_headers?: Record<string, string>
  expires_at: string | number
  idempotent_replay?: boolean
}

export interface ArkmeExtensionPreviewResolution {
  extension_id: string
  preview_ref: string
  content_type: ArkmeExtensionPreviewMediaType
  preview_size: number
  preview_sha256: string
  width: number
  height: number
  download_url: string
  download_headers?: Record<string, string>
  expires_at: string | number
}

export interface ArkmeExtensionPreviewBytes {
  extensionId: string
  previewRef: string
  mediaType: ArkmeExtensionPreviewMediaType
  data: Uint8Array
}

export interface ArkmeExtensionInstallResolution {
  extension_id: string
  version: string
  artifact_url: string
  artifact_headers?: Record<string, string>
  artifact_expires_at?: string | number
  artifact_size?: number
  artifact_sha256: string
  manifest_sha256: string
  manifest: ArkmeExtensionManifest
  signature: string
  signing_key_id: string
  published_at: number
  revoked: boolean
  revocation_reason?: string
  artifact_contract_version?: 2 | 3
  artifact_kind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz'
  package_name?: string
  execution_model?: 'arkme-sandboxed' | 'dsh-native'
  bundle_url?: string
  bundle_headers?: Record<string, string>
  bundle_expires_at?: string | number
  bundle_size?: number
  bundle_sha256?: string
  package_json_sha256?: string
  source_sha256?: string
  native_capabilities?: ArkmeNativeCapability[]
  requires_native_confirmation?: boolean
  audit_status?: 'approved' | 'warning' | 'rejected'
  audit_risk_level?: ArkmeExtensionAuditRiskLevel
  audit_reason?: string
  platform_capabilities?: MiniAppPlatformCapability[]
  pending_capability_upgrades?: string[]
}

export interface ArkmeExtensionInstallPreview {
  extension_id: string
  version: string
  artifact_contract_version?: 2 | 3
  artifact_kind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz'
  artifact_size?: number
  manifest: ArkmeExtensionManifest
  revoked: boolean
  revocation_reason?: string
  package_name?: string
  execution_model?: 'arkme-sandboxed' | 'dsh-native'
  bundle_size?: number
  requires_native_confirmation?: boolean
  native_capabilities?: ArkmeNativeCapability[]
  audit_status?: 'approved' | 'warning' | 'rejected'
  audit_risk_level?: ArkmeExtensionAuditRiskLevel
  audit_reason?: string
  platform_capabilities?: MiniAppPlatformCapability[]
  pending_capability_upgrades?: string[]
}

export interface ArkmeInstalledExtension {
  extensionId: string
  installedVersion: string
  artifactSha256: string
  artifactPath: string
  manifest: ArkmeExtensionManifest
  enabled: boolean
  active: boolean
  dynamicPluginId?: string
  dynamicPackageId?: string
  profilePackageName?: string
  profileBundlePath?: string
  executionModel?: 'arkme-sandboxed' | 'dsh-native'
  artifactContractVersion?: 2 | 3
  nativeCapabilities?: ArkmeNativeCapability[]
  packageJsonSha256?: string
  sourceSha256?: string
  permissionSnapshot: string[]
  updateChannel: ArkmeExtensionChannel
  installedAtMillis: number
  lastCheckedAtMillis: number
  lastError?: string
}

/** Browser/model-safe projection. Host filesystem paths and Dynamic Cordis IDs stay private. */
export const ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE = '插件运行失败，已自动停用。'

export interface ArkmeExtensionUnavailableView {
  code: 'runtime-load-failed'
  message: typeof ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE
}

export type ArkmeInstalledExtensionView = Pick<
  ArkmeInstalledExtension,
  | 'extensionId'
  | 'installedVersion'
  | 'manifest'
  | 'enabled'
  | 'active'
  | 'artifactContractVersion'
  | 'nativeCapabilities'
  | 'permissionSnapshot'
  | 'updateChannel'
  | 'installedAtMillis'
  | 'lastCheckedAtMillis'
> & {
  unavailable?: ArkmeExtensionUnavailableView
  restartRequired?: boolean
}

export interface ArkmeExtensionEnabledResult {
  extension_id: string
  installed: true
  enabled: boolean
  active: boolean
  restart_required: boolean
  message: string
  unavailable?: ArkmeExtensionUnavailableView
}

export interface ArkmeExtensionEnabledState {
  extension_id: string
  installed: boolean
  enabled: boolean
  active: boolean
  restart_required?: boolean
  unavailable?: ArkmeExtensionUnavailableView
}

export interface ArkmeExtensionUpdateResolution {
  extension_id: string
  installed_version: string
  latest_version?: string
  update_available: boolean
  revoked: boolean
  revocation_reason?: string
  permissions_added?: string[]
}

export type ArkmeExtensionInstallPhase =
  | 'resolving'
  | 'downloading'
  | 'verifying'
  | 'persisting'
  | 'registering'
  | 'applying'
  | 'paused'
  | 'awaiting-approval'
  | 'installed'
  | 'active'
  | 'failed'

export interface ArkmeExtensionInstallProgress {
  phase: ArkmeExtensionInstallPhase
  version?: string
  downloadedBytes?: number
  totalBytes?: number
  message?: string
}

export interface ArkmeExtensionInstallTaskSnapshot extends ArkmeExtensionInstallProgress {
  taskId: string
  extensionId: string
  sessionId: string
  done: boolean
  updatedAtMillis: number
  result?: {
    installed: boolean
    active: boolean
    approvalRequired: boolean
    restartRequired: boolean
  }
  error?: { code: string; message: string; retryable: boolean }
}

export interface DynamicCordisPackageInspectionLike {
  pluginId: string
  packageId: string
  name: string
  purpose: string
  code: { host?: string; client?: string }
  currentPackageId?: string
  activeRun?: { pluginRunId: string; packageId: string }
}

export interface DynamicCordisInventoryPackageLike {
  packageId: string
  name: string
  purpose: string
  hasHostHalf: boolean
  hasClientHalf: boolean
}

export interface DynamicCordisInventoryRowLike {
  pluginId: string
  agentId: string
  packages: DynamicCordisInventoryPackageLike[]
  currentPackageId?: string
  nextPackageId?: string
  activeRun?: { pluginRunId: string; packageId: string }
}

export interface DynamicCordisRunnerLike {
  inventory?(): DynamicCordisInventoryRowLike[]
  inspectPackage(agent: unknown, pluginId: string, packageId: string): DynamicCordisPackageInspectionLike
  define(request: {
    sessionId: string
    plugin: { kind: 'new'; idPrefix: string } | { kind: 'existing'; pluginId: string }
    name: string
    purpose: string
    code: { host?: string; client?: string }
  }): { pluginId: string; packageId: string }
  run(
    agent: unknown,
    pluginId: string,
    packageId: string,
    mode: 'run' | 'update',
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    status?: 'awaiting-approval' | 'starting' | 'running'
    pluginId?: string
    packageId?: string
    message?: string
  }>
  undefine?(agent: unknown, pluginId: string): Promise<{
    ok: boolean
    wasRunning?: boolean
    reason?: string
    message?: string
  }>
}
