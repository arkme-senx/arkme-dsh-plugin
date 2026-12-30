import type { ModelExecutionMetadata as importModelExecutionMetadata } from '../model-execution.js'
import type { ArkmeContentBlock, ArkmeMessageActionCapabilities } from './shared.js'

export type ArkmeBillingPaymentMethod = 'alipay_pc_web' | 'wechat_native'

export type ArkmeBillingPaymentProvider = 'alipay' | 'wechat'

export type ArkmeBillingPaymentActionType = 'open_url' | 'display_qr'

export interface ArkmeBillingPaymentMethodOption {
  id: ArkmeBillingPaymentMethod
  provider: ArkmeBillingPaymentProvider
  actionType: ArkmeBillingPaymentActionType
}

export type ArkmeBillingPaymentAction =
  | { type: 'open_url'; url: string }
  | { type: 'display_qr'; qrContent: string }

export type ArkmeBillingOrderStatus = 'pending' | 'crediting' | 'paid' | 'expired' | 'closed' | 'failed'

export interface ArkmeQuotaSnapshot {
  availableNanoCny: string
  totalNanoCny: string
  reservedNanoCny: string
  currency: 'CNY'
}

export interface ArkmeBillingProduct {
  productId: string
  title: string
  description?: string
  creditNanoCny: string
  priceMinor: number
  currency: 'CNY'
  paymentMethods: ArkmeBillingPaymentMethodOption[]
  enabled: boolean
}

export interface ArkmeMembership {
  userId: number
  memberType: 0 | 1 | 2
  expireAtMillis: number | null
  gifted: boolean
  lifetime: boolean
}

export interface ArkmeMembershipProduct {
  id: string
  memberType: 1 | 2
  name: string
  priceMinor: number
  currency: 'CNY'
  recurring: boolean
  monthCount: number
}

export interface ArkmeMembershipCatalog {
  userId: number
  products: ArkmeMembershipProduct[]
  checkout: 'mobile-app-only'
}

export interface ArkmeBillingProductList {
  items: ArkmeBillingProduct[]
}

export interface ArkmeBillingOrderCreateInput {
  productId: string
  paymentMethod: ArkmeBillingPaymentMethod
  clientRequestId: string
}

export interface ArkmeBillingOrderSnapshot {
  orderId: string
  paymentProvider: ArkmeBillingPaymentProvider
  paymentMethod: ArkmeBillingPaymentMethod
  status: ArkmeBillingOrderStatus
  amountMinor: number
  currency: 'CNY'
  creditNanoCny: string
  expiresAtMillis: number
  paymentAction?: ArkmeBillingPaymentAction
  pollIntervalMillis?: number
  paidAtMillis?: number
  creditedAtMillis?: number
}

export type ArkmeBotCreateProvider = 'openclaw' | 'webhook'

export type ArkmeBotProvider = ArkmeBotCreateProvider | 'persona'

export type ArkmeBotStatus = 'online' | 'offline' | 'unknown'

export type ArkmeBotConversationProjection = 'record' | 'chat' | 'none'

