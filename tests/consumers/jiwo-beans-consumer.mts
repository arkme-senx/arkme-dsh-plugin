import assert from 'node:assert/strict'
import {
  createArkmeSdk,
  type ArkmeBeansTopupOrder,
  type ArkmeBeansWallet,
} from '@senguoyun/dsh-arkme/sdk'

const scope = 'production:42'
const seenOps: string[] = []

const sdk = createArkmeSdk({
  fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { operation?: string }
    const op = body.operation ?? ''
    seenOps.push(op)
    if (op === 'provider.capabilities') {
      return new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: { jiwoBeansV1: true } } }))
    }
    if (op === 'beans.wallet.query') {
      const wallet: ArkmeBeansWallet = {
        accountScope: scope,
        unit: 'jiwo_beans',
        beansPerCny: 10,
        pointsPerBean: 10,
        availableBeans: 180,
        accountVersion: 2,
        updatedAt: 1700000000000,
      }
      return new Response(JSON.stringify({ ok: true, value: wallet }))
    }
    const order: ArkmeBeansTopupOrder = {
      accountScope: scope,
      orderId: '11111111-2222-4333-8444-555555555555',
      status: 'pending',
      paymentProvider: 'wechat',
      paymentMethod: 'wechat_native',
      currency: 'CNY',
      priceMinor: 600,
      beanAmount: 60,
      pollIntervalMillis: 1000,
      paymentAction: { type: 'display_qr', qrContent: 'weixin://wxpay/bizpayurl?pr=test' },
    }
    return new Response(JSON.stringify({ ok: true, value: order }))
  },
})

const wallet = await sdk.beansWallet(scope)
assert.equal(wallet.availableBeans, 180)
const order = await sdk.createBeansTopupOrder(scope, {
  productCode: 'beans_60',
  paymentMethod: 'wechat_native',
  clientRequestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
})
assert.equal(order.beanAmount, 60)
assert.deepEqual(seenOps, ['provider.capabilities', 'beans.wallet.query', 'provider.capabilities', 'beans.topup.create'])
sdk.dispose()

const legacySdk = createArkmeSdk({
  fetchImpl: async () => new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: {} } })),
})
await assert.rejects(() => legacySdk.beansWallet(scope), (e: unknown) => (e as { body: { code: string } }).body.code === 'CAPABILITY_UNSUPPORTED')
legacySdk.dispose()
console.log('JIWO_BEANS_CONSUMER_PASSED')
