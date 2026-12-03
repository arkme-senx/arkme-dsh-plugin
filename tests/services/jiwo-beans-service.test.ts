import { describe, expect, it, vi } from 'vitest'
import { formatJiwoBeans } from '../../src/jiwo-beans.js'
import { JiwoBeansService } from '../../src/services/jiwo-beans-service.js'
import { ArkmePluginError } from '../../src/services/service.js'
import { selectSmallestCoveringTopupProduct } from '../../src/client/ArkmeBeansDialog.js'
import { createArkmeSdk } from '../../src/sdk/index.js'

function createAuthRuntimeMock(responder: (baseUrl: string, path: string, body: Record<string, unknown>, successCodes: number[], preferDataError: boolean) => unknown) {
  const session = { userId: 42, accessToken: 'token-1', refreshToken: 'refresh-1' }
  const post = vi.fn(async (
    baseUrl: string,
    path: string,
    body: Record<string, unknown>,
    _token: string,
    successCodes: number[],
    _signal?: AbortSignal,
    preferDataError?: boolean,
  ) => responder(baseUrl, path, body, successCodes, preferDataError === true))
  return {
    config: {
      environment: 'test',
      authBaseUrl: 'https://jotmo.senguo.me',
      recordBaseUrl: 'https://jotmo-record.senguo.me',
    },
    requireSession: vi.fn(async () => session),
    refreshAccessToken: vi.fn(async () => session),
    authenticatedRequestOptions: vi.fn((_s, _svc, _lane, extra) => extra),
    post,
  }
}