export interface ArkmeBotSummary {
  botRef: string
  /** Stable, account-scoped opaque key for plugin-local directory preferences. */
  directoryKey?: string
  name: string
  provider: ArkmeBotProvider
  description: string
  status: ArkmeBotStatus
  directChatAvailable: boolean
  /** Whether this Bot accepts outbound private-chat messages from Arkme. */
  privateChatOutboundEnabled?: boolean
  /** Whether canonical Record changes can update this Bot conversation. */
  refreshOnRecordChanges?: boolean
  /** Owner-neutral projection channel used to refresh the current conversation. */
  conversationProjection?: ArkmeBotConversationProjection
  /** Account-bound opaque key matching the canonical Chat directory item, when Chat owns the conversation. */
  chatSourceKey?: string
  /** Creation time supplied by the Bot service, when available. */
  createdAtMillis?: number
  /** Latest private-chat message time, when the conversation directory has been hydrated. */
  latestMessageAtMillis?: number
  /** Latest Bot-owner activity used for ordering and direct-Bot visibility restoration. */
  conversationListActivityAtMillis?: number
  /** Safe preview of the latest private-chat message. */
  latestMessagePreview?: string
  /** Explicit owner denial clears a previously cached preview immediately. */
  conversationAccessDenied?: true
  /** Unread count projected from the canonical Chat conversation, when Chat owns the Bot conversation. */
  unreadCount?: number
  /** Attention count after applying the canonical Chat notification policy. */
  badgeUnreadCount?: number
  /** Whether new-message notifications are allowed by the canonical Chat policy. */
  notificationAllowed?: boolean
  /** Notification mute projection from the canonical Chat conversation, when available. */
  isMuted?: boolean
  /** Account-bound opaque reference resolved through image.read. */
  avatarRef?: string
}

export interface ArkmeBotList {
  items: ArkmeBotSummary[]
}

/** Browser-safe projection of one Bot private-chat message. */
export interface ArkmeBotConversationMessage {
  /** Owner-local immutable occurrence identity. Subject message IDs and Chat relation IDs are never compared across owners. */
  messageId: string
  /** Optional Record content identity; this is not the Chat relation identity. */
  recordUid?: string
  role: 'user' | 'assistant'
  content: string
  status: string
  createdAtMillis: number
  attachments: ArkmeBotConversationAttachment[]
  /** Account-, owner- and conversation-bound capability; absent for unstable or owner-incomplete messages. */
  messageActionRef?: string
  messageActionCapabilities?: ArkmeMessageActionCapabilities
}

/** Safe attachment metadata; source file identifiers and remote URLs remain Host-owned. */
export interface ArkmeBotConversationAttachment {
  kind: string
  fileName: string
  mimeType: string
  size: number
  durationMillis: number
  width: number
  height: number
  sortOrder: number
}

export interface ArkmeBotConversation {
  messages: ArkmeBotConversationMessage[]
  latestSequence?: number
}

export interface ArkmeBotConversationDirectory {
  items: ArkmeBotSummary[]
}

/** Browser-safe projection of the Flutter desktop Bot settings profile. */
export interface ArkmeBotManageProfile extends ArkmeBotSummary {
  mentionEntryEnabled: boolean
  tokenPreview: string
  canRevealToken: boolean
  tokenRevealEnabled: boolean
  gatewayUrl: string
  webhookUrl: string
  recordCount: number
  webhookSecurity: ArkmeBotWebhookSecurity
  joinedGroups: ArkmeBotJoinedGroup[]
}

export interface ArkmeBotWebhookSecurity {
  keywordEnabled: boolean
  keyword: string
  tokenEnabled: boolean
  ipWhitelistEnabled: boolean
  ipWhitelist: string[]
}

export interface ArkmeBotJoinedGroup {
  title: string
  installedAtMillis: number
}

export interface ArkmeBotNotificationPreference {
  /** `true` means the current Bot direct chat will not receive push notifications. */
  muted: boolean
}

export interface ArkmeBotConversationSendResult {
  userMessage: ArkmeBotConversationMessage
  botMessages: ArkmeBotConversationMessage[]
  status: string
}

export interface ArkmeBotConversationReadResult {
  effectiveReadSequence: number
  unreadCount: number
}

/** Browser-safe AI letter projection used by the unified notification inbox. */
export interface ArkmeAiLetterItem {
  letterId: string
  title: string
  summary: string
  createdAtMillis: number
  unread: boolean
}

export interface ArkmeAiLetterPage {
  items: ArkmeAiLetterItem[]
  nextCursor: number
}

export interface ArkmeAiLetterUnread {
  unreadCount: number
  latestUnread?: ArkmeAiLetterItem
}

export interface ArkmeBotMentionInput {
  botRef: string
  startIndex: number
  length: number
}

