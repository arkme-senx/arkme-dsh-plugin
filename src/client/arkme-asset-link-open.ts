// PARITY_SPEC: docs/feature-parity/arko-asset-link-preview.md (跨端对齐必读：桌面端产物链接点击拦截、请求代次与账号围栏)
import { parseArkmeAssetLink, type ArkmeAssetLinkReference, type ArkmeResolvedAssetLink } from '../arkme-asset-link.js'
import { ArkmeClientError, callArkme } from './api.js'
import { closeAttachmentPreviewSource } from './attachment-preview-window.js'
import { arkmeAuthStore } from './auth-store.js'
import { isPlainPrimaryLinkClick, type MiniAppDeepLinkClickEvent } from './miniapp-deeplink-open.js'

export type ArkmeAssetLinkViewState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'loading'
      readonly requestId: number
      readonly accountKey: string
      readonly href: string
      readonly title: string
      readonly anchorId?: string
    }
  | {
      readonly status: 'ready'
      readonly requestId: number
      readonly accountKey: string
      readonly href: string
      readonly title: string
      readonly resolved: ArkmeResolvedAssetLink
      readonly anchorId?: string
    }
  | {
      readonly status: 'error'
      readonly requestId: number
      readonly accountKey: string
      readonly href: string
      readonly title: string
      readonly message: string
      readonly retryable: boolean
      readonly anchorId?: string
      readonly forwardContextRef?: string
    }

