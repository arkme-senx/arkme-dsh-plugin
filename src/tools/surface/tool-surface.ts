import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ToolSchema } from '@deepseek-ai/dsh-llm'
import {
  assertSupportedJsonSchema,
  defineTool,
  ToolArgsError,
  validateJsonSchemaValue,
  type ToolDefinition,
  type ToolExecutionResult,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import type { ManagedOpenApiMcpController } from '../../openapi-mcp/controller.js'
import {
  isManagedMcpExecutionFenced,
  markManagedMcpExecutionFenced,
  resolveManagedMcpToolName,
  supersededResult,
} from '../../openapi-mcp/execution-fence.js'
import { ManagedOpenApiMcpExecutionSupersededError } from '../../openapi-mcp/types.js'
import type { ArkmeToolProfile } from '../contract/module.js'
import {
  executeGroupGovernanceConfirmed,
  groupGovernanceConfirmationRequiredResult,
  isGroupGovernanceExecutionHandled,
  isGroupGovernanceWriteTool,
  markGroupGovernanceExecutionHandled,
  type GroupGovernancePresentation,
} from '../registry/group-governance-confirmation.js'
import type { ArkmeConversationalConfirmation, ArkmeConversationalConfirmationRequired } from '../shared/conversational-confirmation.js'
import { TEXT_OUTPUT } from '../shared/output.js'
import {
  ARKME_COMPACT_DIRECT_TOOLS,
  ARKME_TOOL_DOMAINS,
  ARKME_TOOL_INVOKE_NAME,
  ARKME_TOOL_SEARCH_NAME,
  ARKME_TOOL_SURFACE_META_TOOLS,
  buildCompactDisabledMcpPrompt,
  classifyArkmeToolDomain,
  classifyArkmeToolSecondaryDomains,
  getArkmeDomainGuidance,
  getArkmeDomainMetadata,
  isArkmeToolDomainId,
  resolveArkmeMcpOverlap,
  type ArkmeMcpOverlapInfo,
  type ArkmeToolDomainId,
  type ArkmeToolSurfaceMode,
} from './catalog-index.js'

const MAX_SEARCH_LIMIT = 30
const DEFAULT_SEARCH_LIMIT = 12
const MAX_SUMMARY_DESC_CHARS = 180
const DEFAULT_GUIDANCE_LIMIT = 12_000
const MAX_GUIDANCE_LIMIT = 32_000
const MANAGED_MCP_PREFIX = 'mcp__arkme__'

interface RegisteredSurfaceEntry {
  readonly definition: ToolDefinition
  readonly source: 'builtin' | 'mcp'
  readonly domain: ArkmeToolDomainId
  readonly secondaryDomains: readonly ArkmeToolDomainId[]
  readonly availability: 'direct' | 'invoke'
  readonly overlap?: ArkmeMcpOverlapInfo | undefined
}

export interface ArkmeDeferredToolFilter {
  readonly allow?: readonly string[]
  readonly deny?: readonly string[]
}

interface CompiledDeferredFilter {
  readonly allow?: ReadonlySet<string>
  readonly deny?: ReadonlySet<string>
}

export interface ArkmeToolSurfaceRegisterOptions {
  readonly source?: 'builtin' | 'mcp'
  readonly domain?: ArkmeToolDomainId
  readonly forceDirect?: boolean
}

export interface ArkmeToolSurfaceScopedContextOptions extends ArkmeToolSurfaceRegisterOptions {
  readonly deferPromptDomain?: ArkmeToolDomainId
}

export interface IsolatedMcpToolSink {
  readonly ctx: Context
  readonly tools: {
    register(definition: ToolDefinition): () => void
    get(name: string): ToolDefinition | undefined
    schemas(): ToolSchema[]
  }
  managedToolNames(): Set<string>
  onToolsChange(listener: () => void): () => boolean
  dispose(): Promise<void>
}

export interface ArkmeToolSurfaceOptions {
  readonly ctx: Context
  readonly mode: ArkmeToolSurfaceMode
  readonly profile: ArkmeToolProfile
  readonly openApiMcpEnabled?: boolean | undefined
  readonly openApiMcpController?: Pick<ManagedOpenApiMcpController, 'guardToolExecution' | 'executeManagedTool' | 'status'> | undefined
  readonly groupGovernance?: {
    readonly conversation: ArkmeConversationalConfirmation
    readonly presentation?: GroupGovernancePresentation | undefined
  } | undefined
}

function isSupportedJsonSchema(schema: Record<string, unknown>): boolean {
  try {
    assertSupportedJsonSchema(schema)
    return true
  } catch {
    return false
  }
}

function bindCleanupToContext(targetCtx: Context, cleanup: () => void, label: string): () => void {
  let cleaned = false
  const runOnce = () => {
    if (cleaned) return
    cleaned = true
    cleanup()
  }
  if (typeof targetCtx.effect === 'function') {
    const disposeEffect = targetCtx.effect(() => runOnce, label)
    return () => {
      disposeEffect()
      runOnce()
    }
  }
  return runOnce
}

function summarizeDescription(description: string): string {
  const normalized = description.replace(/\s+/gu, ' ').trim()
  if (normalized.length <= MAX_SUMMARY_DESC_CHARS) return normalized
  return `${normalized.slice(0, MAX_SUMMARY_DESC_CHARS - 1)}…`
}

function tokenizeQuery(raw: string): string[] {
  return raw
    .toLowerCase()
    .split(/[\s,，、/._-]+/u)
    .map(token => token.trim())
    .filter(token => token.length > 0)
}

function scoreEntryMatch(
  entry: RegisteredSurfaceEntry,
  tokens: readonly string[],
  rawQueryLower: string,
  overlapActive: boolean,
): number {
  if (tokens.length === 0) return 1
  const nameLower = entry.definition.name.toLowerCase()
  const descLower = entry.definition.description.toLowerCase()
  const domainMeta = getArkmeDomainMetadata(entry.domain)
  const secondaryKeywords = entry.secondaryDomains
    .flatMap(id => getArkmeDomainMetadata(id)?.keywords ?? [])
  const keywordsLower = [...(domainMeta?.keywords ?? []), ...secondaryKeywords].join(' ').toLowerCase()

  let score = 0
  if (nameLower === rawQueryLower) score += 200
  else if (nameLower.includes(rawQueryLower)) score += 80

  let matchedTokens = 0
  for (const token of tokens) {
    let tokenScore = 0
    if (nameLower.includes(token)) tokenScore += 30
    if (entry.domain === token || entry.secondaryDomains.includes(token as ArkmeToolDomainId)) tokenScore += 25
    if (keywordsLower.includes(token)) tokenScore += 15
    if (descLower.includes(token)) tokenScore += 10
    if (tokenScore > 0) {
      matchedTokens += 1
      score += tokenScore
    }
  }
  if (matchedTokens === 0) return 0
  if (matchedTokens === tokens.length) score += 40
  // Prefer builtin Arkme tools over redundant MCP wrappers unless MCP is batch-preferred or unique.
  if (entry.source === 'builtin') score += 5
  else if (overlapActive && entry.overlap?.preference === 'prefer_builtin') score -= 12
  return score
}

function parseInvokeArguments(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolArgsError(['arguments must be a JSON object'])
  }
  return raw as Record<string, unknown>
}

