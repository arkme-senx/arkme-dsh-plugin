import { useRef, type CSSProperties } from 'react'
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText'
import type {
  ArkmeMessageCopyLinkExtensionItem,
  ArkmeMessageCopyLinkResolveResult,
  ArkmeMessageCopyLinkSnapshotItem,
  ArkmeTimelineItem,
} from '../types.js'
import { recordingShareTitle } from '../recording-forward-presentation.js'
import { ArkmeComposerSendButton } from './ArkmeComposerSendButton.js'
import { DeepSeekLogoMark } from './ArkmeDshAgentInputMarker.js'
import { ArkmeRightPanelHeader } from './ArkmeRightPanelHeader.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { CopyLinkSnapshotContent } from './CopyLinkSnapshotContent.js'
import { RecordingFavoriteAction } from './RecordingFavoriteAction.js'
import { TeamRepresentationAvatar } from './TeamRepresentationBadge.js'
import { ArkmeSelectActionIcon } from './message-selection-presentation.js'
import { ARKME_CONVERSATION_HEADER_HEIGHT } from './arkme-layout.js'
import { arkmeDetailExtensionComposerStyles } from './detail-extension-composer-style.js'
import { arkmeDayKey, arkmeWallClockIso } from './display-time-zone.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeTheme } from './arkme-theme.js'
import { useResizableNoteDetail } from './use-resizable-note-detail.js'

export type ArkmeCopyLinkDetailState =
  | { sid: string; status: 'loading' }
  | { sid: string; status: 'ready'; detail: ArkmeMessageCopyLinkResolveResult }
  | { sid: string; status: 'error'; message: string }

function normalizedEpochMillis(value: number): number {
  return value > 0 && value < 100_000_000_000 ? value * 1000 : value
}

function forwardDateLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  const [year, month, day] = arkmeDayKey(millis).split('-').map(Number)
  return `${year}年${month}月${day}日`
}

function forwardShortTimeLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  const wall = arkmeWallClockIso(millis)
  return `${wall.slice(5, 7)}月${wall.slice(8, 10)}日 ${wall.slice(11, 16)}`
}

function forwardFullTimeLabel(value: number): string {
  const millis = normalizedEpochMillis(value)
  if (millis <= 0) return ''
  return arkmeWallClockIso(millis).slice(0, 19).replace('T', ' ')
}

function copyLinkDetailDateRange(items: readonly Pick<ArkmeMessageCopyLinkSnapshotItem, 'sendAtMillis'>[]): string {
  const timestamps = items.map(item => normalizedEpochMillis(item.sendAtMillis)).filter(value => value > 0)
  if (timestamps.length === 0) return ''
  const start = Math.min(...timestamps)
  const end = Math.max(...timestamps)
  const startText = forwardDateLabel(start)
  const endText = forwardDateLabel(end)
  return startText === endText ? startText : tr('{v0} 至 {v1}', { v0: startText, v1: endText })
}

function copyLinkSnapshotSenderName(item: ArkmeMessageCopyLinkSnapshotItem): string {
  const sender = item.senderDisplayName.trim()
  if (sender !== '') return sender
  return item.sourceKind === 'agent_message' ? 'Agent' : '未知用户'
}

function copyLinkSnapshotTimelineItem(item: ArkmeMessageCopyLinkSnapshotItem, index: number): ArkmeTimelineItem {
  const avatar = item.senderAvatarUrl?.trim() ?? ''
  return {
    itemUid: `copy-link:${String(index)}:${String(item.sendAtMillis)}`,
    senderName: copyLinkSnapshotSenderName(item),
    isMe: false,
    sendAtMillis: item.sendAtMillis,
    title: item.title,
    textContent: item.textContent,
    textFormat: item.textFormat ?? 'plain',
    status: 1,
    templateKind: item.templateKind,
    displayKind: item.displayKind,
    ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }),
    ...(item.mediaUnavailable ? { mediaUnavailable: true } : {}),
    ...(avatar !== '' && !/^(https?:|data:|blob:)/iu.test(avatar) ? { avatarRef: avatar } : {}),
  }
}

