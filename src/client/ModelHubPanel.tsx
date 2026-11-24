import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  MODEL_HUB_CUSTOM_PLATFORM,
  MODEL_HUB_DEFAULT_CATEGORIES,
  MODEL_HUB_DEFAULT_SLOTS,
  MODEL_HUB_PLATFORM_LABELS,
  defaultDriverForCategoryPlatform,
  modelHubCustomMatchesSlot,
  modelHubModelMatchesCategory,
  modelHubModelMatchesSlot,
  modelHubPlatformForSetup,
  modelHubPreferredRoute,
  modelHubSlotForCustomModel,
  modelHubSlotForModel,
  type CatalogQueryResponse,
  type ModelHubCategory,
  type ModelHubChannelView,
  type ModelHubCustomModel,
  type ModelHubCustomModelSaveRequest,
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

type AvailabilityFilter = 'all' | 'available' | 'official' | 'byok'

interface PlatformDraft {
  platform: ModelHubPlatform
  apiKey: string
  region: string
  workspaceId: string
  enabled: boolean
}

interface CustomModelDraft {
  uid: string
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

type QuickTryCategory = 'image_gen' | 'video_gen' | 'music_gen' | 'speech'

interface QuickTryDraft {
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

function channelDisplayLabel(channel: ModelHubChannelView, platforms: readonly ModelHubPlatform[]): string {
  if (channel.billing_source === 'official_points') {
    return channel.official_status === 'coming_soon' ? tr('即我官方（即将开放）') : tr('即我官方（积分）')
  }
  return platformShortName(channel.platform, platforms)
}

function channelStatusInfo(channel: ModelHubChannelView): { label: string; tone: 'ready' | 'soon' | 'needs-key' } {
  if (channel.billing_source === 'official_points') {
    if (channel.official_status === 'coming_soon' || !channel.official_points_enabled) {
      return { label: tr('即将开放'), tone: 'soon' }
    }
    return channel.available
      ? { label: tr('积分可用'), tone: 'ready' }
      : { label: tr('暂不可用'), tone: 'soon' }
  }
  return channel.available
    ? { label: tr('已就绪'), tone: 'ready' }
    : { label: tr('需填 Key'), tone: 'needs-key' }
}

function matchesFilter(model: ModelHubModel, filter: AvailabilityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'available') return model.available
  if (filter === 'official') {
    return model.channels_view.some(ch => ch.billing_source === 'official_points' || ch.official_points_enabled)
  }
  return model.channels_view.some(ch => ch.billing_source === 'user_platform_key')
}

function customMatchesFilter(custom: ModelHubCustomModel, filter: AvailabilityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'available') return custom.available && !custom.disabled
  if (filter === 'official') return false
  return true
}

function matchesSearch(model: ModelHubModel, query: string): boolean {
  if (!query) return true
  const haystack = [
    model.display_name,
    model.canonical_id,
    model.vendor,
    model.summary,
    ...model.capability_tags,
  ].join(' ').toLowerCase()
  return haystack.includes(query)
}

function customMatchesSearch(custom: ModelHubCustomModel, query: string): boolean {
  if (!query) return true
  const haystack = [
    custom.name,
    custom.upstream_model,
    custom.platform,
    custom.driver,
    ...(custom.capability_tags ?? []),
  ].join(' ').toLowerCase()
  return haystack.includes(query)
}

