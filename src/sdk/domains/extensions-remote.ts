import { ArkmeSdkMediaFiles } from './media-files.js'
import { ArkmeClientError, ArkmeSdkCore, getSdkInternals } from '../core.js'
import type { ArkmeSubscribeOptions } from '../core.js'
import { observeDshAccountSession } from '../../dsh-remote/account-session-observer.js'
import type { DshDirectoryDelta } from '../../dsh-remote/account-session-directory.js'
import type { DshAccountSessionCommandOptions, DshAccountSessionPage, DshAccountSessionHistory, DshAccountSessionCursor, DshSessionHistoryCursor } from '../../dsh-remote/account-session-types.js'
import type { ArkmePluginResponse } from '../../types.js'
import type {
  ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeExtensionCatalogSort,
  ArkmeExtensionClassificationPage, ArkmeExtensionClassificationTree,
  ArkmeExtensionCompleteDeleteResult, ArkmeExtensionEnabledResult, ArkmeExtensionEnabledState,
  ArkmeExtensionIconMediaType, ArkmeExtensionIconResult, ArkmeExtensionInstallPreview,
  ArkmeExtensionPublishResult, ArkmeInstalledExtensionView, ArkmeExtensionAuditResult,
  ArkmeExtensionMetadataUpdateInput, ArkmeExtensionPreviewGallery, ArkmeExtensionPreviewMediaType,
  ArkmeExtensionReviewCreateInput, ArkmeExtensionReviewCreateResult, ArkmeExtensionReviewPage,
  ArkmeExtensionShare, ArkmeSharedExtensionDetail,
  ArkmeMiniAppDetailView, ArkmeMiniAppIconRegenerateResult,
  ArkmeMiniAppPublishPublicResult, ArkmeMiniAppPublishTeamResult,
  ArkmeMiniAppPurgeResult, ArkmeMiniAppRestoreResult,
  ArkmeMiniAppTrashListResult, ArkmeMiniAppTrashResult,
  ArkmeMiniAppUnpublishResult, ArkmeTeamManagedMiniAppsListResult,
  ArkmeTeamMiniAppStateFilter,
  ArkmeTeamDataSpaceAdoptResult, ArkmeTeamDataSpaceBindingGrantResult,
  ArkmeTeamDataSpaceBindingRevokeResult, ArkmeTeamDataSpaceBindingsListResult,
  ArkmeTeamDataSpaceCollectionGrant, ArkmeTeamDataSpaceGetResult,
  ArkmeTeamDataSpacesListResult,
} from '../../extensions/types.js'
import type { ArkmeMyExtensionPage, ArkmeMyExtensionPublishInput } from '../../extensions/owned-types.js'
import { normalizeGitHubRepositoryURL } from '../../extensions/source.js'
import type { DshRemoteStatus } from '../../dsh-remote/types.js'

async function requireExtensionPublishRecovery(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.extensionPublishRecovery !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持发布状态查询与恢复', retryable: false })
}

async function requireTeamDataSpaces(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.teamDataSpacesV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持团队共享数据空间，请升级', retryable: false })
  }
}

async function requireTeamMiniAppAdmin(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.teamMiniAppAdminV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持团队小程序全生命周期管理，请升级', retryable: false })
  }
}

