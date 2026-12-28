/**
 * Shared pure resolver helpers for built-in official MiniApp config files.
 *
 * NOTE: Individual configs intentionally specify `defaultEnv` (`'test'` vs `'prod'`)
 * to preserve each MiniApp's existing environment routing contract when `accountKey`
 * omits an explicit `prod:` / `test:` prefix. Do not flip a config's `defaultEnv`
 * without verifying its contract tests and deployment rollout expectations.
 */

export const BUILTIN_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type BuiltinMiniAppEnvironment = 'prod' | 'test'

export function resolveBuiltinMiniAppEnvironment(
  accountKey: string | undefined,
  defaultEnv: BuiltinMiniAppEnvironment,
): BuiltinMiniAppEnvironment {
  const normalized = (accountKey ?? '').trim().toLowerCase()
  if (defaultEnv === 'prod') {
    return normalized.startsWith('test:') ? 'test' : 'prod'
  }
  return normalized.startsWith('prod:') ? 'prod' : 'test'
}

function readProcessEnv(key: string): string {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    const raw = proc?.env?.[key]
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export interface ResolveBuiltinMiniAppExtensionIdOptions {
  accountKey?: string | undefined
  storage?: Pick<Storage, 'getItem'> | undefined
  defaultEnv: BuiltinMiniAppEnvironment
  overrideStorageKey: (env: BuiltinMiniAppEnvironment) => string
  prodExtensionId: string
  testExtensionId: string
  envKeys?: Readonly<Record<BuiltinMiniAppEnvironment, string>>
  lowercase?: boolean
  pattern?: RegExp
  fallbackTestOverrideWhenNoAccountKey?: boolean
}

export function resolveBuiltinMiniAppExtensionId(
  options: ResolveBuiltinMiniAppExtensionIdOptions,
): string | undefined {
  const {
    accountKey,
    storage,
    defaultEnv,
    overrideStorageKey,
    prodExtensionId,
    testExtensionId,
    envKeys,
    lowercase = false,
    pattern = BUILTIN_MINIAPP_EXTENSION_ID_RE,
    fallbackTestOverrideWhenNoAccountKey = false,
  } = options
  const normalize = (value: string): string => {
    const trimmed = value.trim()
    return lowercase ? trimmed.toLowerCase() : trimmed
  }
  const env = resolveBuiltinMiniAppEnvironment(accountKey, defaultEnv)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = normalize(store?.getItem(overrideStorageKey(env)) ?? '')
    if (pattern.test(override)) {
      return override
    }
    if (fallbackTestOverrideWhenNoAccountKey && !accountKey) {
      const altOverride = normalize(store?.getItem(overrideStorageKey('test')) ?? '')
      if (pattern.test(altOverride)) {
        return altOverride
      }
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  if (envKeys) {
    const envConfigured = normalize(readProcessEnv(envKeys[env]))
    if (pattern.test(envConfigured)) {
      return envConfigured
    }
  }
  const configured = normalize(env === 'prod' ? prodExtensionId : testExtensionId)
  return pattern.test(configured) ? configured : undefined
}
