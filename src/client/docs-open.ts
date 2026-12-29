// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import { docsReturnPathFromInput, type ArkmeDocsOpenInput, type ArkmeDocsOpenResult } from '../docs-contract.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { getDesktopDshEngineState } from './desktop-engine-store.js'
import { arkmeDocsBrowserPref } from './docs-browser-pref.js'
import { tr } from './locale.js'

export interface ArkmeDocsMiniAppBridge {
  readonly version: number
  open(target: {
    accountKey: string
    startUrl: string
    returnPath?: string
    title?: string
  }): Promise<{ ok: boolean; reused?: boolean }>
  close(): Promise<{ ok: boolean }>
  onOpenInBrowser(listener: (value: { accountKey?: string | null; path: string }) => void): () => void
}

export function getArkmeDocsMiniAppBridge(): ArkmeDocsMiniAppBridge | undefined {
  if (typeof window === 'undefined') return undefined
  const bridge = (window as unknown as { arkmeDocsMiniApp?: ArkmeDocsMiniAppBridge }).arkmeDocsMiniApp
  return bridge && bridge.version === 1 && typeof bridge.open === 'function' ? bridge : undefined
}

function currentAuthenticatedAccountKey(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}

export interface OpenDocsTargetOptions {
  onError?: (error: Error) => void
  /** Force opening directly in the external system browser (e.g. from the Docs MiniApp `···` menu). */
  forceExternalBrowser?: boolean
  /** Optional initial window title when opening inside the Desktop Docs MiniApp window. */
  title?: string
  /** Optional cancellation signal propagated through docs.open and checked before opening window/browser. */
  signal?: AbortSignal
  /** Optional expected account key (`env:userId`) re-verified before opening to prevent cross-account race. */
  expectedAccountKey?: string
}

/**
 * Open Jotmo Docs:
 * - On Desktop with `window.arkmeDocsMiniApp` (v1) and default preference: opens in the dedicated
 *   first-party online Docs MiniApp singleton `WebContentsView` window with loopback SSO.
 * - When `forceExternalBrowser` is true, user enabled "始终在系统浏览器中打开即我文档", or on older shells:
 *   opens in the external system browser via Desktop loopback SSO handoff.
 * - In `webMode`: opens in a pre-opened browser tab to preserve transient user activation.
 */
export async function openDocsTarget(
  input: ArkmeDocsOpenInput = {},
  options: OpenDocsTargetOptions = {},
): Promise<ArkmeDocsOpenResult | null> {
  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const inWebMode = typeof window !== 'undefined' && getDesktopDshEngineState().runtimeMode === 'web'
  const accountKey = currentAuthenticatedAccountKey()
  if (options.expectedAccountKey && accountKey !== options.expectedAccountKey) {
    throw new Error(tr('账号已切换或已退出，请重新登录后再打开即我文档'))
  }
  const docsMiniAppBridge = inWebMode ? undefined : getArkmeDocsMiniAppBridge()
  const shouldOpenInMiniAppWindow =
    docsMiniAppBridge !== undefined
    && accountKey !== undefined
    && options.forceExternalBrowser !== true
    && !arkmeDocsBrowserPref.alwaysOpenInBrowser(accountKey)

  if (shouldOpenInMiniAppWindow) {
    try {
      const result = options.signal === undefined
        ? await callArkme<ArkmeDocsOpenResult>('docs.open', { ...input, openInBrowser: false } as Record<string, unknown>)
        : await callArkme<ArkmeDocsOpenResult>(
            'docs.open',
            { ...input, openInBrowser: false } as Record<string, unknown>,
            options.signal,
          )
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      if (currentAuthenticatedAccountKey() !== accountKey) {
        throw new Error(tr('账号已切换或已退出，请重新登录后再打开即我文档'))
      }
      if (!result.url) {
        throw new Error(tr('无法获取即我文档地址，请重试'))
      }
      const openRes = await docsMiniAppBridge.open({
        accountKey,
        startUrl: result.url,
        returnPath: docsReturnPathFromInput(input),
        ...(options.title ? { title: options.title } : {}),
      })
      if (options.signal?.aborted) {
        void docsMiniAppBridge.close().catch(() => undefined)
        throw new DOMException('Aborted', 'AbortError')
      }
      if (!openRes || openRes.ok !== true) {
        throw new Error(tr('打开即我文档窗口未完成，请重试'))
      }
      return { ...result, openedInBrowser: false }
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        throw caught
      }
      const err = caught instanceof Error ? caught : new Error(tr('打开即我文档失败，请重试'))
      if (options.onError) {
        options.onError(err)
        return null
      }
      throw err
    }
  }

  // Do NOT pass 'noopener,noreferrer' here: Chromium returns null on 'noopener' even when a window opens,
  // making handle reuse impossible and leaving orphan about:blank tabs. Detach opener explicitly instead.
  const preOpenedWindow = inWebMode ? window.open('about:blank', '_blank') : null
  if (preOpenedWindow) {
    try {
      preOpenedWindow.opener = null
    } catch {
      // ignore cross-origin/readonly opener guards
    }
  }

  try {
    const result = options.signal === undefined
      ? await callArkme<ArkmeDocsOpenResult>('docs.open', input as Record<string, unknown>)
      : await callArkme<ArkmeDocsOpenResult>('docs.open', input as Record<string, unknown>, options.signal)
    if (options.signal?.aborted) {
      if (preOpenedWindow && !preOpenedWindow.closed) preOpenedWindow.close()
      throw new DOMException('Aborted', 'AbortError')
    }
    if (options.expectedAccountKey && currentAuthenticatedAccountKey() !== options.expectedAccountKey) {
      if (preOpenedWindow && !preOpenedWindow.closed) preOpenedWindow.close()
      throw new Error(tr('账号已切换或已退出，请重新登录后再打开即我文档'))
    }
    if (!result.openedInBrowser && result.url && typeof window !== 'undefined') {
      if (preOpenedWindow && !preOpenedWindow.closed) {
        try {
          preOpenedWindow.opener = null
        } catch {
          // ignore
        }
        preOpenedWindow.location.replace(result.url)
      } else {
        const opened = window.open(result.url, '_blank')
        if (!opened) {
          throw new Error(tr('浏览器拦截了新标签页打开，请允许弹窗后重试'))
        }
        try {
          opened.opener = null
        } catch {
          // ignore
        }
      }
    } else if (preOpenedWindow && !preOpenedWindow.closed) {
      preOpenedWindow.close()
    }
    return result
  } catch (caught) {
    if (preOpenedWindow && !preOpenedWindow.closed) {
      preOpenedWindow.close()
    }
    const err = caught instanceof Error ? caught : new Error(tr('打开即我文档失败，请重试'))
    if (options.onError) {
      options.onError(err)
      return null
    }
    throw err
  }
}
