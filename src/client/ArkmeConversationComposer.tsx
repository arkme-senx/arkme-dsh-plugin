// PARITY_SPEC: docs/feature-parity/retire-at-asen-mention.md
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react'
import { createPortal } from 'react-dom'
import { Article } from '@phosphor-icons/react/dist/icons/Article'
import { Cloud } from '@phosphor-icons/react/dist/icons/Cloud'
import { Images } from '@phosphor-icons/react/dist/icons/Images'
import { IconEditOutlineMedium, IconPaperclipOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  ArkmeContentBlock,
  ArkmeConversationMemberItem,
  ArkmePluginResponse,
  ArkmeRecordTagItem,
  ArkmeRecordTagList,
  ArkmeSelfRole,
  ArkmeSourceItem,
  ArkmeSourceSendResult,
  ArkmeTimelineItem,
  ArkmeUploadedAsset,
  ArkmeUserProfile,
} from '../types.js'
import type { TeamGroupIdentity, TeamRepresentationSelection } from '../team-group-contract.js'
import type { StickerPackItem, StickerPackSubscriptionItem } from '../sticker-pack-contract.js'
import type { StickerKeywordSuggestion } from './sticker-keyword-suggest.js'
import { arkmeMarkdownTextRanges } from '../markdown.js'
import { isArkmeSelfWorkspaceSource } from './source-list.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkmeArticlePicker } from './ArkmeArticlePicker.js'
import { ArkmeAttachmentStrip, ArkmeFilePreparingIndicator } from './ArkmeAttachmentStrip.js'
import { ArkmeBackgroundSoundWaveform } from './ArkmeBackgroundSoundWaveform.js'
import { ArkmeComposerCard } from './ArkmeComposerCard.js'
import { ArkmeComposerInfoRow } from './ArkmeComposerInfoRow.js'
import { ArkmeComposerInputStats, useArkmeComposerInputTimePreference } from './ArkmeComposerInputStats.js'
import { ArkmeComposerResourcePicker } from './ArkmeComposerResourcePicker.js'
import { ArkmeComposerScreenshotButton } from './ArkmeComposerScreenshotButton.js'
import { ArkmeComposerSendButton } from './ArkmeComposerSendButton.js'
import { ArkmeComposerToolButton } from './ArkmeComposerToolButton.js'
import { ArkmeComposerPlusIcon } from './ArkmeComposerToolIcon.js'
import { ArkmeComposerTargetAttachments } from './ArkmeComposerTargetAttachments.js'
import { ArkmeComposerTargetPreview } from './ArkmeComposerTargetPreview.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { ArkmeConversationArrangements } from './ArkmeConversationArrangements.js'
import { ArkmeConversationMiniAppStrip } from './ArkmeConversationMiniAppStrip.js'
import { ArkmeSelfCalendarChip } from './ArkmeSelfCalendarChip.js'
import { ArkmeSelfTagSpaceChip } from './ArkmeSelfTagSpaceChip.js'
import { ArkmeDictationButton } from './ArkmeDictationButton.js'
import { ArkmeEmojiPicker } from './ArkmeEmojiPicker.js'
import { ArkmeMentionSuggestions } from './ArkmeMentionSuggestions.js'
import { arkmeTimelineDetailSenderText } from './ArkmeNoteDetails.js'
import { ArkmeMediaPreview, arkmeContentMediaUrl, openSessionAttachmentPreview } from './ArkmeRichContent.js'
import { ArkmeRichComposerInput, type ArkmeRichComposerHandle } from './ArkmeRichComposerInput.js'
import { ArkmeSelfRolePicker } from './ArkmeSelfRolePicker.js'
import { ArkmeStickerKeywordSuggestBar } from './ArkmeStickerKeywordSuggestBar.js'
import { TeamGroupIdentityPicker, type TeamGroupIdentityContextState } from './TeamGroupControls.js'
import { ArkmeClientError, callArkme } from './api.js'
import type { ArkmeEmoji } from './arkme-emoji.js'
import { attachmentPreparationHint } from './attachment-preparation.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeChatTimelineDelta } from './chat-directory-store.js'
import { resolveComposerExtensionTargetBlocks } from './composer-extension-target.js'
import { arkmeClipboardFiles } from './clipboard-files.js'
import { composerArticleKey, composerArticleStore, useComposerArticle } from './composer-article-store.js'
import {
  arkmeAttachmentsPending,
  arkmeAttachmentId,
  arkmeComposerAtomicDeletion,
  arkmeComposerCanSend,
  arkmeComposerDraftStore,
  insertArkmeComposerMentionToken,
  reconcileArkmeComposerMentions,
  type ArkmeComposerDraftSnapshot,
  type ArkmeComposerEmoji,
  type ArkmeComposerMention,
} from './composer-draft-store.js'
import { focusArkmeComposerFromClick } from './composer-focus.js'
import { useComposerPasteFocus } from './composer-paste-focus.js'
import {
  arkmeComposerGroupMemberCount,
  arkmeComposerPlaceholderText,
  type ArkmeComposerPlaceholderTarget,
} from './composer-placeholder.js'
import type { ArkmeComposerSelectionRequest } from './composer-selection-request.js'
import { arkmeConversationComposerLayout } from './conversation-composer-presentation.js'
import { conversationSending } from './conversation-window-sync.js'
import { composerAttachmentBlock, localFileBlock } from './file-send-tasks.js'
import {
  arkmeHashTagMatches,
  arkmeHashTagTrigger,
  arkmeMergeHashTagSuggestions,
  arkmeReconcileHashTagSuggestionSnapshots,
  type ArkmeHashTagTrigger,
} from '../hashtag.js'
import { tr } from './locale.js'
import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import type { MemberActionTarget } from './member-interaction.js'
import {
  arkmeComposerMentionTrigger,
  arkmeGroupMentionCandidates,
  arkmePrivateMentionCandidates,
  type ArkmeComposerMentionTrigger,
  type ArkmeMentionCandidate,
} from './mention-candidates.js'
import { ArkmeRecordInputCaptureOwner, arkmeSourceSupportsRecordInputCapture } from './record-input-capture.js'
import type { ArkmeRecordReeditAttachmentView } from '../record-reedit-contract.js'
import type { ArkmeRecordReeditComposerState } from './record-reedit-editors.js'
import { createArkmeSdk } from '../sdk/index.js'
import { sanitizeSelfFeedErrorMessage } from '../self-feed-cursor.js'
import { attachmentPreviewBridge } from './attachment-preview-window.js'
import { arkmeAuthenticatedAccountKey } from './use-arkme-auth-flow.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeUi } from './ui-controller.js'
import { useGroupTeamMentions } from './use-group-team-mentions.js'
import { useMentionBots } from './use-mention-bots.js'
import { useMentionSuggestions } from './use-mention-suggestions.js'
import { useMessagePreparing } from './use-message-preparing.js'
import { useQuoteReplySupport } from './use-quote-reply-support.js'
import { useResizableComposer } from './use-resizable-composer.js'

const NOOP_SUBSCRIBE = () => () => {}

export interface ArkmeComposerAsyncScope {
  accountKey: string | undefined
  sourceKey: string
  draftKey: string | undefined
  generation: number
}

export interface ArkmeConversationComposerHandle {
  updateComposerText(text: string, emojis?: readonly ArkmeComposerEmoji[]): void
  syncComposerUserInput(hasUserContent: boolean): void
  insertMemberMention(member: MemberActionTarget): void
  insertMemberMentionAt(member: MemberActionTarget, selectionStart: number, selectionEnd?: number): void
  insertBotMention(botRef: string, displayName: string): void
  fillThoughtSuggestion(text: string): void
  rememberSentHashTags(accountKey: string, itemUid: string, textContent: string, sendAtMillis: number, textFormat?: 'plain' | 'markdown'): void
  markExtensionMentionTarget(target: ArkmeComposerDraftSnapshot['extensionTarget']): void
  stopMessagePreparing(): void
  closeAddMenu(): void
  closePickers(): void
  clearRichTriggers(): void
  focusReeditEnd(generation: number): void
  resetDraftPreview(): void
  focus(): void
  getQuoteReplySupport(): { ready: boolean; maxQuoteLength: number; message: string }
}

export interface ArkmeConversationComposerProps {
  active: boolean
  activeConversation: boolean
  activeSelectMode: { sourceKey: string; selectedIds: Set<string> } | undefined
  archiveReadOnly: boolean
  authenticatedAccountKey: string | undefined
  authenticatedUserId: number | undefined
  source: ArkmeSourceItem | undefined
  selectedSource: ArkmeSourceItem | undefined
  sourceIsChat: boolean
  conversationKey: string
  conversationOverlayKey: string
  composerDraftKey: string | undefined
  recordInputCaptureDraftKey: string | undefined
  recordInputCaptureOwner: ArkmeRecordInputCaptureOwner
  backgroundSoundSupported: boolean
  backgroundSoundEligibilityReason: string | undefined
  markdownQuickNotesEnabled: boolean
  directAdmission: { blocked: boolean; message: string }
  activeRecordReeditComposer: ArkmeRecordReeditComposerState | undefined
  recordReeditComposerRef: MutableRefObject<ArkmeRecordReeditComposerState | undefined>
  setRecordReeditComposer: Dispatch<SetStateAction<ArkmeRecordReeditComposerState | undefined>>
  preparingKeys: ReadonlySet<string>
  preparationJobsRef: MutableRefObject<Map<string, Promise<boolean>>>
  busy: boolean
  selectedSelfRole: ArkmeSelfRole | undefined
  onSelectSelfRole: (role: ArkmeSelfRole | undefined) => void
  selectedTeamIdentity: TeamGroupIdentity | undefined
  onSelectTeamIdentity: (value: TeamGroupIdentity | undefined) => void
  onTeamGroupContextChange: (state: TeamGroupIdentityContextState | undefined) => void
  speakAsPersonalInDelegatedGroup: boolean
  selectedTeamComposition: { draftScope: string; representation: TeamRepresentationSelection } | undefined
  selfProfile: ArkmeUserProfile | undefined
  conversationMembers: readonly ArkmeConversationMemberItem[]
  conversationMemberByRef: ReadonlyMap<string, ArkmeConversationMemberItem>
  conversationMemberComplete: boolean
  conversationMemberError: string | undefined
  conversationMemberRefreshing: boolean
  conversationMemberReady: boolean
  conversationArrangementRevision: number
  conversationMiniAppEligible: boolean
  selfCalendarMiniAppEligible?: boolean
  selfCalendarDeferPrefetch?: boolean
  activeSidebarMiniAppExtensionId: string | undefined
  onOpenConversationSheetApp: (item: {
    extensionId: string
    name: string
    iconRef?: string
    launchParams?: Record<string, string>
    forceOpen?: boolean
  }) => void
  quoteNavigation: {
    back: ArkmeTimelineItem | undefined
    notice: string
    clear: () => void
  }
  onJumpToQuoteBack: (item: ArkmeTimelineItem) => void
  subscribedStickerPacks: { accountKey: string | undefined; items: StickerPackSubscriptionItem[] }
  stickerPackItemsById: { accountKey: string | undefined; itemsById: Record<string, StickerPackItem[]> }
  itemsRef: RefObject<readonly ArkmeTimelineItem[]>
  hideSyncWindow?: boolean
  bodyRef: RefObject<HTMLDivElement>
  composerRef: RefObject<HTMLDivElement>
  textareaRef: RefObject<ArkmeRichComposerHandle>
  fileInputRef: RefObject<HTMLInputElement>
  composerAsyncScope: ArkmeComposerAsyncScope
  captureComposerAsyncScope: () => ArkmeComposerAsyncScope
  sameComposerAsyncScope: (expected: ArkmeComposerAsyncScope) => boolean
  onSelectFiles: (files: FileList | readonly File[] | null, pasted?: boolean) => Promise<void>
  onSend: () => Promise<void>
  onCloseRecordReedit: () => void
  onRecoverRecordReedit: () => Promise<void>
  onReturnToLatestTimeline: () => Promise<void>
  onCloseMemberMenu: () => void
  onCloseBotMenu: () => void
  onCloseDrawerForThoughtSuggestion: () => void
  onError: (message: string) => void
  onBlockingOverlayChange: (open: boolean) => void
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return sanitizeSelfFeedErrorMessage(error.body.code, error.body.message)
  return error instanceof Error ? error.message : String(error)
}