const styles: Record<string, CSSProperties> = {
  panel: {
    position: 'absolute', top: ARKME_CONVERSATION_HEADER_HEIGHT, right: 0, bottom: 0, zIndex: 10,
    minWidth: 0, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
    background: arkmeTheme.base, color: arkmeTheme.text, borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
    boxShadow: '-12px 0 28px rgba(29,32,40,.055)',
  },
  headerButton: {
    width: 40, height: 44, border: 0, padding: 0, borderRadius: 10, display: 'grid', placeItems: 'center',
    background: 'transparent', color: arkmeTheme.text, cursor: 'pointer',
  },
  body: {
    flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '18px 30px 8px', boxSizing: 'border-box',
    display: 'flex', flexDirection: 'column',
  },
  record: { display: 'grid', gridTemplateColumns: '46px minmax(0, 1fr)', alignItems: 'flex-start', gap: 14 },
  placeholderAvatar: {
    width: 46, height: 46, flex: 'none', borderRadius: 999, display: 'grid', placeItems: 'center',
    background: arkmeTheme.subtle, color: arkmeTheme.secondary, fontSize: 15, fontWeight: 600, overflow: 'hidden',
  },
  avatarImage: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' },
  recordMeta: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, paddingTop: 2 },
  recordSender: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: arkmeTheme.text, fontSize: 14, lineHeight: '20px', fontWeight: 600,
  },
  recordTime: { color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  recordContent: {
    gridColumn: '1 / 3', marginTop: 10, minWidth: 0, color: arkmeTheme.text, textAlign: 'left',
    fontSize: 17, lineHeight: '27px', wordBreak: 'break-word', overflowWrap: 'anywhere',
  },
  divider: { flex: 'none', height: 1, background: arkmeTheme.borderSoft, margin: '8px 0 14px' },
  extensionTitle: { margin: '0 0 14px', color: arkmeTheme.secondary, fontSize: 14, lineHeight: '20px' },
  extensionList: { display: 'flex', flexDirection: 'column' },
  extensionItem: {
    display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', gap: 10, alignItems: 'flex-start',
    padding: '10px 0 14px', marginBottom: 12, borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  extensionHead: { minWidth: 0, display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  extensionSender: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: arkmeTheme.text, fontSize: 12, lineHeight: '18px', fontWeight: 600,
  },
  extensionTime: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
  extensionContent: {
    marginTop: 4, minWidth: 0, color: arkmeTheme.text, fontSize: 14, lineHeight: '22px',
    wordBreak: 'break-word', overflowWrap: 'anywhere',
  },
  multiList: { display: 'flex', flexDirection: 'column', gap: 24 },
  multiRow: { display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', alignItems: 'flex-start', gap: 10 },
  multiContent: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 },
  footer: { flex: 'none', boxSizing: 'border-box', background: arkmeTheme.base },
  generatedAt: {
    minHeight: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '2px 16px', boxSizing: 'border-box', color: arkmeTheme.tertiary, textAlign: 'center', fontSize: 11, lineHeight: '16px',
  },
  inputArea: arkmeDetailExtensionComposerStyles.bar,
  inputBar: arkmeDetailExtensionComposerStyles.shell,
  inputIcon: {
    width: 18, height: 28, flex: 'none', alignSelf: 'flex-start',
    display: 'grid', placeItems: 'center', color: arkmeTheme.tertiary,
  },
  input: arkmeDetailExtensionComposerStyles.input,
  sendError: {
    margin: '8px 2px 0', color: arkmeTheme.danger, fontSize: 12, lineHeight: '16px',
  },
  status: {
    flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', padding: 28,
    color: arkmeTheme.secondary, fontSize: 13, lineHeight: '20px', textAlign: 'center',
  },
  error: { display: 'inline-flex', alignItems: 'center', gap: 10 },
  retry: { border: 0, padding: 0, background: 'transparent', color: arkmeTheme.info, cursor: 'pointer', font: 'inherit' },
  contentLabel: { margin: '6px 0 0', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '18px' },
}

function CopyLinkRecordAvatar({ item, size = 46 }: { item: ArkmeMessageCopyLinkSnapshotItem; size?: number }) {
  const name = copyLinkSnapshotSenderName(item)
  const avatar = item.senderAvatarUrl?.trim() ?? ''
  const sizedStyle = { ...styles.placeholderAvatar, width: size, height: size }
  if (item.sourceKind === 'dsh_native') {
    return <span role="img" aria-label="DeepSeek Harness 头像" style={sizedStyle}><DeepSeekLogoMark style={{ width: size, height: size, color: arkmeTheme.accent, opacity: 1 }} /></span>
  }
  if (/^(https?:|data:|blob:)/iu.test(avatar)) {
    return <span style={sizedStyle} aria-hidden><img src={avatar} alt="" draggable={false} style={styles.avatarImage} /></span>
  }
  if (avatar !== '') {
    return <ArkmeUserAvatar avatarRef={avatar} size={size} label={tr('分享快记头像')} />
  }
  return <span style={sizedStyle} aria-hidden>{[...name][0] ?? '?'}</span>
}

export function CopyLinkDetailDrawer({
  state,
  onClose,
  onRetry,
  onShare,
  draft,
  onDraftChange,
  onSendDraft,
  sendBusy,
  sendDisabled,
  sendError,
  shareWebsite,
}: {
  state: ArkmeCopyLinkDetailState
  onClose: () => void
  onRetry: () => void
  onShare: () => void
  draft: string
  onDraftChange: (value: string) => void
  onSendDraft: () => void
  sendBusy: boolean
  sendDisabled: boolean
  sendError: string
  shareWebsite: string
}) {
  useArkmeLocale()
  const panelRef = useRef<HTMLElement>(null)
  const resize = useResizableNoteDetail(panelRef)
  const detail = state.status === 'ready' ? state.detail : undefined
  const recording = detail?.items.length === 1 ? detail.items[0] : undefined
  const segments = recording?.structuredContent?.longRecordingSegments
  const title = recording && segments?.length
    ? recordingShareTitle(recording.senderDisplayName, segments.length)
    : detail?.displayTitle.trim() || '快记详情'
  const subtitle = detail === undefined ? '' : copyLinkDetailDateRange(detail.items)
  const generatedAt = detail === undefined ? '' : forwardFullTimeLabel(detail.generatedAtMillis)
  const shareDisabled = state.status !== 'ready'
  const renderSingleRecord = (item: ArkmeMessageCopyLinkSnapshotItem) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, 0)
    return <div style={styles.record}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} /></TeamRepresentationAvatar>
      <div style={styles.recordMeta}>
        <span style={styles.recordSender}>{copyLinkSnapshotSenderName(item)}</span>
        {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.recordTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
      </div>
      <div style={styles.recordContent}>
        <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
      </div>
    </div>
  }
  const renderMultiRecord = (item: ArkmeMessageCopyLinkSnapshotItem, index: number) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, index)
    return <div key={`${String(index)}:${String(item.sendAtMillis)}:${copyLinkSnapshotSenderName(item)}`} style={styles.multiRow}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} size={36} /></TeamRepresentationAvatar>
      <div style={styles.multiContent}>
        <span style={styles.recordSender}>{copyLinkSnapshotSenderName(item)}</span>
        {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.recordTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
        <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
        {item.mediaItems.length > 0 && <p style={styles.contentLabel}>
          {item.mediaItems.map(media => media.fileName.trim()).filter(value => value !== '').slice(0, 2).join('、')}
        </p>}
      </div>
    </div>
  }
  const renderExtensionItem = (item: ArkmeMessageCopyLinkExtensionItem) => {
    const snapshot = copyLinkSnapshotTimelineItem(item, 0)
    return <div key={item.recordUid} style={styles.extensionItem}>
      <TeamRepresentationAvatar value={item.representation}><CopyLinkRecordAvatar item={item} size={36} /></TeamRepresentationAvatar>
      <div style={{ minWidth: 0 }}>
        <div style={styles.extensionHead}>
          <span style={styles.extensionSender}>{copyLinkSnapshotSenderName(item)}</span>
          {forwardShortTimeLabel(item.sendAtMillis) !== '' && <span style={styles.extensionTime}>{forwardShortTimeLabel(item.sendAtMillis)}</span>}
        </div>
        <div style={styles.extensionContent}>
          <CopyLinkSnapshotContent item={item} snapshot={snapshot} shareWebsite={shareWebsite} />
        </div>
      </div>
    </div>
  }
  const extensionItems = detail?.recordContext?.extensions ?? []
  const extensionCount = Math.max(detail?.recordContext?.extensionCount ?? 0, extensionItems.length)
  const showExtensions = extensionCount > 0 || extensionItems.length > 0
  return <aside ref={panelRef} style={{ ...styles.panel, ...resize.style }} aria-label={tr('快记分享链接详情')} data-arkme-copy-link-detail="true">
    {resize.handle}
    <ArkmeRightPanelHeader title={title} subtitle={subtitle} onClose={onClose}
      actions={<button data-arkme-feedback="neutral" type="button" className="arkme-right-panel-header-button"
        style={{ ...styles.headerButton, width: 30, height: 30, marginTop: -3, opacity: shareDisabled ? .38 : 1, cursor: shareDisabled ? 'default' : 'pointer' }}
        disabled={shareDisabled} aria-label={tr('分享快记链接')} onClick={onShare}><ArkmeSelectActionIcon kind="forward" size={22} /></button>} />
    {segments?.length && state.status === 'ready' ? <RecordingFavoriteAction sid={state.sid} /> : null}
    {state.status === 'loading' && <div role="status" style={styles.status}>{tr('正在加载链接内容...')}</div>}
    {state.status === 'error' && <div role="alert" style={styles.status}>
      <div style={styles.error}>
        <span>{state.message}</span>
        <button data-arkme-feedback="neutral" type="button" style={styles.retry} onClick={onRetry}>{tr('重试')}</button>
      </div>
    </div>}
    {detail !== undefined && <div style={styles.body}>
      {detail.items.length === 1
        ? renderSingleRecord(detail.items[0]!)
        : <div style={styles.multiList}>{detail.items.map(renderMultiRecord)}</div>}
      <div style={styles.divider} aria-hidden />
      {showExtensions && <>
        <div style={styles.extensionTitle}>{tr('共')}{extensionCount}{tr('条延展')}</div>
        {extensionItems.length > 0 && <div style={styles.extensionList}>{extensionItems.map(renderExtensionItem)}</div>}
      </>}
    </div>}
    {detail !== undefined && <footer style={styles.footer}>
      {generatedAt !== '' && <div style={styles.generatedAt}>{tr('此链接生成时间：')}{generatedAt}</div>}
      <div className="arkme-detail-extension-input-bar" style={styles.inputArea}>
        <div className="arkme-detail-extension-input-shell" style={styles.inputBar}>
          <span aria-hidden style={styles.inputIcon}><FileTextIcon size={18} /></span>
          <textarea
            style={styles.input}
            value={draft}
            placeholder={tr('记录此刻想法...')}
            aria-label={tr('记录此刻想法')}
            disabled={sendBusy}
            rows={1}
            maxLength={20000}
            onChange={event => { onDraftChange(event.target.value) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (!sendDisabled) onSendDraft()
              }
            }}
          />
          <ArkmeComposerSendButton
            ariaLabel={sendBusy ? tr('发送中') : tr('发送延展')}
            disabled={sendDisabled}
            onClick={onSendDraft}
          />
        </div>
        {sendError !== '' && <div role="alert" style={styles.sendError}>{sendError}</div>}
      </div>
    </footer>}
  </aside>
}
