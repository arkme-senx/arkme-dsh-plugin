import type {
  ArkmeBeansAiPointsProduct,
  ArkmeBeansAiPointsProductList,
  ArkmeBeansLedgerEntryType,
  ArkmeBeansLedgerItem,
  ArkmeBeansLedgerPage,
  ArkmeBeansLedgerQuery,
  ArkmeBeansPurchaseAiPointsInput,
  ArkmeBeansPurchaseAiPointsResult,
  ArkmeBeansSpendOrder,
  ArkmeBeansSpendOrderStatus,
  ArkmeBeansTopupCreateInput,
  ArkmeBeansTopupOrder,
  ArkmeBeansTopupOrderStatus,
  ArkmeBeansTopupProduct,
  ArkmeBeansTopupProductList,
  ArkmeBeansWallet,
} from '../jiwo-beans.js'
import type {
  ArkmeBillingPaymentAction,
  ArkmeBillingPaymentMethod,
  ArkmeBillingPaymentMethodOption,
} from '../types.js'
import { ArkmePluginError, objectValue, stringValue, type ServiceRuntime } from './service.js'

const DESKTOP_PAYMENT_METHODS: readonly ArkmeBillingPaymentMethod[] = ['wechat_native', 'alipay_pc_web']
const LEDGER_ENTRY_TYPES = new Set<ArkmeBeansLedgerEntryType>(['topup', 'spend', 'spend_refund', 'topup_revoke', 'admin_adjust'])
const RETRYABLE_BEANS_ERROR_CODES = new Set([
  'order_processing',
  'beans_unavailable',
  'purchase_unavailable',
  'arkme-network-error',
  'arkme-timeout',
  'arkme-request-queue-full',
  'arkme-response-invalid',
])

const BEANS_BACKEND_ERROR_MAP: Record<string, { message: string; httpStatus: number; retryable: boolean }> = {
  insufficient_beans: { message: '即我豆余额不足，请先充值', httpStatus: 409, retryable: false },
  product_unavailable: { message: '当前档位暂不可用，请刷新后重选', httpStatus: 400, retryable: false },
  order_not_found: { message: '未找到对应即我豆订单', httpStatus: 404, retryable: false },
  order_closed: { message: '订单已关闭或过期，请重新发起', httpStatus: 409, retryable: false },
  purchase_revoked: { message: '该笔充值订单已退款或撤销', httpStatus: 409, retryable: false },
  request_conflict: { message: '订单状态已变更，请重新发起', httpStatus: 409, retryable: false },
  invalid_payment: { message: '支付校验未通过，请稍后重试', httpStatus: 400, retryable: false },
  invalid_beans_request: { message: '操作未能完成，请刷新后重试', httpStatus: 400, retryable: false },
  payment_pending: { message: '支付结果确认中，请稍候', httpStatus: 409, retryable: true },
  order_processing: { message: '订单正在处理中，请稍候重试', httpStatus: 409, retryable: true },
  beans_unavailable: { message: '即我豆服务暂不可用，请稍后重试', httpStatus: 503, retryable: true },
}

function requireString(value: unknown, field: string): string {
  const normalized = stringValue(value).trim()
  if (normalized === '') throw new ArkmePluginError('beans-contract-invalid', `即我豆接口字段 ${field} 无效`, true, 502)
  return normalized
}

function requireNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ArkmePluginError('beans-contract-invalid', `即我豆接口字段 ${field} 无效`, true, 502)
  }
  return value
}

function requirePositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ArkmePluginError('beans-contract-invalid', `即我豆接口字段 ${field} 无效`, true, 502)
  }
  return value
}

function requireSafeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ArkmePluginError('beans-contract-invalid', `即我豆接口字段 ${field} 无效`, true, 502)
  }
  return value
}

function requireUuid(value: unknown, field: string, errorCode = 'beans-contract-invalid'): string {
  const normalized = stringValue(value).trim().toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    const upstream = errorCode === 'beans-contract-invalid'
    throw new ArkmePluginError(errorCode, `即我豆接口字段 ${field} 无效`, upstream, upstream ? 502 : 400)
  }
  return normalized
}

