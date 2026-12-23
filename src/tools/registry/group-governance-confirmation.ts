import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { assertSupportedJsonSchema, ToolArgsError, validateJsonSchemaValue, type ToolDefinition, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { ArkmeConversationalConfirmation, type ArkmeConversationalConfirmationRequired } from '../shared/conversational-confirmation.js'

const WITHDRAW = 'mcp__arkme__withdraw_group_messages'
const REMOVE = 'mcp__arkme__remove_group_members'
const RESTRICT = 'mcp__arkme__set_group_join_restrictions'
const writes = new Set([WITHDRAW, REMOVE, RESTRICT])
const handledGroupGovernanceExecutions = new WeakSet<object>()

export interface GroupGovernancePresentation {
  currentAccount(): Promise<number | undefined>
  withGroupMemberInvalidation<T>(groups: string[], execute: () => Promise<T>): Promise<T>
}

export function isGroupGovernanceWriteTool(name: string): boolean {
  return writes.has(name)
}

export function isGroupGovernanceExecutionHandled(execution: object): boolean {
  return handledGroupGovernanceExecutions.has(execution)
}

export function markGroupGovernanceExecutionHandled(execution: object): void {
  handledGroupGovernanceExecutions.add(execution)
}

export function groupGovernanceConfirmationRequiredResult(
  payload: ArkmeConversationalConfirmationRequired,
): ToolExecutionResult {
  const text = JSON.stringify(payload)
  // This is a local non-execution, not an owner result. MCP success values
  // must keep the server's output schema; never forge a successful empty batch.
  return {
    isError: true,
    content: [{ type: 'text', text }],
    error: { message: text, info: { name: 'ArkmeConfirmationRequired', code: 'ARKME_CONFIRMATION_REQUIRED' } },
  }
}

function validateGroupGovernanceArguments(schema: Record<string, unknown>, args: unknown): void {
  let supported = true
  try {
    assertSupportedJsonSchema(schema)
  } catch {
    supported = false
  }
  if (supported) {
    const violations = validateJsonSchemaValue(schema, args, '')
    if (violations.length > 0) throw new ToolArgsError(violations)
    return
  }
  // Fallback structural check when an upstream MCP schema uses extended JSON Schema vocabulary (e.g. union types).
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new ToolArgsError(['arguments must be an object'])
  }
  const items = (args as { items?: unknown }).items
  if (!Array.isArray(items)) {
    throw new ToolArgsError(['missing required property "items"'])
  }
}

/**
 * Single authoritative conversational confirmation + account binding + group-member cache invalidation
 * wrapper shared by legacy direct MCP dispatch (`tools/execute`) and compact deferred `arkme_tool_invoke`.
 */
export async function executeGroupGovernanceConfirmed<T>(input: {
  name: string
  definition: ToolDefinition
  arguments: unknown
  agent: Agent | undefined
  callId: CallId
  rootCallId: CallId
  conversation: ArkmeConversationalConfirmation
  presentation?: GroupGovernancePresentation | undefined
  execute: () => Promise<T>
}): Promise<ArkmeConversationalConfirmationRequired | T> {
  validateGroupGovernanceArguments(input.definition.parameters, input.arguments)
  if (input.agent === undefined) throw new Error('群治理操作必须在一个真实 DSH Agent 会话中确认')
  const account = await input.presentation?.currentAccount()
  if (input.presentation !== undefined && account === undefined) throw new Error('群治理操作需要当前登录账号')
  return await input.conversation.prepareOrExecute({
    agent: input.agent,
    callId: input.callId,
    rootCallId: input.rootCallId,
    operationKey: input.name,
    arguments: { account, input: input.arguments },
    question: groupGovernanceQuestion(input.name, input.arguments),
    execute: () => input.name === REMOVE && input.presentation !== undefined
      ? input.presentation.withGroupMemberInvalidation(
          [...new Set((input.arguments as { items: { chat_session_uid: string }[] }).items.map(item => item.chat_session_uid))],
          input.execute,
        )
      : input.execute(),
  })
}

/** Keep the existing conversational safeguard around legacy direct official MCP dispatch, without copying tools. */
export function registerGroupGovernanceConfirmation(
  ctx: Context,
  conversation: ArkmeConversationalConfirmation,
  presentation?: GroupGovernancePresentation,
): void {
  ctx.on('tools/execute', async (execution, next): Promise<ToolExecutionResult> => {
    if (!writes.has(execution.name)) return await next()
    const definition = ctx.tools.get(execution.name)
    if (definition === undefined) return await next()
    markGroupGovernanceExecutionHandled(execution)
    const result = await executeGroupGovernanceConfirmed({
      name: execution.name,
      definition,
      arguments: execution.arguments,
      agent: execution.agent as Agent | undefined,
      callId: execution.callId,
      rootCallId: execution.rootCallId,
      conversation,
      presentation,
      execute: next,
    })
    if (result !== null && typeof result === 'object' && 'isError' in result) return result as ToolExecutionResult
    return groupGovernanceConfirmationRequiredResult(result as ArkmeConversationalConfirmationRequired)
  })
}

function groupGovernanceQuestion(name: string, args: unknown): string {
  const items = (args as { items: Record<string, unknown>[] }).items
  if (name === WITHDRAW) return `是否确认撤回已选定的 ${items.length} 条群消息？撤回后群成员将无法再查看这些消息。`
  if (name === REMOVE) {
    const restricted = items.filter(item => item.prevent_rejoin === true).length
    return `是否确认执行 ${items.length} 项群成员移出？其中 ${restricted} 项同时禁止再次加入；其他项保留原有入群限制。`
  }
  const restricted = items.filter(item => item.restricted === true).length
  return `是否确认设置这 ${items.length} 项群入群限制：禁止 ${restricted} 项、解除 ${items.length - restricted} 项？此操作不移出成员，也不自动邀请入群。`
}
