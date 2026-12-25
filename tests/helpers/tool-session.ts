import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId as CallId, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { vi } from 'vitest'

/** Append-only session fixtures use the same increasing sequence as Session.append. */
export function sessionEvents(initial: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  Object.defineProperty(events, 'push', { value: (...items: Array<Record<string, unknown>>) => {
    for (const item of items) Array.prototype.push.call(events, { ...item, seq: events.length })
    return events.length
  } })
  events.push(...initial)
  return events
}

export function appendToolResult(events: Array<Record<string, unknown>>, callId: string, value: unknown): void {
  events.push({ seq: events.length, type: 'tool/result', data: { turn: 1, step: 1,
    message: createToolResultMessage({ callId: CallId(callId), content: [{ type: 'text', text: JSON.stringify(value) }], isError: false }),
  } })
}

/** ToolRuntime does not own the Agent loop's durable tool-result publication. */
export function recordToolResults(ctx: Context): void {
  const execute = ctx.tools.execute.bind(ctx.tools)
  vi.spyOn(ctx.tools, 'execute').mockImplementation(async input => {
    const result = await execute(input)
    if (input.agent?.session !== undefined) {
      const events = input.agent.session.events as unknown as Array<Record<string, unknown>>
      events.push({ seq: events.length, type: 'tool/result', data: { turn: 1, step: 1,
        message: createToolResultMessage({ callId: input.rootCallId ?? input.callId, content: result.content, isError: result.isError }),
      } })
    }
    return result
  })
}

export function recordDefinitionResults<T extends ToolDefinition>(definition: T): T {
  return { ...definition, async execute(args, exec) {
    const result = await definition.execute(args, { ...exec, rootCallId: exec.rootCallId ?? exec.callId })
    if (exec.agent?.session !== undefined) {
      appendToolResult(exec.agent.session.events as unknown as Array<Record<string, unknown>>, exec.rootCallId ?? exec.callId, result)
    }
    return result
  } }
}

export function extractConfirmationQuestionFromResult(
  result: { content?: readonly unknown[]; value?: unknown } | string,
): string {
  const texts: string[] = []
  if (typeof result === 'string') {
    texts.push(result)
  } else {
    if (typeof result.value === 'string') texts.push(result.value)
    if (Array.isArray(result.content)) {
      for (const block of result.content) {
        if (block && typeof block === 'object' && 'text' in block && typeof (block as { text?: unknown }).text === 'string') {
          texts.push((block as { text: string }).text)
        }
      }
    }
  }
  for (const text of texts) {
    try {
      let parsed: unknown = JSON.parse(text)
      if (typeof parsed === 'string') parsed = JSON.parse(parsed)
      if (parsed && typeof parsed === 'object' && typeof (parsed as { question?: unknown }).question === 'string'
        && (parsed as { question: string }).question.trim() !== '') {
        return (parsed as { question: string }).question
      }
    } catch { /* fall through to regex extraction for wrapped or double-encoded tool results */ }
    const match = /"question"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
      ?? /\\"question\\"\s*:\s*\\"((?:[^\\"]|\\\\.)*)\\"/.exec(text)
    if (match) {
      try { return JSON.parse(`"${match[1]!.replace(/\\\\/g, '\\').replace(/\\"/g, '"')}"`) as string } catch { return match[1]! }
    }
  }
  return ''
}

export function appendAssistantQuestion(
  target: Array<Record<string, unknown>> | {
    append(type: string, data: unknown, options?: unknown): unknown
    snapshotEvents(): readonly { type: string; data: unknown }[]
  },
  resultOrText?: { content?: readonly unknown[]; value?: unknown } | string,
): void {
  let question = ''
  if (resultOrText !== undefined) {
    question = extractConfirmationQuestionFromResult(resultOrText)
  } else {
    const events = Array.isArray(target) ? target : target.snapshotEvents()
    const last = [...events].reverse().find(e => e.type === 'tool/result' || e.type === 'tool/ptc-dispatch')
    if (last && last.data && typeof last.data === 'object') {
      const data = last.data as { content?: readonly unknown[]; message?: { content?: readonly unknown[] } }
      question = extractConfirmationQuestionFromResult({ content: data.content ?? data.message?.content })
    }
  }
  if (question === '') return
  const payload = {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: question }], source: { kind: 'model' } },
  }
  if (Array.isArray(target)) {
    target.push({ type: 'assistant/message', surfaceOp: 'append', data: payload })
  } else {
    target.append('assistant/message', payload, { surfaceOp: 'append' })
  }
}
