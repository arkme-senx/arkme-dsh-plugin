// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：官方公开「共同群聊」小程序配置、环境路由与卸载隐藏状态)
/**
 * Official public 「共同群聊」 MiniApp configuration (mirrors iOS `OfficialCommonGroupsMiniAppConfig`).
 *
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.commonGroupsMiniApp.overrideExtensionId.<prod|test>`
 */

import {
  COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
  COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE,
  COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
  COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID,
  isOfficialCommonGroupsMiniAppExtensionId,
} from '../miniapps/official-conversation-tools.js'
import {
  resolveBuiltinMiniAppEnvironment,
  resolveBuiltinMiniAppExtensionId,
  type BuiltinMiniAppEnvironment,
} from './builtin-miniapp-config-helper.js'
import {
  arkmeConversationCalendarMiniAppPref,
  isOfficialConversationCalendarMiniAppId,
} from './conversation-calendar-miniapp-config.js'
import {
  arkmeConversationStatisticsMiniAppPref,
  isOfficialConversationStatisticsMiniAppId,
} from './conversation-statistics-miniapp-config.js'
import { publishMiniAppHostEvent } from './miniapp-window.js'

export {
  COMMON_GROUPS_MINIAPP_DISPLAY_NAME,
  COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE,
  COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
  COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID,
}
export const COMMON_GROUPS_MINIAPP_CHANGED_EVENT = 'arkme:conversation-miniapps-changed'

export type CommonGroupsMiniAppEnvironment = BuiltinMiniAppEnvironment

export function commonGroupsMiniAppEnvironment(accountKey?: string): CommonGroupsMiniAppEnvironment {
  return resolveBuiltinMiniAppEnvironment(accountKey, 'prod')
}

export function commonGroupsMiniAppOverrideStorageKey(env: CommonGroupsMiniAppEnvironment): string {
  return `arkme.commonGroupsMiniApp.overrideExtensionId.${env}`
}

export function commonGroupsMiniAppDismissedStorageKey(accountKey: string): string {
  return `arkme.commonGroupsMiniApp.dismissedShortcut.${accountKey.trim().toLowerCase()}`
}

export function resolveCommonGroupsMiniAppExtensionId(
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'prod',
    overrideStorageKey: commonGroupsMiniAppOverrideStorageKey,
    prodExtensionId: COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID,
    lowercase: true,
    pattern: COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE,
  })
}

export function isOfficialCommonGroupsMiniAppId(
  extensionId: string | null | undefined,
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE.test(normalized)) return false
  if (isOfficialCommonGroupsMiniAppExtensionId(normalized)) {
    return true
  }
  return normalized === resolveCommonGroupsMiniAppExtensionId(accountKey, storage)
}

export function isCommonGroupsShortcutDismissed(
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): boolean {
  const key = (accountKey ?? '').trim()
  if (!key) return false
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    return store?.getItem(commonGroupsMiniAppDismissedStorageKey(key)) === '1'
  } catch {
    return false
  }
}

export interface CommonGroupsMiniAppChangedDetail {
  accountKey?: string
  extensionId?: string
  action?: 'installed' | 'uninstalled' | 'dismissed' | 'restored'
}

export function notifyCommonGroupsMiniAppChanged(detail?: CommonGroupsMiniAppChangedDetail): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<CommonGroupsMiniAppChangedDetail>(COMMON_GROUPS_MINIAPP_CHANGED_EVENT, detail === undefined ? {} : { detail }))
  }
  const accountKey = detail?.accountKey?.trim()
  if (accountKey) {
    publishMiniAppHostEvent({
      type: 'conversation-miniapps-changed',
      accountKey,
      ...(detail?.extensionId ? { extensionId: detail.extensionId } : {}),
      ...(detail?.action ? { action: detail.action } : {}),
    })
  }
}

export function setCommonGroupsShortcutDismissed(
  accountKey: string,
  dismissed: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>,
  extensionId?: string,
): void {
  const key = accountKey.trim()
  if (!key) return
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    if (dismissed) {
      store?.setItem(commonGroupsMiniAppDismissedStorageKey(key), '1')
    } else {
      store?.removeItem(commonGroupsMiniAppDismissedStorageKey(key))
    }
  } catch {
    // Ignore restricted WebStorage environments.
  }
  notifyCommonGroupsMiniAppChanged({
    accountKey: key,
    ...(extensionId ? { extensionId } : {}),
    action: dismissed ? 'dismissed' : 'restored',
  })
}

export function handleMiniAppUninstalled(
  extensionId: string,
  accountKey?: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const cleanExt = extensionId.trim()
  if (!cleanExt) return
  const key = (accountKey ?? '').trim()
  const env = commonGroupsMiniAppEnvironment(key)
  if (key && isOfficialCommonGroupsMiniAppId(cleanExt, key, storage)) {
    try {
      const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
      store?.setItem(commonGroupsMiniAppDismissedStorageKey(key), '1')
    } catch {
      // Ignore restricted WebStorage environments.
    }
  }
  if (key && isOfficialConversationCalendarMiniAppId(cleanExt, env)) {
    arkmeConversationCalendarMiniAppPref.setUninstalled(key, true)
  }
  if (key && isOfficialConversationStatisticsMiniAppId(cleanExt, env)) {
    arkmeConversationStatisticsMiniAppPref.setUninstalled(key, true)
  }
  notifyCommonGroupsMiniAppChanged({
    ...(key ? { accountKey: key } : {}),
    extensionId: cleanExt,
    action: 'uninstalled',
  })
}

export function handleMiniAppInstalledOrGranted(
  extensionId: string,
  accountKey?: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const cleanExt = extensionId.trim()
  if (!cleanExt) return
  const key = (accountKey ?? '').trim()
  const env = commonGroupsMiniAppEnvironment(key)
  if (key && isOfficialCommonGroupsMiniAppId(cleanExt, key, storage)) {
    try {
      const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
      store?.removeItem(commonGroupsMiniAppDismissedStorageKey(key))
    } catch {
      // Ignore restricted WebStorage environments.
    }
  }
  if (key && isOfficialConversationCalendarMiniAppId(cleanExt, env)) {
    arkmeConversationCalendarMiniAppPref.setUninstalled(key, false)
  }
  if (key && isOfficialConversationStatisticsMiniAppId(cleanExt, env)) {
    arkmeConversationStatisticsMiniAppPref.setUninstalled(key, false)
  }
  notifyCommonGroupsMiniAppChanged({
    ...(key ? { accountKey: key } : {}),
    extensionId: cleanExt,
    action: 'installed',
  })
}
