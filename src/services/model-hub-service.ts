import type {
  CatalogQueryResponse,
  ModelHubAffectedDeprecation,
  ModelHubArkoCapabilitiesResponse,
  ModelHubCatalogHighlights,
  ModelHubCategory,
  ModelHubChannelView,
  ModelHubCustomModel,
  ModelHubCustomModelDeleteRequest,
  ModelHubCustomModelSaveRequest,
  ModelHubIdentifyKeyRequest,
  ModelHubIdentifyKeyResponse,
  ModelHubIdentifyKeyUnlockedModel,
  ModelHubLifecycleInfo,
  ModelHubMediaExecuteRequest,
  ModelHubMediaExecuteResponse,
  ModelHubMediaJobCancelRequest,
  ModelHubMediaJobCancelResponse,
  ModelHubMediaJobsQueryRequest,
  ModelHubMediaJobsQueryResponse,
  ModelHubMigrationApplyRequest,
  ModelHubModel,
  ModelHubNewModelHighlight,
  ModelHubPlatform,
  ModelHubPlatformDeleteRequest,
  ModelHubPlatformId,
  ModelHubPlatformSaveRequest,
  ModelHubPlatformTestRequest,
  ModelHubPlatformTestResponse,
  ModelHubPreferencesSaveRequest,
  ModelHubSlot,
} from '../model-hub.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'

const VALID_PLATFORMS = new Set<string>([
  'tencent-tokenhub',
  'aliyun-bailian',
  'volcengine-ark',
  'meituan-longcat',
  'xiaomi-mimo',
])

function cleanStringArray(value: unknown, limit = 64): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.length <= 256)
    .slice(0, limit)
}

function sanitizeCategory(raw: unknown): ModelHubCategory | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.key !== 'string' || typeof item.label !== 'string') return undefined
  return {
    key: item.key,
    label: item.label,
    description: typeof item.description === 'string' ? item.description : '',
    sort_order: typeof item.sort_order === 'number' && Number.isFinite(item.sort_order) ? item.sort_order : 0,
  }
}

function sanitizeSlot(raw: unknown): ModelHubSlot | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.key !== 'string' || typeof item.label !== 'string' || typeof item.category !== 'string') return undefined
  const requiredTags = cleanStringArray(item.required_tags, 32)
  return {
    key: item.key,
    label: item.label,
    description: typeof item.description === 'string' ? item.description : '',
    category: item.category,
    ...(requiredTags.length > 0 ? { required_tags: requiredTags } : {}),
    sort_order: typeof item.sort_order === 'number' && Number.isFinite(item.sort_order) ? item.sort_order : 0,
  }
}