const PASSTHROUGH_CONTENT_OUTPUT = {
  schema: {
    type: 'object' as const,
    properties: {
      content: { type: 'array' as const, items: {} },
    },
    required: ['content'],
    additionalProperties: false,
  },
  render: (_args: unknown, value: unknown): ContentBlock[] => {
    const blocks = (value as { content?: ContentBlock[] } | null)?.content
    return Array.isArray(blocks) ? blocks : [{ type: 'text', text: '' }]
  },
}

/**
 * Single Host owner for Arkme's model-facing tool surface (`compact` vs `legacy`).
 *
 * In `compact` mode:
 * - Only a fixed core set (~20 daily tools) + 2 stable meta-tools (`arkme_tools_search`, `arkme_tool_invoke`)
 *   are registered on the global `ctx.tools` registry, keeping `tools[]` immutable for KV Cache stability.
 * - Long-tail builtin tools AND all managed OpenAPI MCP (`mcp__arkme__*`) tools are indexed in the deferred
 *   catalog with Cordis effect lifecycle binding without ever mutating global `ctx.tools`.
 * - `arkme_tool_invoke` dispatches through the exact same wrapped `ToolDefinition`, `projectContent`/
 *   `finalizeContent`, `isConcurrencySafe`, conversational confirmation, group-governance confirmation,
 *   and outer OpenAPI MCP account execution fence.
 */
export class ArkmeToolSurface {
  readonly mode: ArkmeToolSurfaceMode
  readonly profile: ArkmeToolProfile
  private readonly openApiMcpEnabled: boolean
  private readonly ctx: Context
  private readonly directTools = new Map<string, RegisteredSurfaceEntry>()
  private readonly deferredTools = new Map<string, RegisteredSurfaceEntry>()
  private readonly deferredPrompts = new Map<ArkmeToolDomainId, Array<() => string>>()
  private readonly agentDeferredFilters = new WeakMap<Agent, CompiledDeferredFilter[]>()
  private readonly catalogListeners = new Set<() => void>()
  private openApiMcpController?: Pick<ManagedOpenApiMcpController, 'guardToolExecution' | 'executeManagedTool' | 'status'> | undefined
  private groupGovernance?: {
    readonly conversation: ArkmeConversationalConfirmation
    readonly presentation?: GroupGovernancePresentation | undefined
  } | undefined
  private metaMounted = false

  constructor(options: ArkmeToolSurfaceOptions) {
    this.ctx = options.ctx
    this.mode = options.mode
    this.profile = options.profile
    this.openApiMcpEnabled = options.openApiMcpEnabled === true
    this.openApiMcpController = options.openApiMcpController
    this.groupGovernance = options.groupGovernance
  }

