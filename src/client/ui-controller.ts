// PARITY_SPEC: docs/feature-parity/statistics-miniapp-platform.md (跨端对齐必读：桌面端 showStatistics(month?) 统一启动器契约，已下线 mode='statistics')
import type { TeamChannel, TeamConversation } from '../team-app-contract.js'
import type { MiniAppLaunchTeamHint } from '../miniapp-deeplink.js'
import { ARKME_DSH_INPUT_TOPIC_KIND, isArkmeDSHInputTopic } from '../topic-policy.js'
import type { TeamWorldTarget } from '../team-world-contract.js'
import type { ExploreItem, ExploreModule } from '../explore-contract.js'
import type { TeamMessageIntent } from './team-messaging-events.js'
import type { ArkmeRecordingSearchIdentity, ArkmeRecordingTarget, ArkmeArkoDelegationOrigin } from '../types.js'
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import { arkmeSourceIdentityKey } from './source-identity.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import type { ArkmeExtensionShareAction } from './extension-share-deeplink.js'
import type { ArkmeWechatImportTarget } from './ArkmeWechatImportSurface.js'
import type { ArkmeDingTalkArchiveTarget } from '../dingtalk-archive-contract.js'
import { wechatImportDirectoryStore } from './wechat-import-store.js'
import { clearDingTalkArchiveSummaryCache, dingTalkArchiveDirectoryStore } from './dingtalk-archive-store.js'
import {
  buildStatisticsMiniAppLaunchParams,
  resolveStatisticsMiniAppExtensionId,
} from './statistics-miniapp-config.js'
import type {
  UnifiedMarketCategory,
  UnifiedMarketHighlightTarget,
  UnifiedMarketSection,
} from './unified-market-model.js'

/** Keep legacy navigation arguments when an old record has no occurrence sequence. */
export function conversationTargetIdentity(item: { recordOwnerUserId?: RecordOwnerId | undefined; sequence?: number | undefined }) {
  return item.sequence && Number.isSafeInteger(item.sequence) && item.sequence > 0
    ? { recordOwnerUserId: item.recordOwnerUserId, sequence: item.sequence }
    : item.recordOwnerUserId
}

function sameWechatImportTarget(
  left: ArkmeWechatImportTarget | undefined,
  right: ArkmeWechatImportTarget | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === 'conversation' && right.kind === 'conversation') {
    return left.conversation.conversationRef === right.conversation.conversationRef
      && left.conversation.name === right.conversation.name
      && left.conversation.isBound === right.conversation.isBound
      && left.conversation.hasBoundChat === right.conversation.hasBoundChat
  }
  return true
}

function sameDingTalkArchiveTarget(
  left: ArkmeDingTalkArchiveTarget | undefined,
  right: ArkmeDingTalkArchiveTarget | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === 'chat' && right.kind === 'chat') {
    return left.chat.scope === right.chat.scope
      && left.chat.cid === right.chat.cid
      && left.chat.chat === right.chat.chat
      && left.contextAround === right.contextAround
  }
  if (left.kind === 'global-search' && right.kind === 'global-search') {
    return left.query === right.query
  }
  return true
}

function sameSelectedSource(left: ArkmeSourceItem | undefined, right: ArkmeSourceItem | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.sourceRef === right.sourceRef && left.sourceKey === right.sourceKey
    && left.kind === right.kind && left.displayName === right.displayName
    && left.accessKind===right.accessKind && left.teamWorkspace?.ref===right.teamWorkspace?.ref && left.teamWorkspace?.jotmoId===right.teamWorkspace?.jotmoId
    && left.peerMemberType === right.peerMemberType
    && left.latestPreview === right.latestPreview && left.activeAtMillis === right.activeAtMillis
    && left.unreadCount === right.unreadCount && left.hasUnreadMention === right.hasUnreadMention && left.unreadMentionKind === right.unreadMentionKind
    && left.badgeUnreadCount === right.badgeUnreadCount
    && left.notificationAllowed === right.notificationAllowed
    && left.directMessageAdmissionApplicable === right.directMessageAdmissionApplicable
    && left.isMuted === right.isMuted && left.isPinned === right.isPinned
    && left.privacyLocked === right.privacyLocked
    && left.chatPolicyUpdatedAtMillis === right.chatPolicyUpdatedAtMillis
    && left.chatNotificationPolicyUpdatedAtMillis === right.chatNotificationPolicyUpdatedAtMillis
    && left.latestActivityAtMillis === right.latestActivityAtMillis && left.latestActivityKind === right.latestActivityKind
    && left.latestPreviewUpdatedAtMillis === right.latestPreviewUpdatedAtMillis
    && left.latestPreviewState === right.latestPreviewState
    && left.previewClearedUnverified === right.previewClearedUnverified
    && left.authoritativePreviewRevision === right.authoritativePreviewRevision
    && left.worldSubscriptionAlertAtMillis === right.worldSubscriptionAlertAtMillis
    && left.worldSubscriptionAlertUnreadCount === right.worldSubscriptionAlertUnreadCount
    && left.latestSequence === right.latestSequence
    && left.avatarRef === right.avatarRef && (left.avatarRefs ?? []).join('|') === (right.avatarRefs ?? []).join('|')
    && JSON.stringify(left.groupAvatar) === JSON.stringify(right.groupAvatar)
}

function sameBot(left: ArkmeBotSummary | undefined, right: ArkmeBotSummary | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.botRef === right.botRef && left.directoryKey === right.directoryKey && left.name === right.name && left.provider === right.provider
    && left.description === right.description && left.status === right.status && left.avatarRef === right.avatarRef
    && left.directChatAvailable === right.directChatAvailable
    && left.privateChatOutboundEnabled === right.privateChatOutboundEnabled
    && left.refreshOnRecordChanges === right.refreshOnRecordChanges
    && left.conversationProjection === right.conversationProjection
    && left.chatSourceKey === right.chatSourceKey
    && left.createdAtMillis === right.createdAtMillis && left.latestMessageAtMillis === right.latestMessageAtMillis
    && left.conversationListActivityAtMillis === right.conversationListActivityAtMillis
    && left.latestMessagePreview === right.latestMessagePreview && left.unreadCount === right.unreadCount
    && left.isMuted === right.isMuted
}

export interface ArkmeArkoSplitWorkroom {
  sessionId: number
  title?: string
}

export interface ArkmeUiState {
  arrangementTargetRef?: string | undefined
  arkoHomeVisitRevision?: number
  arkoHomeExecutionMode?: 'cloud' | 'local'
  arkoThreadSessionId?: number
  arkoThreadTitle?: string
  arkoSplitWorkroom?: ArkmeArkoSplitWorkroom
  arkoSwitcherPinned?: boolean
  arkoDirectoryOpen?: boolean
  wechatImportDirectoryOpen?: boolean
  wechatImportTarget?: ArkmeWechatImportTarget
  dingtalkArchiveDirectoryOpen?: boolean
  dingtalkArchiveTarget?: ArkmeDingTalkArchiveTarget
  composerFocusRevision?: number
  authRevision: number
  chatRevision: number
  recordRevision: number
  topicDirectoryRevision: number
  mode: 'login' | 'source' | 'bot' | 'calls' | 'recordings' | 'recording-favorites' | 'arrangements' | 'recognized-speakers' | 'world' | 'search' | 'extensions' | 'notifications' | 'voiceprint' | 'contact-add' | 'arko' | 'arko-home'
    | 'harness' | 'dingtalk-archive' | 'team' | 'team-hub' | 'explore' | 'wechat-import'
  teamHub?: { tab?: 'space' | 'showcase' | 'manage'; teamJotmoId?: string }
  evidenceRecordTarget?: { revision: number; recordUid: string }
  calendarInitialDate?: string
  exploreModule?: ExploreModule
  exploreTarget?: { revision: number; module: ExploreModule; item: ExploreItem }
  productMode?: 'conversations' | 'contacts'
  selectedSource?: ArkmeSourceItem
  selectedBot?: ArkmeBotSummary
  teamIntent?: TeamMessageIntent
  teamDirectory?: { teamRef?: string; channel?: TeamChannel }
  /** Forces a real conversation-surface commit for every native notification click, including the current source. */
  notificationActivationRevision?: number
  conversationUnreadJumpRevision?: number
  conversationUnreadSelection?: { sourceKey: string }
  conversationTarget?: { sequence?: number; revision: number; itemUid: string; sendAtMillis: number; recordOwnerUserId?: RecordOwnerId; momentId?: string; contextRef?: string; systemRef?: string; transientHighlight?: boolean; openDetail?: boolean; firstUnread?: boolean; unreadLocate?: { deadlineAt: number; through?: number } }
  recordingTarget?: ArkmeRecordingTarget
  recordingFavorite?: { favoriteRef: string; fromNotifications: boolean } | undefined
  recordingReturnDateStamp?: number
  searchTarget?: { revision: number; query: string }
  extensionShareRef?: string
  extensionShareAction?: ArkmeExtensionShareAction
  extensionDetailId?: string
  extensionAuthorFilter?: ArkmeExtensionAuthorFilter
  extensionMarketplaceIntent?: ArkmeMarketplaceNavigationIntent
  miniAppLaunchRequest?: ArkmeMiniAppLaunchRequest
  arkoPrefillDraft?: ArkmeArkoPrefillDraft
  arkoOriginAnchor?: { revision: number; origin: ArkmeArkoDelegationOrigin }
  locationOpen?: boolean
  calendarOpen?: boolean
  worldTarget?: ArkmeWorldViewTarget
  worldTeamTarget?: TeamWorldTarget
  worldInteractionRef?: string
  worldInitialScope?: 'all' | 'mine'
  worldNavigationRevision?: number
  /** Web-only login is an overlay so a logged-out Harness view remains in place. */
  webLoginDialogOpen?: boolean
}

