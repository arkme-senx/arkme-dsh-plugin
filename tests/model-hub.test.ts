import { expect, it, vi } from 'vitest'

const adapterState = vi.hoisted(() => ({
  profiles: [] as Array<{ baseURL: string; headers: Record<string, string>; modelId: string }>,
}))

vi.mock('@deepseek-ai/dsh-llm-pi-ai', () => ({
  PiAiAdapter: class {
    constructor(private readonly options: { profiles: () => Map<string, { baseURL: string; headers: Record<string, string> }> }) {}
    async prepareCall(_provider: string, id: string) {
      const profile = [...this.options.profiles().values()][0]!
      adapterState.profiles.push({ baseURL: profile.baseURL, headers: profile.headers, modelId: id })
      return {
        model: {},
        stream: async function* () {
          yield { type: 'text-delta', text: 'ok' }
        },
      }
    }
  },
}))

import { ModelHubService } from '../src/services/model-hub-service.js'
import { MODEL_HUB_PROVIDER, ModelHubChatAdapter } from '../src/model-hub-adapter.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import {
  MODEL_HUB_CUSTOM_PLATFORM,
  MODEL_HUB_DEFAULT_CATEGORIES,
  MODEL_HUB_DEFAULT_SLOTS,
  defaultDriverForCategoryPlatform,
  inferModelHubPlatformRegionFromKey,
  modelHubAvailableChannels,
  modelHubChannelSupportsDshChat,
  modelHubDeprecationLabel,
  modelHubHasOfficialPoints,
  modelHubIsNew,
  modelHubModelMatchesSlot,
  modelHubPlatformRegionLabel,
  modelHubPreferredRoute,
  modelHubPrimaryOfficialBadgeLabel,
  modelHubSlotForModel,
  modelHubVisibleAvailableChannels,
  type CatalogQueryResponse,
} from '../src/model-hub.js'

