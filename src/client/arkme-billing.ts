import qrcode from 'qrcode-generator'
import type {
  ArkmeBillingPaymentAction,
  ArkmeBillingOrderSnapshot,
  ArkmeBillingPaymentMethod,
  ArkmeBillingProduct,
  ArkmeBillingOrderStatus,
} from '../types.js'

export interface ArkmeCheckoutAttempt {
  productId: string
  paymentMethod: ArkmeBillingPaymentMethod
  clientRequestId: string
}

type ArkmeBillingCrypto = Pick<Crypto, 'getRandomValues'> & Partial<Pick<Crypto, 'randomUUID'>>

export function createBillingClientRequestId(source: ArkmeBillingCrypto = globalThis.crypto): string {
  if (typeof source?.randomUUID === 'function') return source.randomUUID().toLowerCase()
  if (typeof source?.getRandomValues !== 'function') throw new Error('当前环境无法生成安全的支付请求标识')
  const bytes = source.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] ?? 0) & 0x0f | 0x40
  bytes[8] = (bytes[8] ?? 0) & 0x3f | 0x80
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function selectDefaultBillingProduct(products: ArkmeBillingProduct[]): ArkmeBillingProduct | undefined {
  return products.find(product => product.enabled)
}

export function billingPaymentAvailable(
  product: ArkmeBillingProduct | undefined,
  paymentMethod: ArkmeBillingPaymentMethod,
): boolean {
  return product?.enabled === true && product.paymentMethods.some(method => method.id === paymentMethod)
}

export function activateBillingPaymentAction(
  action: ArkmeBillingPaymentAction | undefined,
  openURL: (url: string) => void,
): boolean {
  if (action?.type !== 'open_url') return false
  openURL(action.url)
  return true
}

function billingErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const body = 'body' in error ? error.body : undefined
  if (typeof body === 'object' && body !== null && 'code' in body && typeof body.code === 'string') return body.code
  return 'code' in error && typeof error.code === 'string' ? error.code : ''
}

async function waitForBillingRetry(millis: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, millis))
}

export async function createBillingOrderWithProcessingRetry<T>(
  attempt: ArkmeCheckoutAttempt,
  createOrder: (input: ArkmeCheckoutAttempt) => Promise<T>,
  wait: (millis: number) => Promise<void> = waitForBillingRetry,
): Promise<T> {
  for (let attemptIndex = 0; attemptIndex < 3; attemptIndex += 1) {
    try {
      return await createOrder(attempt)
    } catch (error) {
      if (billingErrorCode(error) !== 'order_processing' || attemptIndex === 2) throw error
      await wait(500)
    }
  }
  throw new Error('支付订单创建状态无效')
}

export function checkoutAttempt(
  previous: ArkmeCheckoutAttempt | undefined,
  productId: string,
  paymentMethod: ArkmeBillingPaymentMethod,
  createId: () => string,
): ArkmeCheckoutAttempt {
  if (previous?.productId === productId && previous.paymentMethod === paymentMethod) return previous
  return { productId, paymentMethod, clientRequestId: createId() }
}

export function checkoutAttemptAfterOrder(
  attempt: ArkmeCheckoutAttempt | undefined,
  status: ArkmeBillingOrderStatus,
): ArkmeCheckoutAttempt | undefined {
  return ['paid', 'expired', 'closed', 'failed'].includes(status) ? undefined : attempt
}

export type ArkmeBillingOrderScreen = ArkmeBillingOrderStatus

export function billingOrderScreen(
  order: Pick<ArkmeBillingOrderSnapshot, 'status' | 'expiresAtMillis'>,
  nowMillis: number,
): ArkmeBillingOrderScreen {
  return (order.status === 'pending' || order.status === 'closed') && nowMillis >= order.expiresAtMillis
    ? 'expired'
    : order.status
}

export function billingQrDataUrl(content: string | undefined): string {
  const normalized = content?.trim() ?? ''
  if (normalized === '') return ''
  const qr = qrcode(0, 'M')
  qr.addData(normalized)
  qr.make()
  return qr.createDataURL(6, 12)
}

