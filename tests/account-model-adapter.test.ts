import {expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({profiles:[] as Record<string,string>[]}))
vi.mock('@deepseek-ai/dsh-llm-pi-ai',()=>({PiAiAdapter:class{constructor(private options:any){}async prepareCall(){const profile=[...this.options.profiles().values()][0] as any;state.profiles.push(profile.headers);return{model:{},stream:async function*(){yield{type:'text-delta',text:'done'}}}}}}))
import {AccountModelAdapter,registerAccountModelDefault} from '../src/account-model-adapter.js'
import {MODEL_HUB_PROVIDER} from '../src/model-hub-adapter.js'
const base={uid:'id',route:'user-api/id',version_route:'user-api/id/version-1',name:'Own',disabled:false,execution:'cloud',protocol:'openai-chat',model_key:'owned',base_url:'https://example.com',key_configured:true,capabilities:{text:true,tools:true,images:false,json:true,stream:true,context_tokens:16384,output_tokens:4096}}
it('freezes a native DSH tool turn while giving every physical call a distinct id',async()=>{state.profiles=[];let model={...base},scope='prod:11';const adapter=new AccountModelAdapter({accountModels:async()=>({enabled:true,models:[model]} as any),currentScope:async()=>scope,bearer:async()=>'arkme-session',operation:()=> 'durable-turn'},'https://intelligent.example');const options={provider:'arkme-user-api',model:base.route,messages:[],maxTokens:100};for await(const _ of (await adapter.prepareCall('',base.route)).stream(options)){}model={...base,version_route:'user-api/id/version-2'};for await(const _ of (await adapter.prepareCall('',base.route)).stream(options)){}expect(state.profiles.map(item=>item['X-Arkme-Binding-Route'])).toEqual([base.version_route,base.version_route]);expect(new Set(state.profiles.map(item=>item['X-Arkme-Call-Id'])).size).toBe(2);expect(state.profiles.every(item=>item['X-Arkme-Operation-Id']==='durable-turn')).toBe(true);adapter.releaseOperation('durable-turn');for await(const _ of (await adapter.prepareCall('',base.route)).stream(options)){}expect(state.profiles[2]!['X-Arkme-Binding-Route']).toBe(model.version_route);const call=await adapter.prepareCall('',base.route);scope='prod:22';await expect(async()=>{for await(const _ of call.stream(options)){} }).rejects.toMatchObject({code:'ACCOUNT_CHANGED'})})

it('keeps an admitted tool turn on its frozen capabilities and rejects the next incompatible turn before dispatch', async () => {
  state.profiles = []
  let model = structuredClone(base), operation = 'running-turn'
  const adapter = new AccountModelAdapter({ accountModels:async()=>({enabled:true,models:[model]} as any), currentScope:async()=>'prod:11', bearer:async()=>'fixture-session', operation:()=>operation },'https://intelligent.example')
  const run = async () => { for await (const _ of (await adapter.prepareCall('',base.route)).stream({provider:'arkme-user-api',model:base.route,messages:[]})) {} }
  await run()
  model = {...model,version_route:'user-api/id/version-2',capabilities:{...model.capabilities,tools:false,stream:false}}
  await run()
  expect(state.profiles.map(item=>item['X-Arkme-Binding-Route'])).toEqual([base.version_route,base.version_route])
  operation = 'new-turn'
  await expect(run()).rejects.toThrow('DSH 对话：缺少工具调用、缺少流式输出')
  expect(state.profiles).toHaveLength(2)
  model.disabled = true
  operation = 'running-turn'
  await expect(run()).rejects.toThrow('账号模型不可用')
})

