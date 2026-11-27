import { expect, it, vi } from 'vitest'
import {
  MODEL_HUB_CAPABILITIES_SECTION,
  buildModelHubCapabilitiesPrompt,
  registerModelHubCapabilitiesContext,
  registerModelHubTools,
  type ModelHubToolsServicePort,
} from '../src/model-hub-tools.js'

interface RegisteredTool {
  name: string
  execute: (args: Record<string, unknown>, exec: { callId?: string; signal?: AbortSignal }) => Promise<string>
}

function registerFixture(service: ModelHubToolsServicePort, profile: 'business' | 'disabled' = 'business') {
  const registered = new Map<string, RegisteredTool>()
  const ctx = {
    tools: {
      register: vi.fn((tool: RegisteredTool) => {
        registered.set(tool.name, tool)
      }),
    },
  }
  registerModelHubTools(ctx as never, service, profile)
  return { ctx, registered }
}

it('registers all 6 semantic capability tools plus arkme_media_job_status and honors disabled profile', () => {
  const service: ModelHubToolsServicePort = {
    executeModelHubMedia: vi.fn(),
    queryModelHubMediaJobs: vi.fn(),
  }
  const enabled = registerFixture(service, 'business')
  expect([...enabled.registered.keys()].sort()).toEqual([
    'arkme_analyze_media',
    'arkme_generate_image',
    'arkme_generate_music',
    'arkme_generate_video',
    'arkme_media_job_status',
    'arkme_synthesize_speech',
    'arkme_transcribe_audio',
  ])

  const disabled = registerFixture(service, 'disabled')
  expect(disabled.registered.size).toBe(0)
})

it('executes analyze_media, generate_image, generate_music, synthesize_speech, and transcribe_audio with exact action payloads', async () => {
  const executeModelHubMedia = vi.fn(async (_scope, input) => ({
    status: 'succeeded',
    async: false,
    job: {
      job_uid: `job-${input.action}`,
      action: input.action,
      status: 'succeeded',
      result_text: input.action === 'analyze_media' ? '图中有一只橘猫' : undefined,
      output_urls: ['https://cdn.example/out.png'],
    },
  }))
  const queryModelHubMediaJobs = vi.fn()
  const { registered } = registerFixture({ executeModelHubMedia, queryModelHubMediaJobs })

  const analyze = JSON.parse(await registered.get('arkme_analyze_media')!.execute(
    { question: '图片里有什么？', asset_refs: ['asset-1'], model_hint: 'qwen-vl' },
    { callId: 'call-1' },
  ))
  expect(analyze.ok).toBe(true)
  expect(analyze.status).toBe('succeeded')
  expect(analyze.job.result_text).toBe('图中有一只橘猫')
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, {
    action: 'analyze_media',
    question: '图片里有什么？',
    asset_refs: ['asset-1'],
    model_hint: 'qwen-vl',
    operation_uid: 'call-1',
  }, undefined)

  const img = JSON.parse(await registered.get('arkme_generate_image')!.execute(
    { prompt: '海边日落', aspect_ratio: '16:9', count: 2 },
    { callId: 'call-2' },
  ))
  expect(img.ok).toBe(true)
  expect(img.markdown_preview).toContain('![生成图片 1](https://cdn.example/out.png)')
  expect(img.presentation_hint).toContain('Markdown')
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, {
    action: 'generate_image',
    prompt: '海边日落',
    aspect_ratio: '16:9',
    count: 2,
    operation_uid: 'call-2',
  }, undefined)

  await registered.get('arkme_generate_music')!.execute(
    { prompt: '轻快爵士钢琴', instrumental: true, duration_sec: 30 },
    { callId: 'call-3' },
  )
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, {
    action: 'generate_music',
    prompt: '轻快爵士钢琴',
    instrumental: true,
    duration_sec: 30,
    operation_uid: 'call-3',
  }, undefined)

  await registered.get('arkme_synthesize_speech')!.execute(
    { text: '你好，欢迎使用即我', voice_id: 'zh_female_1', speed: 1.1, format: 'mp3' },
    { callId: 'call-4' },
  )
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, {
    action: 'synthesize_speech',
    text: '你好，欢迎使用即我',
    voice_id: 'zh_female_1',
    speed: 1.1,
    format: 'mp3',
    operation_uid: 'call-4',
  }, undefined)

  await registered.get('arkme_transcribe_audio')!.execute(
    { audio_asset: 'audio-99', language: 'zh' },
    { callId: 'call-5' },
  )
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, {
    action: 'transcribe_audio',
    audio_asset: 'audio-99',
    language: 'zh',
    operation_uid: 'call-5',
  }, undefined)
})

