// PARITY_SPEC: docs/feature-parity/unified-tag-space-miniapp.md
/**
 * Configuration, reversible rollout toggle, and per-account uninstall tracking
 * for the official Tag Space MiniApp (`标签空间`) on Desktop.
 */
import { createConversationMiniAppPref } from './conversation-miniapp-pref.js'

export const TAG_SPACE_MINIAPP_DISPLAY_NAME = '标签空间'

export const OFFICIAL_TAG_SPACE_PROD_ID = 'mp-ea5cd070844748cbbd41a374f28bd69b'
export const OFFICIAL_TAG_SPACE_TEST_ID = 'mp-801e19df6c39463d826d7fbddb36c8c7'

export const arkmeTagSpaceMiniAppPref = createConversationMiniAppPref({
  prodExtensionId: OFFICIAL_TAG_SPACE_PROD_ID,
  testExtensionId: OFFICIAL_TAG_SPACE_TEST_ID,
  storagePrefix: 'arkme.tagSpaceMiniApp',
})

export function resolveTagSpaceMiniAppExtensionId(environmentOrAccountKey?: 'prod' | 'test' | string): string {
  const raw = (environmentOrAccountKey ?? '').trim().toLowerCase()
  const env = raw.startsWith('test:') || raw === 'test' ? 'test' : raw.startsWith('prod:') || raw === 'prod' ? 'prod' : raw
  return arkmeTagSpaceMiniAppPref.resolveExtensionId(env)
}

export function isOfficialTagSpaceMiniAppId(
  extensionId: string | null | undefined,
  environment?: 'prod' | 'test' | string,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!normalized) return false
  if (
    normalized === OFFICIAL_TAG_SPACE_PROD_ID.toLowerCase() ||
    normalized === OFFICIAL_TAG_SPACE_TEST_ID.toLowerCase()
  ) {
    return true
  }
  const resolved = resolveTagSpaceMiniAppExtensionId(environment).trim().toLowerCase()
  return resolved !== '' && normalized === resolved
}