it('applies Model Hub slot.chat.main to native desktop default model and restores previous selection when cleared', async () => {
  const mem = new Map<string, string>()
  const store = {
    read: async (key: string) => mem.get(key),
    write: async (key: string, value: string) => { mem.set(key, value) },
    delete: async (key: string) => { mem.delete(key) },
  } as any
  let currentSelection: { provider: string; model: string } = { provider: 'arkme-managed', model: 'deepseek-v3' }
  const savedSelections: Array<{ provider: string; model: string }> = []
  const nativeDefault = {
    currentSelection: () => currentSelection,
    saveSelection: async (next: { provider: string; model: string }) => {
      currentSelection = next
      savedSelections.push(next)
    },
  }
  const hubListeners = new Set<() => void>()
  const accountListeners = new Set<() => void>()
  const scopeListeners = new Set<() => void>()
  let mainSlot = ''
  let failCatalog = false
  const makeCatalog = () => ({
    revision: 1,
    categories: [],
    slots: [],
    platforms: [{ platform: 'tencent-tokenhub', display_name: '腾讯云 TokenHub', short_name: 'TokenHub', configured: true }],
    models: [{
      canonical_id: 'deepseek-v3',
      display_name: 'DeepSeek V3',
      primary_category: 'text',
      categories: ['text'],
      input_modalities: ['text'],
      output_modalities: ['text'],
      capability_tags: ['tools', 'stream'],
      channels_view: [{
        platform: 'tencent-tokenhub',
        driver: 'openai_chat_compat',
        route: 'platform-key/tencent-tokenhub/deepseek-v3',
        available: true,
        billing_source: 'user_platform_key',
      }],
    }],
    custom_models: [],
    preferences: { capability_slots: mainSlot ? { 'slot.chat.main': mainSlot } : {}, skip_byok_video_check: false },
    official_enabled: true,
  })
  const service = {
    modelHubCatalog: async () => {
      if (failCatalog) throw new Error('network timeout')
      return makeCatalog()
    },
    accountModels: async () => ({ enabled: false, models: [], preferences: { default_route: '', scenes: {} } }),
    onModelHubChanged: (fn: () => void) => { hubListeners.add(fn); return () => hubListeners.delete(fn) },
    onAccountModelsChanged: (fn: () => void) => { accountListeners.add(fn); return () => accountListeners.delete(fn) },
    accountScope: { subscribe: (fn: () => void) => { scopeListeners.add(fn); return () => scopeListeners.delete(fn) } },
  } as any
  const cleanups: Array<() => void> = []
  const ctx = {
    inject: (_deps: string[], cb: (d: any) => void) => cb({
      get: () => nativeDefault,
      effect: (fn: () => () => void) => { cleanups.push(fn()) },
    }),
  } as any
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)) }

  registerAccountModelDefault(ctx, service, store, async () => 'prod:11')
  await flush()
  expect(savedSelections).toEqual([])

  // Bind platform model to slot.chat.main -> selects MODEL_HUB_PROVIDER
  mainSlot = 'platform-key/tencent-tokenhub/deepseek-v3'
  hubListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: MODEL_HUB_PROVIDER, model: 'platform-key/tencent-tokenhub/deepseek-v3' })
  expect(mem.get('system-default:prod:11')).toBe(JSON.stringify({ provider: 'arkme-managed', model: 'deepseek-v3' }))

  // Transient catalog fetch failure must NOT roll back the active Model Hub default
  failCatalog = true
  accountListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: MODEL_HUB_PROVIDER, model: 'platform-key/tencent-tokenhub/deepseek-v3' })
  expect(mem.get('system-default:prod:11')).toBe(JSON.stringify({ provider: 'arkme-managed', model: 'deepseek-v3' }))
  failCatalog = false

  // Clear slot.chat.main -> restores original native default
  mainSlot = ''
  hubListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v3' })
  expect(mem.has('system-default:prod:11')).toBe(false)
  cleanups.forEach(fn => fn())
})

it('releases non-durable turnStream entries in finally so >512 calls never hit MODEL_LIMIT', async () => {
  const adapter = new AccountModelAdapter({
    accountModels: async () => ({ enabled: true, models: [base] } as any),
    currentScope: async () => 'prod:11',
    bearer: async () => 'arkme-session',
    operation: () => undefined,
  }, 'https://intelligent.example')
  const options = { provider: 'arkme-user-api', model: base.route, messages: [], purpose: 'session-title' } as any
  for (let i = 0; i < 520; i += 1) {
    const call = await adapter.prepareCall('', base.route)
    if (i % 10 === 0) {
      const iter = call.stream(options)[Symbol.asyncIterator]()
      await iter.next()
      await iter.return?.()
    } else {
      for await (const _ of call.stream(options)) {}
    }
  }
  expect((adapter as unknown as { turns: Map<string, unknown> }).turns.size).toBe(0)
})

