export type ModelHubPlatformId =
  | 'tencent-tokenhub'
  | 'aliyun-bailian'
  | 'volcengine-ark'
  | 'meituan-longcat'
  | 'xiaomi-mimo'

export type ModelHubPlatformGroup = 'aggregator' | 'vendor_direct'

export interface ModelHubLifecycleInfo {
  status?: 'active' | 'deprecated' | 'retired'
  launched_at?: number
  new_until?: number
  deprecated_at?: number
  sunset_at?: number
  replacement_canonical_id?: string
  replacement_display_name?: string
  replacement_upstream_id?: string
  deprecation_notice?: string
  notice_url?: string
  source?: string
  manual_lock?: boolean
}

export interface ModelHubNewModelHighlight {
  canonical_id: string
  display_name: string
  vendor: string
  summary: string
  primary_category: string
  launched_at?: number
  new_until?: number
  available: boolean
}

export interface ModelHubAffectedDeprecation {
  canonical_id: string
  display_name: string
  status: 'deprecated' | 'retired'
  sunset_at?: number
  deprecation_notice?: string
  notice_url?: string
  replacement_canonical_id?: string
  replacement_display_name?: string
  affected_slots?: string[]
  can_auto_migrate: boolean
}

export interface ModelHubCatalogHighlights {
  new_models?: ModelHubNewModelHighlight[]
  affected_deprecations?: ModelHubAffectedDeprecation[]
}

export interface ModelHubCategory {
  key: string
  label: string
  description: string
  sort_order: number
}

export interface ModelHubSlot {
  key: string
  label: string
  description: string
  category: string
  required_tags?: string[]
  sort_order: number
}

export interface ModelHubPlatform {
  platform: ModelHubPlatformId
  group?: ModelHubPlatformGroup
  display_name: string
  short_name: string
  docs_url: string
  default_region: string
  regions: string[]
  supports_workspace?: boolean
  setup_hint: string
  connected: boolean
  enabled: boolean
  region: string
  workspace_id?: string
  key_fingerprint?: string
  verified_at?: number
  unlocked_model_count: number
}

export type ModelHubBillingSource =
  | 'official_points'
  | 'official'
  | 'official_quota'
  | 'official_managed_infra'
  | 'on_device'
  | 'user_platform_key'
  | 'user_custom_key'

export interface ModelHubChannelView {
  platform: string
  upstream_model: string
  driver: string
  submit_path?: string
  poll_path?: string
  payload_profile?: string
  official_public_code?: string
  official_points_enabled: boolean
  official_status: 'available' | 'coming_soon'
  pricing_hint?: string
  route: string
  available: boolean
  read_only?: boolean
  billing_source: ModelHubBillingSource
  priority_rank?: number
  display_label?: string
  lifecycle?: ModelHubLifecycleInfo
}

export interface ModelHubModel {
  canonical_id: string
  display_name: string
  vendor: string
  summary: string
  primary_category: string
  categories: string[]
  capability_tags: string[]
  input_modalities: string[]
  output_modalities: string[]
  used_by_scenes?: string[]
  deployment_mode?: string
  read_only_transparency?: boolean
  context_tokens?: number
  max_output_tokens?: number
  max_duration_sec?: number
  supports_streaming?: boolean
  supports_tools?: boolean
  supports_json?: boolean
  available: boolean
  official_available?: boolean
  official_pricing_hint?: string
  active_route?: string
  lifecycle?: ModelHubLifecycleInfo
  channels_view: ModelHubChannelView[]
}

export interface ModelHubCustomModel {
  uid: string
  canonical_id?: string
  route: string
  name: string
  category: string
  platform: string
  driver: string
  base_url?: string
  upstream_model: string
  submit_path?: string
  poll_path?: string
  payload_profile?: string
  capability_tags?: string[]
  key_configured: boolean
  key_fingerprint?: string
  disabled: boolean
  available: boolean
}

export type ModelHubBillingPriority = 'byok_first' | 'official_first'

export interface ModelHubPreferences {
  capability_slots: Record<string, string>
  skip_byok_video_check: boolean
  billing_priority?: ModelHubBillingPriority
  auto_fallback_enabled?: boolean
  model_channel_order?: Record<string, string[]>
}

export interface CatalogQueryResponse {
  accountScope?: string
  revision: number
  categories: ModelHubCategory[]
  slots: ModelHubSlot[]
  platforms: ModelHubPlatform[]
  models: ModelHubModel[]
  custom_models: ModelHubCustomModel[]
  preferences: ModelHubPreferences
  official_enabled: boolean
  highlights?: ModelHubCatalogHighlights
}