export type ArkmeAssetLinkStandaloneOpener = (resolved: ArkmeResolvedAssetLink, accountKey: string) => boolean
export type ArkmeAssetLinkResolverFn = (
  params: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<ArkmeResolvedAssetLink>

const IDLE_STATE: ArkmeAssetLinkViewState = { status: 'idle' }

function currentAuthenticatedAccountKey(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (!auth || auth.status !== 'authenticated' || auth.userId === undefined) return undefined
  return `${auth.environment}:${String(auth.userId)}`
}

export function resolveArkmeAssetLinkForCurrentAccount(
  rawUrl: string,
  label?: string,
): { readonly ref: ArkmeAssetLinkReference; readonly accountKey: string } | undefined {
  const accountKey = currentAuthenticatedAccountKey()
  if (!accountKey) return undefined
  const ref = parseArkmeAssetLink(rawUrl, label)
  if (!ref) return undefined
  return { ref, accountKey }
}

function isInsideMessageSelectionMode(event: Pick<MiniAppDeepLinkClickEvent, 'currentTarget' | 'target'>): boolean {
  const candidates = [event.currentTarget, event.target]
  for (const candidate of candidates) {
    if (
      candidate !== null
      && candidate !== undefined
      && typeof candidate === 'object'
      && 'closest' in candidate
      && typeof (candidate as Element).closest === 'function'
      && (candidate as Element).closest('[data-arkme-message-selecting="true"]') !== null
    ) {
      return true
    }
  }
  return false
}

function readClosestForwardContextRef(
  event: Pick<MiniAppDeepLinkClickEvent, 'currentTarget' | 'target'>,
): string | undefined {
  for (const candidate of [event.currentTarget, event.target]) {
    if (
      candidate !== null
      && candidate !== undefined
      && typeof candidate === 'object'
      && 'closest' in candidate
      && typeof (candidate as Element).closest === 'function'
    ) {
      const host = (candidate as Element).closest('[data-arkme-asset-forward-context-ref]')
      const ref = host?.getAttribute('data-arkme-asset-forward-context-ref')?.trim()
      if (ref) return ref
    }
  }
  return undefined
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true
  return error instanceof Error && error.name === 'AbortError'
}

function extractAssetLinkError(error: unknown): { message: string; retryable: boolean } {
  if (error instanceof ArkmeClientError) {
    return {
      message: error.body.message || '文件打开失败，请稍后重试',
      retryable: error.body.retryable,
    }
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return { message: error.message.trim(), retryable: true }
  }
  return { message: '文件打开失败，请稍后重试', retryable: true }
}

let state: ArkmeAssetLinkViewState = IDLE_STATE
const listeners = new Set<() => void>()
let requestSeq = 0
let activeController: AbortController | undefined
let authWatcherUnsubscribe: (() => void) | undefined
let lastWatchedAccountKey: string | undefined
let mountedHostCount = 0
const standaloneOpeners: ArkmeAssetLinkStandaloneOpener[] = []

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function setState(next: ArkmeAssetLinkViewState): void {
  if (state === next) return
  state = next
  emit()
}

function ensureAuthWatcher(): void {
  if (authWatcherUnsubscribe !== undefined) return
  lastWatchedAccountKey = currentAuthenticatedAccountKey()
  authWatcherUnsubscribe = arkmeAuthStore.subscribe(() => {
    const nextAccountKey = currentAuthenticatedAccountKey()
    if (nextAccountKey === lastWatchedAccountKey) return
    lastWatchedAccountKey = nextAccountKey
    requestSeq += 1
    activeController?.abort()
    activeController = undefined
    closeAttachmentPreviewSource('asset-link')
    setState(IDLE_STATE)
  })
}

export const arkmeAssetLinkStore = {
  getSnapshot(): ArkmeAssetLinkViewState {
    return state
  },
  subscribe(listener: () => void): () => void {
    ensureAuthWatcher()
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export function registerArkmeAssetLinkHost(standaloneOpener?: ArkmeAssetLinkStandaloneOpener): () => void {
  ensureAuthWatcher()
  mountedHostCount += 1
  if (standaloneOpener !== undefined) standaloneOpeners.push(standaloneOpener)
  let released = false
  return () => {
    if (released) return
    released = true
    mountedHostCount = Math.max(0, mountedHostCount - 1)
    if (standaloneOpener !== undefined) {
      const idx = standaloneOpeners.lastIndexOf(standaloneOpener)
      if (idx >= 0) standaloneOpeners.splice(idx, 1)
    }
  }
}

export function hasMountedArkmeAssetLinkHost(): boolean {
  return mountedHostCount > 0
}

export function closeArkmeAssetLinkOverlay(): void {
  requestSeq += 1
  activeController?.abort()
  activeController = undefined
  setState(IDLE_STATE)
}

export async function openArkmeAssetLink(
  href: string,
  label?: string,
  options?: {
    readonly anchorId?: string
    readonly forwardContextRef?: string
    readonly resolve?: ArkmeAssetLinkResolverFn
    readonly standaloneOpener?: ArkmeAssetLinkStandaloneOpener
  },
): Promise<boolean> {
  ensureAuthWatcher()
  const resolvedTarget = resolveArkmeAssetLinkForCurrentAccount(href, label)
  if (!resolvedTarget) return false

  const { ref, accountKey } = resolvedTarget
  lastWatchedAccountKey = accountKey
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  const myRequestId = ++requestSeq

  setState({
    status: 'loading',
    requestId: myRequestId,
    accountKey,
    href: ref.rawUrl,
    title: ref.title,
    ...(options?.anchorId === undefined ? {} : { anchorId: options.anchorId }),
  })

  const resolveFn: ArkmeAssetLinkResolverFn = options?.resolve
    ?? ((params, signal) => callArkme<ArkmeResolvedAssetLink>('files.asset.resolve', params, signal))

  try {
    const resolved = await resolveFn({
      url: ref.rawUrl,
      ...(options?.forwardContextRef === undefined ? {} : { forwardContextRef: options.forwardContextRef }),
      ...(ref.fileNameHint === undefined && ref.title !== '' ? { fileNameHint: ref.title } : {}),
      ...(ref.mimeHint === undefined ? {} : { mimeHint: ref.mimeHint }),
    }, controller.signal)
    if (controller.signal.aborted || requestSeq !== myRequestId || currentAuthenticatedAccountKey() !== accountKey) {
      return false
    }
    if (activeController === controller) activeController = undefined

    const opener = options?.standaloneOpener ?? standaloneOpeners[standaloneOpeners.length - 1]
    if (opener !== undefined) {
      try {
        if (opener(resolved, accountKey)) {
          setState(IDLE_STATE)
          return true
        }
      } catch {
        // Fall back to the in-window modal overlay when standalone preview cannot open.
      }
    }

    setState({
      status: 'ready',
      requestId: myRequestId,
      accountKey,
      href: ref.rawUrl,
      title: resolved.block.fileName || ref.title,
      resolved,
      ...(options?.anchorId === undefined ? {} : { anchorId: options.anchorId }),
    })
    return true
  } catch (error) {
    if (activeController === controller) activeController = undefined
    if (controller.signal.aborted || isAbortError(error) || requestSeq !== myRequestId || currentAuthenticatedAccountKey() !== accountKey) {
      return false
    }
    const { message, retryable } = extractAssetLinkError(error)
    setState({
      status: 'error',
      requestId: myRequestId,
      accountKey,
      href: ref.rawUrl,
      title: ref.title,
      message,
      retryable,
      ...(options?.anchorId === undefined ? {} : { anchorId: options.anchorId }),
      ...(options?.forwardContextRef === undefined ? {} : { forwardContextRef: options.forwardContextRef }),
    })
    return false
  }
}

export function retryArkmeAssetLinkOpen(): void {
  if (state.status !== 'error') return
  const { href, title, anchorId, forwardContextRef } = state
  void openArkmeAssetLink(href, title, {
    ...(anchorId === undefined ? {} : { anchorId }),
    ...(forwardContextRef === undefined ? {} : { forwardContextRef }),
  })
}

/**
 * Intercepts plain primary clicks on `#arkme_asset=` / `/asset/v1.` links to re-sign
 * via the authenticated Host owner and preview in-app. Preserves Cmd/Ctrl/Shift/Alt
 * modifier clicks, right-click copy, message multi-select mode, and unauthenticated views.
 */
export function tryInterceptArkmeAssetLinkClick(
  href: string,
  event: MiniAppDeepLinkClickEvent,
  label?: string,
  anchorId?: string,
): boolean {
  if (event.defaultPrevented) return false
  if (!isPlainPrimaryLinkClick(event)) return false
  if (isInsideMessageSelectionMode(event)) return false
  const resolved = resolveArkmeAssetLinkForCurrentAccount(href, label)
  if (!resolved) return false
  const forwardContextRef = readClosestForwardContextRef(event)
  event.preventDefault()
  event.stopPropagation()
  void openArkmeAssetLink(href, label, {
    ...(anchorId === undefined ? {} : { anchorId }),
    ...(forwardContextRef === undefined ? {} : { forwardContextRef }),
  })
  return true
}

/** Test-only reset to ensure clean module state across isolated suites. */
export function resetArkmeAssetLinkStateForTests(): void {
  requestSeq += 1
  activeController?.abort()
  activeController = undefined
  authWatcherUnsubscribe?.()
  authWatcherUnsubscribe = undefined
  lastWatchedAccountKey = undefined
  mountedHostCount = 0
  standaloneOpeners.length = 0
  state = IDLE_STATE
  listeners.clear()
}