function makeCatalog(overrides: Partial<CatalogQueryResponse> = {}): CatalogQueryResponse {
  return {
    revision: 3,
    categories: [
      { key: 'text', label: '文本对话', description: '通用文本对话', sort_order: 10 },
      { key: 'multimodal_understand', label: '多模态理解', description: '识图与视频理解', sort_order: 20 },
      { key: 'image_gen', label: '图片生成', description: '文生图与编辑', sort_order: 30 },
      { key: 'video_gen', label: '视频生成', description: '文生视频与首尾帧', sort_order: 40 },
      { key: 'speech', label: '语音模型', description: 'TTS 与 ASR', sort_order: 50 },
      { key: 'music_gen', label: '音乐生成', description: '作曲与人声生成', sort_order: 60 },
    ],
    slots: [
      { key: 'slot.chat.main', label: '主对话 / Arko 主脑', description: '主对话默认模型', category: 'text', required_tags: ['tools'], sort_order: 10 },
      { key: 'slot.image.gen', label: '图片生成', description: '画图模型', category: 'image_gen', sort_order: 50 },
      { key: 'slot.video.gen', label: '视频生成', description: '视频模型', category: 'video_gen', sort_order: 60 },
    ],
    platforms: [
      {
        platform: 'tencent-tokenhub',
        display_name: '腾讯云 TokenHub',
        short_name: 'TokenHub',
        docs_url: 'https://cloud.tencent.com/document/product/tokenhub',
        default_region: 'ap-beijing',
        regions: ['ap-beijing', 'ap-shanghai'],
        setup_hint: '在控制台创建 API Key',
        connected: true,
        enabled: true,
        region: 'ap-beijing',
        key_fingerprint: 'sk-th...9a1f',
        verified_at: 1700000000000,
        unlocked_model_count: 12,
      },
      {
        platform: 'aliyun-bailian',
        display_name: '阿里云百炼',
        short_name: '百炼',
        docs_url: 'https://bailian.console.aliyun.com',
        default_region: 'cn-beijing',
        regions: ['cn-beijing', 'ap-southeast-1'],
        supports_workspace: true,
        setup_hint: '在百炼控制台创建 API Key',
        connected: false,
        enabled: false,
        region: 'cn-beijing',
        unlocked_model_count: 0,
      },
      {
        platform: 'volcengine-ark',
        display_name: '火山方舟',
        short_name: '方舟',
        docs_url: 'https://console.volcengine.com/ark',
        default_region: 'cn-beijing',
        regions: ['cn-beijing'],
        setup_hint: '在火山方舟控制台创建 API Key',
        connected: false,
        enabled: false,
        region: 'cn-beijing',
        unlocked_model_count: 0,
      },
    ],
    models: [
      {
        canonical_id: 'deepseek-v3',
        display_name: 'DeepSeek V3',
        vendor: 'DeepSeek',
        summary: '高性价比主力对话与工具调用模型',
        primary_category: 'text',
        categories: ['text'],
        capability_tags: ['chat', 'tools', 'coding'],
        input_modalities: ['text'],
        output_modalities: ['text'],
        context_tokens: 128000,
        max_output_tokens: 8192,
        supports_streaming: true,
        supports_tools: true,
        supports_json: true,
        available: true,
        channels_view: [
          {
            platform: 'official',
            upstream_model: 'deepseek-v3',
            driver: 'openai_chat_compat',
            official_public_code: 'deepseek-v3',
            official_points_enabled: true,
            official_status: 'available',
            pricing_hint: '约 2 积分/千字',
            route: 'official/deepseek-v3',
            available: true,
            billing_source: 'official_points',
          },
          {
            platform: 'tencent-tokenhub',
            upstream_model: 'deepseek-v3',
            driver: 'openai_chat_compat',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'platform-key/tencent-tokenhub/deepseek-v3',
            available: true,
            billing_source: 'user_platform_key',
          },
        ],
      },
      {
        canonical_id: 'wan-video-2',
        display_name: '通义万相视频 2.1',
        vendor: 'Alibaba',
        summary: '电影级文生视频',
        primary_category: 'video_gen',
        categories: ['video_gen'],
        capability_tags: ['video', 't2v'],
        input_modalities: ['text', 'image'],
        output_modalities: ['video'],
        max_duration_sec: 10,
        available: false,
        channels_view: [
          {
            platform: 'aliyun-bailian',
            upstream_model: 'wanx2.1-t2v-plus',
            driver: 'dashscope_aigc_async',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'platform-key/aliyun-bailian/wan-video-2',
            available: false,
            billing_source: 'user_platform_key',
          },
        ],
      },
    ],
    custom_models: [
      {
        uid: 'cm-1',
        route: 'custom-model/cm-1',
        name: 'Custom Chat Pro',
        category: 'text',
        platform: 'tencent-tokenhub',
        driver: 'openai_chat_compat',
        upstream_model: 'my-chat-pro',
        key_configured: true,
        key_fingerprint: 'sk-cm...1234',
        disabled: false,
        available: true,
      },
    ],
    preferences: {
      capability_slots: { 'slot.chat.main': 'platform-key/tencent-tokenhub/deepseek-v3' },
      skip_byok_video_check: false,
    },
    official_enabled: true,
    ...overrides,
  }
}

function createServiceFixture() {
  const session = { userId: 11, refreshToken: 'rt-1' }
  const post = vi.fn(async () => ({
    ...makeCatalog(),
    api_key: 'NEVER_LEAK_TOP',
    platforms: makeCatalog().platforms.map(p => ({ ...p, api_key: 'NEVER_LEAK_PLATFORM', credential: { secret: 'NEVER_LEAK_CRED' } })),
    custom_models: makeCatalog().custom_models.map(c => ({ ...c, api_key: 'NEVER_LEAK_CUSTOM' })),
  }))
  const runtime = {
    config: { environment: 'production' },
    requireSession: async () => session,
    authenticatedIntelligentPost: post,
  }
  return { session, post, service: new ModelHubService(runtime as never) }
}

it('sanitizes catalog responses so raw secrets never cross to the Web client', async () => {
  const f = createServiceFixture()
  const catalog = await f.service.catalog('production:11')
  expect(f.post).toHaveBeenCalledWith('/api/v1/model-hub/catalog/query', {}, f.session, undefined)
  expect(catalog.accountScope).toBe('production:11')
  expect(catalog.revision).toBe(3)
  expect(catalog.platforms).toHaveLength(3)
  expect(catalog.models).toHaveLength(2)
  expect(JSON.stringify(catalog)).not.toContain('NEVER_LEAK')
})

it('fences account switches and refresh-token replacements across in-flight Model Hub requests', async () => {
  const f = createServiceFixture()
  await expect(f.service.catalog('production:99')).rejects.toMatchObject({ code: 'model-account-changed' })
  expect(f.post).not.toHaveBeenCalled()

  f.post.mockImplementationOnce(async () => {
    f.session.refreshToken = 'rt-2'
    return makeCatalog() as never
  })
  await expect(f.service.catalog('production:11')).rejects.toMatchObject({ code: 'model-account-changed' })
})

