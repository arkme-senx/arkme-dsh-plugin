import { describe, expect, it } from 'vitest'
import {
  parseExtensionTrustedSigningKeys,
  resolveExtensionTrustedSigningKeys,
} from '../../src/extensions/trusted-signing-keys.js'

const PROD_KEYS = '{"prod-ed25519-20260819-1":"m1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs="}'

describe('extension trusted signing keys', () => {
  it('trusts dedicated TEST signing keys only in the test environment', () => {
    expect(resolveExtensionTrustedSigningKeys('prod', PROD_KEYS)).toBe(PROD_KEYS)
    expect(JSON.parse(resolveExtensionTrustedSigningKeys('test', PROD_KEYS))).toEqual({
      'test-ed25519-20260819-1': 'w5H0zPUJuNTUPwo0jIibUO31CNiKu1G+2pvvpx8tYSA=',
      'test-ed25519-20261123-1': '5MYS19ADrwvJ8miuDUowxSaZQ24b2pgGxHglLpgnQfo=',
      'prod-ed25519-20260819-1': 'm1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs=',
    })
    const testOnly = JSON.parse(resolveExtensionTrustedSigningKeys('test', ''))
    expect(testOnly).toHaveProperty('test-ed25519-20260819-1')
    expect(testOnly).toHaveProperty('test-ed25519-20261123-1')
    expect(resolveExtensionTrustedSigningKeys('test', 'not-json')).toBe('not-json')
  })

  it('treats empty or whitespace-only signing key config as an empty key ring without crashing startup', () => {
    expect(parseExtensionTrustedSigningKeys('').size).toBe(0)
    expect(parseExtensionTrustedSigningKeys('   \n\t  ').size).toBe(0)
    expect(() => parseExtensionTrustedSigningKeys('not-json')).toThrow()
    expect(parseExtensionTrustedSigningKeys(PROD_KEYS).get('prod-ed25519-20260819-1'))
      .toBe('m1MKKU16hyu1b1KKIXMG+zKEr/GmhmvyUEreJzthTxs=')
  })
})
