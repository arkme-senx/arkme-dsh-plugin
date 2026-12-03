// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeBeansDialog, resetArkmeBeansSessionStateForTest } from '../src/client/ArkmeBeansDialog.js'
import { connectArkmeLocale } from '../src/client/locale.js'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
vi.mock('../src/client/arkme-billing.css?inline', async () => ({
  default: (await import('node:fs')).readFileSync(`${process.cwd()}/src/client/arkme-billing.css`, 'utf8'),
}))

describe('ArkmeBeansDialog end-to-end checkout & exchange flows', () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    resetArkmeBeansSessionStateForTest()
    connectArkmeLocale({ getLocale: () => ({ active: 'zh' }), subscribe: () => () => {} });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    mocks.call.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  it('opens Alipay external checkout cleanly without false popup-blocked warning when window.open returns null', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 0, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'account.points.query') {
        return { accountScope: 'prod:11', unit: 'ai_points', availablePoints: '0', reservedPoints: '0', grantedPoints: '0', purchasedPoints: '0', observedAt: 1, grants: [] }
      }
      if (op === 'beans.topup.products') {
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          beansPerCny: 10,
          products: [{
            productCode: 'beans_60',
            title: '60 即我豆',
            priceMinor: 600,
            beanAmount: 60,
            currency: 'CNY',
            sortOrder: 10,
            enabled: true,
            paymentMethods: [
              { id: 'wechat_native', provider: 'wechat', actionType: 'display_qr' },
              { id: 'alipay_pc_web', provider: 'alipay', actionType: 'open_url' },
            ],
          }],
        }
      }
      if (op === 'beans.aiPoints.products') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', pointsPerBean: 10, products: [] }
      }
      if (op === 'beans.topup.create') {
        return {
          accountScope: 'prod:11',
          orderId: '11111111-2222-4333-8444-555555555555',
          status: 'pending',
          paymentProvider: 'alipay',
          paymentMethod: 'alipay_pc_web',
          currency: 'CNY',
          priceMinor: 600,
          beanAmount: 60,
          pollIntervalMillis: 60_000,
          paymentAction: { type: 'open_url', url: 'https://openapi.alipay.com/gateway.do?trade=1' },
        }
      }
      return { accountScope: 'prod:11', orderId: '11111111-2222-4333-8444-555555555555', status: 'paid', paymentProvider: 'alipay', paymentMethod: 'alipay_pc_web', currency: 'CNY', priceMinor: 600, beanAmount: 60, pollIntervalMillis: 60_000 }
    })

    const onClose = vi.fn()
    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="topup" onClose={onClose} />)
    })

    // Pure Jiwo Beans wallet view must NOT mix AI quota tabs, AI balance, or redundant exchange-rate subtitle
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(el => el.textContent?.trim())
    expect(tabs).toEqual(['充值', '账单明细'])
    expect(document.body.textContent).not.toContain('购买 AI 积分')
    expect(document.body.textContent).not.toContain('即我通用货币')
    expect(document.body.textContent).not.toContain('AI 积分')

    const alipayBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('支付宝'))!
    await act(async () => { alipayBtn.click() })

    expect(openSpy).toHaveBeenCalledWith('https://openapi.alipay.com/gateway.do?trade=1', '_blank', 'noopener,noreferrer')
    expect(document.body.textContent).toContain('支付宝收银台已在浏览器中打开，支付完成后将自动到账')
    expect(document.body.textContent).not.toContain('浏览器拦截了自动弹窗')
    expect(document.body.textContent).toContain('重新打开支付页面')
    expect(document.body.textContent).toContain('我已完成支付，刷新状态')
    expect(document.body.textContent).not.toContain('55555555')

    // Accidental backdrop click while payment is pending must NOT close the checkout dialog
    const backdrop = document.querySelector<HTMLDivElement>('.arkme-billing-backdrop')!
    await act(async () => { backdrop.click() })
    expect(onClose).not.toHaveBeenCalled()

    // Clicking manual status refresh resolves delayed payment immediately
    const manualCheckBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('我已完成支付，刷新状态'))!
    await act(async () => { manualCheckBtn.click() })
    expect(document.body.textContent).toContain('充值成功，60 即我豆已到账')
    openSpy.mockRestore()
  })

  it('guides bean-deficit user through WeChat QR top-up and completes AI points exchange', async () => {
    let availableBeans = 10
    let pointsBalance = '0'
    const onChanged = vi.fn()

    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'account.points.query') {
        return { accountScope: 'prod:11', unit: 'ai_points', availablePoints: pointsBalance, reservedPoints: '0', grantedPoints: '0', purchasedPoints: pointsBalance, observedAt: 1, grants: [] }
      }
      if (op === 'models.directory') {
        return { accountScope: 'prod:11', models: [], failures: [], observedAt: 1 }
      }
      if (op === 'beans.topup.products') {
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          beansPerCny: 10,
          products: [
            { productCode: 'beans_60', title: '60 即我豆', priceMinor: 600, beanAmount: 60, currency: 'CNY', sortOrder: 10, enabled: true, paymentMethods: [{ id: 'wechat_native', provider: 'wechat', actionType: 'display_qr' }] },
            { productCode: 'beans_180', title: '180 即我豆', priceMinor: 1800, beanAmount: 180, currency: 'CNY', sortOrder: 20, enabled: true, paymentMethods: [{ id: 'wechat_native', provider: 'wechat', actionType: 'display_qr' }] },
          ],
        }
      }
      if (op === 'beans.aiPoints.products') {
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          pointsPerBean: 10,
          products: [{ productCode: 'ai_1000', title: '1,000 积分', beanCost: 100, points: 1000, creditNanoCny: '10000000000', sortOrder: 10, enabled: true }],
        }
      }
      if (op === 'beans.topup.create') {
        availableBeans = 190
        return {
          accountScope: 'prod:11',
          orderId: '22222222-3333-4444-8555-666666666666',
          status: 'paid',
          paymentProvider: 'wechat',
          paymentMethod: 'wechat_native',
          currency: 'CNY',
          priceMinor: 1800,
          beanAmount: 180,
          pollIntervalMillis: 1000,
        }
      }
      if (op === 'beans.aiPoints.purchase') {
        availableBeans = 90
        pointsBalance = '1000'
        return {
          accountScope: 'prod:11',
          order: { orderId: '33333333-4444-4555-8666-777777777777', bizType: 'ai_points', productCode: 'ai_1000', title: '1,000 积分', beanCost: 100, points: 1000, creditNanoCny: '10000000000', status: 'completed', createdAt: 2 },
          wallet: { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 90, accountVersion: 3, updatedAt: 2 },
        }
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="buy-ai-points" onChanged={onChanged} onClose={() => {}} />)
    })

    // Dedicated AI quota recharge dialog has no mixed Jiwo Beans tabs
    expect(document.querySelectorAll('[role="tab"]').length).toBe(0)
    expect(document.body.textContent).toContain('充值 AI 额度')

    // User lacks 90 beans (has 10, needs 100) -> clicks go topup -> preselects beans_180
    const deficitBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('差 90 豆'))!
    await act(async () => { deficitBtn.click() })

    const wxBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('微信扫码支付'))!
    await act(async () => { wxBtn.click() })

    const backToBuyBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('返回继续充值 AI 额度'))!
    await act(async () => { backToBuyBtn.click() })

    const exchangeBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('使用 100 即我豆充值'))!
    await act(async () => { exchangeBtn.click() })

    expect(document.body.textContent).toContain('为 AI 额度充值 1,000 积分，到账后永久有效且不可退回即我豆')
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '确认充值')!
    await act(async () => { confirmBtn.click() })

    expect(document.body.textContent).toContain('充值成功，已增加 1,000 积分（消耗 100 即我豆）')
    expect(onChanged).toHaveBeenCalled()
  })

  it('prevents double-click duplicate top-up orders and reloads product catalog on header refresh', async () => {
    let resolveCreate: ((v: unknown) => void) | undefined
    let createCalls = 0
    let topupProductsCalls = 0
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 0, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'beans.topup.products') {
        topupProductsCalls += 1
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          beansPerCny: 10,
          products: [{
            productCode: 'beans_60',
            title: '60 即我豆',
            priceMinor: 600,
            beanAmount: 60,
            currency: 'CNY',
            sortOrder: 10,
            enabled: true,
            paymentMethods: [{ id: 'wechat_native', provider: 'wechat', actionType: 'display_qr' }],
          }],
        }
      }
      if (op === 'beans.topup.create') {
        createCalls += 1
        return new Promise(resolve => { resolveCreate = resolve })
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="topup" onClose={() => {}} />)
    })

    // Header refresh while idle on topup mode must reload product catalog as well as wallet
    const initialCatalogCalls = topupProductsCalls
    const refreshBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '刷新')!
    await act(async () => { refreshBtn.click() })
    expect(topupProductsCalls).toBe(initialCatalogCalls + 1)

    // Synchronous double-click before React re-renders disabled attribute must only fire ONE beans.topup.create
    const wxBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('微信扫码支付'))!
    await act(async () => {
      wxBtn.click()
      wxBtn.click()
    })
    expect(createCalls).toBe(1)

    await act(async () => {
      resolveCreate?.({
        accountScope: 'prod:11',
        orderId: '44444444-5555-4666-8777-888888888888',
        status: 'pending',
        paymentProvider: 'wechat',
        paymentMethod: 'wechat_native',
        currency: 'CNY',
        priceMinor: 600,
        beanAmount: 60,
        pollIntervalMillis: 60_000,
        paymentAction: { type: 'display_qr', qrContent: 'weixin://wxpay/bizpayurl?pr=test' },
      })
    })
    expect(document.body.textContent).toContain('我已完成支付，刷新状态')
  })

  it('prevents double-click duplicate AI points purchase and immediately broadcasts delivering debit', async () => {
    let resolvePurchase: ((v: unknown) => void) | undefined
    let purchaseCalls = 0
    const onChanged = vi.fn()
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 100, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'account.points.query') {
        return { accountScope: 'prod:11', unit: 'ai_points', availablePoints: '0', reservedPoints: '0', grantedPoints: '0', purchasedPoints: '0', observedAt: 1, grants: [] }
      }
      if (op === 'beans.aiPoints.products') {
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          pointsPerBean: 10,
          products: [{ productCode: 'ai_100', title: '100 积分', beanCost: 10, points: 100, creditNanoCny: '1000000000', sortOrder: 10, enabled: true }],
        }
      }
      if (op === 'beans.aiPoints.purchase') {
        purchaseCalls += 1
        return new Promise(resolve => { resolvePurchase = resolve })
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="buy-ai-points" onChanged={onChanged} onClose={() => {}} />)
    })

    const exchangeBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('使用 10 即我豆充值'))!
    await act(async () => { exchangeBtn.click() })
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '确认充值')!
    await act(async () => {
      confirmBtn.click()
      confirmBtn.click()
    })
    expect(purchaseCalls).toBe(1)

    await act(async () => {
      resolvePurchase?.({
        accountScope: 'prod:11',
        order: { orderId: '55555555-6666-4777-8888-999999999999', bizType: 'ai_points', productCode: 'ai_100', title: '100 积分', beanCost: 10, points: 100, creditNanoCny: '1000000000', status: 'delivering', createdAt: 2 },
        wallet: { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 90, accountVersion: 2, updatedAt: 2 },
      })
    })
    expect(document.body.textContent).toContain('AI 额度到账中')
    expect(onChanged).toHaveBeenCalled()
  })

  it('re-checks status on focus after top-up expiry and prioritizes Check Status over Regenerate while status is pending', async () => {
    let statusCalls = 0
    const expiresAtMillis = Date.now() - 1_000
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 10, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'beans.topup.products') {
        return {
          accountScope: 'prod:11',
          unit: 'jiwo_beans',
          beansPerCny: 10,
          products: [{
            productCode: 'beans_60',
            title: '60 即我豆',
            priceMinor: 600,
            beanAmount: 60,
            currency: 'CNY',
            sortOrder: 10,
            enabled: true,
            paymentMethods: [{ id: 'alipay_pc_web', provider: 'alipay', actionType: 'open_url' }],
          }],
        }
      }
      if (op === 'beans.topup.create') {
        return {
          accountScope: 'prod:11',
          orderId: '66666666-7777-4888-8999-aaaaaaaaaaaa',
          status: 'pending',
          paymentProvider: 'alipay',
          paymentMethod: 'alipay_pc_web',
          currency: 'CNY',
          priceMinor: 600,
          beanAmount: 60,
          expiresAtMillis,
          pollIntervalMillis: 60_000,
          paymentAction: { type: 'open_url', url: 'https://openapi.alipay.com/gateway.do?expired=1' },
        }
      }
      if (op === 'beans.topup.status') {
        statusCalls += 1
        return {
          accountScope: 'prod:11',
          orderId: '66666666-7777-4888-8999-aaaaaaaaaaaa',
          status: statusCalls >= 2 ? 'paid' : 'pending',
          paymentProvider: 'alipay',
          paymentMethod: 'alipay_pc_web',
          currency: 'CNY',
          priceMinor: 600,
          beanAmount: 60,
          expiresAtMillis,
          pollIntervalMillis: 60_000,
          paymentAction: { type: 'open_url', url: 'https://openapi.alipay.com/gateway.do?expired=1' },
        }
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="topup" onClose={() => {}} />)
    })

    const alipayBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('支付宝'))!
    await act(async () => { alipayBtn.click() })

    // Already-expired order must NOT open Alipay browser window
    expect(openSpy).not.toHaveBeenCalled()
    // Primary action while pending-expired must be "重新检查状态", NOT "重新生成"
    const recheckBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '重新检查状态')!
    const regenBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '重新生成')!
    expect(recheckBtn.className).toContain('arkme-billing-primary-action')
    expect(regenBtn.className).toContain('arkme-beans-secondary-btn')

    // Window focus after expiry must still actively re-check status and settle late payment
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(statusCalls).toBeGreaterThanOrEqual(2)
    expect(document.body.textContent).toContain('充值成功，60 即我豆已到账')
    openSpy.mockRestore()
  })

  it('localizes 429/401 errors in English and surfaces account.points.query failure without losing wallet', async () => {
    connectArkmeLocale({ getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:11', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 80, accountVersion: 1, updatedAt: 1 }
      }
      if (op === 'account.points.query') {
        const err = new Error('Arkme 服务返回 HTTP 429') as Error & { body?: unknown }
        err.body = { code: 'arkme-http-error', upstreamStatus: 429 }
        throw err
      }
      if (op === 'beans.aiPoints.products') {
        const err = new Error('Arkme 登录已失效，请重新登录') as Error & { body?: unknown }
        err.body = { code: 'login-expired' }
        throw err
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:11" initialMode="buy-ai-points" onClose={() => {}} />)
    })

    const text = document.body.textContent ?? ''
    expect(text).toContain('Too many requests. Please wait a moment and try again.')
    expect(text).toContain('Your session expired. Sign in to Arkme again and retry.')
    expect(text).toContain('Jiwo Beans Balance: 80')
    expect(text).not.toMatch(/Arkme 服务返回|HTTP 429|登录已失效/)
    const closeBtn = document.querySelector<HTMLButtonElement>('[aria-label="Close dialog"]')
    expect(closeBtn).not.toBeNull()
  })

  it('resumes unsettled delivering spend order across close/reopen and broadcasts refreshed balances', async () => {
    const onChanged = vi.fn()
    let walletBeans = 100
    let walletVer = 1
    let spendStatus: 'delivering' | 'completed' = 'delivering'
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'beans.wallet.query') {
        return { accountScope: 'prod:22', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: walletBeans, accountVersion: walletVer, updatedAt: 1 }
      }
      if (op === 'account.points.query') {
        return { accountScope: 'prod:22', unit: 'ai_points', availablePoints: spendStatus === 'completed' ? '100' : '0', reservedPoints: '0', grantedPoints: '0', purchasedPoints: spendStatus === 'completed' ? '100' : '0', observedAt: 1, grants: [] }
      }
      if (op === 'beans.aiPoints.products') {
        return {
          accountScope: 'prod:22',
          unit: 'jiwo_beans',
          pointsPerBean: 10,
          products: [{ productCode: 'ai_100', title: '100 积分', beanCost: 10, points: 100, creditNanoCny: '1000000000', sortOrder: 10, enabled: true }],
        }
      }
      if (op === 'beans.aiPoints.purchase') {
        walletBeans = 90
        walletVer = 2
        return {
          accountScope: 'prod:22',
          order: { orderId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb', bizType: 'ai_points', productCode: 'ai_100', title: '100 积分', beanCost: 10, points: 100, creditNanoCny: '1000000000', status: 'delivering', createdAt: 2 },
          wallet: { accountScope: 'prod:22', unit: 'jiwo_beans', beansPerCny: 10, pointsPerBean: 10, availableBeans: 90, accountVersion: 2, updatedAt: 2 },
        }
      }
      if (op === 'beans.aiPoints.status') {
        return { orderId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb', bizType: 'ai_points', productCode: 'ai_100', title: '100 积分', beanCost: 10, points: 100, creditNanoCny: '1000000000', status: spendStatus, createdAt: 2 }
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:22" initialMode="buy-ai-points" onChanged={onChanged} onClose={() => {}} />)
    })
    const exchangeBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('使用 10 即我豆充值'))!
    await act(async () => { exchangeBtn.click() })
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '确认充值')!
    await act(async () => { confirmBtn.click() })
    expect(document.body.textContent).toContain('AI 额度到账中')

    // Close dialog while delivering, open Ledger (different initialMode), then reopen buy-ai-points ->
    // unsettled delivering order must NOT be wiped by opening Ledger!
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:22" initialMode="ledger" onClose={() => {}} />)
    })
    await act(async () => { root.unmount() })

    spendStatus = 'completed'
    root = createRoot(host)
    onChanged.mockClear()
    await act(async () => {
      root.render(<ArkmeBeansDialog accountScope="prod:22" initialMode="buy-ai-points" onChanged={onChanged} onClose={() => {}} />)
    })
    expect(document.body.textContent).toContain('AI 额度到账中')
    const refreshStatusBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '刷新状态')!
    await act(async () => { refreshStatusBtn.click() })
    expect(document.body.textContent).toContain('充值成功，已增加 100 积分')
    expect(onChanged).toHaveBeenCalled()
  })
})