function arkmeComposerPlaceholderTargetForSource(
  source: ArkmeSourceItem | undefined,
  currentMemberCount: number,
): ArkmeComposerPlaceholderTarget {
  if (source === undefined || source.kind === 'send_to_self'
    || source.kind === 'default_category' || source.kind === 'topic') return { kind: 'record' }
  if (source.kind === 'private_chat') return { kind: 'private_chat', displayName: source.displayName }
  const memberCount = arkmeComposerGroupMemberCount(currentMemberCount, source.groupAvatar?.memberCount)
  return {
    kind: 'group_chat',
    displayName: source.displayName,
    ...(memberCount === undefined ? {} : { memberCount }),
  }
}

function sameComposerAsyncScopeValue(
  left: ArkmeComposerAsyncScope | undefined,
  right: ArkmeComposerAsyncScope,
): boolean {
  return left !== undefined
    && left.accountKey === right.accountKey
    && left.sourceKey === right.sourceKey
    && left.draftKey === right.draftKey
    && left.generation === right.generation
}

function arkmeRecordReeditPreparationKey(target: ArkmeRecordReeditComposerState): string {
  return `record-reedit:${target.generation}`
}

function arkmeRecordReeditAttachmentBlock(attachment: ArkmeRecordReeditAttachmentView): ArkmeContentBlock | undefined {
  if (attachment.unavailable) return undefined
  return attachment.block ?? (attachment.localFile === undefined ? undefined : localFileBlock(attachment.localFile))
}

function sameArkmeRecordReeditSession(
  left: ArkmeRecordReeditComposerState | undefined,
  right: Pick<ArkmeRecordReeditComposerState, 'generation' | 'accountKey' | 'sourceKey' | 'sourceRef' | 'item'>,
): left is ArkmeRecordReeditComposerState {
  return left !== undefined
    && left.generation === right.generation
    && left.accountKey === right.accountKey
    && left.sourceKey === right.sourceKey
    && left.sourceRef === right.sourceRef
    && left.item.itemUid === right.item.itemUid
}

function uploadFavoriteSticker(file: File): Promise<ArkmeUploadedAsset> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/arkme-self/api/upload')
    request.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    request.setRequestHeader('X-Arkme-File-Name', encodeURIComponent(file.name))
    request.onerror = () => { reject(new Error('文件上传网络错误')) }
    request.onload = () => {
      try {
        const payload = JSON.parse(request.responseText) as ArkmePluginResponse<ArkmeUploadedAsset>
        if (!payload.ok) { reject(new ArkmeClientError(payload.error)); return }
        resolve(payload.value)
      } catch (caught) { reject(caught) }
    }
    request.send(file)
  })
}

const styles: Record<string, CSSProperties> = {
  error: { padding: '10px 12px', borderRadius: 9, background: arkmeTheme.dangerSoft, color: arkmeTheme.danger, fontSize: 13 },
  retry: { border: 0, padding: 0, background: 'transparent', color: arkmeTheme.danger, cursor: 'pointer', fontSize: 11 },
  composer: { ...arkmeConversationComposerLayout.composer, background: '#fff' },
  composerInner: {
    ...arkmeConversationComposerLayout.composerInner,
    cursor: 'text',
    background: 'var(--arkme-primary-composer-idle, #f6f6f6)', boxShadow: 'none',
    transition: 'background-color 140ms ease',
  },
  composerStack: arkmeConversationComposerLayout.composerStack,
  textarea: {
    ...arkmeConversationComposerLayout.textarea,
    background: 'transparent', color: arkmeTheme.text, boxShadow: 'none', appearance: 'none', WebkitAppearance: 'none',
    caretColor: 'var(--dsw-alias-state-business-primary, #3964fe)',
  },
  tools: { ...arkmeConversationComposerLayout.tools },
  toolGroup: { display: 'flex', alignItems: 'center', gap: 2 },
  composerSendArea: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 },
  mentionSuggestions: {
    position: 'absolute', left: 12, right: 12, bottom: 'calc(100% + 8px)', zIndex: 22,
    maxHeight: 252, overflowY: 'auto', padding: 6, boxSizing: 'border-box',
    border: `1px solid ${arkmeTheme.border}`, borderRadius: 12, background: arkmeTheme.base,
    boxShadow: '0 12px 32px rgba(0,0,0,.15)',
  },
  mentionSuggestionRow: {
    width: '100%', minWidth: 0, height: 40, padding: '6px 8px', boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', gap: 8, border: 0, borderRadius: 8,
    background: 'transparent', color: arkmeTheme.text, cursor: 'pointer', textAlign: 'left',
  },
  mentionSuggestionRowActive: { background: arkmeTheme.hover },
  mentionSuggestionAvatar: { width: 28, height: 28, flex: 'none', overflow: 'hidden', borderRadius: 999, display: 'grid', placeItems: 'center' },
  mentionSuggestionBotAvatar: {
    width: 28, height: 28, display: 'grid', placeItems: 'center', borderRadius: 999,
    background: arkmeTheme.subtle, color: arkmeTheme.text,
    border: `1px solid ${arkmeTheme.border}`, boxSizing: 'border-box',
  },
  mentionSuggestionText: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' },
  mentionSuggestionName: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, lineHeight: '17px', fontWeight: 500 },
  mentionSuggestionSecondary: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: arkmeTheme.secondary, fontSize: 11, lineHeight: '15px' },
  mentionSuggestionsEmpty: { padding: '8px 10px', color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px' },
}

/**
 * Isolated conversation composer owner.
 * Subscribing to `arkmeComposerDraftStore`, focus state, `#` tag suggestions,
 * `@` mentions, and emoji picker here prevents keystrokes from re-rendering the
 * outer `ArkmeSurface` or its virtualized timeline rows.
 */
