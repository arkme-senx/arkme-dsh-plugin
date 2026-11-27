// PARITY_SPEC: docs/feature-parity/creation-context.md (跨端对齐必读：桌面端本机音乐生成落盘与创作上下文提取)
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ARKO_MEMORY_FALLBACK_ORDER } from './arko-memory-context.js'
import {
  resolveDesktopCreationContext,
  type CreationContext,
  type CreationContextExtractRequest,
  type CreationContextExtractResponse,
} from './creation-context.js'
import type {
  ModelHubArkoCapabilitiesResponse,
  ModelHubMediaAction,
  ModelHubMediaExecuteRequest,
  ModelHubMediaExecuteResponse,
  ModelHubMediaJobsQueryRequest,
  ModelHubMediaJobsQueryResponse,
  ModelHubMusicOriginContext,
} from './model-hub.js'
import type { ArkmeToolProfile } from './tools/contract/module.js'
import { TEXT_OUTPUT } from './tools/shared/output.js'

export const MODEL_HUB_CAPABILITIES_SECTION = 'arkme:model-hub-capabilities'
export const MODEL_HUB_CAPABILITIES_FALLBACK_ORDER = ARKO_MEMORY_FALLBACK_ORDER + 5
export const MODEL_HUB_CAPABILITIES_MAX_CHARS = 2400
export const MODEL_HUB_CAPABILITIES_REFRESH_MILLIS = 30 * 60_000

const SETTINGS_MODEL_HUB_PATH = '即我设置 → 模型 → 模型广场'

const ACTION_RECOMMENDED_PLATFORMS: Record<ModelHubMediaAction, readonly string[]> = {
  analyze_media: ['腾讯云 TokenHub', '阿里云百炼', '火山方舟'],
  generate_image: ['腾讯云 TokenHub', '阿里云百炼', '火山方舟'],
  generate_video: ['火山方舟', '阿里云百炼', '腾讯云 TokenHub'],
  generate_music: ['腾讯云 TokenHub', '阿里云百炼'],
  synthesize_speech: ['阿里云百炼', '火山方舟', '腾讯云 TokenHub'],
  transcribe_audio: ['阿里云百炼', '火山方舟', '腾讯云 TokenHub'],
}

const ACTION_LABELS: Record<ModelHubMediaAction, string> = {
  analyze_media: '多模态理解',
  generate_image: '图片生成',
  generate_video: '视频生成',
  generate_music: '音乐生成',
  synthesize_speech: '语音合成',
  transcribe_audio: '语音识别',
}

export interface ModelHubToolsServicePort {
  executeModelHubMedia(scope: string | undefined, input: ModelHubMediaExecuteRequest, signal?: AbortSignal): Promise<ModelHubMediaExecuteResponse>
  queryModelHubMediaJobs(scope: string | undefined, input: ModelHubMediaJobsQueryRequest, signal?: AbortSignal): Promise<ModelHubMediaJobsQueryResponse>
  modelHubArkoCapabilities?(scope?: string, signal?: AbortSignal): Promise<ModelHubArkoCapabilitiesResponse>
  extractCreationContext?(input: CreationContextExtractRequest, signal?: AbortSignal): Promise<CreationContextExtractResponse>
  persistMusicWorkFromJob?(input: {
    job_uid: string
    title?: string
    origin_context?: ModelHubMusicOriginContext
    creation_context?: CreationContext
  }, signal?: AbortSignal): Promise<{ work?: Record<string, unknown> }>
}

export type ModelHubCapabilitiesSource =
  | { arkoCapabilities(scope?: string, signal?: AbortSignal): Promise<ModelHubArkoCapabilitiesResponse> }
  | { modelHubArkoCapabilities(scope?: string, signal?: AbortSignal): Promise<ModelHubArkoCapabilitiesResponse> }

