import { describe, expect, it, vi } from 'vitest'
import {
  FLOATING_ARKO_ASK_WAIT_SECONDS,
  formatFloatingElapsedTime,
  reconcileFloatingArkoRun,
  type FloatingCallArkmeFn,
} from '../src/client/arko/floating-run-reconciler.js'
import { formatFloatingArkoError } from '../src/client/arko/floating-companion-helpers.js'

function createInstantSleep(clock: { now: number }) {
  return async (delayMs: number, signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted) return false
    clock.now += delayMs
    return !signal?.aborted
  }
}

describe('floating-run-reconciler', () => {
  it('uses 15s waitSeconds budget so long tasks quickly enter visible tracking', () => {
    expect(FLOATING_ARKO_ASK_WAIT_SECONDS).toBe(15)
    expect(formatFloatingElapsedTime(9_900)).toBe('9s')
    expect(formatFloatingElapsedTime(60_000)).toBe('1分')
    expect(formatFloatingElapsedTime(105_000)).toBe('1分45秒')
  })

  it('continues past 30 polls (~105s+) and reconciles final reply via assistantMsgId retry', async () => {
    const clock = { now: 0 }
    let statusCalls = 0
    let messageCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        if (statusCalls <= 45) {
          return { status: 'running', surfaceAssistantMsgId: 90542 } as unknown as T
        }
        return { status: 'completed', surfaceAssistantMsgId: 90542 } as unknown as T
      }
      if (method === 'arko.messages') {
        expect(params.sessionId).toBe(18968)
        messageCalls += 1
        // Simulate persistence lag: 1st call running + placeholder, 2nd call completed + empty, 3rd call final content
        if (messageCalls === 1) {
          return {
            items: [{ messageId: 90542, role: 'assistant', text: '正在处理…', runStatus: 'running', status: 2 }],
            hasMore: false,
            scanned: 1,
            consistency: 'live',
          } as unknown as T
        }
        if (messageCalls === 2) {
          return {
            items: [{ messageId: 90542, role: 'assistant', text: '', runStatus: 'completed', status: 1 }],
            hasMore: false,
            scanned: 1,
            consistency: 'live',
          } as unknown as T
        }
        return {
          items: [
            { messageId: 90545, role: 'assistant', text: '无关消息', runStatus: 'completed', status: 1 },
            { messageId: 90542, role: 'assistant', text: '已将邮箱报错情况转发给开工bot。', runStatus: 'completed', status: 1 },
          ],
          hasMore: false,
          scanned: 2,
          consistency: 'live',
        } as unknown as T
      }
      throw new Error(`unexpected method ${method}`)
    }

    const controller = new AbortController()
    const states: string[] = []
    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-long-105s',
      assistantMsgId: 90542,
      timedOut: true,
      signal: controller.signal,
      isCurrent: () => true,
      onProgress: ({ reconcileState }) => { states.push(reconcileState) },
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(statusCalls).toBe(46)
    expect(messageCalls).toBe(3)
    expect(res).toEqual({
      outcome: 'completed',
      text: '已将邮箱报错情况转发给开工bot。',
      assistantMsgId: 90542,
    })
    expect(states).toContain('tracking')
    expect(states).toContain('syncing_message')
  })

  it('does not prematurely lock non-empty streaming text while history runStatus is still running', async () => {
    const clock = { now: 0 }
    let msgCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        return { status: 'completed', surfaceAssistantMsgId: 91001 } as unknown as T
      }
      msgCalls += 1
      if (msgCalls === 1) {
        return {
          items: [{ messageId: 91001, role: 'assistant', text: '正在帮你整理报错信息…', runStatus: 'running', status: 2 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as unknown as T
      }
      return {
        items: [{ messageId: 91001, role: 'assistant', text: '完整最终回复：已转发给开工bot并建单。', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-lag-stream-text',
      assistantMsgId: 91001,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(msgCalls).toBe(2)
    expect(res).toEqual({
      outcome: 'completed',
      text: '完整最终回复：已转发给开工bot并建单。',
      assistantMsgId: 91001,
    })
  })

  it('paginates arko.messages via nextCursor when target assistantMsgId is beyond first page', async () => {
    const clock = { now: 0 }
    const cursors: Array<string | undefined> = []
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === 'arko.run.status') {
        return { status: 'completed', surfaceAssistantMsgId: 90100 } as unknown as T
      }
      const cursor = typeof params.cursor === 'string' ? params.cursor : undefined
      cursors.push(cursor)
      if (!cursor) {
        return {
          items: [{ messageId: 90120, role: 'assistant', text: '较新消息', runStatus: 'completed', status: 1 }],
          hasMore: true,
          nextCursor: 'cursor-page-2',
          scanned: 10,
          consistency: 'live',
        } as unknown as T
      }
      return {
        items: [{ messageId: 90100, role: 'assistant', text: '第2页里的目标回复', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 10,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-page-2',
      assistantMsgId: 90100,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(cursors).toEqual([undefined, 'cursor-page-2'])
    expect(res).toEqual({
      outcome: 'completed',
      text: '第2页里的目标回复',
      assistantMsgId: 90100,
    })
  })

  it('returns recoverable message_sync_failed instead of invisible empty completed when message backfill fails', async () => {
    const clock = { now: 0 }
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        return { status: 'completed', surfaceAssistantMsgId: 90200 } as unknown as T
      }
      throw new Error('messages endpoint temporarily down')
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-empty-sync',
      assistantMsgId: 90200,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(res.outcome).toBe('message_sync_failed')
    if (res.outcome === 'message_sync_failed') {
      expect(res.assistantMsgId).toBe(90200)
      expect(res.statusNotice).toContain('立即刷新')
    }
  })

  it('retries waiting_tool call.start action after transient failure and deduplicates after success', async () => {
    const clock = { now: 0 }
    let statusCalls = 0
    const callStartResults = [false, true]
    const handleCallStartImpl = vi.fn(async () => callStartResults.shift() ?? true)

    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        if (statusCalls <= 3) {
          return {
            status: 'waiting_tool',
            surfaceAssistantMsgId: 90300,
            clientAction: {
              kind: 'client.call.start.v1',
              action_uid: 'act-call-1',
              tool_call_id: 'tc-1',
              tool_name: 'start_call',
            },
          } as unknown as T
        }
        return { status: 'completed', surfaceAssistantMsgId: 90300 } as unknown as T
      }
      return {
        items: [{ messageId: 90300, role: 'assistant', text: '通话已发起。', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-call-retry',
      assistantMsgId: 90300,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      handleCallStartImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    // Poll 1: returns false -> Poll 2: retries & returns true -> Poll 3: skipped (already succeeded) -> Poll 4: completed
    expect(handleCallStartImpl).toHaveBeenCalledTimes(2)
    expect(res).toEqual({
      outcome: 'completed',
      text: '通话已发起。',
      assistantMsgId: 90300,
    })
  })

  it('maps failed model_timeout cleanly with suggestModelSettings and actionable error', async () => {
    const clock = { now: 0 }
    let calls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        calls += 1
        if (calls < 3) return { status: 'running', surfaceAssistantMsgId: 90542 } as unknown as T
        return { status: 'failed', errorCode: 'model_timeout', surfaceAssistantMsgId: 90542 } as unknown as T
      }
      return {
        items: [{ messageId: 90542, role: 'assistant', text: '', runStatus: 'failed', errorCode: 'model_timeout', status: 3 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-timeout-fail',
      assistantMsgId: 90542,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(res.outcome).toBe('failed')
    if (res.outcome === 'failed') {
      expect(res.errorCode).toBe('model_timeout')
      const display = formatFloatingArkoError({ code: res.errorCode, message: res.errorMessage })
      expect(display.suggestModelSettings).toBe(true)
      expect(display.title).toBe('当前模型响应超时')
    }
  })

  it('backs off on transient polling errors and recovers via arko.messages fallback', async () => {
    const clock = { now: 0 }
    const sleeps: number[] = []
    let statusCalls = 0
    let msgCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        throw new Error('network hiccup')
      }
      msgCalls += 1
      if (msgCalls < 3) {
        return {
          items: [{ messageId: 90542, role: 'assistant', text: '', runStatus: 'running', status: 2 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as unknown as T
      }
      return {
        items: [{ messageId: 90542, role: 'assistant', text: '网络恢复后同步到的结果', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const states: string[] = []
    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-network-retry',
      assistantMsgId: 90542,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      onProgress: ({ reconcileState }) => { states.push(reconcileState) },
      callArkmeImpl,
      sleepImpl: async (delayMs, signal) => {
        sleeps.push(delayMs)
        clock.now += delayMs
        return !signal?.aborted
      },
      nowImpl: () => clock.now,
    })

    expect(statusCalls).toBe(3)
    expect(sleeps).toEqual([1200, 2400])
    expect(states).toContain('reconnecting')
    expect(res).toEqual({
      outcome: 'completed',
      text: '网络恢复后同步到的结果',
      assistantMsgId: 90542,
    })
  })

  it('wakes immediately from hidden-tab sleep when registerWake callback is triggered', async () => {
    const clock = { now: 0 }
    let statusCalls = 0
    let registeredWake: (() => void) | null = null
    let wakeTriggered = false

    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        return { status: statusCalls === 1 ? 'running' : 'completed', surfaceAssistantMsgId: 90542 } as unknown as T
      }
      return {
        items: [{ messageId: 90542, role: 'assistant', text: '获焦唤醒后立即拉回', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const sleepImpl = vi.fn((_delayMs: number, signal?: AbortSignal) => new Promise<boolean>(resolve => {
      if (signal?.aborted) { resolve(false); return }
      signal?.addEventListener('abort', () => resolve(false), { once: true })
      if (!wakeTriggered && registeredWake) {
        wakeTriggered = true
        queueMicrotask(() => registeredWake?.())
      }
    }))

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-wake',
      assistantMsgId: 90542,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      isDocumentHidden: () => true,
      registerWake: wake => { registeredWake = wake },
      callArkmeImpl,
      sleepImpl,
      nowImpl: () => clock.now,
    })

    expect(sleepImpl).toHaveBeenCalledWith(10_000, expect.any(AbortSignal))
    expect(wakeTriggered).toBe(true)
    expect(res).toEqual({
      outcome: 'completed',
      text: '获焦唤醒后立即拉回',
      assistantMsgId: 90542,
    })
  })

  it('stops cleanly at bounded ceiling and on user abort', async () => {
    const clock = { now: 0 }
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(): Promise<T> => ({
      status: 'running',
      surfaceAssistantMsgId: 90542,
    } as unknown as T)

    const ceilingRes = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-ceiling',
      assistantMsgId: 90542,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
      maxDurationMs: 5_000,
    })
    expect(ceilingRes.outcome).toBe('ceiling_reached')

    const abortController = new AbortController()
    abortController.abort()
    const abortRes = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-aborted',
      assistantMsgId: 90542,
      signal: abortController.signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })
    expect(abortRes.outcome).toBe('aborted')
  })

  it('maps execution_deadline_exceeded error code to model switch guidance', () => {
    const display = formatFloatingArkoError({ code: 'execution_deadline_exceeded', message: 'timeout' })
    expect(display.suggestModelSettings).toBe(true)
    expect(display.title).toBe('当前模型响应超时')
  })

  it('returns message_sync_failed instead of sealing partial initialText when terminal backfill fails', async () => {
    const clock = { now: 0 }
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        return { status: 'completed', surfaceAssistantMsgId: 90600 } as unknown as T
      }
      return {
        items: [{ messageId: 90600, role: 'assistant', text: '正在处理…', runStatus: 'running', status: 2 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-partial-fragment',
      assistantMsgId: 90600,
      initialText: '前半截尚未完成的流式片段',
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(res.outcome).toBe('message_sync_failed')
    if (res.outcome === 'message_sync_failed') {
      expect(res.text).toBe('前半截尚未完成的流式片段')
      expect(res.statusNotice).toContain('立即刷新')
    }
  })

  it('retains updated surfaceAssistantMsgId across subsequent status errors and checks message identity', async () => {
    const clock = { now: 0 }
    let statusCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return { status: 'running', surfaceAssistantMsgId: 90777 } as unknown as T
        }
        throw new Error('temporary status outage')
      }
      return {
        items: [
          // Same messageId in wrong session must be ignored
          { messageId: 90777, sessionId: 99999, role: 'assistant', runUid: 'run-id-track', text: '错会话', runStatus: 'completed', status: 1 },
          // Old assistantMsgId must not prematurely finish once surfaceAssistantMsgId updated to 90777
          { messageId: 90700, sessionId: 18968, role: 'assistant', runUid: 'other-run', text: '旧消息', runStatus: 'completed', status: 1 },
          { messageId: 90777, sessionId: 18968, role: 'assistant', runUid: 'run-id-track', text: '新表面消息最终正文', runStatus: 'completed', status: 1 },
        ],
        hasMore: false,
        scanned: 3,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-id-track',
      assistantMsgId: 90700,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(res).toEqual({
      outcome: 'completed',
      text: '新表面消息最终正文',
      assistantMsgId: 90777,
    })
  })

  it('keeps polling across waiting_tool polls without clientAction until completed', async () => {
    const clock = { now: 0 }
    let statusCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        statusCalls += 1
        if (statusCalls <= 4) {
          return { status: 'waiting_tool', surfaceAssistantMsgId: 90801 } as unknown as T
        }
        return { status: 'completed', surfaceAssistantMsgId: 90801 } as unknown as T
      }
      return {
        items: [{ messageId: 90801, sessionId: 18968, role: 'assistant', runUid: 'run-wait-no-action', text: '等待后正常完成', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-wait-no-action',
      assistantMsgId: 90801,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(statusCalls).toBe(5)
    expect(res).toEqual({
      outcome: 'completed',
      text: '等待后正常完成',
      assistantMsgId: 90801,
    })
  })

  it('retries terminal empty text in error fallback path before failing message sync', async () => {
    const clock = { now: 0 }
    let msgCalls = 0
    const callArkmeImpl: FloatingCallArkmeFn = async <T,>(method: string): Promise<T> => {
      if (method === 'arko.run.status') {
        throw new Error('transient status error')
      }
      msgCalls += 1
      if (msgCalls === 1) {
        return {
          items: [{ messageId: 90802, sessionId: 18968, role: 'assistant', runUid: 'run-err-lag', text: '', runStatus: 'completed', status: 1 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as unknown as T
      }
      return {
        items: [{ messageId: 90802, sessionId: 18968, role: 'assistant', runUid: 'run-err-lag', text: '异常路径短重试补齐的正文', runStatus: 'completed', status: 1 }],
        hasMore: false,
        scanned: 1,
        consistency: 'live',
      } as unknown as T
    }

    const res = await reconcileFloatingArkoRun({
      sessionId: 18968,
      runUid: 'run-err-lag',
      assistantMsgId: 90802,
      timedOut: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      callArkmeImpl,
      sleepImpl: createInstantSleep(clock),
      nowImpl: () => clock.now,
    })

    expect(msgCalls).toBe(2)
    expect(res).toEqual({
      outcome: 'completed',
      text: '异常路径短重试补齐的正文',
      assistantMsgId: 90802,
    })
  })
})
