// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md
/**
 * Configuration, reversible rollout toggle, and per-account uninstall tracking
 * for the official Conversation Calendar MiniApp (`对话日历`) on Desktop.
 *
 * Defaults to enabled (`true`) whenever an official extension ID is configured for the active
 * environment, with instant per-account rollback (`0`/`false`) to native `ArkmeChatCalendar`.
 */
import { createConversationMiniAppPref } from './conversation-miniapp-pref.js'

export const CONVERSATION_CALENDAR_MINIAPP_DISPLAY_NAME = '对话日历'

export const OFFICIAL_CONVERSATION_CALENDAR_PROD_ID = 'mp-ed1a7c71e6d94147aa2b65e903ce38ae'
export const OFFICIAL_CONVERSATION_CALENDAR_TEST_ID = 'mp-80db86f1f9af4a31b0e0b5effd508996'

export const arkmeConversationCalendarMiniAppPref = createConversationMiniAppPref({
  prodExtensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
  testExtensionId: OFFICIAL_CONVERSATION_CALENDAR_TEST_ID,
  storagePrefix: 'arkme.conversationCalendarMiniApp',
})

export function isOfficialConversationCalendarMiniAppId(
  extensionId: string | null | undefined,
  environment?: 'prod' | 'test' | string,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!normalized) return false
  if (
    normalized === OFFICIAL_CONVERSATION_CALENDAR_PROD_ID.toLowerCase() ||
    normalized === OFFICIAL_CONVERSATION_CALENDAR_TEST_ID.toLowerCase()
  ) {
    return true
  }
  const resolved = arkmeConversationCalendarMiniAppPref.resolveExtensionId(environment).trim().toLowerCase()
  return resolved !== '' && normalized === resolved
}