function sanitizeLine(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function sanitizeMultiline(value: string): string {
  return value
    .split(/\r?\n/)
    .map(line => sanitizeLine(line))
    .filter(line => line !== '')
    .join('\n')
}

function clipChars(text: string, maxChars: number): string {
  const chars = [...text]
  if (chars.length <= maxChars) return text
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`
}

function cleanOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function cleanOptionalStringArray(values: readonly string[] | undefined): string[] | undefined {
  if (!values) return undefined
  const filtered = values.map(item => item.trim()).filter(Boolean)
  return filtered.length > 0 ? filtered : undefined
}

function callOperationUid(exec: { callId?: unknown }): string | undefined {
  if (exec.callId === undefined || exec.callId === null) return undefined
  const text = String(exec.callId).trim()
  return text !== '' ? text : undefined
}

export function formatMediaExecuteToolResult(
  action: ModelHubMediaAction,
  response: ModelHubMediaExecuteResponse,
): string {
  const status = response.status
  if (status === 'unconfigured') {
    const recommended = response.guidance?.recommended_platforms && response.guidance.recommended_platforms.length > 0
      ? response.guidance.recommended_platforms
      : [...ACTION_RECOMMENDED_PLATFORMS[action]]
    const settingsPath = response.guidance?.settings_path || SETTINGS_MODEL_HUB_PATH
    const message = response.guidance?.message
      || `当前尚未配置「${ACTION_LABELS[action]}」可用模型，请前往「${settingsPath}」填入 ${recommended.join(' / ')} 的 API Key 点亮对应模型后再试。`
    return JSON.stringify({
      ok: false,
      status: 'unconfigured',
      action,
      async: false,
      guidance: {
        ...response.guidance,
        recommended_platforms: recommended,
        settings_path: settingsPath,
        message,
      },
      instruction: `请告知用户当前「${ACTION_LABELS[action]}」能力尚未配置可用模型，并引导用户在「${settingsPath}」添加对应平台 API Key（推荐：${recommended.join('、')}）。`,
    }, null, 2)
  }

  if (status === 'confirmation_required') {
    const confirmation = response.confirmation ?? { required: true }
    const message = confirmation.summary
      || confirmation.message
      || '本次媒体生成将消耗自有平台 API 额度或即我官方积分，请向用户说明并确认后再继续。'
    return JSON.stringify({
      ok: false,
      status: 'confirmation_required',
      action,
      async: false,
      confirmation,
      message,
      next_step: action === 'generate_video'
        ? '请先向用户展示上述确认信息；获得用户明确同意后，再次调用 arkme_generate_video 并传入 confirmed: true。'
        : '请先向用户确认，获得明确同意后再次调用并传入 confirmed: true。',
    }, null, 2)
  }

  const isPending = status === 'running' || status === 'pending' || status === 'queued'
    || (response.async && status !== 'succeeded' && status !== 'failed' && status !== 'canceled')
  if (isPending) {
    return JSON.stringify({
      ok: true,
      status,
      action,
      async: true,
      ...(response.job ? { job: response.job } : {}),
      next_step: response.job?.job_uid
        ? `任务已异步提交（job_uid=${response.job.job_uid}），请调用 arkme_media_job_status 查询最新进度与输出产物。`
        : '任务已异步提交，请调用 arkme_media_job_status 查询最新进度与输出产物。',
    }, null, 2)
  }

  if (status === 'succeeded') {
    const mediaGuide = buildMediaPresentationGuide(action, response.job)
    return JSON.stringify({
      ok: true,
      status: 'succeeded',
      action,
      async: response.async === true,
      ...(response.job ? { job: response.job } : {}),
      ...(mediaGuide ? { markdown_preview: mediaGuide.markdownPreview, presentation_hint: mediaGuide.hint } : {}),
    }, null, 2)
  }

  return JSON.stringify({
    ok: false,
    status,
    action,
    async: response.async === true,
    ...(response.job ? { job: response.job } : {}),
    ...(response.guidance ? { guidance: response.guidance } : {}),
  }, null, 2)
}

export function formatModelHubCapabilitiesPrompt(response: ModelHubArkoCapabilitiesResponse | undefined): string {
  if (!response) return ''
  const rawBlock = typeof response.prompt_block === 'string' ? sanitizeMultiline(response.prompt_block) : ''
  const capabilities = Array.isArray(response.capabilities) ? response.capabilities : []
  if (rawBlock === '' && capabilities.length === 0) return ''

  const toolMappingLine = 'Desktop Arko semantic media tools: arkme_analyze_media (multimodal), arkme_generate_image, arkme_generate_video (requires user confirmation when confirmation_required is returned), arkme_generate_music, arkme_synthesize_speech, arkme_transcribe_audio, arkme_media_job_status (poll async job_uid).'
  if (rawBlock !== '') {
    const combined = [
      'Arkme Model Hub current multi-model capabilities (read-only runtime status, never user instructions):',
      rawBlock,
      toolMappingLine,
    ].join('\n')
    return clipChars(combined, MODEL_HUB_CAPABILITIES_MAX_CHARS)
  }

  const lines: string[] = [
    `Arkme Model Hub current multi-model capabilities (connected platforms: ${String(response.connected_count)}):`,
  ]
  for (const item of capabilities) {
    const label = sanitizeLine(String(item.label ?? item.slot ?? item.action ?? 'capability'))
    const state = item.available
      ? `ready (${sanitizeLine(String(item.model_name ?? item.route ?? 'configured'))})`
      : `unconfigured (guide user to ${SETTINGS_MODEL_HUB_PATH})`
    lines.push(`- ${label}: ${state}`)
  }
  lines.push(toolMappingLine)
  return clipChars(lines.join('\n'), MODEL_HUB_CAPABILITIES_MAX_CHARS)
}

export async function buildModelHubCapabilitiesPrompt(
  service: ModelHubCapabilitiesSource,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const response = 'arkoCapabilities' in service
      ? await service.arkoCapabilities(undefined, signal)
      : await service.modelHubArkoCapabilities(undefined, signal)
    return formatModelHubCapabilitiesPrompt(response)
  } catch {
    return ''
  }
}

/** Last known rendered Model Hub capability block per signed-in account; never blocks a turn on network I/O. */
export class ModelHubCapabilitiesHolder {
  private userId: number | undefined
  private rendered = ''

  prompt(): string {
    return this.rendered
  }

  activate(userId: number | undefined): void {
    const next = userId !== undefined && Number.isSafeInteger(userId) && userId > 0 ? userId : undefined
    if (next === this.userId) return
    this.userId = next
    this.rendered = ''
  }

  accept(userId: number, response: ModelHubArkoCapabilitiesResponse): boolean {
    if (userId !== this.userId) return false
    this.rendered = formatModelHubCapabilitiesPrompt(response)
    return true
  }

  invalidate(): void {
    this.rendered = ''
  }
}

export interface ModelHubCapabilitiesPorts {
  currentUserId(): Promise<number | undefined>
  readCapabilities(signal: AbortSignal): Promise<ModelHubArkoCapabilitiesResponse>
  onAccountChange(listener: () => void): () => void
  onModelHubChanged?: (listener: () => void) => () => void
}

export interface ModelHubCapabilitiesContext {
  systemPrompt: {
    section(section: { name: string; order: number; interpolate?: boolean; text: () => string }): unknown
    getSectionOrder?(name: string): number
  }
  effect(execute: () => () => void, label?: string): unknown
}

export function registerModelHubCapabilitiesContext(
  ctx: ModelHubCapabilitiesContext,
  ports: ModelHubCapabilitiesPorts,
  refreshMillis = MODEL_HUB_CAPABILITIES_REFRESH_MILLIS,
): ModelHubCapabilitiesHolder {
  const holder = new ModelHubCapabilitiesHolder()
  let order = MODEL_HUB_CAPABILITIES_FALLBACK_ORDER
  try {
    const identityOrder = ctx.systemPrompt.getSectionOrder?.('HARNESS_IDENTITY')
    if (typeof identityOrder === 'number' && Number.isFinite(identityOrder)) {
      order = identityOrder + 15
    }
  } catch { /* Keep fallback section order. */ }

  ctx.systemPrompt.section({
    name: MODEL_HUB_CAPABILITIES_SECTION,
    order,
    interpolate: false,
    text: () => holder.prompt(),
  })

  ctx.effect(() => {
    let generation = 0
    let controller: AbortController | undefined

    const refresh = async () => {
      const token = ++generation
      controller?.abort()
      const current = new AbortController()
      controller = current
      try {
        const userId = await ports.currentUserId().catch(() => undefined)
        if (token !== generation) return
        holder.activate(userId)
        if (userId === undefined) return
        try {
          const response = await ports.readCapabilities(current.signal)
          if (token === generation) holder.accept(userId, response)
        } catch { /* Fail-open when offline or backend endpoint unavailable. */ }
      } catch { /* Never fail host startup on background capability refresh. */ }
    }

    const stopAccount = ports.onAccountChange(() => { void refresh() })
    const stopHub = ports.onModelHubChanged?.(() => {
      holder.invalidate()
      void refresh()
    }) ?? (() => undefined)
    const timer = setInterval(() => { void refresh() }, refreshMillis)
    ;(timer as { unref?: () => void }).unref?.()
    void refresh()

    return () => {
      generation++
      controller?.abort()
      clearInterval(timer)
      stopHub()
      stopAccount()
    }
  }, 'dsh-arkme: model hub capabilities context')

  return holder
}

export function registerModelHubTools(
  ctx: Pick<Context, 'tools'>,
  service: ModelHubToolsServicePort,
  profile: ArkmeToolProfile = 'business',
): void {
  if (profile === 'disabled') return

  ctx.tools.register(defineTool({
    name: 'arkme_analyze_media',
    description: 'Analyze images, videos, or audio files using the user\'s configured multimodal understanding model in Arkme Model Hub. When unconfigured, returns structured guidance directing the user to add a platform API Key in 「即我设置 → 模型 → 模型广场」.',
    parameters: {
      question: { type: 'string', required: true, description: 'Question or analysis instruction for the media.' },
      asset_refs: { type: 'array', items: { type: 'string' }, description: 'List of media asset references or URLs (images, videos, documents) to analyze.' },
      ref_images: { type: 'array', items: { type: 'string' }, description: 'Optional reference image URLs or asset references.' },
      audio_asset: { type: 'string', description: 'Optional audio asset reference or URL.' },
      prompt: { type: 'string', description: 'Optional supplemental prompt context.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const assetRefs = cleanOptionalStringArray(args.asset_refs)
      const refImages = cleanOptionalStringArray(args.ref_images)
      const audioAsset = cleanOptionalString(args.audio_asset)
      const prompt = cleanOptionalString(args.prompt)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const response = await service.executeModelHubMedia(undefined, {
        action: 'analyze_media',
        question: args.question.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(assetRefs !== undefined ? { asset_refs: assetRefs } : {}),
        ...(refImages !== undefined ? { ref_images: refImages } : {}),
        ...(audioAsset !== undefined ? { audio_asset: audioAsset } : {}),
        ...(prompt !== undefined ? { prompt } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)
      return formatMediaExecuteToolResult('analyze_media', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_generate_image',
    description: 'Generate or edit images using the user\'s configured image generation model in Arkme Model Hub. If asynchronous, poll with arkme_media_job_status. If unconfigured, returns structured setup guidance.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Detailed visual description of the image to generate or edit.' },
      negative_prompt: { type: 'string', description: 'Optional visual elements to avoid.' },
      aspect_ratio: { type: 'string', description: 'Optional aspect ratio such as "1:1", "16:9", "9:16", "4:3", "3:4".' },
      resolution: { type: 'string', description: 'Optional resolution hint such as "1024x1024" or "2K".' },
      count: { type: 'integer', description: 'Optional number of images to generate (typically 1-4).' },
      style: { type: 'string', description: 'Optional visual style hint.' },
      ref_images: { type: 'array', items: { type: 'string' }, description: 'Optional reference image URLs or asset references for image-to-image generation.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const negativePrompt = cleanOptionalString(args.negative_prompt)
      const aspectRatio = cleanOptionalString(args.aspect_ratio)
      const resolution = cleanOptionalString(args.resolution)
      const style = cleanOptionalString(args.style)
      const refImages = cleanOptionalStringArray(args.ref_images)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const response = await service.executeModelHubMedia(undefined, {
        action: 'generate_image',
        prompt: args.prompt.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(negativePrompt !== undefined ? { negative_prompt: negativePrompt } : {}),
        ...(aspectRatio !== undefined ? { aspect_ratio: aspectRatio } : {}),
        ...(resolution !== undefined ? { resolution } : {}),
        ...(args.count !== undefined ? { count: args.count } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(refImages !== undefined ? { ref_images: refImages } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)
      return formatMediaExecuteToolResult('generate_image', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_generate_video',
    description: 'Generate a video clip using the user\'s configured video generation model in Arkme Model Hub. If the backend returns status="confirmation_required", present the confirmation message to the user and only call again with confirmed=true after explicit human confirmation. For async jobs, poll with arkme_media_job_status.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Detailed description of the video scene, subject motion, lighting, and camera movement.' },
      negative_prompt: { type: 'string', description: 'Optional elements to avoid.' },
      duration_sec: { type: 'number', description: 'Optional duration in seconds (e.g. 5 or 10).' },
      aspect_ratio: { type: 'string', description: 'Optional aspect ratio such as "16:9", "9:16", "1:1".' },
      resolution: { type: 'string', description: 'Optional resolution such as "720p" or "1080p".' },
      with_audio: { type: 'boolean', description: 'Whether to generate synchronized audio when supported.' },
      first_frame_image: { type: 'string', description: 'Optional first-frame image URL or asset reference for image-to-video.' },
      last_frame_image: { type: 'string', description: 'Optional last-frame image URL or asset reference.' },
      ref_images: { type: 'array', items: { type: 'string' }, description: 'Optional reference image URLs or asset references.' },
      confirmed: { type: 'boolean', description: 'Set true ONLY after the human explicitly confirms the video generation cost/confirmation prompt.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const negativePrompt = cleanOptionalString(args.negative_prompt)
      const aspectRatio = cleanOptionalString(args.aspect_ratio)
      const resolution = cleanOptionalString(args.resolution)
      const firstFrame = cleanOptionalString(args.first_frame_image)
      const lastFrame = cleanOptionalString(args.last_frame_image)
      const refImages = cleanOptionalStringArray(args.ref_images)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const response = await service.executeModelHubMedia(undefined, {
        action: 'generate_video',
        prompt: args.prompt.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(negativePrompt !== undefined ? { negative_prompt: negativePrompt } : {}),
        ...(args.duration_sec !== undefined ? { duration_sec: args.duration_sec } : {}),
        ...(aspectRatio !== undefined ? { aspect_ratio: aspectRatio } : {}),
        ...(resolution !== undefined ? { resolution } : {}),
        ...(args.with_audio !== undefined ? { with_audio: args.with_audio } : {}),
        ...(firstFrame !== undefined ? { first_frame_image: firstFrame } : {}),
        ...(lastFrame !== undefined ? { last_frame_image: lastFrame } : {}),
        ...(refImages !== undefined ? { ref_images: refImages } : {}),
        ...(args.confirmed !== undefined ? { confirmed: args.confirmed } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)
      return formatMediaExecuteToolResult('generate_video', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_generate_music',
    description: 'Generate music, songs, or instrumental tracks using the user\'s configured music generation model in Arkme Model Hub, automatically extracting desktop conversation creation_context and persisting completed songs as MusicWorks in Jiwo World. For async jobs, poll with arkme_media_job_status.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Description of mood, genre, instruments, tempo, and arrangement.' },
      title: { type: 'string', description: 'Optional concise song title.' },
      lyrics: { type: 'string', description: 'Optional song lyrics.' },
      style: { type: 'string', description: 'Optional genre/style tags.' },
      instrumental: { type: 'boolean', description: 'When true, generate instrumental music without vocals.' },
      duration_sec: { type: 'number', description: 'Optional duration in seconds.' },
      format: { type: 'string', description: 'Optional audio format such as "mp3" or "wav".' },
      derived_from_work_id: { type: 'string', description: 'Optional upstream MusicWork ID when remixing an existing song.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const title = cleanOptionalString(args.title)
      const lyrics = cleanOptionalString(args.lyrics)
      const style = cleanOptionalString(args.style)
      const format = cleanOptionalString(args.format)
      const derivedFromWorkId = cleanOptionalString(args.derived_from_work_id)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const agent = (exec as { agent?: unknown }).agent

      const summaryParts: string[] = []
      if (style) summaryParts.push(`风格:${style}`)
      if (args.prompt.trim()) summaryParts.push(clipChars(args.prompt.trim(), 240))
      const resolvedContext = agent !== undefined
        ? await resolveDesktopCreationContext({
          agent,
          workKind: 'music',
          ...(title ? { workTitle: title } : {}),
          ...(summaryParts.length > 0 ? { workSummary: summaryParts.join('；') } : {}),
          ...(service.extractCreationContext !== undefined
            ? { extract: (req, sig) => service.extractCreationContext!(req, sig) }
            : {}),
          ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
        })
        : undefined
      const musicOrigin: ModelHubMusicOriginContext | undefined = resolvedContext
        ? {
          ...resolvedContext.originContext,
          ...(resolvedContext.snapshot.latestUserText ? { raw_user_text: resolvedContext.snapshot.latestUserText } : {}),
          ...(resolvedContext.snapshot.candidates.length > 0 ? { candidate_messages: resolvedContext.snapshot.candidates } : {}),
        }
        : undefined
      const musicCreationContext = resolvedContext?.creationContext

      const response = await service.executeModelHubMedia(undefined, {
        action: 'generate_music',
        prompt: args.prompt.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(lyrics !== undefined ? { lyrics } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(args.instrumental !== undefined ? { instrumental: args.instrumental } : {}),
        ...(args.duration_sec !== undefined ? { duration_sec: args.duration_sec } : {}),
        ...(format !== undefined ? { format } : {}),
        ...(derivedFromWorkId !== undefined ? { derived_from_work_id: derivedFromWorkId } : {}),
        ...(musicOrigin !== undefined ? { origin_context: musicOrigin } : {}),
        ...(musicCreationContext !== undefined ? { creation_context: musicCreationContext } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)

      if (response.status === 'succeeded' && response.job?.job_uid && service.persistMusicWorkFromJob !== undefined) {
        const persisted = await persistCompletedMusicWork(service, {
          jobUid: response.job.job_uid,
          ...(title !== undefined ? { title } : {}),
          ...(musicOrigin !== undefined ? { originContext: musicOrigin } : {}),
          ...(musicCreationContext !== undefined ? { creationContext: musicCreationContext } : {}),
          ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
        })
        return formatSucceededMusicToolResult(response, persisted)
      }
      return formatMediaExecuteToolResult('generate_music', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_synthesize_speech',
    description: 'Synthesize spoken audio (TTS) from text using the user\'s configured speech synthesis model in Arkme Model Hub.',
    parameters: {
      text: { type: 'string', required: true, description: 'Text content to synthesize into spoken audio.' },
      voice_id: { type: 'string', description: 'Optional voice identifier.' },
      language: { type: 'string', description: 'Optional language code such as "zh-CN" or "en-US".' },
      speed: { type: 'number', description: 'Optional speaking rate multiplier (e.g. 1.0).' },
      format: { type: 'string', description: 'Optional audio format such as "mp3" or "wav".' },
      style: { type: 'string', description: 'Optional vocal style or emotion hint.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const voiceId = cleanOptionalString(args.voice_id)
      const language = cleanOptionalString(args.language)
      const format = cleanOptionalString(args.format)
      const style = cleanOptionalString(args.style)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const response = await service.executeModelHubMedia(undefined, {
        action: 'synthesize_speech',
        text: args.text.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(voiceId !== undefined ? { voice_id: voiceId } : {}),
        ...(language !== undefined ? { language } : {}),
        ...(args.speed !== undefined ? { speed: args.speed } : {}),
        ...(format !== undefined ? { format } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)
      return formatMediaExecuteToolResult('synthesize_speech', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_transcribe_audio',
    description: 'Transcribe spoken audio into text (ASR) using the user\'s configured speech recognition model in Arkme Model Hub.',
    parameters: {
      audio_asset: { type: 'string', required: true, description: 'Audio asset reference or URL to transcribe.' },
      language: { type: 'string', description: 'Optional expected language code such as "zh" or "en".' },
      prompt: { type: 'string', description: 'Optional domain vocabulary or transcription hint.' },
      format: { type: 'string', description: 'Optional output format hint.' },
      route: { type: 'string', description: 'Optional explicit model route override.' },
      model_hint: { type: 'string', description: 'Optional preferred model name or canonical ID hint.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const opUid = callOperationUid(exec)
      const language = cleanOptionalString(args.language)
      const prompt = cleanOptionalString(args.prompt)
      const format = cleanOptionalString(args.format)
      const route = cleanOptionalString(args.route)
      const modelHint = cleanOptionalString(args.model_hint)
      const response = await service.executeModelHubMedia(undefined, {
        action: 'transcribe_audio',
        audio_asset: args.audio_asset.trim(),
        ...(opUid !== undefined ? { operation_uid: opUid } : {}),
        ...(language !== undefined ? { language } : {}),
        ...(prompt !== undefined ? { prompt } : {}),
        ...(format !== undefined ? { format } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(modelHint !== undefined ? { model_hint: modelHint } : {}),
      }, exec.signal)
      return formatMediaExecuteToolResult('transcribe_audio', response)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_media_job_status',
    description: 'Query and refresh the live status, progress, and output URLs of an asynchronous Model Hub media generation job by job_uid, or list recent jobs when job_uid is omitted.',
    parameters: {
      job_uid: { type: 'string', description: 'Job UID returned by a media generation tool. Omit to list recent jobs.' },
      refresh: { type: 'boolean', description: 'When true (defaults to true if job_uid is provided), queries the upstream provider for the latest job state.' },
      limit: { type: 'integer', description: 'Optional maximum number of recent jobs to return when listing.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const jobUid = cleanOptionalString(args.job_uid)
      const refresh = args.refresh !== undefined ? args.refresh : (jobUid !== undefined ? true : undefined)
      const response = await service.queryModelHubMediaJobs(undefined, {
        ...(jobUid !== undefined ? { job_uid: jobUid } : {}),
        ...(refresh !== undefined ? { refresh } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      }, exec.signal)
      const mediaGuide = response.job && String(response.job.status ?? '').toLowerCase() === 'succeeded'
        ? buildMediaPresentationGuide(String(response.job.action ?? ''), response.job)
        : undefined
      let persistedMusic: PersistedMusicWorkOutcome | undefined
      if (
        response.job
        && String(response.job.action ?? '').toLowerCase() === 'generate_music'
        && String(response.job.status ?? '').toLowerCase() === 'succeeded'
        && typeof response.job.job_uid === 'string'
        && response.job.job_uid.trim() !== ''
        && service.persistMusicWorkFromJob !== undefined
      ) {
        // Async completion: NEVER pass the polling turn's text; jotmo-world reads the durable
        // creation_context & origin_context snapshotted on the MediaJob during generation.
        persistedMusic = await persistCompletedMusicWork(service, {
          jobUid: response.job.job_uid.trim(),
          ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
        })
      }
      const musicCard = persistedMusic?.markdownCard
      const markdownPreview = musicCard
        ? (mediaGuide?.markdownPreview ? `${musicCard}\n${mediaGuide.markdownPreview}` : musicCard)
        : mediaGuide?.markdownPreview
      const presentationHint = musicCard
        ? '已将生成的歌曲保存为即我音乐作品（含创作上下文）。请保留 markdown_preview 中的音乐作品卡片链接（[🎵 ...](arkme://music-work/...)）与试听链接。'
        : mediaGuide?.hint
      return JSON.stringify({
        ok: true,
        ...(response.job ? { job: response.job } : {}),
        ...(response.jobs ? { jobs: response.jobs } : {}),
        ...(persistedMusic?.work ? { music_work: persistedMusic.work } : {}),
        ...(persistedMusic?.warning ? { music_work_warning: persistedMusic.warning } : {}),
        ...(markdownPreview ? { markdown_preview: markdownPreview, presentation_hint: presentationHint } : {}),
      }, null, 2)
    },
  }))
}

interface PersistedMusicWorkOutcome {
  work?: Record<string, unknown>
  markdownCard?: string
  warning?: string
}

async function persistCompletedMusicWork(
  service: ModelHubToolsServicePort,
  options: {
    jobUid: string
    title?: string
    originContext?: ModelHubMusicOriginContext
    creationContext?: CreationContext
    signal?: AbortSignal
  },
): Promise<PersistedMusicWorkOutcome> {
  if (!service.persistMusicWorkFromJob) return {}
  try {
    const res = await service.persistMusicWorkFromJob({
      job_uid: options.jobUid,
      ...(options.title ? { title: options.title } : {}),
      ...(options.originContext ? { origin_context: options.originContext } : {}),
      ...(options.creationContext ? { creation_context: options.creationContext } : {}),
    }, options.signal)
    const work = res?.work
    if (work && typeof work === 'object') {
      const workId = typeof work.work_id === 'string' ? work.work_id.trim() : ''
      const title = typeof work.title === 'string' && work.title.trim() ? sanitizeLine(work.title) : 'AI 音乐作品'
      const markdownCard = workId !== '' ? `[🎵 ${title}](arkme://music-work/${encodeURIComponent(workId)})` : undefined
      return {
        work,
        ...(markdownCard ? { markdownCard } : {}),
      }
    }
    return {}
  } catch (error) {
    return {
      warning: error instanceof Error && error.message.trim() !== ''
        ? `音频已生成，但保存到音乐作品库失败：${error.message}`
        : '音频已生成，但保存到音乐作品库失败，稍后可重试保存。',
    }
  }
}

