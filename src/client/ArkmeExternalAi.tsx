// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  externalAiGrantBucket, type ExternalAiBucket, type ExternalAiGrant, type ExternalAiGrantPage,
  type ExternalAiOAuthDecisionResult, type ExternalAiPendingOAuthRequest, type ExternalAiRevokeResult,
} from '../external-ai.js'
import type {
  AntigravityRemoteDispatchStatus,
  AntigravityRemoteTestDispatchResult,
} from '../antigravity-remote-dispatch.js'
import { parseMiniAppPageDeepLink } from '../miniapp-deeplink.js'
import { callArkme } from './api.js'
import { useDesktopDshEngine } from './desktop-engine-store.js'
import { arkmeIntlLocale, tr } from './locale.js'
import { openMiniAppDeepLinkIntent } from './miniapp-deeplink-open.js'
import { arkmeUi } from './ui-controller.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { CaretDown } from '@phosphor-icons/react/CaretDown'
import { CheckCircle } from '@phosphor-icons/react/CheckCircle'
import {
  externalAiConnectedLabel, extractArkmeErrorMeta, isWatchingExternalAiAuthorization, readExternalAiGrants,
  stopWatchingWorkBuddyAuthorization, watchExternalAiAuthorization, watchWorkBuddyAuthorization,
  WORKBUDDY_AUTHORIZATION_STATUS, type ExternalAiWatchTarget, type WorkBuddyAuthorizationStatus,
} from './workbuddy-authorization.js'
import workbuddyIcon from '../../assets/branding/external-ai/workbuddy.png'
import codexIcon from '../../assets/branding/external-ai/codex.png'
import claudeIcon from '../../assets/branding/external-ai/claude.png'
import antigravityIcon from '../../assets/branding/external-ai/antigravity.png'
import doubaoIcon from '../../assets/branding/external-ai/doubao.png'
import todayIcon from '../../assets/branding/external-ai/today.png'

export const WORKBUDDY_CONNECTOR_URL = 'https://www.workbuddy.cn/share/asset?shareCode=wOiC677OXmfgH2kiyRdPZL&sig=oJBeSRpQWe5DTzGZ'
export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/settings/connectors'
export const TODAY_DOWNLOAD_URL = 'https://todayai.cn'
const TODAY_PROD_MCP_URL = 'https://openapi.jotmo.cc/mcp'

type WorkBuddyHandoff = 'handed-off' | 'share-page' | 'unavailable'
export type ExternalAiEnvironment = 'prod' | 'test'
export interface ExternalAiLocalToolsSnapshot {
  codexCli: boolean
  claudeCodeCli: boolean
  antigravityApp: boolean
  todayApp?: boolean
  codexMcpUrl?: string
}
export type ExternalAiConnectOutcome =
  | { status: 'awaiting-approval'; requestId: string; callbackPrefix: string; sessionId?: string }
  | { status: 'launched'; sessionId?: string }
  | { status: 'not-installed' }
  | { status: 'failed'; code: 'oauth-rejected' | 'cli-failed' | 'already-exists' }
  | { status: 'unavailable' }

export type ExternalAiCodexWaitOutcome =
  | { status: 'connected' }
  | { status: 'failed'; code: 'oauth-rejected' | 'cli-failed' }
  | { status: 'unavailable' }

export interface ArkmeExternalAiDesktopBridge {
  version?: number
  detectTools?(): Promise<ExternalAiLocalToolsSnapshot>
  connectCodex?(): Promise<ExternalAiConnectOutcome>
  waitCodexCompletion?(requestId: string): Promise<ExternalAiCodexWaitOutcome>
  cancelCodexConnect?(requestId?: string): Promise<boolean>
  openClaudeConnectors?(): Promise<ExternalAiConnectOutcome>
  openTodayConnector?(): Promise<ExternalAiConnectOutcome>
  focusApp?(): Promise<boolean>
}

interface PendingNativeConsent {
  requestId: string
  callbackPrefix: string
  details: ExternalAiPendingOAuthRequest
}

type LocalApiKeyTarget = 'claude-code' | 'antigravity' | 'today'

declare global {
  interface Window {
    arkmeWorkBuddy?: { openConnector(): Promise<WorkBuddyHandoff> }
    arkmeExternalAi?: ArkmeExternalAiDesktopBridge
  }
}

type ExternalAiView = 'platforms' | 'guide' | ExternalAiBucket
const bucketTitles: Record<ExternalAiBucket, string> = {
  workbuddy: 'WorkBuddy',
  codex: 'Codex',
  claude: 'Claude',
  antigravity: 'Antigravity（反重力）',
  today: 'Today AI',
  doubao: '豆包',
}

function AppIcon({ icon }: { icon: string }) {
  return <img className="arkme-external-ai-icon" src={`data:image/png;base64,${icon}`} alt="" />
}

function grantBadgeLabel(grant: ExternalAiGrant): string | undefined {
  if (grant.platform === 'claude') return 'Claude'
  if (grant.platform === 'unknown') {
    if (grant.clientName === 'Today AI') return 'Today AI'
    return grant.clientName ? tr('{name}（本机）', { name: grant.clientName }) : tr('未知应用')
  }
  return undefined
}

function watchTargetForView(view: ExternalAiView): ExternalAiWatchTarget | undefined {
  if (view === 'guide' || view === 'workbuddy') return 'workbuddy'
  if (view === 'codex' || view === 'claude' || view === 'antigravity') return view
  return undefined
}

