// PARITY_SPEC: docs/feature-parity/team-miniapp-admin.md (跨端对齐必读：团队归属小程序全生命周期统一 Host Owner，禁向渲染层/工具/SDK泄露裸 team_id)
import { ArkmePluginError } from '../arkme-service.js'
import type {
  ArkmeMiniAppDetailView,
  ArkmeMiniAppDetailWire,
  ArkmeMiniAppIconRegenerateResult,
  ArkmeMiniAppPublishPublicResult,
  ArkmeMiniAppPublishTeamResult,
  ArkmeMiniAppPurgeResult,
  ArkmeMiniAppRestoreResult,
  ArkmeMiniAppTrashListResult,
  ArkmeMiniAppTrashListWire,
  ArkmeMiniAppTrashResult,
  ArkmeMiniAppUnpublishResult,
  ArkmeTeamManagedMiniAppItemView,
  ArkmeTeamManagedMiniAppItemWire,
  ArkmeTeamManagedMiniAppsListResult,
  ArkmeTeamManagedMiniAppsListWire,
  ArkmeTeamMiniAppStateFilter,
} from './types.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const ALLOWED_STATE_FILTERS = new Set<ArkmeTeamMiniAppStateFilter>(['all', 'published', 'offline', 'review', 'trashed'])

export interface TeamMiniAppAdminWireClient {
  getMiniAppDetail(input: { extension_id: string }, signal?: AbortSignal): Promise<ArkmeMiniAppDetailWire>
  listTeamManagedMiniApps(input: {
    team_id: number
    state_filter?: ArkmeTeamMiniAppStateFilter
    search?: string
    limit?: number
    offset?: number
  }, signal?: AbortSignal): Promise<ArkmeTeamManagedMiniAppsListWire>
  publishMiniAppTeam(input: {
    extension_id: string
    team_id: number
    version?: string
    name?: string
    description?: string
    age_rating?: string
  }, signal?: AbortSignal): Promise<ArkmeMiniAppPublishTeamResult>
  publishMiniAppPublic(input: {
    extension_id: string
    version?: string
    name?: string
    description?: string
    age_rating?: string
    publisher_type?: 'person' | 'team'
    team_id?: number
    show_creation_context?: boolean
    selected_context_message_ids?: string[]
  }, signal?: AbortSignal): Promise<ArkmeMiniAppPublishPublicResult>
  unpublishMiniAppToPrivate(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<ArkmeMiniAppUnpublishResult>
  trashMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<ArkmeMiniAppTrashResult>
  listTrashedMiniApps(input: {
    team_id?: number
    limit?: number
    offset?: number
  }, signal?: AbortSignal): Promise<ArkmeMiniAppTrashListWire>
  restoreTrashedMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<ArkmeMiniAppRestoreResult>
  purgeTrashedMiniApps(input: {
    team_id?: number
    extension_id?: string
    purge_all?: boolean
  }, signal?: AbortSignal): Promise<ArkmeMiniAppPurgeResult>
  updateMiniAppMetadata(input: {
    extension_id: string
    name: string
    description: string
    visibility: 'private' | 'team' | 'public'
    client_mutation_id: string
  }, signal?: AbortSignal): Promise<{ extension: Record<string, unknown> }>
  regenerateMiniAppIcon(input: {
    extension_id: string
    prompt?: string
  }, signal?: AbortSignal): Promise<ArkmeMiniAppIconRegenerateResult>
}

export interface TeamMiniAppAdminHostOwnerDeps {
  resolveTeamRefs(teamRefs: readonly string[], signal?: AbortSignal): Promise<{ teamIds: number[] }>
  projectTeamId?(teamId: number, candidateTeamRef?: string, signal?: AbortSignal): Promise<string | undefined>
  client: TeamMiniAppAdminWireClient
}

export function validateTeamMiniAppId(extensionId: string): string {
  const normalized = extensionId.trim()
  if (!MINIAPP_ID_RE.test(normalized)) {
    throw new ArkmePluginError('miniapp-id-invalid', '无效的小程序 ID（应为 mp-<32位小写十六进制>）', false, 400)
  }
  return normalized
}

export function normalizeTeamMiniAppStateFilter(raw?: string): ArkmeTeamMiniAppStateFilter {
  const normalized = (raw ?? '').trim().toLowerCase() as ArkmeTeamMiniAppStateFilter | ''
  if (normalized === '') return 'all'
  if (!ALLOWED_STATE_FILTERS.has(normalized)) {
    throw new ArkmePluginError('miniapp-state-filter-invalid', '不支持的团队小程序状态筛选（仅支持 all/published/offline/review/trashed）', false, 400)
  }
  return normalized
}

function projectManagedItem(wire: ArkmeTeamManagedMiniAppItemWire, teamRef: string): ArkmeTeamManagedMiniAppItemView {
  const { publisher_team_id: _stripped, ...rest } = wire
  return {
    ...rest,
    team_ref: teamRef,
  }
}

function projectDetail(wire: ArkmeMiniAppDetailWire, teamRef?: string): ArkmeMiniAppDetailView {
  const { publisher_team_id: _stripped, ...rest } = wire
  return {
    ...rest,
    ...(teamRef ? { team_ref: teamRef } : {}),
  }
}

function clampLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return 50
  return Math.min(100, Math.max(1, Math.trunc(limit)))
}