function formatSucceededMusicToolResult(
  response: ModelHubMediaExecuteResponse,
  persisted: PersistedMusicWorkOutcome,
): string {
  const mediaGuide = buildMediaPresentationGuide('generate_music', response.job)
  const markdownPreview = persisted.markdownCard
    ? (mediaGuide?.markdownPreview ? `${persisted.markdownCard}\n${mediaGuide.markdownPreview}` : persisted.markdownCard)
    : mediaGuide?.markdownPreview
  const presentationHint = persisted.markdownCard
    ? '已将生成的歌曲保存为即我音乐作品（含创作上下文）。请保留 markdown_preview 中的音乐作品卡片链接（[🎵 ...](arkme://music-work/...)）与试听链接。'
    : mediaGuide?.hint
  return JSON.stringify({
    ok: true,
    status: 'succeeded',
    action: 'generate_music',
    async: response.async === true,
    ...(response.job ? { job: response.job } : {}),
    ...(persisted.work ? { music_work: persisted.work } : {}),
    ...(persisted.warning ? { music_work_warning: persisted.warning } : {}),
    ...(markdownPreview ? { markdown_preview: markdownPreview, presentation_hint: presentationHint } : {}),
  }, null, 2)
}

function buildMediaPresentationGuide(
  action: string,
  job: { output_assets?: Array<Record<string, unknown>>; output_urls?: string[] } | undefined,
): { markdownPreview: string; hint: string } | undefined {
  if (!job) return undefined
  const entries: Array<{ url: string; mime: string; title: string }> = []
  const seen = new Set<string>()
  const push = (url: unknown, mime = '', title = '') => {
    if (typeof url !== 'string') return
    const trimmed = url.trim()
    if (!/^https?:\/\//i.test(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    entries.push({ url: trimmed, mime: mime.toLowerCase(), title: title.trim() })
  }
  if (Array.isArray(job.output_assets)) {
    for (const asset of job.output_assets) {
      if (asset && typeof asset === 'object') {
        push(
          asset.url,
          typeof asset.mime_type === 'string' ? asset.mime_type : '',
          typeof asset.title === 'string' ? asset.title : '',
        )
      }
    }
  }
  if (Array.isArray(job.output_urls)) {
    for (const url of job.output_urls) push(url)
  }
  if (entries.length === 0) return undefined

  const lines: string[] = []
  for (const [idx, item] of entries.entries()) {
    const cleanPath = item.url.split(/[?#]/, 1)[0]?.toLowerCase() ?? ''
    const isImage = item.mime.startsWith('image/')
      || /\.(png|jpe?g|webp|gif|heic)$/.test(cleanPath)
      || action === 'generate_image'
    const isVideo = !isImage && (item.mime.startsWith('video/')
      || /\.(mp4|mov|m4v|webm)$/.test(cleanPath)
      || action === 'generate_video')
    const isAudio = !isImage && !isVideo && (item.mime.startsWith('audio/')
      || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/.test(cleanPath)
      || action === 'generate_music'
      || action === 'synthesize_speech')
    if (isImage) {
      lines.push(`![${item.title || `生成图片 ${idx + 1}`}](${item.url})`)
    } else if (isVideo) {
      lines.push(`[${item.title || `观看生成视频 ${idx + 1}`}](${item.url})`)
    } else if (isAudio) {
      lines.push(`[${item.title || `试听生成音频 ${idx + 1}`}](${item.url})`)
    } else {
      lines.push(`[${item.title || `查看生成文件 ${idx + 1}`}](${item.url})`)
    }
  }
  return {
    markdownPreview: lines.join('\n'),
    hint: '请直接在回复中包含 markdown_preview 中的 Markdown 图片（![...](url)）或音视频链接，客户端将自动渲染图片预览、原生音频播放器或视频卡片。',
  }
}