  attachOpenApiMcpController(
    controller: Pick<ManagedOpenApiMcpController, 'guardToolExecution' | 'executeManagedTool' | 'status'>,
  ): void {
    this.openApiMcpController = controller
  }

  attachGroupGovernance(
    conversation: ArkmeConversationalConfirmation,
    presentation?: GroupGovernancePresentation,
  ): void {
    this.groupGovernance = { conversation, presentation }
  }

  onCatalogChange(listener: () => void): () => boolean {
    this.catalogListeners.add(listener)
    return () => this.catalogListeners.delete(listener)
  }

  private notifyCatalogChange(): void {
    for (const listener of [...this.catalogListeners]) {
      try { listener() } catch { /* Listener isolation. */ }
    }
  }

  directToolNames(): string[] {
    return [...this.directTools.keys()]
  }

  deferredToolNames(): string[] {
    return [...this.deferredTools.keys()]
  }

  getDeferredTool(name: string): ToolDefinition | undefined {
    return this.deferredTools.get(name)?.definition
  }

  /** Restrict deferred tools visible/callable through `arkme_tools_search` / `arkme_tool_invoke` for one Agent scope. */
  restrictDeferredForAgent(agentCtx: Context, agent: Agent, filter: ArkmeDeferredToolFilter): () => void {
    const compiled: CompiledDeferredFilter = {
      ...(filter.allow === undefined ? {} : { allow: new Set(filter.allow) }),
      ...(filter.deny === undefined ? {} : { deny: new Set(filter.deny) }),
    }
    let list = this.agentDeferredFilters.get(agent)
    if (list === undefined) {
      list = []
      this.agentDeferredFilters.set(agent, list)
    }
    list.push(compiled)
    return bindCleanupToContext(agentCtx, () => {
      const current = this.agentDeferredFilters.get(agent)
      if (current === undefined) return
      const index = current.indexOf(compiled)
      if (index >= 0) current.splice(index, 1)
      if (current.length === 0) this.agentDeferredFilters.delete(agent)
    }, 'dsh-arkme: deferred tool agent restriction')
  }

  private isDeferredAllowedForAgent(toolName: string, agent: Agent | undefined): boolean {
    if (agent === undefined) return true
    if (typeof this.ctx.tools?.get === 'function' && this.ctx.tools.get(ARKME_TOOL_INVOKE_NAME, agent) === undefined) {
      return false
    }
    const filters = this.agentDeferredFilters.get(agent)
    if (filters === undefined || filters.length === 0) return true
    for (const filter of filters) {
      if (filter.allow !== undefined && !filter.allow.has(toolName)) return false
      if (filter.deny !== undefined && filter.deny.has(toolName)) return false
    }
    return true
  }

  private isDirectVisibleForAgent(toolName: string, agent: Agent | undefined): boolean {
    if (agent === undefined) return true
    if (typeof this.ctx.tools?.get !== 'function') return true
    return this.ctx.tools.get(toolName, agent) !== undefined
  }

  private resolveEffectiveOverlap(entry: RegisteredSurfaceEntry): ArkmeMcpOverlapInfo | undefined {
    if (entry.overlap === undefined) return undefined
    if (entry.overlap.builtinTool !== undefined) {
      const exists = this.directTools.has(entry.overlap.builtinTool) || this.deferredTools.has(entry.overlap.builtinTool)
      if (!exists) return undefined
    }
    return entry.overlap
  }

  registerDeferredPrompt(
    domain: ArkmeToolDomainId,
    provider: () => string,
    targetCtx: Context = this.ctx,
  ): () => void {
    let list = this.deferredPrompts.get(domain)
    if (list === undefined) {
      list = []
      this.deferredPrompts.set(domain, list)
    }
    list.push(provider)
    return bindCleanupToContext(targetCtx, () => {
      const current = this.deferredPrompts.get(domain)
      if (current === undefined) return
      const index = current.indexOf(provider)
      if (index >= 0) current.splice(index, 1)
      if (current.length === 0) this.deferredPrompts.delete(domain)
    }, `dsh-arkme: deferred prompt (${domain})`)
  }

