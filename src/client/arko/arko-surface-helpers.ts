// PARITY_SPEC: docs/feature-parity/host-error-and-arko-model-catalog.md (跨端对齐必读：Host 边界异常归一化、脱敏日志、Arko 模型目录 1024 护栏与来源作用域错误横幅)
import type { CSSProperties } from 'react'
import type { ArkmeArkoPendingTurn } from '../arko-pending-turn-store.js'
import { serializeArkmeComposerDraft, type ArkmeComposerDraftSnapshot } from '../composer-draft-store.js'
import { arkmeTheme } from '../arkme-theme.js'
import { arkmeConversationComposerLayout } from '../conversation-composer-presentation.js'
import { arkmeConversationMessageLayout } from '../conversation-message-presentation.js'
import { ArkmeClientError } from '../api.js'
import { ArkmeRequestQueueOverflowError, ArkmeStaleRequestError } from '../../request-coordinator.js'
import { tr } from '../locale.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoHistoryItem,
  ArkmeArkoModelCatalog,
} from '../../types.js'
import { isArkoSurfaceRunActive } from './arko-polling.js'

export type ArkoMessageRole = 'user' | 'assistant' | 'divider'
export type ArkoMessageStatus = 'sending' | 'done' | 'error'
export const arkoQuestionMaxLength = 60 * 1024

export type ArkoMessage = import('../../arko-timeline-contract.js').ArkoTimelineMessage

export interface ArkoContinuationTarget {
  assistantMsgId: number
  runUid: string
}

export interface ActiveArkoRun extends ArkoContinuationTarget {
  sessionId: number
}

export const ACTIVE_RUN_STATUSES = new Set(['accepted', 'queued', 'running', 'stream_timeout', 'waiting_tool'])

export const arkoSurfaceColors = {
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  border: arkmeTheme.border,
  active: arkmeTheme.accentSoft,
  accent: arkmeTheme.accent,
  danger: arkmeTheme.danger,
}
const colors = arkoSurfaceColors

export const arkoSurfaceStyles: Record<string, CSSProperties> = {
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


export type ArkoSurfaceErrorSource =
  | 'session'
  | 'pending-read'
  | 'pending-discard'
  | 'model-catalog'
  | 'send'
  | 'clear-context'
  | 'thread-create'
  | 'remote-handoff'
  | 'local-handoff'
  | 'cancel'
  | 'other'

const SILENT_ARKO_SURFACE_ERROR_CODES = new Set([
  'arkme-stale-request',
  'read-account-changed',
  'arko-account-changed',
  'social-account-changed',
  'team-account-changed',
])

const NETWORK_TYPE_ERROR_RE = /(fetch|network|load failed|connection|socket|econn|etimedout|offline)/i

function isBrowserQueueOverflowError(error: unknown): boolean {
  return error instanceof ArkmeRequestQueueOverflowError
    || (error instanceof Error && error.name === 'ArkmeRequestQueueOverflowError')
}

function isBrowserStaleRequestError(error: unknown): boolean {
  return error instanceof ArkmeStaleRequestError
    || (error instanceof Error && error.name === 'ArkmeStaleRequestError')
}

function isBrowserAbortError(error: unknown): boolean {
  return (error instanceof Error && error.name === 'AbortError')
    || (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError')
}

function isBrowserTimeoutError(error: unknown): boolean {
  return (error instanceof Error && error.name === 'TimeoutError')
    || (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'TimeoutError')
}

function isBrowserNetworkTypeError(error: unknown): boolean {
  return error instanceof TypeError && NETWORK_TYPE_ERROR_RE.test(error.message)
}

export function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  if (isBrowserQueueOverflowError(error)) return tr('当前请求较多，请稍后重试')
  if (isBrowserNetworkTypeError(error)) return tr('网络连接失败，请稍后重试')
  if (isBrowserAbortError(error)) return tr('请求已取消，请重试')
  return error instanceof Error ? error.message : String(error)
}

export function isSilentArkoSurfaceError(error: unknown): boolean {
  if (isBrowserStaleRequestError(error)) return true
  return error instanceof ArkmeClientError && SILENT_ARKO_SURFACE_ERROR_CODES.has(error.body.code)
}

export function isRetryableArkoSurfaceError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) return error.body.retryable === true
  return isBrowserQueueOverflowError(error)
    || isBrowserNetworkTypeError(error)
    || isBrowserAbortError(error)
    || isBrowserTimeoutError(error)
}

