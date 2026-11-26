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

interface ActiveWatcher {
  accountScope: string
  target: ExternalAiWatchTarget
  signal: AbortSignal
  stop(): void
}

const watchers = new Map<string, ActiveWatcher>()
const pollInterval = 2_500
const maxBackoffInterval = 30_000

const connectedLabel: Record<ExternalAiWatchTarget, string> = {
  workbuddy: 'WorkBuddy 已连接',
  codex: 'Codex 已连接',
  claude: 'Claude 已连接',
  antigravity: 'Antigravity 已连接',
}

function watchKey(accountScope: string, target: ExternalAiWatchTarget): string {
  return `${accountScope}:${target}`
}

export function externalAiConnectedLabel(target: ExternalAiWatchTarget = 'workbuddy'): string {
  return tr(connectedLabel[target])
}

export function workBuddyAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status === 'authenticated') return `${auth.environment}:${auth.userId}`
}

export function isWatchingExternalAiAuthorization(accountScope: string, target?: ExternalAiWatchTarget): boolean {
  if (target !== undefined) {
    const entry = watchers.get(watchKey(accountScope, target))
    return entry !== undefined && !entry.signal.aborted
  }
  for (const entry of watchers.values()) {
    if (entry.accountScope === accountScope && !entry.signal.aborted) return true
  }
  return false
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
  if (!error || typeof error !== 'object') return undefined
  const record = error as { retryAfterMillis?: unknown; status?: unknown; httpStatus?: unknown; code?: unknown }
  if (typeof record.retryAfterMillis === 'number' && Number.isFinite(record.retryAfterMillis) && record.retryAfterMillis > 0) {
    return Math.min(maxBackoffInterval, Math.max(pollInterval, record.retryAfterMillis))
  }
  if (record.status === 429 || record.httpStatus === 429 || record.code === 'external-ai-rate-limited') {
    return 10_000
  }
  return undefined
}

/** The wait belongs to the connection attempt, so closing settings does not cancel it. */
export function watchExternalAiAuthorization(
  accountScope: string,
  target: ExternalAiWatchTarget,
  baseline?: ExternalAiGrantPage,
): void {
  const key = watchKey(accountScope, target)
  const existingWatcher = watchers.get(key)
  if (existingWatcher && !existingWatcher.signal.aborted) return

  // Stop watchers belonging to a different account scope while preserving concurrent targets for the same account.
  for (const [entryKey, entry] of watchers) {
    if (entry.accountScope !== accountScope) {
      entry.stop()
      watchers.delete(entryKey)
    }
  }

  const controller = new AbortController()
  const started = Date.now()
  const existing = new Set(baseline?.grants.filter(grant => grant.credentialKind !== 'api-key').map(grant => grant.id))
  let polling = false
  let lastPollAt = -Infinity
  let nextDelayMs = pollInterval
  let after: string | undefined
  const cursors = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = setTimeout(() => {
    stop()
    publish({ state: 'idle', accountScope, target })
  }, 90_000)

  function stop() {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(timeout)
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
    unsubscribe()
    if (watchers.get(key)?.signal === controller.signal) watchers.delete(key)
  }

  async function check() {
    if (polling || controller.signal.aborted) return
    const now = Date.now()
    if (now - lastPollAt < nextDelayMs) return
    lastPollAt = now
    clearTimeout(timer)
    polling = true
    let scheduleDelay = pollInterval
    try {
      // Poll OAuth grants only to avoid doubling shared OpenAPI control-plane rate limits and prevent API keys
      // from falsely matching a pending web/OAuth authorization attempt.
      const page = await readExternalAiGrants(accountScope, controller.signal, after, true)
      if (controller.signal.aborted) return
      nextDelayMs = pollInterval
      const grant = page.grants.find(item => item.credentialKind !== 'api-key'
        && externalAiGrantBucket(item) === target
        && !existing.has(item.id)
        && Date.parse(item.approvedAt) >= started - 2_000)
      if (grant !== undefined) {
        const wasForeground = window.arkmeDesktopNotifications?.isWindowForeground?.()
          ?? (document.visibilityState === 'visible' && document.hasFocus())
        stop()
        const focusApp = typeof window !== 'undefined' ? window.arkmeExternalAi?.focusApp : undefined
        let broughtToFront = false
        if (!wasForeground && typeof focusApp === 'function') {
          broughtToFront = true
          void focusApp().catch(() => undefined)
        }
        if (!wasForeground) {
          void arkmeDesktopNotifications.showWorkBuddyConnected(
            { accountScope, grantId: grant.id },
            externalAiConnectedLabel(target), tr('点击查看授权记录'),
          ).then(shown => {
            if (!shown) console.info(`dsh-arkme: ${target} desktop notification unavailable`)
          })
        }
        publish({ state: 'connected', accountScope, target, grant, page, foreground: wasForeground || broughtToFront })
        return
      }
      after = page.next && !cursors.has(page.next) ? page.next : undefined
      if (after) cursors.add(after)
      else cursors.clear()
    } catch (error) {
      const backoff = errorRetryDelayMs(error)
      if (backoff !== undefined) {
        nextDelayMs = backoff
        scheduleDelay = backoff
      }
    } finally {
      polling = false
      if (!controller.signal.aborted) timer = setTimeout(() => { void check() }, scheduleDelay)
    }
  }

  const onReturn = () => {
    if (document.visibilityState === 'visible') void check()
  }
  const unsubscribe = arkmeAuthStore.subscribe(() => {
    if (workBuddyAccountScope() !== accountScope) stop()
  })
  watchers.set(key, { accountScope, target, signal: controller.signal, stop })
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  publish({ state: 'pending', accountScope, target })
  timer = setTimeout(() => { void check() }, pollInterval)
}

export function watchWorkBuddyAuthorization(accountScope: string, baseline?: ExternalAiGrantPage): void {
  watchExternalAiAuthorization(accountScope, 'workbuddy', baseline)
}

export function stopWatchingWorkBuddyAuthorization(accountScope?: string, target?: ExternalAiWatchTarget): void {
  if (accountScope !== undefined && target !== undefined) {
    watchers.get(watchKey(accountScope, target))?.stop()
    return
  }
  for (const entry of [...watchers.values()]) {
    if (accountScope === undefined || entry.accountScope === accountScope) {
      entry.stop()
    }
  }
}

function publish(status: WorkBuddyAuthorizationStatus) {
  window.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_STATUS, { detail: status }))
}
