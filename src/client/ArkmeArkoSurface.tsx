// PARITY_SPEC: docs/feature-parity/desktop-home-modal-and-execution-modes.md
import { formatArkmeDateTime } from './display-time-zone.js'
import { parseArkoTimelineCache } from '../arko-timeline-cache.js'
import { WindowedTimelineRows } from './WindowedTimelineRows.js'
import { subscribeThoughtInvalidation } from './thought-invalidations.js'
import { arkoTimelineMemory } from './arko-timeline-memory.js'
import { ArkoInteractionRow } from './ArkoInteractionRow.js'
import type { ArkmeArkoTimelineCache, ArkmeArkoInteractionPage, ArkmeArkoInteraction } from '../arko-timeline-contract.js'
import { arkoLifecycleSync } from './arko-lifecycle-sync.js'
import type { ArkmeArkoLifecycleItem, ArkmeArkoLifecycleSnapshot } from '../arko-lifecycle-contract.js'
import { ArkmeDictationButton } from './ArkmeDictationButton.js'
import { attachmentPreparationHint } from './attachment-preparation.js'
import { ArkmeTimelineDetailDrawer } from './ArkmeNoteDetails.js'
import type { ArkmeArkoContextWindow, ArkmeArkoMessagePage } from '../arko-history-contract.js'
import { ArkmeSelectableMessageText, ArkmeMessageTextSelectionToolbar } from './ArkmeMessageTextSelection.js'
import { useMessageUnderlines } from './ArkmeMessageUnderlines.js'
import { arkoMessageMarkTarget, arkoMessageMarkTransport } from './arko-message-marks.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { ArkmeMessageSelectionControl, messageSelectionStyles } from './message-selection-presentation.js'
import { RegionMarquee } from './selection/RegionMarquee.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { ArkmeWideConversation } from './ArkmeWideConversation.js'
import {
  Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import {
  DesktopScreenshotConfirmCard,
  parseDesktopScreenshotActionFromRaw,
  type DesktopPendingScreenshotAction,
} from './ArkmeFloatingArkoCompanion.js'
import { ArkmeConversationBottomControl } from './ArkmeConversationBottomControl.js'
import { useScrollBottomVisibility } from './use-scroll-bottom-visibility.js'
import { arkmeConversationAnchorOffset, arkmeConversationViewport } from './conversation-viewport.js'
import { arkmeConversationRestoredScrollTop, type ArkmeConversationViewportSnapshot } from './conversation-memory-cache.js'
import { ArkmeConversationDate } from './ArkmeConversationDate.js'
import { ArkmeMessageTimestamp } from './ArkmeMessageTimestamp.js'
import { ArkmeComposerSendButton, arkmeComposerSendButtonStyle } from './ArkmeComposerSendButton.js'
import { arkmeConversationMessageLayout, dayKey } from './conversation-message-presentation.js'
import { ArkmeArkoHistoryTools } from './ArkmeArkoHistoryTools.js'
import { ArkoMessageDeletionDialog } from './ArkoMessageDeletion.js'
import { arkoHistoryDate, readLatestArkoMessages } from './arko-history-browser.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoExecutionMode,
  ArkmeArkoHistoryItem,
  ArkmeArkoModelCatalog,
  ArkmeArkoProfile,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
  ArkmeContentBlock,
  ArkmeTimelineItem,
  ArkmeUserProfile,
  ArkmeUserProfileSnapshot,
} from '../types.js'
import { callArkme, ArkmeClientError } from './api.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { arkoModelCache } from './arko-model-cache.js'
import { ArkoModelMenu } from './ArkoModelMenu.js'
import { ArkmeArkoAvatar } from './ArkmeArkoAvatar.js'
import {
  readArkoPendingTurn,
  removeArkoPendingTurn,
  writeArkoPendingTurn,
  type ArkmeArkoPendingTurn,
} from './arko-pending-turn-store.js'
import { arkoPresentationName, arkmeArkoProfileStore } from './arko-profile-store.js'
import {
  combineMediaPreviewPrefix,
  formatArkoWorkroomReportPreview,
  formatContentBlocksMediaMarker,
  normalizePreviewDisplayText,
} from '../message-preview.js'
import { arkmeArkoConversationPreviewStore } from './arko-conversation-preview-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAttachmentsPending, arkmeArkoComposerDraftKey, arkmeComposerDraftStore, serializeArkmeComposerDraft, type ArkmeComposerDraftSnapshot } from './composer-draft-store.js'
import { useConversationDraftPresence } from './conversation-draft-presence.js'
import {
  arkmeConversationComposerBorder, arkmeConversationComposerFocusStyle, arkmeConversationComposerLayout,
} from './conversation-composer-presentation.js'
import { ArkmeComposerInfoRow } from './ArkmeComposerInfoRow.js'
import { focusArkmeComposerFromClick, restoreArkmeComposerFocus } from './composer-focus.js'
import { ArkmeDocumentComposerInput, type ArkmeDocumentComposerHandle } from './ArkmeDocumentComposerInput.js'
import { ArkmeEmojiPicker } from './ArkmeEmojiPicker.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { createStickerPackLinkRenderer } from './ArkmeStickerPackLaunchCard.js'
import { ArkmeMessageStickerCards } from './ArkmeStickerWorkshopJobCard.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import {
  extractStickerPackLaunchRefs,
  extractStickerWorkshopJobRefs,
  stripStickerWorkshopJobMarkers,
} from '../sticker-pack-contract.js'
import { ArkmeComposerToolButton } from './ArkmeComposerToolButton.js'
import { ArkmeComposerPlusIcon } from './ArkmeComposerToolIcon.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkoImageDraftStrip, ArkoMessageImages, useArkoImageDraft } from './ArkoImageAttachments.js'
import { ARKO_IMAGE_MIME_TYPES } from '../arko-image-contract.js'
import { localFileBlock } from './file-send-tasks.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { arkmeEmojiPlainText, type ArkmeEmoji } from './arkme-emoji.js'
import {
  useArkmeMessageActions,
  type ArkmeMessageActionViewItem,
} from './ArkmeMessageActions.js'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { ArkoTopCenterSessionDropdown } from './ArkmeArkoHeaderControls.js'
import { ArkoExecutionModePill, ArkoThinkingModePill } from './ArkoComposerModePills.js'
import { ArkoConversationHeader } from './ArkoConversationHeader.js'
import { useArkoNavMode } from './arko-nav-preferences.js'
import {
  ArkoHomeDeck,
  ArkoHomeHero,
} from './ArkmeArkoHomeChrome.js'
import {
  ArkmeArkoThemePreviewCard,
  ArkmeThemeShareDialog,
  handleArkoAppearanceClientAction,
} from './ArkmeThemePreviewCard.js'
import { arkmeAppearanceThemeStore, useArkmeAppearanceTheme } from './appearance-theme-store.js'
import { useProfileRevision } from './profile-change-store.js'
import type { AppearanceTheme, MessageCardLayout } from '../appearance-theme.js'
import { ArkmeDshEnginePanel } from './ArkmeDshEnginePanel.js'
import {
  getDesktopDshEngineState,
  isDesktopDshEngineInstalled,
  startDesktopDshEngine,
  subscribeDesktopDshEngineState,
  useDesktopDshEngine,
} from './desktop-engine-store.js'
import {
  ArkoDelegatedHandoffCardView,
  ArkoWorkroomReportCardView,
  ArkoWorkroomStrip,
} from './ArkmeArkoWorkroomUI.js'
import { ArkmeArkoThreadPane, stageInitialArkoThreadPrompt } from './ArkmeArkoThreadPane.js'
import {
  isRemoteArkoDestination,
  type ArkoHomeDestination,
  type ArkoHomeSuggestion,
} from './arko-home-visit.js'
import {
  resolveEffectiveArkoExecutionMode,
  useArkoExecutionMode,
  useArkoThinkingMode,
} from './arko-execution-preferences.js'
import {
  evaluateHomeArkoRoundPhase,
  extendHomeArkoSheetWindow,
  homeArkoSheetWindowContainsMessage,
  startRecoveringCurrentTurnWindow,
  type HomeArkoSheetState,
} from './arko-home-sheet-window.js'
import {
  arkoWorkroomsStore,
  useUnifiedArkoWorkrooms,
  type ArkmeArkoDesktopWorkroom,
  resolveDesktopWorkroomReportTargetAsync,
} from './arko-workrooms-store.js'
import {
  handoffPromptToLocalHarness,
  isLocalHarnessReady,
  openAccountHarnessSessionFromArko,
  openLocalHarnessSessionFromArko,
} from './harness-home-handoff.js'
import { useHarnessActivity } from './use-harness-activity.js'
import { arkmeUi } from './ui-controller.js'

type ArkoMessageRole = 'user' | 'assistant' | 'divider'
type ArkoMessageStatus = 'sending' | 'done' | 'error'
const arkoQuestionMaxLength = 60 * 1024

type ArkoMessage = import('../arko-timeline-contract.js').ArkoTimelineMessage

interface ArkoContinuationTarget {
  assistantMsgId: number
  runUid: string
}

interface ActiveArkoRun extends ArkoContinuationTarget {
  sessionId: number
}

const ACTIVE_RUN_STATUSES = new Set(['accepted', 'queued', 'running', 'stream_timeout', 'waiting_tool'])

const colors = {
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  border: arkmeTheme.border,
  active: arkmeTheme.accentSoft,
  accent: arkmeTheme.accent,
  danger: arkmeTheme.danger,
}

const styles: Record<string, CSSProperties> = {
  shell: { position: 'relative', height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' },
  body: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '22px 22px 12px' },
  header: { ...arkmeConversationMessageLayout.header, minWidth: 0, background: arkmeTheme.base },
  headerAvatar: { width: 34, height: 34, flex: 'none', display: 'grid', placeItems: 'center' },
  headerCopy: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' },
  headerTitle: {
    minWidth: 0, margin: 0,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: colors.text, fontSize: 15, lineHeight: '21px', fontWeight: 600,
  },
  aiDisclaimer: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: colors.secondary, fontSize: 11, lineHeight: '15px',
  },

  records: { width: '100%', listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0 },
  row: { width: '100%', display: 'flex' },
  rowMe: { justifyContent: 'flex-end' },
  rowArko: { justifyContent: 'flex-start' },
  line: arkmeConversationMessageLayout.messageLine,
  lineMe: { flexDirection: 'row-reverse' },
  avatar: arkmeConversationMessageLayout.messageAvatar,
  messageBody: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 7 },
  messageBodyMe: { alignItems: 'flex-end' },
  sender: { color: colors.text, fontSize: 12, fontWeight: 600 },
  bubble: arkmeConversationMessageLayout.bubble,
  bubbleMe: arkmeConversationMessageLayout.bubbleMe,
  bubbleArko: arkmeConversationMessageLayout.bubbleOther,
  bubbleError: { background: arkmeTheme.dangerSoft, color: colors.danger },
  detailAuthor: { display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 },
  detailAuthorContent: { flex: 1, minWidth: 0 },
  detailName: { overflowWrap: 'anywhere', color: arkmeTheme.secondary, fontSize: 12, fontWeight: 600 },
  detailMeta: { color: arkmeTheme.tertiary, fontSize: 11, lineHeight: '18px' },
  detailText: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word', fontSize: 14, lineHeight: 1.62 },
  text: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 14, lineHeight: '22px' },
  reasoning: {
    margin: '8px 0 0', paddingTop: 8, borderTop: `1px solid ${colors.border}`,
    color: colors.secondary, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13, lineHeight: '20px',
  },
  thinking: {
    width: 'min(440px, 100%)', padding: 10, boxSizing: 'border-box', borderRadius: 12,
    background: arkmeTheme.input, border: `1px solid ${colors.border}`,
  },
  thinkingHeader: {
    width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: 0, border: 0,
    background: 'transparent', color: colors.secondary, cursor: 'pointer', font: 'inherit', textAlign: 'left',
  },
  thinkingTitle: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: '18px' },
  thinkingDuration: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  thinkingDetail: {
    margin: '8px 0 0', color: colors.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    fontSize: 13, lineHeight: '18px',
  },
  empty: { width: 'min(720px,100%)', margin: '28px auto', color: colors.secondary, textAlign: 'center', fontSize: 13 },
  historySentinel: { width: '100%', height: 1 },
  historyLoading: { width: 'min(780px,100%)', margin: '0 auto 12px', color: colors.secondary, textAlign: 'center', fontSize: 12 },
  error: { width: 'min(780px,100%)', margin: '0 auto 12px', padding: '10px 12px', borderRadius: 8, background: arkmeTheme.dangerSoft, color: colors.danger, fontSize: 13 },
  notice: { width: 'min(780px,100%)', margin: '0 auto 12px', padding: '10px 12px', borderRadius: 8, background: colors.active, color: arkmeTheme.accent, fontSize: 13 },
  feedbackRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  retryButton: {
    flex: 'none', height: 30, padding: '0 10px', border: `1px solid ${colors.border}`, borderRadius: 7,
    background: arkmeTheme.elevated, color: colors.text, cursor: 'pointer', font: 'inherit', fontSize: 12,
  },
  divider: { alignSelf: 'center', color: colors.secondary, fontSize: 12, lineHeight: '18px' },
  backdrop: {
    position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: 16, boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(23,25,28,.34))',
  },
  dialog: {
    width: 'min(680px, 100%)', maxHeight: 'min(720px, calc(100vh - 32px))', overflowY: 'auto',
    padding: 20, boxSizing: 'border-box', borderRadius: 8,
    background: arkmeTheme.layer2, color: colors.text,
    boxShadow: '0 18px 48px rgba(23,25,28,.18)',
  },
  dialogTitle: { margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 700 },
  dialogContent: { margin: '6px 0 18px', color: colors.secondary, fontSize: 14, lineHeight: '20px' },
  dialogActions: { marginTop: 20, display: 'flex', justifyContent: 'flex-end', gap: 8 },
  dialogButton: {
    minWidth: 76, height: 36, border: `1px solid ${colors.border}`, borderRadius: 8,
    background: arkmeTheme.elevated, color: colors.text, font: 'inherit', cursor: 'pointer',
  },
  dialogPrimary: { border: 0, background: arkmeTheme.info, color: arkmeTheme.foreground },
  composer: { ...arkmeConversationComposerLayout.composer, boxSizing: 'border-box' },
  composerInner: {
    ...arkmeConversationComposerLayout.composerInner,
    cursor: 'text', background: 'var(--arkme-primary-composer-idle, #f6f6f6)', boxShadow: 'none', transition: 'background-color 140ms ease',
  },
  textarea: {
    ...arkmeConversationComposerLayout.textarea,
    background: 'transparent', color: colors.text, boxShadow: 'none', appearance: 'none', WebkitAppearance: 'none',
  },
  tools: arkmeConversationComposerLayout.tools,
  hintRow: {
    flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8,
    marginLeft: 4, overflow: 'hidden',
  },
  hint: {
    color: colors.secondary, fontSize: 12, lineHeight: '18px',
    flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  pendingActions: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' },
  pendingRetryButton: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none',
    height: 24, padding: '0 10px', borderRadius: 999,
    border: `1px solid color-mix(in srgb, ${arkmeTheme.accent} 24%, transparent)`,
    background: colors.active, color: colors.accent,
    cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '16px', fontWeight: 500, whiteSpace: 'nowrap',
  },
  pendingDiscardButton: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none',
    height: 24, padding: '0 9px', borderRadius: 999,
    border: `1px solid ${colors.border}`,
    background: 'transparent', color: colors.secondary,
    cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '16px', fontWeight: 400, whiteSpace: 'nowrap',
  },
  modelTrigger: {
    display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, maxWidth: '60%',
    padding: '4px 0', border: 0, borderRadius: 6,
    background: 'transparent', color: colors.secondary, font: 'inherit', fontSize: 13, cursor: 'pointer',
  },
  modelLabel: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  stop: { background: colors.danger },
  homeCanvas: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px 24px 48px',
    boxSizing: 'border-box',
  },
  homeColumn: {
    width: 'min(740px, 100%)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  homeComposerCard: {
    borderRadius: 16,
    padding: '9px 12px 8px',
    gap: 6,
    boxShadow: '0 8px 28px rgba(23, 25, 28, .06)',
  },
  homeComposerPlaceholder: {
    height: 58,
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.input,
    opacity: 0.45,
    pointerEvents: 'none',
  },
  homeTaskStripWrap: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '7px 12px',
    marginBottom: 10,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    boxShadow: '0 6px 18px rgba(23, 25, 28, .06)',
  },
  homeTaskStripMain: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: 0,
    border: 0,
    background: 'transparent',
    color: colors.text,
    font: 'inherit',
    fontSize: 12.5,
    textAlign: 'left',
    cursor: 'pointer',
  },
  homeTaskStripDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    flex: 'none',
  },
  homeTaskStripTitle: {
    fontWeight: 600,
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  homeTaskStripSnippet: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: colors.secondary,
    fontSize: 12,
  },
  homeTaskStripDismiss: {
    width: 22,
    height: 22,
    borderRadius: 6,
    border: 0,
    background: 'transparent',
    color: colors.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    flex: 'none',
  },
  homeModalBackdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 980,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px 20px',
    boxSizing: 'border-box',
    background: 'var(--dsw-alias-bg-mask-1, rgba(23, 25, 28, .36))',
    backdropFilter: 'blur(3px)',
  },
  homeModalDialog: {
    width: 'min(820px, calc(100vw - 40px))',
    height: 'min(78vh, 720px)',
    minHeight: 'min(420px, calc(100vh - 48px))',
    maxHeight: 'calc(100vh - 48px)',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 18,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: colors.text,
    boxShadow: '0 24px 64px rgba(15, 23, 42, .22)',
    overflow: 'hidden',
    position: 'relative',
    boxSizing: 'border-box',
  },
  homeModalHeader: {
    flex: 'none',
    minHeight: 52,
    padding: '10px 16px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    boxSizing: 'border-box',
  },
  homeModalHeaderLeft: {
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
  },
  homeModalHeaderRight: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  homeModalModeBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    height: 20,
    padding: '0 7px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    background: 'color-mix(in srgb, #5686fe 12%, transparent)',
    color: '#3b6ce6',
    whiteSpace: 'nowrap',
  },
  homeModalActionBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 28,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.elevated,
    color: colors.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  homeModalCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: colors.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    flex: 'none',
  },
  visitEarlierWrap: {
    display: 'flex',
    justifyContent: 'center',
    padding: '4px 0 14px',
  },
  visitEarlierButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    padding: '0 14px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 999,
    background: arkmeTheme.input,
    color: colors.secondary,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  return error instanceof Error ? error.message : String(error)
}

function isExpiredArkoCursorError(error: unknown): boolean {
  if (!(error instanceof ArkmeClientError)) return false
  return error.body.code === 'arkme-code-1001'
    || error.body.code === 'arko-invalid_or_expired_cursor'
    || error.body.code === 'arko-history-invalid'
    || error.body.code === 'arko-interaction-unavailable'
}

export function arkoRunActivityLabel(status: string | undefined): string | undefined {
  if (status === 'accepted' || status === 'queued') return '正在思考'
  if (status === 'running' || status === 'stream_timeout') return tr("正在处理")
  if (status === 'waiting_tool') return '等待客户端操作'
  if (status === 'waiting_user') return '等待你的补充'
  if (status === 'partial') return '已部分完成'
  if (status === 'completed') return tr("已完成")
  if (status === 'cancelled') return '已停止'
  if (status === 'expired') return '任务已过期'
  if (status === 'failed') return tr("处理失败")
  return undefined
}

export function shouldShowArkoThinking(status: ArkoMessageStatus, reasoning?: string): boolean {
  return status === 'sending' || (reasoning !== undefined && reasoning.trim() !== '')
}

function isActiveRunStatus(status: string | undefined): boolean {
  return status !== undefined && ACTIVE_RUN_STATUSES.has(status)
}

function isActivityPlaceholderText(value: string): boolean {
  return /^(正在)?(思考|处理)(中)?[.。…]*$/.test(value.trim())
}

function isActiveHistoryRun(item: ArkmeArkoHistoryItem): boolean {
  const placeholder = isActivityPlaceholderText(item.text)
  return item.role === 'assistant' && (isActiveRunStatus(item.runStatus)
    || (item.runStatus === undefined && item.status === 2 && (item.text.trim() === '' || placeholder)))
}

export function arkoHistoryHasTerminalRun(
  items: ArkmeArkoHistoryItem[],
  sessionId: number,
  assistantMsgId: number,
  runUid: string,
): boolean {
  const matchingItem = items.find(item => item.role === 'assistant'
    && item.sessionId === sessionId
    && item.messageId === assistantMsgId
    && (item.runUid === undefined || item.runUid === runUid))
  return matchingItem !== undefined && !isActiveHistoryRun(matchingItem)
}

function waitForNextPoll(signal: AbortSignal, delayMillis = 1_200): Promise<void> {
  return new Promise(resolve => {
    const timeout = setTimeout(resolve, delayMillis)
    signal.addEventListener('abort', () => {
      clearTimeout(timeout)
      resolve()
    }, { once: true })
  })
}