function sanitizeLifecycle(raw: unknown): ModelHubLifecycleInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  const status = item.status === 'active' || item.status === 'deprecated' || item.status === 'retired'
    ? item.status
    : undefined
  const result: ModelHubLifecycleInfo = {
    ...(status !== undefined ? { status } : {}),
    ...(typeof item.launched_at === 'number' && Number.isFinite(item.launched_at) ? { launched_at: item.launched_at } : {}),
    ...(typeof item.new_until === 'number' && Number.isFinite(item.new_until) ? { new_until: item.new_until } : {}),
    ...(typeof item.deprecated_at === 'number' && Number.isFinite(item.deprecated_at) ? { deprecated_at: item.deprecated_at } : {}),
    ...(typeof item.sunset_at === 'number' && Number.isFinite(item.sunset_at) ? { sunset_at: item.sunset_at } : {}),
    ...(typeof item.replacement_canonical_id === 'string' && item.replacement_canonical_id !== '' ? { replacement_canonical_id: item.replacement_canonical_id } : {}),
    ...(typeof item.replacement_display_name === 'string' && item.replacement_display_name !== '' ? { replacement_display_name: item.replacement_display_name } : {}),
    ...(typeof item.replacement_upstream_id === 'string' && item.replacement_upstream_id !== '' ? { replacement_upstream_id: item.replacement_upstream_id } : {}),
    ...(typeof item.deprecation_notice === 'string' && item.deprecation_notice !== '' ? { deprecation_notice: item.deprecation_notice } : {}),
    ...(typeof item.notice_url === 'string' && item.notice_url !== '' ? { notice_url: item.notice_url } : {}),
    ...(typeof item.source === 'string' && item.source !== '' ? { source: item.source } : {}),
    ...(typeof item.manual_lock === 'boolean' ? { manual_lock: item.manual_lock } : {}),
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function sanitizeHighlights(raw: unknown): ModelHubCatalogHighlights | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  const newModels: ModelHubNewModelHighlight[] = []
  if (Array.isArray(item.new_models)) {
    for (const entry of item.new_models) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.canonical_id !== 'string' || typeof row.display_name !== 'string') continue
      newModels.push({
        canonical_id: row.canonical_id,
        display_name: row.display_name,
        vendor: typeof row.vendor === 'string' ? row.vendor : '',
        summary: typeof row.summary === 'string' ? row.summary : '',
        primary_category: typeof row.primary_category === 'string' ? row.primary_category : 'text',
        ...(typeof row.launched_at === 'number' && Number.isFinite(row.launched_at) ? { launched_at: row.launched_at } : {}),
        ...(typeof row.new_until === 'number' && Number.isFinite(row.new_until) ? { new_until: row.new_until } : {}),
        available: row.available === true,
      })
    }
  }
  const affectedDeprecations: ModelHubAffectedDeprecation[] = []
  if (Array.isArray(item.affected_deprecations)) {
    for (const entry of item.affected_deprecations) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.canonical_id !== 'string' || typeof row.display_name !== 'string') continue
      const status = row.status === 'retired' ? 'retired' : row.status === 'deprecated' ? 'deprecated' : undefined
      if (!status) continue
      const affectedSlots = cleanStringArray(row.affected_slots, 32)
      affectedDeprecations.push({
        canonical_id: row.canonical_id,
        display_name: row.display_name,
        status,
        ...(typeof row.sunset_at === 'number' && Number.isFinite(row.sunset_at) ? { sunset_at: row.sunset_at } : {}),
        ...(typeof row.deprecation_notice === 'string' && row.deprecation_notice !== '' ? { deprecation_notice: row.deprecation_notice } : {}),
        ...(typeof row.notice_url === 'string' && row.notice_url !== '' ? { notice_url: row.notice_url } : {}),
        ...(typeof row.replacement_canonical_id === 'string' && row.replacement_canonical_id !== '' ? { replacement_canonical_id: row.replacement_canonical_id } : {}),
        ...(typeof row.replacement_display_name === 'string' && row.replacement_display_name !== '' ? { replacement_display_name: row.replacement_display_name } : {}),
        ...(affectedSlots.length > 0 ? { affected_slots: affectedSlots } : {}),
        can_auto_migrate: row.can_auto_migrate === true,
      })
    }
  }
  if (newModels.length === 0 && affectedDeprecations.length === 0) return undefined
  return {
    ...(newModels.length > 0 ? { new_models: newModels } : {}),
    ...(affectedDeprecations.length > 0 ? { affected_deprecations: affectedDeprecations } : {}),
  }
}

function sanitizePlatform(raw: unknown): ModelHubPlatform | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.platform !== 'string' || !VALID_PLATFORMS.has(item.platform)) return undefined
  const group = item.group === 'aggregator' || item.group === 'vendor_direct' ? item.group : undefined
  return {
    platform: item.platform as ModelHubPlatformId,
    ...(group !== undefined ? { group } : {}),
    display_name: typeof item.display_name === 'string' ? item.display_name : item.platform,
    short_name: typeof item.short_name === 'string' ? item.short_name : item.platform,
    docs_url: typeof item.docs_url === 'string' ? item.docs_url : '',
    default_region: typeof item.default_region === 'string' ? item.default_region : '',
    regions: cleanStringArray(item.regions, 32),
    ...(item.supports_workspace === true ? { supports_workspace: true } : {}),
    setup_hint: typeof item.setup_hint === 'string' ? item.setup_hint : '',
    connected: item.connected === true,
    enabled: item.enabled === true,
    region: typeof item.region === 'string' ? item.region : '',
    ...(typeof item.workspace_id === 'string' && item.workspace_id !== '' ? { workspace_id: item.workspace_id } : {}),
    ...(typeof item.key_fingerprint === 'string' && item.key_fingerprint !== '' ? { key_fingerprint: item.key_fingerprint } : {}),
    ...(typeof item.verified_at === 'number' && Number.isFinite(item.verified_at) ? { verified_at: item.verified_at } : {}),
    unlocked_model_count: typeof item.unlocked_model_count === 'number' && Number.isFinite(item.unlocked_model_count) ? item.unlocked_model_count : 0,
  }
}

