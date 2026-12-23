import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId as CallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { CordisOpenApiMcpRuntime } from '../src/openapi-mcp/mcp-runtime.js'
import { ManagedOpenApiMcpExecutionSupersededError } from '../src/openapi-mcp/types.js'
import { SecretValue } from '../src/secret-value.js'
import {
  ARKME_COMPACT_DIRECT_TOOLS,
  ARKME_TOOL_INVOKE_NAME,
  ARKME_TOOL_SEARCH_NAME,
  ArkmeToolSurface,
  registerArkmeTools,
  type ArkmeToolPorts,
} from '../src/tools/index.js'
import { registerArkmeExtensionTools } from '../src/tools/extensions/index.js'
import { registerArkmeMiniAppTools } from '../src/tools/miniapps/index.js'
import { registerModelHubTools } from '../src/model-hub-tools.js'
import { registerOpenApiMcpLifecycleTools, registerExternalAiGrantTool } from '../src/openapi-mcp/status-tool.js'
import { createSessionInput } from './helpers/session-input.js'
import { recordToolResults, sessionEvents } from './helpers/tool-session.js'

function estimateTokens(text: string): number {
  // Conservative cross-tokenizer estimate (~3.5 chars/token for mixed JSON schema + EN/ZH prompt).
  return Math.ceil(text.length / 3.5)
}

function makeFakePorts(overrides: Partial<ArkmeToolPorts> = {}): ArkmeToolPorts {
  return {
    providerCapabilities: () => ({
      contractVersion: 1,
      provider: '@senguoyun/dsh-arkme',
      sdk: '@senguoyun/dsh-arkme/sdk',
      environment: 'test',
      features: {
        authStatus: true, cachedSnapshot: true, remoteRefresh: true, search: true,
        createText: true, retryOutbox: true, revisionPolling: true, userProfile: true,
        imageRead: true, sourceDirectory: true, sourceTimeline: true, sourceTextSend: true,
      },
      limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152 },
    }),
    createGroup: vi.fn(async (title: string) => ({ sourceRef: 'group-ref-1', title })),
    listExternalAiGrants: vi.fn(async () => ({ grants: [], manageUrl: 'https://example.com' })),
    ...overrides,
  } as unknown as ArkmeToolPorts
}

function makeFakeMcpTools(count: number): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    {
      name: 'mcp__arkme__remove_group_members',
      description: 'Batch remove one or more members from a group chat.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                item_id: { type: 'string' },
                chat_session_uid: { type: 'string' },
                target_user_ref: { type: 'string' },
                prevent_rejoin: { type: 'boolean' },
              },
              required: ['item_id', 'chat_session_uid', 'target_user_ref'],
              additionalProperties: false,
            },
          },
        },
        required: ['items'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            content: { type: 'array', items: {} },
            structuredContent: { type: 'object' },
          },
          required: ['content'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify((value as { structuredContent?: unknown }).structuredContent ?? value) }],
      },
      execute: vi.fn(async () => ({
        content: [{ type: 'text', text: '{"items":[{"status":"succeeded"}]}' }],
        structuredContent: { items: [{ status: 'succeeded' }] },
      })),
    },
    defineTool({
      name: 'mcp__arkme__create_records',
      description: 'Create records via OpenAPI MCP (overlaps with builtin arkme_record_create).',
      parameters: { text: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async ({ text }) => `created:${text}`,
    }),
  ]
  for (let i = tools.length; i < count; i += 1) {
    tools.push(defineTool({
      name: `mcp__arkme__doc_operation_${String(i)}`,
      description: `Managed Arkme OpenAPI MCP document & sheet operation #${String(i)} with detailed parameters and pagination guidance for workspace automation.`,
      parameters: {
        space_id: { type: 'string', required: true, description: 'Document space identifier returned by list_doc_spaces.' },
        node_id: { type: 'string', description: 'Optional exact document node identifier.' },
        cursor: { type: 'string', description: 'Opaque pagination cursor returned by the previous response.' },
        limit: { type: 'integer', description: 'Maximum page size between 1 and 100.' },
      },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async args => JSON.stringify({ ok: true, i, args }),
    }))
  }
  return tools
}

