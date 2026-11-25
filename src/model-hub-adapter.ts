import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter,
  LlmError,
  resolveRetryPolicy,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type PreparedAdapterCall,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { createProvider, type Provider } from '@earendil-works/pi-ai/models'
import type { Api, Model } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { createHash, randomUUID } from 'node:crypto'
import {
  MODEL_HUB_PLATFORM_LABELS,
  modelHubChannelSupportsDshChat,
  modelHubCustomSupportsDshChat,
  type CatalogQueryResponse,
} from './model-hub.js'
import { readSessionEvents } from './dsh-session-events.js'
import { turnOperationId } from './managed-ai/operation.js'
import type { ArkmeService } from './arkme-service.js'

export const MODEL_HUB_PROVIDER = 'arkme-platform-key'

const retry = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'Arkme model hub platform models')

export interface ModelHubChatAdapterOwner {
  modelHubCatalog(scope: string, signal?: AbortSignal): Promise<CatalogQueryResponse>
  currentScope(): Promise<string>
  bearer(): Promise<string>
  operation?(options: GenerateOptions): string | undefined
}

interface ResolvedHubChatModel {
  route: string
  displayName: string
  platformLabel: string
  images: boolean
  contextTokens: number
  maxOutputTokens: number
}

function platformLabelFor(catalog: CatalogQueryResponse, platform: string): string {
  const found = catalog.platforms.find(item => item.platform === platform)
  return found?.short_name || found?.display_name || MODEL_HUB_PLATFORM_LABELS[platform] || platform
}

function extractChatModels(catalog: CatalogQueryResponse): ResolvedHubChatModel[] {
  const seen = new Set<string>()
  const result: ResolvedHubChatModel[] = []
  for (const model of catalog.models) {
    for (const channel of model.channels_view) {
      if (!modelHubChannelSupportsDshChat(model, channel)) continue
      if (seen.has(channel.route)) continue
      seen.add(channel.route)
      const label = platformLabelFor(catalog, channel.platform)
      result.push({
        route: channel.route,
        displayName: `${model.display_name} · ${label}`,
        platformLabel: label,
        images: model.input_modalities.includes('image') || model.primary_category === 'multimodal_understand' || model.categories.includes('multimodal_understand'),
        contextTokens: model.context_tokens && model.context_tokens > 0 ? model.context_tokens : 128_000,
        maxOutputTokens: model.max_output_tokens && model.max_output_tokens > 0 ? model.max_output_tokens : 8_192,
      })
    }
  }
  for (const custom of catalog.custom_models) {
    if (!modelHubCustomSupportsDshChat(custom)) continue
    if (seen.has(custom.route)) continue
    seen.add(custom.route)
    const label = platformLabelFor(catalog, custom.platform)
    result.push({
      route: custom.route,
      displayName: `${custom.name} · ${label}`,
      platformLabel: label,
      images: custom.category === 'multimodal_understand' || (custom.capability_tags ?? []).some(tag => tag.toLowerCase().includes('vision') || tag.toLowerCase().includes('image')),
      contextTokens: 128_000,
      maxOutputTokens: 8_192,
    })
  }
  return result
}

export function resolveModelHubMainChatRoute(catalog: CatalogQueryResponse): string | undefined {
  const rawRoute = catalog.preferences?.capability_slots?.['slot.chat.main']?.trim()
  if (!rawRoute || rawRoute === 'system-default' || rawRoute === 'auto' || rawRoute.startsWith('official/')) {
    return undefined
  }
  return extractChatModels(catalog).some(item => item.route === rawRoute) ? rawRoute : undefined
}

function toLlmInfo(item: ResolvedHubChatModel): LlmResolvedModelInfo {
  return {
    provider: MODEL_HUB_PROVIDER,
    id: item.route,
    name: item.displayName,
    description: `模型广场 · ${item.platformLabel} API Key`,
    inputModalities: item.images ? ['text', 'image'] : ['text'],
    context: { contextWindow: item.contextTokens },
    defaultMaxTokens: item.maxOutputTokens,
  }
}

export class ModelHubChatAdapter extends LlmAdapter {
  constructor(
    private readonly owner: ModelHubChatAdapterOwner,
    private readonly baseUrl: string,
    private readonly attachments?: NonNullable<ConstructorParameters<typeof PiAiAdapter>[0]['resolveAttachments']>,
  ) {
    super()
  }

  providerInfo(provider: string) {
    return {
      id: provider,
      name: '模型广场平台模型',
      description: '通过平台与厂商 API Key 点亮的对话模型，可在「即我设置 → 模型 → 模型广场」管理',
    }
  }

  retryPolicy() {
    return retry
  }

  async listModels(): Promise<readonly LlmModelInfo[]> {
    try {
      const scope = await this.owner.currentScope()
      const catalog = await this.owner.modelHubCatalog(scope)
      return extractChatModels(catalog).map(toLlmInfo)
    } catch {
      return []
    }
  }

  private async selected(id: string, signal?: AbortSignal): Promise<{ model: ResolvedHubChatModel; scope: string }> {
    const scope = await this.owner.currentScope()
    const catalog = await this.owner.modelHubCatalog(scope, signal)
    const model = extractChatModels(catalog).find(item => item.route === id)
    if (!model) {
      throw new LlmError('平台模型不可用，请在「即我设置 → 模型 → 模型广场」检查对应平台 API Key', 'MODEL_UNAVAILABLE')
    }
    return { model, scope }
  }

