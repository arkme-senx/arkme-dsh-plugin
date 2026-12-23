import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ToolSchema } from '@deepseek-ai/dsh-llm'
import {
  assertSupportedJsonSchema,
  defineTool,
  renderToolsSdk,
  renderToolsSdkPy,
  ToolArgsError,
  validateJsonSchemaValue,
  type ToolDefinition,
  type ToolExecutionResult,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import { ARKO_IDENTITY_SECTION } from '../../arko-identity.js'
import { ARKO_MEMORY_SECTION } from '../../arko-memory-context.js'
import { MODEL_HUB_CAPABILITIES_SECTION } from '../../model-hub-tools.js'
import type { ManagedOpenApiMcpController } from '../../openapi-mcp/controller.js'
import type { ArkmeToolProfile } from '../contract/module.js'
import { ARKME_EXTENSION_AUTHORING_PREFLIGHT_PROMPT } from '../extensions/index.js'
import { ARKME_MINIAPP_AUTHORING_PROMPT } from '../miniapps/index.js'
import { TEXT_OUTPUT } from '../shared/output.js'
import {
  ARKME_COMPACT_DIRECT_TOOLS,
  ARKME_TOOL_DOMAINS,
  ARKME_TOOL_INVOKE_NAME,
  ARKME_TOOL_SEARCH_NAME,
  ARKME_TOOL_SURFACE_META_TOOLS,
  buildCompactAllowlistedToolPrompt,
  buildCompactDisabledMcpPrompt,
  buildCompactSubagentToolPrompt,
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
const DEFERRED_PROMPT_SECTION_NAMES: ReadonlySet<string> = new Set([
  'tool:arkme-miniapp-authoring',
  'tool:arkme-extension-authoring',
])
const ARKME_TOOL_PROMPT_SECTION_NAMES: ReadonlySet<string> = new Set([
  'tool:arkme',
  'tool:arkme-conversational-confirmation',
  'tool:arkme-openapi-mcp-compact',
  'tool:arkme-miniapp-authoring',
  'tool:arkme-extension-authoring',
  MODEL_HUB_CAPABILITIES_SECTION,
])
const ARKME_NON_ARKME_SUBAGENT_PRUNED_SECTIONS: ReadonlySet<string> = new Set([
  ...ARKME_TOOL_PROMPT_SECTION_NAMES,
  ARKO_IDENTITY_SECTION,
  ARKO_MEMORY_SECTION,
])
const GROUP_GOVERNANCE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'mcp__arkme__withdraw_group_messages',
  'mcp__arkme__remove_group_members',
  'mcp__arkme__set_group_join_restrictions',
])

/**
 * Public DSH subagent scope detector using only durable SessionHeader fields
 * (`origin === 'subagent'` or `delegationDepth > 0`).
 */
export function isArkmeSubagentScope(scope: unknown): boolean {
  if (scope === undefined || scope === null || typeof scope !== 'object') return false
  const header = (scope as { session?: { header?: { origin?: unknown; delegationDepth?: unknown } } }).session?.header
  if (header === undefined || header === null || typeof header !== 'object') return false
  return header.origin === 'subagent'
    || (typeof header.delegationDepth === 'number' && Number.isFinite(header.delegationDepth) && header.delegationDepth > 0)
}

export interface ArkmeToolSurfaceOptions {
  readonly ctx: Context
  readonly mode: ArkmeToolSurfaceMode
  readonly profile: ArkmeToolProfile
  readonly openApiMcpEnabled?: boolean | undefined
  readonly openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status'> | undefined
}

interface CatalogEntry {
  readonly schema: ToolSchema
  readonly source: 'builtin' | 'mcp'
  readonly domain: ArkmeToolDomainId
  readonly secondaryDomains: readonly ArkmeToolDomainId[]
  readonly availability: 'direct' | 'invoke'
  readonly overlap?: ArkmeMcpOverlapInfo | undefined
}