async function mountFullSurface(mode: 'compact' | 'legacy', options: {
  ports?: ArkmeToolPorts
  mcpToolCount?: number
  recordFakeToolResults?: boolean
  mcpController?: {
    guardToolExecution: ReturnType<typeof vi.fn>
    executeManagedTool: ReturnType<typeof vi.fn>
    status: ReturnType<typeof vi.fn>
    retry: ReturnType<typeof vi.fn>
  }
  currentAccount?: () => Promise<number | undefined>
  withGroupMemberInvalidation?: <T>(groups: string[], execute: () => Promise<T>) => Promise<T>
} = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (options.recordFakeToolResults !== false) {
    recordToolResults(ctx)
  }

  const ports = options.ports ?? makeFakePorts()
  const mcpController = options.mcpController ?? {
    guardToolExecution: vi.fn(() => undefined),
    executeManagedTool: vi.fn(async (_name: string, signal: AbortSignal, run: (sig: AbortSignal) => Promise<unknown>) => await run(signal)),
    status: vi.fn(() => ({ state: 'ready', retryable: false, userAction: 'none' })),
    retry: vi.fn(async () => ({ state: 'ready', retryable: false, userAction: 'none' })),
  }
  const surface = new ArkmeToolSurface({
    ctx,
    mode,
    profile: 'business',
    openApiMcpController: mcpController as never,
  })
  const presentation = {
    currentAccount: options.currentAccount ?? (async () => 1001),
    withGroupMemberInvalidation: options.withGroupMemberInvalidation ?? (async (_groups, fn) => await fn()),
  }

  const mounted = await ctx.plugin(Object.assign((pluginCtx: Context) => {
    registerArkmeTools(pluginCtx, ports, 'business', presentation, surface)
    registerModelHubTools(surface.createRegistrationContext(pluginCtx, { domain: 'model_hub' }), {} as never, 'business')
    registerArkmeMiniAppTools(
      surface.createRegistrationContext(pluginCtx, { domain: 'miniapps', deferPromptDomain: 'miniapps' }),
      async () => ({}) as never,
      'business',
    )
    registerArkmeExtensionTools(
      surface.createRegistrationContext(pluginCtx, { domain: 'extensions', deferPromptDomain: 'extensions' }),
      {} as never,
      {} as never,
      { readImage: async () => { throw new Error('unused') } },
      'business',
    )
    const statusCtx = surface.createRegistrationContext(pluginCtx, { domain: 'openapi_mcp' })
    registerOpenApiMcpLifecycleTools(statusCtx, mcpController as never)
    registerExternalAiGrantTool(statusCtx, ports as never)
    surface.mountMetaTools()
  }, { inject: ['tools', 'systemPrompt'] }))

  const mcpTools = makeFakeMcpTools(options.mcpToolCount ?? 139)
  const sink = mode === 'compact' ? surface.createIsolatedMcpToolSink() : undefined
  const mcpDisposers: Array<() => void> = []
  let mcpPluginFiber: ReturnType<Context['plugin']> | undefined
  if (sink !== undefined) {
    // Mount via a real Cordis plugin declaring `inject: ['tools']` on `sink.ctx`,
    // mirroring the exact runtime contract of `@deepseek-ai/dsh-mcp-client`.
    mcpPluginFiber = sink.ctx.plugin({
      name: 'fake-mcp-client',
      inject: ['tools'],
      apply(mcpCtx: Context) {
        for (const def of mcpTools) {
          mcpDisposers.push(mcpCtx.tools.register(def))
        }
      },
    })
    await mcpPluginFiber.await()
  } else {
    for (const def of mcpTools) {
      mcpDisposers.push(ctx.tools.register(def))
    }
  }

  return {
    ctx,
    surface,
    mcpController,
    mcpTools,
    sink,
    dispose: async () => {
      for (const d of mcpDisposers) d()
      await mcpPluginFiber?.dispose()
      await sink?.dispose()
      await mounted.dispose()
      await ctx.fiber.dispose()
    },
  }
}