describe('JiwoBeansService host owner & SDK', () => {
  it('dispatches all /api/v1/beans/* operations to authBaseUrl with successCodes=[200] and preferDataError=true', async () => {
    const orderUid = '755a40f2-b5a5-420f-a7c5-1e4543cf016c'
    const spendUid = '855a40f2-b5a5-420f-a7c5-1e4543cf016d'
    const runtime = createAuthRuntimeMock((baseUrl, path, body, successCodes, preferDataError) => {
      expect(baseUrl).toBe('https://jotmo.senguo.me')
      expect(successCodes).toEqual([200])
      expect(preferDataError).toBe(true)
      if (path === '/api/v1/beans/wallet/query') {
        return { unit: 'jiwo_beans', beans_per_cny: 10, points_per_bean: 10, available_beans: 120, account_version: 3, updated_at: 1700000000000 }
      }
      if (path === '/api/v1/beans/topup/products/query') {
        expect(body.payment_methods).toEqual(['wechat_native', 'alipay_pc_web'])
        return {
          currency: 'CNY', unit: 'jiwo_beans', beans_per_cny: 10,
          products: [{
            product_code: 'beans-cny-6', title: '60 即我豆', price_cent: 600, bean_amount: 60,
            store_product_id: 'jiwo_beans_60', enabled: true, sort_order: 10,
            payment_methods: [
              { id: 'wechat_native', provider: 'wechat', action_type: 'display_qr' },
              { id: 'alipay_pc_web', provider: 'alipay', action_type: 'open_url' },
            ],
          }],
        }
      }
      if (path === '/api/v1/beans/topup/create') {
        return {
          order_uid: orderUid, status: 'pending_payment', payment_provider: 'wechat', payment_method: 'wechat_native',
          currency: 'CNY', price_cent: 600, bean_amount: 60, expires_at: '2026-12-01T12:05:00Z', poll_interval_ms: 1000,
          payment_action: { type: 'display_qr', qr_code_content: 'weixin://wxpay/bizpayurl?pr=abc' },
        }
      }
      if (path === '/api/v1/beans/ai-points/purchase') {
        return {
          order: {
            order_uid: spendUid, biz_type: 'ai_points', product_code: 'bean-ai-points-100', title: '100 AI 积分',
            bean_cost: 10, points: 100, credit_nano_cny: '1000000000', status: 'completed', created_at: 1700000000001,
          },
          wallet: { unit: 'jiwo_beans', beans_per_cny: 10, points_per_bean: 10, available_beans: 110, account_version: 4, updated_at: 1700000000001 },
        }
      }
      throw new Error(`unexpected path: ${path}`)
    })

    const service = new JiwoBeansService(runtime as never)
    const wallet = await service.wallet('test:42')
    expect(wallet.availableBeans).toBe(120)
    expect(wallet.accountScope).toBe('test:42')

    const products = await service.topupProducts('test:42')
    expect(products.products).toHaveLength(1)
    expect(products.products[0]?.paymentMethods.map(m => m.id)).toEqual(['wechat_native', 'alipay_pc_web'])

    const topup = await service.createTopupOrder({
      productCode: 'beans-cny-6',
      paymentMethod: 'wechat_native',
      clientRequestId: '8e37aebc-e2ba-4db2-b589-da729867410c',
    }, 'test:42')
    expect(topup.status).toBe('pending')
    expect(topup.paymentAction).toEqual({ type: 'display_qr', qrContent: 'weixin://wxpay/bizpayurl?pr=abc' })

    const exchange = await service.purchaseAiPoints({
      productCode: 'bean-ai-points-100',
      clientRequestId: '9e37aebc-e2ba-4db2-b589-da729867410d',
    }, 'test:42')
    expect(exchange.order.status).toBe('completed')
    expect(exchange.wallet.availableBeans).toBe(110)
  })

  it('rejects empty or mismatched expectedAccountScope and normalizes retryable error codes', async () => {
    const runtime = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('order_processing', '订单处理中', false, 503)
    })
    const service = new JiwoBeansService(runtime as never)
    await expect(service.wallet('')).rejects.toMatchObject({ code: 'beans-account-changed' })
    await expect(service.wallet('test:999')).rejects.toMatchObject({ code: 'beans-account-changed' })
    expect(runtime.post).not.toHaveBeenCalled()

    await expect(service.wallet('test:42')).rejects.toMatchObject({ code: 'order_processing', retryable: true, httpStatus: 409 })

    const rateLimitRuntime = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('arkme-http-error', 'HTTP 429', true, 502, {
        upstreamStatus: 429,
        retryAfterMillis: 3000,
      })
    })
    const rateLimitService = new JiwoBeansService(rateLimitRuntime as never)
    await expect(rateLimitService.wallet('test:42')).rejects.toMatchObject({
      code: 'beans-rate-limited',
      message: '请求过于频繁，请稍候再试',
      retryable: true,
      httpStatus: 429,
      upstreamStatus: 429,
      retryAfterMillis: 3000,
    })

    const httpRuntime = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('arkme-http-error', 'HTTP 503', true, 502, {
        upstreamStatus: 503,
        retryAfterMillis: 3000,
        writeOutcomeUnknown: true,
      })
    })
    const httpService = new JiwoBeansService(httpRuntime as never)
    await expect(httpService.wallet('test:42')).rejects.toMatchObject({
      code: 'arkme-http-error',
      retryable: true,
      upstreamStatus: 503,
      retryAfterMillis: 3000,
      writeOutcomeUnknown: true,
    })

    const bizRuntime = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('insufficient_beans', '参数错误', false, 502)
    })
    const bizService = new JiwoBeansService(bizRuntime as never)
    await expect(bizService.wallet('test:42')).rejects.toMatchObject({
      code: 'insufficient_beans',
      message: '即我豆余额不足，请先充值',
      retryable: false,
      httpStatus: 409,
    })
  })

  it('formats positive, negative, and non-finite bean amounts accurately', () => {
    expect(formatJiwoBeans(1250)).toBe('1,250')
    expect(formatJiwoBeans(-100)).toBe('-100')
    expect(formatJiwoBeans(-2980)).toBe('-2,980')
    expect(formatJiwoBeans(0)).toBe('0')
    expect(formatJiwoBeans(Number.NaN)).toBe('0')
  })

  it('selects smallest top-up tier covering bean deficit and respects sortOrder', () => {
    const products = [
      { productCode: 'b-180', title: '180', priceMinor: 1800, beanAmount: 180, currency: 'CNY' as const, paymentMethods: [], sortOrder: 20, enabled: true },
      { productCode: 'b-60', title: '60', priceMinor: 600, beanAmount: 60, currency: 'CNY' as const, paymentMethods: [], sortOrder: 10, enabled: true },
      { productCode: 'b-500', title: '500', priceMinor: 5000, beanAmount: 500, currency: 'CNY' as const, paymentMethods: [], sortOrder: 30, enabled: true },
    ]
    expect(selectSmallestCoveringTopupProduct(products, 0)).toBe('b-60')
    expect(selectSmallestCoveringTopupProduct(products, 120)).toBe('b-180')
    expect(selectSmallestCoveringTopupProduct(products, 60)).toBe('b-60')
    expect(selectSmallestCoveringTopupProduct(products, 800)).toBe('b-500')
  })

  it('enforces jiwoBeansV1 capability and non-empty expectedAccountScope in Public SDK', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      value: {
        contractVersion: 1, pluginVersion: '3.0.80', authMode: 'provider-owned', sessionSharedWithPlugin: true,
        features: { jiwoBeansV1: false },
        limits: { maxSearchQueryLength: 100, maxPageSize: 50, maxOutboxRetryBatch: 10, maxTextLength: 5000 },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const sdk = createArkmeSdk({ route: '/arkme-self/api', fetchImpl: fetchMock as never })
    await expect(sdk.beansWallet('')).rejects.toMatchObject({ body: { code: 'beans-account-changed' } })
    await expect(sdk.beansWallet('test:42')).rejects.toMatchObject({ body: { code: 'CAPABILITY_UNSUPPORTED' } })
  })

  it('keeps HTTP 4xx non-retryable while mapping upstream 404 to friendly beans_unavailable copy', async () => {
    const runtime404 = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 404', false, 404, { upstreamStatus: 404 })
    })
    const svc404 = new JiwoBeansService(runtime404 as never)
    await expect(svc404.wallet('test:42')).rejects.toMatchObject({
      code: 'beans_unavailable',
      retryable: false,
      httpStatus: 404,
      message: '当前服务版本暂不支持即我豆，请稍后重试',
    })

    const runtime503 = createAuthRuntimeMock(() => {
      throw new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 503', true, 503, { upstreamStatus: 503 })
    })
    const svc503 = new JiwoBeansService(runtime503 as never)
    await expect(svc503.wallet('test:42')).rejects.toMatchObject({
      code: 'arkme-http-error',
      retryable: true,
      httpStatus: 503,
    })
  })

  it('accepts expired pending_payment status without payment_action without throwing 502', async () => {
    const expiredOrder = {
      order_uid: '11111111-2222-4333-8444-555555555555',
      status: 'pending_payment',
      payment_provider: 'wechat',
      payment_method: 'wechat_native',
      currency: 'CNY',
      price_cent: 600,
      bean_amount: 60,
      expires_at: new Date(Date.now() - 10_000).toISOString(),
    }
    const runtime = createAuthRuntimeMock(() => expiredOrder)
    const svc = new JiwoBeansService(runtime as never)
    const order = await svc.topupOrderStatus('11111111-2222-4333-8444-555555555555', 'test:42')
    expect(order.status).toBe('pending')
    expect(order.paymentAction).toBeUndefined()
  })
})