export type ArkmeUiViewState = Omit<ArkmeUiState, 'chatRevision' | 'recordRevision' | 'topicDirectoryRevision'>

function viewStateOf(state: ArkmeUiState): ArkmeUiViewState {
  const { chatRevision: _chatRevision, recordRevision: _recordRevision, topicDirectoryRevision: _topicDirectoryRevision, ...view } = state
  return view
}

export interface ArkmeExtensionAuthorFilter {
  ownerUserId: number
  ownerName: string
}

export interface ArkmeMarketplaceNavigationIntent {
  revision: number
  /** Unified Market v2 routing (preferred) */
  section?: UnifiedMarketSection
  category?: UnifiedMarketCategory
  highlight?: UnifiedMarketHighlightTarget
  forceLatestSort?: boolean
  /** Isolated legacy DSH plugin panel routing */
  legacyDsh?: boolean
  legacyTab?: 'discover' | 'installed' | 'mine' | 'updates'
  /** Legacy fields kept for backward compatibility with existing deep links */
  tab?: 'discover' | 'installed' | 'mine' | 'updates'
  scope?: 'all' | 'desktop' | 'miniapp'
  upgradeOnly?: boolean
  capabilityId?: string
}

export interface ArkmeArkoPrefillDraft {
  revision: number
  text: string
}

export interface ArkmeMiniAppOpenRequest {
  extensionId?: string
  systemSlug?: string
  version?: string
  launchParams?: Record<string, string>
  conversationContext?:
    | { kind: 'direct'; sourceRef: string; titleHint?: string }
    | { kind: 'team_channel'; conversationRef: string; teamSide?: 'team' | 'external'; titleHint?: string }
  singleInstance?: boolean
  launchTeamRef?: string
  launchTeamHint?: MiniAppLaunchTeamHint
  launchSource?: string
  accountKey?: string
  shareUrl?: string
  fallbackWebUrl?: string
  fallbackLabel?: string
  teamLabel?: string
  teamScene?: string
  teamAccentColor?: string
}

export interface ArkmeMiniAppLaunchRequest extends ArkmeMiniAppOpenRequest {
  revision: number
}

export interface ArkmeWorldTarget {
  userId: number
  displayName: string
  avatarRef?: string
  avatarFallback?: { kind: 'phone_default'; colorIndex: number; label: string }
}

export interface ArkmeContactWorldTarget extends ArkmeWorldTarget {
  contactRef: string
}

export type ArkmeWorldViewTarget = ArkmeWorldTarget | ArkmeContactWorldTarget

type ArkmeConversationDestination =
  | { kind: 'team'; intent: TeamMessageIntent }
  | { kind: 'harness' }
  | { kind: 'dingtalk-archive' }
  | { kind: 'notifications' }
  | { kind: 'arko-home' }
  | { kind: 'arko'; threadSessionId?: number; threadTitle?: string }
  | { kind: 'send_to_self' }
  | { kind: 'source'; source: ArkmeSourceItem }
  | { kind: 'bot'; bot: ArkmeBotSummary }

const CONVERSATION_TAB_MODES = new Set<ArkmeUiState['mode']>([
  'arko-home', 'arko', 'harness', 'source', 'bot', 'team', 'notifications', 'dingtalk-archive', 'wechat-import',
])

const ESCAPABLE_TO_ARKO_HOME_MODES = new Set<ArkmeUiState['mode']>([
  'source', 'bot', 'team', 'notifications', 'dingtalk-archive', 'harness', 'arko', 'wechat-import',
])

function sameWorldTarget(left: ArkmeWorldViewTarget | undefined, right: ArkmeWorldViewTarget | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.userId === right.userId && ('contactRef' in left ? left.contactRef : undefined) === ('contactRef' in right ? right.contactRef : undefined) && left.displayName === right.displayName
    && left.avatarRef === right.avatarRef && JSON.stringify(left.avatarFallback) === JSON.stringify(right.avatarFallback)
}

export class ArkmeUiController {
  private state: ArkmeUiState = { authRevision: 0, chatRevision: 0, recordRevision: 0, topicDirectoryRevision: 0, mode: 'login' }
  private viewState: ArkmeUiViewState = viewStateOf(this.state)
  private selfPrivacyRevision = 0
  /** Runtime-only conversation memory. A fresh client always starts in Harness. */
  private lastConversationDestination: ArkmeConversationDestination | undefined
  /** A cloud conversation survives home visits; home is never a conversation-mode target. */
  private lastCloudArko: Extract<ArkmeConversationDestination, { kind: 'arko' }> | undefined
  /** Personal topic selection survives other conversations, but never an account/client session. */
  private readonly lastTeamConversations = new Map<string, TeamConversation>()
  private readonly teamDirectoryScroll = new Map<string, number>()
  private lastSelfSource: ArkmeSourceItem | undefined
  private readonly listeners = new Set<() => void>()
  private settingsOpener: ((section?: ArkmeSettingsSection) => void) | undefined
  private conversationTargetRevision = 0
  private notificationActivationRevision = 0
  private searchTargetRevision = 0
  private exploreTargetRevision = 0
  private recordingTargetRevision = 0
  private extensionMarketplaceIntentRevision = 0
  private miniAppLaunchRevision = 0
  private miniAppHostMountCount = 0
  private arkoPrefillRevision = 0
  private arkoOriginAnchorRevision = 0

  readonly getSnapshot = (): ArkmeUiState => this.state
  /** Navigation and presentation state, stable across projection-only invalidations. */
  readonly getViewSnapshot = (): ArkmeUiViewState => this.viewState
  readonly getChatRevision = (): number => this.state.chatRevision
  readonly getTopicDirectoryRevision = (): number => this.state.topicDirectoryRevision
  readonly getRecordRevision = (): number => this.state.recordRevision
  readonly getSelfPrivacyRevision = (): number => this.selfPrivacyRevision

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  bindSettingsOpener(opener: (section?: ArkmeSettingsSection) => void): () => void {
    this.settingsOpener = opener
    return () => { if (this.settingsOpener === opener) this.settingsOpener = undefined }
  }

  openDshSettings(section?: ArkmeSettingsSection): void {
    this.settingsOpener?.(section)
  }

  registerMiniAppHost(): () => void {
    this.miniAppHostMountCount += 1
    let active = true
    return () => {
      if (!active) return
      active = false
      this.miniAppHostMountCount = Math.max(0, this.miniAppHostMountCount - 1)
    }
  }

  hasMiniAppHost(): boolean {
    return this.miniAppHostMountCount > 0
  }

