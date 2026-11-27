// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CatalogQueryResponse } from '../src/model-hub.js'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))

import { ModelHubPanel } from '../src/client/ModelHubPanel.js'
import { ModelHubMediaCard } from '../src/client/ModelHubMediaCard.js'

function makeCatalog(overrides: Partial<CatalogQueryResponse> = {}): CatalogQueryResponse {
  return {
    accountScope: 'prod:11',
    revision: 1,
    categories: [
      { key: 'text', label: '文本对话', description: '通用文本对话', sort_order: 10 },
      { key: 'multimodal_understand', label: '多模态理解', description: '识图理解', sort_order: 20 },
      { key: 'image_gen', label: '图片生成', description: '画图', sort_order: 30 },
      { key: 'video_gen', label: '视频生成', description: '生成视频', sort_order: 40 },
      { key: 'speech', label: '语音模型', description: '语音合成与识别', sort_order: 50 },
      { key: 'music_gen', label: '音乐生成', description: '歌曲生成', sort_order: 60 },
    ],
    slots: [
      { key: 'slot.chat.main', label: '主对话 / Arko 主脑', description: '主对话模型', category: 'text', required_tags: ['tools'], sort_order: 10 },
      { key: 'slot.text.fast', label: '轻量后台文本', description: '后台任务', category: 'text', sort_order: 20 },
      { key: 'slot.text.deep', label: '深度写作与分析', description: '长文分析', category: 'text', sort_order: 30 },
      { key: 'slot.multimodal.understand', label: '多模态理解', description: '多模态问答', category: 'multimodal_understand', sort_order: 40 },
      { key: 'slot.image.gen', label: '图片生成', description: '文生图', category: 'image_gen', sort_order: 50 },
      { key: 'slot.video.gen', label: '视频生成', description: '文生视频', category: 'video_gen', sort_order: 60 },
      { key: 'slot.speech.tts', label: '语音合成', description: 'TTS', category: 'speech', required_tags: ['tts'], sort_order: 70 },
      { key: 'slot.speech.asr', label: '语音识别', description: 'ASR', category: 'speech', required_tags: ['asr'], sort_order: 80 },
      { key: 'slot.music.gen', label: '音乐生成', description: '配乐', category: 'music_gen', sort_order: 90 },
    ],
    platforms: [
      {
        platform: 'tencent-tokenhub',
        display_name: '腾讯云 TokenHub',
        short_name: 'TokenHub',
        docs_url: 'https://cloud.tencent.com/tokenhub',
        default_region: 'ap-beijing',
        regions: ['ap-beijing', 'ap-shanghai'],
        setup_hint: '在腾讯云 TokenHub 获取 API Key',
        connected: true,
        enabled: true,
        region: 'ap-beijing',
        key_fingerprint: 'sk-th...88aa',
        unlocked_model_count: 9,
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
        summary: '主力对话模型',
        primary_category: 'text',
        categories: ['text'],
        capability_tags: ['chat', 'tools'],
        input_modalities: ['text'],
        output_modalities: ['text'],
        context_tokens: 128000,
        supports_streaming: true,
        supports_tools: true,
        available: true,
        channels_view: [
          {
            platform: 'official',
            upstream_model: 'deepseek-v3',
            driver: 'openai_chat_compat',
            official_public_code: 'deepseek-v3',
            official_points_enabled: true,
            official_status: 'available',
            pricing_hint: '2 积分/千字',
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
        canonical_id: 'qwen-max',
        display_name: '通义千问 Max',
        vendor: 'Alibaba',
        summary: '深度推理与中文写作旗舰',
        primary_category: 'text',
        categories: ['text'],
        capability_tags: ['writing'],
        input_modalities: ['text'],
        output_modalities: ['text'],
        context_tokens: 128000,
        available: false,
        channels_view: [
          {
            platform: 'official',
            upstream_model: 'qwen-max',
            driver: 'openai_chat_compat',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'official/qwen-max',
            available: false,
            billing_source: 'official_points',
          },
          {
            platform: 'aliyun-bailian',
            upstream_model: 'qwen-max',
            driver: 'openai_chat_compat',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'platform-key/aliyun-bailian/qwen-max',
            available: false,
            billing_source: 'user_platform_key',
          },
        ],
      },
      {
        canonical_id: 'seedance-pro',
        display_name: 'Seedance 1.0 Pro',
        vendor: 'ByteDance',
        summary: '高质量电影视频生成',
        primary_category: 'video_gen',
        categories: ['video_gen'],
        capability_tags: ['video', 't2v'],
        input_modalities: ['text', 'image'],
        output_modalities: ['video'],
        max_duration_sec: 10,
        available: false,
        channels_view: [
          {
            platform: 'volcengine-ark',
            upstream_model: 'seedance-1-0-pro',
            driver: 'ark_video_async',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'platform-key/volcengine-ark/seedance-pro',
            available: false,
            billing_source: 'user_platform_key',
          },
        ],
      },
    ],
    custom_models: [],
    preferences: {
      capability_slots: {},
      skip_byok_video_check: false,
    },
    official_enabled: true,
    ...overrides,
  }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.call.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function setInputValue(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLSelectElement
    ? HTMLSelectElement.prototype
    : input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

it('hides top 3-platform bar into top-right ··· menu, tests & saves Bailian API key, and updates unlocked counts', async () => {
  let state = makeCatalog()
  mocks.call.mockImplementation(async (operation: string, _params: Record<string, unknown>) => {
    if (operation === 'models.hub.catalog') return state
    if (operation === 'models.hub.platform.test') {
      return {
        platform: 'aliyun-bailian',
        reachable: true,
        status_code: 200,
        latency_ms: 95,
        models_detected: 15,
        message: '验证成功',
      }
    }
    if (operation === 'models.hub.platform.save') {
      state = {
        ...state,
        revision: 2,
        platforms: state.platforms.map(p => p.platform === 'aliyun-bailian'
          ? { ...p, connected: true, enabled: true, workspace_id: 'ws-alpha', key_fingerprint: 'sk-bl...0011', unlocked_model_count: 15 }
          : p),
      }
      return state
    }
    return state
  })

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))

  // Top 3-platform strip is no longer rendered prominently above Model Square
  expect(host.querySelector('.arkme-model-hub-platforms')).toBeNull()

  // Open top-right ··· -> 云平台密钥
  const moreBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-more]')!
  await act(async () => moreBtn.click())
  const platformsMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-menu-platforms]')!
  expect(platformsMenuBtn.textContent).toContain('已连 1/3')
  await act(async () => platformsMenuBtn.click())

  const listDialog = host.querySelector<HTMLElement>('[data-platforms-list-modal]')!
  expect(listDialog.textContent).toContain('已解锁 9 个模型')
  const bailianRow = listDialog.querySelector<HTMLElement>('[data-platform="aliyun-bailian"]')!
  const connectBtn = bailianRow.querySelector<HTMLButtonElement>('button')!
  expect(connectBtn.textContent).toBe('去配置')

  await act(async () => connectBtn.click())
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('阿里云百炼')
  expect(dialog.textContent).toContain('业务空间 ID')

  const keyInput = dialog.querySelector<HTMLInputElement>('input[type="password"]')!
  const wsInput = dialog.querySelector<HTMLInputElement>('input[type="text"]')!
  await act(async () => {
    setInputValue(keyInput, 'sk-bailian-live-key')
    setInputValue(wsInput, 'ws-alpha')
  })

  const testBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '测试连接')!
  await act(async () => testBtn.click())
  expect(dialog.textContent).toContain('连接成功')
  expect(dialog.textContent).toContain('95 ms')
  expect(dialog.textContent).toContain('检测到 15 个模型')

  const saveBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存')!
  await act(async () => saveBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.platform.save',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: expect.objectContaining({
        expected_revision: 1,
        platform: 'aliyun-bailian',
        workspace_id: 'ws-alpha',
        api_key: 'sk-bailian-live-key',
      }),
    }),
    expect.anything(),
  )
  // Returns cleanly to Cloud Platform Keys list modal with live updated count
  expect(host.querySelector('[data-platforms-list-modal]')?.textContent).toContain('已解锁 15 个模型')
})

