import { setTimeout as delay } from 'node:timers/promises'
import { DESKTOP_MINIAPP_BRIDGE_VERSION } from '../miniapps/types.js'
import { assertHostCapability } from '../host-policy.js'
import { ArkmePluginError } from '../arkme-service.js'
import { publishFailure, publishReceipt } from './publish-failure.js'
import type { ArkmeExtensionPublishPage } from './types.js'
import { ARKME_EXTENSION_FORMAT, ARKME_EXTENSION_FORMAT_VERSION,
  ARKME_EXTENSION_ICON_MAX_BYTES, ARKME_EXTENSION_MAX_BYTES, ARKME_EXTENSION_PREVIEW_MAX_BYTES,
  type ArkmeExtensionArtifact, type ArkmeExtensionCatalogItem,
  type ArkmeExtensionCatalogPage, type ArkmeExtensionCatalogSort,
  type ArkmeExtensionClassificationPage, type ArkmeExtensionClassificationTree,
  type ArkmeExtensionDeleteResult, type ArkmeExtensionIconMediaType,
  type ArkmeExtensionIconResolution, type ArkmeExtensionIconResult, type ArkmeExtensionIconUploadSession,
  type ArkmeExtensionPreviewGallery, type ArkmeExtensionPreviewMediaType,
  type ArkmeExtensionPreviewResolution, type ArkmeExtensionPreviewUploadSession,
  type ArkmeExtensionInstallResolution, type ArkmeExtensionPublishResult,
  type ArkmeExtensionEditableVisibility, type ArkmeExtensionMetadataUpdateResult,
  type ArkmeBundlePublishSession, type ArkmeExtensionPublishSession,
  type ArkmeExtensionUpdateResolution, type ArkmeExtensionVisibility,
  type ArkmeExtensionReviewWireCreateResult, type ArkmeExtensionReviewWirePage,
	type ArkmeExtensionShare,
	type ArkmeSharedExtensionDetail,
  type ArkmeInstalledExtension,
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
  type ArkmeExtensionManifest,
  type ArkmeExtensionAuditResult, type ArkmeExtensionAuditTrigger,
  type MiniAppPlatformCapability,
  type MiniAppPlatformCapabilityStatus,
  type MiniAppPlatformCapabilityTier,
  type MiniAppCapabilityUpgradeOverview,
  type MiniAppPendingCapabilityUpgradeSummary,
} from './types.js'
export {
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
} from './types.js'
export type {
  MiniAppPlatformCapability,
  MiniAppPlatformCapabilityStatus,
  MiniAppPlatformCapabilityTier,
  MiniAppCapabilityUpgradeOverview,
  MiniAppPendingCapabilityUpgradeSummary,
} from './types.js'
import { assertExtensionArtifactSize } from './artifact.js'
import {
  ARKME_BUNDLE_ARTIFACT_KIND, ARKME_BUNDLE_CONTRACT_VERSION, ARKME_BUNDLE_MAX_BYTES,
  ARKME_NATIVE_BUNDLE_ARTIFACT_KIND, ARKME_NATIVE_BUNDLE_CONTRACT_VERSION,
  type ArkmeBundleArtifact, type ArkmeBundlePublishSource,
  type ArkmeNativeBundleArtifact, type ArkmeNativeBundlePublishSource,
} from './bundle-artifact.js'
import type { ArkmeExtensionUploadSlot } from './types.js'

export type ExtensionAuthenticatedPost = <T>(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  options?: { expectedUserId?: number },
) => Promise<T>

export interface ExtensionDownloadProgress {
  downloadedBytes: number
  totalBytes?: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function legacyManifest(value: unknown): ArkmeExtensionManifest | undefined {
  const manifest = record(value)
  const runtime = record(manifest?.runtime)
  const halves = record(manifest?.halves)
  const entrypoints = record(manifest?.entrypoints)
  const permissions = manifest?.permissions
  if (manifest?.format !== ARKME_EXTENSION_FORMAT || manifest.format_version !== ARKME_EXTENSION_FORMAT_VERSION
    || typeof manifest.name !== 'string' || typeof manifest.description !== 'string' || typeof manifest.version !== 'string'
    || typeof runtime?.dsh !== 'string' || typeof runtime.arkme_provider_contract !== 'number'
    || typeof halves?.host !== 'boolean' || typeof halves.client !== 'boolean'
    || !Array.isArray(permissions) || !permissions.every(permission => typeof permission === 'string')
    || entrypoints === undefined
    || (entrypoints.host !== undefined && entrypoints.host !== 'host.js')
    || (entrypoints.client !== undefined && entrypoints.client !== 'client.js')) return undefined
  return {
    format: ARKME_EXTENSION_FORMAT,
    format_version: ARKME_EXTENSION_FORMAT_VERSION,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    runtime: { dsh: runtime.dsh, arkme_provider_contract: runtime.arkme_provider_contract },
    halves: { host: halves.host, client: halves.client },
    permissions: [...permissions],
    entrypoints: {
      ...(entrypoints.host === 'host.js' ? { host: 'host.js' as const } : {}),
      ...(entrypoints.client === 'client.js' ? { client: 'client.js' as const } : {}),
    },
  }
}

function catalogItemWithSafeManifest(item: ArkmeExtensionCatalogItem): ArkmeExtensionCatalogItem {
  const { manifest: manifestValue, ...rest } = item
  const manifest = legacyManifest(manifestValue)
  return { ...rest, ...(manifest === undefined ? {} : { manifest }) }
}

export class ExtensionPublishClient {
  constructor(
    private readonly post: ExtensionAuthenticatedPost,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 30_000,
  ) {}