  registerTool(
    definition: ToolDefinition,
    options: ArkmeToolSurfaceRegisterOptions = {},
    targetCtx: Context = this.ctx,
  ): () => void {
    const source = options.source ?? (definition.name.startsWith(MANAGED_MCP_PREFIX) ? 'mcp' : 'builtin')
    const domain = options.domain ?? classifyArkmeToolDomain(definition.name)
    const secondaryDomains = classifyArkmeToolSecondaryDomains(definition.name)
    const overlap = source === 'mcp' ? resolveArkmeMcpOverlap(definition.name) : undefined
    const shouldDirect = this.mode === 'legacy'
      || options.forceDirect === true
      || ARKME_COMPACT_DIRECT_TOOLS.has(definition.name)

    if (shouldDirect) {
      const disposeGlobal = targetCtx.tools.register(definition)
      const entry: RegisteredSurfaceEntry = {
        definition,
        source,
        domain,
        secondaryDomains,
        availability: 'direct',
        overlap,
      }
      this.directTools.set(definition.name, entry)
      this.notifyCatalogChange()
      return bindCleanupToContext(targetCtx, () => {
        if (this.directTools.get(definition.name) === entry) {
          this.directTools.delete(definition.name)
        }
        disposeGlobal()
        this.notifyCatalogChange()
      }, `dsh-arkme: direct tool (${definition.name})`)
    }

    if (this.deferredTools.has(definition.name) || this.directTools.has(definition.name)
      || ARKME_TOOL_SURFACE_META_TOOLS.has(definition.name)) {
      throw new Error(`Arkme deferred tool "${definition.name}" is already registered`)
    }

    const entry: RegisteredSurfaceEntry = {
      definition,
      source,
      domain,
      secondaryDomains,
      availability: 'invoke',
      overlap,
    }
    this.deferredTools.set(definition.name, entry)
    this.notifyCatalogChange()
    return bindCleanupToContext(targetCtx, () => {
      if (this.deferredTools.get(definition.name) === entry) {
        this.deferredTools.delete(definition.name)
        this.notifyCatalogChange()
      }
    }, `dsh-arkme: deferred tool (${definition.name})`)
  }

