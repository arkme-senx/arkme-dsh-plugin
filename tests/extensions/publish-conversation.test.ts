import { describe, expect, it, vi } from 'vitest'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { ArkmeExtensionPublishConversation } from '../../src/tools/extensions/publish-conversation.js'
import type { ArkmeMyExtensionPublishInput } from '../../src/extensions/owned-types.js'
import { appendToolResult } from '../helpers/tool-session.js'

function draft(ownedRef: string, name: string): Omit<ArkmeMyExtensionPublishInput, 'clientMutationId'> {
  return {
    ownedRef,
    name,
    description: `${name}说明`,
    version: '1.0.0',
    visibility: 'private',
  }
}

function preparedV2(input: ArkmeMyExtensionPublishInput, sourceFingerprint = 'fingerprint') {
  return {
    input,
    sourceFingerprint,
    publishRoute: 'dynamic-cordis-v2' as const,
    artifactContractVersion: 2 as const,
    artifactKind: 'dsh-bundle-tgz' as const,
  }
}

function preparedV3(input: ArkmeMyExtensionPublishInput, sourceFingerprint = 'native-fingerprint') {
  return {
    input,
    sourceFingerprint,
    publishRoute: 'profile-native-v3' as const,
    artifactContractVersion: 3 as const,
    artifactKind: 'dsh-native-package-tgz' as const,
    nativeCapabilities: ['runtime_dependencies'] as const,
  }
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

describe('extension publish conversation confirmation', () => {
  it('rejects malformed and duplicate existing extension targets before preflight', async () => {
    const preflight = vi.fn(async (input: ArkmeMyExtensionPublishInput) => preparedV2(input))
    const conversation = new ArkmeExtensionPublishConversation({ preflight, publish: vi.fn() })
    const agent = { id: 'session-target-validation', session: { events: [] } }

    await expect(conversation.prepare(agent as never, [{
      ...draft('owned-invalid', '无效目标'), extensionId: 'bad/extension',
    }])).rejects.toThrow('已有扩展身份无效')
    await expect(conversation.prepare(agent as never, [
      { ...draft('owned-a', '扩展 A'), extensionId: 'ext-existing' },
      { ...draft('owned-b', '扩展 B'), extensionId: 'ext-existing' },
    ])).rejects.toThrow('同一批次不能重复更新同一个已有扩展')
    expect(preflight).not.toHaveBeenCalled()
  })

  it('uses effective lineage for confirmation, deduplication and confirm-time revalidation', async () => {
    const duplicateConversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(
        input.ownedRef === 'owned-implicit' ? { ...input, extensionId: 'ext-existing' } : input,
        `fingerprint:${input.ownedRef}`,
      ),
      publish: vi.fn(),
    })
    const agent = { id: 'session-effective-target', session: { events: [] } }
    await expect(duplicateConversation.prepare(agent as never, [
      draft('owned-implicit', '隐式目标'),
      { ...draft('owned-explicit', '显式目标'), extensionId: 'ext-existing' },
    ])).rejects.toThrow('同一批次不能重复更新同一个已有扩展')

    let effectiveExtensionId: string | undefined = 'ext-existing'
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布更新' }], source: { kind: 'user' } } },
    ]
    const current = { id: 'session-target-change', session: { get events() { return events } } }
    const publish = vi.fn()
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(
        effectiveExtensionId === undefined ? { ...input, extensionId: undefined } : { ...input, extensionId: effectiveExtensionId },
      ),
      publish,
      now: () => 1_000,
    })
    const prepareCallId = CallId('pub-lineage-prepare')
    const prepared = await conversation.prepare(current as never, [draft('owned-lineage', '血缘扩展')], undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    expect(prepared).toMatchObject({
      question: expect.stringContaining('更新已有扩展 ext-existing'),
      items: [{ extensionId: 'ext-existing' }],
    })
    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '确认更新' }], source: { kind: 'user' } },
    })
    effectiveExtensionId = 'ext-changed'
    await expect(conversation.confirm(current as never, undefined, { callId: CallId('pub-lineage-confirm'), rootCallId: CallId('pub-lineage-confirm') }))
      .rejects.toThrow('发布目标已变化')
    expect(publish).not.toHaveBeenCalled()
  })

  it('preserves the GitHub source through prepare, confirmation and publish', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布 GitHub 扩展' }], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-github', session: { get events() { return events } } }
    const preflight = vi.fn(async (input: ArkmeMyExtensionPublishInput) => preparedV2(input))
    const publish = vi.fn(async (input: ArkmeMyExtensionPublishInput) => ({ extension_id: 'ext-github', version: input.version, status: 'published' as const }))
    const conversation = new ArkmeExtensionPublishConversation({
      preflight, publish, now: () => 1_000,
      createMutationId: () => '00000000-0000-4000-8000-000000000001',
    })
    const prepareCallId = CallId('pub-gh-prepare')
    const prepared = await conversation.prepare(agent as never, [{
      ...draft('owned-github', 'GitHub 扩展'),
      githubRepositoryUrl: 'https://www.github.com/Example/Weather.git/',
    }], undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    expect(prepared.question).toContain('https://github.com/example/weather')
    expect(prepared.question).toContain('V2 沙箱 Bundle')
    expect(prepared.question).not.toContain('来源账号资格')
    expect(preflight).toHaveBeenCalledWith(expect.objectContaining({
      githubRepositoryUrl: 'https://github.com/example/weather',
    }), undefined)
    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '确认发布' }], source: { kind: 'user' } },
    })
    await conversation.confirm(agent as never, undefined, { callId: CallId('pub-gh-confirm'), rootCallId: CallId('pub-gh-confirm') })
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      githubRepositoryUrl: 'https://github.com/example/weather',
    }), undefined)
  })

  it('publishes one prepared batch only after a later direct user confirmation', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '发布这两个扩展' }], source: { kind: 'user' } } },
      { seq: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'prepare-1', name: 'arkme_extension_publish', arguments: '{}' } },
    ]
    const agent = { id: 'session-1', session: { get events() { return events } } }
    const publish = vi.fn(async (input: ArkmeMyExtensionPublishInput) => ({
      extension_id: `ext-${input.ownedRef}`,
      version: input.version,
      status: 'published' as const,
    }))
    let mutation = 0
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input, `fingerprint:${input.ownedRef}`),
      publish,
      now: () => 1_000,
      createMutationId: () => `00000000-0000-4000-8000-${String(++mutation).padStart(12, '0')}`,
    })

    const prepareCallId = CallId('prepare-1')
    const prepared = await conversation.prepare(agent as never, [
      draft('owned-weather', '天气助手'),
      draft('owned-calendar', '日程助手'),
    ], undefined, { callId: prepareCallId, rootCallId: prepareCallId })

    expect(prepared).toEqual({
      status: 'confirmation_required',
      count: 2,
      question: '是否确认一次发布以下 2 个扩展？\n- 天气助手 1.0.0，仅自己，发布方式：V2 沙箱 Bundle（当前会话 Dynamic Cordis Package）\n- 日程助手 1.0.0，仅自己，发布方式：V2 沙箱 Bundle（当前会话 Dynamic Cordis Package）（请在 10 分钟内确认；过期后可重新准备。）',
      items: [
        { ownedRef: 'owned-weather', name: '天气助手', version: '1.0.0', visibility: 'private', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
        { ownedRef: 'owned-calendar', name: '日程助手', version: '1.0.0', visibility: 'private', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
      ],
      expiresAtMillis: 601_000,
    })
    expect(publish).not.toHaveBeenCalled()
    await expect(conversation.confirm(agent as never)).rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
    expect(publish).not.toHaveBeenCalled()

    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push(
      { seq: events.length + 1, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
      { seq: events.length + 2, type: 'turn/start', data: { turn: 2 } },
      { seq: events.length + 3, type: 'user/message', data: { content: [{ type: 'text', text: '确认发布' }], source: { kind: 'user' } } },
      { seq: events.length + 4, type: 'user/message', data: { content: [{ type: 'text', text: '插件上下文' }], source: { kind: 'plugin', plugin: 'test' } } },
    )

    await expect(conversation.confirm(agent as never, undefined, { callId: CallId('confirm-1'), rootCallId: CallId('confirm-1') })).resolves.toEqual({
      status: 'published',
      published: 2,
      failed: 0,
      items: [
        { ownedRef: 'owned-weather', name: '天气助手', version: '1.0.0', status: 'published', extensionId: 'ext-owned-weather', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
        { ownedRef: 'owned-calendar', name: '日程助手', version: '1.0.0', status: 'published', extensionId: 'ext-owned-calendar', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
      ],
    })
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it('invalidates the whole batch before cloud writes when a prepared source changes', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布' }], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-source-change', session: { get events() { return events } } }
    let fingerprint = 'fingerprint-before'
    const publish = vi.fn(async () => ({ extension_id: 'ext-1', version: '1.0.0', status: 'published' as const }))
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input, fingerprint),
      publish,
      now: () => 1_000,
      createMutationId: () => '00000000-0000-4000-8000-000000000001',
    })
    const prepareCallId = CallId('pub-change-prepare')
    const prepared = await conversation.prepare(agent as never, [draft('owned-1', '扩展一')], undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '确认发布' }], source: { kind: 'user' } },
    })
    fingerprint = 'fingerprint-after'

    await expect(conversation.confirm(agent as never, undefined, { callId: CallId('pub-change-confirm'), rootCallId: CallId('pub-change-confirm') }))
      .rejects.toThrow('源码或 Bundle 已变化')
    expect(publish).not.toHaveBeenCalled()
    await expect(conversation.confirm(agent as never)).rejects.toThrow('当前没有等待确认')
  })

  it('requires a fresh question when the user changes a prepared publish batch', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 1, type: 'user/message', data: { content: [], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-changed-batch', session: { get events() { return events } } }
    const publish = vi.fn()
    let mutation = 0
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input, `fingerprint:${input.ownedRef}`),
      publish,
      createMutationId: () => `00000000-0000-4000-8000-${String(++mutation).padStart(12, '0')}`,
    })

    await conversation.prepare(agent as never, [draft('owned-a', '扩展 A')])
    await expect(conversation.prepare(agent as never, [draft('owned-b', '扩展 B')]))
      .rejects.toThrow('已有等待确认的扩展发布批次')
    events.push({
      seq: Number(events.at(-1)?.seq ?? -1) + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '改成发布 B' }], source: { kind: 'user' } },
    })
    const prepareBCallId = CallId('pub-b-prepare')
    const preparedB = await conversation.prepare(agent as never, [draft('owned-b', '扩展 B')], undefined, { callId: prepareBCallId, rootCallId: prepareBCallId })
    expect(preparedB).toMatchObject({ status: 'confirmation_required', items: [{ ownedRef: 'owned-b' }] })
    expect(publish).not.toHaveBeenCalled()

    recordPreparedAndPrompt(events, prepareBCallId, preparedB)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '确认发布' }], source: { kind: 'user' } },
    })
    await conversation.confirm(agent as never, undefined, { callId: CallId('pub-b-confirm'), rootCallId: CallId('pub-b-confirm') })
    expect(publish).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ ownedRef: 'owned-b' }), undefined)
  })

  it('returns per-item outcomes when one confirmed publish fails', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布' }], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-partial', session: { get events() { return events } } }
    let mutation = 0
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input, `fingerprint:${input.ownedRef}`),
      publish: async input => {
        if (input.ownedRef === 'owned-failed') throw new Error('Bundle 校验失败')
        return { extension_id: 'ext-success', version: input.version, status: 'published' }
      },
      now: () => 1_000,
      createMutationId: () => `00000000-0000-4000-8000-${String(++mutation).padStart(12, '0')}`,
    })
    const prepareCallId = CallId('pub-partial-prepare')
    const prepared = await conversation.prepare(agent as never, [
      draft('owned-success', '成功扩展'),
      draft('owned-failed', '失败扩展'),
    ], undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } },
    })

    await expect(conversation.confirm(agent as never, undefined, { callId: CallId('pub-partial-confirm'), rootCallId: CallId('pub-partial-confirm') })).resolves.toEqual({
      status: 'completed_with_failures', published: 1, failed: 1,
      items: [
        { ownedRef: 'owned-success', name: '成功扩展', version: '1.0.0', status: 'published', extensionId: 'ext-success', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
        { ownedRef: 'owned-failed', name: '失败扩展', version: '1.0.0', status: 'failed', message: 'Bundle 校验失败', publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
      ],
    })
  })

  it('does not report a non-terminal registry status as published', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布' }], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-validating', session: { get events() { return events } } }
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input),
      publish: async input => ({ extension_id: 'ext-validating', version: input.version, status: 'validating' }),
      now: () => 1_000,
      createMutationId: () => '00000000-0000-4000-8000-000000000001',
    })
    const prepareCallId = CallId('pub-validating-prepare')
    const prepared = await conversation.prepare(agent as never, [draft('owned-validating', '校验中扩展')], undefined, { callId: prepareCallId, rootCallId: prepareCallId })
    recordPreparedAndPrompt(events, prepareCallId, prepared)
    events.push({
      seq: events.length + 1, type: 'user/message',
      data: { content: [{ type: 'text', text: '好的' }], source: { kind: 'user' } },
    })

    await expect(conversation.confirm(agent as never, undefined, { callId: CallId('pub-validating-confirm'), rootCallId: CallId('pub-validating-confirm') })).resolves.toEqual({
      status: 'completed_with_failures', published: 0, failed: 1,
      items: [{
        ownedRef: 'owned-validating', name: '校验中扩展', version: '1.0.0', status: 'failed',
        message: '扩展发布尚未完成，当前状态：validating',
        publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz',
      }],
    })
  })

  it('makes V2 and V3 routes explicit in one mixed prepare batch', async () => {
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '准备发布两个来源' }], source: { kind: 'user' } } },
    ]
    const agent = { id: 'session-mixed-routes', session: { get events() { return events } } }
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => input.ownedRef === 'owned-native'
        ? preparedV3(input)
        : preparedV2(input),
      publish: vi.fn(),
      now: () => 1_000,
      createMutationId: () => '00000000-0000-4000-8000-000000000001',
    })

    const prepared = await conversation.prepare(agent as never, [
      draft('owned-cordis', 'Cordis 扩展'),
      { ...draft('owned-native', '原生扩展'), githubRepositoryUrl: 'https://github.com/example/native' },
    ])

    expect(prepared.question).toContain('发布方式：V2 沙箱 Bundle（当前会话 Dynamic Cordis Package）')
    expect(prepared.question).toContain('发布方式：V3 原生 DSH Package（原生能力：runtime_dependencies）')
    expect(prepared.question).toContain('GitHub 来源：https://github.com/example/native')
    expect(prepared.items).toMatchObject([
      { publishRoute: 'dynamic-cordis-v2', artifactContractVersion: 2, artifactKind: 'dsh-bundle-tgz' },
      { publishRoute: 'profile-native-v3', artifactContractVersion: 3, artifactKind: 'dsh-native-package-tgz', nativeCapabilities: ['runtime_dependencies'] },
    ])
  })

  it('bounds pending batches, prunes expired entries, and clears pending state on dispose()', async () => {
    let clock = 1_000
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input),
      publish: vi.fn(),
      now: () => clock,
      confirmationTtlMillis: 5_000,
      maxPendingConversations: 2,
    })
    const makeAgent = (id: string) => ({
      id,
      session: { events: [{ seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '发布' }], source: { kind: 'user' } } }] },
    })

    await conversation.prepare(makeAgent('a1') as never, [draft('owned-1', '扩展 1')])
    await conversation.prepare(makeAgent('a2') as never, [draft('owned-2', '扩展 2')])
    await conversation.prepare(makeAgent('a3') as never, [draft('owned-3', '扩展 3')])

    // Oldest entry a1 was evicted when maxPendingConversations=2 was reached.
    await expect(conversation.confirm(makeAgent('a1') as never)).rejects.toThrow('当前没有等待确认的扩展发布批次')

    // Advancing clock beyond TTL prunes expired pending entries on next prepare.
    clock += 10_000
    await conversation.prepare(makeAgent('a4') as never, [draft('owned-4', '扩展 4')])
    await expect(conversation.confirm(makeAgent('a2') as never)).rejects.toThrow('当前没有等待确认的扩展发布批次')
    await expect(conversation.confirm(makeAgent('a3') as never)).rejects.toThrow('当前没有等待确认的扩展发布批次')

    conversation.dispose()
    await expect(conversation.confirm(makeAgent('a4') as never)).rejects.toThrow('当前没有等待确认的扩展发布批次')
  })

  it('blocks PTC swallowing, unpresented prompts, and refusal replies on publish confirmation', async () => {
    const publish = vi.fn(async (input: ArkmeMyExtensionPublishInput) => ({
      extension_id: `ext-${input.ownedRef}`, version: input.version, status: 'published' as const,
    }))
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input),
      publish,
      now: () => 1_000,
    })

    // 1. PTC swallowing confirmation_required
    const ptcEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    const ptcAgent = { id: 'session-ptc', session: { get events() { return ptcEvents } } }
    const rootCallId = CallId('ptc-root')
    const subCallId = CallId('ptc-sub')
    const ptcPrepared = await conversation.prepare(ptcAgent as never, [draft('owned-ptc', 'PTC 扩展')], undefined, { callId: subCallId, rootCallId })
    ptcEvents.push(
      { seq: 1, type: 'tool/ptc-dispatch', data: { rootCallId, subCallId, isError: false, content: [{ type: 'text', text: JSON.stringify(ptcPrepared) }] } },
      { seq: 2, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: rootCallId, source: { kind: 'tool', callId: rootCallId }, content: [{ type: 'text', text: '已处理完毕' }], isError: false } } },
      { seq: 3, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已处理完毕' }] } } },
      { seq: 4, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } },
    )
    await expect(conversation.confirm(ptcAgent as never, undefined, { callId: CallId('ptc-confirm'), rootCallId: CallId('ptc-confirm') }))
      .rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
    expect(publish).not.toHaveBeenCalled()

    // 2. Unpresented prompt
    const unpresentedEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    const unpresentedAgent = { id: 'session-unpresented', session: { get events() { return unpresentedEvents } } }
    const upCallId = CallId('up-prepare')
    const upPrepared = await conversation.prepare(unpresentedAgent as never, [draft('owned-up', '未展示扩展')], undefined, { callId: upCallId, rootCallId: upCallId })
    appendToolResult(unpresentedEvents, upCallId, upPrepared)
    unpresentedEvents.push({ seq: unpresentedEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } })
    await expect(conversation.confirm(unpresentedAgent as never, undefined, { callId: CallId('up-confirm'), rootCallId: CallId('up-confirm') }))
      .rejects.toMatchObject({ code: 'confirmation-not-presented' })
    expect(publish).not.toHaveBeenCalled()

    // 3. Refusal reply
    const rejectEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布' }] } },
    ]
    const rejectAgent = { id: 'session-reject', session: { get events() { return rejectEvents } } }
    const rejCallId = CallId('rej-prepare')
    const rejPrepared = await conversation.prepare(rejectAgent as never, [draft('owned-rej', '取消扩展')], undefined, { callId: rejCallId, rootCallId: rejCallId })
    recordPreparedAndPrompt(rejectEvents, rejCallId, rejPrepared)
    rejectEvents.push({ seq: rejectEvents.length + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '取消，先不发布了' }] } })
    await expect(conversation.confirm(rejectAgent as never, undefined, { callId: CallId('rej-confirm'), rootCallId: CallId('rej-confirm') }))
      .rejects.toMatchObject({ code: 'confirmation-rejected' })
    expect(publish).not.toHaveBeenCalled()
  })

  it('allows natural approval after an unrelated follow-up question without deadlocking, and blocks resurrection after discardAgent/dispose', async () => {
    const publish = vi.fn(async (input: ArkmeMyExtensionPublishInput) => ({
      extension_id: `ext-${input.ownedRef}`, version: input.version, status: 'published' as const,
    }))
    let releasePreflight!: () => void
    let markPreflightStarted!: () => void
    const preflightGate = new Promise<void>(resolve => { releasePreflight = resolve })
    const preflightStarted = new Promise<void>(resolve => { markPreflightStarted = resolve })
    let delayNext = false

    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => {
        if (delayNext) {
          markPreflightStarted()
          await preflightGate
        }
        return preparedV2(input)
      },
      publish,
      now: () => 1_000,
    })

    // 1. Unrelated follow-up -> re-present -> natural approval succeeds exactly once (R1-005)
    const events: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布扩展' }] } },
    ]
    const agent = { id: 'session-followup', session: { get events() { return events } } }
    const prepCall = CallId('followup-prep')
    const prepared = await conversation.prepare(agent as never, [draft('owned-follow', '跟进扩展')], undefined, { callId: prepCall, rootCallId: prepCall })
    recordPreparedAndPrompt(events, prepCall, prepared)
    events.push({ seq: Number(events.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这个会公开吗？' }] } })
    await expect(conversation.confirm(agent as never, undefined, { callId: CallId('followup-conf-1'), rootCallId: CallId('followup-conf-1') }))
      .rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
    expect(publish).not.toHaveBeenCalled()

    // Error tool/result from failed confirm + turn/end + assistant answers & re-presents full question
    const baseSeq = Number(events.at(-1)?.seq ?? -1)
    events.push(
      { seq: baseSeq + 1, type: 'tool/result', surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: CallId('followup-conf-1'), source: { kind: 'tool', callId: CallId('followup-conf-1') }, content: [{ type: 'text', text: '需要确认' }], isError: true } } },
      { seq: baseSeq + 2, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
      { seq: baseSeq + 3, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `仅自己可见。${prepared.question}` }] } } },
      { seq: baseSeq + 4, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这个可以直接发出去' }] } },
    )
    const ok = await conversation.confirm(agent as never, undefined, { callId: CallId('followup-conf-2'), rootCallId: CallId('followup-conf-2') })
    expect(ok.status).toBe('published')
    expect(publish).toHaveBeenCalledOnce()

    // 2. discardAgent while preflight is in-flight prevents resurrecting pending entry (R1-007)
    delayNext = true
    const raceAgent = { id: 'session-race', session: { events: [] } }
    const pendingPrep = conversation.prepare(raceAgent as never, [draft('owned-race', '竞态扩展')])
    await preflightStarted
    conversation.discardAgent('session-race')
    releasePreflight()
    await expect(pendingPrep).rejects.toThrow(/已变化/)
    await expect(conversation.confirm(raceAgent as never)).rejects.toThrow('当前没有等待确认的扩展发布批次')
    expect(publish).toHaveBeenCalledOnce()

    // 3. R2-006 + R2-003: real session/event lifecycle preserves pending across clarifying question + turn/end
    //    and accepts natural Chinese/English approvals while rejecting conditional/changed-scope replies.
    delayNext = false
    const liveEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布扩展' }] } },
    ]
    const liveSession = { id: 'session-live-followup', get events() { return liveEvents } }
    const liveAgent = { id: 'session-live-followup', session: liveSession }
    const livePrepCall = CallId('live-prep')
    const livePrepared = await conversation.prepare(liveAgent as never, [draft('owned-live', '实时追问扩展')], undefined, { callId: livePrepCall, rootCallId: livePrepCall })
    const emitEvent = (ev: Record<string, unknown>) => {
      liveEvents.push(ev)
      conversation.observeSessionEvent(liveSession as never, ev as never)
    }
    emitEvent({ seq: 1, type: 'tool/result', surfaceOp: 'append', data: { turn: 0, step: 1, message: { role: 'tool', toolCallId: livePrepCall, source: { kind: 'tool', callId: livePrepCall }, content: [{ type: 'text', text: JSON.stringify(livePrepared) }], isError: false } } })
    emitEvent({ seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: livePrepared.question }] } } })
    emitEvent({ seq: 3, type: 'turn/end', data: { turn: 0, reason: 'completed' } })
    // User asks clarifying question — assistant does NOT call confirm yet, answers & re-presents, turn ends!
    emitEvent({ seq: 4, type: 'user/message', data: { id: 'u-q', source: { kind: 'user' }, content: [{ type: 'text', text: '这个会公开吗？' }] } })
    emitEvent({ seq: 5, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `仅自己可见。${livePrepared.question}` }] } } })
    emitEvent({ seq: 6, type: 'turn/end', data: { turn: 1, reason: 'completed' } })
    // Next turn: user replies naturally in English; assistant calls confirm ONCE!
    emitEvent({ seq: 7, type: 'user/message', data: { id: 'u-ok', source: { kind: 'user' }, content: [{ type: 'text', text: 'Go ahead and publish it.' }] } })
    const liveResult = await conversation.confirm(liveAgent as never, undefined, { callId: CallId('live-conf'), rootCallId: CallId('live-conf') })
    expect(liveResult.status).toBe('published')
    expect(publish).toHaveBeenCalledTimes(2)

    // Conditional reply with visibility constraint must NOT auto-approve
    const condEvents: Array<Record<string, unknown>> = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布扩展' }] } },
    ]
    const condAgent = { id: 'session-cond', session: { get events() { return condEvents } } }
    const condPrepCall = CallId('cond-prep')
    const condPrepared = await conversation.prepare(condAgent as never, [draft('owned-cond', '条件测试')], undefined, { callId: condPrepCall, rootCallId: condPrepCall })
    recordPreparedAndPrompt(condEvents, condPrepCall, condPrepared)
    condEvents.push({ seq: Number(condEvents.at(-1)?.seq ?? -1) + 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Yes, publish it only if private.' }] } })
    await expect(conversation.confirm(condAgent as never, undefined, { callId: CallId('cond-conf'), rootCallId: CallId('cond-conf') }))
      .rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it('classifies whole sentences cleanly across now/difference/cancellation replies and enforces batch count binding (R3-002/R3-004)', async () => {
    const publish = vi.fn(async (input: ArkmeMyExtensionPublishInput) => ({
      extension_id: `ext-${input.ownedRef}`, version: input.version, status: 'published' as const,
    }))
    const conversation = new ArkmeExtensionPublishConversation({
      preflight: async input => preparedV2(input, `fp:${input.ownedRef}`),
      publish,
      now: () => 1_000,
    })

    const runLiveSession = async (id: string, drafts: ReturnType<typeof draft>[]) => {
      const events: Array<Record<string, unknown>> = [
        { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '发布扩展' }] } },
      ]
      const session = { id, get events() { return events } }
      const agent = { id, session }
      const emit = (ev: Record<string, unknown>) => {
        events.push(ev)
        conversation.observeSessionEvent(session as never, ev as never)
      }
      const nextSeq = () => Number(events.at(-1)?.seq ?? -1) + 1
      const prepCall = CallId(`${id}-prep`)
      const prepared = await conversation.prepare(agent as never, drafts, undefined, { callId: prepCall, rootCallId: prepCall })
      emit({ seq: nextSeq(), type: 'tool/result', surfaceOp: 'append', data: { turn: 0, step: 1, message: { role: 'tool', toolCallId: prepCall, source: { kind: 'tool', callId: prepCall }, content: [{ type: 'text', text: JSON.stringify(prepared) }], isError: false } } })
      emit({ seq: nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: prepared.question }] } } })
      emit({ seq: nextSeq(), type: 'turn/end', data: { turn: 0, reason: 'completed' } })
      return { agent, events, prepared, emit, nextSeq }
    }

    // 1. "Please publish it now" approves without tripping on `no` inside `now`
    const nowCtx = await runLiveSession('r3-now', [draft('owned-now', '即时发布')])
    nowCtx.emit({ seq: nowCtx.nextSeq(), type: 'user/message', data: { id: 'u-now', source: { kind: 'user' }, content: [{ type: 'text', text: 'Please publish it now' }] } })
    const nowRes = await conversation.confirm(nowCtx.agent as never, undefined, { callId: CallId('r3-now-c'), rootCallId: CallId('r3-now-c') })
    expect(nowRes.published).toBe(1)

    // 2. Clarifying questions containing `别` (`区别`) and `cancel` (`cancellation`) preserve pending
    const askCtx = await runLiveSession('r3-ask', [draft('owned-ask-1', '版本一'), draft('owned-ask-2', '版本二')])
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'user/message', data: { id: 'u-diff', source: { kind: 'user' }, content: [{ type: 'text', text: '两个版本有什么区别？' }] } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `说明一。${askCtx.prepared.question}` }] } } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'turn/end', data: { turn: 1, reason: 'completed' } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'user/message', data: { id: 'u-cancel-word', source: { kind: 'user' }, content: [{ type: 'text', text: '什么是 cancellation？' }] } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `说明二。${askCtx.prepared.question}` }] } } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'turn/end', data: { turn: 2, reason: 'completed' } })
    askCtx.emit({ seq: askCtx.nextSeq(), type: 'user/message', data: { id: 'u-ok-2', source: { kind: 'user' }, content: [{ type: 'text', text: '这两个都可以发出去' }] } })
    const askRes = await conversation.confirm(askCtx.agent as never, undefined, { callId: CallId('r3-ask-c'), rootCallId: CallId('r3-ask-c') })
    expect(askRes.published).toBe(2)

    // 3. Explicit "No, cancel" rejects and destroys pending
    const rejCtx = await runLiveSession('r3-rej', [draft('owned-rej-en', '拒绝测试')])
    rejCtx.emit({ seq: rejCtx.nextSeq(), type: 'user/message', data: { id: 'u-no-cancel', source: { kind: 'user' }, content: [{ type: 'text', text: 'No, cancel' }] } })
    await expect(conversation.confirm(rejCtx.agent as never, undefined, { callId: CallId('r3-rej-c'), rootCallId: CallId('r3-rej-c') }))
      .rejects.toMatchObject({ code: 'confirmation-rejected' })

    // 4. R3-004: 3 extensions reject partial/mismatched counts and approve exact 3 or 全部发布
    const countBefore = publish.mock.calls.length
    const threeCtx = await runLiveSession('r3-three', [draft('t1', '一'), draft('t2', '二'), draft('t3', '三')])
    for (const partialReply of ['这两个都可以发出去', 'Publish both', 'Publish these two', '只发第1个']) {
      threeCtx.emit({ seq: threeCtx.nextSeq(), type: 'user/message', data: { id: `u-${partialReply}`, source: { kind: 'user' }, content: [{ type: 'text', text: partialReply }] } })
      await expect(conversation.confirm(threeCtx.agent as never, undefined, { callId: CallId(`c-${partialReply}`), rootCallId: CallId(`c-${partialReply}`) }))
        .rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
      expect(publish).toHaveBeenCalledTimes(countBefore)
      threeCtx.emit({ seq: threeCtx.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: threeCtx.prepared.question }] } } })
    }
    threeCtx.emit({ seq: threeCtx.nextSeq(), type: 'user/message', data: { id: 'u-all-3', source: { kind: 'user' }, content: [{ type: 'text', text: '这三个都可以发出去' }] } })
    const threeRes = await conversation.confirm(threeCtx.agent as never, undefined, { callId: CallId('r3-three-ok'), rootCallId: CallId('r3-three-ok') })
    expect(threeRes.published).toBe(3)

    const allCtx = await runLiveSession('r3-all', [draft('a1', '甲'), draft('a2', '乙'), draft('a3', '丙')])
    allCtx.emit({ seq: allCtx.nextSeq(), type: 'user/message', data: { id: 'u-pub-all', source: { kind: 'user' }, content: [{ type: 'text', text: '全部发布' }] } })
    const allRes = await conversation.confirm(allCtx.agent as never, undefined, { callId: CallId('r3-all-ok'), rootCallId: CallId('r3-all-ok') })
    expect(allRes.published).toBe(3)
    expect(publish).toHaveBeenCalledTimes(countBefore + 6)

    // 5. 1 extension rejects "这两个都可以发出去" and accepts "发吧" / "不要紧，发吧"
    const oneCtx = await runLiveSession('r3-one-mismatch', [draft('o1', '单个')])
    oneCtx.emit({ seq: oneCtx.nextSeq(), type: 'user/message', data: { id: 'u-two-for-one', source: { kind: 'user' }, content: [{ type: 'text', text: '这两个都可以发出去' }] } })
    await expect(conversation.confirm(oneCtx.agent as never, undefined, { callId: CallId('r3-one-bad'), rootCallId: CallId('r3-one-bad') }))
      .rejects.toThrow('需要用户在准备发布后的新消息中明确确认')
    expect(publish).toHaveBeenCalledTimes(countBefore + 6)
    oneCtx.emit({ seq: oneCtx.nextSeq(), type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: oneCtx.prepared.question }] } } })
    oneCtx.emit({ seq: oneCtx.nextSeq(), type: 'user/message', data: { id: 'u-send-it', source: { kind: 'user' }, content: [{ type: 'text', text: '不要紧，发吧' }] } })
    const oneRes = await conversation.confirm(oneCtx.agent as never, undefined, { callId: CallId('r3-one-ok'), rootCallId: CallId('r3-one-ok') })
    expect(oneRes.published).toBe(1)
  })
})
