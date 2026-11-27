import { externalAiGrantBucket, type ExternalAiBucket, type ExternalAiGrant, type ExternalAiGrantPage } from '../external-ai.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeDesktopNotifications } from './desktop-notification-runtime.js'
import { tr } from './locale.js'

export const WORKBUDDY_AUTHORIZATION_STATUS = 'arkme:workbuddy-authorization-status'
export const WORKBUDDY_AUTHORIZATION_OPEN = 'arkme:workbuddy-authorization-open'

export type ExternalAiWatchTarget = Exclude<ExternalAiBucket, 'doubao'>
export interface WorkBuddyGrantTarget { accountScope: string; grantId: string }

export type WorkBuddyAuthorizationStatus = { accountScope: string; target?: ExternalAiWatchTarget } & (
  | { state: 'pending' | 'idle' }
  | { state: 'connected'; grant: ExternalAiGrant; page: ExternalAiGrantPage; foreground: boolean }
)

interface WatchedTargetEntry {
  target: ExternalAiWatchTarget
  started: number
  existing: Set<string>
  timeout: ReturnType<typeof setTimeout>
}

interface AccountOAuthPoller {
  accountScope: string
  controller: AbortController
  targets: Map<ExternalAiWatchTarget, WatchedTargetEntry>
  polling: boolean
  lastPollAt: number
  backoffUntil: number
  after: string | undefined
  cursors: Set<string>
  timer: ReturnType<typeof setTimeout> | undefined
  onReturn: () => void
  unsubscribe: () => void
  schedule(delayMs: number): void
  check(): Promise<void>
  removeTarget(target: ExternalAiWatchTarget, emitIdle?: boolean): void
  stopAll(): void
}

const pollers = new Map<string, AccountOAuthPoller>()
const pollInterval = 2_500
const maxBackoffInterval = 120_000

const connectedLabel: Record<ExternalAiWatchTarget, string> = {
  workbuddy: 'WorkBuddy 已连接',
  codex: 'Codex 已连接',
  claude: 'Claude 已连接',
  antigravity: 'Antigravity 已连接',
  today: 'Today AI 已连接',
}

export function extractArkmeErrorMeta(error: unknown): {
  code: string
  retryAfterMillis?: number
  status?: number
} {
  if (!error || typeof error !== 'object') return { code: '' }
  const record = error as {
    body?: { code?: unknown; retryAfterMillis?: unknown; upstreamStatus?: unknown }
    code?: unknown
    retryAfterMillis?: unknown
    status?: unknown
    httpStatus?: unknown
  }
  const body = record.body && typeof record.body === 'object' ? record.body : undefined
  const code = typeof body?.code === 'string'
    ? body.code
    : typeof record.code === 'string' ? record.code : ''
  const rawRetry = typeof body?.retryAfterMillis === 'number'
    ? body.retryAfterMillis
    : typeof record.retryAfterMillis === 'number' ? record.retryAfterMillis : undefined
  const rawStatus = typeof body?.upstreamStatus === 'number'
    ? body.upstreamStatus
    : typeof record.status === 'number'
      ? record.status
      : typeof record.httpStatus === 'number' ? record.httpStatus : undefined
  return {
    code,
    ...(rawRetry !== undefined && Number.isFinite(rawRetry) && rawRetry > 0 ? { retryAfterMillis: rawRetry } : {}),
    ...(rawStatus !== undefined && Number.isFinite(rawStatus) ? { status: rawStatus } : {}),
  }
}

export function externalAiConnectedLabel(target: ExternalAiWatchTarget = 'workbuddy'): string {
  return tr(connectedLabel[target])
}

export function workBuddyAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status === 'authenticated') return `${auth.environment}:${auth.userId}`
}

export function isWatchingExternalAiAuthorization(accountScope: string, target?: ExternalAiWatchTarget): boolean {
  const poller = pollers.get(accountScope)
  if (!poller || poller.controller.signal.aborted) return false
  if (target !== undefined) return poller.targets.has(target)
  return poller.targets.size > 0
}

