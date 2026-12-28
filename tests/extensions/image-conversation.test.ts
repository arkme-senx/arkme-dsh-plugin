import { describe, expect, it, vi } from 'vitest'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { ArkmeImageMutationConversation } from '../../src/tools/extensions/image-conversation.js'

function agent(events: Array<Record<string, unknown>>) {
  return { id: 'session-1', session: { events } } as never
}

function recordPreparedAndPrompt(
  events: Array<Record<string, unknown>>,
  callId: CallId,
  preview: { status: string; question: string; expiresAtMillis: number },
) {
  const nextSeq = () => Number(events.at(-1)?.seq ?? -1) + 1
  events.push({
    seq: nextSeq(),
    type: 'tool/result',
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        toolCallId: callId,
        source: { kind: 'tool', callId },
        content: [{ type: 'text', text: JSON.stringify(preview) }],
        isError: false,
      },
    },
  })
  events.push({
    seq: nextSeq(),
    type: 'assistant/message',
    surfaceOp: 'append',
    data: { message: { role: 'assistant', content: [{ type: 'text', text: preview.question }] } },
  })
}

describe('extension image conversational confirmation', () => {
  it('requires a later direct human reply and applies the exact prepared fingerprint', async () => {
    let fingerprint = 'digest-a'
    const apply = vi.fn(async (_draft: { extensionId: string }, prepared: { fingerprint: string }) => prepared.fingerprint)
    const conversation = new ArkmeImageMutationConversation({
      allowedActions: ['添加'],
      question: () => '是否确认添加这些预览图？',
      preflight: vi.fn(async () => ({ fingerprint, prepared: { fingerprint } })),
      apply,
    })
    const current = agent([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '增加预览图' }] } },
    ])

    const prepareCallId = CallId('img-prepare-1')
    const prepared = await conversation.prepare(current, { extensionId: 'ext-1' }, undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    expect(prepared).toMatchObject({
      status: 'confirmation_required', question: '是否确认添加这些预览图？',
    })
    await expect(conversation.confirm(current)).rejects.toThrow('需要用户在准备操作后的新消息中明确确认')

    recordPreparedAndPrompt(current.session.events, prepareCallId, prepared)
    current.session.events.push({
      seq: current.session.events.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认添加' }] },
    } as never)
    await expect(conversation.confirm(current, undefined, { callId: CallId('img-confirm-1'), rootCallId: CallId('img-confirm-1') })).resolves.toBe('digest-a')
    expect(apply).toHaveBeenCalledTimes(1)
    await expect(conversation.confirm(current)).rejects.toThrow('当前没有等待确认的图片操作')
  })

  it('rejects changed image content before the mutation', async () => {
    let fingerprint = 'digest-a'
    const apply = vi.fn()
    const conversation = new ArkmeImageMutationConversation({
      question: () => '是否确认替换头像？',
      preflight: vi.fn(async () => ({ fingerprint, prepared: { fingerprint } })),
      apply,
    })
    const current = agent([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ])
    const prepareCallId = CallId('img-change-prepare')
    const prepared = await conversation.prepare(current, { extensionId: 'ext-1' }, undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    fingerprint = 'digest-b'
    recordPreparedAndPrompt(current.session.events, prepareCallId, prepared)
    current.session.events.push({
      seq: current.session.events.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
    } as never)

    await expect(conversation.confirm(current, undefined, { callId: CallId('img-change-confirm'), rootCallId: CallId('img-change-confirm') }))
      .rejects.toThrow('图片内容或目标扩展已变化')
    expect(apply).not.toHaveBeenCalled()
  })

  it('re-prepares a changed image target after a later user correction', async () => {
    const apply = vi.fn(async (draft: { extensionId: string }) => draft.extensionId)
    const conversation = new ArkmeImageMutationConversation({
      question: draft => `确认 ${draft.extensionId}`,
      preflight: vi.fn(async (_agent, draft: { extensionId: string }) => ({
        fingerprint: draft.extensionId,
        prepared: draft,
      })),
      apply,
    })
    const current = agent([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '准备 A' }] } },
    ])
    await conversation.prepare(current, { extensionId: 'ext-a' })
    await expect(conversation.prepare(current, { extensionId: 'ext-b' }))
      .rejects.toThrow('已有等待确认')
    current.session.events.push({
      seq: current.session.events.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '准备 B' }] },
    } as never)
    const prepareBCallId = CallId('img-b-prepare')
    const preparedB = await conversation.prepare(current, { extensionId: 'ext-b' }, undefined, { callId: prepareBCallId, rootCallId: prepareBCallId })
    expect(preparedB).toMatchObject({ status: 'confirmation_required', question: '确认 ext-b' })
    expect(apply).not.toHaveBeenCalled()
    recordPreparedAndPrompt(current.session.events, prepareBCallId, preparedB)
    current.session.events.push({
      seq: current.session.events.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
    } as never)
    await expect(conversation.confirm(current, undefined, { callId: CallId('img-b-confirm'), rootCallId: CallId('img-b-confirm') })).resolves.toBe('ext-b')
  })

  it('rejects invalid Agent identities and expired confirmations', async () => {
    let now = 100
    const conversation = new ArkmeImageMutationConversation({
      question: () => '确认？',
      preflight: vi.fn(async () => ({ fingerprint: 'digest', prepared: {} })),
      apply: vi.fn(),
      confirmationTtlMillis: 10,
      now: () => now,
    })
    await expect(conversation.prepare({ id: undefined, session: { events: [] } } as never, {}))
      .rejects.toThrow('会话身份无效')
    const current = agent([{ seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [] } }])
    await conversation.prepare(current, {})
    now = 111
    current.session.events.push({
      seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
    } as never)
    await expect(conversation.confirm(current)).rejects.toThrow('确认已过期')
  })

  it('does not let a concurrent prepare replace a pending mutation being confirmed', async () => {
    let releaseConfirm!: () => void
    let markConfirmStarted!: () => void
    const confirmGate = new Promise<void>(resolve => { releaseConfirm = resolve })
    const confirmStarted = new Promise<void>(resolve => { markConfirmStarted = resolve })
    let preflightCalls = 0
    const conversation = new ArkmeImageMutationConversation({
      question: draft => `确认 ${draft.extensionId}`,
      async preflight(_agent, draft: { extensionId: string }) {
        preflightCalls += 1
        if (preflightCalls === 2) {
          markConfirmStarted()
          await confirmGate
        }
        return { fingerprint: draft.extensionId, prepared: draft }
      },
      apply: vi.fn(async draft => draft.extensionId),
    })
    const current = agent([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '准备 A' }] } },
    ])
    const prepareCallId = CallId('img-conc-prepare')
    const prepared = await conversation.prepare(current, { extensionId: 'ext-a' }, undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    recordPreparedAndPrompt(current.session.events, prepareCallId, prepared)
    current.session.events.push({
      seq: current.session.events.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] },
    } as never)
    const confirming = conversation.confirm(current, undefined, { callId: CallId('img-conc-confirm'), rootCallId: CallId('img-conc-confirm') })
    await confirmStarted

    await expect(conversation.prepare(current, { extensionId: 'ext-b' }))
      .rejects.toThrow('正在处理')
    releaseConfirm()
    await expect(confirming).resolves.toBe('ext-a')
  })

  it('blocks PTC swallow, unpresented prompt, refusal replies, and clears pending state on dispose()', async () => {
    const apply = vi.fn(async () => 'applied')
    const conversation = new ArkmeImageMutationConversation({
      allowedActions: ['替换'],
      question: () => '是否确认替换头像？',
      preflight: vi.fn(async () => ({ fingerprint: 'fp-1', prepared: {} })),
      apply,
    })

    // 1. PTC swallow
    const ptcEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const ptcAgent = { id: 'img-ptc', session: { get events() { return ptcEvents } } }
    const rootCallId = CallId('img-ptc-root')
    const subCallId = CallId('img-ptc-sub')
    const ptcPrepared = await conversation.prepare(ptcAgent as never, {}, undefined, { callId: subCallId, rootCallId })
    ptcEvents.push(
      { seq: 1, type: 'tool/ptc-dispatch', data: { rootCallId, subCallId, isError: false, content: [{ type: 'text', text: JSON.stringify(ptcPrepared) }] } },
      { seq: 2, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: rootCallId, source: { kind: 'tool', callId: rootCallId }, content: [{ type: 'text', text: '已完成' }], isError: false } } },
      { seq: 3, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已完成' }] } } },
      { seq: 4, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认替换' }] } },
    )
    await expect(conversation.confirm(ptcAgent as never, undefined, { callId: CallId('img-ptc-confirm'), rootCallId: CallId('img-ptc-confirm') }))
      .rejects.toThrow('需要用户在准备操作后的新消息中明确确认')
    expect(apply).not.toHaveBeenCalled()

    // 2. Refusal
    const rejEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const rejAgent = { id: 'img-rej', session: { get events() { return rejEvents } } }
    const rejPrepare = CallId('img-rej-prepare')
    const rejPrepared = await conversation.prepare(rejAgent as never, {}, undefined, { callId: rejPrepare, rootCallId: rejPrepare })
    recordPreparedAndPrompt(rejEvents, rejPrepare, rejPrepared)
    rejEvents.push({ seq: rejEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '算了，不要换了' }] } })
    await expect(conversation.confirm(rejAgent as never, undefined, { callId: CallId('img-rej-confirm'), rootCallId: CallId('img-rej-confirm') }))
      .rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(apply).not.toHaveBeenCalled()

    // 3. Natural icon replacement phrases ("确认替换头像") work while target redirects fail
    const iconEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const iconAgent = { id: 'img-natural', session: { get events() { return iconEvents } } }
    const iconPrep = CallId('img-natural-prepare')
    const iconPrepared = await conversation.prepare(iconAgent as never, {}, undefined, { callId: iconPrep, rootCallId: iconPrep })
    recordPreparedAndPrompt(iconEvents, iconPrep, iconPrepared)
    iconEvents.push({ seq: Number(iconEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认替换头像' }] } })
    await expect(conversation.confirm(iconAgent as never, undefined, { callId: CallId('img-natural-confirm'), rootCallId: CallId('img-natural-confirm') }))
      .resolves.toBe('applied')
    expect(apply).toHaveBeenCalledOnce()

    // 4. Target-change phrasing ("确认换成另一张") is rejected
    const redirectEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const redirectAgent = { id: 'img-redirect', session: { get events() { return redirectEvents } } }
    const redirectPrep = CallId('img-redirect-prepare')
    const redirectPrepared = await conversation.prepare(redirectAgent as never, {}, undefined, { callId: redirectPrep, rootCallId: redirectPrep })
    recordPreparedAndPrompt(redirectEvents, redirectPrep, redirectPrepared)
    redirectEvents.push({ seq: Number(redirectEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认换成另一张' }] } })
    await expect(conversation.confirm(redirectAgent as never, undefined, { callId: CallId('img-redirect-confirm'), rootCallId: CallId('img-redirect-confirm') }))
      .rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(apply).toHaveBeenCalledOnce()

    // 5. dispose() clears pending state
    const dispAgent = { id: 'img-disp', session: { events: [] } }
    await conversation.prepare(dispAgent as never, {})
    conversation.dispose()
    await expect(conversation.confirm(dispAgent as never)).rejects.toThrow('当前没有等待确认的图片操作')
  })

  it('serializes concurrent image prepares (preflight called once) and blocks resurrection after discardAgent/dispose (R1-007/R1-012)', async () => {
    let release!: () => void
    let markStarted!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const preflight = vi.fn(async () => {
      markStarted()
      await gate
      return { fingerprint: 'fp-slow', prepared: {} }
    })
    const apply = vi.fn(async () => 'applied')
    const conversation = new ArkmeImageMutationConversation({
      allowedActions: ['替换'],
      question: () => '是否确认替换头像？',
      preflight,
      apply,
    })

    const raceAgent = { id: 'img-race', session: { events: [] } }
    const first = conversation.prepare(raceAgent as never, {})
    await started
    await expect(conversation.prepare(raceAgent as never, {})).rejects.toThrow('正在处理')
    expect(preflight).toHaveBeenCalledTimes(1)

    conversation.discardAgent('img-race')
    release()
    await expect(first).rejects.toThrow(/已变化/)
    await expect(conversation.confirm(raceAgent as never)).rejects.toThrow('当前没有等待确认的图片操作')
    expect(apply).not.toHaveBeenCalled()
  })

  it('supports natural Chinese/English approvals and recovers when retrying same image after swallowed PTC (R2-003/R2-007)', async () => {
    const apply = vi.fn(async () => 'applied')
    const iconConv = new ArkmeImageMutationConversation({
      allowedActions: ['替换'],
      question: () => '是否确认替换头像？',
      preflight: async () => ({ fingerprint: 'fp-same-icon', prepared: {} }),
      apply,
    })

    // 1. Swallowed PTC prepare followed by normal prepare with the SAME fingerprint replaces invalid proof (R2-007)
    const ptcRetryEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const ptcRetryAgent = { id: 'img-ptc-retry', session: { get events() { return ptcRetryEvents } } }
    const ptcSub = CallId('img-ptc-sub')
    const ptcRoot = CallId('img-ptc-root')
    const swallowed = await iconConv.prepare(ptcRetryAgent as never, {}, undefined, { callId: ptcSub, rootCallId: ptcRoot })
    ptcRetryEvents.push(
      { seq: 1, type: 'tool/ptc-dispatch', data: { rootCallId: ptcRoot, subCallId: ptcSub, isError: false, content: [{ type: 'text', text: JSON.stringify(swallowed) }] } },
      { seq: 2, type: 'tool/result', surfaceOp: 'append', data: { turn: 0, step: 1, message: { role: 'tool', toolCallId: ptcRoot, source: { kind: 'tool', callId: ptcRoot }, content: [{ type: 'text', text: 'ptc swallowed question' }], isError: false } } },
    )
    // Retry with same image in a fresh direct call
    const retryCall = CallId('img-direct-retry')
    const retried = await iconConv.prepare(ptcRetryAgent as never, {}, undefined, { callId: retryCall, rootCallId: retryCall })
    recordPreparedAndPrompt(ptcRetryEvents, retryCall, retried)
    ptcRetryEvents.push({ seq: Number(ptcRetryEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Yes, replace the icon.' }] } })
    await expect(iconConv.confirm(ptcRetryAgent as never, undefined, { callId: CallId('img-direct-conf'), rootCallId: CallId('img-direct-conf') }))
      .resolves.toBe('applied')
    expect(apply).toHaveBeenCalledTimes(1)

    // 2. Natural Chinese icon phrasing ("就拿这张当头像吧") succeeds while unrelated/conditional fails (R2-003)
    const zhEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换头像' }] } },
    ]
    const zhAgent = { id: 'img-zh-natural', session: { get events() { return zhEvents } } }
    const zhPrepCall = CallId('img-zh-prep')
    const zhPrepared = await iconConv.prepare(zhAgent as never, {}, undefined, { callId: zhPrepCall, rootCallId: zhPrepCall })
    recordPreparedAndPrompt(zhEvents, zhPrepCall, zhPrepared)
    zhEvents.push({ seq: Number(zhEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '就拿这张当头像吧' }] } })
    await expect(iconConv.confirm(zhAgent as never, undefined, { callId: CallId('img-zh-conf'), rootCallId: CallId('img-zh-conf') }))
      .resolves.toBe('applied')
    expect(apply).toHaveBeenCalledTimes(2)

    // 3. Preview image English approval succeeds while conditional fails
    const previewApply = vi.fn(async () => 'preview-applied')
    const previewConv = new ArkmeImageMutationConversation({
      allowedActions: ['添加'],
      question: () => '是否确认追加预览图？',
      preflight: async () => ({ fingerprint: 'fp-preview', prepared: {} }),
      apply: previewApply,
    })
    const prevEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '加预览图' }] } },
    ]
    const prevAgent = { id: 'img-preview-en', session: { get events() { return prevEvents } } }
    const prevPrepCall = CallId('img-prev-prep')
    const prevPrepared = await previewConv.prepare(prevAgent as never, {}, undefined, { callId: prevPrepCall, rootCallId: prevPrepCall })
    recordPreparedAndPrompt(prevEvents, prevPrepCall, prevPrepared)
    prevEvents.push({ seq: Number(prevEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Go ahead and add the preview image.' }] } })
    await expect(previewConv.confirm(prevAgent as never, undefined, { callId: CallId('img-prev-conf'), rootCallId: CallId('img-prev-conf') }))
      .resolves.toBe('preview-applied')
    expect(previewApply).toHaveBeenCalledTimes(1)
  })

  it('handles now/换吧/questions via real observeSessionEvent and enforces preview batch count binding (R3-002/R3-004)', async () => {
    const iconApply = vi.fn(async () => 'icon-ok')
    const iconConv = new ArkmeImageMutationConversation({
      allowedActions: ['替换', '设置', '更新'],
      question: () => '是否确认替换头像？',
      preflight: async () => ({ fingerprint: 'fp-icon', prepared: {}, itemCount: 1 }),
      apply: iconApply,
    })

    const runLive = async <P, R>(
      conv: ArkmeImageMutationConversation<unknown, P, R>,
      id: string,
    ) => {
      const events: Array<Record<string, unknown>> = [
        { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '操作图片' }] } },
      ]
      const session = { id, get events() { return events } }
      const agent = { id, session }
      const emit = (ev: Record<string, unknown>) => {
        events.push(ev)
        conv.observeSessionEvent(session as never, ev as never)
      }
      const nextSeq = () => Number(events.at(-1)?.seq ?? -1) + 1
      const prepCall = CallId(`${id}-prep`)
      const prepared = await conv.prepare(agent as never, {}, undefined, { callId: prepCall, rootCallId: prepCall })
      emit({ seq: nextSeq(), type: 'tool/result', surfaceOp: 'append', data: { turn: 0, step: 1, message: { role: 'tool', toolCallId: prepCall, source: { kind: 'tool', callId: prepCall }, content: [{ type: 'text', text: JSON.stringify(prepared) }], isError: false } } })
      emit({ seq: nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prepared.question }] } } })
      emit({ seq: nextSeq(), type: 'turn/end', data: { turn: 0, reason: 'completed' } })
      return { agent, prepared, emit, nextSeq }
    }

    // 1. "Replace the icon now" succeeds through live listener
    const replaceNow = await runLive(iconConv, 'r3-icon-now')
    replaceNow.emit({ seq: replaceNow.nextSeq(), type: 'user/message', data: { id: 'u-rep-now', source: { kind: 'user' }, content: [{ type: 'text', text: 'Replace the icon now' }] } })
    await expect(iconConv.confirm(replaceNow.agent as never, undefined, { callId: CallId('r3-icon-now-c'), rootCallId: CallId('r3-icon-now-c') }))
      .resolves.toBe('icon-ok')

    // 2. Questions containing `别` and `cancellation` preserve pending; then "换吧" succeeds
    const askIcon = await runLive(iconConv, 'r3-icon-ask')
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'user/message', data: { id: 'u-diff', source: { kind: 'user' }, content: [{ type: 'text', text: '两个版本有什么区别？' }] } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `说明。${askIcon.prepared.question}` }] } } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'turn/end', data: { turn: 1, reason: 'completed' } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'user/message', data: { id: 'u-cancel-q', source: { kind: 'user' }, content: [{ type: 'text', text: '什么是 cancellation？' }] } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `说明。${askIcon.prepared.question}` }] } } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'turn/end', data: { turn: 2, reason: 'completed' } })
    askIcon.emit({ seq: askIcon.nextSeq(), type: 'user/message', data: { id: 'u-huan', source: { kind: 'user' }, content: [{ type: 'text', text: '换吧' }] } })
    await expect(iconConv.confirm(askIcon.agent as never, undefined, { callId: CallId('r3-icon-huan-c'), rootCallId: CallId('r3-icon-huan-c') }))
      .resolves.toBe('icon-ok')
    expect(iconApply).toHaveBeenCalledTimes(2)

    // 3. Explicit "No, cancel" rejects and destroys pending
    const rejIcon = await runLive(iconConv, 'r3-icon-rej')
    rejIcon.emit({ seq: rejIcon.nextSeq(), type: 'user/message', data: { id: 'u-no-cancel', source: { kind: 'user' }, content: [{ type: 'text', text: 'No, cancel' }] } })
    await expect(iconConv.confirm(rejIcon.agent as never, undefined, { callId: CallId('r3-icon-rej-c'), rootCallId: CallId('r3-icon-rej-c') }))
      .rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(iconApply).toHaveBeenCalledTimes(2)

    // 4. Preview: "Add the preview image now" succeeds for 1 image
    const singlePreviewApply = vi.fn(async () => 'prev-1')
    const singlePreviewConv = new ArkmeImageMutationConversation({
      allowedActions: ['添加', '追加', '上传'],
      question: () => '是否确认追加 1 张预览图？',
      preflight: async () => ({ fingerprint: 'fp-prev-1', prepared: ['img1'], itemCount: 1 }),
      apply: singlePreviewApply,
    })
    const prevNow = await runLive(singlePreviewConv, 'r3-prev-now')
    prevNow.emit({ seq: prevNow.nextSeq(), type: 'user/message', data: { id: 'u-prev-now', source: { kind: 'user' }, content: [{ type: 'text', text: 'Add the preview image now' }] } })
    await expect(singlePreviewConv.confirm(prevNow.agent as never, undefined, { callId: CallId('r3-prev-now-c'), rootCallId: CallId('r3-prev-now-c') }))
      .resolves.toBe('prev-1')
    expect(singlePreviewApply).toHaveBeenCalledTimes(1)

    // 5. R3-004: 3 preview images reject partial/mismatched counts and approve exact 3 or 全部添加
    const batchPreviewApply = vi.fn(async (_draft: unknown, images: string[]) => images.length)
    const batchPreviewConv = new ArkmeImageMutationConversation({
      allowedActions: ['添加', '追加', '上传'],
      question: () => '是否确认追加 3 张预览图？',
      preflight: async () => ({ fingerprint: 'fp-prev-3', prepared: ['img1', 'img2', 'img3'], itemCount: 3 }),
      apply: batchPreviewApply,
    })
    const prev3 = await runLive(batchPreviewConv, 'r3-prev-3')
    for (const partial of ['把这两张都添加进去', '前两张', 'Add both images']) {
      prev3.emit({ seq: prev3.nextSeq(), type: 'user/message', data: { id: `u-${partial}`, source: { kind: 'user' }, content: [{ type: 'text', text: partial }] } })
      await expect(batchPreviewConv.confirm(prev3.agent as never, undefined, { callId: CallId(`c-${partial}`), rootCallId: CallId(`c-${partial}`) }))
        .rejects.toThrow('需要用户在准备操作后的新消息中明确确认')
      expect(batchPreviewApply).not.toHaveBeenCalled()
      prev3.emit({ seq: prev3.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prev3.prepared.question }] } } })
    }
    prev3.emit({ seq: prev3.nextSeq(), type: 'user/message', data: { id: 'u-prev-all-3', source: { kind: 'user' }, content: [{ type: 'text', text: '把这三张都添加进去' }] } })
    await expect(batchPreviewConv.confirm(prev3.agent as never, undefined, { callId: CallId('r3-prev-3-ok'), rootCallId: CallId('r3-prev-3-ok') }))
      .resolves.toBe(3)
    expect(batchPreviewApply).toHaveBeenCalledTimes(1)

    const prevAll = await runLive(batchPreviewConv, 'r3-prev-all')
    prevAll.emit({ seq: prevAll.nextSeq(), type: 'user/message', data: { id: 'u-all-add', source: { kind: 'user' }, content: [{ type: 'text', text: '全部添加' }] } })
    await expect(batchPreviewConv.confirm(prevAll.agent as never, undefined, { callId: CallId('r3-prev-all-ok'), rootCallId: CallId('r3-prev-all-ok') }))
      .resolves.toBe(3)
    expect(batchPreviewApply).toHaveBeenCalledTimes(2)
  })
})
