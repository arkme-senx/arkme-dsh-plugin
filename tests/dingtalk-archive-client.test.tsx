import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchiveSummary,
} from '../src/dingtalk-archive-contract.js'

const { callArkmeMock, openSessionAttachmentPreviewMock, closeAttachmentPreviewSourceMock } = vi.hoisted(() => ({
  callArkmeMock: vi.fn(),
  openSessionAttachmentPreviewMock: vi.fn(),
  closeAttachmentPreviewSourceMock: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: callArkmeMock,
}))

vi.mock('../src/client/ArkmeRichContent.js', () => ({
  ArkmeMediaPreview: () => null,
  arkmeContentMediaUrl: (block: { mediaRef?: string }) => `/api/media/${encodeURIComponent(block.mediaRef ?? '')}`,
  openSessionAttachmentPreview: openSessionAttachmentPreviewMock,
}))

vi.mock('../src/client/attachment-preview-window.js', () => ({
  closeAttachmentPreviewSource: closeAttachmentPreviewSourceMock,
}))

import {
  clearDingTalkArchiveSummaryCache,
  dingTalkArchiveDirectoryStore,
  getCachedDingTalkArchiveSummary,
  isDingTalkImportStalled,
  refreshDingTalkArchiveSummary,
  registerDingTalkArchivePollConsumer,
} from '../src/client/dingtalk-archive-store.js'
import { ArkmeDingTalkArchiveDirectory } from '../src/client/ArkmeDingTalkArchiveDirectory.js'
import { ArkmeDingTalkArchiveSidebarEntry } from '../src/client/ArkmeDingTalkArchiveSidebarEntry.js'
import { ArkmeDingTalkArchiveSurface, inferDirectSelfSenderKey } from '../src/client/ArkmeDingTalkArchiveSurface.js'

const HEX_SCOPE = 'a'.repeat(64)
const HEX_CID_1 = 'b'.repeat(64)
const HEX_CID_2 = 'c'.repeat(64)
const HEX_MID_1 = 'd'.repeat(64)
const HEX_MID_2 = 'e'.repeat(64)
const HEX_SELF_KEY = 'f'.repeat(64)
const HEX_PEER_KEY = '1'.repeat(64)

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