it('filters across 6 categories, sets slot defaults, smart-identifies keys in model detail with unlock celebration, reorders channels, updates deduction policy, and adds custom model via ··· menu', async () => {
  let state = makeCatalog()
  mocks.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
    if (operation === 'models.hub.catalog') return state
    if (operation === 'models.hub.preferences.save') {
      const input = params.input as { preferences: CatalogQueryResponse['preferences'] }
      state = { ...state, revision: state.revision + 1, preferences: input.preferences }
      return state
    }
    if (operation === 'models.hub.platform.identifyKey') {
      return {
        matched: true,
        match_kind: 'cloud_platform',
        platform: 'volcengine-ark',
        platform_name: '火山方舟',
        region: 'cn-beijing',
        unlocked_models: [
          { canonical_id: 'seedance-pro', display_name: 'Seedance 1.0 Pro', primary_category: 'video_gen' },
          { canonical_id: 'doubao-seed-2', display_name: '豆包 Seed 2.1 Pro', primary_category: 'text' },
          { canonical_id: 'seedream-5', display_name: 'Seedream 5.5', primary_category: 'image_gen' },
        ],
        message: '已识别为火山方舟',
      }
    }
    if (operation === 'models.hub.platform.save') {
      state = {
        ...state,
        revision: state.revision + 1,
        platforms: state.platforms.map(p => p.platform === 'volcengine-ark'
          ? { ...p, connected: true, enabled: true, unlocked_model_count: 3 }
          : p),
        models: state.models.map(m => m.canonical_id === 'seedance-pro'
          ? { ...m, available: true, channels_view: m.channels_view.map(ch => ({ ...ch, available: true })) }
          : m),
      }
      return state
    }
    if (operation === 'models.hub.custom.save') {
      const input = params.input as { name: string; category: string; platform: string; driver: string; upstream_model: string }
      state = {
        ...state,
        revision: state.revision + 1,
        custom_models: [
          ...state.custom_models,
          {
            uid: 'cm-new',
            route: 'custom-model/cm-new',
            name: input.name,
            category: input.category,
            platform: input.platform,
            driver: input.driver,
            upstream_model: input.upstream_model,
            key_configured: true,
            disabled: false,
            available: true,
          },
        ],
      }
      return state
    }
    return state
  })

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))

  // All 6 category tabs & 9 capability slots rendered
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(6)
  const slotSelects = host.querySelectorAll('.arkme-model-hub-slots select')
  expect(slotSelects).toHaveLength(9)

  // Official points badge rendered natively on DeepSeek V3 card; 即我官方 filter hides locked non-official qwen-max
  const officialFilter = [...host.querySelectorAll<HTMLButtonElement>('.arkme-model-hub-filters button')].find(b => b.textContent === '即我官方')!
  await act(async () => officialFilter.click())
  expect(host.querySelector('[data-canonical-id="deepseek-v3"]')?.textContent).toContain('即我官方 · 积分')
  expect(host.querySelector('[data-canonical-id="qwen-max"]')).toBeNull()

  // 1-click "设为默认" on DeepSeek V3 updates slot.chat.main slot
  const dsCard = host.querySelector<HTMLElement>('[data-canonical-id="deepseek-v3"]')!
  const setDefaultBtn = [...dsCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '设为默认')!
  await act(async () => setDefaultBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.preferences.save',
    expect.objectContaining({
      input: {
        expected_revision: 1,
        preferences: {
          capability_slots: { 'slot.chat.main': 'platform-key/tencent-tokenhub/deepseek-v3' },
          skip_byok_video_check: false,
        },
      },
    }),
    expect.anything(),
  )
  expect(host.querySelector<HTMLElement>('[data-canonical-id="deepseek-v3"]')?.textContent).toContain('当前默认')

  // Open DeepSeek V3 detail modal -> promote second channel to first ("设为首选") -> saves model_channel_order
  const channelOrderBtn = [...host.querySelectorAll<HTMLButtonElement>('[data-canonical-id="deepseek-v3"] button')].find(b => b.textContent === '渠道/顺序')!
  await act(async () => channelOrderBtn.click())
  const dsDetail = host.querySelector<HTMLElement>('[data-model-detail-modal="deepseek-v3"]')!
  const promoteBtn = [...dsDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '设为首选')!
  await act(async () => promoteBtn.click())
  expect(mocks.call).toHaveBeenLastCalledWith(
    'models.hub.preferences.save',
    expect.objectContaining({
      input: expect.objectContaining({
        preferences: expect.objectContaining({
          model_channel_order: {
            'deepseek-v3': ['platform-key/tencent-tokenhub/deepseek-v3', 'official/deepseek-v3'],
          },
        }),
      }),
    }),
    expect.anything(),
  )
  const closeDetailBtn = [...dsDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => closeDetailBtn.click())

  // Switch back to 全部, switch to 视频生成 tab, click 输入 API Key -> opens Model Detail -> smart identifyKey + unlock celebration
  const allFilter = [...host.querySelectorAll<HTMLButtonElement>('.arkme-model-hub-filters button')].find(b => b.textContent === '全部')!
  await act(async () => allFilter.click())
  const videoTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('视频生成'))!
  await act(async () => videoTab.click())
  const seedanceCard = host.querySelector<HTMLElement>('[data-canonical-id="seedance-pro"]')!
  const inputKeyBtn = [...seedanceCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '输入 API Key')!
  await act(async () => inputKeyBtn.click())
  const detailDialog = host.querySelector<HTMLElement>('[data-model-detail-modal="seedance-pro"]')!
  const smartKeyInput = detailDialog.querySelector<HTMLInputElement>('input[type="password"]')!
  await act(async () => setInputValue(smartKeyInput, 'ark-smart-test-key'))
  const smartBindBtn = [...detailDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '自动识别并绑定')!
  await act(async () => smartBindBtn.click())

  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.platform.identifyKey',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: { api_key: 'ark-smart-test-key', canonical_id: 'seedance-pro' },
    }),
  )
  const banner = detailDialog.querySelector('[data-unlock-celebration]')!
  expect(banner.textContent).toContain('火山方舟')
  expect(banner.textContent).toContain('豆包 Seed 2.1 Pro')
  expect(banner.textContent).toContain('Seedream 5.5')
  const finishDetailBtn = [...detailDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => finishDetailBtn.click())

  // Global deduction policy: switch to 即我官方积分优先 & toggle auto_fallback_enabled & skip_byok_video_check
  const policyCard = host.querySelector<HTMLElement>('[data-billing-priority-card]')!
  const officialFirstBtn = [...policyCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '即我官方积分优先')!
  await act(async () => officialFirstBtn.click())
  expect(mocks.call).toHaveBeenLastCalledWith(
    'models.hub.preferences.save',
    expect.objectContaining({
      input: expect.objectContaining({
        preferences: expect.objectContaining({
          billing_priority: 'official_first',
          model_channel_order: {
            'deepseek-v3': ['platform-key/tencent-tokenhub/deepseek-v3', 'official/deepseek-v3'],
          },
        }),
      }),
    }),
    expect.anything(),
  )

  const policyCheckboxes = policyCard.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  await act(async () => policyCheckboxes[0]!.click())
  expect(mocks.call).toHaveBeenLastCalledWith(
    'models.hub.preferences.save',
    expect.objectContaining({
      input: expect.objectContaining({
        preferences: expect.objectContaining({
          billing_priority: 'official_first',
          auto_fallback_enabled: true,
        }),
      }),
    }),
    expect.anything(),
  )

  await act(async () => policyCheckboxes[1]!.click())
  expect(mocks.call).toHaveBeenLastCalledWith(
    'models.hub.preferences.save',
    expect.objectContaining({
      input: expect.objectContaining({
        preferences: expect.objectContaining({
          billing_priority: 'official_first',
          auto_fallback_enabled: true,
          skip_byok_video_check: true,
        }),
      }),
    }),
    expect.anything(),
  )

  // Add custom model via top-right ··· -> 自定义模型 -> + 添加自定义模型 / 兼容接口
  const moreBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-more]')!
  await act(async () => moreBtn.click())
  const customMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-menu-custom]')!
  await act(async () => customMenuBtn.click())
  const customListDialog = host.querySelector<HTMLElement>('[data-custom-models-list-modal]')!
  const addCustomBtn = [...customListDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('添加自定义模型'))!
  await act(async () => addCustomBtn.click())
  const customDialog = host.querySelector<HTMLElement>('[role="dialog"]')!
  const textInputs = customDialog.querySelectorAll<HTMLInputElement>('input')
  await act(async () => {
    setInputValue(textInputs[0]!, 'My New Video')
    setInputValue(textInputs[1]!, 'seedance-2-0')
  })
  const saveCustomBtn = [...customDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存自定义模型')!
  await act(async () => saveCustomBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.custom.save',
    expect.objectContaining({
      input: expect.objectContaining({
        name: 'My New Video',
        category: 'video_gen',
        platform: 'tencent-tokenhub',
        driver: 'tokenhub_wand_async',
        upstream_model: 'seedance-2-0',
      }),
    }),
    expect.anything(),
  )
  expect(host.querySelector('[data-custom-model-uid="cm-new"]')).not.toBeNull()
})