function optionalIsoMillis(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const millis = Date.parse(requireString(value, field))
  if (!Number.isFinite(millis)) throw new ArkmePluginError('beans-contract-invalid', `即我豆接口字段 ${field} 无效`, true, 502)
  return millis
}

function parsePaymentMethods(value: unknown): ArkmeBillingPaymentMethodOption[] {
  if (!Array.isArray(value)) throw new ArkmePluginError('beans-contract-invalid', '即我豆充值支付方式无效', true, 502)
  const result: ArkmeBillingPaymentMethodOption[] = []
  for (const raw of value) {
    const item = objectValue(raw)
    const id = requireString(item.id, 'payment_methods.id')
    const provider = requireString(item.provider, 'payment_methods.provider')
    const actionType = requireString(item.action_type, 'payment_methods.action_type')
    const valid = (id === 'wechat_native' && provider === 'wechat' && actionType === 'display_qr')
      || (id === 'alipay_pc_web' && provider === 'alipay' && actionType === 'open_url')
    if (!valid) continue
    if (!result.some(existing => existing.id === id)) {
      result.push({
        id: id as ArkmeBillingPaymentMethod,
        provider: provider as ArkmeBillingPaymentMethodOption['provider'],
        actionType: actionType as ArkmeBillingPaymentMethodOption['actionType'],
      })
    }
  }
  return result
}

function parsePaymentAction(value: unknown, paymentMethod: ArkmeBillingPaymentMethod): ArkmeBillingPaymentAction {
  const action = objectValue(value)
  const type = requireString(action.type, 'payment_action.type')
  if (type === 'open_url') {
    if (paymentMethod !== 'alipay_pc_web') {
      throw new ArkmePluginError('beans-contract-invalid', '支付动作与支付方式不匹配', true, 502)
    }
    const rawUrl = requireString(action.url, 'payment_action.url')
    let parsed: URL
    try { parsed = new URL(rawUrl) } catch {
      throw new ArkmePluginError('beans-contract-invalid', '支付链接无效', true, 502)
    }
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
      throw new ArkmePluginError('beans-contract-invalid', '支付链接不安全', true, 502)
    }
    return { type: 'open_url', url: parsed.href }
  }
  if (type === 'display_qr') {
    if (paymentMethod !== 'wechat_native') {
      throw new ArkmePluginError('beans-contract-invalid', '支付动作与支付方式不匹配', true, 502)
    }
    return { type: 'display_qr', qrContent: requireString(action.qr_code_content, 'payment_action.qr_code_content') }
  }
  throw new ArkmePluginError('beans-contract-invalid', '支付动作类型不受支持', true, 502)
}

export function parseBeansWallet(raw: unknown, accountScope: string): ArkmeBeansWallet {
  const data = objectValue(raw)
  const unit = requireString(data.unit, 'unit')
  if (unit !== 'jiwo_beans') throw new ArkmePluginError('beans-contract-invalid', '即我豆货币单位不匹配', true, 502)
  return {
    accountScope,
    unit: 'jiwo_beans',
    beansPerCny: requirePositiveInt(data.beans_per_cny, 'beans_per_cny'),
    pointsPerBean: requirePositiveInt(data.points_per_bean, 'points_per_bean'),
    availableBeans: requireNonNegativeInt(data.available_beans, 'available_beans'),
    accountVersion: requireNonNegativeInt(data.account_version, 'account_version'),
    updatedAt: requireNonNegativeInt(data.updated_at, 'updated_at'),
  }
}