export class ArkmeSdkExtensionsRemote extends ArkmeSdkMediaFiles {
  /** Read Browser-safe installed extension projections without Host filesystem paths or runtime IDs. */
  async installedExtensions(signal?: AbortSignal): Promise<ArkmeInstalledExtensionView[]> {
    return await this.call<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, signal)
  }

  /** Search the market through the same Host owner used by Arkme UI and Tools. */
  async searchExtensions(query = '', limit = 20, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50) throw new TypeError('Arkme extension search limit must be 1-50')
    return await this.call<ArkmeExtensionCatalogPage>('extensions.catalog.list', { query: query.trim(), limit }, signal)
  }

  async extensionDetail(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionCatalogItem>('extensions.catalog.detail', { extensionId: extensionId.trim() }, signal)
  }

  /** Query V1/V2/V3 install authority before asking the user to approve installation. */
  async extensionInstallPreview(extensionId: string, version?: string, signal?: AbortSignal): Promise<ArkmeExtensionInstallPreview> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionInstallPreview>('extensions.install.preview', {
      extensionId: extensionId.trim(),
      ...(version === undefined || version.trim() === '' ? {} : { version: version.trim() }),
    }, signal)
  }

  async extensionEnabledState(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionEnabledState> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionEnabledState>('extensions.enabled-state', { extensionId }, signal)
  }

  /** Change desired activation without uninstalling the verified extension artifact. */
  async setExtensionEnabled(
    extensionId: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionEnabledResult> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionEnabledResult>('extensions.enabled.set', { extensionId, enabled }, signal)
  }

  /**
   * Delete an owned marketplace extension and remove its current local runtime/Profile/source references.
   * Consumers must call this only from an explicit current human delete action.
   */
  async deleteExtension(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCompleteDeleteResult> {
    const normalized = extensionId.trim()
    if (normalized === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionCompleteDeleteResult>('extensions.delete', { extensionId: normalized }, signal)
  }

  /** Build the same-origin URL used by every extension list/detail avatar surface. */
  extensionIconUrl(extensionId: string, iconRef: string): string {
    if (extensionId.trim() === '' || !/^icon_v1_[a-f0-9]{64}$/.test(iconRef.trim())) {
      throw new TypeError('Arkme extension icon identity is invalid')
    }
    return `${getSdkInternals(this).route}/extension-icon?extension_id=${encodeURIComponent(extensionId.trim())}&icon_ref=${encodeURIComponent(iconRef.trim())}`
  }

  /** Upload or replace an owned extension icon without exposing registry signed transport. */
  async setExtensionIcon(
    extensionId: string,
    file: Blob,
    options: { clientMutationId?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionIconResult> {
    const mediaType = file.type.toLowerCase() as ArkmeExtensionIconMediaType
    if (extensionId.trim() === '' || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) {
      throw new TypeError('Arkme extension icon must be PNG, JPEG, or WebP')
    }
    if (file.size <= 0 || file.size > 2 * 1024 * 1024) throw new TypeError('Arkme extension icon must be smaller than 2 MiB')
    const mutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mutationId)) {
      throw new TypeError('Arkme extension icon mutation id must be a UUID')
    }
    const response = await getSdkInternals(this).fetchImpl(`${getSdkInternals(this).route}/extension-icon/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': mediaType,
        'X-Arkme-Extension-Id': extensionId.trim(),
        'X-Arkme-Idempotency-Key': mutationId,
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    let body: ArkmePluginResponse<ArkmeExtensionIconResult>
    try { body = await response.json() as ArkmePluginResponse<ArkmeExtensionIconResult> } catch {
      throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
    }
    if (!body.ok) throw new ArkmeClientError(body.error)
    return body.value
  }

  extensionPreviewUrl(extensionId: string, previewRef: string): string {
    if (extensionId.trim() === '' || !/^preview_v1_[a-f0-9]{64}$/.test(previewRef.trim())) {
      throw new TypeError('Arkme extension preview identity is invalid')
    }
    return `${getSdkInternals(this).route}/extension-preview?extension_id=${encodeURIComponent(extensionId.trim())}&preview_ref=${encodeURIComponent(previewRef.trim())}`
  }

  async addExtensionPreview(
    extensionId: string,
    file: Blob,
    options: { clientMutationId?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionPreviewGallery> {
    const mediaType = file.type.toLowerCase() as ArkmeExtensionPreviewMediaType
    if (extensionId.trim() === '' || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) {
      throw new TypeError('Arkme extension preview must be PNG, JPEG, or WebP')
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) throw new TypeError('Arkme extension preview must be smaller than 5 MiB')
    const mutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mutationId)) {
      throw new TypeError('Arkme extension preview mutation id must be a UUID')
    }
    const response = await getSdkInternals(this).fetchImpl(`${getSdkInternals(this).route}/extension-preview/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': mediaType,
        'X-Arkme-Extension-Id': extensionId.trim(),
        'X-Arkme-Idempotency-Key': mutationId,
      },
      body: file,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    let body: ArkmePluginResponse<ArkmeExtensionPreviewGallery>
    try { body = await response.json() as ArkmePluginResponse<ArkmeExtensionPreviewGallery> } catch {
      throw new ArkmeClientError({ code: 'local-response-invalid', message: 'Arkme 插件返回了无效响应', retryable: true })
    }
    if (!body.ok) throw new ArkmeClientError(body.error)
    return body.value
  }

  async deleteExtensionPreview(
    extensionId: string,
    previewRef: string,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    if (extensionId.trim() === '' || !/^preview_v1_[a-f0-9]{64}$/.test(previewRef.trim())
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme extension preview delete parameters are invalid')
    }
    return await this.call<ArkmeExtensionPreviewGallery>('extensions.preview.delete', {
      extensionId: extensionId.trim(), previewRef: previewRef.trim(), expectedRevision,
    }, signal)
  }

  async reorderExtensionPreviews(
    extensionId: string,
    orderedPreviewRefs: string[],
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    const refs = orderedPreviewRefs.map(value => value.trim())
    if (extensionId.trim() === '' || refs.length <= 0 || refs.length > 20
      || refs.some(value => !/^preview_v1_[a-f0-9]{64}$/.test(value)) || new Set(refs).size !== refs.length
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme extension preview reorder parameters are invalid')
    }
    return await this.call<ArkmeExtensionPreviewGallery>('extensions.preview.reorder', {
      extensionId: extensionId.trim(), orderedPreviewRefs: refs, expectedRevision,
    }, signal)
  }

  /** Run a user-triggered AI audit for one marketplace extension without installing it. */
  async auditExtension(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionAuditResult> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension ID must not be empty')
    return await this.call<ArkmeExtensionAuditResult>('extensions.audit.check', { extensionId: extensionId.trim() }, signal)
  }

  /** Browse public marketplace extensions with server-owned query, ordering and cursor semantics. */
  async extensionCatalog(options: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    ownerUserId?: number
    excludeExtensionId?: string
    signal?: AbortSignal
  } = {}): Promise<ArkmeExtensionCatalogPage> {
    if (options.ownerUserId !== undefined && (!Number.isSafeInteger(options.ownerUserId) || options.ownerUserId <= 0)) {
      throw new TypeError('Arkme extension owner user id must be a positive safe integer')
    }
    return await this.call<ArkmeExtensionCatalogPage>('extensions.catalog.list', {
      ...(options.query === undefined || options.query.trim() === '' ? {} : { query: options.query.trim() }),
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.cursor === undefined || options.cursor.trim() === '' ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.ownerUserId === undefined ? {} : { ownerUserId: options.ownerUserId }),
      ...(options.excludeExtensionId === undefined || options.excludeExtensionId.trim() === ''
        ? {}
        : { excludeExtensionId: options.excludeExtensionId.trim() }),
    }, options.signal)
  }

  /** Read the AI-generated marketplace category tree. */
  async extensionCategories(options: { limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeExtensionClassificationTree> {
    return await this.call<ArkmeExtensionClassificationTree>('extensions.classification.tree', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** Browse one AI category while retaining the same server-side ordering contract. */
  async extensionCategoryItems(categoryId: string, options: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    signal?: AbortSignal
  } = {}): Promise<ArkmeExtensionClassificationPage> {
    if (categoryId.trim() === '') throw new TypeError('Arkme extension category id must not be empty')
    return await this.call<ArkmeExtensionClassificationPage>('extensions.classification.items', {
      categoryId: categoryId.trim(),
      ...(options.query === undefined || options.query.trim() === '' ? {} : { query: options.query.trim() }),
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.cursor === undefined || options.cursor.trim() === '' ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** List current-account sources with their Host-derived dynamic-cordis-v2 or profile-native-v3 publication route. */
  async myExtensions(options: { currentSessionId?: string; signal?: AbortSignal } = {}): Promise<ArkmeMyExtensionPage> {
    return await this.call<ArkmeMyExtensionPage>('extensions.mine.list', {
      ...(options.currentSessionId === undefined || options.currentSessionId.trim() === ''
        ? {}
        : { currentSessionId: options.currentSessionId.trim() }),
    }, options.signal)
  }

  /** List this account's publication receipts without starting validation or audit. */
  async extensionPublishSessions(options: { limit?: number; offset?: number; signal?: AbortSignal } = {}): Promise<import('../../extensions/types.js').ArkmeExtensionPublishPage> {
    await requireExtensionPublishRecovery(this, options.signal)
    return await this.call('extensions.publish.list', { limit: options.limit ?? 20, offset: options.offset ?? 0 }, options.signal)
  }

  /** Read-only: this never starts an audit or retries publication. */
  async extensionPublishStatus(publishSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    await requireExtensionPublishRecovery(this, signal)
    if (publishSessionId.trim() === '') throw new TypeError('Publish session id must not be empty')
    return await this.call('extensions.publish.status', { publishSessionId }, signal)
  }

  /** Write: call only for an explicit current human action. Never automatically retry. */
  async resumeExtensionPublish(publishSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    await requireExtensionPublishRecovery(this, signal)
    if (publishSessionId.trim() === '') throw new TypeError('Publish session id must not be empty')
    return await this.call('extensions.publish.resume', { publishSessionId }, signal)
  }

  /** Publish one exact owned source through its Host-derived V2 or V3 route after explicit current-user intent. */
  publishMyExtension(input: ArkmeMyExtensionPublishInput, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    if (input.ownedRef.trim() === '') throw new TypeError('Arkme extension reference must not be empty')
    if (input.name.trim() === '' || input.name.trim().length > 120) throw new TypeError('Arkme extension name is invalid')
    if (input.description.length > 2_000) throw new TypeError('Arkme extension description is too long')
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(input.version.trim())) {
      throw new TypeError('Arkme extension version must be SemVer')
    }
    if (!['private', 'unlisted', 'public'].includes(input.visibility)) throw new TypeError('Arkme extension visibility is invalid')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientMutationId)) {
      throw new TypeError('Arkme extension client mutation id must be a UUID')
    }
		let githubRepositoryUrl: string | undefined
		try { githubRepositoryUrl = normalizeGitHubRepositoryURL(input.githubRepositoryUrl) } catch {
			throw new TypeError('Arkme extension GitHub repository URL is invalid')
		}
    return this.call<ArkmeExtensionPublishResult>('extensions.mine.publish', {
      ownedRef: input.ownedRef,
      name: input.name,
      description: input.description,
      version: input.version,
      visibility: input.visibility,
      ...(input.changelog === undefined || input.changelog.trim() === '' ? {} : { changelog: input.changelog }),
		...(githubRepositoryUrl === undefined ? {} : { githubRepositoryUrl }),
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async updateExtensionMetadata(
    extensionId: string,
    input: ArkmeExtensionMetadataUpdateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionCatalogItem> {
    const name = input.name.trim()
    const description = input.description.trim()
    if (extensionId.trim() === '' || name === '' || [...name].length > 120 || [...description].length > 2_000
      || (input.visibility !== 'private' && input.visibility !== 'public')) {
      throw new TypeError('Arkme extension metadata or visibility is invalid')
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientMutationId)) {
      throw new TypeError('Arkme extension metadata mutation id must be a UUID')
    }
    return await this.call<ArkmeExtensionCatalogItem>('extensions.metadata.update', {
      extensionId: extensionId.trim(), name, description, visibility: input.visibility,
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async rotateExtensionShare(extensionId: string, clientMutationId: string, signal?: AbortSignal): Promise<ArkmeExtensionShare> {
		if (extensionId.trim() === '' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMutationId)) {
			throw new TypeError('Arkme extension share rotation input is invalid')
		}
		return await this.call<ArkmeExtensionShare>('extensions.share.rotate', {
			extensionId: extensionId.trim(), clientMutationId,
		}, signal)
	}

  async extensionShareDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeSharedExtensionDetail> {
		const normalized = shareRef.trim()
		if (!/^extshare_[0-9a-f]{32}$/.test(normalized)) {
			throw new TypeError('Arkme extension share reference is invalid')
		}
		return await this.call<ArkmeSharedExtensionDetail>('extensions.share.detail', { shareRef: normalized }, signal)
	}

  async extensionShareCatalogDetail(shareRef: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
		const normalized = shareRef.trim()
		if (!/^extshare_[0-9a-f]{32}$/.test(normalized)) {
			throw new TypeError('Arkme extension share reference is invalid')
		}
		return await this.call<ArkmeExtensionCatalogItem>('extensions.share.resolve', { shareRef: normalized }, signal)
	}

  /** List active team-owned shared data spaces through the shared Host owner using opaque teamRef. */
  async listTeamDataSpaces(
    input: { teamRef: string; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpacesListResult> {
    if (input.teamRef.trim() === '') throw new TypeError('Arkme teamRef must not be empty')
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpacesListResult>('miniapps.team.data-spaces.list', {
      teamRef: input.teamRef.trim(),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.cursor === undefined || input.cursor.trim() === '' ? {} : { cursor: input.cursor.trim() }),
    }, signal)
  }

  /** Inspect one team-owned shared data space by opaque teamRef plus spaceId, slug, or sourceExtensionId. */
  async getTeamDataSpace(
    input: { teamRef: string; spaceId?: string; slug?: string; sourceExtensionId?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpaceGetResult> {
    if (input.teamRef.trim() === '') throw new TypeError('Arkme teamRef must not be empty')
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpaceGetResult>('miniapps.team.data-spaces.get', {
      teamRef: input.teamRef.trim(),
      ...(input.spaceId === undefined || input.spaceId.trim() === '' ? {} : { spaceId: input.spaceId.trim() }),
      ...(input.slug === undefined || input.slug.trim() === '' ? {} : { slug: input.slug.trim() }),
      ...(input.sourceExtensionId === undefined || input.sourceExtensionId.trim() === '' ? {} : { sourceExtensionId: input.sourceExtensionId.trim() }),
    }, signal)
  }

  /** Adopt an existing team MiniApp storage partition in-place as a shared data space (admin only; call after explicit human action). */
  async adoptTeamDataSpace(
    input: { teamRef: string; sourceExtensionId: string; slug: string; displayName?: string; description?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpaceAdoptResult> {
    if (input.teamRef.trim() === '' || input.sourceExtensionId.trim() === '' || input.slug.trim() === '') {
      throw new TypeError('Arkme teamRef, sourceExtensionId, and slug must not be empty')
    }
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpaceAdoptResult>('miniapps.team.data-spaces.adopt', {
      teamRef: input.teamRef.trim(),
      sourceExtensionId: input.sourceExtensionId.trim(),
      slug: input.slug.trim(),
      ...(input.displayName === undefined || input.displayName.trim() === '' ? {} : { displayName: input.displayName.trim() }),
      ...(input.description === undefined || input.description.trim() === '' ? {} : { description: input.description.trim() }),
    }, signal)
  }

  /** List mount bindings for one team's shared data spaces using opaque teamRef. */
  async listTeamDataSpaceBindings(
    input: { teamRef: string; spaceId?: string; extensionId?: string; includeRevoked?: boolean; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpaceBindingsListResult> {
    if (input.teamRef.trim() === '') throw new TypeError('Arkme teamRef must not be empty')
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpaceBindingsListResult>('miniapps.team.data-spaces.bindings.list', {
      teamRef: input.teamRef.trim(),
      ...(input.spaceId === undefined || input.spaceId.trim() === '' ? {} : { spaceId: input.spaceId.trim() }),
      ...(input.extensionId === undefined || input.extensionId.trim() === '' ? {} : { extensionId: input.extensionId.trim() }),
      ...(input.includeRevoked === true ? { includeRevoked: true } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.cursor === undefined || input.cursor.trim() === '' ? {} : { cursor: input.cursor.trim() }),
    }, signal)
  }

  /** Grant or update a mount binding to a consumer MiniApp (admin only; call after explicit human action). */
  async grantTeamDataSpaceBinding(
    input: {
      teamRef: string
      spaceId: string
      extensionId: string
      mountKey: string
      approvedVersion?: string
      expectedBindingRevision?: number
      extra?: Record<string, unknown>
      collectionGrants: Record<string, ArkmeTeamDataSpaceCollectionGrant>
    },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpaceBindingGrantResult> {
    if (input.teamRef.trim() === '' || input.spaceId.trim() === '' || input.extensionId.trim() === '' || input.mountKey.trim() === '') {
      throw new TypeError('Arkme teamRef, spaceId, extensionId, and mountKey must not be empty')
    }
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpaceBindingGrantResult>('miniapps.team.data-spaces.bindings.grant', {
      teamRef: input.teamRef.trim(),
      spaceId: input.spaceId.trim(),
      extensionId: input.extensionId.trim(),
      mountKey: input.mountKey.trim(),
      ...(input.approvedVersion === undefined || input.approvedVersion.trim() === '' ? {} : { approvedVersion: input.approvedVersion.trim() }),
      ...(input.expectedBindingRevision === undefined ? {} : { expectedBindingRevision: input.expectedBindingRevision }),
      ...(input.extra === undefined ? {} : { extra: input.extra }),
      collectionGrants: input.collectionGrants,
    }, signal)
  }

  /** Immediately revoke a shared data space mount binding (admin only; call after explicit human action). */
  async revokeTeamDataSpaceBinding(
    input: { teamRef: string; bindingId: string },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamDataSpaceBindingRevokeResult> {
    if (input.teamRef.trim() === '' || input.bindingId.trim() === '') {
      throw new TypeError('Arkme teamRef and bindingId must not be empty')
    }
    await requireTeamDataSpaces(this, signal)
    return await this.call<ArkmeTeamDataSpaceBindingRevokeResult>('miniapps.team.data-spaces.bindings.revoke', {
      teamRef: input.teamRef.trim(),
      bindingId: input.bindingId.trim(),
    }, signal)
  }

  /** Fetch Stage 3 MiniApp detail including server-computed capability flags (strips raw team_id). */
  async miniAppDetail(
    extensionId: string,
    options: { teamRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMiniAppDetailView> {
    if (extensionId.trim() === '') throw new TypeError('Arkme MiniApp extensionId must not be empty')
    if (options.teamRef !== undefined && options.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    await requireTeamMiniAppAdmin(this, options.signal)
    return await this.call<ArkmeMiniAppDetailView>('miniapps.detail', {
      extensionId: extensionId.trim(),
      ...(options.teamRef !== undefined ? { teamRef: options.teamRef.trim() } : {}),
    }, options.signal)
  }

  /** List all team-owned MiniApps (published, offline/draft, review, trashed) for active Team Owners/Admins using opaque teamRef. */
  async listTeamManagedMiniApps(
    input: { teamRef: string; stateFilter?: ArkmeTeamMiniAppStateFilter; search?: string; limit?: number; offset?: number },
    signal?: AbortSignal,
  ): Promise<ArkmeTeamManagedMiniAppsListResult> {
    if (input.teamRef.trim() === '') throw new TypeError('Arkme teamRef must not be empty')
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<ArkmeTeamManagedMiniAppsListResult>('miniapps.team.manage-list', {
      teamRef: input.teamRef.trim(),
      ...(input.stateFilter ? { stateFilter: input.stateFilter } : {}),
      ...(input.search?.trim() ? { search: input.search.trim() } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.offset === undefined ? {} : { offset: input.offset }),
    }, signal)
  }

  /** Publish or transition a MiniApp to team-internal visibility (supports offline -> team and public -> team downgrade). */
  async publishMiniAppTeam(
    input: { extensionId: string; teamRef: string; version?: string; name?: string; description?: string; ageRating?: string },
    signal?: AbortSignal,
  ): Promise<Omit<ArkmeMiniAppPublishTeamResult, 'team_id'>> {
    if (input.extensionId.trim() === '' || input.teamRef.trim() === '') {
      throw new TypeError('Arkme extensionId and teamRef must not be empty')
    }
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<Omit<ArkmeMiniAppPublishTeamResult, 'team_id'>>('miniapps.team.publish', {
      extensionId: input.extensionId.trim(),
      teamRef: input.teamRef.trim(),
      ...(input.version?.trim() ? { version: input.version.trim() } : {}),
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.ageRating?.trim() ? { ageRating: input.ageRating.trim() } : {}),
    }, signal)
  }

  /** Promote a personal or team-owned MiniApp (including team-internal or team-offline) to public market visibility. */
  async publishMiniAppPublic(
    input: {
      extensionId: string
      version?: string
      name?: string
      description?: string
      ageRating?: string
      publisherType?: 'person' | 'team'
      teamRef?: string
    },
    signal?: AbortSignal,
  ): Promise<Omit<ArkmeMiniAppPublishPublicResult, 'team_id'>> {
    if (input.extensionId.trim() === '') throw new TypeError('Arkme extensionId must not be empty')
    if (input.teamRef !== undefined && input.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<Omit<ArkmeMiniAppPublishPublicResult, 'team_id'>>('miniapps.visibility.publish', {
      extensionId: input.extensionId.trim(),
      ...(input.version?.trim() ? { version: input.version.trim() } : {}),
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.ageRating?.trim() ? { ageRating: input.ageRating.trim() } : {}),
      ...(input.publisherType ? { publisherType: input.publisherType } : {}),
      ...(input.teamRef !== undefined ? { teamRef: input.teamRef.trim() } : {}),
    }, signal)
  }

  /** Unpublish a MiniApp (team-owned apps stay team-offline under team custody; personal apps become personal private). */
  async unpublishMiniApp(
    extensionId: string,
    options: { teamRef?: string; signal?: AbortSignal } = {},
  ): Promise<Omit<ArkmeMiniAppUnpublishResult, 'team_id'>> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extensionId must not be empty')
    if (options.teamRef !== undefined && options.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    await requireTeamMiniAppAdmin(this, options.signal)
    return await this.call<Omit<ArkmeMiniAppUnpublishResult, 'team_id'>>('miniapps.visibility.unpublish', {
      extensionId: extensionId.trim(),
      ...(options.teamRef !== undefined ? { teamRef: options.teamRef.trim() } : {}),
    }, options.signal)
  }

  /** Move a personal or team-owned MiniApp to trash (30-day retention). */
  async trashMiniApp(extensionId: string, signal?: AbortSignal): Promise<ArkmeMiniAppTrashResult> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extensionId must not be empty')
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<ArkmeMiniAppTrashResult>('miniapps.trash', {
      extensionId: extensionId.trim(),
    }, signal)
  }

  /** List trashed MiniApps for current user or a managed team (when teamRef is provided). */
  async listTrashedMiniApps(
    input: { teamRef?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppTrashListResult> {
    if (input.teamRef !== undefined && input.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<ArkmeMiniAppTrashListResult>('miniapps.trash.list', {
      ...(input.teamRef !== undefined ? { teamRef: input.teamRef.trim() } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.offset === undefined ? {} : { offset: input.offset }),
    }, signal)
  }

  /** Restore a trashed MiniApp (team-owned apps return to team-offline under team custody). */
  async restoreTrashedMiniApp(
    extensionId: string,
    options: { teamRef?: string; signal?: AbortSignal } = {},
  ): Promise<Omit<ArkmeMiniAppRestoreResult, 'team_id'>> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extensionId must not be empty')
    if (options.teamRef !== undefined && options.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    await requireTeamMiniAppAdmin(this, options.signal)
    return await this.call<Omit<ArkmeMiniAppRestoreResult, 'team_id'>>('miniapps.trash.restore', {
      extensionId: extensionId.trim(),
      ...(options.teamRef !== undefined ? { teamRef: options.teamRef.trim() } : {}),
    }, options.signal)
  }

  /** Permanently purge one trashed MiniApp or all trashed MiniApps in a personal/team scope. */
  async purgeTrashedMiniApps(
    input: { teamRef?: string; extensionId?: string; purgeAll?: boolean },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppPurgeResult> {
    if (input.teamRef !== undefined && input.teamRef.trim() === '') {
      throw new TypeError('Arkme teamRef must not be blank when provided')
    }
    if (input.purgeAll === true && input.extensionId !== undefined) {
      throw new TypeError('Arkme purgeTrashedMiniApps cannot combine extensionId and purgeAll=true')
    }
    if (input.purgeAll !== true && (!input.extensionId || input.extensionId.trim() === '')) {
      throw new TypeError('Arkme purgeTrashedMiniApps requires extensionId or purgeAll=true')
    }
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<ArkmeMiniAppPurgeResult>('miniapps.trash.purge', {
      ...(input.teamRef !== undefined ? { teamRef: input.teamRef.trim() } : {}),
      ...(input.extensionId !== undefined ? { extensionId: input.extensionId.trim() } : {}),
      ...(input.purgeAll === true ? { purgeAll: true } : {}),
    }, signal)
  }

  /** Update MiniApp name/description while preserving current visibility (supports private/team/public for owners and active Team Owners/Admins). */
  async updateMiniAppMetadata(
    input: { extensionId: string; name: string; description?: string; visibility?: 'private' | 'team' | 'public'; clientMutationId?: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (input.extensionId.trim() === '' || input.name.trim() === '') {
      throw new TypeError('Arkme extensionId and name must not be empty')
    }
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<Record<string, unknown>>('miniapps.metadata.update', {
      extensionId: input.extensionId.trim(),
      name: input.name.trim(),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.visibility ? { visibility: input.visibility } : {}),
      ...(input.clientMutationId?.trim() ? { clientMutationId: input.clientMutationId.trim() } : {}),
    }, signal)
  }

  /** Trigger AI icon regeneration for a MiniApp (allowed for owners and active Team Owners/Admins). */
  async regenerateMiniAppIcon(
    input: { extensionId: string; prompt?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppIconRegenerateResult> {
    if (input.extensionId.trim() === '') throw new TypeError('Arkme extensionId must not be empty')
    await requireTeamMiniAppAdmin(this, signal)
    return await this.call<ArkmeMiniAppIconRegenerateResult>('miniapps.icon.regenerate', {
      extensionId: input.extensionId.trim(),
      ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
    }, signal)
  }

  /** Read public reviews and rating summary for one extension. */
  async extensionReviews(
    extensionId: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeExtensionReviewPage> {
    if (extensionId.trim() === '') throw new TypeError('Arkme extension id must not be empty')
    return await this.call<ArkmeExtensionReviewPage>('extensions.reviews.list', {
      extensionId,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Create a top-level review or reply through the account-bound Host owner. */
  async createExtensionReview(
    input: ArkmeExtensionReviewCreateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionReviewCreateResult> {
    if (input.extensionId.trim() === '' || input.textContent.trim() === '' || input.clientMutationId.trim() === '') {
      throw new TypeError('Arkme extension review id, text, and mutation id must not be empty')
    }
    return await this.call<ArkmeExtensionReviewCreateResult>('extensions.reviews.create', {
      extensionId: input.extensionId,
      textContent: input.textContent,
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      ...(input.parentReviewRef === undefined ? {} : { parentReviewRef: input.parentReviewRef }),
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async listDshAccountSessions(options: { cursor?: DshAccountSessionCursor; limit?: number; includeDeleted?: boolean } = {}, signal?: AbortSignal): Promise<DshAccountSessionPage> {
    const result = await this.call<DshAccountSessionPage>('remote.sessions.list', options, signal)
    if (result.contractVersion !== 1) throw new Error('账号会话协议版本不受支持')
    return result
  }

  async readDshAccountSession(options: { runtimeRef: string; sessionRef: string; cursor?: DshSessionHistoryCursor; source?: 'host' | 'cloud' }, signal?: AbortSignal): Promise<DshAccountSessionHistory> {
    return await this.call('remote.session.read', options, signal)
  }

  async commandDshAccountSession(options: DshAccountSessionCommandOptions, signal?: AbortSignal): Promise<unknown> {
    return await this.call('remote.session.command', options, signal)
  }

  /** A committed delta when available; otherwise refresh the authoritative directory. */
  observeDshAccountSessions(changed: (delta?: DshDirectoryDelta) => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    return observeDshAccountSession(getSdkInternals(this).route, getSdkInternals(this).fetchImpl, undefined, changed, options)
  }

  observeDshAccountSession(target: { runtimeRef: string; sessionRef: string }, changed: () => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    return observeDshAccountSession(getSdkInternals(this).route, getSdkInternals(this).fetchImpl, target, changed, options)
  }

  /** Account-authorized native DSH carrier. Callers retain native RPC result semantics. */
  async nativeDshRequest(options: { runtimeRef: string; requestRef: string; body: { mode: 'call' | 'pull' | 'close'; endpoint?: string; payload?: { args: Record<string, unknown> }; streamRef?: string } }, signal?: AbortSignal): Promise<unknown> {
    return await this.call('remote.session.native', options, signal)
  }

  async currentDesktopSession(signal?: AbortSignal): Promise<{ session: { sessionRef: string; workspaceRef: string; title?: string; running?: boolean; projectionAsOfSeq?: number } | null }> {
    return await this.call('remote.currentSession', undefined, signal)
  }

  async remoteStatus(signal?: AbortSignal): Promise<DshRemoteStatus> {
    return await this.call<DshRemoteStatus>('remote.getStatus', undefined, signal)
  }

  async renameRemoteDesktop(displayName: string, signal?: AbortSignal): Promise<DshRemoteStatus> {
    const normalized = displayName.trim()
    if (normalized === '' || [...normalized].length > 80) throw new TypeError('Remote desktop name must contain 1 to 80 characters')
    return await this.call<DshRemoteStatus>('remote.renameDesktop', { displayName: normalized }, signal)
  }

  subscribeRemote(
    listener: (status: DshRemoteStatus) => void,
    options: ArkmeSubscribeOptions = {},
  ): () => void {
    const intervalMs = Math.min(60_000, Math.max(1_000, Math.trunc(options.intervalMs ?? 2_000)))
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let revision = -1
    const poll = async (): Promise<void> => {
      if (stopped) return
      try {
        const status = await this.remoteStatus()
        if (!stopped && status.revision !== revision) { revision = status.revision; listener(status) }
      } catch (error) { options.onError?.(error) }
      finally { if (!stopped) { timer = setTimeout(() => { void poll() }, intervalMs); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate === false) { timer = setTimeout(() => { void poll() }, intervalMs); (timer as { unref?: () => void }).unref?.() }
    else void poll()
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer) }
  }
}