function emptyCustomDraft(category: string, platform = 'tencent-tokenhub'): CustomModelDraft {
  return {
    uid: '',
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

export function ModelHubPanel({ scope }: { scope: string }) {
  const [catalog, setCatalog] = useState<CatalogQueryResponse>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)

  const [activeCategory, setActiveCategory] = useState('text')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<AvailabilityFilter>('all')

  const [platformDraft, setPlatformDraft] = useState<PlatformDraft>()
  const [testingPlatform, setTestingPlatform] = useState(false)
  const [testResult, setTestResult] = useState<ModelHubPlatformTestResponse>()

  const [customDraft, setCustomDraft] = useState<CustomModelDraft>()
  const [quickTry, setQuickTry] = useState<QuickTryDraft>()

  const alive = useRef(true)
  const mutationController = useRef<AbortController>()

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
      | 'models.hub.preferences.save',
    input: Record<string, unknown>,
    successMessage: string,
    onSuccess?: (next: CatalogQueryResponse) => void,
  ) => {
    if (busy || mutationController.current) return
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
      if (controller.signal.aborted || !alive.current) return
      if (next.accountScope && next.accountScope !== scope) return
      arkoModelCache.invalidate(scope)
      setCatalog(next)
      setNotice(successMessage)
      setNoticeIsError(false)
      onSuccess?.(next)
    } catch (error) {
      if (!controller.signal.aborted && alive.current) {
        setNotice(errorMessage(error))
        setNoticeIsError(true)
      }
    } finally {
      if (mutationController.current === controller) mutationController.current = undefined
      if (!controller.signal.aborted && alive.current) setBusy(false)
    }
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

  const openCustomModelModal = (existing?: ModelHubCustomModel) => {
    setNotice('')
    setNoticeIsError(false)
    if (!existing) {
      setCustomDraft(emptyCustomDraft(activeCategory))
      return
    }
    setCustomDraft({
      uid: existing.uid,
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

  const openQuickTry = (options: {
    category: QuickTryCategory
    modelName: string
    route: string
    billingSource?: string
    platformHint?: string
    tags?: readonly string[]
  }) => {
    const action = quickTryActionFor(options.category, options.tags)
    setQuickTry({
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
    setQuickTry(prev => prev ? { ...prev, submitting: true, error: '' } : prev)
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
      setQuickTry(prev => prev ? { ...prev, submitting: false, error: '', response } : prev)
    } catch (error) {
      if (!alive.current) return
      setQuickTry(prev => prev ? { ...prev, submitting: false, error: errorMessage(error) } : prev)
    }
  }

  const quickTryJobUid = quickTry?.response?.job?.job_uid
  const quickTryStatus = quickTry?.response?.status
  const quickTryPending = quickTryStatus === 'running' || quickTryStatus === 'queued' || quickTryStatus === 'pending'

  useEffect(() => {
    if (!quickTryPending || !quickTryJobUid) return
    let cancelled = false
    const timer = setInterval(() => {
      void callArkme<ModelHubMediaJobsQueryResponse>('models.hub.media.jobs', {
        expectedAccountScope: scope,
        input: { job_uid: quickTryJobUid, refresh: true },
      }).then(res => {
        if (cancelled || !alive.current || !res.job) return
        const polledJob = res.job
        const nextStatus = polledJob.status
        setQuickTry(prev => prev && prev.response?.job?.job_uid === quickTryJobUid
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
  }, [scope, quickTryPending, quickTryJobUid])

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

  const savePreferencesPatch = (nextPrefs: ModelHubPreferences, messageText: string) => {
    if (!catalog) return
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
      {
        capability_slots: nextSlots,
        skip_byok_video_check: catalog.preferences.skip_byok_video_check,
      },
      modelDisplayName
        ? tr('已将「{v0}」设为「{v1}」默认模型', { v0: modelDisplayName, v1: slot.label })
        : tr('已更新「{v0}」默认模型设置', { v0: slot.label }),
    )
  }

  const handleToggleSkipVideoCheck = (checked: boolean) => {
    if (!catalog) return
    savePreferencesPatch(
      {
        capability_slots: { ...catalog.preferences.capability_slots },
        skip_byok_video_check: checked,
      },
      checked
        ? tr('已开启：自有 API 视频生成将不再弹窗确认')
        : tr('已关闭：自有 API 视频生成前将继续提示确认'),
    )
  }

  const normalizedQuery = search.trim().toLowerCase()

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!catalog) return counts
    for (const cat of categories) {
      const canonicalCount = catalog.models.filter(
        model => modelHubModelMatchesCategory(model, cat.key) && matchesFilter(model, filter) && matchesSearch(model, normalizedQuery),
      ).length
      const customCount = catalog.custom_models.filter(
        custom => custom.category === cat.key && customMatchesFilter(custom, filter) && customMatchesSearch(custom, normalizedQuery),
      ).length
      counts.set(cat.key, canonicalCount + customCount)
    }
    return counts
  }, [catalog, categories, filter, normalizedQuery])

  const visibleModels = useMemo(() => {
    if (!catalog) return []
    return catalog.models.filter(
      model => modelHubModelMatchesCategory(model, activeCategory) && matchesFilter(model, filter) && matchesSearch(model, normalizedQuery),
    )
  }, [catalog, activeCategory, filter, normalizedQuery])

  const visibleCustomModels = useMemo(() => {
    if (!catalog) return []
    return catalog.custom_models.filter(
      custom => custom.category === activeCategory && customMatchesFilter(custom, filter) && customMatchesSearch(custom, normalizedQuery),
    )
  }, [catalog, activeCategory, filter, normalizedQuery])

  const slotOptionsFor = (slot: ModelHubSlot): Array<{ route: string; label: string; disabled?: boolean }> => {
    if (!catalog) return []
    const options: Array<{ route: string; label: string; disabled?: boolean }> = []
    const seen = new Set<string>()
    for (const model of catalog.models) {
      if (!modelHubModelMatchesSlot(model, slot)) continue
      for (const ch of model.channels_view) {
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

  return (
    <div className="arkme-model-hub" data-arkme-model-hub="">
      <style>{css}</style>
      <div className="arkme-model-hub-header">
        <span className="arkme-model-hub-header-title">
          {tr('统一模型广场 · 填入平台 API Key 即可点亮全系对话与多模态能力，跨桌面端与 App 同步')}
        </span>
        <div className="arkme-model-hub-header-actions">
          <button type="button" disabled={busy || !catalog} onClick={() => openCustomModelModal()}>
            {tr('+ 手动添加新模型 ID / 自定义兼容媒体')}
          </button>
          <button type="button" disabled={loading || busy} onClick={() => void loadCatalog()}>
            {tr('刷新')}
          </button>
        </div>
      </div>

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

      {catalog && (
        <>
          {/* Top 3-Platform API Key Bar */}
          <div className="arkme-model-hub-section-title">
            <h3>{tr('平台 API Key 接入')}</h3>
            <span>{tr('只需填写一次平台 Key，自动点亮该平台全部模型')}</span>
          </div>
          <div className="arkme-model-hub-platforms" aria-label={tr('平台接入状态')}>
            {catalog.platforms.map(platform => {
              const isConnected = platform.connected && platform.enabled
              const isPaused = platform.connected && !platform.enabled
              return (
                <article
                  key={platform.platform}
                  className={`arkme-model-hub-platform-card${isConnected ? ' connected' : ''}`}
                  data-platform={platform.platform}
                >
                  <div className="arkme-model-hub-platform-top">
                    <div>
                      <div className="arkme-model-hub-platform-name">{platform.display_name}</div>
                      <div className="arkme-model-hub-platform-meta">
                        {isConnected
                          ? tr('已连接 · 已点亮 {v0} 个模型', { v0: platform.unlocked_model_count })
                          : isPaused
                            ? tr('已暂停 · 点击管理重新启用')
                            : platform.setup_hint || tr('填写平台 API Key 即可使用')}
                      </div>
                    </div>
                    <span className={`arkme-model-hub-platform-badge${isConnected ? ' connected' : isPaused ? ' paused' : ''}`}>
                      <span className="arkme-model-hub-dot" aria-hidden />
                      {isConnected ? tr('已连接') : isPaused ? tr('已暂停') : tr('未连接')}
                    </span>
                  </div>
                  <div className="arkme-model-hub-platform-footer">
                    <small>
                      {platform.key_fingerprint
                        ? `${tr('密钥')} ${platform.key_fingerprint}${platform.region ? ` · ${platform.region}` : ''}`
                        : platform.region || platform.default_region || tr('支持多模态与对话')}
                    </small>
                    <button
                      type="button"
                      className={platform.connected ? undefined : 'primary'}
                      disabled={busy}
                      onClick={() => openPlatformModal(platform)}
                    >
                      {platform.connected ? tr('管理 Key') : tr('填入 API Key')}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>

          {/* 6-Category Model Square Tabs */}
          <div role="tablist" aria-label={tr('模型分类')} className="arkme-model-hub-categories">
            {categories.map(category => (
              <button
                key={category.key}
                type="button"
                role="tab"
                className="arkme-model-hub-category-tab"
                aria-selected={activeCategory === category.key}
                onClick={() => setActiveCategory(category.key)}
              >
                <span>{tr(category.label)}</span>
                <span className="arkme-model-hub-category-count">{categoryCounts.get(category.key) ?? 0}</span>
              </button>
            ))}
          </div>

          {/* Search & Availability Filter */}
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
                ['available', '立即可用'],
                ['official', '即我官方'],
                ['byok', '我的 API'],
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

          {/* Deduplicated Model Cards + Custom Models */}
          {visibleModels.length === 0 && visibleCustomModels.length === 0 ? (
            <div className="arkme-model-hub-empty">
              <p>{normalizedQuery ? tr('没有找到匹配的模型，试试切换分类或清空搜索词。') : tr('当前筛选条件下暂无模型。')}</p>
            </div>
          ) : (
            <div className="arkme-model-hub-grid" data-model-hub-cards="">
              {visibleModels.map(model => {
                const targetSlot = modelHubSlotForModel(model, slots, activeCategory)
                const preferredRoute = modelHubPreferredRoute(model)
                const currentSlotRoute = targetSlot ? catalog.preferences.capability_slots[targetSlot.key] : undefined
                const isDefaultForSlot = Boolean(
                  currentSlotRoute && model.channels_view.some(ch => ch.route === currentSlotRoute),
                )
                const setupPlatform = modelHubPlatformForSetup(model, catalog.platforms)
                const specParts: string[] = []
                const ctxText = formatContextTokens(model.context_tokens)
                if (ctxText) specParts.push(ctxText)
                if (model.max_duration_sec) specParts.push(tr('最长 {v0}s', { v0: model.max_duration_sec }))
                if (model.supports_tools) specParts.push(tr('工具调用'))

                return (
                  <article
                    key={model.canonical_id}
                    className={`arkme-model-hub-card${isDefaultForSlot ? ' default-bound' : ''}`}
                    data-canonical-id={model.canonical_id}
                  >
                    <div>
                      <div className="arkme-model-hub-card-head">
                        <div className="arkme-model-hub-card-title">
                          <strong>{model.display_name}</strong>
                          <span className="arkme-model-hub-card-vendor">
                            {model.vendor}{specParts.length > 0 ? ` · ${specParts.join(' · ')}` : ''}
                          </span>
                        </div>
                        {isDefaultForSlot ? (
                          <span className="arkme-model-hub-status-pill default">{tr('当前默认')}</span>
                        ) : (
                          <span className={`arkme-model-hub-status-pill ${model.available ? 'ready' : 'locked'}`}>
                            {model.available ? tr('立即可用') : tr('需填 Key')}
                          </span>
                        )}
                      </div>
                      {model.summary && <p className="arkme-model-hub-card-summary">{model.summary}</p>}
                      {model.capability_tags.length > 0 && (
                        <div className="arkme-model-hub-tags">
                          {model.capability_tags.map(tag => (
                            <span key={tag} className="arkme-model-hub-tag">{tag}</span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="arkme-model-hub-channels">
                        {model.channels_view.map((channel, index) => {
                          const state = channelStatusInfo(channel)
                          return (
                            <div key={`${channel.platform}-${channel.route}-${index}`} className="arkme-model-hub-channel-row">
                              <span className="arkme-model-hub-channel-label">
                                <span>{channelDisplayLabel(channel, catalog.platforms)}</span>
                                {channel.pricing_hint && <small className="arkme-model-hub-card-vendor">{channel.pricing_hint}</small>}
                              </span>
                              <span className={`arkme-model-hub-channel-state ${state.tone}`}>{state.label}</span>
                            </div>
                          )
                        })}
                      </div>

                      <div className="arkme-model-hub-card-actions">
                        {targetSlot && (
                          <span className="arkme-model-hub-card-vendor">{targetSlot.label}</span>
                        )}
                        <div className="arkme-model-hub-card-actions-right">
                          {model.available && preferredRoute && (() => {
                            const tryCat = isQuickTryCategory(activeCategory)
                              ? activeCategory
                              : isQuickTryCategory(model.primary_category)
                                ? model.primary_category
                                : undefined
                            if (!tryCat) return null
                            const preferredChannel = model.channels_view.find(ch => ch.route === preferredRoute)
                            return (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openQuickTry({
                                  category: tryCat,
                                  modelName: model.display_name,
                                  route: preferredRoute,
                                  ...(preferredChannel?.billing_source ? { billingSource: preferredChannel.billing_source } : {}),
                                  ...(preferredChannel?.platform ? { platformHint: preferredChannel.platform } : {}),
                                  tags: model.capability_tags,
                                })}
                              >
                                {tr('快速试用')}
                              </button>
                            )
                          })()}
                          {model.available && preferredRoute && targetSlot ? (
                            isDefaultForSlot ? (
                              <button type="button" disabled>{tr('已设为默认')}</button>
                            ) : (
                              <button
                                type="button"
                                className="primary"
                                disabled={busy}
                                onClick={() => handleSetSlotDefault(targetSlot, preferredRoute, model.display_name)}
                              >
                                {tr('设为该类默认')}
                              </button>
                            )
                          ) : setupPlatform ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openPlatformModal(setupPlatform)}
                            >
                              {tr('去填 Key')}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </article>
                )
              })}

              {visibleCustomModels.map(custom => {
                const targetSlot = modelHubSlotForCustomModel(custom, slots)
                const isDefaultForSlot = Boolean(
                  targetSlot && catalog.preferences.capability_slots[targetSlot.key] === custom.route,
                )
                return (
                  <article
                    key={custom.uid}
                    className={`arkme-model-hub-card${isDefaultForSlot ? ' default-bound' : ''}`}
                    data-custom-model-uid={custom.uid}
                  >
                    <div>
                      <div className="arkme-model-hub-card-head">
                        <div className="arkme-model-hub-card-title">
                          <strong>{custom.name}</strong>
                          <span className="arkme-model-hub-card-vendor">
                            {tr('自定义')} · {platformShortName(custom.platform, catalog.platforms)} · {custom.upstream_model}
                          </span>
                        </div>
                        <span className={`arkme-model-hub-status-pill ${custom.available && !custom.disabled ? 'ready' : 'locked'}`}>
                          {custom.disabled ? tr('已停用') : custom.available ? tr('可用') : tr('待配置')}
                        </span>
                      </div>
                      <div className="arkme-model-hub-tags">
                        <span className="arkme-model-hub-tag">{custom.driver}</span>
                        {(custom.capability_tags ?? []).map(tag => (
                          <span key={tag} className="arkme-model-hub-tag">{tag}</span>
                        ))}
                      </div>
                    </div>
                    <div className="arkme-model-hub-card-actions">
                      <div className="arkme-model-hub-card-actions-right">
                        {custom.available && !custom.disabled && isQuickTryCategory(custom.category) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openQuickTry({
                              category: custom.category as QuickTryCategory,
                              modelName: custom.name,
                              route: custom.route,
                              billingSource: 'user_platform_key',
                              platformHint: custom.platform,
                              ...(custom.capability_tags ? { tags: custom.capability_tags } : {}),
                            })}
                          >
                            {tr('快速试用')}
                          </button>
                        )}
                        {custom.available && !custom.disabled && targetSlot && !isDefaultForSlot && (
                          <button
                            type="button"
                            className="primary"
                            disabled={busy}
                            onClick={() => handleSetSlotDefault(targetSlot, custom.route, custom.name)}
                          >
                            {tr('设为该类默认')}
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
                  </article>
                )
              })}
            </div>
          )}

          {/* Capability Slots Section */}
          <section className="arkme-model-hub-slots" aria-label={tr('能力默认槽位')}>
            <div className="arkme-model-hub-section-title">
              <h3>{tr('能力槽位默认配置')}</h3>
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
            <label className="arkme-model-hub-checkbox-row">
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
          </section>
        </>
      )}

      {/* Platform API Key Modal */}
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
                    onChange={event => setPlatformDraft({ ...platformDraft, apiKey: event.target.value })}
                  />
                </label>
                {platformDraft.platform.regions.length > 0 && (
                  <label className={platformDraft.platform.supports_workspace ? undefined : 'wide'}>
                    <span>{tr('地域 Region')}</span>
                    <select
                      aria-label={tr('地域 Region')}
                      disabled={busy}
                      value={platformDraft.region}
                      onChange={event => setPlatformDraft({ ...platformDraft, region: event.target.value })}
                    >
                      {platformDraft.platform.regions.map(region => (
                        <option key={region} value={region}>{region}</option>
                      ))}
                    </select>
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

      {/* Custom Model / New Model ID Modal */}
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
                    {categories.map(cat => (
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
                  <span>{tr('Base URL（自定义端点必填，三大平台可留空）')}</span>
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

      {/* Quick-Try Media Playground Modal */}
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

            {quickTry.response && (
              <ModelHubMediaCard
                scope={scope}
                response={quickTry.response}
                modelLabel={quickTry.modelName}
                {...(quickTry.billingSource ? { billingSource: quickTry.billingSource } : {})}
                busy={quickTry.submitting}
                injectStyles={false}
                onUpdate={next => setQuickTry(prev => prev ? { ...prev, response: next } : prev)}
                onConfirm={() => void executeQuickTry(true)}
                onCancelConfirmation={() => setQuickTry(prev => {
                  if (!prev) return prev
                  const { response: _removed, ...rest } = prev
                  return rest
                })}
                onConfigurePlatform={openPlatformByHint}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
