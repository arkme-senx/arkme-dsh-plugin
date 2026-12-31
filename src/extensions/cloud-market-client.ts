// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集免 DSH 云端浏览与老 DSH 插件强隔离)
import { createHash } from 'node:crypto'
import { ArkmePluginError } from '../arkme-service.js'
import { ExtensionPublishClient, type ExtensionAuthenticatedPost } from './publish-client.js'
import { normalizeGitHubRepositoryURL } from './source.js'
import {
  ARKME_EXTENSION_ICON_MAX_BYTES,
  ARKME_EXTENSION_PREVIEW_MAX_BYTES,
  ARKME_EXTENSION_PREVIEW_MAX_ITEMS,
  mergeFreshCapabilityCompat,
  type ArkmeExtensionAuditResult,
  type ArkmeExtensionAuditTrigger,
  type ArkmeExtensionCatalogItem,
  type ArkmeExtensionCatalogPage,
  type ArkmeExtensionCatalogSort,
  type ArkmeExtensionClassificationPage,
  type ArkmeExtensionClassificationTree,
  type ArkmeExtensionEditableVisibility,
  type ArkmeExtensionIconBytes,
  type ArkmeExtensionPreviewBytes,
  type ArkmeExtensionRatingSummary,
  type ArkmeExtensionShare,
  type ArkmeExtensionSource,
  type ArkmeSharedExtensionDetail,
  type MiniAppPendingCapabilityUpgradeSummary,
} from './types.js'
import type { ArkmeMyExtensionItem, ArkmeMyExtensionPage } from './owned-types.js'

const EXTENSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const ICON_REF_RE = /^icon_v1_[a-f0-9]{64}$/
const PREVIEW_REF_RE = /^preview_v1_[a-f0-9]{64}$/
const SHARE_REF_RE = /^extshare_[0-9a-f]{32}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

function requiredId(value: string, label: string): string {
  const normalized = value.trim()
  if (!EXTENSION_ID_RE.test(normalized)) {
    throw new ArkmePluginError('extension-id-invalid', `${label}无效`, false, 400)
  }
  return normalized
}

function requiredPreviewRef(value: string): string {
  const normalized = value.trim()
  if (!PREVIEW_REF_RE.test(normalized)) {
    throw new ArkmePluginError('extension-preview-ref-invalid', '扩展预览图引用无效', false, 400)
  }
  return normalized
}

function requiredShareRef(value: string): string {
  const normalized = value.trim()
  if (!SHARE_REF_RE.test(normalized)) {
    throw new ArkmePluginError('extension-share-invalid', '扩展分享参数无效', false, 400)
  }
  return normalized
}