export interface ModelHubMigrationApplyRequest {
  expected_revision: number
  from_canonical_id: string
  to_canonical_id: string
}

export interface ModelHubPlatformSaveRequest {
  expected_revision: number
  platform: ModelHubPlatformId
  region?: string
  workspace_id?: string
  api_key?: string
  enabled?: boolean
}

export interface ModelHubPlatformTestRequest {
  platform: ModelHubPlatformId
  region?: string
  workspace_id?: string
  api_key?: string
}

export interface ModelHubPlatformTestResponse {
  platform: string
  reachable: boolean
  status_code?: number
  latency_ms: number
  models_detected?: number
  message: string
}

export interface ModelHubPlatformDeleteRequest {
  expected_revision: number
  platform: ModelHubPlatformId
}

export interface ModelHubIdentifyKeyRequest {
  api_key: string
  canonical_id?: string
}

export interface ModelHubIdentifyKeyUnlockedModel {
  canonical_id: string
  display_name: string
  primary_category: string
}

export interface ModelHubIdentifyKeyResponse {
  matched: boolean
  match_kind?: 'cloud_platform' | 'model_direct'
  platform?: string
  platform_name?: string
  region?: string
  direct_base_url?: string
  direct_upstream_model?: string
  unlocked_models: ModelHubIdentifyKeyUnlockedModel[]
  message: string
}

export interface ModelHubCustomModelSaveRequest {
  expected_revision: number
  uid?: string
  canonical_id?: string
  name: string
  category: string
  platform: string
  driver: string
  base_url?: string
  upstream_model: string
  submit_path?: string
  poll_path?: string
  payload_profile?: string
  capability_tags?: string[]
  api_key?: string
  disabled?: boolean
}

export interface ModelHubCustomModelDeleteRequest {
  expected_revision: number
  uid: string
}

export interface ModelHubPreferencesSaveRequest {
  expected_revision: number
  preferences: ModelHubPreferences
}

export type ModelHubMediaAction =
  | 'analyze_media'
  | 'generate_image'
  | 'generate_video'
  | 'generate_music'
  | 'synthesize_speech'
  | 'transcribe_audio'

export interface ModelHubMediaExecuteRequest {
  job_uid?: string
  operation_uid?: string
  action: ModelHubMediaAction | string
  route?: string
  model_hint?: string
  confirmed?: boolean
  prompt?: string
  negative_prompt?: string
  question?: string
  text?: string
  lyrics?: string
  style?: string
  voice_id?: string
  language?: string
  format?: string
  speed?: number
  aspect_ratio?: string
  resolution?: string
  count?: number
  duration_sec?: number
  with_audio?: boolean
  instrumental?: boolean
  first_frame_image?: string
  last_frame_image?: string
  ref_images?: string[]
  asset_refs?: string[]
  audio_asset?: string
}

export interface ModelHubMediaJob {
  job_uid: string
  operation_uid?: string
  action: string
  route?: string
  platform?: string
  canonical_id?: string
  upstream_model?: string
  model_name?: string
  billing_source?: string
  pricing_mode?: string
  pricing_hint?: string
  estimated_nano_cny?: number
  charged_nano_cny?: number
  title?: string
  status: string
  progress?: number
  progress_pct?: number
  text_output?: string
  result_text?: string
  output_assets?: Array<Record<string, unknown>>
  output_urls?: string[]
  outputs?: Array<Record<string, unknown>>
  assets?: Array<Record<string, unknown>>
  error_message?: string
  error_code?: string
  created_at?: number
  updated_at?: number
  completed_at?: number
  finished_at?: number
  [key: string]: unknown
}

export interface ModelHubMediaConfirmation {
  required?: boolean
  reason?: string
  summary?: string
  message?: string
  action?: string
  route?: string
  model_name?: string
  platform?: string
  billing_source?: string
  can_remember?: boolean
  estimated_points_hint?: string
  estimated_nano_cny?: number
  estimated_cost?: string
  [key: string]: unknown
}

export interface ModelHubMediaGuidance {
  message?: string
  recommended_platforms?: string[]
  settings_path?: string
  [key: string]: unknown
}

export interface ModelHubMediaExecuteResponse {
  status: string
  async: boolean
  job?: ModelHubMediaJob
  confirmation?: ModelHubMediaConfirmation
  guidance?: ModelHubMediaGuidance
}

