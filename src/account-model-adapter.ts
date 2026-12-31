// PARITY_SPEC: docs/feature-parity/dsh-default-model-and-arko-file-attachment.md (跨端对齐必读：电脑端未配Key默认托管模型自愈与云端Arko文件附件契约)
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmError, resolveRetryPolicy, type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { createProvider, type Provider } from '@earendil-works/pi-ai/models'
import type { Api, Model } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { createHash, randomUUID } from 'node:crypto'
import { accountModelSupportsDsh, accountModelDshIssues, type AccountModel, type AccountModelSettings } from './account-models.js'
import { readSessionEvents } from './dsh-session-events.js'
import { ARKME_MANAGED_MODEL, ARKME_MANAGED_PROVIDER } from './managed-ai/adapter.js'
import { turnOperationId } from './managed-ai/operation.js'
import { MODEL_HUB_PROVIDER, resolveModelHubMainChatRoute } from './model-hub-adapter.js'
import type { ArkmeService } from './arkme-service.js'

export const ACCOUNT_MODEL_PROVIDER = 'arkme-user-api'
const retry = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'Arkme account models')
export interface AccountModelAdapterOwner {
  accountModels(scope: string, signal?: AbortSignal): Promise<AccountModelSettings>
  currentScope(): Promise<string>
  bearer(): Promise<string>
  operation?(options:GenerateOptions):string|undefined
}
function info(model: AccountModel): LlmResolvedModelInfo {
  return { provider: ACCOUNT_MODEL_PROVIDER, id: model.route, name: model.name, description: '自提供 API · 使用提供方账号额度', inputModalities: model.capabilities.images ? ['text', 'image'] : ['text'], context: { contextWindow: model.capabilities.context_tokens }, defaultMaxTokens: model.capabilities.output_tokens }
}