export const ArkmeConversationComposer = forwardRef<ArkmeConversationComposerHandle, ArkmeConversationComposerProps>(
  function ArkmeConversationComposer(props, ref) {
    const {
      active,
      activeConversation,
      activeSelectMode,
      archiveReadOnly,
      authenticatedAccountKey,
      authenticatedUserId,
      source,
      selectedSource,
      sourceIsChat,
      conversationKey,
      conversationOverlayKey,
      composerDraftKey,
      recordInputCaptureDraftKey,
      recordInputCaptureOwner,
      backgroundSoundSupported,
      backgroundSoundEligibilityReason,
      markdownQuickNotesEnabled,
      directAdmission,
      activeRecordReeditComposer,
      recordReeditComposerRef,
      setRecordReeditComposer,
      preparingKeys,
      preparationJobsRef,
      busy,
      selectedSelfRole,
      onSelectSelfRole,
      selectedTeamIdentity,
      onSelectTeamIdentity,
      onTeamGroupContextChange,
      speakAsPersonalInDelegatedGroup,
      selectedTeamComposition,
      selfProfile,
      conversationMembers,
      conversationMemberByRef,
      conversationMemberComplete,
      conversationMemberError,
      conversationMemberRefreshing,
      conversationMemberReady,
      conversationArrangementRevision,
      conversationMiniAppEligible,
      selfCalendarMiniAppEligible = false,
      selfCalendarDeferPrefetch = false,
      activeSidebarMiniAppExtensionId,
      onOpenConversationSheetApp,
      quoteNavigation,
      onJumpToQuoteBack,
      subscribedStickerPacks,
      stickerPackItemsById,
      itemsRef,
      hideSyncWindow = false,
      bodyRef,
      composerRef,
      textareaRef,
      fileInputRef,
      composerAsyncScope,
      captureComposerAsyncScope,
      sameComposerAsyncScope,
      onSelectFiles,
      onSend,
      onCloseRecordReedit,
      onRecoverRecordReedit,
      onReturnToLatestTimeline,
      onCloseMemberMenu,
      onCloseBotMenu,
      onCloseDrawerForThoughtSuggestion,
      onError,
      onBlockingOverlayChange,
    } = props

    const composerDraft = useSyncExternalStore(
      activeConversation ? arkmeComposerDraftStore.subscribe : NOOP_SUBSCRIBE,
      () => activeConversation ? arkmeComposerDraftStore.get(composerDraftKey) : arkmeComposerDraftStore.get(undefined),
      () => arkmeComposerDraftStore.get(undefined),
    )
    const draft = composerDraft.text
    const attachments = composerDraft.attachments
    const composerExtensionTarget = composerDraft.extensionTarget
    const extensionTimelineDelta = useSyncExternalStore(
      activeConversation && composerExtensionTarget !== undefined && activeRecordReeditComposer === undefined
        ? arkmeChatTimelineDelta.subscribe
        : NOOP_SUBSCRIBE,
      () => activeConversation && composerExtensionTarget !== undefined && activeRecordReeditComposer === undefined
        ? arkmeChatTimelineDelta.getSnapshotForSource(conversationKey)
        : undefined,
      () => undefined,
    )
    const [composerInputFocused, setComposerInputFocused] = useState(false)
    const [composerShowsInputTime, setComposerShowsInputTime] = useArkmeComposerInputTimePreference()
    const [dictationBusy, setDictationBusy] = useState(false)
    const [addMenuOpen, setAddMenuOpen] = useState(false)
    const [resourcePicker, setResourcePicker] = useState<{ kind: 'file' | 'gallery'; scope: ArkmeComposerAsyncScope }>()
    const [articlePickerScope, setArticlePickerScope] = useState<ArkmeComposerAsyncScope>()
    const [draftPreview, setDraftPreview] = useState<ArkmeContentBlock>()
    const [stickerSuggestSending, setStickerSuggestSending] = useState(false)
    const stickerSuggestSendingRef = useRef(false)
    const addMenuTriggerRef = useRef<HTMLButtonElement>(null)

    const articleDraftKey = composerArticleKey(authenticatedAccountKey, composerDraftKey)
    const storedArticle = useComposerArticle(articleDraftKey)
    const pendingArticle = activeRecordReeditComposer === undefined ? storedArticle : undefined
    const articlePickerOpen = articlePickerScope !== undefined
      && activeConversation
      && sameComposerAsyncScopeValue(articlePickerScope, composerAsyncScope)
      && activeRecordReeditComposer === undefined

    const overlayOpen = addMenuOpen || articlePickerOpen
    const lastOverlayOpenRef = useRef(overlayOpen)
    useEffect(() => {
      if (lastOverlayOpenRef.current !== overlayOpen) {
        lastOverlayOpenRef.current = overlayOpen
        onBlockingOverlayChange(overlayOpen)
      }
    }, [onBlockingOverlayChange, overlayOpen])
    useEffect(() => () => {
      if (lastOverlayOpenRef.current) {
        lastOverlayOpenRef.current = false
        onBlockingOverlayChange(false)
      }
    }, [onBlockingOverlayChange])

    useEffect(() => { setDraftPreview(undefined) }, [authenticatedUserId])

    const quoteReplySupport = useQuoteReplySupport(
      `${authenticatedAccountKey}:${conversationKey}`,
      source?.sourceRef,
      !!composerExtensionTarget?.quote,
      sourceIsChat ? '回复' : '延展',
    )
    const quoteReplySupportRef = useRef(quoteReplySupport)
    quoteReplySupportRef.current = quoteReplySupport

    const composerResize = useResizableComposer(composerRef, activeConversation ? composerDraftKey : undefined, bodyRef)

    const visibleComposerText = activeRecordReeditComposer?.textContent ?? (directAdmission.blocked ? '' : draft)
    const visibleComposerAttachments = activeRecordReeditComposer === undefined ? attachments
      : activeRecordReeditComposer.attachments.map(attachment => {
        const block = arkmeRecordReeditAttachmentBlock(attachment)
        return block === undefined ? attachment : { ...attachment, previewUrl: arkmeContentMediaUrl(block) }
      })
    const composerTextLength = Array.from(visibleComposerText).length
    const composerHasUserContent = composerTextLength > 0 || visibleComposerAttachments.length > 0
    const composerStatsVisible = composerInputFocused || composerHasUserContent
    const composerInputStartedAtMillis = recordInputCaptureOwner.getStartedAtMillis(recordInputCaptureDraftKey)

    useEffect(() => () => {
      recordInputCaptureOwner.pauseDraft(recordInputCaptureDraftKey)
    }, [recordInputCaptureOwner, recordInputCaptureDraftKey])
    useEffect(() => {
      recordInputCaptureOwner.sync({
        draftKey: recordInputCaptureDraftKey,
        isActive: !directAdmission.blocked && activeConversation
          && composerInputFocused && arkmeSourceSupportsRecordInputCapture(source?.kind),
        hasUserContent: composerHasUserContent,
      })
    }, [
      directAdmission.blocked,
      activeConversation,
      activeRecordReeditComposer,
      backgroundSoundEligibilityReason,
      backgroundSoundSupported,
      recordInputCaptureDraftKey,
      composerHasUserContent,
      composerInputFocused,
      recordInputCaptureOwner,
      source?.kind,
    ])

    const syncComposerUserInput = useCallback((hasUserContent: boolean) => {
      recordInputCaptureOwner.sync({
        draftKey: recordInputCaptureDraftKey,
        isActive: !directAdmission.blocked && activeConversation
          && composerInputFocused && arkmeSourceSupportsRecordInputCapture(source?.kind),
        hasUserContent,
      })
      if (hasUserContent) recordInputCaptureOwner.beginUserInput(recordInputCaptureDraftKey)
    }, [
      directAdmission.blocked,
      activeConversation,
      activeRecordReeditComposer,
      backgroundSoundEligibilityReason,
      backgroundSoundSupported,
      recordInputCaptureDraftKey,
      composerInputFocused,
      recordInputCaptureOwner,
      source?.kind,
    ])

    const preparingFiles = arkmeAttachmentsPending(attachments)
    const preparingReeditFiles = activeRecordReeditComposer !== undefined
      && preparingKeys.has(arkmeRecordReeditPreparationKey(activeRecordReeditComposer))
    const composerFilesDisabled = activeRecordReeditComposer === undefined
      ? directAdmission.blocked
      : activeRecordReeditComposer.snapshot === undefined || preparingReeditFiles
        || activeRecordReeditComposer.loading || activeRecordReeditComposer.busy
    const composerTextDisabled = activeRecordReeditComposer === undefined ? composerFilesDisabled
      : activeRecordReeditComposer.busy || preparingReeditFiles
    const composerFileAddingDisabled = composerFilesDisabled || activeRecordReeditComposer?.snapshot?.maxAttachments === 0

    const messagePreparing = useMessagePreparing({
      source, accountScope: authenticatedAccountKey,
      enabled: activeConversation && activeRecordReeditComposer === undefined && !directAdmission.blocked,
      focused: composerInputFocused,
    })

    useSyncExternalStore(conversationSending.subscribe, conversationSending.getRevision, conversationSending.getRevision)
    const canSend = !dictationBusy
      && (activeRecordReeditComposer !== undefined || !composerExtensionTarget?.quote || quoteReplySupport.ready)
      && !conversationSending.has(composerDraftKey)
      && (activeRecordReeditComposer === undefined
        ? !archiveReadOnly && !directAdmission.blocked && (pendingArticle
          ? !pendingArticle.sending
          : arkmeComposerCanSend(draft, attachments.length + (composerDraftKey !== undefined && preparingKeys.has(composerDraftKey) ? 1 : 0), preparingFiles))
        : !activeRecordReeditComposer.busy
          && !activeRecordReeditComposer.conflict
          && !preparingReeditFiles
          && (activeRecordReeditComposer.textContent.trim() !== ''
            || activeRecordReeditComposer.attachments.length > 0 || activeRecordReeditComposer.snapshot?.hasVoice === true))

    // Mention & #Tag suggestion state isolated inside the composer.
    const [mentionTrigger, setMentionTrigger] = useState<ArkmeComposerMentionTrigger>()
    const mentionBots = useMentionBots(authenticatedAccountKey, source?.kind, source?.sourceRef, conversationKey, activeConversation, mentionTrigger !== undefined)
    const [hashTagTrigger, setHashTagTrigger] = useState<ArkmeHashTagTrigger>()
    const [hashTagMemory, setHashTagMemory] = useState<{ accountKey?: string; items: ArkmeRecordTagItem[] }>({ items: [] })
    const hashTagItems = hashTagMemory.accountKey === authenticatedAccountKey ? hashTagMemory.items : []
    const [hashTagLoading, setHashTagLoading] = useState(false)
    const [hashTagError, setHashTagError] = useState(false)
    const [hashTagRemote, setHashTagRemote] = useState<{ key: string; items: ArkmeRecordTagItem[] }>({ key: '', items: [] })
    const hashTagRetryRef = useRef<() => void>()
    const [hashTagCandidateIndex, setHashTagCandidateIndex] = useState(0)
    const [hashTagRefreshRevision, setHashTagRefreshRevision] = useState(0)
    const hashTagSuggestionListRef = useRef<HTMLDivElement | null>(null)
    const activeHashTagStartRef = useRef<number>()
    const dismissedHashTagStartRef = useRef<number>()
    const hashTagActive = hashTagTrigger !== undefined
    const hashTagQuery = hashTagTrigger?.query ?? ''
    const hashTagSearchKey = JSON.stringify([authenticatedAccountKey, conversationKey, hashTagQuery])

    useEffect(() => {
      setHashTagMemory({ ...(authenticatedAccountKey === undefined ? {} : { accountKey: authenticatedAccountKey }), items: [] })
    }, [authenticatedAccountKey])

    useEffect(() => {
      if (!activeConversation || authenticatedAccountKey === undefined || authenticatedUserId === undefined || source === undefined || !hashTagActive) return
      const controller = new AbortController()
      const localItems = arkmeMergeHashTagSuggestions([], itemsRef.current ?? [])
      setHashTagMemory(current => ({
        accountKey: authenticatedAccountKey,
        items: arkmeReconcileHashTagSuggestionSnapshots(
          current.accountKey === authenticatedAccountKey ? current.items : [],
          localItems,
        ),
      }))
      setHashTagRemote({ key: hashTagSearchKey, items: [] })
      setHashTagError(false)
      setHashTagLoading(true)
      let inFlight = false
      const loadTags = () => {
        if (inFlight || controller.signal.aborted) return
        inFlight = true
        setHashTagLoading(true)
        setHashTagError(false)
        void callArkme<ArkmeRecordTagList>('records.tags.list', {
          query: hashTagQuery, limit: 100,
        }, controller.signal).then(snapshot => {
          if (controller.signal.aborted) return
          setHashTagRemote({ key: hashTagSearchKey, items: snapshot.items })
        }).catch(caught => {
          if (controller.signal.aborted) return
          setHashTagError(true)
          console.warn('dsh-arkme: hashtag refresh failed', errorMessage(caught))
        }).finally(() => {
          inFlight = false
          if (!controller.signal.aborted) setHashTagLoading(false)
        })
      }
      hashTagRetryRef.current = loadTags
      const timer = window.setTimeout(loadTags, 200)
      return () => {
        window.clearTimeout(timer)
        controller.abort()
        hashTagRetryRef.current = undefined
      }
    }, [activeConversation, authenticatedAccountKey, authenticatedUserId, conversationKey, hashTagActive, hashTagQuery, hashTagSearchKey, hashTagRefreshRevision, itemsRef, source?.sourceRef])

    const composerMentionsEnabled = source?.kind === 'group_chat' || source?.kind === 'private_chat'
    const mentionTeams = useGroupTeamMentions(authenticatedAccountKey ?? '', source?.kind === 'group_chat' ? source.sourceRef : undefined, mentionTrigger !== undefined)
    const mentionCandidates = useMemo(
      (): ArkmeMentionCandidate[] => {
        if (!composerMentionsEnabled || mentionTrigger === undefined) return []
        if (source?.kind === 'group_chat') {
          return arkmeGroupMentionCandidates(
            mentionTrigger.query,
            mentionBots.group,
            conversationMembers,
            mentionTeams.items,
          )
        } else if (source?.kind === 'private_chat') {
          return arkmePrivateMentionCandidates(mentionTrigger.query, mentionBots.private)
        }
        return []
      },
      [composerMentionsEnabled, conversationMembers, mentionBots.group, mentionTrigger, mentionBots.private, source?.kind, mentionTeams.items],
    )
    const mentionLoading = sourceIsChat && (mentionBots.loading || (!mentionBots.ready && !mentionBots.error)
      || (source?.kind === 'group_chat' && (mentionTeams.loading || conversationMemberRefreshing
        || (!conversationMemberReady && conversationMemberError === undefined))))
    const mentionSession = useMentionSuggestions(
      JSON.stringify([authenticatedAccountKey, conversationKey, activeRecordReeditComposer?.generation]),
      mentionTrigger,
      mentionCandidates,
      mentionLoading,
    )
    const hashTagCandidates = useMemo(() => {
      if (hashTagTrigger === undefined) return []
      const query = hashTagTrigger.query.toLocaleLowerCase()
      const remote = hashTagRemote.key === hashTagSearchKey ? hashTagRemote.items : []
      return arkmeReconcileHashTagSuggestionSnapshots(remote, hashTagItems)
        .filter(item => arkmeHashTagMatches(item.tagText, hashTagTrigger.query))
        .sort((left, right) => Number(right.tagText.toLocaleLowerCase() === query) - Number(left.tagText.toLocaleLowerCase() === query)
          || right.latestSendAtMillis - left.latestSendAtMillis || left.normalizedTag.localeCompare(right.normalizedTag))
        .slice(0, 100)
    }, [hashTagItems, hashTagRemote, hashTagSearchKey, hashTagTrigger])

    useEffect(() => { setHashTagCandidateIndex(0) }, [hashTagTrigger?.startIndex, hashTagTrigger?.endIndex, hashTagTrigger?.query])
    useLayoutEffect(() => {
      if (hashTagTrigger === undefined || hashTagCandidates.length === 0) return
      hashTagSuggestionListRef.current
        ?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [hashTagCandidateIndex, hashTagCandidates.length, hashTagTrigger?.endIndex, hashTagTrigger?.startIndex])
    useEffect(() => {
      setMentionTrigger(undefined)
      setHashTagTrigger(undefined)
      setHashTagCandidateIndex(0)
      activeHashTagStartRef.current = undefined
      dismissedHashTagStartRef.current = undefined
    }, [conversationKey, source?.kind, activeRecordReeditComposer?.generation])

    const [editedComposerSelection, setEditedComposerSelection] = useState<{
      scope: ArkmeComposerAsyncScope
      reeditGeneration?: number | undefined
      request: ArkmeComposerSelectionRequest
    }>()
    const autoFocusedReeditGenerationRef = useRef<number>()
    useLayoutEffect(() => {
      const generation = activeRecordReeditComposer?.generation
      if (generation === undefined) {
        autoFocusedReeditGenerationRef.current = undefined
        return
      }
      if (!activeConversation || autoFocusedReeditGenerationRef.current === generation) return
      autoFocusedReeditGenerationRef.current = generation
      setEditedComposerSelection(current => (
        current?.reeditGeneration === generation
        && sameComposerAsyncScopeValue(current.scope, composerAsyncScope)
      ) ? current : {
        scope: composerAsyncScope,
        reeditGeneration: generation,
        request: { atEnd: true },
      })
    }, [activeConversation, activeRecordReeditComposer?.generation, composerAsyncScope])
    const beginPasteFocus = useComposerPasteFocus({
      scope: composerAsyncScope,
      generation: activeRecordReeditComposer?.generation,
      active: activeConversation,
      editor: textareaRef,
      container: composerRef,
      onReady: request => setEditedComposerSelection({
        scope: composerAsyncScope,
        reeditGeneration: activeRecordReeditComposer?.generation,
        request,
      }),
    })

    const focusEditedComposer = useCallback((cursor: number) => {
      if (composerDraftKey === undefined) return
      const reedit = recordReeditComposerRef.current
      const text = reedit?.textContent ?? arkmeComposerDraftStore.get(composerDraftKey).text
      setEditedComposerSelection({
        scope: captureComposerAsyncScope(),
        reeditGeneration: reedit?.generation,
        request: { text, start: cursor, end: cursor },
      })
      messagePreparing.input(text)
    }, [captureComposerAsyncScope, composerDraftKey, messagePreparing.input, recordReeditComposerRef])

    const insertReeditMentionAt = useCallback((
      identity: Pick<ArkmeComposerMention, 'mentionRef' | 'botRef' | 'teamMentionRef' | 'all'>,
      displayName: string,
      start: number,
      end: number,
    ) => {
      const target = activeRecordReeditComposer
      if (!target || target.loading || target.busy || !target.snapshot
        || preparationJobsRef.current.has(arkmeRecordReeditPreparationKey(target))) return
      const inserted = insertArkmeComposerMentionToken(
        { text: target.textContent, mentions: target.mentions ?? [], emojis: [] },
        identity, displayName, start, end,
        target.snapshot.textFormat ?? target.item.textFormat,
      )
      if (!inserted) return
      setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, target)
        ? { ...current, textContent: inserted.text, mentions: inserted.mentions, error: '' } : current)
      setMentionTrigger(undefined)
      onCloseMemberMenu()
      focusEditedComposer(inserted.caretIndex)
    }, [activeRecordReeditComposer, focusEditedComposer, onCloseMemberMenu, preparationJobsRef, setRecordReeditComposer])

    const insertMemberMentionAt = useCallback((
      member: MemberActionTarget,
      selectionStart: number,
      selectionEnd = selectionStart,
    ) => {
      if (composerDraftKey === undefined
        || member.isSelf
        || member.mentionRef === undefined
        || member.mentionDisplayName === undefined
        || !composerMentionsEnabled) return
      if (activeRecordReeditComposer !== undefined) {
        insertReeditMentionAt({ mentionRef: member.mentionRef }, member.mentionDisplayName, selectionStart, selectionEnd)
        return
      }
      syncComposerUserInput(true)
      const cursor = arkmeComposerDraftStore.insertMention(
        composerDraftKey,
        member.mentionRef,
        member.mentionDisplayName,
        selectionStart,
        selectionEnd,
      )
      onCloseMemberMenu()
      setMentionTrigger(undefined)
      if (cursor === undefined) return
      focusEditedComposer(cursor)
    }, [activeRecordReeditComposer, composerDraftKey, composerMentionsEnabled, focusEditedComposer, insertReeditMentionAt, onCloseMemberMenu, syncComposerUserInput])

    const insertEmoji = useCallback((emoji: ArkmeEmoji) => {
      if (composerDraftKey === undefined || busy) return
      syncComposerUserInput(true)
      const textarea = textareaRef.current
      const currentText = arkmeComposerDraftStore.get(composerDraftKey).text
      const start = textarea?.selectionStart ?? currentText.length
      const end = textarea?.selectionEnd ?? start
      const caretIndex = arkmeComposerDraftStore.insertEmoji(composerDraftKey, emoji, start, end)
      if (caretIndex === undefined) return
      focusEditedComposer(caretIndex)
    }, [busy, composerDraftKey, focusEditedComposer, syncComposerUserInput, textareaRef])

    const insertMemberMention = useCallback((member: MemberActionTarget) => {
      const textarea = textareaRef.current
      const currentLength = composerDraftKey === undefined ? 0 : arkmeComposerDraftStore.get(composerDraftKey).text.length
      const start = textarea?.selectionStart ?? currentLength
      const end = textarea?.selectionEnd ?? start
      insertMemberMentionAt(member, start, end)
    }, [composerDraftKey, insertMemberMentionAt, textareaRef])

    const insertBotMention = useCallback((botRef: string, displayName: string) => {
      const textarea = textareaRef.current
      const currentLength = composerDraftKey === undefined ? 0 : arkmeComposerDraftStore.get(composerDraftKey).text.length
      const start = textarea?.selectionStart ?? currentLength
      const end = textarea?.selectionEnd ?? start
      if (activeRecordReeditComposer !== undefined) {
        insertReeditMentionAt({ botRef }, displayName, start, end)
        onCloseBotMenu()
        return
      }
      if (composerDraftKey === undefined || !composerMentionsEnabled) return
      syncComposerUserInput(true)
      const cursor = arkmeComposerDraftStore.insertBotMention(composerDraftKey, botRef, displayName, start, end)
      onCloseBotMenu()
      if (cursor !== undefined) focusEditedComposer(cursor)
    }, [activeRecordReeditComposer, composerDraftKey, composerMentionsEnabled, focusEditedComposer, insertReeditMentionAt, onCloseBotMenu, syncComposerUserInput, textareaRef])

    const fillThoughtSuggestion = useCallback((text: string) => {
      if (!composerDraftKey || directAdmission.blocked || activeRecordReeditComposer || archiveReadOnly) return
      const current = arkmeComposerDraftStore.get(composerDraftKey).text
      syncComposerUserInput(true)
      const next = current.trim() ? `${current}\n${text}` : text
      arkmeComposerDraftStore.setText(composerDraftKey, next)
      const cursor = next.length
      onCloseDrawerForThoughtSuggestion()
      focusEditedComposer(cursor)
    }, [activeRecordReeditComposer, archiveReadOnly, composerDraftKey, directAdmission.blocked, focusEditedComposer, onCloseDrawerForThoughtSuggestion, syncComposerUserInput])

    const insertMentionCandidate = useCallback((member: ArkmeMentionCandidate) => {
      if (mentionTrigger === undefined) return
      if (activeRecordReeditComposer !== undefined && member.kind !== 'member') {
        if (member.kind === 'all') insertReeditMentionAt({ all: true }, '所有人', mentionTrigger.startIndex, mentionTrigger.endIndex)
        else if (member.kind === 'team') insertReeditMentionAt({ teamMentionRef: member.teamMentionRef }, member.displayName, mentionTrigger.startIndex, mentionTrigger.endIndex)
        else if (member.kind === 'bot') insertReeditMentionAt({ botRef: member.botRef }, member.displayName, mentionTrigger.startIndex, mentionTrigger.endIndex)
        return
      }
      if (member.kind === 'all') {
        if (composerDraftKey === undefined || !composerMentionsEnabled) return
        syncComposerUserInput(true)
        const cursor = arkmeComposerDraftStore.insertAllMention(
          composerDraftKey,
          mentionTrigger.startIndex,
          mentionTrigger.endIndex,
        )
        setMentionTrigger(undefined)
        if (cursor === undefined) return
        focusEditedComposer(cursor)
        return
      }
      if (member.kind === 'bot') {
        if (composerDraftKey === undefined || !composerMentionsEnabled) return
        syncComposerUserInput(true)
        const cursor = arkmeComposerDraftStore.insertBotMention(
          composerDraftKey,
          member.botRef,
          member.displayName,
          mentionTrigger.startIndex,
          mentionTrigger.endIndex,
        )
        setMentionTrigger(undefined)
        if (cursor === undefined) return
        focusEditedComposer(cursor)
        return
      }
      if (member.kind === 'team') {
        if (composerDraftKey === undefined || !composerMentionsEnabled) return
        syncComposerUserInput(true)
        const cursor = arkmeComposerDraftStore.insertTeamMention(composerDraftKey, member.teamMentionRef, member.displayName, mentionTrigger.startIndex, mentionTrigger.endIndex)
        setMentionTrigger(undefined)
        if (cursor !== undefined) focusEditedComposer(cursor)
        return
      }
      insertMemberMentionAt(member, mentionTrigger.startIndex, mentionTrigger.endIndex)
    }, [activeRecordReeditComposer, composerDraftKey, composerMentionsEnabled, focusEditedComposer, insertMemberMentionAt, insertReeditMentionAt, mentionTrigger, syncComposerUserInput])

    const insertHashTagCandidate = useCallback((item: ArkmeRecordTagItem) => {
      if (activeRecordReeditComposer !== undefined || hashTagTrigger === undefined || composerDraftKey === undefined) return
      syncComposerUserInput(true)
      const cursor = arkmeComposerDraftStore.insertHashTag(
        composerDraftKey,
        item.tagText,
        hashTagTrigger.startIndex,
        hashTagTrigger.endIndex,
      )
      setHashTagTrigger(undefined)
      activeHashTagStartRef.current = undefined
      dismissedHashTagStartRef.current = undefined
      if (cursor === undefined) return
      focusEditedComposer(cursor)
    }, [activeRecordReeditComposer, composerDraftKey, focusEditedComposer, hashTagTrigger, syncComposerUserInput])

    const updateComposerRichTrigger = useCallback((text: string, selectionStart: number, selectionEnd: number) => {
      if (activeRecordReeditComposer !== undefined) {
        setHashTagTrigger(undefined)
        activeHashTagStartRef.current = undefined
        dismissedHashTagStartRef.current = undefined
        const trigger = composerMentionsEnabled ? arkmeComposerMentionTrigger(text, selectionStart, selectionEnd) : undefined
        const textFormat = activeRecordReeditComposer.snapshot?.textFormat ?? activeRecordReeditComposer.item.textFormat
        setMentionTrigger(trigger && textFormat === 'markdown'
          && !arkmeMarkdownTextRanges(text).some(range => trigger.startIndex >= range.start && trigger.endIndex <= range.end) ? undefined : trigger)
        return
      }
      const nextHashTagTrigger = arkmeHashTagTrigger(text, selectionStart, selectionEnd)
      if (nextHashTagTrigger === undefined) {
        activeHashTagStartRef.current = undefined
        dismissedHashTagStartRef.current = undefined
      }
      if (nextHashTagTrigger !== undefined && dismissedHashTagStartRef.current === nextHashTagTrigger.startIndex) {
        setHashTagTrigger(undefined)
        return
      }
      if (nextHashTagTrigger !== undefined && activeHashTagStartRef.current !== nextHashTagTrigger.startIndex) {
        activeHashTagStartRef.current = nextHashTagTrigger.startIndex
        setHashTagRefreshRevision(value => value + 1)
      }
      setHashTagTrigger(nextHashTagTrigger)
      if (nextHashTagTrigger !== undefined) {
        setMentionTrigger(undefined)
        return
      }
      if (!composerMentionsEnabled) {
        setMentionTrigger(undefined)
        return
      }
      setMentionTrigger(arkmeComposerMentionTrigger(text, selectionStart, selectionEnd))
    }, [activeRecordReeditComposer, composerMentionsEnabled])

    const updateComposerText = useCallback((text: string, emojis?: readonly ArkmeComposerEmoji[]) => {
      if (activeRecordReeditComposer === undefined && directAdmission.blocked) return
      if (activeRecordReeditComposer !== undefined) {
        if (activeRecordReeditComposer.busy
          || preparationJobsRef.current.has(arkmeRecordReeditPreparationKey(activeRecordReeditComposer))) return
        syncComposerUserInput(text.length > 0 || activeRecordReeditComposer.attachments.length > 0)
        setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
          ? { ...current, textContent: text, mentions: reconcileArkmeComposerMentions(current.textContent, text, current.mentions ?? [], current.snapshot?.textFormat ?? current.item.textFormat), error: current.snapshot === undefined || current.conflict ? current.error : '' }
          : current)
        return
      }
      const currentAttachments = composerDraftKey === undefined ? [] : arkmeComposerDraftStore.get(composerDraftKey).attachments
      const hasUserContent = text.length > 0 || currentAttachments.length > 0
      syncComposerUserInput(hasUserContent)
      arkmeComposerDraftStore.setText(composerDraftKey, text, emojis)
    }, [activeRecordReeditComposer, composerDraftKey, directAdmission.blocked, preparationJobsRef, setRecordReeditComposer, syncComposerUserInput])

    const sendSuggestedPackSticker = useCallback(async (suggestion: StickerKeywordSuggestion) => {
      if (
        source === undefined
        || (source.kind !== 'private_chat' && source.kind !== 'group_chat')
        || stickerSuggestSendingRef.current
        || activeSelectMode !== undefined
        || directAdmission.blocked
        || activeRecordReeditComposer !== undefined
        || archiveReadOnly
      ) {
        return
      }
      const expectedScope = captureComposerAsyncScope()
      const targetDraftKey = composerDraftKey
      const sentQuery = targetDraftKey === undefined ? '' : arkmeComposerDraftStore.get(targetDraftKey).text
      const targetSourceRef = source.sourceRef
      const targetRepresentation = selectedTeamIdentity?.selection
      const targetSpeakAsPersonal = speakAsPersonalInDelegatedGroup
      const caption = suggestion.sticker.caption?.trim() ?? ''
      stickerSuggestSendingRef.current = true
      setStickerSuggestSending(true)
      try {
        await callArkme<ArkmeSourceSendResult>('sticker-packs.send', {
          sourceRef: targetSourceRef,
          fileAssetUid: suggestion.sticker.file_asset_uid,
          fileName: `${suggestion.sticker.sticker_id}.webp`,
          mimeType: suggestion.sticker.mime_type || 'image/webp',
          stickerMeta: {
            packId: suggestion.packId,
            ...(suggestion.packVersion ? { packVersion: suggestion.packVersion } : {}),
            stickerId: suggestion.sticker.sticker_id,
            ...(caption === '' ? {} : { caption }),
            isAnimated: suggestion.sticker.is_animated,
          },
          recordUid: crypto.randomUUID(),
          relationUid: crypto.randomUUID(),
          sendAtMillis: Date.now(),
          ...(targetRepresentation === undefined ? {} : { representation: targetRepresentation }),
          ...(targetSpeakAsPersonal ? { speakAsPersonal: true } : {}),
        })
        if (
          targetDraftKey !== undefined
          && arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) === expectedScope.accountKey
          && arkmeComposerDraftStore.get(targetDraftKey).text === sentQuery
        ) {
          arkmeComposerDraftStore.setText(targetDraftKey, '')
          if (sameComposerAsyncScope(expectedScope)) {
            syncComposerUserInput(false)
          }
        }
        if (sameComposerAsyncScope(expectedScope)) {
          await onReturnToLatestTimeline()
        }
      } catch (caught) {
        if (sameComposerAsyncScope(expectedScope)) {
          onError(caught instanceof Error ? caught.message : tr('表情发送失败'))
        }
      } finally {
        stickerSuggestSendingRef.current = false
        setStickerSuggestSending(false)
      }
    }, [
      activeRecordReeditComposer,
      activeSelectMode,
      archiveReadOnly,
      captureComposerAsyncScope,
      composerDraftKey,
      directAdmission.blocked,
      onError,
      onReturnToLatestTimeline,
      sameComposerAsyncScope,
      selectedTeamIdentity?.selection,
      source,
      speakAsPersonalInDelegatedGroup,
      syncComposerUserInput,
    ])

    const pendingExtensionMentionTargetRef = useRef<ArkmeComposerDraftSnapshot['extensionTarget']>()
    useEffect(() => {
      if (pendingExtensionMentionTargetRef.current !== composerExtensionTarget) {
        pendingExtensionMentionTargetRef.current = undefined
        return
      }
      if (composerExtensionTarget === undefined
        || source?.kind !== 'group_chat'
        || !activeConversation || activeRecordReeditComposer !== undefined) return
      const item = composerExtensionTarget.item
      const member = item.memberRef === undefined ? undefined : conversationMemberByRef.get(item.memberRef)
      if (member === undefined && !conversationMemberComplete && conversationMemberError === undefined) return
      pendingExtensionMentionTargetRef.current = undefined
      if (item.isMe || member === undefined || member.isSelf || member.status !== 'active'
        || member.mentionRef === undefined || member.mentionDisplayName === undefined) return
      const current = arkmeComposerDraftStore.get(composerDraftKey)
      if (current.attachments.length > 0 || current.emojis.length > 0) return
      const mention = current.mentions.length === 1 ? current.mentions[0] : undefined
      const onlyMention = mention !== undefined && mention.all !== true
        && current.text.trim() === current.text.slice(mention.startIndex, mention.startIndex + mention.length).trim()
      if (current.text.trim() !== '' && !onlyMention) return
      insertMemberMentionAt(member, 0, current.text.length)
    }, [
      activeConversation,
      activeRecordReeditComposer,
      composerDraftKey,
      composerExtensionTarget,
      conversationMemberByRef,
      conversationMemberComplete,
      conversationMemberError,
      insertMemberMentionAt,
      source,
    ])

    const rememberSentHashTags = useCallback((
      accountKey: string,
      itemUid: string,
      textContent: string,
      sendAtMillis: number,
      textFormat?: 'plain' | 'markdown',
    ) => {
      if (arkmeAuthenticatedAccountKey(arkmeAuthStore.getSnapshot().auth) !== accountKey) return
      setHashTagMemory(current => ({
        accountKey,
        items: arkmeMergeHashTagSuggestions(current.accountKey === accountKey ? current.items : [], [{
          itemUid,
          textContent,
          textFormat: textFormat ?? 'plain',
          sendAtMillis,
        }]),
      }))
    }, [])

    useImperativeHandle(ref, () => ({
      updateComposerText,
      syncComposerUserInput,
      insertMemberMention,
      insertMemberMentionAt,
      insertBotMention,
      fillThoughtSuggestion,
      rememberSentHashTags,
      markExtensionMentionTarget: target => { pendingExtensionMentionTargetRef.current = target },
      stopMessagePreparing: () => { messagePreparing.stop() },
      closeAddMenu: () => { setAddMenuOpen(false) },
      closePickers: () => {
        setAddMenuOpen(false)
        setArticlePickerScope(undefined)
        setResourcePicker(undefined)
      },
      clearRichTriggers: () => {
        setHashTagTrigger(undefined)
        activeHashTagStartRef.current = undefined
        dismissedHashTagStartRef.current = undefined
        setMentionTrigger(undefined)
      },
      focusReeditEnd: generation => {
        setEditedComposerSelection({
          scope: captureComposerAsyncScope(),
          reeditGeneration: generation,
          request: { atEnd: true },
        })
      },
      resetDraftPreview: () => { setDraftPreview(undefined) },
      focus: () => { textareaRef.current?.focus() },
      getQuoteReplySupport: () => quoteReplySupportRef.current,
    }), [
      captureComposerAsyncScope,
      fillThoughtSuggestion,
      insertBotMention,
      insertMemberMention,
      insertMemberMentionAt,
      messagePreparing,
      rememberSentHashTags,
      syncComposerUserInput,
      textareaRef,
      updateComposerText,
    ])

    // Stable callbacks for ArkmeEmojiPicker so keystrokes never trigger global listener churn.
    const getCaretGeometry = useCallback(() => textareaRef.current?.getCaretGeometry(), [textareaRef])
    const getEditorGeometry = useCallback(() => textareaRef.current?.getEditorGeometry(), [textareaRef])
    const getComposerAnchorElement = useCallback(() => composerRef.current, [composerRef])
    const handleOpenStickerMarket = useCallback(() => {
      arkmeUi.showMarketplace({ section: 'published', category: 'sticker' })
    }, [])
    const handleLaunchStickerWorkshop = useCallback((context: Parameters<typeof arkmeStickerPackStore.openWorkshop>[0]) => {
      arkmeStickerPackStore.openWorkshop(context)
    }, [])
    const handleUploadFavoriteSticker = useCallback(async (file: File) => {
      if (composerDraftKey === undefined) throw new Error('请先选择聊天')
      return await uploadFavoriteSticker(file)
    }, [composerDraftKey])
    const handleStickerSent = useCallback(async () => {
      if (!sameComposerAsyncScope(composerAsyncScope)) return
      await onReturnToLatestTimeline()
    }, [composerAsyncScope, onReturnToLatestTimeline, sameComposerAsyncScope])

    const composerPlaceholder = arkmeComposerPlaceholderText(
      arkmeComposerPlaceholderTargetForSource(selectedSource, conversationMemberComplete && conversationMemberError === undefined ? conversationMembers.length : 0),
    ) + (selectedTeamIdentity ? ` · ${tr('我 · {v0}团队', { v0: selectedTeamIdentity.team.name })}` : '')
    const effectiveComposerPlaceholder = activeRecordReeditComposer !== undefined
      ? '重新编辑快记…'
      : directAdmission.blocked ? directAdmission.message
      : composerExtensionTarget === undefined
        ? composerPlaceholder
        : tr('发送到「{v0}」…', { v0: source?.displayName ?? '' })
    const activeComposerTargetItem = activeRecordReeditComposer === undefined
      ? composerExtensionTarget?.item
      : {
        ...activeRecordReeditComposer.item,
        title: activeRecordReeditComposer.snapshot?.title ?? activeRecordReeditComposer.item.title,
        textContent: activeRecordReeditComposer.snapshot?.textContent ?? activeRecordReeditComposer.item.textContent,
      }
    const composerHasTarget = activeComposerTargetItem !== undefined
    const destinationName = source?.displayName ?? ''
    const destinationMemberCount = source?.kind === 'group_chat'
      ? arkmeComposerGroupMemberCount(conversationMemberComplete && conversationMemberError === undefined
        ? conversationMembers.length : 0, source.groupAvatar?.memberCount)
      : undefined

    const composerInfoRow = <ArkmeComposerInfoRow focused={composerInputFocused}
      variant={source?.kind === 'private_chat' ? 'direct' : source?.kind === 'group_chat' ? 'group' : 'self'}
      {...(sourceIsChat ? { destination: destinationName } : {})}
      {...(destinationMemberCount === undefined ? {} : { memberCount: destinationMemberCount })}
      shortcuts={sourceIsChat && source ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto', minWidth: 0 }}>
        <ArkmeConversationArrangements key={`${authenticatedAccountKey}:${source.sourceKey ?? source.sourceRef}`}
          source={source} accountScope={authenticatedAccountKey ?? ''} active={active && activeConversation} refreshRevision={conversationArrangementRevision} />
        {conversationMiniAppEligible && authenticatedAccountKey && <ArkmeConversationMiniAppStrip
          accountKey={authenticatedAccountKey}
          active={active && activeConversation}
          kind={source.kind === 'private_chat' ? 'direct' : 'group'}
          sourceRef={source.sourceRef}
          {...(activeSidebarMiniAppExtensionId ? { activeExtensionId: activeSidebarMiniAppExtensionId } : {})}
          onOpenSidebar={onOpenConversationSheetApp}
        />}
      </div> : !sourceIsChat && selfCalendarMiniAppEligible && source && authenticatedAccountKey ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto', minWidth: 0 }}>
        <ArkmeSelfCalendarChip
          accountKey={authenticatedAccountKey}
          active={active && activeConversation}
          source={source}
          deferPrefetch={selfCalendarDeferPrefetch}
          {...(activeSidebarMiniAppExtensionId ? { activeExtensionId: activeSidebarMiniAppExtensionId } : {})}
          onOpenSidebar={onOpenConversationSheetApp}
        />
        <ArkmeSelfTagSpaceChip
          accountKey={authenticatedAccountKey}
          active={active && activeConversation}
          source={source}
          {...(activeSidebarMiniAppExtensionId ? { activeExtensionId: activeSidebarMiniAppExtensionId } : {})}
          onOpenSidebar={onOpenConversationSheetApp}
        />
      </div> : undefined}>
      <ArkmeComposerInputStats
        active={activeConversation}
        visible={composerStatsVisible}
        textLength={composerTextLength}
        {...(composerInputStartedAtMillis === undefined ? {} : { startedAtMillis: composerInputStartedAtMillis })}
        showsInputTime={composerShowsInputTime}
        onToggle={() => {
          const next = !composerShowsInputTime
          setComposerShowsInputTime(next)
          textareaRef.current?.focus()
        }}
      />
    </ArkmeComposerInfoRow>

    return <>
      {(!archiveReadOnly || activeRecordReeditComposer !== undefined) && <footer data-arkme-width-composer className="arkme-conversation-composer"
        aria-hidden={activeSelectMode !== undefined || undefined}
        {...(activeSelectMode === undefined ? {} : { inert: '' })}
        style={{ ...styles.composer, ...(activeSelectMode === undefined ? {} : { visibility: 'hidden', pointerEvents: 'none' }) }}
        onClick={event => { focusArkmeComposerFromClick(textareaRef.current, event) }}
        onDragOver={event => { if (!composerFileAddingDisabled && Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } }}
        onDrop={event => { if (!composerFileAddingDisabled && event.dataTransfer.files.length > 0) { event.preventDefault(); void onSelectFiles(event.dataTransfer.files) } }}
      ><div style={styles.composerStack}>
        {activeRecordReeditComposer !== undefined && activeRecordReeditComposer.error !== ''
          && <div role="alert" style={styles.error}>{activeRecordReeditComposer.error}</div>}
        {activeRecordReeditComposer !== undefined && (activeRecordReeditComposer.conflict !== undefined
          || (activeRecordReeditComposer.snapshot?.draft !== undefined
            && activeRecordReeditComposer.snapshot.draft.baseVersion !== undefined
            && activeRecordReeditComposer.snapshot.draft.baseVersion !== activeRecordReeditComposer.snapshot.version)) && <button data-arkme-feedback="neutral"
          type="button" style={styles.retry} disabled={composerFilesDisabled}
          aria-label={activeRecordReeditComposer.conflict === 'draft' ? '重新载入草稿' : '放弃草稿并重新载入'}
          onClick={() => setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
            ? { ...current, recoveryConfirmation: true } : current)}
        >{activeRecordReeditComposer.conflict === 'draft' ? '重新载入草稿' : '放弃草稿并重新载入'}</button>}
        {activeRecordReeditComposer?.recoveryConfirmation && <ArkmeConfirmDialog
          titleId="arkme-reedit-recovery-title"
          title={activeRecordReeditComposer.conflict === 'draft' ? '重新载入最新草稿？' : '放弃草稿并重新载入？'}
          description={activeRecordReeditComposer.conflict === 'draft'
            ? '当前输入区将替换为其他入口保存的最新草稿。不会删除草稿或修改已保存的快记。'
            : '本机这份重新编辑草稿中的正文和附件改动将被放弃，重新载入已保存的快记。此操作不会删除线上附件。'}
          busy={activeRecordReeditComposer.busy}
          error={activeRecordReeditComposer.error}
          confirmTone={activeRecordReeditComposer.conflict === 'draft' ? 'primary' : 'danger'}
          confirmLabel={activeRecordReeditComposer.conflict === 'draft' ? '重新载入' : '放弃并重新载入'}
          busyLabel={tr('正在重新载入…')}
          onClose={() => setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer) && !current.busy
            ? { ...current, recoveryConfirmation: false } : current)}
          onConfirm={() => { void onRecoverRecordReedit() }}
        />}
        {composerInfoRow}
        {(quoteNavigation.back || quoteNavigation.notice) && <div role="status" style={{ padding: '4px 10px', fontSize: 12, color: arkmeTheme.secondary }}>
          {quoteNavigation.notice}
          {quoteNavigation.back && <button type="button" onClick={() => { const back = quoteNavigation.back; quoteNavigation.clear(); if (back) onJumpToQuoteBack(back) }} style={{ border: 0, background: 'transparent', color: arkmeTheme.text, cursor: 'pointer', font: 'inherit' }}>返回回复位置</button>}
        </div>}
        {activeComposerTargetItem !== undefined && <ArkmeComposerTargetPreview
          mode={activeRecordReeditComposer === undefined ? 'extension' : 'reedit'}
          {...(activeRecordReeditComposer === undefined ? composerExtensionTarget?.quote ? { label: sourceIsChat ? `回复 ${arkmeTimelineDetailSenderText(activeComposerTargetItem, conversationMembers)}` : '延展片段' } : {} : { label: tr('重新编辑:') })}
          text={activeRecordReeditComposer === undefined && composerExtensionTarget?.quote ? composerExtensionTarget.quote.text : activeComposerTargetItem.textContent.trim() || activeComposerTargetItem.title.trim()}
          quote={activeRecordReeditComposer === undefined && !!composerExtensionTarget?.quote}
          closeLabel={activeRecordReeditComposer === undefined ? composerExtensionTarget?.quote ? '取消引用' : '取消延展' : '关闭重新编辑'}
          disabled={activeRecordReeditComposer?.busy === true || preparingReeditFiles}
          onClose={() => {
            if (activeRecordReeditComposer === undefined) { arkmeComposerDraftStore.setExtensionTarget(composerDraftKey, undefined); textareaRef.current?.focus() }
            else onCloseRecordReedit()
          }}>
            {(activeRecordReeditComposer !== undefined || !composerExtensionTarget?.quote) && <ArkmeComposerTargetAttachments blocks={activeRecordReeditComposer !== undefined
              ? (activeComposerTargetItem.contentBlocks ?? [])
              : resolveComposerExtensionTargetBlocks(activeComposerTargetItem, itemsRef.current ?? [], extensionTimelineDelta, hideSyncWindow)} />}
        </ArkmeComposerTargetPreview>}
        {activeRecordReeditComposer === undefined && composerExtensionTarget?.quote && !quoteReplySupport.ready && <div role="status" data-arkme-quote-support style={{ padding: '6px 10px', fontSize: 12, color: arkmeTheme.secondary }}>
          {quoteReplySupport.message} <button type="button" onClick={quoteReplySupport.retry} style={{ font: 'inherit', color: arkmeTheme.text, border: 0, background: 'transparent', cursor: 'pointer' }}>重新检查</button>
        </div>}
        {sourceIsChat
          && activeRecordReeditComposer === undefined
          && !directAdmission.blocked
          && activeSelectMode === undefined
          && !archiveReadOnly
          && hashTagTrigger === undefined
          && mentionTrigger === undefined
          && attachments.length === 0
          && pendingArticle === undefined
          && subscribedStickerPacks.accountKey === authenticatedAccountKey
          && subscribedStickerPacks.items.length > 0
          && <ArkmeStickerKeywordSuggestBar
            query={visibleComposerText}
            subscriptions={subscribedStickerPacks.items}
            packItemsById={stickerPackItemsById.accountKey === authenticatedAccountKey ? stickerPackItemsById.itemsById : {}}
            disabled={composerTextDisabled || stickerSuggestSending}
            onSelect={sendSuggestedPackSticker}
          />}
        {source?.directPairKey?.startsWith('pending_email:') ? <button
          type="button"
          data-arkme-pending-email-reply-bar="true"
          onClick={() => {
            const to = source.counterpartEmail?.trim()
            arkmeMailMiniApp.open({ route: 'compose', ...(to ? { to } : {}) })
          }}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: '12px 16px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.border}`,
            background: 'var(--arkme-surface, #f9fafb)',
            color: 'var(--arkme-accent, #2563eb)',
            fontSize: 14,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          ✉️ {tr('点击通过即我邮箱回复')}{source.counterpartEmail ? ` (${source.counterpartEmail})` : ''}…
        </button> : <ArkmeComposerCard focused={composerInputFocused} hasTarget={composerHasTarget} highlighted={composerResize.highlighted} borderColor={arkmeTheme.border}
          ref={composerRef}
          className="arkme-conversation-composer-inner"
          data-arkme-primary-composer="true"
          data-arkme-composer-focused={composerInputFocused ? 'true' : 'false'}
          data-arkme-composer-resize-highlighted={composerResize.highlighted ? 'true' : undefined}
          style={{
            ...styles.composerInner,
          }}
        >
        {composerResize.handle}
        {addMenuOpen && <ArkmeActionMenu label={tr('添加内容')} side="top"
          getAnchorRect={() => addMenuTriggerRef.current?.getBoundingClientRect() ?? null}
          onClose={() => setAddMenuOpen(false)} actions={[
            { id: 'files', label: '本地文件', icon: <IconPaperclipOutlineMedium />, onSelect: () => { setAddMenuOpen(false); fileInputRef.current?.click() } },
            activeRecordReeditComposer === undefined && { id: 'cloud', label: '云端文件', icon: <Cloud />, onSelect: () => { setResourcePicker({ kind: 'file', scope: captureComposerAsyncScope() }); setAddMenuOpen(false) } },
            activeRecordReeditComposer === undefined && { id: 'article', label: '即我文档', icon: <Article />, disabled: pendingArticle?.sending === true, onSelect: () => { if (pendingArticle?.sending) return; setArticlePickerScope(captureComposerAsyncScope()); setAddMenuOpen(false) } },
            activeRecordReeditComposer === undefined && { id: 'gallery', label: '视图库', icon: <Images />, onSelect: () => { setResourcePicker({ kind: 'gallery', scope: captureComposerAsyncScope() }); setAddMenuOpen(false) } },
            activeRecordReeditComposer === undefined && source?.kind === 'private_chat' && { id: 'write-email', label: '邮件', icon: <Article />, onSelect: () => { setAddMenuOpen(false); arkmeMailMiniApp.open({ route: 'compose', ...(source?.counterpartEmail ? { to: source.counterpartEmail } : {}) }) } },
          ]} />}
        <input ref={fileInputRef} type="file" multiple hidden onChange={event => { void onSelectFiles(event.currentTarget.files) }} />
        <div className="arkme-conversation-input-card">
        {pendingArticle && <div data-arkme-pending-article="true" style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '8px 12px', padding: '10px 12px', border: `1px solid ${arkmeTheme.border}`, borderRadius: 10, background: arkmeTheme.layer1, color: arkmeTheme.text }}>
          <IconEditOutlineMedium />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 }}>{pendingArticle.article.kind === 'existing' ? pendingArticle.article.detail.title : pendingArticle.article.draft.title}</div>
            <div style={{ color: arkmeTheme.secondary, fontSize: 12, marginTop: 4 }}>{pendingArticle.sending ? '长文发送中…' : '长文将单独发送，原文字和附件保留'}</div>
            {pendingArticle.error && <div role="alert" style={{ color: arkmeTheme.danger, fontSize: 12 }}>{pendingArticle.error} {tr('· 点击发送重试')}</div>}
          </div>
          <button type="button" aria-label={tr('移除待发送长文')} disabled={pendingArticle.sending} style={{ color: arkmeTheme.secondary, background: 'transparent', border: 0, cursor: 'pointer', fontSize: 20 }} onClick={() => { if (articleDraftKey) composerArticleStore.remove(articleDraftKey) }}>×</button>
        </div>}
        {visibleComposerAttachments.length > 0 && <ArkmeAttachmentStrip attachments={visibleComposerAttachments} disabled={composerFilesDisabled}
          onMove={(from, to) => {
            if (composerFilesDisabled) return
            if (activeRecordReeditComposer === undefined) arkmeComposerDraftStore.moveAttachment(composerDraftKey, from, to)
            else setRecordReeditComposer(current => {
              if (!sameArkmeRecordReeditSession(current, activeRecordReeditComposer)) return current
              const next = [...current.attachments]
              const attachment = next[from]
              if (attachment === undefined || to < 0 || to >= next.length) return current
              next.splice(from, 1); next.splice(to, 0, attachment)
              return { ...current, attachments: next, error: '' }
            })
          }}
          canPreview={attachment => activeRecordReeditComposer === undefined
            ? attachment.localFile !== undefined || attachment.resourceMediaRef !== undefined
            : activeRecordReeditComposer.attachments.some(view => arkmeAttachmentId(view) === arkmeAttachmentId(attachment)
              && arkmeRecordReeditAttachmentBlock(view) !== undefined)}
          onPreview={attachment => {
            if (activeRecordReeditComposer === undefined) {
              const block = composerAttachmentBlock(attachment, 0)
              if (block) {
                if (attachmentPreviewBridge()?.version === 1) {
                  try { openSessionAttachmentPreview(attachments.flatMap((value, index) => { const item = composerAttachmentBlock(value, index); return item ? [item] : [] }), block, 'composer') }
                  catch { onError('无法创建预览窗口，请再次点击附件重试') }
                } else setDraftPreview(block)
              }
            } else {
              const view = activeRecordReeditComposer.attachments.find(view => arkmeAttachmentId(view) === arkmeAttachmentId(attachment))
              if (view !== undefined) {
                const block = arkmeRecordReeditAttachmentBlock(view)
                if (block !== undefined && attachmentPreviewBridge()?.version === 1) {
                  try { openSessionAttachmentPreview(activeRecordReeditComposer.attachments.flatMap(value => { const item = arkmeRecordReeditAttachmentBlock(value); return item === undefined ? [] : [item] }), block, 'composer-reedit') }
                  catch { onError('无法创建预览窗口，请再次点击附件重试') }
                } else setDraftPreview(block)
              }
            }
          }}
          onRemove={attachment => {
            if (composerFilesDisabled) return
            if (activeRecordReeditComposer !== undefined) {
              setRecordReeditComposer(current => sameArkmeRecordReeditSession(current, activeRecordReeditComposer)
                ? { ...current, attachments: current.attachments.filter(view => arkmeAttachmentId(view) !== arkmeAttachmentId(attachment)), error: '' }
                : current)
              setDraftPreview(undefined)
              return
            }
            arkmeComposerDraftStore.removeAttachment(composerDraftKey, arkmeAttachmentId(attachment))
            if (attachment.localFile !== undefined) void callArkme('files.local.remove', { fileRef: attachment.localFile.fileRef }).catch(caught => onError(errorMessage(caught)))
          }}
        />}
        {activeRecordReeditComposer?.attachments.some(attachment => attachment.unavailable) && <div role="status" style={styles.error}>{tr('部分附件不可用，请移除后重新添加')}</div>}
        {activeConversation && draftPreview !== undefined && typeof document !== 'undefined' && createPortal(<ArkmeMediaPreview selected={draftPreview} blocks={activeRecordReeditComposer === undefined
          ? attachments.flatMap((attachment, index) => { const block = composerAttachmentBlock(attachment, index); return block ? [block] : [] })
          : activeRecordReeditComposer.attachments.flatMap(attachment => { const block = arkmeRecordReeditAttachmentBlock(attachment); return block === undefined ? [] : [block] })} onSelect={setDraftPreview} onClose={() => setDraftPreview(undefined)} openLocalFile={false} />, document.body)}
        {activeRecordReeditComposer === undefined && hashTagTrigger !== undefined && <div ref={hashTagSuggestionListRef} style={styles.mentionSuggestions} role="listbox" aria-label={tr('选择标签')}>
          {hashTagCandidates.length === 0 && !hashTagError
            ? <div style={styles.mentionSuggestionsEmpty}>{hashTagLoading ? '正在加载标签…' : '暂无匹配标签，可继续输入创建新标签'}</div>
            : hashTagCandidates.map((item, index) => <button data-arkme-feedback="neutral"
              key={`${item.normalizedTag}:${item.tagText}`}
              type="button"
              role="option"
              aria-selected={index === hashTagCandidateIndex}
              style={{
                ...styles.mentionSuggestionRow,
                ...(index === hashTagCandidateIndex ? styles.mentionSuggestionRowActive : {}),
              }}
              onMouseEnter={() => { setHashTagCandidateIndex(index) }}
              onMouseDown={event => {
                event.preventDefault()
                insertHashTagCandidate(item)
              }}
            >
              <span style={{ ...styles.mentionSuggestionBotAvatar, flex: 'none', fontWeight: 600 }} aria-hidden>#</span>
              <span style={styles.mentionSuggestionText}>
                <span style={styles.mentionSuggestionName}>{item.tagText}</span>
                <span style={styles.mentionSuggestionSecondary}>{tr('使用')} {item.recordCount} {tr('次')}</span>
              </span>
            </button>)}
          {hashTagError && <div role="status" style={styles.mentionSuggestionsEmpty}>{tr('标签加载失败，')}<button type="button" onMouseDown={event => event.preventDefault()} onClick={() => hashTagRetryRef.current?.()}>{tr('重试')}</button>
          </div>}
        </div>}
        {mentionTrigger !== undefined && <ArkmeMentionSuggestions session={mentionSession}
          style={styles.mentionSuggestions!}
          loading={mentionLoading}
          error={sourceIsChat && (mentionBots.error || mentionTeams.error)} onRetry={() => { mentionBots.retry(); mentionTeams.retry() }} onSelect={insertMentionCandidate}
          rowStyles={{
            row: styles.mentionSuggestionRow!, rowActive: styles.mentionSuggestionRowActive!,
            avatar: styles.mentionSuggestionAvatar!, botAvatar: styles.mentionSuggestionBotAvatar!,
            text: styles.mentionSuggestionText!, name: styles.mentionSuggestionName!, secondary: styles.mentionSuggestionSecondary!,
          }}
        />}
        <ArkmeRichComposerInput
          textFormat={activeRecordReeditComposer?.snapshot?.textFormat ?? activeRecordReeditComposer?.item.textFormat ?? 'plain'}
          markdownEnabled={activeRecordReeditComposer === undefined && markdownQuickNotesEnabled}
          key={activeRecordReeditComposer === undefined ? composerDraftKey : `record-reedit:${activeRecordReeditComposer.generation}`}
          className="arkme-conversation-textarea"
          ref={textareaRef}
          style={{ ...styles.textarea!, ...composerResize.editorStyle }}
          value={visibleComposerText}
          mentions={activeRecordReeditComposer === undefined ? composerDraft.mentions : activeRecordReeditComposer.mentions ?? []}
          emojis={activeRecordReeditComposer === undefined ? composerDraft.emojis : []}
          maxLength={activeRecordReeditComposer?.snapshot?.maxTextLength ?? (activeRecordReeditComposer?.item.displayKind === 1 ? 40000 : 20000)}
          placeholder={effectiveComposerPlaceholder}
          ariaLabel={activeRecordReeditComposer === undefined ? effectiveComposerPlaceholder : '重新编辑快记'}
          disabled={composerTextDisabled}
          selectionRequest={activeConversation && !composerTextDisabled
            && editedComposerSelection !== undefined
            && sameComposerAsyncScopeValue(editedComposerSelection.scope, composerAsyncScope)
            && authenticatedAccountKey === editedComposerSelection.scope.accountKey
            && activeRecordReeditComposer?.generation === editedComposerSelection.reeditGeneration
            ? editedComposerSelection.request : undefined}
          markdown={activeRecordReeditComposer === undefined && !directAdmission.blocked ? composerDraft.markdown : undefined}
          onMarkdownChange={(markdown, text, mentions, emojis) => {
            if (activeRecordReeditComposer === undefined && !directAdmission.blocked) arkmeComposerDraftStore.setMarkdown(composerDraftKey, markdown, text, mentions, emojis)
          }}
          onTextChange={updateComposerText}
          onInputActivity={text => {
            messagePreparing.input(text)
            if (text.trim() && recordInputCaptureDraftKey) recordInputCaptureOwner.beginUserInput(recordInputCaptureDraftKey)
          }}
          onFocus={() => { messagePreparing.focus(true); setComposerInputFocused(true) }}
          onBlur={() => { messagePreparing.focus(false); setComposerInputFocused(false) }}
          onSelectionChange={updateComposerRichTrigger}
          onPaste={event => {
            if (composerFileAddingDisabled) return
            const files = arkmeClipboardFiles(event.clipboardData)
            if (files.length === 0) return
            event.preventDefault()
            const restoreFocus = beginPasteFocus()
            setEditedComposerSelection(undefined)
            void onSelectFiles(files, true).finally(restoreFocus)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (activeRecordReeditComposer === undefined && hashTagTrigger !== undefined) {
              if (event.key === 'Escape') {
                event.preventDefault()
                dismissedHashTagStartRef.current = hashTagTrigger.startIndex
                setHashTagTrigger(undefined)
                return
              }
              if (event.key === 'ArrowDown' && hashTagCandidates.length > 0) {
                event.preventDefault()
                setHashTagCandidateIndex(index => (index + 1) % hashTagCandidates.length)
                return
              }
              if (event.key === 'ArrowUp' && hashTagCandidates.length > 0) {
                event.preventDefault()
                setHashTagCandidateIndex(index => (index + hashTagCandidates.length - 1) % hashTagCandidates.length)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && hashTagCandidates.length > 0) {
                event.preventDefault()
                const selectedCandidate = hashTagCandidates[Math.min(hashTagCandidateIndex, hashTagCandidates.length - 1)]
                if (selectedCandidate !== undefined) insertHashTagCandidate(selectedCandidate)
                return
              }
            }
            if (mentionTrigger !== undefined && !event.nativeEvent.isComposing) {
              if (event.key === 'Escape') {
                event.preventDefault()
                setMentionTrigger(undefined)
                return
              }
              if (event.key === 'ArrowDown' && mentionCandidates.length > 0) {
                event.preventDefault()
                mentionSession.move(1)
                return
              }
              if (event.key === 'ArrowUp' && mentionCandidates.length > 0) {
                event.preventDefault()
                mentionSession.move(-1)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && mentionSession.rows.length > 0) {
                event.preventDefault()
                const selectedCandidate = mentionSession.activeCandidate
                if (selectedCandidate !== undefined) insertMentionCandidate(selectedCandidate)
                return
              }
            }
            if (activeRecordReeditComposer !== undefined && !event.nativeEvent.isComposing && (event.key === 'Backspace' || event.key === 'Delete')) {
              const deletion = arkmeComposerAtomicDeletion(
                visibleComposerText,
                activeRecordReeditComposer.mentions ?? [],
                textareaRef.current?.selectionStart ?? visibleComposerText.length,
                textareaRef.current?.selectionEnd ?? visibleComposerText.length,
                event.key === 'Backspace' ? 'backward' : 'forward',
              )
              if (deletion) {
                event.preventDefault()
                updateComposerText(deletion.text)
                focusEditedComposer(deletion.caretIndex)
                return
              }
            }
            if (activeRecordReeditComposer === undefined && !event.nativeEvent.isComposing && (event.key === 'Backspace' || event.key === 'Delete')) {
              const caret = arkmeComposerDraftStore.deleteMentionAtSelection(
                composerDraftKey,
                textareaRef.current?.selectionStart ?? draft.length,
                textareaRef.current?.selectionEnd ?? draft.length,
                event.key === 'Backspace' ? 'backward' : 'forward',
              )
              if (caret !== undefined) {
                event.preventDefault()
                focusEditedComposer(caret)
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (canSend) void onSend()
            }
          }}
        />
        </div>
        <div data-arkme-composer-footer="tools" style={styles.tools}><div style={styles.toolGroup}><ArkmeComposerToolButton ref={addMenuTriggerRef} onPointerDown={event => event.stopPropagation()} aria-label={tr("添加内容")} aria-haspopup="menu" aria-expanded={addMenuOpen} disabled={composerFileAddingDisabled} onClick={() => { setAddMenuOpen(value => !value) }}>{activeRecordReeditComposer !== undefined && preparingReeditFiles ? <ArkmeFilePreparingIndicator /> : <ArkmeComposerPlusIcon />}</ArkmeComposerToolButton><ArkmeEmojiPicker
          representation={selectedTeamIdentity?.selection}
          speakAsPersonal={speakAsPersonalInDelegatedGroup}
          key={`emoji-picker:${authenticatedAccountKey}:${conversationOverlayKey}`}
          accountKey={authenticatedAccountKey}
          disabled={activeSelectMode !== undefined || directAdmission.blocked || activeRecordReeditComposer !== undefined}
          scopeKey={composerDraftKey}
          stickerPacksEnabled
          {...(source?.kind === 'private_chat' || source?.kind === 'group_chat' ? { sourceRef: source.sourceRef } : {})}
          onOpenStickerMarket={handleOpenStickerMarket}
          onLaunchWorkshop={handleLaunchStickerWorkshop}
          getCaretGeometry={getCaretGeometry}
          getEditorGeometry={getEditorGeometry}
          getAnchorElement={getComposerAnchorElement}
          onSelect={insertEmoji}
          onUploadSticker={handleUploadFavoriteSticker}
          onStickerSent={handleStickerSent}
          onError={onError}
        />{authenticatedUserId !== undefined && activeRecordReeditComposer === undefined && arkmeSourceSupportsRecordInputCapture(source?.kind) && <ArkmeComposerScreenshotButton
          userId={authenticatedUserId}
          scope={composerAsyncScope}
          active={activeConversation}
          disabled={composerFileAddingDisabled || activeSelectMode !== undefined || !activeConversation}
          isCurrent={() => sameComposerAsyncScope(composerAsyncScope) && recordReeditComposerRef.current === undefined}
          onBegin={options => {
            syncComposerUserInput(true)
            textareaRef.current?.focus({ preventScroll: true })
            return beginPasteFocus({ nativeDialog: true, ...options })
          }}
          onFile={file => onSelectFiles([file], true)}
          onError={onError}
        />}<ArkmeDictationButton key={`dictation:${composerDraftKey}:${activeRecordReeditComposer?.item.itemUid ?? ''}`} scopeKey={composerDraftKey} active={activeConversation && activeSelectMode === undefined} disabled={composerFilesDisabled || directAdmission.blocked} getTarget={() => textareaRef.current?.createDictationTarget?.()} onBusyChange={setDictationBusy} /></div><div style={styles.composerSendArea}>
          {authenticatedUserId !== undefined && authenticatedAccountKey !== undefined
            && source !== undefined && isArkmeSelfWorkspaceSource(source)
            && activeRecordReeditComposer === undefined && <ArkmeSelfRolePicker
              accountKey={authenticatedAccountKey}
              userId={authenticatedUserId}
              selectedRole={selectedSelfRole}
              onSelect={onSelectSelfRole}
              selfAvatarRef={selfProfile?.avatarRef}
              disabled={composerFilesDisabled || activeSelectMode !== undefined}
            />}
          {authenticatedAccountKey !== undefined && source?.kind === 'group_chat'
            && activeRecordReeditComposer === undefined && <TeamGroupIdentityPicker
              key={JSON.stringify([authenticatedAccountKey, source.sourceRef])}
              accountKey={authenticatedAccountKey} sourceRef={source.sourceRef} selfAvatarRef={selfProfile?.avatarRef}
              value={selectedTeamIdentity} onSelect={onSelectTeamIdentity} onContextChange={onTeamGroupContextChange}
              disabled={composerFilesDisabled || activeSelectMode !== undefined}
            />}
          <ArkmeComposerSendButton
            disabled={!canSend}
            ariaLabel={activeRecordReeditComposer === undefined ? pendingArticle ? '发送长文' : tr('发送消息') : '保存重新编辑'}
            shortcutHint={attachmentPreparationHint(visibleComposerAttachments) ?? tr('Enter发送 / Shift+Enter换行')}
            onClick={() => { void onSend() }}
          />
        </div></div>
        {arkmeSourceSupportsRecordInputCapture(source?.kind) && <ArkmeBackgroundSoundWaveform
          owner={recordInputCaptureOwner}
          draftKey={recordInputCaptureDraftKey}
        />}
      </ArkmeComposerCard>}
      </div></footer>}
      {resourcePicker && activeConversation && sameComposerAsyncScopeValue(resourcePicker.scope, composerAsyncScope) && authenticatedAccountKey && authenticatedUserId !== undefined && composerDraftKey && typeof document !== 'undefined' && createPortal(
        <ArkmeComposerResourcePicker kind={resourcePicker.kind} accountKey={authenticatedAccountKey} userId={authenticatedUserId}
          limit={Math.max(0, 9 - attachments.length)} existingAssetUids={attachments.flatMap(item => item.asset ? [item.asset.fileAssetUid] : [])}
          onClose={() => { setResourcePicker(undefined); if (sameComposerAsyncScope(resourcePicker.scope)) textareaRef.current?.focus() }}
          onSelect={items => {
            if (!sameComposerAsyncScope(resourcePicker.scope)) return
            arkmeComposerDraftStore.appendAttachments(composerDraftKey, items.map(item => ({ asset: item.asset, ...(item.mediaRef ? { resourceMediaRef: item.mediaRef } : {}), ...(item.mediaRef && item.asset.fileKind === 1 ? { previewUrl: createArkmeSdk().mediaUrl(item.mediaRef) } : {}) })), 9)
          }} />, document.body)}
      {articlePickerOpen && source !== undefined && authenticatedUserId !== undefined && typeof document !== 'undefined' && createPortal(
        <ArkmeArticlePicker key={`${articleDraftKey}:${articlePickerScope.generation}`} sourceRef={source.sourceRef} userId={authenticatedUserId}
          draftScope={`composer:${articleDraftKey}`}
          composition={selectedTeamComposition}
          onClose={() => { setArticlePickerScope(undefined); if (sameComposerAsyncScope(articlePickerScope)) textareaRef.current?.focus() }}
          onSelect={article => { if (articleDraftKey && sameComposerAsyncScope(articlePickerScope)) composerArticleStore.set(articleDraftKey, article) }} />,
        document.body,
      )}
    </>
  },
)