const VALID_BILLING_SOURCES = new Set<string>([
  'official_points',
  'official',
  'official_quota',
  'official_managed_infra',
  'on_device',
  'user_platform_key',
  'user_custom_key',
])

function sanitizeChannel(raw: unknown): ModelHubChannelView | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.platform !== 'string') return undefined
  const route = typeof item.route === 'string' ? item.route : ''
  const billingSource = typeof item.billing_source === 'string' && VALID_BILLING_SOURCES.has(item.billing_source)
    ? item.billing_source as ModelHubChannelView['billing_source']
    : 'user_platform_key'
  const lifecycle = sanitizeLifecycle(item.lifecycle)
  return {
    platform: item.platform,
    upstream_model: typeof item.upstream_model === 'string' ? item.upstream_model : '',
    driver: typeof item.driver === 'string' ? item.driver : '',
    ...(typeof item.submit_path === 'string' && item.submit_path !== '' ? { submit_path: item.submit_path } : {}),
    ...(typeof item.poll_path === 'string' && item.poll_path !== '' ? { poll_path: item.poll_path } : {}),
    ...(typeof item.payload_profile === 'string' && item.payload_profile !== '' ? { payload_profile: item.payload_profile } : {}),
    ...(typeof item.official_public_code === 'string' && item.official_public_code !== '' ? { official_public_code: item.official_public_code } : {}),
    official_points_enabled: item.official_points_enabled === true,
    official_status: item.official_status === 'available' ? 'available' : 'coming_soon',
    ...(typeof item.pricing_hint === 'string' && item.pricing_hint !== '' ? { pricing_hint: item.pricing_hint } : {}),
    route,
    available: item.available === true,
    ...(item.read_only === true ? { read_only: true } : {}),
    billing_source: billingSource,
    ...(typeof item.priority_rank === 'number' && Number.isFinite(item.priority_rank) ? { priority_rank: item.priority_rank } : {}),
    ...(typeof item.display_label === 'string' && item.display_label !== '' ? { display_label: item.display_label } : {}),
    ...(lifecycle !== undefined ? { lifecycle } : {}),
  }
}