  async createPublishSession(input: {
    extension_id?: string
    name: string
    description: string
    version: string
    visibility: ArkmeExtensionVisibility
    changelog?: string
    artifact_size: number
    artifact_sha256: string
    manifest_sha256: string
    manifest: Record<string, unknown>
    idempotency_key: string
  }, signal?: AbortSignal): Promise<ArkmeExtensionPublishSession> {
    assertExtensionArtifactSize(input.artifact_size)
    return await this.post('/api/v1/extensions/publish-session/create', input, signal)
  }

  async createBundlePublishSession(input: {
    extension_id?: string
    name: string
    description: string
    visibility: ArkmeExtensionVisibility
    changelog?: string
    idempotency_key: string
    bundle: ArkmeBundleArtifact
    source: ArkmeBundlePublishSource['source']
	listingSource?: { type: 'github_repository'; url: string }
    expectedUserId?: number
  }, signal?: AbortSignal): Promise<ArkmeBundlePublishSession> {
    if (input.bundle.bytes.byteLength <= 0 || input.bundle.bytes.byteLength > ARKME_BUNDLE_MAX_BYTES
      || input.source.bytes.byteLength <= 0 || input.source.bytes.byteLength > ARKME_BUNDLE_MAX_BYTES) {
      throw new ArkmePluginError('extension-bundle-size-invalid', '扩展 Bundle 或源码大小无效', false, 400)
    }
		const expectedUserId = input.expectedUserId
		const payload = {
			artifact_contract_version: ARKME_BUNDLE_CONTRACT_VERSION,
			artifact_kind: ARKME_BUNDLE_ARTIFACT_KIND,
			...(input.extension_id === undefined ? {} : { extension_id: input.extension_id }),
			name: input.name,
			description: input.description,
			package_name: input.bundle.packageName,
			version: input.bundle.version,
			execution_model: input.bundle.executionModel,
			visibility: input.visibility,
			...(input.changelog === undefined ? {} : { changelog: input.changelog }),
			bundle_size: input.bundle.bytes.byteLength,
			bundle_sha256: input.bundle.bundleSha256,
			package_json_sha256: input.bundle.packageJsonSha256,
			source_size: input.source.bytes.byteLength,
			source_sha256: input.source.sourceSha256,
			...(input.listingSource === undefined ? {} : { source: input.listingSource }),
			idempotency_key: input.idempotency_key,
		}
		try {
			return expectedUserId === undefined
				? await this.post('/api/v1/extensions/publish-session/create', payload, signal)
				: await this.post('/api/v1/extensions/publish-session/create', payload, signal, { expectedUserId })
		} catch (error) {
			throw extensionSourceError(error)
		}
  }

  async createNativeBundlePublishSession(input: {
    extension_id?: string
    name: string
    description: string
    visibility: ArkmeExtensionVisibility
    changelog?: string
    idempotency_key: string
    bundle: ArkmeNativeBundleArtifact
    source: ArkmeNativeBundlePublishSource['source']
    listingSource?: { type: 'github_repository'; url: string }
    expectedUserId?: number
  }, signal?: AbortSignal): Promise<ArkmeBundlePublishSession> {
    if (input.bundle.bytes.byteLength <= 0 || input.bundle.bytes.byteLength > ARKME_BUNDLE_MAX_BYTES
      || input.source.bytes.byteLength <= 0 || input.source.bytes.byteLength > ARKME_BUNDLE_MAX_BYTES) {
      throw new ArkmePluginError('extension-bundle-size-invalid', '扩展 Bundle 或源码大小无效', false, 400)
    }
    const expectedUserId = input.expectedUserId
    const payload = {
      artifact_contract_version: ARKME_NATIVE_BUNDLE_CONTRACT_VERSION,
      artifact_kind: ARKME_NATIVE_BUNDLE_ARTIFACT_KIND,
      ...(input.extension_id === undefined ? {} : { extension_id: input.extension_id }),
      name: input.name,
      description: input.description,
      package_name: input.bundle.packageName,
      version: input.bundle.version,
      execution_model: 'dsh-native',
      visibility: input.visibility,
      ...(input.changelog === undefined ? {} : { changelog: input.changelog }),
      bundle_size: input.bundle.bytes.byteLength,
      bundle_sha256: input.bundle.bundleSha256,
      package_json_sha256: input.bundle.packageJsonSha256,
      source_size: input.source.bytes.byteLength,
      source_sha256: input.source.sourceSha256,
      ...(input.listingSource === undefined ? {} : { source: input.listingSource }),
      idempotency_key: input.idempotency_key,
    }
    try {
      return expectedUserId === undefined
        ? await this.post('/api/v1/extensions/publish-session/create', payload, signal)
        : await this.post('/api/v1/extensions/publish-session/create', payload, signal, { expectedUserId })
    } catch (error) {
      throw extensionSourceError(error)
    }
  }

  async uploadBundle(slot: ArkmeExtensionUploadSlot, bundle: ArkmeBundleArtifact, signal?: AbortSignal): Promise<void> {
    await this.uploadBytes(slot, bundle.bytes, 'application/vnd.dsh.bundle+gzip', 'Bundle', signal)
  }

  async uploadNativeBundle(slot: ArkmeExtensionUploadSlot, bundle: ArkmeNativeBundleArtifact, signal?: AbortSignal): Promise<void> {
    await this.uploadBytes(slot, bundle.bytes, 'application/vnd.dsh.native-package+gzip', '原生 DSH Bundle', signal)
  }

  async uploadSource(
    slot: ArkmeExtensionUploadSlot,
    source: ArkmeBundlePublishSource['source'],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.uploadBytes(slot, source.bytes, 'application/vnd.arkme.extension-source+gzip', '源码', signal)
  }