it('runs quick-try flow across confirmation_required -> confirmed: true -> running -> succeeded (video) and unconfigured -> platform key modal jump', async () => {
  const catalog = makeCatalog({
    models: makeCatalog().models.map(m => m.canonical_id === 'seedance-pro'
      ? {
        ...m,
        available: true,
        channels_view: m.channels_view.map(ch => ({ ...ch, available: true })),
      }
      : m),
  })
  let executeCalls = 0
  mocks.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
    if (operation === 'models.hub.catalog') return catalog
    if (operation === 'models.hub.media.execute') {
      executeCalls += 1
      const input = params.input as { confirmed?: boolean; prompt?: string }
      if (executeCalls === 1) {
        return {
          status: 'confirmation_required',
          async: false,
          confirmation: {
            required: true,
            summary: '将使用火山方舟 Seedance 1.0 Pro 生成 10 秒竖屏视频，预计消耗自有平台额度。',
            model_name: 'Seedance 1.0 Pro',
            platform: 'volcengine-ark',
            estimated_cost: '约 ¥4.0',
          },
        }
      }
      if (input.confirmed === true) {
        return {
          status: 'running',
          async: true,
          job: {
            job_uid: 'vid-quick-9',
            action: 'generate_video',
            model_name: 'Seedance 1.0 Pro',
            platform: 'volcengine-ark',
            billing_source: 'user_platform_key',
            status: 'running',
            progress_pct: 40,
          },
        }
      }
      return {
        status: 'unconfigured',
        async: false,
        guidance: {
          message: '请先配置阿里云百炼 API Key 以体验该能力。',
          recommended_platforms: ['aliyun-bailian'],
        },
      }
    }
    if (operation === 'models.hub.media.jobs') {
      return {
        job: {
          job_uid: 'vid-quick-9',
          action: 'generate_video',
          model_name: 'Seedance 1.0 Pro',
          platform: 'volcengine-ark',
          billing_source: 'user_platform_key',
          status: 'succeeded',
          progress_pct: 100,
          output_urls: ['https://cdn.example/demo.mp4'],
        },
      }
    }
    return catalog
  })

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))

  // Text card does NOT have 快速试用 button
  const dsCard = host.querySelector<HTMLElement>('[data-canonical-id="deepseek-v3"]')!
  expect([...dsCard.querySelectorAll('button')].some(b => b.textContent === '快速试用')).toBe(false)

  // Switch to 视频生成 tab -> available Seedance card has 快速试用
  const videoTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('视频生成'))!
  await act(async () => videoTab.click())
  const seedanceCard = host.querySelector<HTMLElement>('[data-canonical-id="seedance-pro"]')!
  const quickTryBtn = [...seedanceCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '快速试用')!
  await act(async () => quickTryBtn.click())

  const dialog = host.querySelector<HTMLElement>('[data-quick-try-modal]')!
  const promptArea = dialog.querySelector<HTMLTextAreaElement>('textarea')!
  const ratioSelect = dialog.querySelector<HTMLSelectElement>('select[aria-label="画面比例"]')!
  const durationSelect = dialog.querySelector<HTMLSelectElement>('select[aria-label="视频时长"]')!
  await act(async () => {
    setInputValue(promptArea, '航拍日出雪山')
    setInputValue(ratioSelect, '9:16')
    setInputValue(durationSelect, '10')
  })

  // Step 1: submit -> confirmation_required
  const runBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '开始生成')!
  await act(async () => runBtn.click())
  expect(dialog.querySelector('[data-media-card-status="confirmation_required"]')?.textContent)
    .toContain('将使用火山方舟 Seedance 1.0 Pro 生成 10 秒竖屏视频')

  // Step 2: click 确认生成 -> sends confirmed: true -> running with progress_pct 40
  const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '确认生成')!
  await act(async () => confirmBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.media.execute',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: expect.objectContaining({
        action: 'generate_video',
        route: 'platform-key/volcengine-ark/seedance-pro',
        prompt: '航拍日出雪山',
        aspect_ratio: '9:16',
        duration_sec: 10,
        confirmed: true,
      }),
    }),
  )
  const progressBar = dialog.querySelector<HTMLElement>('[role="progressbar"]')!
  expect(progressBar.getAttribute('aria-valuenow')).toBe('40')

  // Step 3: click 刷新状态 -> calls models.hub.media.jobs refresh:true -> succeeded <video controls>
  const refreshBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '刷新状态')!
  await act(async () => refreshBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.media.jobs',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: { job_uid: 'vid-quick-9', refresh: true },
    }),
    expect.any(AbortSignal),
  )
  const videoEl = dialog.querySelector<HTMLVideoElement>('video')!
  expect(videoEl).not.toBeNull()
  expect(videoEl.getAttribute('src')).toBe('https://cdn.example/demo.mp4')
  expect(videoEl.hasAttribute('controls')).toBe(true)

  // Step 4: trigger unconfigured response -> click 去填 API Key jumps directly to 阿里云百炼 platform modal
  await act(async () => runBtn.click())
  const unconfiguredCard = dialog.querySelector<HTMLElement>('[data-media-card-status="unconfigured"]')!
  expect(unconfiguredCard.textContent).toContain('请先配置阿里云百炼 API Key')
  expect(unconfiguredCard.textContent).toContain('阿里云百炼')
  const jumpBtn = [...unconfiguredCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '去填 API Key')!
  await act(async () => jumpBtn.click())
  expect(host.querySelector('[data-quick-try-modal]')).toBeNull()
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain('阿里云百炼')
})

