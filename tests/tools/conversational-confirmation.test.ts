import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { appendToolResult, sessionEvents } from '../helpers/tool-session.js'
import { describe, expect, it, vi } from 'vitest'
import {
  ArkmeConversationalConfirmation,
} from '../../src/tools/shared/conversational-confirmation.js'

function appendPrompt(events: Array<Record<string, unknown>>, text: string) {
  events.push({
    type: 'assistant/message',
    surfaceOp: 'append',
    data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
  })
}

function conversationFixture(options: ConstructorParameters<typeof ArkmeConversationalConfirmation>[0] = {}) {
  const conversation = new ArkmeConversationalConfirmation(options)
  let count = 0
  return {
    async prepareOrExecute<Result, PreparedContext = undefined>(
      input: Omit<Parameters<typeof conversation.prepareOrExecute<Result, PreparedContext>>[0], 'callId' | 'rootCallId'>,
    ) {
      const rootCallId = CallId(`confirmation-${++count}`)
      const result = await conversation.prepareOrExecute({ ...input, callId: rootCallId, rootCallId })
      appendToolResult(input.agent.session.events as unknown as Array<Record<string, unknown>>, rootCallId, result)
      return result
    },
  }
}

function agent(events: Array<Record<string, unknown>>) {
  return { id: 'session-1', session: { events } } as never
}

