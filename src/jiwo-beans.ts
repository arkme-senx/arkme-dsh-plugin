import type { ArkmeBillingPaymentAction, ArkmeBillingPaymentMethod, ArkmeBillingPaymentMethodOption } from './types.js'

export interface ArkmeBeansWallet {
  accountScope: string
  unit: 'jiwo_beans'
  beansPerCny: number
  pointsPerBean: number
  availableBeans: number
  accountVersion: number
  updatedAt: number
}

export type ArkmeBeansLedgerEntryType = 'topup' | 'spend' | 'spend_refund' | 'topup_revoke' | 'admin_adjust'

export interface ArkmeBeansLedgerItem {
  id: number
  ledgerUid: string
  entryType: ArkmeBeansLedgerEntryType
  deltaBeans: number
  balanceAfter: number
  bizType: string
  bizOrderUid: string
  paymentProvider?: string
  paymentMethod?: string
  title: string
  createdAt: number
}

export interface ArkmeBeansLedgerQuery {
  entryType?: ArkmeBeansLedgerEntryType | ''
  beforeId?: number
  limit?: number
}

export interface ArkmeBeansLedgerPage {
  accountScope: string
  unit: 'jiwo_beans'
  items: ArkmeBeansLedgerItem[]
  nextBeforeId: number
  hasMore: boolean
}

export interface ArkmeBeansTopupProduct {
  productCode: string
  title: string
  description?: string
  priceMinor: number
  beanAmount: number
  storeProductId?: string
  currency: 'CNY'
  paymentMethods: ArkmeBillingPaymentMethodOption[]
  sortOrder: number
  enabled: boolean
}

export interface ArkmeBeansTopupProductList {
  accountScope: string
  currency: 'CNY'
  unit: 'jiwo_beans'
  beansPerCny: number
  products: ArkmeBeansTopupProduct[]
}

export interface ArkmeBeansTopupCreateInput {
  productCode: string
  paymentMethod: ArkmeBillingPaymentMethod
  clientRequestId: string
}

export type ArkmeBeansTopupOrderStatus = 'pending' | 'paid' | 'closed' | 'revoked'

export interface ArkmeBeansTopupOrder {
  accountScope: string
  orderId: string
  status: ArkmeBeansTopupOrderStatus
  paymentProvider: 'wechat' | 'alipay'
  paymentMethod: ArkmeBillingPaymentMethod
  currency: 'CNY'
  priceMinor: number
  beanAmount: number
  expiresAtMillis?: number
  paidAtMillis?: number
  creditedAtMillis?: number
  pollIntervalMillis?: number
  paymentAction?: ArkmeBillingPaymentAction
}

export interface ArkmeBeansAiPointsProduct {
  productCode: string
  title: string
  description?: string
  beanCost: number
  points: number
  creditNanoCny: string
  sortOrder: number
  enabled: boolean
}

export interface ArkmeBeansAiPointsProductList {
  accountScope: string
  unit: 'jiwo_beans'
  pointsPerBean: number
  products: ArkmeBeansAiPointsProduct[]
}

export interface ArkmeBeansPurchaseAiPointsInput {
  productCode: string
  clientRequestId: string
}

export type ArkmeBeansSpendOrderStatus = 'delivering' | 'completed' | 'refunded'

export interface ArkmeBeansSpendOrder {
  accountScope: string
  orderId: string
  bizType: string
  productCode: string
  title: string
  beanCost: number
  points: number
  creditNanoCny: string
  status: ArkmeBeansSpendOrderStatus
  completedAtMillis?: number
  refundedAtMillis?: number
  createdAt: number
}

export interface ArkmeBeansPurchaseAiPointsResult {
  accountScope: string
  order: ArkmeBeansSpendOrder
  wallet: ArkmeBeansWallet
}

export function formatJiwoBeans(amount: number): string {
  if (!Number.isFinite(amount)) return '0'
  const truncated = Math.trunc(amount)
  const formatted = Math.abs(truncated).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return truncated < 0 ? `-${formatted}` : formatted
}