export interface ModelHubMediaJobsQueryRequest {
  job_uid?: string
  refresh?: boolean
  limit?: number
}

export interface ModelHubMediaJobsQueryResponse {
  job?: ModelHubMediaJob
  jobs?: ModelHubMediaJob[]
}

export interface ModelHubMediaJobCancelRequest {
  job_uid: string
}

export interface ModelHubMediaJobCancelResponse {
  job: ModelHubMediaJob
}

export interface ModelHubArkoCapability {
  slot?: string
  action?: string
  label?: string
  available?: boolean
  route?: string
  model_name?: string
  platform?: string
  billing_source?: string
  [key: string]: unknown
}

export interface ModelHubArkoCapabilitiesResponse {
  capabilities: ModelHubArkoCapability[]
  prompt_block: string
  connected_count: number
}

export const MODEL_HUB_CUSTOM_PLATFORM = 'custom-openai'

export const MODEL_HUB_DEFAULT_CATEGORIES: readonly ModelHubCategory[] = [
  { key: 'text', label: '文本对话', description: '通用对话、推理与工具调用模型', sort_order: 10 },
  { key: 'multimodal_understand', label: '多模态理解', description: '图片、视频、音频与文档综合理解', sort_order: 20 },
  { key: 'image_gen', label: '图片生成', description: '文生图、图生图与视觉创作', sort_order: 30 },
  { key: 'video_gen', label: '视频生成', description: '文生视频、首尾帧生视频与音画同出', sort_order: 40 },
  { key: 'speech', label: '语音模型', description: '语音合成（TTS）、语音识别（ASR）与声纹复刻', sort_order: 50 },
  { key: 'music_gen', label: '音乐生成', description: '作词作曲、人声歌曲与配乐生成', sort_order: 60 },
  { key: 'system_infra', label: '系统内置引擎', description: '语义向量检索、声纹分离、内容安全审核与端侧本地能力', sort_order: 70 },
]

export const MODEL_HUB_DEFAULT_SLOTS: readonly ModelHubSlot[] = [
  { key: 'slot.chat.main', label: '主对话 / Arko 主脑', description: '桌面端 Arko 与主对话默认使用的模型', category: 'text', required_tags: ['tools'], sort_order: 10 },
  { key: 'slot.text.fast', label: '轻量后台文本', description: '标题生成、快记摘要与轻量后台任务', category: 'text', sort_order: 20 },
  { key: 'slot.text.deep', label: '深度写作与分析', description: '长文写作、深度洞察与复杂分析任务', category: 'text', sort_order: 30 },
  { key: 'slot.multimodal.understand', label: '多模态理解', description: '识图、视频内容分析与多模态问答', category: 'multimodal_understand', sort_order: 40 },
  { key: 'slot.image.gen', label: '图片生成', description: '文生图与图像编辑', category: 'image_gen', sort_order: 50 },
  { key: 'slot.video.gen', label: '视频生成', description: '文生视频与图生视频', category: 'video_gen', sort_order: 60 },
  { key: 'slot.speech.tts', label: '语音合成', description: '文本转自然语音（TTS）', category: 'speech', required_tags: ['tts'], sort_order: 70 },
  { key: 'slot.speech.asr', label: '语音识别', description: '音频转文字（ASR）', category: 'speech', required_tags: ['asr'], sort_order: 80 },
  { key: 'slot.music.gen', label: '音乐生成', description: '歌曲与背景配乐生成', category: 'music_gen', sort_order: 90 },
]

export const MODEL_HUB_PLATFORM_LABELS: Record<string, string> = {
  'tencent-tokenhub': '腾讯云 TokenHub',
  'aliyun-bailian': '阿里云百炼',
  'volcengine-ark': '火山方舟',
  'meituan-longcat': '美团 LongCat',
  'xiaomi-mimo': '小米 MiMo',
  'deepseek': 'DeepSeek 官方直连',
  'volcengine-speech': '火山豆包语音',
  'tencent-trtc': '腾讯云 TRTC',
  'jotmo-self-hosted': '即我自托管 GPU',
  'aliyun-green': '阿里云绿网',
  'apple-on-device': 'Apple 端侧本地',
  'custom-openai': '自定义 OpenAI 兼容端点',
}