export function isWatchingWorkBuddyAuthorization(accountScope: string): boolean {
  return isWatchingExternalAiAuthorization(accountScope, 'workbuddy')
}

export function readExternalAiGrants(
  accountScope: string,
  signal: AbortSignal,
  after?: string,
  oauthOnly?: boolean,
) {
  return callArkme<ExternalAiGrantPage>('external-ai.grants.list', {
    expectedAccountScope: accountScope,
    ...(after ? { after } : {}),
    ...(oauthOnly ? { oauthOnly: true } : {}),
  }, signal)
}

function errorRetryDelayMs(error: unknown): number | undefined {
  const meta = extractArkmeErrorMeta(error)
  if (meta.retryAfterMillis !== undefined) {
    return Math.min(maxBackoffInterval, Math.max(pollInterval, meta.retryAfterMillis))
  }
  if (meta.status === 429 || meta.code === 'external-ai-rate-limited') {
    return 60_000
  }
  return undefined
}

function getOrCreateAccountPoller(accountScope: string): AccountOAuthPoller {
  const existing = pollers.get(accountScope)
  if (existing && !existing.controller.signal.aborted) return existing

  // Stop pollers belonging to any different account scope.
  for (const [scope, entry] of [...pollers]) {
    if (scope !== accountScope) {
      entry.stopAll()
    }
  }

  const controller = new AbortController()
  const poller: AccountOAuthPoller = {
    accountScope,
    controller,
    targets: new Map(),
    polling: false,
    lastPollAt: -Infinity,
    backoffUntil: 0,
    after: undefined,
    cursors: new Set(),
    timer: undefined,
    onReturn: () => {
      if (document.visibilityState === 'visible') void poller.check()
    },
    unsubscribe: () => {},
    schedule(delayMs: number) {
      if (controller.signal.aborted || poller.targets.size === 0) return
      clearTimeout(poller.timer)
      poller.timer = setTimeout(() => { void poller.check() }, Math.max(0, delayMs))
    },
    removeTarget(target: ExternalAiWatchTarget, emitIdle = false) {
      const entry = poller.targets.get(target)
      if (!entry) return
      clearTimeout(entry.timeout)
      poller.targets.delete(target)
      if (poller.targets.size === 0) {
        poller.stopAll()
      }
      if (emitIdle) {
        publish({ state: 'idle', accountScope, target })
      }
    },
    stopAll() {
      controller.abort()
      clearTimeout(poller.timer)
      poller.timer = undefined
      for (const entry of poller.targets.values()) {
        clearTimeout(entry.timeout)
      }
      poller.targets.clear()
      window.removeEventListener('focus', poller.onReturn)
      document.removeEventListener('visibilitychange', poller.onReturn)
      poller.unsubscribe()
      if (pollers.get(accountScope) === poller) pollers.delete(accountScope)
    },
    async check() {
      if (poller.polling || controller.signal.aborted || poller.targets.size === 0) return
      const now = Date.now()
      if (now < poller.backoffUntil) {
        poller.schedule(poller.backoffUntil - now)
        return
      }
      if (now - poller.lastPollAt < pollInterval) return
      poller.lastPollAt = now
      clearTimeout(poller.timer)
      poller.timer = undefined
      poller.polling = true
      let scheduleDelay = pollInterval
      try {
        // Share ONE OAuth-only poll loop per account across all watched targets so concurrent targets never
        // multiply OpenAPI control-plane traffic or let API keys satisfy OAuth watches.
        const page = await readExternalAiGrants(accountScope, controller.signal, poller.after, true)
        if (controller.signal.aborted) return
        poller.backoffUntil = 0

        const matched: Array<{ target: ExternalAiWatchTarget; grant: ExternalAiGrant }> = []
        for (const entry of poller.targets.values()) {
          const grant = page.grants.find(item => item.credentialKind !== 'api-key'
            && externalAiGrantBucket(item) === entry.target
            && !entry.existing.has(item.id)
            && Date.parse(item.approvedAt) >= entry.started - 2_000)
          if (grant !== undefined) {
            matched.push({ target: entry.target, grant })
          }
        }

        if (matched.length > 0) {
          const wasForeground = window.arkmeDesktopNotifications?.isWindowForeground?.()
            ?? (document.visibilityState === 'visible' && document.hasFocus())
          const focusApp = typeof window !== 'undefined' ? window.arkmeExternalAi?.focusApp : undefined
          let broughtToFront = false
          if (!wasForeground && typeof focusApp === 'function') {
            broughtToFront = true
            void focusApp().catch(() => undefined)
          }
          for (const { target, grant } of matched) {
            poller.removeTarget(target, false)
            if (!wasForeground) {
              void arkmeDesktopNotifications.showWorkBuddyConnected(
                { accountScope, grantId: grant.id },
                externalAiConnectedLabel(target), tr('点击查看授权记录'),
              ).then(shown => {
                if (!shown) console.info(`dsh-arkme: ${target} desktop notification unavailable`)
              })
            }
            publish({ state: 'connected', accountScope, target, grant, page, foreground: wasForeground || broughtToFront })
          }
          if (poller.targets.size === 0 || controller.signal.aborted) return
        }

        poller.after = page.next && !poller.cursors.has(page.next) ? page.next : undefined
        if (poller.after) poller.cursors.add(poller.after)
        else poller.cursors.clear()
      } catch (error) {
        const backoff = errorRetryDelayMs(error)
        if (backoff !== undefined) {
          poller.backoffUntil = Date.now() + backoff
          scheduleDelay = backoff
        } else {
          // On ordinary transient network errors, never stall: resume at pollInterval (or remaining backoff).
          scheduleDelay = Math.max(pollInterval, poller.backoffUntil - Date.now())
        }
      } finally {
        poller.polling = false
        if (!controller.signal.aborted && poller.targets.size > 0) {
          poller.schedule(scheduleDelay)
        }
      }
    },
  }

  poller.unsubscribe = arkmeAuthStore.subscribe(() => {
    if (workBuddyAccountScope() !== accountScope) poller.stopAll()
  })
  pollers.set(accountScope, poller)
  window.addEventListener('focus', poller.onReturn)
  document.addEventListener('visibilitychange', poller.onReturn)
  return poller
}