export function parseBeansTopupOrder(raw: unknown, accountScope: string, requirePendingAction = false): ArkmeBeansTopupOrder {
  const order = objectValue(raw)
  const rawStatus = requireString(order.status, 'status')
  const statusMap: Record<string, ArkmeBeansTopupOrderStatus> = {
    pending_payment: 'pending',
    credited: 'paid',
    closed: 'closed',
    revoked: 'revoked',
  }
  const status = statusMap[rawStatus]
  if (status === undefined) throw new ArkmePluginError('beans-contract-invalid', '即我豆订单状态无效', true, 502)
  const paymentProvider = requireString(order.payment_provider, 'payment_provider')
  const paymentMethod = requireString(order.payment_method, 'payment_method')
  if (!((paymentMethod === 'wechat_native' && paymentProvider === 'wechat') || (paymentMethod === 'alipay_pc_web' && paymentProvider === 'alipay'))) {
    throw new ArkmePluginError('beans-contract-invalid', '即我豆支付方式不受支持', true, 502)
  }
  const typedMethod = paymentMethod as ArkmeBillingPaymentMethod
  const currency = requireString(order.currency, 'currency')
  if (currency !== 'CNY') throw new ArkmePluginError('beans-contract-invalid', '即我豆支付币种无效', true, 502)
  const pollRaw = order.poll_interval_ms
  const pollIntervalMillis = typeof pollRaw === 'number' && Number.isSafeInteger(pollRaw) && pollRaw > 0
    ? Math.max(500, Math.min(10_000, pollRaw))
    : undefined
  const paymentAction = order.payment_action !== undefined && order.payment_action !== null
    ? parsePaymentAction(order.payment_action, typedMethod)
    : undefined
  const expiresAtMillis = optionalIsoMillis(order.expires_at, 'expires_at')
  const expired = expiresAtMillis !== undefined && expiresAtMillis <= Date.now()
  if (requirePendingAction && status === 'pending' && !expired && paymentAction === undefined) {
    throw new ArkmePluginError('beans-contract-invalid', '待支付订单缺少支付动作', true, 502)
  }
  const paidAtMillis = optionalIsoMillis(order.paid_at, 'paid_at')
  const creditedAtMillis = optionalIsoMillis(order.credited_at, 'credited_at')
  return {
    accountScope,
    orderId: requireUuid(order.order_uid, 'order_uid'),
    status,
    paymentProvider: paymentProvider as 'wechat' | 'alipay',
    paymentMethod: typedMethod,
    currency: 'CNY',
    priceMinor: requirePositiveInt(order.price_cent, 'price_cent'),
    beanAmount: requirePositiveInt(order.bean_amount, 'bean_amount'),
    ...(expiresAtMillis !== undefined ? { expiresAtMillis } : {}),
    ...(paidAtMillis !== undefined ? { paidAtMillis } : {}),
    ...(creditedAtMillis !== undefined ? { creditedAtMillis } : {}),
    ...(pollIntervalMillis !== undefined ? { pollIntervalMillis } : {}),
    ...(paymentAction !== undefined ? { paymentAction } : {}),
  }
}

export function parseBeansSpendOrder(raw: unknown, accountScope: string): ArkmeBeansSpendOrder {
  const order = objectValue(raw)
  const rawStatus = requireString(order.status, 'status')
  if (rawStatus !== 'delivering' && rawStatus !== 'completed' && rawStatus !== 'refunded') {
    throw new ArkmePluginError('beans-contract-invalid', '即我豆兑换订单状态无效', true, 502)
  }
  const completedAtMillis = optionalIsoMillis(order.completed_at, 'completed_at')
  const refundedAtMillis = optionalIsoMillis(order.refunded_at, 'refunded_at')
  return {
    accountScope,
    orderId: requireUuid(order.order_uid, 'order_uid'),
    bizType: requireString(order.biz_type, 'biz_type'),
    productCode: requireString(order.product_code, 'product_code'),
    title: requireString(order.title, 'title'),
    beanCost: requirePositiveInt(order.bean_cost, 'bean_cost'),
    points: requirePositiveInt(order.points, 'points'),
    creditNanoCny: requireString(order.credit_nano_cny, 'credit_nano_cny'),
    status: rawStatus as ArkmeBeansSpendOrderStatus,
    ...(completedAtMillis !== undefined ? { completedAtMillis } : {}),
    ...(refundedAtMillis !== undefined ? { refundedAtMillis } : {}),
    createdAt: requireNonNegativeInt(order.created_at, 'created_at'),
  }
}

/** Single Host owner for Jiwo Beans (即我豆) wallet, cash top-up, and AI points exchange across UI, SDK, and DSH Tools. */
export class JiwoBeansService {
  constructor(private readonly runtime: ServiceRuntime) {}

