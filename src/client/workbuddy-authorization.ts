import type { ExternalAiGrant, ExternalAiGrantPage } from '../external-ai.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeDesktopNotifications } from './desktop-notification-runtime.js'
import { tr } from './locale.js'

export const WORKBUDDY_AUTHORIZATION_STATUS = 'arkme:workbuddy-authorization-status'
export const WORKBUDDY_AUTHORIZATION_OPEN = 'arkme:workbuddy-authorization-open'

export interface WorkBuddyGrantTarget { accountScope: string; grantId: string }

export type WorkBuddyAuthorizationStatus = { accountScope: string } & (
  | { state: 'pending' | 'idle' }
  | { state: 'connected'; grant: ExternalAiGrant; page: ExternalAiGrantPage; foreground: boolean }
)

let active: { accountScope: string; signal: AbortSignal; stop(): void } | undefined
const pollInterval = 2_500

export function workBuddyAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status === 'authenticated') return `${auth.environment}:${auth.userId}`
}

export function isWatchingWorkBuddyAuthorization(accountScope: string): boolean {
  return active?.accountScope === accountScope && !active.signal.aborted
}

export function readExternalAiGrants(accountScope: string, signal: AbortSignal, after?: string) {
  return callArkme<ExternalAiGrantPage>('external-ai.grants.list', {
    expectedAccountScope: accountScope, ...(after ? { after } : {}),
  }, signal)
}

/** The wait belongs to the connection attempt, so closing settings does not cancel it. */
export function watchWorkBuddyAuthorization(accountScope: string, baseline?: ExternalAiGrantPage): void {
  if (active?.accountScope === accountScope) return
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
    publish({ state: 'idle', accountScope })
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
      const grant = page.grants.find(item => item.platform === 'workbuddy' && !existing.has(item.id)
        && Date.parse(item.approvedAt) >= started - 2_000)
      if (grant !== undefined) {
        const foreground = window.arkmeDesktopNotifications?.isWindowForeground?.()
          ?? (document.visibilityState === 'visible' && document.hasFocus())
        stop()
        if (!foreground) {
          void arkmeDesktopNotifications.showWorkBuddyConnected(
            { accountScope, grantId: grant.id },
            tr('WorkBuddy 已连接'), tr('点击查看授权记录'),
          ).then(shown => {
            if (!shown) console.info('dsh-arkme: WorkBuddy desktop notification unavailable')
          })
        }
        publish({ state: 'connected', accountScope, grant, page, foreground })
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
  active = { accountScope, signal: controller.signal, stop }
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  publish({ state: 'pending', accountScope })
  timer = setTimeout(() => { void check() }, pollInterval)
}

export function stopWatchingWorkBuddyAuthorization(): void {
  active?.stop()
}

function publish(status: WorkBuddyAuthorizationStatus) {
  window.dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_STATUS, { detail: status }))
}