export class AccountModelAdapter extends LlmAdapter {
  constructor(private readonly owner: AccountModelAdapterOwner, private readonly baseUrl: string, private readonly attachments?: NonNullable<ConstructorParameters<typeof PiAiAdapter>[0]['resolveAttachments']>) { super() }
  providerInfo(provider: string) { return { id:provider, name: '自提供模型', description: '账号绑定 API，可在即我设置中管理' } }
  retryPolicy() { return retry }
  async listModels(): Promise<readonly LlmModelInfo[]> {
    try { const data = await this.owner.accountModels(await this.owner.currentScope()); return data.enabled ? data.models.filter(model => model.execution === 'cloud' && accountModelSupportsDsh(model)).map(info) : [] } catch { return [] }
  }
  private async selected(id: string, signal?: AbortSignal): Promise<{ model: AccountModel; scope: string }> {
    const scope = await this.owner.currentScope(), data = await this.owner.accountModels(scope, signal)
    const model = data.models.find(model => model.route === id && model.execution === 'cloud')
    if (!model || !data.enabled || model.disabled) throw new LlmError('账号模型不可用，请到即我设置检查绑定', 'MODEL_UNAVAILABLE')
    return { model, scope }
  }
  async resolveModel(_provider: string, id: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> { return info((await this.selected(id, signal)).model) }
  private readonly turns = new Map<string, AccountModel>()
  releaseOperation(operation:string){for(const key of this.turns.keys())if(key.startsWith(`${operation}:`))this.turns.delete(key)}
  async prepareCall(_provider: string, id: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const { model, scope } = await this.selected(id, signal), token = await this.owner.bearer()
    if (await this.owner.currentScope() !== scope) throw new LlmError('账号已切换，请重新选择模型', 'ACCOUNT_CHANGED')
    return { model: info(model), stream: options => this.turnStream(model, scope, token, options) }
  }
  private async delegate(model: AccountModel, token: string, operation: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const id = model.route
    const api: Api = model.protocol === 'openai-chat' ? 'openai-completions' : model.protocol
    const endpoint = `${this.baseUrl.replace(/\/+$/, '')}/api/v1/user-models`
    const descriptor: Model<Api> = { id: model.route, name: model.name, api, provider: ACCOUNT_MODEL_PROVIDER, baseUrl: endpoint, reasoning: false, input: model.capabilities.images ? ['text', 'image'] : ['text'], contextWindow: model.capabilities.context_tokens, maxTokens: model.capabilities.output_tokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
    const protocol = api === 'openai-completions' ? openAICompletionsApi() : api === 'openai-responses' ? openAIResponsesApi() : anthropicMessagesApi()
    const provider: Provider = createProvider({ id: ACCOUNT_MODEL_PROVIDER, name: '自提供模型', baseUrl: endpoint, models: [descriptor], api: protocol, auth: { apiKey: { name: '即我账号', resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key ?? token }, source: 'Arkme account' }) } } })
    const profile: ResolvedPiAiProviderProfile = {
      provider: ACCOUNT_MODEL_PROVIDER, displayName: '自提供模型', api, baseURL: endpoint, piProvider: provider,
      headers: { Authorization: `Bearer ${token}`, 'X-Arkme-Binding-Route': model.version_route, 'X-Arkme-Call-Id': randomUUID(), 'X-Arkme-Operation-Id': operation },
      timeoutMs: 120000, streamIdleTimeoutMs: 120000, maxRequestImageBytes: 6 << 20, requestImagePixelBudget: 4_194_304, requestImageMaxBytes: 1 << 20,
      retryPolicy: retry, modelErrors: new Map(), configuredMaxTokens: new Map([[model.route, model.capabilities.output_tokens]]),
    }
    // Native codecs own tools, protocol replay state, images and reasoning.
    // This adapter supplies only account identity and a frozen gateway route.
    const delegate = new PiAiAdapter({ profiles: () => new Map([[ACCOUNT_MODEL_PROVIDER, profile]]), resolveApiKey: async () => token,
      auth: { credentials: { read: async () => undefined, list: async () => [], modify: async () => { throw new Error('Account model OAuth is not supported') }, delete: async () => {} }, authContext: { env: async () => undefined, fileExists: async () => false } },
      ...(this.attachments ? { resolveAttachments: this.attachments } : {}),
    })
    const prepared = await delegate.prepareCall(ACCOUNT_MODEL_PROVIDER, id, signal)
    return prepared
  }
  private async *turnStream(current: AccountModel, scope: string, token: string, options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (await this.owner.currentScope() !== scope) throw new LlmError('账号已切换，请重新选择模型', 'ACCOUNT_CHANGED')
    const lastUser = [...options.messages].reverse().find(message => message.role === 'user' && 'id' in message)
    // Durable user identity groups every tool step into one logical operation.
    // Request-only inputs have no durable turn and are intentionally independent.
    const ownerOperation = this.owner.operation?.(options)
    const operation = ownerOperation ?? createHash('sha256').update(JSON.stringify([scope,options.sessionId,lastUser && 'id' in lastUser ? lastUser.id : randomUUID(),options.purpose])).digest('hex')
    const key = `${operation}:${current.uid}`
    let model = this.turns.get(key)
    if (!model) {
      if (this.turns.size >= 512) throw new LlmError('模型任务快照已达本机上限，请重启 Host 后继续新任务', 'MODEL_LIMIT')
      // New turns validate the current configuration; continuing tool steps
      // use the already frozen version even after a capability edit.
      const issues = accountModelDshIssues(current)
      if (issues.length) throw new LlmError(`DSH 对话：${issues.join('、')}。请在使用偏好中选择其他模型`, 'MODEL_UNAVAILABLE')
      model = structuredClone(current); this.turns.set(key,model)
    }
    try {
      const prepared = await this.delegate(model,token,operation,options.signal)
      yield* prepared.stream({...options,maxTokens:Math.min(options.maxTokens ?? model.capabilities.output_tokens,model.capabilities.output_tokens)})
    } finally {
      if (ownerOperation === undefined) this.turns.delete(key)
    }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> { yield* (await this.prepareCall(options.provider, options.model, options.signal)).stream(options) }
}

