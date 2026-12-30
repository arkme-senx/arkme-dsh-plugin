import { ArkmePluginError } from '../arkme-service.js'
import type {
  ArkmeTeamDataSpaceAdoptResult,
  ArkmeTeamDataSpaceAdoptWire,
  ArkmeTeamDataSpaceBindingGrantResult,
  ArkmeTeamDataSpaceBindingGrantWire,
  ArkmeTeamDataSpaceBindingRevokeResult,
  ArkmeTeamDataSpaceBindingRevokeWire,
  ArkmeTeamDataSpaceBindingView,
  ArkmeTeamDataSpaceBindingWire,
  ArkmeTeamDataSpaceBindingsListResult,
  ArkmeTeamDataSpaceBindingsListWire,
  ArkmeTeamDataSpaceCollectionGrant,
  ArkmeTeamDataSpaceGetResult,
  ArkmeTeamDataSpaceGetWire,
  ArkmeTeamDataSpaceView,
  ArkmeTeamDataSpaceWire,
  ArkmeTeamDataSpacesListResult,
  ArkmeTeamDataSpacesListWire,
} from './types.js'

const TEAM_DATA_SPACE_ID_RE = /^tds_[0-9a-f]{32}$/
const TEAM_DATA_SPACE_BINDING_ID_RE = /^tdsb_[0-9a-f]{32}$/
const TEAM_DATA_SPACE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const COLLECTION_NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/