it('renders ModelHubMediaCard standalone across image gallery, audio/music with title, text output, and cancel job', async () => {
  const onUpdate = vi.fn()
  mocks.call.mockImplementation(async (operation: string) => {
    if (operation === 'models.hub.media.cancel') {
      return {
        job: {
          job_uid: 'job-audio-1',
          action: 'generate_music',
          status: 'canceled',
        },
      }
    }
    return {}
  })

  // Image gallery + audio + text succeeded
  await act(async () => root.render(
    <ModelHubMediaCard
      scope="prod:11"
      modelLabel="全能创作模型"
      billingSource="official_points"
      response={{
        status: 'succeeded',
        async: false,
        job: {
          job_uid: 'job-all-1',
          action: 'generate_image',
          status: 'succeeded',
          result_text: '画面描述：金色日落映照海面。',
          outputs: [
            { kind: 'image', url: 'https://cdn.example/pic-1.png', title: 'Sunset 1' },
            { kind: 'audio', url: 'https://cdn.example/song-1.mp3', title: '海边微风 BGM' },
          ],
        },
      }}
    />,
  ))
  expect(host.textContent).toContain('全能创作模型')
  expect(host.textContent).toContain('即我官方积分')
  expect(host.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe('https://cdn.example/pic-1.png')
  expect(host.querySelector<HTMLAudioElement>('audio')?.getAttribute('src')).toBe('https://cdn.example/song-1.mp3')
  expect(host.textContent).toContain('海边微风 BGM')
  expect(host.textContent).toContain('画面描述：金色日落映照海面。')

  // Queued state + 取消任务 button
  await act(async () => root.render(
    <ModelHubMediaCard
      scope="prod:11"
      modelLabel="音乐模型"
      response={{
        status: 'queued',
        async: true,
        job: {
          job_uid: 'job-audio-1',
          action: 'generate_music',
          status: 'queued',
          progress_pct: 15,
        },
      }}
      onUpdate={onUpdate}
    />,
  ))
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('15')
  const cancelJobBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '取消任务')!
  await act(async () => cancelJobBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.media.cancel',
    {
      expectedAccountScope: 'prod:11',
      input: { job_uid: 'job-audio-1' },
    },
    expect.any(AbortSignal),
  )
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'canceled', async: false }))
})

