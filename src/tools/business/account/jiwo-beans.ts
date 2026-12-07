import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { formatJiwoBeans, type ArkmeBeansLedgerEntryType } from '../../../jiwo-beans.js'
import { defineArkmeCoreToolModule } from '../../contract/module.js'
import { withArkmeConfirmationContext } from '../../shared/conversational-confirmation.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'

export const beansWalletToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.account.beans-wallet.v1',
    toolName: 'arkme_beans_wallet',
    kind: 'business',
    phase: 'core',
    effect: 'read',
    profiles: ['business', 'hybrid'],
  },
  create: ports => defineTool({
    name: 'arkme_beans_wallet',
    description: 'Read the signed-in Arkme account Jiwo Beans (即我豆) wallet balance, conversion rates, or a pending spend order status when orderId is provided. This read cannot recharge cash or spend beans.',
    parameters: {
      orderId: { type: 'string', description: 'Optional spend orderId returned by arkme_beans_buy_ai_points when status was delivering' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const { accountScope: walletScope, ...wallet } = await ports.beansWallet(undefined, exec.signal)
      if (typeof args.orderId === 'string' && args.orderId.trim() !== '') {
        const { accountScope: _orderScope, ...order } = await ports.beansSpendOrderStatus(args.orderId.trim(), walletScope, exec.signal)
        return taggedJSON('即我豆余额与兑换状态', { wallet, order })
      }
      return taggedJSON('即我豆余额', wallet)
    },
  }),
})

export const beansLedgerToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.account.beans-ledger.v1',
    toolName: 'arkme_beans_ledger',
    kind: 'business',
    phase: 'core',
    effect: 'read',
    profiles: ['business', 'hybrid'],
  },
  create: ports => defineTool({
    name: 'arkme_beans_ledger',
    description: 'Read paginated Jiwo Beans (即我豆) top-up and spend ledger entries for the signed-in account.',
    parameters: {
      entryType: { type: 'string', enum: ['topup', 'spend', 'spend_refund', 'topup_revoke', 'admin_adjust'], description: 'Optional ledger entry type filter' },
      beforeId: { type: 'number', description: 'Optional cursor ID returned as nextBeforeId' },
      limit: { type: 'number', description: 'Page size between 1 and 100 (default 20)' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const { accountScope: _scope, ...page } = await ports.beansLedger(
        {
          ...(args.entryType ? { entryType: args.entryType as ArkmeBeansLedgerEntryType } : {}),
          ...(args.beforeId !== undefined ? { beforeId: args.beforeId } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        },
        undefined,
        exec.signal,
      )
      return taggedJSON('即我豆明细', page)
    },
  }),
})

export const beansCatalogToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.account.beans-catalog.v1',
    toolName: 'arkme_beans_catalog',
    kind: 'business',
    phase: 'core',
    effect: 'read',
    profiles: ['business', 'hybrid'],
  },
  create: ports => defineTool({
    name: 'arkme_beans_catalog',
    description: 'Read available Jiwo Beans top-up tiers and AI-points packages purchasable with Jiwo Beans. Cash top-up must be completed in the built-in Arkme UI.',
    parameters: {},
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (_args, exec) => {
      const [topup, aiPoints] = await Promise.all([
        ports.beansTopupProducts(undefined, exec.signal),
        ports.beansAiPointsProducts(undefined, exec.signal),
      ])
      return taggedJSON('即我豆商品目录', {
        currency: topup.currency,
        beansPerCny: topup.beansPerCny,
        topupProducts: topup.products.filter(p => p.enabled).sort((a, b) => a.sortOrder - b.sortOrder),
        pointsPerBean: aiPoints.pointsPerBean,
        aiPointsProducts: aiPoints.products.filter(p => p.enabled).sort((a, b) => a.sortOrder - b.sortOrder),
      })
    },
  }),
})

interface PreparedBeansBuyContext {
  scope: string
  productCode: string
  title: string
  beanCost: number
  points: number
  availableBeans: number
  clientRequestId: string
  isExplicitRetry: boolean
}

