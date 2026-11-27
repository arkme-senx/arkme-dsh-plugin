import { openEmbeddedDshSession } from './DeepSeekHarnessSurface.js'
import { HARNESS_ATTACHMENT_DRAFT_KEY, type HarnessDraftWindow } from './harness-attachment-draft.js'
import { HARNESS_NATIVE_OPEN, type NativeSessionRequest } from './harness-native-navigation.js'
import { startEmbeddedHarnessSession } from './harness-new-session.js'

export interface HarnessHomeHandoffOptions {
  accountId: number
  accountScope: string
  text: string
  files?: readonly File[]
  signal?: AbortSignal
  onActivateHarness(): void
  onProgress?(status: string): void
}

export function findActiveHarnessSurface(
  accountId: number | undefined,
  accountScope: string | undefined,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): HTMLElement | undefined {
  if (accountId === undefined || !doc || typeof doc.querySelectorAll !== 'function') return undefined
  return [...doc.querySelectorAll<HTMLElement>('[data-arkme-owned="deepseek-harness-surface"]:not([data-arkme-active="false"])')]
    .find(element => element.getAttribute('data-arkme-account-id') === String(accountId)
      && (accountScope === undefined || element.getAttribute('data-arkme-account-scope') === accountScope))
}

export function isLocalHarnessReady(
  accountId: number | undefined,
  accountScope: string | undefined,
  doc: Document = document,
): boolean {
  const surface = findActiveHarnessSurface(accountId, accountScope, doc)
  if (!surface) return false
  const feedback = surface.getAttribute('data-arkme-boot-feedback')
  return feedback === null || feedback === ''
}

function trySubmitHarnessComposer(frame: HTMLIFrameElement | null): boolean {
  const native = frame?.contentDocument
  if (!native) return false
  const sendButton = native.querySelector<HTMLButtonElement>(
    '[data-composer-card] button[type="submit"]:not(:disabled), [data-composer-card] button[aria-label*="发送"]:not(:disabled), [data-composer-card] button[aria-label*="Send" i]:not(:disabled)',
  )
  if (sendButton) {
    sendButton.click()
    return true
  }
  const input = native.querySelector<HTMLElement>(
    '[data-composer-card] textarea:not(:disabled), [data-composer-card] [contenteditable="true"][role="textbox"]',
  )
  if (input) {
    input.focus({ preventScroll: true })
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    return true
  }
  return false
}

function scheduleHarnessAutoSubmit(frame: HTMLIFrameElement | null, doc: Document): void {
  const win = doc.defaultView
  if (!win || !frame) return
  let attempts = 0
  const maxAttempts = 20
  const tick = () => {
    attempts += 1
    if (trySubmitHarnessComposer(frame) || attempts >= maxAttempts) return
    win.setTimeout(tick, 60)
  }
  win.requestAnimationFrame(() => { win.setTimeout(tick, 40) })
}

/**
 * Hands off a prompt (and optional files) typed in the Arko Home composer
 * directly into a fresh local DSH session using the existing draft bridge.
 */
export async function handoffPromptToLocalHarness(
  options: HarnessHomeHandoffOptions,
  doc: Document = document,
): Promise<{ sessionId?: string }> {
  const surface = findActiveHarnessSurface(options.accountId, options.accountScope, doc)
  const frame = surface?.querySelector<HTMLIFrameElement>('iframe') ?? null
  const bridge = (frame?.contentWindow as HarnessDraftWindow | null)?.[HARNESS_ATTACHMENT_DRAFT_KEY]
  const trimmed = options.text.trim()
  const files = options.files ?? []

  if (bridge !== undefined) {
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const prepared = await bridge.prepare({
      operationId: `arko-home:${crypto.randomUUID()}`,
      files,
      ...(trimmed !== '' ? { text: trimmed } : {}),
      signal,
      ...(options.onProgress === undefined ? {} : { progress: options.onProgress }),
    })
    options.onActivateHarness()
    if (trimmed !== '' || files.length > 0) scheduleHarnessAutoSubmit(frame, doc)
    return { sessionId: prepared.sessionId }
  }

  startEmbeddedHarnessSession(options.onActivateHarness, doc)
  return {}
}

export function openLocalHarnessSessionFromArko(
  sessionId: string | undefined,
  onActivateHarness: () => void,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
  accountId?: number,
  accountScope?: string,
): void {
  if (doc && typeof doc.dispatchEvent === 'function' && doc.defaultView?.CustomEvent) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent(HARNESS_NATIVE_OPEN, {
        detail: {
          runtimeRef: '',
          sessionRef: sessionId?.trim() ?? '',
          accountId: accountId === undefined ? '' : String(accountId),
          accountScope: accountScope ?? '',
        } satisfies NativeSessionRequest,
      }))
    } catch { /* ignore */ }
  }
  if (sessionId !== undefined && sessionId.trim() !== '') {
    try {
      openEmbeddedDshSession(sessionId)
      onActivateHarness()
      return
    } catch {
      // Fall through to simply revealing Harness if the session bridge is still booting.
    }
  }
  onActivateHarness()
}

export function openAccountHarnessSessionFromArko(
  target: { runtimeRef?: string; sessionRef?: string; local?: boolean },
  accountId: number | undefined,
  accountScope: string | undefined,
  onActivateHarness: () => void,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): void {
  const sessionRef = target.sessionRef?.trim() ?? ''
  const runtimeRef = target.local || !target.runtimeRef ? '' : target.runtimeRef.trim()
  if (runtimeRef === '') {
    openLocalHarnessSessionFromArko(sessionRef || undefined, onActivateHarness, doc, accountId, accountScope)
    return
  }
  if (doc && sessionRef !== '' && typeof doc.dispatchEvent === 'function' && doc.defaultView?.CustomEvent) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent(HARNESS_NATIVE_OPEN, {
        detail: {
          runtimeRef,
          sessionRef,
          accountId: accountId === undefined ? '' : String(accountId),
          accountScope: accountScope ?? '',
        } satisfies NativeSessionRequest,
      }))
    } catch {
      // Fallback to revealing Harness directly.
    }
  }
  onActivateHarness()
}

export function startNewLocalHarnessSessionFromArko(
  onActivateHarness: () => void,
  doc: Document = document,
): void {
  if (typeof doc.dispatchEvent === 'function' && doc.defaultView?.CustomEvent) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent(HARNESS_NATIVE_OPEN, {
        detail: {
          runtimeRef: '',
          sessionRef: '',
          accountId: '',
          accountScope: '',
        } satisfies NativeSessionRequest,
      }))
    } catch { /* ignore */ }
  }
  try {
    startEmbeddedHarnessSession(onActivateHarness, doc)
  } catch {
    onActivateHarness()
  }
}
