// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md
/**
 * Configuration, reversible rollout toggle, and per-account uninstall tracking
 * for the official Conversation Statistics MiniApp (`对话统计`) on Desktop.
 *
 * Defaults to enabled (`true`) whenever an official extension ID is configured for the active
 * environment, gracefully falling back to native `ConversationAnalysis` when unconfigured or toggled off.
 */
import { createConversationMiniAppPref } from './conversation-miniapp-pref.js'

export const CONVERSATION_STATISTICS_MINIAPP_DISPLAY_NAME = '对话统计'

export const OFFICIAL_CONVERSATION_STATISTICS_PROD_ID = 'mp-004a442a66c741398f633de45a622e3a'
export const OFFICIAL_CONVERSATION_STATISTICS_TEST_ID = 'mp-789e3f45f7a147d2bde12386dafde325'

export const arkmeConversationStatisticsMiniAppPref = createConversationMiniAppPref({
  prodExtensionId: OFFICIAL_CONVERSATION_STATISTICS_PROD_ID,
  testExtensionId: OFFICIAL_CONVERSATION_STATISTICS_TEST_ID,
  storagePrefix: 'arkme.conversationStatisticsMiniApp',
})

export function isOfficialConversationStatisticsMiniAppId(
  extensionId: string | null | undefined,
  environment?: 'prod' | 'test' | string,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!normalized) return false
  if (
    normalized === OFFICIAL_CONVERSATION_STATISTICS_PROD_ID.toLowerCase() ||
    normalized === OFFICIAL_CONVERSATION_STATISTICS_TEST_ID.toLowerCase()
  ) {
    return true
  }
  const resolved = arkmeConversationStatisticsMiniAppPref.resolveExtensionId(environment).trim().toLowerCase()
  return resolved !== '' && normalized === resolved
}
