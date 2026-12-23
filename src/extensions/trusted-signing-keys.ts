/** Production Ed25519 signing keys for `jotmo-extension-publish` PROD. */
export const ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS = '{"prod-ed25519-20260819-1":"m1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs="}'

/** Dedicated PROD Ed25519 official MiniApp public keys (`prod-off-ed25519-*`), matching iOS `MiniAppSignatureVerifier`. */
export const ARKME_PRODUCTION_OFFICIAL_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'prod-off-ed25519-20261212-1': 'naPJFp6f+T2vYNv9MNcAy5K6bcmLyw/OfaBSpdKRm+I=',
}

/** Dedicated PROD Ed25519 system MiniApp public keys (`prod-sys-ed25519-*`), matching iOS `MiniAppSignatureVerifier`. */
export const ARKME_PRODUCTION_SYSTEM_SIGNING_KEYS: Readonly<Record<string, string>> = {}

/** Dedicated TEST-environment signing keys (`jotmo-extension-publish` TEST signs with `test-ed25519-*`). */
export const ARKME_TEST_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-ed25519-20260819-1': 'w5H0zPUJuNTUPwo0jIibUO31CNiKu1G+2pvvpx8tYSA=',
  'test-ed25519-20261123-1': '5MYS19ADrwvJ8miuDUowxSaZQ24b2pgGxHglLpgnQfo=',
}

/** Dedicated TEST Ed25519 official MiniApp public keys (`test-off-ed25519-*`). Never trusted in prod. */
export const ARKME_TEST_OFFICIAL_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-off-ed25519-20261212-1': 'aAQdVSBVwuLNDiqFnmiXasGQFSbZ1GenQ+Ei5AL7rDg=',
}

/** Dedicated TEST Ed25519 system MiniApp public keys (`test-sys-ed25519-*`). Never trusted in prod. */
export const ARKME_TEST_SYSTEM_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-sys-ed25519-20261204-1': '0o7QKeWTJ1GWu9txLmiA10cdw+Gw58bmvRigoa4dPXQ=',
}

export interface MiniAppTrustedSigningRings {
  publicKeys: ReadonlyMap<string, string>
  officialKeys: ReadonlyMap<string, string>
  systemKeys: ReadonlyMap<string, string>
}

/**
 * `environment: test` additionally trusts the dedicated TEST key so TEST never needs the PROD private key.
 * `prod` returns the configured value untouched. Invalid JSON is passed through so the extension manager
 * keeps reporting `extension-signing-keys-invalid`.
 */
export function resolveExtensionTrustedSigningKeys(environment: string, configured: string): string {
  if (environment !== 'test') return configured
  let parsed: unknown
  try {
    parsed = JSON.parse(configured.trim() === '' ? '{}' : configured)
  } catch {
    return configured
  }
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== 'object') return configured
  return JSON.stringify({ ...ARKME_TEST_TRUSTED_SIGNING_KEYS, ...(parsed as Record<string, unknown>) })
}

/**
 * Splits trusted signing keys into strictly isolated community, official, and system rings,
 * matching iOS `MiniAppSignatureVerifier.defaultVerifier(...)`.
 */
export function resolveMiniAppTrustedSigningRings(
  environment: string,
  configured: string | Readonly<Record<string, string>> | undefined,
): MiniAppTrustedSigningRings {
  const publicKeys = new Map<string, string>()
  const officialKeys = new Map<string, string>()
  const systemKeys = new Map<string, string>()

  const routeKey = (keyId: string, material: string): void => {
    const id = keyId.trim()
    const val = material.trim()
    if (!id || !val) return
    if (id.includes('-sys-ed25519-')) {
      systemKeys.set(id, val)
    } else if (id.includes('-off-ed25519-')) {
      officialKeys.set(id, val)
    } else {
      publicKeys.set(id, val)
    }
  }

  for (const [k, v] of Object.entries(ARKME_PRODUCTION_OFFICIAL_SIGNING_KEYS)) officialKeys.set(k, v)
  for (const [k, v] of Object.entries(ARKME_PRODUCTION_SYSTEM_SIGNING_KEYS)) systemKeys.set(k, v)
  if (environment === 'test') {
    for (const [k, v] of Object.entries(ARKME_TEST_OFFICIAL_SIGNING_KEYS)) officialKeys.set(k, v)
    for (const [k, v] of Object.entries(ARKME_TEST_SYSTEM_SIGNING_KEYS)) systemKeys.set(k, v)
  }

  if (typeof configured === 'string') {
    if (configured.trim() !== '') {
      try {
        const parsed = JSON.parse(configured) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof v === 'string') routeKey(k, v)
          }
        }
      } catch {
        // Leave configured keys empty on malformed JSON (fail-closed)
      }
    }
  } else if (configured) {
    for (const [k, v] of Object.entries(configured)) {
      if (typeof v === 'string') routeKey(k, v)
    }
  }

  return { publicKeys, officialKeys, systemKeys }
}