  openMiniApp(request: ArkmeMiniAppOpenRequest): void {
    const extensionId = request.extensionId?.trim() ?? ''
    const systemSlug = request.systemSlug?.trim() ?? ''
    if (extensionId === '' && systemSlug === '') throw new TypeError('小程序 ID 或系统组件标识不能为空')
    const version = request.version?.trim()
    const launchTeamRef = request.launchTeamRef?.trim()
    const launchTeamHint = request.launchTeamHint
    const launchSource = request.launchSource?.trim()
    const accountKey = request.accountKey?.trim()
    const shareUrl = request.shareUrl?.trim()
    const fallbackWebUrl = request.fallbackWebUrl?.trim()
    const fallbackLabel = request.fallbackLabel?.trim()
    const teamLabel = request.teamLabel?.trim()
    const teamScene = request.teamScene?.trim()
    const teamAccentColor = request.teamAccentColor?.trim()
    this.publish({
      ...this.state,
      miniAppLaunchRequest: {
        revision: ++this.miniAppLaunchRevision,
        ...(extensionId ? { extensionId } : {}),
        ...(systemSlug ? { systemSlug } : {}),
        ...(version ? { version } : {}),
        ...(request.launchParams === undefined ? {} : { launchParams: { ...request.launchParams } }),
        ...(request.conversationContext === undefined ? {} : { conversationContext: { ...request.conversationContext } }),
        ...(request.singleInstance === true ? { singleInstance: true } : {}),
        ...(launchTeamRef ? { launchTeamRef } : {}),
        ...(launchTeamHint === undefined ? {} : { launchTeamHint: { ...launchTeamHint } }),
        ...(launchSource ? { launchSource } : {}),
        ...(accountKey ? { accountKey } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(fallbackWebUrl ? { fallbackWebUrl } : {}),
        ...(fallbackLabel ? { fallbackLabel } : {}),
        ...(teamLabel ? { teamLabel } : {}),
        ...(teamScene ? { teamScene } : {}),
        ...(teamAccentColor ? { teamAccentColor } : {}),
      },
    })
  }

  dismissMiniAppLaunch(revision?: number): void {
    if (this.state.miniAppLaunchRequest === undefined) return
    if (revision !== undefined && this.state.miniAppLaunchRequest.revision !== revision) return
    const { miniAppLaunchRequest: _launch, ...rest } = this.state
    this.publish(rest)
  }

  focusSendToSelf(focusComposer = false): void {
    this.leaveContacts()
    this.lastSelfSource = undefined
    this.lastConversationDestination = { kind: 'send_to_self' }
    const { selectedSource: _selectedSource, selectedBot: _selectedBot, conversationTarget: _conversationTarget,
      calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'source', ...(focusComposer ? { composerFocusRevision: (this.state.composerFocusRevision ?? 0) + 1 } : {}) })
  }

  resumeSendToSelf(): void {
    if (this.lastSelfSource === undefined) this.focusSendToSelf()
    else this.selectSource(this.lastSelfSource)
  }

  /** Read-only access for previews; does not activate or change the remembered topic. */
  getRememberedSelfSource(): ArkmeSourceItem | undefined { return this.lastSelfSource }

  private rememberSelfSource(source: ArkmeSourceItem): void {
    if (source.kind === 'topic' || source.kind === 'default_category') this.lastSelfSource = source
    else if (source.kind === 'send_to_self') this.lastSelfSource = undefined
  }