export type ArkmeArkoThinkingMode = 'auto' | 'fast' | 'deep'

export type ArkmeArkoExecutionMode = 'auto' | 'cloud' | 'local' | 'cloud_workspace'

export type ArkmeArkoLocalEngineState =
  | 'ready'
  | 'idle'
  | 'starting'
  | 'not_installed'
  | 'downloading'
  | 'installing'
  | 'failed'

// PARITY_SPEC: docs/feature-parity/arko-custom-avatar.md
export const ARKO_FILE_ASSET_REF_PATTERN = /^file_asset:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/

/**
 * Normalize a user-private Arko avatar reference (`""` for default or `file_asset://<uid>`).
 * Returns `undefined` for non-string or unsupported values (including external HTTP/HTTPS/data URLs).
 */
export function normalizeArkoAvatarRef(raw: unknown): string | undefined {
  if (raw === null) return ''
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return ARKO_FILE_ASSET_REF_PATTERN.test(trimmed) ? trimmed : undefined
}

export function extractArkoAvatarAssetUid(raw: unknown): string | undefined {
  const normalized = normalizeArkoAvatarRef(raw)
  if (normalized === undefined || normalized === '') return undefined
  const match = ARKO_FILE_ASSET_REF_PATTERN.exec(normalized)
  return match?.[1]
}

export interface ArkmeArkoProfile {
  displayName: string
  version: number
  thinkingMode?: ArkmeArkoThinkingMode
  /** Stable user-private avatar ref: "" (default) or "file_asset://<uid>". Never a signed URL. */
  avatarRef?: string
  /** True when the server payload explicitly included the avatar field (distinguishes "" reset from partial SSE omission). */
  avatarSpecified?: boolean
}

/** Persist only safe non-expiring Arko profile fields (never signed avatar URLs). */
export function sanitizePersistedArkoProfile(profile: ArkmeArkoProfile): ArkmeArkoProfile {
  const sanitized: ArkmeArkoProfile = {
    displayName: profile.displayName,
    version: profile.version,
    ...(profile.thinkingMode === undefined ? {} : { thinkingMode: profile.thinkingMode }),
  }
  if (profile.avatarSpecified === true) {
    const normalized = normalizeArkoAvatarRef(profile.avatarRef ?? '')
    if (normalized !== undefined) {
      sanitized.avatarRef = normalized
      sanitized.avatarSpecified = true
    }
  } else if (profile.avatarRef !== undefined) {
    const normalized = normalizeArkoAvatarRef(profile.avatarRef)
    if (normalized !== undefined && normalized !== '') {
      sanitized.avatarRef = normalized
    }
  }
  return sanitized
}

/**
 * Merge an incoming Arko profile snapshot with the current snapshot:
 * - Lower versions are always rejected.
 * - Higher versions replace displayName/thinkingMode, update avatarRef when avatarSpecified=true,
 *   and preserve current avatarRef when partial SSE/legacy payloads omit avatar.
 * - Same versions never roll back displayName/thinkingMode, but accept explicit avatar updates/resets
 *   or backfill missing avatar metadata onto legacy cached directory snapshots.
 * Returns `undefined` when the merged profile is unchanged.
 */
