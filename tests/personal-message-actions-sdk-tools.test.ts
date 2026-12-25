import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import { appendAssistantQuestion, recordToolResults, sessionEvents } from './helpers/tool-session.js'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { ArkmeSdk } from '../src/sdk/index.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { registerArkmeTools } from '../src/tools/registry/registrar.js'

it('exposes Chat and Team actions through the same SDK and DSH owners', async () => {
  const owner = {
    providerCapabilities: () => ({ contractVersion: 1, features: { personalMessageActionsV2: true } }),
    changeChatMessage: vi.fn(async () => ({ timelineItemKey: 'item', changedAtMillis: 42 })),
    deleteTeamMessage: vi.fn(async () => ({ changedAtMillis: 43 })),
  }
  const sdk = new ArkmeSdk({ fetchImpl: async (_url, init) => {
    const input = JSON.parse(String(init?.body))
    const value = await dispatchArkmeHostOperation(owner as never, input.operation, input.params, undefined, undefined, undefined, undefined, init?.signal ?? undefined)
    return new Response(JSON.stringify({ ok: true, value }))
  } })
  const signal = new AbortController().signal
  await expect(sdk.changeChatMessage('source', 'message', 'recall', signal)).resolves.toEqual({ timelineItemKey: 'item', changedAtMillis: 42 })
  await expect(sdk.deleteTeamMessage('conversation', 'message', signal)).resolves.toEqual({ changedAtMillis: 43 })
  expect(owner.changeChatMessage).toHaveBeenLastCalledWith('source', 'message', 'recall', signal)
  expect(owner.deleteTeamMessage).toHaveBeenLastCalledWith('conversation', 'message', signal)

  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  recordToolResults(ctx)
  try {
    const events = sessionEvents()
    const agent = { id: SessionId('personal-message-actions'), session: { events } }
    const fiber = await ctx.plugin(Object.assign(
      (toolCtx: Context) => registerArkmeTools(toolCtx, owner as never, 'business'), { inject: ['tools', 'systemPrompt'] },
    ))
    expect(ctx.tools.schemas(agent as never).map(tool => tool.name)).toEqual(expect.arrayContaining(['arkme_chat_message_action', 'arkme_team_message_delete']))
    for (const [name, args] of [
      ['arkme_chat_message_action', { source_ref: 'source', action_ref: 'message', action: 'delete' }],
      ['arkme_team_message_delete', { conversation_ref: 'conversation', message_ref: 'message' }],
    ] as const) {
      const run = (stage: string) => ctx.tools.execute({ callId: ToolCallId(`${name}:${stage}`), name, agent: agent as never, arguments: args, signal })
      expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required')
      appendAssistantQuestion(events)
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认删除' }] } })
      expect((await run('confirmed')).isError).toBe(false)
    }
    expect(owner.changeChatMessage).toHaveBeenLastCalledWith('source', 'message', 'delete', expect.any(AbortSignal))
    expect(owner.deleteTeamMessage).toHaveBeenCalledTimes(2)
    await fiber.dispose()
    expect(ctx.tools.schemas(agent as never).map(tool => tool.name)).not.toContain('arkme_chat_message_action')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('fails closed when an older SDK Host does not advertise the actions', async () => {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: {} } })))
  await expect(new ArkmeSdk({ fetchImpl }).changeChatMessage('source', 'message', 'delete')).rejects.toThrow('不支持')
  expect(fetchImpl).toHaveBeenCalledOnce()
})

it('requires human confirmation for changing rules and reading original recalled text', async () => {
  const owner = {
    providerCapabilities: () => ({ contractVersion: 1, features: { conversationRecallV1: true } }),
    recallPolicy: vi.fn(async () => ({ mode: 'unread_or_10m', version: 0, events: [] })),
    changeRecallPolicy: vi.fn(async () => ({ mode: '2m', version: 1, status: 'applied' })),
    recallSnapshot: vi.fn(async () => ({ sentAtMillis: 20, recalledAtMillis: 60, content: { text: '历史正文', device: 'Mac' } })),
  }
  const sdk = new ArkmeSdk({ fetchImpl: async (_url, init) => {
    const input = JSON.parse(String(init?.body))
    const value = await dispatchArkmeHostOperation(owner as never, input.operation, input.params, undefined, undefined, undefined, undefined, init?.signal ?? undefined)
    return new Response(JSON.stringify({ ok: true, value }))
  } })
  const target = { conversationRef: 'safe-conversation' }
  await expect(sdk.recallPolicy(target)).resolves.toMatchObject({ version: 0 })
  await expect(sdk.recallSnapshot({ ...target, messageRef: 'safe-message' })).resolves.toMatchObject({ content: { text: '历史正文' } })
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  recordToolResults(ctx)
  const signal = new AbortController().signal
  try {
    const events = sessionEvents()
    const agent = { id: SessionId('recall-policy'), session: { events } }
    await ctx.plugin(Object.assign((toolCtx: Context) => registerArkmeTools(toolCtx, owner as never, 'business'),
      { inject: ['tools', 'systemPrompt'] }))
    expect(ctx.tools.schemas(agent as never).map(tool => tool.name)).toEqual(expect.arrayContaining(
      ['arkme_recall_policy', 'arkme_recall_policy_change', 'arkme_recall_snapshot']))
    for (const [name, args] of [
      ['arkme_recall_policy_change', { conversation_ref: target.conversationRef,
        command_json: JSON.stringify({ action: 'set', mode: '2m', expectedVersion: 0, requestUid: 'test-confirm' }) }],
      ['arkme_recall_snapshot', { conversation_ref: target.conversationRef, message_ref: 'safe-message' }],
    ] as const) {
      const run = (stage: string) => ctx.tools.execute({ callId: ToolCallId(`${name}:${stage}`),
        name, agent: agent as never, arguments: args, signal })
      const callCount = owner.changeRecallPolicy.mock.calls.length + owner.recallSnapshot.mock.calls.length
      expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required')
      expect(owner.changeRecallPolicy.mock.calls.length + owner.recallSnapshot.mock.calls.length).toEqual(callCount)
      appendAssistantQuestion(events)
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认执行' }] } })
      const result = await run('confirmed')
      expect(result.isError).toBe(false)
      if (name === 'arkme_recall_snapshot') {
        expect(JSON.stringify(result)).toContain('历史正文')
        expect(JSON.stringify(result)).not.toContain('Mac')
      }
    }
  } finally {
    sdk.dispose()
    await ctx.fiber.dispose()
  }
})