it('handles video confirmation_required, confirmed async running, and arkme_media_job_status polling', async () => {
  const executeModelHubMedia = vi.fn()
    .mockResolvedValueOnce({
      status: 'confirmation_required',
      async: false,
      confirmation: {
        required: true,
        model_name: 'Seedance 1.0 Pro',
        platform: 'volcengine-ark',
        estimated_cost: '约 ¥2.0 / 5秒',
        message: '将使用火山方舟 API 生成 5 秒 1080p 视频，请确认费用后继续。',
      },
    })
    .mockResolvedValueOnce({
      status: 'running',
      async: true,
      job: {
        job_uid: 'vid-job-42',
        action: 'generate_video',
        status: 'running',
        progress: 10,
      },
    })
  const queryModelHubMediaJobs = vi.fn(async () => ({
    job: {
      job_uid: 'vid-job-42',
      action: 'generate_video',
      status: 'succeeded',
      progress: 100,
      output_urls: ['https://cdn.example/video-42.mp4'],
    },
  }))

  const { registered } = registerFixture({ executeModelHubMedia, queryModelHubMediaJobs })

  const step1 = JSON.parse(await registered.get('arkme_generate_video')!.execute(
    { prompt: '无人机飞越雪山', duration_sec: 5, resolution: '1080p', with_audio: true },
    { callId: 'vid-1' },
  ))
  expect(step1.ok).toBe(false)
  expect(step1.status).toBe('confirmation_required')
  expect(step1.message).toContain('火山方舟')
  expect(step1.next_step).toContain('confirmed: true')

  const step2 = JSON.parse(await registered.get('arkme_generate_video')!.execute(
    { prompt: '无人机飞越雪山', duration_sec: 5, resolution: '1080p', with_audio: true, confirmed: true },
    { callId: 'vid-2' },
  ))
  expect(step2.ok).toBe(true)
  expect(step2.status).toBe('running')
  expect(step2.async).toBe(true)
  expect(step2.job.job_uid).toBe('vid-job-42')
  expect(step2.next_step).toContain('arkme_media_job_status')
  expect(executeModelHubMedia).toHaveBeenLastCalledWith(undefined, expect.objectContaining({
    action: 'generate_video',
    confirmed: true,
    with_audio: true,
  }), undefined)

  const step3 = JSON.parse(await registered.get('arkme_media_job_status')!.execute(
    { job_uid: 'vid-job-42' },
    {},
  ))
  expect(step3.ok).toBe(true)
  expect(step3.job.status).toBe('succeeded')
  expect(step3.job.output_urls).toEqual(['https://cdn.example/video-42.mp4'])
  expect(queryModelHubMediaJobs).toHaveBeenCalledWith(undefined, { job_uid: 'vid-job-42', refresh: true }, undefined)
})

it('returns structured guidance pointing to 即我设置 → 模型 → 模型广场 when backend responds unconfigured', async () => {
  const executeModelHubMedia = vi.fn(async () => ({
    status: 'unconfigured',
    async: false,
    guidance: {
      recommended_platforms: ['阿里云百炼', '火山方舟'],
      message: '尚未配置音乐生成模型，请在模型广场填入百炼 API Key。',
    },
  }))
  const { registered } = registerFixture({
    executeModelHubMedia,
    queryModelHubMediaJobs: vi.fn(),
  })

  const res = JSON.parse(await registered.get('arkme_generate_music')!.execute(
    { prompt: '温柔的晚安曲' },
    {},
  ))
  expect(res.ok).toBe(false)
  expect(res.status).toBe('unconfigured')
  expect(res.guidance.settings_path).toBe('即我设置 → 模型 → 模型广场')
  expect(res.guidance.recommended_platforms).toEqual(['阿里云百炼', '火山方舟'])
  expect(res.instruction).toContain('即我设置 → 模型 → 模型广场')
})

it('builds system prompt capabilities via buildModelHubCapabilitiesPrompt and refreshes non-blocking context', async () => {
  const promptFromBlock = await buildModelHubCapabilitiesPrompt({
    arkoCapabilities: async () => ({
      connected_count: 2,
      capabilities: [],
      prompt_block: '已接入：腾讯云 TokenHub、火山方舟\n图片生成：就绪\u0007',
    }),
  })
  expect(promptFromBlock).toContain('腾讯云 TokenHub')
  expect(promptFromBlock).toContain('arkme_generate_image')
  expect(promptFromBlock).not.toContain('\u0007')

  const promptFromCapabilities = await buildModelHubCapabilitiesPrompt({
    modelHubArkoCapabilities: async () => ({
      connected_count: 1,
      prompt_block: '',
      capabilities: [
        { slot: 'slot.image.gen', label: '图片生成', available: true, model_name: 'Flux Pro' },
        { slot: 'slot.video.gen', label: '视频生成', available: false },
      ],
    }),
  })
  expect(promptFromCapabilities).toContain('图片生成: ready (Flux Pro)')
  expect(promptFromCapabilities).toContain('视频生成: unconfigured (guide user to 即我设置 → 模型 → 模型广场)')

  const promptOnFailure = await buildModelHubCapabilitiesPrompt({
    arkoCapabilities: async () => { throw new Error('offline') },
  })
  expect(promptOnFailure).toBe('')

  let sectionText!: () => string
  let sectionName = ''
  let sectionInterpolate: boolean | undefined
  let onHubChanged!: () => void
  let onAccountChanged!: () => void
  let cleanup!: () => void
  let currentUser: number | undefined = 11
  let version = 1

  const holder = registerModelHubCapabilitiesContext(
    {
      systemPrompt: {
        getSectionOrder: () => 50,
        section: section => {
          sectionName = section.name
          sectionInterpolate = section.interpolate
          sectionText = section.text
        },
      },
      effect: fn => { cleanup = fn() },
    },
    {
      currentUserId: async () => currentUser,
      readCapabilities: async () => ({
        connected_count: version,
        capabilities: [],
        prompt_block: `Capabilities v${version}`,
      }),
      onAccountChange: listener => { onAccountChanged = listener; return () => {} },
      onModelHubChanged: listener => { onHubChanged = listener; return () => {} },
    },
  )

  await vi.waitFor(() => { expect(sectionText()).toContain('Capabilities v1') })
  expect(sectionName).toBe(MODEL_HUB_CAPABILITIES_SECTION)
  expect(sectionInterpolate).toBe(false)

  version = 2
  onHubChanged()
  await vi.waitFor(() => { expect(sectionText()).toContain('Capabilities v2') })

  currentUser = undefined
  onAccountChanged()
  await vi.waitFor(() => { expect(holder.prompt()).toBe('') })
  cleanup()
})
