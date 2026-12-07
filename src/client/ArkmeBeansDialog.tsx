import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  ArkmeBeansAiPointsProduct,
  ArkmeBeansAiPointsProductList,
  ArkmeBeansLedgerEntryType,
  ArkmeBeansLedgerItem,
  ArkmeBeansLedgerPage,
  ArkmeBeansPurchaseAiPointsResult,
  ArkmeBeansSpendOrder,
  ArkmeBeansTopupOrder,
  ArkmeBeansTopupProduct,
  ArkmeBeansTopupProductList,
  ArkmeBeansWallet,
} from '../jiwo-beans.js'
import { formatJiwoBeans } from '../jiwo-beans.js'
import type { ArkmeBillingPaymentMethod } from '../types.js'
import { formatAiPoints, type ArkmeAiPointsAccount } from '../ai-points.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { callArkme } from './api.js'
import billingCss from './arkme-billing.css?inline'
import {
  activateBillingPaymentAction,
  billingQrDataUrl,
  createBillingClientRequestId,
  createBillingOrderWithProcessingRetry,
} from './arkme-billing.js'
import { AlipayIcon, WechatIcon, formatArkmeBillingPrice } from './ArkmeBillingSettings.js'
import { useArkmeEffectiveTimeZone } from './display-time-zone.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'
import { unifiedModelStore } from './use-unified-models.js'

export const ARKME_BEANS_CHANGED_EVENT = 'arkme:jiwo-beans-changed'

export type ArkmeBeansDialogMode = 'buy-ai-points' | 'topup' | 'ledger'

interface ArkmeBeansDialogProps {
  accountScope: string
  initialMode: ArkmeBeansDialogMode
  onClose(): void
  onChanged?(): void
}

const POST_EXPIRY_GRACE_MILLIS = 30_000
const MAX_POST_EXPIRY_POLLS = 3

interface UnsettledTopupEntry {
  order: ArkmeBeansTopupOrder
  productCode?: string | undefined
  walletVersionBeforeTopup?: number | undefined
}

interface UnsettledSessionOrders {
  topup?: UnsettledTopupEntry | undefined
  spend?: ArkmeBeansSpendOrder | undefined
}

interface ObservedBalancesSnapshot {
  availableBeans?: number | undefined
  accountVersion?: number | undefined
  availablePoints?: string | undefined
}

const sessionUnsettledOrders = new Map<string, UnsettledSessionOrders>()
const lastObservedBalancesByScope = new Map<string, ObservedBalancesSnapshot>()

/** Test helper to isolate module-level unsettled-order & balance memory across cases. */
export function resetArkmeBeansSessionStateForTest(): void {
  sessionUnsettledOrders.clear()
  lastObservedBalancesByScope.clear()
}

function getUnsettledTopup(scope: string): UnsettledTopupEntry | undefined {
  const entry = sessionUnsettledOrders.get(scope)?.topup
  if (!entry) return undefined
  if (entry.order.status !== 'pending') return undefined
  if (entry.order.expiresAtMillis !== undefined && Date.now() > entry.order.expiresAtMillis + POST_EXPIRY_GRACE_MILLIS) {
    return undefined
  }
  return entry
}

function getUnsettledSpend(scope: string): ArkmeBeansSpendOrder | undefined {
  const spend = sessionUnsettledOrders.get(scope)?.spend
  if (!spend || spend.status !== 'delivering') return undefined
  return spend
}

function errorUpstreamStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined
  const body = (error as { body?: unknown }).body
  if (typeof body === 'object' && body !== null && 'upstreamStatus' in body && typeof (body as { upstreamStatus?: unknown }).upstreamStatus === 'number') {
    return (body as { upstreamStatus: number }).upstreamStatus
  }
  return undefined
}

function errorMessage(error: unknown): string {
  const code = errorCodeOf(error)
  switch (code) {
    case 'beans-rate-limited':
      return tr('请求过于频繁，请稍候再试')
    case 'arkme-http-error':
      return errorUpstreamStatusOf(error) === 429
        ? tr('请求过于频繁，请稍候再试')
        : tr('服务暂时异常，请稍后重试')
    case 'login-expired':
    case 'auth-http-401':
      return tr('登录已失效，请重新登录即我后再试。')
    case 'login-required':
      return tr('请先登录即我后再试')
    case 'auth-http-403':
    case 'account-unavailable':
      return tr('当前账号暂不可用，请检查账号状态后重试')
    case 'login-context-changed':
    case 'beans-account-changed':
      return tr('账号已切换，请重新读取即我豆余额')
    case 'beans-contract-invalid':
    case 'arkme-response-invalid':
    case 'local-response-invalid':
    case 'internal-error':
    case 'origin-required':
    case 'arkme-request-aborted':
    case 'beans_unavailable':
    case 'purchase_unavailable':
      return tr('服务暂时异常，请稍后重试')
    case 'arkme-network-error':
    case 'arkme-timeout':
    case 'arkme-request-queue-full':
      return tr('网络连接异常，请稍后重试')
    case 'insufficient_beans':
      return tr('即我豆余额不足，请先充值')
    case 'product_unavailable':
      return tr('当前档位暂不可用，请刷新后重选')
    case 'order_not_found':
      return tr('未找到对应订单，请刷新后重试')
    case 'order_closed':
      return tr('订单已关闭或过期，请重新发起')
    case 'purchase_revoked':
      return tr('该笔充值订单已退款或撤销')
    case 'request_conflict':
      return tr('订单状态已变更，请重新发起')
    case 'invalid_payment':
      return tr('支付校验未通过，请稍后重试')
    case 'invalid_beans_request':
      return tr('操作未能完成，请刷新后重试')
    case 'payment_pending':
      return tr('支付结果确认中，请稍候')
    case 'order_processing':
      return tr('订单正在处理中，请稍候重试')
    default:
      break
  }
  if (error instanceof Error) {
    const msg = error.message.trim()
    const isTechnical = /^(TypeError|SyntaxError|NetworkError|AbortError|Failed to fetch|Load failed|HTTP \d+|Arkme\s+服务|即我豆接口字段)/i.test(msg)
      || /\bHTTP\s+\d{3}\b/i.test(msg)
    const hasChineseOnNonZhLocale = !arkmeIntlLocale().startsWith('zh') && /[\u4e00-\u9fff]/.test(msg)
    if (msg !== '' && !isTechnical && !hasChineseOnNonZhLocale) {
      return msg
    }
  }
  return tr('操作暂时失败，请稍后重试')
}

function errorCodeOf(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('body' in error)) return ''
  const body = (error as { body?: unknown }).body
  if (typeof body === 'object' && body !== null && 'code' in body && typeof (body as { code?: unknown }).code === 'string') {
    return (body as { code: string }).code
  }
  return ''
}

function isRetryablePollError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('body' in error)) return true
  const body = (error as { body?: unknown }).body
  return !(typeof body === 'object' && body !== null && 'retryable' in body && (body as { retryable?: unknown }).retryable === false)
}

function countdownText(remainingMillis: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMillis / 1_000))
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}

function providerLabel(provider?: string): string {
  switch (provider) {
    case 'wechat': return tr('微信支付')
    case 'alipay': return tr('支付宝')
    case 'apple': return tr('Apple 支付')
    case 'google': return 'Google Play'
    default: return ''
  }
}

function entryTypeLabel(entryType: ArkmeBeansLedgerEntryType): string {
  switch (entryType) {
    case 'topup': return tr('即我豆充值')
    case 'spend': return tr('充值 AI 额度')
    case 'spend_refund': return tr('额度充值退回')
    case 'topup_revoke': return tr('充值退款扣回')
    case 'admin_adjust': return tr('系统调整')
  }
}

export function selectSmallestCoveringTopupProduct(
  products: readonly ArkmeBeansTopupProduct[],
  neededBeans: number,
): string | undefined {
  const enabled = [...products]
    .filter(p => p.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.beanAmount - b.beanAmount)
  if (enabled.length === 0) return undefined
  if (neededBeans > 0) {
    const covering = enabled
      .filter(p => p.beanAmount >= neededBeans)
      .sort((a, b) => a.beanAmount - b.beanAmount || a.sortOrder - b.sortOrder)
    if (covering[0] !== undefined) return covering[0].productCode
    return enabled[enabled.length - 1]?.productCode
  }
  return enabled[0]?.productCode
}

const POLL_BACKOFF_MILLIS = [1_500, 3_000, 6_000, 10_000] as const

