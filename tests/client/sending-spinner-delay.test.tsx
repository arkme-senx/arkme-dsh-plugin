import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeReadReceiptControl } from '../../src/client/ArkmeReadReceiptControl.js'
import { MESSAGE_SENDING_SPINNER_DELAY_MS, resolveSendingSpinnerDelayMs } from '../../src/client/sending-spinner-delay.js'

function sendingSpinners(renderer: ReactTestRenderer) {
  return renderer.root.findAll(node => node.type === 'svg' && node.props['data-arkme-message-send-loading'] === true)
}

describe('sending spinner 500ms delay', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves remaining delay with bounds and safe fallback', () => {
    const now = 1_700_000_000_000
    expect(MESSAGE_SENDING_SPINNER_DELAY_MS).toBe(500)
    expect(resolveSendingSpinnerDelayMs(now, now)).toBe(500)
    expect(resolveSendingSpinnerDelayMs(now - 120, now)).toBe(380)
    expect(resolveSendingSpinnerDelayMs(now - 500, now)).toBe(0)
    expect(resolveSendingSpinnerDelayMs(now - 1_200, now)).toBe(0)
    expect(resolveSendingSpinnerDelayMs(now + 10_000, now)).toBe(500)
    expect(resolveSendingSpinnerDelayMs(0, now)).toBe(500)
    expect(resolveSendingSpinnerDelayMs(undefined, now)).toBe(500)
    expect(resolveSendingSpinnerDelayMs(Number.NaN, now)).toBe(500)
  })

  it('hides spinner before 500ms and reveals at 500ms', async () => {
    let renderer!: ReactTestRenderer
    const startedAt = Date.now()
    await act(async () => {
      renderer = create(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-1" sendingStartedAtMillis={startedAt} />)
    })

    expect(sendingSpinners(renderer)).toHaveLength(0)
    expect(renderer.root.findAllByProps({ role: 'img', 'aria-label': '正在发送…' })).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(499) })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(sendingSpinners(renderer)).toHaveLength(1)
    expect(renderer.root.findAllByProps({ role: 'img', 'aria-label': '正在发送…' })).toHaveLength(1)

    await act(async () => { renderer.unmount() })
  })

  it('cancels timer cleanly when message confirms before 500ms', async () => {
    let renderer!: ReactTestRenderer
    const startedAt = Date.now()
    await act(async () => {
      renderer = create(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-fast" sendingStartedAtMillis={startedAt} />)
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(120) })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    await act(async () => {
      renderer.update(<ArkmeReadReceiptControl state="unread" status="provisional" label="未读" />)
    })
    expect(sendingSpinners(renderer)).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(sendingSpinners(renderer)).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'unread' })).toHaveLength(1)

    await act(async () => { renderer.unmount() })
  })

  it('preserves original deadline across re-renders for the same sendingKey and resets on key reuse', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeReadReceiptControl state="sending" label="等待发送" sendingKey="msg-keep" />)
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    // Re-render same sendingKey with updated label and without timestamp must not restart 500ms
    await act(async () => {
      renderer.update(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-keep" />)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(199) })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(sendingSpinners(renderer)).toHaveLength(1)

    // Reusing the component for a different message key must hide again for 500ms
    const secondStart = Date.now()
    await act(async () => {
      renderer.update(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-next" sendingStartedAtMillis={secondStart} />)
    })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(499) })
    expect(sendingSpinners(renderer)).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(sendingSpinners(renderer)).toHaveLength(1)

    await act(async () => { renderer.unmount() })
  })

  it('shows spinner immediately when startedAtMillis is already older than 500ms and never delays non-sending states', async () => {
    let renderer!: ReactTestRenderer
    const agedStart = Date.now() - 600
    await act(async () => {
      renderer = create(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-aged" sendingStartedAtMillis={agedStart} />)
    })
    expect(sendingSpinners(renderer)).toHaveLength(1)

    await act(async () => {
      renderer.update(<ArkmeReadReceiptControl state="error" status="error" label="已读状态同步失败，点击重试" />)
    })
    expect(sendingSpinners(renderer)).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-arkme-read-receipt-indicator': 'error' })).toHaveLength(1)

    await act(async () => { renderer.unmount() })
  })

  it('clears pending timeout on unmount without warnings', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ArkmeReadReceiptControl state="sending" label="正在发送…" sendingKey="msg-unmount" sendingStartedAtMillis={Date.now()} />)
    })
    expect(sendingSpinners(renderer)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(1)

    await act(async () => { renderer.unmount() })
    expect(vi.getTimerCount()).toBe(0)
  })
})