export function mergeArkoProfile(
  current: ArkmeArkoProfile | undefined,
  incoming: ArkmeArkoProfile,
): ArkmeArkoProfile | undefined {
  const cleanIncoming = sanitizePersistedArkoProfile(incoming)
  if (current === undefined) return cleanIncoming
  const cleanCurrent = sanitizePersistedArkoProfile(current)
  if (cleanIncoming.version < cleanCurrent.version) return undefined

  let merged: ArkmeArkoProfile
  if (cleanIncoming.version > cleanCurrent.version) {
    merged = {
      displayName: cleanIncoming.displayName,
      version: cleanIncoming.version,
      ...(cleanIncoming.thinkingMode === undefined ? {} : { thinkingMode: cleanIncoming.thinkingMode }),
      ...(cleanIncoming.avatarSpecified === true
        ? { avatarRef: cleanIncoming.avatarRef ?? '', avatarSpecified: true }
        : cleanCurrent.avatarSpecified === true
          ? { avatarRef: cleanCurrent.avatarRef ?? '', avatarSpecified: true }
          : cleanCurrent.avatarRef !== undefined
            ? { avatarRef: cleanCurrent.avatarRef }
            : {}),
    }
  } else {
    // Same version: preserve displayName and thinkingMode (no rollback), only accept explicit avatar authority/backfill.
    if (cleanIncoming.avatarSpecified !== true) return undefined
    merged = {
      displayName: cleanCurrent.displayName,
      version: cleanCurrent.version,
      ...(cleanCurrent.thinkingMode === undefined ? {} : { thinkingMode: cleanCurrent.thinkingMode }),
      avatarRef: cleanIncoming.avatarRef ?? '',
      avatarSpecified: true,
    }
  }

  if (
    merged.displayName === cleanCurrent.displayName
    && merged.version === cleanCurrent.version
    && merged.thinkingMode === cleanCurrent.thinkingMode
    && merged.avatarRef === cleanCurrent.avatarRef
    && merged.avatarSpecified === cleanCurrent.avatarSpecified
  ) {
    return undefined
  }
  return merged
}

/** The Arko profile with the cloud-rendered identity and 「Arko 偏好」 text for the local agent. */
export interface ArkmeArkoPersona {
  profile: ArkmeArkoProfile
  /** Empty when the cloud does not render it yet; the local identity wording is used instead. */
  prompt: string
  promptVersion: string
}

export interface ArkmeArkoSession {
  sessionId: number
  created: boolean
  name: string
}

export interface ArkmeArkoImageInput {
  protocolVersion: 1
  maxImages: number
  maxImageBytes: number
  maxTotalBytes: number
  mimeTypes: readonly string[]
}

export interface ArkmeArkoModelOption extends importModelExecutionMetadata {
  routeKey: string
  displayName: string
  provider: string
  description: string
  costDescription?: string
  recommended: boolean
  selected: boolean
  imageInput?: ArkmeArkoImageInput
}

export interface ArkmeArkoModelCatalog {
  defaultRouteKey: string
  effectiveRouteKey: string
  selectionSource: 'default' | 'personal' | 'unavailable'
  cloudWorkspaceSupported?: boolean
  executionModesSupported?: boolean
  options: ArkmeArkoModelOption[]
}

export type ArkmeArkoMessageRole = 'user' | 'assistant'

export type ArkmeArkoWorkroomStatus =
  | 'running'
  | 'waiting_user'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'desktop_offline'

export interface ArkmeArkoConversationSummary {
  runningCount: number
  waitingUserCount: number
  unreadCompletedCount: number
  unreadFailedCount: number
}

export interface ArkmeArkoConversation {
  sessionId: number
  title: string
  createdAtMillis: number
  updatedAtMillis: number
  status: ArkmeArkoWorkroomStatus
  waitingReason: string
  progressHint: string
  summaryPreview: string
  runUid?: string
  assistantMessageId?: number
  unreadInMain: boolean
  origin: string
  executorKind: string
}

export interface ArkmeArkoConversationPage {
  items: ArkmeArkoConversation[]
  hasMore: boolean
  nextOffset: number
  summary: ArkmeArkoConversationSummary
  unsupported?: boolean
}

export interface ArkmeArkoWorkroomReportCard {
  sourceKind: 'workroom' | 'schedule'
  executorKind?: 'cloud_camellia' | 'desktop_dsh'
  targetSessionId?: number
  workroomId?: string
  runtimeRef?: string
  sessionRef?: string
  desktopName?: string
  taskUid: string
  occurrenceUid: string
  sourceRunUid: string
  title: string
  status: ArkmeArkoWorkroomStatus
  summary: string
  completedAtMillis: number
  targetDeleted: boolean
}