function ArkoThinkingPanel({ reasoning, activity }: { reasoning?: string; activity?: string }) {
  useArkmeLocale()
  const [expanded, setExpanded] = useState(true)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const active = activity === '正在思考' || activity === '正在处理'
  useEffect(() => {
    if (!active) return
    const startedAt = Date.now()
    const timer = setInterval(() => {
      setElapsedSeconds(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1_000)
    return () => { clearInterval(timer) }
  }, [active])
  const detail = reasoning?.trim() || (activity === '正在处理' ? '正在处理...' : '正在思考...')
  return <div style={styles.thinking}>
    <button data-arkme-feedback="neutral"
      type="button"
      style={styles.thinkingHeader}
      aria-expanded={expanded}
      onClick={() => { setExpanded(value => !value) }}
    >
      <span style={styles.thinkingTitle}>{tr("思考过程")}</span>
      {active && elapsedSeconds > 0 && <span style={styles.thinkingDuration}>{String(elapsedSeconds)}s</span>}
      <span aria-hidden>{expanded ? '⌃' : '⌄'}</span>
    </button>
    {expanded && <p style={styles.thinkingDetail}>{detail}</p>}
  </div>
}

function historyMessage(item: ArkmeArkoHistoryItem): ArkoMessage {
  const placeholder = isActivityPlaceholderText(item.text)
  const reasoningPlaceholder = isActivityPlaceholderText(item.reasoning)
  const active = isActiveHistoryRun(item)
  return {
    id: `history:${String(item.messageId)}`,
    ...(item.messageRef ? { messageRef: item.messageRef } : {}),
    lifecycleVersion: item.lifecycleVersion ?? 0,
    messageId: item.messageId,
    sessionId: item.sessionId,
    ...(item.localMarkRef === undefined ? {} : { localMarkRef: item.localMarkRef }),
    role: item.role,
    text: active && placeholder ? '' : item.text,
    ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }),
    status: active ? 'sending' : item.runStatus === 'failed' || item.status === 3 || item.status === 5 ? 'error' : 'done',
    createdAtMillis: item.createdAtMillis,
    createdRecordUids: item.createdRecordUids,
    ...(item.sourceType === undefined ? {} : { sourceType: item.sourceType }),
    ...(item.orderAtMillis === undefined ? {} : { orderAtMillis: item.orderAtMillis }),
    ...(item.reasoning.trim() === '' || (!active && reasoningPlaceholder) ? {} : { reasoning: item.reasoning }),
    ...(item.role !== 'assistant' ? {} : { assistantMsgId: item.messageId }),
    ...(item.runUid === undefined ? {} : { runUid: item.runUid }),
    ...(item.runStatus === undefined ? {} : { runStatus: item.runStatus }),
    ...(item.workroomReport === undefined ? {} : { workroomReport: item.workroomReport }),
    ...(item.delegatedFromMain === undefined ? {} : { delegatedFromMain: item.delegatedFromMain }),
    ...(item.messageActionRef === undefined ? {} : {
      messageActionRef: item.messageActionRef,
      ...(item.messageActionConversationRef === undefined ? {} : { messageActionConversationRef: item.messageActionConversationRef }),
      copyLinkAvailable: item.messageActionCapabilities?.copyLink === true,
      forwardAvailable: item.messageActionCapabilities?.forward === true,
    }),
  }
}

export function latestActiveRun(
  items: ArkmeArkoHistoryItem[],
  sessionId: number,
): ActiveArkoRun | undefined {
  const item = items
    .filter(candidate => candidate.sessionId === sessionId
      && candidate.role === 'assistant'
      && candidate.runUid !== undefined
      && isActiveRunStatus(candidate.runStatus))
    .sort((left, right) => right.createdAtMillis - left.createdAtMillis || right.messageId - left.messageId)[0]
  if (item?.runUid === undefined) return undefined
  return { sessionId: item.sessionId, assistantMsgId: item.messageId, runUid: item.runUid }
}

function sortArkoMessages(messages: ArkoMessage[]): ArkoMessage[] {
  return messages.sort((left, right) => {
    const leftAt = left.orderAtMillis ?? left.createdAtMillis ?? Number.MAX_SAFE_INTEGER
    const rightAt = right.orderAtMillis ?? right.createdAtMillis ?? Number.MAX_SAFE_INTEGER
    if (leftAt !== rightAt) return leftAt - rightAt
    const leftId = left.messageId ?? Number.MAX_SAFE_INTEGER
    const rightId = right.messageId ?? Number.MAX_SAFE_INTEGER
    return leftId - rightId
  })
}

export function mergeHistory(current: ArkoMessage[], items: ArkmeArkoHistoryItem[]): ArkoMessage[] {
  const byId = new Map(current.map(item => [item.id, item]))
  for (const item of items) byId.set(`history:${String(item.messageId)}`, historyMessage(item))
  return sortArkoMessages([...byId.values()])
}

export function mergeCachedMessages(current: ArkoMessage[], cached: ArkoMessage[]): ArkoMessage[] {
  const byId = new Map(cached.map(item => [item.id, item]))
  for (const item of current) byId.set(item.id, item)
  return sortArkoMessages([...byId.values()])
}

function resultText(result: ArkmeArkoAskResult): string {
  if (result.text.trim() !== '') return result.text.trim()
  if (result.errorMessage?.trim()) return result.errorMessage.trim()
  if (isActiveRunStatus(result.run?.status ?? result.status)) return ''
  return '任务已处理。'
}

function latestContinuation(messages: ArkoMessage[], sessionId: number | undefined): ArkoContinuationTarget | undefined {
  if (sessionId === undefined) return undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === 'divider') return undefined
    if (message.sessionId !== sessionId) continue
    if (message.role === 'user') return undefined
    if (message.runStatus !== 'waiting_user' || message.runUid === undefined || message.assistantMsgId === undefined) {
      return undefined
    }
    return { runUid: message.runUid, assistantMsgId: message.assistantMsgId }
  }
  return undefined
}

function selectedModelName(catalog: ArkmeArkoModelCatalog | undefined): string {
  if (catalog?.selectionSource === 'unavailable') return '原模型已下线，请重新选择'
  return catalog?.options.find(option => option.routeKey === catalog.effectiveRouteKey)?.displayName ?? '模型目录暂不可用'
}

function isImageTurnDraft(draft: ArkmeComposerDraftSnapshot, turn: ArkmeArkoPendingTurn): boolean {
  const images = turn.images
  return images !== undefined && images.length > 0
    && serializeArkmeComposerDraft(draft).text.trim() === turn.text
    && draft.attachments.length === images.length
    && draft.attachments.every((attachment, index) => attachment.localFile?.fileRef === images[index]!.fileRef)
}

export interface ArkmeArkoSurfaceProps {
  homeMode?: boolean
  visitRevision?: number
}

