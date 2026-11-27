import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  MODEL_HUB_CUSTOM_PLATFORM,
  MODEL_HUB_DEFAULT_CATEGORIES,
  MODEL_HUB_DEFAULT_SLOTS,
  MODEL_HUB_PLATFORM_LABELS,
  defaultDriverForCategoryPlatform,
  inferModelHubPlatformRegionFromKey,
  modelHubAvailableChannels,
  modelHubChannelIsExecutable,
  modelHubChannelIsOfficial,
  modelHubCustomMatchesSlot,
  modelHubDeprecationLabel,
  modelHubHasOfficialPoints,
  modelHubHasUserKey,
  modelHubIsNew,
  modelHubModelMatchesCategory,
  modelHubModelMatchesSlot,
  modelHubOfficialBadgeLabel,
  modelHubOfficialPricingHint,
  modelHubPlatformRegionLabel,
  modelHubPreferredRoute,
  modelHubPrimaryOfficialBadgeLabel,
  modelHubPrimaryOfficialChannel,
  modelHubSlotForCustomModel,
  modelHubSlotForModel,
  modelHubVisibleAvailableChannels,
  type CatalogQueryResponse,
  type ModelHubBillingPriority,
  type ModelHubCategory,
  type ModelHubChannelView,
  type ModelHubCustomModel,
  type ModelHubCustomModelSaveRequest,
  type ModelHubIdentifyKeyResponse,
  type ModelHubMediaAction,
  type ModelHubMediaExecuteRequest,
  type ModelHubMediaExecuteResponse,
  type ModelHubMediaJobsQueryResponse,
  type ModelHubModel,
  type ModelHubPlatform,
  type ModelHubPlatformTestResponse,
  type ModelHubPreferences,
  type ModelHubSlot,
} from '../model-hub.js'
import { callArkme } from './api.js'
import { arkoModelCache } from './arko-model-cache.js'
import { tr } from './locale.js'
import { ModelHubMediaCard } from './ModelHubMediaCard.js'
import css from './model-hub.css?inline'

export type AvailabilityFilter = 'all' | 'official' | 'available'

export interface ModelHubPanelExternalModal {
  kind: 'platforms' | 'custom'
  seq: number
}

export interface ModelHubPanelSummary {
  connectedPlatforms: number
  totalPlatforms: number
  customCount: number
}

export interface ModelHubPanelProps {
  scope: string
  activeSection?: 'all' | 'square' | 'preferences' | 'none'
  initialFilter?: AvailabilityFilter
  hideMoreMenu?: boolean
  externalModal?: ModelHubPanelExternalModal
  extraCustomContent?: ReactNode
  onSummaryChange?: (summary: ModelHubPanelSummary) => void
}

interface PlatformDraft {
  platform: ModelHubPlatform
  apiKey: string
  region: string
  workspaceId: string
  enabled: boolean
  inferredRegionHint?: string
}

interface CustomModelDraft {
  uid: string
  canonicalId: string
  name: string
  category: string
  platform: string
  driver: string
  baseUrl: string
  upstreamModel: string
  submitPath: string
  pollPath: string
  payloadProfile: string
  capabilityTags: string
  apiKey: string
  disabled: boolean
}

interface UnlockCelebration {
  platformName: string
  otherModelNames: string[]
  totalUnlocked: number
}

type QuickTryCategory = 'image_gen' | 'video_gen' | 'music_gen' | 'speech'

interface QuickTryDraft {
  sessionId: number
  category: QuickTryCategory
  action: ModelHubMediaAction
  modelName: string
  route: string
  billingSource?: string
  platformHint?: string
  prompt: string
  lyrics: string
  aspectRatio: string
  durationSec: number
  instrumental: boolean
  voiceId: string
  audioAsset: string
  submitting: boolean
  error: string
  response?: ModelHubMediaExecuteResponse
}

const QUICK_TRY_CATEGORIES = new Set<string>(['image_gen', 'video_gen', 'music_gen', 'speech'])

function isQuickTryCategory(category: string): category is QuickTryCategory {
  return QUICK_TRY_CATEGORIES.has(category)
}

function quickTryActionFor(category: QuickTryCategory, tags?: readonly string[]): ModelHubMediaAction {
  if (category === 'image_gen') return 'generate_image'
  if (category === 'video_gen') return 'generate_video'
  if (category === 'music_gen') return 'generate_music'
  const lower = (tags ?? []).map(tag => tag.toLowerCase())
  if (lower.includes('asr') && !lower.includes('tts')) return 'transcribe_audio'
  return 'synthesize_speech'
}

const DRIVER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'openai_chat_compat', label: 'OpenAI Chat 兼容（文本 / 多模态理解）' },
  { value: 'ark_images_sync', label: '火山方舟同步生图（ark_images_sync）' },
  { value: 'ark_video_async', label: '火山方舟异步视频（ark_video_async）' },
  { value: 'dashscope_multimodal_gen', label: '百炼多模态/语音同步（dashscope_multimodal_gen）' },
  { value: 'dashscope_aigc_async', label: '百炼 AIGC 异步图/视频（dashscope_aigc_async）' },
  { value: 'tokenhub_wand_async', label: 'TokenHub 异步图片/视频（tokenhub_wand_async）' },
  { value: 'tokenhub_audio_sync', label: 'TokenHub 音频/音乐同步（tokenhub_audio_sync）' },
  { value: 'openai_media_compat', label: '自定义 OpenAI 兼容媒体（openai_media_compat）' },
]

function errorMessage(error: unknown): string {
  const value = error as { message?: unknown }
  return typeof value?.message === 'string' && value.message.length > 0 && value.message.length < 280
    ? value.message
    : tr('暂时无法完成操作，请稍后重试')
}

function formatContextTokens(tokens: number | undefined): string {
  if (!tokens || tokens <= 0) return ''
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M 上下文`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K 上下文`
  return `${tokens} Token`
}

function platformShortName(platformId: string, platforms: readonly ModelHubPlatform[]): string {
  const found = platforms.find(item => item.platform === platformId)
  return found?.short_name || found?.display_name || MODEL_HUB_PLATFORM_LABELS[platformId] || platformId
}

function platformDisplayName(platformId: string, platforms: readonly ModelHubPlatform[]): string {
  const found = platforms.find(item => item.platform === platformId)
  return found?.display_name || MODEL_HUB_PLATFORM_LABELS[platformId] || platformId
}

function channelDisplayLabel(channel: ModelHubChannelView, platforms: readonly ModelHubPlatform[]): string {
  if (channel.display_label) return channel.display_label
  if (modelHubChannelIsOfficial(channel)) {
    if (channel.official_status === 'coming_soon') return tr('即我官方（即将开放）')
    return tr(modelHubOfficialBadgeLabel(channel) ?? '即我官方（积分）')
  }
  if (channel.billing_source === 'user_custom_key') {
    return tr('模型官方直连')
  }
  return platformDisplayName(channel.platform, platforms)
}

function channelSubtitle(channel: ModelHubChannelView, platforms: readonly ModelHubPlatform[]): string {
  if (modelHubChannelIsOfficial(channel)) {
    if (channel.pricing_hint) return channel.pricing_hint
    switch (channel.billing_source) {
      case 'on_device':
        return tr('模型推理在当前设备本地执行，免配置 Key、不扣积分')
      case 'official_managed_infra':
        return tr('即我系统内置基础设施，自动运行，免费不扣积分')
      case 'official_quota':
        return tr('按账号会员或录制转写时长权益计费，免配置 Key')
      case 'official':
        return tr('即我官方内置免费提供，不消耗积分，免配置 Key')
      default:
        return tr('直接扣除即我官方积分，免配置 Key')
    }
  }
  if (channel.billing_source === 'user_custom_key') {
    return tr('使用你在该模型官网或自建端点申请的自有 API Key')
  }
  return tr('通过 {v0} 自有 API Key 计费', { v0: platformDisplayName(channel.platform, platforms) })
}

function officialBannerCopy(model: ModelHubModel, pricingHint?: string): { headline: string; subtitle: string } {
  const hasOfficial = modelHubHasOfficialPoints(model)
  if (!hasOfficial) {
    return {
      headline: tr('即我官方暂未开放'),
      subtitle: tr('在下方粘贴模型官网或云平台 API Key 即可自动识别并启用。'),
    }
  }
  const primary = modelHubPrimaryOfficialChannel(model)
  let headline: string
  switch (primary?.billing_source) {
    case 'official':
      headline = tr('即我官方免费内置（不消耗积分）')
      break
    case 'official_quota':
      headline = tr('即我官方已支持（按时长权益计费）')
      break
    case 'official_managed_infra':
      headline = tr('即我系统内置引擎（免费自动运行）')
      break
    case 'on_device':
      headline = tr('端侧本地推理（免费免配置 Key）')
      break
    default:
      headline = tr('即我官方已支持（支持即我积分扣除）')
      break
  }
  const subtitle = pricingHint
    || (model.read_only_transparency
      ? tr('由系统在对应业务场景自动调度运行，无需配置 API Key。')
      : tr('无需配置 Key 即可直接调用；如希望使用自有额度，也可在下方绑定自有 Key。'))
  return { headline, subtitle }
}

const DEPLOYMENT_CAPABILITY_TAG_KEYS = new Set([
  'on-device',
  'on_device',
  'self-hosted',
  'self_hosted',
])

function distinctDeploymentBadgeLabel(
  model: ModelHubModel,
  officialBadge?: string,
): string | undefined {
  const mode = model.deployment_mode?.trim().toLowerCase()
  let label: string | undefined
  let keyword: string | undefined
  if (mode === 'self_hosted') {
    label = tr('自托管')
    keyword = tr('自托管')
  } else if (mode === 'on_device') {
    label = tr('端侧本地')
    keyword = tr('端侧')
  }
  if (!label || !keyword) return undefined
  const officialText = officialBadge ? tr(officialBadge) : ''
  if (officialText && (officialText.includes(label) || officialText.includes(keyword))) {
    return undefined
  }
  const vendor = model.vendor ?? ''
  if (vendor.includes(label) || vendor.includes(keyword)) {
    return undefined
  }
  return label
}

function matchesFilter(model: ModelHubModel, filter: AvailabilityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'available') return model.available
  return modelHubHasOfficialPoints(model)
}

function matchesSearch(model: ModelHubModel, query: string): boolean {
  if (!query) return true
  const haystack = [
    model.display_name,
    model.canonical_id,
    model.vendor,
    model.summary,
    ...model.capability_tags,
    ...(model.used_by_scenes ?? []),
  ].join(' ').toLowerCase()
  return haystack.includes(query)
}

function compactCapabilityPills(model: ModelHubModel): string[] {
  const pills: string[] = []
  const ctx = formatContextTokens(model.context_tokens)
  if (ctx) pills.push(ctx)
  if (model.max_duration_sec && model.max_duration_sec > 0) {
    pills.push(tr('最长 {v0}s', { v0: model.max_duration_sec }))
  }
  for (const tag of model.capability_tags) {
    if (DEPLOYMENT_CAPABILITY_TAG_KEYS.has(tag.trim().toLowerCase())) continue
    if (!pills.includes(tag)) pills.push(tag)
    if (pills.length >= 4) break
  }
  return pills.slice(0, 4)
}

function emptyCustomDraft(category: string, platform = 'tencent-tokenhub', canonicalId = ''): CustomModelDraft {
  return {
    uid: '',
    canonicalId,
    name: '',
    category,
    platform,
    driver: defaultDriverForCategoryPlatform(category, platform),
    baseUrl: '',
    upstreamModel: '',
    submitPath: '',
    pollPath: '',
    payloadProfile: '',
    capabilityTags: '',
    apiKey: '',
    disabled: false,
  }
}

