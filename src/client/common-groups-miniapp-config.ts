// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：官方公开「共同群聊」小程序配置、环境路由与卸载隐藏状态)
/**
 * Official public 「共同群聊」 MiniApp configuration (mirrors iOS `OfficialCommonGroupsMiniAppConfig`).
 *
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.commonGroupsMiniApp.overrideExtensionId.<prod|test>`
 */

export const COMMON_GROUPS_MINIAPP_DISPLAY_NAME = '共同群聊'

// Published official 「共同群聊」 MiniApp ID in TEST (verified on TEST extension-publish).
export const COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID: string = 'mp-3d59659d6fbc471d96a07d4e6a28a9cf'

// Published official 「共同群聊」 MiniApp ID in PROD (`https://extension-publish.jotmo.cc`).
export const COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID: string = 'mp-de1ee4d91700488e97fb934b0c83168c'

export const COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/
export const COMMON_GROUPS_MINIAPP_CHANGED_EVENT = 'arkme:conversation-miniapps-changed'

export type CommonGroupsMiniAppEnvironment = 'prod' | 'test'

export function commonGroupsMiniAppEnvironment(accountKey?: string): CommonGroupsMiniAppEnvironment {
  const normalized = (accountKey ?? '').trim().toLowerCase()
  if (normalized.startsWith('test:')) return 'test'
  return 'prod'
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
  const env = commonGroupsMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(commonGroupsMiniAppOverrideStorageKey(env))?.trim().toLowerCase() ?? ''
    if (COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE.test(override)) {
      return override
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  const configured = (
    env === 'prod' ? COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID : COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID
  ).trim().toLowerCase()
  return COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE.test(configured) ? configured : undefined
}

export function isOfficialCommonGroupsMiniAppId(
  extensionId: string | null | undefined,
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE.test(normalized)) return false
  if (
    (COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID !== '' && normalized === COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID) ||
    (COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID !== '' && normalized === COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID)
  ) {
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
  if (key && isOfficialCommonGroupsMiniAppId(cleanExt, key, storage)) {
    try {
      const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
      store?.setItem(commonGroupsMiniAppDismissedStorageKey(key), '1')
    } catch {
      // Ignore restricted WebStorage environments.
    }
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
  if (key && isOfficialCommonGroupsMiniAppId(cleanExt, key, storage)) {
    try {
      const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
      store?.removeItem(commonGroupsMiniAppDismissedStorageKey(key))
    } catch {
      // Ignore restricted WebStorage environments.
    }
  }
  notifyCommonGroupsMiniAppChanged({
    ...(key ? { accountKey: key } : {}),
    extensionId: cleanExt,
    action: 'installed',
  })
}