it('rejects aborted signals and malformed catalog payloads cleanly', async () => {
  const f = createServiceFixture()
  const controller = new AbortController()
  controller.abort()
  await expect(f.service.catalog('production:11', controller.signal)).rejects.toThrow()
  expect(f.post).not.toHaveBeenCalled()

  f.post.mockResolvedValueOnce({ revision: -1, platforms: null } as never)
  await expect(f.service.catalog('production:11')).rejects.toMatchObject({ code: 'model-hub-invalid' })
})

it('calls all Model Hub backend endpoints with exact paths and payload shapes', async () => {
  const f = createServiceFixture()

  await f.service.savePlatform('production:11', {
    expected_revision: 3,
    platform: 'aliyun-bailian',
    region: 'cn-beijing',
    workspace_id: 'ws-123',
    api_key: 'sk-bailian-test',
    enabled: true,
  })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/platforms/save',
    {
      expected_revision: 3,
      platform: 'aliyun-bailian',
      region: 'cn-beijing',
      workspace_id: 'ws-123',
      api_key: 'sk-bailian-test',
      enabled: true,
    },
    f.session,
    undefined,
  )

  f.post.mockResolvedValueOnce({
    platform: 'aliyun-bailian',
    reachable: true,
    status_code: 200,
    latency_ms: 142,
    models_detected: 18,
    message: 'API Key 验证通过',
  } as never)
  const testRes = await f.service.testPlatform('production:11', {
    platform: 'aliyun-bailian',
    region: 'cn-beijing',
    api_key: 'sk-bailian-test',
  })
  expect(testRes).toEqual({
    platform: 'aliyun-bailian',
    reachable: true,
    status_code: 200,
    latency_ms: 142,
    models_detected: 18,
    message: 'API Key 验证通过',
  })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/platforms/test',
    { platform: 'aliyun-bailian', region: 'cn-beijing', api_key: 'sk-bailian-test' },
    f.session,
    undefined,
  )

  await f.service.deletePlatform('production:11', { expected_revision: 4, platform: 'aliyun-bailian' })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/platforms/delete',
    { expected_revision: 4, platform: 'aliyun-bailian' },
    f.session,
    undefined,
  )

  await f.service.saveCustomModel('production:11', {
    expected_revision: 5,
    name: 'My Image',
    category: 'image_gen',
    platform: 'custom-openai',
    driver: 'openai_media_compat',
    base_url: 'https://media.example.com',
    upstream_model: 'img-v1',
    submit_path: '/submit',
    poll_path: '/jobs/{id}',
    capability_tags: ['image'],
    api_key: 'sk-custom',
  })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/custom-models/save',
    {
      expected_revision: 5,
      name: 'My Image',
      category: 'image_gen',
      platform: 'custom-openai',
      driver: 'openai_media_compat',
      base_url: 'https://media.example.com',
      upstream_model: 'img-v1',
      submit_path: '/submit',
      poll_path: '/jobs/{id}',
      capability_tags: ['image'],
      api_key: 'sk-custom',
    },
    f.session,
    undefined,
  )

  await f.service.deleteCustomModel('production:11', { expected_revision: 6, uid: 'cm-1' })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/custom-models/delete',
    { expected_revision: 6, uid: 'cm-1' },
    f.session,
    undefined,
  )

  await f.service.savePreferences('production:11', {
    expected_revision: 7,
    preferences: {
      capability_slots: { 'slot.chat.main': 'platform-key/tencent-tokenhub/deepseek-v3' },
      skip_byok_video_check: true,
    },
  })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/preferences/save',
    {
      expected_revision: 7,
      preferences: {
        capability_slots: { 'slot.chat.main': 'platform-key/tencent-tokenhub/deepseek-v3' },
        skip_byok_video_check: true,
      },
    },
    f.session,
    undefined,
  )
})