export function isArkmeManagedToolName(name: string): boolean {
  return name.startsWith('arkme_') || name.startsWith(MANAGED_MCP_PREFIX)
}

function isSupportedJsonSchema(schema: Record<string, unknown>): boolean {
  try {
    assertSupportedJsonSchema(schema)
    return true
  } catch {
    return false
  }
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
  entry: CatalogEntry,
  tokens: readonly string[],
  rawQueryLower: string,
): number {
  if (tokens.length === 0) return 1
  const nameLower = entry.schema.name.toLowerCase()
  const descLower = entry.schema.description.toLowerCase()
  const domainMeta = getArkmeDomainMetadata(entry.domain)
  const secondaryKeywords = entry.secondaryDomains.flatMap(id => getArkmeDomainMetadata(id)?.keywords ?? [])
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
  else if (entry.overlap?.preference === 'prefer_builtin') score -= 12
  return score
}

function parseInvokeArguments(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolArgsError(['arguments must be a JSON object'])
  }
  return raw as Record<string, unknown>
}

/**
 * Single Host owner for Arkme's model-facing tool surface (`compact` vs `legacy`).
 *
 * Architectural principle — separation of visibility from execution/scope registration:
 * - ALL builtin Arkme tools, dynamic extensions, MiniApp tools, model-hub tools, and official
 *   `@deepseek-ai/dsh-mcp-client` (`mcp__arkme__*`) tools remain natively registered on DSH's
 *   `ctx.tools` registry. Thus Cordis fiber lifecycles, `tools.restrict()`, parent-child scope
 *   inheritance, persisted subagent `toolFilter` cold-resume, `tools/pre-execute`, `tools.guard`,
 *   outer MCP execution fence, group-governance confirmation, `projectContent`, `finalizeContent`,
 *   and PTC canonical values all execute through ONE unmodified native DSH pipeline.
 * - In `compact` mode, this owner mounts two stable meta-tools (`arkme_tools_search` and
 *   `arkme_tool_invoke`) and registers a single DSH `system-prompt/assemble` waterfall that
 *   projects the model-facing `tools[]` (and PTC `tools:sdk`) down to the fixed ~20 core direct
 *   tools + 2 meta-tools + non-Arkme tools, keeping the tool prefix immutable for KV Cache stability
 *   even as 139 MCP tools hot-connect or disconnect mid-session.
 * - When a scoped subagent restricts away `arkme_tool_invoke` (e.g. legacy persisted `allow` filter
 *   naming specific Arkme tools), `system-prompt/assemble` automatically leaves its exact allowlisted
 *   tools visible on the wire so cold-resume remains 100% compatible.
 */
export class ArkmeToolSurface {
  readonly mode: ArkmeToolSurfaceMode
  readonly profile: ArkmeToolProfile
  private readonly openApiMcpEnabled: boolean
  private readonly ctx: Context
  private openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status'> | undefined
  private mounted = false

  constructor(options: ArkmeToolSurfaceOptions) {
    this.ctx = options.ctx
    this.mode = options.mode
    this.profile = options.profile
    this.openApiMcpEnabled = options.openApiMcpEnabled === true
    this.openApiMcpController = options.openApiMcpController
  }

  attachOpenApiMcpController(controller: Pick<ManagedOpenApiMcpController, 'status'>): void {
    this.openApiMcpController = controller
  }

  /** Whether a registered tool name is hidden from the compact wire surface and invoked via `arkme_tool_invoke`. */
  isDeferredToolName(name: string, scope?: Agent): boolean {
    if (this.mode !== 'compact') return false
    if (!isArkmeManagedToolName(name)) return false
    if (ARKME_TOOL_SURFACE_META_TOOLS.has(name)) return false
    if (isArkmeSubagentScope(scope)) return true
    if (ARKME_COMPACT_DIRECT_TOOLS.has(name)) return false
    return true
  }

