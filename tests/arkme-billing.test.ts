import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => { vi.useRealTimers() })

describe('Arkme billing client state', () => {
  it('selects the first enabled product and honors its advertised payment methods', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const products = [
      { productId: 'disabled', enabled: false, paymentMethods: [
        { id: 'alipay_pc_web', provider: 'alipay', actionType: 'open_url' },
      ] },
      { productId: 'enabled', enabled: true, paymentMethods: [
        { id: 'wechat_native', provider: 'wechat', actionType: 'display_qr' },
      ] },
    ] as never

    const selected = billing.selectDefaultBillingProduct(products)

    expect(selected).toMatchObject({ productId: 'enabled' })
    expect(billing.billingPaymentAvailable(selected, 'wechat_native')).toBe(true)
    expect(billing.billingPaymentAvailable(selected, 'alipay_pc_web')).toBe(false)
  })

  it('reuses an idempotency key only while retrying the same checkout selection', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    let sequence = 0
    const createId = () => `request-${String(++sequence)}`

    const first = billing.checkoutAttempt(undefined, 'product-1', 'alipay_pc_web', createId)
    const retry = billing.checkoutAttempt(first, 'product-1', 'alipay_pc_web', createId)
    const changedMethod = billing.checkoutAttempt(retry, 'product-1', 'wechat_native', createId)

    expect(first.clientRequestId).toBe('request-1')
    expect(retry).toBe(first)
    expect(changedMethod.clientRequestId).toBe('request-2')
  })

  it('releases the checkout idempotency key after an order reaches a terminal state', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const attempt = { productId: 'product-1', paymentMethod: 'alipay_pc_web', clientRequestId: 'request-1' } as const

    expect(billing.checkoutAttemptAfterOrder(attempt, 'pending')).toBe(attempt)
    expect(billing.checkoutAttemptAfterOrder(attempt, 'crediting')).toBe(attempt)
    expect(billing.checkoutAttemptAfterOrder(attempt, 'paid')).toBeUndefined()
    expect(billing.checkoutAttemptAfterOrder(attempt, 'closed')).toBeUndefined()
  })

  it('generates a standard UUID v4 without falling back to timestamp identifiers', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const generated = billing.createBillingClientRequestId({
      getRandomValues: (target: Uint8Array) => {
        target.fill(0)
        return target
      },
    } as never)

    expect(generated).toBe('00000000-0000-4000-8000-000000000000')
  })

  it('treats a pending order as expired at the server deadline and renders a WeChat QR data URL', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const order = {
      status: 'pending', expiresAtMillis: 5_000,
      paymentAction: { type: 'display_qr', qrContent: 'weixin://wxpay/order-1' },
    } as never

    expect(billing.billingOrderScreen(order, 4_999)).toBe('pending')
    expect(billing.billingOrderScreen(order, 5_000)).toBe('expired')
    expect(billing.billingOrderScreen({ status: 'crediting', expiresAtMillis: 5_000 }, 6_000)).toBe('crediting')
    expect(billing.billingQrDataUrl(order.paymentAction.qrContent)).toMatch(/^data:image\/gif;base64,/)
  })

  it('opens only open-url payment actions in the external browser', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const opened: string[] = []

    expect(billing.activateBillingPaymentAction(
      { type: 'open_url', url: 'https://openapi.alipay.com/gateway.do?order=1' },
      url => { opened.push(url) },
    )).toBe(true)
    expect(billing.activateBillingPaymentAction(
      { type: 'display_qr', qrContent: 'weixin://wxpay/order-1' },
      url => { opened.push(url) },
    )).toBe(false)
    expect(opened).toEqual(['https://openapi.alipay.com/gateway.do?order=1'])
  })

  it('retries order-processing with the exact same checkout attempt', async () => {
    const billing = await import('../src/client/arkme-billing.js')
    const attempt = {
      productId: 'product-1', paymentMethod: 'alipay_pc_web',
      clientRequestId: '8e37aebc-e2ba-4db2-b589-da729867410c',
    } as const
    const seen: unknown[] = []
    const waits: number[] = []

    const result = await billing.createBillingOrderWithProcessingRetry(
      attempt,
      async input => {
        seen.push(input)
        if (seen.length === 1) throw { body: { code: 'order_processing' } }
        return { orderId: 'order-1' }
      },
      async millis => { waits.push(millis) },
    )

    expect(result).toEqual({ orderId: 'order-1' })
    expect(seen).toEqual([attempt, attempt])
    expect(waits).toEqual([500])
  })

  it('polls every two seconds until payment succeeds, then stops', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const billing = await import('../src/client/arkme-billing.js')
    let reads = 0
    const statuses: string[] = []
    const poller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => ({ status: ++reads === 1 ? 'pending' : 'paid' } as never),
      onUpdate: order => { statuses.push(order.status) },
      onError: error => { throw error },
    })

    poller.start('order-1', 20_000)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(statuses).toEqual(['pending', 'paid'])
    expect(reads).toBe(2)
  })

  it('uses the server interval and keeps polling a crediting order beyond QR expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000)
    const billing = await import('../src/client/arkme-billing.js')
    let reads = 0
    const statuses: string[] = []
    const poller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => ({ status: ++reads === 1 ? 'crediting' : 'paid' } as never),
      onUpdate: order => { statuses.push(order.status) },
      onError: error => { throw error },
    })

    poller.start('order-1', 1_500, 1_000, 'crediting')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(statuses).toEqual(['crediting', 'paid'])
    expect(reads).toBe(2)
  })

  it('backs off retryable status failures and resumes the server polling interval after recovery', async () => {
	vi.useFakeTimers()
	const billing = await import('../src/client/arkme-billing.js')
	let reads = 0
	const retries: Array<{ message: string; willRetry: boolean; retryInMillis?: number }> = []
	const poller = new billing.ArkmeBillingOrderPoller({
	  readStatus: async () => {
		reads += 1
		if (reads <= 2) throw new Error(`查询失败-${reads}`)
		return { status: reads === 3 ? 'pending' : 'paid' } as never
	  },
	  onUpdate: () => undefined,
	  onError: (error, retry) => { retries.push({ message: error instanceof Error ? error.message : String(error), ...retry }) },
	})

	poller.start('order-1', Date.now() + 20_000)
	await vi.advanceTimersByTimeAsync(2_000)
	await vi.advanceTimersByTimeAsync(999)
	expect(reads).toBe(1)
	await vi.advanceTimersByTimeAsync(1)
	await vi.advanceTimersByTimeAsync(2_000)
	await vi.advanceTimersByTimeAsync(2_000)

	expect(retries).toEqual([
	  { message: '查询失败-1', willRetry: true, retryInMillis: 1_000 },
	  { message: '查询失败-2', willRetry: true, retryInMillis: 2_000 },
	])
	expect(reads).toBe(4)
	})

  it('stops automatic polling on an explicitly non-retryable client error', async () => {
	vi.useFakeTimers()
	const billing = await import('../src/client/arkme-billing.js')
	let reads = 0
	const retries: Array<{ willRetry: boolean; retryInMillis?: number }> = []
	const poller = new billing.ArkmeBillingOrderPoller({
	  readStatus: async () => {
		reads += 1
		throw { body: { code: 'invalid-order', message: '订单无效', retryable: false } }
	  },
	  onUpdate: () => undefined,
	  onError: (_error, retry) => { retries.push(retry) },
	})

	poller.start('order-1', Date.now() + 20_000)
	await vi.advanceTimersByTimeAsync(20_000)

	expect(reads).toBe(1)
	expect(retries).toEqual([{ willRetry: false }])
	})

	it('refreshes immediately without allowing concurrent status requests', async () => {
	vi.useFakeTimers()
	const billing = await import('../src/client/arkme-billing.js')
	let reads = 0
	const resolvers: Array<(value: unknown) => void> = []
	const poller = new billing.ArkmeBillingOrderPoller({
	  readStatus: async () => {
		reads += 1
		return await new Promise(resolve => { resolvers.push(resolve) }) as never
	  },
	  onUpdate: () => undefined,
	  onError: error => { throw error },
	})

	poller.start('order-1', Date.now() + 20_000)
	poller.refreshNow()
	poller.refreshNow()
	poller.refreshNow()
	await Promise.resolve()
	expect(reads).toBe(1)
	resolvers.shift()?.({ status: 'pending' })
	await vi.advanceTimersByTimeAsync(0)
	expect(reads).toBe(2)
	resolvers.shift()?.({ status: 'paid' })
	await vi.advanceTimersByTimeAsync(0)
	await vi.advanceTimersByTimeAsync(10_000)
	expect(reads).toBe(2)
	})

  it('cancels scheduled polling when the payment dialog closes', async () => {
    vi.useFakeTimers()
    const billing = await import('../src/client/arkme-billing.js')
    let reads = 0
    const poller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => { reads += 1; return { status: 'pending' } as never },
      onUpdate: () => undefined,
      onError: () => undefined,
    })

    poller.start('order-1', Date.now() + 20_000)
    poller.stop()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(reads).toBe(0)
  })

  it('caps repeated retry backoff at ten seconds', async () => {
    vi.useFakeTimers()
    const billing = await import('../src/client/arkme-billing.js')
    const retryDelays: Array<number | undefined> = []
    const poller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => { throw new Error('temporary network error') },
      onUpdate: () => undefined,
      onError: (_error, retry) => { retryDelays.push(retry.retryInMillis) },
    })

    poller.start('order-1', Date.now() + 120_000, 500)
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000 + 4_000 + 8_000 + 10_000 + 10_000)

    expect(retryDelays.slice(0, 7)).toEqual([1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000])
  })

  it('aborts in-flight status fetch on stop() and supports custom terminal statuses and post-expiry grace polling', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const billing = await import('../src/client/arkme-billing.js')
    let aborted = false
    const stopPoller = new billing.ArkmeBillingOrderPoller<{ status: string }>({
      isTerminalStatus: status => status === 'completed' || status === 'refunded',
      readStatus: async (_id, signal) => await new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          aborted = true
          reject(new DOMException('Aborted', 'AbortError'))
        })
      }),
      onUpdate: () => undefined,
      onError: () => { throw new Error('Abort must not trigger onError') },
    })
    stopPoller.start('spend-1', 60_000, 1_000, 'delivering')
    await vi.advanceTimersByTimeAsync(1_000)
    stopPoller.stop()
    expect(aborted).toBe(true)

    let graceReads = 0
    let expiredCalls = 0
    const statuses: string[] = []
    const gracePoller = new billing.ArkmeBillingOrderPoller<{ status: string }>({
      postExpiryGraceMillis: 30_000,
      maxPostExpiryPolls: 2,
      minPostExpiryIntervalMillis: 5_000,
      isTerminalStatus: status => status !== 'pending',
      readStatus: async () => {
        graceReads += 1
        return { status: graceReads >= 2 ? 'paid' : 'pending' }
      },
      onUpdate: order => { statuses.push(order.status) },
      onError: error => { throw error },
      onExpired: () => { expiredCalls += 1 },
    })
    gracePoller.start('topup-1', 9_000, 1_000, 'pending')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(expiredCalls).toBe(1)
    expect(graceReads).toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(graceReads).toBe(2)
    expect(statuses).toEqual(['pending', 'paid'])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(graceReads).toBe(2)
  })

  it('replays queued refresh for expired crediting orders immediately (both crediting and retryable error) while stopping expired pending (R1-002)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const billing = await import('../src/client/arkme-billing.js')

    // Subcase 1: crediting order returns crediting after expiry -> queued refresh replays immediately.
    let creditingReads = 0
    const creditingResolvers: Array<(value: unknown) => void> = []
    const creditingPoller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => {
        creditingReads += 1
        return await new Promise(resolve => { creditingResolvers.push(resolve) }) as never
      },
      onUpdate: () => undefined,
      onError: error => { throw error },
    })
    creditingPoller.start('ord-credit-1', 9_000, 2_000, 'crediting')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(creditingReads).toBe(1)
    creditingPoller.refreshNow()
    creditingResolvers.shift()?.({ status: 'crediting' })
    await vi.advanceTimersByTimeAsync(0)
    expect(creditingReads).toBe(2)
    creditingResolvers.shift()?.({ status: 'paid' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(creditingReads).toBe(2)

    // Subcase 2: crediting order hits retryable error after expiry -> queued refresh still replays immediately.
    let errReads = 0
    const errRejectors: Array<(err: unknown) => void> = []
    const errResolvers: Array<(value: unknown) => void> = []
    const creditingErrPoller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => {
        errReads += 1
        return await new Promise((resolve, reject) => {
          if (errReads === 1) errRejectors.push(reject)
          else errResolvers.push(resolve)
        }) as never
      },
      onUpdate: () => undefined,
      onError: () => undefined,
    })
    creditingErrPoller.start('ord-credit-2', 9_000, 2_000, 'crediting')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(errReads).toBe(1)
    creditingErrPoller.refreshNow()
    errRejectors.shift()?.(new Error('transient'))
    await vi.advanceTimersByTimeAsync(0)
    expect(errReads).toBe(2)
    errResolvers.shift()?.({ status: 'paid' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(errReads).toBe(2)

    // Subcase 3: pending order past expiry stops without replaying queued refresh.
    // Response-driven expiry transitions via billingOrderScreen in onUpdate and stops without firing onExpired.
    vi.setSystemTime(10_000)
    let pendingReads = 0
    let pendingExpired = 0
    const pendingUpdates: Array<{ status: string }> = []
    const pendingResolvers: Array<(value: unknown) => void> = []
    const pendingPoller = new billing.ArkmeBillingOrderPoller({
      readStatus: async () => {
        pendingReads += 1
        return await new Promise(resolve => { pendingResolvers.push(resolve) }) as never
      },
      onUpdate: order => { pendingUpdates.push(order) },
      onError: error => { throw error },
      onExpired: () => { pendingExpired += 1 },
    })
    pendingPoller.start('ord-pend-1', 12_500, 2_000, 'pending')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(pendingReads).toBe(1)
    vi.setSystemTime(13_000)
    pendingPoller.refreshNow()
    pendingResolvers.shift()?.({ status: 'pending' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pendingReads).toBe(1)
    expect(pendingUpdates).toEqual([{ status: 'pending' }])
    expect(pendingExpired).toBe(0)
  })

  it('coalesces in-flight refresh when queueRefreshWhileInFlight is false and honors backoff (R1-005)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const billing = await import('../src/client/arkme-billing.js')
    let reads = 0
    const rejectors: Array<(err: unknown) => void> = []
    const poller = new billing.ArkmeBillingOrderPoller<{ status: string }>({
      intervalMillis: 2_000,
      retryBackoffMillis: [1_500, 3_000],
      queueRefreshWhileInFlight: false,
      isTerminalStatus: status => status === 'completed' || status === 'refunded',
      readStatus: async () => {
        reads += 1
        if (reads === 1) {
          return await new Promise((_resolve, reject) => { rejectors.push(reject) })
        }
        return { status: 'completed' }
      },
      onUpdate: () => undefined,
      onError: () => undefined,
    })

    poller.start('spend-1', 120_000, 2_000, 'delivering')
    poller.refreshNow()
    poller.refreshNow()
    await Promise.resolve()
    expect(reads).toBe(1)
    rejectors.shift()?.(new Error('temporary error'))
    await vi.advanceTimersByTimeAsync(1_499)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toBe(2)
  })
})