function sanitizeModel(raw: unknown): ModelHubModel | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.canonical_id !== 'string' || typeof item.display_name !== 'string') return undefined
  const channels = Array.isArray(item.channels_view)
    ? item.channels_view.map(sanitizeChannel).filter((v): v is ModelHubChannelView => v !== undefined)
    : []
  const lifecycle = sanitizeLifecycle(item.lifecycle)
  const usedByScenes = cleanStringArray(item.used_by_scenes, 24)
  return {
    canonical_id: item.canonical_id,
    display_name: item.display_name,
    vendor: typeof item.vendor === 'string' ? item.vendor : '',
    summary: typeof item.summary === 'string' ? item.summary : '',
    primary_category: typeof item.primary_category === 'string' ? item.primary_category : 'text',
    categories: cleanStringArray(item.categories, 16),
    capability_tags: cleanStringArray(item.capability_tags, 32),
    input_modalities: cleanStringArray(item.input_modalities, 16),
    output_modalities: cleanStringArray(item.output_modalities, 16),
    ...(usedByScenes.length > 0 ? { used_by_scenes: usedByScenes } : {}),
    ...(typeof item.deployment_mode === 'string' && item.deployment_mode !== '' ? { deployment_mode: item.deployment_mode } : {}),
    ...(item.read_only_transparency === true ? { read_only_transparency: true } : {}),
    ...(typeof item.context_tokens === 'number' && Number.isFinite(item.context_tokens) ? { context_tokens: item.context_tokens } : {}),
    ...(typeof item.max_output_tokens === 'number' && Number.isFinite(item.max_output_tokens) ? { max_output_tokens: item.max_output_tokens } : {}),
    ...(typeof item.max_duration_sec === 'number' && Number.isFinite(item.max_duration_sec) ? { max_duration_sec: item.max_duration_sec } : {}),
    ...(typeof item.supports_streaming === 'boolean' ? { supports_streaming: item.supports_streaming } : {}),
    ...(typeof item.supports_tools === 'boolean' ? { supports_tools: item.supports_tools } : {}),
    ...(typeof item.supports_json === 'boolean' ? { supports_json: item.supports_json } : {}),
    available: item.available === true,
    ...(typeof item.official_available === 'boolean' ? { official_available: item.official_available } : {}),
    ...(typeof item.official_pricing_hint === 'string' && item.official_pricing_hint !== '' ? { official_pricing_hint: item.official_pricing_hint } : {}),
    ...(typeof item.active_route === 'string' && item.active_route !== '' ? { active_route: item.active_route } : {}),
    ...(lifecycle !== undefined ? { lifecycle } : {}),
    channels_view: channels,
  }
}

function sanitizeCustomModel(raw: unknown): ModelHubCustomModel | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.uid !== 'string' || typeof item.name !== 'string' || typeof item.upstream_model !== 'string') return undefined
  const tags = cleanStringArray(item.capability_tags, 32)
  return {
    uid: item.uid,
    ...(typeof item.canonical_id === 'string' && item.canonical_id !== '' ? { canonical_id: item.canonical_id } : {}),
    route: typeof item.route === 'string' ? item.route : '',
    name: item.name,
    category: typeof item.category === 'string' ? item.category : 'text',
    platform: typeof item.platform === 'string' ? item.platform : 'custom-openai',
    driver: typeof item.driver === 'string' ? item.driver : 'openai_chat_compat',
    ...(typeof item.base_url === 'string' && item.base_url !== '' ? { base_url: item.base_url } : {}),
    upstream_model: item.upstream_model,
    ...(typeof item.submit_path === 'string' && item.submit_path !== '' ? { submit_path: item.submit_path } : {}),
    ...(typeof item.poll_path === 'string' && item.poll_path !== '' ? { poll_path: item.poll_path } : {}),
    ...(typeof item.payload_profile === 'string' && item.payload_profile !== '' ? { payload_profile: item.payload_profile } : {}),
    ...(tags.length > 0 ? { capability_tags: tags } : {}),
    key_configured: item.key_configured === true,
    ...(typeof item.key_fingerprint === 'string' && item.key_fingerprint !== '' ? { key_fingerprint: item.key_fingerprint } : {}),
    disabled: item.disabled === true,
    available: item.available === true,
  }
}

