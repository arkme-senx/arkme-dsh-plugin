/** Production Ed25519 signing keys for `jotmo-extension-publish` PROD. */
export const ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS = '{"prod-ed25519-20260819-1":"m1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs="}'

/** Dedicated TEST-environment signing keys (`jotmo-extension-publish` TEST signs with `test-ed25519-*`). */
export const ARKME_TEST_TRUSTED_SIGNING_KEYS: Readonly<Record<string, string>> = {
  'test-ed25519-20260819-1': 'w5H0zPUJuNTUPwo0jIibUO31CNiKu1G+2pvvpx8tYSA=',
  'test-ed25519-20261123-1': '5MYS19ADrwvJ8miuDUowxSaZQ24b2pgGxHglLpgnQfo=',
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