it('dispatches all 12 models.hub.* local BFF operations through dispatchArkmeHostOperation', async () => {
  const owner = {
    modelHubCatalog: vi.fn(async () => makeCatalog()),
    saveModelHubPlatform: vi.fn(async () => makeCatalog()),
    testModelHubPlatform: vi.fn(async () => ({ platform: 'tencent-tokenhub', reachable: true, latency_ms: 88, message: 'ok' })),
    identifyModelHubKey: vi.fn(async () => ({ matched: true, match_kind: 'cloud_platform', platform: 'aliyun-bailian', unlocked_models: [], message: 'ok' })),
    deleteModelHubPlatform: vi.fn(async () => makeCatalog()),
    saveModelHubCustomModel: vi.fn(async () => makeCatalog()),
    deleteModelHubCustomModel: vi.fn(async () => makeCatalog()),
    saveModelHubPreferences: vi.fn(async () => makeCatalog()),
    executeModelHubMedia: vi.fn(async () => ({ status: 'succeeded', async: false })),
    queryModelHubMediaJobs: vi.fn(async () => ({ jobs: [] })),
    cancelModelHubMediaJob: vi.fn(async () => ({ job: { job_uid: 'j1', action: 'generate_video', status: 'canceled' } })),
    modelHubArkoCapabilities: vi.fn(async () => ({ capabilities: [], prompt_block: '', connected_count: 1 })),
  }

  await dispatchArkmeHostOperation(owner as never, 'models.hub.catalog', { expectedAccountScope: 'prod:11' })
  expect(owner.modelHubCatalog).toHaveBeenCalledWith('prod:11', undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.platform.save', {
    expectedAccountScope: 'prod:11',
    input: { expected_revision: 3, platform: 'tencent-tokenhub', api_key: 'sk-1' },
  })
  expect(owner.saveModelHubPlatform).toHaveBeenCalledWith('prod:11', { expected_revision: 3, platform: 'tencent-tokenhub', api_key: 'sk-1' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.platform.test', {
    expectedAccountScope: 'prod:11',
    platform: 'tencent-tokenhub',
  })
  expect(owner.testModelHubPlatform).toHaveBeenCalledWith('prod:11', { platform: 'tencent-tokenhub' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.platform.identifyKey', {
    expectedAccountScope: 'prod:11',
    input: { api_key: 'sk-probe', canonical_id: 'qwen-max' },
  })
  expect(owner.identifyModelHubKey).toHaveBeenCalledWith('prod:11', { api_key: 'sk-probe', canonical_id: 'qwen-max' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.platform.delete', {
    expectedAccountScope: 'prod:11',
    expected_revision: 3,
    platform: 'tencent-tokenhub',
  })
  expect(owner.deleteModelHubPlatform).toHaveBeenCalledWith('prod:11', { expected_revision: 3, platform: 'tencent-tokenhub' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.custom.save', {
    expectedAccountScope: 'prod:11',
    input: { expected_revision: 3, name: 'X', category: 'text', platform: 'custom-openai', driver: 'openai_chat_compat', upstream_model: 'm1' },
  })
  expect(owner.saveModelHubCustomModel).toHaveBeenCalledTimes(1)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.custom.delete', {
    expectedAccountScope: 'prod:11',
    uid: 'cm-1',
    expected_revision: 3,
  })
  expect(owner.deleteModelHubCustomModel).toHaveBeenCalledWith('prod:11', { uid: 'cm-1', expected_revision: 3 }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.preferences.save', {
    expectedAccountScope: 'prod:11',
    input: { expected_revision: 3, preferences: { capability_slots: {}, skip_byok_video_check: true } },
  })
  expect(owner.saveModelHubPreferences).toHaveBeenCalledTimes(1)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.media.execute', {
    input: { action: 'generate_image', prompt: 'sunset' },
  })
  expect(owner.executeModelHubMedia).toHaveBeenCalledWith(undefined, { action: 'generate_image', prompt: 'sunset' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.media.jobs', { job_uid: 'job-1', refresh: true })
  expect(owner.queryModelHubMediaJobs).toHaveBeenCalledWith(undefined, { job_uid: 'job-1', refresh: true }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.media.cancel', { job_uid: 'job-1' })
  expect(owner.cancelModelHubMediaJob).toHaveBeenCalledWith(undefined, { job_uid: 'job-1' }, undefined)

  await dispatchArkmeHostOperation(owner as never, 'models.hub.arkoCapabilities', { expectedAccountScope: 'prod:11' })
  expect(owner.modelHubArkoCapabilities).toHaveBeenCalledWith('prod:11', undefined)
})

it('preserves Meituan LongCat, Xiaomi MiMo, platform group, lifecycle, and highlights while applying migrations', async () => {
  const f = createServiceFixture()
  const now = Date.now()
  const sunsetMs = Date.parse('2026-12-25T00:00:00+08:00')
  const richCatalog = makeCatalog({
    platforms: [
      ...makeCatalog().platforms.map(p => ({ ...p, group: 'aggregator' as const })),
      {
        platform: 'meituan-longcat',
        group: 'vendor_direct',
        display_name: '美团 LongCat',
        short_name: 'LongCat',
        docs_url: 'https://longcat.chat/platform',
        default_region: 'cn',
        regions: ['cn'],
        setup_hint: '前往美团 LongCat 开放平台获取 API Key',
        connected: false,
        enabled: false,
        region: 'cn',
        unlocked_model_count: 0,
      },
      {
        platform: 'xiaomi-mimo',
        group: 'vendor_direct',
        display_name: '小米 MiMo',
        short_name: 'MiMo',
        docs_url: 'https://platform.xiaomimimo.com',
        default_region: 'payg',
        regions: ['payg', 'token-plan-cn'],
        setup_hint: '支持按量付费 (sk-) 与 Token Plan (tp-)',
        connected: true,
        enabled: true,
        region: 'token-plan-cn',
        key_fingerprint: 'tp-mi...7788',
        unlocked_model_count: 2,
      },
    ],
    models: [
      {
        ...makeCatalog().models[0]!,
        lifecycle: {
          status: 'deprecated',
          deprecated_at: now - 86_400_000,
          sunset_at: sunsetMs,
          replacement_canonical_id: 'deepseek-v3.2',
          replacement_display_name: 'DeepSeek V3.2',
          deprecation_notice: '官方将于 12 月 25 日停止旧版服务',
          notice_url: 'https://docs.example/sunset',
          source: 'official_catalog',
          manual_lock: true,
        },
        channels_view: makeCatalog().models[0]!.channels_view.map(ch => ({
          ...ch,
          lifecycle: { status: 'deprecated', sunset_at: sunsetMs },
        })),
      },
      {
        ...makeCatalog().models[1]!,
        lifecycle: {
          status: 'active',
          launched_at: now - 86_400_000,
          new_until: now + 13 * 86_400_000,
        },
      },
    ],
    highlights: {
      new_models: [
        {
          canonical_id: 'mimo-v2-pro',
          display_name: 'MiMo V2 Pro',
          vendor: 'Xiaomi',
          summary: '小米新一代旗舰推理模型',
          primary_category: 'text',
          launched_at: now - 86_400_000,
          new_until: now + 13 * 86_400_000,
          available: true,
        },
      ],
      affected_deprecations: [
        {
          canonical_id: 'deepseek-v3',
          display_name: 'DeepSeek V3',
          status: 'deprecated',
          sunset_at: sunsetMs,
          deprecation_notice: '旧版本即将下架，请一键迁移',
          notice_url: 'https://docs.example/sunset',
          replacement_canonical_id: 'deepseek-v3.2',
          replacement_display_name: 'DeepSeek V3.2',
          affected_slots: ['slot.chat.main'],
          can_auto_migrate: true,
        },
      ],
    },
  })
  f.post.mockResolvedValueOnce({ ...richCatalog, api_key: 'NEVER_LEAK_MIGRATION' } as never)

  const catalog = await f.service.catalog('production:11')
  expect(catalog.platforms.map(p => [p.platform, p.group])).toEqual([
    ['tencent-tokenhub', 'aggregator'],
    ['aliyun-bailian', 'aggregator'],
    ['volcengine-ark', 'aggregator'],
    ['meituan-longcat', 'vendor_direct'],
    ['xiaomi-mimo', 'vendor_direct'],
  ])
  expect(catalog.models[0]!.lifecycle?.replacement_canonical_id).toBe('deepseek-v3.2')
  expect(catalog.models[0]!.channels_view[0]!.lifecycle?.status).toBe('deprecated')
  expect(catalog.highlights?.new_models?.[0]?.canonical_id).toBe('mimo-v2-pro')
  expect(catalog.highlights?.affected_deprecations?.[0]?.can_auto_migrate).toBe(true)
  expect(JSON.stringify(catalog)).not.toContain('NEVER_LEAK')

  f.post.mockResolvedValueOnce({ ...richCatalog, revision: 4, highlights: {} } as never)
  const migrated = await f.service.applyMigration('production:11', {
    expected_revision: 3,
    from_canonical_id: 'deepseek-v3',
    to_canonical_id: 'deepseek-v3.2',
  })
  expect(f.post).toHaveBeenLastCalledWith(
    '/api/v1/model-hub/migrations/apply',
    {
      expected_revision: 3,
      from_canonical_id: 'deepseek-v3',
      to_canonical_id: 'deepseek-v3.2',
    },
    f.session,
    undefined,
  )
  expect(migrated.revision).toBe(4)

  const bffOwner = { applyModelHubMigration: vi.fn(async () => migrated) }
  await dispatchArkmeHostOperation(bffOwner as never, 'models.hub.migration.apply', {
    expectedAccountScope: 'prod:11',
    input: { expected_revision: 3, from_canonical_id: 'deepseek-v3', to_canonical_id: 'deepseek-v3.2' },
  })
  expect(bffOwner.applyModelHubMigration).toHaveBeenCalledWith(
    'prod:11',
    { expected_revision: 3, from_canonical_id: 'deepseek-v3', to_canonical_id: 'deepseek-v3.2' },
    undefined,
  )

  expect(modelHubPlatformRegionLabel('xiaomi-mimo', 'payg')).toBe('按量付费 (sk-)')
  expect(modelHubPlatformRegionLabel('xiaomi-mimo', 'token-plan-cn')).toBe('Token Plan 订阅 (tp-)')
  expect(inferModelHubPlatformRegionFromKey('xiaomi-mimo', 'tp-12345')).toBe('token-plan-cn')
  expect(inferModelHubPlatformRegionFromKey('xiaomi-mimo', 'ttp-12345')).toBe('token-plan-cn')
  expect(inferModelHubPlatformRegionFromKey('xiaomi-mimo', 'sk-12345')).toBe('payg')
  expect(modelHubIsNew({ new_until: now + 10_000 }, now)).toBe(true)
  expect(modelHubIsNew({ new_until: now - 10_000 }, now)).toBe(false)
  expect(modelHubDeprecationLabel('deprecated', sunsetMs)).toBe('12月25日下架')
  expect(modelHubDeprecationLabel('retired', sunsetMs)).toBe('已下架')
})

it('falls back to launched_at + 14 days in modelHubIsNew when new_until is absent or 0', () => {
  const now = 1_760_000_000_000
  expect(modelHubIsNew({ status: 'active', launched_at: now - 5 * 86_400_000 }, now)).toBe(true)
  expect(modelHubIsNew({ status: 'active', launched_at: now - 5 * 86_400_000, new_until: 0 }, now)).toBe(true)
  expect(modelHubIsNew({ status: 'active', launched_at: now - 14 * 86_400_000 }, now)).toBe(false)
  expect(modelHubIsNew({ status: 'active', launched_at: now - 15 * 86_400_000 }, now)).toBe(false)
})

it('returns false from modelHubIsNew for retired or past-sunset deprecated models even with future new_until', () => {
  const now = 1_760_000_000_000
  expect(modelHubIsNew({ status: 'retired', new_until: now + 10 * 86_400_000 }, now)).toBe(false)
  expect(modelHubIsNew({ status: 'deprecated', sunset_at: now - 1_000, new_until: now + 10 * 86_400_000 }, now)).toBe(false)
  expect(modelHubIsNew({ status: 'deprecated', sunset_at: now, new_until: now + 10 * 86_400_000 }, now)).toBe(false)
  expect(modelHubIsNew({ status: 'deprecated', sunset_at: now + 5 * 86_400_000, new_until: now + 10 * 86_400_000 }, now)).toBe(true)
})

it('lists available platform-key chat models and sends X-Arkme-Model-Route to /api/v1/model-hub', async () => {
  adapterState.profiles = []
  let scope = 'prod:11'
  const catalog = makeCatalog()
  const adapter = new ModelHubChatAdapter(
    {
      modelHubCatalog: async () => catalog,
      currentScope: async () => scope,
      bearer: async () => 'arkme-access-token',
      operation: () => 'op-123',
    },
    'https://intelligent.example',
  )

  const listed = await adapter.listModels()
  expect(listed.map(item => item.id)).toEqual([
    'platform-key/tencent-tokenhub/deepseek-v3',
    'custom-model/cm-1',
  ])
  expect(listed.every(item => item.provider === MODEL_HUB_PROVIDER)).toBe(true)

  const prepared = await adapter.prepareCall(MODEL_HUB_PROVIDER, 'platform-key/tencent-tokenhub/deepseek-v3')
  const chunks: string[] = []
  for await (const chunk of prepared.stream({
    provider: MODEL_HUB_PROVIDER,
    model: 'platform-key/tencent-tokenhub/deepseek-v3',
    messages: [],
    maxTokens: 100,
  })) {
    if (chunk.type === 'text-delta') chunks.push(chunk.text)
  }
  expect(chunks).toEqual(['ok'])
  expect(adapterState.profiles).toHaveLength(1)
  expect(adapterState.profiles[0]!.baseURL).toBe('https://intelligent.example/api/v1/model-hub')
  expect(adapterState.profiles[0]!.headers.Authorization).toBe('Bearer arkme-access-token')
  expect(adapterState.profiles[0]!.headers['X-Arkme-Model-Route']).toBe('platform-key/tencent-tokenhub/deepseek-v3')
  expect(adapterState.profiles[0]!.headers['X-Arkme-Operation-Id']).toBe('op-123')

  await expect(adapter.prepareCall(MODEL_HUB_PROVIDER, 'platform-key/aliyun-bailian/wan-video-2')).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  })

  scope = 'prod:22'
  await expect(async () => {
    for await (const _ of prepared.stream({
      provider: MODEL_HUB_PROVIDER,
      model: 'platform-key/tencent-tokenhub/deepseek-v3',
      messages: [],
    })) {
      // should reject before streaming
    }
  }).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
})