  async resolveModel(_provider: string, id: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return toLlmInfo((await this.selected(id, signal)).model)
  }

  async prepareCall(_provider: string, id: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const { model, scope } = await this.selected(id, signal)
    const token = await this.owner.bearer()
    if (await this.owner.currentScope() !== scope) {
      throw new LlmError('账号已切换，请重新选择模型', 'ACCOUNT_CHANGED')
    }
    return {
      model: toLlmInfo(model),
      stream: options => this.turnStream(model, scope, token, options),
    }
  }

  private async delegate(
    model: ResolvedHubChatModel,
    token: string,
    operation: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    const api: Api = 'openai-completions'
    const endpoint = `${this.baseUrl.replace(/\/+$/, '')}/api/v1/model-hub`
    const descriptor: Model<Api> = {
      id: model.route,
      name: model.displayName,
      api,
      provider: MODEL_HUB_PROVIDER,
      baseUrl: endpoint,
      reasoning: false,
      input: model.images ? ['text', 'image'] : ['text'],
      contextWindow: model.contextTokens,
      maxTokens: model.maxOutputTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }
    const provider: Provider = createProvider({
      id: MODEL_HUB_PROVIDER,
      name: '模型广场平台模型',
      baseUrl: endpoint,
      models: [descriptor],
      api: openAICompletionsApi(),
      auth: {
        apiKey: {
          name: '即我账号',
          resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key ?? token }, source: 'Arkme model hub' }),
        },
      },
    })
    const profile: ResolvedPiAiProviderProfile = {
      provider: MODEL_HUB_PROVIDER,
      displayName: '模型广场平台模型',
      api,
      baseURL: endpoint,
      piProvider: provider,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Arkme-Model-Route': model.route,
        'X-Arkme-Call-Id': randomUUID(),
        'X-Arkme-Operation-Id': operation,
      },
      timeoutMs: 120_000,
      streamIdleTimeoutMs: 120_000,
      maxRequestImageBytes: 6 << 20,
      requestImagePixelBudget: 4_194_304,
      requestImageMaxBytes: 1 << 20,
      retryPolicy: retry,
      modelErrors: new Map(),
      configuredMaxTokens: new Map([[model.route, model.maxOutputTokens]]),
    }
    const delegate = new PiAiAdapter({
      profiles: () => new Map([[MODEL_HUB_PROVIDER, profile]]),
      resolveApiKey: async () => token,
      auth: {
        credentials: {
          read: async () => undefined,
          list: async () => [],
          modify: async () => { throw new Error('Model Hub OAuth is not supported') },
          delete: async () => {},
        },
        authContext: { env: async () => undefined, fileExists: async () => false },
      },
      ...(this.attachments ? { resolveAttachments: this.attachments } : {}),
    })
    return await delegate.prepareCall(MODEL_HUB_PROVIDER, model.route, signal)
  }

  private async *turnStream(
    model: ResolvedHubChatModel,
    scope: string,
    token: string,
    options: GenerateOptions,
  ): AsyncIterable<StreamChunk> {
    if (await this.owner.currentScope() !== scope) {
      throw new LlmError('账号已切换，请重新选择模型', 'ACCOUNT_CHANGED')
    }
    const lastUser = [...options.messages].reverse().find(message => message.role === 'user' && 'id' in message)
    const operation = this.owner.operation?.(options)
      ?? createHash('sha256')
        .update(JSON.stringify([scope, options.sessionId, lastUser && 'id' in lastUser ? lastUser.id : randomUUID(), options.purpose]))
        .digest('hex')
    const prepared = await this.delegate(model, token, operation, options.signal)
    yield* prepared.stream({
      ...options,
      maxTokens: Math.min(options.maxTokens ?? model.maxOutputTokens, model.maxOutputTokens),
    })
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* (await this.prepareCall(options.provider, options.model, options.signal)).stream(options)
  }
}

export function registerModelHubChatAdapter(
  ctx: Context,
  service: ArkmeService,
  baseUrl: string,
  scope: () => Promise<string>,
) {
  const adapter = new ModelHubChatAdapter(
    {
      modelHubCatalog: (currentScope, signal) => service.modelHubCatalog(currentScope, signal),
      currentScope: scope,
      bearer: async () => (await service.resolveManagedAccessCredential()).reveal(),
      operation: options => {
        const session = options.sessionId ? ctx.get('sessions')?.get(options.sessionId) : undefined
        if (!session || options.purpose === 'session-title') return undefined
        const start = readSessionEvents(session).findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
        return start?.type === 'turn/start' ? turnOperationId(session, start) : undefined
      },
    },
    baseUrl,
    () => ctx.get('attachments'),
  )
  const registration = ctx.llm.registerAdapter([MODEL_HUB_PROVIDER], adapter)
  ctx.effect(() => {
    const refresh = () => registration.replace([MODEL_HUB_PROVIDER])
    const stopHub = service.onModelHubChanged(refresh)
    const stopScope = service.accountScope.subscribe(refresh)
    return () => {
      stopHub()
      stopScope()
    }
  }, 'dsh-arkme: model hub platform chat directory')
  return registration
}