it('renders jotmo-intelligent wire output_assets, text_output, and official estimated_points_hint', async () => {
  await act(async () => root.render(
    <ModelHubMediaCard
      scope="prod:11"
      response={{
        status: 'confirmation_required',
        async: false,
        confirmation: {
          action: 'generate_music',
          model_name: 'Mureka Music V9',
          route: 'managed-ai/mureka-music-v9',
          platform: 'tencent-tokenhub',
          billing_source: 'official_points',
          summary: '将调用「Mureka Music V9」执行本次任务，预计消耗 88 积分（即我官方积分），是否继续？',
          estimated_points_hint: '88 积分',
          estimated_nano_cny: 880_000_000,
          can_remember: false,
        },
      }}
      onConfirm={() => {}}
    />,
  ))
  expect(host.textContent).toContain('Mureka Music V9')
  expect(host.textContent).toContain('88 积分')
  expect(host.textContent).toContain('预计消耗 88 积分')

  await act(async () => root.render(
    <ModelHubMediaCard
      scope="prod:11"
      response={{
        status: 'succeeded',
        async: false,
        job: {
          job_uid: 'job-go-wire-1',
          action: 'generate_image',
          status: 'succeeded',
          model_name: '混元生图 3.5',
          billing_source: 'official_points',
          text_output: '来自后端 text_output 字段的说明',
          output_assets: [
            { asset_ref: 'oss://bucket/k1', url: 'https://cdn.example/go-wire-img.png', mime_type: 'image/png', title: '官方海报' },
          ],
        },
      }}
    />,
  ))
  expect(host.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe('https://cdn.example/go-wire-img.png')
  expect(host.textContent).toContain('来自后端 text_output 字段的说明')
})

it('renders dynamic NEW Spotlight strip, card/detail lifecycle badges, targeted deprecation banner with 1-click migration, and grouped aggregator/vendor_direct platforms with MiMo auto-region inference', async () => {
  const now = Date.now()
  const futureNewUntil = now + 10 * 86_400_000
  const expiredNewUntil = now - 86_400_000
  const sunsetMs = Date.parse('2026-12-25T00:00:00+08:00')

  let state = makeCatalog({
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
        setup_hint: '在美团 LongCat 开放平台获取 API Key',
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
        connected: false,
        enabled: false,
        region: 'payg',
        unlocked_model_count: 0,
      },
    ],
    models: [
      {
        ...makeCatalog().models[0]!,
        lifecycle: {
          status: 'deprecated',
          sunset_at: sunsetMs,
          replacement_canonical_id: 'mimo-v2-pro',
          replacement_display_name: 'MiMo V2 Pro',
          deprecation_notice: 'DeepSeek V3 旧通道将于 12月25日下架，建议立即迁移。',
          notice_url: 'https://docs.example/deprecation',
        },
      },
      {
        canonical_id: 'mimo-v2-pro',
        display_name: 'MiMo V2 Pro',
        vendor: 'Xiaomi',
        summary: '小米新一代旗舰推理与代码模型',
        primary_category: 'text',
        categories: ['text'],
        capability_tags: ['chat', 'tools', 'reasoning'],
        input_modalities: ['text'],
        output_modalities: ['text'],
        context_tokens: 256000,
        supports_streaming: true,
        supports_tools: true,
        available: true,
        lifecycle: {
          status: 'active',
          launched_at: now - 86_400_000,
          new_until: futureNewUntil,
        },
        channels_view: [
          {
            platform: 'xiaomi-mimo',
            upstream_model: 'mimo-v2-pro',
            driver: 'openai_chat_compat',
            official_points_enabled: false,
            official_status: 'coming_soon',
            route: 'platform-key/xiaomi-mimo/mimo-v2-pro',
            available: true,
            billing_source: 'user_platform_key',
          },
        ],
      },
      {
        ...makeCatalog().models[1]!,
        lifecycle: {
          status: 'active',
          new_until: expiredNewUntil,
        },
      },
    ],
    highlights: {
      new_models: [
        {
          canonical_id: 'mimo-v2-pro',
          display_name: 'MiMo V2 Pro',
          vendor: 'Xiaomi',
          summary: '小米新一代旗舰推理与代码模型',
          primary_category: 'text',
          launched_at: now - 86_400_000,
          new_until: futureNewUntil,
          available: true,
        },
      ],
      affected_deprecations: [
        {
          canonical_id: 'deepseek-v3',
          display_name: 'DeepSeek V3',
          status: 'deprecated',
          sunset_at: sunsetMs,
          deprecation_notice: 'DeepSeek V3 旧通道将于 12月25日下架，建议立即迁移。',
          notice_url: 'https://docs.example/deprecation',
          replacement_canonical_id: 'mimo-v2-pro',
          replacement_display_name: 'MiMo V2 Pro',
          affected_slots: ['slot.chat.main'],
          can_auto_migrate: true,
        },
      ],
    },
  })

  mocks.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
    if (operation === 'models.hub.catalog') return state
    if (operation === 'models.hub.migration.apply') {
      const { highlights: _old, ...rest } = state
      state = {
        ...rest,
        revision: state.revision + 1,
        preferences: {
          ...state.preferences,
          capability_slots: { 'slot.chat.main': 'platform-key/xiaomi-mimo/mimo-v2-pro' },
        },
        highlights: {
          ...(state.highlights?.new_models ? { new_models: state.highlights.new_models } : {}),
        },
      }
      return state
    }
    if (operation === 'models.hub.platform.save') {
      const input = params.input as { platform: string; region?: string }
      state = {
        ...state,
        revision: state.revision + 1,
        platforms: state.platforms.map(p => p.platform === input.platform
          ? { ...p, connected: true, enabled: true, region: input.region ?? p.region, unlocked_model_count: 2 }
          : p),
      }
      return state
    }
    return state
  })

  // 1. Render Preferences section first -> Deprecation banner IS shown, Spotlight strip is NOT shown
  await act(async () => root.render(<ModelHubPanel scope="prod:11" activeSection="preferences" />))
  expect(host.querySelector('[data-model-hub-deprecation-banner]')).not.toBeNull()
  expect(host.querySelector('[data-model-hub-spotlight]')).toBeNull()

  // 2. Render Model Square section -> Spotlight strip + card badges + deprecation banner all shown
  await act(async () => root.render(<ModelHubPanel scope="prod:11" activeSection="square" />))
  const spotlight = host.querySelector<HTMLElement>('[data-model-hub-spotlight]')!
  expect(spotlight.textContent).toContain('最新接入')
  expect(spotlight.textContent).toContain('NEW')
  expect(spotlight.textContent).toContain('MiMo V2 Pro')

  // Card badges: MiMo V2 Pro has NEW; qwen-max (expired) has no NEW; DeepSeek V3 has amber 12月25日下架
  expect(host.querySelector('[data-canonical-id="mimo-v2-pro"] [data-badge-new]')).not.toBeNull()
  expect(host.querySelector('[data-canonical-id="qwen-max"] [data-badge-new]')).toBeNull()
  expect(host.querySelector('[data-canonical-id="deepseek-v3"] [data-badge-deprecation]')?.textContent).toBe('12月25日下架')

  // Clicking Spotlight card opens MiMo V2 Pro detail modal with NEW badge
  const spotlightCard = spotlight.querySelector<HTMLButtonElement>('[data-spotlight-model="mimo-v2-pro"]')!
  await act(async () => spotlightCard.click())
  const mimoDetail = host.querySelector<HTMLElement>('[data-model-detail-modal="mimo-v2-pro"]')!
  expect(mimoDetail.querySelector('[data-detail-badge-new]')).not.toBeNull()
  const closeMimoBtn = [...mimoDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => closeMimoBtn.click())

  // Open deprecated DeepSeek V3 detail modal -> shows deprecation callout & 1-click migration button
  const dsCardMain = host.querySelector<HTMLButtonElement>('[data-canonical-id="deepseek-v3"] .arkme-model-hub-card-main')!
  await act(async () => dsCardMain.click())
  const dsDetail = host.querySelector<HTMLElement>('[data-model-detail-modal="deepseek-v3"]')!
  expect(dsDetail.querySelector('[data-detail-deprecation]')?.textContent).toContain('DeepSeek V3 旧通道将于 12月25日下架')
  expect(dsDetail.querySelector('[data-detail-migrate-to="mimo-v2-pro"]')?.textContent).toContain('一键迁移至 MiMo V2 Pro')
  const closeDsBtn = [...dsDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => closeDsBtn.click())

  // Click targeted Deprecation Banner's 1-click migration button -> calls models.hub.migration.apply and clears banner
  const banner = host.querySelector<HTMLElement>('[data-model-hub-deprecation-banner]')!
  expect(banner.textContent).toContain('12月25日下架')
  expect(banner.textContent).toContain('主对话 / Arko 主脑')
  expect(banner.querySelector('a')?.getAttribute('href')).toBe('https://docs.example/deprecation')
  const migrateBtn = banner.querySelector<HTMLButtonElement>('[data-migrate-from="deepseek-v3"]')!
  expect(migrateBtn.textContent).toBe('一键迁移至 MiMo V2 Pro')
  await act(async () => migrateBtn.click())

  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.migration.apply',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: {
        expected_revision: 1,
        from_canonical_id: 'deepseek-v3',
        to_canonical_id: 'mimo-v2-pro',
      },
    }),
    expect.anything(),
  )
  expect(host.querySelector('[data-model-hub-deprecation-banner]')).toBeNull()

  // 3. Open top-right ··· -> 平台与厂商密钥 -> grouped into 聚合云平台 & 模型官网直连 (美团 LongCat + 小米 MiMo)
  const moreBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-more]')!
  await act(async () => moreBtn.click())
  const platformsMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-menu-platforms]')!
  expect(platformsMenuBtn.textContent).toContain('平台与厂商密钥')
  await act(async () => platformsMenuBtn.click())

  const listDialog = host.querySelector<HTMLElement>('[data-platforms-list-modal]')!
  const aggregatorGroup = listDialog.querySelector<HTMLElement>('[data-platform-group="aggregator"]')!
  const vendorDirectGroup = listDialog.querySelector<HTMLElement>('[data-platform-group="vendor_direct"]')!
  expect(aggregatorGroup.textContent).toContain('聚合云平台')
  expect(aggregatorGroup.querySelector('[data-platform="tencent-tokenhub"]')).not.toBeNull()
  expect(vendorDirectGroup.textContent).toContain('模型官网直连')
  expect(vendorDirectGroup.querySelector('[data-platform="meituan-longcat"]')).not.toBeNull()
  expect(vendorDirectGroup.querySelector('[data-platform="xiaomi-mimo"]')).not.toBeNull()

  // Configure 小米 MiMo -> verify Chinese region labels & auto-infer token-plan-cn on tp- key paste
  const mimoRow = vendorDirectGroup.querySelector<HTMLElement>('[data-platform="xiaomi-mimo"]')!
  await act(async () => mimoRow.querySelector<HTMLButtonElement>('button')!.click())
  const mimoEditor = host.querySelector<HTMLElement>('[role="dialog"]')!
  const regionSelect = mimoEditor.querySelector<HTMLSelectElement>('select')!
  expect([...regionSelect.options].map(o => [o.value, o.textContent])).toEqual([
    ['payg', '按量付费 (sk-)'],
    ['token-plan-cn', 'Token Plan 订阅 (tp-)'],
  ])
  expect(regionSelect.value).toBe('payg')

  const keyInput = mimoEditor.querySelector<HTMLInputElement>('input[type="password"]')!
  await act(async () => setInputValue(keyInput, 'tp-mimo-subscription-key'))
  expect(regionSelect.value).toBe('token-plan-cn')
  expect(mimoEditor.querySelector('[data-inferred-region-hint]')?.textContent).toContain('Token Plan 订阅 (tp-)')

  const saveBtn = [...mimoEditor.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存')!
  await act(async () => saveBtn.click())
  expect(mocks.call).toHaveBeenCalledWith(
    'models.hub.platform.save',
    expect.objectContaining({
      expectedAccountScope: 'prod:11',
      input: expect.objectContaining({
        platform: 'xiaomi-mimo',
        region: 'token-plan-cn',
        api_key: 'tp-mimo-subscription-key',
      }),
    }),
    expect.anything(),
  )
})