function makeChat(
  cid: string,
  name: string,
  count = 5,
  overrides: Partial<ArkmeDingTalkArchiveChat> = {},
): ArkmeDingTalkArchiveChat {
  return {
    scope: HEX_SCOPE,
    cid,
    kind: 'group',
    chat: name,
    count,
    lastAt: 1_766_300_000_000,
    lastSender: '张三',
    lastText: '最新一条讨论',
    lastTyp: 'text',
    lastDisplay: 'text',
    ...overrides,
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
    expect(textOf(readyWrapper)).toContain('钉钉归档')
    expect(textOf(readyWrapper)).toContain('2 批（500+ 条）· 仅本人可见')
    act(() => { renderer.unmount() })
  })

  it('handles malformed summary payloads safely, preserves active progress on transient corruption, and recovers after idle window', async () => {
    vi.useFakeTimers()
    const env = createFakeDomEnv()
    try {
      callArkmeMock.mockReset()
      clearDingTalkArchiveSummaryCache()
      const unregister = registerDingTalkArchivePollConsumer('prod:999')

      // 1) Empty {} from older host/mock -> degrades safely without timer spam.
      callArkmeMock.mockResolvedValueOnce({} as unknown as ArkmeDingTalkArchiveSummary)
      const first = await refreshDingTalkArchiveSummary('prod:999', { force: true })
      expect(first).toBeUndefined()
      expect(getCachedDingTalkArchiveSummary('prod:999')).toBeUndefined()

      // Within 60s idle window, non-forced refresh short-circuits and focus does not spam RPC.
      const second = await refreshDingTalkArchiveSummary('prod:999')
      expect(second).toBeUndefined()
      await vi.advanceTimersByTimeAsync(20_000)
      env.emitFocus()
      await flushMicrotasks()
      expect(callArkmeMock).toHaveBeenCalledTimes(1)

      // 2) Semi-malformed payload with activeBatches:[null] is rejected by store and does not crash stalled check or sidebar entry.
      callArkmeMock.mockResolvedValueOnce({
        ...makeSummary({ state: 'importing' }),
        activeBatches: [null],
      } as unknown as ArkmeDingTalkArchiveSummary)
      await vi.advanceTimersByTimeAsync(45_000)
      env.emitFocus()
      await flushMicrotasks()
      expect(callArkmeMock).toHaveBeenCalledTimes(2)
      expect(getCachedDingTalkArchiveSummary('prod:999')).toBeUndefined()

      // 3) After 60s, if the focus recovery probe hits a transient network error, backoff retry still runs and recovers.
      const validImporting = makeSummary({ state: 'importing', uploadingReceived: 450, uploadingTotal: 1000 })
      callArkmeMock.mockRejectedValueOnce(new Error('network timeout'))
      callArkmeMock.mockResolvedValueOnce(validImporting)
      await vi.advanceTimersByTimeAsync(61_000)
      env.emitFocus()
      await flushMicrotasks()
      expect(getCachedDingTalkArchiveSummary('prod:999')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(15_000)
      await flushMicrotasks()
      expect(getCachedDingTalkArchiveSummary('prod:999')).toEqual(validImporting)

      // 4) Subsequent transient malformed payload during active importing preserves last valid summary instead of wiping it.
      callArkmeMock.mockResolvedValueOnce({} as unknown as ArkmeDingTalkArchiveSummary)
      await vi.advanceTimersByTimeAsync(12_000)
      await flushMicrotasks()
      expect(getCachedDingTalkArchiveSummary('prod:999')).toEqual(validImporting)

      unregister()

      // 5) Direct defensive guards on isDingTalkImportStalled and ArkmeDingTalkArchiveSidebarEntry.
      expect(isDingTalkImportStalled({
        ...makeSummary({ state: 'importing' }),
        activeBatches: [null as never],
      })).toBe(false)

      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          <ArkmeDingTalkArchiveSidebarEntry
            summary={{} as unknown as ArkmeDingTalkArchiveSummary}
            selected={false}
            onClick={() => undefined}
          />,
        )
      })
      expect(renderer.toJSON()).toBeNull()
      act(() => {
        renderer.update(
          <ArkmeDingTalkArchiveSidebarEntry
            summary={{ state: 'ready', activeBatches: [null] } as unknown as ArkmeDingTalkArchiveSummary}
            selected={false}
            onClick={() => undefined}
          />,
        )
      })
      expect(textOf(renderer.root)).toContain('已归档 0 批')
      act(() => { renderer.unmount() })
    } finally {
      clearDingTalkArchiveSummaryCache()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('ArkmeDingTalkArchiveDirectory', () => {
  beforeEach(() => {
    callArkmeMock.mockReset()
    clearDingTalkArchiveSummaryCache()
    dingTalkArchiveDirectoryStore.invalidate()
    createFakeDomEnv()
  })

  afterEach(() => {
    clearDingTalkArchiveSummaryCache()
    dingTalkArchiveDirectoryStore.invalidate()
    vi.unstubAllGlobals()
  })

  it('loads chats into secondary sidebar directory, deduplicates pagination, handles search scopes, and emits selection callbacks', async () => {
    const onBack = vi.fn()
    const onSelectChat = vi.fn()
    const onSearchAllMessages = vi.fn()

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') {
        return Promise.resolve(makeSummary())
      }
      if (op === 'dingtalk.archive.chats') {
        if (!params.cursor) {
          return Promise.resolve({
            items: [makeChat(HEX_CID_1, '研发群', 10)],
            cursor: 'chat-c1',
            selfSenderByScope: { [HEX_SCOPE]: HEX_SELF_KEY },
          })
        }
        return Promise.resolve({
          items: [
            makeChat(HEX_CID_1, '研发群', 10),
            makeChat(HEX_CID_2, '张三', 3, { kind: 'direct', lastSender: '张三', lastText: '单聊预览' }),
          ],
          cursor: undefined,
        })
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveDirectory
          accountKey="prod:11"
          activeTarget={{ kind: 'chat', chat: makeChat(HEX_CID_1, '研发群', 10) }}
          onBack={onBack}
          onSelectChat={onSelectChat}
          onSearchAllMessages={onSearchAllMessages}
        />,
      )
    })
    await flushMicrotasks()

    const root = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-directory': 'true' })
    expect(root.props['data-sensitive']).toBe('true')
    expect(root.props['data-sentry-block']).toBe('true')
    expect(textOf(root)).toContain('张三: 最新一条讨论')
    expect(textOf(root)).toContain('导入中 40%')

    // Load more chats -> deduplicates HEX_CID_1 and appends HEX_CID_2
    await act(async () => {
      findButtonByText(renderer, '加载更多对话').props.onClick()
    })
    await flushMicrotasks()
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-chat': HEX_CID_1 })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-chat': HEX_CID_2 })).toHaveLength(1)

    // Clicking a chat row emits onSelectChat
    await act(async () => {
      renderer.root.findByProps({ 'data-arkme-dingtalk-chat': HEX_CID_2 }).props.onClick()
    })
    expect(onSelectChat).toHaveBeenCalledWith(expect.objectContaining({ cid: HEX_CID_2, chat: '张三' }))

    // Typing a query reveals scope tabs; clicking 搜全部消息 emits onSearchAllMessages
    const searchInput = renderer.root.findByProps({ 'aria-label': '搜索钉钉归档' })
    await act(async () => {
      searchInput.props.onChange({ target: { value: '排期' } })
    })
    await act(async () => {
      findButtonByText(renderer, '搜全部消息').props.onClick()
    })
    expect(onSearchAllMessages).toHaveBeenCalledWith('排期')

    // Back button invokes onBack
    await act(async () => {
      renderer.root.findByProps({ 'data-arkme-dingtalk-directory-back': 'true' }).props.onClick()
    })
    expect(onBack).toHaveBeenCalledTimes(1)

    act(() => { renderer.unmount() })
  })

  it('clears stale cursor during same-query force refresh and rejects pagination until refresh settles (R2 F1)', async () => {
    let resolveRefresh!: (page: { items: ArkmeDingTalkArchiveChat[]; cursor?: string }) => void
    const refreshDeferred = new Promise<{ items: ArkmeDingTalkArchiveChat[]; cursor?: string }>(resolve => {
      resolveRefresh = resolve
    })
    const chatCalls: Array<{ cursor?: string }> = []
    let callIdx = 0

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') {
        return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      }
      if (op === 'dingtalk.archive.chats') {
        callIdx += 1
        chatCalls.push({ ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}) })
        if (callIdx === 1) {
          return Promise.resolve({
            items: [makeChat(HEX_CID_1, '旧研发群', 10)],
            cursor: 'stale-c1',
          })
        }
        return refreshDeferred
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveDirectory
          accountKey="prod:11"
          activeTarget={undefined}
          onBack={() => undefined}
          onSelectChat={() => undefined}
          onSearchAllMessages={() => undefined}
        />,
      )
    })
    await flushMicrotasks()
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-load-more': 'true' })).toHaveLength(1)

    // Trigger same-query force refresh while cursor 'stale-c1' existed
    let refreshPromise!: Promise<void>
    act(() => {
      refreshPromise = dingTalkArchiveDirectoryStore.load('prod:11', { query: '', force: true })
    })
    // Stale cursor is cleared immediately and load-more button disappears while refreshing
    expect(dingTalkArchiveDirectoryStore.snapshot('prod:11').cursor).toBeUndefined()
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-load-more': 'true' })).toHaveLength(0)

    // Attempting pagination with old cursor while initial refresh is in-flight is ignored
    await dingTalkArchiveDirectoryStore.load('prod:11', { query: '', cursor: 'stale-c1' })
    expect(chatCalls).toEqual([{}, {}])

    // Resolve initial refresh -> fresh list replaces old chats
    resolveRefresh({
      items: [makeChat(HEX_CID_2, '新对话', 20)],
      cursor: 'fresh-c2',
    })
    await refreshPromise
    await flushMicrotasks()

    const finalState = dingTalkArchiveDirectoryStore.snapshot('prod:11')
    expect(finalState.status).toBe('ready')
    expect(finalState.chats.map(item => item.cid)).toEqual([HEX_CID_2])
    expect(finalState.cursor).toBe('fresh-c2')

    act(() => { renderer.unmount() })
  })
})

