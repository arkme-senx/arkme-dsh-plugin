// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md
// Official Chat Import MiniApp configuration for Desktop sidebar thin launcher.
// Built-in IDs remain empty until official TEST/PROD MiniApps are published & enabled.

import {
  BUILTIN_MINIAPP_EXTENSION_ID_RE,
  resolveBuiltinMiniAppEnvironment,
  resolveBuiltinMiniAppExtensionId,
  type BuiltinMiniAppEnvironment,
} from './builtin-miniapp-config-helper.js'

export const DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID = 'mp-903cf9e8f35e4ce8a0bcbe9728f60872'
export const DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID = 'mp-c19d971b3a0b4bbeb4f7a7ec0d4f2005'
export const WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID = 'mp-0079b60206884c9e9544a1042b9401fb'
export const WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID = 'mp-b8c2d6cd05f44cc7a131f51d16b4d58b'

export type ChatImportMiniAppEnvironment = BuiltinMiniAppEnvironment

export function chatImportMiniAppEnvironment(accountKey: string): ChatImportMiniAppEnvironment {
  return resolveBuiltinMiniAppEnvironment(accountKey, 'test')
}

export function resolveDingTalkImportMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'test',
    overrideStorageKey: (env) => `arkme.dingtalkImportMiniApp.overrideExtensionId.${env}`,
    prodExtensionId: DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID,
    envKeys: {
      prod: 'ARKME_DINGTALK_IMPORT_MINIAPP_PROD_EXTENSION_ID',
      test: 'ARKME_DINGTALK_IMPORT_MINIAPP_TEST_EXTENSION_ID',
    },
    pattern: BUILTIN_MINIAPP_EXTENSION_ID_RE,
  })
}

export function resolveWechatImportMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'test',
    overrideStorageKey: (env) => `arkme.wechatImportMiniApp.overrideExtensionId.${env}`,
    prodExtensionId: WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID,
    envKeys: {
      prod: 'ARKME_WECHAT_IMPORT_MINIAPP_PROD_EXTENSION_ID',
      test: 'ARKME_WECHAT_IMPORT_MINIAPP_TEST_EXTENSION_ID',
    },
    pattern: BUILTIN_MINIAPP_EXTENSION_ID_RE,
  })
}
