import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { ARKME_TOOL_INVOKE_NAME } from '../tools/surface/catalog-index.js'
import {
  ManagedOpenApiMcpController,
} from './controller.js'
import { ManagedOpenApiMcpExecutionSupersededError } from './types.js'

const fencedExecutions = new WeakSet<object>()

export function resolveManagedMcpToolName(name: string, args: unknown): string {
  if (name === ARKME_TOOL_INVOKE_NAME && args !== null && typeof args === 'object' && !Array.isArray(args)) {
    const target = (args as { tool_name?: unknown }).tool_name
    if (typeof target === 'string' && target.trim() !== '') {
      return target.trim()
    }
  }
  return name
}

export function isManagedMcpExecutionFenced(execution: object): boolean {
  return fencedExecutions.has(execution)
}

export function markManagedMcpExecutionFenced(execution: object): void {
  fencedExecutions.add(execution)
}

/** Binds the controller's account fence to DSH's public around-dispatch seam (covers both legacy direct and compact invoke). */
export function registerManagedOpenApiMcpExecutionFence(
  ctx: Context,
  controller: Pick<ManagedOpenApiMcpController, 'executeManagedTool'>,
): () => boolean {
  return ctx.on('tools/execute', async (execution, next): Promise<ToolExecutionResult> => {
    const targetName = resolveManagedMcpToolName(execution.name, execution.arguments)
    const upstream = execution.signal
    markManagedMcpExecutionFenced(execution)
    try {
      return await controller.executeManagedTool(
        targetName,
        upstream,
        async signal => {
          execution.signal = signal
          try { return await next() } finally { execution.signal = upstream }
        },
      )
    } catch (error) {
      if (!(error instanceof ManagedOpenApiMcpExecutionSupersededError)) throw error
      return supersededResult(error)
    }
  })
}

export function supersededResult(error: ManagedOpenApiMcpExecutionSupersededError): ToolExecutionResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${error.message}` }],
    error: {
      message: error.message,
      info: { name: error.name, code: 'ARKME_MCP_LIFECYCLE_CHANGED' },
    },
  }
}
