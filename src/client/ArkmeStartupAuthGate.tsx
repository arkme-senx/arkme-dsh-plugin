import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ArkmeAuthSnapshot } from '../types.js'
import { ArkmeAuthChecking, useArkmeAuthFlow, type ArkmeAuthFlowController } from './arkme-auth-flow.js'
import { ArkmeLogin } from './ArkmeLogin.js'
import { arkmeTheme } from './arkme-theme.js'
import {
  ARKME_LOGIN_LOCALE_NAMESPACE, defaultArkmeLoginTranslate, type ArkmeLoginTranslate,
} from './arkme-login-locales.js'

declare global {
  interface Window {
    readonly arkmeDesktop?: Readonly<{
      startupAuthGate?: boolean
      notifyHarnessReady?: () => void
    }>
  }
}

export type ArkmeStartupGateScreen = 'checking' | 'login' | 'error' | 'authenticated'

interface DesktopCapabilityScope {
  arkmeDesktop?: { startupAuthGate?: boolean }
  __ARKME_WEB_MODE__?: boolean
}

interface InertableElement {
  inert: boolean
  parentElement: InertableElement | null
  readonly children: ArrayLike<unknown>
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  removeAttribute(name: string): void
  setAttribute(name: string, value: string): void
}

const styles: Record<string, CSSProperties> = {
  gate: {
    position: 'absolute', inset: 0, zIndex: 1000, width: '100%', height: '100%', minWidth: 0,
    overflow: 'auto', display: 'flex', background: arkmeTheme.base, color: arkmeTheme.text, pointerEvents: 'auto',
  },
  center: { width: '100%', minHeight: '100%', display: 'grid', placeItems: 'center', padding: 24 },
  errorCard: {
    width: 'min(420px, 100%)', boxSizing: 'border-box', border: `1px solid ${arkmeTheme.border}`, borderRadius: 24,
    padding: '32px 28px', background: arkmeTheme.layer2, boxShadow: arkmeTheme.shadow, textAlign: 'center',
  },
  errorTitle: { margin: 0, color: arkmeTheme.text, fontSize: 22, lineHeight: '30px', fontWeight: 600 },
  errorText: { margin: '14px 0 0', color: arkmeTheme.secondary, fontSize: 14, lineHeight: '22px', wordBreak: 'break-word' },
  retry: {
    height: 42, marginTop: 24, border: 0, borderRadius: 12, padding: '0 22px', background: arkmeTheme.accent,
    color: arkmeTheme.foreground, cursor: 'pointer', font: 'inherit', fontSize: 14, fontWeight: 600,
  },
}

export function startupAuthGateEnabled(
  scope: DesktopCapabilityScope = typeof window === 'undefined' ? {} : window,
): boolean {
  return scope.arkmeDesktop?.startupAuthGate === true || scope.__ARKME_WEB_MODE__ === true
}

export function startupAuthGateScreen(
  auth: ArkmeAuthSnapshot | undefined,
  error: string,
  loginRequested = false,
): ArkmeStartupGateScreen {
  if (auth?.status === 'authenticated') return 'authenticated'
  if (loginRequested) return 'login'
  if (auth === undefined) return error === '' ? 'checking' : 'error'
  return 'login'
}

export function enterStartupLogin(
  login: Pick<ArkmeAuthFlowController['loginProps'], 'mode' | 'onModeChange' | 'onWechatLogin'>,
  requestLogin: () => void,
): void {
  requestLogin()
  login.onModeChange(login.mode)
  if (login.mode === 'wechat') login.onWechatLogin()
}

/** Close any Host-owned modal before its AppFrame branch becomes inert. */
export function syncAuthGateHostDialogs(
  wasActive: boolean,
  screen: ArkmeStartupGateScreen,
  eventTarget: Pick<Document, 'dispatchEvent'>,
): boolean {
  const active = screen !== 'authenticated'
  if (active && !wasActive) {
    eventTarget.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }))
  }
  return active
}