  /**
   * Returns a thin context proxy for existing tool registration modules (`registerArkmeExtensionTools`,
   * `registerArkmeMiniAppTools`, `registerModelHubTools`, etc.) so they automatically participate in
   * `compact` mode while preserving full Cordis fiber effect lifecycle cleanup.
   */
  createRegistrationContext(
    targetCtx: Context = this.ctx,
    options: ArkmeToolSurfaceScopedContextOptions = {},
  ): Context {
    if (this.mode === 'legacy') return targetCtx
    const surface = this
    const wrapContext = (innerCtx: Context): Context => new Proxy(innerCtx, {
      get(target, prop, receiver) {
        if (prop === 'tools') {
          const baseTools = target.tools
          return new Proxy(baseTools, {
            get(toolTarget, toolProp, toolReceiver) {
              if (toolProp === 'register') {
                return (definition: ToolDefinition) => surface.registerTool(definition, options, target)
              }
              const value = Reflect.get(toolTarget, toolProp, toolReceiver)
              return typeof value === 'function' ? value.bind(toolTarget) : value
            },
          })
        }
        if (prop === 'systemPrompt' && options.deferPromptDomain !== undefined) {
          const basePrompt = target.systemPrompt
          const deferDomain = options.deferPromptDomain
          return new Proxy(basePrompt, {
            get(promptTarget, promptProp, promptReceiver) {
              if (promptProp === 'section') {
                return (section: { name: string; order: number; text: () => string }) =>
                  surface.registerDeferredPrompt(deferDomain, section.text, target)
              }
              const value = Reflect.get(promptTarget, promptProp, promptReceiver)
              return typeof value === 'function' ? value.bind(promptTarget) : value
            },
          })
        }
        if (prop === 'inject') {
          return (deps: unknown, callback: (injectedCtx: Context) => unknown) =>
            (target.inject as (d: unknown, cb: (c: Context) => unknown) => unknown)(
              deps,
              injectedCtx => callback(wrapContext(injectedCtx)),
            )
        }
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return wrapContext(targetCtx)
  }

  /**
   * Creates an isolated Cordis `tools` scope for `@deepseek-ai/dsh-mcp-client` in `compact` mode.
   * Official MCP client connects, hot-syncs, and unregisters tools solely inside this isolated scope,
   * indexing every `mcp__arkme__*` tool into `ArkmeToolSurface` without ever touching global `ctx.tools`.
   */
  createIsolatedMcpToolSink(): IsolatedMcpToolSink {
    const isolatedCtx = this.ctx.isolate('tools')
    const surface = this
    const activeDisposers = new Set<() => void>()
    const isolatedToolsService = {
      register(definition: ToolDefinition): () => void {
        const dispose = surface.registerTool(definition, { source: 'mcp' }, isolatedCtx)
        const trackedDispose = () => {
          activeDisposers.delete(trackedDispose)
          dispose()
        }
        activeDisposers.add(trackedDispose)
        return trackedDispose
      },
      get(name: string): ToolDefinition | undefined {
        const entry = surface.deferredTools.get(name)
        return entry?.source === 'mcp' ? entry.definition : undefined
      },
      schemas(): ToolSchema[] {
        const result: ToolSchema[] = []
        for (const entry of surface.deferredTools.values()) {
          if (entry.source !== 'mcp') continue
          result.push({
            name: entry.definition.name,
            description: entry.definition.description,
            parameters: entry.definition.parameters,
          })
        }
        return result
      },
    }
    const providerPlugin = {
      name: 'dsh-arkme:isolated-mcp-tools',
      apply(providerCtx: Context) {
        providerCtx.provide('tools', isolatedToolsService as never)
        providerCtx.effect(() => () => {
          for (const dispose of [...activeDisposers]) dispose()
          activeDisposers.clear()
        }, 'dsh-arkme: isolated MCP tool cleanup')
      },
    }
    const providerFiber = isolatedCtx.plugin(providerPlugin)
    return {
      ctx: isolatedCtx,
      tools: isolatedToolsService,
      managedToolNames: () => {
        const names = new Set<string>()
        for (const entry of surface.deferredTools.values()) {
          if (entry.source === 'mcp' && entry.definition.name.startsWith(MANAGED_MCP_PREFIX)) {
            names.add(entry.definition.name)
          }
        }
        return names
      },
      onToolsChange: listener => surface.onCatalogChange(listener),
      dispose: async () => {
        for (const dispose of [...activeDisposers]) dispose()
        activeDisposers.clear()
        await providerFiber.dispose()
      },
    }
  }

  /**
   * Register the two fixed meta-tools (`arkme_tools_search` + `arkme_tool_invoke`) once in compact mode,
   * together with lifecycle-bound guard and outer MCP/group-governance fallback middleware.
   *
   * Also mounts under `profile === 'disabled'` whenever OpenAPI MCP or deferred standalone tools exist,
   * preserving exact capability parity with `legacy` mode.
   */
  mountMetaTools(): void {
    if (this.mode !== 'compact' || this.metaMounted) return
    const hasDeferredCapabilities = this.profile !== 'disabled'
      || this.openApiMcpEnabled
      || this.deferredTools.size > 0
    if (!hasDeferredCapabilities) return
    this.metaMounted = true

    const disposers: Array<() => void> = []
    disposers.push(this.ctx.tools.register(this.createSearchToolDefinition()))
    disposers.push(this.ctx.tools.register(this.createInvokeToolDefinition()))

    if (this.profile === 'disabled' && typeof this.ctx.systemPrompt?.section === 'function') {
      const disposePrompt = this.ctx.systemPrompt.section({
        name: 'tool:arkme-openapi-mcp-compact',
        order: 116,
        text: () => buildCompactDisabledMcpPrompt(),
      })
      if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
    }

    if (typeof this.ctx.tools.guard === 'function') {
      disposers.push(this.ctx.tools.guard(execution => {
        if (execution.name !== ARKME_TOOL_INVOKE_NAME || this.openApiMcpController === undefined) return undefined
        const targetName = resolveManagedMcpToolName(execution.name, execution.arguments)
        return this.openApiMcpController.guardToolExecution(targetName)
      }))
    }

    if (typeof this.ctx.on === 'function') {
      const disposeMiddleware = this.ctx.on('tools/execute', async (execution, next): Promise<ToolExecutionResult> => {
        if (execution.name !== ARKME_TOOL_INVOKE_NAME) return await next()
        const targetName = resolveManagedMcpToolName(execution.name, execution.arguments)
        const targetArgs = execution.arguments !== null
          && typeof execution.arguments === 'object'
          && !Array.isArray(execution.arguments)
          ? ((execution.arguments as { arguments?: unknown }).arguments ?? {})
          : {}

        const runWithGroupGovernance = async (): Promise<ToolExecutionResult> => {
          if (!isGroupGovernanceWriteTool(targetName) || isGroupGovernanceExecutionHandled(execution)) {
            return await next()
          }
          const liveEntry = this.deferredTools.get(targetName)
          if (liveEntry === undefined) return await next()
          if (this.groupGovernance === undefined) {
            throw new Error('群治理操作确认上下文未就绪，禁止执行')
          }
          markGroupGovernanceExecutionHandled(execution)
          const confirmed = await executeGroupGovernanceConfirmed({
            name: targetName,
            definition: liveEntry.definition,
            arguments: targetArgs,
            agent: execution.agent as Agent | undefined,
            callId: execution.callId,
            rootCallId: execution.rootCallId,
            conversation: this.groupGovernance.conversation,
            presentation: this.groupGovernance.presentation,
            execute: next,
          })
          if (confirmed !== null && typeof confirmed === 'object' && 'isError' in confirmed) {
            return confirmed as ToolExecutionResult
          }
          return groupGovernanceConfirmationRequiredResult(confirmed as ArkmeConversationalConfirmationRequired)
        }

        if (
          targetName.startsWith(MANAGED_MCP_PREFIX)
          && this.openApiMcpController !== undefined
          && !isManagedMcpExecutionFenced(execution)
        ) {
          markManagedMcpExecutionFenced(execution)
          const upstream = execution.signal
          try {
            return await this.openApiMcpController.executeManagedTool(
              targetName,
              upstream,
              async fencedSignal => {
                execution.signal = fencedSignal
                try {
                  return await runWithGroupGovernance()
                } finally {
                  execution.signal = upstream
                }
              },
            )
          } catch (error) {
            if (!(error instanceof ManagedOpenApiMcpExecutionSupersededError)) throw error
            return supersededResult(error)
          }
        }

        return await runWithGroupGovernance()
      })
      disposers.push(() => { disposeMiddleware() })
    }

    bindCleanupToContext(this.ctx, () => {
      this.metaMounted = false
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch { /* Teardown isolation. */ }
      }
    }, 'dsh-arkme: compact tool-surface meta-tools')
  }

  private visibleEntriesForAgent(agent: Agent | undefined): RegisteredSurfaceEntry[] {
    const entries: RegisteredSurfaceEntry[] = []
    for (const entry of this.directTools.values()) {
      if (this.isDirectVisibleForAgent(entry.definition.name, agent)) entries.push(entry)
    }
    for (const entry of this.deferredTools.values()) {
      if (this.isDeferredAllowedForAgent(entry.definition.name, agent)) entries.push(entry)
    }
    return entries
  }

  private createSearchToolDefinition(): ToolDefinition {
    return defineTool({
      name: ARKME_TOOL_SEARCH_NAME,
      description:
        'Discover specialized Arkme builtin (arkme_*) and managed OpenAPI MCP (mcp__arkme__*) tools on demand, '
        + 'along with domain-specific safety/workflow guidance (with full pagination) and exact JSON parameter schemas. '
        + 'Call this before using arkme_tool_invoke in any specialized domain.',
      parameters: {
        domain: {
          type: 'string',
          description: `Optional domain filter: ${ARKME_TOOL_DOMAINS.map(d => d.id).join(', ')}.`,
        },
        query: {
          type: 'string',
          description: 'Optional keyword search across tool names, descriptions, and domain keywords (Chinese or English).',
        },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional exact tool names to inspect full parameter schemas for.',
        },
        source: {
          type: 'string',
          enum: ['all', 'builtin', 'mcp'],
          description: 'Filter by tool source (default "all").',
        },
        include_schema: {
          type: 'boolean',
          description: 'Include full JSON parameters schema for matched tools (default true when names is provided, else false).',
        },
        include_guidance: {
          type: 'boolean',
          description: 'Include domain safety/workflow guidance for matched domain(s) (default true when domain is specified or <=2 domains match).',
        },
        offset: {
          type: 'integer',
          description: 'Zero-based pagination offset into matched tools (default 0).',
        },
        limit: {
          type: 'integer',
          description: `Maximum tools returned per page (1-${String(MAX_SEARCH_LIMIT)}, default ${String(DEFAULT_SEARCH_LIMIT)}).`,
        },
        guidance_offset: {
          type: 'integer',
          description: 'Zero-based character offset to continue reading long domain guidance (default 0).',
        },
        guidance_limit: {
          type: 'integer',
          description: `Maximum guidance characters returned per call (1-${String(MAX_GUIDANCE_LIMIT)}, default ${String(DEFAULT_GUIDANCE_LIMIT)}).`,
        },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      execute: async (rawArgs, exec) => {
        const domainFilter = typeof rawArgs.domain === 'string' && rawArgs.domain.trim() !== ''
          ? rawArgs.domain.trim()
          : undefined
        if (domainFilter !== undefined && !isArkmeToolDomainId(domainFilter)) {
          return JSON.stringify({
            error: `unknown domain "${domainFilter}"`,
            availableDomains: ARKME_TOOL_DOMAINS.map(d => ({ id: d.id, title: d.title, summary: d.summary })),
          }, undefined, 2)
        }
        const sourceFilter = rawArgs.source ?? 'all'
        const rawQuery = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : ''
        const queryTokens = tokenizeQuery(rawQuery)
        const exactNames = Array.isArray(rawArgs.names)
          ? rawArgs.names.map(name => name.trim()).filter(name => name !== '')
          : []
        const exactNameSet = new Set(exactNames)
        const offset = Math.max(0, Math.trunc(rawArgs.offset ?? 0))
        const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(rawArgs.limit ?? DEFAULT_SEARCH_LIMIT)))
        const guidanceOffset = Math.max(0, Math.trunc(rawArgs.guidance_offset ?? 0))
        const guidanceLimit = Math.max(
          1,
          Math.min(MAX_GUIDANCE_LIMIT, Math.trunc(rawArgs.guidance_limit ?? DEFAULT_GUIDANCE_LIMIT)),
        )
        const includeSchema = rawArgs.include_schema ?? (exactNameSet.size > 0)

        const scopedEntries = this.visibleEntriesForAgent(exec.agent as Agent | undefined)
        let candidates = scopedEntries
        if (sourceFilter !== 'all') {
          candidates = candidates.filter(entry => entry.source === sourceFilter)
        }
        if (domainFilter !== undefined) {
          candidates = candidates.filter(entry => entry.domain === domainFilter || entry.secondaryDomains.includes(domainFilter))
        }
        if (exactNameSet.size > 0) {
          candidates = candidates.filter(entry => exactNameSet.has(entry.definition.name))
        }

        const rawQueryLower = rawQuery.toLowerCase()
        const scored = candidates
          .map(entry => ({
            entry,
            overlap: this.resolveEffectiveOverlap(entry),
            score: exactNameSet.size > 0
              ? 1000
              : scoreEntryMatch(entry, queryTokens, rawQueryLower, this.resolveEffectiveOverlap(entry) !== undefined),
          }))
          .filter(item => item.score > 0)
          .sort((a, b) => (b.score !== a.score
            ? b.score - a.score
            : a.entry.definition.name.localeCompare(b.entry.definition.name)))

        const pageItems = scored.slice(offset, offset + limit)
        const hasMore = offset + pageItems.length < scored.length
        const matchedDomains = domainFilter !== undefined
          ? [domainFilter]
          : [...new Set(pageItems.map(item => item.entry.domain))]
        const shouldIncludeGuidance = rawArgs.include_guidance
          ?? (domainFilter !== undefined || (matchedDomains.length > 0 && matchedDomains.length <= 2))

        const guidance: Record<string, string> = {}
        const guidanceMeta: Record<string, {
          offset: number
          returnedChars: number
          totalChars: number
          truncated: boolean
          nextOffset?: number
        }> = {}
        if (shouldIncludeGuidance) {
          let usedChars = 0
          for (const domainId of matchedDomains.slice(0, 2)) {
            const fullText = getArkmeDomainGuidance(domainId, this.deferredPrompts)
            if (fullText === '') continue
            const remaining = guidanceLimit - usedChars
            if (remaining <= 0) break
            const start = Math.min(guidanceOffset, fullText.length)
            const slice = fullText.slice(start, start + remaining)
            const nextPos = start + slice.length
            const truncated = nextPos < fullText.length
            guidance[domainId] = truncated
              ? `${slice}\n...[truncated: call ${ARKME_TOOL_SEARCH_NAME}(domain="${domainId}", include_guidance=true, guidance_offset=${String(nextPos)}) to read remaining ${String(fullText.length - nextPos)} chars]`
              : slice
            guidanceMeta[domainId] = {
              offset: start,
              returnedChars: slice.length,
              totalChars: fullText.length,
              truncated,
              ...(truncated ? { nextOffset: nextPos } : {}),
            }
            usedChars += slice.length
          }
        }

        const mcpStatus = sourceFilter !== 'builtin' && this.openApiMcpController !== undefined
          ? this.openApiMcpController.status()
          : undefined

        const visibleDirectCount = scopedEntries.filter(entry => entry.availability === 'direct').length
        const visibleDeferredCount = scopedEntries.length - visibleDirectCount

        const payload = {
          mode: this.mode,
          totalIndexed: scopedEntries.length,
          directCount: visibleDirectCount,
          deferredCount: visibleDeferredCount,
          matchedCount: scored.length,
          offset,
          returnedCount: pageItems.length,
          ...(hasMore ? { hasMore: true, nextOffset: offset + pageItems.length } : {}),
          ...(domainFilter === undefined && rawQuery === '' && exactNameSet.size === 0
            ? { domains: ARKME_TOOL_DOMAINS.map(d => ({ id: d.id, summary: d.summary })) }
            : {}),
          tools: pageItems.map(({ entry, overlap }) => ({
            name: entry.definition.name,
            domain: entry.domain,
            source: entry.source,
            callVia: entry.availability === 'direct' ? 'direct' : ARKME_TOOL_INVOKE_NAME,
            description: includeSchema ? entry.definition.description : summarizeDescription(entry.definition.description),
            ...(overlap === undefined ? {} : {
              overlap: {
                preference: overlap.preference,
                ...(overlap.builtinTool === undefined ? {} : { builtinTool: overlap.builtinTool }),
                note: overlap.note,
              },
            }),
            ...(includeSchema ? { parameters: entry.definition.parameters } : {}),
          })),
          ...(Object.keys(guidance).length > 0 ? { guidance, guidanceMeta } : {}),
          ...(mcpStatus === undefined || mcpStatus.state === 'ready' ? {} : {
            openApiMcp: {
              state: mcpStatus.state,
              retryable: mcpStatus.retryable,
              userAction: mcpStatus.userAction,
            },
          }),
        }
        return JSON.stringify(payload, undefined, 2)
      },
    })
  }

