import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId as CallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import CodeRuntime, { type PtcRunRequest as CodeRunRequest } from '@deepseek-ai/dsh-ptc-runtime'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import { Session, SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { ARKO_IDENTITY_SECTION } from '../src/arko-identity.js'
import { ARKO_MEMORY_SECTION } from '../src/arko-memory-context.js'
import { MODEL_HUB_CAPABILITIES_SECTION } from '../src/model-hub-tools.js'
import { Config as PluginConfig } from '../src/index.js'
import { registerManagedOpenApiMcpExecutionFence } from '../src/openapi-mcp/execution-fence.js'
import { ManagedOpenApiMcpExecutionSupersededError } from '../src/openapi-mcp/types.js'
import { registerOpenApiMcpLifecycleTools, registerExternalAiGrantTool } from '../src/openapi-mcp/status-tool.js'
import { registerModelHubTools } from '../src/model-hub-tools.js'
import { registerArkmeExtensionTools } from '../src/tools/extensions/index.js'
import { registerArkmeMiniAppTools } from '../src/tools/miniapps/index.js'
import {
  ARKME_COMPACT_DIRECT_TOOLS,
  ARKME_TOOL_INVOKE_NAME,
  ARKME_TOOL_SEARCH_NAME,
  ArkmeToolSurface,
  listArkmeMcpOverlapEntries,
  registerArkmeTools,
  type ArkmeToolPorts,
} from '../src/tools/index.js'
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
      description: 'Batch/topic record creation via OpenAPI MCP.',
      parameters: { text: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async ({ text }) => `created:${text}`,
    }),
    defineTool({
      name: 'mcp__arkme__get_current_user_profile',
      description: 'Read current signed-in user profile with cross-capability OpenAPI user_ref.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => 'profile-mcp',
    }),
    defineTool({
      name: 'mcp__arkme__list_chat_conversations',
      description: 'List OpenAPI MCP conversations with scopes, participant_user_ref filter, and chat_session_uid coordinates.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"items":[]}',
    }),
    defineTool({
      name: 'mcp__arkme__query_recordings',
      description: 'Query long audio recordings by time range via OpenAPI MCP.',
      parameters: { start_at: { type: 'integer' } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"items":[]}',
    }),
    defineTool({
      name: 'mcp__arkme__query_recording_transcript',
      description: 'Read paginated full recording transcript utterances via OpenAPI MCP.',
      parameters: { recording_uid: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"utterances":[]}',
    }),
    defineTool({
      name: 'mcp__arkme__read_recording_summary',
      description: 'Read saved business recording summary text via OpenAPI MCP.',
      parameters: { summary_uid: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"content_state":"ready"}',
    }),
    defineTool({
      name: 'mcp__arkme__search_public_world',
      description: 'Search public World posts by keyword, tag, or author via OpenAPI MCP.',
      parameters: { query: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"items":[]}',
    }),
    defineTool({
      name: 'mcp__arkme__publish_world_records',
      description: 'Publish existing personal record versions to Public World via OpenAPI MCP.',
      parameters: { record_uid: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"ok":true}',
    }),
    defineTool({
      name: 'mcp__arkme__unpublish_extension',
      description: 'Unpublish an extension from marketplace without uninstalling local runtime.',
      parameters: { extension_id: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"ok":true}',
    }),
    defineTool({
      name: 'mcp__arkme__list_record_containers',
      description: 'List MCP record containers with topic_uid coordinates.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
      execute: async () => '{"items":[]}',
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
  ptcMode?: boolean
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
  if (options.ptcMode) {
    ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  }
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, options.ptcMode ? { mode: 'ptc' } : {})
  if (options.ptcMode) {
    class FakePtcRuntime extends CodeRuntime {
      readonly language = 'typescript'
      readonly isolation = 'test'
      resolve(request: CodeRunRequest) { return { ...request, cwd: process.cwd(), timeoutMs: 30_000 } }
      async run(request: CodeRunRequest) {
        const parsed = JSON.parse(request.program) as { fn: string; args: unknown }
        const out = await request.bindings[0]!.functions[parsed.fn]!(parsed.args)
        return { logs: [JSON.stringify(out)] }
      }
    }
    await ctx.plugin(FakePtcRuntime)
  }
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
    openApiMcpEnabled: true,
    openApiMcpController: mcpController as never,
  })
  const presentation = {
    currentAccount: options.currentAccount ?? (async () => 1001),
    withGroupMemberInvalidation: options.withGroupMemberInvalidation ?? (async (_groups, fn) => await fn()),
  }

  const mounted = await ctx.plugin(Object.assign((pluginCtx: Context) => {
    // Register native production guard & outer MCP execution fence BEFORE group governance confirmation.
    pluginCtx.effect(
      () => pluginCtx.tools.guard(execution => mcpController.guardToolExecution(execution.name)),
      'test: mcp guard',
    )
    pluginCtx.effect(
      () => registerManagedOpenApiMcpExecutionFence(pluginCtx, mcpController as never),
      'test: mcp fence',
    )
    registerArkmeTools(pluginCtx, ports, 'business', presentation, surface)
    registerModelHubTools(pluginCtx, {} as never, 'business')
    registerArkmeMiniAppTools(pluginCtx, async () => ({}) as never, 'business')
    registerArkmeExtensionTools(
      pluginCtx,
      {} as never,
      {} as never,
      { readImage: async () => { throw new Error('unused') } },
      'business',
    )
    registerOpenApiMcpLifecycleTools(pluginCtx, mcpController as never)
    registerExternalAiGrantTool(pluginCtx, ports as never)
    surface.mount()
  }, { inject: ['tools', 'systemPrompt'] }))

  const mcpTools = makeFakeMcpTools(options.mcpToolCount ?? 139)
  const mcpDisposers: Array<() => void> = []
  for (const def of mcpTools) {
    mcpDisposers.push(ctx.tools.register(def))
  }

  return {
    ctx,
    surface,
    mcpController,
    mcpTools,
    dispose: async () => {
      for (const d of mcpDisposers) d()
      await mounted.dispose()
      await ctx.fiber.dispose()
    },
  }
}