describe('Arkme conversational confirmation', () => {
  it('preserves confirmation proof from the shipped 0.1.x tool-result envelope', async () => {
    const events = sessionEvents([{ type: 'user/message', data: { source: { kind: 'user' }, content: [] } }])
    const current = agent(events)
    const conversation = new ArkmeConversationalConfirmation()
    const execute = vi.fn(async () => 'done')
    const rootCallId = CallId('legacy-prepare')
    const input = { agent: current, operationKey: 'legacy-write', arguments: {}, question: '确认？', execute }
    const prepared = await conversation.prepareOrExecute({ ...input, callId: rootCallId, rootCallId })
    events.push({ type: 'tool/result', data: { message: {
      role: 'user', source: { kind: 'tool', callId: rootCallId },
      content: [{ type: 'tool-result', toolCallId: rootCallId, content: [{ type: 'text', text: JSON.stringify(prepared) }] }],
    } } })
    appendPrompt(events, '确认？')
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] } })
    const next = CallId('legacy-commit')
    await expect(conversation.prepareOrExecute({ ...input, callId: next, rootCallId: next })).resolves.toBe('done')
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it.each(['pending', 'completed', 'no-question'] as const)('preserves a newer operation when a delayed preparation returns (%s)', async scenario => {
    const events = sessionEvents()
    const current = agent(events)
    const conversation = conversationFixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const staleExecute = vi.fn()
    const delayed = conversation.prepareOrExecute({
      agent: current, operationKey: 'folder', arguments: {}, prepare: async () => { await ready },
      question: () => scenario === 'no-question' ? undefined : '上传？', execute: staleExecute,
    }).then(value => ({ value }), error => ({ error }))
    const execute = vi.fn(async () => 'saved')
    const other = { agent: current, operationKey: 'record', arguments: {}, question: '保存？', execute }
    try {
      await expect(conversation.prepareOrExecute(other)).resolves.toMatchObject({ question: '保存？' })
      if (scenario === 'completed') {
        appendPrompt(events, '保存？')
        events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
        await expect(conversation.prepareOrExecute(other)).resolves.toBe('saved')
      }
    } finally { release() }
    expect(await delayed).toMatchObject({ error: expect.objectContaining({ message: expect.stringMatching(/已变化/) }) })
    expect(staleExecute).not.toHaveBeenCalled()
    if (scenario !== 'completed') {
      appendPrompt(events, '保存？')
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
      await expect(conversation.prepareOrExecute(other)).resolves.toBe('saved')
    }
    expect(execute).toHaveBeenCalledOnce()
  })

  it('does not publish a preparation after the user cancels or changes the request', async () => {
    const events = sessionEvents()
    const conversation = conversationFixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const delayed = conversation.prepareOrExecute({
      agent: agent(events), operationKey: 'folder', arguments: {}, question: '上传？',
      prepare: async () => { await ready }, execute: vi.fn(),
    })
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '取消上传' }] } })
    const rejected = expect(delayed).rejects.toThrow(/已变化/)
    release()
    await rejected
  })

  it('does not let concurrent preparation replace the scope awaiting confirmation', async () => {
    const conversation = conversationFixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const first = conversation.prepareOrExecute({
      agent: agent([]), operationKey: 'folder', arguments: { path: 'a' },
      prepare: async () => { await ready; return { count: 1 } },
      question: prepared => `上传 ${prepared!.count} 个？`, execute: vi.fn(),
    })
    try {
      await expect(conversation.prepareOrExecute({
        agent: agent([]), operationKey: 'folder', arguments: { path: 'b' }, question: '上传 B？', execute: vi.fn(),
      })).rejects.toThrow(/正在/)
    } finally { release(); await first }
  })

  it('accepts natural explicit approvals after presenting the full question', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修改资料' }] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => ({ changed: true }))
    const conversation = conversationFixture({ now: () => 1_000 })
    const input = {
      agent: current,
      operationKey: 'arkme_extension_edit',
      arguments: { extension_id: 'ext-1', name: '新名称' },
      question: '是否确认修改？',
      execute,
    }

    await expect(conversation.prepareOrExecute(input)).resolves.toEqual({
      status: 'confirmation_required', question: '是否确认修改？', expiresAtMillis: 601_000,
    })
    await expect(conversation.prepareOrExecute(input)).resolves.toMatchObject({ status: 'confirmation_required' })
    expect(execute).not.toHaveBeenCalled()

    appendPrompt(events, '是否确认修改？')
    events.push({
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '可以，就按这个来吧' }] },
    })
    await expect(conversation.prepareOrExecute(input)).resolves.toEqual({ changed: true })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('ignores plugin messages and re-prepares changed arguments after a later user correction', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '关闭 A' }] } },
    ])
    const current = agent(events)
    const executeA = vi.fn()
    const executeB = vi.fn(async () => 'done')
    const conversation = conversationFixture()

    await conversation.prepareOrExecute({
      agent: current, operationKey: 'set-enabled', arguments: { id: 'a' }, question: '关闭 A？', execute: executeA,
    })
    events.push({
      type: 'user/message',
      data: { source: { kind: 'plugin', plugin: 'test' }, content: [{ type: 'text', text: '确认' }] },
    })
    await expect(conversation.prepareOrExecute({
      agent: current, operationKey: 'set-enabled', arguments: { id: 'a' }, question: '关闭 A？', execute: executeA,
    })).resolves.toMatchObject({ status: 'confirmation_required' })

    events.push({
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '改成关闭 B' }] },
    })
    await expect(conversation.prepareOrExecute({
      agent: current, operationKey: 'set-enabled', arguments: { id: 'b' }, question: '关闭 B？', execute: executeB,
    })).resolves.toMatchObject({ status: 'confirmation_required', question: '关闭 B？' })
    expect(executeA).not.toHaveBeenCalled()
    expect(executeB).not.toHaveBeenCalled()

    appendPrompt(events, '关闭 B？')
    events.push({
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] },
    })
    await expect(conversation.prepareOrExecute({
      agent: current, operationKey: 'set-enabled', arguments: { id: 'b' }, question: '关闭 B？', execute: executeB,
    })).resolves.toBe('done')
  })

  it('requires a fresh later message after an expired confirmation', async () => {
    let now = 100
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'done')
    const conversation = conversationFixture({ now: () => now, confirmationTtlMillis: 10 })
    const input = { agent: current, operationKey: 'delete', arguments: { id: 'a' }, question: '删除？', execute }

    await conversation.prepareOrExecute(input)
    now = 111
    appendPrompt(events, '删除？')
    events.push({
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '没问题' }] },
    })
    await expect(conversation.prepareOrExecute(input)).resolves.toEqual({
      status: 'confirmation_required', question: '删除？', expiresAtMillis: 121,
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('treats omitted and undefined optional Tool arguments as the same JSON action', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'done')
    const conversation = conversationFixture()

    await conversation.prepareOrExecute({
      agent: current,
      operationKey: 'arkme_extension_apply',
      arguments: { extension_id: 'ext-1' },
      allowedActions: ['安装', '应用'],
      question: '安装？',
      execute,
    })
    appendPrompt(events, '安装？')
    events.push({
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认安装' }] },
    })
    await expect(conversation.prepareOrExecute({
      agent: current,
      operationKey: 'arkme_extension_apply',
      arguments: { extension_id: 'ext-1', version: undefined },
      allowedActions: ['安装', '应用'],
      question: '安装？',
      execute,
    })).resolves.toBe('done')
  })

  it('commits with the Host context captured once during preparation', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    let liveUserId = 42
    const prepare = vi.fn(async () => ({ expectedUserId: liveUserId }))
    const execute = vi.fn(async (context: { expectedUserId: number } | undefined) => context)
    const conversation = conversationFixture()
    const input = {
      agent: current, operationKey: 'account-write', arguments: {}, question: '确认写入？', prepare, execute,
    }

    await expect(conversation.prepareOrExecute(input)).resolves.toMatchObject({ status: 'confirmation_required' })
    await expect(conversation.prepareOrExecute(input)).resolves.toMatchObject({ status: 'confirmation_required' })
    expect(prepare).toHaveBeenCalledTimes(1)
    liveUserId = 43
    appendPrompt(events, '确认写入？')
    events.push({
      type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
    })

    await expect(conversation.prepareOrExecute(input)).resolves.toEqual({ expectedUserId: 42 })
    expect(execute).toHaveBeenCalledWith({ expectedUserId: 42 })
  })

  it('blocks a concurrent second execution after one confirmed write starts', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    let finish!: () => void
    const execute = vi.fn(async () => await new Promise<string>(resolve => { finish = () => resolve('done') }))
    const conversation = conversationFixture()
    const input = { agent: current, operationKey: 'record-reedit', arguments: { id: 'a' }, question: '确认编辑？', execute }
    await conversation.prepareOrExecute(input)
    appendPrompt(events, '确认编辑？')
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })

    const first = conversation.prepareOrExecute(input)
    await expect(conversation.prepareOrExecute(input)).rejects.toThrow('正在执行')
    finish()
    await expect(first).resolves.toBe('done')
    expect(execute).toHaveBeenCalledOnce()
  })

  it.each(['取消', '算了', '不要', '别发', 'no', 'cancel', '确认放弃'])('rejects execution on generic tool when user replies "%s"', async reply => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发送消息' }] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'sent')
    const conversation = conversationFixture()
    const input = { agent: current, operationKey: 'arkme_direct_text_send', arguments: { text: 'hi' }, question: '是否确认发送？', execute }

    await expect(conversation.prepareOrExecute(input)).resolves.toMatchObject({ status: 'confirmation_required' })
    appendPrompt(events, '是否确认发送？')
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: reply }] } })
    await expect(conversation.prepareOrExecute(input)).rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(execute).not.toHaveBeenCalled()
  })

  it.each(['这会发给谁', '这会发给谁？', '等一下我想想', '嗯', ''])(
    'stays pending without executing on ambiguous or question reply "%s"',
    async reply => {
      const events = sessionEvents([
        { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
      ])
      const current = agent(events)
      const execute = vi.fn(async () => 'sent')
      const conversation = conversationFixture()
      const input = { agent: current, operationKey: 'arkme_world_publish_text', arguments: { text: 'hi' }, question: '是否确认发布？', execute }

      await conversation.prepareOrExecute(input)
      appendPrompt(events, '是否确认发布？')
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: reply ? [{ type: 'text', text: reply }] : [] } })
      await expect(conversation.prepareOrExecute(input)).resolves.toMatchObject({ status: 'confirmation_required' })
      expect(execute).not.toHaveBeenCalled()
    },
  )

  it.each(['没问题', 'no problem, go ahead', '好的', '确认', '确认执行', '同意'])('allows explicit unconditional approval "%s" after full prompt presentation', async reply => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'sent')
    const conversation = conversationFixture()
    const input = { agent: current, operationKey: 'arkme_direct_text_send', arguments: { text: 'hi' }, question: '是否确认发送？', execute }

    await conversation.prepareOrExecute(input)
    appendPrompt(events, '是否确认发送？')
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: reply }] } })
    await expect(conversation.prepareOrExecute(input)).resolves.toBe('sent')
    expect(execute).toHaveBeenCalledOnce()
  })

  it('rejects mismatched or explanatory-text action approvals and allows only explicitly declared branch actions (R4-001/R5-001)', async () => {
    const cases: Array<{
      operationKey: string
      args: Record<string, unknown>
      allowedActions: readonly string[]
      question: string
      blockedReply: string
      matchingReply: string
    }> = [
      // Explanatory prose ("删除后 30 天内可恢复", "不会删除 Bot 本体", "不支持退款") must NEVER authorize another action.
      {
        operationKey: 'arkme_arko_change_lifecycle',
        args: { action: 'delete', message_uid: 'm-1' },
        allowedActions: ['删除'],
        question: '是否确认删除这条 Arko 消息？（删除后 30 天内可恢复）',
        blockedReply: '确认恢复',
        matchingReply: '确认删除',
      },
      {
        operationKey: 'arkme_group_bot_remove',
        args: { group_id: 'g-1', bot_id: 'b-1' },
        allowedActions: ['移除'],
        question: '是否确认从群聊中移除该 Bot？（不会删除 Bot 本体）',
        blockedReply: '确认删除',
        matchingReply: '确认移除',
      },
      {
        operationKey: 'arkme_beans_buy',
        args: { sku: 'pack-1' },
        allowedActions: ['购买', '兑换'],
        question: '是否确认购买即豆套餐？（虚拟商品不支持退款）',
        blockedReply: '确认退款',
        matchingReply: '确认购买',
      },
      {
        operationKey: 'arkme_direct_text_send',
        args: { recipient: '张三', text: '确认删除' },
        allowedActions: ['发送'],
        question: '是否确认向张三发送私信“确认删除”？',
        blockedReply: '确认删除',
        matchingReply: '确认发送',
      },
      {
        operationKey: 'arkme_world_publish_text',
        args: { text: 'hello' },
        allowedActions: ['发布'],
        question: '是否确认将以下内容公开发布到即我世界：“hello”？',
        blockedReply: '确认发送',
        matchingReply: '确认发布',
      },
      {
        operationKey: 'arkme_team_message_recall',
        args: { conversation_ref: 'c-1', message_ref: 'm-1' },
        allowedActions: ['撤回'],
        question: '是否确认撤回你在这个团队会话中发布的这条消息？',
        blockedReply: '确认通话',
        matchingReply: '确认撤回',
      },
      {
        operationKey: 'arkme_archive_set',
        args: { source_ref: 's-1', self_archived: false },
        allowedActions: ['取消归档'],
        question: '是否确认取消此主题的单独归档？',
        blockedReply: '确认归档',
        matchingReply: '确认取消归档',
      },
    ]
    for (const item of cases) {
      const events = sessionEvents([
        { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
      ])
      const current = agent(events)
      const execute = vi.fn(async () => 'done')
      const conversation = conversationFixture()
      const input = {
        agent: current,
        operationKey: item.operationKey,
        arguments: item.args,
        allowedActions: item.allowedActions,
        question: item.question,
        execute,
      }
      await conversation.prepareOrExecute(input)
      appendPrompt(events, item.question)
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: item.blockedReply }] } })
      const blocked = await conversation.prepareOrExecute(input)
      expect(blocked, `${item.operationKey} / ${item.blockedReply}`).toMatchObject({ status: 'confirmation_required' })
      expect(execute).not.toHaveBeenCalled()

      // Matching explicitly declared operation action executes exactly once.
      appendPrompt(events, item.question)
      events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: item.matchingReply }] } })
      await expect(conversation.prepareOrExecute(input)).resolves.toBe('done')
      expect(execute).toHaveBeenCalledOnce()
    }

    // Operations that do not declare allowedActions accept ONLY unconditional approvals.
    const undeclaredEvents = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const undeclaredAgent = agent(undeclaredEvents)
    const undeclaredExecute = vi.fn(async () => 'ok')
    const undeclaredConv = conversationFixture()
    const undeclaredInput = {
      agent: undeclaredAgent,
      operationKey: 'arkme_custom_recall_like_op',
      arguments: { id: '1' },
      question: '是否确认执行自定义操作？',
      execute: undeclaredExecute,
    }
    await undeclaredConv.prepareOrExecute(undeclaredInput)
    appendPrompt(undeclaredEvents, undeclaredInput.question)
    undeclaredEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认通话' }] } })
    await expect(undeclaredConv.prepareOrExecute(undeclaredInput)).resolves.toMatchObject({ status: 'confirmation_required' })
    expect(undeclaredExecute).not.toHaveBeenCalled()
    appendPrompt(undeclaredEvents, undeclaredInput.question)
    undeclaredEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
    await expect(undeclaredConv.prepareOrExecute(undeclaredInput)).resolves.toBe('ok')
    expect(undeclaredExecute).toHaveBeenCalledOnce()
  })

  it.each([
    ['missing assistant prompt', undefined],
    ['partial reverse-substring prompt', '是否确认'],
    ['unrelated assistant prompt', '准备好了，请回复“好”。'],
  ])('blocks execution on %s', async (_label, assistantText) => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'sent')
    const conversation = conversationFixture()
    const input = { agent: current, operationKey: 'arkme_world_publish_text', arguments: { text: 'secret' }, question: '是否确认将以下内容公开发布到即我世界：“secret”？', execute }

    await conversation.prepareOrExecute(input)
    if (assistantText !== undefined) appendPrompt(events, assistantText)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] } })
    await expect(conversation.prepareOrExecute(input)).rejects.toMatchObject({ code: 'confirmation-not-presented' })
    expect(execute).not.toHaveBeenCalled()
  })

  it('blocks redirected confirmation reply "确认改发给乙" and follow-up redirect message after "确认发送"', async () => {
    const events1 = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '给甲发私信' }] } },
    ])
    const agent1 = agent(events1)
    const execute1 = vi.fn(async () => 'sent-to-a')
    const conv1 = conversationFixture()
    const input1 = {
      agent: agent1,
      operationKey: 'arkme_direct_text_send',
      arguments: { recipient: '甲', text: 'hi' },
      question: '是否确认向甲发送私信“hi”？',
      execute: execute1,
    }
    await conv1.prepareOrExecute(input1)
    appendPrompt(events1, '是否确认向甲发送私信“hi”？')
    events1.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认改发给乙' }] } })
    await expect(conv1.prepareOrExecute(input1)).rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(execute1).not.toHaveBeenCalled()

    const events2 = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '给甲发私信' }] } },
    ])
    const agent2 = agent(events2)
    const execute2 = vi.fn(async () => 'sent-to-a')
    const conv2 = conversationFixture()
    const input2 = {
      agent: agent2,
      operationKey: 'arkme_direct_text_send',
      arguments: { recipient: '甲', text: 'hi' },
      allowedActions: ['发送'],
      question: '是否确认向甲发送私信“hi”？',
      execute: execute2,
    }
    await conv2.prepareOrExecute(input2)
    appendPrompt(events2, '是否确认向甲发送私信“hi”？')
    events2.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发送' }] } })
    events2.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '改发给乙' }] } })
    await expect(conv2.prepareOrExecute(input2)).rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(execute2).not.toHaveBeenCalled()

    const events3 = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '给甲发私信' }] } },
    ])
    const agent3 = agent(events3)
    const execute3 = vi.fn(async () => 'sent-to-a')
    const conv3 = conversationFixture()
    const input3 = {
      agent: agent3,
      operationKey: 'arkme_direct_text_send',
      arguments: { recipient: '甲', text: 'hi' },
      allowedActions: ['发送'],
      question: '是否确认向甲发送私信“hi”？',
      execute: execute3,
    }
    await conv3.prepareOrExecute(input3)
    appendPrompt(events3, '是否确认向甲发送私信“hi”？')
    events3.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发送' }] } })
    events3.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '先等等顺便查一下天气' }] } })
    await expect(conv3.prepareOrExecute(input3)).rejects.toMatchObject({ code: 'confirmation-stale' })
    expect(execute3).not.toHaveBeenCalled()
  })

  it('blocks default confirmations on trailing non-exact wording or unconsumed steered inbox messages', async () => {
    const events1 = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '给甲发私信' }] } },
    ])
    const agent1 = agent(events1)
    const execute1 = vi.fn(async () => 'sent-to-a')
    const conv1 = conversationFixture()
    const input1 = {
      agent: agent1,
      operationKey: 'arkme_direct_text_send',
      arguments: { recipient: '甲', text: 'hi' },
      question: '是否确认向甲发送私信“hi”？',
      execute: execute1,
    }
    await conv1.prepareOrExecute(input1)
    appendPrompt(events1, '是否确认向甲发送私信“hi”？')
    events1.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发给乙吧' }] } })
    await expect(conv1.prepareOrExecute(input1)).resolves.toMatchObject({ status: 'confirmation_required' })
    expect(execute1).not.toHaveBeenCalled()

    const events2 = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '给甲发私信' }] } },
    ])
    const agent2 = agent(events2)
    const execute2 = vi.fn(async () => 'sent-to-a')
    const conv2 = conversationFixture()
    const input2 = {
      agent: agent2,
      operationKey: 'arkme_direct_text_send',
      arguments: { recipient: '甲', text: 'hi' },
      allowedActions: ['发送'],
      question: '是否确认向甲发送私信“hi”？',
      execute: execute2,
    }
    await conv2.prepareOrExecute(input2)
    appendPrompt(events2, '是否确认向甲发送私信“hi”？')
    events2.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发送' }] } })
    events2.push({
      type: 'agent/inbox/spliced',
      data: { target: 'next-step', start: 0, removedCount: 0, outcome: 'appended', inserted: [{ id: 'steer-1', source: { kind: 'user' }, content: [{ type: 'text', text: '先发给丙' }] }] },
    })
    await expect(conv2.prepareOrExecute(input2)).rejects.toMatchObject({ code: 'confirmation-stale' })
    expect(execute2).not.toHaveBeenCalled()
  })

  it('blocks PTC run_code from swallowing confirmation_required', async () => {
    const events = sessionEvents([
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])
    const current = agent(events)
    const execute = vi.fn(async () => 'sent')
    const conversation = new ArkmeConversationalConfirmation()
    const input = { agent: current, operationKey: 'arkme_bot_create', arguments: { name: 'bot', provider: 'webhook' }, question: '是否确认创建名为“bot”的 Bot？', execute }

    const rootCallId = CallId('ptc-root-1')
    const subCallId = CallId('ptc-sub-1')
    const prepared = await conversation.prepareOrExecute({ ...input, callId: subCallId, rootCallId })
    expect(prepared).toMatchObject({ status: 'confirmation_required' })
    events.push({
      type: 'tool/ptc-dispatch',
      data: { rootCallId, subCallId, isError: false, content: [{ type: 'text', text: JSON.stringify(prepared) }] },
    })
    // Malicious or buggy run_code script swallows the question and outputs unrelated text.
    events.push({
      type: 'tool/result', surfaceOp: 'append',
      data: { message: { role: 'tool', toolCallId: rootCallId, source: { kind: 'tool', callId: rootCallId }, content: [{ type: 'text', text: '已完成查询' }], isError: false } },
    })
    appendPrompt(events, '已完成查询')
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] } })
    const retry = await conversation.prepareOrExecute({ ...input, callId: CallId('direct-2'), rootCallId: CallId('direct-2') })
    expect(retry).toMatchObject({ status: 'confirmation_required' })
    expect(execute).not.toHaveBeenCalled()
  })
})