/** The wait belongs to the connection attempt, so closing settings does not cancel it. */
export function watchExternalAiAuthorization(
  accountScope: string,
  target: ExternalAiWatchTarget,
  baseline?: ExternalAiGrantPage,
): void {
  const poller = getOrCreateAccountPoller(accountScope)
  if (poller.targets.has(target)) return

  const started = Date.now()
  const existing = new Set(baseline?.grants.filter(grant => grant.credentialKind !== 'api-key').map(grant => grant.id))
  const timeout = setTimeout(() => {
    poller.removeTarget(target, true)
  }, 90_000)

  const wasEmpty = poller.targets.size === 0
  poller.targets.set(target, { target, started, existing, timeout })
  publish({ state: 'pending', accountScope, target })
  if (wasEmpty) {
    poller.schedule(pollInterval)
  }
}

export function watchWorkBuddyAuthorization(accountScope: string, baseline?: ExternalAiGrantPage): void {
  watchExternalAiAuthorization(accountScope, 'workbuddy', baseline)
}

export function stopWatchingWorkBuddyAuthorization(accountScope?: string, target?: ExternalAiWatchTarget): void {
  if (accountScope !== undefined && target !== undefined) {
    pollers.get(accountScope)?.removeTarget(target, false)
    return
  }
  for (const [scope, poller] of [...pollers]) {
    if (accountScope === undefined || scope === accountScope) {
      poller.stopAll()
    }
  }
}

function publish(status: WorkBuddyAuthorizationStatus) {
  window.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_STATUS, { detail: status }))
}