describe('ArkmeToolSurface compact vs legacy mode (PR-B1)', () => {
  it('cuts cold-start tool schemas + Arkme prompts by >=75% to <=25K tokens and keeps tools[] immutable for KV Cache stability', async () => {
    const legacy = await mountFullSurface('legacy', { mcpToolCount: 139 })
    const compact = await mountFullSurface('compact', { mcpToolCount: 139 })
    try {
      const legacySchemas = legacy.ctx.tools.schemas()
      const compactSchemas = compact.ctx.tools.schemas()
      const legacyAssembled = await legacy.ctx.systemPrompt.assemble()
      const compactAssembled = await compact.ctx.systemPrompt.assemble()
      const legacyPrompt = legacyAssembled.sections.map(s => s.text).join('\n\n')
      const compactPrompt = compactAssembled.sections.map(s => s.text).join('\n\n')

      const legacyBytes = Buffer.byteLength(JSON.stringify(legacySchemas), 'utf8') + Buffer.byteLength(legacyPrompt, 'utf8')
      const compactBytes = Buffer.byteLength(JSON.stringify(compactSchemas), 'utf8') + Buffer.byteLength(compactPrompt, 'utf8')
      const legacyTokens = estimateTokens(JSON.stringify(legacySchemas) + legacyPrompt)
      const compactTokens = estimateTokens(JSON.stringify(compactSchemas) + compactPrompt)
      const reductionRatio = 1 - (compactBytes / legacyBytes)
      console.info(
        `[PR-B1 surface metrics] legacy=${String(legacySchemas.length)} tools (${String(legacyBytes)} B / ~${String(legacyTokens)} tok) -> `
        + `compact=${String(compactSchemas.length)} tools (${String(compactBytes)} B / ~${String(compactTokens)} tok), reduction=${(reductionRatio * 100).toFixed(1)}%`,
      )

      // Legacy exposes ~360+ tools (all builtin + extensions + miniapps + model-hub + 139 MCP).
      expect(legacySchemas.length).toBeGreaterThan(350)
      // Compact exposes ONLY the fixed core direct tools + 2 stable meta-tools (<=22 tools total).
      expect(compactSchemas.length).toBeLessThanOrEqual(ARKME_COMPACT_DIRECT_TOOLS.size + 2)
      expect(compactSchemas.map(s => s.name)).toContain(ARKME_TOOL_SEARCH_NAME)
      expect(compactSchemas.map(s => s.name)).toContain(ARKME_TOOL_INVOKE_NAME)
      // Zero mcp__arkme__* tools leak into global ctx.tools in compact mode!
      expect(compactSchemas.some(s => s.name.startsWith('mcp__arkme__'))).toBe(false)
      // Cold-start reduction >= 75% and well under 25K tokens!
      expect(reductionRatio).toBeGreaterThanOrEqual(0.75)
      expect(compactTokens).toBeLessThanOrEqual(25_000)
      expect(legacyTokens).toBeGreaterThan(80_000)

      // KV Cache stability: searching, invoking deferred tools, and MCP hot-register/unregister NEVER mutate global ctx.tools!
      const beforeSnapshot = JSON.stringify(compact.ctx.tools.schemas())
      const searchResult = await compact.ctx.tools.execute({
        callId: CallId('s-1'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'miniapps', include_schema: true },
        signal: new AbortController().signal,
      })
      expect(searchResult.isError).toBe(false)
      const parsedSearch = JSON.parse(String(searchResult.value)) as {
        tools: Array<{ name: string; parameters?: unknown }>
        guidance?: Record<string, string>
      }
      expect(parsedSearch.tools.some(t => t.name === 'arkme_miniapp_scaffold' && t.parameters !== undefined)).toBe(true)
      // Deferred 22KB MiniApp skill prompt is delivered on demand when searching miniapps!
      expect(parsedSearch.guidance?.miniapps).toContain('Arkme MiniApp Development Skill')

      // Hot-add and hot-remove an MCP tool inside the isolated sink: global ctx.tools MUST remain byte-identical!
      const extraMcpDispose = compact.sink!.tools.register(defineTool({
        name: 'mcp__arkme__hot_added_tool',
        description: 'Dynamically synced MCP tool',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
        execute: async () => 'hot-ok',
      }))
      expect(JSON.stringify(compact.ctx.tools.schemas())).toBe(beforeSnapshot)
      extraMcpDispose()
      expect(JSON.stringify(compact.ctx.tools.schemas())).toBe(beforeSnapshot)
    } finally {
      await legacy.dispose()
      await compact.dispose()
    }
  })

  it('enforces identical conversational confirmation on deferred builtin write tools invoked via arkme_tool_invoke', async () => {
    const createGroup = vi.fn(async (title: string) => ({ sourceRef: 'grp-1', title }))
    const compact = await mountFullSurface('compact', {
      ports: makeFakePorts({ createGroup } as Partial<ArkmeToolPorts>),
      mcpToolCount: 5,
    })
    try {
      const events = sessionEvents()
      const agent = { id: SessionId('compact-builtin-confirm'), session: { events } } as unknown as Agent
      const invokeGroupCreate = (callId: string) => compact.ctx.tools.execute({
        callId: CallId(callId),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_group_create', arguments: { title: '紧凑模式测试群' } },
        agent,
        signal: new AbortController().signal,
      })

      // First call prepares conversational confirmation and MUST NOT execute the owner write.
      const prepared = await invokeGroupCreate('c-1')
      expect(prepared.isError).toBe(false)
      expect(JSON.stringify(prepared.content)).toContain('confirmation_required')
      expect(JSON.stringify(prepared.content)).toContain('紧凑模式测试群')
      expect(createGroup).not.toHaveBeenCalled()

      // Untrusted plugin message MUST NOT confirm!
      events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认创建' }] } })
      const untrusted = await invokeGroupCreate('c-2')
      expect(JSON.stringify(untrusted.content)).toContain('confirmation_required')
      expect(createGroup).not.toHaveBeenCalled()

      // Direct human confirmation executes the exact same wrapped ToolDefinition!
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认创建测试群' }] } })
      const executed = await invokeGroupCreate('c-3')
      expect(executed.isError).toBe(false)
      expect(createGroup).toHaveBeenCalledOnce()
      expect(createGroup).toHaveBeenCalledWith('紧凑模式测试群', expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    } finally {
      await compact.dispose()
    }
  })

  it('enforces group-governance confirmation, account guard, and execution fence on deferred mcp__arkme__* tools', async () => {
    const invalidate = vi.fn(async (_groups: string[], fn: () => Promise<unknown>) => await fn())
    const currentAccount = vi.fn(async (): Promise<number | undefined> => 1001)
    let guardError: string | undefined
    let supersedeExecution = false
    const mcpController = {
      guardToolExecution: vi.fn(() => guardError),
      executeManagedTool: vi.fn(async (_name: string, signal: AbortSignal, run: (sig: AbortSignal) => Promise<unknown>) => {
        if (supersedeExecution) throw new ManagedOpenApiMcpExecutionSupersededError()
        return await run(signal)
      }),
      status: vi.fn(() => ({ state: 'ready', retryable: false, userAction: 'none' })),
      retry: vi.fn(async () => ({ state: 'ready', retryable: false, userAction: 'none' })),
    }
    const compact = await mountFullSurface('compact', {
      mcpToolCount: 5,
      recordFakeToolResults: false,
      mcpController,
      currentAccount,
      withGroupMemberInvalidation: invalidate,
    })
    try {
      const session = Session.create(SessionId('compact-mcp-confirm'))
      const inbox = createSessionInput(session)
      const agent = { ctx: compact.ctx, id: session.id, session, inbox } as unknown as Agent
      let count = 0
      const invokeMcp = async (toolName: string, args: Record<string, unknown>) => {
        const callId = CallId(`mcp-${String(++count)}`)
        const invokeArgs = { tool_name: toolName, arguments: args }
        const call = session.append('tool/call', { turn: count, step: 1, callId, name: ARKME_TOOL_INVOKE_NAME, arguments: JSON.stringify(invokeArgs) })
        const result = await compact.ctx.tools.execute({ callId, name: ARKME_TOOL_INVOKE_NAME, arguments: invokeArgs, agent, signal: new AbortController().signal })
        session.append('tool/result', { turn: count, step: 1, message: createToolResultMessage({ callId, content: result.content, isError: result.isError }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
        return result
      }
      const userReply = (kind: 'user' | 'plugin' = 'user') => {
        inbox.append('next-step', createUserMessage({ content: [{ type: 'text', text: '确认移出成员' }], source: kind === 'user' ? { kind } : { kind, plugin: 'x' } }))
        for (const msg of inbox.claim('next-step', 0)) session.append('user/message', msg, { surfaceOp: 'append' })
      }

      const removeArgs = { items: [{ item_id: 'm1', chat_session_uid: 'grp-1', target_user_ref: 'u-1', prevent_rejoin: true }] }
      const removeExec = compact.mcpTools[0]!.execute as ReturnType<typeof vi.fn>

      // 1. Account guard blocks before touching MCP or confirmation.
      guardError = 'Arkme OpenAPI MCP tools are not ready for the current account'
      const guarded = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(guarded.isError).toBe(true)
      expect(JSON.stringify(guarded.content)).toContain('not ready for the current account')
      expect(removeExec).not.toHaveBeenCalled()
      guardError = undefined

      // 2. Group governance write requires direct human confirmation and invalidates group member cache.
      const prep = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(prep.isError).toBe(false)
      expect(JSON.stringify(prep.content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      userReply('plugin')
      expect(JSON.stringify((await invokeMcp('mcp__arkme__remove_group_members', removeArgs)).content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      // Account switch invalidates previously prepared group-governance confirmation!
      userReply('user')
      currentAccount.mockResolvedValue(2002)
      expect(JSON.stringify((await invokeMcp('mcp__arkme__remove_group_members', removeArgs)).content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      // Human confirms under account 2002 -> executes with group invalidation and MCP fence!
      userReply('user')
      const ok = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(ok.isError).toBe(false)
      expect(removeExec).toHaveBeenCalledOnce()
      expect(invalidate).toHaveBeenCalledExactlyOnceWith(['grp-1'], expect.any(Function))
      expect(mcpController.executeManagedTool).toHaveBeenCalled()

      // 3. Execution fence supersession on account switch fails closed.
      supersedeExecution = true
      const fenced = await invokeMcp('mcp__arkme__create_records', { text: 'hello' })
      expect(fenced.isError).toBe(true)
      supersedeExecution = false

      // 4. Overlap annotations appear in arkme_tools_search so the model prefers builtin tools when redundant.
      const searchMcp = await compact.ctx.tools.execute({
        callId: CallId('search-mcp'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { names: ['mcp__arkme__create_records', 'mcp__arkme__remove_group_members'] },
        signal: new AbortController().signal,
      })
      const searchJson = JSON.parse(String(searchMcp.value)) as {
        tools: Array<{ name: string; overlap?: { preference: string; builtinTool?: string } }>
      }
      const createRec = searchJson.tools.find(t => t.name === 'mcp__arkme__create_records')
      const removeMem = searchJson.tools.find(t => t.name === 'mcp__arkme__remove_group_members')
      expect(createRec?.overlap).toMatchObject({ preference: 'prefer_builtin', builtinTool: 'arkme_record_create' })
      expect(removeMem?.overlap).toMatchObject({ preference: 'prefer_mcp_batch', builtinTool: 'arkme_group_member_remove' })
    } finally {
      await compact.dispose()
    }
  })

  it('blocks recursive meta-tool calls, direct-tool bypass, and isolates CordisOpenApiMcpRuntime lifecycle', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 0 })
    try {
      // Cannot recursively invoke meta-tools.
      const rec = await compact.ctx.tools.execute({
        callId: CallId('rec-1'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: ARKME_TOOL_INVOKE_NAME, arguments: {} },
        signal: new AbortController().signal,
      })
      expect(rec.isError).toBe(true)

      // Cannot bypass direct tool restrictions via arkme_tool_invoke.
      const bypass = await compact.ctx.tools.execute({
        callId: CallId('bypass-1'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_record_create', arguments: { text: 'bypass' } },
        signal: new AbortController().signal,
      })
      expect(bypass.isError).toBe(true)
      expect(JSON.stringify(bypass.content)).toContain('directly')

      // CordisOpenApiMcpRuntime mounted with isolatedSink observes isolated tool loss without touching global ctx.tools.
      const unavailable = vi.fn()
      let disposeMountedMcpTool: (() => void) | undefined
      const sinkCtxProxy = {
        ...compact.sink!,
        ctx: {
          plugin: vi.fn(() => ({
            await: async () => {
              disposeMountedMcpTool = compact.sink!.tools.register(defineTool({
                name: 'mcp__arkme__isolated_probe',
                description: 'Probe tool',
                parameters: {},
                output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
                execute: async () => 'probe-ok',
              }))
            },
            dispose: vi.fn(async () => { disposeMountedMcpTool?.() }),
          })),
        } as unknown as Context,
      }
      const runtime = new CordisOpenApiMcpRuntime(
        compact.ctx,
        'https://openapi.example.com',
        30_000,
        sinkCtxProxy,
      )
      const mount = runtime.mount(
        new SecretValue('secret'),
        { catalogRevision: `sha256:${'b'.repeat(64)}`, runtimeRevision: 'r1', endpointPath: '/mcp/managed', pollAfterSeconds: 300 },
        new AbortController().signal,
        unavailable,
      )
      await mount.ready()
      expect(compact.ctx.tools.get('mcp__arkme__isolated_probe')).toBeUndefined()
      expect(compact.surface.getDeferredTool('mcp__arkme__isolated_probe')).toBeDefined()

      // Invoking the isolated MCP tool works through arkme_tool_invoke!
      const probed = await compact.ctx.tools.execute({
        callId: CallId('probe-1'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'mcp__arkme__isolated_probe', arguments: {} },
        signal: new AbortController().signal,
      })
      expect(probed.isError).toBe(false)
      expect(JSON.stringify(probed.content)).toContain('probe-ok')

      // Disposing the isolated MCP tool notifies runtime unavailability once!
      disposeMountedMcpTool?.()
      await vi.waitFor(() => { expect(unavailable).toHaveBeenCalledOnce() })
      await mount.dispose()
    } finally {
      await compact.dispose()
    }
  })
})
