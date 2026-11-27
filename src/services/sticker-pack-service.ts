// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { ArkmePluginError } from './service-error.js'
import type { ServiceRuntime } from './service.js'
import {
  isValidStickerWorkshopJobId,
  sanitizeStickerPackDetailResponse,
  sanitizeStickerWorkshopJobQueryResponse,
  STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS,
  type StickerPackAuthorListRequest,
  type StickerPackAuthorListResponse,
  type StickerPackAvailabilityStatus,
  type StickerPackDerivativesListRequest,
  type StickerPackDerivativesListResponse,
  type StickerPackDetailRequest,
  type StickerPackDetailResponse,
  type StickerPackMarketListRequest,
  type StickerPackMarketListResponse,
  type StickerPackSubscriptionItem,
  type StickerPackSubscriptionMutateRequest,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSubscriptionsListResponse,
  type StickerPackSummary,
  type StickerPackVisibilityUpdateRequest,
  type StickerPackVisibilityUpdateResponse,
  type StickerWorkshopJobQueryRequest,
  type StickerWorkshopJobQueryResponse,
} from '../sticker-pack-contract.js'

function trimmed(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeAvailabilityStatus(value: unknown): StickerPackAvailabilityStatus {
  if (value === 'author_unpublished' || value === 'revoked') return value
  return 'available'
}

export class StickerPackService {
  constructor(private readonly runtime: ServiceRuntime) {}

  async detail(
    request: StickerPackDetailRequest,
    signal?: AbortSignal,
  ): Promise<StickerPackDetailResponse> {
    const packId = trimmed(request.pack_id)
    if (packId === '') {
      throw new ArkmePluginError('sticker-pack-id-required', '表情包 ID 不能为空', false, 400)
    }
    const packVersion = trimmed(request.pack_version)
    const raw = await this.runtime.stickerPackPost<StickerPackDetailResponse>(
      '/api/v1/sticker-packs/detail',
      {
        pack_id: packId,
        ...(packVersion === '' ? {} : { pack_version: packVersion }),
      },
      signal,
      { lane: 'interactive-read' },
    )
    return sanitizeStickerPackDetailResponse(raw)
  }

  async getStickerPackDetail(
    packId: string,
    options?: { packVersion?: string },
    signal?: AbortSignal,
  ): Promise<StickerPackDetailResponse> {
    const packVersion = trimmed(options?.packVersion)
    return await this.detail(
      {
        pack_id: packId,
        ...(packVersion === '' ? {} : { pack_version: packVersion }),
      },
      signal,
    )
  }

  async marketList(
    request: StickerPackMarketListRequest = {},
    signal?: AbortSignal,
  ): Promise<StickerPackMarketListResponse> {
    const styleTag = trimmed(request.style_tag)
    const query = trimmed(request.query)
    const cursor = trimmed(request.cursor)
    const packMode = request.pack_mode === 'static' || request.pack_mode === 'animated' ? request.pack_mode : 'all'
    const sort = request.sort === 'latest' ? 'latest' : 'popular'
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(40, Math.trunc(request.limit)))
      : 20

    const raw = await this.runtime.stickerPackPost<StickerPackMarketListResponse>(
      '/api/v1/sticker-packs/market/list',
      {
        ...(styleTag === '' ? {} : { style_tag: styleTag }),
        pack_mode: packMode,
        sort,
        ...(query === '' ? {} : { query }),
        ...(cursor === '' ? {} : { cursor }),
        limit,
      },
      signal,
      { lane: 'interactive-read' },
    )
    return {
      items: Array.isArray(raw.items) ? raw.items : [],
      ...(typeof raw.next_cursor === 'string' && raw.next_cursor !== '' ? { next_cursor: raw.next_cursor } : {}),
      has_more: raw.has_more === true,
    }
  }

  async visibilityUpdate(
    request: StickerPackVisibilityUpdateRequest,
    signal?: AbortSignal,
  ): Promise<StickerPackVisibilityUpdateResponse> {
    const packId = trimmed(request.pack_id)
    const targetVersion = trimmed(request.target_version)
    if (packId === '') {
      throw new ArkmePluginError('sticker-pack-id-required', '表情包 ID 不能为空', false, 400)
    }
    if (targetVersion === '') {
      throw new ArkmePluginError('sticker-pack-version-required', '目标版本号不能为空', false, 400)
    }
    if (request.target_visibility !== 'public' && request.target_visibility !== 'private') {
      throw new ArkmePluginError('sticker-pack-visibility-invalid', '无效的可见性目标', false, 400)
    }
    if (request.target_visibility === 'public' && request.portrait_rights_confirmed !== true) {
      throw new ArkmePluginError(
        'sticker-pack-portrait-rights-required',
        '公开上架前请先确认肖像与版权授权声明',
        false,
        400,
      )
    }
    if (request.public_recipe_prompt !== undefined && request.public_recipe_prompt.trim().length > STICKER_PACK_PUBLIC_PROMPT_MAX_CHARS) {
      throw new ArkmePluginError('sticker-pack-prompt-too-long', '公开提示词不能超过 2000 个字符', false, 400)
    }

    return await this.runtime.stickerPackPost<StickerPackVisibilityUpdateResponse>(
      '/api/v1/sticker-packs/visibility/update',
      {
        pack_id: packId,
        target_version: targetVersion,
        target_visibility: request.target_visibility,
        ...(request.name === undefined ? {} : { name: request.name.trim() }),
        ...(request.description === undefined ? {} : { description: request.description.trim() }),
        ...(request.public_recipe_visible === undefined ? {} : { public_recipe_visible: request.public_recipe_visible }),
        ...(request.public_recipe_prompt === undefined ? {} : { public_recipe_prompt: request.public_recipe_prompt.trim() }),
        ...(request.show_creation_context === undefined ? {} : { show_creation_context: request.show_creation_context }),
        ...(request.selected_context_message_ids === undefined
          ? {}
          : {
            selected_context_message_ids: request.selected_context_message_ids
              .map(id => trimmed(id))
              .filter(Boolean),
          }),
        portrait_rights_confirmed: request.portrait_rights_confirmed === true,
      },
      signal,
      { lane: 'write' },
    )
  }

  async updateStickerPackVisibility(
    packId: string,
    targetVisibility: 'public' | 'private',
    options: {
      targetVersion: string
      name?: string
      description?: string
      publicRecipeVisible?: boolean
      publicRecipePrompt?: string
      showCreationContext?: boolean
      selectedContextMessageIds?: string[]
      portraitRightsConfirmed?: boolean
    },
    signal?: AbortSignal,
  ): Promise<StickerPackVisibilityUpdateResponse> {
    return await this.visibilityUpdate(
      {
        pack_id: packId,
        target_version: options.targetVersion,
        target_visibility: targetVisibility,
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.publicRecipeVisible === undefined ? {} : { public_recipe_visible: options.publicRecipeVisible }),
        ...(options.publicRecipePrompt === undefined ? {} : { public_recipe_prompt: options.publicRecipePrompt }),
        ...(options.showCreationContext === undefined ? {} : { show_creation_context: options.showCreationContext }),
        ...(options.selectedContextMessageIds === undefined
          ? {}
          : { selected_context_message_ids: options.selectedContextMessageIds }),
        ...(options.portraitRightsConfirmed === undefined
          ? {}
          : { portrait_rights_confirmed: options.portraitRightsConfirmed }),
      },
      signal,
    )
  }

  async subscriptionsList(signal?: AbortSignal): Promise<StickerPackSubscriptionsListResponse> {
    const raw = await this.runtime.stickerPackPost<StickerPackSubscriptionsListResponse>(
      '/api/v1/sticker-packs/subscriptions/list',
      {},
      signal,
      { lane: 'interactive-read' },
    )
    const items: StickerPackSubscriptionItem[] = Array.isArray(raw.items)
      ? raw.items.map(item => {
          const availability = normalizeAvailabilityStatus(item.availability_status)
          return {
            pack_id: trimmed(item.pack_id),
            ...(trimmed(item.pack_version) === '' ? {} : { pack_version: trimmed(item.pack_version) }),
            availability_status: availability,
            ...(item.summary === undefined ? {} : { summary: item.summary }),
            // Revoked packs must never expose stickers to the client tray.
            ...(availability === 'revoked'
              ? {}
              : Array.isArray(item.stickers) ? { stickers: item.stickers } : {}),
          }
        }).filter(item => item.pack_id !== '')
      : []
    return {
      revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? Math.trunc(raw.revision) : 0,
      items,
    }
  }

  async subscriptionsMutate(
    request: StickerPackSubscriptionMutateRequest,
    signal?: AbortSignal,
  ): Promise<StickerPackSubscriptionMutateResponse> {
    if (request.action !== 'add' && request.action !== 'remove' && request.action !== 'reorder') {
      throw new ArkmePluginError('sticker-pack-subscription-action-invalid', '无效的表情包订阅操作', false, 400)
    }
    const packId = trimmed(request.pack_id)
    if ((request.action === 'add' || request.action === 'remove') && packId === '') {
      throw new ArkmePluginError('sticker-pack-id-required', '表情包 ID 不能为空', false, 400)
    }
    const orderedPackIds = Array.isArray(request.ordered_pack_ids)
      ? request.ordered_pack_ids.map(id => trimmed(id)).filter(Boolean)
      : []
    if (request.action === 'reorder' && orderedPackIds.length === 0) {
      throw new ArkmePluginError('sticker-pack-reorder-empty', '排序列表不能为空', false, 400)
    }

    return await this.runtime.stickerPackPost<StickerPackSubscriptionMutateResponse>(
      '/api/v1/sticker-packs/subscriptions/mutate',
      {
        action: request.action,
        ...(packId === '' ? {} : { pack_id: packId }),
        ...(request.action === 'reorder' ? { ordered_pack_ids: orderedPackIds } : {}),
      },
      signal,
      { lane: 'write' },
    )
  }

  async authorList(
    request: StickerPackAuthorListRequest,
    signal?: AbortSignal,
  ): Promise<StickerPackAuthorListResponse> {
    if (!Number.isSafeInteger(request.author_user_id) || request.author_user_id <= 0) {
      throw new ArkmePluginError('sticker-pack-author-invalid', '作者用户 ID 无效', false, 400)
    }
    const cursor = trimmed(request.cursor)
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(40, Math.trunc(request.limit)))
      : 20

    const raw = await this.runtime.stickerPackPost<StickerPackAuthorListResponse>(
      '/api/v1/sticker-packs/author/list',
      {
        author_user_id: request.author_user_id,
        ...(cursor === '' ? {} : { cursor }),
        limit,
      },
      signal,
      { lane: 'interactive-read' },
    )
    return {
      items: Array.isArray(raw.items) ? raw.items : [],
      ...(typeof raw.next_cursor === 'string' && raw.next_cursor !== '' ? { next_cursor: raw.next_cursor } : {}),
      has_more: raw.has_more === true,
    }
  }

  async listDerivatives(
    request: StickerPackDerivativesListRequest,
    signal?: AbortSignal,
  ): Promise<StickerPackDerivativesListResponse> {
    const parentPackId = trimmed(request.parentPackId)
    if (parentPackId === '') {
      throw new ArkmePluginError('sticker-pack-id-required', '表情包 ID 不能为空', false, 400)
    }
    const cursor = trimmed(request.cursor)
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(40, Math.trunc(request.limit)))
      : 20

    interface RawStickerPackDerivativesListResponse {
      parent_pack_id?: unknown
      parentPackId?: unknown
      items?: unknown
      next_cursor?: unknown
      nextCursor?: unknown
      has_more?: unknown
      hasMore?: unknown
      total_count?: unknown
      totalCount?: unknown
    }

    const raw = await this.runtime.stickerPackPost<RawStickerPackDerivativesListResponse>(
      '/api/v1/sticker-packs/derivatives/list',
      {
        parent_pack_id: parentPackId,
        ...(cursor === '' ? {} : { cursor }),
        limit,
      },
      signal,
      { lane: 'interactive-read' },
    )

    const rawItems = Array.isArray(raw?.items) ? raw.items : []
    const items: StickerPackSummary[] = rawItems.filter(
      (entry): entry is StickerPackSummary =>
        entry !== null
        && typeof entry === 'object'
        && !Array.isArray(entry)
        && typeof (entry as { pack_id?: unknown }).pack_id === 'string'
        && (entry as { pack_id: string }).pack_id.trim() !== '',
    )
    const responseParentPackId = trimmed(
      typeof raw?.parent_pack_id === 'string'
        ? raw.parent_pack_id
        : typeof raw?.parentPackId === 'string'
          ? raw.parentPackId
          : undefined,
    ) || parentPackId
    const nextCursor = trimmed(
      typeof raw?.next_cursor === 'string'
        ? raw.next_cursor
        : typeof raw?.nextCursor === 'string'
          ? raw.nextCursor
          : undefined,
    )
    const hasMore = raw?.has_more === true || raw?.hasMore === true
    const rawTotal = typeof raw?.total_count === 'number' && Number.isFinite(raw.total_count)
      ? raw.total_count
      : typeof raw?.totalCount === 'number' && Number.isFinite(raw.totalCount)
        ? raw.totalCount
        : undefined
    const totalCount = rawTotal !== undefined && rawTotal >= 0
      ? Math.max(items.length, Math.trunc(rawTotal))
      : items.length

    return {
      parentPackId: responseParentPackId,
      items,
      ...(nextCursor === '' ? {} : { nextCursor }),
      hasMore,
      totalCount,
    }
  }

  async workshopJobQuery(
    request: StickerWorkshopJobQueryRequest,
    signal?: AbortSignal,
  ): Promise<StickerWorkshopJobQueryResponse> {
    const jobUid = trimmed(request.job_uid)
    if (!isValidStickerWorkshopJobId(jobUid)) {
      throw new ArkmePluginError('sticker-workshop-job-id-invalid', '工坊任务 ID 不能为空或格式无效', false, 400)
    }
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const refreshToken = session.refreshToken
    const resolvedScope = `${this.runtime.config.environment}:${session.userId}`
    const raw = await this.runtime.authenticatedIntelligentPost<unknown>(
      '/api/v1/sticker-workshop/jobs/query',
      { job_uid: jobUid },
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (`${this.runtime.config.environment}:${current.userId}` !== resolvedScope || current.refreshToken !== refreshToken) {
      throw new ArkmePluginError('sticker-workshop-account-changed', '账号已切换，请刷新工坊进度', false, 409)
    }
    const root = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : undefined
    const candidate = root !== undefined && typeof root.status !== 'string' && root.job !== null && typeof root.job === 'object' && !Array.isArray(root.job)
      ? root.job as Record<string, unknown>
      : root
    if (candidate === undefined || typeof candidate.status !== 'string' || candidate.status.trim() === '') {
      throw new ArkmePluginError('sticker-workshop-job-invalid', '工坊进度数据未完整返回，请重试', true, 502)
    }
    return sanitizeStickerWorkshopJobQueryResponse(raw, jobUid)
  }
}