function sanitizeCatalog(raw: unknown, scope: string): CatalogQueryResponse {
  if (!raw || typeof raw !== 'object') {
    throw new ArkmePluginError('model-hub-invalid', '模型广场数据未完整返回，请刷新', true, 502)
  }
  const data = raw as Record<string, unknown>
  if (
    !Number.isSafeInteger(data.revision)
    || (data.revision as number) < 0
    || !Array.isArray(data.platforms)
    || !Array.isArray(data.models)
  ) {
    throw new ArkmePluginError('model-hub-invalid', '模型广场数据未完整返回，请刷新', true, 502)
  }
  const rawPrefs = data.preferences && typeof data.preferences === 'object'
    ? data.preferences as Record<string, unknown>
    : {}
  const rawSlots = rawPrefs.capability_slots && typeof rawPrefs.capability_slots === 'object'
    ? rawPrefs.capability_slots as Record<string, unknown>
    : {}
  const capabilitySlots: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawSlots)) {
    if (key.length <= 96 && typeof value === 'string' && value.length <= 256) {
      capabilitySlots[key] = value
    }
  }
  const rawOrder = rawPrefs.model_channel_order && typeof rawPrefs.model_channel_order === 'object'
    ? rawPrefs.model_channel_order as Record<string, unknown>
    : {}
  const modelChannelOrder: Record<string, string[]> = {}
  for (const [cid, routes] of Object.entries(rawOrder)) {
    if (cid.length <= 128) {
      const cleaned = cleanStringArray(routes, 10)
      if (cleaned.length > 0) modelChannelOrder[cid] = cleaned
    }
  }
  const billingPriority = rawPrefs.billing_priority === 'official_first'
    ? 'official_first'
    : rawPrefs.billing_priority === 'byok_first'
      ? 'byok_first'
      : undefined
  const highlights = sanitizeHighlights(data.highlights)
  return {
    accountScope: scope,
    revision: data.revision as number,
    categories: Array.isArray(data.categories)
      ? data.categories.map(sanitizeCategory).filter((v): v is ModelHubCategory => v !== undefined)
      : [],
    slots: Array.isArray(data.slots)
      ? data.slots.map(sanitizeSlot).filter((v): v is ModelHubSlot => v !== undefined)
      : [],
    platforms: data.platforms.map(sanitizePlatform).filter((v): v is ModelHubPlatform => v !== undefined),
    models: data.models.map(sanitizeModel).filter((v): v is ModelHubModel => v !== undefined),
    custom_models: Array.isArray(data.custom_models)
      ? data.custom_models.map(sanitizeCustomModel).filter((v): v is ModelHubCustomModel => v !== undefined)
      : [],
    preferences: {
      capability_slots: capabilitySlots,
      skip_byok_video_check: rawPrefs.skip_byok_video_check === true,
      ...(billingPriority !== undefined ? { billing_priority: billingPriority } : {}),
      ...(typeof rawPrefs.auto_fallback_enabled === 'boolean' ? { auto_fallback_enabled: rawPrefs.auto_fallback_enabled } : {}),
      ...(Object.keys(modelChannelOrder).length > 0 ? { model_channel_order: modelChannelOrder } : {}),
    },
    official_enabled: data.official_enabled === true,
    ...(highlights !== undefined ? { highlights } : {}),
  }
}

export class ModelHubService {
  constructor(private readonly runtime: ServiceRuntime) {}