export function modelHubPlatformRegionLabel(platform: string, region: string): string {
  if (platform === 'xiaomi-mimo') {
    if (region === 'payg') return '按量付费 (sk-)'
    if (region === 'token-plan-cn') return 'Token Plan 订阅 (tp-)'
  }
  if (platform === 'meituan-longcat' && region === 'cn') {
    return '中国大陆 (cn)'
  }
  return region
}

export function inferModelHubPlatformRegionFromKey(platform: string, apiKey: string): string | undefined {
  const trimmed = apiKey.trim()
  if (!trimmed) return undefined
  if (platform === 'xiaomi-mimo') {
    if (trimmed.startsWith('tp-') || trimmed.startsWith('ttp-')) return 'token-plan-cn'
    if (trimmed.startsWith('sk-')) return 'payg'
  }
  return undefined
}

const MODEL_HUB_NEW_WINDOW_MS = 14 * 24 * 3_600_000

function normalizeTimestampMs(ts: number | undefined): number | undefined {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return undefined
  return ts < 1e11 ? ts * 1000 : ts
}

export function modelHubIsNew(lifecycle?: ModelHubLifecycleInfo, nowMs = Date.now()): boolean {
  if (!lifecycle) return false
  if (lifecycle.status === 'retired') return false
  const sunsetMs = normalizeTimestampMs(lifecycle.sunset_at)
  if (lifecycle.status === 'deprecated' && sunsetMs !== undefined && sunsetMs <= nowMs) return false
  const explicitNewUntil = normalizeTimestampMs(lifecycle.new_until)
  if (explicitNewUntil !== undefined) return explicitNewUntil > nowMs
  const launchedMs = normalizeTimestampMs(lifecycle.launched_at)
  if (launchedMs !== undefined) return launchedMs + MODEL_HUB_NEW_WINDOW_MS > nowMs
  return false
}