it('matches Go backend enum constants for categories, capability slots, custom platform, and drivers', () => {
  expect(MODEL_HUB_CUSTOM_PLATFORM).toBe('custom-openai')
  expect(MODEL_HUB_DEFAULT_CATEGORIES.map(c => c.key)).toEqual([
    'text',
    'multimodal_understand',
    'image_gen',
    'video_gen',
    'speech',
    'music_gen',
    'system_infra',
  ])
  expect(MODEL_HUB_DEFAULT_SLOTS.map(s => [s.key, s.category])).toEqual([
    ['slot.chat.main', 'text'],
    ['slot.text.fast', 'text'],
    ['slot.text.deep', 'text'],
    ['slot.multimodal.understand', 'multimodal_understand'],
    ['slot.image.gen', 'image_gen'],
    ['slot.video.gen', 'video_gen'],
    ['slot.speech.tts', 'speech'],
    ['slot.speech.asr', 'speech'],
    ['slot.music.gen', 'music_gen'],
  ])
  expect(defaultDriverForCategoryPlatform('text', 'tencent-tokenhub')).toBe('openai_chat_compat')
  expect(defaultDriverForCategoryPlatform('multimodal_understand', 'aliyun-bailian')).toBe('openai_chat_compat')
  expect(defaultDriverForCategoryPlatform('image_gen', 'volcengine-ark')).toBe('ark_images_sync')
  expect(defaultDriverForCategoryPlatform('video_gen', 'volcengine-ark')).toBe('ark_video_async')
  expect(defaultDriverForCategoryPlatform('image_gen', 'aliyun-bailian')).toBe('dashscope_multimodal_gen')
  expect(defaultDriverForCategoryPlatform('video_gen', 'aliyun-bailian')).toBe('dashscope_aigc_async')
  expect(defaultDriverForCategoryPlatform('image_gen', 'tencent-tokenhub')).toBe('tokenhub_wand_async')
  expect(defaultDriverForCategoryPlatform('video_gen', 'tencent-tokenhub')).toBe('tokenhub_wand_async')
  expect(defaultDriverForCategoryPlatform('music_gen', 'tencent-tokenhub')).toBe('tokenhub_audio_sync')
  expect(defaultDriverForCategoryPlatform('speech', 'tencent-tokenhub')).toBe('tokenhub_audio_sync')
  expect(defaultDriverForCategoryPlatform('image_gen', 'custom-openai')).toBe('openai_media_compat')
  expect(defaultDriverForCategoryPlatform('speech', 'custom-openai')).toBe('openai_media_compat')
})