export interface ArkmeBillingOrderPollerOptions<T extends { status: string } = ArkmeBillingOrderSnapshot> {
  readStatus(orderId: string, signal?: AbortSignal): Promise<T>
  onUpdate(order: T): void
  onError(error: unknown, retry: ArkmeBillingPollRetry): void
  onExpired?(): void
  isTerminalStatus?(status: string): boolean
  isHidden?(): boolean
  hiddenIntervalMillis?: number
  retryBackoffMillis?: readonly number[]
  postExpiryGraceMillis?: number
  maxPostExpiryPolls?: number
  minPostExpiryIntervalMillis?: number
  queueRefreshWhileInFlight?: boolean
  intervalMillis?: number
  now?: () => number
}

export interface ArkmeBillingPollRetry {
  willRetry: boolean
  retryInMillis?: number
}

const TERMINAL_ORDER_STATUSES = new Set<ArkmeBillingOrderStatus>(['paid', 'expired', 'closed', 'failed'])
const POLL_RETRY_BACKOFF_MILLIS = [1_000, 2_000, 4_000, 8_000, 10_000] as const

function billingPollErrorRetryable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('body' in error)) return true
  const body = error.body
  return !(typeof body === 'object' && body !== null && 'retryable' in body && body.retryable === false)
}

export class ArkmeBillingOrderPoller<T extends { status: string } = ArkmeBillingOrderSnapshot> {
  private timer: ReturnType<typeof setTimeout> | undefined
  private activeAbort: AbortController | undefined
  private generation = 0
  private refresh: ((options?: { allowExpired?: boolean }) => void) | undefined
  private readonly intervalMillis: number
  private readonly now: () => number

  constructor(private readonly options: ArkmeBillingOrderPollerOptions<T>) {
    this.intervalMillis = options.intervalMillis ?? 2_000
    this.now = options.now ?? Date.now
  }