export interface TeamDataSpaceWireClient {
  listTeamDataSpaces(input: {
    team_id: number
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpacesListWire>
  getTeamDataSpace(input: {
    team_id: number
    space_id?: string
    slug?: string
    source_extension_id?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpaceGetWire>
  adoptTeamDataSpace(input: {
    team_id: number
    source_extension_id: string
    slug: string
    display_name?: string
    description?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpaceAdoptWire>
  listTeamDataSpaceBindings(input: {
    team_id: number
    space_id?: string
    extension_id?: string
    include_revoked?: boolean
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpaceBindingsListWire>
  grantTeamDataSpaceBinding(input: {
    team_id: number
    space_id: string
    extension_id: string
    mount_key: string
    approved_version?: string
    collection_grants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpaceBindingGrantWire>
  revokeTeamDataSpaceBinding(input: {
    team_id: number
    binding_id: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<ArkmeTeamDataSpaceBindingRevokeWire>
}

export interface TeamDataSpaceHostOwnerDeps {
  resolveTeamRefs(teamRefs: readonly string[], signal?: AbortSignal): Promise<{ teamIds: number[] }>
  client: TeamDataSpaceWireClient
}

export function validateTeamDataSpaceRef(teamRef: string): string {
  const normalized = teamRef.trim()
  if (normalized === '') {
    throw new ArkmePluginError('team-data-space-team-invalid', '请选择有效的团队引用（teamRef）', false, 400)
  }
  return normalized
}

export function validateTeamDataSpaceSlug(slug: string, fieldLabel = 'slug'): string {
  const normalized = slug.trim()
  if (!TEAM_DATA_SPACE_SLUG_RE.test(normalized)) {
    throw new ArkmePluginError(
      'team-data-space-slug-invalid',
      `${fieldLabel} 须为 2..48 位小写字母、数字、下划线或短横线，且以字母或数字开头`,
      false,
      400,
    )
  }
  return normalized
}

export function validateTeamDataSpaceId(spaceId: string): string {
  const normalized = spaceId.trim()
  if (!TEAM_DATA_SPACE_ID_RE.test(normalized)) {
    throw new ArkmePluginError('team-data-space-id-invalid', '无效的共享数据空间 ID（应为 tds_<32位小写十六进制>）', false, 400)
  }
  return normalized
}

export function validateTeamDataSpaceBindingId(bindingId: string): string {
  const normalized = bindingId.trim()
  if (!TEAM_DATA_SPACE_BINDING_ID_RE.test(normalized)) {
    throw new ArkmePluginError('team-data-space-binding-id-invalid', '无效的绑定 ID（应为 tdsb_<32位小写十六进制>）', false, 400)
  }
  return normalized
}

export function validateTeamDataSpaceMiniAppId(extensionId: string, label = 'extensionId'): string {
  const normalized = extensionId.trim()
  if (!MINIAPP_ID_RE.test(normalized)) {
    throw new ArkmePluginError('team-data-space-extension-invalid', `${label} 格式无效（应为 mp-<32位小写十六进制>）`, false, 400)
  }
  return normalized
}

export function sanitizeReadOnlyCollectionGrants(
  raw: Record<string, ArkmeTeamDataSpaceCollectionGrant>,
): Record<string, ArkmeTeamDataSpaceCollectionGrant> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('team-data-space-grants-invalid', 'collectionGrants 必须为非空对象', false, 400)
  }
  const out: Record<string, ArkmeTeamDataSpaceCollectionGrant> = {}
  const entries = Object.entries(raw)
  if (entries.length === 0 || entries.length > 32) {
    throw new ArkmePluginError('team-data-space-grants-invalid', 'collectionGrants 集合数量须在 1..32 之间', false, 400)
  }
  for (const [rawName, grant] of entries) {
    const colName = rawName.trim()
    if (!COLLECTION_NAME_RE.test(colName) || colName === 'attendance_devices') {
      throw new ArkmePluginError('team-data-space-grants-invalid', `集合名不合法或不允许外部挂载：${rawName}`, false, 400)
    }
    if (!grant || typeof grant !== 'object' || Array.isArray(grant) || grant.read !== true) {
      throw new ArkmePluginError('team-data-space-grants-invalid', `集合「${colName}」必须显式授予 read: true`, false, 400)
    }
    if (grant.write === true || grant.delete === true || (Array.isArray(grant.actions) && grant.actions.length > 0)) {
      throw new ArkmePluginError('team-data-space-mount-read-only', '当前阶段共享数据空间挂载仅支持只读授权（read: true）', false, 400)
    }
    out[colName] = { read: true }
  }
  return out
}

/** Strips raw `team_id`, `team_epoch`, `backing_namespace_key`, and `created_by_user_id`. */
export function projectTeamDataSpace(wire: ArkmeTeamDataSpaceWire, teamRef: string): ArkmeTeamDataSpaceView {
  return {
    space_id: wire.space_id,
    team_ref: teamRef,
    slug: wire.slug,
    display_name: wire.display_name,
    ...(wire.description ? { description: wire.description } : {}),
    ...(wire.source_extension_id ? { source_extension_id: wire.source_extension_id } : {}),
    ...(wire.adopted_from_version ? { adopted_from_version: wire.adopted_from_version } : {}),
    schema_version: wire.schema_version,
    policy_revision: wire.policy_revision,
    status: wire.status,
    collection_names: Array.isArray(wire.collection_names) ? [...wire.collection_names] : [],
    ...(wire.capabilities ? { capabilities: { ...wire.capabilities } } : {}),
    ...(wire.stats ? { stats: { ...wire.stats } } : {}),
    created_at: wire.created_at,
    updated_at: wire.updated_at,
  }
}

/** Strips raw `team_id`, `team_epoch`, and `granted_by_user_id`. */
export function projectTeamDataSpaceBinding(wire: ArkmeTeamDataSpaceBindingWire, teamRef: string): ArkmeTeamDataSpaceBindingView {
  const safeGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant> = {}
  if (wire.collection_grants && typeof wire.collection_grants === 'object') {
    for (const [k, g] of Object.entries(wire.collection_grants)) {
      safeGrants[k] = {
        ...(g.read ? { read: true } : {}),
        ...(g.write ? { write: true } : {}),
        ...(g.delete ? { delete: true } : {}),
        ...(Array.isArray(g.actions) && g.actions.length > 0 ? { actions: [...g.actions] } : {}),
      }
    }
  }
  return {
    binding_id: wire.binding_id,
    team_ref: teamRef,
    space_id: wire.space_id,
    extension_id: wire.extension_id,
    mount_key: wire.mount_key,
    collection_grants: safeGrants,
    ...(wire.approved_version ? { approved_version: wire.approved_version } : {}),
    ...(wire.approved_manifest_sha256 ? { approved_manifest_sha256: wire.approved_manifest_sha256 } : {}),
    binding_revision: wire.binding_revision,
    status: wire.status,
    created_at: wire.created_at,
    updated_at: wire.updated_at,
  }
}

function clampListLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return 50
  return Math.min(100, Math.max(1, Math.trunc(limit)))
}

/**
 * Single Host business owner shared across Host Routes (UI), DSH Session Tools, and Public Arkme SDK.
 * Resolves opaque `teamRef` -> numeric `team_id` strictly inside Host memory and never emits raw
 * `team_id`, `team_epoch`, `backing_namespace_key`, or user IDs across trust boundaries.
 */
function callOptions(expectedUserId?: number): { expectedUserId: number } | undefined {
  return typeof expectedUserId === 'number' && Number.isSafeInteger(expectedUserId) && expectedUserId > 0
    ? { expectedUserId }
    : undefined
}

export function createTeamDataSpaceHostOwner(deps: TeamDataSpaceHostOwnerDeps) {
  async function resolveTeamId(teamRef: string, signal?: AbortSignal): Promise<{ teamRef: string; teamId: number }> {
    const safeRef = validateTeamDataSpaceRef(teamRef)
    const resolved = await deps.resolveTeamRefs([safeRef], signal)
    const teamId = resolved.teamIds[0] ?? 0
    if (!Number.isSafeInteger(teamId) || teamId <= 0) {
      throw new ArkmePluginError('team-data-space-team-invalid', '当前账号无法解析目标团队权限，请确认团队引用有效', false, 403)
    }
    return { teamRef: safeRef, teamId }
  }

  return {
    async list(input: { teamRef: string; limit?: number; cursor?: string; expectedUserId?: number }, signal?: AbortSignal): Promise<ArkmeTeamDataSpacesListResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const cursor = input.cursor?.trim() ?? ''
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.listTeamDataSpaces({
          team_id: teamId,
          limit: clampListLimit(input.limit),
          ...(cursor ? { cursor } : {}),
        }, signal, opts)
        : await deps.client.listTeamDataSpaces({
          team_id: teamId,
          limit: clampListLimit(input.limit),
          ...(cursor ? { cursor } : {}),
        }, signal)
      return {
        team_ref: teamRef,
        can_manage_team: res.can_manage_team === true,
        items: (Array.isArray(res.items) ? res.items : []).map(item => projectTeamDataSpace(item, teamRef)),
        has_more: res.has_more === true,
        ...(res.next_cursor ? { next_cursor: res.next_cursor } : {}),
      }
    },

    async get(input: {
      teamRef: string
      spaceId?: string
      slug?: string
      sourceExtensionId?: string
      expectedUserId?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamDataSpaceGetResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const spaceId = input.spaceId?.trim() ?? ''
      const slug = input.slug?.trim() ?? ''
      const sourceExtensionId = input.sourceExtensionId?.trim() ?? ''
      if (!spaceId && !slug && !sourceExtensionId) {
        throw new ArkmePluginError('team-data-space-locator-missing', '查询共享数据空间需提供 spaceId、slug 或 sourceExtensionId 之一', false, 400)
      }
      const payload = {
        team_id: teamId,
        ...(spaceId ? { space_id: validateTeamDataSpaceId(spaceId) } : {}),
        ...(slug ? { slug: validateTeamDataSpaceSlug(slug) } : {}),
        ...(sourceExtensionId ? { source_extension_id: validateTeamDataSpaceMiniAppId(sourceExtensionId, 'sourceExtensionId') } : {}),
      }
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.getTeamDataSpace(payload, signal, opts)
        : await deps.client.getTeamDataSpace(payload, signal)
      return {
        team_ref: teamRef,
        can_manage_team: res.can_manage_team === true,
        space: projectTeamDataSpace(res.space, teamRef),
      }
    },

    async adopt(input: {
      teamRef: string
      sourceExtensionId: string
      slug: string
      displayName?: string
      description?: string
      expectedUserId?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamDataSpaceAdoptResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const sourceExtensionId = validateTeamDataSpaceMiniAppId(input.sourceExtensionId, 'sourceExtensionId')
      const slug = validateTeamDataSpaceSlug(input.slug)
      const displayName = input.displayName?.trim() ?? ''
      const description = input.description?.trim() ?? ''
      if ([...displayName].length > 40) {
        throw new ArkmePluginError('team-data-space-display-name-invalid', '显示名称长度不能超过 40 个字符', false, 400)
      }
      if ([...description].length > 160) {
        throw new ArkmePluginError('team-data-space-description-invalid', '描述长度不能超过 160 个字符', false, 400)
      }
      const payload = {
        team_id: teamId,
        source_extension_id: sourceExtensionId,
        slug,
        ...(displayName ? { display_name: displayName } : {}),
        ...(description ? { description } : {}),
      }
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.adoptTeamDataSpace(payload, signal, opts)
        : await deps.client.adoptTeamDataSpace(payload, signal)
      return {
        space: projectTeamDataSpace(res.space, teamRef),
        created: res.created === true,
        already_adopted: res.already_adopted === true,
      }
    },

    async listBindings(input: {
      teamRef: string
      spaceId?: string
      extensionId?: string
      includeRevoked?: boolean
      limit?: number
      cursor?: string
      expectedUserId?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamDataSpaceBindingsListResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const spaceId = input.spaceId?.trim() ?? ''
      const extensionId = input.extensionId?.trim() ?? ''
      const cursor = input.cursor?.trim() ?? ''
      const payload = {
        team_id: teamId,
        ...(spaceId ? { space_id: validateTeamDataSpaceId(spaceId) } : {}),
        ...(extensionId ? { extension_id: validateTeamDataSpaceMiniAppId(extensionId) } : {}),
        ...(input.includeRevoked === true ? { include_revoked: true } : {}),
        limit: clampListLimit(input.limit),
        ...(cursor ? { cursor } : {}),
      }
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.listTeamDataSpaceBindings(payload, signal, opts)
        : await deps.client.listTeamDataSpaceBindings(payload, signal)
      return {
        team_ref: teamRef,
        can_manage_team: res.can_manage_team === true,
        items: (Array.isArray(res.items) ? res.items : []).map(item => projectTeamDataSpaceBinding(item, teamRef)),
        has_more: res.has_more === true,
        ...(res.next_cursor ? { next_cursor: res.next_cursor } : {}),
      }
    },

    async grantBinding(input: {
      teamRef: string
      spaceId: string
      extensionId: string
      mountKey: string
      approvedVersion?: string
      collectionGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
      expectedUserId?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamDataSpaceBindingGrantResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const spaceId = validateTeamDataSpaceId(input.spaceId)
      const extensionId = validateTeamDataSpaceMiniAppId(input.extensionId)
      const mountKey = validateTeamDataSpaceSlug(input.mountKey, 'mountKey')
      if (mountKey === 'default') {
        throw new ArkmePluginError('team-data-space-mount-key-invalid', 'mountKey 不可使用保留名 default', false, 400)
      }
      const collectionGrants = sanitizeReadOnlyCollectionGrants(input.collectionGrants)
      const approvedVersion = input.approvedVersion?.trim() ?? ''
      const payload = {
        team_id: teamId,
        space_id: spaceId,
        extension_id: extensionId,
        mount_key: mountKey,
        ...(approvedVersion ? { approved_version: approvedVersion } : {}),
        collection_grants: collectionGrants,
      }
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.grantTeamDataSpaceBinding(payload, signal, opts)
        : await deps.client.grantTeamDataSpaceBinding(payload, signal)
      return {
        team_ref: teamRef,
        created: res.created === true,
        binding: projectTeamDataSpaceBinding(res.binding, teamRef),
      }
    },

    async revokeBinding(input: {
      teamRef: string
      bindingId: string
      expectedUserId?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamDataSpaceBindingRevokeResult> {
      const { teamRef, teamId } = await resolveTeamId(input.teamRef, signal)
      const bindingId = validateTeamDataSpaceBindingId(input.bindingId)
      const payload = {
        team_id: teamId,
        binding_id: bindingId,
      }
      const opts = callOptions(input.expectedUserId)
      const res = opts
        ? await deps.client.revokeTeamDataSpaceBinding(payload, signal, opts)
        : await deps.client.revokeTeamDataSpaceBinding(payload, signal)
      return {
        team_ref: teamRef,
        revoked: res.revoked === true,
        binding: projectTeamDataSpaceBinding(res.binding, teamRef),
      }
    },
  }
}