export function modelHubFormatSunsetLabel(sunsetAt?: number): string {
  if (typeof sunsetAt !== 'number' || !Number.isFinite(sunsetAt) || sunsetAt <= 0) return '即将下架'
  const ms = sunsetAt < 1e11 ? sunsetAt * 1000 : sunsetAt
  // Format consistently in Asia/Shanghai (UTC+8) so both UTC-midnight and CST-midnight sunset timestamps show the exact calendar date regardless of host timezone.
  const date = new Date(ms + 8 * 3_600_000)
  if (Number.isNaN(date.getTime())) return '即将下架'
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日下架`
}

export function modelHubDeprecationLabel(status?: string, sunsetAt?: number): string | undefined {
  if (status === 'retired') return '已下架'
  if (status === 'deprecated') return modelHubFormatSunsetLabel(sunsetAt)
  return undefined
}

export function defaultDriverForCategoryPlatform(category: string, platform: string): string {
  if (category === 'text' || category === 'multimodal_understand') {
    return 'openai_chat_compat'
  }
  if (category === 'image_gen') {
    if (platform === 'volcengine-ark') return 'ark_images_sync'
    if (platform === 'aliyun-bailian') return 'dashscope_multimodal_gen'
    if (platform === 'tencent-tokenhub') return 'tokenhub_wand_async'
    return 'openai_media_compat'
  }
  if (category === 'video_gen') {
    if (platform === 'volcengine-ark') return 'ark_video_async'
    if (platform === 'aliyun-bailian') return 'dashscope_aigc_async'
    if (platform === 'tencent-tokenhub') return 'tokenhub_wand_async'
    return 'ark_video_async'
  }
  if (category === 'speech') {
    if (platform === 'aliyun-bailian') return 'dashscope_multimodal_gen'
    if (platform === 'tencent-tokenhub') return 'tokenhub_audio_sync'
    return 'openai_media_compat'
  }
  if (category === 'music_gen') {
    return 'tokenhub_audio_sync'
  }
  return 'openai_chat_compat'
}

export function isPlatformKeyRoute(route: string): boolean {
  return route.startsWith('platform-key/')
}

export function parsePlatformKeyRoute(route: string): { platform: string; canonicalId: string } | undefined {
  if (!route.startsWith('platform-key/')) return undefined
  const rest = route.slice('platform-key/'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash >= rest.length - 1) return undefined
  return { platform: rest.slice(0, slash), canonicalId: rest.slice(slash + 1) }
}

export function modelHubModelMatchesCategory(model: ModelHubModel, categoryKey: string): boolean {
  if (!categoryKey) return true
  if (model.primary_category === categoryKey) return true
  return model.categories.includes(categoryKey)
}

function normalizedTagSet(tags: readonly string[] | undefined): Set<string> {
  return new Set((tags ?? []).map(tag => tag.trim().toLowerCase()).filter(Boolean))
}

export function modelHubChannelIsOfficial(channel: ModelHubChannelView): boolean {
  return channel.platform === 'official'
    || channel.billing_source === 'official_points'
    || channel.billing_source === 'official'
    || channel.billing_source === 'official_quota'
    || channel.billing_source === 'official_managed_infra'
    || channel.billing_source === 'on_device'
}

export function modelHubChannelIsExecutable(channel: ModelHubChannelView): boolean {
  return channel.available && channel.read_only !== true && Boolean(channel.route)
}

export function modelHubOfficialBadgeLabel(channel: ModelHubChannelView): string | undefined {
  if (!modelHubChannelIsOfficial(channel) || !channel.available || channel.official_status === 'coming_soon') {
    return undefined
  }
  switch (channel.billing_source) {
    case 'on_device':
      return '端侧本地 · 免费'
    case 'official_managed_infra':
      return '系统内置 · 免费'
    case 'official_quota':
      return '即我官方 · 时长权益'
    case 'official':
      return '即我官方 · 免费'
    case 'official_points':
      return '即我官方 · 积分'
    default:
      return channel.official_points_enabled ? '即我官方 · 积分' : '即我官方 · 免费'
  }
}

export function modelHubPrimaryOfficialChannel(model: ModelHubModel): ModelHubChannelView | undefined {
  return model.channels_view.find(ch => modelHubOfficialBadgeLabel(ch) !== undefined)
}

export function modelHubPrimaryOfficialBadgeLabel(model: ModelHubModel): string | undefined {
  const ch = modelHubPrimaryOfficialChannel(model)
  if (ch) return modelHubOfficialBadgeLabel(ch)
  return model.official_available === true ? '即我官方 · 积分' : undefined
}

export function modelHubModelMatchesSlot(model: ModelHubModel, slot: ModelHubSlot): boolean {
  if (model.read_only_transparency === true) return false
  if (!modelHubModelMatchesCategory(model, slot.category)) return false
  if (!slot.required_tags || slot.required_tags.length === 0) return true
  const modelTags = normalizedTagSet([
    ...model.capability_tags,
    ...model.input_modalities,
    ...model.output_modalities,
    ...(model.supports_tools ? ['tools'] : []),
  ])
  return slot.required_tags.every(tag => modelTags.has(tag.trim().toLowerCase()))
}

export function modelHubCustomMatchesSlot(custom: ModelHubCustomModel, slot: ModelHubSlot): boolean {
  if (custom.category !== slot.category) return false
  if (!slot.required_tags || slot.required_tags.length === 0) return true
  const tags = normalizedTagSet([
    ...(custom.capability_tags ?? []),
    custom.driver,
  ])
  if (custom.driver.includes('tts')) tags.add('tts')
  if (custom.driver.includes('asr')) tags.add('asr')
  return slot.required_tags.every(tag => tags.has(tag.trim().toLowerCase()))
}

export function modelHubSlotForModel(
  model: ModelHubModel,
  slots: readonly ModelHubSlot[],
  activeCategory?: string,
): ModelHubSlot | undefined {
  if (model.read_only_transparency === true) return undefined
  const ordered = [...slots].sort((a, b) => a.sort_order - b.sort_order)
  if (activeCategory) {
    const inActive = ordered.find(slot => slot.category === activeCategory && modelHubModelMatchesSlot(model, slot))
    if (inActive) return inActive
  }
  const inPrimary = ordered.find(slot => slot.category === model.primary_category && modelHubModelMatchesSlot(model, slot))
  if (inPrimary) return inPrimary
  return ordered.find(slot => modelHubModelMatchesSlot(model, slot))
    ?? ordered.find(slot => slot.category === (activeCategory || model.primary_category))
}

export function modelHubSlotForCustomModel(
  custom: ModelHubCustomModel,
  slots: readonly ModelHubSlot[],
): ModelHubSlot | undefined {
  const ordered = [...slots].sort((a, b) => a.sort_order - b.sort_order)
  return ordered.find(slot => modelHubCustomMatchesSlot(custom, slot))
    ?? ordered.find(slot => slot.category === custom.category)
}

export function modelHubHasOfficialPoints(model: ModelHubModel): boolean {
  if (model.official_available === true) return true
  return modelHubPrimaryOfficialChannel(model) !== undefined
}

export function modelHubHasUserKey(model: ModelHubModel): boolean {
  return model.channels_view.some(
    ch => ch.available && (ch.billing_source === 'user_platform_key' || ch.billing_source === 'user_custom_key'),
  )
}

export function modelHubOfficialPricingHint(model: ModelHubModel): string | undefined {
  if (model.official_pricing_hint) return model.official_pricing_hint
  return model.channels_view.find(ch => modelHubChannelIsOfficial(ch) && ch.available && ch.pricing_hint)?.pricing_hint
    ?? model.channels_view.find(ch => modelHubChannelIsOfficial(ch) && ch.pricing_hint)?.pricing_hint
}

export function modelHubAvailableChannels(model: ModelHubModel): ModelHubChannelView[] {
  if (model.read_only_transparency === true) return []
  const available = model.channels_view.filter(channel => modelHubChannelIsExecutable(channel))
  return [...available].sort((lhs, rhs) => {
    const lRank = typeof lhs.priority_rank === 'number' && lhs.priority_rank > 0 ? lhs.priority_rank : 999
    const rRank = typeof rhs.priority_rank === 'number' && rhs.priority_rank > 0 ? rhs.priority_rank : 999
    if (lRank !== rRank) return lRank - rRank
    return 0
  })
}

export function modelHubVisibleAvailableChannels(model: ModelHubModel): ModelHubChannelView[] {
  const available = model.channels_view.filter(channel => channel.available)
  if (model.read_only_transparency === true) return [...available]
  return [...available].sort((lhs, rhs) => {
    const lExec = modelHubChannelIsExecutable(lhs)
    const rExec = modelHubChannelIsExecutable(rhs)
    if (lExec !== rExec) return lExec ? -1 : 1
    const lRank = typeof lhs.priority_rank === 'number' && lhs.priority_rank > 0 ? lhs.priority_rank : 999
    const rRank = typeof rhs.priority_rank === 'number' && rhs.priority_rank > 0 ? rhs.priority_rank : 999
    if (lRank !== rRank) return lRank - rRank
    return 0
  })
}

export function modelHubPreferredRoute(model: ModelHubModel): string | undefined {
  if (model.read_only_transparency === true) return undefined
  const availableChannels = modelHubAvailableChannels(model)
  if (availableChannels.length === 0) return undefined
  if (model.active_route && availableChannels.some(ch => ch.route === model.active_route)) {
    return model.active_route
  }
  const hasExplicitRank = availableChannels.some(ch => typeof ch.priority_rank === 'number' && ch.priority_rank > 0)
  if (hasExplicitRank) return availableChannels[0]?.route
  const userKey = availableChannels.find(
    channel => channel.billing_source === 'user_custom_key' || channel.billing_source === 'user_platform_key',
  )
  return (userKey ?? availableChannels[0])?.route
}

export function modelHubPlatformForSetup(
  model: ModelHubModel,
  platforms: readonly ModelHubPlatform[],
): ModelHubPlatform | undefined {
  const byId = new Map(platforms.map(item => [item.platform as string, item]))
  for (const channel of model.channels_view) {
    if (channel.billing_source === 'user_platform_key' && !channel.available) {
      const found = byId.get(channel.platform)
      if (found) return found
    }
  }
  for (const channel of model.channels_view) {
    const found = byId.get(channel.platform)
    if (found) return found
  }
  return platforms[0]
}

export function modelHubChannelSupportsDshChat(model: ModelHubModel, channel: ModelHubChannelView): boolean {
  if (model.read_only_transparency === true || channel.read_only === true) return false
  if (!channel.available || !channel.route) return false
  if (channel.billing_source !== 'user_platform_key' || !isPlatformKeyRoute(channel.route)) return false
  if (model.supports_streaming === false) return false
  const isChatCategory = model.primary_category === 'text'
    || model.primary_category === 'multimodal_understand'
    || model.categories.includes('text')
    || model.categories.includes('multimodal_understand')
  if (!isChatCategory) return false
  return !channel.driver || channel.driver === 'openai_chat_compat'
}

export function modelHubCustomSupportsDshChat(custom: ModelHubCustomModel): boolean {
  if (custom.disabled || !custom.available || !custom.route) return false
  const isChatCategory = custom.category === 'text' || custom.category === 'multimodal_understand'
  if (!isChatCategory) return false
  return custom.driver === 'openai_chat_compat'
}