  /** Whether compact meta-tools & prompt projection should activate for the current config. */
  isCompactActive(): boolean {
    if (this.mode !== 'compact') return false
    return this.profile !== 'disabled' || this.openApiMcpEnabled
  }

  /** Mount `arkme_tools_search`, `arkme_tool_invoke`, result passthrough, and `system-prompt/assemble` projection. */
  mount(): void {
    if (!this.isCompactActive() || this.mounted) return
    this.mounted = true

    const projectedContents = new WeakMap<object, ContentBlock[]>()
    const propagatedErrors = new Map<symbol, ToolExecutionResult>()
    const disposers: Array<() => void> = []

    disposers.push(this.ctx.tools.register(this.createSearchToolDefinition()))
    disposers.push(this.ctx.tools.register(this.createInvokeToolDefinition(projectedContents, propagatedErrors)))

    if (this.profile === 'disabled' && typeof this.ctx.systemPrompt?.section === 'function') {
      const disposePrompt = this.ctx.systemPrompt.section({
        name: 'tool:arkme-openapi-mcp-compact',
        order: 116,
        text: () => buildCompactDisabledMcpPrompt(),
      })
      if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
    }

    if (typeof this.ctx.on === 'function') {
      // Preserve exact inner ToolExecutionResult (incl. structured error.info.code such as
      // ARKME_CONFIRMATION_REQUIRED, ARKME_MCP_LIFECYCLE_CHANGED, UNKNOWN_TOOL) on invoke failure.
      const disposeErrorPassthrough = this.ctx.on('tools/execute', async (execution, next): Promise<ToolExecutionResult> => {
        if (execution.name !== ARKME_TOOL_INVOKE_NAME) return await next()
        const result = await next()
        const propagated = propagatedErrors.get(execution.token)
        if (propagated !== undefined) {
          propagatedErrors.delete(execution.token)
          return propagated
        }
        return result
      })
      disposers.push(() => { disposeErrorPassthrough() })

      // Official DSH prompt/tool-schema assembly waterfall: compact model-facing tools[], prune unused
      // Arkme sections in non-Arkme/scoped subagents, and keep native ToolRuntime scoping & KV Cache intact.
      const disposeAssemble = this.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembled = await next()
        const scope = context.scope as Agent | undefined
        const subagent = isArkmeSubagentScope(scope)
        const scopedSchemas = this.ctx.tools.schemas(scope)
        const scopedToolNames = new Set(scopedSchemas.map(schema => schema.name))
        const hasAnyArkmeTool = scopedSchemas.some(schema => isArkmeManagedToolName(schema.name))

        // Branch A: Scope has ZERO Arkme tools (e.g. non-Arkme delegated coding/research subagent).
        // Prune Arkme tool/confirmation/model-hub prompt sections (plus identity/memory on subagents).
        if (!hasAnyArkmeTool) {
          const prunedSet = subagent ? ARKME_NON_ARKME_SUBAGENT_PRUNED_SECTIONS : ARKME_TOOL_PROMPT_SECTION_NAMES
          const prunedSections = assembled.sections.filter(section => !prunedSet.has(section.name))
          return prunedSections.length === assembled.sections.length
            ? assembled
            : { ...assembled, sections: prunedSections }
        }

        // Branch B: Compact discovery requires BOTH arkme_tools_search AND arkme_tool_invoke in scope.
        // If either meta-tool is restricted away (e.g. explicit allowlisted subagent), keep every
        // allowlisted Arkme tool visible on the wire, rewrite tool:arkme to direct-only allowlist guidance
        // (never mentioning unavailable meta-tools), and prune unrelated long authoring sections.
        const canUseCompactDiscovery = scopedToolNames.has(ARKME_TOOL_SEARCH_NAME)
          && scopedToolNames.has(ARKME_TOOL_INVOKE_NAME)
        if (!canUseCompactDiscovery) {
          const scopedArkmeToolNames = scopedSchemas
            .filter(schema => isArkmeManagedToolName(schema.name))
            .map(schema => schema.name)
            .sort()
          const hasMiniapp = scopedArkmeToolNames.some(name => name.startsWith('arkme_miniapp_'))
          const hasExtension = scopedArkmeToolNames.some(name => name.startsWith('arkme_extension_'))
          const hasModelHub = scopedArkmeToolNames.some(name => classifyArkmeToolDomain(name) === 'model_hub')
          const allowlistedPrompt = buildCompactAllowlistedToolPrompt(scopedArkmeToolNames)
          const filteredSections = assembled.sections
            .filter(section => {
              if (section.name === 'tool:arkme-openapi-mcp-compact') return false
              if (section.name === 'tool:arkme-miniapp-authoring' && !hasMiniapp) return false
              if (section.name === 'tool:arkme-extension-authoring' && !hasExtension) return false
              if (section.name === MODEL_HUB_CAPABILITIES_SECTION && !hasModelHub) return false
              return true
            })
            .map(section => (section.name === 'tool:arkme' ? { ...section, text: allowlistedPrompt } : section))
          return { ...assembled, sections: filteredSections }
        }

        // Branch C: Compact projection (top-level keeps ~20 core direct + 2 meta; delegated subagents keep
        // only the 2 meta-tools on the wire and discover/invoke any authorized Arkme tool on demand).
        const compactTools = assembled.tools.filter(tool => !this.isDeferredToolName(tool.name, scope))
        const ptcRuntime = this.ctx.get('ptcRuntime') as {
          language?: string
          programFormat?: 'function-body' | 'repl'
        } | undefined
        const compactSections = assembled.sections
          .filter(section => {
            if (DEFERRED_PROMPT_SECTION_NAMES.has(section.name)) return false
            if (subagent && section.name === MODEL_HUB_CAPABILITIES_SECTION) return false
            return true
          })
          .map(section => {
            if (subagent && section.name === 'tool:arkme') {
              return { ...section, text: buildCompactSubagentToolPrompt() }
            }
            if (section.name !== 'tools:sdk') {
              return section
            }
            // Preserve DSH's native-presentation empty tools:sdk semantics (never inject PTC SDK into native scopes).
            if (section.text.trim() === '') {
              return section
            }
            // Build compact SDK schemas purely via public ToolRuntime methods (`schemas` + `get`), never touching private fields.
            const compactSdk = scopedSchemas
              .filter(schema => schema.name !== 'run_code' && !this.isDeferredToolName(schema.name, scope))
              .flatMap(schema => {
                const def = this.ctx.tools.get(schema.name, scope)
                return def === undefined ? [] : [{ ...schema, output: structuredClone(def.output.schema) }]
              })
            const renderedSdk = ptcRuntime?.language === 'python'
              ? renderToolsSdkPy(compactSdk)
              : renderToolsSdk(compactSdk, ptcRuntime?.programFormat ?? 'function-body')
            return { ...section, text: renderedSdk }
          })

        return {
          ...assembled,
          sections: compactSections,
          tools: compactTools,
        }
      })
      disposers.push(() => { disposeAssemble() })
    }

    const cleanup = () => {
      this.mounted = false
      propagatedErrors.clear()
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch { /* Teardown isolation. */ }
      }
    }
    if (typeof this.ctx.effect === 'function') {
      this.ctx.effect(() => cleanup, 'dsh-arkme: compact tool-surface owner')
    }
  }

  private resolveDomainGuidanceText(
    domainId: ArkmeToolDomainId,
    visibleEntries: readonly CatalogEntry[],
  ): string {
    const extras: string[] = []
    if (domainId === 'miniapps' && visibleEntries.some(e => e.domain === 'miniapps' && e.source === 'builtin')) {
      extras.push(ARKME_MINIAPP_AUTHORING_PROMPT)
    } else if (domainId === 'extensions' && visibleEntries.some(e => e.domain === 'extensions' && e.source === 'builtin')) {
      extras.push(ARKME_EXTENSION_AUTHORING_PREFLIGHT_PROMPT)
    }
    const base = getArkmeDomainGuidance(domainId)
    return [base, ...extras].filter(text => text.trim() !== '').join('\n\n')
  }

  private buildScopedCatalog(agent: Agent | undefined): CatalogEntry[] {
    const visibleSchemas = this.ctx.tools.schemas(agent)
    const visibleNames = new Set(visibleSchemas.map(schema => schema.name))
    const canInvokeDeferred = visibleNames.has(ARKME_TOOL_INVOKE_NAME) && visibleNames.has(ARKME_TOOL_SEARCH_NAME)

    const entries: CatalogEntry[] = []
    for (const schema of visibleSchemas) {
      if (!isArkmeManagedToolName(schema.name) || ARKME_TOOL_SURFACE_META_TOOLS.has(schema.name)) {
        continue
      }
      const source: 'builtin' | 'mcp' = schema.name.startsWith(MANAGED_MCP_PREFIX) ? 'mcp' : 'builtin'
      const domain = classifyArkmeToolDomain(schema.name)
      const secondaryDomains = classifyArkmeToolSecondaryDomains(schema.name)
      const rawOverlap = source === 'mcp' ? resolveArkmeMcpOverlap(schema.name) : undefined
      const overlap = rawOverlap !== undefined && (rawOverlap.builtinTool === undefined || visibleNames.has(rawOverlap.builtinTool))
        ? rawOverlap
        : undefined
      const availability: 'direct' | 'invoke' = canInvokeDeferred && this.isDeferredToolName(schema.name, agent)
        ? 'invoke'
        : 'direct'
      entries.push({ schema, source, domain, secondaryDomains, availability, overlap })
    }
    return entries
  }

  private createSearchToolDefinition(): ToolDefinition {
    return defineTool({
      name: ARKME_TOOL_SEARCH_NAME,
      description:
        'Discover specialized Arkme builtin (arkme_*) and managed OpenAPI MCP (mcp__arkme__*) tools available in the '
        + 'current agent scope, along with domain-specific safety/workflow guidance (with full pagination) and exact JSON '
        + 'parameter schemas. Call this before using arkme_tool_invoke in any specialized domain.',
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
        include_redundant: {
          type: 'boolean',
          description: 'Include MCP tools that are redundant with an already-visible builtin arkme_* tool (default false for source="all"; automatically true when source="mcp" or names is provided).',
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
        const includeRedundant = rawArgs.include_redundant === true
          || sourceFilter === 'mcp'
          || exactNameSet.size > 0

        const scopedEntries = this.buildScopedCatalog(exec.agent as Agent | undefined)
        let candidates = scopedEntries
        if (sourceFilter !== 'all') {
          candidates = candidates.filter(entry => entry.source === sourceFilter)
        }
        if (domainFilter !== undefined) {
          candidates = candidates.filter(entry => entry.domain === domainFilter || entry.secondaryDomains.includes(domainFilter))
        }
        if (exactNameSet.size > 0) {
          candidates = candidates.filter(entry => exactNameSet.has(entry.schema.name))
        }
        const rawQueryLower = rawQuery.toLowerCase()
        const allScored = candidates
          .map(entry => ({
            entry,
            score: exactNameSet.size > 0 ? 1000 : scoreEntryMatch(entry, queryTokens, rawQueryLower),
          }))
          .filter(item => item.score > 0)

        let omittedRedundantMcpCount = 0
        let scored = allScored
        if (!includeRedundant) {
          // Only omit a strictly 1:1 `prefer_builtin` MCP tool when its exact builtin replacement
          // is ALSO present in the current matched result set (never drop both MCP and builtin!).
          const matchedBuiltinNames = new Set(
            allScored
              .filter(item => item.entry.source === 'builtin')
              .map(item => item.entry.schema.name),
          )
          const deduplicated: typeof allScored = []
          for (const item of allScored) {
            const { entry } = item
            const exactQueryHit = rawQueryLower !== '' && (
              entry.schema.name.toLowerCase() === rawQueryLower
              || (entry.source === 'mcp' && entry.schema.name.slice(MANAGED_MCP_PREFIX.length).toLowerCase() === rawQueryLower)
            )
            if (
              !exactQueryHit
              && entry.source === 'mcp'
              && entry.overlap?.preference === 'prefer_builtin'
              && entry.overlap.builtinTool !== undefined
              && matchedBuiltinNames.has(entry.overlap.builtinTool)
            ) {
              omittedRedundantMcpCount += 1
              continue
            }
            deduplicated.push(item)
          }
          scored = deduplicated
        }

        scored = scored.sort((a, b) => (b.score !== a.score
          ? b.score - a.score
          : a.entry.schema.name.localeCompare(b.entry.schema.name)))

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
            const fullText = this.resolveDomainGuidanceText(domainId, scopedEntries)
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

        const directCount = scopedEntries.filter(entry => entry.availability === 'direct').length
        const deferredCount = scopedEntries.length - directCount

        const payload = {
          mode: this.mode,
          totalIndexed: scopedEntries.length,
          directCount,
          deferredCount,
          matchedCount: scored.length,
          offset,
          returnedCount: pageItems.length,
          ...(omittedRedundantMcpCount > 0 ? { omittedRedundantMcpCount } : {}),
          ...(hasMore ? { hasMore: true, nextOffset: offset + pageItems.length } : {}),
          ...(domainFilter === undefined && rawQuery === '' && exactNameSet.size === 0
            ? { domains: ARKME_TOOL_DOMAINS.map(d => ({ id: d.id, summary: d.summary })) }
            : {}),
          tools: pageItems.map(({ entry }) => ({
            name: entry.schema.name,
            domain: entry.domain,
            source: entry.source,
            callVia: entry.availability === 'direct' ? 'direct' : ARKME_TOOL_INVOKE_NAME,
            description: includeSchema ? entry.schema.description : summarizeDescription(entry.schema.description),
            ...(entry.overlap === undefined ? {} : {
              overlap: {
                preference: entry.overlap.preference,
                ...(entry.overlap.builtinTool === undefined ? {} : { builtinTool: entry.overlap.builtinTool }),
                note: entry.overlap.note,
              },
            }),
            ...(includeSchema ? { parameters: entry.schema.parameters } : {}),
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

  private createInvokeToolDefinition(
    projectedContents: WeakMap<object, ContentBlock[]>,
    propagatedErrors: Map<symbol, ToolExecutionResult>,
  ): ToolDefinition {
    return {
      name: ARKME_TOOL_INVOKE_NAME,
      description:
        'Execute one deferred Arkme builtin (arkme_*) or managed OpenAPI MCP (mcp__arkme__*) tool discovered via '
        + `${ARKME_TOOL_SEARCH_NAME}. Dispatches directly through DSH ToolRuntime with identical agent scope, `
        + 'pre/post policies, conversational confirmation, group-governance confirmation, and OpenAPI MCP account '
        + `execution fence. Always follow the callVia field returned by ${ARKME_TOOL_SEARCH_NAME}: call tools marked `
        + `callVia="direct" directly by name, and call tools marked callVia="${ARKME_TOOL_INVOKE_NAME}" via this tool.`,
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
      // Any lossless JSON value: preserves target tool's original canonical `value` for PTC callers while
      // `projectContent` delivers the exact target `content` blocks for Native callers.
      output: {
        schema: {},
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
      },
      isConcurrencySafe: (rawInput: unknown): boolean => {
        if (rawInput === null || typeof rawInput !== 'object' || Array.isArray(rawInput)) return false
        const toolName = typeof (rawInput as { tool_name?: unknown }).tool_name === 'string'
          ? (rawInput as { tool_name: string }).tool_name.trim()
          : ''
        if (
          !isArkmeManagedToolName(toolName)
          || ARKME_TOOL_SURFACE_META_TOOLS.has(toolName)
          || GROUP_GOVERNANCE_WRITE_TOOLS.has(toolName)
        ) {
          return false
        }
        const targetDef = this.ctx.tools.get(toolName)
        if (targetDef === undefined || typeof targetDef.isConcurrencySafe !== 'function') return false
        const rawArgs = (rawInput as { arguments?: unknown }).arguments
        if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
          return false
        }
        const targetArgs = (rawArgs ?? {}) as Record<string, unknown>
        if (!toolName.startsWith(MANAGED_MCP_PREFIX) && isSupportedJsonSchema(targetDef.parameters)) {
          try {
            if (validateJsonSchemaValue(targetDef.parameters, targetArgs, '').length > 0) return false
          } catch {
            return false
          }
        }
        try {
          return targetDef.isConcurrencySafe(targetArgs) === true
        } catch {
          return false
        }
      },
      projectContent: (exec, result) => {
        const blocks = projectedContents.get(exec)
        if (blocks === undefined) return undefined
        projectedContents.delete(exec)
        if (result.isError) return undefined
        return blocks
      },
      execute: async (rawInput: unknown, exec: ToolRunContext): Promise<unknown> => {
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
        if (!isArkmeManagedToolName(toolName)) {
          throw new Error(`"${toolName}" is not an Arkme tool — call host tools directly`)
        }
        const agent = exec.agent as Agent | undefined
        if (!this.isDeferredToolName(toolName, agent)) {
          throw new Error(`tool "${toolName}" is already registered directly — call "${toolName}" directly instead of ${ARKME_TOOL_INVOKE_NAME}`)
        }
        if (
          toolName.startsWith(MANAGED_MCP_PREFIX)
          && this.ctx.tools.get(toolName, agent) === undefined
          && this.openApiMcpController !== undefined
        ) {
          const status = this.openApiMcpController.status()
          if (status.state !== 'ready') {
            throw new Error(
              `Arkme OpenAPI MCP tool "${toolName}" is unavailable (state=${status.state}, userAction=${status.userAction}). `
              + 'Check arkme_openapi_mcp_status or retry via arkme_openapi_mcp_retry.',
            )
          }
        }

        const targetArgs = parseInvokeArguments(input.arguments)
        // Dispatch natively through DSH ToolRuntime so agent scope, tools.restrict, parent-child inheritance,
        // pre/post policies, guards, MCP execution fence, group-governance confirmation, OpenAPI union schemas,
        // projectContent, finalizeContent, and canonical value all follow one authoritative pipeline!
        const inner = await this.ctx.tools.execute({
          callId: exec.callId,
          rootCallId: exec.rootCallId,
          name: toolName,
          arguments: targetArgs,
          ...(agent === undefined ? {} : { agent }),
          parent: exec.token,
          signal: exec.signal,
        })

        if (inner.isError) {
          propagatedErrors.set(exec.token, inner)
          return null
        }

        const innerHasImageContent = inner.content.some(block => block.type === 'image')
        for (const extraContext of inner.additionalContexts ?? []) {
          // For direct Native tool invocations (`exec.parent === undefined`), `projectedContents` already
          // delivers `inner.content` (including image blocks) in the tool result; skip redundant image-bearing
          // deferred contexts emitted for nested PTC callers, while preserving non-image contexts and PTC images!
          if (
            exec.parent === undefined
            && innerHasImageContent
            && extraContext.content.some(block => block.type === 'image')
          ) {
            continue
          }
          exec.deferContext(extraContext)
        }
        if (inner.concludesTurn) {
          exec.concludeTurn()
        }
        projectedContents.set(exec, [...inner.content])
        return inner.value
      },
    }
  }
}