  async uploadArtifact(
    uploadUrl: string,
    artifact: ArkmeExtensionArtifact,
    uploadHeaders: Readonly<Record<string, string>> = {},
    signal?: AbortSignal,
  ): Promise<void> {
    assertExtensionArtifactSize(artifact.bytes.byteLength)
    let url: URL
    try { url = new URL(uploadUrl) } catch (error) {
      throw new ArkmePluginError('extension-upload-url-invalid', '市集返回了无效上传地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'upload')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = safeSignedHeaders(uploadHeaders)
      const response = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          ...headers,
          ...Object.keys(headers).some(key => key.toLowerCase() === 'content-type')
            ? {}
            : { 'Content-Type': 'application/vnd.arkme.extension+gzip' },
        },
        body: artifact.bytes as BodyInit,
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) {
        throw new ArkmePluginError('extension-upload-failed', `扩展制品上传返回 HTTP ${response.status}`, true, 502)
      }
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-upload-timeout', '扩展制品上传超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-upload-failed', '无法上传扩展制品', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  private async uploadBytes(
    slot: ArkmeExtensionUploadSlot,
    bytes: Uint8Array,
    contentType: string,
    label: string,
    signal?: AbortSignal,
  ): Promise<void> {
    let url: URL
    try { url = new URL(slot.url) } catch (error) {
      throw new ArkmePluginError('extension-upload-url-invalid', `扩展${label}上传地址无效`, false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'upload')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = safeSignedHeaders(slot.headers ?? {})
      const response = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          ...headers,
          ...Object.keys(headers).some(key => key.toLowerCase() === 'content-type') ? {} : { 'Content-Type': contentType },
        },
        body: bytes as BodyInit,
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) throw new ArkmePluginError('extension-upload-failed', `扩展${label}上传返回 HTTP ${response.status}`, true, 502)
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-upload-timeout', `扩展${label}上传超时或已取消`, true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-upload-failed', `无法上传扩展${label}`, true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async completePublishSession(
    publishSessionId: string,
    signal?: AbortSignal,
    expectedUserId?: number,
  ): Promise<ArkmeExtensionPublishResult> {
    try {
      const result = expectedUserId === undefined
        ? await this.post<ArkmeExtensionPublishResult>('/api/v1/extensions/publish-session/complete', {
          publish_session_id: publishSessionId,
        }, signal)
        : await this.post<ArkmeExtensionPublishResult>('/api/v1/extensions/publish-session/complete', {
          publish_session_id: publishSessionId,
        }, signal, { expectedUserId })
      return await this.awaitPublishAttempt({ ...result, publish_session_id: publishSessionId }, signal, expectedUserId)
    } catch (error) {
      if (error instanceof ArkmePluginError && error.upstreamStatus === 409
        && ['制品尚未上传完成', '源码尚未上传完成'].some(message => error.message.includes(message))) {
        throw new ArkmePluginError(
          'extension-publish-upload-pending',
          error.message,
          true,
          409,
          { cause: error, upstreamStatus: error.upstreamStatus, ...(error.retryAfterMillis === undefined ? {} : { retryAfterMillis: error.retryAfterMillis }) },
        )
      }
      throw publishFailure(error)
    }
  }

  async listPublishSessions(limit = 20, offset = 0, signal?: AbortSignal): Promise<ArkmeExtensionPublishPage> {
    await this.requirePublishRecovery(signal)
    const page = await this.post<ArkmeExtensionPublishPage>('/api/v1/extensions/publish-session/list', { limit, offset }, signal)
    return { ...page, items: page.items.map(item => publishReceipt(item)).filter((item): item is ArkmeExtensionPublishResult => item !== undefined) }
  }

