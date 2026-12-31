// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import { arkmeAuthStore } from './auth-store.js'
import { arkmeUi } from './ui-controller.js'

export type ArkmeMailRoute =
  | 'home'
  | 'detail'
  | 'compose'
  | 'reply'
  | 'reply_all'
  | 'forward'
  | 'settings'
  | 'team-settings'

export interface ArkmeMailLaunchParams {
  route: ArkmeMailRoute
  mail_uid?: string
  to?: string
  context_token?: string
  team_ref?: string
}

/** @deprecated Window lifecycle is now owned by the unified Desktop MiniApp window pipeline (`miniapp-window.ts`). */
export interface ArkmeMailPanelSnapshot {
  open: boolean
  launchParams: ArkmeMailLaunchParams
  openSeq: number
}

const ALLOWED_ROUTES = new Set<string>([
  'home',
  'detail',
  'compose',
  'reply',
  'reply_all',
  'forward',
  'settings',
  'team-settings',
])

export function sanitizeArkmeMailLaunchParams(input: Partial<ArkmeMailLaunchParams>): ArkmeMailLaunchParams {
  const route = input.route && ALLOWED_ROUTES.has(input.route) ? input.route : 'home'
  const out: ArkmeMailLaunchParams = { route }
  for (const key of ['mail_uid', 'to', 'context_token', 'team_ref'] as const) {
    const val = typeof input[key] === 'string' ? input[key]!.trim() : ''
    if (val && val.length <= 512) out[key] = val
  }
  return out
}

class ArkmeMailMiniAppController {
  private snapshot: ArkmeMailPanelSnapshot = {
    open: false,
    launchParams: { route: 'home' },
    openSeq: 0,
  }
  private readonly listeners = new Set<() => void>()

  /** @deprecated Mail opens in the unified Desktop MiniApp window; snapshot.open is always false. */
  getSnapshot = (): ArkmeMailPanelSnapshot => this.snapshot

  /** @deprecated Mail opens in the unified Desktop MiniApp window; kept only for legacy test compatibility. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Opens the official Arkme Mail System MiniApp (`system_slug="mail"`) through the unified
   * Desktop MiniApp independent window pipeline (`arkmeUi.openMiniApp`), keeping one singleton
   * window per account and hot-delivering `launch.params` when already open.
   */
  open(params: Partial<ArkmeMailLaunchParams> = { route: 'home' }): void {
    const sanitized = sanitizeArkmeMailLaunchParams(params)
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth && auth.status !== 'authenticated') {
      arkmeUi.openWebLoginDialog()
      return
    }
    const accountKey = auth?.status === 'authenticated' && auth.userId !== undefined
      ? `${auth.environment}:${String(auth.userId)}`
      : undefined
    this.snapshot = {
      open: false,
      launchParams: sanitized,
      openSeq: this.snapshot.openSeq + 1,
    }
    arkmeUi.openMiniApp({
      systemSlug: 'mail',
      singleInstance: true,
      launchSource: 'mail_miniapp',
      launchParams: { ...sanitized },
      ...(accountKey ? { accountKey } : {}),
    })
    this.emit()
  }

  /** @deprecated Window close is owned by the independent MiniApp BrowserWindow / PlayerModal. */
  close(): void {
    if (!this.snapshot.open) return
    this.snapshot = {
      ...this.snapshot,
      open: false,
    }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const arkmeMailMiniApp = new ArkmeMailMiniAppController()