it('rejects stale Quick Try media-card refresh updates after closing and opening another model Quick Try', async () => {
  const catalog = makeCatalog()
  catalog.models.push(
    {
      canonical_id: 'hy-image-3.5',
      display_name: '混元生图 3.5',
      vendor: '腾讯混元',
      primary_category: 'image_gen',
      categories: ['image_gen'],
      summary: '生图模型 A',
      input_modalities: ['text'],
      output_modalities: ['image'],
      capability_tags: ['image_gen'],
      sort_order: 20,
      available: true,
      channels_view: [
        {
          platform: 'tencent-tokenhub',
          driver: 'openai_image_compat',
          upstream_model: 'hy-image-3.5',
          route: 'platform-key/tencent-tokenhub/hy-image-3.5',
          available: true,
          billing_source: 'user_platform_key',
        },
      ],
    },
    {
      canonical_id: 'flux-alt',
      display_name: 'Flux Alt',
      vendor: 'Black Forest',
      primary_category: 'image_gen',
      categories: ['image_gen'],
      summary: '备用生图模型',
      input_modalities: ['text'],
      output_modalities: ['image'],
      capability_tags: ['image_gen'],
      sort_order: 21,
      available: true,
      channels_view: [
        {
          platform: 'tencent-tokenhub',
          driver: 'openai_image_compat',
          upstream_model: 'flux-alt',
          route: 'platform-key/tencent-tokenhub/flux-alt',
          available: true,
          billing_source: 'user_platform_key',
        },
      ],
    },
  )
  let resolveRefresh: ((value: unknown) => void) | undefined
  mocks.call.mockImplementation(async (method: string, payload?: Record<string, unknown>) => {
    if (method === 'models.hub.catalog') return catalog
    if (method === 'models.hub.media.execute') {
      const route = (payload?.input as { route?: string } | undefined)?.route
      if (route === 'platform-key/tencent-tokenhub/hy-image-3.5') {
        return {
          status: 'running',
          async: true,
          job: {
            job_uid: 'job-model-a',
            action: 'generate_image',
            canonical_id: 'hy-image-3.5',
            model_name: '混元生图 3.5',
            platform: 'tencent-tokenhub',
            status: 'running',
            billing_source: 'user_key',
          },
        }
      }
      return {
        status: 'succeeded',
        async: false,
        job: {
          job_uid: 'job-model-b',
          action: 'generate_image',
          canonical_id: 'flux-alt',
          model_name: 'Flux Alt',
          platform: 'tencent-tokenhub',
          status: 'succeeded',
          billing_source: 'user_key',
          output_urls: ['https://oss.example/model-b.png'],
        },
      }
    }
    if (method === 'models.hub.media.jobs') {
      return await new Promise(resolve => {
        resolveRefresh = resolve
      })
    }
    return catalog
  })

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))
  const imageTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('图片生成'))!
  await act(async () => imageTab.click())

  // Open Quick Try for Model A (hy-image-3.5) and submit a running job
  const cardA = host.querySelector<HTMLElement>('[data-canonical-id="hy-image-3.5"]')!
  const tryBtnA = [...cardA.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '快速试用')!
  await act(async () => tryBtnA.click())
  const dialogA = host.querySelector<HTMLElement>('[data-quick-try-modal]')!
  const promptA = dialogA.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => setInputValue(promptA, 'sunset A'))
  const startBtnA = [...dialogA.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '开始生成')!
  await act(async () => startBtnA.click())

  // Trigger manual refresh on Model A's media card (remains in-flight)
  const refreshBtn = [...dialogA.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '刷新状态')!
  await act(async () => refreshBtn.click())
  expect(resolveRefresh).toBeTypeOf('function')

  // Close Quick Try while manual refresh is still pending and open Model B (flux-alt)
  const closeBtnA = [...dialogA.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '关闭')!
  await act(async () => closeBtnA.click())
  const cardB = host.querySelector<HTMLElement>('[data-canonical-id="flux-alt"]')!
  const tryBtnB = [...cardB.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '快速试用')!
  await act(async () => tryBtnB.click())
  const dialogB = host.querySelector<HTMLElement>('[data-quick-try-modal]')!
  const promptB = dialogB.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => setInputValue(promptB, 'mountain B'))
  const startBtnB = [...dialogB.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '开始生成')!
  await act(async () => startBtnB.click())

  expect(dialogB.querySelector('img')?.getAttribute('src')).toBe('https://oss.example/model-b.png')

  // Resolve Model A's stale refresh response -> must NOT overwrite Model B's card
  await act(async () => {
    resolveRefresh?.({
      job: {
        job_uid: 'job-model-a',
        action: 'generate_image',
        canonical_id: 'hy-image-3.5',
        model_name: '混元生图 3.5',
        platform: 'tencent-tokenhub',
        status: 'succeeded',
        billing_source: 'user_key',
        output_urls: ['https://oss.example/stale-model-a.png'],
      },
    })
  })
  expect(dialogB.querySelector('img')?.getAttribute('src')).toBe('https://oss.example/model-b.png')
  expect(dialogB.textContent).not.toContain('混元生图 3.5')
})

