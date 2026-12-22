import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchiveSummary,
} from '../src/dingtalk-archive-contract.js'

const { callArkmeMock } = vi.hoisted(() => ({
  callArkmeMock: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: callArkmeMock,
}))

import {
  clearDingTalkArchiveSummaryCache,
  getCachedDingTalkArchiveSummary,
  refreshDingTalkArchiveSummary,
  registerDingTalkArchivePollConsumer,
} from '../src/client/dingtalk-archive-store.js'
import { ArkmeDingTalkArchiveSidebarEntry } from '../src/client/ArkmeDingTalkArchiveSidebarEntry.js'
import { ArkmeDingTalkArchiveSurface } from '../src/client/ArkmeDingTalkArchiveSurface.js'

const HEX_SCOPE = 'a'.repeat(64)
const HEX_CID_1 = 'b'.repeat(64)
const HEX_CID_2 = 'c'.repeat(64)
const HEX_MID_1 = 'd'.repeat(64)
const HEX_MID_2 = 'e'.repeat(64)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSummary(overrides: Partial<ArkmeDingTalkArchiveSummary> = {}): ArkmeDingTalkArchiveSummary {
  return {
    state: 'importing',
    hasArchive: true,
    serverTime: 1_766_390_050_000,
    activeBatches: [{
      batchId: '65f000000000000000000001',
      status: 'uploading',
      digest: '1'.repeat(64),
      scope: HEX_SCOPE,
      cutoff: '2026-12-12T00:00:00+08:00',
      gaps: 0,
      includeFiles: true,
      total: 1000,
      partCount: 4,
      createdAt: 1_766_390_000_000,
      updatedAt: 1_766_390_040_000,
      received: 400,
      added: 400,
      existing: 0,
      placeholders: 0,
      files: 1,
      bytes: 512,
    }],
    completedBatches: 0,
    deletingBatches: 0,
    completedMessages: 0,
    completedMessagesExact: true,
    uploadingReceived: 400,
    uploadingTotal: 1000,
    uploadingAdded: 400,
    canReadProgressive: true,
    ...overrides,
  }
}

function makeChat(cid: string, name: string, count = 5): ArkmeDingTalkArchiveChat {
  return {
    scope: HEX_SCOPE,
    cid,
    kind: 'group',
    chat: name,
    count,
    lastAt: 1_766_300_000_000,
  }
}

function makeMessage(mid: string, text: string, overrides: Partial<ArkmeDingTalkArchiveMessage> = {}): ArkmeDingTalkArchiveMessage {
  return {
    scope: HEX_SCOPE,
    cid: HEX_CID_1,
    mid,
    chat: '研发群',
    kind: 'group',
    sentAt: 1_766_300_000_000,
    typ: 'text',
    sender: '张三',
    senderKey: 'u1',
    text,
    display: 'text',
    filesAvailable: false,
    filesPending: false,
    attachments: [],
    ...overrides,
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function createFakeDomEnv() {
  const docListeners = new Map<string, Set<() => void>>()
  const winListeners = new Map<string, Set<() => void>>()
  let hidden = false

  const fakeDocument = {
    get hidden() {
      return hidden
    },
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      docListeners.get(type)?.delete(fn)
    }),
    createElement: vi.fn(),
  }

  const fakeWindow = {
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type)!.add(fn)
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      winListeners.get(type)?.delete(fn)
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
  }

  vi.stubGlobal('document', fakeDocument)
  vi.stubGlobal('window', fakeWindow)

  return {
    fakeDocument,
    fakeWindow,
    setHidden(value: boolean) {
      hidden = value
      for (const fn of docListeners.get('visibilitychange') ?? []) fn()
    },
    emitFocus() {
      for (const fn of winListeners.get('focus') ?? []) fn()
    },
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : textOf(child)))
    .join('')
}

function findButtonByText(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const buttons = renderer.root.findAllByType('button')
  const match = buttons.find(btn => textOf(btn).trim() === label)
  if (!match) {
    throw new Error(`Button "${label}" not found among: ${buttons.map(btn => textOf(btn).trim()).join(', ')}`)
  }
  return match
}