it('switches unconfigured deepseek-official default to arkme-managed while preserving configured providers', async () => {
  const mem = new Map<string, string>()
  const store = {
    read: async (key: string) => mem.get(key),
    write: async (key: string, value: string) => { mem.set(key, value) },
    delete: async (key: string) => { mem.delete(key) },
  } as any
  let currentSelection: { provider: string; model: string } = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const savedSelections: Array<{ provider: string; model: string }> = []
  const nativeDefault = {
    currentSelection: () => currentSelection,
    saveSelection: async (next: { provider: string; model: string }) => {
      currentSelection = next
      savedSelections.push(next)
    },
  }
  const adapterListeners = new Set<() => void>()
  const hubListeners = new Set<() => void>()
  const accountListeners = new Set<() => void>()
  const scopeListeners = new Set<() => void>()
  let deepseekModels: Array<{ id: string }> = []
  let managedModels: Array<{ id: string }> = []
  let mainSlot = ''
  const service = {
    modelHubCatalog: async () => ({
      revision: 1, categories: [], slots: [],
      platforms: [{ platform: 'tencent-tokenhub', display_name: 'TokenHub', short_name: 'TokenHub', configured: true }],
      models: [{
        canonical_id: 'deepseek-v3', display_name: 'DeepSeek V3', primary_category: 'text', categories: ['text'],
        input_modalities: ['text'], output_modalities: ['text'], capability_tags: ['tools', 'stream'],
        channels_view: [{ platform: 'tencent-tokenhub', driver: 'openai_chat_compat', route: 'platform-key/tencent-tokenhub/deepseek-v3', available: true, billing_source: 'user_platform_key' }],
      }],
      custom_models: [],
      preferences: { capability_slots: mainSlot ? { 'slot.chat.main': mainSlot } : {}, skip_byok_video_check: false },
      official_enabled: true,
    }),
    accountModels: async () => ({ enabled: false, models: [], preferences: { default_route: '', scenes: {} } }),
    onModelHubChanged: (fn: () => void) => { hubListeners.add(fn); return () => hubListeners.delete(fn) },
    onAccountModelsChanged: (fn: () => void) => { accountListeners.add(fn); return () => accountListeners.delete(fn) },
    accountScope: { subscribe: (fn: () => void) => { scopeListeners.add(fn); return () => scopeListeners.delete(fn) } },
  } as any
  const cleanups: Array<() => void> = []
  const ctx = {
    llm: {
      listModels: async (provider: string) => {
        if (provider === 'deepseek-official') return deepseekModels
        if (provider === 'arkme-managed') return managedModels
        return []
      },
    },
    on: (event: string, fn: () => void) => {
      if (event === 'llm/adapters-updated') adapterListeners.add(fn)
      return () => { adapterListeners.delete(fn) }
    },
    inject: (_deps: string[], cb: (d: any) => void) => cb({
      get: () => nativeDefault,
      effect: (fn: () => () => void) => { cleanups.push(fn()) },
    }),
  } as any
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)) }

  // 1) Before arkme-managed registers (empty catalog), leaves selection untouched safely.
  registerAccountModelDefault(ctx, service, store, async () => 'prod:11')
  await flush()
  expect(currentSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })

  // 2) Once arkme-managed adapter registers and announces deepseek-v4-flash, unconfigured deepseek-official switches automatically.
  managedModels = [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-v4-flash' }]
  adapterListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v4-flash' })

  // 3) If user has a configured deepseek-official API key (listModels non-empty), NEVER overwrite it.
  deepseekModels = [{ id: 'deepseek-flash' }]
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const countBefore = savedSelections.length
  accountListeners.forEach(fn => fn())
  await flush()
  expect(savedSelections.length).toBe(countBefore)
  expect(currentSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })

  // 4) When clearing Model Hub back to a previously-saved unconfigured deepseek-official, heal to arkme-managed.
  deepseekModels = []
  mainSlot = 'platform-key/tencent-tokenhub/deepseek-v3'
  hubListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: MODEL_HUB_PROVIDER, model: 'platform-key/tencent-tokenhub/deepseek-v3' })
  mainSlot = ''
  hubListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v4-flash' })

  // 5) Even when accountModels() throws transiently, an unconfigured deepseek-official default still heals to arkme-managed.
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  service.accountModels = async () => { throw new Error('offline') }
  adapterListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v4-flash' })

  // 6) Real @deepseek-ai/dsh-llm NO_ADAPTER error on deepseek-account heals to arkme-managed, while transient NETWORK_ERROR does NOT overwrite.
  let throwCode = 'NO_ADAPTER'
  ctx.llm.listModels = async (provider: string) => {
    if (provider === 'deepseek-account') {
      throw Object.assign(new Error('no adapter'), { code: throwCode })
    }
    if (provider === 'arkme-managed') return managedModels
    return []
  }
  currentSelection = { provider: 'deepseek-account', model: 'deepseek-flash' }
  adapterListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v4-flash' })

  throwCode = 'NETWORK_ERROR'
  currentSelection = { provider: 'deepseek-account', model: 'deepseek-flash' }
  adapterListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'deepseek-account', model: 'deepseek-flash' })

  // 7) Async race protection: if user switches to a valid third-party provider while managed listModels is in flight, NEVER overwrite it!
  let resolveManaged!: (models: Array<{ id: string }>) => void
  ctx.llm.listModels = async (provider: string) => {
    if (provider === 'deepseek-official') return []
    if (provider === 'arkme-managed') {
      return await new Promise<Array<{ id: string }>>(resolve => { resolveManaged = resolve })
    }
    return []
  }
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  adapterListeners.forEach(fn => fn())
  await flush()
  // User manually selects another provider before async managed catalog finishes.
  currentSelection = { provider: 'custom-openai', model: 'gpt-5' }
  resolveManaged([{ id: 'deepseek-v4-flash' }])
  await flush()
  expect(currentSelection).toEqual({ provider: 'custom-openai', model: 'gpt-5' })

  // 8) If deepseek-official becomes configured while managed listModels is in flight, do NOT overwrite it!
  let deepseekLiveModels: Array<{ id: string }> = []
  let resolveManaged2!: (models: Array<{ id: string }>) => void
  ctx.llm.listModels = async (provider: string) => {
    if (provider === 'deepseek-official') return deepseekLiveModels
    if (provider === 'arkme-managed') {
      return await new Promise<Array<{ id: string }>>(resolve => { resolveManaged2 = resolve })
    }
    return []
  }
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  adapterListeners.forEach(fn => fn())
  await flush()
  deepseekLiveModels = [{ id: 'deepseek-flash' }]
  resolveManaged2([{ id: 'deepseek-v4-flash' }])
  await flush()
  expect(currentSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })

  // 9) Queued multi-event restore (Hub + Account + Adapters) after user manually switches away from Model Hub retires stale backup and preserves user choice.
  deepseekLiveModels = []
  let resolveManaged3!: (models: Array<{ id: string }>) => void
  let blockManaged3 = false
  ctx.llm.listModels = async (provider: string) => {
    if (provider === 'deepseek-official') return []
    if (provider === 'arkme-managed') {
      if (blockManaged3) return await new Promise<Array<{ id: string }>>(resolve => { resolveManaged3 = resolve })
      return [{ id: 'deepseek-v4-flash' }]
    }
    return []
  }
  service.accountModels = async () => ({ enabled: false, models: [], preferences: { default_route: '', scenes: {} } })
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  mainSlot = 'platform-key/tencent-tokenhub/deepseek-v3'
  hubListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: MODEL_HUB_PROVIDER, model: 'platform-key/tencent-tokenhub/deepseek-v3' })

  // Clear Model Hub and queue multiple consecutive sync events while first restore is in flight.
  mainSlot = ''
  blockManaged3 = true
  hubListeners.forEach(fn => fn())
  accountListeners.forEach(fn => fn())
  adapterListeners.forEach(fn => fn())
  await flush()
  // User manually switches to third-party provider before queued syncs settle.
  currentSelection = { provider: 'custom-claude', model: 'claude-4' }
  blockManaged3 = false
  resolveManaged3([{ id: 'deepseek-v4-flash' }])
  await flush()
  await flush()
  expect(currentSelection).toEqual({ provider: 'custom-claude', model: 'claude-4' })

  // 10) Process restart with persisted connector ownership + cross-account A->B->A preserves user manual switch.
  cleanups.splice(0).forEach(fn => fn())
  let activeScope = 'prod:11'
  let connectorEnabled = true
  const persistedMem = new Map<string, string>()
  const persistedStore = {
    read: async (k: string) => persistedMem.get(k),
    write: async (k: string, v: string) => { persistedMem.set(k, v) },
    delete: async (k: string) => { persistedMem.delete(k) },
  } as any
  currentSelection = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const connService = {
    modelHubCatalog: async () => ({ revision: 1, categories: [], slots: [], platforms: [], models: [], custom_models: [], preferences: { capability_slots: {}, skip_byok_video_check: false }, official_enabled: true }),
    accountModels: async () => connectorEnabled
      ? { enabled: true, models: [{ route: 'connector/local-1', disabled: false, execution: 'connector', host_provider: 'local-ollama', model_key: 'llama3' }], preferences: { default_route: 'connector/local-1', scenes: {} } }
      : { enabled: false, models: [], preferences: { default_route: 'system-default', scenes: {} } },
    onModelHubChanged: (fn: () => void) => { hubListeners.add(fn); return () => hubListeners.delete(fn) },
    onAccountModelsChanged: (fn: () => void) => { accountListeners.add(fn); return () => accountListeners.delete(fn) },
    accountScope: { subscribe: (fn: () => void) => { scopeListeners.add(fn); return () => scopeListeners.delete(fn) } },
  } as any
  ctx.llm.listModels = async (provider: string) => provider === 'arkme-managed' ? [{ id: 'deepseek-v4-flash' }] : []
  registerAccountModelDefault(ctx, connService, persistedStore, async () => activeScope)
  await flush()
  expect(currentSelection).toEqual({ provider: 'local-ollama', model: 'llama3' })
  // Simulate process restart: dispose first registration, disable connector remotely, re-register with same store.
  cleanups.splice(0).forEach(fn => fn())
  connectorEnabled = false
  registerAccountModelDefault(ctx, connService, persistedStore, async () => activeScope)
  await flush()
  expect(currentSelection).toEqual({ provider: 'arkme-managed', model: 'deepseek-v4-flash' })

  // Cross-account switch after user manually picked third-party model must NOT overwrite user's choice.
  connectorEnabled = true
  accountListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'local-ollama', model: 'llama3' })
  // Adapter update while connector is enabled and user manually switched to third-party must NOT re-apply connector!
  currentSelection = { provider: 'manual-openai', model: 'gpt-5' }
  adapterListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'manual-openai', model: 'gpt-5' })

  // Stale cross-account restore (A -> B -> A while reading backup) must NOT delete A's backup!
  currentSelection = { provider: 'local-ollama', model: 'llama3' }
  let releasePriorRead!: () => void
  let holdPriorRead = true
  const origRead = persistedStore.read
  persistedStore.read = async (k: string) => {
    if (k === 'system-default:prod:11' && holdPriorRead) {
      await new Promise<void>(resolve => { releasePriorRead = resolve })
    }
    return origRead(k)
  }
  activeScope = 'prod:22'
  scopeListeners.forEach(fn => fn())
  await flush()
  // Switch back to prod:11 before prod:22's cross-account read resolves.
  activeScope = 'prod:11'
  holdPriorRead = false
  releasePriorRead()
  await flush()
  expect(persistedMem.has('system-default:prod:11')).toBe(true)
  persistedStore.read = origRead

  // Actual settled cross-account switch after manual pick preserves manual model.
  currentSelection = { provider: 'manual-openai', model: 'gpt-5' }
  activeScope = 'prod:22'
  connectorEnabled = false
  scopeListeners.forEach(fn => fn())
  await flush()
  expect(currentSelection).toEqual({ provider: 'manual-openai', model: 'gpt-5' })

  cleanups.forEach(fn => fn())
})