function preservePreferences(base: ModelHubPreferences, patch: Partial<ModelHubPreferences>): ModelHubPreferences {
  const next: ModelHubPreferences = {
    capability_slots: patch.capability_slots ?? { ...base.capability_slots },
    skip_byok_video_check: patch.skip_byok_video_check ?? base.skip_byok_video_check,
  }
  const billingPriority = patch.billing_priority ?? base.billing_priority
  if (billingPriority !== undefined) next.billing_priority = billingPriority
  const autoFallback = patch.auto_fallback_enabled ?? base.auto_fallback_enabled
  if (autoFallback !== undefined) next.auto_fallback_enabled = autoFallback
  const order = patch.model_channel_order ?? base.model_channel_order
  if (order !== undefined && Object.keys(order).length > 0) next.model_channel_order = order
  return next
}

export function ModelHubPanel({
  scope,
  activeSection = 'all',
  initialFilter = 'all',
  hideMoreMenu = false,
  externalModal,
  extraCustomContent,
  onSummaryChange,
}: ModelHubPanelProps) {
  const [catalog, setCatalog] = useState<CatalogQueryResponse>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)

  const [activeCategory, setActiveCategory] = useState('text')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<AvailabilityFilter>(initialFilter)

  // Top-right "···" menu & dedicated management modals
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [platformsListOpen, setPlatformsListOpen] = useState(false)
  const [customModelsListOpen, setCustomModelsListOpen] = useState(false)

  // Model Detail + Smart Key Identify modal
  const [detailCanonicalId, setDetailCanonicalId] = useState<string>()
  const [smartApiKey, setSmartApiKey] = useState('')
  const [identifying, setIdentifying] = useState(false)
  const [identifyError, setIdentifyError] = useState('')
  const [unlockBanner, setUnlockBanner] = useState<UnlockCelebration>()
  const [showManualFallback, setShowManualFallback] = useState(false)

  // Editor & playground modals
  const [platformDraft, setPlatformDraft] = useState<PlatformDraft>()
  const [testingPlatform, setTestingPlatform] = useState(false)
  const [testResult, setTestResult] = useState<ModelHubPlatformTestResponse>()

  const [customDraft, setCustomDraft] = useState<CustomModelDraft>()
  const [quickTry, setQuickTry] = useState<QuickTryDraft>()

  const alive = useRef(true)
  const quickTrySessionSeq = useRef(0)
  const mutationController = useRef<AbortController>()
  const moreWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setFilter(initialFilter)
  }, [initialFilter])

  useEffect(() => {
    if (!externalModal) return
    setMoreMenuOpen(false)
    if (externalModal.kind === 'platforms') {
      setCustomModelsListOpen(false)
      setPlatformsListOpen(true)
    } else if (externalModal.kind === 'custom') {
      setPlatformsListOpen(false)
      setCustomModelsListOpen(true)
    }
  }, [externalModal?.seq, externalModal?.kind])

  useEffect(() => {
    if (!moreMenuOpen) return
    const handleOutside = (event: MouseEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleKey)
    }
  }, [moreMenuOpen])

  const categories = useMemo<readonly ModelHubCategory[]>(() => {
    const source = catalog?.categories && catalog.categories.length > 0
      ? catalog.categories
      : MODEL_HUB_DEFAULT_CATEGORIES
    return [...source].sort((a, b) => a.sort_order - b.sort_order)
  }, [catalog])

  const slots = useMemo<readonly ModelHubSlot[]>(() => {
    const source = catalog?.slots && catalog.slots.length > 0
      ? catalog.slots
      : MODEL_HUB_DEFAULT_SLOTS
    return [...source].sort((a, b) => a.sort_order - b.sort_order)
  }, [catalog])

  useEffect(() => {
    if (categories.length > 0 && !categories.some(cat => cat.key === activeCategory)) {
      setActiveCategory(categories[0]!.key)
    }
  }, [categories, activeCategory])

  useEffect(() => {
    if (!catalog || !onSummaryChange) return
    onSummaryChange({
      connectedPlatforms: catalog.platforms.filter(p => p.connected && p.enabled).length,
      totalPlatforms: catalog.platforms.length,
      customCount: catalog.custom_models.length,
    })
  }, [catalog, onSummaryChange])

  const loadCatalog = async (signal?: AbortSignal) => {
    setLoading(true)
    setLoadError('')
    try {
      const value = await callArkme<CatalogQueryResponse>('models.hub.catalog', { expectedAccountScope: scope }, signal)
      if (signal?.aborted || !alive.current) return
      if (value.accountScope && value.accountScope !== scope) return
      setCatalog(value)
    } catch (error) {
      if (!signal?.aborted && alive.current) setLoadError(errorMessage(error))
    } finally {
      if (!signal?.aborted && alive.current) setLoading(false)
    }
  }

  useEffect(() => {
    alive.current = true
    const controller = new AbortController()
    void loadCatalog(controller.signal)
    return () => {
      alive.current = false
      controller.abort()
      mutationController.current?.abort()
    }
  }, [scope])

  const runMutation = async (
    operation:
      | 'models.hub.platform.save'
      | 'models.hub.platform.delete'
      | 'models.hub.custom.save'
      | 'models.hub.custom.delete'
      | 'models.hub.preferences.save'
      | 'models.hub.migration.apply',
    input: Record<string, unknown>,
    successMessage: string,
    onSuccess?: (next: CatalogQueryResponse) => void,
  ): Promise<CatalogQueryResponse | undefined> => {
    if (busy || mutationController.current) return undefined
    const controller = new AbortController()
    mutationController.current = controller
    setBusy(true)
    setNotice('')
    setNoticeIsError(false)
    try {
      const next = await callArkme<CatalogQueryResponse>(
        operation,
        { expectedAccountScope: scope, input },
        controller.signal,
      )
      if (controller.signal.aborted || !alive.current) return undefined
      if (next.accountScope && next.accountScope !== scope) return undefined
      arkoModelCache.invalidate(scope)
      setCatalog(next)
      if (successMessage) {
        setNotice(successMessage)
        setNoticeIsError(false)
      }
      onSuccess?.(next)
      return next
    } catch (error) {
      if (!controller.signal.aborted && alive.current) {
        setNotice(errorMessage(error))
        setNoticeIsError(true)
      }
      return undefined
    } finally {
      if (mutationController.current === controller) mutationController.current = undefined
      if (!controller.signal.aborted && alive.current) setBusy(false)
    }
  }

  const openModelDetail = (model: ModelHubModel) => {
    setDetailCanonicalId(model.canonical_id)
    setSmartApiKey('')
    setIdentifyError('')
    setUnlockBanner(undefined)
    setShowManualFallback(false)
  }

  const openModelDetailByCanonicalId = (canonicalId: string) => {
    const found = catalog?.models.find(m => m.canonical_id === canonicalId)
    if (found) openModelDetail(found)
  }

  const handleApplyMigration = (
    fromCanonicalId: string,
    toCanonicalId: string,
    fromName: string,
    toName?: string,
    onSuccess?: (next: CatalogQueryResponse) => void,
  ) => {
    if (!catalog) return
    void runMutation(
      'models.hub.migration.apply',
      {
        expected_revision: catalog.revision,
        from_canonical_id: fromCanonicalId,
        to_canonical_id: toCanonicalId,
      },
      tr('已将「{v0}」一键迁移至「{v1}」', { v0: fromName, v1: toName || toCanonicalId }),
      onSuccess,
    )
  }

  const openPlatformModal = (platform: ModelHubPlatform) => {
    setTestResult(undefined)
    setNotice('')
    setNoticeIsError(false)
    setPlatformDraft({
      platform,
      apiKey: '',
      region: platform.region || platform.default_region || platform.regions[0] || '',
      workspaceId: platform.workspace_id ?? '',
      enabled: platform.connected ? platform.enabled : true,
    })
  }

  const handleTestPlatform = async () => {
    if (!platformDraft || testingPlatform) return
    setTestingPlatform(true)
    setTestResult(undefined)
    try {
      const result = await callArkme<ModelHubPlatformTestResponse>('models.hub.platform.test', {
        expectedAccountScope: scope,
        input: {
          platform: platformDraft.platform.platform,
          ...(platformDraft.region ? { region: platformDraft.region } : {}),
          ...(platformDraft.platform.supports_workspace && platformDraft.workspaceId.trim()
            ? { workspace_id: platformDraft.workspaceId.trim() }
            : {}),
          ...(platformDraft.apiKey.trim() ? { api_key: platformDraft.apiKey.trim() } : {}),
        },
      })
      if (alive.current) setTestResult(result)
    } catch (error) {
      if (alive.current) {
        setTestResult({
          platform: platformDraft.platform.platform,
          reachable: false,
          latency_ms: 0,
          message: errorMessage(error),
        })
      }
    } finally {
      if (alive.current) setTestingPlatform(false)
    }
  }

  const handleSavePlatform = (event: FormEvent) => {
    event.preventDefault()
    if (!platformDraft || !catalog) return
    const payload: Record<string, unknown> = {
      expected_revision: catalog.revision,
      platform: platformDraft.platform.platform,
      ...(platformDraft.region ? { region: platformDraft.region } : {}),
      ...(platformDraft.platform.supports_workspace ? { workspace_id: platformDraft.workspaceId.trim() } : {}),
      ...(platformDraft.apiKey.trim() ? { api_key: platformDraft.apiKey.trim() } : {}),
      enabled: platformDraft.enabled,
    }
    void runMutation(
      'models.hub.platform.save',
      payload,
      tr('已保存 {v0} 配置，相关模型已同步更新', { v0: platformDraft.platform.display_name }),
      () => {
        setPlatformDraft(undefined)
        setTestResult(undefined)
      },
    )
  }

  const handleDeletePlatform = () => {
    if (!platformDraft || !catalog) return
    void runMutation(
      'models.hub.platform.delete',
      {
        expected_revision: catalog.revision,
        platform: platformDraft.platform.platform,
      },
      tr('已移除 {v0} 的 API Key', { v0: platformDraft.platform.display_name }),
      () => {
        setPlatformDraft(undefined)
        setTestResult(undefined)
      },
    )
  }

  const openCustomModelModal = (existing?: ModelHubCustomModel, canonicalId = '') => {
    setNotice('')
    setNoticeIsError(false)
    if (!existing) {
      const initialCat = activeCategory === 'system_infra' ? 'text' : activeCategory
      setCustomDraft(emptyCustomDraft(initialCat, 'tencent-tokenhub', canonicalId))
      return
    }
    setCustomDraft({
      uid: existing.uid,
      canonicalId: existing.canonical_id ?? '',
      name: existing.name,
      category: existing.category,
      platform: existing.platform,
      driver: existing.driver,
      baseUrl: existing.base_url ?? '',
      upstreamModel: existing.upstream_model,
      submitPath: existing.submit_path ?? '',
      pollPath: existing.poll_path ?? '',
      payloadProfile: existing.payload_profile ?? '',
      capabilityTags: (existing.capability_tags ?? []).join(', '),
      apiKey: '',
      disabled: existing.disabled,
    })
  }

  const handleSaveCustomModel = (event: FormEvent) => {
    event.preventDefault()
    if (!customDraft || !catalog) return
    const tags = customDraft.capabilityTags
      .split(/[,，\s]+/)
      .map(item => item.trim())
      .filter(Boolean)
    const input: ModelHubCustomModelSaveRequest = {
      expected_revision: catalog.revision,
      ...(customDraft.uid ? { uid: customDraft.uid } : {}),
      ...(customDraft.canonicalId ? { canonical_id: customDraft.canonicalId } : {}),
      name: customDraft.name.trim(),
      category: customDraft.category,
      platform: customDraft.platform,
      driver: customDraft.driver,
      upstream_model: customDraft.upstreamModel.trim(),
      ...(customDraft.baseUrl.trim() ? { base_url: customDraft.baseUrl.trim() } : {}),
      ...(customDraft.submitPath.trim() ? { submit_path: customDraft.submitPath.trim() } : {}),
      ...(customDraft.pollPath.trim() ? { poll_path: customDraft.pollPath.trim() } : {}),
      ...(customDraft.payloadProfile.trim() ? { payload_profile: customDraft.payloadProfile.trim() } : {}),
      ...(tags.length > 0 ? { capability_tags: tags } : {}),
      ...(customDraft.apiKey.trim() ? { api_key: customDraft.apiKey.trim() } : {}),
      disabled: customDraft.disabled,
    }
    void runMutation(
      'models.hub.custom.save',
      input as unknown as Record<string, unknown>,
      tr('已保存自定义模型「{v0}」', { v0: input.name }),
      () => setCustomDraft(undefined),
    )
  }

  const handleDeleteCustomModel = (custom: ModelHubCustomModel) => {
    if (!catalog) return
    void runMutation(
      'models.hub.custom.delete',
      { expected_revision: catalog.revision, uid: custom.uid },
      tr('已删除自定义模型「{v0}」', { v0: custom.name }),
    )
  }

  const handleSmartIdentifyAndBind = async (event: FormEvent, model: ModelHubModel) => {
    event.preventDefault()
    const trimmed = smartApiKey.trim()
    if (!trimmed || !catalog || identifying || busy) return
    setIdentifying(true)
    setIdentifyError('')
    setUnlockBanner(undefined)
    try {
      const res = await callArkme<ModelHubIdentifyKeyResponse>('models.hub.platform.identifyKey', {
        expectedAccountScope: scope,
        input: { api_key: trimmed, canonical_id: model.canonical_id },
      })
      if (!alive.current) return
      if (!res.matched) {
        setIdentifyError(res.message || tr('未识别出该 Key 的所属平台，请在下方手动选择云厂商或自定义接口。'))
        setShowManualFallback(true)
        return
      }
      if (res.match_kind === 'cloud_platform' && res.platform) {
        const updated = await runMutation(
          'models.hub.platform.save',
          {
            expected_revision: catalog.revision,
            platform: res.platform,
            ...(res.region ? { region: res.region } : {}),
            api_key: trimmed,
            enabled: true,
          },
          '',
        )
        if (!updated || !alive.current) return
        const others = (res.unlocked_models ?? [])
          .filter(item => item.canonical_id !== model.canonical_id)
          .map(item => item.display_name)
        setSmartApiKey('')
        setUnlockBanner({
          platformName: res.platform_name || platformDisplayName(res.platform, updated.platforms),
          otherModelNames: others,
          totalUnlocked: (res.unlocked_models ?? []).length,
        })
      } else if (res.match_kind === 'model_direct' && res.direct_base_url) {
        const updated = await runMutation(
          'models.hub.custom.save',
          {
            expected_revision: catalog.revision,
            canonical_id: model.canonical_id,
            name: res.platform_name || `${model.display_name} 官方直连`,
            category: model.primary_category,
            platform: MODEL_HUB_CUSTOM_PLATFORM,
            driver: 'openai_chat_compat',
            base_url: res.direct_base_url,
            upstream_model: res.direct_upstream_model || model.canonical_id,
            api_key: trimmed,
            disabled: false,
          },
          '',
        )
        if (!updated || !alive.current) return
        setSmartApiKey('')
        setUnlockBanner({
          platformName: res.platform_name || tr('模型官方直连'),
          otherModelNames: [],
          totalUnlocked: 1,
        })
      } else {
        setIdentifyError(tr('已识别平台但缺少绑定参数，请在下方手动配置。'))
        setShowManualFallback(true)
      }
    } catch (error) {
      if (alive.current) {
        setIdentifyError(errorMessage(error))
        setShowManualFallback(true)
      }
    } finally {
      if (alive.current) setIdentifying(false)
    }
  }

  const openQuickTry = (options: {
    category: QuickTryCategory
    modelName: string
    route: string
    billingSource?: string
    platformHint?: string
    tags?: readonly string[]
  }) => {
    const action = quickTryActionFor(options.category, options.tags)
    const sessionId = ++quickTrySessionSeq.current
    setQuickTry({
      sessionId,
      category: options.category,
      action,
      modelName: options.modelName,
      route: options.route,
      ...(options.billingSource ? { billingSource: options.billingSource } : {}),
      ...(options.platformHint ? { platformHint: options.platformHint } : {}),
      prompt: '',
      lyrics: '',
      aspectRatio: options.category === 'video_gen' ? '16:9' : '1:1',
      durationSec: 5,
      instrumental: false,
      voiceId: '',
      audioAsset: '',
      submitting: false,
      error: '',
    })
  }

  const executeQuickTry = async (confirmed?: boolean) => {
    if (!quickTry || quickTry.submitting) return
    const current = quickTry
    const sessionId = current.sessionId
    setQuickTry(prev => prev && prev.sessionId === sessionId ? { ...prev, submitting: true, error: '' } : prev)
    const input: ModelHubMediaExecuteRequest = {
      action: current.action,
      route: current.route,
      ...(confirmed === true ? { confirmed: true } : {}),
    }
    if (current.action === 'generate_image') {
      input.prompt = current.prompt.trim()
      if (current.aspectRatio) input.aspect_ratio = current.aspectRatio
    } else if (current.action === 'generate_video') {
      input.prompt = current.prompt.trim()
      input.duration_sec = current.durationSec
      if (current.aspectRatio) input.aspect_ratio = current.aspectRatio
    } else if (current.action === 'generate_music') {
      input.prompt = current.prompt.trim()
      input.instrumental = current.instrumental
      if (!current.instrumental && current.lyrics.trim()) input.lyrics = current.lyrics.trim()
    } else if (current.action === 'synthesize_speech') {
      input.text = current.prompt.trim()
      if (current.voiceId.trim()) input.voice_id = current.voiceId.trim()
    } else if (current.action === 'transcribe_audio') {
      input.audio_asset = current.audioAsset.trim()
      if (current.prompt.trim()) input.prompt = current.prompt.trim()
    }
    try {
      const response = await callArkme<ModelHubMediaExecuteResponse>('models.hub.media.execute', {
        expectedAccountScope: scope,
        input,
      })
      if (!alive.current) return
      setQuickTry(prev => prev && prev.sessionId === sessionId ? { ...prev, submitting: false, error: '', response } : prev)
    } catch (error) {
      if (!alive.current) return
      setQuickTry(prev => prev && prev.sessionId === sessionId ? { ...prev, submitting: false, error: errorMessage(error) } : prev)
    }
  }

  const quickTrySessionId = quickTry?.sessionId
  const quickTryJobUid = quickTry?.response?.job?.job_uid
  const quickTryStatus = quickTry?.response?.status
  const quickTryPending = quickTryStatus === 'running' || quickTryStatus === 'queued' || quickTryStatus === 'pending'

  useEffect(() => {
    if (!quickTryPending || !quickTryJobUid || !quickTrySessionId) return
    let cancelled = false
    const timer = setInterval(() => {
      void callArkme<ModelHubMediaJobsQueryResponse>('models.hub.media.jobs', {
        expectedAccountScope: scope,
        input: { job_uid: quickTryJobUid, refresh: true },
      }).then(res => {
        if (cancelled || !alive.current || !res.job) return
        const polledJob = res.job
        const nextStatus = polledJob.status
        setQuickTry(prev => prev && prev.sessionId === quickTrySessionId && prev.response?.job?.job_uid === quickTryJobUid
          ? {
            ...prev,
            response: {
              status: nextStatus,
              async: nextStatus === 'running' || nextStatus === 'queued' || nextStatus === 'pending',
              job: polledJob,
            },
          }
          : prev)
      }).catch(() => undefined)
    }, 4000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [scope, quickTryPending, quickTryJobUid, quickTrySessionId])

  const openPlatformByHint = (hint?: string) => {
    if (!catalog) return
    const normalized = hint?.trim().toLowerCase() ?? ''
    const match = (normalized
      ? catalog.platforms.find(p =>
        p.platform.toLowerCase() === normalized
        || p.display_name.toLowerCase().includes(normalized)
        || p.short_name.toLowerCase().includes(normalized))
      : undefined)
      ?? catalog.platforms.find(p => p.platform === quickTry?.platformHint)
      ?? catalog.platforms[0]
    setQuickTry(undefined)
    if (match) openPlatformModal(match)
  }

  const savePreferencesPatch = (patch: Partial<ModelHubPreferences>, messageText: string) => {
    if (!catalog) return
    const nextPrefs = preservePreferences(catalog.preferences, patch)
    void runMutation(
      'models.hub.preferences.save',
      { expected_revision: catalog.revision, preferences: nextPrefs },
      messageText,
    )
  }

  const handleSetSlotDefault = (slot: ModelHubSlot, route: string, modelDisplayName?: string) => {
    if (!catalog) return
    const nextSlots = { ...catalog.preferences.capability_slots }
    if (route) nextSlots[slot.key] = route
    else delete nextSlots[slot.key]
    savePreferencesPatch(
      { capability_slots: nextSlots },
      modelDisplayName
        ? tr('已将「{v0}」设为「{v1}」默认模型', { v0: modelDisplayName, v1: slot.label })
        : tr('已更新「{v0}」默认模型设置', { v0: slot.label }),
    )
  }

  const handleUpdateBillingPriority = (priority: ModelHubBillingPriority) => {
    if (!catalog || (catalog.preferences.billing_priority ?? 'byok_first') === priority) return
    savePreferencesPatch(
      { billing_priority: priority },
      priority === 'official_first'
        ? tr('已切换为「即我官方积分优先」')
        : tr('已切换为「自有 Key 优先（省积分）」'),
    )
  }

  const handleToggleAutoFallback = (checked: boolean) => {
    if (!catalog) return
    savePreferencesPatch(
      { auto_fallback_enabled: checked },
      checked
        ? tr('已开启：首选渠道额度不足时将按序自动切换')
        : tr('已关闭：首选渠道失败时停止，不会在未告知情况下改扣积分'),
    )
  }

  const handleToggleSkipVideoCheck = (checked: boolean) => {
    if (!catalog) return
    savePreferencesPatch(
      { skip_byok_video_check: checked },
      checked
        ? tr('已开启：自有 API 视频生成将不再弹窗确认')
        : tr('已关闭：自有 API 视频生成前将继续提示确认'),
    )
  }

  const handlePromoteChannelToFirst = (model: ModelHubModel, route: string) => {
    if (!catalog || model.read_only_transparency === true) return
    const currentOrder = modelHubAvailableChannels(model).map(ch => ch.route).filter(r => r !== route)
    if (currentOrder.length === 0) return
    const nextOrder = [route, ...currentOrder]
    const nextMap = { ...(catalog.preferences.model_channel_order ?? {}), [model.canonical_id]: nextOrder }
    savePreferencesPatch(
      { model_channel_order: nextMap },
      tr('已更新「{v0}」的渠道扣减先后顺序', { v0: model.display_name }),
    )
  }

  const normalizedQuery = search.trim().toLowerCase()

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!catalog) return counts
    for (const cat of categories) {
      const count = catalog.models.filter(
        model => modelHubModelMatchesCategory(model, cat.key) && matchesFilter(model, filter) && matchesSearch(model, normalizedQuery),
      ).length
      counts.set(cat.key, count)
    }
    return counts
  }, [catalog, categories, filter, normalizedQuery])

  const visibleModels = useMemo(() => {
    if (!catalog) return []
    const base = catalog.models.filter(model =>
      (normalizedQuery ? true : modelHubModelMatchesCategory(model, activeCategory))
      && matchesFilter(model, filter)
      && matchesSearch(model, normalizedQuery),
    )
    return [...base].sort((lhs, rhs) => {
      const lScore = (modelHubHasOfficialPoints(lhs) ? 2 : 0) + (lhs.available ? 1 : 0)
      const rScore = (modelHubHasOfficialPoints(rhs) ? 2 : 0) + (rhs.available ? 1 : 0)
      return rScore - lScore
    })
  }, [catalog, activeCategory, filter, normalizedQuery])

  const detailModel = useMemo(
    () => (detailCanonicalId && catalog ? catalog.models.find(m => m.canonical_id === detailCanonicalId) : undefined),
    [catalog, detailCanonicalId],
  )

  const slotOptionsFor = (slot: ModelHubSlot): Array<{ route: string; label: string; disabled?: boolean }> => {
    if (!catalog) return []
    const options: Array<{ route: string; label: string; disabled?: boolean }> = []
    const seen = new Set<string>()
    for (const model of catalog.models) {
      if (!modelHubModelMatchesSlot(model, slot)) continue
      for (const ch of modelHubAvailableChannels(model)) {
        if (!ch.available || !ch.route || seen.has(ch.route)) continue
        seen.add(ch.route)
        options.push({
          route: ch.route,
          label: `${model.display_name} · ${channelDisplayLabel(ch, catalog.platforms)}`,
        })
      }
    }
    for (const custom of catalog.custom_models) {
      if (custom.disabled || !custom.available || !custom.route || !modelHubCustomMatchesSlot(custom, slot)) continue
      if (seen.has(custom.route)) continue
      seen.add(custom.route)
      options.push({
        route: custom.route,
        label: `${custom.name} · ${tr('自定义')}`,
      })
    }
    const bound = catalog.preferences.capability_slots[slot.key]
    if (bound && !seen.has(bound)) {
      options.unshift({ route: bound, label: `${tr('已选路由（暂不可用）')} · ${bound}`, disabled: true })
    }
    return options
  }

  const connectedPlatformCount = catalog ? catalog.platforms.filter(p => p.connected && p.enabled).length : 0
  const totalPlatformCount = catalog?.platforms.length ?? 0
  const customModelCount = catalog?.custom_models.length ?? 0
  const billingPriority: ModelHubBillingPriority = catalog?.preferences.billing_priority ?? 'byok_first'
  const autoFallbackEnabled = catalog?.preferences.auto_fallback_enabled === true

  const showSquare = activeSection === 'all' || activeSection === 'square'
  const showPreferences = activeSection === 'all' || activeSection === 'preferences'

  return (
    <div className="arkme-model-hub" data-arkme-model-hub="">
      <style>{css}</style>

      {(showSquare || showPreferences) && (
        <>
          {!hideMoreMenu && (
            <div className="arkme-model-hub-header">
              <span className="arkme-model-hub-header-title">
                {tr('模型广场 · 浏览平台内置引擎与全品类模型，按需绑定自有 API Key')}
              </span>
              <div className="arkme-model-hub-header-actions">
                <button type="button" disabled={loading || busy} onClick={() => void loadCatalog()}>
                  {tr('刷新')}
                </button>
                <div className="arkme-model-hub-more-wrap" ref={moreWrapRef}>
                  <button
                    type="button"
                    className="arkme-model-hub-more-btn"
                    aria-label={tr('更多')}
                    aria-haspopup="menu"
                    aria-expanded={moreMenuOpen}
                    data-model-hub-more=""
                    onClick={() => setMoreMenuOpen(open => !open)}
                  >
                    ···
                  </button>
                  {moreMenuOpen && (
                    <div role="menu" className="arkme-model-hub-more-menu">
                      <button
                        type="button"
                        role="menuitem"
                        data-model-hub-menu-platforms=""
                        onClick={() => { setMoreMenuOpen(false); setPlatformsListOpen(true) }}
                      >
                        <span>{tr('平台与厂商密钥')}</span>
                        <span className="arkme-model-hub-more-meta">
                          {totalPlatformCount > 0 ? tr('已连 {v0}/{v1}', { v0: connectedPlatformCount, v1: totalPlatformCount }) : ''}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-model-hub-menu-custom=""
                        onClick={() => { setMoreMenuOpen(false); setCustomModelsListOpen(true) }}
                      >
                        <span>{tr('自定义模型')}</span>
                        <span className="arkme-model-hub-more-meta">
                          {customModelCount > 0 ? `${customModelCount}` : ''}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {loadError && (
            <div className="arkme-model-hub-notice error" role="alert">
              <p>{loadError}</p>
              <button type="button" onClick={() => void loadCatalog()}>{tr('重试')}</button>
            </div>
          )}

          {notice && (
            <div className={`arkme-model-hub-notice${noticeIsError ? ' error' : ''}`} role={noticeIsError ? 'alert' : 'status'}>
              <p>{notice}</p>
            </div>
          )}

          {loading && !catalog && <p role="status">{tr('正在加载模型广场…')}</p>}

          {/* Targeted Deprecation Alert Banner (only shown when user's active bindings/keys are affected) */}
          {catalog && (catalog.highlights?.affected_deprecations?.length ?? 0) > 0 && (
            <section
              className="arkme-model-hub-deprecation-banner"
              role="alert"
              aria-label={tr('模型下架提醒')}
              data-model-hub-deprecation-banner=""
            >
              {catalog.highlights!.affected_deprecations!.map(item => {
                const badgeText = modelHubDeprecationLabel(item.status, item.sunset_at) ?? tr('即将下架')
                const affectedSlotLabels = (item.affected_slots ?? [])
                  .map(slotKey => slots.find(s => s.key === slotKey)?.label ?? slotKey)
                  .filter(Boolean)
                const replacementLabel = item.replacement_display_name || item.replacement_canonical_id || ''
                return (
                  <div
                    key={item.canonical_id}
                    className="arkme-model-hub-deprecation-item"
                    data-affected-deprecation={item.canonical_id}
                  >
                    <div className="arkme-model-hub-deprecation-copy">
                      <div className="arkme-model-hub-deprecation-head">
                        <strong>{item.display_name}</strong>
                        <span className="arkme-model-hub-status-pill deprecation">{badgeText}</span>
                        {affectedSlotLabels.length > 0 && (
                          <small className="arkme-model-hub-card-vendor">
                            {tr('影响槽位：{v0}', { v0: affectedSlotLabels.join('、') })}
                          </small>
                        )}
                      </div>
                      <p>
                        {item.deprecation_notice
                          || (replacementLabel
                            ? tr('该模型即将停止服务，建议尽快切换至 {v0}。', { v0: replacementLabel })
                            : tr('该模型即将停止服务，请尽快切换至其他可用模型。'))}
                        {item.notice_url && (
                          <a href={item.notice_url} target="_blank" rel="noopener noreferrer">
                            {tr('官方公告 ↗')}
                          </a>
                        )}
                      </p>
                    </div>
                    <div className="arkme-model-hub-deprecation-actions">
                      {item.can_auto_migrate && item.replacement_canonical_id ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          data-migrate-from={item.canonical_id}
                          data-migrate-to={item.replacement_canonical_id}
                          onClick={() => handleApplyMigration(
                            item.canonical_id,
                            item.replacement_canonical_id!,
                            item.display_name,
                            item.replacement_display_name,
                          )}
                        >
                          {tr('一键迁移至 {v0}', { v0: replacementLabel })}
                        </button>
                      ) : item.replacement_canonical_id ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openModelDetailByCanonicalId(item.replacement_canonical_id!)}
                        >
                          {tr('查看替代模型 {v0}', { v0: replacementLabel })}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </section>
          )}
        </>
      )}

      {/* 1. Consumer-First Model Square */}
      {catalog && showSquare && (
        <>
          {(catalog.highlights?.new_models?.length ?? 0) > 0 && (
            <section
              className="arkme-model-hub-spotlight"
              aria-label={tr('最新接入')}
              data-model-hub-spotlight=""
            >
              <div className="arkme-model-hub-spotlight-head">
                <strong>{tr('最新接入')}</strong>
                <span>{tr('近期上新模型，点击查看详情或直接绑定')}</span>
              </div>
              <div className="arkme-model-hub-spotlight-strip">
                {catalog.highlights!.new_models!.map(item => (
                  <button
                    key={item.canonical_id}
                    type="button"
                    className="arkme-model-hub-spotlight-card"
                    data-spotlight-model={item.canonical_id}
                    onClick={() => openModelDetailByCanonicalId(item.canonical_id)}
                  >
                    <div className="arkme-model-hub-spotlight-top">
                      <span className="arkme-model-hub-badge-new">NEW</span>
                      <span>{item.vendor}</span>
                    </div>
                    <strong>{item.display_name}</strong>
                    {item.summary && (
                      <span className="arkme-model-hub-spotlight-summary">{item.summary}</span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}
          <div role="tablist" aria-label={tr('模型分类')} className="arkme-model-hub-categories">
            {categories.map(category => (
              <button
                key={category.key}
                type="button"
                role="tab"
                className="arkme-model-hub-category-tab"
                aria-selected={!normalizedQuery && activeCategory === category.key}
                onClick={() => { setActiveCategory(category.key); if (normalizedQuery) setSearch('') }}
              >
                <span>{tr(category.label)}</span>
                <span className="arkme-model-hub-category-count">{categoryCounts.get(category.key) ?? 0}</span>
              </button>
            ))}
          </div>

          <div className="arkme-model-hub-toolbar">
            <input
              type="search"
              className="arkme-model-hub-search"
              aria-label={tr('搜索模型名称、厂商或能力标签')}
              placeholder={tr('搜索模型名称、厂商或能力标签…')}
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
            <div role="group" aria-label={tr('筛选模型可用状态')} className="arkme-model-hub-filters">
              {([
                ['all', '全部'],
                ['official', '即我官方'],
                ['available', '立即可用'],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {tr(label)}
                </button>
              ))}
            </div>
          </div>

          {visibleModels.length === 0 ? (
            <div className="arkme-model-hub-empty">
              <p>
                {filter === 'official'
                  ? tr('该品类暂未上线即我官方模型，可切回「全部」点进模型绑定自有 API Key。')
                  : normalizedQuery
                    ? tr('没有找到匹配的模型，试试更换关键词或点击右上角「··· → 自定义模型」手动添加。')
                    : tr('当前筛选条件下暂无可用模型，可切回「全部」并点击模型填入 API Key 解锁。')}
              </p>
            </div>
          ) : (
            <div className="arkme-model-hub-grid" data-model-hub-cards="">
              {visibleModels.map(model => {
                const isReadOnly = model.read_only_transparency === true
                const targetSlot = isReadOnly ? undefined : modelHubSlotForModel(model, slots, activeCategory)
                const availableChannels = modelHubAvailableChannels(model)
                const activeChannel = availableChannels[0]
                const preferredRoute = modelHubPreferredRoute(model)
                const hasOfficial = modelHubHasOfficialPoints(model)
                const officialBadge = modelHubPrimaryOfficialBadgeLabel(model)
                const deploymentLabel = distinctDeploymentBadgeLabel(model, officialBadge)
                const hasUserKey = modelHubHasUserKey(model)
                const pricingHint = modelHubOfficialPricingHint(model)
                const currentSlotRoute = targetSlot ? catalog.preferences.capability_slots[targetSlot.key] : undefined
                const isDefaultForSlot = Boolean(
                  currentSlotRoute && availableChannels.some(ch => ch.route === currentSlotRoute),
                )
                const pills = compactCapabilityPills(model)
                const scenes = model.used_by_scenes ?? []
                const scenesSummary = scenes.length > 0
                  ? `${tr('平台在用：')}${scenes.slice(0, 2).join('、')}${scenes.length > 2 ? tr(' 等 {v0} 项', { v0: scenes.length }) : ''}`
                  : ''
                const isNewModel = modelHubIsNew(model.lifecycle)
                const deprecationBadge = modelHubDeprecationLabel(model.lifecycle?.status, model.lifecycle?.sunset_at)
                const tryCat = !isReadOnly && isQuickTryCategory(activeCategory)
                  ? activeCategory
                  : !isReadOnly && isQuickTryCategory(model.primary_category)
                    ? model.primary_category
                    : undefined

                return (
                  <article
                    key={model.canonical_id}
                    className={`arkme-model-hub-card${isDefaultForSlot ? ' default-bound' : ''}`}
                    data-canonical-id={model.canonical_id}
                  >
                    <button
                      type="button"
                      className="arkme-model-hub-card-main"
                      onClick={() => openModelDetail(model)}
                    >
                      <div className="arkme-model-hub-card-head">
                        <strong className="arkme-model-hub-card-name">{model.display_name}</strong>
                        <div className="arkme-model-hub-card-meta">
                          {model.vendor && <span className="arkme-model-hub-card-vendor">{model.vendor}</span>}
                          {isNewModel && (
                            <span className="arkme-model-hub-status-pill new" data-badge-new="">NEW</span>
                          )}
                          {deprecationBadge && (
                            <span className="arkme-model-hub-status-pill deprecation" data-badge-deprecation="">
                              {deprecationBadge}
                            </span>
                          )}
                          {officialBadge && (
                            <span className="arkme-model-hub-status-pill official">{tr(officialBadge)}</span>
                          )}
                          {deploymentLabel && (
                            <span className="arkme-model-hub-status-pill deployment">{deploymentLabel}</span>
                          )}
                          {hasUserKey && (
                            <span className="arkme-model-hub-status-pill ready">{tr('自有 Key 可用')}</span>
                          )}
                          {!model.available && (
                            <span className="arkme-model-hub-status-pill locked">{tr('需自有 Key')}</span>
                          )}
                        </div>
                      </div>
                      {model.summary && <p className="arkme-model-hub-card-summary">{model.summary}</p>}
                      {pills.length > 0 && (
                        <div className="arkme-model-hub-tags">
                          {pills.map(tag => (
                            <span key={tag} className="arkme-model-hub-tag">{tag}</span>
                          ))}
                        </div>
                      )}
                      {scenesSummary && (
                        <p className="arkme-model-hub-card-scenes" title={scenes.join('、')}>
                          {scenesSummary}
                        </p>
                      )}
                    </button>

                    <div className="arkme-model-hub-card-actions">
                      <div className="arkme-model-hub-card-footer-info">
                        {isReadOnly ? (
                          <small>{pricingHint || tr('系统内置自动运行 · 免配置 Key')}</small>
                        ) : availableChannels.length >= 2 && activeChannel ? (
                          <small>
                            {tr('优先：{v0} · 共 {v1} 个渠道', {
                              v0: channelDisplayLabel(activeChannel, catalog.platforms),
                              v1: availableChannels.length,
                            })}
                          </small>
                        ) : hasOfficial ? (
                          <small>
                            {pricingHint || (availableChannels.length === 0
                              ? tr('平台内置使用 · 也可绑定自有 Key')
                              : tr('支持即我官方调用 · 也可绑定自有 Key'))}
                          </small>
                        ) : activeChannel ? (
                          <small>{tr('当前渠道：{v0}', { v0: channelDisplayLabel(activeChannel, catalog.platforms) })}</small>
                        ) : (
                          <small>{tr('点此填入 API Key 即可解锁使用')}</small>
                        )}
                        {isDefaultForSlot && targetSlot && (
                          <small className="bound">{tr('已设为「{v0}」默认', { v0: targetSlot.label })}</small>
                        )}
                      </div>

                      <div className="arkme-model-hub-card-actions-right">
                        {!isReadOnly && model.available && preferredRoute && tryCat && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openQuickTry({
                              category: tryCat,
                              modelName: model.display_name,
                              route: preferredRoute,
                              ...(activeChannel?.billing_source ? { billingSource: activeChannel.billing_source } : {}),
                              ...(activeChannel?.platform ? { platformHint: activeChannel.platform } : {}),
                              tags: model.capability_tags,
                            })}
                          >
                            {tr('快速试用')}
                          </button>
                        )}
                        {isReadOnly ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openModelDetail(model)}
                          >
                            {tr('查看说明')}
                          </button>
                        ) : model.available && preferredRoute ? (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openModelDetail(model)}
                            >
                              {availableChannels.length >= 2 ? tr('渠道/顺序') : tr('自带 Key')}
                            </button>
                            {targetSlot && (
                              isDefaultForSlot ? (
                                <button type="button" disabled>{tr('当前默认')}</button>
                              ) : (
                                <button
                                  type="button"
                                  className="primary"
                                  disabled={busy}
                                  onClick={() => handleSetSlotDefault(targetSlot, preferredRoute, model.display_name)}
                                >
                                  {tr('设为默认')}
                                </button>
                              )
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            className="primary"
                            disabled={busy}
                            onClick={() => openModelDetail(model)}
                          >
                            {tr('输入 API Key')}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          <p className="arkme-model-hub-footer-tip">
            {tr('点击任意模型可查看官方支持、平台在用场景、粘贴自有 API Key 自动识别平台或调整扣减顺序；右上角「···」可管理平台与厂商密钥及自定义模型。')}
          </p>
        </>
      )}

      {/* 2. Deduction Priority & Multi-modal Capability Slots (Preferences View) */}
      {catalog && showPreferences && (
        <section className={showSquare ? 'arkme-model-hub-slots' : ''} aria-label={tr('多渠道扣减与能力槽位')}>
          <div className="arkme-model-hub-section-title">
            <h3>{tr('多渠道扣减先后顺序')}</h3>
            <span>{tr('同一模型同时有官方积分与自有 Key 时的默认使用顺序')}</span>
          </div>

          <div className="arkme-model-hub-policy-card" data-billing-priority-card="">
            <div role="group" aria-label={tr('默认扣减顺序')} className="arkme-model-hub-segmented">
              <button
                type="button"
                aria-pressed={billingPriority === 'byok_first'}
                disabled={busy}
                onClick={() => handleUpdateBillingPriority('byok_first')}
              >
                {tr('自有 Key 优先（省积分）')}
              </button>
              <button
                type="button"
                aria-pressed={billingPriority === 'official_first'}
                disabled={busy}
                onClick={() => handleUpdateBillingPriority('official_first')}
              >
                {tr('即我官方积分优先')}
              </button>
            </div>
            <small className="arkme-model-hub-card-vendor">
              {billingPriority === 'official_first'
                ? tr('默认顺序：1. 即我官方积分 → 2. 模型官方直连 Key → 3. 云厂商 Key（可在任意模型详情内单独调整）')
                : tr('默认顺序：1. 模型官方直连 Key → 2. 云厂商 Key → 3. 即我官方积分（未填 Key 的模型自动使用官方积分）')}
            </small>

            <label className="arkme-model-hub-checkbox-row" style={{ marginTop: 4 }}>
              <input
                type="checkbox"
                checked={autoFallbackEnabled}
                disabled={busy}
                onChange={event => handleToggleAutoFallback(event.target.checked)}
              />
              <span>
                <strong>{tr('首选渠道额度不足时按序自动切换')}</strong>
                <small>{tr('关闭时，首选自有 Key 调用失败会直接提示，不会在未告知情况下改扣即我积分。')}</small>
              </span>
            </label>

            <label className="arkme-model-hub-checkbox-row" style={{ marginTop: 0 }}>
              <input
                type="checkbox"
                checked={catalog.preferences.skip_byok_video_check}
                disabled={busy}
                onChange={event => handleToggleSkipVideoCheck(event.target.checked)}
              />
              <span>
                <strong>{tr('自有 API 视频生成不再弹窗确认')}</strong>
                <small>{tr('默认在触发自有平台 API 视频生成前提示确认费用；勾选后 Arko 可直接提交视频生成任务。')}</small>
              </span>
            </label>
          </div>

          <div className="arkme-model-hub-section-title">
            <h3>{tr('多模态能力默认槽位')}</h3>
            <span>{tr('决定 Arko 与桌面端各项多模态能力默认调用的模型')}</span>
          </div>
          <div className="arkme-model-hub-slot-list">
            {slots.map(slot => {
              const value = catalog.preferences.capability_slots[slot.key] ?? ''
              const options = slotOptionsFor(slot)
              return (
                <label key={slot.key} className="arkme-model-hub-slot-row">
                  <span className="arkme-model-hub-slot-info">
                    <strong>{tr(slot.label)}</strong>
                    <small>{tr(slot.description)}</small>
                  </span>
                  <select
                    aria-label={tr(slot.label)}
                    value={value}
                    disabled={busy}
                    onChange={event => handleSetSlotDefault(slot, event.target.value)}
                  >
                    <option value="">{tr('自动选择（优先可用渠道）')}</option>
                    {options.map(option => (
                      <option key={option.route} value={option.route} disabled={option.disabled}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              )
            })}
          </div>
        </section>
      )}

      {/* 3. Model Detail, Smart Key Identify & 1->2->3 Priority Modal */}
      {catalog && detailModel && (() => {
        const isReadOnly = detailModel.read_only_transparency === true
        const executableChannels = modelHubAvailableChannels(detailModel)
        const visibleChannels = modelHubVisibleAvailableChannels(detailModel)
        const hasOfficial = modelHubHasOfficialPoints(detailModel)
        const pricingHint = modelHubOfficialPricingHint(detailModel)
        const officialBanner = officialBannerCopy(detailModel, pricingHint)
        const detailScenes = detailModel.used_by_scenes ?? []
        const unconfiguredPlatforms = catalog.platforms.filter(p =>
          detailModel.channels_view.some(ch => ch.platform === p.platform && ch.billing_source === 'user_platform_key' && !ch.available),
        )
        const targetSlot = isReadOnly ? undefined : modelHubSlotForModel(detailModel, slots, activeCategory)
        const topRoute = executableChannels[0]?.route
        const detailIsNew = modelHubIsNew(detailModel.lifecycle)
        const matchedAffected = catalog.highlights?.affected_deprecations?.find(
          item => item.canonical_id === detailModel.canonical_id,
        )
        const detailDeprecationStatus = matchedAffected?.status ?? detailModel.lifecycle?.status
        const detailSunsetAt = matchedAffected?.sunset_at ?? detailModel.lifecycle?.sunset_at
        const detailDeprecationBadge = modelHubDeprecationLabel(detailDeprecationStatus, detailSunsetAt)
        const detailDeprecationNotice = matchedAffected?.deprecation_notice ?? detailModel.lifecycle?.deprecation_notice
        const detailNoticeUrl = matchedAffected?.notice_url ?? detailModel.lifecycle?.notice_url
        const detailReplacementId = matchedAffected?.replacement_canonical_id ?? detailModel.lifecycle?.replacement_canonical_id
        const detailReplacementName = matchedAffected?.replacement_display_name
          ?? detailModel.lifecycle?.replacement_display_name
          ?? (detailReplacementId ? catalog.models.find(m => m.canonical_id === detailReplacementId)?.display_name : undefined)
          ?? detailReplacementId
        const detailCanMigrate = Boolean(
          detailReplacementId && (matchedAffected ? matchedAffected.can_auto_migrate : true),
        )

        return (
          <div
            className="arkme-model-hub-modal-backdrop"
            onClick={event => {
              if (event.target === event.currentTarget && !busy && !identifying) setDetailCanonicalId(undefined)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={detailModel.display_name}
              className="arkme-model-hub-modal"
              data-model-detail-modal={detailModel.canonical_id}
              onKeyDown={event => {
                if (event.key === 'Escape' && !busy && !identifying) {
                  event.stopPropagation()
                  setDetailCanonicalId(undefined)
                }
              }}
            >
              <div className="arkme-model-hub-modal-head">
                <div>
                  <div className="arkme-model-hub-card-title-row">
                    <h3>{detailModel.display_name}</h3>
                    {detailIsNew && (
                      <span className="arkme-model-hub-status-pill new" data-detail-badge-new="">NEW</span>
                    )}
                    {detailDeprecationBadge && (
                      <span className="arkme-model-hub-status-pill deprecation" data-detail-badge-deprecation="">
                        {detailDeprecationBadge}
                      </span>
                    )}
                  </div>
                  {detailModel.summary && <p className="arkme-model-hub-modal-hint" style={{ marginBottom: 0 }}>{detailModel.summary}</p>}
                </div>
                <button
                  type="button"
                  aria-label={tr('关闭')}
                  disabled={busy || identifying}
                  onClick={() => setDetailCanonicalId(undefined)}
                >
                  ×
                </button>
              </div>

              {detailDeprecationBadge && (
                <div className="arkme-model-hub-detail-banner deprecation" data-detail-deprecation="">
                  <strong>
                    {detailDeprecationStatus === 'retired'
                      ? tr('该模型已停止服务（已下架）')
                      : tr('模型下架提醒 · {v0}', { v0: detailDeprecationBadge })}
                  </strong>
                  <span>
                    {detailDeprecationNotice
                      || (detailReplacementName
                        ? tr('建议尽快迁移至新一代模型 {v0}。', { v0: detailReplacementName })
                        : tr('请尽快切换至其他可用模型以免影响使用。'))}
                    {detailNoticeUrl && (
                      <a href={detailNoticeUrl} target="_blank" rel="noopener noreferrer">
                        {tr('官方公告 ↗')}
                      </a>
                    )}
                  </span>
                  {detailReplacementId && (
                    <div className="arkme-model-hub-deprecation-actions" style={{ marginTop: 6 }}>
                      {detailCanMigrate ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          data-detail-migrate-to={detailReplacementId}
                          onClick={() => handleApplyMigration(
                            detailModel.canonical_id,
                            detailReplacementId,
                            detailModel.display_name,
                            detailReplacementName,
                            next => {
                              if (next.models.some(m => m.canonical_id === detailReplacementId)) {
                                setDetailCanonicalId(detailReplacementId)
                              } else {
                                setDetailCanonicalId(undefined)
                              }
                            },
                          )}
                        >
                          {tr('一键迁移至 {v0}', { v0: detailReplacementName || detailReplacementId })}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openModelDetailByCanonicalId(detailReplacementId)}
                        >
                          {tr('查看替代模型 {v0}', { v0: detailReplacementName || detailReplacementId })}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {detailScenes.length > 0 && (
                <div className="arkme-model-hub-detail-scenes" data-detail-used-by-scenes="">
                  <strong>{tr('平台实际使用场景')}</strong>
                  <div className="arkme-model-hub-detail-scene-list">
                    {detailScenes.map(scene => (
                      <span key={scene} className="arkme-model-hub-detail-scene-chip">{scene}</span>
                    ))}
                  </div>
                </div>
              )}

              <div className={`arkme-model-hub-detail-banner${hasOfficial ? ' official' : ''}`}>
                <strong>{officialBanner.headline}</strong>
                <span>{officialBanner.subtitle}</span>
              </div>

              {unlockBanner && (
                <div className="arkme-model-hub-unlock-banner" role="status" data-unlock-celebration="">
                  <strong>{tr('已识别并绑定「{v0}」API Key！', { v0: unlockBanner.platformName })}</strong>
                  <span>
                    {unlockBanner.otherModelNames.length > 0
                      ? tr('同时为你点亮了模型广场中的另外 {v0} 个模型：{v1}', {
                        v0: unlockBanner.otherModelNames.length,
                        v1: unlockBanner.otherModelNames.slice(0, 6).join('、')
                          + (unlockBanner.otherModelNames.length > 6 ? tr(' 等共 {v0} 个模型', { v0: unlockBanner.totalUnlocked }) : ''),
                      })
                      : tr('该渠道已加入下方可用渠道列表，可立即调用或调整扣减顺序。')}
                  </span>
                </div>
              )}

              {visibleChannels.length > 0 && (
                <>
                  <div className="arkme-model-hub-section-title" style={{ marginTop: 10 }}>
                    <h3>
                      {executableChannels.length >= 2
                        ? tr('可用渠道与扣减顺序（按 1 → {v0} 优先使用）', { v0: executableChannels.length })
                        : isReadOnly
                          ? tr('运行方式与渠道归属')
                          : tr('当前可用渠道')}
                    </h3>
                  </div>
                  <div className="arkme-model-hub-priority-list">
                    {visibleChannels.map(ch => {
                      const isExec = !isReadOnly && modelHubChannelIsExecutable(ch)
                      const execIdx = isExec ? executableChannels.findIndex(c => c.route === ch.route) : -1
                      const rowKey = ch.route || `${ch.platform}:${ch.upstream_model}:${ch.billing_source}`
                      const chLabel = channelDisplayLabel(ch, catalog.platforms)
                      const isOnDeviceChannel = ch.billing_source === 'on_device'
                      const builtinTag = isOnDeviceChannel ? tr('端侧本地') : tr('平台内置')
                      const showBuiltinTag = !isExec
                        && (isReadOnly || ch.read_only)
                        && !chLabel.includes(builtinTag)
                        && !(isOnDeviceChannel && chLabel.includes(tr('端侧')))
                      return (
                        <div key={rowKey} className="arkme-model-hub-priority-row" data-channel-route={ch.route}>
                          <span className={`arkme-model-hub-priority-rank${execIdx === 0 ? ' first' : ''}`}>
                            {execIdx >= 0 ? execIdx + 1 : '•'}
                          </span>
                          <div className="arkme-model-hub-priority-info">
                            <strong>
                              {chLabel}
                              {execIdx === 0 && (
                                <span className="arkme-model-hub-status-pill official">{tr('首选扣减')}</span>
                              )}
                              {showBuiltinTag && (
                                <span className="arkme-model-hub-status-pill builtin">
                                  {builtinTag}
                                </span>
                              )}
                            </strong>
                            <small>{channelSubtitle(ch, catalog.platforms)}</small>
                          </div>
                          {!isReadOnly && executableChannels.length >= 2 && execIdx > 0 && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handlePromoteChannelToFirst(detailModel, ch.route)}
                            >
                              {tr('设为首选')}
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </>
              )}

              {isReadOnly ? (
                <div className="arkme-model-hub-readonly-note" data-detail-readonly-note="">
                  <strong>{tr('由系统自动调度，无需手动配置 API Key')}</strong>
                  <span>{tr('该模型属于平台内置或端侧能力，会在上述业务场景中自动运行，暂不支持替换为自有 API Key 或绑定为自定义对话槽位。')}</span>
                </div>
              ) : (
                <form className="arkme-model-hub-smart-key-box" onSubmit={event => void handleSmartIdentifyAndBind(event, detailModel)}>
                  <strong>{tr('输入我的 API Key（自动识别平台）')}</strong>
                  <small className="arkme-model-hub-card-vendor">
                    {tr('粘贴阿里云百炼、火山方舟、腾讯云 TokenHub、美团 LongCat、小米 MiMo 或其他模型官网 Key，系统将自动识别归属平台并一并提示同平台已解锁模型。')}
                  </small>
                  <div className="arkme-model-hub-smart-key-row">
                    <input
                      type="password"
                      autoComplete="new-password"
                      aria-label={tr('粘贴 API Key')}
                      placeholder={tr('粘贴 API Key（自动识别云厂商或模型官网）')}
                      disabled={busy || identifying}
                      value={smartApiKey}
                      onChange={event => setSmartApiKey(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="primary"
                      disabled={!smartApiKey.trim() || busy || identifying}
                    >
                      {identifying ? tr('识别中…') : tr('自动识别并绑定')}
                    </button>
                  </div>
                  {identifyError && (
                    <p className="arkme-model-hub-media-error" role="alert">{identifyError}</p>
                  )}

                  <details
                    className="arkme-model-hub-advanced"
                    style={{ marginTop: 2 }}
                    open={showManualFallback}
                    onToggle={event => setShowManualFallback(event.currentTarget.open)}
                  >
                    <summary>{tr('需要指定地域、业务空间或中转接口？点此手动选择')}</summary>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {unconfiguredPlatforms.map(platform => (
                        <button
                          key={platform.platform}
                          type="button"
                          onClick={() => { setDetailCanonicalId(undefined); openPlatformModal(platform) }}
                        >
                          {tr('手动配置「{v0}」API Key', { v0: platform.display_name })}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => { setDetailCanonicalId(undefined); openCustomModelModal(undefined, detailModel.canonical_id) }}
                      >
                        {tr('使用自定义 OpenAI 兼容接口（中转站 / 私有部署）')}
                      </button>
                    </div>
                  </details>
                </form>
              )}

              <div className="arkme-model-hub-modal-actions">
                {!isReadOnly && targetSlot && topRoute && (
                  <button
                    type="button"
                    disabled={busy || catalog.preferences.capability_slots[targetSlot.key] === topRoute}
                    onClick={() => handleSetSlotDefault(targetSlot, topRoute, detailModel.display_name)}
                  >
                    {catalog.preferences.capability_slots[targetSlot.key] === topRoute
                      ? tr('已是「{v0}」默认', { v0: targetSlot.label })
                      : tr('设为「{v0}」默认', { v0: targetSlot.label })}
                  </button>
                )}
                <div className="arkme-model-hub-modal-actions-right">
                  <button type="button" disabled={busy || identifying} onClick={() => setDetailCanonicalId(undefined)}>
                    {tr('完成')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* 4. Top-Right "··· -> 平台与厂商密钥" Management Modal */}
      {catalog && platformsListOpen && !platformDraft && (() => {
        const aggregatorPlatforms = catalog.platforms.filter(p => p.group !== 'vendor_direct')
        const vendorDirectPlatforms = catalog.platforms.filter(p => p.group === 'vendor_direct')
        const renderPlatformRow = (platform: ModelHubPlatform) => {
          const isConnected = platform.connected && platform.enabled
          const isPaused = platform.connected && !platform.enabled
          const activeRegion = platform.region || platform.default_region
          const regionLabel = activeRegion ? modelHubPlatformRegionLabel(platform.platform, activeRegion) : ''
          return (
            <div key={platform.platform} className="arkme-model-hub-list-row" data-platform={platform.platform}>
              <div className="arkme-model-hub-list-row-info">
                <strong>
                  {platform.display_name}
                  <span className={`arkme-model-hub-platform-badge${isConnected ? ' connected' : isPaused ? ' paused' : ''}`}>
                    <span className="arkme-model-hub-dot" aria-hidden />
                    {isConnected ? tr('已连接') : isPaused ? tr('已停用') : tr('未配置')}
                  </span>
                </strong>
                <small>
                  {platform.connected
                    ? [
                      tr('已解锁 {v0} 个模型', { v0: platform.unlocked_model_count }),
                      regionLabel,
                      platform.key_fingerprint,
                    ].filter(Boolean).join(' · ')
                    : (platform.setup_hint || tr('填写 API Key 一键解锁该平台全部模型'))}
                </small>
              </div>
              <div className="arkme-model-hub-list-row-actions">
                <button
                  type="button"
                  className={platform.connected ? undefined : 'primary'}
                  disabled={busy}
                  onClick={() => openPlatformModal(platform)}
                >
                  {platform.connected ? tr('管理 Key') : tr('去配置')}
                </button>
              </div>
            </div>
          )
        }

        return (
          <div
            className="arkme-model-hub-modal-backdrop"
            onClick={event => {
              if (event.target === event.currentTarget && !busy) setPlatformsListOpen(false)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={tr('平台与厂商密钥')}
              className="arkme-model-hub-modal"
              data-platforms-list-modal=""
              onKeyDown={event => {
                if (event.key === 'Escape' && !busy) {
                  event.stopPropagation()
                  setPlatformsListOpen(false)
                }
              }}
            >
              <div className="arkme-model-hub-modal-head">
                <h3>{tr('平台与厂商密钥')}</h3>
                <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={() => setPlatformsListOpen(false)}>×</button>
              </div>
              <p className="arkme-model-hub-modal-hint">
                {tr('填入 1 把聚合云平台或模型官网 API Key，即可一次性解锁该平台在模型广场中的全部模型，并作为自有 Key 渠道参与扣减排序。')}
              </p>

              {aggregatorPlatforms.length > 0 && (
                <section className="arkme-model-hub-platform-group" data-platform-group="aggregator">
                  <h4 className="arkme-model-hub-platform-group-title">{tr('聚合云平台')}</h4>
                  <div className="arkme-model-hub-list-rows">
                    {aggregatorPlatforms.map(renderPlatformRow)}
                  </div>
                </section>
              )}

              {vendorDirectPlatforms.length > 0 && (
                <section className="arkme-model-hub-platform-group" data-platform-group="vendor_direct">
                  <h4 className="arkme-model-hub-platform-group-title">{tr('模型官网直连')}</h4>
                  <div className="arkme-model-hub-list-rows">
                    {vendorDirectPlatforms.map(renderPlatformRow)}
                  </div>
                </section>
              )}

              <div className="arkme-model-hub-modal-actions">
                <div className="arkme-model-hub-modal-actions-right">
                  <button type="button" onClick={() => setPlatformsListOpen(false)}>{tr('完成')}</button>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* 5. Top-Right "··· -> 自定义模型" Management Modal */}
      {catalog && customModelsListOpen && !customDraft && (
        <div
          className="arkme-model-hub-modal-backdrop"
          onClick={event => {
            if (event.target === event.currentTarget && !busy) setCustomModelsListOpen(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr('自定义模型')}
            className="arkme-model-hub-modal"
            style={{ width: 'min(640px, 100%)' }}
            data-custom-models-list-modal=""
            onKeyDown={event => {
              if (event.key === 'Escape' && !busy) {
                event.stopPropagation()
                setCustomModelsListOpen(false)
              }
            }}
          >
            <div className="arkme-model-hub-modal-head">
              <h3>{tr('自定义模型')}</h3>
              <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={() => setCustomModelsListOpen(false)}>×</button>
            </div>
            <p className="arkme-model-hub-modal-hint">
              {tr('管理模型官网直连 Key、私有 OpenAI 兼容接口（中转站 / 自建部署）或新发布的云平台模型 ID。')}
            </p>

            <div className="arkme-model-hub-section-title" style={{ marginTop: 4 }}>
              <h3>{tr('模型广场自定义模型（{v0}）', { v0: catalog.custom_models.length })}</h3>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => openCustomModelModal()}
              >
                {tr('+ 添加自定义模型 / 兼容接口')}
              </button>
            </div>

            {catalog.custom_models.length === 0 ? (
              <div className="arkme-model-hub-empty" style={{ padding: '14px 12px', marginBottom: 12 }}>
                <p style={{ margin: 0 }}>{tr('暂未添加自定义模型；也可以直接在「模型广场」点进任意模型粘贴 API Key 自动识别。')}</p>
              </div>
            ) : (
              <div className="arkme-model-hub-list-rows">
                {catalog.custom_models.map(custom => {
                  const targetSlot = modelHubSlotForCustomModel(custom, slots)
                  const isDefaultForSlot = Boolean(
                    targetSlot && catalog.preferences.capability_slots[targetSlot.key] === custom.route,
                  )
                  return (
                    <div key={custom.uid} className="arkme-model-hub-list-row" data-custom-model-uid={custom.uid}>
                      <div className="arkme-model-hub-list-row-info">
                        <strong>
                          {custom.name}
                          <span className={`arkme-model-hub-status-pill ${custom.available && !custom.disabled ? 'ready' : 'locked'}`}>
                            {custom.disabled ? tr('已停用') : custom.available ? tr('已就绪') : tr('待配置')}
                          </span>
                        </strong>
                        <small>
                          {[platformShortName(custom.platform, catalog.platforms), custom.upstream_model, custom.driver, custom.key_fingerprint]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </div>
                      <div className="arkme-model-hub-list-row-actions">
                        {custom.available && !custom.disabled && targetSlot && !isDefaultForSlot && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSetSlotDefault(targetSlot, custom.route, custom.name)}
                          >
                            {tr('设为默认')}
                          </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => openCustomModelModal(custom)}>
                          {tr('编辑')}
                        </button>
                        <button type="button" className="danger" disabled={busy} onClick={() => handleDeleteCustomModel(custom)}>
                          {tr('删除')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {extraCustomContent && (
              <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--hub-border)' }}>
                {extraCustomContent}
              </div>
            )}

            <div className="arkme-model-hub-modal-actions">
              <div className="arkme-model-hub-modal-actions-right">
                <button type="button" onClick={() => setCustomModelsListOpen(false)}>{tr('完成')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 6. Platform API Key Editor Modal */}
      {platformDraft && (
        <div
          className="arkme-model-hub-modal-backdrop"
          onClick={event => {
            if (event.target === event.currentTarget && !busy) {
              setPlatformDraft(undefined)
              setTestResult(undefined)
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr('配置 {v0} API Key', { v0: platformDraft.platform.display_name })}
            className="arkme-model-hub-modal"
            onKeyDown={event => {
              if (event.key === 'Escape' && !busy) {
                event.stopPropagation()
                setPlatformDraft(undefined)
                setTestResult(undefined)
              }
            }}
          >
            <div className="arkme-model-hub-modal-head">
              <h3>{platformDraft.platform.display_name}</h3>
              <button
                type="button"
                aria-label={tr('关闭')}
                disabled={busy}
                onClick={() => { setPlatformDraft(undefined); setTestResult(undefined) }}
              >
                ×
              </button>
            </div>
            <p className="arkme-model-hub-modal-hint">
              {platformDraft.platform.setup_hint}
              {platformDraft.platform.docs_url && (
                <a href={platformDraft.platform.docs_url} target="_blank" rel="noopener noreferrer">
                  {tr('获取 Key 文档 ↗')}
                </a>
              )}
            </p>
            <form onSubmit={handleSavePlatform}>
              <div className="arkme-model-hub-form-grid">
                <label className="wide">
                  <span>API Key</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    disabled={busy}
                    required={!platformDraft.platform.connected}
                    placeholder={platformDraft.platform.connected
                      ? tr('已保存（{v0}），留空则保持原 Key 不变', { v0: platformDraft.platform.key_fingerprint ?? '已加密' })
                      : tr('粘贴平台 API Key')}
                    value={platformDraft.apiKey}
                    onChange={event => {
                      const nextApiKey = event.target.value
                      const inferred = inferModelHubPlatformRegionFromKey(platformDraft.platform.platform, nextApiKey)
                      if (inferred && platformDraft.platform.regions.includes(inferred)) {
                        setPlatformDraft({
                          ...platformDraft,
                          apiKey: nextApiKey,
                          region: inferred,
                          inferredRegionHint: tr('已根据密钥前缀自动选择：{v0}', {
                            v0: modelHubPlatformRegionLabel(platformDraft.platform.platform, inferred),
                          }),
                        })
                      } else {
                        const { inferredRegionHint: _removed, ...rest } = platformDraft
                        setPlatformDraft({ ...rest, apiKey: nextApiKey })
                      }
                    }}
                  />
                </label>
                {platformDraft.platform.regions.length > 0 && (
                  <label className={platformDraft.platform.supports_workspace ? undefined : 'wide'}>
                    <span>
                      {platformDraft.platform.platform === 'xiaomi-mimo'
                        ? tr('计费线路 / Region')
                        : tr('地域 Region')}
                    </span>
                    <select
                      aria-label={platformDraft.platform.platform === 'xiaomi-mimo' ? tr('计费线路 / Region') : tr('地域 Region')}
                      disabled={busy}
                      value={platformDraft.region}
                      onChange={event => {
                        const { inferredRegionHint: _removed, ...rest } = platformDraft
                        setPlatformDraft({ ...rest, region: event.target.value })
                      }}
                    >
                      {platformDraft.platform.regions.map(region => (
                        <option key={region} value={region}>
                          {modelHubPlatformRegionLabel(platformDraft.platform.platform, region)}
                        </option>
                      ))}
                    </select>
                    {platformDraft.inferredRegionHint && (
                      <small className="arkme-model-hub-region-inferred" data-inferred-region-hint="">
                        {platformDraft.inferredRegionHint}
                      </small>
                    )}
                  </label>
                )}
                {platformDraft.platform.supports_workspace && (
                  <label>
                    <span>{tr('业务空间 ID（可选）')}</span>
                    <input
                      type="text"
                      disabled={busy}
                      placeholder={tr('百炼 Workspace ID（留空使用默认空间）')}
                      value={platformDraft.workspaceId}
                      onChange={event => setPlatformDraft({ ...platformDraft, workspaceId: event.target.value })}
                    />
                  </label>
                )}
                {platformDraft.platform.connected && (
                  <label className="wide arkme-model-hub-checkbox-row">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={platformDraft.enabled}
                      onChange={event => setPlatformDraft({ ...platformDraft, enabled: event.target.checked })}
                    />
                    <span>{tr('启用此平台通道')}</span>
                  </label>
                )}
              </div>

              {testResult && (
                <div className={`arkme-model-hub-test-result ${testResult.reachable ? 'ok' : 'fail'}`} role="status">
                  <strong>{testResult.reachable ? tr('连接成功') : tr('连接失败')}</strong>
                  {testResult.latency_ms > 0 && ` · ${testResult.latency_ms} ms`}
                  {typeof testResult.models_detected === 'number' && testResult.models_detected > 0
                    && ` · ${tr('检测到 {v0} 个模型', { v0: testResult.models_detected })}`}
                  {testResult.status_code ? ` (HTTP ${testResult.status_code})` : ''}
                  {testResult.message ? ` — ${testResult.message}` : ''}
                </div>
              )}

              <div className="arkme-model-hub-modal-actions">
                {platformDraft.platform.connected && (
                  <button type="button" className="danger" disabled={busy} onClick={handleDeletePlatform}>
                    {tr('移除 Key')}
                  </button>
                )}
                <div className="arkme-model-hub-modal-actions-right">
                  <button
                    type="button"
                    disabled={busy || testingPlatform || (!platformDraft.platform.connected && !platformDraft.apiKey.trim())}
                    onClick={() => void handleTestPlatform()}
                  >
                    {testingPlatform ? tr('测试中…') : tr('测试连接')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { setPlatformDraft(undefined); setTestResult(undefined) }}
                  >
                    {tr('取消')}
                  </button>
                  <button type="submit" className="primary" disabled={busy}>
                    {busy ? tr('保存中…') : tr('保存')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7. Custom Model / New Model ID Editor Modal */}
      {customDraft && (
        <div
          className="arkme-model-hub-modal-backdrop"
          onClick={event => {
            if (event.target === event.currentTarget && !busy) setCustomDraft(undefined)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr(customDraft.uid ? '编辑自定义模型' : '手动添加新模型 ID / 自定义兼容媒体')}
            className="arkme-model-hub-modal"
            onKeyDown={event => {
              if (event.key === 'Escape' && !busy) {
                event.stopPropagation()
                setCustomDraft(undefined)
              }
            }}
          >
            <div className="arkme-model-hub-modal-head">
              <h3>{tr(customDraft.uid ? '编辑自定义模型' : '手动添加新模型 ID / 自定义兼容媒体')}</h3>
              <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={() => setCustomDraft(undefined)}>×</button>
            </div>
            <p className="arkme-model-hub-modal-hint">
              {tr('绑定已接入平台的新发布模型 ID（可留空 API Key 复用平台密钥），或接入任意 OpenAI / 异步 HTTP 兼容媒体服务。')}
            </p>
            <form onSubmit={handleSaveCustomModel}>
              <div className="arkme-model-hub-form-grid">
                <label>
                  <span>{tr('显示名称')}</span>
                  <input
                    required
                    maxLength={120}
                    disabled={busy}
                    placeholder={tr('例如：Seedance Pro / 新版旗舰')}
                    value={customDraft.name}
                    onChange={event => setCustomDraft({ ...customDraft, name: event.target.value })}
                  />
                </label>
                <label>
                  <span>{tr('模型分类')}</span>
                  <select
                    disabled={busy}
                    value={customDraft.category}
                    onChange={event => {
                      const nextCategory = event.target.value
                      setCustomDraft({
                        ...customDraft,
                        category: nextCategory,
                        driver: defaultDriverForCategoryPlatform(nextCategory, customDraft.platform),
                      })
                    }}
                  >
                    {categories.filter(cat => cat.key !== 'system_infra').map(cat => (
                      <option key={cat.key} value={cat.key}>{tr(cat.label)}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{tr('归属平台')}</span>
                  <select
                    disabled={busy}
                    value={customDraft.platform}
                    onChange={event => {
                      const nextPlatform = event.target.value
                      setCustomDraft({
                        ...customDraft,
                        platform: nextPlatform,
                        driver: defaultDriverForCategoryPlatform(customDraft.category, nextPlatform),
                      })
                    }}
                  >
                    {(catalog?.platforms ?? []).map(p => (
                      <option key={p.platform} value={p.platform}>{p.display_name}</option>
                    ))}
                    <option value={MODEL_HUB_CUSTOM_PLATFORM}>{tr('自定义 OpenAI 兼容端点')}</option>
                  </select>
                </label>
                <label>
                  <span>{tr('接口驱动')}</span>
                  <select
                    disabled={busy}
                    value={customDraft.driver}
                    onChange={event => setCustomDraft({ ...customDraft, driver: event.target.value })}
                  >
                    {DRIVER_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
                    ))}
                  </select>
                </label>
                <label className="wide">
                  <span>{tr('上游模型 ID')}</span>
                  <input
                    required
                    maxLength={256}
                    disabled={busy}
                    placeholder="upstream-model-id"
                    value={customDraft.upstreamModel}
                    onChange={event => setCustomDraft({ ...customDraft, upstreamModel: event.target.value })}
                  />
                </label>
                <label className="wide">
                  <span>{tr('Base URL（自定义端点必填，内置平台可留空）')}</span>
                  <input
                    type="url"
                    disabled={busy}
                    required={customDraft.platform === MODEL_HUB_CUSTOM_PLATFORM}
                    placeholder="https://api.example.com/v1"
                    value={customDraft.baseUrl}
                    onChange={event => setCustomDraft({ ...customDraft, baseUrl: event.target.value })}
                  />
                </label>
                <label className="wide">
                  <span>{tr('独立 API Key（可选，留空则复用所属平台 Key）')}</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    disabled={busy}
                    placeholder={tr('留空自动复用已连接平台 Key')}
                    value={customDraft.apiKey}
                    onChange={event => setCustomDraft({ ...customDraft, apiKey: event.target.value })}
                  />
                </label>
                <label className="wide">
                  <span>{tr('能力标签（逗号分隔，可选）')}</span>
                  <input
                    type="text"
                    disabled={busy}
                    placeholder="vision, tts, fast"
                    value={customDraft.capabilityTags}
                    onChange={event => setCustomDraft({ ...customDraft, capabilityTags: event.target.value })}
                  />
                </label>
              </div>

              <details className="arkme-model-hub-advanced">
                <summary>{tr('高级异步媒体路径设置（可选）')}</summary>
                <div className="arkme-model-hub-form-grid">
                  <label>
                    <span>{tr('提交路径 submit_path')}</span>
                    <input
                      type="text"
                      disabled={busy}
                      placeholder="/v1/tasks/submit"
                      value={customDraft.submitPath}
                      onChange={event => setCustomDraft({ ...customDraft, submitPath: event.target.value })}
                    />
                  </label>
                  <label>
                    <span>{tr('轮询路径 poll_path')}</span>
                    <input
                      type="text"
                      disabled={busy}
                      placeholder="/v1/tasks/{task_id}"
                      value={customDraft.pollPath}
                      onChange={event => setCustomDraft({ ...customDraft, pollPath: event.target.value })}
                    />
                  </label>
                  <label className="wide">
                    <span>{tr('Payload Profile')}</span>
                    <input
                      type="text"
                      disabled={busy}
                      placeholder="default"
                      value={customDraft.payloadProfile}
                      onChange={event => setCustomDraft({ ...customDraft, payloadProfile: event.target.value })}
                    />
                  </label>
                </div>
              </details>

              <div className="arkme-model-hub-modal-actions">
                <div className="arkme-model-hub-modal-actions-right">
                  <button type="button" disabled={busy} onClick={() => setCustomDraft(undefined)}>
                    {tr('取消')}
                  </button>
                  <button type="submit" className="primary" disabled={busy}>
                    {busy ? tr('保存中…') : tr('保存自定义模型')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 8. Quick-Try Media Playground Modal */}
      {quickTry && (
        <div
          className="arkme-model-hub-modal-backdrop"
          onClick={event => {
            if (event.target === event.currentTarget && !quickTry.submitting) setQuickTry(undefined)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr('快速试用 {v0}', { v0: quickTry.modelName })}
            className="arkme-model-hub-modal"
            data-quick-try-modal=""
            onKeyDown={event => {
              if (event.key === 'Escape' && !quickTry.submitting) {
                event.stopPropagation()
                setQuickTry(undefined)
              }
            }}
          >
            <div className="arkme-model-hub-modal-head">
              <h3>{tr('快速试用 · {v0}', { v0: quickTry.modelName })}</h3>
              <button
                type="button"
                aria-label={tr('关闭')}
                disabled={quickTry.submitting}
                onClick={() => setQuickTry(undefined)}
              >
                ×
              </button>
            </div>
            <p className="arkme-model-hub-modal-hint">
              {tr('使用当前路由 {v0} 直接发起测试生成，结果将实时展示在下方。', { v0: quickTry.route })}
            </p>
            <form
              onSubmit={event => {
                event.preventDefault()
                void executeQuickTry(false)
              }}
            >
              <div className="arkme-model-hub-form-grid">
                {quickTry.action === 'transcribe_audio' ? (
                  <>
                    <label className="wide">
                      <span>{tr('音频链接或素材引用')}</span>
                      <input
                        type="text"
                        required
                        disabled={quickTry.submitting}
                        placeholder="https://example.com/sample.mp3"
                        value={quickTry.audioAsset}
                        onChange={event => setQuickTry({ ...quickTry, audioAsset: event.target.value })}
                      />
                    </label>
                    <label className="wide">
                      <span>{tr('转写提示词（可选）')}</span>
                      <input
                        type="text"
                        disabled={quickTry.submitting}
                        placeholder={tr('专有名词或上下文提示')}
                        value={quickTry.prompt}
                        onChange={event => setQuickTry({ ...quickTry, prompt: event.target.value })}
                      />
                    </label>
                  </>
                ) : (
                  <label className="wide">
                    <span>
                      {quickTry.action === 'synthesize_speech'
                        ? tr('朗读文本')
                        : tr('生成提示词 Prompt')}
                    </span>
                    <textarea
                      required
                      disabled={quickTry.submitting}
                      placeholder={
                        quickTry.action === 'generate_video'
                          ? tr('例如：航拍晨雾中的雪山日出，镜头缓慢推进')
                          : quickTry.action === 'generate_music'
                            ? tr('例如：温暖治愈的吉他民谣，轻柔女声')
                            : quickTry.action === 'synthesize_speech'
                              ? tr('例如：你好，欢迎使用即我模型广场。')
                              : tr('例如：赛博朋克雨夜东京街头，电影光影')
                      }
                      value={quickTry.prompt}
                      onChange={event => setQuickTry({ ...quickTry, prompt: event.target.value })}
                    />
                  </label>
                )}

                {(quickTry.action === 'generate_image' || quickTry.action === 'generate_video') && (
                  <label className={quickTry.action === 'generate_image' ? 'wide' : undefined}>
                    <span>{tr('画面比例')}</span>
                    <select
                      aria-label={tr('画面比例')}
                      disabled={quickTry.submitting}
                      value={quickTry.aspectRatio}
                      onChange={event => setQuickTry({ ...quickTry, aspectRatio: event.target.value })}
                    >
                      <option value="16:9">16:9</option>
                      <option value="9:16">9:16</option>
                      <option value="1:1">1:1</option>
                      <option value="4:3">4:3</option>
                      <option value="3:4">3:4</option>
                    </select>
                  </label>
                )}

                {quickTry.action === 'generate_video' && (
                  <label>
                    <span>{tr('视频时长')}</span>
                    <select
                      aria-label={tr('视频时长')}
                      disabled={quickTry.submitting}
                      value={String(quickTry.durationSec)}
                      onChange={event => setQuickTry({ ...quickTry, durationSec: Number(event.target.value) })}
                    >
                      <option value="5">{tr('5 秒')}</option>
                      <option value="10">{tr('10 秒')}</option>
                    </select>
                  </label>
                )}

                {quickTry.action === 'generate_music' && (
                  <>
                    <label className="wide arkme-model-hub-checkbox-row">
                      <input
                        type="checkbox"
                        disabled={quickTry.submitting}
                        checked={quickTry.instrumental}
                        onChange={event => setQuickTry({ ...quickTry, instrumental: event.target.checked })}
                      />
                      <span>{tr('纯音乐（无人声）')}</span>
                    </label>
                    {!quickTry.instrumental && (
                      <label className="wide">
                        <span>{tr('歌词（可选）')}</span>
                        <textarea
                          disabled={quickTry.submitting}
                          placeholder={tr('留空则由模型自动作词')}
                          value={quickTry.lyrics}
                          onChange={event => setQuickTry({ ...quickTry, lyrics: event.target.value })}
                        />
                      </label>
                    )}
                  </>
                )}

                {quickTry.action === 'synthesize_speech' && (
                  <label className="wide">
                    <span>{tr('音色 ID（可选）')}</span>
                    <input
                      type="text"
                      disabled={quickTry.submitting}
                      placeholder={tr('留空使用平台默认音色')}
                      value={quickTry.voiceId}
                      onChange={event => setQuickTry({ ...quickTry, voiceId: event.target.value })}
                    />
                  </label>
                )}
              </div>

              {quickTry.error && (
                <div className="arkme-model-hub-notice error" role="alert">
                  <p>{quickTry.error}</p>
                </div>
              )}

              <div className="arkme-model-hub-modal-actions">
                <div className="arkme-model-hub-modal-actions-right">
                  <button type="button" disabled={quickTry.submitting} onClick={() => setQuickTry(undefined)}>
                    {tr('关闭')}
                  </button>
                  <button type="submit" className="primary" disabled={quickTry.submitting}>
                    {quickTry.submitting ? tr('提交中…') : tr('开始生成')}
                  </button>
                </div>
              </div>
            </form>

            {quickTry.response && (() => {
              const expectedSessionId = quickTry.sessionId
              const expectedJobUid = quickTry.response.job?.job_uid
              return (
                <ModelHubMediaCard
                  key={expectedSessionId}
                  scope={scope}
                  response={quickTry.response}
                  modelLabel={quickTry.modelName}
                  {...(quickTry.billingSource ? { billingSource: quickTry.billingSource } : {})}
                  busy={quickTry.submitting}
                  injectStyles={false}
                  onUpdate={next => setQuickTry(prev => {
                    if (!prev || prev.sessionId !== expectedSessionId) return prev
                    const currentJobUid = prev.response?.job?.job_uid
                    const nextJobUid = next.job?.job_uid
                    if (expectedJobUid && currentJobUid && currentJobUid !== expectedJobUid) return prev
                    if (expectedJobUid && nextJobUid && nextJobUid !== expectedJobUid) return prev
                    return { ...prev, response: next }
                  })}
                  onConfirm={() => void executeQuickTry(true)}
                  onCancelConfirmation={() => setQuickTry(prev => {
                    if (!prev || prev.sessionId !== expectedSessionId) return prev
                    const { response: _removed, ...rest } = prev
                    return rest
                  })}
                  onConfigurePlatform={openPlatformByHint}
                />
              )
            })()}
          </div>
        </div>
      )}
    </div>
  )
}