export function ArkmeBeansDialog(props: ArkmeBeansDialogProps) {
  useArkmeLocale()
  const dialogId = useId()
  const timeZone = useArkmeEffectiveTimeZone()
  const isAiQuotaScene = props.initialMode === 'buy-ai-points'
  const [mode, setMode] = useState<ArkmeBeansDialogMode>(props.initialMode)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const topupTabRef = useRef<HTMLButtonElement>(null)
  const ledgerTabRef = useRef<HTMLButtonElement>(null)
  const dialogSurfaceRef = useRef<HTMLElement>(null)
  const aiPrimaryCtaRef = useRef<HTMLButtonElement>(null)
  const restoreAiCtaFocusRef = useRef(false)
  const restoreAfterCheckoutRef = useRef(false)

  const [returnToBuyAfterTopup, setReturnToBuyAfterTopup] = useState(false)
  const [wallet, setWallet] = useState<ArkmeBeansWallet>()
  const walletRef = useRef<ArkmeBeansWallet | undefined>(undefined)
  walletRef.current = wallet
  const [walletLoading, setWalletLoading] = useState(false)
  const [walletError, setWalletError] = useState('')
  const [points, setPoints] = useState<ArkmeAiPointsAccount>()
  const [pointsError, setPointsError] = useState('')

  // Top-up state
  const [topupProducts, setTopupProducts] = useState<ArkmeBeansTopupProduct[]>([])
  const [topupLoading, setTopupLoading] = useState(false)
  const [topupCatalogError, setTopupCatalogError] = useState('')
  const [topupCreateError, setTopupCreateError] = useState('')
  const [selectedTopupCode, setSelectedTopupCode] = useState<string>()
  const [creatingMethod, setCreatingMethod] = useState<ArkmeBillingPaymentMethod>()
  const creatingTopupRef = useRef(false)
  const [activeTopupOrder, setActiveTopupOrder] = useState<ArkmeBeansTopupOrder | undefined>(() =>
    getUnsettledTopup(props.accountScope)?.order,
  )
  const activeTopupOrderIdRef = useRef<string | undefined>(undefined)
  activeTopupOrderIdRef.current = activeTopupOrder?.orderId
  const [topupStatusError, setTopupStatusError] = useState('')
  const [checkingTopupStatus, setCheckingTopupStatus] = useState(false)
  const checkingTopupStatusRef = useRef(false)
  const [topupFallbackExpired, setTopupFallbackExpired] = useState(false)
  const [topupPollRestartSeq, setTopupPollRestartSeq] = useState(0)
  const [nowMillis, setNowMillis] = useState(() => Date.now())
  const topupClientIdRef = useRef<{ key: string; id: string } | null>(null)
  const regeneratedFromOrderIdRef = useRef<string | undefined>(undefined)
  const activeTopupProductCodeRef = useRef<string | undefined>(
    getUnsettledTopup(props.accountScope)?.productCode,
  )
  const walletVersionBeforeTopupRef = useRef<number | undefined>(
    getUnsettledTopup(props.accountScope)?.walletVersionBeforeTopup,
  )
  const hadOrderActivityRef = useRef(Boolean(getUnsettledTopup(props.accountScope) || getUnsettledSpend(props.accountScope)))
  const settledTopupOrdersRef = useRef<Set<string>>(new Set())
  const settledSpendOrdersRef = useRef<Set<string>>(new Set())
  const pendingDeficitRef = useRef(0)
  const topupCatalogAbortRef = useRef<AbortController | null>(null)
  const topupCatalogGenRef = useRef(0)
  const aiCatalogAbortRef = useRef<AbortController | null>(null)
  const aiCatalogGenRef = useRef(0)

  // AI-points purchase state
  const [aiProducts, setAiProducts] = useState<ArkmeBeansAiPointsProduct[]>([])
  const [aiProductsLoading, setAiProductsLoading] = useState(false)
  const [aiProductsError, setAiProductsError] = useState('')
  const [selectedAiCode, setSelectedAiCode] = useState<string>()
  const [confirmingAiCode, setConfirmingAiCode] = useState<string>()
  const confirmingAiCodeRef = useRef<string | undefined>(undefined)
  confirmingAiCodeRef.current = confirmingAiCode
  const confirmPrimaryBtnRef = useRef<HTMLButtonElement | null>(null)
  const checkoutCardRef = useRef<HTMLDivElement | null>(null)
  const [buyingAi, setBuyingAi] = useState(false)
  const buyingAiRef = useRef(false)
  const [buyAiError, setBuyAiError] = useState('')
  const [spendOrder, setSpendOrder] = useState<ArkmeBeansSpendOrder | undefined>(() =>
    getUnsettledSpend(props.accountScope),
  )
  const spendOrderIdRef = useRef<string | undefined>(undefined)
  spendOrderIdRef.current = spendOrder?.orderId
  const [spendPollTimedOut, setSpendPollTimedOut] = useState(false)
  const [spendPollError, setSpendPollError] = useState('')
  const [checkingSpendStatus, setCheckingSpendStatus] = useState(false)
  const checkingSpendStatusRef = useRef(false)
  const buyClientIdRef = useRef<{ code: string; id: string } | null>(null)

  // Ledger state
  const [ledgerFilter, setLedgerFilter] = useState<'' | 'topup' | 'spend'>('')
  const ledgerFilterRef = useRef(ledgerFilter)
  ledgerFilterRef.current = ledgerFilter
  const [ledgerItems, setLedgerItems] = useState<ArkmeBeansLedgerItem[]>([])
  const [ledgerNextBefore, setLedgerNextBefore] = useState(0)
  const [ledgerHasMore, setLedgerHasMore] = useState(false)
  const [ledgerLoading, setLedgerLoading] = useState(false)
  const [ledgerError, setLedgerError] = useState('')
  const [ledgerMoreError, setLedgerMoreError] = useState('')
  const ledgerRequestAbortRef = useRef<AbortController | null>(null)

  const opScopeAbortRef = useRef<AbortController | null>(null)
  const balancesAbortRef = useRef<AbortController | null>(null)
  const loadBalancesGenRef = useRef(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onChangedRef = useRef(props.onChanged)
  onChangedRef.current = props.onChanged
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose
  const stableClose = useCallback(() => {
    if (confirmingAiCodeRef.current !== undefined) {
      restoreAiCtaFocusRef.current = true
      setConfirmingAiCode(undefined)
      return
    }
    onCloseRef.current()
  }, [])
  useModalLayer(dialogRef, true, stableClose)

  const notifyBalancesMutated = useCallback(() => {
    onChangedRef.current?.()
    if (unifiedModelStore.getSnapshot().scope === props.accountScope) {
      void unifiedModelStore.refresh(props.accountScope, true).catch(() => {})
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(ARKME_BEANS_CHANGED_EVENT, { detail: { accountScope: props.accountScope } }))
    }
  }, [props.accountScope])
  const notifyBalancesMutatedRef = useRef(notifyBalancesMutated)
  notifyBalancesMutatedRef.current = notifyBalancesMutated

  // Persist unsettled topup / spend orders in session memory so closing & reopening resumes tracking
  useEffect(() => {
    const prev = sessionUnsettledOrders.get(props.accountScope) ?? {}
    if (activeTopupOrder?.status === 'pending') {
      sessionUnsettledOrders.set(props.accountScope, {
        ...prev,
        topup: {
          order: activeTopupOrder,
          productCode: activeTopupProductCodeRef.current,
          walletVersionBeforeTopup: walletVersionBeforeTopupRef.current,
        },
      })
    } else if (prev.topup) {
      const next: UnsettledSessionOrders = { ...prev }
      delete next.topup
      if (next.spend) sessionUnsettledOrders.set(props.accountScope, next)
      else sessionUnsettledOrders.delete(props.accountScope)
    }
  }, [props.accountScope, activeTopupOrder])

  useEffect(() => {
    const prev = sessionUnsettledOrders.get(props.accountScope) ?? {}
    if (spendOrder?.status === 'delivering') {
      sessionUnsettledOrders.set(props.accountScope, { ...prev, spend: spendOrder })
    } else if (prev.spend) {
      const next: UnsettledSessionOrders = { ...prev }
      delete next.spend
      if (next.topup) sessionUnsettledOrders.set(props.accountScope, next)
      else sessionUnsettledOrders.delete(props.accountScope)
    }
  }, [props.accountScope, spendOrder])

  // Move focus cleanly into confirmation & checkout views, and restore when dismissed
  useEffect(() => {
    if (confirmingAiCode !== undefined) {
      confirmPrimaryBtnRef.current?.focus()
    } else if (restoreAiCtaFocusRef.current && mode === 'buy-ai-points') {
      restoreAiCtaFocusRef.current = false
      ;(aiPrimaryCtaRef.current ?? dialogSurfaceRef.current)?.focus({ preventScroll: true })
    }
  }, [confirmingAiCode, mode])

  useEffect(() => {
    if (activeTopupOrder?.orderId) {
      checkoutCardRef.current?.focus()
    } else if (restoreAfterCheckoutRef.current) {
      restoreAfterCheckoutRef.current = false
      ;(topupTabRef.current ?? dialogSurfaceRef.current)?.focus({ preventScroll: true })
    }
  }, [activeTopupOrder?.orderId])

  // Open modal and restore previous focus on unmount
  useEffect(() => {
    const previousFocus = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    }
    return () => {
      opScopeAbortRef.current?.abort()
      balancesAbortRef.current?.abort()
      ledgerRequestAbortRef.current?.abort()
      topupCatalogAbortRef.current?.abort()
      aiCatalogAbortRef.current?.abort()
      if (hadOrderActivityRef.current) {
        notifyBalancesMutatedRef.current()
      }
      if (dialog?.open) dialog.close()
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus()
      }
    }
  }, [])

  // Reset transient checkout state and abort in-flight mutations if accountScope changes
  const prevAccountScopeRef = useRef(props.accountScope)
  useEffect(() => {
    opScopeAbortRef.current?.abort()
    opScopeAbortRef.current = new AbortController()
    const scopeChanged = prevAccountScopeRef.current !== props.accountScope
    prevAccountScopeRef.current = props.accountScope
    if (scopeChanged) {
      balancesAbortRef.current?.abort()
      ledgerRequestAbortRef.current?.abort()
      topupCatalogAbortRef.current?.abort()
      aiCatalogAbortRef.current?.abort()
      regeneratedFromOrderIdRef.current = undefined
      walletVersionBeforeTopupRef.current = undefined
      hadOrderActivityRef.current = false
      setWallet(undefined)
      setWalletLoading(false)
      setPoints(undefined)
      setWalletError('')
      setPointsError('')
      setTopupProducts([])
      setTopupLoading(false)
      setSelectedTopupCode(undefined)
      setAiProducts([])
      setAiProductsLoading(false)
      setAiProductsError('')
      setSelectedAiCode(undefined)
      setReturnToBuyAfterTopup(false)
      pendingDeficitRef.current = 0
      const restoredTopup = getUnsettledTopup(props.accountScope)
      const restoredSpend = getUnsettledSpend(props.accountScope)
      hadOrderActivityRef.current = Boolean(restoredTopup || restoredSpend)
      setActiveTopupOrder(restoredTopup?.order)
      activeTopupProductCodeRef.current = restoredTopup?.productCode
      walletVersionBeforeTopupRef.current = restoredTopup?.walletVersionBeforeTopup
      settledTopupOrdersRef.current.clear()
      settledSpendOrdersRef.current.clear()
      setCreatingMethod(undefined)
      creatingTopupRef.current = false
      setCheckingTopupStatus(false)
      checkingTopupStatusRef.current = false
      setTopupFallbackExpired(false)
      setTopupPollRestartSeq(0)
      setCheckingSpendStatus(false)
      checkingSpendStatusRef.current = false
      setConfirmingAiCode(undefined)
      restoreAiCtaFocusRef.current = false
      restoreAfterCheckoutRef.current = false
      setSpendOrder(restoredSpend)
      setBuyingAi(false)
      buyingAiRef.current = false
      setSpendPollTimedOut(false)
      setSpendPollError('')
      topupClientIdRef.current = null
      buyClientIdRef.current = null
      setTopupCatalogError('')
      setTopupCreateError('')
      setBuyAiError('')
      setTopupStatusError('')
      setLedgerItems([])
      setLedgerNextBefore(0)
      setLedgerHasMore(false)
      setLedgerLoading(false)
      setLedgerError('')
      setLedgerMoreError('')
    }
    return () => {
      opScopeAbortRef.current?.abort()
    }
  }, [props.accountScope])

  const loadBalances = useCallback(async (externalSignal?: AbortSignal, options?: { broadcastOnSuccess?: boolean }) => {
    if (externalSignal?.aborted) return
    balancesAbortRef.current?.abort()
    const controller = new AbortController()
    balancesAbortRef.current = controller
    const onExternalAbort = () => controller.abort()
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    const gen = ++loadBalancesGenRef.current
    setWalletLoading(true)
    setWalletError('')
    setPointsError('')
    try {
      const [walletOutcome, pointsOutcome] = await Promise.allSettled([
        callArkme<ArkmeBeansWallet>('beans.wallet.query', { expectedAccountScope: props.accountScope }, controller.signal),
        isAiQuotaScene
          ? callArkme<ArkmeAiPointsAccount>('account.points.query', { expectedAccountScope: props.accountScope }, controller.signal)
          : Promise.resolve(undefined),
      ])
      if (controller.signal.aborted || gen !== loadBalancesGenRef.current) return
      let nextWallet: ArkmeBeansWallet | undefined
      let nextPoints: ArkmeAiPointsAccount | undefined
      if (walletOutcome.status === 'fulfilled') {
        nextWallet = walletOutcome.value
        setWallet(nextWallet)
      } else {
        setWalletError(errorMessage(walletOutcome.reason))
      }
      if (pointsOutcome.status === 'fulfilled') {
        if (pointsOutcome.value) {
          nextPoints = pointsOutcome.value
          setPoints(nextPoints)
        }
      } else if (isAiQuotaScene) {
        setPointsError(errorMessage(pointsOutcome.reason))
      }
      if (nextWallet || nextPoints) {
        const prev = lastObservedBalancesByScope.get(props.accountScope)
        const nextSnapshot: ObservedBalancesSnapshot = {
          availableBeans: nextWallet?.availableBeans ?? prev?.availableBeans,
          accountVersion: nextWallet?.accountVersion ?? prev?.accountVersion,
          availablePoints: nextPoints?.availablePoints ?? prev?.availablePoints,
        }
        const changed = prev !== undefined && (
          (nextWallet !== undefined && prev.availableBeans !== undefined && (prev.availableBeans !== nextWallet.availableBeans || prev.accountVersion !== nextWallet.accountVersion))
          || (nextPoints !== undefined && prev.availablePoints !== undefined && prev.availablePoints !== nextPoints.availablePoints)
        )
        lastObservedBalancesByScope.set(props.accountScope, nextSnapshot)
        if (options?.broadcastOnSuccess || changed) {
          notifyBalancesMutatedRef.current()
        }
      }
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      if (!controller.signal.aborted && gen === loadBalancesGenRef.current) setWalletLoading(false)
    }
  }, [props.accountScope, isAiQuotaScene])

  const loadTopupProducts = useCallback(async (neededBeans = 0, parentSignal?: AbortSignal) => {
    topupCatalogAbortRef.current?.abort()
    const controller = new AbortController()
    topupCatalogAbortRef.current = controller
    const gen = ++topupCatalogGenRef.current
    const onParentAbort = () => controller.abort()
    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort()
        return
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    setTopupLoading(true)
    setTopupCatalogError('')
    try {
      const res = await callArkme<ArkmeBeansTopupProductList>('beans.topup.products', { expectedAccountScope: props.accountScope }, controller.signal)
      if (controller.signal.aborted || gen !== topupCatalogGenRef.current) return
      const products = Array.isArray(res?.products) ? res.products : []
      setTopupProducts(products)
      if (neededBeans > 0) pendingDeficitRef.current = 0
      setSelectedTopupCode(current => {
        if (neededBeans > 0) return selectSmallestCoveringTopupProduct(products, neededBeans)
        if (current && products.some(p => p.productCode === current && p.enabled)) return current
        return selectSmallestCoveringTopupProduct(products, 0)
      })
    } catch (error) {
      if (!controller.signal.aborted && gen === topupCatalogGenRef.current) setTopupCatalogError(errorMessage(error))
    } finally {
      parentSignal?.removeEventListener('abort', onParentAbort)
      if (!controller.signal.aborted && gen === topupCatalogGenRef.current) setTopupLoading(false)
    }
  }, [props.accountScope])

  const loadAiProducts = useCallback(async (parentSignal?: AbortSignal) => {
    aiCatalogAbortRef.current?.abort()
    const controller = new AbortController()
    aiCatalogAbortRef.current = controller
    const gen = ++aiCatalogGenRef.current
    const onParentAbort = () => controller.abort()
    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort()
        return
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    setAiProductsLoading(true)
    setAiProductsError('')
    try {
      const res = await callArkme<ArkmeBeansAiPointsProductList>('beans.aiPoints.products', { expectedAccountScope: props.accountScope }, controller.signal)
      if (controller.signal.aborted || gen !== aiCatalogGenRef.current) return
      const products = Array.isArray(res?.products) ? res.products : []
      setAiProducts(products)
      setSelectedAiCode(current => {
        if (current && products.some(p => p.productCode === current && p.enabled)) return current
        return products.find(p => p.enabled)?.productCode
      })
    } catch (error) {
      if (!controller.signal.aborted && gen === aiCatalogGenRef.current) setAiProductsError(errorMessage(error))
    } finally {
      parentSignal?.removeEventListener('abort', onParentAbort)
      if (!controller.signal.aborted && gen === aiCatalogGenRef.current) setAiProductsLoading(false)
    }
  }, [props.accountScope])

  const loadLedger = useCallback(async (entryType: '' | 'topup' | 'spend', beforeId = 0, append = false, signal?: AbortSignal) => {
    if (!append) {
      setLedgerItems([])
      setLedgerHasMore(false)
      setLedgerNextBefore(0)
      setLedgerError('')
    }
    setLedgerMoreError('')
    setLedgerLoading(true)
    try {
      const res = await callArkme<ArkmeBeansLedgerPage>(
        'beans.ledger.query',
        {
          expectedAccountScope: props.accountScope,
          ...(entryType ? { entryType: entryType as ArkmeBeansLedgerEntryType } : {}),
          ...(beforeId > 0 ? { beforeId } : {}),
          limit: 20,
        },
        signal,
      )
      if (signal?.aborted) return
      const items = Array.isArray(res?.items) ? res.items : []
      setLedgerItems(prev => {
        if (!append) return items
        const seen = new Set(prev.map(i => i.ledgerUid))
        return [...prev, ...items.filter(i => !seen.has(i.ledgerUid))]
      })
      setLedgerNextBefore(res?.nextBeforeId ?? 0)
      setLedgerHasMore(Boolean(res?.hasMore) && (res?.nextBeforeId ?? 0) > 0)
    } catch (error) {
      if (!signal?.aborted) {
        if (append) setLedgerMoreError(errorMessage(error))
        else setLedgerError(errorMessage(error))
      }
    } finally {
      if (!signal?.aborted) setLedgerLoading(false)
    }
  }, [props.accountScope])

  const refreshLedgerIfVisible = useCallback(() => {
    if (modeRef.current !== 'ledger') return
    ledgerRequestAbortRef.current?.abort()
    const controller = new AbortController()
    ledgerRequestAbortRef.current = controller
    void loadLedger(ledgerFilterRef.current, 0, false, controller.signal)
  }, [loadLedger])

  const applyPaidTopupOptimistic = useCallback((orderId: string, beanAmount: number) => {
    if (settledTopupOrdersRef.current.has(orderId)) return
    settledTopupOrdersRef.current.add(orderId)
    const preTopupVersion = walletVersionBeforeTopupRef.current
    setWallet(prev => {
      if (!prev || preTopupVersion === undefined || prev.accountVersion !== preTopupVersion) {
        return prev
      }
      return { ...prev, availableBeans: prev.availableBeans + beanAmount }
    })
    void loadBalances(opScopeAbortRef.current?.signal)
    refreshLedgerIfVisible()
    notifyBalancesMutated()
  }, [loadBalances, refreshLedgerIfVisible, notifyBalancesMutated])

  const notifySpendSettledOnce = useCallback((orderId: string, signal?: AbortSignal) => {
    if (settledSpendOrdersRef.current.has(orderId)) return
    settledSpendOrdersRef.current.add(orderId)
    void loadBalances(signal)
    refreshLedgerIfVisible()
    notifyBalancesMutated()
  }, [loadBalances, refreshLedgerIfVisible, notifyBalancesMutated])

  // Load balances on mount / account change
  useEffect(() => {
    const controller = new AbortController()
    void loadBalances(controller.signal)
    return () => controller.abort()
  }, [loadBalances])

  // Sync mode if a non-keyed caller switches initialMode
  useEffect(() => {
    setMode(props.initialMode)
    setReturnToBuyAfterTopup(false)
    pendingDeficitRef.current = 0
  }, [props.initialMode])

  // Load mode-specific catalog
  useEffect(() => {
    const controller = new AbortController()
    if (mode === 'buy-ai-points') {
      void loadAiProducts(controller.signal)
    } else if (mode === 'topup') {
      void loadTopupProducts(pendingDeficitRef.current, controller.signal)
    }
    return () => controller.abort()
  }, [mode, loadAiProducts, loadTopupProducts])

  // Load ledger when in ledger mode or when ledgerFilter changes
  useEffect(() => {
    if (mode !== 'ledger') return
    ledgerRequestAbortRef.current?.abort()
    const controller = new AbortController()
    ledgerRequestAbortRef.current = controller
    void loadLedger(ledgerFilter, 0, false, controller.signal)
    return () => {
      controller.abort()
      ledgerRequestAbortRef.current?.abort()
    }
  }, [mode, ledgerFilter, loadLedger])

  // Single-flight bounded poller for pending cash top-up order + 1s countdown clock
  useEffect(() => {
    setTopupFallbackExpired(false)
    if (!activeTopupOrder || activeTopupOrder.status !== 'pending') return
    const orderId = activeTopupOrder.orderId
    const hasExplicitExpiry = activeTopupOrder.expiresAtMillis !== undefined
    const expiresAt = activeTopupOrder.expiresAtMillis ?? (Date.now() + 5 * 60_000)
    const graceDeadline = expiresAt + POST_EXPIRY_GRACE_MILLIS
    const baseInterval = Math.max(1_000, Math.min(10_000, activeTopupOrder.pollIntervalMillis ?? 2_000))
    let disposed = false
    let stopped = false
    let inFlight = false
    let queued = false
    let queuedExpiredCheck = false
    let queuedFromResume = false
    let postExpirySuccessChecks = 0
    let retryAttempt = 0
    let timeoutId: number | undefined
    let activeAbort: AbortController | undefined

    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
    const clearNextTimeout = () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId)
        timeoutId = undefined
      }
    }
    const setNextTimeout = (fn: () => void, delay: number) => {
      clearNextTimeout()
      timeoutId = window.setTimeout(() => {
        timeoutId = undefined
        fn()
      }, delay)
    }

    let clock: number | undefined
    if (Date.now() < expiresAt) {
      clock = window.setInterval(() => {
        const now = Date.now()
        setNowMillis(now)
        if (now >= expiresAt) {
          topupClientIdRef.current = null
          if (!hasExplicitExpiry) setTopupFallbackExpired(true)
          if (clock !== undefined) {
            window.clearInterval(clock)
            clock = undefined
          }
          if (!isHidden() && postExpirySuccessChecks === 0 && !stopped) {
            clearNextTimeout()
            void poll(true, false)
          }
        }
      }, 1_000)
    }

    const schedule = (delay = baseInterval) => {
      if (disposed || stopped) return
      const now = Date.now()
      const remaining = expiresAt - now
      if (remaining <= 0) {
        topupClientIdRef.current = null
        if (!hasExplicitExpiry) setTopupFallbackExpired(true)
        if (now < graceDeadline && postExpirySuccessChecks < MAX_POST_EXPIRY_POLLS && !isHidden()) {
          setNextTimeout(() => { void poll(true, false) }, Math.max(5_000, delay))
        }
        return
      }
      setNextTimeout(() => { void poll(false, false) }, Math.min(delay, remaining))
    }

    const poll = async (allowExpiredFinalCheck = false, fromResume = false) => {
      if (disposed || stopped) return
      const isExpiredNow = Date.now() >= expiresAt
      if (isExpiredNow) {
        topupClientIdRef.current = null
        if (!hasExplicitExpiry) setTopupFallbackExpired(true)
        if (!allowExpiredFinalCheck) return
        if (!fromResume && postExpirySuccessChecks >= MAX_POST_EXPIRY_POLLS) return
      }
      if (isHidden()) {
        if (!isExpiredNow) schedule(baseInterval)
        return
      }
      if (inFlight) {
        queued = true
        if (allowExpiredFinalCheck) queuedExpiredCheck = true
        if (fromResume) queuedFromResume = true
        return
      }
      inFlight = true
      activeAbort = new AbortController()
      let nextDelay = baseInterval
      try {
        const updated = await callArkme<ArkmeBeansTopupOrder>('beans.topup.status', {
          expectedAccountScope: props.accountScope,
          orderId,
        }, activeAbort.signal)
        if (disposed) return
        retryAttempt = 0
        setTopupStatusError('')
        setActiveTopupOrder(updated)
        if (updated.status !== 'pending') {
          setTopupCreateError('')
          topupClientIdRef.current = null
          if (updated.status === 'paid') {
            applyPaidTopupOptimistic(updated.orderId, updated.beanAmount)
          }
          return
        }
        if (Date.now() >= expiresAt) {
          postExpirySuccessChecks += 1
        }
      } catch (error) {
        if (disposed || activeAbort.signal.aborted) return
        setTopupStatusError(errorMessage(error))
        if (!isRetryablePollError(error)) {
          stopped = true
          return
        }
        nextDelay = POLL_BACKOFF_MILLIS[Math.min(retryAttempt, POLL_BACKOFF_MILLIS.length - 1)] ?? 10_000
        retryAttempt += 1
      } finally {
        inFlight = false
      }
      if (disposed || stopped) return
      if (queued) {
        const allowExpired = queuedExpiredCheck
        const resume = queuedFromResume
        queued = false
        queuedExpiredCheck = false
        queuedFromResume = false
        if (Date.now() < expiresAt || (allowExpired && (resume || postExpirySuccessChecks < MAX_POST_EXPIRY_POLLS))) {
          void poll(allowExpired, resume)
          return
        }
      }
      if (Date.now() >= expiresAt) {
        if (Date.now() < graceDeadline && postExpirySuccessChecks < MAX_POST_EXPIRY_POLLS && !isHidden()) {
          setNextTimeout(() => { void poll(true, false) }, Math.max(5_000, nextDelay))
        }
        return
      }
      schedule(nextDelay)
    }

    const onResume = () => {
      if (disposed || stopped) return
      if (isHidden()) return
      clearNextTimeout()
      void poll(Date.now() >= expiresAt, true)
    }

    schedule(baseInterval)
    window.addEventListener('focus', onResume)
    document.addEventListener('visibilitychange', onResume)
    return () => {
      disposed = true
      activeAbort?.abort()
      if (clock !== undefined) window.clearInterval(clock)
      clearNextTimeout()
      window.removeEventListener('focus', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
  }, [activeTopupOrder?.orderId, activeTopupOrder?.status, activeTopupOrder?.expiresAtMillis, activeTopupOrder?.pollIntervalMillis, props.accountScope, applyPaidTopupOptimistic, topupPollRestartSeq])

  // Single-flight bounded poller for deferred AI-points delivery (max 2 minutes)
  useEffect(() => {
    if (!spendOrder || spendOrder.status !== 'delivering') return
    const orderId = spendOrder.orderId
    const deadline = Date.now() + 120_000
    let disposed = false
    let stopped = false
    let inFlight = false
    let retryAttempt = 0
    let timeoutId: number | undefined
    let activeAbort: AbortController | undefined
    setSpendPollTimedOut(false)
    setSpendPollError('')

    const schedule = (delay = 2_000) => {
      if (disposed || stopped) return
      if (Date.now() >= deadline) {
        setSpendPollTimedOut(true)
        return
      }
      timeoutId = window.setTimeout(() => { void poll() }, delay)
    }

    const poll = async () => {
      if (disposed || stopped || inFlight) return
      if (Date.now() >= deadline) {
        setSpendPollTimedOut(true)
        return
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule(3_000)
        return
      }
      inFlight = true
      activeAbort = new AbortController()
      let nextDelay = 2_000
      try {
        const updated = await callArkme<ArkmeBeansSpendOrder>('beans.aiPoints.status', {
          expectedAccountScope: props.accountScope,
          orderId,
        }, activeAbort.signal)
        if (disposed) return
        retryAttempt = 0
        setSpendPollError('')
        setSpendOrder(updated)
        if (updated.status === 'completed' || updated.status === 'refunded') {
          buyClientIdRef.current = null
          setSpendPollTimedOut(false)
          notifySpendSettledOnce(updated.orderId, opScopeAbortRef.current?.signal)
          return
        }
      } catch (error) {
        if (disposed || activeAbort.signal.aborted) return
        setSpendPollError(errorMessage(error))
        if (!isRetryablePollError(error)) {
          stopped = true
          setSpendPollTimedOut(true)
          return
        }
        nextDelay = POLL_BACKOFF_MILLIS[Math.min(retryAttempt, POLL_BACKOFF_MILLIS.length - 1)] ?? 10_000
        retryAttempt += 1
      } finally {
        inFlight = false
      }
      schedule(nextDelay)
    }

    const onResume = () => {
      if (disposed || stopped) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
      timeoutId = undefined
      void poll()
    }

    schedule(2_000)
    window.addEventListener('focus', onResume)
    document.addEventListener('visibilitychange', onResume)
    return () => {
      disposed = true
      activeAbort?.abort()
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
      window.removeEventListener('focus', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
  }, [spendOrder?.orderId, spendOrder?.status, props.accountScope, notifySpendSettledOnce])

  const enabledTopupProducts = useMemo(() => topupProducts.filter(p => p.enabled), [topupProducts])
  const enabledAiProducts = useMemo(() => aiProducts.filter(p => p.enabled), [aiProducts])
  const selectedTopup = enabledTopupProducts.find(p => p.productCode === selectedTopupCode)
  const selectedAi = enabledAiProducts.find(p => p.productCode === selectedAiCode)
  const availableBeans = wallet?.availableBeans ?? 0
  const deficitBeans = selectedAi && wallet ? Math.max(0, selectedAi.beanCost - availableBeans) : 0

  const qrContent = activeTopupOrder?.paymentAction?.type === 'display_qr' ? activeTopupOrder.paymentAction.qrContent : ''
  const qrDataUrl = useMemo(() => {
    if (!qrContent) return ''
    try { return billingQrDataUrl(qrContent) } catch { return '' }
  }, [qrContent])

  const openExternalPayUrl = useCallback((url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer')
  }, [])

  const checkActiveTopupStatus = useCallback(async () => {
    if (!activeTopupOrder || activeTopupOrder.status === 'paid' || activeTopupOrder.status === 'revoked' || checkingTopupStatusRef.current) return
    const targetOrderId = activeTopupOrder.orderId
    const opSignal = opScopeAbortRef.current?.signal
    checkingTopupStatusRef.current = true
    setCheckingTopupStatus(true)
    setTopupCreateError('')
    setTopupStatusError('')
    try {
      const updated = await callArkme<ArkmeBeansTopupOrder>('beans.topup.status', {
        expectedAccountScope: props.accountScope,
        orderId: targetOrderId,
      }, opSignal)
      if (opSignal?.aborted) return
      const stillViewing = activeTopupOrderIdRef.current === targetOrderId
      if (stillViewing) {
        setActiveTopupOrder(updated)
      }
      if (updated.status !== 'pending') {
        if (stillViewing) {
          topupClientIdRef.current = null
          regeneratedFromOrderIdRef.current = undefined
        }
        if (updated.status === 'paid') {
          applyPaidTopupOptimistic(updated.orderId, updated.beanAmount)
        }
      } else if (stillViewing) {
        setTopupPollRestartSeq(v => v + 1)
      }
    } catch (error) {
      if (!opSignal?.aborted && activeTopupOrderIdRef.current === targetOrderId) {
        setTopupStatusError(errorMessage(error))
      }
    } finally {
      if (!opSignal?.aborted) {
        checkingTopupStatusRef.current = false
        setCheckingTopupStatus(false)
      }
    }
  }, [activeTopupOrder, props.accountScope, applyPaidTopupOptimistic])

  const checkDeliveringSpendStatus = useCallback(async () => {
    if (!spendOrder || spendOrder.status !== 'delivering' || checkingSpendStatusRef.current) return
    const targetOrderId = spendOrder.orderId
    const opSignal = opScopeAbortRef.current?.signal
    checkingSpendStatusRef.current = true
    setCheckingSpendStatus(true)
    setSpendPollError('')
    try {
      const updated = await callArkme<ArkmeBeansSpendOrder>('beans.aiPoints.status', {
        expectedAccountScope: props.accountScope,
        orderId: targetOrderId,
      }, opSignal)
      if (opSignal?.aborted) return
      const stillViewing = spendOrderIdRef.current === targetOrderId
      if (stillViewing) {
        setSpendOrder(updated)
      }
      if (updated.status === 'completed' || updated.status === 'refunded') {
        if (stillViewing) {
          buyClientIdRef.current = null
          setSpendPollTimedOut(false)
        }
        notifySpendSettledOnce(updated.orderId, opSignal)
      }
    } catch (error) {
      if (!opSignal?.aborted && spendOrderIdRef.current === targetOrderId) {
        setSpendPollError(errorMessage(error))
      }
    } finally {
      if (!opSignal?.aborted) {
        checkingSpendStatusRef.current = false
        setCheckingSpendStatus(false)
      }
    }
  }, [spendOrder, props.accountScope, notifySpendSettledOnce])

  const startTopup = async (
    paymentMethod: ArkmeBillingPaymentMethod,
    regenerateFromOrderId?: string,
    explicitProductCode?: string,
  ) => {
    const targetProductCode = explicitProductCode ?? selectedTopup?.productCode
    if (!targetProductCode || creatingTopupRef.current) return
    const opSignal = opScopeAbortRef.current?.signal
    const attemptKey = `${targetProductCode}:${paymentMethod}`
    const shouldMintFresh = regenerateFromOrderId !== undefined
      && regeneratedFromOrderIdRef.current !== regenerateFromOrderId
    if (shouldMintFresh) {
      regeneratedFromOrderIdRef.current = regenerateFromOrderId
    }
    const clientRequestId = (!shouldMintFresh && topupClientIdRef.current?.key === attemptKey)
      ? topupClientIdRef.current.id
      : createBillingClientRequestId()
    topupClientIdRef.current = { key: attemptKey, id: clientRequestId }
    creatingTopupRef.current = true
    setCreatingMethod(paymentMethod)
    setTopupCreateError('')
    setTopupStatusError('')
    try {
      const order = await createBillingOrderWithProcessingRetry(
        { productId: targetProductCode, paymentMethod, clientRequestId },
        attempt => callArkme<ArkmeBeansTopupOrder>('beans.topup.create', {
          expectedAccountScope: props.accountScope,
          productCode: attempt.productId,
          paymentMethod: attempt.paymentMethod,
          clientRequestId: attempt.clientRequestId,
        }, opSignal),
      )
      if (opSignal?.aborted) return
      hadOrderActivityRef.current = true
      walletVersionBeforeTopupRef.current = walletRef.current?.accountVersion
      regeneratedFromOrderIdRef.current = undefined
      activeTopupProductCodeRef.current = targetProductCode
      setTopupFallbackExpired(false)
      setActiveTopupOrder(order)
      const now = Date.now()
      setNowMillis(now)
      if (order.status !== 'pending') {
        topupClientIdRef.current = null
      }
      const alreadyExpired = order.expiresAtMillis !== undefined && order.expiresAtMillis <= now
      if (order.status === 'pending' && !alreadyExpired && order.paymentAction?.type === 'open_url' && modeRef.current === 'topup') {
        activateBillingPaymentAction(order.paymentAction, openExternalPayUrl)
      }
      if (order.status === 'paid') {
        applyPaidTopupOptimistic(order.orderId, order.beanAmount)
      }
    } catch (error) {
      if (opSignal?.aborted) return
      if (['order_closed', 'request_conflict', 'product_unavailable', 'invalid_payment'].includes(errorCodeOf(error))) {
        topupClientIdRef.current = null
        regeneratedFromOrderIdRef.current = undefined
      }
      setTopupCreateError(errorMessage(error))
    } finally {
      if (!opSignal?.aborted) {
        creatingTopupRef.current = false
        setCreatingMethod(undefined)
      }
    }
  }

  const buyAiPoints = async () => {
    if (!selectedAi || buyingAiRef.current) return
    const opSignal = opScopeAbortRef.current?.signal
    if (wallet && wallet.availableBeans < selectedAi.beanCost) {
      pendingDeficitRef.current = selectedAi.beanCost - wallet.availableBeans
      setBuyAiError('')
      setSpendOrder(prev => prev?.status === 'delivering' ? prev : undefined)
      setReturnToBuyAfterTopup(true)
      setActiveTopupOrder(prev => prev?.status === 'pending' ? prev : undefined)
      setMode('topup')
      return
    }
    const clientRequestId = buyClientIdRef.current?.code === selectedAi.productCode
      ? buyClientIdRef.current.id
      : createBillingClientRequestId()
    buyClientIdRef.current = { code: selectedAi.productCode, id: clientRequestId }
    buyingAiRef.current = true
    setBuyingAi(true)
    setBuyAiError('')
    setSpendOrder(prev => prev?.status === 'delivering' ? prev : undefined)
    try {
      const result = await callArkme<ArkmeBeansPurchaseAiPointsResult>('beans.aiPoints.purchase', {
        expectedAccountScope: props.accountScope,
        productCode: selectedAi.productCode,
        clientRequestId,
      }, opSignal)
      if (opSignal?.aborted) return
      hadOrderActivityRef.current = true
      // Invalidate any in-flight pre-debit balance fetch so stale pre-debit beans cannot overwrite result.wallet.
      balancesAbortRef.current?.abort()
      loadBalancesGenRef.current += 1
      setWalletLoading(false)
      setWallet(result.wallet)
      setSpendOrder(result.order)
      if (result.order.status === 'completed' || result.order.status === 'refunded') {
        buyClientIdRef.current = null
        notifySpendSettledOnce(result.order.orderId, opSignal)
      } else {
        notifyBalancesMutated()
      }
    } catch (error) {
      if (opSignal?.aborted) return
      const code = errorCodeOf(error)
      if (code === 'insufficient_beans') {
        buyClientIdRef.current = null
        void loadBalances(opSignal)
      } else if (['request_conflict', 'product_unavailable'].includes(code)) {
        buyClientIdRef.current = null
      }
      setBuyAiError(errorMessage(error))
    } finally {
      if (!opSignal?.aborted) {
        buyingAiRef.current = false
        setBuyingAi(false)
      }
    }
  }

  const retryLedger = () => {
    ledgerRequestAbortRef.current?.abort()
    const controller = new AbortController()
    ledgerRequestAbortRef.current = controller
    void loadLedger(ledgerFilter, 0, false, controller.signal)
  }

  const loadMoreLedger = () => {
    if (ledgerLoading || !ledgerHasMore) return
    ledgerRequestAbortRef.current?.abort()
    const controller = new AbortController()
    ledgerRequestAbortRef.current = controller
    void loadLedger(ledgerFilter, ledgerNextBefore, true, controller.signal)
  }

  const orderExpired = activeTopupOrder?.status === 'pending'
    && (activeTopupOrder.paymentAction === undefined
      || topupFallbackExpired
      || (activeTopupOrder.expiresAtMillis !== undefined && nowMillis >= activeTopupOrder.expiresAtMillis))

  const hasActivePendingTopup = activeTopupOrder?.status === 'pending' && !orderExpired

  const isShowingTopupCheckout = mode === 'topup' && activeTopupOrder !== undefined
  const showWalletTabs = !isAiQuotaScene && !isShowingTopupCheckout

  const dialogTitle = mode === 'buy-ai-points'
    ? tr('充值 AI 额度')
    : (isAiQuotaScene || isShowingTopupCheckout)
      ? tr('充值即我豆')
      : tr('即我豆')

  const switchWalletTab = (next: 'topup' | 'ledger', focus = false) => {
    if (creatingTopupRef.current) return
    if (next === 'topup') {
      if (mode !== 'topup') {
        setReturnToBuyAfterTopup(false)
        pendingDeficitRef.current = 0
        setMode('topup')
      }
    } else if (mode !== 'ledger') {
      setMode('ledger')
    }
    if (focus) {
      ;(next === 'topup' ? topupTabRef.current : ledgerTabRef.current)?.focus()
    }
  }

  const onWalletTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    if (creatingTopupRef.current) return
    const next: 'topup' | 'ledger' = event.key === 'Home'
      ? 'topup'
      : event.key === 'End'
        ? 'ledger'
        : mode === 'topup' ? 'ledger' : 'topup'
    switchWalletTab(next, true)
  }

  const handleHeaderRefresh = () => {
    const opSignal = opScopeAbortRef.current?.signal
    if (activeTopupOrder?.status === 'pending') {
      void checkActiveTopupStatus().finally(() => {
        if (!opSignal?.aborted) void loadBalances(opSignal, { broadcastOnSuccess: true })
      })
    } else {
      void loadBalances(opSignal, { broadcastOnSuccess: true })
    }
    if (spendOrder?.status === 'delivering') {
      void checkDeliveringSpendStatus()
    }
    if (mode === 'buy-ai-points' && !buyingAiRef.current && spendOrder?.status !== 'delivering') {
      void loadAiProducts(opSignal)
    } else if (mode === 'topup' && !activeTopupOrder && !creatingTopupRef.current) {
      void loadTopupProducts(pendingDeficitRef.current, opSignal)
    } else if (mode === 'ledger') {
      retryLedger()
    }
  }

  const content = <dialog
    ref={dialogRef}
    role="dialog"
    aria-modal="true"
    aria-labelledby={`${dialogId}-title`}
    className="arkme-billing-modal-host"
    data-arkme-notification-blocking-overlay="true"
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      if (confirmingAiCodeRef.current !== undefined) {
        restoreAiCtaFocusRef.current = true
        setConfirmingAiCode(undefined)
        return
      }
      onCloseRef.current()
    }}
    onKeyDown={event => { event.stopPropagation() }}
  >
    <style>{billingCss}</style>
    <div
      className="arkme-billing-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) {
          event.stopPropagation()
          if (!(mode === 'topup' && hasActivePendingTopup)) {
            onCloseRef.current()
          }
        }
      }}
    >
      <section ref={dialogSurfaceRef} tabIndex={-1} className="arkme-billing-recharge-dialog">
        <header className={`arkme-billing-dialog-header${showWalletTabs ? ' has-tabs' : ''}`}>
          <div>
            <h2 id={`${dialogId}-title`}>{dialogTitle}</h2>
          </div>
          <ArkmeCloseButton type="button" data-modal-autofocus="" aria-label={tr('关闭弹窗')} onClick={() => onCloseRef.current()} />
        </header>

        {showWalletTabs && <div
          role="tablist"
          aria-label={tr('即我豆')}
          className="arkme-beans-nav-tabs"
          onKeyDown={onWalletTabKeyDown}
        >
          <button
            ref={topupTabRef}
            id={`${dialogId}-topup-tab`}
            type="button"
            role="tab"
            aria-selected={mode === 'topup'}
            aria-controls={`${dialogId}-topup-panel`}
            tabIndex={mode === 'topup' ? 0 : -1}
            disabled={creatingMethod !== undefined}
            onClick={() => switchWalletTab('topup')}
          >
            {tr('充值')}
          </button>
          <button
            ref={ledgerTabRef}
            id={`${dialogId}-ledger-tab`}
            type="button"
            role="tab"
            aria-selected={mode === 'ledger'}
            aria-controls={`${dialogId}-ledger-panel`}
            tabIndex={mode === 'ledger' ? 0 : -1}
            disabled={creatingMethod !== undefined}
            onClick={() => switchWalletTab('ledger')}
          >
            {tr('账单明细')}
          </button>
        </div>}

        <div className="arkme-billing-dialog-body">
          {isAiQuotaScene && mode === 'topup' && !activeTopupOrder && (
            <div className="arkme-beans-back-row">
              <button
                type="button"
                className="arkme-beans-back-btn"
                disabled={creatingMethod !== undefined}
                onClick={() => {
                  if (creatingTopupRef.current) return
                  pendingDeficitRef.current = 0
                  setReturnToBuyAfterTopup(false)
                  setTopupCreateError('')
                  setBuyAiError('')
                  setSpendOrder(prev => prev?.status === 'delivering' ? prev : undefined)
                  restoreAiCtaFocusRef.current = true
                  setMode('buy-ai-points')
                }}
              >
                {tr('‹ 返回充值 AI 额度')}
              </button>
            </div>
          )}

          {isAiQuotaScene && mode === 'buy-ai-points' ? (
            <div className="arkme-billing-dialog-balance">
              <div className="arkme-billing-balance-text">
                <span>{tr('AI 额度')}</span>
                <strong>{points ? `${formatAiPoints(points.availablePoints)} ${tr('积分')}` : walletLoading ? tr('正在加载…') : '—'}</strong>
                <span className="arkme-billing-balance-sub">
                  {tr('即我豆余额：{v0}', { v0: wallet ? formatJiwoBeans(wallet.availableBeans) : walletError ? tr('读取失败') : tr('正在加载…') })}
                </span>
              </div>
              <button type="button" disabled={walletLoading} onClick={handleHeaderRefresh}>{tr('刷新')}</button>
            </div>
          ) : (
            <div className="arkme-billing-dialog-balance">
              <div className="arkme-billing-balance-text">
                <span>{tr('余额')}</span>
                <strong>{wallet ? `${formatJiwoBeans(wallet.availableBeans)} ${tr('即我豆')}` : walletError ? tr('读取失败') : tr('正在加载…')}</strong>
              </div>
              <button type="button" disabled={walletLoading} onClick={handleHeaderRefresh}>{tr('刷新')}</button>
            </div>
          )}
          {walletError && <div className="arkme-billing-error" role="alert">
            <span>{walletError}</span>
            <button type="button" onClick={() => { void loadBalances(opScopeAbortRef.current?.signal, { broadcastOnSuccess: true }) }}>{tr('重试')}</button>
          </div>}
          {isAiQuotaScene && mode === 'buy-ai-points' && pointsError && <div className="arkme-billing-error" role="alert">
            <span>{points ? tr('AI 额度读取失败，请点击刷新重试') : pointsError}</span>
            <button type="button" onClick={() => { void loadBalances(opScopeAbortRef.current?.signal, { broadcastOnSuccess: true }) }}>{tr('重试')}</button>
          </div>}

          {mode === 'buy-ai-points' && <>
            {spendOrder?.status === 'completed' && <div className="arkme-beans-notice is-success" role="status">
              <strong>{tr('充值成功，已增加 {v0}（消耗 {v1} 即我豆）', { v0: `${formatJiwoBeans(spendOrder.points)} ${tr('积分')}`, v1: formatJiwoBeans(spendOrder.beanCost) })}</strong>
            </div>}
            {spendOrder?.status === 'delivering' && <div className="arkme-beans-notice" role="status">
              <div>{spendPollTimedOut
                ? tr('AI 额度仍在到账中，可点击下方按钮刷新状态。')
                : tr('AI 额度到账中，请稍候…')}</div>
              {spendPollError && <div className="arkme-billing-error" role="alert"><span>{spendPollError}</span></div>}
              <div className="arkme-beans-confirm-actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="arkme-beans-secondary-btn"
                  disabled={checkingSpendStatus}
                  onClick={() => { void checkDeliveringSpendStatus() }}
                >
                  {tr('刷新状态')}
                </button>
                {spendPollTimedOut && <button
                  type="button"
                  className="arkme-beans-secondary-btn"
                  onClick={() => {
                    buyClientIdRef.current = null
                    spendOrderIdRef.current = undefined
                    setSpendOrder(undefined)
                    setSpendPollTimedOut(false)
                    setSpendPollError('')
                    setBuyAiError('')
                  }}
                >
                  {tr('继续其他操作')}
                </button>}
              </div>
            </div>}
            {spendOrder?.status === 'refunded' && <div className="arkme-billing-error" role="alert">
              <span>{tr('充值未完成，已自动退回 {v0} 即我豆', { v0: formatJiwoBeans(spendOrder.beanCost) })}</span>
            </div>}
            <div className="arkme-billing-products-section">
              <h3>{tr('选择充值档位')}</h3>
              {aiProductsLoading && <p className="arkme-billing-state" aria-busy="true">{tr('正在加载充值档位…')}</p>}
              {aiProductsError && <div className="arkme-billing-error" role="alert">
                <span>{aiProductsError}</span>
                <button type="button" onClick={() => { void loadAiProducts(opScopeAbortRef.current?.signal) }}>{tr('重试')}</button>
              </div>}
              {!aiProductsLoading && !aiProductsError && enabledAiProducts.length === 0 && (
                <p className="arkme-billing-state">{tr('当前暂无可用的充值档位')}</p>
              )}
              {enabledAiProducts.length > 0 && <div
                role="radiogroup"
                aria-label={tr('AI 额度充值档位')}
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(156px, 1fr))', gap: 10 }}
                className="arkme-billing-product-grid"
              >
                {enabledAiProducts.map(product => <button
                  type="button"
                  role="radio"
                  aria-checked={product.productCode === selectedAiCode}
                  className={product.productCode === selectedAiCode ? 'is-selected' : ''}
                  key={product.productCode}
                  disabled={buyingAi || spendOrder?.status === 'delivering'}
                  onClick={() => {
                    if (product.productCode === selectedAiCode) return
                    setSelectedAiCode(product.productCode)
                    setConfirmingAiCode(undefined)
                    buyClientIdRef.current = null
                    setBuyAiError('')
                    if (spendOrder?.status !== 'delivering') setSpendOrder(undefined)
                  }}
                >
                  <span>{formatJiwoBeans(product.points)} {tr('积分')}</span>
                  <strong>{formatJiwoBeans(product.beanCost)} {tr('即我豆')}</strong>
                </button>)}
              </div>}
            </div>
            {selectedAi && <div className="arkme-billing-payment-section">
              {confirmingAiCode === selectedAi.productCode && deficitBeans === 0 && !buyingAi && spendOrder?.status !== 'delivering' ? (
                <div className="arkme-beans-confirm-card" role="alertdialog" aria-label={tr('确认充值 AI 额度')}>
                  <p>
                    {tr('将使用 {v0} 即我豆为 AI 额度充值 {v1}，到账后永久有效且不可退回即我豆。', { v0: formatJiwoBeans(selectedAi.beanCost), v1: `${formatJiwoBeans(selectedAi.points)} ${tr('积分')}` })}
                  </p>
                  <div className="arkme-beans-confirm-actions">
                    <button
                      ref={confirmPrimaryBtnRef}
                      type="button"
                      className="arkme-billing-primary-action"
                      disabled={buyingAi}
                      onClick={() => {
                        if (buyingAiRef.current) return
                        setConfirmingAiCode(undefined)
                        void buyAiPoints()
                      }}
                    >
                      {tr('确认充值')}
                    </button>
                    <button
                      type="button"
                      className="arkme-beans-secondary-btn"
                      onClick={() => {
                        restoreAiCtaFocusRef.current = true
                        setConfirmingAiCode(undefined)
                      }}
                    >
                      {tr('取消')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="arkme-billing-payment-actions">
                  <button
                    ref={aiPrimaryCtaRef}
                    type="button"
                    className="arkme-beans-primary-cta"
                    disabled={buyingAi || spendOrder?.status === 'delivering' || !wallet}
                    onClick={() => {
                      if (deficitBeans > 0) {
                        setConfirmingAiCode(undefined)
                        void buyAiPoints()
                      } else {
                        setConfirmingAiCode(selectedAi.productCode)
                      }
                    }}
                  >
                    {buyingAi || spendOrder?.status === 'delivering'
                      ? tr('正在充值…')
                      : deficitBeans > 0
                        ? tr('即我豆不足（差 {v0} 豆），去充值', { v0: formatJiwoBeans(deficitBeans) })
                        : tr('使用 {v0} 即我豆充值 {v1}', { v0: formatJiwoBeans(selectedAi.beanCost), v1: `${formatJiwoBeans(selectedAi.points)} ${tr('积分')}` })}
                  </button>
                </div>
              )}
            </div>}
            {buyAiError && <div className="arkme-billing-error is-purchase" role="alert">{buyAiError}</div>}
          </>}

          {mode === 'topup' && !activeTopupOrder && <div
            id={showWalletTabs ? `${dialogId}-topup-panel` : undefined}
            role={showWalletTabs ? 'tabpanel' : undefined}
            aria-labelledby={showWalletTabs ? `${dialogId}-topup-tab` : undefined}
          >
            <div className="arkme-billing-products-section">
              <h3>{tr('选择充值档位')}</h3>
              {topupLoading && <p className="arkme-billing-state" aria-busy="true">{tr('正在加载充值档位…')}</p>}
              {topupCatalogError && <div className="arkme-billing-error" role="alert">
                <span>{topupCatalogError}</span>
                <button type="button" onClick={() => { void loadTopupProducts(pendingDeficitRef.current, opScopeAbortRef.current?.signal) }}>{tr('重试')}</button>
              </div>}
              {!topupLoading && !topupCatalogError && enabledTopupProducts.length === 0 && (
                <p className="arkme-billing-state">{tr('当前暂无可用的充值档位')}</p>
              )}
              {enabledTopupProducts.length > 0 && <div
                role="radiogroup"
                aria-label={tr('即我豆充值档位')}
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(156px, 1fr))', gap: 10 }}
                className="arkme-billing-product-grid"
              >
                {enabledTopupProducts.map(product => <button
                  type="button"
                  role="radio"
                  aria-checked={product.productCode === selectedTopupCode}
                  className={product.productCode === selectedTopupCode ? 'is-selected' : ''}
                  key={product.productCode}
                  disabled={creatingMethod !== undefined}
                  onClick={() => {
                    if (product.productCode === selectedTopupCode) return
                    setSelectedTopupCode(product.productCode)
                    topupClientIdRef.current = null
                    setTopupCreateError('')
                  }}
                >
                  <span>{formatJiwoBeans(product.beanAmount)} {tr('即我豆')}</span>
                  <strong>{formatArkmeBillingPrice(product.priceMinor, product.currency)}</strong>
                </button>)}
              </div>}
            </div>
            {selectedTopup && <div className="arkme-billing-payment-section">
              <h3>{tr('支付方式')}</h3>
              <div className="arkme-billing-payment-actions">
                <button
                  type="button"
                  data-arkme-hover="none"
                  disabled={creatingMethod !== undefined || !selectedTopup.paymentMethods.some(m => m.id === 'wechat_native')}
                  onClick={() => { void startTopup('wechat_native') }}
                >
                  <WechatIcon />
                  {creatingMethod === 'wechat_native' ? tr('正在创建订单…') : tr('微信扫码支付')}
                </button>
                <button
                  type="button"
                  data-arkme-hover="none"
                  disabled={creatingMethod !== undefined || !selectedTopup.paymentMethods.some(m => m.id === 'alipay_pc_web')}
                  onClick={() => { void startTopup('alipay_pc_web') }}
                >
                  <AlipayIcon />
                  {creatingMethod === 'alipay_pc_web' ? tr('正在创建订单…') : tr('支付宝网页支付')}
                </button>
              </div>
              {topupCreateError && <div className="arkme-billing-error is-purchase" role="alert">{topupCreateError}</div>}
            </div>}
          </div>}

          {mode === 'topup' && activeTopupOrder && <div ref={checkoutCardRef} tabIndex={-1} className="arkme-billing-products-section arkme-beans-checkout-card">
            <p className="arkme-beans-checkout-method">
              {activeTopupOrder.paymentMethod === 'wechat_native' ? <WechatIcon /> : <AlipayIcon />}
              {activeTopupOrder.paymentMethod === 'wechat_native' ? tr('微信扫码支付') : tr('支付宝网页支付')}
            </p>
            <p className="arkme-beans-checkout-summary">
              {formatJiwoBeans(activeTopupOrder.beanAmount)} {tr('即我豆')} · {formatArkmeBillingPrice(activeTopupOrder.priceMinor, activeTopupOrder.currency)}
            </p>
            {activeTopupOrder.status === 'paid' && <div className="arkme-beans-notice is-success" role="status" style={{ margin: '6px 0' }}>
              <strong>{tr('充值成功，{v0} 即我豆已到账', { v0: formatJiwoBeans(activeTopupOrder.beanAmount) })}</strong>
            </div>}
            {activeTopupOrder.status === 'revoked' && <div className="arkme-billing-error" role="alert" style={{ justifyContent: 'center' }}>
              <span>{tr('该笔充值订单已退款或撤销')}</span>
            </div>}
            {activeTopupOrder.status === 'pending' && !orderExpired && <>
              {activeTopupOrder.paymentAction?.type === 'display_qr' && (
                qrDataUrl !== '' ? (
                  <div className="arkme-beans-qr-frame">
                    <img src={qrDataUrl} alt={tr('微信支付二维码')} style={{ width: 196, height: 196, borderRadius: 6, display: 'block' }} />
                  </div>
                ) : (
                  <div className="arkme-billing-error" role="alert" style={{ justifyContent: 'center' }}>
                    <span>{tr('二维码生成失败，请重新生成支付订单')}</span>
                    <button
                      type="button"
                      disabled={creatingMethod !== undefined}
                      onClick={() => { void startTopup(activeTopupOrder.paymentMethod, activeTopupOrder.orderId, activeTopupProductCodeRef.current) }}
                    >
                      {creatingMethod !== undefined ? tr('正在创建订单…') : tr('重新生成')}
                    </button>
                  </div>
                )
              )}
              {activeTopupOrder.paymentAction?.type === 'open_url' && (
                <p className="arkme-billing-state" style={{ margin: '6px 0 2px' }}>
                  {tr('支付宝收银台已在浏览器中打开，支付完成后将自动到账')}
                </p>
              )}
              {activeTopupOrder.expiresAtMillis !== undefined && <p className="arkme-billing-state" style={{ margin: '2px 0' }}>
                {tr('剩余支付时间：{v0}', { v0: countdownText(activeTopupOrder.expiresAtMillis - nowMillis) })}
              </p>}
            </>}
            {(orderExpired || activeTopupOrder.status === 'closed') && <div className="arkme-billing-error" role="alert" style={{ justifyContent: 'center' }}>
              <span>{tr('支付订单已过期或关闭')}</span>
            </div>}
            {(topupCreateError || topupStatusError) && <div className="arkme-billing-error" role="alert" style={{ justifyContent: 'center' }}>
              <span>{topupCreateError || topupStatusError}</span>
            </div>}
            <div className="arkme-beans-checkout-actions">
              <button
                type="button"
                className="arkme-beans-secondary-btn"
                disabled={creatingMethod !== undefined}
                onClick={() => {
                  if (creatingTopupRef.current) return
                  if (orderExpired || activeTopupOrder.status !== 'pending') {
                    topupClientIdRef.current = null
                    regeneratedFromOrderIdRef.current = undefined
                  }
                  setTopupFallbackExpired(false)
                  setTopupCreateError('')
                  setTopupStatusError('')
                  restoreAfterCheckoutRef.current = true
                  activeTopupOrderIdRef.current = undefined
                  setActiveTopupOrder(undefined)
                }}
              >
                {tr('返回选择档位')}
              </button>
              {activeTopupOrder.status === 'paid' && returnToBuyAfterTopup && (
                <button
                  type="button"
                  className="arkme-billing-primary-action"
                  onClick={() => {
                    pendingDeficitRef.current = 0
                    topupClientIdRef.current = null
                    regeneratedFromOrderIdRef.current = undefined
                    activeTopupOrderIdRef.current = undefined
                    setActiveTopupOrder(undefined)
                    setReturnToBuyAfterTopup(false)
                    setBuyAiError('')
                    setSpendOrder(prev => prev?.status === 'delivering' ? prev : undefined)
                    restoreAiCtaFocusRef.current = true
                    setMode('buy-ai-points')
                  }}
                >
                  {tr('返回继续充值 AI 额度')}
                </button>
              )}
              {activeTopupOrder.status === 'paid' && !returnToBuyAfterTopup && (
                <button
                  type="button"
                  className="arkme-billing-primary-action"
                  onClick={() => onCloseRef.current()}
                >
                  {tr('关闭')}
                </button>
              )}
              {activeTopupOrder.status === 'pending' && !orderExpired && activeTopupOrder.paymentAction?.type === 'open_url' && (
                <button
                  type="button"
                  className="arkme-beans-secondary-btn"
                  onClick={() => activateBillingPaymentAction(activeTopupOrder.paymentAction, openExternalPayUrl)}
                >
                  {tr('重新打开支付页面')}
                </button>
              )}
              {activeTopupOrder.status === 'pending' && !orderExpired && (
                <button
                  type="button"
                  className="arkme-billing-primary-action"
                  disabled={checkingTopupStatus}
                  onClick={() => { void checkActiveTopupStatus() }}
                >
                  {tr('我已完成支付，刷新状态')}
                </button>
              )}
              {(orderExpired || activeTopupOrder.status === 'closed') && <>
                <button
                  type="button"
                  className={activeTopupOrder.status === 'pending' ? 'arkme-billing-primary-action' : 'arkme-beans-secondary-btn'}
                  disabled={checkingTopupStatus}
                  onClick={() => { void checkActiveTopupStatus() }}
                >
                  {tr('重新检查状态')}
                </button>
                <button
                  type="button"
                  className={activeTopupOrder.status === 'closed' ? 'arkme-billing-primary-action' : 'arkme-beans-secondary-btn'}
                  disabled={creatingMethod !== undefined}
                  onClick={() => { void startTopup(activeTopupOrder.paymentMethod, activeTopupOrder.orderId, activeTopupProductCodeRef.current) }}
                >
                  {creatingMethod !== undefined ? tr('正在创建订单…') : tr('重新生成')}
                </button>
              </>}
            </div>
          </div>}

          {mode === 'ledger' && <div
            id={`${dialogId}-ledger-panel`}
            role="tabpanel"
            aria-labelledby={`${dialogId}-ledger-tab`}
            className="arkme-billing-products-section"
          >
            <div role="group" aria-label={tr('账单类型筛选')} className="arkme-beans-segmented">
              {([['', '全部'], ['topup', '充值入账'], ['spend', '消费']] as const).map(([value, label]) => (
                <button
                  key={value || 'all'}
                  type="button"
                  aria-pressed={ledgerFilter === value}
                  onClick={() => { if (ledgerFilter !== value) setLedgerFilter(value) }}
                >
                  {tr(label)}
                </button>
              ))}
            </div>
            {ledgerError && <div className="arkme-billing-error" role="alert">
              <span>{ledgerError}</span>
              <button type="button" onClick={retryLedger}>{tr('重试')}</button>
            </div>}
            {ledgerLoading && ledgerItems.length === 0 && !ledgerError && (
              <p className="arkme-beans-empty" aria-busy="true">{tr('正在加载…')}</p>
            )}
            {!ledgerLoading && ledgerItems.length === 0 && !ledgerError && <p className="arkme-beans-empty">{tr('暂无即我豆记录')}</p>}
            {ledgerItems.length > 0 && <ul className="arkme-beans-ledger-list">
              {ledgerItems.map(item => <li key={item.ledgerUid} className="arkme-beans-ledger-item">
                <div>
                  <div className="arkme-beans-ledger-title">
                    <strong>{arkmeIntlLocale().startsWith('zh') ? (item.title || entryTypeLabel(item.entryType)) : entryTypeLabel(item.entryType)}</strong>
                    {providerLabel(item.paymentProvider) && <span className="arkme-beans-ledger-provider"> · {providerLabel(item.paymentProvider)}</span>}
                  </div>
                  <small className="arkme-beans-ledger-meta">
                    {item.createdAt > 0
                      ? `${new Intl.DateTimeFormat(arkmeIntlLocale(), { dateStyle: 'short', timeStyle: 'short', timeZone }).format(item.createdAt)} · `
                      : ''}{tr('余额')} {formatJiwoBeans(item.balanceAfter)}
                  </small>
                </div>
                <strong className={`arkme-beans-delta${item.deltaBeans > 0 ? ' is-positive' : item.deltaBeans < 0 ? ' is-negative' : ''}`}>
                  {item.deltaBeans > 0 ? `+${formatJiwoBeans(item.deltaBeans)}` : formatJiwoBeans(item.deltaBeans)} {tr('豆')}
                </strong>
              </li>)}
            </ul>}
            {ledgerMoreError && <div className="arkme-billing-error" role="alert">
              <span>{ledgerMoreError}</span>
              <button type="button" onClick={loadMoreLedger}>{tr('重试')}</button>
            </div>}
            {ledgerHasMore && <div className="arkme-beans-load-more">
              <button type="button" className="arkme-beans-secondary-btn" disabled={ledgerLoading} onClick={loadMoreLedger}>
                {ledgerLoading ? tr('加载中…') : tr('加载更多')}
              </button>
            </div>}
          </div>}
        </div>
      </section>
    </div>
  </dialog>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