  async request<T>(
    scope: string | undefined,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ scope: string; data: T }> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const refreshToken = session.refreshToken
    const resolvedScope = `${this.runtime.config.environment}:${session.userId}`
    if (scope !== undefined && scope !== '' && resolvedScope !== scope) {
      throw new ArkmePluginError('model-account-changed', '账号已切换，请重新打开模型设置', false, 409)
    }
    const data = await this.runtime.authenticatedIntelligentPost<T>(
      `/api/v1/model-hub/${path}`,
      body,
      session,
      signal,
    )
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (`${this.runtime.config.environment}:${current.userId}` !== resolvedScope || current.refreshToken !== refreshToken) {
      throw new ArkmePluginError('model-account-changed', '账号已切换，请重新打开模型设置', false, 409)
    }
    return { scope: resolvedScope, data }
  }

  async catalog(scope?: string, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'catalog/query', {}, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async savePlatform(scope: string, input: ModelHubPlatformSaveRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const body: Record<string, unknown> = {
      expected_revision: input.expected_revision,
      platform: input.platform,
      ...(input.region !== undefined ? { region: input.region } : {}),
      ...(input.workspace_id !== undefined ? { workspace_id: input.workspace_id } : {}),
      ...(input.api_key !== undefined ? { api_key: input.api_key } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    }
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'platforms/save', body, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async testPlatform(scope: string, input: ModelHubPlatformTestRequest, signal?: AbortSignal): Promise<ModelHubPlatformTestResponse> {
    const body: Record<string, unknown> = {
      platform: input.platform,
      ...(input.region !== undefined ? { region: input.region } : {}),
      ...(input.workspace_id !== undefined ? { workspace_id: input.workspace_id } : {}),
      ...(input.api_key !== undefined ? { api_key: input.api_key } : {}),
    }
    const { data } = await this.request<ModelHubPlatformTestResponse>(scope, 'platforms/test', body, signal)
    return {
      platform: typeof data?.platform === 'string' ? data.platform : input.platform,
      reachable: data?.reachable === true,
      ...(typeof data?.status_code === 'number' ? { status_code: data.status_code } : {}),
      latency_ms: typeof data?.latency_ms === 'number' && Number.isFinite(data.latency_ms) ? data.latency_ms : 0,
      ...(typeof data?.models_detected === 'number' ? { models_detected: data.models_detected } : {}),
      message: typeof data?.message === 'string' ? data.message : '',
    }
  }

  async deletePlatform(scope: string, input: ModelHubPlatformDeleteRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'platforms/delete', {
      expected_revision: input.expected_revision,
      platform: input.platform,
    }, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async identifyKey(scope: string, input: ModelHubIdentifyKeyRequest, signal?: AbortSignal): Promise<ModelHubIdentifyKeyResponse> {
    const body: Record<string, unknown> = {
      api_key: input.api_key,
      ...(input.canonical_id !== undefined && input.canonical_id !== '' ? { canonical_id: input.canonical_id } : {}),
    }
    const { data } = await this.request<Record<string, unknown>>(scope, 'platforms/identify-key', body, signal)
    const unlockedRaw = Array.isArray(data?.unlocked_models) ? data.unlocked_models : []
    const unlockedModels: ModelHubIdentifyKeyUnlockedModel[] = []
    for (const entry of unlockedRaw) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.canonical_id !== 'string' || typeof row.display_name !== 'string') continue
      unlockedModels.push({
        canonical_id: row.canonical_id,
        display_name: row.display_name,
        primary_category: typeof row.primary_category === 'string' ? row.primary_category : 'text',
      })
    }
    return {
      matched: data?.matched === true,
      ...(data?.match_kind === 'cloud_platform' || data?.match_kind === 'model_direct' ? { match_kind: data.match_kind } : {}),
      ...(typeof data?.platform === 'string' && data.platform !== '' ? { platform: data.platform } : {}),
      ...(typeof data?.platform_name === 'string' && data.platform_name !== '' ? { platform_name: data.platform_name } : {}),
      ...(typeof data?.region === 'string' && data.region !== '' ? { region: data.region } : {}),
      ...(typeof data?.direct_base_url === 'string' && data.direct_base_url !== '' ? { direct_base_url: data.direct_base_url } : {}),
      ...(typeof data?.direct_upstream_model === 'string' && data.direct_upstream_model !== '' ? { direct_upstream_model: data.direct_upstream_model } : {}),
      unlocked_models: unlockedModels,
      message: typeof data?.message === 'string' ? data.message : '',
    }
  }

  async saveCustomModel(scope: string, input: ModelHubCustomModelSaveRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const body: Record<string, unknown> = {
      expected_revision: input.expected_revision,
      ...(input.uid !== undefined && input.uid !== '' ? { uid: input.uid } : {}),
      ...(input.canonical_id !== undefined && input.canonical_id !== '' ? { canonical_id: input.canonical_id } : {}),
      name: input.name,
      category: input.category,
      platform: input.platform,
      driver: input.driver,
      ...(input.base_url !== undefined ? { base_url: input.base_url } : {}),
      upstream_model: input.upstream_model,
      ...(input.submit_path !== undefined ? { submit_path: input.submit_path } : {}),
      ...(input.poll_path !== undefined ? { poll_path: input.poll_path } : {}),
      ...(input.payload_profile !== undefined ? { payload_profile: input.payload_profile } : {}),
      ...(input.capability_tags !== undefined ? { capability_tags: input.capability_tags } : {}),
      ...(input.api_key !== undefined ? { api_key: input.api_key } : {}),
      ...(input.disabled !== undefined ? { disabled: input.disabled } : {}),
    }
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'custom-models/save', body, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async deleteCustomModel(scope: string, input: ModelHubCustomModelDeleteRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'custom-models/delete', {
      expected_revision: input.expected_revision,
      uid: input.uid,
    }, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async savePreferences(scope: string, input: ModelHubPreferencesSaveRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'preferences/save', {
      expected_revision: input.expected_revision,
      preferences: {
        capability_slots: input.preferences.capability_slots,
        skip_byok_video_check: input.preferences.skip_byok_video_check === true,
        ...(input.preferences.billing_priority !== undefined ? { billing_priority: input.preferences.billing_priority } : {}),
        ...(input.preferences.auto_fallback_enabled !== undefined ? { auto_fallback_enabled: input.preferences.auto_fallback_enabled } : {}),
        ...(input.preferences.model_channel_order !== undefined ? { model_channel_order: input.preferences.model_channel_order } : {}),
      },
    }, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async applyMigration(scope: string, input: ModelHubMigrationApplyRequest, signal?: AbortSignal): Promise<CatalogQueryResponse> {
    const { scope: resolvedScope, data } = await this.request<unknown>(scope, 'migrations/apply', {
      expected_revision: input.expected_revision,
      from_canonical_id: input.from_canonical_id,
      to_canonical_id: input.to_canonical_id,
    }, signal)
    return sanitizeCatalog(data, resolvedScope)
  }

  async executeMedia(
    scope: string | undefined,
    input: ModelHubMediaExecuteRequest,
    signal?: AbortSignal,
  ): Promise<ModelHubMediaExecuteResponse> {
    const body: Record<string, unknown> = { action: input.action }
    const optionalKeys: (keyof ModelHubMediaExecuteRequest)[] = [
      'job_uid', 'operation_uid', 'route', 'model_hint', 'confirmed',
      'prompt', 'negative_prompt', 'question', 'text', 'lyrics', 'style',
      'voice_id', 'language', 'format', 'speed', 'aspect_ratio', 'resolution',
      'count', 'duration_sec', 'with_audio', 'instrumental',
      'first_frame_image', 'last_frame_image', 'ref_images', 'asset_refs', 'audio_asset',
    ]
    for (const key of optionalKeys) {
      if (input[key] !== undefined) body[key] = input[key]
    }
    const { data } = await this.request<ModelHubMediaExecuteResponse>(scope, 'media/execute', body, signal)
    return data
  }

  async queryMediaJobs(
    scope: string | undefined,
    input: ModelHubMediaJobsQueryRequest,
    signal?: AbortSignal,
  ): Promise<ModelHubMediaJobsQueryResponse> {
    const body: Record<string, unknown> = {
      ...(input.job_uid !== undefined ? { job_uid: input.job_uid } : {}),
      ...(input.refresh !== undefined ? { refresh: input.refresh } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    }
    const { data } = await this.request<ModelHubMediaJobsQueryResponse>(scope, 'media/jobs/query', body, signal)
    return data
  }

  async cancelMediaJob(
    scope: string | undefined,
    input: ModelHubMediaJobCancelRequest,
    signal?: AbortSignal,
  ): Promise<ModelHubMediaJobCancelResponse> {
    const { data } = await this.request<ModelHubMediaJobCancelResponse>(scope, 'media/jobs/cancel', {
      job_uid: input.job_uid,
    }, signal)
    return data
  }

  async arkoCapabilities(scope?: string, signal?: AbortSignal): Promise<ModelHubArkoCapabilitiesResponse> {
    const { data } = await this.request<ModelHubArkoCapabilitiesResponse>(scope, 'arko-capabilities/query', {}, signal)
    return {
      capabilities: Array.isArray(data?.capabilities) ? data.capabilities : [],
      prompt_block: typeof data?.prompt_block === 'string' ? data.prompt_block : '',
      connected_count: typeof data?.connected_count === 'number' && Number.isFinite(data.connected_count) ? data.connected_count : 0,
    }
  }
}