it('renders system_infra category, differentiated official badges, used_by_scenes, and read-only detail without API Key or slot binding', async () => {
  const catalog = makeCatalog({
    categories: [
      ...makeCatalog().categories,
      { key: 'system_infra', label: '系统内置引擎', description: '语义向量、声纹与审核', sort_order: 70 },
    ],
  })
  catalog.models.push(
    {
      canonical_id: 'qwen3-tts-instruct-flash',
      display_name: '通义千问 3-TTS 风格朗读',
      vendor: '阿里通义',
      summary: '系统默认语音朗读',
      primary_category: 'speech',
      categories: ['speech'],
      capability_tags: ['tts'],
      input_modalities: ['text'],
      output_modalities: ['audio'],
      used_by_scenes: ['Arko 对话朗读默认引擎'],
      available: true,
      official_available: true,
      official_pricing_hint: '系统内置官方朗读 · 免配置 Key · 不扣积分',
      active_route: 'official/qwen3-tts-instruct-flash',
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
      used_by_scenes: ['录音文件转写', '多语种会议纪要转写'],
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
          route: '',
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
      summary: '声纹分离与多说话人聚类',
      primary_category: 'system_infra',
      categories: ['system_infra'],
      capability_tags: ['voiceprint', 'diarization', 'self-hosted'],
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
          route: '',
          available: true,
          read_only: true,
          billing_source: 'official_managed_infra',
          display_label: '系统内置 · 免费',
        },
      ],
    },
    {
      canonical_id: 'apple-sound-analysis-v1',
      display_name: 'Apple SoundAnalysis 环境声识别',
      vendor: 'Apple',
      summary: '设备本地环境声识别',
      primary_category: 'system_infra',
      categories: ['system_infra'],
      capability_tags: ['sound-analysis', 'on-device'],
      input_modalities: ['audio'],
      output_modalities: ['text'],
      used_by_scenes: ['录制背景环境音自动打标'],
      deployment_mode: 'on_device',
      read_only_transparency: true,
      available: true,
      official_available: true,
      channels_view: [
        {
          platform: 'apple-on-device',
          upstream_model: 'SNClassifySoundRequest.version1',
          driver: 'apple_sound_analysis',
          official_points_enabled: false,
          official_status: 'available',
          route: '',
          available: true,
          read_only: true,
          billing_source: 'on_device',
          display_label: '端侧本地 · 免费',
        },
      ],
    },
  )

  mocks.call.mockImplementation(async (method: string) => {
    if (method === 'models.hub.catalog') return catalog
    return catalog
  })

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(7)

  // Switch to 语音模型 tab: check free official TTS badge & read-only quota ASR card
  const speechTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('语音模型'))!
  await act(async () => speechTab.click())

  const ttsCard = host.querySelector<HTMLElement>('[data-canonical-id="qwen3-tts-instruct-flash"]')!
  expect(ttsCard.textContent).toContain('即我官方 · 免费')
  expect(ttsCard.textContent).toContain('平台在用：Arko 对话朗读默认引擎')
  expect(ttsCard.textContent).toContain('设为默认')

  const asrCard = host.querySelector<HTMLElement>('[data-canonical-id="volcengine-saasr"]')!
  expect(asrCard.textContent).toContain('即我官方 · 时长权益')
  expect(asrCard.textContent).toContain('平台在用：录音文件转写、多语种会议纪要转写')
  expect(asrCard.textContent).toContain('查看说明')
  expect(asrCard.textContent).not.toContain('输入 API Key')
  expect(asrCard.textContent).not.toContain('快速试用')
  expect(asrCard.textContent).not.toContain('设为默认')

  // ASR slot selector MUST NOT include read-only volcengine-saasr
  const asrSelect = host.querySelector<HTMLSelectElement>('select[aria-label="语音识别"]')!
  expect([...asrSelect.options].some(opt => opt.textContent?.includes('火山豆包录音文件识别'))).toBe(false)

  // Open read-only ASR detail modal -> shows used_by_scenes, 平台内置 badge, no Smart API Key form
  const viewInfoBtn = [...asrCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '查看说明')!
  await act(async () => viewInfoBtn.click())
  const asrDetail = host.querySelector<HTMLElement>('[data-model-detail-modal="volcengine-saasr"]')!
  expect(asrDetail.querySelector('[data-detail-used-by-scenes]')?.textContent).toContain('录音文件转写')
  expect(asrDetail.textContent).toContain('按时长权益计费')
  expect(asrDetail.textContent).toContain('平台内置')
  expect(asrDetail.querySelector('[data-detail-readonly-note]')).not.toBeNull()
  expect(asrDetail.querySelector('.arkme-model-hub-smart-key-box')).toBeNull()
  const closeAsrBtn = [...asrDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => closeAsrBtn.click())

  // Switch to 系统内置引擎 tab & verify zero duplicate deployment tags
  const infraTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('系统内置引擎'))!
  await act(async () => infraTab.click())
  const vpCard = host.querySelector<HTMLElement>('[data-canonical-id="selfhosted-voiceprint"]')!
  expect(vpCard.textContent).toContain('系统内置 · 免费')
  expect(vpCard.textContent).toContain('查看说明')
  expect(vpCard.querySelector('.arkme-model-hub-status-pill.deployment')).toBeNull()
  const vpTags = [...vpCard.querySelectorAll('.arkme-model-hub-tag')].map(el => el.textContent)
  expect(vpTags).toEqual(['voiceprint', 'diarization'])

  const soundCard = host.querySelector<HTMLElement>('[data-canonical-id="apple-sound-analysis-v1"]')!
  expect(soundCard.textContent).toContain('端侧本地 · 免费')
  expect(soundCard.querySelector('.arkme-model-hub-status-pill.deployment')).toBeNull()
  const soundTags = [...soundCard.querySelectorAll('.arkme-model-hub-tag')].map(el => el.textContent)
  expect(soundTags).toEqual(['sound-analysis'])
  const onDeviceOccurrences = (soundCard.textContent ?? '').split('端侧本地').length - 1
  expect(onDeviceOccurrences).toBe(1)

  // Open on-device detail modal -> channel row must NOT duplicate 端侧本地 badge next to 端侧本地 · 免费
  const soundViewBtn = [...soundCard.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '查看说明')!
  await act(async () => soundViewBtn.click())
  const soundDetail = host.querySelector<HTMLElement>('[data-model-detail-modal="apple-sound-analysis-v1"]')!
  expect(soundDetail.querySelector('.arkme-model-hub-status-pill.builtin')).toBeNull()
  const closeSoundBtn = [...soundDetail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '完成')!
  await act(async () => closeSoundBtn.click())

  // Open Custom Model modal while on system_infra tab -> category defaults away from system_infra & excludes it
  const moreBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-more]')!
  await act(async () => moreBtn.click())
  const customMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-hub-menu-custom]')!
  await act(async () => customMenuBtn.click())
  const addCustomBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('添加自定义模型'))!
  await act(async () => addCustomBtn.click())
  const catOptions = [...host.querySelectorAll<HTMLOptionElement>('[role="dialog"] select option')].map(o => o.value)
  expect(catOptions).not.toContain('system_infra')
})