export function registerAccountModelAdapter(ctx: Context, service: ArkmeService, baseUrl: string, scope: () => Promise<string>) {
  const adapter = new AccountModelAdapter({ accountModels: (scope, signal) => service.accountModels(scope, signal), currentScope: scope, bearer: async () => (await service.resolveManagedAccessCredential()).reveal(), operation: options=>{const session=options.sessionId?ctx.get('sessions')?.get(options.sessionId):undefined;if(!session||options.purpose==='session-title')return undefined;const start=readSessionEvents(session).findLast(event=>event.type==='turn/start'||event.type==='turn/end');return start?.type==='turn/start'?turnOperationId(session,start):undefined} }, baseUrl, () => ctx.get('attachments'))
  ctx.on('session/event',(session,event)=>{if(event.type!=='turn/end')return;const start=readSessionEvents(session).findLast(item=>item.type==='turn/start'&&item.data.turn===event.data.turn);if(start?.type==='turn/start')adapter.releaseOperation(turnOperationId(session,start))},{global:true})
  const registration = ctx.llm.registerAdapter([ACCOUNT_MODEL_PROVIDER], adapter)
  ctx.effect(() => { const refresh=()=>registration.replace([ACCOUNT_MODEL_PROVIDER]);const stop=service.onAccountModelsChanged(refresh), stopScope=service.accountScope.subscribe(refresh);return ()=>{stop();stopScope()} }, 'dsh-arkme: account model directory')
  return registration
}

const BUILTIN_UNCONFIGURED_PROVIDERS = new Set(['deepseek-official', 'deepseek-account'])