  private async session(expectedScope?: string) {
    const session = await this.runtime.requireSession()
    const scope = `${this.runtime.config.environment}:${session.userId}`
    if (expectedScope !== undefined && expectedScope !== scope) {
      throw new ArkmePluginError('beans-account-changed', '账号已切换，请重新读取即我豆余额', false, 409)
    }
    return { session, scope }
  }

  private normalizeError(error: unknown): unknown {
    if (!(error instanceof ArkmePluginError)) return error
    if (error.code === 'arkme-http-error' && error.upstreamStatus === 404) {
      return new ArkmePluginError('beans_unavailable', '当前服务版本暂不支持即我豆，请稍后重试', false, 404, {
        cause: error,
        upstreamStatus: 404,
      })
    }
    if (error.code === 'arkme-http-error' && error.upstreamStatus === 429) {
      return new ArkmePluginError('beans-rate-limited', '请求过于频繁，请稍候再试', true, 429, {
        cause: error,
        upstreamStatus: 429,
        ...(error.retryAfterMillis !== undefined ? { retryAfterMillis: error.retryAfterMillis } : {}),
      })
    }
    const mapped = BEANS_BACKEND_ERROR_MAP[error.code]
    const retryable = mapped ? mapped.retryable : (error.retryable || RETRYABLE_BEANS_ERROR_CODES.has(error.code))
    const message = mapped ? mapped.message : error.message
    const httpStatus = mapped ? mapped.httpStatus : error.httpStatus
    if (retryable === error.retryable && message === error.message && httpStatus === error.httpStatus) return error
    return new ArkmePluginError(error.code, message, retryable, httpStatus, {
      cause: error,
      ...(error.upstreamStatus !== undefined ? { upstreamStatus: error.upstreamStatus } : {}),
      ...(error.retryAfterMillis !== undefined ? { retryAfterMillis: error.retryAfterMillis } : {}),
      ...(error.writeOutcomeUnknown === true ? { writeOutcomeUnknown: true } : {}),
      ...(error.publishReceipt !== undefined ? { publishReceipt: error.publishReceipt } : {}),
      ...(error.failureKind !== undefined ? { failureKind: error.failureKind } : {}),
      ...(error.retryScope !== undefined ? { retryScope: error.retryScope } : {}),
      ...(error.recovery !== undefined ? { recovery: error.recovery } : {}),
      ...(error.imageFailures !== undefined ? { imageFailures: error.imageFailures } : {}),
    })
  }

  private async authPost<T>(
    path: string,
    body: Record<string, unknown>,
    lane: 'interactive-read' | 'write',
    expectedScope?: string,
    signal?: AbortSignal,
  ): Promise<{ raw: T; scope: string }> {
    let { session, scope } = await this.session(expectedScope)
    const dispatch = async (): Promise<T> => await this.runtime.post<T>(
      this.runtime.config.authBaseUrl,
      path,
      body,
      session.accessToken,
      [200],
      signal,
      true,
      this.runtime.authenticatedRequestOptions(session, 'auth', lane, {
        lane,
        ...(lane === 'interactive-read' ? { bypassCache: true } : { trackWriteOutcome: true }),
      }),
    )
    let raw: T
    try {
      raw = await dispatch()
    } catch (error) {
      if (!(error instanceof ArkmePluginError)
        || !['auth-http-401', 'auth-http-403', 'invalid_access_token'].includes(error.code)) {
        throw this.normalizeError(error)
      }
      session = await this.runtime.refreshAccessToken(session, signal)
      await this.session(scope)
      try {
        raw = await dispatch()
      } catch (retryError) {
        throw this.normalizeError(retryError)
      }
    }
    await this.session(scope)
    return { raw, scope }
  }

  async wallet(expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansWallet> {
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/wallet/query', {}, 'interactive-read', expectedScope, signal,
    )
    return parseBeansWallet(raw, scope)
  }