export function formatArkoSurfaceError(source: ArkoSurfaceErrorSource, error: unknown): string {
  const detail = errorMessage(error).trim()
  if (detail === '') return ''
  switch (source) {
    case 'session':
      return tr('恢复 Arko 会话失败：{v0}', { v0: detail })
    case 'pending-read':
      return tr('读取待发送消息失败：{v0}', { v0: detail })
    case 'pending-discard':
      return tr('放弃待发送消息失败：{v0}', { v0: detail })
    case 'model-catalog':
      return tr('加载模型目录失败：{v0}', { v0: detail })
    case 'send':
      return tr('发送消息失败：{v0}', { v0: detail })
    case 'clear-context':
      return tr('新建 Arko 对话失败：{v0}', { v0: detail })
    case 'thread-create':
      return tr('创建分支对话失败：{v0}', { v0: detail })
    case 'remote-handoff':
      return tr('向远程电脑派发任务失败：{v0}', { v0: detail })
    case 'local-handoff':
      return tr('向本机电脑派发任务失败：{v0}', { v0: detail })
    case 'cancel':
      return tr('停止 Arko 任务失败：{v0}', { v0: detail })
    default:
      return detail
  }
}

export function isExpiredArkoCursorError(error: unknown): boolean {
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

export function isActiveRunStatus(status: string | undefined): boolean {
  return isArkoSurfaceRunActive(status)
}

export function isActivityPlaceholderText(value: string): boolean {
  return /^(正在)?(思考|处理)(中)?[.。…]*$/.test(value.trim())
}

export function isActiveHistoryRun(item: ArkmeArkoHistoryItem): boolean {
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

export function historyMessage(item: ArkmeArkoHistoryItem): ArkoMessage {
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

export function sortArkoMessages(messages: ArkoMessage[]): ArkoMessage[] {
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

export function resultText(result: ArkmeArkoAskResult): string {
  if (result.text.trim() !== '') return result.text.trim()
  if (result.errorMessage?.trim()) return result.errorMessage.trim()
  if (isActiveRunStatus(result.run?.status ?? result.status)) return ''
  return '任务已处理。'
}

export function latestContinuation(messages: ArkoMessage[], sessionId: number | undefined): ArkoContinuationTarget | undefined {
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

export function selectedModelName(catalog: ArkmeArkoModelCatalog | undefined): string {
  if (catalog?.selectionSource === 'unavailable') return '原模型已下线，请重新选择'
  return catalog?.options.find(option => option.routeKey === catalog.effectiveRouteKey)?.displayName ?? '模型目录暂不可用'
}

export function isImageTurnDraft(draft: ArkmeComposerDraftSnapshot, turn: ArkmeArkoPendingTurn): boolean {
  const images = turn.images
  if (images !== undefined && images.length > 0) {
    return serializeArkmeComposerDraft(draft).text.trim() === turn.text
      && draft.attachments.length === images.length
      && draft.attachments.every((attachment, index) => attachment.localFile?.fileRef === images[index]!.fileRef)
  }
  const inputFile = turn.inputFile
  if (inputFile !== undefined) {
    return serializeArkmeComposerDraft(draft).text.trim() === turn.text
      && draft.attachments.length === 1
      && draft.attachments[0]?.localFile?.fileRef === inputFile.fileRef
  }
  return false
}