export function registerAccountModelDefault(ctx: Context, service: ArkmeService, store: import('./keychain-store.js').ArkmeSecureValueStore, scope: () => Promise<string>) {
  ctx.inject(['agentDefaultModel'], defaults => {
    let active = true, serial: Promise<void> = Promise.resolve()
    let adapterEpoch = 0
    let restoreDeferred = false
    const ownedKey = (accountScope: string) => `owned-default:${accountScope}`
    const readSelection = async (storageKey: string): Promise<import('@deepseek-ai/dsh-agent').ModelSelection | undefined> => {
      const raw = await store.read(storageKey)
      if (!raw) return undefined
      try { return JSON.parse(raw) as import('@deepseek-ai/dsh-agent').ModelSelection }
      catch { return undefined }
    }
    const llmService = () => (ctx as unknown as {
      llm?: { listModels?: (provider: string) => Promise<readonly LlmModelInfo[]> }
      get?: (name: string) => unknown
    }).llm ?? (ctx as unknown as { get?: (name: string) => unknown }).get?.('llm') as
      | { listModels?: (provider: string) => Promise<readonly LlmModelInfo[]> }
      | undefined
    const isUnconfiguredBuiltinSelection = async (
      selection: import('@deepseek-ai/dsh-agent').ModelSelection | undefined,
    ): Promise<boolean> => {
      const provider = selection?.provider?.trim() ?? ''
      if (provider === '') return true
      if (!BUILTIN_UNCONFIGURED_PROVIDERS.has(provider)) return false
      const listModels = llmService()?.listModels
      if (typeof listModels !== 'function') return false
      try {
        const models = await listModels.call(llmService(), provider)
        return models.length === 0
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
        return code === 'NO_ADAPTER' || code === 'UNKNOWN_PROVIDER'
      }
    }
    const sameSelection = (
      left: import('@deepseek-ai/dsh-agent').ModelSelection | undefined,
      right: import('@deepseek-ai/dsh-agent').ModelSelection | undefined,
    ): boolean =>
      (left?.provider ?? '') === (right?.provider ?? '')
      && (left?.model ?? '') === (right?.model ?? '')
      && (left?.reasoningEffort ?? '') === (right?.reasoningEffort ?? '')
    const isSelectionStillOwned = (
      current: import('@deepseek-ai/dsh-agent').ModelSelection | undefined,
      owned: import('@deepseek-ai/dsh-agent').ModelSelection | undefined,
    ): boolean =>
      owned !== undefined
        ? sameSelection(current, owned)
        : (current?.provider === MODEL_HUB_PROVIDER || current?.provider === ACCOUNT_MODEL_PROVIDER)
    const resolveManagedDefaultSelection = async (): Promise<import('@deepseek-ai/dsh-agent').ModelSelection | undefined> => {
      const listModels = llmService()?.listModels
      if (typeof listModels !== 'function') return undefined
      try {
        const models = await listModels.call(llmService(), ARKME_MANAGED_PROVIDER)
        const chosen = models.find(item => item.id === ARKME_MANAGED_MODEL) ?? models[0]
        return chosen ? { provider: ARKME_MANAGED_PROVIDER, model: chosen.id } : undefined
      } catch {
        return undefined
      }
    }
    const healUnconfiguredDefault = async (
      nativeDefault: import('@deepseek-ai/dsh-agent-default-model').AgentDefaultModelConfig,
      expectedScope: string,
    ): Promise<void> => {
      const startEpoch = adapterEpoch
      const snapshot = nativeDefault.currentSelection()
      if (!await isUnconfiguredBuiltinSelection(snapshot)) return
      const managed = await resolveManagedDefaultSelection()
      if (!managed) return
      const stillUnconfigured = await isUnconfiguredBuiltinSelection(snapshot)
      const latestScope = await scope()
      // Final synchronous gate right before saveSelection: no awaits after checking active, adapterEpoch, and currentSelection.
      if (!stillUnconfigured || !active || latestScope !== expectedScope || adapterEpoch !== startEpoch) return
      if (!sameSelection(nativeDefault.currentSelection(), snapshot)) return
      await nativeDefault.saveSelection(managed)
    }
    const sync = (reason: 'full' | 'adapters' = 'full') => {
      const update = async () => {
        const currentScope = await scope()
        if (!active) return
        const nativeDefault = defaults.get('agentDefaultModel') as import('@deepseek-ai/dsh-agent-default-model').AgentDefaultModelConfig
        if (reason === 'adapters' && !restoreDeferred) {
          // Adapter catalog updates must never re-apply Model Hub/BYOK over a user's manual selection;
          // they only heal an unconfigured built-in default (or finish a deferred restore).
          await healUnconfiguredDefault(nativeDefault, currentScope)
          return
        }
        const previousScope = await store.read('active-account-default')
        if (!active || await scope() !== currentScope) return
        if (previousScope && previousScope !== currentScope) {
          const priorKey = `system-default:${previousScope}`
          const prior = await readSelection(priorKey)
          const priorOwned = await readSelection(ownedKey(previousScope))
          const beforeCrossRestore = nativeDefault.currentSelection()
          const latestScope = await scope()
          // Never delete persisted backup if this task became stale or was disposed mid-read.
          if (!active || latestScope !== currentScope) return
          if (prior && isSelectionStillOwned(beforeCrossRestore, priorOwned)) {
            if (sameSelection(nativeDefault.currentSelection(), beforeCrossRestore)) {
              await nativeDefault.saveSelection(prior)
            }
          }
          await store.delete(priorKey)
          await store.delete(ownedKey(previousScope))
          await store.delete('active-account-default')
        }
        const key = `system-default:${currentScope}`
        let hubRoute: string | undefined
        let hubCatalogFailed = false
        if (typeof service.modelHubCatalog === 'function') {
          try {
            const catalog = await service.modelHubCatalog(currentScope)
            if (!active || await scope() !== currentScope) return
            hubRoute = resolveModelHubMainChatRoute(catalog)
          } catch {
            hubCatalogFailed = true
          }
        }
        const previous = await store.read(key)
        if (hubRoute) {
          if (!previous) await store.write(key, JSON.stringify(nativeDefault.currentSelection()))
          if (await scope() !== currentScope || !active) return
          const target = { provider: MODEL_HUB_PROVIDER, model: hubRoute }
          await nativeDefault.saveSelection(target)
          await store.write(ownedKey(currentScope), JSON.stringify(target))
          await store.write('active-account-default', currentScope)
          return
        }
        if (hubCatalogFailed && nativeDefault.currentSelection()?.provider === MODEL_HUB_PROVIDER) {
          // Do not roll back an active Model Hub default on a transient catalog fetch failure.
          return
        }
        let settings: AccountModelSettings | undefined
        try {
          settings = await service.accountModels(currentScope)
        } catch {
          settings = undefined
        }
        if (!active || await scope() !== currentScope) return
        if (!settings) {
          await healUnconfiguredDefault(nativeDefault, currentScope)
          return
        }
        const route = settings.enabled ? (settings.preferences.scenes.dsh || settings.preferences.default_route) : ''
        const model = settings.enabled ? settings.models.find(model => model.route === route && !model.disabled) : undefined
        if (model) {
          if (!previous) await store.write(key, JSON.stringify(nativeDefault.currentSelection()))
          const selected = model.execution === 'cloud' ? { provider: ACCOUNT_MODEL_PROVIDER, model: model.route } : { provider: model.host_provider!, model: model.model_key }
          if (await scope() !== currentScope || !active) return
          await nativeDefault.saveSelection(selected)
          await store.write(ownedKey(currentScope), JSON.stringify(selected))
          await store.write('active-account-default', currentScope)
        } else if (previous && (!route || route === 'system-default' || (!hubCatalogFailed && nativeDefault.currentSelection()?.provider === MODEL_HUB_PROVIDER))) {
          if (await scope() !== currentScope || !active) return
          const startEpoch = adapterEpoch
          const beforeRestore = nativeDefault.currentSelection()
          const persistedOwned = await readSelection(ownedKey(currentScope))
          if (!isSelectionStillOwned(beforeRestore, persistedOwned)) {
            // User manually picked a different provider: retire stale backup so queued syncs cannot overwrite it.
            await store.delete(key)
            await store.delete(ownedKey(currentScope))
            await store.delete('active-account-default')
            return
          }
          const restored = JSON.parse(previous) as import('@deepseek-ai/dsh-agent').ModelSelection
          const fallback = await isUnconfiguredBuiltinSelection(restored)
            ? await resolveManagedDefaultSelection()
            : undefined
          const stillUnconfigured = fallback ? await isUnconfiguredBuiltinSelection(restored) : false
          const latestScope = await scope()
          if (!active || latestScope !== currentScope) return
          if (!sameSelection(nativeDefault.currentSelection(), beforeRestore)) {
            // User switched selection while awaiting discovery: discard stale backup and preserve user's new choice.
            await store.delete(key)
            await store.delete(ownedKey(currentScope))
            await store.delete('active-account-default')
            return
          }
          // If adapters changed while probing, keep backup intact and let the already-queued sync re-evaluate cleanly.
          if (fallback && adapterEpoch !== startEpoch) {
            restoreDeferred = true
            return
          }
          restoreDeferred = false
          const finalSelection = fallback && stillUnconfigured ? fallback : restored
          await nativeDefault.saveSelection(finalSelection)
          await store.delete(key)
          await store.delete(ownedKey(currentScope))
          await store.delete('active-account-default')
        } else if (!route || route === 'system-default') {
          restoreDeferred = false
          await healUnconfiguredDefault(nativeDefault, currentScope)
        }
      }
      serial = serial.then(update, update).catch(() => undefined)
    }
    sync('full')
    const stop = service.onAccountModelsChanged(() => sync('full'))
    const stopHub = typeof service.onModelHubChanged === 'function' ? service.onModelHubChanged(() => sync('full')) : () => undefined
    const stopScope = service.accountScope.subscribe(() => sync('full'))
    const stopAdapters = typeof (ctx as unknown as { on?: (event: string, listener: () => void) => () => void }).on === 'function'
      ? (ctx as unknown as { on: (event: string, listener: () => void) => () => void }).on('llm/adapters-updated', () => {
        adapterEpoch += 1
        sync(restoreDeferred ? 'full' : 'adapters')
      })
      : () => undefined
    defaults.effect(() => () => { active = false; stop(); stopHub(); stopScope(); stopAdapters() }, 'dsh-arkme: account model default selection')
  })
}