  start(
    orderId: string,
    expiresAtMillis: number,
    requestedIntervalMillis?: number,
    initialStatus: string = 'pending',
  ): void {
    this.stop()
    const generation = this.generation
    const intervalMillis = requestedIntervalMillis !== undefined
      && Number.isFinite(requestedIntervalMillis) && requestedIntervalMillis > 0
      ? Math.min(10_000, Math.max(500, Math.trunc(requestedIntervalMillis)))
      : this.intervalMillis
    const backoff = this.options.retryBackoffMillis ?? POLL_RETRY_BACKOFF_MILLIS
    const isTerminal = this.options.isTerminalStatus
      ?? ((status: string) => TERMINAL_ORDER_STATUSES.has(status as ArkmeBillingOrderStatus))
    const graceMillis = Math.max(0, this.options.postExpiryGraceMillis ?? 0)
    const graceDeadline = expiresAtMillis + graceMillis
    const maxPostExpiryPolls = Math.max(0, this.options.maxPostExpiryPolls ?? 0)
    const minPostExpiryInterval = Math.max(500, this.options.minPostExpiryIntervalMillis ?? 5_000)
    const hasCustomTerminal = this.options.isTerminalStatus !== undefined
    const queueRefreshWhileInFlight = this.options.queueRefreshWhileInFlight !== false
    let currentStatus = initialStatus
    if (isTerminal(currentStatus)) return
    let inFlight = false
    let refreshQueued = false
    let queuedAllowExpired = false
    let queuedFromResume = false
    let postExpirySuccessChecks = 0
    let expiredNotified = false
    let retryAttempt = 0
    const tracksExpiry = () => hasCustomTerminal || currentStatus === 'pending'
    const notifyExpiredOnce = () => {
      if (expiredNotified) return
      expiredNotified = true
      this.options.onExpired?.()
    }
    const schedule = (delayMillis = intervalMillis) => {
      if (generation !== this.generation) return
      if (tracksExpiry()) {
        const remaining = expiresAtMillis - this.now()
        if (remaining <= 0) {
          notifyExpiredOnce()
          if (graceMillis > 0 && this.now() < graceDeadline && postExpirySuccessChecks < maxPostExpiryPolls && !this.options.isHidden?.()) {
            this.timer = setTimeout(() => { void poll(true, false) }, Math.max(minPostExpiryInterval, delayMillis))
            return
          }
          if (graceMillis === 0) this.stop()
          return
        }
        this.timer = setTimeout(() => { void poll(false, false) }, Math.min(delayMillis, remaining))
      } else {
        this.timer = setTimeout(() => { void poll(false, false) }, delayMillis)
      }
    }
    const poll = async (allowExpired = false, fromResume = false) => {
      if (generation !== this.generation) return
      const isExpiredNow = tracksExpiry() && this.now() >= expiresAtMillis
      if (isExpiredNow) {
        notifyExpiredOnce()
        if (!allowExpired && graceMillis === 0) {
          this.stop()
          return
        }
        if (!allowExpired) return
        if (!fromResume && postExpirySuccessChecks >= maxPostExpiryPolls) return
      }
      if (this.options.isHidden?.()) {
        if (!isExpiredNow) schedule(this.options.hiddenIntervalMillis ?? intervalMillis)
        return
      }
      if (inFlight) {
        if (!queueRefreshWhileInFlight) return
        refreshQueued = true
        if (allowExpired) queuedAllowExpired = true
        if (fromResume) queuedFromResume = true
        return
      }
      inFlight = true
      const controller = new AbortController()
      this.activeAbort = controller
      let nextDelayMillis = intervalMillis
      try {
        const order = await this.options.readStatus(orderId, controller.signal)
        if (generation !== this.generation || controller.signal.aborted) return
        retryAttempt = 0
        this.options.onUpdate(order)
        currentStatus = hasCustomTerminal
          ? order.status
          : billingOrderScreen({ status: order.status as ArkmeBillingOrderStatus, expiresAtMillis }, this.now())
        if (isTerminal(currentStatus)) {
          this.stop()
          return
        }
        if (graceMillis > 0 && this.now() >= expiresAtMillis) {
          postExpirySuccessChecks += 1
        }
      } catch (error) {
        if (generation !== this.generation || controller.signal.aborted) return
        if (!billingPollErrorRetryable(error)) {
          this.options.onError(error, { willRetry: false })
          this.stop()
          return
        }
        nextDelayMillis = backoff[Math.min(retryAttempt, backoff.length - 1)] ?? 10_000
        retryAttempt += 1
        this.options.onError(error, { willRetry: true, retryInMillis: nextDelayMillis })
      } finally {
        if (this.activeAbort === controller) this.activeAbort = undefined
        inFlight = false
      }
      if (generation !== this.generation) return
      if (refreshQueued) {
        const nextAllowExpired = queuedAllowExpired
        const nextFromResume = queuedFromResume
        refreshQueued = false
        queuedAllowExpired = false
        queuedFromResume = false
        if (!tracksExpiry() || this.now() < expiresAtMillis || (nextAllowExpired && (nextFromResume || postExpirySuccessChecks < maxPostExpiryPolls))) {
          void poll(nextAllowExpired, nextFromResume)
          return
        }
      }
      schedule(nextDelayMillis)
    }
    this.refresh = options => {
      if (generation !== this.generation) return
      if (this.options.isHidden?.()) return
      const allowExpired = options?.allowExpired === true
      if (this.timer !== undefined) clearTimeout(this.timer)
      this.timer = undefined
      if (inFlight) {
        if (!queueRefreshWhileInFlight) return
        refreshQueued = true
        if (allowExpired) queuedAllowExpired = true
        queuedFromResume = true
        return
      }
      void poll(allowExpired, true)
    }
    schedule()
  }

  refreshNow(options?: { allowExpired?: boolean }): void {
    this.refresh?.(options)
  }

  stop(): void {
    this.generation += 1
    this.activeAbort?.abort()
    this.activeAbort = undefined
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.refresh = undefined
  }
}