export interface ArkmeArkoDelegationOrigin {
  surface: string
  label: string
  sessionId?: number
  messageId?: number
  runUid?: string
  targetUid?: string
}

export interface ArkmeArkoDelegatedHandoffMeta {
  handoffBrief: string
  instruction: string
  origin?: ArkmeArkoDelegationOrigin
}

export interface ArkmeArkoHistoryItem {
  lifecycleVersion?: number
  messageRef?: string
  orderAtMillis?: number
  sourceType?: number
  messageType?: number
  /** Account-bound authority for private, persisted marks on completed text. */
  localMarkRef?: string
  messageId: number
  sessionId: number
  role: ArkmeArkoMessageRole
  text: string
  contentBlocks?: ArkmeContentBlock[]
  reasoning: string
  createdAtMillis: number
  status: number
  runUid?: string
  runStatus?: string
  retryable?: boolean
  errorCode?: string
  retryOfRunUid?: string
  createdRecordUids: string[]
  /** Original user input Record identity. This is distinct from Agent-created side effects. */
  entryRecordUid?: string
  /** Structured summary report card persisted in main conversation (`type === 4` / `card_kind === 'workroom_report'`). */
  workroomReport?: ArkmeArkoWorkroomReportCard
  /** Handoff metadata attached to a thread's initial message dispatched from Main Arko. */
  delegatedFromMain?: ArkmeArkoDelegatedHandoffMeta
  /** Pending deferred client action (e.g. `client.appearance.theme_preview.v1`) when run is `waiting_tool`. */
  clientAction?: Record<string, unknown>
  /** Host-signed message action capability for one stable persisted message. */
  messageActionRef?: string
  /** Session-bound conversation capability paired with this historical Agent message. */
  messageActionConversationRef?: string
  messageActionCapabilities?: ArkmeMessageActionCapabilities
}

export interface ArkmeAppearanceThemeShareLink {
  sid: string
  url: string
}

export interface ArkmeAppearanceThemeShareDetail {
  sid: string
  url: string
  theme: Record<string, unknown>
  cardLayout?: Record<string, unknown>
  senderDisplayName?: string
  ownerUserId?: number
  auditStatus?: string
}

export interface ArkmeAppearanceThemeMarketItem {
  recordUid: string
  publishedAtMillis: number
  shareSid: string
  shareUrl: string
  name: string
  caption?: string
  theme: Record<string, unknown>
  cardLayout?: Record<string, unknown>
  author: {
    userId?: number
    name: string
    avatar?: string
  }
}

export interface ArkmeAppearanceThemeMarketPage {
  items: ArkmeAppearanceThemeMarketItem[]
  hasMore: boolean
  beforeAt?: number
  afterUid?: string
}

export interface ArkmeArkoHistoryPage {
  items: ArkmeArkoHistoryItem[]
  hasMore: boolean
  nextOffset?: number
}

export interface ArkmeArkoRunProjection {
  runUid: string
  status: string
  retryable: boolean
  errorCode?: string
  retryOfRunUid?: string
  clientAction?: Record<string, unknown>
}

export interface ArkmeArkoAskResult {
  sessionId: number
  userMsgId: number
  assistantMsgId: number
  runUid?: string
  text: string
  reasoning: string
  status: string
  terminal: boolean
  timedOut: boolean
  errorMessage?: string
  createdRecordUids: string[]
  profile?: ArkmeArkoProfile
  run?: ArkmeArkoRunProjection
}

export interface ArkmeArkoRunStatus {
imageInputSupported?:boolean
  sessionId: number
  runUid: string
  status: string
  sequence: number
  surfaceAssistantMsgId: number
  retryable: boolean
  errorCode?: string
  retryOfRunUid?: string
  clientAction?: Record<string, unknown>
}

export interface ArkmeArkoCancelResult {
  sessionId: number
  assistantMsgId: number
  runUid: string
  status: string
}