export const beansBuyAiPointsToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.account.beans-buy-ai-points.v1',
    toolName: 'arkme_beans_buy_ai_points',
    kind: 'business',
    phase: 'core',
    effect: 'write',
    grant: 'explicit-user-write',
    profiles: ['business', 'hybrid'],
  },
  create: ports => {
    const prepare = async (
      rawArgs: { productCode?: unknown; clientRequestId?: unknown },
      signal?: AbortSignal,
    ): Promise<PreparedBeansBuyContext> => {
      const productCode = typeof rawArgs.productCode === 'string' ? rawArgs.productCode.trim() : ''
      if (productCode === '') throw new Error('请指定有效的 AI 积分套餐编码（productCode）')
      const explicitClientId = typeof rawArgs.clientRequestId === 'string' ? rawArgs.clientRequestId.trim().toLowerCase() : ''
      if (explicitClientId !== '' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(explicitClientId)) {
        throw new Error('clientRequestId 必须是有效的 UUID 格式，或留空由系统自动生成')
      }
      const [wallet, catalog] = await Promise.all([
        ports.beansWallet(undefined, signal),
        ports.beansAiPointsProducts(undefined, signal),
      ])
      if (wallet.accountScope !== catalog.accountScope) {
        throw new Error('账号已切换，请重新确认后再兑换')
      }
      const product = catalog.products.find(item => item.productCode === productCode && item.enabled)
      if (!product) {
        throw new Error(`未找到可购买的 AI 积分套餐：${productCode}`)
      }
      if (explicitClientId === '' && wallet.availableBeans < product.beanCost) {
        throw new Error(`即我豆余额不足（当前 ${formatJiwoBeans(wallet.availableBeans)} 豆，需 ${formatJiwoBeans(product.beanCost)} 豆），请先在即我豆界面完成充值`)
      }
      return {
        scope: wallet.accountScope,
        productCode: product.productCode,
        title: product.title,
        beanCost: product.beanCost,
        points: product.points,
        availableBeans: wallet.availableBeans,
        clientRequestId: explicitClientId || randomUUID(),
        isExplicitRetry: explicitClientId !== '',
      }
    }

    const commit = async (prepared: PreparedBeansBuyContext, signal?: AbortSignal) => {
      try {
        const result = await ports.purchaseAiPointsWithBeans(
          {
            productCode: prepared.productCode,
            clientRequestId: prepared.clientRequestId,
          },
          prepared.scope,
          signal,
        )
        const { accountScope: _orderScope, ...order } = result.order
        const { accountScope: _walletScope, ...wallet } = result.wallet
        const statusSummary = order.status === 'delivering'
          ? '即我豆已扣除，AI 积分正在后台异步发放，请勿重复发起新的扣豆购买。'
          : order.status === 'refunded'
            ? 'AI 积分发放未完成，扣除的即我豆已自动退回账户。'
            : '兑换已完成，AI 积分已到账。'
        const nextAction = order.status === 'delivering'
          ? `可调用 arkme_beans_wallet({ orderId: "${order.orderId}" }) 查询最终发放结果。`
          : undefined
        return taggedJSON('即我豆购买 AI 积分结果', { order, wallet, statusSummary, ...(nextAction ? { nextAction } : {}) })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        throw new Error(`${msg}（clientRequestId=${prepared.clientRequestId}；如需核对或重试请先查询 arkme_beans_wallet / arkme_beans_ledger 或复用此 clientRequestId，切勿直接新建重复扣豆请求）`)
      }
    }

    return withArkmeConfirmationContext(
      defineTool({
        name: 'arkme_beans_buy_ai_points',
        description: 'Spend Jiwo Beans (即我豆) to purchase an AI points package for the signed-in account after explicit human confirmation.',
        parameters: {
          productCode: { type: 'string', required: true, description: 'Product code from arkme_beans_catalog aiPointsProducts' },
          clientRequestId: { type: 'string', description: 'Optional stable UUID idempotency key for retries' },
        },
        output: TEXT_OUTPUT,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => commit(await prepare(args, exec.signal), exec.signal),
      }),
      {
        prepare: (args, exec) => prepare(args as { productCode?: unknown; clientRequestId?: unknown }, exec.signal),
        question: (_args, prepared) => prepared.isExplicitRetry
          ? `是否确认使用同一幂等单号（clientRequestId=${prepared.clientRequestId}）重试/核对兑换「${prepared.title}」（${formatJiwoBeans(prepared.beanCost)} 即我豆 → ${formatJiwoBeans(prepared.points)} AI 积分，当前可用余额 ${formatJiwoBeans(prepared.availableBeans)} 即我豆；若原单已扣豆则直接返回原单结果不会重复扣豆）？`
          : `是否确认使用 ${formatJiwoBeans(prepared.beanCost)} 即我豆兑换「${prepared.title}」（共 ${formatJiwoBeans(prepared.points)} AI 积分）？当前账户可用余额为 ${formatJiwoBeans(prepared.availableBeans)} 即我豆，兑换后不可退回即我豆。`,
        execute: (_args, exec, prepared) => commit(prepared, exec.signal),
      },
    )
  },
})

export const jiwoBeansToolModules = [
  beansWalletToolModule,
  beansLedgerToolModule,
  beansCatalogToolModule,
  beansBuyAiPointsToolModule,
]