describe('dingtalk-archive-store', () => {
  beforeEach(() => {
    callArkmeMock.mockReset()
    clearDingTalkArchiveSummaryCache()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T01:00:00.000Z'))
  })

  afterEach(() => {
    clearDingTalkArchiveSummaryCache()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('deduplicates importing poll timer across consumers, pauses when hidden, and resumes on focus/visible', async () => {
    const env = createFakeDomEnv()
    callArkmeMock.mockResolvedValue(makeSummary({ uploadingReceived: 400 }))

    const stopA = registerDingTalkArchivePollConsumer('prod:11')
    const stopB = registerDingTalkArchivePollConsumer('prod:11')
    await refreshDingTalkArchiveSummary('prod:11', { force: true })
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // Single 12s poll fires once even with two registered consumers.
    await vi.advanceTimersByTimeAsync(12_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(2)

    // Hide document -> pauses polling completely.
    env.setHidden(true)
    await vi.advanceTimersByTimeAsync(36_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(2)

    // Becoming visible immediately refreshes and restarts the 12s schedule.
    env.setHidden(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(callArkmeMock).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(12_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(4)

    stopA()
    stopB()
    await vi.advanceTimersByTimeAsync(24_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(4)
  })

  it('rechecks ready summary on focus only after 60s and never polls disabled accounts', async () => {
    const env = createFakeDomEnv()
    callArkmeMock.mockResolvedValue(makeSummary({
      state: 'ready',
      activeBatches: [],
      completedBatches: 1,
      completedMessages: 120,
      uploadingReceived: 0,
      uploadingTotal: 0,
    }))

    const stop = registerDingTalkArchivePollConsumer('prod:11')
    await refreshDingTalkArchiveSummary('prod:11', { force: true })
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // Within 60s, focus does not re-fetch.
    vi.advanceTimersByTime(30_000)
    env.emitFocus()
    await Promise.resolve()
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // After 60s, focus triggers one recheck.
    vi.advanceTimersByTime(31_000)
    env.emitFocus()
    await Promise.resolve()
    await Promise.resolve()
    expect(callArkmeMock).toHaveBeenCalledTimes(2)

    // Disabled state stops all future focus/timer fetches.
    callArkmeMock.mockResolvedValueOnce(makeSummary({ state: 'disabled', hasArchive: false, activeBatches: [] }))
    await refreshDingTalkArchiveSummary('prod:11', { force: true })
    expect(callArkmeMock).toHaveBeenCalledTimes(3)

    vi.advanceTimersByTime(120_000)
    env.emitFocus()
    await Promise.resolve()
    expect(callArkmeMock).toHaveBeenCalledTimes(3)
    stop()
  })

  it('aborts in-flight fetch, wipes cache, and discards late responses on account switch', async () => {
    const first = deferred<ArkmeDingTalkArchiveSummary>()
    let capturedSignal: AbortSignal | undefined
    callArkmeMock
      .mockImplementationOnce((_op: string, _params: unknown, signal?: AbortSignal) => {
        capturedSignal = signal
        return first.promise
      })
      .mockResolvedValueOnce(makeSummary({ state: 'empty', hasArchive: false, activeBatches: [] }))

    const pendingFirst = refreshDingTalkArchiveSummary('prod:11', { force: true })
    expect(capturedSignal?.aborted).toBe(false)

    const secondResult = await refreshDingTalkArchiveSummary('prod:22', { force: true })
    expect(capturedSignal?.aborted).toBe(true)
    expect(secondResult?.state).toBe('empty')
    expect(getCachedDingTalkArchiveSummary('prod:11')).toBeUndefined()
    expect(getCachedDingTalkArchiveSummary('prod:22')?.state).toBe('empty')

    // Late resolution from previous account must be dropped.
    first.resolve(makeSummary({ state: 'importing' }))
    await expect(pendingFirst).resolves.toBeUndefined()
    expect(getCachedDingTalkArchiveSummary('prod:22')?.state).toBe('empty')
  })

  it('recovers automatically with bounded backoff after initial summary failure and pauses while hidden', async () => {
    const env = createFakeDomEnv()
    callArkmeMock
      .mockRejectedValueOnce(new Error('temporary offline'))
      .mockResolvedValueOnce(makeSummary({ state: 'ready', activeBatches: [], completedBatches: 1, completedMessages: 42 }))

    const stop = registerDingTalkArchivePollConsumer('prod:11')
    await expect(refreshDingTalkArchiveSummary('prod:11', { force: true })).resolves.toBeUndefined()
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // Hide before 15s backoff fires -> timer cleared, no request while hidden.
    env.setHidden(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(callArkmeMock).toHaveBeenCalledTimes(1)

    // Become visible -> immediately retries and recovers ready summary.
    env.setHidden(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(callArkmeMock).toHaveBeenCalledTimes(2)
    expect(getCachedDingTalkArchiveSummary('prod:11')?.state).toBe('ready')
    stop()
  })
})

describe('ArkmeDingTalkArchiveSidebarEntry', () => {
  it('hides for undefined, disabled, and empty summaries', () => {
    for (const summary of [
      undefined,
      makeSummary({ state: 'disabled', hasArchive: false, activeBatches: [] }),
      makeSummary({ state: 'empty', hasArchive: false, activeBatches: [] }),
    ]) {
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          <ArkmeDingTalkArchiveSidebarEntry summary={summary} selected={false} onClick={() => {}} />,
        )
      })
      expect(renderer.toJSON()).toBeNull()
      act(() => { renderer.unmount() })
    }
  })

  it('renders privacy attributes, importing progress, and completed exact/approximate labels', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSidebarEntry
          summary={makeSummary({ uploadingReceived: 400, uploadingTotal: 1000 })}
          selected={false}
          onClick={() => {}}
        />,
      )
    })
    const wrapper = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-entry': 'importing' })
    expect(wrapper.props['data-sensitive']).toBe('true')
    expect(wrapper.props['data-sentry-block']).toBe('true')
    expect(textOf(wrapper)).toContain('导入中 40%')
    expect(textOf(wrapper)).toContain('400 / 1,000 条')

    act(() => {
      renderer.update(
        <ArkmeDingTalkArchiveSidebarEntry
          summary={makeSummary({
            state: 'ready',
            activeBatches: [],
            completedBatches: 2,
            completedMessages: 500,
            completedMessagesExact: false,
          })}
          selected={true}
          onClick={() => {}}
        />,
      )
    })
    const readyWrapper = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-entry': 'ready' })
    expect(textOf(readyWrapper)).toContain('私密')
    expect(textOf(readyWrapper)).toContain('2 批（500+ 条）')
    act(() => { renderer.unmount() })
  })
})

describe('ArkmeDingTalkArchiveSurface', () => {
  beforeEach(() => {
    callArkmeMock.mockReset()
    clearDingTalkArchiveSummaryCache()
    createFakeDomEnv()
  })

  afterEach(() => {
    clearDingTalkArchiveSummaryCache()
    vi.unstubAllGlobals()
  })

  it('defers fetch until active, clears stale items on fresh query, retries failedCursor vs stale_preview, deduplicates pages, and refreshes active context', async () => {
    const delayedMessages = deferred<{ items: ArkmeDingTalkArchiveMessage[]; cursor?: string }>()
    let messageCallCount = 0
    let contextCallCount = 0

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') {
        return Promise.resolve(makeSummary())
      }
      if (op === 'dingtalk.archive.chats') {
        if (!params.cursor) {
          return Promise.resolve({
            items: [makeChat(HEX_CID_1, '研发群', 10)],
            cursor: 'chat-c1',
          })
        }
        return Promise.resolve({
          items: [makeChat(HEX_CID_1, '研发群', 10), makeChat(HEX_CID_2, '产品群', 3)],
          cursor: undefined,
        })
      }
      if (op === 'dingtalk.archive.messages') {
        messageCallCount += 1
        if (messageCallCount === 1) {
          return Promise.resolve({
            items: [makeMessage(HEX_MID_1, '首批已入库消息')],
            cursor: 'msg-c1',
          })
        }
        if (messageCallCount === 2) {
          // Transient error on cursor msg-c1 -> should keep failedCursor = 'msg-c1'
          return Promise.reject(new Error('临时网络超时'))
        }
        if (messageCallCount === 3) {
          // Retry with msg-c1 -> returns overlapping HEX_MID_1 + new HEX_MID_2
          return Promise.resolve({
            items: [makeMessage(HEX_MID_1, '首批已入库消息'), makeMessage(HEX_MID_2, '第二页消息')],
            cursor: 'msg-c2',
          })
        }
        if (messageCallCount === 4) {
          // stale_preview on msg-c2 -> retry must reset cursor to undefined
          return Promise.reject(new Error('分页游标已变化，请从头刷新'))
        }
        if (messageCallCount === 5) {
          // Fresh query from head -> hold open to verify stale items cleared immediately
          return delayedMessages.promise
        }
        return Promise.resolve({ items: [makeMessage(HEX_MID_2, '刷新后消息')], cursor: undefined })
      }
      if (op === 'dingtalk.archive.context') {
        contextCallCount += 1
        return Promise.resolve([makeMessage(HEX_MID_1, `上下文版本 ${contextCallCount}`)])
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<ArkmeDingTalkArchiveSurface accountKey="prod:11" active={false} />)
    })
    await flushMicrotasks()
    expect(callArkmeMock).not.toHaveBeenCalled()

    // Activate surface -> loads summary, chats, and messages with includeUploading: true.
    act(() => {
      renderer.update(<ArkmeDingTalkArchiveSurface accountKey="prod:11" active={true} />)
    })
    await flushMicrotasks()

    const root = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-surface': 'true' })
    expect(root.props['data-sensitive']).toBe('true')
    expect(root.props['data-sentry-block']).toBe('true')
    expect(callArkmeMock).toHaveBeenCalledWith(
      'dingtalk.archive.chats',
      expect.objectContaining({ includeUploading: true }),
      expect.any(AbortSignal),
    )
    expect(callArkmeMock).toHaveBeenCalledWith(
      'dingtalk.archive.messages',
      expect.objectContaining({ includeUploading: true }),
      expect.any(AbortSignal),
    )

    // Load more chats -> deduplicates overlapping HEX_CID_1.
    await act(async () => {
      findButtonByText(renderer, '加载更多会话').props.onClick()
    })
    await flushMicrotasks()
    expect(renderer.root.findAllByType('button').filter(btn => textOf(btn).includes('研发群'))).toHaveLength(1)
    expect(renderer.root.findAllByType('button').filter(btn => textOf(btn).includes('产品群'))).toHaveLength(1)

    // Load more messages -> transient failure -> retry passes msg-c1 -> deduplicates HEX_MID_1.
    await act(async () => {
      findButtonByText(renderer, '加载更多').props.onClick()
    })
    await flushMicrotasks()
    await act(async () => {
      findButtonByText(renderer, '重试').props.onClick()
    })
    await flushMicrotasks()
    expect(callArkmeMock).toHaveBeenLastCalledWith(
      'dingtalk.archive.messages',
      expect.objectContaining({ cursor: 'msg-c1' }),
      expect.any(AbortSignal),
    )
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-message': HEX_MID_1 })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-message': HEX_MID_2 })).toHaveLength(1)

    // Next page hits stale_preview -> clicking 从头刷新 clears stale items immediately and sends no cursor.
    await act(async () => {
      findButtonByText(renderer, '加载更多').props.onClick()
    })
    await flushMicrotasks()
    await act(async () => {
      findButtonByText(renderer, '从头刷新').props.onClick()
    })
    expect(renderer.root.findAllByType('article')).toHaveLength(0)
    const freshCallArgs = callArkmeMock.mock.calls.at(-1)!
    expect(freshCallArgs[0]).toBe('dingtalk.archive.messages')
    expect(freshCallArgs[1]).not.toHaveProperty('cursor')

    delayedMessages.resolve({ items: [makeMessage(HEX_MID_1, '最新消息')], cursor: undefined })
    await flushMicrotasks()

    // Jump into context view -> clicking 刷新 refreshes context instead of dropping back to list.
    await act(async () => {
      findButtonByText(renderer, '查看上下文').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).toContain('上下文版本 1')

    await act(async () => {
      findButtonByText(renderer, '刷新').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).toContain('上下文版本 2')

    act(() => { renderer.unmount() })
  })

  it('aborts attachment blob save if unmounted while SHA-256 verification is still running', async () => {
    const payload = new TextEncoder().encode('dingtalk-attachment-bytes')
    const base64 = Buffer.from(payload).toString('base64')
    const expectedDigest = new Uint8Array(32).fill(0xab)
    const expectedHex = 'ab'.repeat(32)
    const digestDeferred = deferred<ArrayBuffer>()

    const createObjectURL = vi.fn(() => 'blob:should-not-happen')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.stubGlobal('crypto', {
      subtle: {
        digest: vi.fn(() => digestDeferred.promise),
      },
    })

    callArkmeMock.mockImplementation((op: string) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.chats') return Promise.resolve({ items: [], cursor: undefined })
      if (op === 'dingtalk.archive.messages') {
        return Promise.resolve({
          items: [
            makeMessage(HEX_MID_1, '带附件消息', {
              filesAvailable: true,
              attachments: [{
                sha256: expectedHex,
                size: payload.byteLength,
                name: 'report.pdf',
                gap: '',
                available: true,
                pending: false,
              }],
            }),
          ],
          cursor: undefined,
        })
      }
      if (op === 'dingtalk.archive.download-chunk') {
        return Promise.resolve({ offset: payload.byteLength, data: base64 })
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<ArkmeDingTalkArchiveSurface accountKey="prod:11" active={true} />)
    })
    await flushMicrotasks()

    // Start download -> pauses inside crypto.subtle.digest.
    act(() => {
      findButtonByText(renderer, '下载原件').props.onClick()
    })
    await flushMicrotasks()

    // Unmount before digest resolves -> must not create blob or trigger download.
    act(() => { renderer.unmount() })
    digestDeferred.resolve(expectedDigest.buffer)
    await Promise.resolve()
    await Promise.resolve()

    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('clears previous context body when jumping to a different target that fails', async () => {
    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.chats') return Promise.resolve({ items: [], cursor: undefined })
      if (op === 'dingtalk.archive.messages') {
        return Promise.resolve({ items: [makeMessage(HEX_MID_1, '消息 A')], cursor: undefined })
      }
      if (op === 'dingtalk.archive.context') {
        if (params.around === HEX_MID_1) {
          return Promise.resolve([
            makeMessage(HEX_MID_1, '上下文 A 正文'),
            makeMessage(HEX_MID_2, '邻居消息 B'),
          ])
        }
        return Promise.reject(new Error('上下文 B 读取失败'))
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<ArkmeDingTalkArchiveSurface accountKey="prod:11" active={true} />)
    })
    await flushMicrotasks()

    await act(async () => {
      findButtonByText(renderer, '查看上下文').props.onClick()
    })
    await flushMicrotasks()
    const root = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-surface': 'true' })
    expect(textOf(root)).toContain('上下文 A 正文')

    // Jump to message B's context, which fails -> old context A body must be cleared.
    await act(async () => {
      findButtonByText(renderer, '查看上下文').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).not.toContain('上下文 A 正文')
    expect(textOf(root)).toContain('上下文 B 读取失败')

    act(() => { renderer.unmount() })
  })
})