it('preserves transparency metadata, empty-route read-only channels, and all official billing sources while excluding read-only models from slots and DSH chat', async () => {
  const f = createServiceFixture()
  const base = makeCatalog()
  f.post.mockResolvedValueOnce({
    ...base,
    categories: [...MODEL_HUB_DEFAULT_CATEGORIES],
    models: [
      ...base.models,
      {
        canonical_id: 'qwen3-tts-instruct-flash',
        display_name: '通义千问 3-TTS 风格朗读',
        vendor: '阿里通义',
        summary: '系统默认朗读模型',
        primary_category: 'speech',
        categories: ['speech'],
        capability_tags: ['tts'],
        input_modalities: ['text'],
        output_modalities: ['audio'],
        used_by_scenes: ['Arko 对话朗读默认引擎'],
        deployment_mode: 'cloud_api',
        available: true,
        official_available: true,
        channels_view: [
          {
            platform: 'official',
            upstream_model: 'qwen3-tts-instruct-flash',
            driver: 'dashscope_multimodal_gen',
            official_points_enabled: false,
            official_status: 'available',
            pricing_hint: '系统内置官方朗读 · 免配置 Key · 不扣积分',
            route: 'official/qwen3-tts-instruct-flash',
            available: true,
            billing_source: 'official',
            priority_rank: 1,
            display_label: '即我官方 · 默认免费',
          },
        ],
      },
      {
        canonical_id: 'volcengine-saasr',
        display_name: '火山豆包录音文件识别 2.0',
        vendor: '火山引擎豆包语音',
        summary: '长音频转写引擎',
        primary_category: 'speech',
        categories: ['speech'],
        capability_tags: ['asr'],
        input_modalities: ['audio'],
        output_modalities: ['text'],
        used_by_scenes: ['录音文件转写'],
        deployment_mode: 'cloud_api',
        read_only_transparency: true,
        available: true,
        official_available: true,
        channels_view: [
          {
            platform: 'volcengine-speech',
            upstream_model: 'bigmodel-saasr',
            driver: 'volc_saasr',
            official_points_enabled: false,
            official_status: 'available',
            pricing_hint: '按录制/转写会员时长权益计费 · 免配置 Key',
            available: true,
            read_only: true,
            billing_source: 'official_quota',
            display_label: '即我官方 · 时长权益',
          },
        ],
      },
      {
        canonical_id: 'selfhosted-voiceprint',
        display_name: '自托管声纹识别与分离',
        vendor: '即我自托管',
        summary: '多说话人分离与声纹聚类',
        primary_category: 'system_infra',
        categories: ['system_infra'],
        capability_tags: ['voiceprint', 'diarization'],
        input_modalities: ['audio'],
        output_modalities: ['text'],
        used_by_scenes: ['录音说话人分离'],
        deployment_mode: 'self_hosted',
        read_only_transparency: true,
        available: true,
        official_available: true,
        channels_view: [
          {
            platform: 'jotmo-self-hosted',
            upstream_model: 'campp-3dspeaker',
            driver: 'self_hosted_voiceprint',
            official_points_enabled: false,
            official_status: 'available',
            available: true,
            read_only: true,
            billing_source: 'official_managed_infra',
            display_label: '系统内置 · 免费',
          },
        ],
      },
    ],
  } as never)

  const catalog = await f.service.catalog('production:11')
  const tts = catalog.models.find(m => m.canonical_id === 'qwen3-tts-instruct-flash')!
  expect(tts.used_by_scenes).toEqual(['Arko 对话朗读默认引擎'])
  expect(tts.channels_view[0]?.billing_source).toBe('official')
  expect(modelHubHasOfficialPoints(tts)).toBe(true)
  expect(modelHubPrimaryOfficialBadgeLabel(tts)).toBe('即我官方 · 免费')
  expect(modelHubPreferredRoute(tts)).toBe('official/qwen3-tts-instruct-flash')

  const saasr = catalog.models.find(m => m.canonical_id === 'volcengine-saasr')!
  expect(saasr.read_only_transparency).toBe(true)
  expect(saasr.channels_view).toHaveLength(1)
  expect(saasr.channels_view[0]?.billing_source).toBe('official_quota')
  expect(saasr.channels_view[0]?.read_only).toBe(true)
  expect(saasr.channels_view[0]?.route).toBe('')
  expect(modelHubPrimaryOfficialBadgeLabel(saasr)).toBe('即我官方 · 时长权益')
  expect(modelHubAvailableChannels(saasr)).toHaveLength(0)
  expect(modelHubVisibleAvailableChannels(saasr)).toHaveLength(1)
  expect(modelHubPreferredRoute(saasr)).toBeUndefined()
  const asrSlot = MODEL_HUB_DEFAULT_SLOTS.find(s => s.key === 'slot.speech.asr')!
  expect(modelHubModelMatchesSlot(saasr, asrSlot)).toBe(false)
  expect(modelHubSlotForModel(saasr, MODEL_HUB_DEFAULT_SLOTS, 'speech')).toBeUndefined()

  const vp = catalog.models.find(m => m.canonical_id === 'selfhosted-voiceprint')!
  expect(vp.deployment_mode).toBe('self_hosted')
  expect(vp.channels_view[0]?.billing_source).toBe('official_managed_infra')
  expect(modelHubPrimaryOfficialBadgeLabel(vp)).toBe('系统内置 · 免费')
  expect(modelHubChannelSupportsDshChat(vp, vp.channels_view[0]!)).toBe(false)
})