  async resumePublishSession(publishSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult> {
    await this.requirePublishRecovery(signal)
    try {
      const result = await this.post<ArkmeExtensionPublishResult>('/api/v1/extensions/publish-session/resume', { publish_session_id: publishSessionId }, signal)
      return await this.awaitPublishAttempt({ ...result, publish_session_id: publishSessionId }, signal)
    } catch (error) { throw publishFailure(error) }
  }

  private async awaitPublishAttempt(
    initial: ArkmeExtensionPublishResult,
    signal?: AbortSignal,
    expectedUserId?: number,
  ): Promise<ArkmeExtensionPublishResult> {
    let receipt = initial
    // Poll only after this explicit write was accepted. No write is retried, and
    // closing the caller stops reads while the durable server attempt continues.
    const budget = AbortSignal.timeout(100_000)
    const readSignal = signal === undefined ? budget : AbortSignal.any([signal, budget])
    try {
      for (let reads = 0; receipt.execution_state === 'running' && reads < 50; reads += 1) {
        await delay(2_000, undefined, { signal: readSignal })
        receipt = await this.publishStatus(initial.publish_session_id!, readSignal, expectedUserId)
      }
      if (receipt.status === 'published') return receipt
      if (receipt.execution_state !== undefined) {
        throw new Error(receipt.error_message || receipt.validation_error_message || '发布仍未完成，请在发布记录中查询状态')
      }
      return receipt
    } catch (error) {
      throw publishFailure(error, receipt)
    }
  }

  private async requirePublishRecovery(signal?: AbortSignal): Promise<void> {
    const page = await this.myList({ limit: 1 }, signal)
    if (page.publication_capabilities?.publish_recovery !== true) throw new ArkmePluginError('capability-unsupported', '当前发布服务尚不支持发布记录与恢复，请升级发布服务', false, 409)
  }

  async publishStatus(
    publishSessionId: string,
    signal?: AbortSignal,
    expectedUserId?: number,
  ): Promise<ArkmeExtensionPublishResult> {
    const result = expectedUserId === undefined
      ? await this.post<unknown>('/api/v1/extensions/publish-session/status', {
        publish_session_id: publishSessionId,
      }, signal)
      : await this.post<unknown>('/api/v1/extensions/publish-session/status', {
        publish_session_id: publishSessionId,
      }, signal, { expectedUserId })
    const receipt = publishReceipt({ ...record(result), publish_session_id: publishSessionId })
    if (receipt === undefined) {
      throw new ArkmePluginError('extension-publish-status-invalid', '发布状态回执格式无效，请稍后重新查询', false, 502)
    }
    return receipt
  }

	async rotateShareLink(extensionId: string, clientMutationId: string, signal?: AbortSignal): Promise<ArkmeExtensionShare> {
		try {
			return await this.post('/api/v1/extensions/share/rotate', {
				extension_id: extensionId,
				client_mutation_id: clientMutationId,
			}, signal)
		} catch (error) {
			throw extensionShareError(error)
		}
	}

	async sharedDetail(shareRef: string, signal?: AbortSignal): Promise<{ extension: ArkmeSharedExtensionDetail }> {
		return await this.post('/api/public/v1/extensions/share/detail', { share_ref: shareRef }, signal)
	}

	async resolveSharedCatalogTarget(shareRef: string, signal?: AbortSignal): Promise<{ extension_id: string; artifact_kind?: string }> {
		return await this.post('/api/v1/extensions/share/resolve', { share_ref: shareRef }, signal)
	}

  async list(input: {
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
    owner_user_id?: number
    exclude_extension_id?: string
    artifact_kind?: string
    miniapp_kind?: 'app' | 'game'
    requires_room?: boolean
    chat_kind?: 'direct' | 'group'
    participant_count?: number
  } = {}, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    return await this.post('/api/public/v1/extensions/list', input, signal)
  }

  async listTeamMiniApps(input: {
    team_id: number
    include_public?: boolean
    limit?: number
    cursor?: string
  }, signal?: AbortSignal): Promise<{ items?: unknown[]; total?: number; has_more?: boolean; next_cursor?: string }> {
    return await this.post('/api/v1/miniapps/team/list', input, signal)
  }

  async getMiniAppDetail(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppDetailWire> {
    return await this.post('/api/v1/miniapps/detail', input, signal)
  }

  async listTeamManagedMiniApps(input: {
    team_id: number
    state_filter?: import('./types.js').ArkmeTeamMiniAppStateFilter
    search?: string
    limit?: number
    offset?: number
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeTeamManagedMiniAppsListWire> {
    return await this.post('/api/v1/miniapps/team/manage-list', input, signal)
  }

  async publishMiniAppTeam(input: {
    extension_id: string
    team_id: number
    version?: string
    name?: string
    description?: string
    age_rating?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppPublishTeamResult> {
    return await this.post('/api/v1/miniapps/visibility/publish-team', input, signal)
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
    return await this.post('/api/v1/miniapps/visibility/publish', input, signal)
  }

  async unpublishMiniAppToPrivate(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppUnpublishResult> {
    return await this.post('/api/v1/miniapps/visibility/unpublish', input, signal)
  }

  async trashMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppTrashResult> {
    return await this.post('/api/v1/miniapps/trash', input, signal)
  }

  async listTrashedMiniApps(input: {
    team_id?: number
    limit?: number
    offset?: number
  } = {}, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppTrashListWire> {
    return await this.post('/api/v1/miniapps/trash/list', input, signal)
  }

  async restoreTrashedMiniApp(input: {
    extension_id: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppRestoreResult> {
    return await this.post('/api/v1/miniapps/trash/restore', input, signal)
  }

  async purgeTrashedMiniApps(input: {
    team_id?: number
    extension_id?: string
    purge_all?: boolean
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppPurgeResult> {
    return await this.post('/api/v1/miniapps/trash/purge', input, signal)
  }

  async updateMiniAppMetadata(input: {
    extension_id: string
    name: string
    description: string
    visibility: 'private' | 'team' | 'public'
    client_mutation_id: string
  }, signal?: AbortSignal): Promise<{ extension: Record<string, unknown> }> {
    try {
      return await this.post('/api/v1/extensions/metadata/update', input, signal)
    } catch (error) {
      throw extensionMetadataError(error)
    }
  }

  async regenerateMiniAppIcon(input: {
    extension_id: string
    prompt?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppIconRegenerateResult> {
    return await this.post('/api/v1/miniapps/icon/regenerate', input, signal)
  }

  async listRecentMiniApps(input: {
    limit?: number
    team_id?: number
  } = {}, signal?: AbortSignal): Promise<{ items?: unknown[] }> {
    return await this.post('/api/v1/miniapps/recent/list', input, signal)
  }

  async listMiniAppInstallers(input: {
    extension_id: string
    limit?: number
    cursor?: string
  }, signal?: AbortSignal): Promise<import('./types.js').ArkmeMiniAppInstallersPage> {
    return await this.post('/api/v1/miniapps/installers/list', input, signal)
  }

  async touchRecentMiniApp(input: {
    extension_id: string
    source?: string
    last_team_id?: number
    last_page?: string
  }, signal?: AbortSignal): Promise<{ extension_id?: string; last_opened_at?: number; recorded?: boolean }> {
    return await this.post('/api/v1/miniapps/recent/touch', input, signal)
  }

  async listTeamDataSpaces(input: {
    team_id: number
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpacesListWire> {
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/list', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/list', input, signal, options)
  }

  async getTeamDataSpace(input: {
    team_id: number
    space_id?: string
    slug?: string
    source_extension_id?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceGetWire> {
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/get', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/get', input, signal, options)
  }

  async adoptTeamDataSpace(input: {
    team_id: number
    source_extension_id: string
    slug: string
    display_name?: string
    description?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceAdoptWire> {
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/adopt', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/adopt', input, signal, options)
  }

  async listTeamDataSpaceBindings(input: {
    team_id: number
    space_id?: string
    extension_id?: string
    include_revoked?: boolean
    limit?: number
    cursor?: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceBindingsListWire> {
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/bindings/list', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/bindings/list', input, signal, options)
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
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/bindings/grant', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/bindings/grant', input, signal, options)
  }

  async revokeTeamDataSpaceBinding(input: {
    team_id: number
    binding_id: string
  }, signal?: AbortSignal, options?: { expectedUserId?: number }): Promise<import('./types.js').ArkmeTeamDataSpaceBindingRevokeWire> {
    return options?.expectedUserId === undefined
      ? await this.post('/api/v1/miniapps/team-data-spaces/bindings/revoke', input, signal)
      : await this.post('/api/v1/miniapps/team-data-spaces/bindings/revoke', input, signal, options)
  }

  async classificationTree(limit = 30, signal?: AbortSignal): Promise<ArkmeExtensionClassificationTree> {
    return await this.post('/api/public/v1/extensions/classification/tree', { limit }, signal)
  }

  async classificationItems(input: {
    category_id: string
    query?: string
    sort?: ArkmeExtensionCatalogSort
    cursor?: string
    limit?: number
  }, signal?: AbortSignal): Promise<ArkmeExtensionClassificationPage> {
    return await this.post('/api/public/v1/extensions/classification/items', input, signal)
  }

  async detail(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogItem> {
    const response = await this.post<ArkmeExtensionCatalogItem | {
      extension: ArkmeExtensionCatalogItem
      platform_capabilities?: MiniAppPlatformCapability[]
      pending_capability_upgrades?: string[]
      latest_version?: string | {
        version?: string
        manifest?: ArkmeExtensionCatalogItem['manifest']
        artifact_contract_version?: 2 | 3 | 4
        artifact_kind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz' | 'arkme-miniapp'
        execution_model?: 'arkme-sandboxed' | 'dsh-native' | 'arkme-miniapp-webview' | 'arkme-system-online-web'
        native_capabilities?: import('./types.js').ArkmeNativeCapability[]
        platform_capabilities?: MiniAppPlatformCapability[]
        pending_capability_upgrades?: string[]
      }
    }>('/api/public/v1/extensions/detail', { extension_id: extensionId }, signal)
    if (!('extension' in response)) {
      const normalized = catalogItemWithSafeManifest(response)
      return {
        ...normalized,
        ...mergeFreshCapabilityCompat(normalized),
      }
    }
    const latest = response.latest_version
    const extension = catalogItemWithSafeManifest(response.extension)
    const latestObj = latest !== null && typeof latest === 'object' ? latest : undefined
    const latestManifest = latestObj !== undefined
      ? legacyManifest(latestObj.manifest)
      : undefined
    const hasLatestCaps = latestObj !== undefined
      && (latestObj.platform_capabilities !== undefined || latestObj.pending_capability_upgrades !== undefined)
    const hasExtensionCaps = extension.platform_capabilities !== undefined
      || extension.pending_capability_upgrades !== undefined
    const hasTopCaps = response.platform_capabilities !== undefined
      || response.pending_capability_upgrades !== undefined
    const capSource = hasLatestCaps
      ? latestObj
      : hasExtensionCaps
        ? extension
        : hasTopCaps
          ? response
          : undefined
    const mergedCaps = capSource === undefined ? {} : mergeFreshCapabilityCompat(capSource)
    return {
      ...extension,
      ...(typeof latest === 'string' ? { latest_stable_version: latest } : {}),
      ...(latestObj !== undefined && typeof latestObj.version === 'string'
        ? {
            latest_stable_version: latestObj.version,
            version: latestObj.version,
            ...(latestManifest === undefined ? {} : { manifest: latestManifest }),
            ...(latestObj.artifact_contract_version === undefined ? {} : { artifact_contract_version: latestObj.artifact_contract_version }),
            ...(latestObj.artifact_kind === undefined ? {} : { artifact_kind: latestObj.artifact_kind }),
            ...(latestObj.execution_model === undefined ? {} : { execution_model: latestObj.execution_model }),
            ...(latestObj.native_capabilities === undefined ? {} : { native_capabilities: [...latestObj.native_capabilities] }),
          }
        : {}),
      ...mergedCaps,
    }
  }

  async recordOpen(extensionId: string, signal?: AbortSignal): Promise<{
    extension_id: string
    open_count: number
    idempotent_replay: boolean
  }> {
    return await this.post('/api/v1/extensions/open', { extension_id: extensionId }, signal)
  }

  async setInstallationState(input: {
    extension_id: string
    installation_id: string
    installed: boolean
  }, signal?: AbortSignal): Promise<{
    extension_id: string
    installed: boolean
    install_user_count: number
  }> {
    return await this.post('/api/v1/extensions/installation-state/update', input, signal)
  }

  async syncInstallationStates(input: {
    installation_id: string
    installed_extension_ids: string[]
  }, signal?: AbortSignal): Promise<{
    installation_id: string
    install_user_counts: Record<string, number>
  }> {
    return await this.post('/api/v1/extensions/installation-state/sync', input, signal)
  }

  async versions(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    return await this.post('/api/public/v1/extensions/version-list', { extension_id: extensionId }, signal)
  }

  async auditExtension(
    extensionId: string,
    trigger: ArkmeExtensionAuditTrigger,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionAuditResult> {
    return await this.post('/api/v1/extensions/audit/check', {
      extension_id: extensionId,
      trigger,
    }, signal)
  }

  async myList(input: { cursor?: string; limit?: number } = {}, signal?: AbortSignal): Promise<ArkmeExtensionCatalogPage> {
    return await this.post('/api/v1/extensions/my-list', input, signal)
  }

  async updateMetadata(input: {
    extension_id: string
    name: string
    description: string
    visibility: ArkmeExtensionEditableVisibility
    client_mutation_id: string
  }, signal?: AbortSignal): Promise<ArkmeExtensionMetadataUpdateResult> {
    try {
      return await this.post('/api/v1/extensions/metadata/update', input, signal)
    } catch (error) {
      throw extensionMetadataError(error)
    }
  }

  async listReviews(
    extensionId: string,
    input: { limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionReviewWirePage> {
    return await this.post('/api/public/v1/extensions/reviews/list', {
      extension_id: extensionId,
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.offset === undefined ? {} : { offset: input.offset }),
    }, signal)
  }

  async createReview(input: {
    extensionId: string
    recordUid: string
    parentReviewId?: string
    textContent: string
    rating?: number
    clientMutationId: string
  }, signal?: AbortSignal): Promise<ArkmeExtensionReviewWireCreateResult> {
    return await this.post('/api/v1/extensions/reviews/create', {
      extension_id: input.extensionId,
      record_uid: input.recordUid,
      ...(input.parentReviewId === undefined ? {} : { parent_review_id: input.parentReviewId }),
      text_content: input.textContent,
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      client_mutation_id: input.clientMutationId,
    }, signal)
  }

  async deleteExtension(extensionId: string, signal?: AbortSignal): Promise<ArkmeExtensionDeleteResult> {
    return await this.post('/api/v1/extensions/delete', { extension_id: extensionId }, signal)
  }

  async createIconUploadSession(input: {
    extension_id: string
    content_type: ArkmeExtensionIconMediaType
    icon_size: number
    icon_sha256: string
    idempotency_key: string
  }, signal?: AbortSignal): Promise<ArkmeExtensionIconUploadSession> {
    if (input.icon_size <= 0 || input.icon_size > ARKME_EXTENSION_ICON_MAX_BYTES) {
      throw new ArkmePluginError('extension-icon-size-invalid', '扩展头像必须小于 2 MiB', false, 400)
    }
    return await this.post('/api/v1/extensions/icon-upload-session/create', input, signal)
  }

  async uploadIcon(
    uploadUrl: string,
    data: Uint8Array,
    mediaType: ArkmeExtensionIconMediaType,
    uploadHeaders: Readonly<Record<string, string>> = {},
    signal?: AbortSignal,
  ): Promise<void> {
    if (data.byteLength <= 0 || data.byteLength > ARKME_EXTENSION_ICON_MAX_BYTES) {
      throw new ArkmePluginError('extension-icon-size-invalid', '扩展头像必须小于 2 MiB', false, 400)
    }
    let url: URL
    try { url = new URL(uploadUrl) } catch (error) {
      throw new ArkmePluginError('extension-icon-upload-url-invalid', '市集返回了无效头像上传地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'upload')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = safeSignedHeaders(uploadHeaders)
      const response = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          ...headers,
          ...Object.keys(headers).some(key => key.toLowerCase() === 'content-type') ? {} : { 'Content-Type': mediaType },
        },
        body: data as BodyInit,
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) {
        throw new ArkmePluginError('extension-icon-upload-failed', `扩展头像上传返回 HTTP ${String(response.status)}`, true, 502)
      }
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-icon-upload-timeout', '扩展头像上传超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-icon-upload-failed', '无法上传扩展头像', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async completeIconUploadSession(iconUploadSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionIconResult> {
    return await this.post('/api/v1/extensions/icon-upload-session/complete', {
      icon_upload_session_id: iconUploadSessionId,
    }, signal)
  }

  async resolveIcon(extensionId: string, iconRef: string, signal?: AbortSignal): Promise<ArkmeExtensionIconResolution> {
    return await this.post('/api/v1/extensions/icon-resolve', {
      extension_id: extensionId,
      icon_ref: iconRef,
    }, signal)
  }

  async downloadIcon(
    resolution: ArkmeExtensionIconResolution,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    let url: URL
    try { url = new URL(resolution.download_url) } catch (error) {
      throw new ArkmePluginError('extension-icon-download-url-invalid', '市集返回了无效头像下载地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'download')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET', headers: safeSignedHeaders(resolution.download_headers ?? {}), redirect: 'error', signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new ArkmePluginError('extension-icon-download-failed', `扩展头像下载返回 HTTP ${String(response.status)}`, true, 502)
      }
      const declared = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > ARKME_EXTENSION_ICON_MAX_BYTES) {
        throw new ArkmePluginError('extension-icon-size-invalid', '扩展头像超过 2 MiB', false, 502)
      }
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = response.body.getReader()
      while (true) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        if (total > ARKME_EXTENSION_ICON_MAX_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new ArkmePluginError('extension-icon-size-invalid', '扩展头像超过 2 MiB', false, 502)
        }
        chunks.push(next.value)
      }
      const data = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength }
      return data
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-icon-download-timeout', '扩展头像下载超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-icon-download-failed', '无法下载扩展头像', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async createPreviewUploadSession(input: {
    extension_id: string
    content_type: ArkmeExtensionPreviewMediaType
    preview_size: number
    preview_sha256: string
    idempotency_key: string
  }, signal?: AbortSignal): Promise<ArkmeExtensionPreviewUploadSession> {
    if (input.preview_size <= 0 || input.preview_size > ARKME_EXTENSION_PREVIEW_MAX_BYTES) {
      throw new ArkmePluginError('extension-preview-size-invalid', '扩展预览图必须小于 5 MiB', false, 400)
    }
    return await this.post('/api/v1/extensions/preview-upload-session/create', input, signal)
  }

  async uploadPreview(
    uploadUrl: string,
    data: Uint8Array,
    mediaType: ArkmeExtensionPreviewMediaType,
    uploadHeaders: Readonly<Record<string, string>> = {},
    signal?: AbortSignal,
  ): Promise<void> {
    if (data.byteLength <= 0 || data.byteLength > ARKME_EXTENSION_PREVIEW_MAX_BYTES) {
      throw new ArkmePluginError('extension-preview-size-invalid', '扩展预览图必须小于 5 MiB', false, 400)
    }
    let url: URL
    try { url = new URL(uploadUrl) } catch (error) {
      throw new ArkmePluginError('extension-preview-upload-url-invalid', '市集返回了无效预览图上传地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'upload')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = safeSignedHeaders(uploadHeaders)
      const response = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          ...headers,
          ...Object.keys(headers).some(key => key.toLowerCase() === 'content-type') ? {} : { 'Content-Type': mediaType },
        },
        body: data as BodyInit,
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) {
        throw new ArkmePluginError('extension-preview-upload-failed', `扩展预览图上传返回 HTTP ${String(response.status)}`, true, 502)
      }
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-preview-upload-timeout', '扩展预览图上传超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-preview-upload-failed', '无法上传扩展预览图', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async completePreviewUploadSession(previewUploadSessionId: string, signal?: AbortSignal): Promise<ArkmeExtensionPreviewGallery> {
    return await this.post('/api/v1/extensions/preview-upload-session/complete', {
      preview_upload_session_id: previewUploadSessionId,
    }, signal)
  }

  async deletePreview(
    extensionId: string,
    previewRef: string,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    return await this.post('/api/v1/extensions/previews/delete', {
      extension_id: extensionId, preview_ref: previewRef, expected_revision: expectedRevision,
    }, signal)
  }

  async reorderPreviews(
    extensionId: string,
    orderedPreviewRefs: string[],
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<ArkmeExtensionPreviewGallery> {
    return await this.post('/api/v1/extensions/previews/reorder', {
      extension_id: extensionId, ordered_preview_refs: orderedPreviewRefs, expected_revision: expectedRevision,
    }, signal)
  }

  async resolvePreview(extensionId: string, previewRef: string, signal?: AbortSignal): Promise<ArkmeExtensionPreviewResolution> {
    return await this.post('/api/v1/extensions/preview-resolve', {
      extension_id: extensionId, preview_ref: previewRef,
    }, signal)
  }

  async downloadPreview(
    resolution: ArkmeExtensionPreviewResolution,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    let url: URL
    try { url = new URL(resolution.download_url) } catch (error) {
      throw new ArkmePluginError('extension-preview-download-url-invalid', '市集返回了无效预览图下载地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'download')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET', headers: safeSignedHeaders(resolution.download_headers ?? {}), redirect: 'error', signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new ArkmePluginError('extension-preview-download-failed', `扩展预览图下载返回 HTTP ${String(response.status)}`, true, 502)
      }
      const declared = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > ARKME_EXTENSION_PREVIEW_MAX_BYTES) {
        throw new ArkmePluginError('extension-preview-size-invalid', '扩展预览图超过 5 MiB', false, 502)
      }
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = response.body.getReader()
      while (true) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        if (total > ARKME_EXTENSION_PREVIEW_MAX_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new ArkmePluginError('extension-preview-size-invalid', '扩展预览图超过 5 MiB', false, 502)
        }
        chunks.push(next.value)
      }
      const data = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength }
      return data
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-preview-download-timeout', '扩展预览图下载超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-preview-download-failed', '无法下载扩展预览图', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async resolveInstall(extensionId: string, version?: string, signal?: AbortSignal, options?: { clientBridgeVersion?: string; teamId?: number }): Promise<ArkmeExtensionInstallResolution> {
    const teamId = options?.teamId
    return await this.post('/api/v1/extensions/resolve-install', {
      extension_id: extensionId,
      client_bridge_version: options?.clientBridgeVersion?.trim() || DESKTOP_MINIAPP_BRIDGE_VERSION,
      ...(typeof teamId === 'number' && Number.isSafeInteger(teamId) && teamId > 0 ? { team_id: teamId } : {}),
      ...(version === undefined || version.trim() === '' ? {} : { version: version.trim() }),
    }, signal)
  }

  async resolveUpdates(installed: readonly ArkmeInstalledExtension[], signal?: AbortSignal): Promise<ArkmeExtensionUpdateResolution[]> {
    const response = await this.post<
      { items: ArkmeExtensionUpdateResolution[] }
      | { updates: Array<{
        installed: { extension_id?: string; version?: string } | string
        latest?: { version?: string; permissions?: string[] } | string
        revoked?: boolean
        revocation_reason?: string
        permission_added?: string[]
      }> }
      | ArkmeExtensionUpdateResolution[]
    >(
      '/api/v1/extensions/resolve-updates',
      { installed: installed.map(item => ({
        extension_id: item.extensionId,
        version: item.installedVersion,
        artifact_sha256: item.artifactSha256,
        update_channel: item.updateChannel,
      })) },
      signal,
    )
    if (Array.isArray(response)) return response
    if ('items' in response) return response.items
    return response.updates.map(item => {
      const installedValue = typeof item.installed === 'string'
        ? { extension_id: '', version: item.installed }
        : item.installed
      const latestVersion = typeof item.latest === 'string' ? item.latest : item.latest?.version
      return {
        extension_id: installedValue.extension_id ?? '',
        installed_version: installedValue.version ?? '',
        ...(latestVersion === undefined ? {} : { latest_version: latestVersion }),
        update_available: latestVersion !== undefined && latestVersion !== installedValue.version,
        revoked: item.revoked === true,
        ...(item.revocation_reason === undefined ? {} : { revocation_reason: item.revocation_reason }),
        ...(item.permission_added === undefined ? {} : { permissions_added: item.permission_added }),
      }
    })
  }

  async downloadArtifact(
    artifactUrl: string,
    artifactHeaders: Readonly<Record<string, string>> = {},
    signal?: AbortSignal,
    onProgress?: (progress: ExtensionDownloadProgress) => void,
  ): Promise<Uint8Array> {
    assertHostCapability('executableExtensionInstall')
    let url: URL
    try { url = new URL(artifactUrl) } catch (error) {
      throw new ArkmePluginError('extension-download-url-invalid', '市集返回了无效下载地址', false, 502, { cause: error })
    }
    assertSafeArtifactUrl(url, 'download')
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    let timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    const refreshIdleTimeout = (): void => {
      clearTimeout(timeout)
      timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    }
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET', headers: safeSignedHeaders(artifactHeaders), redirect: 'error', signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new ArkmePluginError('extension-download-failed', `扩展制品下载返回 HTTP ${response.status}`, true, 502)
      }
      const declared = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > ARKME_EXTENSION_MAX_BYTES) assertExtensionArtifactSize(declared)
      const totalBytes = Number.isFinite(declared) && declared > 0 ? declared : undefined
      const chunks: Uint8Array[] = []
      let total = 0
      onProgress?.({ downloadedBytes: 0, ...(totalBytes === undefined ? {} : { totalBytes }) })
      const reader = response.body.getReader()
      while (true) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        assertExtensionArtifactSize(total)
        chunks.push(next.value)
        refreshIdleTimeout()
        onProgress?.({ downloadedBytes: total, ...(totalBytes === undefined ? {} : { totalBytes }) })
      }
      const bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      return bytes
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new ArkmePluginError('extension-download-timeout', '扩展制品下载超时或已取消', true, 504, { cause: error })
      }
      throw new ArkmePluginError('extension-download-failed', '无法下载扩展制品', true, 502, { cause: error })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }
}

function extensionMetadataError(error: unknown): unknown {
  if (!(error instanceof ArkmePluginError)) return error
  const mapped: Record<string, { code: string; message: string; retryable: boolean; httpStatus: number }> = {
    'arkme-code-40021': { code: 'extension-metadata-invalid', message: '扩展信息无效', retryable: false, httpStatus: 400 },
    'arkme-code-40321': { code: 'extension-metadata-owner-forbidden', message: '当前账号不能编辑该扩展', retryable: false, httpStatus: 403 },
    'arkme-code-40421': { code: 'extension-not-found', message: '扩展不存在', retryable: false, httpStatus: 404 },
    'arkme-code-40921': { code: 'extension-metadata-idempotency-conflict', message: '扩展信息保存请求冲突', retryable: false, httpStatus: 409 },
    'arkme-code-50321': { code: 'extension-metadata-update-failed', message: '扩展信息暂时无法保存', retryable: true, httpStatus: 503 },
  }
  const known = mapped[error.code]
  if (known !== undefined) {
    return new ArkmePluginError(known.code, known.message, known.retryable, known.httpStatus, { cause: error })
  }
  if (error.code === 'arkme-http-error' && error.upstreamStatus === 404) {
    return new ArkmePluginError(
      'extension-metadata-update-unsupported',
      '当前扩展服务尚未支持资料编辑',
      false,
      404,
      { cause: error },
    )
  }
  return error
}

function extensionSourceError(error: unknown): unknown {
	if (!(error instanceof ArkmePluginError)) return error
	const mapped: Record<string, { code: string; message: string; retryable: boolean; httpStatus: number }> = {
		'arkme-code-40031': { code: 'extension-source-invalid', message: 'GitHub 来源参数无效', retryable: false, httpStatus: 400 },
		'arkme-code-40331': { code: 'extension-source-publisher-forbidden', message: '当前账号不能使用 GitHub 开源导入链路', retryable: false, httpStatus: 403 },
		'arkme-code-50331': { code: 'extension-source-eligibility-unavailable', message: 'GitHub 开源导入资格暂时无法校验', retryable: true, httpStatus: 503 },
		'arkme-code-40931': { code: 'extension-source-conflict', message: 'GitHub 来源与已发布扩展冲突', retryable: false, httpStatus: 409 },
	}
	const known = mapped[error.code]
	return known === undefined
		? error
		: new ArkmePluginError(known.code, known.message, known.retryable, known.httpStatus, { cause: error })
}

function extensionShareError(error: unknown): unknown {
	if (!(error instanceof ArkmePluginError)) return error
	const mapped: Record<string, { code: string; message: string; retryable: boolean; httpStatus: number }> = {
		'arkme-code-40431': { code: 'extension-share-not-found', message: '扩展分享链接不存在或已失效', retryable: false, httpStatus: 404 },
		'arkme-code-40932': { code: 'extension-share-rotate-conflict', message: '扩展分享链接轮换冲突', retryable: false, httpStatus: 409 },
		'arkme-code-50332': { code: 'extension-share-update-failed', message: '扩展分享服务暂时不可用', retryable: true, httpStatus: 503 },
	}
	const known = mapped[error.code]
	return known === undefined
		? error
		: new ArkmePluginError(known.code, known.message, known.retryable, known.httpStatus, { cause: error })
}

function safeSignedHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const normalized = key.trim().toLowerCase()
    if (!/^[a-z0-9-]{1,64}$/.test(normalized)
      || ['authorization', 'cookie', 'host', 'proxy-authorization'].includes(normalized)
      || /[\r\n]/.test(value)) {
      throw new ArkmePluginError('extension-signed-header-invalid', '市集返回了不安全的制品请求头', false, 502)
    }
    result[normalized] = value
  }
  return result
}

function assertSafeArtifactUrl(url: URL, operation: 'upload' | 'download'): void {
  const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname)
  if ((!localHttp && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
    throw new ArkmePluginError(
      operation === 'upload' ? 'extension-upload-url-invalid' : 'extension-download-url-invalid',
      '扩展制品地址必须是无凭据 HTTPS URL 或 loopback HTTP URL',
      false,
      502,
    )
  }
}