  async ledger(query: ArkmeBeansLedgerQuery = {}, expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansLedgerPage> {
    const limit = query.limit ?? 20
    const beforeId = query.beforeId ?? 0
    const entryType = (query.entryType ?? '').trim()
    if (entryType !== '' && !LEDGER_ENTRY_TYPES.has(entryType as ArkmeBeansLedgerEntryType)) {
      throw new ArkmePluginError('beans-query-invalid', '即我豆明细筛选类型无效', false, 400)
    }
    if (!Number.isSafeInteger(beforeId) || beforeId < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new ArkmePluginError('beans-query-invalid', '即我豆明细分页参数无效', false, 400)
    }
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/ledger/query',
      { entry_type: entryType, before_id: beforeId, limit },
      'interactive-read',
      expectedScope,
      signal,
    )
    const data = objectValue(raw)
    const rawItems = Array.isArray(data.items) ? data.items : []
    const items: ArkmeBeansLedgerItem[] = rawItems.map(entry => {
      const obj = objectValue(entry)
      const type = requireString(obj.entry_type, 'items.entry_type')
      if (!LEDGER_ENTRY_TYPES.has(type as ArkmeBeansLedgerEntryType)) {
        throw new ArkmePluginError('beans-contract-invalid', '即我豆账本类型无效', true, 502)
      }
      const provider = stringValue(obj.payment_provider).trim()
      const method = stringValue(obj.payment_method).trim()
      return {
        id: requirePositiveInt(obj.id, 'items.id'),
        ledgerUid: requireString(obj.ledger_uid, 'items.ledger_uid'),
        entryType: type as ArkmeBeansLedgerEntryType,
        deltaBeans: requireSafeInt(obj.delta_beans, 'items.delta_beans'),
        balanceAfter: requireNonNegativeInt(obj.balance_after, 'items.balance_after'),
        bizType: stringValue(obj.biz_type).trim(),
        bizOrderUid: stringValue(obj.biz_order_uid).trim(),
        ...(provider !== '' ? { paymentProvider: provider } : {}),
        ...(method !== '' ? { paymentMethod: method } : {}),
        title: stringValue(obj.title).trim(),
        createdAt: requireNonNegativeInt(obj.created_at, 'items.created_at'),
      }
    })
    return {
      accountScope: scope,
      unit: 'jiwo_beans',
      items,
      nextBeforeId: typeof data.next_before_id === 'number' && Number.isSafeInteger(data.next_before_id) ? data.next_before_id : 0,
      hasMore: data.has_more === true,
    }
  }

  async topupProducts(expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansTopupProductList> {
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/topup/products/query',
      { payment_methods: [...DESKTOP_PAYMENT_METHODS] },
      'interactive-read',
      expectedScope,
      signal,
    )
    const data = objectValue(raw)
    if (requireString(data.currency, 'currency') !== 'CNY') {
      throw new ArkmePluginError('beans-contract-invalid', '即我豆充值币种无效', true, 502)
    }
    const rawProducts = Array.isArray(data.products) ? data.products : []
    const products: ArkmeBeansTopupProduct[] = []
    for (const item of rawProducts) {
      const obj = objectValue(item)
      const methods = parsePaymentMethods(obj.payment_methods)
      if (methods.length === 0) continue
      const description = stringValue(obj.description).trim()
      const storeProductId = stringValue(obj.store_product_id).trim()
      products.push({
        productCode: requireString(obj.product_code, 'products.product_code'),
        title: requireString(obj.title, 'products.title'),
        ...(description !== '' ? { description } : {}),
        priceMinor: requirePositiveInt(obj.price_cent, 'products.price_cent'),
        beanAmount: requirePositiveInt(obj.bean_amount, 'products.bean_amount'),
        ...(storeProductId !== '' ? { storeProductId } : {}),
        currency: 'CNY',
        paymentMethods: methods,
        sortOrder: typeof obj.sort_order === 'number' && Number.isSafeInteger(obj.sort_order) ? obj.sort_order : 0,
        enabled: obj.enabled !== false,
      })
    }
    products.sort((a, b) => a.sortOrder - b.sortOrder)
    return {
      accountScope: scope,
      currency: 'CNY',
      unit: 'jiwo_beans',
      beansPerCny: requirePositiveInt(data.beans_per_cny, 'beans_per_cny'),
      products,
    }
  }