function clampOffset(offset?: number): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) return 0
  return Math.min(10_000, Math.trunc(offset))
}

/**
 * Shared Host owner for team-owned MiniApp full-lifecycle governance across UI, DSH Tools, and Public SDK.
 * Strictly resolves opaque `teamRef` inside Host and strips raw numeric `team_id` / `publisher_team_id`
 * before crossing the Host -> Renderer / Tool / SDK boundary.
 */
export function createTeamMiniAppAdminHostOwner(deps: TeamMiniAppAdminHostOwnerDeps) {
  const resolveSingleTeamId = async (teamRef: string, signal?: AbortSignal): Promise<{ teamId: number; teamRef: string }> => {
    const normalizedRef = teamRef.trim()
    if (normalizedRef === '') {
      throw new ArkmePluginError('miniapp-team-ref-invalid', '请选择有效的团队引用（teamRef）', false, 400)
    }
    const resolved = await deps.resolveTeamRefs([normalizedRef], signal)
    const teamId = resolved.teamIds[0] ?? 0
    if (!Number.isSafeInteger(teamId) || teamId <= 0) {
      throw new ArkmePluginError('miniapp-team-ref-invalid', '无法解析指定的团队引用，请刷新团队列表后重试', false, 400)
    }
    return { teamId, teamRef: normalizedRef }
  }

  const resolveOptionalTeamId = async (
    rawTeamRef: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ teamId: number; teamRef: string } | undefined> => {
    if (rawTeamRef === undefined) return undefined
    return await resolveSingleTeamId(rawTeamRef, signal)
  }

  const projectAuthoritativeTeamRef = async (
    wireTeamId: number | undefined,
    expected?: { teamId: number; teamRef: string },
    options?: { rejectMismatch?: boolean; signal?: AbortSignal },
  ): Promise<string | undefined> => {
    const normalizedWireTeamId = typeof wireTeamId === 'number' && Number.isSafeInteger(wireTeamId) && wireTeamId > 0
      ? wireTeamId
      : 0
    if (expected !== undefined) {
      if (normalizedWireTeamId === expected.teamId) {
        return expected.teamRef
      }
      if (options?.rejectMismatch) {
        throw new ArkmePluginError('miniapp-team-ref-mismatch', '指定的团队引用与该小程序实际归属团队不一致', false, 409)
      }
      if (normalizedWireTeamId > 0 && typeof deps.projectTeamId === 'function') {
        try {
          return await deps.projectTeamId(normalizedWireTeamId, undefined, options?.signal)
        } catch {
          return undefined
        }
      }
      return undefined
    }
    if (normalizedWireTeamId > 0 && typeof deps.projectTeamId === 'function') {
      try {
        return await deps.projectTeamId(normalizedWireTeamId, undefined, options?.signal)
      } catch {
        return undefined
      }
    }
    return undefined
  }

  return {
    async getMiniAppDetail(input: { extensionId: string; teamRef?: string }, signal?: AbortSignal): Promise<ArkmeMiniAppDetailView> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const expectedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      const wire = await deps.client.getMiniAppDetail({ extension_id: extensionId }, signal)
      const verifiedTeamRef = await projectAuthoritativeTeamRef(wire.publisher_team_id, expectedTeam, {
        rejectMismatch: true,
        ...(signal ? { signal } : {}),
      })
      return projectDetail(wire, verifiedTeamRef)
    },

    async listTeamManagedMiniApps(input: {
      teamRef: string
      stateFilter?: string
      search?: string
      limit?: number
      offset?: number
    }, signal?: AbortSignal): Promise<ArkmeTeamManagedMiniAppsListResult> {
      const { teamId, teamRef } = await resolveSingleTeamId(input.teamRef, signal)
      const stateFilter = normalizeTeamMiniAppStateFilter(input.stateFilter)
      const search = (input.search ?? '').trim()
      const wire = await deps.client.listTeamManagedMiniApps({
        team_id: teamId,
        state_filter: stateFilter,
        ...(search === '' ? {} : { search }),
        limit: clampLimit(input.limit),
        offset: clampOffset(input.offset),
      }, signal)
      if (typeof wire.team_id === 'number' && wire.team_id > 0 && wire.team_id !== teamId) {
        throw new ArkmePluginError('miniapp-team-ref-mismatch', '返回的小程序列表团队归属与请求团队不一致，请刷新后重试', false, 409)
      }
      const rawItems = Array.isArray(wire.items) ? wire.items : []
      for (const item of rawItems) {
        if (typeof item.publisher_team_id === 'number' && item.publisher_team_id > 0 && item.publisher_team_id !== teamId) {
          throw new ArkmePluginError('miniapp-team-ref-mismatch', '返回的小程序条目团队归属与请求团队不一致，请刷新后重试', false, 409)
        }
      }
      return {
        team_ref: teamRef,
        ...(wire.team_name ? { team_name: wire.team_name } : {}),
        state_filter: wire.state_filter ?? stateFilter,
        total: typeof wire.total === 'number' ? wire.total : 0,
        items: rawItems.map(item => projectManagedItem(item, teamRef)),
        has_more: wire.has_more === true,
      }
    },

    async publishMiniAppTeam(input: {
      extensionId: string
      teamRef: string
      version?: string
      name?: string
      description?: string
      ageRating?: string
    }, signal?: AbortSignal): Promise<Omit<ArkmeMiniAppPublishTeamResult, 'team_id'>> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const { teamId, teamRef } = await resolveSingleTeamId(input.teamRef, signal)
      const version = (input.version ?? '').trim()
      const name = (input.name ?? '').trim()
      const description = (input.description ?? '').trim()
      const ageRating = (input.ageRating ?? '').trim()
      const wire = await deps.client.publishMiniAppTeam({
        extension_id: extensionId,
        team_id: teamId,
        ...(version === '' ? {} : { version }),
        ...(name === '' ? {} : { name }),
        ...(description === '' ? {} : { description }),
        ...(ageRating === '' ? {} : { age_rating: ageRating }),
      }, signal)
      const { team_id: _stripped, ...safe } = wire
      return { ...safe, team_ref: teamRef }
    },

    async publishMiniAppPublic(input: {
      extensionId: string
      version?: string
      name?: string
      description?: string
      ageRating?: string
      publisherType?: 'person' | 'team'
      teamRef?: string
      showCreationContext?: boolean
      selectedContextMessageIds?: string[]
    }, signal?: AbortSignal): Promise<Omit<ArkmeMiniAppPublishPublicResult, 'team_id'>> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const version = (input.version ?? '').trim()
      const name = (input.name ?? '').trim()
      const description = (input.description ?? '').trim()
      const ageRating = (input.ageRating ?? '').trim()
      const resolvedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      const wire = await deps.client.publishMiniAppPublic({
        extension_id: extensionId,
        ...(version === '' ? {} : { version }),
        ...(name === '' ? {} : { name }),
        ...(description === '' ? {} : { description }),
        ...(ageRating === '' ? {} : { age_rating: ageRating }),
        ...(input.publisherType ? { publisher_type: input.publisherType } : {}),
        ...(resolvedTeam ? { team_id: resolvedTeam.teamId } : {}),
        ...(input.showCreationContext !== undefined ? { show_creation_context: input.showCreationContext } : {}),
        ...(input.selectedContextMessageIds !== undefined ? { selected_context_message_ids: input.selectedContextMessageIds } : {}),
      }, signal)
      const { team_id: wireTeamId, ...safe } = wire
      const verifiedTeamRef = await projectAuthoritativeTeamRef(wireTeamId, resolvedTeam, {
        rejectMismatch: false,
        ...(signal ? { signal } : {}),
      })
      return {
        ...safe,
        ...(verifiedTeamRef ? { team_ref: verifiedTeamRef } : {}),
      }
    },

    async unpublishMiniApp(input: { extensionId: string; teamRef?: string }, signal?: AbortSignal): Promise<Omit<ArkmeMiniAppUnpublishResult, 'team_id'>> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const expectedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      if (expectedTeam !== undefined) {
        const preDetail = await deps.client.getMiniAppDetail({ extension_id: extensionId }, signal)
        await projectAuthoritativeTeamRef(preDetail.publisher_team_id, expectedTeam, {
          rejectMismatch: true,
          ...(signal ? { signal } : {}),
        })
      }
      const wire = await deps.client.unpublishMiniAppToPrivate({ extension_id: extensionId }, signal)
      const { team_id: wireTeamId, ...safe } = wire
      const verifiedTeamRef = await projectAuthoritativeTeamRef(wireTeamId, expectedTeam, {
        rejectMismatch: expectedTeam !== undefined,
        ...(signal ? { signal } : {}),
      })
      return {
        ...safe,
        ...(verifiedTeamRef ? { team_ref: verifiedTeamRef } : {}),
      }
    },

    async trashMiniApp(input: { extensionId: string }, signal?: AbortSignal): Promise<ArkmeMiniAppTrashResult> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      return await deps.client.trashMiniApp({ extension_id: extensionId }, signal)
    },

    async listTrashedMiniApps(input: {
      teamRef?: string
      limit?: number
      offset?: number
    } = {}, signal?: AbortSignal): Promise<ArkmeMiniAppTrashListResult> {
      const resolvedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      const wire = await deps.client.listTrashedMiniApps({
        ...(resolvedTeam ? { team_id: resolvedTeam.teamId } : {}),
        limit: clampLimit(input.limit),
        offset: clampOffset(input.offset),
      }, signal)
      const rawItems = Array.isArray(wire.items) ? wire.items : []
      const projectedItems = await Promise.all(rawItems.map(async it => {
        const { publisher_team_id: rawTeamId, ...rest } = it
        if (resolvedTeam !== undefined) {
          if (typeof rawTeamId === 'number' && rawTeamId > 0 && rawTeamId !== resolvedTeam.teamId) {
            throw new ArkmePluginError('miniapp-team-ref-mismatch', '返回的回收站小程序归属团队与请求团队不一致，请刷新后重试', false, 409)
          }
          return {
            ...rest,
            team_ref: resolvedTeam.teamRef,
          }
        }
        const projectedRef = typeof rawTeamId === 'number' && rawTeamId > 0 && deps.projectTeamId
          ? await deps.projectTeamId(rawTeamId)
          : undefined
        return {
          ...rest,
          ...(projectedRef ? { team_ref: projectedRef } : {}),
        }
      }))
      return {
        ...(resolvedTeam ? { team_ref: resolvedTeam.teamRef } : {}),
        total: typeof wire.total === 'number' ? wire.total : 0,
        items: projectedItems,
        has_more: wire.has_more === true,
      }
    },

    async restoreTrashedMiniApp(input: { extensionId: string; teamRef?: string }, signal?: AbortSignal): Promise<Omit<ArkmeMiniAppRestoreResult, 'team_id'>> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const expectedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      if (expectedTeam !== undefined) {
        const preDetail = await deps.client.getMiniAppDetail({ extension_id: extensionId }, signal)
        await projectAuthoritativeTeamRef(preDetail.publisher_team_id, expectedTeam, {
          rejectMismatch: true,
          ...(signal ? { signal } : {}),
        })
      }
      const wire = await deps.client.restoreTrashedMiniApp({ extension_id: extensionId }, signal)
      const { team_id: wireTeamId, ...safe } = wire
      const verifiedTeamRef = await projectAuthoritativeTeamRef(wireTeamId, expectedTeam, {
        rejectMismatch: expectedTeam !== undefined,
        ...(signal ? { signal } : {}),
      })
      return {
        ...safe,
        ...(verifiedTeamRef ? { team_ref: verifiedTeamRef } : {}),
      }
    },

    async purgeTrashedMiniApps(input: {
      teamRef?: string
      extensionId?: string
      purgeAll?: boolean
    }, signal?: AbortSignal): Promise<ArkmeMiniAppPurgeResult> {
      const purgeAll = input.purgeAll === true
      if (purgeAll && input.extensionId !== undefined) {
        throw new ArkmePluginError('miniapp-purge-ambiguous', 'extensionId 与 purgeAll 不能同时提供', false, 400)
      }
      const extensionId = purgeAll ? '' : validateTeamMiniAppId(input.extensionId ?? '')
      const resolvedTeam = await resolveOptionalTeamId(input.teamRef, signal)
      return await deps.client.purgeTrashedMiniApps({
        ...(resolvedTeam ? { team_id: resolvedTeam.teamId } : {}),
        ...(purgeAll ? { purge_all: true } : { extension_id: extensionId }),
      }, signal)
    },

    async updateMiniAppMetadata(input: {
      extensionId: string
      name: string
      description?: string
      visibility?: 'private' | 'team' | 'public'
      clientMutationId?: string
    }, signal?: AbortSignal): Promise<Record<string, unknown>> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const name = input.name.trim()
      if (name === '' || [...name].length > 120) {
        throw new ArkmePluginError('miniapp-name-invalid', '小程序名称长度需为 1..120 字符', false, 400)
      }
      if (input.description !== undefined && [...input.description.trim()].length > 2_000) {
        throw new ArkmePluginError('miniapp-description-invalid', '小程序简介长度不能超过 2000 字符', false, 400)
      }
      const detail = await deps.client.getMiniAppDetail({ extension_id: extensionId }, signal)
      if (detail.visibility !== 'private' && detail.visibility !== 'team' && detail.visibility !== 'public') {
        throw new ArkmePluginError('miniapp-visibility-unsupported', '当前小程序状态不支持直接修改名称/简介', false, 400)
      }
      if (input.visibility !== undefined && input.visibility !== detail.visibility) {
        throw new ArkmePluginError('miniapp-visibility-conflict', '资料修改不可变更可见范围，请刷新后重试或使用专用上架/下架接口', false, 409)
      }
      const description = input.description === undefined
        ? (detail.description ?? '').trim()
        : input.description.trim()
      const clientMutationId = (input.clientMutationId?.trim() || crypto.randomUUID())
      const result = await deps.client.updateMiniAppMetadata({
        extension_id: extensionId,
        name,
        description,
        visibility: detail.visibility,
        client_mutation_id: clientMutationId,
      }, signal)
      const ext = result.extension && typeof result.extension === 'object' ? result.extension : {}
      const { publisher_team_id: _stripped, ...safeExt } = ext
      return safeExt
    },

    async regenerateMiniAppIcon(input: { extensionId: string; prompt?: string }, signal?: AbortSignal): Promise<ArkmeMiniAppIconRegenerateResult> {
      const extensionId = validateTeamMiniAppId(input.extensionId)
      const prompt = (input.prompt ?? '').trim()
      return await deps.client.regenerateMiniAppIcon({
        extension_id: extensionId,
        ...(prompt === '' ? {} : { prompt }),
      }, signal)
    },
  }
}
