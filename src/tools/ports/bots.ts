import type { SecretValue } from '../../secret-value.js'
import type {
  ArkmeBotCreateProvider,
  ArkmeBotList,
  ArkmeBotManageProfile,
  ArkmeBotSummary,
  ArkmeBotWebhookSecurity,
  ArkmeSourceItem,
} from '../../types.js'

export interface ArkmeBotManageUpdatePortInput {
  name: string
  description: string
  avatar?: string
  mentionEntryEnabled?: boolean
  webhookSecurity?: ArkmeBotWebhookSecurity
}

export interface ArkmeBotCreateInput {
  name: string
  provider: ArkmeBotCreateProvider
  description?: string
  avatar?: string
  requestUid?: string
}

export interface ArkmeBotCreateResult {
  bot: ArkmeBotSummary
  secret: SecretValue
}

export interface ArkmeGroupBotItem extends Omit<ArkmeBotSummary,
  'directChatAvailable' | 'privateChatOutboundEnabled' | 'refreshOnRecordChanges'
  | 'conversationProjection' | 'chatSourceKey' | 'unreadCount' | 'isMuted'> {
  installed: boolean
  canManage?: boolean
}

export interface ArkmeGroupBotList {
  groupSourceRef: string
  displayName: string
  canAddBots: boolean
  items: ArkmeGroupBotItem[]
}

export interface ArkmeGroupBotMutationResult {
  botRef: string
  groupSourceRef: string
  installed: boolean
}

export interface ArkmeBotToolPort {
  listBots(options?: { signal?: AbortSignal }): Promise<ArkmeBotList>
  createBot(input: ArkmeBotCreateInput, options?: { signal?: AbortSignal }): Promise<ArkmeBotCreateResult>
  revealBotSecret(botRef: string, options?: { signal?: AbortSignal }): Promise<SecretValue>
  openBotChat(botRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeSourceItem>
  listGroupBots(groupSourceRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeGroupBotList>
  addGroupBot(groupSourceRef: string, botRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeGroupBotMutationResult>
  removeGroupBot(groupSourceRef: string, botRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeGroupBotMutationResult>
  manageBotProfile(botRef: string, options?: { signal?: AbortSignal }): Promise<ArkmeBotManageProfile>
  updateManagedBot(botRef: string, input: ArkmeBotManageUpdatePortInput, options?: { signal?: AbortSignal }): Promise<ArkmeBotManageProfile>
  deleteManagedBot(botRef: string, confirmationName: string, options?: { signal?: AbortSignal }): Promise<void>
}