  authChanged(authenticated = false, resetSelection = false): void {
    this.leaveContacts()
    if (!authenticated || resetSelection) {
      this.closeLocation()
      wechatImportDirectoryStore.invalidate()
      dingTalkArchiveDirectoryStore.invalidate()
      clearDingTalkArchiveSummaryCache()
    }
    if (authenticated) {
      if (resetSelection) {
        this.lastConversationDestination = undefined
        this.lastCloudArko = undefined
        this.lastSelfSource = undefined
        this.lastTeamConversations.clear(); this.teamDirectoryScroll.clear()
      }
      const { selectedSource: _selectedSource, selectedBot: _selectedBot, conversationTarget: _conversationTarget, searchTarget: _searchTarget, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, webLoginDialogOpen: _dialogFromSelection, arkoThreadSessionId: _arkoThreadSessionId, arkoThreadTitle: _arkoThreadTitle, arkoSplitWorkroom: _arkoSplitWorkroom, arkoPrefillDraft: _arkoPrefillDraft, extensionMarketplaceIntent: _extensionMarketplaceIntent, miniAppLaunchRequest: _miniAppLaunchRequest, wechatImportDirectoryOpen: _wechatDirFromSelection, wechatImportTarget: _wechatTargetFromSelection, dingtalkArchiveDirectoryOpen: _dingtalkDirFromSelection, dingtalkArchiveTarget: _dingtalkTargetFromSelection, ...stateWithoutSelection } = this.state
      const { calendarOpen: _activeCalendar, productMode: _activeProductMode, webLoginDialogOpen: _dialogFromCalendar, ...stateWithoutCalendar } = this.state
      const state = resetSelection ? stateWithoutSelection : stateWithoutCalendar
      const startsClientConversation = state.mode === 'login'
      const resetToArkoHome = startsClientConversation || (resetSelection && (state.mode === 'team' || state.mode === 'bot' || state.mode === 'dingtalk-archive' || state.mode === 'wechat-import'))
      if (startsClientConversation) this.lastConversationDestination = { kind: 'arko-home' }
      this.publish({
        ...state,
        mode: resetToArkoHome ? 'arko-home' : state.mode,
        ...(resetSelection ? { arkoHomeExecutionMode: 'cloud' as const } : {}),
        ...(resetToArkoHome ? { arkoHomeVisitRevision: (this.state.arkoHomeVisitRevision ?? 0) + 1 } : {}),
        authRevision: this.state.authRevision + 1,
        conversationUnreadJumpRevision: 0,
      })
      return
    }
    this.lastConversationDestination = undefined
    this.lastCloudArko = undefined
    this.lastSelfSource = undefined
    this.lastTeamConversations.clear(); this.teamDirectoryScroll.clear()
    const { selectedSource: _selectedSource, selectedBot: _selectedBot, conversationTarget: _conversationTarget, searchTarget: _searchTarget, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, webLoginDialogOpen: _webLoginDialogOpen, arkoThreadSessionId: _arkoThreadSessionId, arkoThreadTitle: _arkoThreadTitle, arkoSplitWorkroom: _arkoSplitWorkroom, arkoSwitcherPinned: _arkoSwitcherPinned, arkoPrefillDraft: _arkoPrefillDraft, extensionMarketplaceIntent: _extensionMarketplaceIntent, miniAppLaunchRequest: _miniAppLaunchRequest, wechatImportDirectoryOpen: _wechatDirLogout, wechatImportTarget: _wechatTargetLogout, dingtalkArchiveDirectoryOpen: _dingtalkDirLogout, dingtalkArchiveTarget: _dingtalkTargetLogout, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'login',
      arkoHomeExecutionMode: 'cloud',
      authRevision: this.state.authRevision + 1,
        conversationUnreadJumpRevision: 0,
    })
  }

  chatChanged(): void {
    this.publish({ ...this.state, chatRevision: this.state.chatRevision + 1 })
  }

  topicDirectoryChanged(): void {
    this.publish({ ...this.state, topicDirectoryRevision: this.state.topicDirectoryRevision + 1 })
  }

  recordChanged(): void {
    this.publish({ ...this.state, recordRevision: this.state.recordRevision + 1 })
  }

  selfPrivacyChanged(): void {
    this.selfPrivacyRevision += 1
    for (const listener of this.listeners) listener()
  }

  showLogin(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, webLoginDialogOpen: _webLoginDialogOpen, ...rest } = this.state
    this.publish({ ...rest, mode: 'login' })
  }

  openWebLoginDialog(): void {
    if (this.state.webLoginDialogOpen === true) return
    this.publish({ ...this.state, webLoginDialogOpen: true })
  }

  closeWebLoginDialog(): void {
    if (this.state.webLoginDialogOpen !== true) return
    const { webLoginDialogOpen: _webLoginDialogOpen, ...rest } = this.state
    this.publish(rest)
  }

  showRecordings(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, recordingReturnDateStamp: _recordingReturnDateStamp, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recordings' })
  }

  showRecordingFavorites(favoriteRef?: string, fromNotifications = false): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recording-favorites', recordingFavorite: favoriteRef ? { favoriteRef, fromNotifications } : undefined })
  }

  showRecordingFavoriteSource(atMillis: number, identityHash: string): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recordings', recordingTarget: { dateStamp: atMillis, startAtMillis: atMillis, identityHash, revision: ++this.recordingTargetRevision } })
  }

  showCalls(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'calls' })
  }

  showArrangements(arrangementTargetRef?: string | undefined): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'arrangements', arrangementTargetRef })
  }

  showCalendar(): void {
    this.leaveContacts()
    if (this.state.calendarOpen === true) {
      const { calendarInitialDate: _calendarInitialDate, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
      this.publish(rest)
      return
    }
    const { calendarInitialDate: _calendarInitialDate, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, calendarOpen: true })
  }

  hideCalendar(): void {
    const { calendarInitialDate: _calendarInitialDate, calendarOpen: _calendarOpen, ...rest } = this.state
    this.publish(rest)
  }

  showTeamHub(opts: { tab?: 'space' | 'showcase' | 'manage'; teamJotmoId?: string } = {}): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'team-hub',
      teamHub: {
        ...(opts.tab ? { tab: opts.tab } : {}),
        ...(opts.teamJotmoId ? { teamJotmoId: opts.teamJotmoId } : {}),
      },
    })
  }

  showWorld(scope: 'all' | 'mine' = 'all'): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, worldTarget: _worldTarget, worldTeamTarget: _team, worldInteractionRef: _worldInteractionRef, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'world', worldInitialScope: scope, worldNavigationRevision: (this.state.worldNavigationRevision ?? 0) + 1 })
  }

  showWorldInteraction(interactionRef: string): void {
    this.showWorld()
    this.publish({ ...this.state, worldInteractionRef: interactionRef })
  }

  showUserWorld(target: ArkmeWorldTarget): void {
    this.leaveContacts()
    if (!Number.isSafeInteger(target.userId) || target.userId <= 0) throw new TypeError('世界用户 ID 必须是正整数')
    const displayName = target.displayName.replace(/\s+/g, ' ').trim()
    if (displayName === '') throw new TypeError('世界用户名不能为空')
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, worldTeamTarget: _team, worldInteractionRef: _worldInteractionRef, productMode: _productMode, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'world',
      worldTarget: { ...target, displayName },
    })
  }

  showContactWorld(target: ArkmeContactWorldTarget): void {
    if (target.contactRef.trim() === '') throw new TypeError('联系人引用不能为空')
    this.showUserWorld(target)
  }

  showTeamWorld(target: TeamWorldTarget): void {
    const jotmoId = target.jotmoId.trim(), name = target.name.trim()
    if (!jotmoId || jotmoId.length > 128 || !name) throw new TypeError('团队世界身份无效')
    if (this.state.mode !== 'world') this.showWorld()
    const { worldTarget: _target, ...rest } = this.state
    this.publish({ ...rest, worldTeamTarget: { ...target, jotmoId, name } })
  }

  backFromWorld(): void {
    if (this.state.mode === 'world' && this.state.worldTeamTarget?.returnTeamRef) {
      arkmeContactsTab.select({ kind: 'team', teamRef: this.state.worldTeamTarget.returnTeamRef })
      this.showContacts()
      return
    }
    if (this.state.mode === 'world' && this.state.worldTeamTarget) {
      const { worldTeamTarget: _team, ...rest } = this.state
      this.publish(rest)
      return
    }
    const target = this.state.worldTarget
    if (this.state.mode === 'world' && target !== undefined && 'contactRef' in target) {
      arkmeContactsTab.select({ kind: 'contact', contactRef: target.contactRef })
      this.showContacts()
      return
    }
    if (this.state.mode === 'world' && target) {
      const { worldTarget: _target, ...rest } = this.state
      this.publish(rest)
      return
    }
    this.showWorld()
  }

  showStatistics(month?: string): void {
    const extensionId = resolveStatisticsMiniAppExtensionId()
    const launchParams = buildStatisticsMiniAppLaunchParams(month)
    if (this.state.calendarOpen) {
      const { calendarOpen: _calendar, ...rest } = this.state
      this.publish(rest)
    }
    this.openMiniApp({
      extensionId,
      launchSource: 'statistics',
      launchParams,
    })
  }

  openEvidenceRecord(recordUid: string): void {
    const trimmed = recordUid.trim()
    if (!trimmed) return
    this.publish({
      ...this.state,
      evidenceRecordTarget: {
        revision: (this.state.evidenceRecordTarget?.revision ?? 0) + 1,
        recordUid: trimmed,
      },
    })
  }

  dismissEvidenceRecord(revision?: number): void {
    if (!this.state.evidenceRecordTarget) return
    if (revision !== undefined && this.state.evidenceRecordTarget.revision !== revision) return
    const { evidenceRecordTarget: _ev, ...rest } = this.state
    this.publish(rest)
  }

  openCalendarDate(date: string): void {
    this.leaveContacts()
    const { productMode: _product, ...rest } = this.state
    this.publish({ ...rest, calendarOpen: true, calendarInitialDate: date })
  }

  openLocation(): void { this.publish({ ...this.state, locationOpen: true }) }

  closeLocation(): void {
    const { locationOpen: _locationOpen, ...rest } = this.state
    this.publish(rest)
  }

  showExplore(module: ExploreModule): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, exploreTarget: _exploreTarget, ...rest } = this.state
    this.publish({ ...rest, mode: 'explore', exploreModule: module })
  }

  showExploreEntity(item: ExploreItem): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'explore',
      exploreModule: 'relations',
      exploreTarget: { revision: ++this.exploreTargetRevision, module: 'relations', item },
    })
  }

  consumeExploreTarget(revision: number): void {
    if (this.state.exploreTarget?.revision !== revision) return
    const { exploreTarget: _exploreTarget, ...rest } = this.state
    this.publish(rest)
  }

  showRecordingTarget(dateStamp: number, startAtMillis: number, segment?: ArkmeRecordingSearchIdentity, window?: import('../types.js').ArkmeRecordingWindow, transcriptSearchQuery?: string): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingReturnDateStamp: _recordingReturnDateStamp, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recordings', recordingTarget: {
      dateStamp, startAtMillis, ...(window ? { window } : {}), ...(segment === undefined ? {} : { segment }),
      ...(transcriptSearchQuery === undefined ? {} : { transcriptSearchQuery, revision: ++this.recordingTargetRevision }),
    } })
  }

  showRecordingSummaryTarget(dateStamp: number, versionId?: string, window?: import('../types.js').ArkmeRecordingWindow): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingReturnDateStamp: _recordingReturnDateStamp, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recordings', recordingTarget: { revision: ++this.recordingTargetRevision, dateStamp, startAtMillis: dateStamp, ...(window ? { window } : {}), summary: { ...(versionId ? { versionId } : {}) } } })
  }
  showRecordingTimelineTarget(dateStamp: number, versionId?: string, window?: import('../types.js').ArkmeRecordingWindow): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingReturnDateStamp: _recordingReturnDateStamp, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recordings', recordingTarget: { revision: ++this.recordingTargetRevision, dateStamp, startAtMillis: dateStamp, ...(window ? { window } : {}), timeline: { ...(versionId ? { versionId } : {}) } } })
  }


  showSearch(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, searchTarget: _searchTarget, ...rest } = this.state
    this.publish({ ...rest, mode: 'search' })
  }

  showTagSearch(tagText: string): void {
    const normalized = tagText.trim().replace(/^[#＃]+/u, '').trim()
    if (normalized === '') throw new TypeError('搜索标签不能为空')
    this.publish({
      ...this.state,
      searchTarget: { revision: ++this.searchTargetRevision, query: `#${normalized}` },
    })
  }

  openQuickLauncher(initialQuery = ''): void {
    this.publish({
      ...this.state,
      searchTarget: { revision: ++this.searchTargetRevision, query: initialQuery },
    })
  }

  consumeSearchTarget(revision: number): void {
    if (this.state.searchTarget?.revision !== revision) return
    const { searchTarget: _searchTarget, ...rest } = this.state
    this.publish(rest)
  }

  showVoiceprint(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'voiceprint' })
  }

  showRecognizedSpeakers(returnDateStamp?: number): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, recordingReturnDateStamp: _recordingReturnDateStamp, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'recognized-speakers', ...(returnDateStamp === undefined ? {} : { recordingReturnDateStamp: returnDateStamp }) })
  }

  showExtensions(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    const { extensionShareRef: _extensionShareRef, extensionShareAction: _extensionShareAction, extensionDetailId: _extensionDetailId, extensionAuthorFilter: _extensionAuthorFilter, extensionMarketplaceIntent: _extensionMarketplaceIntent, ...withoutExtensionIntent } = rest
    this.publish({ ...withoutExtensionIntent, mode: 'extensions' })
  }

  showMarketplace(options: Omit<ArkmeMarketplaceNavigationIntent, 'revision'> = {}): void {
    this.leaveContacts()
    const {
      selectedSource: _selectedSource,
      recordingTarget: _recordingTarget,
      calendarOpen: _calendarOpen,
      productMode: _productMode,
      extensionShareRef: _extensionShareRef,
      extensionShareAction: _extensionShareAction,
      extensionDetailId: _extensionDetailId,
      extensionAuthorFilter: _extensionAuthorFilter,
      extensionMarketplaceIntent: _extensionMarketplaceIntent,
      webLoginDialogOpen: _webLoginDialogOpen,
      ...rest
    } = this.state
    const capabilityId = options.capabilityId?.trim()
    this.publish({
      ...rest,
      mode: 'extensions',
      extensionMarketplaceIntent: {
        revision: ++this.extensionMarketplaceIntentRevision,
        ...(options.section === undefined ? {} : { section: options.section }),
        ...(options.category === undefined ? {} : { category: options.category }),
        ...(options.highlight === undefined ? {} : { highlight: options.highlight }),
        ...(options.forceLatestSort === undefined ? {} : { forceLatestSort: options.forceLatestSort }),
        ...(options.legacyDsh === undefined ? {} : { legacyDsh: options.legacyDsh }),
        ...(options.legacyTab === undefined ? {} : { legacyTab: options.legacyTab }),
        ...(options.tab === undefined ? {} : { tab: options.tab }),
        ...(options.scope === undefined ? {} : { scope: options.scope }),
        ...(options.upgradeOnly === undefined ? {} : { upgradeOnly: options.upgradeOnly }),
        ...(capabilityId ? { capabilityId } : {}),
      },
    })
  }

  showAuthorExtensions(ownerUserId: number, ownerName: string): void {
    this.leaveContacts()
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) throw new TypeError('插件作者用户 ID 必须是正整数')
    const normalizedOwnerName = ownerName.replace(/\s+/g, ' ').trim()
    if (normalizedOwnerName === '') throw new TypeError('插件作者名称不能为空')
    const {
      selectedSource: _selectedSource,
      recordingTarget: _recordingTarget,
      calendarOpen: _calendarOpen,
      productMode: _productMode,
      extensionShareRef: _extensionShareRef,
      extensionShareAction: _extensionShareAction,
      extensionDetailId: _extensionDetailId,
      extensionMarketplaceIntent: _extensionMarketplaceIntent,
      ...rest
    } = this.state
    this.publish({
      ...rest,
      mode: 'extensions',
      extensionAuthorFilter: { ownerUserId, ownerName: normalizedOwnerName },
    })
  }

  showExtensionDetail(extensionId: string): void {
    this.leaveContacts()
    const normalized = extensionId.trim()
    if (normalized === '') throw new TypeError('插件 ID 不能为空')
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, extensionShareRef: _extensionShareRef, extensionShareAction: _extensionShareAction, extensionAuthorFilter: _extensionAuthorFilter, extensionMarketplaceIntent: _extensionMarketplaceIntent, ...rest } = this.state
    this.publish({ ...rest, mode: 'extensions', extensionDetailId: normalized })
  }

  showTeamConversation(intent: TeamMessageIntent): void {
    this.leaveContacts()
    let folder: ArkmeUiState['teamDirectory']
    if (intent.kind === 'team') {
      folder = { teamRef: intent.teamRef, ...(intent.channel ? { channel: intent.channel } : {}) }
      const remembered = intent.channel && this.lastTeamConversations.get(intent.channel.jotmoId)
      if (remembered && intent.channel) intent = { kind: 'conversation', conversation: { ...remembered, channel: intent.channel } }
    }
    if (intent.kind === 'conversation' && intent.conversation.side === 'team') {
      const c = intent.conversation
      folder = { teamRef: c.channel.teamRef, channel: c.channel }
      this.lastTeamConversations.set(c.channel.jotmoId, c)
    } else if (intent.kind === 'inbox' && intent.side === 'team') folder = {}
    this.lastConversationDestination = { kind: 'team', intent }
    const { selectedSource: _source, selectedBot: _bot, calendarOpen: _calendar, productMode: _productMode, teamDirectory: _folder, wechatImportDirectoryOpen: _wechatDir, ...rest } = this.state
    this.publish({ ...rest, mode: 'team', teamIntent: intent, ...(folder ? {teamDirectory:folder} : {}) })
  }

  resolveTeamDirectory(teamRef: string, channel: TeamChannel): void {
    if ((this.state.mode !== 'team' && !(this.state.mode==='source'&&this.state.selectedSource?.accessKind==='team_delegation')) || this.state.teamDirectory?.teamRef !== teamRef) return
    const remembered = this.lastTeamConversations.get(channel.jotmoId)
    const intent = this.state.teamIntent
    if (remembered && intent?.kind === 'team' && intent.teamRef === teamRef) {
      this.showTeamConversation({kind:'conversation',conversation:{...remembered,channel}})
    } else this.publish({...this.state,teamDirectory:{teamRef:channel.teamRef,channel}})
  }

  closeTeamDirectory(): void {
    const {teamDirectory: _folder,...rest}=this.state
    this.publish(rest)
  }
  forgetTeamConversation(channel: TeamChannel): void {
    this.lastTeamConversations.delete(channel.jotmoId)
  }
  readTeamDirectoryScroll(key: string): number { return this.teamDirectoryScroll.get(key) ?? 0 }
  rememberTeamDirectoryScroll(key: string, top: number): void { this.teamDirectoryScroll.set(key, top) }

  showConversations(): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, arkoThreadSessionId: _arkoThreadSessionId, arkoThreadTitle: _arkoThreadTitle, ...rest } = this.state
    const destination = this.lastConversationDestination
    if (destination?.kind === 'team') { this.showTeamConversation(destination.intent); return }
    this.publish({
      ...rest,
      mode: destination === undefined ? 'arko-home' : destination.kind === 'send_to_self' ? 'source' : destination.kind,
      ...(destination?.kind === 'source' ? { selectedSource: destination.source } : {}),
      ...(destination?.kind === 'bot' ? { selectedBot: destination.bot } : {}),
      ...(destination?.kind === 'arko' && destination.threadSessionId !== undefined ? { arkoThreadSessionId: destination.threadSessionId } : {}),
      ...(destination?.kind === 'arko' && destination.threadTitle !== undefined ? { arkoThreadTitle: destination.threadTitle } : {}),
    })
  }

  showArkoHome(options?: { resetVisit?: boolean }): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'arko-home' }
    const {
      selectedSource: _selectedSource,
      selectedBot: _selectedBot,
      recordingTarget: _recordingTarget,
      calendarOpen: _calendarOpen,
      productMode: _productMode,
      conversationTarget: _conversationTarget,
      conversationUnreadSelection: _unreadSelection,
      webLoginDialogOpen: _webLoginDialogOpen,
      arkoThreadSessionId: _arkoThreadSessionId,
      arkoThreadTitle: _arkoThreadTitle,
      arkoSplitWorkroom: _arkoSplitWorkroom,
      ...rest
    } = this.state
    const resetVisit = options?.resetVisit !== false
    this.publish({
      ...rest,
      mode: 'arko-home',
      ...(resetVisit ? { arkoHomeVisitRevision: (this.state.arkoHomeVisitRevision ?? 0) + 1 } : {}),
    })
  }

  setArkoHomeExecutionMode(mode: 'cloud' | 'local'): void {
    this.publish({ ...this.state, arkoHomeExecutionMode: mode })
  }

  /** Conversation-mode switches restore a cloud conversation, keeping the header at the top. */
  resumeCloudArko(): void {
    this.setArkoHomeExecutionMode('cloud')
    const previous = this.lastCloudArko
    if (previous?.threadSessionId !== undefined) this.showArkoThread(previous.threadSessionId, previous.threadTitle)
    else this.showArko()
  }

  activateConversationsTab(): void {
    const onConversationsTab = this.state.calendarOpen !== true
      && this.state.productMode !== 'contacts'
      && CONVERSATION_TAB_MODES.has(this.state.mode)
    if (onConversationsTab) {
      this.showArkoHome({ resetVisit: true })
      return
    }
    this.showConversations()
  }

  isEscapableToArkoHome(): boolean {
    return this.state.calendarOpen !== true
      && this.state.productMode !== 'contacts'
      && ESCAPABLE_TO_ARKO_HOME_MODES.has(this.state.mode)
  }

  showNotifications(): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'notifications' }
    const { selectedSource: _selectedSource, selectedBot: _selectedBot, recordingTarget: _recordingTarget,
      calendarOpen: _calendarOpen, productMode: _productMode, conversationTarget: _conversationTarget,
      extensionShareRef: _extensionShareRef, extensionShareAction: _extensionShareAction,
      extensionDetailId: _extensionDetailId, extensionAuthorFilter: _extensionAuthorFilter,
      extensionMarketplaceIntent: _extensionMarketplaceIntent,
      webLoginDialogOpen: _webLoginDialogOpen, ...rest } = this.state
    this.publish({ ...rest, mode: 'notifications' })
  }

  locateNextUnreadConversation(): void {
    this.showConversations()
    this.publish({ ...this.state, conversationUnreadJumpRevision: (this.state.conversationUnreadJumpRevision ?? 0) + 1 })
  }

  showContacts(): void {
    const { recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, worldTarget: _worldTarget, ...rest } = this.state
    this.publish({ ...rest, mode: 'source', productMode: 'contacts' })
  }

  showContactAdd(): void {
    this.leaveContacts()
    const { productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'contact-add' })
  }

  showArko(): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'arko' }
    this.lastCloudArko = this.lastConversationDestination
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, arkoThreadSessionId: _arkoThreadSessionId, arkoThreadTitle: _arkoThreadTitle, ...rest } = this.state
    this.publish({ ...rest, mode: 'arko' })
  }

  showArkoOrigin(origin: ArkmeArkoDelegationOrigin): void {
    this.leaveContacts()
    if (origin.surface === 'arko_thread' && origin.sessionId !== undefined && Number.isSafeInteger(origin.sessionId) && origin.sessionId > 0) {
      const normalizedTitle = origin.label?.trim() || undefined
      this.lastConversationDestination = {
        kind: 'arko',
        threadSessionId: origin.sessionId,
        ...(normalizedTitle === undefined ? {} : { threadTitle: normalizedTitle }),
      }
      this.lastCloudArko = this.lastConversationDestination
      const {
        selectedSource: _selectedSource,
        calendarOpen: _calendarOpen,
        productMode: _productMode,
        arkoSplitWorkroom: _arkoSplitWorkroom,
        arkoThreadSessionId: _arkoThreadSessionId,
        arkoThreadTitle: _arkoThreadTitle,
        ...rest
      } = this.state
      this.publish({
        ...rest,
        mode: 'arko',
        arkoHomeExecutionMode: 'cloud',
        arkoThreadSessionId: origin.sessionId,
        ...(normalizedTitle === undefined ? {} : { arkoThreadTitle: normalizedTitle }),
        arkoOriginAnchor: { revision: ++this.arkoOriginAnchorRevision, origin },
      })
      return
    }
    this.lastConversationDestination = { kind: 'arko' }
    this.lastCloudArko = this.lastConversationDestination
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, arkoThreadSessionId: _arkoThreadSessionId, arkoThreadTitle: _arkoThreadTitle, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'arko',
      arkoHomeExecutionMode: 'cloud',
      arkoOriginAnchor: { revision: ++this.arkoOriginAnchorRevision, origin },
    })
  }

  consumeArkoOriginAnchor(revision: number): void {
    if (this.state.arkoOriginAnchor?.revision !== revision) return
    const { arkoOriginAnchor: _anchor, ...rest } = this.state
    this.publish(rest)
  }

  showArkoWithPrefill(prompt: string): void {
    const text = prompt.trim()
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'arko' }
    this.lastCloudArko = this.lastConversationDestination
    const {
      selectedSource: _selectedSource,
      calendarOpen: _calendarOpen,
      productMode: _productMode,
      arkoThreadSessionId: _arkoThreadSessionId,
      arkoThreadTitle: _arkoThreadTitle,
      extensionShareRef: _extensionShareRef,
      extensionShareAction: _extensionShareAction,
      extensionDetailId: _extensionDetailId,
      extensionAuthorFilter: _extensionAuthorFilter,
      extensionMarketplaceIntent: _extensionMarketplaceIntent,
      ...rest
    } = this.state
    this.publish({
      ...rest,
      mode: 'arko',
      arkoHomeExecutionMode: 'cloud',
      ...(text === '' ? {} : { arkoPrefillDraft: { revision: ++this.arkoPrefillRevision, text } }),
    })
  }

  consumeArkoPrefillDraft(revision: number): void {
    if (this.state.arkoPrefillDraft?.revision !== revision) return
    const { arkoPrefillDraft: _draft, ...rest } = this.state
    this.publish(rest)
  }

  showArkoThread(sessionId: number, title?: string): void {
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
      this.showArko()
      return
    }
    this.leaveContacts()
    const normalizedTitle = title?.trim() || undefined
    this.lastConversationDestination = {
      kind: 'arko',
      threadSessionId: sessionId,
      ...(normalizedTitle === undefined ? {} : { threadTitle: normalizedTitle }),
    }
    this.lastCloudArko = this.lastConversationDestination
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, productMode: _productMode, arkoSplitWorkroom: _arkoSplitWorkroom, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'arko',
      arkoThreadSessionId: sessionId,
      ...(normalizedTitle === undefined ? {} : { arkoThreadTitle: normalizedTitle }),
    })
  }

  updateArkoThreadTitle(sessionId: number, title: string): void {
    const normalizedTitle = title.trim()
    if (this.lastCloudArko?.threadSessionId === sessionId) {
      this.lastCloudArko = { ...this.lastCloudArko, threadTitle: normalizedTitle }
    }
    let next = this.state
    let changed = false
    if (this.state.arkoThreadSessionId === sessionId && this.state.arkoThreadTitle !== normalizedTitle) {
      next = { ...next, arkoThreadTitle: normalizedTitle }
      changed = true
      if (this.lastConversationDestination?.kind === 'arko' && this.lastConversationDestination.threadSessionId === sessionId) {
        this.lastConversationDestination = { ...this.lastConversationDestination, threadTitle: normalizedTitle }
      }
    }
    if (this.state.arkoSplitWorkroom?.sessionId === sessionId && this.state.arkoSplitWorkroom.title !== normalizedTitle) {
      next = { ...next, arkoSplitWorkroom: { sessionId, title: normalizedTitle } }
      changed = true
    }
    if (changed) this.publish(next)
  }

  openArkoSplitWorkroom(sessionId: number, title?: string): void {
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return
    const normalizedTitle = title?.trim() || undefined
    this.publish({
      ...this.state,
      arkoSplitWorkroom: { sessionId, ...(normalizedTitle === undefined ? {} : { title: normalizedTitle }) },
    })
  }

  closeArkoSplitWorkroom(): void {
    if (this.state.arkoSplitWorkroom === undefined) return
    const { arkoSplitWorkroom: _split, ...rest } = this.state
    this.publish(rest)
  }

  setArkoSwitcherPinned(pinned: boolean): void {
    if ((this.state.arkoSwitcherPinned === true) === pinned) return
    this.publish({ ...this.state, arkoSwitcherPinned: pinned })
  }

  openArkoDirectory(): void {
    if (this.state.arkoDirectoryOpen === true) return
    const { teamDirectory: _teamDir, wechatImportDirectoryOpen: _wechatDir, dingtalkArchiveDirectoryOpen: _dingtalkDir, ...rest } = this.state
    this.publish({ ...rest, arkoDirectoryOpen: true })
  }

  closeArkoDirectory(): void {
    if (!this.state.arkoDirectoryOpen) return
    const { arkoDirectoryOpen: _arkoDir, ...rest } = this.state
    this.publish(rest)
  }

  openWechatImportDirectory(): void {
    if (this.state.wechatImportDirectoryOpen === true) return
    const { teamDirectory: _teamDir, arkoDirectoryOpen: _arkoDir, dingtalkArchiveDirectoryOpen: _dingtalkDir, ...rest } = this.state
    this.publish({ ...rest, wechatImportDirectoryOpen: true })
  }

  closeWechatImportDirectory(): void {
    if (!this.state.wechatImportDirectoryOpen) return
    const { wechatImportDirectoryOpen: _wechatDir, ...rest } = this.state
    this.publish(rest)
  }

  showWechatImport(target: ArkmeWechatImportTarget): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, selectedBot: _selectedBot, conversationTarget: _conversationTarget,
      calendarOpen: _calendarOpen, productMode: _productMode, teamDirectory: _teamDir, arkoDirectoryOpen: _arkoDir, dingtalkArchiveDirectoryOpen: _dingtalkDir, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'wechat-import',
      wechatImportDirectoryOpen: true,
      wechatImportTarget: target,
    })
  }

  openDingTalkArchiveDirectory(): void {
    if (this.state.dingtalkArchiveDirectoryOpen === true) return
    const { teamDirectory: _teamDir, arkoDirectoryOpen: _arkoDir, wechatImportDirectoryOpen: _wechatDir, ...rest } = this.state
    this.publish({ ...rest, dingtalkArchiveDirectoryOpen: true })
  }

  closeDingTalkArchiveDirectory(): void {
    if (!this.state.dingtalkArchiveDirectoryOpen) return
    const { dingtalkArchiveDirectoryOpen: _dingtalkDir, ...rest } = this.state
    this.publish(rest)
  }

  showHarness(): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'harness' }
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, webLoginDialogOpen: _webLoginDialogOpen, arkoSplitWorkroom: _arkoSplitWorkroom, ...rest } = this.state
    this.publish({ ...rest, mode: 'harness' })
  }

  showDingTalkArchive(target?: ArkmeDingTalkArchiveTarget): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'dingtalk-archive' }
    const { selectedSource: _source, selectedBot: _bot, calendarOpen: _calendar, productMode: _product, teamDirectory: _teamDir, arkoDirectoryOpen: _arkoDir, wechatImportDirectoryOpen: _wechatDir, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'dingtalk-archive',
      dingtalkArchiveDirectoryOpen: true,
      ...(target !== undefined ? { dingtalkArchiveTarget: target } : {}),
    })
  }

  openExtensionShare(shareRef: string, action?: ArkmeExtensionShareAction): void {
    this.leaveContacts()
    const { selectedSource: _selectedSource, recordingTarget: _recordingTarget, calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    const { extensionDetailId: _extensionDetailId, extensionAuthorFilter: _extensionAuthorFilter, extensionShareAction: _extensionShareAction, extensionMarketplaceIntent: _extensionMarketplaceIntent, ...withoutDetail } = rest
    this.publish({
      ...withoutDetail,
      mode: 'extensions',
      extensionShareRef: shareRef,
      ...(action === undefined ? {} : { extensionShareAction: action }),
    })
  }

  dismissExtensionShare(): void {
    const { extensionShareRef: _extensionShareRef, extensionShareAction: _extensionShareAction, ...rest } = this.state
    this.publish(rest)
  }

  selectSource(source: ArkmeSourceItem, focusComposer = false, options?: { seekUnread: boolean }): void {
    const sourceKey = arkmeSourceIdentityKey(source)
    if (options?.seekUnread && (this.state.conversationUnreadSelection?.sourceKey === sourceKey
      || this.state.conversationTarget?.firstUnread && this.state.selectedSource
        && arkmeSourceIdentityKey(this.state.selectedSource) === sourceKey)) return
    this.leaveContacts()
    this.rememberSelfSource(source)
    this.lastConversationDestination = { kind: 'source', source }
    const { selectedBot: _selectedBot, calendarOpen: _calendarOpen, conversationTarget: _conversationTarget,
      conversationUnreadSelection: _unreadSelection, productMode: _productMode, ...rest } = this.state
    const teamDirectory=this.directoryForSource(source)
    this.publish({ ...rest, mode: 'source', selectedSource: source,
      ...(options?.seekUnread ? { conversationUnreadSelection: { sourceKey } } : {}),
      ...(teamDirectory ? { teamDirectory } : {}),
      ...(focusComposer ? { composerFocusRevision: (this.state.composerFocusRevision ?? 0) + 1 } : {}) })
  }

  consumeConversationUnreadSelection(selection: ArkmeUiState['conversationUnreadSelection']): void {
    if (selection === undefined || this.state.conversationUnreadSelection !== selection) return
    const { conversationUnreadSelection: _selection, ...rest } = this.state
    this.publish(rest)
  }

  private directoryForSource(source:ArkmeSourceItem):ArkmeUiState['teamDirectory'] {
    if(source.accessKind!=='team_delegation'||!source.teamWorkspace)return undefined
    return this.state.teamDirectory?.channel?.jotmoId===source.teamWorkspace.jotmoId?this.state.teamDirectory:{teamRef:source.teamWorkspace.ref}
  }

  updateSelectedSourceProjection(source: ArkmeSourceItem): boolean {
    const selectedSource = this.state.selectedSource
    if (selectedSource === undefined
      || arkmeSourceIdentityKey(selectedSource) !== arkmeSourceIdentityKey(source)) return false
    this.rememberSelfSource(source)
    this.lastConversationDestination = { kind: 'source', source }
    this.publish({ ...this.state, selectedSource: source })
    return true
  }

  activateNotificationSource(source: ArkmeSourceItem, options?: { focusComposer?: boolean }): void {
    this.leaveContacts()
    this.rememberSelfSource(source)
    this.lastConversationDestination = { kind: 'source', source }
    const {
      selectedBot: _selectedBot,
      calendarOpen: _calendarOpen,
      productMode: _productMode,
      conversationTarget: _conversationTarget,
      recordingTarget: _recordingTarget,
      worldTarget: _worldTarget,
      extensionShareRef: _extensionShareRef,
      extensionShareAction: _extensionShareAction,
      extensionDetailId: _extensionDetailId,
      extensionAuthorFilter: _extensionAuthorFilter,
      extensionMarketplaceIntent: _extensionMarketplaceIntent,
      webLoginDialogOpen: _webLoginDialogOpen,
      ...rest
    } = this.state
    this.publish({
      ...rest,
      mode: 'source',
      selectedSource: source,
      ...(this.directoryForSource(source)?{teamDirectory:this.directoryForSource(source)!}:{}),
      notificationActivationRevision: ++this.notificationActivationRevision,
      ...(options?.focusComposer ? { composerFocusRevision: (this.state.composerFocusRevision ?? 0) + 1 } : {}),
    })
  }

  openBotConversation(bot: ArkmeBotSummary): void {
    this.leaveContacts()
    this.lastConversationDestination = { kind: 'bot', bot }
    const { selectedSource: _selectedSource, calendarOpen: _calendarOpen, conversationTarget: _conversationTarget, productMode: _productMode, ...rest } = this.state
    this.publish({ ...rest, mode: 'bot', selectedBot: bot })
  }

  showConversationTarget(source: ArkmeSourceItem, itemUid: string, sendAtMillis: number,
    identity?: RecordOwnerId | { recordOwnerUserId?: RecordOwnerId | undefined; sequence?: number | undefined }, momentId?: string, transientHighlight = false, openDetail = false, contextRef?: string, systemRef?: string, firstUnread = false, unreadLocate?: { deadlineAt: number; through?: number | undefined }): void {
    this.leaveContacts()
    const recordOwnerUserId = typeof identity === 'object' ? identity.recordOwnerUserId : identity
    const sequence = typeof identity === 'object' ? identity.sequence : undefined
    const normalizedItemUid = itemUid.trim()
    if (normalizedItemUid === '') throw new TypeError('会话消息定位标识不能为空')
    // Search targets may omit metadata already confirmed by the content owner.
    // Reopening the same identity must not temporarily restore a write composer.
    const previous = this.state.selectedSource
    if (source.kind === 'topic' && source.topicKind === undefined && previous !== undefined && isArkmeDSHInputTopic(previous)
      && arkmeSourceIdentityKey(previous) === arkmeSourceIdentityKey(source)) {
      source = { ...source, topicKind: ARKME_DSH_INPUT_TOPIC_KIND }
    }
    this.rememberSelfSource(source)
    this.lastConversationDestination = { kind: 'source', source }
    const { calendarOpen: _calendarOpen, productMode: _productMode, ...rest } = this.state
    this.publish({
      ...rest,
      mode: 'source',
      selectedSource: source,
      conversationTarget: {
        // The source frame retains the team directory while the original group
        // is shown in the ordinary conversation pane.
        revision: ++this.conversationTargetRevision,
        transientHighlight,
        ...(openDetail ? { openDetail: true } : {}),
        ...(firstUnread ? { firstUnread: true } : {}),
        ...(firstUnread && unreadLocate !== undefined ? { unreadLocate: { deadlineAt: unreadLocate.deadlineAt, ...(unreadLocate.through !== undefined ? { through: unreadLocate.through } : {}) } } : {}),
        itemUid: normalizedItemUid,
        ...(sequence && Number.isSafeInteger(sequence) && sequence > 0 ? { sequence } : {}),
        ...(momentId ? { momentId } : {}),
        ...(contextRef ? { contextRef } : {}),
        ...(systemRef ? { systemRef } : {}),
        sendAtMillis: Number.isFinite(sendAtMillis) ? sendAtMillis : 0,
        ...(recordOwnerId(recordOwnerUserId) !== 0
          ? { recordOwnerUserId: recordOwnerId(recordOwnerUserId) }
          : {}),
      },
      ...(this.directoryForSource(source)?{teamDirectory:this.directoryForSource(source)!}:{}),
    })
  }

  consumeConversationTarget(revision: number): void {
    if (this.state.conversationTarget?.revision !== revision) return
    const { conversationTarget: _conversationTarget, ...rest } = this.state
    this.publish(rest)
  }

  private publish(next: ArkmeUiState): void {
    if (next.conversationUnreadSelection && (next.authRevision !== this.state.authRevision || next.mode !== 'source'
      || next.productMode === 'contacts' || next.conversationTarget || !next.selectedSource
      || arkmeSourceIdentityKey(next.selectedSource) !== next.conversationUnreadSelection.sourceKey)) {
      const { conversationUnreadSelection: _selection, ...rest } = next
      next = rest
    }
    if (next.mode !== 'team') {
      const {teamIntent:_intent,teamDirectory,...rest}=next
      next={...rest,...(next.mode==='source'&&next.selectedSource?.accessKind==='team_delegation'&&next.selectedSource.teamWorkspace&&teamDirectory?{teamDirectory}:{})}
    }
    if (next.arkoDirectoryOpen && next.mode !== 'arko' && next.mode !== 'arko-home' && next.mode !== 'harness') {
      const { arkoDirectoryOpen: _arkoDir, ...rest } = next
      next = rest
    }
    if (next.mode !== 'world') {
      const { worldInitialScope: _scope, worldNavigationRevision: _revision, worldTeamTarget: _team, ...rest } = next
      next = rest
    }
    const sameView = next.authRevision === this.state.authRevision
      && next.mode === this.state.mode
      && next.arkoHomeVisitRevision === this.state.arkoHomeVisitRevision
      && next.arkoHomeExecutionMode === this.state.arkoHomeExecutionMode
      && next.arkoThreadSessionId === this.state.arkoThreadSessionId
      && next.arkoThreadTitle === this.state.arkoThreadTitle
      && next.arkoSplitWorkroom?.sessionId === this.state.arkoSplitWorkroom?.sessionId
      && next.arkoSplitWorkroom?.title === this.state.arkoSplitWorkroom?.title
      && next.arkoSwitcherPinned === this.state.arkoSwitcherPinned
      && next.arkoDirectoryOpen === this.state.arkoDirectoryOpen
      && next.wechatImportDirectoryOpen === this.state.wechatImportDirectoryOpen
      && sameWechatImportTarget(next.wechatImportTarget, this.state.wechatImportTarget)
      && next.dingtalkArchiveDirectoryOpen === this.state.dingtalkArchiveDirectoryOpen
      && sameDingTalkArchiveTarget(next.dingtalkArchiveTarget, this.state.dingtalkArchiveTarget)
      && next.evidenceRecordTarget?.revision === this.state.evidenceRecordTarget?.revision
      && next.calendarInitialDate === this.state.calendarInitialDate
      && next.exploreModule === this.state.exploreModule
      && next.teamIntent === this.state.teamIntent
      && next.teamDirectory === this.state.teamDirectory
      && next.productMode === this.state.productMode
      && next.locationOpen === this.state.locationOpen
      && next.calendarOpen === this.state.calendarOpen
      && next.notificationActivationRevision === this.state.notificationActivationRevision
      && next.conversationUnreadJumpRevision === this.state.conversationUnreadJumpRevision
      && next.conversationUnreadSelection === this.state.conversationUnreadSelection
      && next.conversationTarget?.revision === this.state.conversationTarget?.revision
      && next.conversationTarget?.itemUid === this.state.conversationTarget?.itemUid
      && next.conversationTarget?.sendAtMillis === this.state.conversationTarget?.sendAtMillis
      && next.conversationTarget?.recordOwnerUserId === this.state.conversationTarget?.recordOwnerUserId
      && next.conversationTarget?.sequence === this.state.conversationTarget?.sequence
      && next.recordingTarget?.dateStamp === this.state.recordingTarget?.dateStamp
      && next.recordingTarget?.startAtMillis === this.state.recordingTarget?.startAtMillis
      && JSON.stringify(next.recordingTarget?.segment) === JSON.stringify(this.state.recordingTarget?.segment)
      && JSON.stringify(next.recordingTarget?.summary) === JSON.stringify(this.state.recordingTarget?.summary)
      && next.recordingTarget?.revision === this.state.recordingTarget?.revision
      && next.searchTarget?.revision === this.state.searchTarget?.revision
      && next.searchTarget?.query === this.state.searchTarget?.query
      && next.arrangementTargetRef === this.state.arrangementTargetRef
      && next.extensionShareRef === this.state.extensionShareRef
      && next.extensionShareAction === this.state.extensionShareAction
      && next.extensionDetailId === this.state.extensionDetailId
      && next.extensionAuthorFilter?.ownerUserId === this.state.extensionAuthorFilter?.ownerUserId
      && next.extensionAuthorFilter?.ownerName === this.state.extensionAuthorFilter?.ownerName
      && next.extensionMarketplaceIntent?.revision === this.state.extensionMarketplaceIntent?.revision
      && next.miniAppLaunchRequest?.revision === this.state.miniAppLaunchRequest?.revision
      && next.arkoPrefillDraft?.revision === this.state.arkoPrefillDraft?.revision
      && next.webLoginDialogOpen === this.state.webLoginDialogOpen
      && sameWorldTarget(next.worldTarget, this.state.worldTarget)
      && JSON.stringify(next.worldTeamTarget) === JSON.stringify(this.state.worldTeamTarget)
      && next.worldInteractionRef === this.state.worldInteractionRef
      && next.worldInitialScope === this.state.worldInitialScope
      && next.worldNavigationRevision === this.state.worldNavigationRevision
      && sameSelectedSource(next.selectedSource, this.state.selectedSource)
      && sameBot(next.selectedBot, this.state.selectedBot)
    if (sameView
      && next.chatRevision === this.state.chatRevision
      && next.recordRevision === this.state.recordRevision
      && next.topicDirectoryRevision === this.state.topicDirectoryRevision) return
    this.state = next
    if (!sameView) this.viewState = viewStateOf(next)
    for (const listener of this.listeners) listener()
  }

  private leaveContacts(): void {
    if (this.state.productMode === 'contacts') arkmeContactsTab.clear()
  }
}

export const arkmeUi = new ArkmeUiController()
export type ArkmeSettingsSection = 'arkme-account' | 'arkme-appearance' | 'arkme-models' | 'arkme-usage' | 'arkme-data' | 'general'