  private createInvokeToolDefinition(): ToolDefinition {
    return {
      name: ARKME_TOOL_INVOKE_NAME,
      description:
        'Execute one deferred Arkme builtin (arkme_*) or managed OpenAPI MCP (mcp__arkme__*) tool discovered via '
        + `${ARKME_TOOL_SEARCH_NAME}. Runs the exact same parameter validation, conversational confirmation, and `
        + 'account-scope execution fence as direct registration. Direct core tools must be called directly by name.',
      parameters: {
        type: 'object',
        properties: {
          tool_name: {
            type: 'string',
            description: `Exact deferred tool name returned by ${ARKME_TOOL_SEARCH_NAME}.`,
          },
          arguments: {
            type: 'object',
            description: 'JSON object of arguments matching the target tool parameter schema (defaults to {}).',
          },
        },
        required: ['tool_name'],
        additionalProperties: false,
      },
      output: PASSTHROUGH_CONTENT_OUTPUT,
      isConcurrencySafe: (rawInput: unknown): boolean => {
        if (rawInput === null || typeof rawInput !== 'object' || Array.isArray(rawInput)) return false
        const toolName = typeof (rawInput as { tool_name?: unknown }).tool_name === 'string'
          ? (rawInput as { tool_name: string }).tool_name.trim()
          : ''
        if (
          toolName === ''
          || ARKME_TOOL_SURFACE_META_TOOLS.has(toolName)
          || this.directTools.has(toolName)
          || isGroupGovernanceWriteTool(toolName)
        ) {
          return false
        }
        const entry = this.deferredTools.get(toolName)
        if (entry === undefined || typeof entry.definition.isConcurrencySafe !== 'function') return false
        const rawArgs = (rawInput as { arguments?: unknown }).arguments
        if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
          return false
        }
        const targetArgs = (rawArgs ?? {}) as Record<string, unknown>
        if (entry.source === 'builtin' && isSupportedJsonSchema(entry.definition.parameters)) {
          try {
            if (validateJsonSchemaValue(entry.definition.parameters, targetArgs, '').length > 0) return false
          } catch {
            return false
          }
        }
        try {
          return entry.definition.isConcurrencySafe(targetArgs) === true
        } catch {
          return false
        }
      },
      execute: async (rawInput: unknown, exec: ToolRunContext): Promise<{ content: ContentBlock[] }> => {
        const input = (rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput))
          ? rawInput as { tool_name?: unknown; arguments?: unknown }
          : {}
        const toolName = typeof input.tool_name === 'string' ? input.tool_name.trim() : ''
        if (toolName === '') {
          throw new ToolArgsError(['tool_name must be a non-empty string'])
        }
        if (ARKME_TOOL_SURFACE_META_TOOLS.has(toolName)) {
          throw new Error(`cannot recursively invoke meta-tool "${toolName}"`)
        }
        if (this.directTools.has(toolName)) {
          throw new Error(`tool "${toolName}" is already registered directly — call "${toolName}" directly instead of ${ARKME_TOOL_INVOKE_NAME}`)
        }

        const entry = this.deferredTools.get(toolName)
        if (entry === undefined) {
          if (toolName.startsWith(MANAGED_MCP_PREFIX) && this.openApiMcpController !== undefined) {
            const status = this.openApiMcpController.status()
            if (status.state !== 'ready') {
              throw new Error(
                `Arkme OpenAPI MCP tool "${toolName}" is unavailable (state=${status.state}, userAction=${status.userAction}). `
                + 'Check arkme_openapi_mcp_status or retry via arkme_openapi_mcp_retry.',
              )
            }
          }
          throw new Error(`unknown deferred Arkme tool "${toolName}" — call ${ARKME_TOOL_SEARCH_NAME} first to discover available tools`)
        }

        if (!this.isDeferredAllowedForAgent(toolName, exec.agent as Agent | undefined)) {
          throw new Error(`tool "${toolName}" is not permitted for the current agent scope`)
        }

        const targetArgs = parseInvokeArguments(input.arguments)
        const def = entry.definition
        // Match DSH ToolRuntime semantics: validate builtin schemas within DSH's supported JSON Schema subset,
        // while leaving MCP tool inputSchemas (which legitimately use full JSON Schema union types such as
        // ["string", "null"] from OpenAPI) to the official MCP client/server contract.
        if (entry.source === 'builtin' && isSupportedJsonSchema(def.parameters)) {
          const violations = validateJsonSchemaValue(def.parameters, targetArgs, '')
          if (violations.length > 0) {
            throw new ToolArgsError(violations)
          }
        }

        if (entry.source === 'mcp' && this.openApiMcpController !== undefined) {
          const guardReason = this.openApiMcpController.guardToolExecution(toolName)
          if (guardReason !== undefined) {
            throw new Error(guardReason)
          }
        }

        const childExec: ToolRunContext = {
          ...exec,
          name: def.name,
          arguments: Object.freeze({ ...targetArgs }),
          signal: exec.signal,
          deferContext: context => exec.deferContext(context),
          concludeTurn: () => exec.concludeTurn(),
        }
        const rawValue = await def.execute(childExec.arguments, childExec)
        const outputViolations = validateJsonSchemaValue(def.output.schema, rawValue, 'value')
        if (outputViolations.length > 0) {
          throw new Error(`tool "${def.name}" returned invalid output: ${outputViolations.join('; ')}`)
        }
        let rendered = def.output.render(childExec.arguments, rawValue as never)
        if (def.projectContent !== undefined) {
          const projected = def.projectContent(childExec, {
            isError: false,
            value: rawValue as never,
            content: rendered,
          })
          if (projected !== undefined) rendered = projected
        }
        if (def.finalizeContent !== undefined) {
          const finalized = def.finalizeContent(childExec, {
            isError: false,
            value: rawValue as never,
            content: rendered,
          })
          if (finalized !== undefined) rendered = finalized
        }
        return { content: rendered }
      },
    }
  }
}