function catalogPageLimit(limit?: number): number {
  return Math.min(100, Math.max(1, Math.trunc(limit ?? 20)))
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function sharedRatingSummary(value: unknown): ArkmeExtensionRatingSummary | undefined {
  const summary = objectValue(value)
  const histogram = summary?.histogram
  if (typeof summary?.average !== 'number' || !Number.isFinite(summary.average)
    || summary.average < 0 || summary.average > 5
    || typeof summary.count !== 'number' || !Number.isSafeInteger(summary.count) || summary.count < 0
    || !Array.isArray(histogram) || histogram.length !== 5
    || !histogram.every(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)
    || histogram.reduce((total, item) => total + item, 0) !== summary.count
    || (summary.count === 0 ? summary.average !== 0 : summary.average <= 0)) {
    return undefined
  }
  return { average: summary.average, count: summary.count, histogram: histogram as [number, number, number, number, number] }
}

function sharedSource(value: unknown): ArkmeExtensionSource | undefined {
  if (value === undefined || value === null) return undefined
  const source = objectValue(value)
  if (source?.type !== 'github_repository' || source.verification !== 'publisher_attested'
    || source.label !== '开源来源 · GitHub' || typeof source.url !== 'string') {
    return undefined
  }
  let normalized: string | undefined
  try { normalized = normalizeGitHubRepositoryURL(source.url) } catch { return undefined }
  return normalized === source.url
    ? { type: 'github_repository', url: normalized, label: '开源来源 · GitHub', verification: 'publisher_attested' }
    : undefined
}

function assertSharedExtensionDetail(value: unknown): ArkmeSharedExtensionDetail {
  const item = objectValue(value)
  const previews = item?.preview_images
  const rating = sharedRatingSummary(item?.rating_summary)
  if (typeof item?.name !== 'string' || item.name.trim() === '' || [...item.name].length > 120
    || typeof item.description !== 'string' || [...item.description].length > 2_000
    || (item.visibility !== 'private' && item.visibility !== 'public')
    || item.share_scope !== 'link_readonly'
    || typeof item.latest_stable_version !== 'string' || !SEMVER_RE.test(item.latest_stable_version.trim())
    || (item.icon_ref !== undefined && (typeof item.icon_ref !== 'string' || !ICON_REF_RE.test(item.icon_ref)))
    || !Array.isArray(previews) || previews.length > ARKME_EXTENSION_PREVIEW_MAX_ITEMS || rating === undefined) {
    throw new ArkmePluginError('extension-share-contract-invalid', '扩展市场返回了无效只读分享详情', false, 502)
  }
  const safePreviews = previews.map(entry => {
    const preview = objectValue(entry)
    if (typeof preview?.preview_ref !== 'string' || !PREVIEW_REF_RE.test(preview.preview_ref)
      || typeof preview.width !== 'number' || !Number.isSafeInteger(preview.width) || preview.width < 320 || preview.width > 4096
      || typeof preview.height !== 'number' || !Number.isSafeInteger(preview.height) || preview.height < 320 || preview.height > 4096) {
      throw new ArkmePluginError('extension-share-contract-invalid', '扩展市场返回了无效只读分享详情', false, 502)
    }
    return { preview_ref: preview.preview_ref, width: preview.width, height: preview.height }
  })
  const source = sharedSource(item.source)
  if (item.source !== undefined && source === undefined) {
    throw new ArkmePluginError('extension-share-contract-invalid', '扩展市场返回了无效只读分享详情', false, 502)
  }
  return {
    name: item.name.trim(),
    description: item.description,
    visibility: item.visibility,
    share_scope: 'link_readonly',
    latest_stable_version: item.latest_stable_version,
    ...(typeof item.icon_ref === 'string' ? { icon_ref: item.icon_ref } : {}),
    preview_images: safePreviews,
    rating_summary: rating,
    ...(source === undefined ? {} : { source }),
  }
}

function projectCloudOwnedExtension(cloud: ArkmeExtensionCatalogItem): ArkmeMyExtensionItem {
  const caps = mergeFreshCapabilityCompat(cloud)
  return {
    ownedRef: `cloud:${cloud.extension_id}`,
    name: cloud.name,
    description: cloud.description,
    states: ['published'],
    halves: cloud.manifest?.halves ?? { host: false, client: false },
    published: {
      extensionId: cloud.extension_id,
      ...(cloud.version === undefined && cloud.latest_stable_version === undefined
        ? {}
        : { version: cloud.version ?? cloud.latest_stable_version }),
      visibility: cloud.visibility,
      ...(cloud.status === undefined ? {} : { status: cloud.status }),
      ...(cloud.revocation_reason === undefined ? {} : { revocationReason: cloud.revocation_reason }),
      ...(cloud.created_at === undefined ? {} : { createdAt: cloud.created_at }),
      ...(cloud.updated_at === undefined ? {} : { updatedAt: cloud.updated_at }),
      ...(cloud.latest_publish === undefined ? {} : { latestPublish: cloud.latest_publish }),
      ...(cloud.artifact_kind === undefined ? {} : { artifactKind: cloud.artifact_kind }),
      ...(cloud.miniapp_kind === undefined ? {} : { miniappKind: cloud.miniapp_kind }),
      ...(cloud.miniapp_kind_source === undefined ? {} : { miniappKindSource: cloud.miniapp_kind_source }),
      ...(cloud.room_summary === undefined ? {} : { roomSummary: cloud.room_summary }),
      ...(cloud.icon_ref === undefined ? {} : { iconRef: cloud.icon_ref }),
      ...(cloud.preview_images === undefined ? {} : { previewImages: cloud.preview_images }),
      ...(cloud.preview_revision === undefined ? {} : { previewRevision: cloud.preview_revision }),
      ...(caps.platform_capabilities === undefined ? {} : { platformCapabilities: caps.platform_capabilities }),
      ...(caps.pending_capability_upgrades === undefined ? {} : { pendingCapabilityUpgrades: caps.pending_capability_upgrades }),
      ...(typeof cloud.active_installer_count === 'number'
        ? { activeInstallerCount: cloud.active_installer_count }
        : (typeof cloud.install_user_count === 'number' ? { activeInstallerCount: cloud.install_user_count } : {})),
      ...(Array.isArray(cloud.top_installers) && cloud.top_installers.length > 0 ? { topInstallers: cloud.top_installers } : {}),
      ...(cloud.source === undefined ? {} : { source: cloud.source }),
      ...(cloud.share === undefined ? {} : { share: cloud.share }),
    },
    publish: { allowed: false, reason: '该扩展已发布' },
  }
}

/**
 * Lightweight cloud-only market reader/manager for standalone-core and Web mode.
 * Zero dependency on DeepSeek Harness / Cordis / local plugin installation state.
 */
export class ArkmeCloudMarketClient {
  private readonly client: ExtensionPublishClient
  private readonly iconCache = new Map<string, ArkmeExtensionIconBytes>()
  private readonly previewCache = new Map<string, ArkmeExtensionPreviewBytes>()

  constructor(post: ExtensionAuthenticatedPost, fetchImpl: typeof fetch = fetch) {
    this.client = new ExtensionPublishClient(post, fetchImpl)
  }

  async searchCatalog(input: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    ownerUserId?: number
    excludeExtensionId?: string
    artifactKind?: string
    miniAppKind?: 'app' | 'game'
    requiresRoom?: boolean
    chatKind?: 'direct' | 'group'
    participantCount?: number
  } = {}, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    const query = input.query?.trim() ?? ''
    const cursor = input.cursor?.trim() ?? ''
    const excludeExtensionId = input.excludeExtensionId?.trim() ?? ''
    const artifactKind = input.artifactKind?.trim() ?? ''
    if (input.ownerUserId !== undefined && (!Number.isSafeInteger(input.ownerUserId) || input.ownerUserId <= 0)) {
      throw new TypeError('owner_user_id must be a positive safe integer')
    }
    return await this.client.list({
      ...(query === '' ? {} : { query }),
      ...(input.sort === undefined ? {} : { sort: input.sort }),
      ...(cursor === '' ? {} : { cursor }),
      ...(input.ownerUserId === undefined ? {} : { owner_user_id: input.ownerUserId }),
      ...(excludeExtensionId === '' ? {} : { exclude_extension_id: excludeExtensionId }),
      ...(artifactKind === '' ? {} : { artifact_kind: artifactKind }),
      ...(input.miniAppKind === undefined ? {} : { miniapp_kind: input.miniAppKind }),
      ...(input.requiresRoom === undefined ? {} : { requires_room: input.requiresRoom }),
      ...(input.chatKind === undefined ? {} : { chat_kind: input.chatKind }),
      ...(input.participantCount === undefined ? {} : { participant_count: input.participantCount }),
      limit: catalogPageLimit(input.limit),
    }, signal)
  }

  async classificationTree(limit = 30, signal?: AbortSignal): Promise<ArkmeExtensionClassificationTree> {
    return await this.client.classificationTree(Math.min(100, Math.max(1, Math.trunc(limit))), signal)
  }

  async classificationItems(input: {
    categoryId: string
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
  }, signal?: AbortSignal): Promise<ArkmeExtensionClassificationPage> {
    const categoryId = requiredId(input.categoryId, 'category_id')
    const query = input.query?.trim() ?? ''
    const cursor = input.cursor?.trim() ?? ''
    return await this.client.classificationItems({
      category_id: categoryId,
      ...(query === '' ? {} : { query }),
      ...(input.sort === undefined ? {} : { sort: input.sort }),
      ...(cursor === '' ? {} : { cursor }),
      limit: catalogPageLimit(input.limit),
    }, signal)
  }

  async inspect(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
    const normalizedExtensionId = requiredId(extensionId, 'extension_id')
    const detail = await this.client.detail(normalizedExtensionId, signal)
    void this.client.recordOpen(normalizedExtensionId).catch(() => undefined)
    return detail
  }

  async auditExtension(input: {
    extensionId: string
    trigger: ArkmeExtensionAuditTrigger
    signal?: AbortSignal
  }): Promise<ArkmeExtensionAuditResult> {
    return await this.client.auditExtension(requiredId(input.extensionId, 'extension_id'), input.trigger, input.signal)
  }

  async myList(
    inputOrSignal?: AbortSignal | { cursor?: string; limit?: number },
    maybeSignal?: AbortSignal,
  ): Promise<ArkmeExtensionCatalogPage> {
    if (inputOrSignal !== undefined && typeof (inputOrSignal as AbortSignal).aborted === 'boolean') {
      return await this.client.myList({ limit: 50 }, inputOrSignal as AbortSignal)
    }
    const opts = (inputOrSignal && typeof inputOrSignal === 'object') ? inputOrSignal as { cursor?: string; limit?: number } : {}
    return await this.client.myList({
      limit: Math.min(50, Math.max(1, Math.trunc(opts.limit ?? 50))),
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    }, maybeSignal)
  }

  async listTeamMiniApps(input: {
    team_id: number
    include_public?: boolean
    limit?: number
    cursor?: string
  }, signal?: AbortSignal): Promise<{ items?: unknown[]; total?: number; has_more?: boolean; next_cursor?: string }> {
    return await this.client.listTeamMiniApps(input, signal)
  }

  async getMiniAppDetail(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppDetailWire> {
    return await this.client.getMiniAppDetail(input, signal)
  }

  async listTeamManagedMiniApps(input: {
    team_id: number
    state_filter?: import('./types.js').ArkmeTeamMiniAppStateFilter
    search?: string
    limit?: number
    offset?: number
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeTeamManagedMiniAppsListWire> {
    return await this.client.listTeamManagedMiniApps(input, signal)
  }

  async publishMiniAppTeam(input: {
    extension_id: string
    team_id: number
    version?: string
    name?: string
    description?: string
    age_rating?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppPublishTeamResult> {
    return await this.client.publishMiniAppTeam(input, signal)
  }

  async publishMiniAppPublic(input: {
    extension_id: string
    version?: string
    name?: string
    description?: string
    age_rating?: string
    publisher_type?: 'person' | 'team'
    team_id?: number
    show_creation_context?: boolean
    selected_context_message_ids?: string[]
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppPublishPublicResult> {
    return await this.client.publishMiniAppPublic(input, signal)
  }

  async unpublishMiniAppToPrivate(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppUnpublishResult> {
    return await this.client.unpublishMiniAppToPrivate(input, signal)
  }

  async trashMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppTrashResult> {
    return await this.client.trashMiniApp(input, signal)
  }

  async listTrashedMiniApps(input: {
    team_id?: number
    limit?: number
    offset?: number
  } = {}, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppTrashListWire> {
    return await this.client.listTrashedMiniApps(input, signal)
  }

  async restoreTrashedMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppRestoreResult> {
    return await this.client.restoreTrashedMiniApp(input, signal)
  }

  async purgeTrashedMiniApps(input: {
    team_id?: number
    extension_id?: string
    purge_all?: boolean
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppPurgeResult> {
    return await this.client.purgeTrashedMiniApps(input, signal)
  }

  async updateMiniAppMetadata(input: {
    extension_id: string
    name: string
    description: string
    visibility: 'private' | 'team' | 'public'
    client_mutation_id: string
  }, signal?: AbortSignal): Promise<{ extension: Record<string, unknown> }> {
    return await this.client.updateMiniAppMetadata(input, signal)
  }

  async regenerateMiniAppIcon(input: {
    extension_id: string
    prompt?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppIconRegenerateResult> {
    return await this.client.regenerateMiniAppIcon(input, signal)
  }

  async listRecentMiniApps(input: {
    limit?: number
    team_id?: number
  } = {}, signal?: AbortSignal): Promise<{ items?: unknown[] }> {
    return await this.client.listRecentMiniApps(input, signal)
  }

  async listMiniAppInstallers(input: {
    extension_id: string
    limit?: number
    cursor?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppInstallersPage> {
    return await this.client.listMiniAppInstallers(input, signal)
  }

  async touchRecentMiniApp(input: {
    extension_id: string
    source?: string
    last_team_id?: number
    last_page?: string
  }, signal?: AbortSignal): Promise<{ extension_id?: string; last_opened_at?: number; recorded?: boolean }> {
    return await this.client.touchRecentMiniApp(input, signal)
  }

  async listTeamDataSpaces(input: {
    team_id: number
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpacesListWire> {
    return await this.client.listTeamDataSpaces(input, signal, options)
  }

  async getTeamDataSpace(input: {
    team_id: number
    space_id?: string
    slug?: string
    source_extension_id?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceGetWire> {
    return await this.client.getTeamDataSpace(input, signal, options)
  }

  async adoptTeamDataSpace(input: {
    team_id: number
    source_extension_id: string
    slug: string
    display_name?: string
    description?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceAdoptWire> {
    return await this.client.adoptTeamDataSpace(input, signal, options)
  }

  async listTeamDataSpaceBindings(input: {
    team_id: number
    space_id?: string
    extension_id?: string
    include_revoked?: boolean
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceBindingsListWire> {
    return await this.client.listTeamDataSpaceBindings(input, signal, options)
  }

  async grantTeamDataSpaceBinding(input: {
    team_id: number
    space_id: string
    extension_id: string
    mount_key: string
    approved_version?: string
    expected_binding_revision?: number
    extra?: Record<string, unknown>
    collection_grants: Record<string, import('./types.js').ArkmeTeamDataSpaceCollectionGrant>
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceBindingGrantWire> {
    return await this.client.grantTeamDataSpaceBinding(input, signal, options)
  }

  async revokeTeamDataSpaceBinding(input: {
    team_id: number
    binding_id: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceBindingRevokeWire> {
    return await this.client.revokeTeamDataSpaceBinding(input, signal, options)
  }

  async listOwnedCloud(signal?: AbortSignal): Promise<ArkmeMyExtensionPage> {
    const items: ArkmeExtensionCatalogItem[] = []
    const seen = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let pendingCapabilityUpgradeSummary: MiniAppPendingCapabilityUpgradeSummary | undefined
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const page = await this.client.myList({ ...(cursor ? { cursor } : {}), limit: 50 }, signal)
      if (pendingCapabilityUpgradeSummary === undefined && page.pending_capability_upgrade_summary !== undefined) {
        pendingCapabilityUpgradeSummary = page.pending_capability_upgrade_summary
      }
      for (const item of page.items) {
        if (seen.has(item.extension_id)) continue
        seen.add(item.extension_id)
        items.push(item)
      }
      const next = page.next_cursor?.trim()
      if (!next || seenCursors.has(next)) break
      seenCursors.add(next)
      cursor = next
    }
    return {
      items: items.map(projectCloudOwnedExtension),
      warnings: ['cordis-unavailable'],
      ...(pendingCapabilityUpgradeSummary === undefined ? {} : { pendingCapabilityUpgradeSummary }),
    }
  }

  async updateMetadata(input: {
    extensionId: string
    name: string
    description: string
    visibility: ArkmeExtensionEditableVisibility
    clientMutationId: string
    signal?: AbortSignal
  }): Promise<ArkmeExtensionCatalogItem> {
    const extensionId = requiredId(input.extensionId, 'extension_id')
    const name = input.name.trim()
    const description = input.description.trim()
    if (name === '' || [...name].length > 120 || [...description].length > 2_000
      || (input.visibility !== 'private' && input.visibility !== 'public')
      || !UUID_RE.test(input.clientMutationId)) {
      throw new ArkmePluginError('extension-metadata-invalid', '扩展信息无效', false, 400)
    }
    const result = await this.client.updateMetadata({
      extension_id: extensionId,
      name,
      description,
      visibility: input.visibility,
      client_mutation_id: input.clientMutationId,
    }, input.signal)
    const extension = result.extension
    if (extension.extension_id !== extensionId || extension.name !== name || extension.description !== description
      || extension.visibility !== input.visibility || !Number.isSafeInteger(extension.updated_at) || extension.updated_at! <= 0) {
      throw new ArkmePluginError('extension-metadata-contract-invalid', '市集返回了不一致的资料事实', false, 502)
    }
    return extension
  }

  async rotateShareLink(input: {
    extensionId: string
    clientMutationId: string
    signal?: AbortSignal
  }): Promise<ArkmeExtensionShare> {
    if (!EXTENSION_ID_RE.test(input.extensionId.trim()) || !UUID_RE.test(input.clientMutationId)) {
      throw new ArkmePluginError('extension-share-invalid', '扩展分享参数无效', false, 400)
    }
    const share = await this.client.rotateShareLink(input.extensionId.trim(), input.clientMutationId, input.signal)
    let url: URL
    try { url = new URL(share.url) } catch (error) {
      throw new ArkmePluginError('extension-share-contract-invalid', '市集返回了无效分享链接', false, 502, { cause: error })
    }
    if (!SHARE_REF_RE.test(share.ref) || url.protocol !== 'https:' || !url.pathname.endsWith(`/${share.ref}`)
      || url.username !== '' || url.password !== '') {
      throw new ArkmePluginError('extension-share-contract-invalid', '市集返回了无效分享链接', false, 502)
    }
    return share
  }

  async readSharedDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeSharedExtensionDetail> {
    const response = await this.client.sharedDetail(requiredShareRef(shareRef), signal)
    return assertSharedExtensionDetail(response.extension)
  }

  async resolveSharedCatalogTarget(shareRef: string, signal?: AbortSignal): Promise<{ extension_id: string; artifact_kind?: string }> {
    const target = await this.client.resolveSharedCatalogTarget(requiredShareRef(shareRef), signal)
    const extension_id = requiredId(target.extension_id, 'extension_id')
    const artifact_kind = typeof target.artifact_kind === 'string' && target.artifact_kind.trim() !== ''
      ? target.artifact_kind.trim()
      : undefined
    return {
      extension_id,
      ...(artifact_kind === undefined ? {} : { artifact_kind }),
    }
  }

  async resolveSharedCatalogDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
    const target = await this.resolveSharedCatalogTarget(shareRef, signal)
    return await this.inspect(target.extension_id, signal)
  }

  async readIcon(extensionIdValue: string, iconRefValue: string, signal?: AbortSignal): Promise<ArkmeExtensionIconBytes> {
    const extensionId = requiredId(extensionIdValue, 'extension_id')
    const iconRef = iconRefValue.trim()
    if (!ICON_REF_RE.test(iconRef)) {
      throw new ArkmePluginError('extension-icon-ref-invalid', '扩展头像引用无效', false, 400)
    }
    const cacheKey = `${extensionId}\0${iconRef}`
    const cached = this.iconCache.get(cacheKey)
    if (cached !== undefined) return { ...cached, data: new Uint8Array(cached.data) }
    const resolution = await this.client.resolveIcon(extensionId, iconRef, signal)
    if (resolution.extension_id !== extensionId || resolution.icon_ref !== iconRef
      || !['image/png', 'image/jpeg', 'image/webp'].includes(resolution.content_type)
      || resolution.icon_size <= 0 || resolution.icon_size > ARKME_EXTENSION_ICON_MAX_BYTES) {
      throw new ArkmePluginError('extension-icon-contract-invalid', '市集返回了不一致的头像解析结果', false, 502)
    }
    const data = await this.client.downloadIcon(resolution, signal)
    const sha256 = createHash('sha256').update(data).digest('hex')
    if (data.byteLength !== resolution.icon_size || sha256 !== resolution.icon_sha256) {
      throw new ArkmePluginError('extension-icon-download-invalid', '扩展头像下载校验失败', false, 502)
    }
    const value: ArkmeExtensionIconBytes = {
      extensionId,
      iconRef,
      mediaType: resolution.content_type,
      data: new Uint8Array(data),
    }
    this.iconCache.set(cacheKey, value)
    while (this.iconCache.size > 128) {
      const oldest = this.iconCache.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.iconCache.delete(oldest)
    }
    return { ...value, data: new Uint8Array(value.data) }
  }

  async readPreview(extensionIdValue: string, previewRefValue: string, signal?: AbortSignal): Promise<ArkmeExtensionPreviewBytes> {
    const extensionId = requiredId(extensionIdValue, 'extension_id')
    const previewRef = requiredPreviewRef(previewRefValue)
    const cacheKey = `${extensionId}\0${previewRef}`
    const cached = this.previewCache.get(cacheKey)
    if (cached !== undefined) return { ...cached, data: new Uint8Array(cached.data) }
    const resolution = await this.client.resolvePreview(extensionId, previewRef, signal)
    if (resolution.extension_id !== extensionId || resolution.preview_ref !== previewRef
      || !['image/png', 'image/jpeg', 'image/webp'].includes(resolution.content_type)
      || resolution.preview_size <= 0 || resolution.preview_size > ARKME_EXTENSION_PREVIEW_MAX_BYTES) {
      throw new ArkmePluginError('extension-preview-contract-invalid', '市集返回了不一致的预览图解析结果', false, 502)
    }
    const data = await this.client.downloadPreview(resolution, signal)
    const sha256 = createHash('sha256').update(data).digest('hex')
    if (data.byteLength !== resolution.preview_size || sha256 !== resolution.preview_sha256) {
      throw new ArkmePluginError('extension-preview-download-invalid', '扩展预览图下载校验失败', false, 502)
    }
    const value: ArkmeExtensionPreviewBytes = {
      extensionId,
      previewRef,
      mediaType: resolution.content_type,
      data: new Uint8Array(data),
    }
    this.previewCache.set(cacheKey, value)
    while (this.previewCache.size > 128) {
      const oldest = this.previewCache.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.previewCache.delete(oldest)
    }
    return { ...value, data: new Uint8Array(value.data) }
  }
}