it('hides channel reorder controls when model-level read_only_transparency is set even if channels carry non-empty routes', async () => {
  const catalog = makeCatalog()
  catalog.models.push({
    canonical_id: 'readonly-dual-route',
    display_name: '只读双渠道测试模型',
    vendor: '即我内置',
    summary: '模型级只读边界测试',
    primary_category: 'text',
    categories: ['text'],
    capability_tags: ['chat'],
    input_modalities: ['text'],
    output_modalities: ['text'],
    read_only_transparency: true,
    available: true,
    official_available: true,
    channels_view: [
      {
        platform: 'official',
        upstream_model: 'readonly-a',
        driver: 'openai_chat_compat',
        official_points_enabled: false,
        official_status: 'available',
        route: 'official/readonly-a',
        available: true,
        billing_source: 'official_managed_infra',
      },
      {
        platform: 'tencent-tokenhub',
        upstream_model: 'readonly-b',
        driver: 'openai_chat_compat',
        official_points_enabled: false,
        official_status: 'available',
        route: 'platform-key/tencent-tokenhub/readonly-b',
        available: true,
        billing_source: 'user_platform_key',
      },
    ],
  })
  mocks.call.mockImplementation(async (method: string) => (method === 'models.hub.catalog' ? catalog : catalog))

  await act(async () => root.render(<ModelHubPanel scope="prod:11" />))
  const card = host.querySelector<HTMLElement>('[data-canonical-id="readonly-dual-route"]')!
  const viewBtn = [...card.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '查看说明')!
  await act(async () => viewBtn.click())

  const detail = host.querySelector<HTMLElement>('[data-model-detail-modal="readonly-dual-route"]')!
  expect(detail.textContent).not.toContain('设为首选')
  expect(detail.textContent).not.toContain('首选扣减')
  expect(detail.textContent).toContain('平台内置')
})