describe('ArkmeToolSurface compact vs legacy mode (PR-B1)', () => {
  it('cuts cold-start assembled tools[] + prompts by >=75% to <=25K tokens and keeps tools[] immutable for KV Cache stability', async () => {
    const legacy = await mountFullSurface('legacy', { mcpToolCount: 139 })
    const compact = await mountFullSurface('compact', { mcpToolCount: 139 })
    try {
      const legacyAssembled = await legacy.ctx.systemPrompt.assemble()
      const compactAssembled = await compact.ctx.systemPrompt.assemble()
      const legacySchemas = legacyAssembled.tools
      const compactSchemas = compactAssembled.tools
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

      expect(legacySchemas.length).toBeGreaterThan(350)
      expect(compactSchemas.length).toBeLessThanOrEqual(ARKME_COMPACT_DIRECT_TOOLS.size + 2)
      expect(compactSchemas.map(s => s.name)).toContain(ARKME_TOOL_SEARCH_NAME)
      expect(compactSchemas.map(s => s.name)).toContain(ARKME_TOOL_INVOKE_NAME)
      expect(compactSchemas.some(s => s.name.startsWith('mcp__arkme__'))).toBe(false)
      expect(reductionRatio).toBeGreaterThanOrEqual(0.75)
      expect(compactTokens).toBeLessThanOrEqual(25_000)
      expect(legacyTokens).toBeGreaterThan(80_000)

      // KV Cache stability: searching, invoking deferred tools, and MCP hot-register/unregister NEVER mutate assembled tools[]!
      const beforeSnapshot = JSON.stringify((await compact.ctx.systemPrompt.assemble()).tools)
      const searchResult = await compact.ctx.tools.execute({
        callId: CallId('s-1'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'miniapps', query: 'scaffold', include_schema: true },
        signal: new AbortController().signal,
      })
      expect(searchResult.isError).toBe(false)
      const parsedSearch = JSON.parse(String(searchResult.value)) as {
        tools: Array<{ name: string; parameters?: unknown }>
        guidance?: Record<string, string>
      }
      expect(parsedSearch.tools.some(t => t.name === 'arkme_miniapp_scaffold' && t.parameters !== undefined)).toBe(true)
      expect(parsedSearch.guidance?.miniapps).toContain('Arkme MiniApp Development Skill')

      const extraMcpDispose = compact.ctx.tools.register(defineTool({
        name: 'mcp__arkme__hot_added_tool',
        description: 'Dynamically synced MCP tool',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
        execute: async () => 'hot-ok',
      }))
      expect(JSON.stringify((await compact.ctx.systemPrompt.assemble()).tools)).toBe(beforeSnapshot)
      extraMcpDispose()
      expect(JSON.stringify((await compact.ctx.systemPrompt.assemble()).tools)).toBe(beforeSnapshot)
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

      const prepared = await invokeGroupCreate('c-1')
      expect(prepared.isError).toBe(false)
      expect(JSON.stringify(prepared.content)).toContain('confirmation_required')
      expect(JSON.stringify(prepared.content)).toContain('紧凑模式测试群')
      expect(createGroup).not.toHaveBeenCalled()

      events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认创建' }] } })
      const untrusted = await invokeGroupCreate('c-2')
      expect(JSON.stringify(untrusted.content)).toContain('confirmation_required')
      expect(createGroup).not.toHaveBeenCalled()

      events.push({ type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: (JSON.parse(JSON.stringify(prepared.content)) as Array<{ text?: string }>).map(b => b.text ?? '').join('\n').match(/"question"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\\"/g, '"') ?? '' }] } } })
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认创建' }] } })
      const executed = await invokeGroupCreate('c-3')
      expect(executed.isError).toBe(false)
      expect(createGroup).toHaveBeenCalledOnce()
      expect(createGroup).toHaveBeenCalledWith('紧凑模式测试群', expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    } finally {
      await compact.dispose()
    }
  })

  it('enforces group-governance confirmation, account guard, and outer MCP execution fence on deferred mcp__arkme__* tools', async () => {
    const invalidate = vi.fn(async (_groups: string[], fn: () => Promise<unknown>) => await fn())
    const currentAccount = vi.fn(async (): Promise<number | undefined> => 1001)
    let guardError: string | undefined
    let supersedeExecution = false
    const mcpController = {
      guardToolExecution: vi.fn((name: string) => (name.startsWith('mcp__arkme__') ? guardError : undefined)),
      executeManagedTool: vi.fn(async (name: string, signal: AbortSignal, run: (sig: AbortSignal) => Promise<unknown>) => {
        if (name.startsWith('mcp__arkme__') && supersedeExecution) throw new ManagedOpenApiMcpExecutionSupersededError()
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
        if (kind === 'user') {
          const last = [...session.snapshotEvents()].reverse().find(e => e.type === 'tool/result')
          if (last && last.type === 'tool/result') {
            const text = last.data.message.content.map(b => ('text' in b && typeof b.text === 'string' ? b.text : '')).join('\n')
            const q = /"question"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]
            if (q) session.append('assistant/message', { turn: count, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: JSON.parse(`"${q}"`) }], source: { kind: 'model' } } } as never, { surfaceOp: 'append' })
          }
        }
        inbox.append('next-step', createUserMessage({ content: [{ type: 'text', text: '确认' }], source: kind === 'user' ? { kind } : { kind, plugin: 'x' } }))
        for (const msg of inbox.claim('next-step', 0)) session.append('user/message', msg, { surfaceOp: 'append' })
      }

      const removeArgs = { items: [{ item_id: 'm1', chat_session_uid: 'grp-1', target_user_ref: 'u-1', prevent_rejoin: true }] }
      const removeExec = compact.mcpTools[0]!.execute as ReturnType<typeof vi.fn>

      guardError = 'Arkme OpenAPI MCP tools are not ready for the current account'
      const guarded = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(guarded.isError).toBe(true)
      expect(JSON.stringify(guarded.content)).toContain('not ready for the current account')
      expect(removeExec).not.toHaveBeenCalled()
      guardError = undefined

      const prep = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(prep.isError).toBe(true)
      expect(prep.isError && prep.error.info?.code).toBe('ARKME_CONFIRMATION_REQUIRED')
      expect(JSON.stringify(prep.content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      userReply('plugin')
      expect(JSON.stringify((await invokeMcp('mcp__arkme__remove_group_members', removeArgs)).content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      userReply('user')
      currentAccount.mockResolvedValue(2002)
      expect(JSON.stringify((await invokeMcp('mcp__arkme__remove_group_members', removeArgs)).content)).toContain('confirmation_required')
      expect(removeExec).not.toHaveBeenCalled()

      userReply('user')
      const ok = await invokeMcp('mcp__arkme__remove_group_members', removeArgs)
      expect(ok.isError).toBe(false)
      expect(removeExec).toHaveBeenCalledOnce()
      expect(invalidate).toHaveBeenCalledExactlyOnceWith(['grp-1'], expect.any(Function))
      expect(mcpController.executeManagedTool).toHaveBeenCalled()

      supersedeExecution = true
      const fenced = await invokeMcp('mcp__arkme__create_records', { text: 'hello' })
      expect(fenced.isError).toBe(true)
      expect(fenced.isError && fenced.error.info?.code).toBe('ARKME_MCP_LIFECYCLE_CHANGED')
      supersedeExecution = false

      const searchMcp = await compact.ctx.tools.execute({
        callId: CallId('search-mcp'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { names: ['mcp__arkme__get_current_user_profile', 'mcp__arkme__create_records', 'mcp__arkme__remove_group_members'] },
        signal: new AbortController().signal,
      })
      const searchJson = JSON.parse(String(searchMcp.value)) as {
        tools: Array<{ name: string; overlap?: { preference: string; builtinTool?: string } }>
      }
      expect(searchJson.tools.find(t => t.name === 'mcp__arkme__get_current_user_profile')?.overlap)
        .toMatchObject({ preference: 'partial_overlap', builtinTool: 'arkme_user_profile' })
      expect(searchJson.tools.find(t => t.name === 'mcp__arkme__create_records')?.overlap)
        .toMatchObject({ preference: 'prefer_mcp_batch', builtinTool: 'arkme_record_create' })
      expect(searchJson.tools.find(t => t.name === 'mcp__arkme__remove_group_members')?.overlap)
        .toMatchObject({ preference: 'prefer_mcp_batch', builtinTool: 'arkme_group_member_remove' })
    } finally {
      await compact.dispose()
    }
  })

  it('blocks recursive meta-tool calls, non-Arkme tools, and direct-tool bypass', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 0 })
    try {
      const rec = await compact.ctx.tools.execute({
        callId: CallId('rec-1'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: ARKME_TOOL_INVOKE_NAME, arguments: {} },
        signal: new AbortController().signal,
      })
      expect(rec.isError).toBe(true)

      const nonArkme = await compact.ctx.tools.execute({
        callId: CallId('non-arkme'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'bash', arguments: {} },
        signal: new AbortController().signal,
      })
      expect(nonArkme.isError).toBe(true)
      expect(JSON.stringify(nonArkme.content)).toContain('not an Arkme tool')

      const bypass = await compact.ctx.tools.execute({
        callId: CallId('bypass-1'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_record_create', arguments: { text: 'bypass' } },
        signal: new AbortController().signal,
      })
      expect(bypass.isError).toBe(true)
      expect(JSON.stringify(bypass.content)).toContain('directly')
    } finally {
      await compact.dispose()
    }
  })

  it('R1-001/R1-008: accepts real OpenAPI union JSON Schemas (["string","null"]), preserves projectContent and canonical value', async () => {
    const legacy = await mountFullSurface('legacy', { mcpToolCount: 0 })
    const compact = await mountFullSurface('compact', { mcpToolCount: 0 })
    try {
      const makeUnionSchemaMcpTool = (): ToolDefinition => {
        const projected = new WeakMap<object, boolean>()
        return {
          name: 'mcp__arkme__update_doc_node',
          description: 'Update a doc node title/content using real OpenAPI nullable pointer union schemas.',
          parameters: {
            type: 'object',
            properties: {
              node_id: { type: 'string' },
              title: { type: ['string', 'null'] },
              tags: { type: ['array', 'null'], items: { type: 'string' } },
            },
            required: ['node_id'],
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
            render: (_a, v) => [{ type: 'text', text: JSON.stringify((v as { content: unknown }).content) }],
          },
          execute: async (args, exec) => {
            projected.set(exec, true)
            return {
              content: [{ type: 'text', text: JSON.stringify({ updated: args }) }],
              structuredContent: { updated: args },
            }
          },
          projectContent: (exec) => {
            if (!projected.get(exec)) return undefined
            return [{ type: 'text', text: 'projected-mcp-content-ok' }]
          },
        }
      }

      const dLegacy = legacy.ctx.tools.register(makeUnionSchemaMcpTool())
      const dCompact = compact.ctx.tools.register(makeUnionSchemaMcpTool())
      try {
        const args = { node_id: 'doc-1', title: '新标题', tags: null }
        const legRes = await legacy.ctx.tools.execute({
          callId: CallId('union-legacy'),
          name: 'mcp__arkme__update_doc_node',
          arguments: args,
          signal: new AbortController().signal,
        })
        const cmpRes = await compact.ctx.tools.execute({
          callId: CallId('union-compact'),
          name: ARKME_TOOL_INVOKE_NAME,
          arguments: { tool_name: 'mcp__arkme__update_doc_node', arguments: args },
          signal: new AbortController().signal,
        })
        expect(legRes.isError).toBe(false)
        expect(cmpRes.isError).toBe(false)
        expect(cmpRes.content).toEqual([{ type: 'text', text: 'projected-mcp-content-ok' }])
        expect(legRes.content).toEqual(cmpRes.content)
        // Canonical structured value is preserved identically (not wrapped in `{ content }`)!
        expect(!legRes.isError && !cmpRes.isError && cmpRes.value).toEqual(!legRes.isError ? legRes.value : null)
      } finally {
        dLegacy()
        dCompact()
      }
    } finally {
      await legacy.dispose()
      await compact.dispose()
    }
  })

  it('R1-002: native Cordis fiber lifecycle cleanly unmounts & remounts attachments and dynamicCordisRunner tools', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const surface = new ArkmeToolSurface({ ctx, mode: 'compact', profile: 'business' })
    const ports = makeFakePorts()
    const pluginFiber = await ctx.plugin(Object.assign((pluginCtx: Context) => {
      registerArkmeTools(pluginCtx, ports, 'business', undefined, surface)
      pluginCtx.inject(['dynamicCordisRunner', 'agents'], dynCtx => {
        registerArkmeExtensionTools(
          dynCtx,
          {} as never,
          {} as never,
          { readImage: async () => { throw new Error('unused') } },
          'business',
        )
      })
      surface.mount()
    }, { inject: ['tools', 'systemPrompt'] }))

    const AttachmentsPlugin = { name: 'fake-attachments', apply(c: Context) { c.provide('attachments', { saveImages: async () => [], read: async () => new Uint8Array() } as never) } }
    const DynamicDepsPlugin = {
      name: 'fake-dynamic-deps',
      apply(c: Context) {
        c.provide('dynamicCordisRunner', {} as never)
        c.provide('agents', {} as never)
      },
    }

    try {
      expect(ctx.tools.get('arkme_image_read')).toBeUndefined()
      expect(ctx.tools.get('arkme_extension_list_mine')).toBeUndefined()

      const att1 = await ctx.plugin(AttachmentsPlugin)
      const dyn1 = await ctx.plugin(DynamicDepsPlugin)
      await new Promise(resolve => setImmediate(resolve))
      expect(ctx.tools.get('arkme_image_read')).toBeDefined()
      expect(ctx.tools.get('arkme_extension_list_mine')).toBeDefined()

      await att1.dispose()
      await dyn1.dispose()
      await new Promise(resolve => setImmediate(resolve))
      expect(ctx.tools.get('arkme_image_read')).toBeUndefined()
      expect(ctx.tools.get('arkme_extension_list_mine')).toBeUndefined()

      const att2 = await ctx.plugin(AttachmentsPlugin)
      const dyn2 = await ctx.plugin(DynamicDepsPlugin)
      await new Promise(resolve => setImmediate(resolve))
      expect(ctx.tools.get('arkme_image_read')).toBeDefined()
      expect(ctx.tools.get('arkme_extension_list_mine')).toBeDefined()
      await att2.dispose()
      await dyn2.dispose()
    } finally {
      await pluginFiber.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('R1-003: paginates long MiniApp guidance without permanent truncation so full Skill is reachable', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 0 })
    try {
      let offset = 0
      let collected = ''
      let pages = 0
      for (;;) {
        const res = await compact.ctx.tools.execute({
          callId: CallId(`guide-${String(++pages)}`),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { domain: 'miniapps', include_guidance: true, guidance_offset: offset, guidance_limit: 8_000 },
          signal: new AbortController().signal,
        })
        expect(res.isError).toBe(false)
        const parsed = JSON.parse(String(res.value)) as {
          guidance: Record<string, string>
          guidanceMeta: Record<string, { offset: number; returnedChars: number; totalChars: number; truncated: boolean; nextOffset?: number }>
        }
        const meta = parsed.guidanceMeta.miniapps!
        const rawSlice = parsed.guidance.miniapps!.replace(/\n\.\.\.\[truncated:[\s\S]*$/u, '')
        collected += rawSlice
        if (!meta.truncated) break
        expect(meta.nextOffset).toBeGreaterThan(offset)
        offset = meta.nextOffset!
        expect(pages).toBeLessThan(10)
      }
      expect(pages).toBeGreaterThanOrEqual(2)
      expect(collected).toContain('Arkme MiniApp Development Skill')
      expect(collected).toContain('notification:send')
      expect(collected).toContain('room:realtime')
      expect(collected).toContain('mp.activity.begin')
      expect(collected).toContain('Verification & Self-Heal Loop')
    } finally {
      await compact.dispose()
    }
  })

  it('R1-004: preserves capability parity across toolProfile="disabled" with openApiMcpEnabled true vs false', async () => {
    for (const openApiMcpEnabled of [true, false]) {
      const ctx = new Context()
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      const mcpController = {
        guardToolExecution: vi.fn(() => undefined),
        executeManagedTool: vi.fn(async (_n: string, s: AbortSignal, run: (sig: AbortSignal) => Promise<unknown>) => await run(s)),
        status: vi.fn(() => ({ state: 'ready', retryable: false, userAction: 'none' })),
        retry: vi.fn(async () => ({ state: 'ready', retryable: false, userAction: 'none' })),
      }
      const surface = new ArkmeToolSurface({
        ctx,
        mode: 'compact',
        profile: 'disabled',
        openApiMcpEnabled,
        openApiMcpController: mcpController as never,
      })
      const ports = makeFakePorts()
      try {
        if (openApiMcpEnabled) registerOpenApiMcpLifecycleTools(ctx, mcpController as never)
        registerExternalAiGrantTool(ctx, ports as never)
        surface.mount()

        const assembled = await ctx.systemPrompt.assemble()
        const names = assembled.tools.map(s => s.name)
        if (openApiMcpEnabled) {
          expect([...names].sort()).toEqual([ARKME_TOOL_INVOKE_NAME, ARKME_TOOL_SEARCH_NAME])
          const inv = await ctx.tools.execute({
            callId: CallId('disabled-mcp-status'),
            name: ARKME_TOOL_INVOKE_NAME,
            arguments: { tool_name: 'arkme_openapi_mcp_status', arguments: {} },
            signal: new AbortController().signal,
          })
          expect(inv.isError).toBe(false)
          expect((inv.content[0] as { type: 'text'; text: string }).text).toContain('"state":"ready"')
          const ext = await ctx.tools.execute({
            callId: CallId('disabled-ext-ai'),
            name: ARKME_TOOL_INVOKE_NAME,
            arguments: { tool_name: 'arkme_external_ai_connections', arguments: {} },
            signal: new AbortController().signal,
          })
          expect(ext.isError).toBe(false)
        } else {
          expect(names).toEqual(['arkme_external_ai_connections'])
          const ext = await ctx.tools.execute({
            callId: CallId('disabled-ext-direct'),
            name: 'arkme_external_ai_connections',
            arguments: {},
            signal: new AbortController().signal,
          })
          expect(ext.isError).toBe(false)
        }
      } finally {
        await ctx.fiber.dispose()
      }
    }
  })

  it('R1-005/R1-007: native outer MCP execution fence covers group governance invalidation and rejects superseded results', async () => {
    let generation = 1
    let releaseInvalidation!: () => void
    const invalidationGate = new Promise<void>(resolve => { releaseInvalidation = resolve })
    let invalidationEntered!: () => void
    const invalidationEnteredPromise = new Promise<void>(resolve => { invalidationEntered = resolve })

    const mcpController = {
      guardToolExecution: vi.fn(() => undefined),
      executeManagedTool: vi.fn(async (name: string, signal: AbortSignal, run: (sig: AbortSignal) => Promise<unknown>) => {
        if (!name.startsWith('mcp__arkme__')) return await run(signal)
        const capturedGen = generation
        const res = await run(signal)
        if (generation !== capturedGen) {
          throw new ManagedOpenApiMcpExecutionSupersededError()
        }
        return res
      }),
      status: vi.fn(() => ({ state: 'ready', retryable: false, userAction: 'none' })),
      retry: vi.fn(async () => ({ state: 'ready', retryable: false, userAction: 'none' })),
    }
    const compact = await mountFullSurface('compact', {
      mcpToolCount: 5,
      recordFakeToolResults: false,
      mcpController,
      withGroupMemberInvalidation: async (_groups, fn) => {
        const out = await fn()
        invalidationEntered()
        await invalidationGate
        return out
      },
    })
    try {
      const session = Session.create(SessionId('compact-fence-invalidation'))
      const inbox = createSessionInput(session)
      const agent = { ctx: compact.ctx, id: session.id, session, inbox } as unknown as Agent
      let seq = 0
      const invokeRemove = async () => {
        const callId = CallId(`inv-${String(++seq)}`)
        const invokeArgs = {
          tool_name: 'mcp__arkme__remove_group_members',
          arguments: { items: [{ item_id: 'm1', chat_session_uid: 'grp-1', target_user_ref: 'u-1' }] },
        }
        const call = session.append('tool/call', { turn: seq, step: 1, callId, name: ARKME_TOOL_INVOKE_NAME, arguments: JSON.stringify(invokeArgs) })
        const res = await compact.ctx.tools.execute({ callId, name: ARKME_TOOL_INVOKE_NAME, arguments: invokeArgs, agent, signal: new AbortController().signal })
        session.append('tool/result', { turn: seq, step: 1, message: createToolResultMessage({ callId, content: res.content, isError: res.isError }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
        return res
      }

      const prep = await invokeRemove()
      expect(prep.isError && prep.error.info?.code).toBe('ARKME_CONFIRMATION_REQUIRED')
      const prepText = prep.content.map(b => ('text' in b && typeof b.text === 'string' ? b.text : '')).join('\n')
      const prepQuestion = /"question"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(prepText)?.[1]
      if (prepQuestion) {
        session.append('assistant/message', { turn: seq, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: JSON.parse(`"${prepQuestion}"`) }], source: { kind: 'model' } } } as never, { surfaceOp: 'append' })
      }

      inbox.append('next-step', createUserMessage({ content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } }))
      for (const msg of inbox.claim('next-step', 0)) session.append('user/message', msg, { surfaceOp: 'append' })

      const pendingRun = invokeRemove()
      await invalidationEnteredPromise
      generation = 2
      releaseInvalidation()
      const finalRes = await pendingRun
      expect(finalRes.isError).toBe(true)
      expect(finalRes.isError && finalRes.error.info?.code).toBe('ARKME_MCP_LIFECYCLE_CHANGED')
    } finally {
      await compact.dispose()
    }
  })

  it('R2-001/R1-006/R1-009/R1-010: natively supports DSH tools.restrict, persisted subagent cold-resume, parent-child inheritance, PTC compaction, and verified catalog', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 10 })
    try {
      // R1-009: Parallel concurrency classification preserved via native ToolRuntime.
      expect(compact.ctx.tools.executionMode({
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_openapi_mcp_status', arguments: {} },
      })).toEqual({ kind: 'parallel' })
      expect(compact.ctx.tools.executionMode({
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_group_create', arguments: { title: 'x' } },
      })).toEqual({ kind: 'exclusive' })
      expect(compact.ctx.tools.executionMode({
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'mcp__arkme__remove_group_members', arguments: { items: [] } },
      })).toEqual({ kind: 'exclusive' })

      // R2-001 Case A: Real DSH parent-child scopes with native `tools.restrict({ deny: ['arkme_group_create'] })`!
      const parentAgent = { id: SessionId('parent-scope') } as unknown as Agent
      const childAgent = { id: SessionId('child-scope') } as unknown as Agent
      const parentScope = createScope(compact.ctx, parentAgent)
      const childScope = createScope(compact.ctx, childAgent)
      bindScopeParent(childAgent, parentAgent)
      try {
        // Native DSH restrict on a deferred tool succeeds with ZERO unknown-tool error!
        await parentScope.ctx.plugin({
          name: 'test-parent-restrict',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ deny: ['arkme_group_create'] }) },
        }).await()

        // Child inherits parent's native restriction in BOTH arkme_tools_search AND arkme_tool_invoke!
        const searchChild = await compact.ctx.tools.execute({
          callId: CallId('child-search'),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { names: ['arkme_group_create'] },
          agent: childAgent,
          signal: new AbortController().signal,
        })
        expect((JSON.parse(String(searchChild.value)) as { tools: unknown[] }).tools).toEqual([])

        const invokeChild = await compact.ctx.tools.execute({
          callId: CallId('child-invoke'),
          name: ARKME_TOOL_INVOKE_NAME,
          arguments: { tool_name: 'arkme_group_create', arguments: { title: 'blocked' } },
          agent: childAgent,
          signal: new AbortController().signal,
        })
        expect(invokeChild.isError).toBe(true)
        expect(invokeChild.isError && invokeChild.error.info?.code).toBe('UNKNOWN_TOOL')
      } finally {
        await childScope.dispose()
        await parentScope.dispose()
      }

      // R2-001 Case B: Persisted historical subagent cold-resume with `allow` naming ONLY a deferred tool (omitting arkme_tool_invoke)!
      const resumedAgent = { id: SessionId('resumed-subagent') } as unknown as Agent
      const resumedScope = createScope(compact.ctx, resumedAgent)
      try {
        await resumedScope.ctx.plugin({
          name: 'test-resumed-restrict',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ allow: ['arkme_openapi_mcp_status'] }) },
        }).await()
        const resumedAssembled = await compact.ctx.systemPrompt.assemble({ scope: resumedAgent })
        // Because arkme_tool_invoke is not in this child's allowlist, its exact allowlisted tool remains directly visible & callable!
        expect(resumedAssembled.tools.map(t => t.name)).toEqual(['arkme_openapi_mcp_status'])
        const directCall = await compact.ctx.tools.execute({
          callId: CallId('resumed-call'),
          name: 'arkme_openapi_mcp_status',
          arguments: {},
          agent: resumedAgent,
          signal: new AbortController().signal,
        })
        expect(directCall.isError).toBe(false)
        expect(String(directCall.value)).toContain('"state":"ready"')
      } finally {
        await resumedScope.dispose()
      }

      // R1-010: Every MCP_OVERLAP_TABLE builtinTool exists in the real catalog & domain discovery works!
      const allRegistered = new Set(compact.ctx.tools.schemas().map(s => s.name))
      for (const [, overlap] of listArkmeMcpOverlapEntries()) {
        if (overlap.builtinTool !== undefined) {
          expect(allRegistered.has(overlap.builtinTool), `missing overlap builtinTool: ${overlap.builtinTool}`).toBe(true)
        }
      }
      const groupsSearch = await compact.ctx.tools.execute({
        callId: CallId('groups-domain'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'groups', limit: 30 },
        signal: new AbortController().signal,
      })
      const groupNames = (JSON.parse(String(groupsSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)
      expect(groupNames).toContain('arkme_source_members')
      expect(groupNames).toContain('arkme_message_withdraw')
      expect(groupNames).toContain('arkme_common_groups')

      const contactsSearch = await compact.ctx.tools.execute({
        callId: CallId('contacts-domain'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'contacts', limit: 30 },
        signal: new AbortController().signal,
      })
      const contactNames = (JSON.parse(String(contactsSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)
      expect(contactNames).toContain('arkme_directory_list')
    } finally {
      await compact.dispose()
    }
  })

  it('R2-001 PTC mode: compacts tools:sdk prompt section and preserves canonical target value through run_code -> arkme_tool_invoke', async () => {
    const ptc = await mountFullSurface('compact', { mcpToolCount: 30, ptcMode: true })
    try {
      const assembled = await ptc.ctx.systemPrompt.assemble()
      const sdkSection = assembled.sections.find(s => s.name === 'tools:sdk')
      expect(sdkSection).toBeDefined()
      // Compact tools:sdk includes arkme_tools_search & arkme_tool_invoke and omits deferred mcp__arkme__* tools!
      expect(sdkSection!.text).toContain(ARKME_TOOL_SEARCH_NAME)
      expect(sdkSection!.text).toContain(ARKME_TOOL_INVOKE_NAME)
      expect(sdkSection!.text).not.toContain('mcp__arkme__doc_operation_10')

      // Running arkme_tool_invoke inside PTC run_code returns the exact canonical target value!
      const runCodeRes = await ptc.ctx.tools.execute({
        callId: CallId('ptc-invoke-1'),
        name: 'run_code',
        arguments: {
          description: '调用延迟工具获取状态',
          code: JSON.stringify({
            fn: ARKME_TOOL_INVOKE_NAME,
            args: { tool_name: 'arkme_openapi_mcp_status', arguments: {} },
          }),
        },
        signal: new AbortController().signal,
      })
      expect(runCodeRes.isError).toBe(false)
      const ptcText = (runCodeRes.content[0] as { type: 'text'; text: string }).text
      expect(JSON.parse(ptcText)).toContain('"state":"ready"')
    } finally {
      await ptc.dispose()
    }
  })

  it('PR-B2: defaults toolSurfaceMode to compact in plugin Config & cordis.patch.yml while retaining legacy rollback', () => {
    const defaultCfg = PluginConfig({})
    expect(defaultCfg.toolSurfaceMode).toBe('compact')
    expect(PluginConfig({ toolSurfaceMode: 'legacy' }).toolSurfaceMode).toBe('legacy')

    const patchPath = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
    const patchYml = readFileSync(patchPath, 'utf8')
    expect(patchYml).toMatch(/^\s*toolSurfaceMode:\s*compact\s*$/mu)
  })

  it('PR-B2: ranks builtin tools above overlapping MCP tools with explicit overlap guidance while keeping ALL OpenAPI MCP capabilities discoverable by default', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 16 })
    try {
      // 1. Overlapping MCP tools with distinct OpenAPI coordinates (user_ref, chat_session_uid) stay discoverable
      // by default, ranked BELOW their builtin counterpart and annotated with explicit overlap guidance!
      const profileRes = await compact.ctx.tools.execute({
        callId: CallId('overlap-profile'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'account', query: 'profile', limit: 30 },
        signal: new AbortController().signal,
      })
      const profileJson = JSON.parse(String(profileRes.value)) as {
        tools: Array<{ name: string; overlap?: { preference: string; builtinTool?: string; note: string } }>
      }
      const builtinIdx = profileJson.tools.findIndex(t => t.name === 'arkme_user_profile')
      const mcpIdx = profileJson.tools.findIndex(t => t.name === 'mcp__arkme__get_current_user_profile')
      expect(builtinIdx).toBeGreaterThanOrEqual(0)
      expect(mcpIdx).toBeGreaterThan(builtinIdx)
      expect(profileJson.tools[mcpIdx]?.overlap).toMatchObject({
        preference: 'partial_overlap',
        builtinTool: 'arkme_user_profile',
      })

      // Conversation domain: list_chat_conversations (with scopes/participant_user_ref/chat_session_uid) stays discoverable!
      const convRes = await compact.ctx.tools.execute({
        callId: CallId('overlap-conv'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'conversation', query: 'conversations', limit: 50 },
        signal: new AbortController().signal,
      })
      const convJson = JSON.parse(String(convRes.value)) as {
        tools: Array<{ name: string; overlap?: { preference: string; builtinTool?: string } }>
      }
      const listConvTool = convJson.tools.find(t => t.name === 'mcp__arkme__list_chat_conversations')
      expect(listConvTool?.overlap).toMatchObject({ preference: 'partial_overlap', builtinTool: 'arkme_sources_list' })

      // 2. R1-002 / R1-003 / R2-001: Recordings, Public World, Extensions, and Records MCP capabilities ALL stay discoverable!
      const recordingsSearch = await compact.ctx.tools.execute({
        callId: CallId('dedup-recordings'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'recordings', limit: 30 },
        signal: new AbortController().signal,
      })
      const recordingNames = (JSON.parse(String(recordingsSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)
      expect(recordingNames).toContain('mcp__arkme__query_recordings')
      expect(recordingNames).toContain('mcp__arkme__query_recording_transcript')
      expect(recordingNames).toContain('mcp__arkme__read_recording_summary')

      const worldSearch = await compact.ctx.tools.execute({
        callId: CallId('dedup-world'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'world', limit: 30 },
        signal: new AbortController().signal,
      })
      const worldNames = (JSON.parse(String(worldSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)
      expect(worldNames).toContain('mcp__arkme__search_public_world')
      expect(worldNames).toContain('mcp__arkme__publish_world_records')

      const extSearch = await compact.ctx.tools.execute({
        callId: CallId('dedup-ext'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'extensions', limit: 30 },
        signal: new AbortController().signal,
      })
      expect((JSON.parse(String(extSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)).toContain('mcp__arkme__unpublish_extension')

      const recSearch = await compact.ctx.tools.execute({
        callId: CallId('dedup-records-batch'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'records', limit: 50 },
        signal: new AbortController().signal,
      })
      const recNames = (JSON.parse(String(recSearch.value)) as { tools: Array<{ name: string }> }).tools.map(t => t.name)
      expect(recNames).toContain('mcp__arkme__create_records')
      expect(recNames).toContain('mcp__arkme__list_record_containers')

      // Batch-preferred MCP tools (prefer_mcp_batch) remain visible by default!
      const groupSearch = await compact.ctx.tools.execute({
        callId: CallId('dedup-batch'),
        name: ARKME_TOOL_SEARCH_NAME,
        arguments: { domain: 'groups', query: 'remove', limit: 30 },
        signal: new AbortController().signal,
      })
      expect((JSON.parse(String(groupSearch.value)) as { tools: Array<{ name: string }> }).tools.some(t => t.name === 'mcp__arkme__remove_group_members')).toBe(true)

      // 3. If builtin arkme_user_profile is restricted away in a scope, overlap metadata drops automatically!
      const noBuiltinAgent = { id: SessionId('no-builtin-user-profile') } as unknown as Agent
      const noBuiltinScope = createScope(compact.ctx, noBuiltinAgent)
      try {
        await noBuiltinScope.ctx.plugin({
          name: 'test-deny-builtin-profile',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ deny: ['arkme_user_profile'] }) },
        }).await()
        const scopedSearch = await compact.ctx.tools.execute({
          callId: CallId('dedup-scoped-no-builtin'),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { domain: 'account', query: 'profile', limit: 30 },
          agent: noBuiltinAgent,
          signal: new AbortController().signal,
        })
        const scopedJson = JSON.parse(String(scopedSearch.value)) as { tools: Array<{ name: string; overlap?: unknown }> }
        const mcpOnlyEntry = scopedJson.tools.find(t => t.name === 'mcp__arkme__get_current_user_profile')
        expect(mcpOnlyEntry).toBeDefined()
        expect(mcpOnlyEntry?.overlap).toBeUndefined()
      } finally {
        await noBuiltinScope.dispose()
      }
    } finally {
      await compact.dispose()
    }
  })

  it('PR-B2 / PR-B1 R3-001/R3-002/R3-003: guards search+invoke visibility, preserves native empty tools:sdk under PTC deployment, and preserves outer error content on cancel', async () => {
    const ptc = await mountFullSurface('compact', { mcpToolCount: 10, ptcMode: true })
    try {
      // R3-001: Agent allowing invoke + specialized tool but DENYING search keeps specialized tool directly visible!
      const invokeNoSearchAgent = { id: SessionId('invoke-without-search') } as unknown as Agent
      const invokeNoSearchScope = createScope(ptc.ctx, invokeNoSearchAgent)
      try {
        await invokeNoSearchScope.ctx.plugin({
          name: 'test-invoke-without-search',
          inject: ['tools'],
          apply(c: Context) {
            c.tools.presentAs('native')
            c.tools.restrict({ allow: [ARKME_TOOL_INVOKE_NAME, 'arkme_group_create'] })
          },
        }).await()
        const assembled = await ptc.ctx.systemPrompt.assemble({ scope: invokeNoSearchAgent })
        const names = assembled.tools.map(t => t.name)
        expect(names).toContain('arkme_group_create')
        expect(names).toContain(ARKME_TOOL_INVOKE_NAME)
      } finally {
        await invokeNoSearchScope.dispose()
      }

      // R3-001 (PTC mode): Same allowlist under PTC keeps arkme_group_create directly inside tools:sdk!
      const ptcInvokeNoSearchAgent = { id: SessionId('ptc-invoke-without-search') } as unknown as Agent
      const ptcInvokeNoSearchScope = createScope(ptc.ctx, ptcInvokeNoSearchAgent)
      try {
        await ptcInvokeNoSearchScope.ctx.plugin({
          name: 'test-ptc-invoke-without-search',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ allow: [ARKME_TOOL_INVOKE_NAME, 'arkme_group_create'] }) },
        }).await()
        const assembled = await ptc.ctx.systemPrompt.assemble({ scope: ptcInvokeNoSearchAgent })
        const sdkSection = assembled.sections.find(s => s.name === 'tools:sdk')
        expect(sdkSection?.text).toContain('arkme_group_create')
      } finally {
        await ptcInvokeNoSearchScope.dispose()
      }

      // R3-003: Under global PTC deployment, a native-presenting scope keeps tools:sdk empty (never injects PTC SDK).
      const nativeAgent = { id: SessionId('native-under-ptc') } as unknown as Agent
      const nativeScope = createScope(ptc.ctx, nativeAgent)
      try {
        await nativeScope.ctx.plugin({
          name: 'test-present-native',
          inject: ['tools'],
          apply(c: Context) { c.tools.presentAs('native') },
        }).await()
        const nativeAssembled = await ptc.ctx.systemPrompt.assemble({ scope: nativeAgent })
        const sdkSection = nativeAssembled.sections.find(s => s.name === 'tools:sdk')
        expect(sdkSection === undefined || sdkSection.text.trim() === '').toBe(true)

        // R3-002 / R1-007: Real native ToolRuntime execution where inner tool SUCCEEDS (populating projectedContents!)
        // and outer execution aborts right AFTER inner resolves -> projectContent MUST return undefined!
        const cancelController = new AbortController()
        let innerSucceeded = false
        ptc.ctx.tools.register(defineTool({
          name: 'arkme_test_cancel_after_inner',
          description: 'Deferred test tool that returns normally so inner succeeds before outer cancel fires.',
          parameters: {},
          output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'INNER_SUCCESS_SHOULD_NOT_LEAK' }] },
          execute: async () => 'ok-inner',
        }))
        const disposeOuterCancel = ptc.ctx.on('tools/execute', async (execution, next) => {
          const res = await next()
          if (execution.name === 'arkme_test_cancel_after_inner' && !res.isError) {
            innerSucceeded = true
            // Abort outer signal AFTER inner succeeded and BEFORE outer ToolRuntime finalizes arkme_tool_invoke!
            cancelController.abort()
          }
          return res
        })
        try {
          const cancelledRes = await ptc.ctx.tools.execute({
            callId: CallId('r3-002-real-cancel'),
            name: ARKME_TOOL_INVOKE_NAME,
            arguments: { tool_name: 'arkme_test_cancel_after_inner', arguments: {} },
            agent: nativeAgent,
            signal: cancelController.signal,
          })
          expect(innerSucceeded).toBe(true)
          expect(cancelledRes.isError).toBe(true)
          expect(JSON.stringify(cancelledRes.content)).not.toContain('INNER_SUCCESS_SHOULD_NOT_LEAK')
        } finally {
          disposeOuterCancel()
        }
      } finally {
        await nativeScope.dispose()
      }
    } finally {
      await ptc.dispose()
    }
  })

  it('PR-B2 subagent pruning: prunes all Arkme sections for non-Arkme subagents, collapses generic subagents to 2 meta-tools, and preserves explicit allowlists', async () => {
    const compact = await mountFullSurface('compact', { mcpToolCount: 20, recordFakeToolResults: false })
    try {
      // Register host tool + Arkme identity/memory/model-hub sections to verify real pruning.
      compact.ctx.tools.register(defineTool({
        name: 'host_read',
        description: 'Read a workspace file.',
        parameters: { path: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
        execute: async ({ path }) => `read:${path}`,
      }))
      compact.ctx.systemPrompt.section({ name: ARKO_IDENTITY_SECTION, order: -100, text: () => 'Arko identity block' })
      compact.ctx.systemPrompt.section({ name: ARKO_MEMORY_SECTION, order: -90, text: () => 'Private user memory summary' })
      compact.ctx.systemPrompt.section({ name: MODEL_HUB_CAPABILITIES_SECTION, order: -85, text: () => 'Model hub image/video list' })

      const makeSubagent = (id: string) => {
        const session = Session.create(SessionId(id), [], {
          version: SESSION_FORMAT_VERSION,
          id: SessionId(id),
          createdAt: Date.now(),
          isSeeded: false,
          origin: 'subagent',
          delegationDepth: 1,
        } as never)
        return { ctx: compact.ctx, id: session.id, session } as unknown as Agent
      }

      // Case 1: Non-Arkme coding subagent (allow: ['host_read']) -> ZERO Arkme tools AND ZERO Arkme prompt sections!
      const codingChild = makeSubagent('subagent-coding-only')
      const codingScope = createScope(compact.ctx, codingChild)
      try {
        await codingScope.ctx.plugin({
          name: 'test-coding-subagent',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ allow: ['host_read'] }) },
        }).await()
        const assembled = await compact.ctx.systemPrompt.assemble({ scope: codingChild })
        expect(assembled.tools.map(t => t.name)).toEqual(['host_read'])
        const sectionNames = assembled.sections.map(s => s.name)
        expect(sectionNames).not.toContain('tool:arkme')
        expect(sectionNames).not.toContain('tool:arkme-conversational-confirmation')
        expect(sectionNames).not.toContain(MODEL_HUB_CAPABILITIES_SECTION)
        expect(sectionNames).not.toContain(ARKO_IDENTITY_SECTION)
        expect(sectionNames).not.toContain(ARKO_MEMORY_SECTION)
      } finally {
        await codingScope.dispose()
      }

      // Case 2: Generic unrestricted subagent -> only 2 Arkme meta-tools on wire + host_read, lean subagent prompt,
      // and can still discover & invoke core tools like arkme_user_profile through arkme_tool_invoke!
      const genericChild = makeSubagent('subagent-generic')
      const genericScope = createScope(compact.ctx, genericChild)
      try {
        const assembled = await compact.ctx.systemPrompt.assemble({ scope: genericChild })
        const arkmeTools = assembled.tools.map(t => t.name).filter(n => n.startsWith('arkme_') || n.startsWith('mcp__arkme__'))
        expect(arkmeTools.sort()).toEqual([ARKME_TOOL_INVOKE_NAME, ARKME_TOOL_SEARCH_NAME])
        const arkmeSection = assembled.sections.find(s => s.name === 'tool:arkme')
        expect(arkmeSection?.text).toContain('delegated subagent')
        expect(assembled.sections.some(s => s.name === 'arkme:model-hub-capabilities')).toBe(false)

        const searchCore = await compact.ctx.tools.execute({
          callId: CallId('sub-search-core'),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { names: ['arkme_openapi_mcp_status'] },
          agent: genericChild,
          signal: new AbortController().signal,
        })
        const searchCoreJson = JSON.parse(String(searchCore.value)) as { tools: Array<{ name: string; callVia: string }> }
        expect(searchCoreJson.tools[0]).toMatchObject({ name: 'arkme_openapi_mcp_status', callVia: ARKME_TOOL_INVOKE_NAME })

        // Even top-level direct core tools (e.g. arkme_user_profile) are invokable via arkme_tool_invoke inside subagent!
        const searchDirectCore = await compact.ctx.tools.execute({
          callId: CallId('sub-search-direct'),
          name: ARKME_TOOL_SEARCH_NAME,
          arguments: { names: ['arkme_user_profile'] },
          agent: genericChild,
          signal: new AbortController().signal,
        })
        expect((JSON.parse(String(searchDirectCore.value)) as { tools: Array<{ callVia: string }> }).tools[0]?.callVia).toBe(ARKME_TOOL_INVOKE_NAME)

        const invokeInSubagent = await compact.ctx.tools.execute({
          callId: CallId('sub-invoke'),
          name: ARKME_TOOL_INVOKE_NAME,
          arguments: { tool_name: 'arkme_openapi_mcp_status', arguments: {} },
          agent: genericChild,
          signal: new AbortController().signal,
        })
        expect(invokeInSubagent.isError).toBe(false)
        expect(String(invokeInSubagent.value)).toContain('"state":"ready"')
      } finally {
        await genericScope.dispose()
      }

      // Case 3: Explicit Arkme allowlist subagent -> preserves allowlisted tool, rewrites tool:arkme to
      // direct-only guidance (NEVER mentioning unavailable search/invoke meta-tools), and drops unrelated sections!
      const allowlistChild = makeSubagent('subagent-allowlist')
      const allowlistScope = createScope(compact.ctx, allowlistChild)
      try {
        await allowlistScope.ctx.plugin({
          name: 'test-allowlist-subagent',
          inject: ['tools'],
          apply(c: Context) { c.tools.restrict({ allow: ['host_read', 'arkme_openapi_mcp_status'] }) },
        }).await()
        const assembled = await compact.ctx.systemPrompt.assemble({ scope: allowlistChild })
        expect(assembled.tools.map(t => t.name).sort()).toEqual(['arkme_openapi_mcp_status', 'host_read'])
        const sectionNames = assembled.sections.map(s => s.name)
        expect(sectionNames).not.toContain('tool:arkme-miniapp-authoring')
        expect(sectionNames).not.toContain('tool:arkme-extension-authoring')
        expect(sectionNames).not.toContain('arkme:model-hub-capabilities')
        const allowPrompt = assembled.sections.find(s => s.name === 'tool:arkme')?.text ?? ''
        expect(allowPrompt).toContain('arkme_openapi_mcp_status')
        expect(allowPrompt).not.toContain(ARKME_TOOL_SEARCH_NAME)
        expect(allowPrompt).not.toContain(ARKME_TOOL_INVOKE_NAME)
      } finally {
        await allowlistScope.dispose()
      }

      // Case 4 (R1-006 + R1-004): Verify invoke description matches callVia contract AND native subagent
      // image read via arkme_tool_invoke delivers the image ONCE (no duplicate image in additionalContexts),
      // while non-image additionalContexts are still preserved and PTC nested invocations keep the deferred image!
      const invokeSchema = compact.ctx.tools.get(ARKME_TOOL_INVOKE_NAME)
      expect(invokeSchema?.description).toContain('callVia')
      expect(invokeSchema?.description).not.toContain('Direct core tools must be called directly by name.')

      compact.ctx.tools.register(defineTool({
        name: 'arkme_test_image_probe',
        description: 'Simulates arkme_image_read: emits image in content + deferred image when exec.parent is set.',
        parameters: {},
        output: {
          schema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
          render: () => [
            { type: 'text', text: 'image-meta' },
            { type: 'image', mediaType: 'image/png', attachmentId: 'att-img-1' } as never,
          ],
        },
        execute: async (_args, exec) => {
          if (exec.parent !== undefined) {
            exec.deferContext(createUserMessage({
              content: [{ type: 'image', mediaType: 'image/png', attachmentId: 'att-img-1' } as never],
              source: { kind: 'tool', callId: exec.callId },
            }))
            exec.deferContext(createUserMessage({
              content: [{ type: 'text', text: 'non-image-extra-context' }],
              source: { kind: 'tool', callId: exec.callId },
            }))
          }
          return { id: 'att-img-1' }
        },
      }))

      // Native direct call (`exec.parent === undefined`): image appears ONCE in content, 0 in additionalContexts; non-image context preserved!
      const nativeImgRes = await compact.ctx.tools.execute({
        callId: CallId('r1-004-native-img'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_test_image_probe', arguments: {} },
        agent: genericChild,
        signal: new AbortController().signal,
      })
      expect(nativeImgRes.isError).toBe(false)
      expect(nativeImgRes.content.filter(b => b.type === 'image')).toHaveLength(1)
      const nativeImgExtra = (nativeImgRes.additionalContexts ?? []).filter(ctxMsg =>
        ctxMsg.content.some(b => b.type === 'image'),
      )
      expect(nativeImgExtra).toHaveLength(0)
      const nativeTextExtra = (nativeImgRes.additionalContexts ?? []).filter(ctxMsg =>
        ctxMsg.content.some(b => b.type === 'text' && b.text === 'non-image-extra-context'),
      )
      expect(nativeTextExtra).toHaveLength(1)

      // Nested PTC call (`exec.parent !== undefined`): deferred image context IS preserved ONCE!
      const ptcParentToken = Symbol('ptc-run-code-parent')
      const ptcImgRes = await compact.ctx.tools.execute({
        callId: CallId('r1-004-ptc-img'),
        name: ARKME_TOOL_INVOKE_NAME,
        arguments: { tool_name: 'arkme_test_image_probe', arguments: {} },
        agent: genericChild,
        parent: ptcParentToken,
        signal: new AbortController().signal,
      })
      expect(ptcImgRes.isError).toBe(false)
      const ptcImgExtra = (ptcImgRes.additionalContexts ?? []).filter(ctxMsg =>
        ctxMsg.content.some(b => b.type === 'image'),
      )
      expect(ptcImgExtra).toHaveLength(1)

      // Case 5 (B13): propagatedErrors is cleaned up in finally even if a downstream tools/execute middleware throws.
      compact.ctx.tools.register(defineTool({
        name: 'arkme_test_error_probe',
        description: 'Emits an error result via inner execute.',
        parameters: {},
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: false },
          render: () => [{ type: 'text', text: 'err' }],
        },
        execute: async () => { throw new Error('inner-failure') },
      }))
      compact.ctx.tools.register(defineTool({
        name: 'arkme_test_ok_probe',
        description: 'Succeeds cleanly.',
        parameters: {},
        output: {
          schema: { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        execute: async () => ({ ok: true }),
      }))
      let shouldThrowMiddleware = true
      const disposeThrowHook = compact.ctx.on('tools/execute', async (exec, next) => {
        const res = await next()
        if (exec.name === ARKME_TOOL_INVOKE_NAME && shouldThrowMiddleware) {
          throw new Error('downstream-middleware-failure')
        }
        return res
      })
      try {
        const sharedToken = Symbol('b13-shared-token')
        const thrownRes = await compact.ctx.tools.execute({
          callId: CallId('b13-propagated-err-throw'),
          name: ARKME_TOOL_INVOKE_NAME,
          arguments: { tool_name: 'arkme_test_error_probe', arguments: {} },
          token: sharedToken,
          signal: new AbortController().signal,
        })
        expect(thrownRes.isError).toBe(true)
        expect(JSON.stringify(thrownRes)).toContain('downstream-middleware-failure')

        shouldThrowMiddleware = false
        // Reusing the same execution token with an ok tool must NOT observe stale propagatedErrors!
        const postHookRes = await compact.ctx.tools.execute({
          callId: CallId('b13-propagated-err-ok'),
          name: ARKME_TOOL_INVOKE_NAME,
          arguments: { tool_name: 'arkme_test_ok_probe', arguments: {} },
          token: sharedToken,
          signal: new AbortController().signal,
        })
        expect(postHookRes.isError).toBe(false)
      } finally {
        disposeThrowHook()
      }
    } finally {
      await compact.dispose()
    }
  })
})
