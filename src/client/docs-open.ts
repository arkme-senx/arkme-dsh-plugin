// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import type { ArkmeDocsOpenInput, ArkmeDocsOpenResult } from '../types.js'
import { callArkme } from './api.js'
import { getDesktopDshEngineState } from './desktop-engine-store.js'
import { tr } from './locale.js'

export interface OpenDocsTargetOptions {
  onError?: (error: Error) => void
}

/**
 * Open Jotmo Docs via Desktop loopback SSO handoff (when hosted) or pre-opened browser tab
 * in webMode to preserve transient user activation and surface failures visibly.
 */
export async function openDocsTarget(
  input: ArkmeDocsOpenInput = {},
  options: OpenDocsTargetOptions = {},
): Promise<ArkmeDocsOpenResult | null> {
  const inWebMode = typeof window !== 'undefined' && getDesktopDshEngineState().runtimeMode === 'web'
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
    const result = await callArkme<ArkmeDocsOpenResult>('docs.open', input as Record<string, unknown>)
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
