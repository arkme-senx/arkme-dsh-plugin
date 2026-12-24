// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md (跨端对齐必读：桌面端对话链接拦截与小程序特定页面直达)

import { parseMiniAppPageDeepLink, type MiniAppLinkIntent } from '../miniapp-deeplink.js'
import { arkmeAuthStore } from './auth-store.js'
import {
  TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
  TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
} from './team-ai-miniapp-config.js'
import { arkmeUi } from './ui-controller.js'

function currentAuthenticatedAccountKey(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (!auth || auth.status !== 'authenticated' || auth.userId === undefined) return undefined
  return `${auth.environment}:${String(auth.userId)}`
}

/** Primitive auth-scope snapshot safe for `useSyncExternalStore` without unrelated re-renders. */
export function miniAppDeepLinkAuthScopeSnapshot(): string {
  return currentAuthenticatedAccountKey() ?? ''
}

export function resolveMiniAppDeepLinkForCurrentAccount(rawUrl: string): {
  intent: MiniAppLinkIntent
  accountKey: string
} | undefined {
  const accountKey = currentAuthenticatedAccountKey()
  if (!accountKey) return undefined
  const intent = parseMiniAppPageDeepLink(rawUrl, { accountKey })
  if (!intent) return undefined
  return { intent, accountKey }
}

export function miniAppDeepLinkDisplayLabel(intent: MiniAppLinkIntent): string {
  const isTeamAi =
    intent.kind === 'team_ai_alias' ||
    intent.extensionId === TEAM_AI_MINIAPP_PROD_EXTENSION_ID ||
    intent.extensionId === TEAM_AI_MINIAPP_TEST_EXTENSION_ID

  if (isTeamAi) {
    const page = intent.page ?? ''
    if (
      page === 'task'
      || Boolean(intent.launchParams.ticket_uid)
      || Boolean(intent.launchParams.task_id)
      || Boolean(intent.launchParams.conversation_id)
    ) {
      return '团队 AI 作战看板 · 任务实况'
    }
    if (page === 'alerts') return '团队 AI 作战看板 · 安全告警'
    if (page === 'sop_member' || intent.launchParams.tab === 'sop') return '团队 AI 作战看板 · SOP 规范'
    if (page === 'usage_member' || intent.launchParams.tab === 'usage') return '团队 AI 作战看板 · 用量费用'
    if (page === 'member' || Boolean(intent.launchParams.user_id)) return '团队 AI 作战看板 · 成员详情'
    return '团队 AI 作战看板'
  }
  return intent.page ? `打开小程序 · ${intent.page}` : '打开即我小程序'
}

export function openMiniAppDeepLinkIntent(intent: MiniAppLinkIntent, accountKey: string): void {
  arkmeUi.openMiniApp({
    extensionId: intent.extensionId,
    ...(Object.keys(intent.launchParams).length > 0 ? { launchParams: { ...intent.launchParams } } : {}),
    ...(intent.launchTeamHint === undefined ? {} : { launchTeamHint: intent.launchTeamHint }),
    launchSource: intent.launchSource,
    accountKey,
    ...(intent.fallbackWebUrl === undefined ? {} : { fallbackWebUrl: intent.fallbackWebUrl }),
    ...(intent.fallbackLabel === undefined ? {} : { fallbackLabel: intent.fallbackLabel }),
  })
}

export function isPlainPrimaryLinkClick(event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

export interface MiniAppDeepLinkClickEvent {
  readonly button: number
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly defaultPrevented?: boolean
  readonly currentTarget?: EventTarget | null
  readonly target?: EventTarget | null
  preventDefault(): void
  stopPropagation(): void
}

function isInsideMessageSelectionMode(event: Pick<MiniAppDeepLinkClickEvent, 'currentTarget' | 'target'>): boolean {
  const candidates = [event.currentTarget, event.target]
  for (const candidate of candidates) {
    if (
      candidate !== null &&
      candidate !== undefined &&
      typeof candidate === 'object' &&
      'closest' in candidate &&
      typeof (candidate as Element).closest === 'function' &&
      (candidate as Element).closest('[data-arkme-message-selecting="true"]') !== null
    ) {
      return true
    }
  }
  return false
}

/**
 * Attempts to handle a plain click on a conversation link by opening the target MiniApp page
 * inside the desktop app. Preserves Cmd/Ctrl/Shift/Alt clicks, right-click copy, message
 * multi-select mode, non-opener detached windows (without a mounted MiniApp player host),
 * and normal external URLs.
 */
export function tryInterceptMiniAppDeepLinkClick(
  href: string,
  event: MiniAppDeepLinkClickEvent,
): boolean {
  if (event.defaultPrevented) return false
  if (!isPlainPrimaryLinkClick(event)) return false
  if (isInsideMessageSelectionMode(event)) return false
  if (!arkmeUi.hasMiniAppHost()) return false
  const resolved = resolveMiniAppDeepLinkForCurrentAccount(href)
  if (!resolved) return false
  event.preventDefault()
  event.stopPropagation()
  openMiniAppDeepLinkIntent(resolved.intent, resolved.accountKey)
  return true
}

/**
 * Intercepts MiniApp page deep links rendered inside the embedded same-origin DSH harness document.
 */
export function enhanceHarnessMiniAppLinks(doc: Document): () => void {
  const onClick = (event: MouseEvent) => {
    if (!isPlainPrimaryLinkClick(event)) return
    const target = event.target
    const ElementCtor = doc.defaultView?.Element ?? globalThis.Element
    if (!ElementCtor || !(target instanceof ElementCtor)) return
    const anchor = target.closest('a[href]')
    if (!anchor) return
    const href = anchor.getAttribute('href') ?? ''
    if (href === '') return
    tryInterceptMiniAppDeepLinkClick(href, event)
  }
  doc.addEventListener('click', onClick, true)
  return () => {
    doc.removeEventListener('click', onClick, true)
  }
}
