// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md
// Official Chat Import MiniApp configuration for Desktop sidebar thin launcher.
// Built-in IDs remain empty until official TEST/PROD MiniApps are published & enabled.

export const DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID = 'mp-903cf9e8f35e4ce8a0bcbe9728f60872'
export const DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID = 'mp-c19d971b3a0b4bbeb4f7a7ec0d4f2005'
export const WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID = 'mp-0079b60206884c9e9544a1042b9401fb'
export const WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID = 'mp-b8c2d6cd05f44cc7a131f51d16b4d58b'

const EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type ChatImportMiniAppEnvironment = 'prod' | 'test'

export function chatImportMiniAppEnvironment(accountKey: string): ChatImportMiniAppEnvironment {
  return accountKey.trim().toLowerCase().startsWith('prod:') ? 'prod' : 'test'
}

function readEnv(key: string): string {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    const raw = proc?.env?.[key]
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export function resolveDingTalkImportMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  const env = chatImportMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(`arkme.dingtalkImportMiniApp.overrideExtensionId.${env}`)?.trim() ?? ''
    if (EXTENSION_ID_RE.test(override)) return override
  } catch {
    // ignore storage errors
  }
  const envId = readEnv(
    env === 'prod'
      ? 'ARKME_DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID'
      : 'ARKME_DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID',
  )
  if (EXTENSION_ID_RE.test(envId)) return envId
  const builtIn = (env === 'prod' ? DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID : DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID).trim()
  return EXTENSION_ID_RE.test(builtIn) ? builtIn : undefined
}

export function resolveWechatImportMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  const env = chatImportMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(`arkme.wechatImportMiniApp.overrideExtensionId.${env}`)?.trim() ?? ''
    if (EXTENSION_ID_RE.test(override)) return override
  } catch {
    // ignore storage errors
  }
  const envId = readEnv(
    env === 'prod'
      ? 'ARKME_WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID'
      : 'ARKME_WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID',
  )
  if (EXTENSION_ID_RE.test(envId)) return envId
  const builtIn = (env === 'prod' ? WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID : WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID).trim()
  return EXTENSION_ID_RE.test(builtIn) ? builtIn : undefined
}