export function ArkmeArkoSurface({ homeMode = false, visitRevision = 0 }: ArkmeArkoSurfaceProps = {}) {
  useArkmeLocale()
  const shellRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const recordsRef = useRef<HTMLUListElement>(null)
  const pendingHistoryViewport = useRef<ArkmeConversationViewportSnapshot>()
  const returningToLatest = useRef(false)
  const followTailRef = useRef(true)
  const historyViewRef = useRef(false)
  const historySentinelRef = useRef<HTMLDivElement>(null)
  const historyLoadInFlightRef = useRef(false)
  const composerInputBoundaryRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<ArkmeDocumentComposerHandle>(null)
  const [dictationBusy, setDictationBusy] = useState(false)
  const [composerInputFocused, setComposerInputFocused] = useState(false)
  const [destination, setDestination] = useState<ArkoHomeDestination>('cloud')
  const [localHandoffBusy, setLocalHandoffBusy] = useState(false)
  const [localHandoffStatus, setLocalHandoffStatus] = useState('')
  const [homeSheetState, setHomeSheetState] = useState<HomeArkoSheetState>({ phase: 'closed' })
  const [homeLocalSetupPromptOpen, setHomeLocalSetupPromptOpen] = useState(false)
  const [homePromptedNotInstalledEngine, setHomePromptedNotInstalledEngine] = useState(false)
  const [homePostRunSyncUntil, setHomePostRunSyncUntil] = useState(0)
  const [preparingTurn, setPreparingTurn] = useState(false)
  const [homeLocalFallbackSession, setHomeLocalFallbackSession] = useState<{
    runtimeRef?: string
    sessionRef?: string
    desktopName: string
    promptText: string
  }>()
  const [arkoNavMode, setArkoNavMode] = useArkoNavMode()
  const uiView = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const pendingComposerFocusRef = useRef(false)
  const shortcutFocusOriginRef = useRef<HTMLElement | null>(null)
  const sendInFlightRef = useRef(false)
  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const profileSnapshot = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const profileUserId = authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined
  const composerDraftKey = arkmeArkoComposerDraftKey(profileUserId)
  useConversationDraftPresence(composerDraftKey)
  useSyncExternalStore(
    arkmeComposerDraftStore.subscribe,
    arkmeComposerDraftStore.getRevision,
    arkmeComposerDraftStore.getRevision,
  )
  const draftSnapshot = arkmeComposerDraftStore.get(composerDraftKey)
  const draft = draftSnapshot.text
  const accountKey = authSnapshot.auth?.status === 'authenticated' && profileUserId !== undefined
    ? `${authSnapshot.auth.environment}:${String(profileUserId)}` : undefined
  const accountKeyRef = useRef(accountKey)
  accountKeyRef.current = accountKey
  const harnessActivity = useHarnessActivity(accountKey)
  const unifiedWorkrooms = useUnifiedArkoWorkrooms(accountKey, harnessActivity)
  const desktopEngine = useDesktopDshEngine()
  const prevEngineStatusRef = useRef(desktopEngine.status)
  useEffect(() => {
    const prev = prevEngineStatusRef.current
    prevEngineStatusRef.current = desktopEngine.status
    if (accountKey && desktopEngine.status === 'ready' && prev !== 'ready') {
      void arkoWorkroomsStore.refresh(accountKey, { silent: true })
    }
  }, [accountKey, desktopEngine.status])
  const [localReady, setLocalReady] = useState(() => typeof document !== 'undefined' && isLocalHarnessReady(profileUserId, accountKey))
  const lastVisitRevisionRef = useRef(visitRevision)
  useEffect(() => {
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    setHomePromptedNotInstalledEngine(false)
    setHomeLocalFallbackSession(undefined)
    setHomePostRunSyncUntil(0)
  }, [accountKey])
  useEffect(() => {
    if (!homeMode) {
      setHomeSheetState({ phase: 'closed' })
      setHomeLocalSetupPromptOpen(false)
      setHomeLocalFallbackSession(undefined)
      setDestination('cloud')
    }
  }, [homeMode])
  useEffect(() => {
    if (typeof document === 'undefined' || profileUserId === undefined || accountKey === undefined) {
      setLocalReady(false)
      return
    }
    const check = () => { setLocalReady(isLocalHarnessReady(profileUserId, accountKey)) }
    check()
    if (typeof MutationObserver === 'undefined' || !document.documentElement) return
    const observer = new MutationObserver(check)
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-arkme-boot-feedback', 'data-arkme-account-id', 'data-arkme-account-scope'] })
    return () => { observer.disconnect() }
  }, [profileUserId, accountKey])
  const initialTimeline = useRef(arkoTimelineMemory.get(accountKey))
  const profile = profileSnapshot.userId === profileUserId ? profileSnapshot.profile : undefined
  const [userProfile, setUserProfile] = useState<ArkmeUserProfile | null>(null)
  const sessionIdRef = useRef<number | undefined>(initialTimeline.current?.session?.sessionId)
  const [session, setSession] = useState<ArkmeArkoSession | undefined>(initialTimeline.current?.session)
  sessionIdRef.current = session?.sessionId
  useSyncExternalStore(arkoModelCache.subscribe, arkoModelCache.getRevision, arkoModelCache.getRevision)
  const catalog = arkoModelCache.get(accountKey)
  const hasModelCatalog = catalog !== undefined
  const isWebMode = desktopEngine.runtimeMode === 'web'
  const [executionMode, setExecutionMode] = useArkoExecutionMode(accountKey, {
    isWebMode,
    cloudWorkspaceSupported: catalog?.cloudWorkspaceSupported,
  })
  const thinking = useArkoThinkingMode(accountKey, profileUserId)
  const refreshModelCatalog = useCallback((refresh = false) => {
    if (accountKey === undefined) return Promise.resolve()
    return arkoModelCache.load(accountKey, async () => {
      const value = await callArkme<ArkmeArkoModelCatalog>('arko.models')
      const auth = arkmeAuthStore.getSnapshot().auth
      if (auth?.status !== 'authenticated' || `${auth.environment}:${auth.userId}` !== accountKey) {
        throw new Error('账号已切换，请重新选择模型')
      }
      return value
    }, refresh)
  }, [accountKey])
  useEffect(() => {
    let active = true
    const report = (caught: unknown) => {
      if (active && arkoModelCache.get(accountKey) === undefined) setModelError(errorMessage(caught))
    }
    const refreshOnFocus = () => { void refreshModelCatalog(true).catch(report) }
    setModelError('')
    void refreshModelCatalog().catch(report)
    window.addEventListener('focus', refreshOnFocus)
    return () => { active = false; window.removeEventListener('focus', refreshOnFocus) }
  }, [accountKey, hasModelCatalog, refreshModelCatalog])
  const sessionReadyForModels = session !== undefined
  useEffect(() => {
    if (!sessionReadyForModels || accountKey === undefined || arkoModelCache.get(accountKey) !== undefined) return
    let active = true
    void refreshModelCatalog(true).then(() => {
      if (active) setModelError('')
    }).catch(caught => {
      if (active && arkoModelCache.get(accountKey) === undefined) setModelError(errorMessage(caught))
    })
    return () => { active = false }
  }, [accountKey, refreshModelCatalog, sessionReadyForModels])
  const [messages, setMessages] = useState<ArkoMessage[]>(initialTimeline.current?.messages ?? [])
  const interactionReadQueue = useRef<Promise<unknown>>(Promise.resolve())
  const readInteractions = useCallback((query: import('../arko-timeline-contract.js').ArkmeArkoInteractionQuery, signal: AbortSignal) => {
    const task = interactionReadQueue.current.catch(() => undefined).then(() => { signal.throwIfAborted(); return callArkme<ArkmeArkoInteractionPage>('arko.interactions', { ...query }, signal) })
    interactionReadQueue.current = task
    return task
  }, [])
  const [interactions, setInteractions] = useState<ArkmeArkoInteraction[]>(initialTimeline.current?.interactions ?? [])
  const [interactionCursor, setInteractionCursor] = useState<string | undefined>(initialTimeline.current?.interactionCursor)
  const [interactionBeforeMillis, setInteractionBeforeMillis] = useState<number | undefined>(initialTimeline.current?.interactionBeforeMillis)
  const [interactionError, setInteractionError] = useState('')
  const mergeInteractions = (old: ArkmeArkoInteraction[], page: ArkmeArkoInteractionPage) => {
    const removed = new Set(page.removedKeys)
    return [...new Map([...old.filter(item => !removed.has(item.interactionKey)), ...page.items].map(item => [item.interactionKey, item])).values()]
      .sort((a,b) => a.occurredAtMillis - b.occurredAtMillis || a.interactionKey.localeCompare(b.interactionKey))
  }
  const [historyWindow, setHistoryWindow] = useState<ArkmeArkoContextWindow>()
  const [windowLoading, setWindowLoading] = useState(false)
  const [windowError, setWindowError] = useState<{ direction: 'asc' | 'desc'; message: string }>()
  const windowController = useRef<AbortController>()
  const historyController = useRef<AbortController>()
  const cancelWindowRead = useCallback(() => {
    windowController.current?.abort()
    setWindowLoading(false)
    setWindowError(undefined)
  }, [])
  useEffect(() => () => { windowController.current?.abort(); historyController.current?.abort() }, [accountKey])
  historyViewRef.current = historyWindow !== undefined
  const lifecycleGeneration = useSyncExternalStore(arkoLifecycleSync.subscribe, arkoLifecycleSync.snapshot, arkoLifecycleSync.snapshot)
  const [lifecycle, setLifecycle] = useState<Map<string, ArkmeArkoLifecycleItem>>(new Map())
  const allMessages = useMemo(() => historyWindow === undefined ? messages : mergeHistory([], historyWindow.items), [messages, historyWindow])
  const lifecycleRefs = useMemo(() => [...new Set([...messages, ...allMessages].flatMap(item => item.messageRef ? [item.messageRef] : []))], [messages, allMessages])
  const lifecycleRefKey = JSON.stringify(lifecycleRefs)
  useEffect(() => { setLifecycle(new Map()) }, [accountKey])
  useEffect(() => {
    if (!accountKey || !lifecycleRefs.length) return
    const controller = new AbortController()
    void (async () => {
      for (let start = 0; start < lifecycleRefs.length; start += 100) {
        const result = await callArkme<ArkmeArkoLifecycleSnapshot>('arko.lifecycle.query', { messageRefs: lifecycleRefs.slice(start, start + 100) }, controller.signal)
        if (controller.signal.aborted) return
        setLifecycle(current => {
          const next = new Map(current)
          for (const item of result.items) if (item.version >= (next.get(item.messageKey)?.version ?? 0)) next.set(item.messageKey, item)
          return next
        })
      }
    })().catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, lifecycleGeneration, lifecycleRefKey])
  const visibleMessages = useMemo(() => allMessages.filter(item => {
    const state = lifecycle.get(`${item.sessionId}:${item.messageId}`)
    return !state || state.state === 'active' || (item.lifecycleVersion ?? 0) > state.version
  }), [allMessages, lifecycle])
  const baselineCandidateMessages = useMemo(() => messages.filter(item => {
    const state = lifecycle.get(`${item.sessionId}:${item.messageId}`)
    return !state || state.state === 'active' || (item.lifecycleVersion ?? 0) > state.version
  }), [messages, lifecycle])
  const [locationTarget, setLocationTarget] = useState<number>()
  useLayoutEffect(() => {
    if (locationTarget === undefined) return
    const element = bodyRef.current?.querySelector<HTMLElement>(`[data-arko-selection-key="history:${locationTarget}"]`)
    element?.scrollIntoView?.({ block: 'center' })
  }, [locationTarget, historyWindow])
  useEffect(() => { setHistoryWindow(undefined); setWindowError(undefined); setWindowLoading(false); setLocationTarget(undefined); followTailRef.current = arkoTimelineMemory.get(accountKey)?.viewport?.followTail ?? true }, [accountKey])
  const [historyCursor, setHistoryCursor] = useState<string | undefined>(initialTimeline.current?.historyCursor)
  const [historyBeforeMillis, setHistoryBeforeMillis] = useState<number | undefined>(initialTimeline.current?.historyBeforeMillis)
  const [historyError, setHistoryError] = useState('')
  const [historyErrorKind, setHistoryErrorKind] = useState<'latest' | 'earlier'>('latest')
  const [loading, setLoading] = useState(!initialTimeline.current)
  const [historyLoading, setHistoryLoading] = useState(false)
  const timelineSnapshot = useRef<ArkmeArkoTimelineCache>()
  const committedTimeline: ArkmeArkoTimelineCache = { schemaVersion: 1, savedAtMillis: Date.now(), messages, interactions,
    ...(session ? { session } : {}), ...(historyCursor ? { historyCursor } : {}), ...(interactionCursor ? { interactionCursor } : {}),
    ...(historyBeforeMillis ? { historyBeforeMillis } : {}), ...(interactionBeforeMillis ? { interactionBeforeMillis } : {}) }
  const restoredTimelineScope = useRef<string>()
  const [viewportAnchor, setViewportAnchor] = useState<string | undefined>(initialTimeline.current?.viewport?.anchorId)
  const restoreTimelineViewport = useRef(initialTimeline.current?.viewport)
  useLayoutEffect(() => {
    if (restoredTimelineScope.current === accountKey) return
    restoredTimelineScope.current = accountKey
    const cached = arkoTimelineMemory.get(accountKey)
    setMessages(cached?.messages ?? []); setInteractions(cached?.interactions ?? []); setSession(cached?.session)
    setHistoryCursor(cached?.historyCursor); setInteractionCursor(cached?.interactionCursor); setInteractionError('')
    setHistoryBeforeMillis(cached?.historyBeforeMillis); setInteractionBeforeMillis(cached?.interactionBeforeMillis)
    setViewportAnchor(cached?.viewport?.anchorId)
    restoreTimelineViewport.current = cached?.viewport
    followTailRef.current = cached?.viewport?.followTail ?? true
    setLoading(!cached)
  }, [accountKey])
  useLayoutEffect(() => {
    const viewport = restoreTimelineViewport.current, body = bodyRef.current
    if (!viewport || !body || !messages.length && !interactions.length) return
    const offset = arkmeConversationAnchorOffset(body,viewport.anchorId)
    body.scrollTop = viewport.followTail ? body.scrollHeight : offset === undefined || viewport.anchorOffset === undefined
      ? viewport.scrollTop : Math.max(0,body.scrollTop+offset-viewport.anchorOffset)
    restoreTimelineViewport.current = undefined
  }, [messages, interactions])
  useLayoutEffect(() => {
    if (!accountKey) return
    const body = bodyRef.current
    return () => {
      const value = timelineSnapshot.current
      if (!value) return
      const snapshot = { ...value, savedAtMillis: Date.now(), ...(body ? { viewport: { ...arkmeConversationViewport(body, 'latest-anchor'), followTail: followTailRef.current } } : {}) }
      arkoTimelineMemory.set(accountKey, snapshot)
      void callArkme('arko.timeline.cache', { accountScope: accountKey, value: snapshot }).catch(() => undefined)
    }
  }, [accountKey])
  useLayoutEffect(() => { timelineSnapshot.current = committedTimeline })
  useEffect(() => {
    if (!accountKey) return
    // Coalesce committed page changes. Streaming and keystrokes never write snapshots.
    if (messages.some(item => item.status === 'sending')) return
    const timer = setTimeout(() => {
      const value = timelineSnapshot.current, body = bodyRef.current
      if (!value) return
      const snapshot = { ...value, savedAtMillis: Date.now(), ...(body ? { viewport: { ...arkmeConversationViewport(body, 'latest-anchor'), followTail: followTailRef.current } } : {}) }
      arkoTimelineMemory.set(accountKey, snapshot)
      void callArkme('arko.timeline.cache', { accountScope: accountKey, value: snapshot }).catch(() => undefined)
    }, 700)
    return () => clearTimeout(timer)
  }, [accountKey, messages, interactions, historyCursor, interactionCursor, historyBeforeMillis, interactionBeforeMillis, session])
  const bottomVisibility = useScrollBottomVisibility(bodyRef, recordsRef, !loading, visibleMessages)
  const measureBottom = useRef(bottomVisibility.measure)
  measureBottom.current = bottomVisibility.measure
  // Capture at response time, then restore before paint. Request-time positions
  // must never overwrite scrolling performed while the older page was loading.
  useLayoutEffect(() => {
    const snapshot = pendingHistoryViewport.current
    pendingHistoryViewport.current = undefined
    const body = bodyRef.current
    if (!body || historyViewRef.current) return
    if (returningToLatest.current) {
      returningToLatest.current = false
      followTailRef.current = true
      body.scrollTop = body.scrollHeight
      bottomVisibility.measure()
      return
    }
    if (!snapshot) return
    const anchorOffset = arkmeConversationAnchorOffset(body, snapshot.anchorId)
    body.scrollTop = arkmeConversationRestoredScrollTop(snapshot, {
      currentScrollTop: body.scrollTop, scrollHeight: body.scrollHeight,
      ...(anchorOffset === undefined ? {} : { anchorOffset }),
    })
    bottomVisibility.measure()
  }, [messages, historyWindow, bottomVisibility.measure])
  // Images and Markdown may grow after the initial commit. Follow only when the
  // reader was already at the latest edge; reading older messages stays put.
  useLayoutEffect(() => {
    if (loading || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const body = bodyRef.current
      if (body && followTailRef.current && !historyViewRef.current) body.scrollTop = body.scrollHeight
      bottomVisibility.measure()
    })
    if (bodyRef.current) observer.observe(bodyRef.current)
    if (recordsRef.current) observer.observe(recordsRef.current)
    return () => observer.disconnect()
  }, [loading, visibleMessages, interactions, bottomVisibility.measure])
  const [sending, setSending] = useState(false)
  const [clearing, setClearing] = useState(false)
  const selectingModel = arkoModelCache.isSelecting(accountKey)
  const [cancelling, setCancelling] = useState(false)
  const [modelAnchor, setModelAnchor] = useState<HTMLButtonElement | null>(null)
  const modelDialogOpen = modelAnchor !== null
  const [modelError, setModelError] = useState('')
  const closeModelMenu = useCallback(() => setModelAnchor(null), [])
  const refreshModelMenu = async () => {
    setModelError('')
    try { await refreshModelCatalog(true) }
    catch (caught) { setModelError(errorMessage(caught)) }
  }
  const toggleModelMenu = (anchor: HTMLButtonElement) => {
    if (!modelDialogOpen) void refreshModelMenu()
    setModelAnchor(current => current === anchor ? null : anchor)
  }
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [error, setError] = useState('')
  const imageDraft = useArkoImageDraft(profileUserId, composerDraftKey, setError)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const hasDraftContent = draft.trim() !== '' || draftSnapshot.attachments.length > 0
  useEffect(() => {
    setAddMenuOpen(false)
    setStickerPackDetailTarget(undefined)
  }, [accountKey])
  const appearanceSnap = useArkmeAppearanceTheme(accountKey)
  const [shareThemeTarget, setShareThemeTarget] = useState<{ theme: AppearanceTheme; cardLayout?: MessageCardLayout }>()
  const [stickerPackDetailTarget, setStickerPackDetailTarget] = useState<{ packId: string; packVersion?: string }>()
  const openStickerPackDetail = useCallback((packId: string, packVersion?: string) => {
    setStickerPackDetailTarget({ packId, ...(packVersion ? { packVersion } : {}) })
  }, [])
  const stickerPackLinkRenderer = useMemo(
    () => createStickerPackLinkRenderer(openStickerPackDetail),
    [openStickerPackDetail],
  )
  const [notice, setNotice] = useState('')
  const [activeRun, setActiveRun] = useState<ActiveArkoRun>()
  const [pendingTurn, setPendingTurn] = useState<ArkmeArkoPendingTurn>()
  const [discardingPending, setDiscardingPending] = useState(false)
  // The pending message owns the visible send. Keep the editor document mounted
  // and unchanged so failure recovery preserves its undo/redo history.
  const imageDraftSending = sending && pendingTurn?.userId === profileUserId
    && pendingTurn !== undefined && isImageTurnDraft(draftSnapshot, pendingTurn)
  const detailTriggerRef = useRef<HTMLElement | null>(null)
  const detailBodyRef = useRef<HTMLDivElement>(null)
  const detailScope = `${authSnapshot.auth?.environment ?? ''}:${String(profileUserId)}:${String(session?.sessionId)}`
  const [linkedRecord, setLinkedRecord] = useState<{ uid: string; value?: ArkmeTimelineItem; error?: string }>()
  const [linkedOriginal, setLinkedOriginal] = useState(false)
  const linkedController = useRef<AbortController>()
  useEffect(() => { setLinkedRecord(undefined); return () => linkedController.current?.abort() }, [accountKey])
  const openLinkedRecord = async (uid: string) => {
    cancelWindowRead()
    linkedController.current?.abort(); const controller = new AbortController(); linkedController.current = controller
    setLinkedRecord({ uid }); setLinkedOriginal(false); setDetailSelection(undefined)
    try {
      const value = await callArkme<ArkmeTimelineItem>('record.app.detail', { recordUid: uid }, controller.signal)
      if (!controller.signal.aborted) setLinkedRecord({ uid, value })
    } catch (caught) { if (!controller.signal.aborted) setLinkedRecord({ uid, error: errorMessage(caught) }) }
  }
  const closeLinkedRecord = () => { linkedController.current?.abort(); setLinkedRecord(undefined) }
  const [detailSelection, setDetailSelection] = useState<{ scope: string; id: string }>()
  const detailMessage = detailSelection?.scope === detailScope
    ? visibleMessages.find(message => message.id === detailSelection.id && message.role !== 'divider')
    : undefined
  const detailActivity = detailMessage?.status === 'sending'
    ? arkoRunActivityLabel(detailMessage.runStatus) ?? '等待回复'
    : detailMessage?.status === 'error'
      ? pendingTurn?.localAssistantMessageId === detailMessage.id ? '发送结果待确认' : '消息处理失败'
      : undefined
  useEffect(() => { setDetailSelection(undefined) }, [detailScope])
  const openMessageDetail = (id: string, trigger: HTMLElement) => {
    cancelWindowRead()
    followTailRef.current = false
    detailTriggerRef.current = trigger
    if (detailBodyRef.current !== null) detailBodyRef.current.scrollTop = 0
    trigger.focus({ preventScroll: true })
    setDetailSelection({ scope: detailScope, id })
  }
  const messageActionItems = useMemo<ArkmeMessageActionViewItem[]>(() => visibleMessages.flatMap(message => (
    message.role === 'divider' || ((!message.messageActionRef || !message.messageActionConversationRef) && !(message.role === 'user' && message.status === 'done' && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0))
      ? []
      : [{
        id: message.id,
        actionRef: message.messageActionRef ?? '',
        conversationRef: message.messageActionConversationRef ?? `arko:${message.sessionId}`,
        ...(message.role === 'user' && message.status === 'done' && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0 ? { worldOrigin: { kind: 'arko' as const, sourceRef: `arko:${message.sessionId}`, itemUid: message.id, sessionId: message.sessionId!, messageId: message.messageId! } } : {}),
        copyText: arkmeEmojiPlainText(message.text),
        copyLinkAvailable: message.copyLinkAvailable === true,
        forwardAvailable: message.forwardAvailable === true,
      }]
  )), [visibleMessages])
  const messageSelectionItems = useMemo(() => visibleMessages.filter(message => message.role !== 'divider').map(message => ({ id: message.id, copyText: arkmeEmojiPlainText(message.text) })), [visibleMessages])
  const messageSelectionScope = profileUserId === undefined ? 'anonymous' : `user:${String(profileUserId)}:session:${String(session?.sessionId ?? 0)}`
  const deletionScope = `${accountKey}:${messageSelectionScope}`
  const [deletionRequest, setDeletionRequest] = useState<{ scope: string; ids: readonly string[]; refs: string[] }>()
  const [screenshotActions, setScreenshotActions] = useState<Record<string, DesktopPendingScreenshotAction>>({})
  useEffect(() => { setScreenshotActions({}) }, [accountKey])
  const deletionCandidates = useMemo(() => new Set(visibleMessages.filter(message => message.role !== 'divider'
    // User history can retain its initial queued status after the assistant completes.
    && message.status !== 'sending' && (message.role !== 'assistant' || !isActiveRunStatus(message.runStatus))
    && message.id !== pendingTurn?.localUserMessageId && message.id !== pendingTurn?.localAssistantMessageId
    && !!message.messageRef && !lifecycle.get(`${message.sessionId}:${message.messageId}`)?.deleteBlockedReason
    && (message.messageId ?? 0) > 0 && (message.sessionId ?? 0) > 0).map(message => message.id)), [visibleMessages, pendingTurn, lifecycle])
  useEffect(() => { setDeletionRequest(undefined) }, [deletionScope])
  const markSourceRef = accountKey === undefined ? undefined : `arko:${accountKey}`
  const messageMarks = useMessageUnderlines(`${accountKey}:arko`, markSourceRef, profileUserId, arkoMessageMarkTransport)
  const messageActions = useArkmeMessageActions({
    scopeKey: messageSelectionScope,
    selectionItems: messageSelectionItems,
    items: messageActionItems,
    deleteSelection: {
      disabledReason: items => items.length > 100 ? tr('每次最多删除 100 条消息')
        : items.some(item => !deletionCandidates.has(item.id)) ? tr('所选消息仍在生成或发送结果待确认，请完成后再删除') : undefined,
      onRequest: items => setDeletionRequest({ scope: deletionScope, ids: items.map(item => item.id), refs: items.map(item => visibleMessages.find(message => message.id === item.id)!.messageRef!) }),
    },
  })

  useEffect(() => {
    if (messageActions.selecting) setDetailSelection(undefined)
  }, [messageActions.selecting])

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (!historyViewRef.current && followTailRef.current && bodyRef.current !== null) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
      measureBottom.current()
    })
  }, [])

  const selfProfileRevision = useProfileRevision()
  useEffect(() => {
    if (!accountKey || selfProfileRevision === 0) return
    const controller = new AbortController()
    void callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal, { priority: 'background' })
      .then(value => { if (!controller.signal.aborted && value.profile !== null) setUserProfile(value.profile) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, selfProfileRevision])

  useEffect(() => {
    arkmeArkoProfileStore.activateUser(profileUserId)
    arkmeArkoConversationPreviewStore.activateUser(profileUserId)
  }, [profileUserId])

  useEffect(() => {
    if (profileUserId === undefined) return
    arkmeArkoConversationPreviewStore.setLatestFromSurface(profileUserId, messages
      .filter(message => message.role !== 'divider' && (!lifecycle.has(`${message.sessionId}:${message.messageId}`) || lifecycle.get(`${message.sessionId}:${message.messageId}`)?.state === 'active'))
      .map(message => {
        const reportPreview = formatArkoWorkroomReportPreview(message.workroomReport)
        const bodyText = normalizePreviewDisplayText(message.text, { isMarkdown: true, maxLength: 300 })
        const mediaMarker = formatContentBlocksMediaMarker(message.contentBlocks)
        return {
          key: message.id,
          text: reportPreview ?? combineMediaPreviewPrefix(mediaMarker, bodyText),
          ...(message.messageId === undefined ? {} : { messageId: message.messageId }),
          ...(message.createdAtMillis === undefined ? {} : { createdAtMillis: message.createdAtMillis }),
        }
      }))
  }, [messages, profileUserId, lifecycle])

  useEffect(() => {
    if (profileUserId === undefined) {
      setPendingTurn(undefined)
      return
    }
    let active=true
    void readArkoPendingTurn(profileUserId).then(restored=>{
    if (!active) return
    setPendingTurn(restored)
    if (restored === undefined) return
    setMessages(current => {
      if (current.some(item => item.id === restored.localAssistantMessageId)) return current
      return [...current, {
        id: restored.localUserMessageId,
        sessionId: restored.sessionId,
        role: 'user',
        text: restored.text,
        ...(restored.images === undefined ? {} : { contentBlocks: restored.images.map(localFileBlock) }),
        status: 'done',
        createdAtMillis: restored.createdAtMillis,
      }, {
        id: restored.localAssistantMessageId,
        sessionId: restored.sessionId,
        role: 'assistant',
        text: '',
        status: 'error',
        createdAtMillis: restored.createdAtMillis + 1,
      }]
    })
    scrollToBottom()
    }).catch(caught=>{if(active)setError(errorMessage(caught))})
    return ()=>{active=false}
  }, [profileUserId, scrollToBottom])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController()
    setError(''); setHistoryError('')
    void (async () => {
      let cached = arkoTimelineMemory.get(accountKey)
      if (!cached) {
        cached = parseArkoTimelineCache(await callArkme<unknown>('arko.timeline.cache', { accountScope: accountKey }, controller.signal).catch(() => undefined))
        if (controller.signal.aborted) return
        if (cached) {
          const cachedMessages = cached.messages
          arkoTimelineMemory.set(accountKey, cached)
          setMessages(current => mergeCachedMessages(current, cachedMessages)); setInteractions(cached.interactions); setSession(cached.session)
          setHistoryCursor(cached.historyCursor); setInteractionCursor(cached.interactionCursor)
          setHistoryBeforeMillis(cached.historyBeforeMillis); setInteractionBeforeMillis(cached.interactionBeforeMillis)
          setViewportAnchor(cached.viewport?.anchorId); restoreTimelineViewport.current = cached.viewport; followTailRef.current = cached.viewport?.followTail ?? true
          setLoading(false)
        }
      }
      const latestAt = Math.max(0, ...(cached?.messages ?? []).map(item => item.orderAtMillis ?? item.createdAtMillis ?? 0))
      const sessionRead = callArkme<ArkmeArkoSession>('arko.session', undefined, controller.signal)
      let fellBackToLatest = false
      const historyRead = latestAt > 0
        ? callArkme<ArkmeArkoMessagePage>('arko.messages', { startAtMillis: latestAt, direction: 'asc', limit: 50 }, controller.signal)
        : readLatestArkoMessages(controller.signal)
      const applyHistory = historyRead.catch(caught => {
        if (latestAt > 0 && isExpiredArkoCursorError(caught)) {
          fellBackToLatest = true
          return readLatestArkoMessages(controller.signal)
        }
        throw caught
      }).then(async first => {
        let page = first, cursor: string | undefined
        const visited = new Set<string>()
        do {
          if (controller.signal.aborted) return
          if (!followTailRef.current && bodyRef.current) pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
          setMessages(current => mergeHistory(current, page.items)); setLoading(false)
          if (!cached?.messages.length || fellBackToLatest) { setHistoryCursor(first.nextCursor); setHistoryBeforeMillis(undefined) }
          else if (page.items.length) scrollToBottom()
          cursor = latestAt > 0 && !fellBackToLatest && page.hasMore ? page.nextCursor : undefined
          if (cursor) { if (visited.has(cursor) || visited.size >= 100) throw new Error('Arko history cursor did not advance'); visited.add(cursor)
            page = await callArkme<ArkmeArkoMessagePage>('arko.messages', { cursor, startAtMillis: latestAt, direction: 'asc', limit: 50 }, controller.signal) }
        } while (cursor)
        setHistoryError('')
        const restoredSession = await sessionRead
        if (controller.signal.aborted) return
        const restoredRun = latestActiveRun(first.items, restoredSession.sessionId)
        if (restoredRun) { setActiveRun(restoredRun); setSending(true) }
        if (!cached) scrollToBottom()
      }).catch(caught => {
        if (!controller.signal.aborted) {
          setHistoryErrorKind('latest')
          setHistoryError(tr('加载 Arko 对话记录失败：{v0}', { v0: errorMessage(caught) }))
        }
      })
      const applySession = sessionRead.then(value => { if (!controller.signal.aborted) setSession(value) }).catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught)) })
      const profileRead = callArkme<ArkmeArkoProfile>('arko.profile', undefined, controller.signal).then(value => { if (!controller.signal.aborted && profileUserId !== undefined) arkmeArkoProfileStore.setProfile(profileUserId, value) })
      const userRead = callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal).then(async value => value.profile ? value : callArkme<ArkmeUserProfileSnapshot>('user.profile.refresh', undefined, controller.signal)).then(value => { if (!controller.signal.aborted) setUserProfile(value.profile) })
      // External records load independently; slow owner authorization cannot block direct chat.
      const interactionRead = (async () => {
        const after = Math.max(0, ...(cached?.interactions ?? []).map(item => item.occurredAtMillis))
        let cursor: string | undefined
        const visited = new Set<string>()
        do {
          const page = await readInteractions(cursor ? { cursor, limit: 20 } : { limit: 20, ...(after ? { afterMillis: after } : {}) }, controller.signal)
          if (controller.signal.aborted || page.accountScope !== accountKey) return
          if (!followTailRef.current && bodyRef.current) pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
          setInteractions(current => mergeInteractions(current, page))
          if (!cached?.interactions.length) { setInteractionCursor(page.nextCursor); break }
          cursor = page.hasMore ? page.nextCursor : undefined
          if (cursor) { if (visited.has(cursor) || visited.size >= 100) throw new Error('Arko interaction cursor did not advance'); visited.add(cursor) }
        } while (cursor)
        setInteractionError('')
      })().catch(caught => { if (!controller.signal.aborted) setInteractionError(errorMessage(caught)) })
      const validateCached = async () => {
        for (let at = 0; at < (cached?.interactions.length ?? 0); at += 100) {
          const page = await readInteractions({ knownRefs: cached!.interactions.slice(at, at + 100).map(item => item.interactionRef) }, controller.signal)
          if (controller.signal.aborted || page.accountScope !== accountKey) return
          setInteractions(current => mergeInteractions(current, page))
        }
      }
      await Promise.allSettled([applyHistory, applySession, profileRead, userRead, interactionRead, validateCached()])
    })().finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [accountKey, profileUserId, scrollToBottom])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined, inFlight = false, dirty = false, revalidate = false
    const refresh = async () => {
      if (inFlight || controller.signal.aborted || document.visibilityState === 'hidden') return
      inFlight = true; dirty = false
      const verify = revalidate; revalidate = false
      try {
        const loaded = timelineSnapshot.current?.interactions ?? []
        const after = Math.max(0, ...loaded.map(item => item.occurredAtMillis))
        let cursor: string | undefined; const seen = new Set<string>()
        do {
          const page = await readInteractions(cursor ? { cursor, limit: 20 } : { limit: 20, ...(after ? { afterMillis: after } : {}) }, controller.signal)
          if (controller.signal.aborted || page.accountScope !== accountKey) return
          if (!followTailRef.current && bodyRef.current) pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
          setInteractions(current => mergeInteractions(current,page))
          if (!loaded.length) { setInteractionCursor(page.nextCursor); break }
          cursor = page.hasMore ? page.nextCursor : undefined
          if (cursor) { if (seen.has(cursor) || seen.size >= 100) throw new Error('Arko interaction cursor did not advance'); seen.add(cursor) }
        } while (cursor)
        if (verify) for(let at=0;at<loaded.length;at+=100) {
          const page = await readInteractions({knownRefs:loaded.slice(at,at+100).map(item=>item.interactionRef)},controller.signal)
          if (controller.signal.aborted || page.accountScope!==accountKey) return
          if (!followTailRef.current && bodyRef.current) pendingHistoryViewport.current=arkmeConversationViewport(bodyRef.current)
          setInteractions(current=>mergeInteractions(current,page))
        }
        setInteractionError('')
      } catch(caught) { if(!controller.signal.aborted) setInteractionError(errorMessage(caught)) }
      finally { inFlight=false; if(dirty&&!controller.signal.aborted) timer=setTimeout(()=>{void refresh()},250) }
    }
    const unsubscribe=subscribeThoughtInvalidation(change=>{
      if(change.accountScope!==accountKey || change.stream && change.stream.phase==='generating') return
      dirty=true; revalidate ||= change.clear===true
      if(timer) clearTimeout(timer); timer=setTimeout(()=>{void refresh()},250)
    })
    const onVisible=()=>{if(dirty&&document.visibilityState!=='hidden')void refresh()}
    document.addEventListener('visibilitychange',onVisible)
    return()=>{controller.abort();unsubscribe();if(timer)clearTimeout(timer);document.removeEventListener('visibilitychange',onVisible)}
  },[accountKey,readInteractions])

  const refreshLatestMessagesIncremental = useCallback(async (signal: AbortSignal, options?: { fullTail?: boolean }) => {
    if (!accountKey) return
    const loaded = timelineSnapshot.current?.messages ?? []
    const latestAt = Math.max(
      0,
      ...loaded
        .filter(item => item.role !== 'divider' && (item.messageId ?? 0) > 0)
        .map(item => item.orderAtMillis ?? item.createdAtMillis ?? 0),
    )
    if (latestAt <= 0 || options?.fullTail === true) {
      const page = await readLatestArkoMessages(signal)
      if (signal.aborted || accountKeyRef.current !== accountKey) return
      setMessages(current => {
        const merged = mergeHistory(current, page.items)
        if (merged.length > current.length) scrollToBottom()
        return merged
      })
      return
    }
    const collected: ArkmeArkoHistoryItem[] = []
    const visitedCursors = new Set<string>()
    let cursor: string | undefined
    const startAtMillis = Math.max(0, latestAt - 2_000)
    for (let pageCount = 0; pageCount < 5; pageCount += 1) {
      const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', {
        startAtMillis,
        direction: 'asc',
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
      }, signal)
      if (signal.aborted || accountKeyRef.current !== accountKey) return
      collected.push(...page.items)
      if (!page.hasMore || !page.nextCursor || visitedCursors.has(page.nextCursor)) break
      visitedCursors.add(page.nextCursor)
      cursor = page.nextCursor
    }
    if (signal.aborted || accountKeyRef.current !== accountKey || collected.length === 0) return
    setMessages(current => {
      const merged = mergeHistory(current, collected)
      if (merged.length > current.length) scrollToBottom()
      return merged
    })
  }, [accountKey, scrollToBottom])

  useEffect(() => {
    if (!accountKey) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let dirty = false
    let needFullTail = false
    const scheduleSync = (delayMs: number) => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        void runSync()
      }, delayMs)
    }
    const runSync = async () => {
      if (inFlight || controller.signal.aborted) return
      inFlight = true
      dirty = false
      const fullTail = needFullTail
      needFullTail = false
      try {
        await Promise.allSettled([
          refreshLatestMessagesIncremental(controller.signal, { fullTail }),
          arkoWorkroomsStore.refresh(accountKey, { silent: true }),
        ])
      } finally {
        inFlight = false
        if (dirty && !controller.signal.aborted) {
          scheduleSync(250)
        }
      }
    }
    const unsubscribe = subscribeThoughtInvalidation(change => {
      if (change.accountScope !== accountKey) return
      const isGeneralReconcile = !change.sourceKey && !change.thoughtReplyRootUid && !change.stream && !change.workroom
      if (!change.workroom && !isGeneralReconcile) return
      dirty = true
      if (isGeneralReconcile) needFullTail = true
      scheduleSync(180)
    })
    return () => {
      controller.abort()
      unsubscribe()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [accountKey, refreshLatestMessagesIncremental])

  const lifecycleHistoryRef = useRef({ accountKey, generation: lifecycleGeneration, allMessages, historyWindow })
  lifecycleHistoryRef.current = { ...lifecycleHistoryRef.current, allMessages, historyWindow }
  useEffect(() => {
    const previous = lifecycleHistoryRef.current
    lifecycleHistoryRef.current = { ...previous, accountKey, generation: lifecycleGeneration }
    if (!accountKey || previous.accountKey !== accountKey || previous.generation === lifecycleGeneration) return
    const controller = new AbortController()
    const ordered = previous.allMessages.map(item => item.orderAtMillis ?? item.createdAtMillis).filter((at): at is number => at !== undefined && at > 0)
    void (async () => {
      let cursor: string | undefined
      const visitedCursors = new Set<string>()
      const interval = ordered.reduce((range, at) => ({ start: Math.min(range.start, at), end: Math.max(range.end, at) }), { start: Infinity, end: 0 })
      // A single revision may restore messages absent from the original pages.
      // Read only the loaded interval, with the same bounded pages and abort owner.
      do {
        const page: ArkmeArkoMessagePage = await callArkme('arko.messages', { limit: 100, direction: ordered.length ? 'asc' : 'desc',
          ...(ordered.length ? { startAtMillis: interval.start, endAtMillis: interval.end + 1 } : {}),
          ...(cursor ? { cursor } : {}) }, controller.signal)
        if (controller.signal.aborted) return
        if (previous.historyWindow) setHistoryWindow(current => current ? { ...current, items: [...new Map([...current.items, ...page.items].map(item => [item.messageId, item])).values()].sort((a,b) => (a.orderAtMillis ?? a.createdAtMillis) - (b.orderAtMillis ?? b.createdAtMillis) || a.messageId - b.messageId) } : current)
        else setMessages(current => mergeHistory(current, page.items))
        cursor = page.hasMore ? page.nextCursor : undefined
        if (cursor) {
          if (visitedCursors.has(cursor)) throw new Error('Arko history cursor did not advance')
          visitedCursors.add(cursor)
        }
        // The no-history case needs only the latest bounded page.
        if (!ordered.length) break
      } while (cursor && !controller.signal.aborted)
    })().catch(() => undefined)
    return () => controller.abort()
  }, [accountKey, lifecycleGeneration])

  useEffect(() => {
    if (activeRun === undefined) return
    const controller = new AbortController()
    let consecutiveFailures = 0
    const finishRun = async (knownHistory?: ArkmeArkoMessagePage): Promise<void> => {
      const [historyResult, profileResult] = await Promise.allSettled([
        knownHistory === undefined
          ? readLatestArkoMessages(controller.signal)
          : Promise.resolve(knownHistory),
        callArkme<ArkmeArkoProfile>('arko.profile', undefined, controller.signal),
      ])
      if (controller.signal.aborted) return
      if (historyResult.status === 'fulfilled') {
        setMessages(current => mergeHistory(current, historyResult.value.items))
        setHistoryCursor(historyResult.value.nextCursor)
        setHistoryError('')
        scrollToBottom()
      } else {
        setHistoryErrorKind('latest')
        setHistoryError(tr("刷新 Arko 对话记录失败：{v0}", { v0: errorMessage(historyResult.reason) }))
      }
      if (profileResult.status === 'fulfilled' && profileUserId !== undefined) {
        arkmeArkoProfileStore.setProfile(profileUserId, profileResult.value)
      }
      setScreenshotActions(prev => {
        const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
      })
      setActiveRun(current => current?.runUid === activeRun.runUid ? undefined : current)
      setSending(false)
      if (accountKey) {
        void arkoWorkroomsStore.refresh(accountKey, { silent: true })
      }
      if (homeMode) {
        setHomePostRunSyncUntil(Date.now() + 25_000)
      }
    }
    const poll = async (): Promise<void> => {
      await waitForNextPoll(controller.signal)
      while (!controller.signal.aborted) {
        try {
          const status = await callArkme<ArkmeArkoRunStatus>('arko.run.status', {
            sessionId: activeRun.sessionId,
            runUid: activeRun.runUid,
          }, controller.signal)
          if (controller.signal.aborted) return
          consecutiveFailures = 0
          const assistantId = status.surfaceAssistantMsgId || activeRun.assistantMsgId
          const screenshotAction = parseDesktopScreenshotActionFromRaw(
            status.clientAction as Record<string, unknown> | undefined,
            {
              sessionId: activeRun.sessionId,
              assistantMsgId: assistantId,
              runUid: activeRun.runUid,
            },
          )
          if (screenshotAction) {
            const key = `${String(activeRun.sessionId)}:${String(assistantId)}`
            setScreenshotActions(prev => prev[key]?.actionUid === screenshotAction.actionUid ? prev : { ...prev, [key]: screenshotAction })
            setNotice('')
          } else if (status.status === 'waiting_tool') {
            if (status.clientAction && status.clientAction.kind === 'client.appearance.theme_preview.v1') {
              setNotice(tr('Arko 正在生成桌面外观主题预览…'))
              void handleArkoAppearanceClientAction({
                sessionId: activeRun.sessionId,
                assistantMsgId: assistantId,
                runUid: activeRun.runUid,
                clientAction: status.clientAction,
              }).then(ok => {
                if (!controller.signal.aborted && ok) setNotice('')
              })
            } else {
              setNotice('当前任务需要 DSH 尚未支持的客户端操作，可以停止任务后换一种方式重试')
            }
          }
          setMessages(current => current.map(item => item.assistantMsgId === activeRun.assistantMsgId ? {
            ...item,
            runStatus: status.status,
            status: isActiveRunStatus(status.status) ? 'sending' : status.status === 'failed' ? 'error' : 'done',
          } : item))
          if (!isActiveRunStatus(status.status)) {
            await finishRun()
            return
          }
        } catch {
          if (controller.signal.aborted) return
          consecutiveFailures += 1
          try {
            const history = await readLatestArkoMessages(controller.signal)
            if (controller.signal.aborted) return
            if (arkoHistoryHasTerminalRun(
              history.items,
              activeRun.sessionId,
              activeRun.assistantMsgId,
              activeRun.runUid,
            )) {
              await finishRun(history)
              return
            }
          } catch {
            if (controller.signal.aborted) return
          }
        }
        const retryDelay = consecutiveFailures === 0
          ? 1_200
          : Math.min(10_000, 1_200 * (2 ** Math.min(consecutiveFailures - 1, 3)))
        await waitForNextPoll(controller.signal, retryDelay)
      }
    }
    void poll()
    return () => { controller.abort() }
  }, [activeRun, profileUserId, scrollToBottom])

  const canLoadEarlierMessages = historyCursor !== undefined || historyBeforeMillis !== undefined
  const canLoadEarlierInteractions = interactionError === '' && (interactionCursor !== undefined || interactionBeforeMillis !== undefined)

  const loadEarlier = useCallback(async (forceBoundaryFallback = false) => {
    if ((!canLoadEarlierMessages && !canLoadEarlierInteractions && !forceBoundaryFallback) || historyLoadInFlightRef.current) return
    historyLoadInFlightRef.current = true
    setHistoryLoading(true)
    const controller = new AbortController(); historyController.current = controller
    try {
      const oldestMessageMillis = (): number | undefined => {
        const oldest = Math.min(...messages
          .filter(item => item.role !== 'divider')
          .map(item => item.orderAtMillis ?? item.createdAtMillis ?? Infinity))
        return Number.isFinite(oldest) && oldest > 0 ? oldest : undefined
      }
      let messageBoundary = historyBeforeMillis
      const useCursor = !forceBoundaryFallback && historyCursor !== undefined
      const queryEarlierByBoundary = (preferExistingBoundary: boolean) => {
        const oldest = oldestMessageMillis()
        // History time range is half-open [start_at, end_at), so oldest + 1 preserves
        // any unloaded same-millisecond siblings and mergeHistory deduplicates loaded items.
        const inclusiveBoundary = oldest !== undefined ? Math.min(oldest + 1, 253_402_300_799_000) : undefined
        const boundary = preferExistingBoundary && historyBeforeMillis !== undefined
          ? historyBeforeMillis
          : (inclusiveBoundary ?? historyBeforeMillis)
        messageBoundary = boundary
        return callArkme<ArkmeArkoMessagePage>('arko.messages', {
          limit: 50,
          ...(boundary !== undefined ? { endAtMillis: boundary } : {}),
        }, controller.signal)
      }
      const messageRead = useCursor || messageBoundary !== undefined || forceBoundaryFallback
        ? (useCursor
          ? callArkme<ArkmeArkoMessagePage>('arko.messages', {
            limit: 50,
            cursor: historyCursor!,
            ...(messageBoundary !== undefined ? { endAtMillis: messageBoundary } : {}),
          }, controller.signal).catch(caught => {
            if (!isExpiredArkoCursorError(caught)) throw caught
            return queryEarlierByBoundary(false)
          })
          : queryEarlierByBoundary(!forceBoundaryFallback))
        : Promise.resolve(undefined)
      const interactionRead = canLoadEarlierInteractions ? readInteractions({ limit: 20, ...(interactionCursor ? {cursor:interactionCursor} : {}), ...(!interactionCursor && interactionBeforeMillis ? {beforeMillis:interactionBeforeMillis} : {}) }, controller.signal).catch(caught => {
        if (!isExpiredArkoCursorError(caught)) throw caught
        const oldest = Math.min(...interactions.map(item=>item.occurredAtMillis))
        return readInteractions({limit:20,...(Number.isFinite(oldest) && oldest > 0 ? {beforeMillis:oldest} : {})},controller.signal)
      }) : Promise.resolve(undefined)
      const [messageResult, interactionResult] = await Promise.allSettled([messageRead,interactionRead])
      const page=messageResult.status==='fulfilled'?messageResult.value:undefined
      const interactionPage=interactionResult.status==='fulfilled'?interactionResult.value:undefined
      if (controller.signal.aborted) return
      if (!historyViewRef.current && bodyRef.current) pendingHistoryViewport.current = arkmeConversationViewport(bodyRef.current)
      if (page) {
        setMessages(current => mergeHistory(current, page.items))
        setHistoryCursor(page.hasMore ? page.nextCursor : undefined)
        setHistoryBeforeMillis(page.hasMore ? messageBoundary : undefined)
      }
      if (interactionPage && interactionPage.accountScope === accountKey) {
        setInteractions(current => mergeInteractions(current, interactionPage))
        setInteractionCursor(interactionPage.hasMore ? interactionPage.nextCursor : undefined)
        setInteractionBeforeMillis(undefined)
        setInteractionError('')
      } else if (interactionResult.status === 'rejected') {
        setInteractionError(errorMessage(interactionResult.reason))
      }
      if (messageResult.status === 'rejected') throw messageResult.reason
      setHistoryError('')
    } catch (caught) {
      if (controller.signal.aborted) return
      setHistoryErrorKind('earlier')
      setHistoryError(tr("加载更早的 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
    } finally {
      historyLoadInFlightRef.current = false
      setHistoryLoading(false)
    }
  }, [canLoadEarlierMessages, canLoadEarlierInteractions, historyCursor, interactionCursor, historyBeforeMillis, interactionBeforeMillis, accountKey, messages, interactions, readInteractions])

  useEffect(() => {
    const root = bodyRef.current
    const sentinel = historySentinelRef.current
    if (historyWindow !== undefined || loading || historyLoading || historyError !== '' || root === null || sentinel === null || (!canLoadEarlierMessages && !canLoadEarlierInteractions)) return
    const observer = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting !== true || historyLoadInFlightRef.current) return
      void loadEarlier()
    }, { root, rootMargin: '120px 0px 0px' })
    observer.observe(sentinel)
    return () => { observer.disconnect() }
  }, [historyError, historyLoading, canLoadEarlierMessages, canLoadEarlierInteractions, loadEarlier, loading, historyWindow])

  const pageWindow = async (direction: 'asc' | 'desc') => {
    const current = historyWindow
    const cursor = direction === 'desc' ? current?.beforeCursor : current?.afterCursor
    if (!current || !cursor || windowLoading) return
    windowController.current?.abort()
    const controller = new AbortController(); windowController.current = controller
    setWindowLoading(true); setWindowError(undefined)
    try {
      const page = await callArkme<ArkmeArkoMessagePage>('arko.messages', { cursor, direction, limit: 50 }, controller.signal)
      if (controller.signal.aborted) return
      const items = page.items.length ? page.items : current.items
      const next: ArkmeArkoContextWindow = { ...current, items, hasBefore: direction === 'desc' ? page.hasMore : page.items.length > 0 || current.hasBefore, hasAfter: direction === 'asc' ? page.hasMore : page.items.length > 0 || current.hasAfter }
      if (direction === 'desc') {
        if (page.nextCursor) next.beforeCursor = page.nextCursor; else delete next.beforeCursor
        if (page.afterCursor) next.afterCursor = page.afterCursor
      } else {
        if (page.nextCursor) next.afterCursor = page.nextCursor; else delete next.afterCursor
        if (page.beforeCursor) next.beforeCursor = page.beforeCursor
      }
      setHistoryWindow(next)
      setLocationTarget(undefined)
      if (bodyRef.current) bodyRef.current.scrollTop = 0
    } catch (caught) { if (!controller.signal.aborted) setWindowError({ direction, message: errorMessage(caught) }) }
    finally { if (!controller.signal.aborted) setWindowLoading(false) }
  }

  const returnToLatest = async () => {
    if (historyViewRef.current) {
      cancelWindowRead()
      const controller = new AbortController(); windowController.current = controller
      const page = await readLatestArkoMessages(controller.signal)
      controller.signal.throwIfAborted()
      if (page) { setMessages(current => mergeHistory(current, page.items)); setHistoryCursor(page.nextCursor); setHistoryBeforeMillis(undefined) }

      setHistoryError('')
      // The historical DOM is still mounted here. Own the next layout before
      // its scroll events can turn off latest-follow or paint the old position.
      returningToLatest.current = true
      setHistoryWindow(undefined)
      setLocationTarget(undefined)
      historyViewRef.current = false
    } else if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
      bottomVisibility.measure()
    }
    pendingHistoryViewport.current = undefined
    followTailRef.current = true
  }

  const retryHistory = useCallback(async () => {
    if (historyLoading) return
    setHistoryLoading(true)
    setHistoryError('')
    const controller = new AbortController(); historyController.current = controller
    try {
      const page = await readLatestArkoMessages(controller.signal)
      if (controller.signal.aborted) return
      if (page) { setMessages(current => mergeHistory(current, page.items)); setHistoryCursor(page.nextCursor); setHistoryBeforeMillis(undefined) }

      scrollToBottom()
      if (session !== undefined) {
        const restoredRun = latestActiveRun(page.items, session.sessionId)
        if (restoredRun !== undefined) {
          setActiveRun(restoredRun)
          setSending(true)
        }
      }
    } catch (caught) {
      setHistoryErrorKind('latest')
      setHistoryError(tr("加载 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
    } finally {
      setHistoryLoading(false)
    }
  }, [historyLoading, scrollToBottom, session])

  const submitTurn = useCallback(async (turn: ArkmeArkoPendingTurn) => {
    if (sending || activeRun !== undefined || discardingPending) return
    let handedOffToPolling = false
    setSending(true)
    setError('')
    setNotice('')
    const stillCurrent = () => {
      const auth = arkmeAuthStore.getSnapshot().auth
      return auth?.status === 'authenticated' && auth.userId === turn.userId
        && `${auth.environment}:${auth.userId}` === accountKey
    }
    setMessages(current => current.map(item => item.id === turn.localAssistantMessageId
      ? { ...item, text: '', status: 'sending', runStatus: 'accepted' }
      : item))
    try {
      const result = await callArkme<ArkmeArkoAskResult>('arko.ask', {
        text: turn.text,
        sessionId: turn.sessionId,
        clientTurnUid: turn.clientTurnUid,
        waitSeconds: 1,
        expectedUserId: turn.userId,
        ...(turn.images === undefined ? {} : { imageFileRefs: turn.images.map(file => file.fileRef) }),
        ...(turn.inputFile === undefined ? {} : { inputFileRef: turn.inputFile.fileRef }),
        ...(turn.modelRouteKey === undefined ? {} : { modelRouteKey: turn.modelRouteKey }),
        ...(turn.replyToRunUid === undefined ? {} : { replyToRunUid: turn.replyToRunUid }),
        ...(turn.replyToAssistantMsgId === undefined ? {} : { replyToAssistantMsgId: turn.replyToAssistantMsgId }),
        ...(turn.thinkingMode === undefined ? {} : { thinkingMode: turn.thinkingMode }),
        ...(turn.executionMode === undefined ? {} : { executionMode: turn.executionMode }),
        ...(turn.selfRuntimeRef === undefined ? {} : { selfRuntimeRef: turn.selfRuntimeRef }),
        ...(turn.localEngineState === undefined ? {} : { localEngineState: turn.localEngineState }),
        ...(turn.executionModesSupported === undefined ? {} : { executionModesSupported: turn.executionModesSupported }),
      })
      if (!stillCurrent()) return
      if (turn.images?.length) {
        const key = arkmeArkoComposerDraftKey(turn.userId)
        const current = arkmeComposerDraftStore.get(key)
        if (isImageTurnDraft(current, turn)) {
          arkmeComposerDraftStore.clear(key)
        }
      }
      setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
      setSession(current => current === undefined ? current : { ...current, sessionId: result.sessionId })
      if (result.profile !== undefined && profileUserId !== undefined) {
        arkmeArkoProfileStore.setProfile(profileUserId, result.profile)
      }
      const runStatus = result.run?.status ?? result.status
      const runActive = isActiveRunStatus(runStatus)
      const hasVisibleReasoning = result.reasoning.trim() !== ''
        && (runActive || !isActivityPlaceholderText(result.reasoning))
      setMessages(current => mergeHistory(current.map(item => item.id === turn.localUserMessageId ? {
        ...item,
        id: `history:${String(result.userMsgId)}`,
        messageId: result.userMsgId,
        sessionId: result.sessionId,
      } : item.id === turn.localAssistantMessageId ? {
        id: `history:${String(result.assistantMsgId)}`,
        messageId: result.assistantMsgId,
        sessionId: result.sessionId,
        role: 'assistant',
        text: resultText(result),
        status: runActive ? 'sending' : result.errorMessage === undefined ? 'done' : 'error',
        assistantMsgId: result.assistantMsgId,
        ...(item.createdAtMillis === undefined ? {} : { createdAtMillis: item.createdAtMillis }),
        ...(hasVisibleReasoning ? { reasoning: result.reasoning } : {}),
        ...(result.runUid === undefined ? {} : { runUid: result.runUid }),
        runStatus,
      } : item), []))
      setDetailSelection(current => {
        if (current?.scope !== detailScope) return current
        if (current.id === turn.localUserMessageId) return { ...current, id: `history:${String(result.userMsgId)}` }
        if (current.id === turn.localAssistantMessageId) return { ...current, id: `history:${String(result.assistantMsgId)}` }
        return current
      })
      if (runActive && result.runUid !== undefined) {
        handedOffToPolling = true
        const inlineShot = parseDesktopScreenshotActionFromRaw(
          result.run?.clientAction as Record<string, unknown> | undefined,
          {
            sessionId: result.sessionId,
            assistantMsgId: result.assistantMsgId,
            runUid: result.runUid,
          },
        )
        if (inlineShot) {
          const key = `${String(result.sessionId)}:${String(result.assistantMsgId)}`
          setScreenshotActions(prev => ({ ...prev, [key]: inlineShot }))
        }
        setActiveRun({
          sessionId: result.sessionId,
          assistantMsgId: result.assistantMsgId,
          runUid: result.runUid,
        })
      } else if (!runActive) {
        // Synchronous replies never enter finishRun. Acquire the same authoritative
        // history references without blocking the composer or moving the viewport.
        void callArkme<ArkmeArkoMessagePage>('arko.messages', { limit: 50 }).then(page => {
          if (!stillCurrent()) return
          const completed = new Map(page.items.filter(item => item.sessionId === result.sessionId
            && [result.userMsgId, result.assistantMsgId].includes(item.messageId))
            .map(item => [`history:${item.messageId}`, historyMessage(item)]))
          setMessages(current => current.map(item => completed.get(item.id) ?? item))
        }).catch(caught => {
          if (stillCurrent()) setHistoryError(tr("加载 Arko 对话记录失败：{v0}", { v0: errorMessage(caught) }))
        })
        if (accountKey) {
          void arkoWorkroomsStore.refresh(accountKey, { silent: true })
        }
        if (homeMode) {
          setHomePostRunSyncUntil(Date.now() + 25_000)
        }
      }
    } catch (caught) {
      if (!stillCurrent()) return
      const message = errorMessage(caught)
      const retryable = !(caught instanceof ArkmeClientError) || caught.body.retryable
      if (retryable) {
        setPendingTurn(turn)
        await writeArkoPendingTurn(turn)
        setError(`Arko 发送结果暂未确认：${message}。请重试确认，系统会复用同一次请求，不会重复执行。`)
        setMessages(current => current.map(item => item.id === turn.localAssistantMessageId ? {
          ...item, role: 'assistant', text: '', status: 'error',
        } : item))
      } else {
        await removeArkoPendingTurn(turn.userId,turn.clientTurnUid)
        setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
        setError(message)
        setMessages(current => turn.images?.length
          ? current.filter(item => item.id !== turn.localUserMessageId && item.id !== turn.localAssistantMessageId)
          : current.map(item => item.id === turn.localAssistantMessageId ? {
          ...item, role: 'assistant', text: message, status: 'error',
        } : item))
      }
    } finally {
      if (stillCurrent() && !handedOffToPolling) setSending(false)
    }
  }, [accountKey, activeRun, detailScope, discardingPending, homeMode, profileUserId, sending])

  const discardPendingTurn = useCallback(async (turn: ArkmeArkoPendingTurn) => {
    if (sending || activeRun !== undefined || discardingPending) return
    setDiscardingPending(true)
    const stillCurrent = () => {
      const auth = arkmeAuthStore.getSnapshot().auth
      return auth?.status === 'authenticated' && auth.userId === turn.userId
        && `${auth.environment}:${auth.userId}` === accountKey
    }
    try {
      await removeArkoPendingTurn(turn.userId, turn.clientTurnUid)
      if (!stillCurrent()) return
      setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
      setMessages(current => current.filter(item => item.id !== turn.localUserMessageId && item.id !== turn.localAssistantMessageId))
      setDetailSelection(current => current?.scope === detailScope
        && (current.id === turn.localUserMessageId || current.id === turn.localAssistantMessageId)
        ? undefined
        : current)
      setError('')
      setNotice('')
      if (!turn.images?.length && composerDraftKey !== undefined && turn.text.trim() !== '') {
        const currentDraft = arkmeComposerDraftStore.get(composerDraftKey)
        if (serializeArkmeComposerDraft(currentDraft).text.trim() === '' && currentDraft.attachments.length === 0) {
          arkmeComposerDraftStore.setRichText(composerDraftKey, turn.text, [])
        }
      }
    } catch (caught) {
      if (stillCurrent()) setError(errorMessage(caught))
    } finally {
      setDiscardingPending(false)
    }
  }, [accountKey, activeRun, composerDraftKey, detailScope, discardingPending, sending])

  const interactionLocked = sending || preparingTurn || pendingTurn !== undefined || activeRun !== undefined || localHandoffBusy
  const isRemoteDestination = isRemoteArkoDestination(destination)
  const isLegacyLocalFallback = executionMode === 'local' && catalog?.executionModesSupported !== true
  const isDesktopDestination = isRemoteDestination || isLegacyLocalFallback
  const sendDisabled = isDesktopDestination
    ? dictationBusy || localHandoffBusy || imageDraft.preparing !== '' || profileUserId === undefined || accountKey === undefined
    : dictationBusy || loading || interactionLocked || clearing || selectingModel || catalog?.selectionSource === 'unavailable'
      || imageDraft.preparing !== ''
      || session === undefined || profileUserId === undefined
  const inputDisabled = isDesktopDestination
    ? localHandoffBusy || profileUserId === undefined || accountKey === undefined
    : loading || interactionLocked || session === undefined || profileUserId === undefined

  const insertEmoji = useCallback((emoji: ArkmeEmoji): boolean => {
    if (inputDisabled || composerDraftKey === undefined) return false
    const result = textareaRef.current?.insertEmoji(emoji)
    if (result === 'length-limit') setError('内容长度已达上限，请删减后再添加表情')
    return result === 'inserted'
  }, [composerDraftKey, inputDisabled])

  const send = useCallback(async (
    presetText?: string,
    focusOrigin: HTMLElement | null = null,
    destinationOverride?: ArkoHomeDestination,
    executionModeOverride?: ArkmeArkoExecutionMode,
  ) => {
    const effectiveDestination = destinationOverride ?? destination
    const effectiveExecutionMode: ArkmeArkoExecutionMode = resolveEffectiveArkoExecutionMode(
      executionModeOverride ?? (destinationOverride === 'local' ? 'local' : executionMode),
      { isWebMode, cloudWorkspaceSupported: catalog?.cloudWorkspaceSupported },
    )
    const currentDraft = arkmeComposerDraftStore.get(composerDraftKey)
    const text = (presetText ?? serializeArkmeComposerDraft(currentDraft).text).trim()
    const attachments = presetText === undefined ? currentDraft.attachments : []

    if (effectiveDestination === 'cloud-thread') {
      if (text === '' || sendInFlightRef.current || localHandoffBusy || accountKey === undefined || composerDraftKey === undefined) return
      sendInFlightRef.current = true
      setLocalHandoffBusy(true)
      setLocalHandoffStatus(tr('正在创建云端分支对话…'))
      setError('')
      try {
        const nextThreadId = await arkoWorkroomsStore.createThread(accountKey)
        stageInitialArkoThreadPrompt(nextThreadId, text)
        if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
        setDestination('cloud')
        arkmeUi.showArkoThread(nextThreadId)
      } catch (caught) {
        setError(errorMessage(caught))
      } finally {
        sendInFlightRef.current = false
        setLocalHandoffBusy(false)
        setLocalHandoffStatus('')
      }
      return
    }

    if (isRemoteArkoDestination(effectiveDestination)) {
      if (text === '' || sendInFlightRef.current || localHandoffBusy
        || profileUserId === undefined || accountKey === undefined || composerDraftKey === undefined) return
      sendInFlightRef.current = true
      setLocalHandoffBusy(true)
      setLocalHandoffStatus(tr('正在向「{v0}」派发任务…', { v0: effectiveDestination.desktopName }))
      setError('')
      try {
        const created = await arkoWorkroomsStore.createAndPromptRemoteSession({
          runtimeRef: effectiveDestination.runtimeRef,
          desktopName: effectiveDestination.desktopName,
          ...(effectiveDestination.workspaceRef ? { workspaceRef: effectiveDestination.workspaceRef } : {}),
          text,
        })
        if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
        setDestination('cloud')
        openAccountHarnessSessionFromArko(
          {
            runtimeRef: created.runtimeRef,
            sessionRef: created.sessionRef,
            local: false,
          },
          profileUserId,
          accountKey,
          () => { arkmeUi.showHarness() },
        )
      } catch (caught) {
        setError(errorMessage(caught))
      } finally {
        sendInFlightRef.current = false
        setLocalHandoffBusy(false)
        setLocalHandoffStatus('')
      }
      return
    }

    if (effectiveExecutionMode === 'local') {
      const engine = getDesktopDshEngineState()
      if (!isWebMode && engine.upright && engine.status !== 'ready') {
        if (engine.status === 'idle') {
          void startDesktopDshEngine()
        } else if (
          engine.status === 'not-installed'
          || engine.status === 'downloading'
          || engine.status === 'installing'
          || engine.status === 'failed'
        ) {
          setHomeLocalSetupPromptOpen(true)
          if (homeMode) {
            setHomeSheetState(current => ({
              phase: 'open',
              window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
            }))
          }
          return
        }
      }
      if (catalog?.executionModesSupported !== true) {
        if (text === '' || sendInFlightRef.current || localHandoffBusy
          || profileUserId === undefined || accountKey === undefined || composerDraftKey === undefined) return
        sendInFlightRef.current = true
        setLocalHandoffBusy(true)
        setLocalHandoffStatus(tr('正在向本机电脑派发任务…'))
        setError('')
        if (homeMode) {
          setHomeLocalSetupPromptOpen(false)
          setHomeSheetState(current => ({
            phase: 'open',
            window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
          }))
        }
        try {
          await handoffPromptToLocalHarness({
            accountId: profileUserId,
            accountScope: accountKey,
            text,
            onActivateHarness: () => {
              if (!homeMode) arkmeUi.showHarness()
            },
            onProgress: status => { setLocalHandoffStatus(status) },
          })
          if (presetText === undefined) arkmeComposerDraftStore.clear(composerDraftKey)
          if (homeMode) {
            setHomeLocalFallbackSession({
              desktopName: unifiedWorkrooms.snapshot.localDesktopName || tr('本机电脑'),
              promptText: text,
            })
          } else {
            setDestination('cloud')
          }
        } catch (caught) {
          setError(errorMessage(caught))
        } finally {
          sendInFlightRef.current = false
          setLocalHandoffBusy(false)
          setLocalHandoffStatus('')
        }
        return
      }
    }

    const images = attachments.flatMap(attachment => attachment.localFile ? [attachment.localFile] : [])
    if (arkmeAttachmentsPending(attachments) || (text === '' && attachments.length === 0) || sendInFlightRef.current || sendDisabled
      || session === undefined || profileUserId === undefined || composerDraftKey === undefined) return
    if (text.length > arkoQuestionMaxLength) {
      setError('内容长度超过上限，请删减后再发送')
      return
    }
    if (attachments.length !== images.length) { setError('图片草稿无效，请重新添加图片'); return }
    sendInFlightRef.current = true
    setPreparingTurn(true)
    cancelWindowRead()
    restoreTimelineViewport.current = undefined
    pendingHistoryViewport.current = undefined
    returningToLatest.current = true
    setHistoryWindow(undefined); setLocationTarget(undefined); historyViewRef.current = false; followTailRef.current = true
    const sendAccountKey = accountKey
    const targetSessionId = session.sessionId
    let persistedTurnForRollback: ArkmeArkoPendingTurn | undefined
    let optimisticIdsForRollback: { user: string; assistant: string } | undefined
    let draftClearedForRollback = false
    let submittedToBackend = false
    try {
      const continuation = latestContinuation(messages, targetSessionId)
      const createdAtMillis = Date.now()
      const clientTurnUid = crypto.randomUUID()
      const localUserMessageId = crypto.randomUUID()
      const localAssistantMessageId = crypto.randomUUID()
      const initialEngine = getDesktopDshEngineState()
      const initialLocalEngineState = isWebMode
        ? undefined
        : initialEngine.upright
          ? (initialEngine.status === 'not-installed' ? 'not_installed' as const : initialEngine.status)
          : (localReady ? 'ready' as const : 'idle' as const)
      const initialSelfRuntimeRef = arkoWorkroomsStore.getSnapshot().localRuntimeRef?.trim()
        || unifiedWorkrooms.snapshot.localRuntimeRef?.trim()
        || undefined
      let turn: ArkmeArkoPendingTurn = {
        userId: profileUserId,
        sessionId: targetSessionId,
        clientTurnUid,
        text,
        ...(images.length ? { images } : {}),
        createdAtMillis,
        localUserMessageId,
        localAssistantMessageId,
        ...(continuation === undefined ? {} : {
          replyToRunUid: continuation.runUid,
          replyToAssistantMsgId: continuation.assistantMsgId,
        }),
        thinkingMode: thinking.mode,
        executionMode: effectiveExecutionMode,
        ...(initialSelfRuntimeRef === undefined ? {} : { selfRuntimeRef: initialSelfRuntimeRef }),
        ...(initialLocalEngineState === undefined ? {} : { localEngineState: initialLocalEngineState }),
        executionModesSupported: catalog?.executionModesSupported === true,
      }
      // Persist pendingTurn BEFORE clearing draft or rendering optimistic UI so a reload/crash during
      // lazy engine wakeup never loses the user's typed prompt or leaves an unrecoverable phantom bubble.
      await writeArkoPendingTurn(turn)
      persistedTurnForRollback = turn
      if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
        await removeArkoPendingTurn(turn.userId, turn.clientTurnUid).catch(() => undefined)
        return
      }
      setPendingTurn(turn)

      if (homeMode) {
        setHomeLocalSetupPromptOpen(false)
        setHomeLocalFallbackSession(undefined)
        setHomePromptedNotInstalledEngine(
          !isWebMode
          && initialEngine.upright
          && !isDesktopDshEngineInstalled(initialEngine)
          && (effectiveExecutionMode === 'auto' || effectiveExecutionMode === 'local'),
        )
        setHomeSheetState(current => ({
          phase: 'open',
          window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {
            clientTurnUid,
            localUserMessageId,
            localAssistantMessageId,
          }),
        }))
      }
      pendingComposerFocusRef.current = true
      shortcutFocusOriginRef.current = focusOrigin
      if (presetText === undefined && images.length === 0) {
        arkmeComposerDraftStore.clear(composerDraftKey)
        draftClearedForRollback = true
      }
      optimisticIdsForRollback = { user: localUserMessageId, assistant: localAssistantMessageId }
      setMessages(current => [...current, {
        id: localUserMessageId,
        sessionId: targetSessionId,
        role: 'user',
        text,
        ...(images.length ? { contentBlocks: images.map(localFileBlock) } : {}),
        status: 'done',
        createdAtMillis,
      }, {
        id: localAssistantMessageId,
        sessionId: targetSessionId,
        role: 'assistant',
        text: '',
        status: 'sending',
        runStatus: 'accepted',
        createdAtMillis: createdAtMillis + 1,
      }])
      scrollToBottom()

      // Ensure an already-installed local engine is woken (0 download!) and localRuntimeRef is hydrated
      // before firing arko.ask in 'auto' or 'local' mode, strictly preserving zero silent download when not-installed.
      if (
        !isWebMode
        && sendAccountKey !== undefined
        && catalog?.executionModesSupported === true
        && (effectiveExecutionMode === 'auto' || effectiveExecutionMode === 'local')
        && isDesktopDshEngineInstalled(initialEngine)
      ) {
        if (initialEngine.upright && initialEngine.status === 'idle') {
          void startDesktopDshEngine().catch(() => undefined)
        }
        if (initialEngine.upright && (initialEngine.status === 'idle' || initialEngine.status === 'starting')) {
          const waitBudgetMs = effectiveExecutionMode === 'local' ? 6_000 : 3_500
          await new Promise<void>(resolve => {
            if (getDesktopDshEngineState().status === 'ready') {
              resolve()
              return
            }
            let settled = false
            let timer: ReturnType<typeof setTimeout> | undefined
            let unsub: (() => void) | undefined
            const done = () => {
              if (settled) return
              settled = true
              if (timer !== undefined) clearTimeout(timer)
              if (unsub !== undefined) {
                const cleanup = unsub
                unsub = undefined
                try { cleanup() } catch { /* ignore */ }
              }
              resolve()
            }
            timer = setTimeout(done, waitBudgetMs)
            try {
              unsub = subscribeDesktopDshEngineState(next => {
                if (next.status === 'ready' || next.status === 'failed' || next.status === 'not-installed') {
                  done()
                }
              })
            } catch {
              done()
            }
            if (getDesktopDshEngineState().status === 'ready') done()
          })
          if (getDesktopDshEngineState().status === 'ready') {
            await Promise.race([
              arkoWorkroomsStore.refresh(sendAccountKey, { silent: true }).catch(() => undefined),
              new Promise<void>(resolve => { setTimeout(resolve, 1_500) }),
            ])
          }
        } else if (arkoWorkroomsStore.getSnapshot().localRuntimeRef === undefined) {
          // Force an actual refresh rather than ensureDesktopIdentity (which skips when desktopLoaded was set while idle).
          await Promise.race([
            arkoWorkroomsStore.refresh(sendAccountKey, { silent: true }).catch(() => undefined),
            new Promise<void>(resolve => { setTimeout(resolve, 1_200) }),
          ])
        }
      }

      if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
        await removeArkoPendingTurn(turn.userId, turn.clientTurnUid).catch(() => undefined)
        setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
        return
      }
      const engineNow = getDesktopDshEngineState()
      const localEngineStateValue = isWebMode
        ? undefined
        : engineNow.upright
          ? (engineNow.status === 'not-installed' ? 'not_installed' as const : engineNow.status)
          : (localReady ? 'ready' as const : 'idle' as const)
      const selfRuntimeRefValue = arkoWorkroomsStore.getSnapshot().localRuntimeRef?.trim()
        || unifiedWorkrooms.snapshot.localRuntimeRef?.trim()
        || undefined
      if (selfRuntimeRefValue !== turn.selfRuntimeRef || localEngineStateValue !== turn.localEngineState) {
        const nextTurn: ArkmeArkoPendingTurn = { ...turn }
        if (selfRuntimeRefValue === undefined) {
          delete nextTurn.selfRuntimeRef
        } else {
          nextTurn.selfRuntimeRef = selfRuntimeRefValue
        }
        if (localEngineStateValue === undefined) {
          delete nextTurn.localEngineState
        } else {
          nextTurn.localEngineState = localEngineStateValue
        }
        turn = nextTurn
        persistedTurnForRollback = turn
        await writeArkoPendingTurn(turn).catch(() => undefined)
        if (accountKeyRef.current !== sendAccountKey || sessionIdRef.current !== targetSessionId) {
          await removeArkoPendingTurn(turn.userId, turn.clientTurnUid).catch(() => undefined)
          setPendingTurn(current => current?.clientTurnUid === turn.clientTurnUid ? undefined : current)
          return
        }
        setPendingTurn(turn)
      }
      submittedToBackend = true
      setPreparingTurn(false)
      await submitTurn(turn)
    } catch (caught) {
      if (!submittedToBackend) {
        if (persistedTurnForRollback !== undefined) {
          const rollbackTurn = persistedTurnForRollback
          void removeArkoPendingTurn(rollbackTurn.userId, rollbackTurn.clientTurnUid).catch(() => undefined)
          setPendingTurn(current => current?.clientTurnUid === rollbackTurn.clientTurnUid ? undefined : current)
        }
        if (optimisticIdsForRollback !== undefined) {
          const ids = optimisticIdsForRollback
          setMessages(current => current.filter(item => item.id !== ids.user && item.id !== ids.assistant))
        }
        if (draftClearedForRollback && text !== '') {
          const snap = arkmeComposerDraftStore.get(composerDraftKey)
          if (snap.text === '') {
            arkmeComposerDraftStore.setRichText(composerDraftKey, text, [])
          }
        }
      }
      if (accountKeyRef.current === sendAccountKey) {
        setError(errorMessage(caught))
      }
    } finally {
      setPreparingTurn(false)
      sendInFlightRef.current = false
    }
  }, [
    accountKey,
    baselineCandidateMessages,
    cancelWindowRead,
    catalog?.cloudWorkspaceSupported,
    catalog?.executionModesSupported,
    composerDraftKey,
    destination,
    executionMode,
    homeMode,
    isWebMode,
    localHandoffBusy,
    localReady,
    messages,
    profileUserId,
    scrollToBottom,
    sendDisabled,
    session,
    submitTurn,
    thinking.mode,
    unifiedWorkrooms.snapshot.localDesktopName,
    unifiedWorkrooms.snapshot.localRuntimeRef,
  ])

  const selectModel = useCallback(async (routeKey: string) => {
    if (selectingModel || accountKey === undefined) return false
    setModelError('')
    try {
      const next = await arkoModelCache.select(accountKey, () => callArkme<ArkmeArkoModelCatalog>('arko.model.activate', { routeKey }))
      setNotice(tr("已切换到 {v0}", { v0: selectedModelName(next) }))
      return true
    } catch (caught) {
      setModelError(errorMessage(caught))
      return false
    }
  }, [selectingModel, accountKey])

  const cancelActiveRun = useCallback(async () => {
    if (activeRun === undefined || cancelling) return
    setCancelling(true)
    setError('')
    try {
      await callArkme<ArkmeArkoCancelResult>('arko.cancel', {
        sessionId: activeRun.sessionId,
        assistantMsgId: activeRun.assistantMsgId,
        runUid: activeRun.runUid,
      })
      setScreenshotActions(prev => {
        const entries = Object.entries(prev).filter(([, act]) => act.runUid !== activeRun.runUid)
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
      })
      setNotice('已请求停止当前任务，正在确认最终状态')
    } catch (caught) {
      setError(tr("停止 Arko 任务失败：{v0}", { v0: errorMessage(caught) }))
    } finally {
      setCancelling(false)
    }
  }, [activeRun, cancelling])

  const clearContext = useCallback(async () => {
    if (sending || preparingTurn || clearing || pendingTurn !== undefined) return
    setClearConfirmOpen(false)
    setClearing(true)
    setError('')
    setNotice('')
    try {
      const nextSession = await callArkme<ArkmeArkoSession>('arko.new-session')
      setSession(nextSession)
      setMessages(current => [...current, {
        id: crypto.randomUUID(), role: 'divider', text: '新的对话', status: 'done', createdAtMillis: Date.now(),
      }])
      scrollToBottom()
      setNotice('上下文已清除，历史记录仍然保留')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setClearing(false)
    }
  }, [clearing, pendingTurn, preparingTurn, scrollToBottom, sending])

  const displayName = arkoPresentationName(profile)
  const effectiveLocalReady = !isWebMode && (desktopEngine.upright ? desktopEngine.status === 'ready' : localReady)
  const localDesktopName = unifiedWorkrooms.snapshot.localDesktopName
  const onlineRemoteCount = unifiedWorkrooms.snapshot.desktopTargets.filter(target => !target.local && target.online).length
  const composerPlaceholder = isRemoteDestination
    ? tr('告诉「{v0}」要处理什么文件、命令或任务…', { v0: destination.desktopName })
    : executionMode === 'local'
    ? tr('告诉本机「{v0}」要处理什么文件、代码或本地任务…', { v0: localDesktopName || displayName })
    : executionMode === 'cloud_workspace'
    ? tr('告诉 {v0} 要在云电脑运行什么代码、表格或文档任务…', { v0: displayName })
    : tr("问问 {v0}...", { v0: displayName })
  const selectedModel = catalog === undefined && modelError === '' ? tr('正在加载模型…') : selectedModelName(catalog)
  const continuation = useMemo(() => latestContinuation(messages, session?.sessionId), [messages, session?.sessionId])
  useEffect(() => {
    if (!pendingComposerFocusRef.current || loading || interactionLocked
      || session === undefined || profileUserId === undefined) return
    pendingComposerFocusRef.current = false
    const frame = requestAnimationFrame(() => {
      const activeElement = document.activeElement
      restoreArkmeComposerFocus(
        textareaRef.current,
        activeElement,
        document.body,
        activeElement !== null && (composerRef.current?.contains(activeElement) === true || activeElement === shortcutFocusOriginRef.current),
      )
      shortcutFocusOriginRef.current = null
    })
    return () => { cancelAnimationFrame(frame) }
  }, [interactionLocked, loading, profileUserId, session])
  const hint = thinking.error
    ? thinking.error
    : localHandoffBusy
      ? (localHandoffStatus || tr('正在向本机电脑派发任务…'))
      : preparingTurn
        ? tr('正在连接本机环境…')
      : loading && !isLegacyLocalFallback
        ? '正在恢复会话'
        : clearing ? '正在清除上下文'
          : selectingModel ? '正在切换模型'
        : pendingTurn !== undefined && !sending
          ? '请先确认上一次发送结果'
          : sending
            ? pendingTurn?.images?.length ? '正在发送图片并等待回复' : '等待回复'
            : continuation === undefined ? '' : '继续当前任务'

  const activeHomeWindow = homeSheetState.window
  const homeModalMessages = useMemo(() => (
    activeHomeWindow
      ? visibleMessages.filter(item => homeArkoSheetWindowContainsMessage(activeHomeWindow, item))
      : []
  ), [activeHomeWindow, visibleMessages])

  const activeScreenshotConfirmation = useMemo(
    () => Object.keys(screenshotActions).length > 0,
    [screenshotActions],
  )
  const activeDelegatedRunning = useMemo(
    () => unifiedWorkrooms.stripItems.some(item => item.group === 'running'),
    [unifiedWorkrooms.stripItems],
  )
  const activeDelegatedWaitingUser = useMemo(
    () => unifiedWorkrooms.stripItems.some(item => item.group === 'waiting_user'),
    [unifiedWorkrooms.stripItems],
  )

  const homeRoundPhase = useMemo(() => evaluateHomeArkoRoundPhase({
    windowMessages: homeModalMessages,
    sending: sending || localHandoffBusy,
    activeRun: activeRun !== undefined,
    hasPendingTurn: pendingTurn !== undefined,
    awaitingClientConfirmation: activeScreenshotConfirmation,
    activeDelegatedWorkroomRunning: activeHomeWindow !== undefined && activeDelegatedRunning,
    activeDelegatedWorkroomWaitingUser: activeHomeWindow !== undefined && activeDelegatedWaitingUser,
  }), [
    activeDelegatedRunning,
    activeDelegatedWaitingUser,
    activeHomeWindow,
    activeRun,
    activeScreenshotConfirmation,
    homeModalMessages,
    localHandoffBusy,
    pendingTurn,
    sending,
  ])

  useEffect(() => {
    if (!homeMode || !accountKey || homeSheetState.phase === 'closed') return
    const withinPostRunWindow = homePostRunSyncUntil > Date.now()
    if (!activeDelegatedRunning && !withinPostRunWindow) return
    const controller = new AbortController()
    let tickBusy = false
    const tick = () => {
      if (controller.signal.aborted || tickBusy) return
      tickBusy = true
      void Promise.allSettled([
        arkoWorkroomsStore.refresh(accountKey, { silent: true }),
        refreshLatestMessagesIncremental(controller.signal, { fullTail: true }),
      ]).finally(() => {
        tickBusy = false
        if (!activeDelegatedRunning && Date.now() >= homePostRunSyncUntil) {
          setHomePostRunSyncUntil(0)
        }
      })
    }
    const timer = setInterval(tick, 2_200)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [accountKey, activeDelegatedRunning, homeMode, homePostRunSyncUntil, homeSheetState.phase, refreshLatestMessagesIncremental])

  useEffect(() => {
    if (accountKey === undefined) return
    if (homeMode && visitRevision !== lastVisitRevisionRef.current) {
      lastVisitRevisionRef.current = visitRevision
      setDestination('cloud')
      setHistoryWindow(undefined)
      setLocationTarget(undefined)
      setHomeLocalSetupPromptOpen(false)
      if (sending || activeRun !== undefined || pendingTurn !== undefined || localHandoffBusy) {
        setHomeSheetState(current => current.window
          ? { phase: 'minimized', window: current.window }
          : {
              phase: 'minimized',
              window: startRecoveringCurrentTurnWindow(
                baselineCandidateMessages,
                activeRun?.assistantMsgId,
                activeRun?.runUid,
                pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
              ),
            })
      } else {
        setHomeSheetState({ phase: 'closed' })
        setHomeLocalFallbackSession(undefined)
      }
      return
    }
    lastVisitRevisionRef.current = visitRevision
  }, [accountKey, activeRun, baselineCandidateMessages, homeMode, localHandoffBusy, pendingTurn, sending, visitRevision])

  useEffect(() => {
    if (!homeMode || homeSheetState.phase !== 'closed' || homeLocalSetupPromptOpen) return
    if (sending || activeRun !== undefined || pendingTurn !== undefined) {
      setHomeSheetState({
        phase: 'minimized',
        window: startRecoveringCurrentTurnWindow(
          baselineCandidateMessages,
          activeRun?.assistantMsgId,
          activeRun?.runUid,
          pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
        ),
      })
    }
  }, [activeRun, baselineCandidateMessages, homeLocalSetupPromptOpen, homeMode, homeSheetState.phase, pendingTurn, sending])

  const homeModalOpen = homeMode && (homeSheetState.phase === 'open' || homeLocalSetupPromptOpen)
  const isHomeInlineComposer = homeMode && !homeModalOpen

  const closeHomeModal = useCallback(() => {
    setHomeLocalSetupPromptOpen(false)
    setHomePromptedNotInstalledEngine(false)
    if (
      homeRoundPhase === 'in_flight'
      || homeRoundPhase === 'awaiting_confirmation'
      || homeRoundPhase === 'interrupted'
    ) {
      setHomeSheetState(current => current.window
        ? { phase: 'minimized', window: current.window }
        : { phase: 'closed' })
    } else {
      setHomeSheetState({ phase: 'closed' })
      setHomeLocalFallbackSession(undefined)
    }
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [homeRoundPhase])

  const reopenHomeModalFromStrip = useCallback(() => {
    returningToLatest.current = true
    followTailRef.current = true
    setHomeSheetState(current => ({
      phase: 'open',
      window: current.window ?? startRecoveringCurrentTurnWindow(
        baselineCandidateMessages,
        activeRun?.assistantMsgId,
        activeRun?.runUid,
        pendingTurn ? [pendingTurn.localUserMessageId, pendingTurn.localAssistantMessageId] : [],
      ),
    }))
  }, [activeRun, baselineCandidateMessages, pendingTurn])

  const dismissHomeTaskStrip = useCallback(() => {
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalFallbackSession(undefined)
  }, [])

  useEffect(() => {
    if (!homeModalOpen || typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (
        detailMessage !== undefined
        || linkedRecord !== undefined
        || clearConfirmOpen
        || modelDialogOpen
        || addMenuOpen
        || deletionRequest !== undefined
        || shareThemeTarget !== undefined
        || stickerPackDetailTarget !== undefined
      ) {
        return
      }
      if (document.querySelector('[data-arkme-arko-execution-menu], [data-arkme-arko-thinking-menu], [role="menu"], [data-arkme-image-preview-viewport]')) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      closeHomeModal()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [
    addMenuOpen,
    clearConfirmOpen,
    closeHomeModal,
    deletionRequest,
    detailMessage,
    homeModalOpen,
    linkedRecord,
    modelDialogOpen,
    shareThemeTarget,
    stickerPackDetailTarget,
  ])

  const latestEarlierMessage = useMemo(() => {
    for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
      const candidate = visibleMessages[index]!
      if (candidate.role !== 'divider') return candidate
    }
    return undefined
  }, [visibleMessages])

  const hasEarlierHistory = latestEarlierMessage !== undefined || historyCursor !== undefined
  const surfaceStage: 'home' | 'full' = homeMode ? 'home' : 'full'

  useLayoutEffect(() => {
    if ((!homeModalOpen && surfaceStage === 'home') || historyViewRef.current || !returningToLatest.current) return
    const body = bodyRef.current
    if (!body) return
    returningToLatest.current = false
    followTailRef.current = true
    restoreTimelineViewport.current = undefined
    pendingHistoryViewport.current = undefined
    body.scrollTop = body.scrollHeight
    bottomVisibility.measure()
    let frame2 = 0
    const frame1 = requestAnimationFrame(() => {
      if (bodyRef.current && followTailRef.current && !historyViewRef.current) {
        bodyRef.current.scrollTop = bodyRef.current.scrollHeight
        measureBottom.current()
      }
      frame2 = requestAnimationFrame(() => {
        if (bodyRef.current && followTailRef.current && !historyViewRef.current) {
          bodyRef.current.scrollTop = bodyRef.current.scrollHeight
          measureBottom.current()
        }
      })
    })
    return () => {
      cancelAnimationFrame(frame1)
      if (frame2) cancelAnimationFrame(frame2)
    }
  }, [homeModalOpen, surfaceStage, messages.length, bottomVisibility.measure])

  useEffect(() => {
    if (!homeModalOpen) return
    const frame = requestAnimationFrame(() => {
      if (bodyRef.current && followTailRef.current) {
        bodyRef.current.scrollTop = bodyRef.current.scrollHeight
      }
      if (!inputDisabled) textareaRef.current?.focus()
    })
    return () => { cancelAnimationFrame(frame) }
  }, [homeModalOpen, inputDisabled])

  const timelineRows = useMemo(() => {
    const rows = [
      ...visibleMessages.map(message => ({ kind: 'message' as const, message, at: message.orderAtMillis ?? message.createdAtMillis ?? Date.now(), key: message.id })),
      ...(historyWindow ? [] : interactions.map(interaction => ({ kind: 'interaction' as const, interaction, at: interaction.occurredAtMillis, key: `interaction:${interaction.interactionKey}` }))),
    ]
    return rows.sort((a,b) => a.at - b.at || a.key.localeCompare(b.key))
  }, [visibleMessages, messages, interactions, historyCursor, interactionCursor, historyWindow])

  const displayedTimelineRows = useMemo(() => (
    homeMode
      ? timelineRows.filter(row => row.kind === 'message' && homeArkoSheetWindowContainsMessage(activeHomeWindow, row.message))
      : timelineRows
  ), [activeHomeWindow, homeMode, timelineRows])

  const openFullMainFromHome = useCallback(() => {
    arkmeUi.setArkoHomeExecutionMode('cloud')
    restoreTimelineViewport.current = undefined
    pendingHistoryViewport.current = undefined
    returningToLatest.current = true
    followTailRef.current = true
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    arkmeUi.showArko()
  }, [])

  const openHomeReset = useCallback(() => {
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setHomeSheetState({ phase: 'closed' })
    setHomeLocalSetupPromptOpen(false)
    arkmeUi.showArkoHome({ resetVisit: true })
  }, [])

  const openDshSession = useCallback((sessionId: string) => {
    openLocalHarnessSessionFromArko(sessionId, () => { arkmeUi.showHarness() })
  }, [])

  const openDesktopWorkroom = useCallback((desk: ArkmeArkoDesktopWorkroom) => {
    openAccountHarnessSessionFromArko(
      { runtimeRef: desk.runtimeRef, sessionRef: desk.sessionRef, local: desk.local },
      profileUserId,
      accountKey,
      () => { arkmeUi.showHarness() },
    )
  }, [accountKey, profileUserId])

  const switchToLocalDsh = useCallback(() => {
    const engine = getDesktopDshEngineState()
    if (engine.upright && engine.status !== 'ready') {
      if (engine.status === 'idle') {
        void startDesktopDshEngine()
        arkmeUi.showHarness()
        return
      }
      if (homeMode) {
        setHomeLocalSetupPromptOpen(true)
        setHomeSheetState(current => ({
          phase: 'open',
          window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
        }))
        return
      }
      arkmeUi.showHarness()
      return
    }
    openLocalHarnessSessionFromArko(
      undefined,
      () => { arkmeUi.showHarness() },
      typeof document === 'undefined' ? undefined : document,
      profileUserId,
      accountKey,
    )
  }, [accountKey, baselineCandidateMessages, homeMode, profileUserId])

  const openSidebarDirectory = useCallback(() => {
    setArkoNavMode('sidebar')
    arkmeUi.openArkoDirectory()
  }, [setArkoNavMode])

  const createCloudThreadSession = useCallback(async () => {
    if (!accountKey) return
    try {
      const nextId = await arkoWorkroomsStore.createThread(accountKey)
      arkmeUi.showArkoThread(nextId)
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }, [accountKey])

  const openCloudWorkroomTarget = useCallback((sessionId: number, title?: string, preferSplit = false) => {
    const shellWidth = shellRef.current?.clientWidth ?? 0
    if (preferSplit && surfaceStage !== 'home' && shellWidth >= 960) {
      arkmeUi.openArkoSplitWorkroom(sessionId, title)
      return
    }
    arkmeUi.showArkoThread(sessionId, title)
  }, [surfaceStage])

  const activeCloudWorkroomForDeck = useMemo(() => (
    unifiedWorkrooms.snapshot.cloudItems.find(item => item.status === 'waiting_user')
    ?? unifiedWorkrooms.snapshot.cloudItems.find(item => item.status === 'running')
    ?? unifiedWorkrooms.snapshot.cloudItems.find(item => item.unreadInMain)
  ), [unifiedWorkrooms.snapshot.cloudItems])

  const splitWorkroom = surfaceStage !== 'home' ? uiView.arkoSplitWorkroom : undefined

  const originLocateClearTimerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    if (originLocateClearTimerRef.current !== undefined) {
      window.clearTimeout(originLocateClearTimerRef.current)
      originLocateClearTimerRef.current = undefined
    }
  }, [])

  useEffect(() => {
    const anchor = uiView.arkoOriginAnchor
    if (!anchor || loading) return
    if (visibleMessages.length === 0 && historyError === '') return
    const { revision, origin } = anchor
    if (origin.surface !== 'arko_main') return
    arkmeUi.consumeArkoOriginAnchor(revision)
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setDestination('cloud')
    if (homeMode) arkmeUi.showArko()
    const targetMsgId = origin.messageId
    const targetRunUid = origin.runUid
    const matched = visibleMessages.find(m =>
      (targetMsgId !== undefined && m.messageId === targetMsgId)
      || (targetRunUid !== undefined && targetRunUid !== '' && m.runUid === targetRunUid),
    )
    if (matched?.messageId !== undefined) {
      setHistoryWindow(undefined)
      followTailRef.current = false
      setLocationTarget(matched.messageId)
      const matchedId = matched.messageId
      if (originLocateClearTimerRef.current !== undefined) {
        window.clearTimeout(originLocateClearTimerRef.current)
      }
      originLocateClearTimerRef.current = window.setTimeout(() => {
        originLocateClearTimerRef.current = undefined
        setLocationTarget(current => (current === matchedId ? undefined : current))
      }, 2200)
    }
  }, [loading, uiView.arkoOriginAnchor?.revision, visibleMessages])

  useEffect(() => {
    const prefill = uiView.arkoPrefillDraft
    if (!prefill || !composerDraftKey) return
    const text = prefill.text.trim()
    arkmeUi.consumeArkoPrefillDraft(prefill.revision)
    if (!text) return
    arkmeUi.setArkoHomeExecutionMode('cloud')
    setDestination('cloud')
    arkmeComposerDraftStore.setRichText(composerDraftKey, text, [])
    requestAnimationFrame(() => { textareaRef.current?.focus() })
  }, [composerDraftKey, uiView.arkoPrefillDraft?.revision])

  useEffect(() => {
    if (typeof document === 'undefined' || !composerDraftKey) return
    const onPrefill = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string }>).detail
      const text = detail?.text?.trim()
      if (!text) return
      arkmeUi.setArkoHomeExecutionMode('cloud')
      setDestination('cloud')
      arkmeComposerDraftStore.setRichText(composerDraftKey, text, [])
      requestAnimationFrame(() => { textareaRef.current?.focus() })
    }
    document.addEventListener('arkme:arko-prefill', onPrefill)
    return () => { document.removeEventListener('arkme:arko-prefill', onPrefill) }
  }, [composerDraftKey])

  const handleSelectSuggestion = useCallback((suggestion: ArkoHomeSuggestion, immediate: boolean) => {
    const targetMode: ArkmeArkoExecutionMode = suggestion.destination === 'local' && !isWebMode
      ? 'local'
      : (executionMode === 'local' && suggestion.destination === 'cloud' ? 'auto' : executionMode)
    if (suggestion.destination === 'local' && !isWebMode) {
      setExecutionMode('local')
    }
    setDestination('cloud')
    if (immediate) {
      void send(suggestion.label, null, 'cloud', targetMode)
      return
    }
    if (composerDraftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(composerDraftKey, suggestion.label, [])
    }
    requestAnimationFrame(() => { textareaRef.current?.focus() })
  }, [composerDraftKey, executionMode, isWebMode, send, setExecutionMode])

  const composerElement = <div data-arkme-arko-composer-seat style={{ position: 'relative', flex: 'none', boxSizing: 'border-box', paddingRight: isHomeInlineComposer ? 0 : 'calc(var(--dsh-scrollbar-width, 8px) + 2px)' }}>
    {messageActions.selecting && <div style={{ position: 'absolute', inset: 0, zIndex: 35, display: 'grid', background: arkmeTheme.layer2 }}>{messageActions.selectionBar}</div>}
    <footer
      data-arkme-arko-composer
      data-arkme-home-inline-composer={isHomeInlineComposer ? 'true' : undefined}
      data-arkme-width-composer
      ref={composerRef}
      aria-hidden={messageActions.selecting || undefined}
      {...(messageActions.selecting ? { inert: '' } : {})}
      style={{
        ...styles.composer,
        ...(isHomeInlineComposer ? { padding: 0, width: '100%', maxWidth: '100%' } : homeModalOpen ? { padding: '0 16px 14px' } : {}),
        ...(messageActions.selecting ? { visibility: 'hidden', pointerEvents: 'none' } : {}),
      }}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = inputDisabled ? 'none' : 'copy' } }}
      onDrop={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); if (!inputDisabled && !messageActions.selecting) imageDraft.add(Array.from(event.dataTransfer.files)) } }}
      onClick={event => { focusArkmeComposerFromClick(textareaRef.current, event) }}>
      {addMenuOpen && <ArkmeActionMenu label={tr('添加内容')} side="top" getAnchorRect={() => addButtonRef.current?.getBoundingClientRect() ?? null}
        onClose={() => setAddMenuOpen(false)} actions={[{ id: 'images', label: tr('添加图片'), onSelect: () => { setAddMenuOpen(false); imageInputRef.current?.click() } }]} />}
      <input ref={imageInputRef} aria-label={tr('添加 Arko 图片')} type="file" multiple hidden accept={ARKO_IMAGE_MIME_TYPES.join(',')}
        onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; if (!inputDisabled) imageDraft.add(files) }} />
      <div style={arkmeConversationComposerLayout.composerStack}>
      {!homeMode && <ArkmeComposerInfoRow destination={isRemoteDestination
        ? tr('{v0} · {v1}', { v0: displayName, v1: destination.desktopName })
        : executionMode === 'local'
        ? tr('{v0} · {v1}', { v0: displayName, v1: localDesktopName || tr('本机电脑') })
        : executionMode === 'cloud_workspace'
        ? tr('{v0} · {v1}', { v0: displayName, v1: tr('云电脑') })
        : displayName} focused={composerInputFocused} />}
      <div ref={composerInputBoundaryRef} data-arkme-arko-input-card
        className="arkme-conversation-composer-inner" data-arkme-primary-composer="true"
        data-arkme-composer-focused={composerInputFocused ? 'true' : 'false'}
        style={{
          ...styles.composerInner,
          ...(isHomeInlineComposer ? styles.homeComposerCard : {}),
          ...arkmeConversationComposerFocusStyle(composerInputFocused),
          ...arkmeConversationComposerBorder(composerInputFocused ? colors.border : isHomeInlineComposer ? arkmeTheme.borderSoft : 'transparent', false, false),
        }}>
      {!imageDraftSending && draftSnapshot.attachments.length > 0 && <div style={{ padding: '4px 4px 0' }}><ArkoImageDraftStrip key={accountKey}
        attachments={draftSnapshot.attachments} draftKey={composerDraftKey} disabled={inputDisabled} /></div>}
      {imageDraftSending && <div aria-hidden style={{ ...styles.textarea, ...(isHomeInlineComposer ? { minHeight: 22, maxHeight: 132, lineHeight: '22px' } : {}), color: colors.secondary }}>{composerPlaceholder}</div>}
      <ArkmeDocumentComposerInput
        format="text"
        key={accountKey}
        ref={textareaRef}
        style={imageDraftSending
          ? { ...styles.textarea, display: 'none' }
          : {
              ...styles.textarea!,
              ...(isHomeInlineComposer ? { minHeight: 22, maxHeight: 132, lineHeight: '22px', fontSize: 13.5 } : { minHeight: 24, maxHeight: 168, lineHeight: '22px' }),
            }}
        value={draft}
        emojis={draftSnapshot.emojis}
        maxLength={arkoQuestionMaxLength}
        placeholder={composerPlaceholder}
        ariaLabel={tr("发送给 {v0}", { v0: displayName })}
        disabled={inputDisabled || messageActions.selecting}
        onFocus={() => {
          setComposerInputFocused(true)
          if (!isWebMode && (executionMode === 'auto' || executionMode === 'local')) {
            const engine = getDesktopDshEngineState()
            if (isDesktopDshEngineInstalled(engine) && engine.upright && engine.status === 'idle') {
              void startDesktopDshEngine().catch(() => undefined)
            }
          }
        }}
        onBlur={() => { setComposerInputFocused(false) }}
        onRichTextChange={(text, emojis) => { arkmeComposerDraftStore.setRichText(composerDraftKey, text, emojis) }}
        onPaste={event => {
          const files = Array.from(event.clipboardData.files ?? [])
          if (files.length) { event.preventDefault(); if (!inputDisabled) imageDraft.add(files) }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (!sendDisabled && hasDraftContent
              && (isDesktopDestination || session !== undefined) && profileUserId !== undefined) void send()
          }
        }}
      />
      <div style={styles.tools}>
        {!isDesktopDestination && <ArkmeComposerToolButton ref={addButtonRef} aria-label={tr('添加内容')} aria-haspopup="menu" aria-expanded={addMenuOpen}
          disabled={inputDisabled || messageActions.selecting} onPointerDown={event => event.stopPropagation()} onClick={() => setAddMenuOpen(value => !value)}>
          <ArkmeComposerPlusIcon />
        </ArkmeComposerToolButton>}
        <ArkmeEmojiPicker
          key={accountKey}
          mode="text"
          stickerPacksEnabled
          disabled={inputDisabled || messageActions.selecting}
          accountKey={accountKey}
          scopeKey={composerDraftKey}
          onLaunchWorkshop={context => { arkmeStickerPackStore.openWorkshop(context) }}
          getCaretGeometry={() => textareaRef.current?.getCaretGeometry()}
          getEditorGeometry={() => textareaRef.current?.getEditorGeometry()}
          onBeforeToggle={() => { textareaRef.current?.captureSelection() }}
          onSelect={insertEmoji}
        />
        <ArkmeDictationButton scopeKey={composerDraftKey} active={!messageActions.selecting} disabled={inputDisabled} getTarget={() => textareaRef.current?.createDictationTarget?.()} onBusyChange={setDictationBusy} />
        <ArkoExecutionModePill
          mode={executionMode}
          cloudWorkspaceSupported={catalog?.cloudWorkspaceSupported}
          localDesktopName={localDesktopName}
          disabled={messageActions.selecting}
          onChange={next => {
            setExecutionMode(next)
            if (next !== 'local') setHomeLocalSetupPromptOpen(false)
            if (next === 'cloud' || next === 'cloud_workspace') setHomePromptedNotInstalledEngine(false)
          }}
          onRequestLocalEngineSetup={() => {
            setHomeLocalSetupPromptOpen(true)
            if (homeMode) {
              setHomeSheetState(current => ({
                phase: 'open',
                window: extendHomeArkoSheetWindow(current.window, baselineCandidateMessages, {}),
              }))
            }
          }}
        />
        <ArkoThinkingModePill
          mode={thinking.mode}
          disabled={messageActions.selecting}
          onChange={next => { void thinking.selectMode(next) }}
        />
        <div style={styles.hintRow}>
          {hint !== '' && <span style={{ ...styles.hint, ...(thinking.error ? { color: colors.danger } : {}) }} title={hint}>{hint}</span>}
          {pendingTurn !== undefined && !sending && activeRun === undefined && <span style={styles.pendingActions}>
            <button data-arkme-feedback="neutral" type="button" style={styles.pendingRetryButton} disabled={discardingPending} onClick={() => { void submitTurn(pendingTurn) }}>{tr("重试确认")}</button>
            <button data-arkme-feedback="neutral" type="button" style={styles.pendingDiscardButton} disabled={discardingPending} onClick={() => { void discardPendingTurn(pendingTurn) }}>{tr("放弃本次发送")}</button>
          </span>}
        </div>
        {!isDesktopDestination && <button data-arkme-feedback="neutral"
          type="button"
          aria-label={tr("选择模型")}
          aria-haspopup="dialog"
          aria-expanded={modelDialogOpen}
          title={selectedModel}
          style={{ ...styles.modelTrigger, opacity: interactionLocked || clearing || selectingModel ? .55 : 1 }}
          disabled={interactionLocked || clearing || selectingModel}
          onClick={event => { toggleModelMenu(event.currentTarget) }}
        ><span style={styles.modelLabel}>{selectedModel}</span><CaretDownIcon size={12} style={{ flex: 'none' }} aria-hidden /></button>}
        {activeRun === undefined ? <ArkmeComposerSendButton
          ariaLabel={tr("发送")}
          shortcutHint={attachmentPreparationHint(draftSnapshot.attachments) ?? "Enter"}
          disabled={sendDisabled || !hasDraftContent}
          onClick={() => { void send() }}
        /> : <button data-arkme-feedback="neutral"
          type="button"
          data-arkme-arko-send
          title={tr("停止当前任务")}
          aria-label={tr("停止当前 Arko 任务")}
          style={{ ...arkmeComposerSendButtonStyle, ...styles.stop, opacity: cancelling ? .45 : 1 }}
          disabled={cancelling}
          onClick={() => { void cancelActiveRun() }}
        ><span aria-hidden>■</span></button>}
      </div>
    </div></div></footer>
  </div>

  const workroomStripNode = <ArkoWorkroomStrip
    items={unifiedWorkrooms.stripItems}
    onSelectItem={item => {
      if (item.source === 'cloud' && item.sessionId !== undefined) {
        openCloudWorkroomTarget(item.sessionId, item.title, item.group === 'waiting_user')
      } else if (item.source === 'desktop' && item.sessionRef) {
        openDesktopWorkroom({
          key: item.id,
          runtimeRef: item.runtimeRef ?? '',
          sessionRef: item.sessionRef,
          title: item.title,
          desktopName: item.desktopName ?? tr('本机电脑'),
          local: item.local !== false,
          sameDesktop: item.local !== false,
          online: item.online !== false,
          status: item.status,
          unread: item.group === 'unread',
          updatedAtMillis: item.updatedAtMillis,
        })
      }
    }}
    onCancelCloudItem={item => {
      if (item.sessionId !== undefined && item.assistantMessageId !== undefined && item.runUid !== undefined) {
        void arkoWorkroomsStore.cancelCloudRun(item.sessionId, item.assistantMessageId, item.runUid)
      }
    }}
    onMarkAllRead={ids => { void arkoWorkroomsStore.markRead(ids) }}
  />

  const showHomeLocalEnginePanel = homeLocalSetupPromptOpen
    && !isWebMode
    && desktopEngine.upright
    && desktopEngine.status !== 'ready'

  const latestWindowPreview = useMemo(() => {
    for (let i = homeModalMessages.length - 1; i >= 0; i -= 1) {
      const m = homeModalMessages[i]!
      if (m.role === 'divider') continue
      const reportText = formatArkoWorkroomReportPreview(m.workroomReport)
      if (reportText) return reportText
      const text = normalizePreviewDisplayText(m.text, { isMarkdown: true, maxLength: 96 })
      if (text) return text
    }
    return homeLocalFallbackSession?.promptText ?? ''
  }, [homeLocalFallbackSession?.promptText, homeModalMessages])

  const showHomeTaskStrip = homeMode
    && !homeModalOpen
    && homeSheetState.phase === 'minimized'
    && (homeRoundPhase !== 'idle' || homeLocalFallbackSession !== undefined)

  const homeTaskStripMeta = useMemo(() => {
    if (homeRoundPhase === 'awaiting_confirmation') {
      return { color: '#f57c00', title: tr('等你确认操作 · 点击处理'), dismissible: false }
    }
    if (homeRoundPhase === 'in_flight') {
      return { color: '#5686fe', title: tr('{v0} 正在处理中…', { v0: displayName }), dismissible: false }
    }
    if (homeRoundPhase === 'interrupted') {
      return { color: '#e5484d', title: tr('任务未完成 · 点击查看'), dismissible: true }
    }
    return { color: '#20c66a', title: tr('已回复 · 点击查看'), dismissible: true }
  }, [displayName, homeRoundPhase])

  const homeModalModeLabel = executionMode === 'local'
    ? (localDesktopName ? `${tr('本机')} · ${localDesktopName}` : tr('本机执行'))
    : executionMode === 'cloud_workspace'
      ? tr('云电脑沙箱')
      : executionMode === 'cloud'
        ? tr('仅云端')
        : undefined

  const conversationViewportNode = <>
    <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
    {historyWindow !== undefined && !homeMode && <div role="navigation" aria-label={tr('Arko 历史定位')} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 22px', fontSize: 12, color: colors.secondary }}>
      <span>{tr('历史消息')} · {historyWindow.items.length}</span>
      <button type="button" style={styles.retryButton} disabled={windowLoading || !historyWindow.hasBefore} onClick={() => { void pageWindow('desc') }}>{tr('更早')}</button>
      <button type="button" style={styles.retryButton} disabled={windowLoading || !historyWindow.hasAfter} onClick={() => { void pageWindow('asc') }}>{tr('更晚')}</button>
      {windowLoading && <span role="status">{tr('正在读取…')}</span>}
      {windowError && <span role="alert">{windowError.message}<button type="button" style={styles.retryButton} disabled={windowLoading} onClick={() => { void pageWindow(windowError.direction) }}>{tr('重试历史读取')}</button></span>}
      {historyWindow.items.some(item => item.orderAtMillis && arkoHistoryDate(item.orderAtMillis) !== arkoHistoryDate(item.createdAtMillis)) && <span>{tr('日历按历史排序日期定位，消息保留原显示时间')}</span>}
    </div>}
    <div ref={bodyRef} data-arkme-width-viewport data-arko-message-viewport style={styles.body}
      onScroll={event => { const node = event.currentTarget; followTailRef.current = !historyViewRef.current && node.scrollHeight - node.clientHeight - node.scrollTop < 80; bottomVisibility.measure() }}>
      {notice !== '' && <div style={styles.notice}>{notice}</div>}
      {error !== '' && <div style={styles.error}>{error}</div>}
      {showHomeLocalEnginePanel && <div style={{ width: 'min(780px, 100%)', margin: '0 auto 14px' }}>
        <ArkmeDshEnginePanel
          variant="inline"
          context="arko-local"
          engine={desktopEngine}
          onStart={desktopEngine.start}
          onInstallAndStart={desktopEngine.installAndStart}
          onCancelInstall={desktopEngine.cancelInstall}
          onRestart={desktopEngine.restart}
          onRepairSafeMode={desktopEngine.repairSafeMode}
          onReturnHome={() => {
            setHomeLocalSetupPromptOpen(false)
            setExecutionMode('auto')
          }}
        />
      </div>}
      {homeMode && homeLocalFallbackSession !== undefined && <div
        data-arkme-home-local-fallback-card="true"
        style={{
          width: 'min(780px, 100%)',
          margin: '0 auto 14px',
          padding: '12px 14px',
          borderRadius: 14,
          border: `1px solid ${arkmeTheme.border}`,
          background: arkmeTheme.elevated,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
            {tr('已派发至本机「{v0}」执行', { v0: homeLocalFallbackSession.desktopName })}
          </div>
          <div style={{ fontSize: 12, color: colors.secondary, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {homeLocalFallbackSession.promptText}
          </div>
        </div>
        <button
          type="button"
          data-arkme-feedback="neutral"
          data-arkme-home-open-local-workbench="true"
          style={styles.homeModalActionBtn}
          onClick={() => { switchToLocalDsh() }}
        >
          <span>{tr('打开本机工作台 ↗')}</span>
        </button>
      </div>}
      {historyWindow === undefined && historyError !== '' && <div style={{ ...styles.error, ...styles.feedbackRow }}>
        <span>{historyError}</span>
        <button data-arkme-feedback="neutral" type="button" style={styles.retryButton} disabled={historyLoading} onClick={() => {
          if (historyErrorKind === 'latest') void retryHistory()
          else void loadEarlier(true)
        }}>
          {historyLoading ? tr("加载中...") : tr("重新加载")}
        </button>
      </div>}
      {!homeMode && interactionError && <div role="status" style={{ ...styles.notice, fontSize: 12 }}>
        {tr('互动记录暂未同步，已加载内容仍可查看。')}
        <button type="button" style={styles.retryButton} onClick={() => {
          void callArkme<ArkmeArkoInteractionPage>('arko.interactions', { limit: 20 }).then(page => { if (page.accountScope === accountKey) { setInteractions(current => mergeInteractions(current, page)); setInteractionCursor(page.nextCursor); setInteractionBeforeMillis(undefined); setInteractionError('') } }).catch(() => undefined)
        }}>{tr('重试')}</button>
      </div>}
      {!homeMode && historyWindow === undefined && <div ref={historySentinelRef} style={styles.historySentinel} />}
      {!homeMode && historyWindow === undefined && historyLoading && <div style={styles.historyLoading} role="status">{tr("正在加载更早内容…")}</div>}
      {!loading && historyError === '' && !showHomeLocalEnginePanel && homeLocalFallbackSession === undefined && displayedTimelineRows.length === 0 && (
        <div style={styles.empty}>{homeMode ? tr('在下方输入即可继续与 {v0} 对话', { v0: displayName }) : tr("暂无对话记录")}</div>
      )}
      {displayedTimelineRows.length > 0 && <ul ref={recordsRef} style={styles.records} data-arkme-message-selection-scope data-arkme-message-selecting={messageActions.selecting}>
        <WindowedTimelineRows scrollport={bodyRef} rowIds={displayedTimelineRows.map(row=>({id:row.key}))} anchorId={locationTarget!==undefined ? `history:${locationTarget}` : viewportAnchor}>
        {displayedTimelineRows.map((row, index) => {
          const startsDay = (row.kind==='interaction'||row.message.role!=='divider') && (index===0 || dayKey(displayedTimelineRows[index-1]!.at)!==dayKey(row.at))
          if (row.kind === 'interaction') return <Fragment key={row.key}>{startsDay && <li style={arkmeConversationMessageLayout.date}><ArkmeConversationDate at={row.at}/></li>}<ArkoInteractionRow item={row.interaction} scope={accountKey!}/></Fragment>
          const item = row.message

          const activity = arkoRunActivityLabel(item.runStatus)
          const showThinking = item.role === 'assistant'
            && shouldShowArkoThinking(item.status, item.reasoning)
          const actionItem = messageActionItems.find(candidate => candidate.id === item.id)
          const selectedForAction = messageActions.selectedIds.has(item.id)
          return <Fragment key={item.id}>
          {startsDay && <li style={arkmeConversationMessageLayout.date}><ArkmeConversationDate at={item.createdAtMillis!} /></li>}
          {item.role === 'divider' ? <li data-arkme-width-anchor={item.id} data-arkme-width-role="divider" style={{ ...styles.row, justifyContent: 'center' }}>
            <span style={styles.divider}>{item.text}</span>
          </li> : <li
            data-arkme-width-anchor={item.id}
            data-arkme-width-role={item.role}
            data-arkme-width-preview={item.text.slice(0, 320)}
            data-arkme-width-avatar={item.role === 'user' ? userProfile?.avatarRef : undefined}
            data-arkme-width-sender={item.role === 'user' ? userProfile?.displayName || userProfile?.nickname || '我' : displayName}
            data-arkme-width-sender-kind={item.role === 'user' ? 'human' : 'arko'}
            data-arkme-conversation-row={item.id}
            data-arko-selection-key={item.id}
            data-arko-at={item.createdAtMillis} data-arko-order-at={item.orderAtMillis}
            data-arko-located={locationTarget !== undefined && locationTarget === item.messageId ? 'true' : undefined}
            style={{ ...styles.row, ...(item.role === 'user' ? styles.rowMe : styles.rowArko), ...(messageActions.selecting ? { ...messageSelectionStyles.rowSelectAvatarMode, marginBottom: 23 } : {}), ...(selectedForAction ? messageSelectionStyles.rowSelectedForAction : {}) }}
            onClick={event => {
              if (!messageActions.selecting) return
              if (event.target instanceof Element && event.target.closest('button,a,input,textarea,[role=link]')) return
              messageActions.toggle({ id: item.id, copyText: item.text })
            }}
          >
              {messageActions.selecting && <ArkmeMessageSelectionControl anchor="avatar"
                checked={selectedForAction}
                disabled={!messageActions.canSelectMany}
                onToggle={() => { messageActions.toggle({ id: item.id, copyText: item.text }) }}
              />}
            <div
              data-arkme-message-line={item.role === 'user' ? 'self' : 'other'}
              style={{ ...styles.line, ...(item.role === 'user' ? styles.lineMe : {}), ...(messageActions.selecting ? { minWidth: 0, marginBottom: 0 } : {}) }}>
              <span data-arkme-message-avatar="true" style={styles.avatar} aria-hidden>{item.role === 'user'
                ? <ArkmeUserAvatar
                  {...(userProfile?.avatarRef === undefined ? {} : { avatarRef: userProfile.avatarRef })}
                  size={34}
                />
                : <ArkmeArkoAvatar size={34} />}</span>
              <div style={{ ...styles.messageBody, ...(item.role === 'user' ? styles.messageBodyMe : {}) }}>
                {item.role === 'assistant' && <span style={styles.sender}>{displayName}</span>}
                {showThinking && <ArkoThinkingPanel
                  {...(item.reasoning === undefined ? {} : { reasoning: item.reasoning })}
                  {...(activity === undefined ? {} : { activity })}
                />}
                {(() => {
                  const stickerLaunchRefs = item.role === 'assistant' ? extractStickerPackLaunchRefs(item.text) : []
                  const stickerWorkshopJobRefs = item.role === 'assistant' ? extractStickerWorkshopJobRefs(item.text) : []
                  const displayBubbleText = item.role === 'assistant' && stickerWorkshopJobRefs.length > 0
                    ? stripStickerWorkshopJobMarkers(item.text)
                    : item.text
                  return <>
                    {item.workroomReport !== undefined ? <ArkoWorkroomReportCardView
                      card={item.workroomReport}
                      accountScope={accountKey}
                      fullMessageText={item.text}
                      renderMarkdown={md => <div data-arkme-message-text-flow="true"><ArkmeMarkdownBody text={md} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 13.5, lineHeight: 1.62 }} /></div>}
                      onOpenTarget={(targetSessionId, targetTitle) => { openCloudWorkroomTarget(targetSessionId, targetTitle, true) }}
                      onOpenDesktopTarget={(runtimeRef, sessionRef, targetTitle, desktopName) => {
                        const clickAccountKey = accountKey
                        void resolveDesktopWorkroomReportTargetAsync(clickAccountKey, {
                          runtimeRef,
                          sessionRef,
                          title: targetTitle,
                          ...(desktopName === undefined ? {} : { desktopName }),
                        }).then(target => {
                          if (accountKeyRef.current !== clickAccountKey) return
                          openDesktopWorkroom(target)
                        })
                      }}
                    /> : item.delegatedFromMain !== undefined ? <ArkoDelegatedHandoffCardView
                      meta={item.delegatedFromMain}
                      onOpenOrigin={origin => { arkmeUi.showArkoOrigin(origin) }}
                    /> : (displayBubbleText.trim() !== '' || (item.contentBlocks?.length ?? 0) > 0 || item.status === 'error') && <div
                      className="arkme-timed-bubble"
                      data-arkme-bubble-role={item.role}
                      role="button"
                      tabIndex={messageActions.selecting ? -1 : 0}
                      aria-description={item.role === 'user' ? '查看提问详情' : '查看回复详情'}
                      ref={detailMessage?.id === item.id ? node => {
                        if (node !== null) detailTriggerRef.current = node
                      } : undefined}
                      aria-haspopup="dialog"
                      onClick={event => {
                        if (messageActions.selecting || event.defaultPrevented) return
                        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
                        if (event.target.closest('a,button,input,textarea,select,audio,video,[contenteditable],[role=link],[role=slider]')) return
                        if (window.getSelection()?.toString()) return
                        openMessageDetail(item.id, event.currentTarget)
                      }}
                      onKeyDown={event => {
                        if (messageActions.selecting || event.target !== event.currentTarget || event.repeat
                          || (event.key !== 'Enter' && event.key !== ' ')) return
                        event.preventDefault()
                        openMessageDetail(item.id, event.currentTarget)
                      }}
                      onContextMenu={event => { if (actionItem !== undefined) messageActions.openMenu(actionItem, event) }}
                      style={{
                      ...styles.bubble, cursor: messageActions.selecting ? undefined : 'pointer',
                      ...(item.role === 'user' ? styles.bubbleMe : styles.bubbleArko),
                      ...(item.status === 'error' ? styles.bubbleError : {}),
                    }}>
                      <ArkoMessageImages {...(item.contentBlocks === undefined ? {} : { blocks: item.contentBlocks })} />
                      {displayBubbleText !== '' && <ArkmeSelectableMessageText text={displayBubbleText} target={messageActions.selecting ? undefined : arkoMessageMarkTarget(item, markSourceRef)} style={{ minWidth: 0, maxWidth: '100%' }}>
                        {item.role === 'assistant' ? <div data-arkme-message-text-flow="true"><ArkmeMarkdownBody text={item.text} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 14, lineHeight: 1.62 }} /></div>
                          : <p data-arkme-plain-text style={styles.text}><ArkmeRichText text={displayBubbleText} linkLabelMode="raw" highlightMentions={false} /></p>}
                      </ArkmeSelectableMessageText>}
                      {item.createdAtMillis !== undefined && <ArkmeMessageTimestamp at={item.createdAtMillis} />}
                    </div>}
                    <ArkmeMessageStickerCards
                      launchRefs={stickerLaunchRefs}
                      workshopJobRefs={stickerWorkshopJobRefs}
                      keyPrefix={item.id}
                      onOpenDetail={openStickerPackDetail}
                    />
                  </>
                })()}
                {item.role === 'assistant' && (() => {
                  const previewKey = item.sessionId !== undefined && item.messageId !== undefined
                    ? `${String(item.sessionId)}:${String(item.messageId)}`
                    : undefined
                  const themePreview = previewKey ? appearanceSnap.previews[previewKey] : undefined
                  const pendingShot = previewKey ? screenshotActions[previewKey] : undefined
                  if (!themePreview && !pendingShot) return null
                  return <>
                    {themePreview && <ArkmeArkoThemePreviewCard
                      preview={themePreview}
                      onRetune={prompt => {
                        if (composerDraftKey) arkmeComposerDraftStore.setRichText(composerDraftKey, prompt, [])
                        setDestination('cloud')
                        requestAnimationFrame(() => { textareaRef.current?.focus() })
                      }}
                      onOpenSettingsEditor={theme => {
                        arkmeAppearanceThemeStore.stageCustomizeTheme(theme)
                        arkmeUi.openDshSettings('arkme-appearance')
                      }}
                      onShare={(theme, cardLayout) => {
                        setShareThemeTarget({ theme, ...(cardLayout ? { cardLayout } : {}) })
                      }}
                    />}
                    {pendingShot && previewKey && <div style={{ maxWidth: 440 }}>
                      <DesktopScreenshotConfirmCard
                        action={pendingShot}
                        currentPageId="desktop:arko:main"
                        currentPageTitle={displayName}
                        expectedUserId={profileUserId}
                        onResolved={() => {
                          setScreenshotActions(prev => {
                            if (!(previewKey in prev)) return prev
                            const next = { ...prev }
                            delete next[previewKey]
                            return next
                          })
                        }}
                      />
                    </div>}
                  </>
                })()}
              </div>
            </div>
          </li>}
        </Fragment>})}
      </WindowedTimelineRows></ul>}
      {homeMode && activeHomeWindow !== undefined && activeRun === undefined && !sending && activeDelegatedRunning && (
        <div
          data-arkme-home-delegated-live-status="true"
          role="status"
          style={{
            width: 'min(780px, 100%)',
            margin: '4px auto 12px',
            padding: '9px 13px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.elevated,
            fontSize: 12.5,
            color: colors.secondary,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span style={{ width: 8, height: 8, borderRadius: 999, background: '#5686fe', flex: 'none' }} aria-hidden />
          <span>{tr('正在本机「{v0}」上查看并处理，完成后将在此直接展示完整结果…', { v0: localDesktopName || tr('当前电脑') })}</span>
        </div>
      )}
      {homeMode && !isWebMode && desktopEngine.upright && !isDesktopDshEngineInstalled(desktopEngine) && !showHomeLocalEnginePanel
        && homePromptedNotInstalledEngine && (executionMode === 'auto' || executionMode === 'local') && (
        <div
          data-arkme-home-inline-engine-cta="true"
          style={{
            width: 'min(780px, 100%)',
            margin: '4px auto 12px',
            padding: '10px 14px',
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.border}`,
            background: arkmeTheme.elevated,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <span style={{ fontSize: 12.5, color: colors.secondary }}>
            {tr('开启本机引擎后，{v0} 即可在「自动」模式下直接读取与整理这台电脑上的本地文件夹。', { v0: displayName })}
          </span>
          <button
            type="button"
            data-arkme-feedback="primary"
            data-arkme-home-inline-engine-cta-btn="true"
            style={styles.homeModalActionBtn}
            onClick={() => { setHomeLocalSetupPromptOpen(true) }}
          >
            <span>{tr('开启本机引擎')}</span>
          </button>
        </div>
      )}
    </div>

    <ArkmeConversationBottomControl showBackToBottom={bottomVisibility.visible || (!homeMode && historyWindow !== undefined)}
      historical={!homeMode && historyWindow !== undefined} newMessageCount={0} onReturnToLatest={returnToLatest} />
    <RegionMarquee getStartArea={() => composerRef.current && composerInputBoundaryRef.current
      ? { element: composerRef.current, boundary: composerInputBoundaryRef.current } : undefined} viewportRef={bodyRef} scopeKey={messageSelectionScope}
      enabled={!homeMode && detailMessage === undefined && !loading && !clearing && !modelDialogOpen && !clearConfirmOpen && messageActions.canSelectMany}
      getItems={() => [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-arko-selection-key]') ?? [])].map(element => ({ key: element.dataset.arkoSelectionKey!, element }))}
      onCommit={messageActions.selectMany}
      style={{ border: `1px solid ${arkmeTheme.accent}`, background: `color-mix(in srgb, ${arkmeTheme.accent} 16%, transparent)` }}
    />
    </div>
    {!messageActions.selecting && detailMessage !== undefined && <ArkmeDetailShell
      returnFocusRef={detailTriggerRef}
      bodyRef={detailBodyRef}
      title={tr("消息详情")}
      label={tr("消息详情")}
      resizeLabel="调整消息详情宽度"
      onClose={() => { setDetailSelection(undefined) }}
      onPointerDownOutside={event => {
        const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement
        // Portalled selection tools and foreground overlays own their interaction.
        if (target?.closest('[data-arkme-text-selection-toolbar], [role="menu"], [aria-modal="true"], [data-arkme-image-preview-viewport]')) return
        setDetailSelection(undefined)
      }}
      style={{ top: 0 }}
      headerContent={<div style={styles.detailAuthor} data-arkme-detail-author>
        {detailMessage.role === 'user'
          ? <ArkmeUserAvatar {...(userProfile?.avatarRef === undefined ? {} : { avatarRef: userProfile.avatarRef })} size={40} label={tr("作者头像")} />
          : <ArkmeArkoAvatar size={40} />}
        <div style={styles.detailAuthorContent}>
          <div style={styles.detailName}>{detailMessage.role === 'user' ? tr("我") : displayName}</div>
          {detailMessage.createdAtMillis !== undefined && detailMessage.createdAtMillis > 0
            && Number.isFinite(detailMessage.createdAtMillis) && detailMessage.createdAtMillis < 8.64e15 && <div style={{ ...styles.detailMeta, marginTop: 4 }}>
              {formatArkmeDateTime(detailMessage.createdAtMillis, arkmeIntlLocale())}
            </div>}
        </div>
      </div>}
    >
      {detailMessage.sourceType !== undefined && <p style={styles.detailMeta}>{tr('来源')}：{detailMessage.sourceType === 1 ? tr('历史助手') : displayName}</p>}
      {detailMessage.orderAtMillis !== undefined && detailMessage.orderAtMillis !== detailMessage.createdAtMillis && <p style={styles.detailMeta}>{tr('日历定位时间')}：{formatArkmeDateTime(detailMessage.orderAtMillis, arkmeIntlLocale())}</p>}
      <ArkoMessageImages {...(detailMessage.contentBlocks === undefined ? {} : { blocks: detailMessage.contentBlocks })} />
      {(() => {
        const detailStickerLaunchRefs = detailMessage.role === 'assistant' ? extractStickerPackLaunchRefs(detailMessage.text) : []
        const detailWorkshopJobRefs = detailMessage.role === 'assistant' ? extractStickerWorkshopJobRefs(detailMessage.text) : []
        const detailDisplayText = detailMessage.role === 'assistant' && detailWorkshopJobRefs.length > 0
          ? stripStickerWorkshopJobMarkers(detailMessage.text)
          : detailMessage.text
        return <>
          {(detailDisplayText !== '' || detailWorkshopJobRefs.length === 0) && <ArkmeSelectableMessageText text={detailDisplayText} target={arkoMessageMarkTarget(detailMessage, markSourceRef)}>
            {detailMessage.role === 'assistant' ? <ArkmeMarkdownBody text={detailDisplayText === '' ? (detailMessage.status === 'sending' ? '等待回复' : '暂无消息内容') : detailMessage.text} highlightMentions={false} renderLink={stickerPackLinkRenderer} textStyle={{ fontSize: 14, lineHeight: 1.7 }} />
              : <p style={styles.detailText}><ArkmeRichText text={detailDisplayText} linkLabelMode="raw" highlightMentions={false} /></p>}
          </ArkmeSelectableMessageText>}
          <ArkmeMessageStickerCards
            launchRefs={detailStickerLaunchRefs}
            workshopJobRefs={detailWorkshopJobRefs}
            keyPrefix={`detail:${detailMessage.id}`}
            onOpenDetail={openStickerPackDetail}
          />
        </>
      })()}
      {!!detailMessage.createdRecordUids?.length && <section aria-label={tr('关联快记')}>
        <h4 style={styles.sender}>{tr('关联快记')}</h4>
        {detailMessage.createdRecordUids.map((uid, index) => <button type="button" key={uid} style={styles.retryButton} onClick={() => { void openLinkedRecord(uid) }}>{tr('查看关联快记')} {index + 1}</button>)}
      </section>}
      {detailMessage.role === 'assistant' && detailMessage.reasoning?.trim() && <section aria-label={tr("思考内容")}>
        <h4 style={styles.sender}>{tr("思考内容")}</h4>
        <p style={styles.text}>{detailMessage.reasoning}</p>
      </section>}
      {detailActivity !== undefined && <p role="status" style={styles.detailMeta}>
        {detailActivity}
      </p>}
    </ArkmeDetailShell>}

    {deletionRequest?.scope === deletionScope && <ArkoMessageDeletionDialog messageRefs={deletionRequest.refs} onClose={() => setDeletionRequest(undefined)} onFacts={items => {
      setLifecycle(current => { const next = new Map(current); for (const item of items) if (item.version >= (next.get(item.messageKey)?.version ?? 0)) next.set(item.messageKey, item); return next })
    }} />}
    {clearConfirmOpen && <div style={styles.backdrop} onMouseDown={event => {
      if (event.target === event.currentTarget) setClearConfirmOpen(false)
    }}>
      <section style={{ ...styles.dialog, width: 'min(420px, 100%)' }} role="dialog" aria-modal="true" aria-labelledby="arkme-arko-clear-title">
        <h3 id="arkme-arko-clear-title" style={styles.dialogTitle}>{tr("清除上下文")}</h3>
        <p style={styles.dialogContent}>{tr("将创建新的 {v0} 会话，已有聊天记录不会删除。", { v0: displayName })}</p>
        <div style={styles.dialogActions}>
          <button data-arkme-feedback="neutral" type="button" style={styles.dialogButton} onClick={() => { setClearConfirmOpen(false) }}>{tr("取消")}</button>
          <button data-arkme-feedback="primary" type="button" style={{ ...styles.dialogButton, ...styles.dialogPrimary }} onClick={() => { void clearContext() }}>{tr("确认")}</button>
        </div>
      </section>
    </div>}

    {composerElement}
    {linkedRecord !== undefined && (linkedRecord.value !== undefined
      ? <ArkmeTimelineDetailDrawer item={linkedRecord.value} canExtend={false} showOriginal={linkedOriginal} onToggleOriginal={() => setLinkedOriginal(value => !value)} onClose={closeLinkedRecord} />
      : <ArkmeDetailShell title={tr('快记详情')} label={tr('快记详情')} onClose={closeLinkedRecord}>
        <p role={linkedRecord.error ? 'alert' : 'status'}>{linkedRecord.error || tr('正在读取…')}</p>
        {linkedRecord.error && <button type="button" style={styles.retryButton} onClick={() => { void openLinkedRecord(linkedRecord.uid) }}>{tr('重试')}</button>}
      </ArkmeDetailShell>)}
    {messageActions.overlay}
  </>

  return <div ref={shellRef} data-arkme-arko-stage={surfaceStage} style={{ ...styles.shell, flexDirection: 'row', position: 'relative' }}>
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
    {messageMarks.layer}
    <ArkmeMessageTextSelectionToolbar key={accountKey ?? 'logged-out'} replySourceRef={markSourceRef} selfNote={{ sourceLabel: displayName || 'Arko', ...(accountKey ? { accountKey } : {}) }}
      markStorage="local" onUnderline={messageMarks.mark} getMarks={messageMarks.getMarks} onRemoveMark={messageMarks.remove} />
    <style>{`
      [data-arkme-arko-composer][data-arkme-home-inline-composer="true"] .ProseMirror {
        min-height: 22px;
        max-height: 132px;
        line-height: 22px;
        overflow-y: auto;
      }
      [data-arkme-arko-composer][data-arkme-home-inline-composer="true"] .ProseMirror p {
        margin: 0;
        line-height: 22px;
      }
      [data-arkme-arko-composer]:not([data-arkme-home-inline-composer="true"]) .ProseMirror {
        min-height: 24px;
        max-height: 168px;
        line-height: 22px;
        overflow-y: auto;
      }
      [data-arkme-arko-composer] [data-arkme-composer-editor-box] > span[aria-hidden] {
        top: 0; left: 0; right: 0; line-height: 22px;
      }
      [data-arko-located=true] .arkme-timed-bubble { outline: 2px solid ${arkmeTheme.accent}; outline-offset: 2px; }
    `}</style>
    {surfaceStage === 'home' ? <>
      <ArkoConversationHeader owned="arko-home-header" displayName={displayName} active="cloud" localOnline={effectiveLocalReady}
        showExecutionTabs={false} onSelectCloud={() => undefined} onSelectLocal={() => undefined} />
      <div style={styles.homeCanvas} data-arkme-arko-home-canvas="true">
        <div style={styles.homeColumn}>
          <ArkoHomeHero
            displayName={displayName}
            accountKey={accountKey}
            localReady={effectiveLocalReady}
            {...(localDesktopName ? { localDesktopName } : {})}
            onlineRemoteCount={onlineRemoteCount}
            onOpenDshEngine={switchToLocalDsh}
          />
          {!homeModalOpen && notice !== '' && <div style={styles.notice}>{notice}</div>}
          {!homeModalOpen && error !== '' && <div style={styles.error}>{error}</div>}
          <div
            data-arkme-home-composer-region
            style={{
              position: 'relative',
              height: 'auto',
              flex: 'none',
            }}
          >
            {showHomeTaskStrip && <div
              data-arkme-home-arko-task-strip="true"
              data-arkme-home-round-phase={homeRoundPhase}
              style={{ ...styles.homeTaskStripWrap, cursor: 'pointer' }}
              onClick={reopenHomeModalFromStrip}
            >
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-task-strip-reopen="true"
                style={styles.homeTaskStripMain}
                onClick={event => {
                  event.stopPropagation()
                  reopenHomeModalFromStrip()
                }}
              >
                <span style={{ ...styles.homeTaskStripDot, background: homeTaskStripMeta.color }} aria-hidden />
                <span style={styles.homeTaskStripTitle}>{homeTaskStripMeta.title}</span>
                {latestWindowPreview !== '' && <span style={styles.homeTaskStripSnippet}>{latestWindowPreview}</span>}
              </button>
              {homeTaskStripMeta.dismissible && <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-task-strip-dismiss="true"
                aria-label={tr('关闭对话动态提示')}
                style={styles.homeTaskStripDismiss}
                onClick={event => {
                  event.stopPropagation()
                  dismissHomeTaskStrip()
                }}
              >
                <X size={13} aria-hidden />
              </button>}
            </div>}
            {homeModalOpen
              ? <div data-arkme-home-composer-placeholder="true" aria-hidden style={styles.homeComposerPlaceholder} />
              : composerElement}
          </div>
          <ArkoHomeDeck
            displayName={displayName}
            latestEarlierMillis={latestEarlierMessage?.createdAtMillis}
            hasEarlier={hasEarlierHistory}
            activity={harnessActivity}
            {...(activeCloudWorkroomForDeck === undefined ? {} : { activeCloudWorkroom: activeCloudWorkroomForDeck })}
            onSelectSuggestion={handleSelectSuggestion}
            onOpenFullHistory={openFullMainFromHome}
            onOpenDshSession={openDshSession}
            onOpenCloudThread={conv => { openCloudWorkroomTarget(conv.sessionId, conv.title, false) }}
            onExploreCapabilities={trigger => { void send('你能帮我干什么', trigger, 'cloud', 'auto') }}
          />
        </div>
      </div>
      {homeModalOpen && <div
        data-arkme-home-arko-modal-backdrop="true"
        style={styles.homeModalBackdrop}
        onMouseDown={event => {
          if (event.target === event.currentTarget) closeHomeModal()
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={tr('{v0} 对话', { v0: displayName })}
          data-arkme-home-arko-modal="true"
          style={styles.homeModalDialog}
        >
          <header data-arkme-home-arko-modal-header="true" style={styles.homeModalHeader}>
            <div style={styles.homeModalHeaderLeft}>
              <ArkmeArkoAvatar size={28} />
              <h2 style={styles.headerTitle}>{displayName}</h2>
              {homeModalModeLabel !== undefined && <span style={styles.homeModalModeBadge}>{homeModalModeLabel}</span>}
              {homeRoundPhase === 'in_flight' && <span style={{ fontSize: 12, color: colors.secondary }}>{tr('正在处理…')}</span>}
            </div>
            <div style={styles.homeModalHeaderRight}>
              {unifiedWorkrooms.stripItems.length > 0 && workroomStripNode}
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-modal-open-full="true"
                style={styles.homeModalActionBtn}
                onClick={openFullMainFromHome}
              >
                <span>{tr('完整对话 ↗')}</span>
              </button>
              <button
                type="button"
                data-arkme-feedback="neutral"
                data-arkme-home-modal-close="true"
                aria-label={tr('关闭对话弹窗')}
                title={tr('关闭（Esc）')}
                style={styles.homeModalCloseBtn}
                onClick={closeHomeModal}
              >
                <X size={15} aria-hidden />
              </button>
            </div>
          </header>
          {conversationViewportNode}
        </section>
      </div>}
    </> : <>
    <ArkoConversationHeader displayName={displayName} active="cloud" localOnline={effectiveLocalReady}
      showExecutionTabs={false}
      onSelectCloud={() => undefined} onSelectLocal={switchToLocalDsh}
      actions={<>
      {workroomStripNode}
      <ArkmeArkoHistoryTools key={accountKey} accountScope={accountKey ?? ''} name={displayName} host={shellRef}
        detailOpen={detailMessage !== undefined || linkedRecord !== undefined}
        disabled={sendDisabled || messageActions.selecting} clearDisabled={messageActions.selecting || loading || interactionLocked || clearing || session === undefined}
        onClear={() => { cancelWindowRead(); setClearConfirmOpen(true) }} onCapabilities={trigger => { void send('你能帮我干什么', trigger) }}
        onOpenPanel={() => { cancelWindowRead(); closeLinkedRecord(); setDetailSelection(undefined); followTailRef.current = false }}
        getReadingDate={() => {
          const viewport = bodyRef.current, bounds = viewport?.getBoundingClientRect()
          const visible = bounds && Array.from(viewport!.querySelectorAll<HTMLElement>('[data-arko-at]')).find(node => node.getBoundingClientRect().bottom > bounds.top)
          return visible ? arkoHistoryDate(Number(visible.dataset.arkoOrderAt ?? visible.dataset.arkoAt)) || undefined : undefined
        }}
        onLocate={(window, item) => {
          cancelWindowRead()
          setDetailSelection(undefined); followTailRef.current = false
          setHistoryWindow(window); setLocationTarget(item.messageId)
        }} />
      </>}>
        {accountKey !== undefined && <ArkoTopCenterSessionDropdown
          displayName={displayName}
          currentTitle={tr('主对话')}
          activeHome={false}
          activeMain={true}
          activeThreadSessionId={undefined}
          cloudItems={unifiedWorkrooms.snapshot.cloudItems}
          loading={unifiedWorkrooms.snapshot.cloudLoading}
          hasMore={unifiedWorkrooms.snapshot.cloudHasMore}
          error={unifiedWorkrooms.snapshot.cloudError}
          actionError={unifiedWorkrooms.snapshot.actionError}
          navMode={arkoNavMode}
          onSelectHome={openHomeReset}
          onSelectMain={openFullMainFromHome}
          onCreateCloudThread={() => { void createCloudThreadSession() }}
          onOpenLocalWorkbench={!isWebMode ? switchToLocalDsh : undefined}
          onSelectCloudThread={conv => { openCloudWorkroomTarget(conv.sessionId, conv.title, false) }}
          onRenameCloudThread={async (id, nextTitle) => {
            const saved = await arkoWorkroomsStore.renameThread(id, nextTitle)
            if (saved) arkmeUi.updateArkoThreadTitle(id, saved)
          }}
          onDeleteCloudThread={async id => {
            const ok = await arkoWorkroomsStore.deleteThread(id)
            if (ok && uiView.arkoSplitWorkroom?.sessionId === id) arkmeUi.closeArkoSplitWorkroom()
          }}
          onLoadMore={() => { if (accountKey) void arkoWorkroomsStore.loadMore(accountKey) }}
          onRefresh={() => { if (accountKey) void arkoWorkroomsStore.refresh(accountKey) }}
          onSwitchToSidebar={openSidebarDirectory}
        />}
    </ArkoConversationHeader>
    <ArkmeWideConversation enabled scopeKey={messageSelectionScope} viewportRef={bodyRef} turns controlsHidden={messageActions.selecting}>
      {conversationViewportNode}
    </ArkmeWideConversation>
    </>}
    {shareThemeTarget !== undefined && <ArkmeThemeShareDialog
      theme={shareThemeTarget.theme}
      {...(shareThemeTarget.cardLayout ? { cardLayout: shareThemeTarget.cardLayout } : {})}
      onClose={() => { setShareThemeTarget(undefined) }}
    />}
    {stickerPackDetailTarget !== undefined && <ArkmeStickerDetailModal
      packId={stickerPackDetailTarget.packId}
      {...(stickerPackDetailTarget.packVersion === undefined ? {} : { packVersion: stickerPackDetailTarget.packVersion })}
      onClose={() => { setStickerPackDetailTarget(undefined) }}
      onLaunchWorkshop={context => {
        setStickerPackDetailTarget(undefined)
        arkmeStickerPackStore.openWorkshop(context)
      }}
    />}
    {modelAnchor !== null && <ArkoModelMenu
      anchor={modelAnchor} catalog={catalog} busy={selectingModel} error={modelError}
      onSelect={selectModel} onClose={closeModelMenu} onRefresh={refreshModelMenu}
    />}
    </div>
    {splitWorkroom !== undefined && <div
      data-arkme-owned="arko-split-pane"
      style={{
        width: 460,
        maxWidth: '46%',
        minWidth: 320,
        flex: 'none',
        height: '100%',
        minHeight: 0,
        borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <ArkmeArkoThreadPane
        key={`split:${splitWorkroom.sessionId}`}
        sessionId={splitWorkroom.sessionId}
        {...(splitWorkroom.title === undefined ? {} : { title: splitWorkroom.title })}
        embeddedSplit
        onCloseSplit={() => { arkmeUi.closeArkoSplitWorkroom() }}
        onExpandFull={() => { arkmeUi.showArkoThread(splitWorkroom.sessionId, splitWorkroom.title) }}
        onOpenRelatedThread={(nextId, nextTitle) => { arkmeUi.openArkoSplitWorkroom(nextId, nextTitle) }}
      />
    </div>}
  </div>
}