  async createTopupOrder(input: ArkmeBeansTopupCreateInput, expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    const productCode = stringValue(input.productCode).trim()
    if (productCode === '' || productCode.length > 64) {
      throw new ArkmePluginError('beans-product-invalid', '请选择有效的即我豆充值档位', false, 400)
    }
    if (input.paymentMethod !== 'wechat_native' && input.paymentMethod !== 'alipay_pc_web') {
      throw new ArkmePluginError('beans-payment-method-invalid', '请选择有效的支付方式', false, 400)
    }
    const clientOrderUid = requireUuid(input.clientRequestId, 'clientRequestId', 'beans-client-request-id-invalid')
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/topup/create',
      { client_order_uid: clientOrderUid, product_code: productCode, payment_method: input.paymentMethod },
      'write',
      expectedScope,
      signal,
    )
    return parseBeansTopupOrder(raw, scope, true)
  }

  async topupOrderStatus(orderId: string, expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    const orderUid = requireUuid(orderId, 'orderId', 'beans-order-id-invalid')
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/topup/status',
      { order_uid: orderUid },
      'interactive-read',
      expectedScope,
      signal,
    )
    return parseBeansTopupOrder(raw, scope, false)
  }

  async aiPointsProducts(expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansAiPointsProductList> {
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/ai-points/products/query',
      {},
      'interactive-read',
      expectedScope,
      signal,
    )
    const data = objectValue(raw)
    const rawProducts = Array.isArray(data.products) ? data.products : []
    const products: ArkmeBeansAiPointsProduct[] = rawProducts.map(item => {
      const obj = objectValue(item)
      const description = stringValue(obj.description).trim()
      return {
        productCode: requireString(obj.product_code, 'products.product_code'),
        title: requireString(obj.title, 'products.title'),
        ...(description !== '' ? { description } : {}),
        beanCost: requirePositiveInt(obj.bean_cost, 'products.bean_cost'),
        points: requirePositiveInt(obj.points, 'products.points'),
        creditNanoCny: requireString(obj.credit_nano_cny, 'products.credit_nano_cny'),
        sortOrder: typeof obj.sort_order === 'number' && Number.isSafeInteger(obj.sort_order) ? obj.sort_order : 0,
        enabled: obj.enabled !== false,
      }
    }).sort((a, b) => a.sortOrder - b.sortOrder)
    return {
      accountScope: scope,
      unit: 'jiwo_beans',
      pointsPerBean: requirePositiveInt(data.points_per_bean, 'points_per_bean'),
      products,
    }
  }

  async purchaseAiPoints(input: ArkmeBeansPurchaseAiPointsInput, expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansPurchaseAiPointsResult> {
    const productCode = stringValue(input.productCode).trim()
    if (productCode === '' || productCode.length > 64) {
      throw new ArkmePluginError('beans-product-invalid', '请选择有效的 AI 积分套餐', false, 400)
    }
    const clientOrderUid = requireUuid(input.clientRequestId, 'clientRequestId', 'beans-client-request-id-invalid')
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/ai-points/purchase',
      { client_order_uid: clientOrderUid, product_code: productCode },
      'write',
      expectedScope,
      signal,
    )
    const data = objectValue(raw)
    return {
      accountScope: scope,
      order: parseBeansSpendOrder(data.order, scope),
      wallet: parseBeansWallet(data.wallet, scope),
    }
  }

  async spendOrderStatus(orderId: string, expectedScope?: string, signal?: AbortSignal): Promise<ArkmeBeansSpendOrder> {
    const orderUid = requireUuid(orderId, 'orderId', 'beans-order-id-invalid')
    const { raw, scope } = await this.authPost<Record<string, unknown>>(
      '/api/v1/beans/ai-points/purchase/status',
      { order_uid: orderUid },
      'interactive-read',
      expectedScope,
      signal,
    )
    return parseBeansSpendOrder(raw, scope)
  }
}