describe('ArkmeDingTalkArchiveSurface', () => {
  beforeEach(() => {
    callArkmeMock.mockReset()
    openSessionAttachmentPreviewMock.mockReset()
    closeAttachmentPreviewSourceMock.mockReset()
    clearDingTalkArchiveSummaryCache()
    dingTalkArchiveDirectoryStore.invalidate()
    createFakeDomEnv()
  })

  afterEach(() => {
    clearDingTalkArchiveSummaryCache()
    dingTalkArchiveDirectoryStore.invalidate()
    vi.unstubAllGlobals()
  })

  it('defers fetch until active, renders chronological left/right bubbles, handles top pagination retry & stale_preview, and refreshes active context', async () => {
    const delayedMessages = deferred<{ items: ArkmeDingTalkArchiveMessage[]; cursor?: string }>()
    let messageCallCount = 0
    let contextCallCount = 0
    const chat1 = makeChat(HEX_CID_1, '研发群', 10)
    dingTalkArchiveDirectoryStore.recordSelfSender('prod:11', HEX_SCOPE, HEX_SELF_KEY)

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') {
        return Promise.resolve(makeSummary())
      }
      if (op === 'dingtalk.archive.messages') {
        messageCallCount += 1
        if (messageCallCount === 1) {
          return Promise.resolve({
            items: [
              makeMessage(HEX_MID_1, '首批已入库消息（最新）', {
                sentAt: 1_766_300_060_000,
                sender: '我',
                senderKey: HEX_SELF_KEY,
                replyTo: HEX_MID_2,
              }),
            ],
            cursor: 'msg-c1',
          })
        }
        if (messageCallCount === 2) {
          return Promise.reject(new Error('临时网络超时'))
        }
        if (messageCallCount === 3) {
          return Promise.resolve({
            items: [
              makeMessage(HEX_MID_1, '首批已入库消息（最新）', {
                sentAt: 1_766_300_060_000,
                sender: '我',
                senderKey: HEX_SELF_KEY,
                replyTo: HEX_MID_2,
              }),
              makeMessage(HEX_MID_2, '更早一条对方消息', {
                sentAt: 1_766_300_000_000,
                sender: '张三',
                senderKey: HEX_PEER_KEY,
              }),
            ],
            cursor: 'msg-c2',
          })
        }
        if (messageCallCount === 4) {
          return Promise.reject(new Error('分页游标已变化，请从头刷新'))
        }
        if (messageCallCount === 5) {
          return delayedMessages.promise
        }
        return Promise.resolve({ items: [makeMessage(HEX_MID_2, '刷新后消息')], cursor: undefined })
      }
      if (op === 'dingtalk.archive.context') {
        contextCallCount += 1
        return Promise.resolve([makeMessage(HEX_MID_1, `上下文版本 ${contextCallCount}`, { senderKey: HEX_SELF_KEY })])
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={false}
          target={{ kind: 'chat', chat: chat1 }}
        />,
      )
    })
    await flushMicrotasks()
    expect(callArkmeMock).not.toHaveBeenCalled()

    // Activate surface -> loads summary & messages for the selected target with includeUploading: true.
    act(() => {
      renderer.update(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: chat1 }}
        />,
      )
    })
    await flushMicrotasks()

    const root = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-surface': 'true' })
    expect(root.props['data-sensitive']).toBe('true')
    expect(root.props['data-sentry-block']).toBe('true')
    expect(callArkmeMock).toHaveBeenCalledWith(
      'dingtalk.archive.messages',
      expect.objectContaining({ includeUploading: true, scope: HEX_SCOPE, cid: HEX_CID_1 }),
      expect.any(AbortSignal),
    )

    // Load older messages from top -> transient failure -> retry passes msg-c1 -> deduplicates HEX_MID_1
    // and renders oldest (HEX_MID_2, other) ABOVE newest (HEX_MID_1, self).
    await act(async () => {
      findButtonByText(renderer, '加载更早消息').props.onClick()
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
    const bubbles = renderer.root.findAll(node => typeof node.props?.['data-arkme-dingtalk-bubble-side'] === 'string')
    expect(bubbles.map(b => b.props['data-arkme-dingtalk-message'])).toEqual([HEX_MID_2, HEX_MID_1])
    expect(bubbles.map(b => b.props['data-arkme-dingtalk-bubble-side'])).toEqual(['other', 'self'])

    // Next page hits stale_preview -> clicking 从头刷新 clears stale items immediately and sends no cursor.
    await act(async () => {
      findButtonByText(renderer, '加载更早消息').props.onClick()
    })
    await flushMicrotasks()
    await act(async () => {
      findButtonByText(renderer, '从头刷新').props.onClick()
    })
    expect(renderer.root.findAll(node => typeof node.props?.['data-arkme-dingtalk-bubble-side'] === 'string')).toHaveLength(0)
    const freshCallArgs = callArkmeMock.mock.calls.at(-1)!
    expect(freshCallArgs[0]).toBe('dingtalk.archive.messages')
    expect(freshCallArgs[1]).not.toHaveProperty('cursor')

    delayedMessages.resolve({
      items: [makeMessage(HEX_MID_1, '最新消息', { senderKey: HEX_SELF_KEY, replyTo: HEX_MID_2 })],
      cursor: undefined,
    })
    await flushMicrotasks()

    // Jump into context view via 查看引用 -> clicking 刷新 refreshes context instead of dropping back to list.
    await act(async () => {
      findButtonByText(renderer, '查看引用').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).toContain('上下文版本 1')

    await act(async () => {
      findButtonByText(renderer, '刷新').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).toContain('上下文版本 2')

    act(() => { renderer.unmount() })
    expect(closeAttachmentPreviewSourceMock).toHaveBeenCalledWith('dingtalk-archive:prod:11')
  })

  it('infers self bubble side in direct chats only from matching scope/cid, resists group->direct stale pollution, and supports in-chat filtered context jump', async () => {
    const directChat = makeChat(HEX_CID_2, '张三', 2, { kind: 'direct' })
    const groupChat = makeChat(HEX_CID_1, '研发群', 2, { kind: 'group' })
    const thirdKey = '2'.repeat(64)

    expect(inferDirectSelfSenderKey(directChat, [
      makeMessage(HEX_MID_1, '群消息1', { cid: HEX_CID_1, kind: 'group', chat: '研发群', sender: '张三', senderKey: HEX_PEER_KEY }),
      makeMessage(HEX_MID_2, '群消息2', { cid: HEX_CID_1, kind: 'group', chat: '研发群', sender: '李四', senderKey: thirdKey }),
    ])).toBeUndefined()
    expect(inferDirectSelfSenderKey(directChat, [
      makeMessage(HEX_MID_1, '你好', { cid: HEX_CID_2, kind: 'direct', chat: '张三', sender: '张三', senderKey: HEX_PEER_KEY }),
      makeMessage(HEX_MID_2, '收到', { cid: HEX_CID_2, kind: 'direct', chat: '张三', sender: '测试成员甲', senderKey: HEX_SELF_KEY }),
    ])).toBe(HEX_SELF_KEY)

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.messages') {
        if (params.cid === HEX_CID_1) {
          return Promise.resolve({
            items: [
              makeMessage(HEX_MID_1, '群里发言1', { cid: HEX_CID_1, kind: 'group', chat: '研发群', sender: '张三', senderKey: HEX_PEER_KEY }),
              makeMessage(HEX_MID_2, '群里发言2', { cid: HEX_CID_1, kind: 'group', chat: '研发群', sender: '李四', senderKey: thirdKey }),
            ],
            cursor: undefined,
          })
        }
        return Promise.resolve({
          items: [
            makeMessage(HEX_MID_2, '单聊本人消息', { cid: HEX_CID_2, kind: 'direct', chat: '张三', sender: '测试本人', senderKey: HEX_SELF_KEY, sentAt: 1_766_300_060_000 }),
            makeMessage(HEX_MID_1, '单聊对方消息', { cid: HEX_CID_2, kind: 'direct', chat: '张三', sender: '张三', senderKey: HEX_PEER_KEY, sentAt: 1_766_300_000_000 }),
          ],
          cursor: undefined,
        })
      }
      if (op === 'dingtalk.archive.context') {
        return Promise.resolve([
          makeMessage(HEX_MID_2, '单聊本人上下文', { cid: HEX_CID_2, kind: 'direct', chat: '张三', sender: '测试本人', senderKey: HEX_SELF_KEY }),
        ])
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: groupChat }}
        />,
      )
    })
    await flushMicrotasks()

    // Switch from 2-speaker group (张三+李四) to direct chat (张三) -> 李四 must NOT pollute selfSenderByScope.
    act(() => {
      renderer.update(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: directChat }}
        />,
      )
    })
    await flushMicrotasks()
    const directBubbles = renderer.root.findAll(node => typeof node.props?.['data-arkme-dingtalk-bubble-side'] === 'string')
    expect(directBubbles.map(b => b.props['data-arkme-dingtalk-bubble-side'])).toEqual(['other', 'self'])

    // In-chat filter exposes 查看上下文 on ordinary matching bubbles without replyTo.
    await act(async () => {
      findButtonByText(renderer, '🔍 查找记录').props.onClick()
    })
    const chatSearchInput = renderer.root.findByProps({ 'aria-label': '在当前对话中搜索关键词' })
    await act(async () => {
      chatSearchInput.props.onChange({ target: { value: '本人' } })
    })
    await act(async () => {
      const form = renderer.root.findByType('form')
      form.props.onSubmit({ preventDefault: () => {} })
    })
    await flushMicrotasks()
    const ctxButtons = renderer.root.findAllByType('button').filter(b => textOf(b).trim() === '查看上下文')
    expect(ctxButtons.length).toBeGreaterThan(0)
    await act(async () => {
      ctxButtons[0]!.props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(renderer.root)).toContain('单聊本人上下文')

    act(() => { renderer.unmount() })
  })

  it('renders inline image previews, opens native attachment preview across all conversation images, and falls back to file card on image load error', async () => {
    const shaImg1 = '1'.repeat(64)
    const shaImg2 = '2'.repeat(64)
    const shaPdf = '3'.repeat(64)
    const chat1 = makeChat(HEX_CID_1, '研发群', 2)

    callArkmeMock.mockImplementation((op: string) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.messages') {
        return Promise.resolve({
          items: [
            makeMessage(HEX_MID_1, '', {
              sentAt: 1_766_300_000_000,
              typ: 'image',
              filesAvailable: true,
              attachments: [{
                sha256: shaImg1,
                size: 42_000,
                name: 'design.png',
                gap: '',
                available: true,
                pending: false,
                previewMediaRef: 'arkme-media-v1.img-1',
              }],
            }),
            makeMessage(HEX_MID_2, '附带截图和文档', {
              sentAt: 1_766_300_060_000,
              typ: 'reply',
              filesAvailable: true,
              attachments: [
                {
                  sha256: shaImg2,
                  size: 64_000,
                  name: 'second.jpg',
                  gap: '',
                  available: true,
                  pending: false,
                  previewMediaRef: 'arkme-media-v1.img-2',
                },
                {
                  sha256: shaPdf,
                  size: 120_000,
                  name: 'brief.pdf',
                  gap: '',
                  available: true,
                  pending: false,
                },
              ],
            }),
          ],
          cursor: undefined,
        })
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: chat1 }}
        />,
      )
    })
    await flushMicrotasks()

    // Both image attachments render inline <img> previews while PDF renders download file card
    const imgNodes = renderer.root.findAllByType('img')
    expect(imgNodes).toHaveLength(2)
    expect(imgNodes[0]!.props.src).toContain('arkme-media-v1.img-1')
    expect(imgNodes[1]!.props.src).toContain('arkme-media-v1.img-2')
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-attachment': shaPdf })).toHaveLength(1)

    // Clicking the second inline image invokes openSessionAttachmentPreview with BOTH images in chronological order
    const secondBtn = renderer.root.findByProps({ 'aria-label': '预览图片 second.jpg' })
    await act(async () => {
      secondBtn.props.onClick()
    })
    expect(openSessionAttachmentPreviewMock).toHaveBeenCalledTimes(1)
    const [blocksArg, selectedArg, sourceKeyArg] = openSessionAttachmentPreviewMock.mock.calls[0]!
    expect(blocksArg).toHaveLength(2)
    expect(blocksArg[0].mediaRef).toBe('arkme-media-v1.img-1')
    expect(blocksArg[1].mediaRef).toBe('arkme-media-v1.img-2')
    expect(selectedArg.mediaRef).toBe('arkme-media-v1.img-2')
    expect(sourceKeyArg).toBe('dingtalk-archive:prod:11')

    // If an inline image fails to load (e.g. 415/network error), it degrades cleanly to AttachmentFileCard
    await act(async () => {
      imgNodes[0]!.props.onError()
    })
    expect(renderer.root.findAllByType('img')).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-arkme-dingtalk-attachment': shaImg1 })).toHaveLength(1)

    act(() => { renderer.unmount() })
    expect(closeAttachmentPreviewSourceMock).toHaveBeenCalledWith('dingtalk-archive:prod:11')
  })

  it('supports global search target and transitions cleanly to context view via onSelectTarget', async () => {
    const onSelectTarget = vi.fn()
    const directHit = makeMessage(HEX_MID_2, '全局命中跨对话消息', {
      cid: HEX_CID_2,
      chat: '李四',
      kind: 'direct',
      sender: '李四',
      senderKey: HEX_PEER_KEY,
    })

    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.messages') {
        if (!params.cid) {
          return Promise.resolve({ items: [directHit], cursor: undefined })
        }
        return Promise.resolve({ items: [makeMessage(HEX_MID_1, '研发群消息')], cursor: undefined })
      }
      if (op === 'dingtalk.archive.context') {
        return Promise.resolve([directHit])
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'global-search', query: '跨对话' }}
          onSelectTarget={onSelectTarget}
        />,
      )
    })
    await flushMicrotasks()

    const globalReq = callArkmeMock.mock.calls.find(([op, params]) => op === 'dingtalk.archive.messages' && (params as Record<string, unknown>)?.q === '跨对话')
    expect(globalReq).toBeDefined()
    expect(globalReq![1]).not.toHaveProperty('cid')

    // Click global search hit -> emits onSelectTarget with contextAround
    await act(async () => {
      renderer.root.findByProps({ 'data-arkme-dingtalk-message': HEX_MID_2 }).props.onClick()
    })
    expect(onSelectTarget).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'chat',
      contextAround: HEX_MID_2,
    }))

    // Render empty state when target is undefined
    act(() => {
      renderer.update(<ArkmeDingTalkArchiveSurface accountKey="prod:11" active={true} target={undefined} />)
    })
    expect(renderer.root.findByProps({ 'data-arkme-dingtalk-archive-surface': 'empty' })).toBeDefined()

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
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: makeChat(HEX_CID_1, '研发群', 1) }}
        />,
      )
    })
    await flushMicrotasks()

    act(() => {
      findButtonByText(renderer, '下载原件').props.onClick()
    })
    await flushMicrotasks()

    act(() => { renderer.unmount() })
    digestDeferred.resolve(expectedDigest.buffer)
    await Promise.resolve()
    await Promise.resolve()

    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('clears previous context body when jumping to a different target that fails', async () => {
    callArkmeMock.mockImplementation((op: string, params: Record<string, unknown> = {}) => {
      if (op === 'dingtalk.archive.summary') return Promise.resolve(makeSummary({ state: 'ready', activeBatches: [] }))
      if (op === 'dingtalk.archive.messages') {
        return Promise.resolve({ items: [makeMessage(HEX_MID_1, '消息 A', { replyTo: HEX_MID_1 })], cursor: undefined })
      }
      if (op === 'dingtalk.archive.context') {
        if (params.around === HEX_MID_1) {
          return Promise.resolve([
            makeMessage(HEX_MID_1, '上下文 A 正文'),
            makeMessage(HEX_MID_2, '邻居消息 B', { replyTo: HEX_MID_2 }),
          ])
        }
        return Promise.reject(new Error('上下文 B 读取失败'))
      }
      return Promise.reject(new Error(`Unexpected op: ${op}`))
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ArkmeDingTalkArchiveSurface
          accountKey="prod:11"
          active={true}
          target={{ kind: 'chat', chat: makeChat(HEX_CID_1, '研发群', 2) }}
        />,
      )
    })
    await flushMicrotasks()

    await act(async () => {
      findButtonByText(renderer, '查看引用').props.onClick()
    })
    await flushMicrotasks()
    const root = renderer.root.findByProps({ 'data-arkme-dingtalk-archive-surface': 'true' })
    expect(textOf(root)).toContain('上下文 A 正文')

    await act(async () => {
      findButtonByText(renderer, '查看引用').props.onClick()
    })
    await flushMicrotasks()
    expect(textOf(root)).not.toContain('上下文 A 正文')
    expect(textOf(root)).toContain('上下文 B 读取失败')

    act(() => { renderer.unmount() })
  })
})
