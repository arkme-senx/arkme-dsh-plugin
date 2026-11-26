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

let active: { accountScope: string; target: ExternalAiWatchTarget; signal: AbortSignal; stop(): void } | undefined
const pollInterval = 2_500

const connectedLabel: Record<ExternalAiWatchTarget, string> = {
  workbuddy: 'WorkBuddy 已连接',
  codex: 'Codex 已连接',
  claude: 'Claude 已连接',
  antigravity: 'Antigravity 已连接',
}

export function externalAiConnectedLabel(target: ExternalAiWatchTarget = 'workbuddy'): string {
  return tr(connectedLabel[target])
}

export function workBuddyAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status === 'authenticated') return `${auth.environment}:${auth.userId}`
}

export function isWatchingExternalAiAuthorization(accountScope: string, target?: ExternalAiWatchTarget): boolean {
  return active?.accountScope === accountScope
    && (target === undefined || active.target === target)
    && !active.signal.aborted
}

export function isWatchingWorkBuddyAuthorization(accountScope: string): boolean {
  return isWatchingExternalAiAuthorization(accountScope, 'workbuddy')
}

export function readExternalAiGrants(accountScope: string, signal: AbortSignal, after?: string) {
  return callArkme<ExternalAiGrantPage>('external-ai.grants.list', {
    expectedAccountScope: accountScope, ...(after ? { after } : {}),
  }, signal)
}

/** The wait belongs to the connection attempt, so closing settings does not cancel it. */
export function watchExternalAiAuthorization(
  accountScope: string,
  target: ExternalAiWatchTarget,
  baseline?: ExternalAiGrantPage,
): void {
  if (active?.accountScope === accountScope && active.target === target) return
  active?.stop()

  const controller = new AbortController()
  const started = Date.now()
  const existing = new Set(baseline?.grants.map(grant => grant.id))
  let polling = false
  let lastPollAt = -Infinity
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
    if (active?.signal === controller.signal) active = undefined
  }

  async function check() {
    if (polling || controller.signal.aborted) return
    const now = Date.now()
    if (now - lastPollAt < pollInterval) return
    lastPollAt = now
    clearTimeout(timer)
    polling = true
    try {
      const page = await readExternalAiGrants(accountScope, controller.signal, after)
      if (controller.signal.aborted) return
      const grant = page.grants.find(item => externalAiGrantBucket(item) === target && !existing.has(item.id)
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
    } catch {
      // Transient errors are retried until the connection attempt expires.
    } finally {
      polling = false
      if (!controller.signal.aborted) timer = setTimeout(() => { void check() }, pollInterval)
    }
  }

  const onReturn = () => {
    if (document.visibilityState === 'visible') void check()
  }
  const unsubscribe = arkmeAuthStore.subscribe(() => {
    if (workBuddyAccountScope() !== accountScope) stop()
  })
  active = { accountScope, target, signal: controller.signal, stop }
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  publish({ state: 'pending', accountScope, target })
  timer = setTimeout(() => { void check() }, pollInterval)
}

export function watchWorkBuddyAuthorization(accountScope: string, baseline?: ExternalAiGrantPage): void {
  watchExternalAiAuthorization(accountScope, 'workbuddy', baseline)
}

export function stopWatchingWorkBuddyAuthorization(): void {
  active?.stop()
}

function publish(status: WorkBuddyAuthorizationStatus) {
  window.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_STATUS, { detail: status }))
}