export function ArkmeExternalAi({ accountScope, displayName, workBuddyGrantId, onClose }: { accountScope: string; displayName: string; workBuddyGrantId?: string | undefined; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const loadRequest = useRef<AbortController | undefined>(undefined)
  const revokeRequest = useRef<AbortController | undefined>(undefined)
  const localConnectRequest = useRef<AbortController | undefined>(undefined)
  const loadSeqRef = useRef(0)
  const codexAttemptRef = useRef(0)
  const notificationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const launching = useRef(false)
  const [isLaunching, setIsLaunching] = useState(false)
  const [launchResult, setLaunchResult] = useState<WorkBuddyHandoff>()
  const [localTools, setLocalTools] = useState<ExternalAiLocalToolsSnapshot>()
  const [claudeMode, setClaudeMode] = useState<'web' | 'code'>('web')
  const claudeModeTouched = useRef(false)
  const [page, setPage] = useState<ExternalAiGrantPage>()
  const [error, setErrorMessage] = useState('')
  const [showConsoleRecoveryLink, setShowConsoleRecoveryLink] = useState(false)
  const setError = useCallback((message: string, options?: { consoleRecoveryLink?: boolean }) => {
    setErrorMessage(message)
    setShowConsoleRecoveryLink(Boolean(message && options?.consoleRecoveryLink))
  }, [])
  const [loading, setLoading] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const busy = loading || revoking
  const [view, setView] = useState<ExternalAiView>(() => workBuddyGrantId ? 'workbuddy' : 'platforms')
  const [showGrants, setShowGrants] = useState(() => !!workBuddyGrantId)
  const [timedOutTarget, setTimedOutTarget] = useState<ExternalAiWatchTarget>()
  const [waitingTargets, setWaitingTargets] = useState<ReadonlySet<ExternalAiWatchTarget>>(() => {
    const initial = new Set<ExternalAiWatchTarget>()
    for (const candidate of ['workbuddy', 'codex', 'claude', 'antigravity'] as const) {
      if (isWatchingExternalAiAuthorization(accountScope, candidate)) initial.add(candidate)
    }
    return initial
  })
  const [connectedNotice, setConnectedNotice] = useState<ExternalAiWatchTarget>()
  const [confirm, setConfirm] = useState<ExternalAiGrant>()
  const [pendingConsent, setPendingConsent] = useState<PendingNativeConsent>()
  const [decidingConsent, setDecidingConsent] = useState(false)
  const [pendingLocalConnect, setPendingLocalConnect] = useState<LocalApiKeyTarget>()
  const [connectingLocal, setConnectingLocal] = useState(false)
  const [agyRemoteStatus, setAgyRemoteStatus] = useState<AntigravityRemoteDispatchStatus>()
  const [agyRemoteBusy, setAgyRemoteBusy] = useState<'loading' | 'toggling' | 'testing'>()
  const agyRemoteMutationSeq = useRef(0)
  const agyRemoteRefreshSeq = useRef(0)
  const agyRemoteFallbackTriedForScope = useRef<string | undefined>(undefined)
  const prevAccountScopeRef = useRef(accountScope)
  const dshEngine = useDesktopDshEngine()
  const isWebMode = dshEngine.runtimeMode === 'web' || dshEngine.localDshSupported === false
  const pendingConsentRef = useRef<PendingNativeConsent | undefined>(undefined)
  const decidingConsentRef = useRef(false)
  const connectingLocalRef = useRef(false)
  const mountedRef = useRef(true)
  const [feedback, setFeedback] = useState('')

  pendingConsentRef.current = pendingConsent
  decidingConsentRef.current = decidingConsent
  connectingLocalRef.current = connectingLocal

  const dismissPendingConsent = useCallback((notifyServer = true) => {
    const active = pendingConsentRef.current
    if (!active) return
    pendingConsentRef.current = undefined
    setPendingConsent(undefined)
    const bridgeRef = typeof window === 'undefined' ? undefined : window.arkmeExternalAi
    if (notifyServer && !decidingConsentRef.current) {
      void callArkme('external-ai.oauth.decide', {
        expectedAccountScope: accountScope,
        id: active.requestId,
        approve: false,
        scope: active.details.scope,
        expectedCallbackPrefix: active.callbackPrefix,
      }).catch(() => undefined)
    }
    void bridgeRef?.cancelCodexConnect?.(active.requestId).catch(() => undefined)
  }, [accountScope])

  const handleClose = useCallback(() => {
    codexAttemptRef.current += 1
    localConnectRequest.current?.abort()
    localConnectRequest.current = undefined
    dismissPendingConsent(true)
    setPendingLocalConnect(undefined)
    onClose()
  }, [dismissPendingConsent, onClose])

  const load = useCallback(async (after?: string, options?: { force?: boolean }): Promise<ExternalAiGrantPage | undefined> => {
    if (loadRequest.current) {
      if (!options?.force) return undefined
      loadRequest.current.abort()
      loadRequest.current = undefined
    }
    const seq = ++loadSeqRef.current
    const remoteSeqAtStart = agyRemoteMutationSeq.current
    const controller = new AbortController()
    loadRequest.current = controller
    setLoading(true)
    setError('')
    try {
      let result = await readExternalAiGrants(accountScope, controller.signal, after)
      if (!after && workBuddyGrantId) {
        const firstPage = result
        const cursors = new Set<string>()
        const grants = [...firstPage.grants]
        while (result.next && cursors.size < 3 && !cursors.has(result.next)
          && !grants.some(grant => grant.id === workBuddyGrantId)) {
          cursors.add(result.next)
          result = await readExternalAiGrants(accountScope, controller.signal, result.next)
          grants.push(...result.grants)
        }
        const { next: _firstNext, ...firstMeta } = firstPage
        result = {
          ...firstMeta,
          ...(result.next ? { next: result.next } : {}),
          grants,
        }
        const matched = grants.find(grant => grant.id === workBuddyGrantId)
        const matchedBucket = matched ? externalAiGrantBucket(matched) : undefined
        if (matchedBucket) setView(matchedBucket)
      }
      if (controller.signal.aborted || seq !== loadSeqRef.current) return undefined
      if (!after) {
        agyRemoteFallbackTriedForScope.current = undefined
        if (result.antigravityRemoteStatus !== undefined && agyRemoteMutationSeq.current === remoteSeqAtStart) {
          setAgyRemoteStatus(result.antigravityRemoteStatus)
        }
      }
      setPage(previous => {
        if (after && previous) {
          // Preserve first-page aggregated metadata (apiKeyManageUrl, apiKeyLoadFailed, pendingLocalCleanups, pendingRevokes) across OAuth pagination.
          const { next: _prevNext, ...prevMeta } = previous
          return {
            ...prevMeta,
            ...(result.next ? { next: result.next } : {}),
            grants: [...new Map([...previous.grants, ...result.grants].map(grant => [grant.id, grant])).values()],
          }
        }
        return result
      })
      return result
    } catch {
      if (!controller.signal.aborted && seq === loadSeqRef.current) {
        setError(tr('暂时无法读取授权，请重新打开弹窗重试。'))
      }
      return undefined
    } finally {
      if (loadRequest.current === controller) loadRequest.current = undefined
      if (!controller.signal.aborted && seq === loadSeqRef.current) setLoading(false)
    }
  }, [accountScope, setError, workBuddyGrantId])

  useEffect(() => {
    let active = true
    const externalBridge = typeof window === 'undefined' ? undefined : window.arkmeExternalAi
    if (typeof externalBridge?.detectTools === 'function') {
      void externalBridge.detectTools().then(snapshot => {
        if (!active || !snapshot) return
        setLocalTools(snapshot)
        if (snapshot.claudeCodeCli && !claudeModeTouched.current) {
          setClaudeMode('code')
        }
      }).catch(() => undefined)
    }
    return () => { active = false }
  }, [])

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    if (prevAccountScopeRef.current !== accountScope) {
      prevAccountScopeRef.current = accountScope
      agyRemoteMutationSeq.current += 1
      agyRemoteFallbackTriedForScope.current = undefined
      setAgyRemoteStatus(undefined)
      setAgyRemoteBusy(prev => prev === 'loading' ? undefined : prev)
    }
    void load()
    const onReturn = () => {
      if (document.visibilityState === 'visible' && !isWatchingExternalAiAuthorization(accountScope)) void load()
    }
    const onStatus = (event: Event) => {
      const status = (event as CustomEvent<WorkBuddyAuthorizationStatus>).detail
      if (status.accountScope !== accountScope) return
      const target = status.target ?? 'workbuddy'
      setWaitingTargets(prev => {
        const next = new Set(prev)
        if (status.state === 'pending') next.add(target)
        else next.delete(target)
        return next
      })
      if (status.state === 'idle') {
        setTimedOutTarget(target)
      } else {
        setTimedOutTarget(prev => prev === target ? undefined : prev)
      }
      if (status.state !== 'connected') return
      setLaunchResult(undefined)
      setPage(previous => previous === undefined
        ? status.page
        : { ...previous, grants: [...previous.grants.filter(grant => grant.id !== status.grant.id), status.grant] })
      if (target === 'workbuddy') setView(current => current === 'guide' ? 'workbuddy' : current)
      if (status.foreground) {
        setConnectedNotice(target)
        clearTimeout(notificationTimer.current)
        notificationTimer.current = setTimeout(() => setConnectedNotice(undefined), 3_000)
      }
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener?.('visibilitychange', onReturn)
    window.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, onStatus)
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      codexAttemptRef.current += 1
      dismissPendingConsent(true)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener?.('visibilitychange', onReturn)
      window.removeEventListener(WORKBUDDY_AUTHORIZATION_STATUS, onStatus)
      clearTimeout(notificationTimer.current)
      loadRequest.current?.abort()
      loadRequest.current = undefined
      revokeRequest.current?.abort()
      revokeRequest.current = undefined
      localConnectRequest.current?.abort()
      localConnectRequest.current = undefined
      element?.close()
    }
  }, [accountScope, dismissPendingConsent, load])

  useEffect(() => {
    if (!workBuddyGrantId) return
    setConfirm(undefined)
    setView('workbuddy')
    setShowGrants(true)
  }, [workBuddyGrantId])

  const refreshAntigravityRemoteStatus = useCallback(async (signal?: AbortSignal) => {
    if (isWebMode) return
    const seqBefore = agyRemoteMutationSeq.current
    const refreshSeq = ++agyRemoteRefreshSeq.current
    let claimedLoading = false
    setAgyRemoteBusy(prev => {
      if (prev === undefined) {
        claimedLoading = true
        return 'loading'
      }
      return prev
    })
    try {
      const next = await callArkme<AntigravityRemoteDispatchStatus>(
        'external-ai.antigravity-remote.status',
        { expectedAccountScope: accountScope },
        signal,
      )
      if (!signal?.aborted && mountedRef.current && next && agyRemoteMutationSeq.current === seqBefore) {
        agyRemoteMutationSeq.current += 1
        setAgyRemoteStatus(next)
      }
    } catch {
      // Degrade quietly; unknown-state card retains manual retry, enable, and disable controls.
    } finally {
      if (mountedRef.current && claimedLoading && agyRemoteRefreshSeq.current === refreshSeq) {
        setAgyRemoteBusy(prev => prev === 'loading' ? undefined : prev)
      }
    }
  }, [accountScope, isWebMode])

  useEffect(() => {
    // Only invoke fallback local status RPC when OpenAPI grants.list failed (page === undefined)
    // and the user explicitly opened the Antigravity view, so local remote dispatch remains controllable.
    if (isWebMode || view !== 'antigravity' || loading || page !== undefined || agyRemoteStatus !== undefined) return
    if (agyRemoteFallbackTriedForScope.current === accountScope) return
    const controller = new AbortController()
    void refreshAntigravityRemoteStatus(controller.signal).finally(() => {
      if (!controller.signal.aborted) {
        agyRemoteFallbackTriedForScope.current = accountScope
      }
    })
    return () => { controller.abort() }
  }, [accountScope, agyRemoteStatus, isWebMode, loading, page, refreshAntigravityRemoteStatus, view])

  const toggleAntigravityRemote = async (enable: boolean) => {
    if (agyRemoteBusy !== undefined) return
    setAgyRemoteBusy('toggling')
    setError('')
    setFeedback('')
    try {
      const next = await callArkme<AntigravityRemoteDispatchStatus>(
        enable ? 'external-ai.antigravity-remote.enable' : 'external-ai.antigravity-remote.disable',
        { expectedAccountScope: accountScope },
      )
      if (!mountedRef.current) return
      agyRemoteMutationSeq.current += 1
      setAgyRemoteStatus(next)
      setFeedback(enable
        ? tr('已开启手机远程开工！专属「Antigravity 开工」助手已就绪，随时在手机即我向它发消息即可让当前电脑开工。')
        : tr('已关闭本机手机远程开工。'))
    } catch (err) {
      if (!mountedRef.current) return
      const errMsg = err instanceof Error && err.message ? err.message : ''
      setError(errMsg || tr('未能更新手机远程开工状态，请确认已登录即我后重试。'))
    } finally {
      if (mountedRef.current) setAgyRemoteBusy(undefined)
    }
  }

  const triggerAntigravityTestDispatch = async () => {
    if (agyRemoteBusy !== undefined) return
    setAgyRemoteBusy('testing')
    setError('')
    setFeedback('')
    try {
      const result = await callArkme<AntigravityRemoteTestDispatchResult>(
        'external-ai.antigravity-remote.test-dispatch',
        { expectedAccountScope: accountScope },
      )
      if (!mountedRef.current) return
      agyRemoteMutationSeq.current += 1
      setAgyRemoteStatus(result.status)
      if (result.receiptDelivered === false) {
        setError(tr('已在当前电脑创建试跑对话，但向开工助手发送私聊回执未成功（{reason}）。你仍可点击「查看最近开工对话上下文」直接进入该对话。', {
          reason: result.receiptDeliveryError || tr('网络或会话异常'),
        }))
      } else {
        setFeedback(tr('已在当前电脑创建试跑对话并向开工助手发送深链回执，点击「查看最近开工对话上下文」即可直达！'))
      }
    } catch (err) {
      if (!mountedRef.current) return
      const errMsg = err instanceof Error && err.message ? err.message : ''
      setError(errMsg || tr('试跑未成功，请确认本机已打开 Antigravity.app 后重试。'))
    } finally {
      if (mountedRef.current) setAgyRemoteBusy(undefined)
    }
  }

  const openAntigravityLastDeepLink = (rawUrl: string) => {
    const intent = parseMiniAppPageDeepLink(rawUrl, { accountKey: accountScope })
    if (!intent) {
      setError(tr('最近开工对话深链校验未通过或不属于当前登录环境。'))
      return
    }
    if (arkmeUi.hasMiniAppHost()) {
      openMiniAppDeepLinkIntent(intent, accountScope)
      handleClose()
      return
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(intent.rawUrl, '_blank', 'noopener,noreferrer')
      return
    }
    void copy(intent.rawUrl, '已复制开工对话深链。')
  }

  const revoke = async (grant: ExternalAiGrant) => {
    if (revokeRequest.current) return
    const controller = new AbortController()
    revokeRequest.current = controller
    setRevoking(true)
    setError('')
    setFeedback('')
    try {
      const result = await callArkme<ExternalAiRevokeResult | undefined>('external-ai.grants.revoke', { expectedAccountScope: accountScope, id: grant.id }, controller.signal)
      if (controller.signal.aborted) return
      // Invalidate any earlier in-flight list load so a stale pre-revoke snapshot can never resurrect the revoked grant.
      loadSeqRef.current += 1
      loadRequest.current?.abort()
      loadRequest.current = undefined
      setLoading(false)
      const grantBucket = externalAiGrantBucket(grant)
      const fallbackTarget: 'claude-code' | 'antigravity' | undefined = grant.credentialKind === 'api-key'
        ? (grantBucket === 'claude' ? 'claude-code' : grantBucket === 'antigravity' ? 'antigravity' : undefined)
        : undefined
      const cleanupTarget = result?.cleanupTarget ?? fallbackTarget
      setPage(previous => {
        if (!previous) return previous
        const { pendingLocalCleanups: prevCleanups, ...rest } = previous
        const nextCleanups = result?.localCleanupFailed
          ? [...(prevCleanups ?? []).filter(item => item.id !== grant.id),
            ...(cleanupTarget ? [{ id: grant.id, target: cleanupTarget }] : [])]
          : (prevCleanups ?? []).filter(item => item.id !== grant.id)
        return {
          ...rest,
          grants: previous.grants.filter(item => item.id !== grant.id),
          ...(nextCleanups.length > 0 ? { pendingLocalCleanups: nextCleanups } : {}),
        }
      })
      setConfirm(undefined)
      if (result?.registryPersistFailed && result?.displacedRevokePending) {
        setError(tr('已撤销当前密钥，但被替换的旧密钥未能确认撤销且本机登记写入失败。请前往开发者控制台检查并手动删除多余密钥。'), { consoleRecoveryLink: true })
      } else if (result?.registryPersistFailed) {
        setError(tr('服务端密钥已撤销，但未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。'), { consoleRecoveryLink: true })
      } else if (result?.displacedRevokePending) {
        const refreshed = await load(undefined, { force: true })
        if (controller.signal.aborted || !mountedRef.current) return
        if (refreshed?.pendingRevokes && refreshed.pendingRevokes.length > 0) {
          setError(tr('已撤销当前密钥，但被替换的旧密钥尚未确认撤销。请在下方继续重试撤销或前往开发者控制台手动删除。'))
        } else if (!refreshed || refreshed.apiKeyLoadFailed) {
          setError(tr('已撤销当前密钥，但暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。'), { consoleRecoveryLink: true })
        } else if (!result?.localCleanupFailed) {
          setFeedback(tr('已解除连接。'))
        }
      } else if (!result?.localCleanupFailed) {
        setFeedback(tr('已解除连接。'))
      }
    } catch {
      if (!controller.signal.aborted) { setConfirm(undefined); setError(tr('无法确认是否解除连接，请稍后再查看。')) }
    } finally {
      if (revokeRequest.current === controller) revokeRequest.current = undefined
      if (!controller.signal.aborted) setRevoking(false)
    }
  }

  const retryLocalCleanup = async (id: string) => {
    if (revokeRequest.current) return
    const controller = new AbortController()
    revokeRequest.current = controller
    setRevoking(true)
    setError('')
    setFeedback('')
    try {
      const result = await callArkme<ExternalAiRevokeResult | undefined>('external-ai.grants.revoke', { expectedAccountScope: accountScope, id }, controller.signal)
      if (controller.signal.aborted) return
      loadSeqRef.current += 1
      loadRequest.current?.abort()
      loadRequest.current = undefined
      setLoading(false)
      if (result?.localCleanupFailed) {
        setPage(previous => {
          if (!previous) return previous
          const { pendingLocalCleanups: prevCleanups, ...rest } = previous
          const existingTarget = prevCleanups?.find(item => item.id === id)?.target
          const target = result.cleanupTarget ?? existingTarget
          const nextCleanups = target
            ? [...(prevCleanups ?? []).filter(item => item.id !== id), { id, target }]
            : (prevCleanups ?? [])
          return {
            ...rest,
            ...(nextCleanups.length > 0 ? { pendingLocalCleanups: nextCleanups } : {}),
          }
        })
        if (result.registryPersistFailed && result.displacedRevokePending) {
          setError(tr('本机配置清理失败，且被替换的旧密钥未能确认撤销与更新本机登记。请前往开发者控制台检查并手动删除多余密钥。'), { consoleRecoveryLink: true })
        } else if (result.registryPersistFailed) {
          setError(tr('未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。'), { consoleRecoveryLink: true })
        } else if (result.displacedRevokePending) {
          const refreshed = await load(undefined, { force: true })
          if (controller.signal.aborted || !mountedRef.current) return
          if (refreshed?.pendingRevokes && refreshed.pendingRevokes.length > 0) {
            setError(tr('本机配置清理尚未完成，且被替换的旧密钥尚未确认撤销。请在下方重试撤销或前往开发者控制台手动删除。'))
          } else if (!refreshed || refreshed.apiKeyLoadFailed) {
            setError(tr('本机配置清理尚未完成，且暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。'), { consoleRecoveryLink: true })
          }
        }
      } else {
        setPage(previous => {
          if (!previous) return previous
          const { pendingLocalCleanups: prevCleanups, ...rest } = previous
          const nextCleanups = (prevCleanups ?? []).filter(item => item.id !== id)
          return {
            ...rest,
            ...(nextCleanups.length > 0 ? { pendingLocalCleanups: nextCleanups } : {}),
          }
        })
        const refreshed = await load(undefined, { force: true })
        if (controller.signal.aborted || !mountedRef.current) return
        if (result?.registryPersistFailed && result?.displacedRevokePending) {
          setError(tr('已清理本机配置，但被替换的旧密钥未能确认撤销且本机登记写入失败。请前往开发者控制台检查并手动删除多余密钥。'), { consoleRecoveryLink: true })
        } else if (result?.registryPersistFailed) {
          setError(tr('已清理本机配置，但未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。'), { consoleRecoveryLink: true })
        } else if (result?.displacedRevokePending) {
          if (refreshed?.pendingRevokes && refreshed.pendingRevokes.length > 0) {
            setError(tr('已清理本机配置，但被替换的旧密钥尚未确认撤销。请在下方继续重试撤销或前往开发者控制台手动删除。'))
          } else if (!refreshed || refreshed.apiKeyLoadFailed) {
            setError(tr('已清理本机配置，但暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。'), { consoleRecoveryLink: true })
          } else {
            setFeedback(tr('已清理本机配置文件中的失效授权。'))
          }
        } else {
          setFeedback(tr('已清理本机配置文件中的失效授权。'))
        }
      }
    } catch {
      if (!controller.signal.aborted) setError(tr('暂时无法重试本机配置清理，请检查文件权限后再试。'))
    } finally {
      if (revokeRequest.current === controller) revokeRequest.current = undefined
      if (!controller.signal.aborted) setRevoking(false)
    }
  }

  const retryPendingRevoke = async (id: string) => {
    if (revokeRequest.current) return
    const controller = new AbortController()
    revokeRequest.current = controller
    setRevoking(true)
    setError('')
    setFeedback('')
    try {
      const result = await callArkme<ExternalAiRevokeResult | undefined>('external-ai.grants.revoke', { expectedAccountScope: accountScope, id }, controller.signal)
      if (controller.signal.aborted) return
      loadSeqRef.current += 1
      loadRequest.current?.abort()
      loadRequest.current = undefined
      setLoading(false)
      setPage(previous => {
        if (!previous) return previous
        const { pendingRevokes: prevRevokes, pendingLocalCleanups: prevCleanups, ...rest } = previous
        const nextRevokes = (prevRevokes ?? []).filter(item => item.id !== id)
        const nextCleanups = result?.localCleanupFailed && result.cleanupTarget
          ? [...(prevCleanups ?? []).filter(item => item.id !== id), { id, target: result.cleanupTarget }]
          : (prevCleanups ?? []).filter(item => item.id !== id)
        return {
          ...rest,
          grants: previous.grants.filter(grant => grant.id !== id),
          ...(nextRevokes.length > 0 ? { pendingRevokes: nextRevokes } : {}),
          ...(nextCleanups.length > 0 ? { pendingLocalCleanups: nextCleanups } : {}),
        }
      })
      // Refresh authoritative grant/pending state so any displaced replaced key revoked or flagged pending-delete
      // during manual retry immediately converges in the UI, while surfacing explicit registry persistence failures
      // directly instead of relying solely on the next bounded auto-reconcile pass.
      const refreshed = await load(undefined, { force: true })
      if (controller.signal.aborted || !mountedRef.current) return
      if (result?.registryPersistFailed && result?.displacedRevokePending) {
        setError(tr('已撤销当前密钥，但被替换的旧密钥未能确认撤销且本机登记写入失败。请前往开发者控制台检查并手动删除多余密钥。'), { consoleRecoveryLink: true })
      } else if (result?.registryPersistFailed) {
        setError(tr('服务端密钥已撤销，但未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。'), { consoleRecoveryLink: true })
      } else if (result?.displacedRevokePending) {
        if (refreshed?.pendingRevokes && refreshed.pendingRevokes.length > 0) {
          setError(tr('已撤销当前密钥，但被替换的旧密钥尚未确认撤销。请在下方继续重试撤销或前往开发者控制台手动删除。'))
        } else if (!refreshed || refreshed.apiKeyLoadFailed) {
          setError(tr('已撤销当前密钥，但暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。'), { consoleRecoveryLink: true })
        } else if (!result?.localCleanupFailed) {
          setFeedback(tr('已撤销待处理密钥。'))
        }
      } else if (!result?.localCleanupFailed) {
        setFeedback(tr('已撤销待处理密钥。'))
      }
    } catch {
      if (!controller.signal.aborted) setError(tr('暂时无法撤销该密钥，请稍后重试或前往开发者控制台手动删除。'))
    } finally {
      if (revokeRequest.current === controller) revokeRequest.current = undefined
      if (!controller.signal.aborted) setRevoking(false)
    }
  }

  const go = (next: ExternalAiView) => {
    codexAttemptRef.current += 1
    localConnectRequest.current?.abort()
    localConnectRequest.current = undefined
    dismissPendingConsent(true)
    setPendingLocalConnect(undefined)
    setConfirm(undefined)
    setFeedback('')
    setError('')
    setLaunchResult(undefined)
    setTimedOutTarget(undefined)
    setShowGrants(false)
    setView(next)
  }

  const environment: ExternalAiEnvironment = accountScope.startsWith('test:') ? 'test' : 'prod'
  const isTest = environment === 'test'
  const connected = (bucket: ExternalAiBucket) => page?.grants.some(grant => externalAiGrantBucket(grant) === bucket) === true
  const hasPendingRevoke = (targetBucket: ExternalAiBucket) => page?.pendingRevokes?.some(item =>
    (targetBucket === 'claude' && item.target === 'claude-code')
    || (targetBucket === 'antigravity' && item.target === 'antigravity')
    || (targetBucket === 'today' && item.target === 'today')) === true
  const bridge = isTest || typeof window === 'undefined' ? undefined : window.arkmeWorkBuddy
  const externalBridge = typeof window === 'undefined' ? undefined : window.arkmeExternalAi
  const origin = page?.manageUrl ?? (isTest ? 'https://jotmo-openapi.senguo.me' : 'https://openapi.jotmo.cc')
  const mcpUrl = new URL('/mcp', origin).href
  const consoleUrl = page?.apiKeyManageUrl ?? new URL('/console', origin).href
  const codexCommand = `codex mcp add jotmo --url ${mcpUrl}`
  const claudeCodeCommand = `claude mcp add --transport http --scope user jotmo ${mcpUrl}`
  const antigravityMcpJson = JSON.stringify({
    mcpServers: { jotmo: { serverUrl: mcpUrl, headers: { Authorization: 'Bearer <YOUR_ARKME_API_KEY>' } } },
  }, null, 2)

  const shareLink = (primary: boolean) => <a className={primary ? 'arkme-external-ai-primary' : undefined}
    href={WORKBUDDY_CONNECTOR_URL} target="_blank" rel="noopener noreferrer" onClick={() => watchWorkBuddyAuthorization(accountScope, page)}>
    {primary ? tr('在 WorkBuddy 打开即我') : tr('打开 WorkBuddy 分享页')} ↗
  </a>

  const openConnector = async () => {
    if (!bridge || launching.current) return
    launching.current = true
    watchWorkBuddyAuthorization(accountScope, page)
    setIsLaunching(true)
    setLaunchResult(undefined)
    try {
      const result = await bridge.openConnector()
      setLaunchResult(result)
      if (result === 'unavailable') {
        stopWatchingWorkBuddyAuthorization(accountScope, 'workbuddy')
        setWaitingTargets(prev => { const next = new Set(prev); next.delete('workbuddy'); return next })
      }
    } catch {
      stopWatchingWorkBuddyAuthorization(accountScope, 'workbuddy')
      setWaitingTargets(prev => { const next = new Set(prev); next.delete('workbuddy'); return next })
      setLaunchResult('unavailable')
    } finally {
      launching.current = false
      setIsLaunching(false)
    }
  }

  async function copy(value: string, message: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback(tr(message))
      return true
    } catch {
      setFeedback(tr('无法复制，请手动选择文字。'))
      return false
    }
  }

  const connectCodexOneClick = async () => {
    if (typeof externalBridge?.connectCodex !== 'function' || launching.current || decidingConsentRef.current) return
    const attemptId = ++codexAttemptRef.current
    launching.current = true
    dismissPendingConsent(true)
    setIsLaunching(true)
    setError('')
    setFeedback('')
    setTimedOutTarget(undefined)
    try {
      const outcome = await externalBridge.connectCodex()
      if (!mountedRef.current || codexAttemptRef.current !== attemptId) {
        if (outcome.status === 'awaiting-approval') {
          void externalBridge.cancelCodexConnect?.(outcome.requestId).catch(() => undefined)
        } else if (outcome.status === 'launched' && outcome.sessionId) {
          void externalBridge.cancelCodexConnect?.(outcome.sessionId).catch(() => undefined)
        }
        return
      }
      if (outcome.status === 'awaiting-approval') {
        try {
          const details = await callArkme<ExternalAiPendingOAuthRequest>('external-ai.oauth.request', {
            expectedAccountScope: accountScope,
            id: outcome.requestId,
          })
          if (!mountedRef.current || codexAttemptRef.current !== attemptId) {
            void externalBridge.cancelCodexConnect?.(outcome.requestId).catch(() => undefined)
            return
          }
          const nextConsent: PendingNativeConsent = {
            requestId: outcome.requestId,
            callbackPrefix: outcome.callbackPrefix,
            details,
          }
          pendingConsentRef.current = nextConsent
          setPendingConsent(nextConsent)
        } catch (err) {
          void externalBridge.cancelCodexConnect?.(outcome.requestId).catch(() => undefined)
          if (!mountedRef.current || codexAttemptRef.current !== attemptId) return
          const { code } = extractArkmeErrorMeta(err)
          if (code === 'external-ai-oauth-expired') {
            setError(tr('授权请求已过期，请重新点击「一键连接 Codex」。'))
          } else if (code === 'external-ai-login-required') {
            setError(tr('登录已失效，请重新登录即我后再试。'))
          } else {
            setError(tr('暂时无法读取授权请求，请重试或使用下方手动命令。'))
          }
        }
      } else if (outcome.status === 'launched') {
        watchExternalAiAuthorization(accountScope, 'codex', page)
        setFeedback(tr('已写入 Codex 配置并启动授权，请在浏览器中完成确认。'))
      } else if (outcome.status === 'not-installed') {
        setError(tr('未检测到本机 Codex CLI，可使用下方手动命令完成连接。'))
      } else if (outcome.status === 'failed' && outcome.code === 'already-exists') {
        setError(tr('Codex 中已存在自定义 jotmo 配置，为避免覆盖原有设置未自动替换，请手动检查或使用下方命令更新。'))
      } else if (outcome.status === 'failed' && outcome.code === 'oauth-rejected') {
        setError(tr('当前开放平台环境尚未启用 Codex 回环回调，请确认服务端已允许 http://127.0.0.1/callback。'))
      } else {
        setError(tr('无法自动启动 Codex，请展开下方手动命令完成连接。'))
      }
    } catch {
      if (mountedRef.current && codexAttemptRef.current === attemptId) {
        setError(tr('无法自动启动 Codex，请展开下方手动命令完成连接。'))
      }
    } finally {
      launching.current = false
      if (mountedRef.current) setIsLaunching(false)
    }
  }

  const approveNativeConsent = async () => {
    const active = pendingConsentRef.current
    if (!active || decidingConsentRef.current) return
    decidingConsentRef.current = true
    setDecidingConsent(true)
    setError('')
    setFeedback('')
    try {
      await callArkme<ExternalAiOAuthDecisionResult>('external-ai.oauth.decide', {
        expectedAccountScope: accountScope,
        id: active.requestId,
        approve: true,
        scope: active.details.scope,
        expectedCallbackPrefix: active.callbackPrefix,
      })
      const waitOutcome = typeof externalBridge?.waitCodexCompletion === 'function'
        ? await externalBridge.waitCodexCompletion(active.requestId)
        : { status: 'connected' as const }
      if (!mountedRef.current) return
      pendingConsentRef.current = undefined
      setPendingConsent(undefined)
      if (waitOutcome.status === 'connected') {
        await load(undefined, { force: true })
        if (!mountedRef.current) return
        setConnectedNotice('codex')
        clearTimeout(notificationTimer.current)
        notificationTimer.current = setTimeout(() => setConnectedNotice(undefined), 3_000)
      } else {
        setError(tr('Codex 未完成本地凭证保存，请重试一键连接或使用下方手动命令。'))
      }
    } catch (err) {
      void externalBridge?.cancelCodexConnect?.(active.requestId).catch(() => undefined)
      if (!mountedRef.current) return
      pendingConsentRef.current = undefined
      setPendingConsent(undefined)
      const { code } = extractArkmeErrorMeta(err)
      if (code === 'external-ai-oauth-expired') {
        setError(tr('授权请求已过期，请重新点击「一键连接 Codex」。'))
      } else if (code === 'external-ai-account-inactive') {
        setError(tr('当前即我账号状态不可用，无法完成授权。'))
      } else {
        setError(tr('授权未能完成，请重试一键连接或使用下方手动命令。'))
      }
    } finally {
      decidingConsentRef.current = false
      if (mountedRef.current) setDecidingConsent(false)
    }
  }

  const denyNativeConsent = async () => {
    const active = pendingConsentRef.current
    if (!active || decidingConsentRef.current) return
    decidingConsentRef.current = true
    setDecidingConsent(true)
    setError('')
    setFeedback('')
    try {
      await callArkme<ExternalAiOAuthDecisionResult>('external-ai.oauth.decide', {
        expectedAccountScope: accountScope,
        id: active.requestId,
        approve: false,
        scope: active.details.scope,
        expectedCallbackPrefix: active.callbackPrefix,
      }).catch(() => undefined)
      await externalBridge?.cancelCodexConnect?.(active.requestId).catch(() => undefined)
      if (!mountedRef.current) return
      pendingConsentRef.current = undefined
      setPendingConsent(undefined)
      setFeedback(tr('已取消本次 Codex 授权。'))
    } finally {
      decidingConsentRef.current = false
      if (mountedRef.current) setDecidingConsent(false)
    }
  }

  const requestLocalClientConsent = (target: LocalApiKeyTarget) => {
    if (connectingLocalRef.current || decidingConsentRef.current) return
    setError('')
    setFeedback('')
    setTimedOutTarget(undefined)
    setPendingLocalConnect(target)
  }

  const approveLocalClientConnect = async () => {
    const target = pendingLocalConnect
    if (!target || connectingLocalRef.current) return
    localConnectRequest.current?.abort()
    const controller = new AbortController()
    localConnectRequest.current = controller
    connectingLocalRef.current = true
    setConnectingLocal(true)
    setError('')
    setFeedback('')
    const noticeTarget: ExternalAiWatchTarget = target === 'claude-code' ? 'claude' : target === 'antigravity' ? 'antigravity' : 'today'
    const label = target === 'claude-code' ? 'Claude Code' : target === 'antigravity' ? 'Antigravity' : 'Today AI'
    try {
      const result = await callArkme<{ grant: ExternalAiGrant }>('external-ai.local-client.connect', {
        expectedAccountScope: accountScope,
        target,
      }, controller.signal)
      if (controller.signal.aborted || !mountedRef.current) return
      setPendingLocalConnect(undefined)
      if (result?.grant) {
        setPage(previous => previous === undefined
          ? { grants: [result.grant], manageUrl: new URL('/oauth/connections', origin).href, apiKeyManageUrl: consoleUrl }
          : { ...previous, grants: [...previous.grants.filter(grant => grant.id !== result.grant.id), result.grant] })
      }
      if (target === 'today') {
        const refreshPromise = load(undefined, { force: true })
        if (typeof externalBridge?.openTodayConnector === 'function') {
          const launchOutcome = await externalBridge.openTodayConnector().catch(() => ({ status: 'unavailable' as const }))
          await refreshPromise
          if (controller.signal.aborted || !mountedRef.current) return
          if (launchOutcome.status === 'launched') {
            setFeedback(tr('已生成并复制 Today AI 专属密钥，并已打开 Today 凭据窗口。直接粘贴并点击「连接」即可完成。'))
          } else if (launchOutcome.status === 'not-installed') {
            setFeedback(tr('已生成并复制 Today AI 专属密钥，但未检测到本机 Today 客户端。打开 Today 后进入「连接应用 → 即我」粘贴即可。'))
          } else {
            setFeedback(tr('已生成并复制 Today AI 专属密钥，请打开 Today 进入「连接应用 → 即我」直接粘贴连接。'))
          }
        } else {
          await refreshPromise
          if (controller.signal.aborted || !mountedRef.current) return
          setFeedback(tr('已生成并复制 Today AI 专属密钥，请打开 Today 进入「连接应用 → 即我」直接粘贴连接。'))
        }
      } else {
        await load(undefined, { force: true })
        if (controller.signal.aborted || !mountedRef.current) return
        setConnectedNotice(noticeTarget)
        clearTimeout(notificationTimer.current)
        notificationTimer.current = setTimeout(() => setConnectedNotice(undefined), 3_000)
      }
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return
      setPendingLocalConnect(undefined)
      const { code } = extractArkmeErrorMeta(err)
      if (code === 'external-ai-config-exists') {
        setError(tr('{name} 中已存在自定义或非当前账号/环境的 jotmo 配置，为避免覆盖原有设置未自动替换，请手动检查或更新。', { name: label }))
      } else if (code === 'external-ai-config-invalid') {
        setError(tr('{name} 配置文件不是有效 JSON，请先手动检查后再试。', { name: label }))
      } else if (code === 'external-ai-clipboard-failed') {
        setError(tr('无法将密钥写入系统剪贴板，本次签发的密钥已自动撤销。请检查剪贴板权限后重试，或展开下方手动方式。'))
      } else if (code === 'external-ai-clipboard-rollback-pending' || code === 'external-ai-rollback-pending') {
        const refreshed = await load(undefined, { force: true })
        if (controller.signal.aborted || !mountedRef.current) return
        const isClipboard = code === 'external-ai-clipboard-rollback-pending'
        const stillPending = refreshed?.pendingRevokes?.some(item => item.target === target) === true
        if (stillPending) {
          setError(isClipboard
            ? tr('无法将密钥写入系统剪贴板，且自动撤销尚未确认。请在下方重试撤销密钥，或前往开发者控制台手动删除。')
            : tr('未能完成 {name} 授权配置，且自动撤销尚未确认。请在下方重试撤销密钥，或前往开发者控制台手动删除。', { name: label }))
        } else if (!refreshed || refreshed.apiKeyLoadFailed) {
          setError(isClipboard
            ? tr('无法将密钥写入系统剪贴板，且暂时无法确认本次签发密钥是否已自动撤销。请稍后重新打开弹窗刷新，或前往开发者控制台检查并手动删除。')
            : tr('未能完成 {name} 授权配置，且暂时无法确认本次签发密钥是否已自动撤销。请稍后重新打开弹窗刷新，或前往开发者控制台检查并手动删除。', { name: label }), { consoleRecoveryLink: true })
        } else {
          setError(isClipboard
            ? tr('无法将密钥写入系统剪贴板，本次签发的密钥已自动撤销。请检查剪贴板权限后重试，或展开下方手动方式。')
            : tr('未能完成 {name} 授权配置，本次签发的密钥已自动撤销，请重试或展开手动方式。', { name: label }))
        }
      } else if (code === 'external-ai-clipboard-rollback-untracked' || code === 'external-ai-rollback-untracked') {
        setError(code === 'external-ai-clipboard-rollback-untracked'
          ? tr('无法将密钥写入系统剪贴板，且未能确认自动撤销或保存待撤销记录。请前往开发者控制台检查并手动删除多余的 {name} 密钥。', { name: label })
          : tr('未能完成 {name} 授权配置，且未能确认自动撤销或保存待撤销记录。请前往开发者控制台检查并手动删除多余的 {name} 密钥。', { name: label }), { consoleRecoveryLink: true })
      } else if (code === 'external-ai-today-prod-only') {
        setError(tr('Today 内置「即我」连接器仅支持正式环境，非正式环境请使用自定义 MCP 配置。'))
      } else if (code === 'external-ai-login-required') {
        setError(tr('登录已失效，请重新登录即我后再试。'))
      } else if (code === 'external-ai-account-changed') {
        setError(tr('即我账号已变化，请重新打开弹窗后再试。'))
      } else {
        setError(tr('无法自动完成 {name} 授权配置，请重试或展开手动方式。', { name: label }))
      }
    } finally {
      if (localConnectRequest.current === controller) localConnectRequest.current = undefined
      connectingLocalRef.current = false
      if (mountedRef.current) setConnectingLocal(false)
    }
  }

  const denyLocalClientConnect = () => {
    if (connectingLocalRef.current) return
    const target = pendingLocalConnect
    setPendingLocalConnect(undefined)
    setFeedback(target === 'claude-code'
      ? tr('已取消本次 Claude Code 授权。')
      : target === 'antigravity'
        ? tr('已取消本次 Antigravity 授权。')
        : tr('已取消本次 Today AI 授权。'))
  }

  const openTodayCredentialsWindow = async () => {
    if (typeof externalBridge?.openTodayConnector !== 'function' || launching.current) return
    launching.current = true
    setIsLaunching(true)
    setError('')
    setFeedback('')
    try {
      const outcome = await externalBridge.openTodayConnector()
      if (!mountedRef.current) return
      if (outcome.status === 'launched') {
        setFeedback(tr('已打开 Today「即我」凭据窗口。请粘贴此前复制的专属密钥并点击「连接」；若剪贴板已变化，可点击「重新生成密钥并打开 Today」。'))
      } else if (outcome.status === 'not-installed') {
        setError(tr('未检测到本机 Today 客户端，请先下载安装或手动打开 Today。'))
      } else {
        setError(tr('暂时无法打开 Today，请手动打开 Today 并进入「连接应用 → 即我」。'))
      }
    } catch {
      if (mountedRef.current) {
        setError(tr('暂时无法打开 Today，请手动打开 Today 并进入「连接应用 → 即我」。'))
      }
    } finally {
      launching.current = false
      if (mountedRef.current) setIsLaunching(false)
    }
  }

  const openClaudeWebConnectors = async () => {
    setError('')
    setTimedOutTarget(undefined)
    const copied = await copy(mcpUrl, '已复制 MCP 地址并打开 Claude 连接器设置，直接粘贴即可。')
    watchExternalAiAuthorization(accountScope, 'claude', page)
    if (typeof externalBridge?.openClaudeConnectors === 'function') {
      const outcome = await externalBridge.openClaudeConnectors().catch(() => ({ status: 'unavailable' as const }))
      if (outcome.status !== 'launched') {
        window.open?.(CLAUDE_CONNECTORS_URL, '_blank', 'noopener,noreferrer')
      }
    } else {
      window.open?.(CLAUDE_CONNECTORS_URL, '_blank', 'noopener,noreferrer')
    }
    if (!copied) setFeedback(tr('已打开 Claude 连接器设置，请手动复制下方 MCP 地址后粘贴。'))
  }

  const launch = typeof bridge?.openConnector === 'function'
    ? <button type="button" className="arkme-external-ai-primary" disabled={isLaunching}
      onClick={() => { void openConnector() }}>{isLaunching ? tr('正在打开 WorkBuddy…') : tr('在 WorkBuddy 打开即我')} ↗</button>
    : shareLink(true)
  const launchFeedback = launchResult === undefined ? null : <div className={launchResult === 'unavailable' ? 'arkme-external-ai-error' : 'arkme-external-ai-feedback'} role="status">
    {launchResult === 'handed-off' ? tr('已请求打开 WorkBuddy，请在客户端继续。')
      : launchResult === 'share-page' ? tr('已打开分享页，请在网页中点击「在 WorkBuddy 打开」。')
      : <>{tr('暂时无法打开 WorkBuddy。')} {shareLink(false)}</>}
  </div>

  const currentWatchTarget = watchTargetForView(view)
  const waiting = currentWatchTarget !== undefined && waitingTargets.has(currentWatchTarget)
  const authorizationTimedOut = currentWatchTarget !== undefined && timedOutTarget === currentWatchTarget
  const bucket: ExternalAiBucket | undefined = view === 'platforms' || view === 'guide' ? undefined : view
  const grants = bucket === undefined ? [] : (page?.grants ?? []).filter(grant => externalAiGrantBucket(grant) === bucket)
    .sort((a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt))
  const title = view === 'platforms'
    ? tr('连接外部 AI')
    : view === 'guide'
      ? tr(isTest ? '连接 WorkBuddy · TEST' : '连接 WorkBuddy')
      : tr(bucketTitles[view])

  const defaultEnvMcpUrl = isTest ? 'https://jotmo-openapi.senguo.me/mcp' : TODAY_PROD_MCP_URL
  const confirmedMcpUrl = page?.manageUrl ? new URL('/mcp', page.manageUrl).href : undefined
  const todayEndpointState: 'loading' | 'prod' | 'non-prod' | 'unknown' = isTest
    ? 'non-prod'
    : confirmedMcpUrl === TODAY_PROD_MCP_URL
      ? 'prod'
      : confirmedMcpUrl !== undefined
        ? 'non-prod'
        : loading
          ? 'loading'
          : 'unknown'
  const canOneClickLocalClient = !isWebMode
  const canOneClickToday = canOneClickLocalClient
    && todayEndpointState === 'prod'
    && (!localTools?.codexMcpUrl || localTools.codexMcpUrl === TODAY_PROD_MCP_URL)
  const canOneClickCodex = canOneClickLocalClient
    && typeof externalBridge?.connectCodex === 'function'
    && localTools?.codexCli === true
    && confirmedMcpUrl !== undefined
    && (localTools.codexMcpUrl ? localTools.codexMcpUrl === confirmedMcpUrl : confirmedMcpUrl === defaultEnvMcpUrl)
  const lockNavigation = (!!confirm && busy) || decidingConsent || connectingLocal

  const renderLocalApiKeyConsent = (target: LocalApiKeyTarget) => {
    const label = target === 'claude-code' ? 'Claude Code' : target === 'antigravity' ? 'Antigravity' : 'Today AI'
    const configHint = target === 'claude-code'
      ? tr('同意后将生成独立专属连接密钥并自动写入本机 Claude Code 配置（仅当前用户可读），无需打开终端或重复登录，可随时在下方解除连接。')
      : target === 'antigravity'
        ? tr('同意后将生成独立专属连接密钥并自动写入 ~/.gemini/config/mcp_config.json（仅当前用户可读），无需打开终端或重复登录，可随时在下方解除连接。')
        : tr('同意后将生成独立专属连接密钥并自动复制到剪贴板，同时打开 Today「即我」凭据窗口（粘贴后点击连接即可）；可随时在下方解除连接。')
    return <div className="arkme-external-ai-consent" role="region" aria-label={tr('确认授权')}>
      <div className="arkme-external-ai-consent-account">
        <span>{tr('当前即我账号')}</span>
        <strong>{displayName}</strong>
      </div>
      <p className="arkme-external-ai-consent-title">
        {tr('允许 {name} 通过即我 MCP 使用你的账号能力', { name: label })}
      </p>
      <ul className="arkme-external-ai-consent-perms">
        <li>{tr('使用即我当前提供的全部公开 MCP 工具')}</li>
        <li>{tr('按你的账号权限读取数据，也可以执行创建、修改或删除等操作')}</li>
      </ul>
      <p className="arkme-external-ai-consent-hint">{configHint}</p>
      <div className="arkme-external-ai-actions">
        <button type="button" className="arkme-external-ai-primary" disabled={connectingLocal} onClick={() => { void approveLocalClientConnect() }}>
          {connectingLocal ? tr('正在完成授权…') : tr('同意授权')}
        </button>
        <button type="button" disabled={connectingLocal} onClick={denyLocalClientConnect}>
          {tr('拒绝')}
        </button>
      </div>
    </div>
  }

  return <dialog ref={dialog} className="arkme-account-dialog arkme-external-ai-dialog" data-view={view} aria-labelledby="arkme-external-ai-title"
    onCancel={event => { event.preventDefault(); if (!lockNavigation) handleClose() }}>
    <header>
      <div><h3 id="arkme-external-ai-title">{title}</h3>
        {view === 'platforms' && <p>{tr('当前即我账号')} · {displayName}</p>}
        {bucket !== undefined && (hasPendingRevoke(bucket)
          ? <p>{tr('待撤销密钥')} · {displayName}</p>
          : grants.length > 0
            ? <p>{bucket === 'today' ? tr('已生成专属密钥') : tr('已连接')} · {displayName}</p>
            : null)}
      </div>
      <button type="button" className="arkme-external-ai-close" aria-label={tr('关闭')} onClick={handleClose} disabled={lockNavigation}>×</button>
    </header>
    <div className="arkme-external-ai-body" aria-busy={busy}>
      {connectedNotice !== undefined && <p className="arkme-external-ai-connected-notice" role="status">
        <CheckCircle size={16} aria-hidden /> {externalAiConnectedLabel(connectedNotice)}
      </p>}
      {view === 'platforms' && <div className="arkme-external-ai-platforms">
        <div className="arkme-external-ai-row"><AppIcon icon={workbuddyIcon} />
          <div><strong>WorkBuddy</strong></div>
          {connected('workbuddy') && <small>{tr('已连接')}</small>}
          <button type="button" aria-label={connected('workbuddy') ? tr('管理 WorkBuddy') : tr('连接 WorkBuddy')} onClick={() => go(connected('workbuddy') ? 'workbuddy' : 'guide')}>
            {connected('workbuddy') ? tr('管理') : tr('连接')}
          </button>
        </div>
        <div className="arkme-external-ai-row"><AppIcon icon={codexIcon} />
          <div>
            <strong>Codex</strong>
            {canOneClickCodex && <span className="arkme-external-ai-sub">{tr('本机已安装 · 支持一键连接')}</span>}
          </div>
          {connected('codex') && <small>{tr('已连接')}</small>}
          <button type="button" aria-label={connected('codex') ? tr('管理 Codex') : tr('连接 Codex')} onClick={() => go('codex')}>
            {connected('codex') ? tr('管理') : tr('连接')}
          </button>
        </div>
        <div className="arkme-external-ai-row"><AppIcon icon={claudeIcon} />
          <div>
            <strong>Claude</strong>
            {canOneClickLocalClient && localTools?.claudeCodeCli && <span className="arkme-external-ai-sub">{tr('本机已安装 Claude Code · 支持一键连接')}</span>}
          </div>
          {hasPendingRevoke('claude') ? <small>{tr('待撤销密钥')}</small> : connected('claude') ? <small>{tr('已连接')}</small> : null}
          <button type="button" aria-label={connected('claude') || hasPendingRevoke('claude') ? tr('管理 Claude') : tr('连接 Claude')} onClick={() => go('claude')}>
            {connected('claude') || hasPendingRevoke('claude') ? tr('管理') : tr('连接')}
          </button>
        </div>
        <div className="arkme-external-ai-row"><AppIcon icon={antigravityIcon} />
          <div>
            <strong>{tr('Antigravity（反重力）')}</strong>
            {canOneClickLocalClient && localTools?.antigravityApp
              ? <span className="arkme-external-ai-sub">{tr('本机已安装 · 支持一键连接 MCP 与手机远程开工实况')}</span>
              : <span className="arkme-external-ai-sub">{tr('连接即我 MCP 工具，或开启手机发消息让这台电脑远程开工并查看对话上下文')}</span>}
          </div>
          {hasPendingRevoke('antigravity') ? <small>{tr('待撤销密钥')}</small> : agyRemoteStatus?.enabled ? <small>{tr('远程开工已开启')}</small> : connected('antigravity') ? <small>{tr('已连接')}</small> : null}
          <button type="button" aria-label={connected('antigravity') || agyRemoteStatus?.enabled || hasPendingRevoke('antigravity') ? tr('管理 Antigravity') : tr('连接 Antigravity')} onClick={() => go('antigravity')}>
            {connected('antigravity') || agyRemoteStatus?.enabled || hasPendingRevoke('antigravity') ? tr('管理') : tr('连接')}
          </button>
        </div>
        <div className="arkme-external-ai-row"><AppIcon icon={todayIcon} />
          <div>
            <strong>Today AI</strong>
            {canOneClickToday && localTools?.todayApp && <span className="arkme-external-ai-sub">{tr('本机已安装 · 支持一键连接')}</span>}
          </div>
          {hasPendingRevoke('today') ? <small>{tr('待撤销密钥')}</small> : connected('today') ? <small>{tr('已生成密钥')}</small> : null}
          <button type="button" aria-label={connected('today') || hasPendingRevoke('today') ? tr('管理 Today AI') : tr('连接 Today AI')} onClick={() => go('today')}>
            {connected('today') || hasPendingRevoke('today') ? tr('管理') : tr('连接')}
          </button>
        </div>
        <h4 className="arkme-external-ai-label">{tr('更多平台')}</h4>
        <div className="arkme-external-ai-row"><AppIcon icon={doubaoIcon} />
          <div><strong>{tr('豆包')}</strong></div>
          {connected('doubao') ? <button type="button" onClick={() => go('doubao')}>{tr('管理')}</button> : <small>{tr('待开放')}</small>}
        </div>
      </div>}

      {view === 'codex' && !confirm && <section className="arkme-external-ai-setup">
        {pendingConsent ? <div className="arkme-external-ai-consent" role="region" aria-label={tr('确认授权')}>
          <div className="arkme-external-ai-consent-account">
            <span>{tr('当前即我账号')}</span>
            <strong>{pendingConsent.details.nickname}</strong>
          </div>
          <p className="arkme-external-ai-consent-title">
            {tr('允许 {name} 通过即我 MCP 使用你的账号能力', { name: pendingConsent.details.clientName ?? 'Codex' })}
          </p>
          {!pendingConsent.details.clientVerified && <p className="arkme-external-ai-consent-notice">
            {tr('该客户端通过本机回环回调接入，请确认此次连接是由你本人主动发起。')}
          </p>}
          <ul className="arkme-external-ai-consent-perms">
            {pendingConsent.details.scope === 'mcp:full' ? <>
              <li>{tr('使用即我当前提供的全部公开 MCP 工具')}</li>
              <li>{tr('按你的账号权限读取数据，也可以执行创建、修改或删除等操作')}</li>
            </> : <>
              <li>{tr('查看录音列表')}</li>
              <li>{tr('读取录音转写')}</li>
            </>}
          </ul>
          <p className="arkme-external-ai-consent-hint">{tr('授权后无需重复登录，你可随时在下方解除连接。')}</p>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" disabled={decidingConsent} onClick={() => { void approveNativeConsent() }}>
              {decidingConsent ? tr('正在完成授权…') : tr('同意授权')}
            </button>
            <button type="button" disabled={decidingConsent} onClick={() => { void denyNativeConsent() }}>
              {tr('拒绝')}
            </button>
          </div>
        </div> : canOneClickCodex ? <>
          <p>{tr('检测到本机已安装 Codex CLI，可一键写入即我 MCP 配置并在当前即我窗口直接确认授权，无需打开终端或重复登录。')}</p>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" disabled={isLaunching} onClick={() => { void connectCodexOneClick() }}>
              {isLaunching ? tr('正在准备 Codex 授权…') : tr('一键连接 Codex')}
            </button>
          </div>
          <details><summary>{tr('手动命令方式')}</summary>
            <p>{tr('也可在终端运行以下命令添加并授权：')}</p>
            <code>{codexCommand}</code>
            <div className="arkme-external-ai-actions">
              <button type="button" onClick={() => {
                watchExternalAiAuthorization(accountScope, 'codex', page)
                void copy(codexCommand, '已复制 Codex 命令。')
              }}>{tr('复制命令')}</button>
            </div>
            <p>{tr('需要重新授权时，运行')} <kbd>codex mcp login jotmo</kbd>。</p>
          </details>
        </> : <>
          <p>{tr('在终端运行以下命令，Codex 会自动打开浏览器登录即我并同意授权（无需创建 API Key）。')}</p>
          <code>{codexCommand}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => {
              watchExternalAiAuthorization(accountScope, 'codex', page)
              void copy(codexCommand, '已复制 Codex 命令。')
            }}>{tr('复制命令')}</button>
          </div>
          <p>{tr('需要重新授权时，运行')} <kbd>codex mcp login jotmo</kbd>。</p>
        </>}
        {waiting && <p className="arkme-external-ai-feedback" role="status">{tr('等待 Codex 授权…')}</p>}
        {authorizationTimedOut && <p className="arkme-external-ai-feedback" role="status">
          {tr('暂未检测到新授权。请确认 Codex 使用同一环境和即我账号。')}
        </p>}
      </section>}

      {view === 'claude' && !confirm && <section className="arkme-external-ai-setup">
        <div className="arkme-external-ai-tabs" role="tablist" aria-label={tr('Claude 接入方式')}>
          <button type="button" role="tab" aria-selected={claudeMode === 'code'} onClick={() => {
            claudeModeTouched.current = true
            setClaudeMode('code')
            setPendingLocalConnect(undefined)
            setError('')
            setFeedback('')
          }}>
            Claude Code{localTools?.claudeCodeCli ? ` · ${tr('本机已安装')}` : ''}
          </button>
          <button type="button" role="tab" aria-selected={claudeMode === 'web'} onClick={() => {
            claudeModeTouched.current = true
            setClaudeMode('web')
            setPendingLocalConnect(undefined)
            setError('')
            setFeedback('')
          }}>
            {tr('网页 / 桌面端')}
          </button>
        </div>
        {claudeMode === 'code' ? <>
          {!canOneClickLocalClient ? <>
            <p>{tr('在终端运行以下命令添加，再在 Claude Code 中输入 /mcp 选择 jotmo 走浏览器授权：')}</p>
            <code>{claudeCodeCommand}</code>
            <div className="arkme-external-ai-actions">
              <button type="button" className="arkme-external-ai-primary" onClick={() => {
                watchExternalAiAuthorization(accountScope, 'claude', page)
                void copy(claudeCodeCommand, '已复制 Claude Code 命令。')
              }}>{tr('复制命令')}</button>
            </div>
          </> : pendingLocalConnect === 'claude-code' ? renderLocalApiKeyConsent('claude-code') : <>
            <p>{localTools?.claudeCodeCli
              ? tr('检测到本机已安装 Claude Code，可一键在当前即我窗口直接确认授权并写入配置，无需打开终端或重复登录。')
              : tr('可一键在当前即我窗口确认授权并写入 Claude Code 用户配置（~/.claude.json），无需打开终端或重复登录。')}</p>
            <div className="arkme-external-ai-actions">
              <button type="button" className="arkme-external-ai-primary" disabled={connectingLocal} onClick={() => requestLocalClientConsent('claude-code')}>
                {tr('一键连接 Claude Code')}
              </button>
            </div>
            <details><summary>{tr('手动 OAuth 命令方式')}</summary>
              <p>{tr('也可在终端运行以下命令添加，再在 Claude Code 中输入 /mcp 选择 jotmo 走浏览器授权：')}</p>
              <code>{claudeCodeCommand}</code>
              <div className="arkme-external-ai-actions">
                <button type="button" onClick={() => {
                  watchExternalAiAuthorization(accountScope, 'claude', page)
                  void copy(claudeCodeCommand, '已复制 Claude Code 命令。')
                }}>{tr('复制命令')}</button>
              </div>
            </details>
          </>}
        </> : <>
          <ol>
            <li>{tr('点击下方按钮复制地址并直达 Claude「连接器」设置，添加自定义连接器后粘贴地址。')}</li>
            <li>{tr('选择「立即登录」和「自动注册」，在即我页面同意授权即可自动完成连接。')}</li>
          </ol>
          <code>{mcpUrl}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => { void openClaudeWebConnectors() }}>
              {tr('复制地址并打开 Claude 设置')} ↗
            </button>
            <button type="button" onClick={() => {
              watchExternalAiAuthorization(accountScope, 'claude', page)
              void copy(mcpUrl, '已复制 MCP 地址。')
            }}>{tr('仅复制地址')}</button>
          </div>
        </>}
        {waiting && <p className="arkme-external-ai-feedback" role="status">{tr('等待 Claude 授权…')}</p>}
        {authorizationTimedOut && <p className="arkme-external-ai-feedback" role="status">
          {tr('暂未检测到新授权。请确认 Claude 使用同一环境和即我账号。')}
        </p>}
      </section>}

      {view === 'antigravity' && !confirm && <section className="arkme-external-ai-setup">
        {!canOneClickLocalClient ? <>
          <p>{tr('先在即我开发者控制台创建个人 API Key，再在 ~/.gemini/config/mcp_config.json 中添加以下配置并替换密钥：')}</p>
          <code>{antigravityMcpJson}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => { void copy(antigravityMcpJson, '已复制 Antigravity MCP 配置模板。') }}>{tr('复制 JSON 配置')}</button>
            <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
          </div>
        </> : pendingLocalConnect === 'antigravity' ? renderLocalApiKeyConsent('antigravity') : <>
          <p>{localTools?.antigravityApp
            ? tr('检测到本机已安装 Antigravity（反重力），可一键在当前即我窗口直接确认授权并写入全局 MCP 配置，无需打开终端或重复登录。')
            : tr('可一键在当前即我窗口确认授权并写入 Antigravity 全局配置（~/.gemini/config/mcp_config.json），Antigravity App、IDE 与 agy CLI 通用。')}</p>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" disabled={connectingLocal} onClick={() => requestLocalClientConsent('antigravity')}>
              {tr('一键连接即我 MCP')}
            </button>
          </div>
          <div className="arkme-external-ai-remote-card" role="region" aria-label={tr('手机远程开工与对话实况')}>
            <div className="arkme-external-ai-remote-head">
              <strong>{tr('手机远程开工与对话实况')}</strong>
              <span
                className="arkme-external-ai-remote-badge"
                data-online={agyRemoteStatus?.enabled && agyRemoteStatus.bridgeState === 'online' ? 'true' : undefined}
              >
                {agyRemoteStatus?.enabled
                  ? (agyRemoteStatus.bridgeState === 'online'
                    ? tr('在线待命')
                    : agyRemoteStatus.bridgeState === 'antigravity-not-running'
                      ? tr('待打开 Antigravity')
                      : agyRemoteStatus.bridgeState === 'connecting'
                        ? tr('连接网关中…')
                        : tr('需重连'))
                  : agyRemoteStatus === undefined && !loading && page === undefined
                    ? tr('状态未知')
                    : tr('未开启')}
              </span>
            </div>
            <p>{tr('无需建团队或写代码：开启后自动创建专属「Antigravity 开工」助手，手机即我随时发消息让这台电脑新建对话开工，点击回执深链直接进入对应对话查看实时上下文。')}</p>
            <ul className="arkme-external-ai-remote-facts">
              <li>
                {tr('执行电脑：{device}（{state}）', {
                  device: agyRemoteStatus?.deviceName ?? tr('当前电脑'),
                  state: agyRemoteStatus?.antigravityRunning
                    ? tr('Antigravity 运行中')
                    : agyRemoteStatus?.antigravityInstalled
                      ? tr('已安装，请打开 Antigravity.app')
                      : tr('未检测到 Antigravity.app'),
                })}
              </li>
              <li>{tr('隐私保护：仅同步通过即我派单新建的对话，默认仅你本人可见（owner_only）')}</li>
              {agyRemoteStatus?.bot && <li>{tr('专属开工入口：{name}', { name: agyRemoteStatus.bot.name })}</li>}
            </ul>
            {agyRemoteStatus?.lastError && <p className="arkme-external-ai-error" role="alert">{agyRemoteStatus.lastError}</p>}
            <div className="arkme-external-ai-actions">
              {agyRemoteStatus === undefined && !loading && page === undefined ? <>
                <button
                  type="button"
                  className="arkme-external-ai-remote-cta"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void refreshAntigravityRemoteStatus() }}
                >
                  {agyRemoteBusy === 'loading' ? tr('正在读取状态…') : tr('重新读取状态')}
                </button>
                <button
                  type="button"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void toggleAntigravityRemote(true) }}
                >
                  {agyRemoteBusy === 'toggling' ? tr('正在开启远程开工…') : tr('一键开启手机远程开工')}
                </button>
                <button
                  type="button"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void toggleAntigravityRemote(false) }}
                >
                  {agyRemoteBusy === 'toggling' ? tr('正在关闭…') : tr('关闭本机远程开工')}
                </button>
              </> : !agyRemoteStatus?.enabled ? (
                <button
                  type="button"
                  className="arkme-external-ai-remote-cta"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void toggleAntigravityRemote(true) }}
                >
                  {agyRemoteBusy === 'toggling' ? tr('正在开启远程开工…') : tr('一键开启手机远程开工')}
                </button>
              ) : <>
                {(agyRemoteStatus.bridgeState === 'kicked' || agyRemoteStatus.bridgeState === 'error') && (
                  <button
                    type="button"
                    className="arkme-external-ai-remote-cta"
                    disabled={agyRemoteBusy !== undefined}
                    onClick={() => { void toggleAntigravityRemote(true) }}
                  >
                    {agyRemoteBusy === 'toggling' ? tr('正在重新连接…') : tr('重新连接')}
                  </button>
                )}
                <button
                  type="button"
                  className={agyRemoteStatus.bridgeState === 'kicked' || agyRemoteStatus.bridgeState === 'error' ? undefined : 'arkme-external-ai-remote-cta'}
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void triggerAntigravityTestDispatch() }}
                >
                  {agyRemoteBusy === 'testing' ? tr('正在本机创建试跑对话…') : tr('试跑一次远程开工')}
                </button>
                {agyRemoteStatus.bot && (
                  <button
                    type="button"
                    disabled={agyRemoteBusy !== undefined}
                    onClick={() => {
                      arkmeUi.openBotConversation(agyRemoteStatus.bot!)
                      handleClose()
                    }}
                  >
                    {tr('打开开工助手对话')}
                  </button>
                )}
                {agyRemoteStatus.lastDeepLink && (
                  <button
                    type="button"
                    disabled={agyRemoteBusy !== undefined}
                    onClick={() => { openAntigravityLastDeepLink(agyRemoteStatus.lastDeepLink!) }}
                  >
                    {tr('查看最近开工对话上下文')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void refreshAntigravityRemoteStatus() }}
                >
                  {agyRemoteBusy === 'loading' ? tr('刷新中…') : tr('刷新状态')}
                </button>
                <button
                  type="button"
                  disabled={agyRemoteBusy !== undefined}
                  onClick={() => { void toggleAntigravityRemote(false) }}
                >
                  {agyRemoteBusy === 'toggling' ? tr('正在关闭…') : tr('关闭')}
                </button>
              </>}
            </div>
          </div>
          <details><summary>{tr('手动配置方式')}</summary>
            <p>{tr('先在即我开发者控制台创建个人 API Key，再在 ~/.gemini/config/mcp_config.json 中添加以下配置并替换密钥：')}</p>
            <code>{antigravityMcpJson}</code>
            <div className="arkme-external-ai-actions">
              <button type="button" onClick={() => { void copy(antigravityMcpJson, '已复制 Antigravity MCP 配置模板。') }}>{tr('复制 JSON 配置')}</button>
              <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
            </div>
          </details>
        </>}
      </section>}

      {view === 'today' && !confirm && <section className="arkme-external-ai-setup">
        {todayEndpointState === 'non-prod' ? <>
          <p>{isTest
            ? tr('Today 内置「即我」默认对接正式环境。如需连接 TEST 环境，请在 Today 的「添加自定义 MCP」中填写以下地址，并在开发者控制台创建个人 API Key：')
            : tr('Today 内置「即我」默认对接官方正式环境。当前为自定义开放平台环境，请在 Today 的「添加自定义 MCP」中填写以下 MCP 地址，并在开发者控制台创建个人 API Key：')}</p>
          <code>{mcpUrl}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => { void copy(mcpUrl, '已复制 MCP 地址。') }}>{tr('复制 MCP 地址')}</button>
            <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
            <a href={TODAY_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">{tr('下载 Today')} ↗</a>
          </div>
        </> : todayEndpointState === 'loading' ? <>
          <p>{tr('正在确认当前开放平台环境…')}</p>
        </> : !canOneClickToday ? <>
          <p>{tr('先在即我开发者控制台创建个人 API Key，再在 Today 的「连接应用 → 即我」中粘贴连接。')}</p>
          <div className="arkme-external-ai-actions">
            <a className="arkme-external-ai-primary" href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
            <a href={TODAY_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">{tr('下载 Today')} ↗</a>
          </div>
        </> : pendingLocalConnect === 'today' ? renderLocalApiKeyConsent('today') : <>
          <p>{localTools?.todayApp
            ? tr('检测到本机已安装 Today，可一键生成专属密钥、自动复制到剪贴板并直接打开 Today「即我」凭据窗口，粘贴即可完成连接。')
            : tr('可一键生成 Today AI 专属连接密钥并自动复制到剪贴板，打开 Today 进入「连接应用 → 即我」粘贴即可完成连接。')}</p>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" disabled={connectingLocal || isLaunching} onClick={() => requestLocalClientConsent('today')}>
              {grants.length > 0 ? tr('重新生成密钥并打开 Today') : tr('一键连接 Today AI')}
            </button>
            {grants.length > 0 && typeof externalBridge?.openTodayConnector === 'function' && <button type="button" disabled={connectingLocal || isLaunching} onClick={() => { void openTodayCredentialsWindow() }}>
              {isLaunching ? tr('正在打开 Today…') : tr('打开 Today 凭据窗口')} ↗
            </button>}
          </div>
          <details><summary>{tr('手动配置方式')}</summary>
            <p>{tr('也可在即我开发者控制台手动创建个人 API Key，并在 Today 的「连接应用 → 即我」中粘贴连接。')}</p>
            <div className="arkme-external-ai-actions">
              <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
              <a href={TODAY_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">{tr('下载 Today')} ↗</a>
            </div>
          </details>
        </>}
      </section>}

      {(view === 'guide' || view === 'workbuddy') && !confirm && <>
        {isTest ? <section className="arkme-external-ai-setup">
          <p>{tr('在 WorkBuddy 的「MCP 服务管理」中添加此 TEST 地址，并使用当前即我 TEST 账号授权。')}</p>
          <code>{mcpUrl}</code>
          <div className="arkme-external-ai-actions">
            <button type="button" className="arkme-external-ai-primary" onClick={() => {
              watchWorkBuddyAuthorization(accountScope, page)
              void copy(mcpUrl, '已复制 TEST MCP 地址。')
            }}>{tr('复制 TEST MCP 地址')}</button>
          </div>
        </section> : <>
          {view === 'guide' && <p>{tr('在 WorkBuddy 的即我连接器中完成添加和授权。点击连接后通常需等待 3~5 秒弹出即我授权页，请勿重复点击。')}</p>}
          <div className="arkme-external-ai-actions">{launch}</div>
          {!authorizationTimedOut && (!waiting || launchResult === 'share-page') && launchFeedback}
        </>}
        {waiting && <p className="arkme-external-ai-feedback" role="status">{tr('等待 WorkBuddy 授权…')}</p>}
        {authorizationTimedOut && <p className="arkme-external-ai-feedback" role="status">
          {tr('暂未检测到新授权。请确认 WorkBuddy 使用同一环境和即我账号。')}
        </p>}
        {!isTest && view === 'guide' && <details><summary>{tr('打不开 WorkBuddy？')}</summary>
          <p>{tr('可以在 WorkBuddy 的「连接器」中手动搜索即我。')}</p>
          <a href="https://www.codebuddy.cn/downloads/" target="_blank" rel="noopener noreferrer">{tr('下载 WorkBuddy')} ↗</a>
        </details>}
      </>}

      {bucket !== undefined && (confirm ? <section className="arkme-external-ai-setup">
        <p>{tr('解除后，该应用通过这份授权发起的新调用会立即失效。')}</p>
        <div className="arkme-external-ai-actions">
          <button type="button" className="arkme-external-ai-primary" disabled={busy} onClick={() => { void revoke(confirm) }}>{tr('确认解除连接')}</button>
          <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>{tr('取消')}</button>
        </div>
      </section> : grants.length > 0 ? <section className="arkme-external-ai-grants" aria-label={tr('授权记录')}>
        <button type="button" className="arkme-external-ai-grant-toggle" aria-expanded={showGrants} aria-controls="arkme-external-ai-grant-list"
          onClick={() => setShowGrants(visible => !visible)}>
          <span className="arkme-external-ai-grant-summary">
            <span className="arkme-external-ai-grant-heading">
              <strong>{tr('授权记录')}</strong>
              <small>{grants.length}{page?.next ? '+' : ''}</small>
            </span>
            {!page?.next && <span className="arkme-external-ai-grant-date">
              {tr('最近授权于 {time}', { time: formatArkmeDateTime(new Date(grants[0]!.approvedAt), arkmeIntlLocale(), {
                month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
              }) })}
            </span>}
          </span>
          <CaretDown size={14} className="arkme-external-ai-grant-caret" aria-hidden />
        </button>
        <div id="arkme-external-ai-grant-list" hidden={!showGrants}>
          {showGrants && grants.map(grant => {
            const label = grantBadgeLabel(grant)
            return <div className="arkme-external-ai-row" key={grant.id}
              data-workbuddy-grant-target={grant.id === workBuddyGrantId ? '' : undefined}>
              <div className="arkme-external-ai-grant-meta">
                {label && <small className="arkme-external-ai-grant-client">{label}</small>}
                <time dateTime={grant.approvedAt}>{formatArkmeDateTime(new Date(grant.approvedAt), arkmeIntlLocale())}</time>
              </div>
              <button type="button" disabled={busy} onClick={() => setConfirm(grant)}>{tr('解除连接')}</button>
            </div>
          })}
        </div>
      </section> : view === 'workbuddy' || view === 'doubao' ? <p>{tr('当前没有这项授权。')}</p> : null)}
      {page?.apiKeyLoadFailed && <div className="arkme-external-ai-error" role="alert">
        <p>{tr('本机专属连接密钥状态暂时无法读取，部分已连接记录可能未完整显示，请稍后重新打开弹窗刷新。')}</p>
        <div className="arkme-external-ai-actions">
          <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
        </div>
      </div>}
      {(() => {
        const activePendingRevokes = (page?.pendingRevokes ?? []).filter(item =>
          (bucket === 'claude' && item.target === 'claude-code')
          || (bucket === 'antigravity' && item.target === 'antigravity')
          || (bucket === 'today' && item.target === 'today'))
        if (activePendingRevokes.length === 0) return null
        return <div className="arkme-external-ai-error" role="alert">
          <p>{tr('存在尚未确认撤销的专属连接密钥，请立即重试撤销或前往开发者控制台手动删除。')}</p>
          {activePendingRevokes.map(item => <div className="arkme-external-ai-actions" key={item.id}>
            <button type="button" disabled={busy} onClick={() => { void retryPendingRevoke(item.id) }}>
              {tr('重试撤销密钥')}
            </button>
            <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
          </div>)}
        </div>
      })()}
      {(() => {
        // Drive local-cleanup retry strictly from authoritative page.pendingLocalCleanups so a successful auto-reconcile
        // always clears stale retry prompts instead of re-triggering 403 ownership errors.
        const activeRetry = bucket === 'claude'
          ? page?.pendingLocalCleanups?.find(item => item.target === 'claude-code')
          : bucket === 'antigravity'
            ? page?.pendingLocalCleanups?.find(item => item.target === 'antigravity')
            : undefined
        if (!activeRetry) return null
        return <div className="arkme-external-ai-error" role="alert">
          <p>{tr('服务端授权已立即失效，但未能自动清理本机配置文件中的 jotmo 条目，请重试清理或手动移除。')}</p>
          <div className="arkme-external-ai-actions">
            <button type="button" disabled={busy} onClick={() => { void retryLocalCleanup(activeRetry.id) }}>
              {tr('重试清理本地配置')}
            </button>
          </div>
        </div>
      })()}
      {error && (showConsoleRecoveryLink ? <div className="arkme-external-ai-error" role="alert">
        <p>{error}</p>
        <div className="arkme-external-ai-actions">
          <a href={consoleUrl} target="_blank" rel="noopener noreferrer">{tr('打开开发者控制台')} ↗</a>
        </div>
      </div> : <p className="arkme-external-ai-error" role="alert">{error}</p>)}
      {feedback && <p className="arkme-external-ai-feedback" role="status">{feedback}</p>}
    </div>
    {(view !== 'platforms' || page?.next) && <footer>
      {view !== 'platforms' && <button type="button" disabled={lockNavigation} onClick={() => go('platforms')}>‹ {tr('返回平台列表')}</button>}
      <span />
      {page?.next && (view === 'platforms' || showGrants) && <button type="button" disabled={busy || decidingConsent || connectingLocal} onClick={() => { void load(page.next) }}>{tr('加载更多')}</button>}
    </footer>}
  </dialog>
}
