// PARITY_SPEC: docs/feature-parity/im-unified-email.md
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

  getSnapshot = (): ArkmeMailPanelSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  open(params: Partial<ArkmeMailLaunchParams> = { route: 'home' }): void {
    this.snapshot = {
      open: true,
      launchParams: sanitizeArkmeMailLaunchParams(params),
      openSeq: this.snapshot.openSeq + 1,
    }
    this.emit()
  }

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
