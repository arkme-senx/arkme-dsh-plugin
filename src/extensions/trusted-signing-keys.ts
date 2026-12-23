/** Production Ed25519 signing keys for `jotmo-extension-publish` PROD. */
export const ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS = '{"prod-ed25519-20260819-1":"m1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs="}'

/** Dedicated production Ed25519 official MiniApp signing keys (`trust_tier="official"`). */
export const ARKME_PRODUCTION_OFFICIAL_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'prod-off-ed25519-20261212-1': 'naPJFp6f+T2vYNv9MNcAy5K6bcmLyw/OfaBSpdKRm+I=',
}

/** Dedicated production Ed25519 system MiniApp signing keys (`trust_tier="system"`). */
export const ARKME_PRODUCTION_SYSTEM_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {}

/** Dedicated TEST-environment signing keys (`jotmo-extension-publish` TEST signs with `test-ed25519-*`). */
export const ARKME_TEST_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-ed25519-20260819-1': 'w5H0zPUJuNTUPwo0jIibUO31CNiKu1G+2pvvpx8tYSA=',
  'test-ed25519-20261123-1': '5MYS19ADrwvJ8miuDUowxSaZQ24b2pgGxHglLpgnQfo=',
}

/** Dedicated TEST-environment official MiniApp signing keys (`test-off-ed25519-*`). Never trusted on PROD. */
export const ARKME_TEST_OFFICIAL_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-off-ed25519-20261212-1': 'aAQdVSBVwuLNDiqFnmiXasGQFSbZ1GenQ+Ei5AL7rDg=',
}

/** Dedicated TEST-environment system MiniApp signing keys (`test-sys-ed25519-*`). Never trusted on PROD. */
export const ARKME_TEST_SYSTEM_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-sys-ed25519-20261204-1': '0o7QKeWTJ1GWu9txLmiA10cdw+Gw58bmvRigoa4dPXQ=',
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
 * Dedicated system-tier signing keys for `trust_tier="system"` MiniApps (parity with iOS
 * `MiniAppSignatureVerifier.systemPublicKeysByID`). PROD never trusts TEST system keys.
 */
export function resolveSystemTrustedSigningKeys(environment: string): Readonly<Record<string, string>> {
  if (environment === 'test') {
    return { ...ARKME_PRODUCTION_SYSTEM_TRUSTED_SIGNING_KEYS, ...ARKME_TEST_SYSTEM_TRUSTED_SIGNING_KEYS }
  }
  return { ...ARKME_PRODUCTION_SYSTEM_TRUSTED_SIGNING_KEYS }
}

/**
 * Dedicated official-tier signing keys for `trust_tier="official"` MiniApps (parity with iOS
 * `MiniAppSignatureVerifier.officialPublicKeysByID`). PROD never trusts TEST official keys.
 */
export function resolveOfficialTrustedSigningKeys(environment: string): Readonly<Record<string, string>> {
  if (environment === 'test') {
    return { ...ARKME_PRODUCTION_OFFICIAL_TRUSTED_SIGNING_KEYS, ...ARKME_TEST_OFFICIAL_TRUSTED_SIGNING_KEYS }
  }
  return { ...ARKME_PRODUCTION_OFFICIAL_TRUSTED_SIGNING_KEYS }
}