/** Make AppFrame content inaccessible while preserving every pre-existing attribute for cleanup. */
export function inertArkmeAppFrameSiblings(overlayLayer: InertableElement): () => void {
  const frame = overlayLayer.parentElement
  if (frame === null) return () => undefined
  const snapshots = (Array.from(frame.children) as InertableElement[])
    .filter(element => element !== overlayLayer)
    .map(element => ({
      element,
      inert: element.inert,
      hadAriaHidden: element.hasAttribute('aria-hidden'),
      ariaHidden: element.getAttribute('aria-hidden'),
    }))
  for (const snapshot of snapshots) {
    snapshot.element.inert = true
    snapshot.element.setAttribute('aria-hidden', 'true')
  }
  return () => {
    for (const snapshot of snapshots) {
      snapshot.element.inert = snapshot.inert
      if (snapshot.hadAriaHidden) snapshot.element.setAttribute('aria-hidden', snapshot.ariaHidden ?? '')
      else snapshot.element.removeAttribute('aria-hidden')
    }
  }
}

export function ArkmeStartupAuthGateView({
  screen,
  error,
  busy,
  onRetry,
  onLogin = onRetry,
  flow,
  t = defaultArkmeLoginTranslate,
  checkingFallback,
}: {
  screen: ArkmeStartupGateScreen
  error: string
  busy: boolean
  onRetry(): void
  onLogin?(): void
  flow?: ArkmeAuthFlowController
  t?: ArkmeLoginTranslate
  checkingFallback?: ReactNode
}) {
  if (screen === 'authenticated') return null
  if (screen === 'login' && flow !== undefined) return <ArkmeLogin {...flow.loginProps} />
  if (screen === 'error') {
    return <div style={styles.center}>
      <section style={styles.errorCard} role="alert">
        <h1 style={styles.errorTitle}>{t('gate.error.title')}</h1>
        <p style={styles.errorText}>{error}</p>
        <button type="button" style={styles.retry} disabled={busy} onClick={onLogin}>
          {t('gate.go.login')}
        </button>
      </section>
    </div>
  }
  if (checkingFallback !== undefined) return <>{checkingFallback}</>
  return <ArkmeAuthChecking
    error=""
    busy={busy}
    onRetry={onRetry}
    t={t}
    statusText={t('gate.checking')}
  />
}

export type ArkmeStartupAuthGateProps = PropsLocale<typeof ARKME_LOGIN_LOCALE_NAMESPACE> & {
  checkingFallback?: ReactNode
}

export function ArkmeStartupAuthGate({ t, checkingFallback }: ArkmeStartupAuthGateProps) {
  const flow = useArkmeAuthFlow({}, t)
  const [loginRequested, setLoginRequested] = useState(false)
  const screen = startupAuthGateScreen(flow.auth, flow.error, loginRequested)
  const rootRef = useRef<HTMLDivElement>(null)
  const gateActiveRef = useRef(false)

  useLayoutEffect(() => {
    gateActiveRef.current = syncAuthGateHostDialogs(gateActiveRef.current, screen, document)
    if (screen === 'authenticated') return
    const root = rootRef.current
    if (root === null) return
    const overlayLayer = root.closest<HTMLElement>('[data-shell-overlay]')
    if (overlayLayer === null) return
    const restore = inertArkmeAppFrameSiblings(overlayLayer)
    root.focus({ preventScroll: true })
    return restore
  }, [screen])

  if (screen === 'authenticated') return null
  return <div
    ref={rootRef}
    data-arkme-notification-blocking-overlay="true"
    style={styles.gate}
    role="dialog"
    aria-modal="true"
    aria-label={t('gate.dialog')}
    tabIndex={-1}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
    }}
  >
    <ArkmeStartupAuthGateView
      screen={screen}
      error={flow.error}
      busy={flow.busy}
      onRetry={flow.retry}
      onLogin={() => { enterStartupLogin(flow.loginProps, () => { setLoginRequested(true) }) }}
      flow={flow}
      t={t}
      {...(checkingFallback === undefined ? {} : { checkingFallback })}
    />
  </div>
}
