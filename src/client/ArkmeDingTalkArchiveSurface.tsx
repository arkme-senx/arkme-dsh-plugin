// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  dingTalkImageMimeTypeForName,
  type ArkmeDingTalkArchiveAttachment,
  type ArkmeDingTalkArchiveChat,
  type ArkmeDingTalkArchiveDownloadChunkResult,
  type ArkmeDingTalkArchiveMessage,
  type ArkmeDingTalkArchivePage,
  type ArkmeDingTalkArchiveTarget,
} from '../dingtalk-archive-contract.js'
import type { ArkmeContentBlock } from '../types.js'
import { callArkme } from './api.js'
import { renderAdmittedMediaImage } from './admitted-media-image.js'
import {
  ArkmeMediaPreview,
  arkmeContentMediaUrl,
  openSessionAttachmentPreview,
} from './ArkmeRichContent.js'
import { closeAttachmentPreviewSource } from './attachment-preview-window.js'
import type { ArkmeMediaAccess } from './media-access.js'
import {
  dingTalkArchiveDirectoryStore,
  useDingTalkArchiveDirectory,
  useDingTalkArchiveSummary,
} from './dingtalk-archive-store.js'

const CHUNK_SIZE = 512 * 1024
const MAX_IN_MEMORY_DOWNLOAD = 128 * 1024 * 1024
const TIME_DIVIDER_GAP_MS = 30 * 60 * 1000

const TYPE_LABELS: Record<string, string> = {
  image: '图片',
  video: '视频',
  audio: '语音',
  file: '文件',
  chatRecord: '合并转发',
  redPacket: '红包',
  reply: '回复',
  link: '链接',
  oaNotification: '办公通知',
  interactiveCard: '互动卡片',
  dingReminder: 'DING 提醒',
  location: '位置',
  voiceCall: '通话',
  markdown: 'Markdown',
  richText: '富文本',
}

const AVATAR_PALETTE = [
  '#2f80ed',
  '#0ea5a4',
  '#10b981',
  '#6366f1',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#0284c7',
] as const

const dayFormatter = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const shortMonthDayFormatter = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
const clockFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${formatCount(bytes)} B`
  const i = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** i).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`
}

function formatClock(ts: number): string {
  return ts > 0 ? clockFormatter.format(ts) : ''
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function formatDividerTime(ts: number): string {
  if (ts <= 0) return ''
  const date = new Date(ts)
  const now = new Date()
  const clock = clockFormatter.format(date)
  if (sameCalendarDay(date, now)) return clock
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameCalendarDay(date, yesterday)) return `昨天 ${clock}`
  if (date.getFullYear() === now.getFullYear()) return `${shortMonthDayFormatter.format(date)} ${clock}`
  return `${dayFormatter.format(date)} ${clock}`
}

function avatarColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]!
}

function avatarInitial(name: string, fallback = '聊'): string {
  const trimmed = name.trim()
  if (!trimmed) return fallback
  const first = Array.from(trimmed)[0]
  return (first || fallback).toUpperCase()
}

function messageKey(msg: Pick<ArkmeDingTalkArchiveMessage, 'scope' | 'cid' | 'mid'>): string {
  return `${msg.scope}/${msg.cid}/${msg.mid}`
}

function safeErrorText(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.trim().slice(0, 160)
  }
  return '加载失败，请稍后重试'
}

function isStaleError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : ''
  return code === 'dingtalk-archive-stale'
    || (error instanceof Error && (error.message.includes('从头刷新') || error.message.includes('已变化')))
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function sha256Hex(buffer: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer as unknown as BufferSource)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

function sanitizeFilename(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 180) || '钉钉附件'
}

function dingTalkMediaUrl(mediaRef: string): string {
  return arkmeContentMediaUrl({
    kind: 'image',
    mediaRef,
    fileName: 'dingtalk-image',
    mimeType: 'image/jpeg',
    size: 0,
    sortOrder: 0,
  })
}

function makeDingTalkImageBlock(
  msg: Pick<ArkmeDingTalkArchiveMessage, 'scope' | 'cid' | 'mid'>,
  att: ArkmeDingTalkArchiveAttachment,
  index: number,
  sortOrder: number,
): ArkmeContentBlock {
  const mediaRef = att.previewMediaRef ?? ''
  return {
    kind: 'image',
    mediaRef,
    originalRef: mediaRef,
    fileName: sanitizeFilename(att.name || '钉钉图片'),
    mimeType: dingTalkImageMimeTypeForName(att.name) ?? 'image/jpeg',
    size: att.size,
    sortOrder,
    attachmentUid: `${msg.scope}:${msg.cid}:${msg.mid}:${att.sha256}:${String(index)}`,
  }
}

/**
 * Infer a direct-chat self senderKey when two distinct senderKeys exist in a direct chat
 * and one matches the peer's chat title while the other differs.
 */
export function inferDirectSelfSenderKey(
  chat: Pick<ArkmeDingTalkArchiveChat, 'scope' | 'cid' | 'kind' | 'chat'> | undefined,
  items: readonly ArkmeDingTalkArchiveMessage[],
): string | undefined {
  if (!chat || chat.kind !== 'direct') return undefined
  const title = chat.chat.trim()
  if (!title) return undefined
  const byKey = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.scope !== chat.scope || item.cid !== chat.cid || !item.senderKey) continue
    if (!byKey.has(item.senderKey)) byKey.set(item.senderKey, new Set())
    if (item.sender.trim()) byKey.get(item.senderKey)!.add(item.sender.trim())
  }
  if (byKey.size !== 2) return undefined
  const entries = Array.from(byKey.entries())
  const peerMatches = entries.filter(([, names]) => names.has(title))
  if (peerMatches.length !== 1) return undefined
  const selfEntry = entries.find(([key, names]) => key !== peerMatches[0]![0] && names.size > 0)
  return selfEntry?.[0]
}

function AvatarCircle({
  label,
  seed,
  size,
  group = false,
}: {
  label: string
  seed: string
  size: number
  group?: boolean
}) {
  const bg = group ? '#0ea5a4' : avatarColor(seed)
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: group ? Math.round(size * 0.28) : 999,
        background: bg,
        color: '#ffffff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: Math.round(size * 0.42),
        fontWeight: 600,
        flexShrink: 0,
        userSelect: 'none',
        letterSpacing: 0,
      }}
    >
      {avatarInitial(label, group ? '群' : '聊')}
    </span>
  )
}

function AttachmentFileCard({ item, isSelf }: { item: ArkmeDingTalkArchiveAttachment; isSelf: boolean }) {
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef<AbortController | undefined>(undefined)

  useEffect(() => () => { controllerRef.current?.abort() }, [])

  const handleDownload = async () => {
    if (!item.available || downloading) return
    if (item.size > MAX_IN_MEMORY_DOWNLOAD) {
      setError('超过 128 MiB 的大文件请前往 Web 端（app.jotmo.cc/import）流式保存。')
      return
    }
    const controller = new AbortController()
    controllerRef.current = controller
    setError('')
    setDownloading(true)
    try {
      const chunks: Uint8Array[] = []
      let offset = 0
      while (offset < item.size) {
        const res = await callArkme<ArkmeDingTalkArchiveDownloadChunkResult>(
          'dingtalk.archive.download-chunk',
          { sha256: item.sha256, offset },
          controller.signal,
        )
        if (controller.signal.aborted) return
        const expectedNext = Math.min(offset + CHUNK_SIZE, item.size)
        if (res.offset !== expectedNext) throw new Error('附件数据不完整，未保存')
        const block = decodeBase64(res.data)
        if (block.length !== res.offset - offset) throw new Error('附件字节数不符，未保存')
        chunks.push(block)
        offset = res.offset
      }
      const merged = new Uint8Array(item.size)
      let pos = 0
      for (const chunk of chunks) {
        merged.set(chunk, pos)
        pos += chunk.length
      }
      const actual = await sha256Hex(merged)
      if (controller.signal.aborted) return
      if (actual !== item.sha256) throw new Error('附件校验失败，未保存')
      const blob = new Blob([merged])
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = sanitizeFilename(item.name)
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (caught) {
      if (!controller.signal.aborted) setError(safeErrorText(caught))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div
      data-arkme-dingtalk-attachment={item.sha256 || item.name}
      style={{
        marginTop: 8,
        padding: '9px 11px',
        borderRadius: 10,
        border: isSelf
          ? '1px solid rgba(15, 23, 42, 0.10)'
          : '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.09))',
        background: isSelf
          ? 'rgba(255, 255, 255, 0.72)'
          : 'var(--arkme-surface-subtle, rgba(15, 23, 42, 0.03))',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 210,
        maxWidth: 320,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            📎 {item.name || '附件'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--arkme-text-secondary, #64748b)', marginTop: 2 }}>
            {item.size > 0 ? formatSize(item.size) : '原件信息'}
            {item.reason ? ` · ${item.reason}` : ''}
          </div>
        </div>
        {item.available ? (
          <button
            type="button"
            disabled={downloading}
            onClick={() => { void handleDownload() }}
            style={{
              padding: '4px 10px',
              borderRadius: 6,
              border: '1px solid rgba(22, 132, 252, 0.35)',
              background: 'rgba(22, 132, 252, 0.10)',
              color: '#1684fc',
              fontSize: 11.5,
              fontWeight: 500,
              cursor: downloading ? 'wait' : 'pointer',
              flexShrink: 0,
            }}
          >
            {downloading ? '下载中…' : '下载原件'}
          </button>
        ) : (
          <span
            style={{
              fontSize: 11,
              color: item.pending ? '#b45309' : 'var(--arkme-text-secondary, #64748b)',
              flexShrink: 0,
            }}
          >
            {item.pending ? '待核验' : '不可下载'}
          </span>
        )}
      </div>
      {error !== '' && (
        <div style={{ fontSize: 11, color: '#dc2626' }}>{error}</div>
      )}
    </div>
  )
}

function DingTalkInlineImage({
  item,
  block,
  isSelf,
  onOpenPreview,
}: {
  item: ArkmeDingTalkArchiveAttachment
  block: ArkmeContentBlock
  isSelf: boolean
  onOpenPreview: (block: ArkmeContentBlock, imageEl?: HTMLImageElement) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined')
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setLoaded(false)
    setFailed(false)
  }, [block.mediaRef])

  useEffect(() => {
    if (inView || typeof IntersectionObserver === 'undefined') return
    const node = containerRef.current
    if (!node) {
      setInView(true)
      return
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [inView])

  if (failed || !block.mediaRef) {
    return <AttachmentFileCard item={item} isSelf={isSelf} />
  }

  const src = dingTalkMediaUrl(block.mediaRef)

  return (
    <div
      ref={containerRef}
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-image-preview={item.sha256}
      style={{ marginTop: 6 }}
    >
      <button
        type="button"
        aria-label={`预览图片 ${sanitizeFilename(item.name)}`}
        onClick={() => onOpenPreview(block, imageRef.current ?? undefined)}
        style={{
          display: 'block',
          padding: 0,
          border: '1px solid rgba(15, 23, 42, 0.08)',
          borderRadius: 10,
          overflow: 'hidden',
          background: 'rgba(15, 23, 42, 0.04)',
          cursor: 'zoom-in',
          minWidth: loaded ? undefined : 140,
          minHeight: loaded ? undefined : 110,
          maxWidth: 260,
        }}
      >
        {inView ? (
          renderAdmittedMediaImage({
            eagerVisibility: true,
            ref: imageRef,
            src,
            alt: sanitizeFilename(item.name),
            loading: 'lazy',
            decoding: 'async',
            onLoad: () => setLoaded(true),
            onError: () => setFailed(true),
            style: {
              display: 'block',
              maxWidth: 260,
              maxHeight: 260,
              width: 'auto',
              height: 'auto',
              objectFit: 'contain',
              opacity: loaded ? 1 : 0.01,
              transition: 'opacity 140ms ease',
            },
          })
        ) : (
          <span
            style={{
              display: 'grid',
              placeItems: 'center',
              width: 160,
              height: 110,
              fontSize: 11.5,
              color: 'var(--arkme-text-secondary, #64748b)',
            }}
          >
            图片加载中…
          </span>
        )}
      </button>
    </div>
  )
}

function ChatBubbleRow({
  item,
  isSelf,
  showSender,
  highlighted,
  showContextAction,
  imageBlocksByKey,
  onOpenImagePreview,
  onJumpContext,
}: {
  item: ArkmeDingTalkArchiveMessage
  isSelf: boolean
  showSender: boolean
  highlighted: boolean
  showContextAction: boolean
  imageBlocksByKey: ReadonlyMap<string, ArkmeContentBlock>
  onOpenImagePreview: (block: ArkmeContentBlock, imageEl?: HTMLImageElement) => void
  onJumpContext: (target: { scope: string; cid: string; around: string; chatName: string; kind: ArkmeDingTalkArchiveMessage['kind'] }) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const longText = item.text.length > 800 && !expanded
  const displayText = longText ? `${item.text.slice(0, 800)}…` : item.text
  const typeLabel = TYPE_LABELS[item.typ] || '消息'
  const senderLabel = item.sender || '未知发言人'
  const hasPreviewableImage = item.attachments.some((att, idx) =>
    Boolean(att.previewMediaRef && imageBlocksByKey.has(`${item.scope}:${item.cid}:${item.mid}:${att.sha256}:${String(idx)}`)),
  )

  return (
    <div
      data-arkme-dingtalk-message={item.mid}
      data-arkme-dingtalk-bubble-side={isSelf ? 'self' : 'other'}
      style={{
        display: 'flex',
        justifyContent: isSelf ? 'flex-end' : 'flex-start',
        marginBottom: 14,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: isSelf ? 'row-reverse' : 'row',
          alignItems: 'flex-start',
          gap: 10,
          maxWidth: '78%',
        }}
      >
        <AvatarCircle
          label={isSelf ? '我' : senderLabel}
          seed={item.senderKey || senderLabel}
          size={34}
        />
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: isSelf ? 'flex-end' : 'flex-start',
            minWidth: 0,
          }}
        >
          {showSender && !isSelf && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
              <span style={{ fontWeight: 500 }}>{senderLabel}</span>
              {!item.senderKey && item.sender !== '' && <span style={{ fontSize: 10.5, opacity: 0.75 }}>身份待核</span>}
            </div>
          )}
          <div
            style={{
              padding: '9px 13px',
              borderRadius: isSelf ? '16px 5px 16px 16px' : '5px 16px 16px 16px',
              background: highlighted
                ? 'rgba(59, 130, 246, 0.14)'
                : isSelf
                  ? 'var(--arkme-chat-self-bubble, #dff5e3)'
                  : 'var(--arkme-chat-other-bubble, #ffffff)',
              border: highlighted
                ? '1px solid #3b82f6'
                : isSelf
                  ? '1px solid rgba(32, 198, 106, 0.16)'
                  : '1px solid rgba(15, 23, 42, 0.06)',
              boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)',
              color: 'var(--arkme-text-primary, #0f172a)',
              maxWidth: '100%',
              wordBreak: 'break-word',
            }}
          >
            {item.text !== '' ? (
              <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6, fontSize: 13.5, overflowWrap: 'anywhere' }}>
                {displayText}
                {longText && (
                  <button
                    type="button"
                    onClick={() => setExpanded(true)}
                    style={{ marginLeft: 6, border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 12 }}
                  >
                    展开全文
                  </button>
                )}
              </div>
            ) : !hasPreviewableImage ? (
              <div style={{ fontSize: 13, color: 'var(--arkme-text-secondary, #64748b)' }}>
                [{typeLabel}]{item.display === 'placeholder' ? ' 仅保留消息类型' : ''}
              </div>
            ) : null}

            {item.attachments.map((att, index) => {
              const blockKey = `${item.scope}:${item.cid}:${item.mid}:${att.sha256}:${String(index)}`
              const imageBlock = imageBlocksByKey.get(blockKey)
              if (imageBlock !== undefined) {
                return (
                  <DingTalkInlineImage
                    key={blockKey}
                    item={att}
                    block={imageBlock}
                    isSelf={isSelf}
                    onOpenPreview={onOpenImagePreview}
                  />
                )
              }
              return <AttachmentFileCard key={`${att.sha256 || att.name}-${index}`} item={att} isSelf={isSelf} />
            })}

            <div
              style={{
                marginTop: 5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 8,
                fontSize: 10.5,
                color: 'var(--arkme-text-secondary, #64748b)',
                opacity: 0.85,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {item.typ !== 'text' && item.typ !== 'file' && !(item.typ === 'image' && hasPreviewableImage) && <span>{typeLabel}</span>}
              {item.forwardCount !== undefined && item.forwardCount > 0 && <span>转发 {formatCount(item.forwardCount)} 项</span>}
              {item.replyTo && (
                <button
                  type="button"
                  onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.replyTo!, chatName: item.chat, kind: item.kind })}
                  style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11 }}
                >
                  查看引用
                </button>
              )}
              {showContextAction && (
                <button
                  type="button"
                  onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.mid, chatName: item.chat, kind: item.kind })}
                  style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11 }}
                >
                  查看上下文
                </button>
              )}
              <span>{formatClock(item.sentAt)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function GlobalSearchHitCard({
  item,
  onOpenContext,
}: {
  item: ArkmeDingTalkArchiveMessage
  onOpenContext: (item: ArkmeDingTalkArchiveMessage) => void
}) {
  const typeLabel = TYPE_LABELS[item.typ] || '消息'
  return (
    <button
      type="button"
      data-arkme-dingtalk-message={item.mid}
      onClick={() => onOpenContext(item)}
      style={{
        width: '100%',
        textAlign: 'left',
        marginBottom: 8,
        padding: '10px 14px',
        borderRadius: 11,
        border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
        background: 'var(--arkme-surface-card, #ffffff)',
        color: 'inherit',
        cursor: 'pointer',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
        <strong style={{ color: 'var(--arkme-text-primary, #0f172a)' }}>{item.chat || '未命名会话'}</strong>
        <span>·</span>
        <span>{item.sender || '未知发言人'}</span>
        <span style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>{formatDividerTime(item.sentAt)}</span>
      </div>
      <div style={{ marginTop: 5, fontSize: 13, lineHeight: 1.5, color: 'var(--arkme-text-primary, #0f172a)', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
        {item.text || `[${typeLabel}]`}
      </div>
    </button>
  )
}

export function ArkmeDingTalkArchiveSurface({
  accountKey,
  active,
  target,
  onSelectTarget,
}: {
  accountKey: string
  active: boolean
  target?: ArkmeDingTalkArchiveTarget | undefined
  onSelectTarget?: (target: ArkmeDingTalkArchiveTarget) => void
}) {
  const { summary } = useDingTalkArchiveSummary(accountKey, active, active)
  const directoryState = useDingTalkArchiveDirectory(accountKey, false)

  const selectedChat = target?.kind === 'chat' ? target.chat : undefined
  const globalSearchQuery = target?.kind === 'global-search' ? target.query.trim() : ''
  const globalSearchActive = globalSearchQuery !== ''

  const [showChatSearch, setShowChatSearch] = useState(false)
  const [msgDraft, setMsgDraft] = useState({ q: '', sender: '', start: '', end: '' })
  const [msgFilters, setMsgFilters] = useState({ q: '', sender: '', start: '', end: '' })
  const [hideNotifications, setHideNotifications] = useState(false)
  const [messages, setMessages] = useState<ArkmeDingTalkArchiveMessage[]>([])
  const [messagesCursor, setMessagesCursor] = useState<string | undefined>(undefined)
  const [messagesFailedCursor, setMessagesFailedCursor] = useState<string | undefined>(undefined)
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [messagesError, setMessagesError] = useState('')

  const [contextAnchor, setContextAnchor] = useState<{ scope: string; cid: string; around: string; chatName: string; kind: ArkmeDingTalkArchiveMessage['kind'] } | undefined>(() =>
    target?.kind === 'chat' && target.contextAround
      ? { scope: target.chat.scope, cid: target.chat.cid, around: target.contextAround, chatName: target.chat.chat, kind: target.chat.kind }
      : undefined,
  )
  const [contextItems, setContextItems] = useState<ArkmeDingTalkArchiveMessage[]>([])
  const [contextLoading, setContextLoading] = useState(false)
  const [contextError, setContextError] = useState('')

  const [fallbackPreview, setFallbackPreview] = useState<{ blocks: ArkmeContentBlock[]; selected: ArkmeContentBlock } | undefined>(undefined)

  const msgsReqRef = useRef<AbortController | undefined>(undefined)
  const ctxReqRef = useRef<AbortController | undefined>(undefined)
  const contextLoadedKeyRef = useRef<string | undefined>(undefined)
  const timelineScrollRef = useRef<HTMLDivElement | null>(null)
  const pendingScrollActionRef = useRef<'bottom' | { prevHeight: number; prevTop: number } | undefined>(undefined)

  const previewSourceKey = `dingtalk-archive:${accountKey}`

  useEffect(() => {
    return () => {
      closeAttachmentPreviewSource(previewSourceKey)
    }
  }, [previewSourceKey])

  useEffect(() => {
    if (!active) {
      closeAttachmentPreviewSource(previewSourceKey)
      setFallbackPreview(undefined)
    }
  }, [active, previewSourceKey])

  // Sync contextAnchor when external target changes (e.g., clicking a different chat or global search hit)
  const targetChatKey = selectedChat ? `${selectedChat.scope}:${selectedChat.cid}` : ''
  const targetContextAround = target?.kind === 'chat' ? target.contextAround : undefined
  useEffect(() => {
    closeAttachmentPreviewSource(previewSourceKey)
    setFallbackPreview(undefined)
    setShowChatSearch(false)
    setMsgDraft({ q: '', sender: '', start: '', end: '' })
    setMsgFilters({ q: '', sender: '', start: '', end: '' })
    setHideNotifications(false)
    if (selectedChat && targetContextAround) {
      setContextAnchor({
        scope: selectedChat.scope,
        cid: selectedChat.cid,
        around: targetContextAround,
        chatName: selectedChat.chat,
        kind: selectedChat.kind,
      })
    } else {
      setContextAnchor(undefined)
    }
  }, [previewSourceKey, targetChatKey, targetContextAround, globalSearchQuery])

  const loadMessages = useCallback(async (cursor?: string) => {
    if (!active) return
    if (!globalSearchActive && !selectedChat) {
      setMessages([])
      setMessagesCursor(undefined)
      setMessagesError('')
      setMessagesLoading(false)
      return
    }
    msgsReqRef.current?.abort()
    const controller = new AbortController()
    msgsReqRef.current = controller
    if (cursor && timelineScrollRef.current && !globalSearchActive) {
      pendingScrollActionRef.current = {
        prevHeight: timelineScrollRef.current.scrollHeight,
        prevTop: timelineScrollRef.current.scrollTop,
      }
    } else if (!cursor && !globalSearchActive) {
      pendingScrollActionRef.current = 'bottom'
    }
    if (!cursor) {
      setMessages([])
      setMessagesCursor(undefined)
    }
    setMessagesLoading(true)
    setMessagesError('')
    try {
      const fromMs = msgFilters.start ? Date.parse(`${msgFilters.start}T00:00:00`) : undefined
      const toMs = msgFilters.end ? Date.parse(`${msgFilters.end}T23:59:59.999`) : undefined
      const params: Record<string, unknown> = { includeUploading: true }
      if (globalSearchActive) {
        params.q = globalSearchQuery
      } else if (selectedChat) {
        params.scope = selectedChat.scope
        params.cid = selectedChat.cid
        if (msgFilters.q) params.q = msgFilters.q
        if (msgFilters.sender) params.sender = msgFilters.sender
        if (fromMs && Number.isFinite(fromMs) && fromMs > 0) params.from = fromMs
        if (toMs && Number.isFinite(toMs) && toMs > 0) params.to = toMs
        if (hideNotifications) params.hideNotifications = true
      }
      if (cursor) params.cursor = cursor
      const page = await callArkme<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>>(
        'dingtalk.archive.messages',
        params,
        controller.signal,
      )
      if (controller.signal.aborted) return
      setMessages(prev => {
        if (!cursor) return page.items
        const seen = new Set(prev.map(messageKey))
        const next = [...prev]
        for (const item of page.items) {
          const key = messageKey(item)
          if (!seen.has(key)) {
            seen.add(key)
            next.push(item)
          }
        }
        return next
      })
      setMessagesCursor(page.cursor)
      setMessagesFailedCursor(undefined)
    } catch (caught) {
      if (!controller.signal.aborted) {
        setMessagesError(safeErrorText(caught))
        setMessagesFailedCursor(isStaleError(caught) ? undefined : cursor)
        pendingScrollActionRef.current = undefined
      }
    } finally {
      if (!controller.signal.aborted) setMessagesLoading(false)
    }
  }, [active, globalSearchActive, globalSearchQuery, hideNotifications, msgFilters.end, msgFilters.q, msgFilters.sender, msgFilters.start, selectedChat])

  const loadContext = useCallback(async (anchor: { scope: string; cid: string; around: string; chatName: string; kind: ArkmeDingTalkArchiveMessage['kind'] }) => {
    ctxReqRef.current?.abort()
    const controller = new AbortController()
    ctxReqRef.current = controller
    setContextItems([])
    setContextLoading(true)
    setContextError('')
    try {
      const items = await callArkme<ArkmeDingTalkArchiveMessage[]>(
        'dingtalk.archive.context',
        { scope: anchor.scope, cid: anchor.cid, around: anchor.around, includeUploading: true },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setContextItems(items)
    } catch (caught) {
      if (!controller.signal.aborted) setContextError(safeErrorText(caught))
    } finally {
      if (!controller.signal.aborted) setContextLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active || contextAnchor) return
    void loadMessages()
  }, [active, contextAnchor, loadMessages])

  useEffect(() => {
    if (!active || !contextAnchor) {
      ctxReqRef.current?.abort()
      contextLoadedKeyRef.current = undefined
      setContextItems([])
      setContextError('')
      setContextLoading(false)
      return
    }
    const key = `${contextAnchor.scope}/${contextAnchor.cid}/${contextAnchor.around}`
    if (contextLoadedKeyRef.current === key) return
    contextLoadedKeyRef.current = key
    void loadContext(contextAnchor)
  }, [active, contextAnchor, loadContext])

  useEffect(() => () => {
    msgsReqRef.current?.abort()
    ctxReqRef.current?.abort()
  }, [])

  const chronologicalMessages = useMemo(() => {
    const source = contextAnchor ? contextItems : messages
    return [...source].sort((a, b) => {
      if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt
      return a.mid.localeCompare(b.mid)
    })
  }, [contextAnchor, contextItems, messages])

  // Record inferred direct self sender into shared directory store
  const inferredDirectSelf = useMemo(() => {
    if (!selectedChat || directoryState.selfSenderByScope[selectedChat.scope]) return undefined
    return inferDirectSelfSenderKey(selectedChat, chronologicalMessages)
  }, [chronologicalMessages, directoryState.selfSenderByScope, selectedChat])

  useEffect(() => {
    if (selectedChat && inferredDirectSelf) {
      dingTalkArchiveDirectoryStore.recordSelfSender(accountKey, selectedChat.scope, inferredDirectSelf)
    }
  }, [accountKey, inferredDirectSelf, selectedChat])

  const effectiveSelfByScope = useMemo(() => {
    if (!selectedChat || !inferredDirectSelf || directoryState.selfSenderByScope[selectedChat.scope]) {
      return directoryState.selfSenderByScope
    }
    return { ...directoryState.selfSenderByScope, [selectedChat.scope]: inferredDirectSelf }
  }, [directoryState.selfSenderByScope, inferredDirectSelf, selectedChat])

  // Collect all previewable images in chronological order so native preview supports prev/next switching
  const { conversationImageBlocks, imageBlocksByKey } = useMemo(() => {
    const blocks: ArkmeContentBlock[] = []
    const byKey = new Map<string, ArkmeContentBlock>()
    for (const msg of chronologicalMessages) {
      msg.attachments.forEach((att, idx) => {
        if (!att.previewMediaRef) return
        const key = `${msg.scope}:${msg.cid}:${msg.mid}:${att.sha256}:${String(idx)}`
        const block = makeDingTalkImageBlock(msg, att, idx, blocks.length)
        blocks.push(block)
        byKey.set(key, block)
      })
    }
    return { conversationImageBlocks: blocks, imageBlocksByKey: byKey }
  }, [chronologicalMessages])

  const dingTalkMediaAccess = useMemo<ArkmeMediaAccess>(() => ({
    url: block => arkmeContentMediaUrl(block),
    readScopeKey: `${previewSourceKey}:${targetChatKey}`,
  }), [previewSourceKey, targetChatKey])

  const handleOpenImagePreview = useCallback((block: ArkmeContentBlock, imageEl?: HTMLImageElement) => {
    const blocks = conversationImageBlocks.length > 0 ? conversationImageBlocks : [block]
    try {
      openSessionAttachmentPreview(blocks, block, previewSourceKey, false, dingTalkMediaAccess, imageEl)
    } catch {
      setFallbackPreview({ blocks, selected: block })
    }
  }, [conversationImageBlocks, dingTalkMediaAccess, previewSourceKey])

  useLayoutEffect(() => {
    const el = timelineScrollRef.current
    const action = pendingScrollActionRef.current
    if (!el || !action || messagesLoading) return
    pendingScrollActionRef.current = undefined
    if (action === 'bottom') {
      el.scrollTop = el.scrollHeight
    } else {
      const delta = el.scrollHeight - action.prevHeight
      el.scrollTop = Math.max(0, action.prevTop + delta)
    }
  }, [chronologicalMessages.length, messagesLoading])

  if (!active) return null

  const hasFilters = Boolean(msgFilters.q || msgFilters.sender || msgFilters.start || msgFilters.end || hideNotifications)

  if (!selectedChat && !globalSearchActive && !contextAnchor) {
    return (
      <section
        data-sensitive="true"
        data-sentry-block="true"
        data-arkme-dingtalk-archive-surface="empty"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          background: 'var(--arkme-surface-chat-bg, #f4f5f7)',
          color: 'var(--arkme-text-secondary, #64748b)',
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--arkme-text-primary, #0f172a)' }}>
          钉钉归档
        </div>
        <div style={{ fontSize: 13 }}>
          {summary?.state === 'importing'
            ? '首批对话正在入库中，请从左侧列表选择钉钉对话查看聊天记录'
            : '请从左侧列表选择钉钉对话查看聊天记录'}
        </div>
      </section>
    )
  }

  return (
    <section
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-surface="true"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--arkme-surface-chat-bg, #f4f5f7)',
        color: 'var(--arkme-text-primary, #0f172a)',
        overflow: 'hidden',
      }}
    >
      {/* Top Native Chat Header */}
      <header
        style={{
          height: 54,
          padding: '0 18px',
          borderBottom: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
          background: 'var(--arkme-surface-card, #ffffff)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          {contextAnchor ? (
            <>
              <button
                type="button"
                onClick={() => setContextAnchor(undefined)}
                style={{
                  border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                  background: 'transparent',
                  color: 'inherit',
                  borderRadius: 7,
                  padding: '3px 9px',
                  fontSize: 12,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                ← 返回
              </button>
              <strong style={{ fontSize: 14.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {contextAnchor.chatName || '消息上下文'}
              </strong>
              <span style={{ fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', flexShrink: 0 }}>
                前后上下文
              </span>
            </>
          ) : globalSearchActive ? (
            <>
              <strong style={{ fontSize: 14.5 }}>全部消息搜索</strong>
              <span style={{ fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
                关键词「{globalSearchQuery}」
              </span>
            </>
          ) : selectedChat ? (
            <>
              <AvatarCircle
                label={selectedChat.chat || '未命名对话'}
                seed={`${selectedChat.scope}:${selectedChat.cid}`}
                size={32}
                group={selectedChat.kind === 'group'}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <strong style={{ fontSize: 14.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedChat.chat || '未命名对话'}
                  </strong>
                  {selectedChat.kind === 'group' && (
                    <span
                      style={{
                        fontSize: 10,
                        color: 'var(--arkme-text-secondary, #64748b)',
                        background: 'rgba(100, 116, 139, 0.12)',
                        borderRadius: 4,
                        padding: '1px 5px',
                        flexShrink: 0,
                      }}
                    >
                      群聊
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: 'var(--arkme-text-secondary, #64748b)' }}>
                  已归档 {formatCount(selectedChat.count)} 条记录
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {selectedChat && !globalSearchActive && !contextAnchor && (
            <button
              type="button"
              onClick={() => setShowChatSearch(value => !value)}
              style={{
                padding: '4px 10px',
                borderRadius: 7,
                border: showChatSearch || hasFilters
                  ? '1px solid rgba(22, 132, 252, 0.45)'
                  : '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                background: showChatSearch || hasFilters ? 'rgba(22, 132, 252, 0.10)' : 'transparent',
                color: showChatSearch || hasFilters ? '#1684fc' : 'inherit',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              🔍 查找记录
            </button>
          )}
          <button
            type="button"
            data-arkme-dingtalk-refresh="true"
            onClick={() => {
              if (contextAnchor) {
                void loadContext(contextAnchor)
              } else {
                void loadMessages()
              }
            }}
            style={{
              padding: '4px 10px',
              borderRadius: 7,
              border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
              background: 'transparent',
              color: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            刷新
          </button>
        </div>
      </header>

      {/* Collapsible In-Chat Search & Filter Drawer */}
      {showChatSearch && selectedChat && !globalSearchActive && !contextAnchor && (
        <form
          onSubmit={event => {
            event.preventDefault()
            setMsgFilters({
              q: msgDraft.q.trim(),
              sender: msgDraft.sender.trim(),
              start: msgDraft.start,
              end: msgDraft.end,
            })
          }}
          style={{
            padding: '10px 18px',
            borderBottom: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
            background: 'var(--arkme-surface-card, #ffffff)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <input
            type="search"
            value={msgDraft.q}
            onChange={event => setMsgDraft(prev => ({ ...prev, q: event.target.value }))}
            placeholder="在当前对话中搜索关键词"
            aria-label="在当前对话中搜索关键词"
            style={{
              flex: '1 1 160px',
              padding: '5px 9px',
              borderRadius: 7,
              border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
              background: 'var(--arkme-surface-subtle, rgba(15, 23, 42, 0.03))',
              color: 'inherit',
              fontSize: 12,
              outline: 'none',
            }}
          />
          <input
            type="search"
            value={msgDraft.sender}
            onChange={event => setMsgDraft(prev => ({ ...prev, sender: event.target.value }))}
            placeholder="发言人"
            aria-label="按发言人筛选"
            style={{
              width: 110,
              padding: '5px 9px',
              borderRadius: 7,
              border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
              background: 'var(--arkme-surface-subtle, rgba(15, 23, 42, 0.03))',
              color: 'inherit',
              fontSize: 12,
              outline: 'none',
            }}
          />
          <input
            type="date"
            value={msgDraft.start}
            onChange={event => setMsgDraft(prev => ({ ...prev, start: event.target.value }))}
            aria-label="开始日期"
            style={{ padding: '4px 6px', borderRadius: 7, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'transparent', color: 'inherit', fontSize: 11.5 }}
          />
          <span style={{ fontSize: 11, color: 'var(--arkme-text-secondary, #64748b)' }}>至</span>
          <input
            type="date"
            value={msgDraft.end}
            onChange={event => setMsgDraft(prev => ({ ...prev, end: event.target.value }))}
            aria-label="结束日期"
            style={{ padding: '4px 6px', borderRadius: 7, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'transparent', color: 'inherit', fontSize: 11.5 }}
          />
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={hideNotifications}
              onChange={event => setHideNotifications(event.target.checked)}
            />
            隐藏通知
          </label>
          <button
            type="submit"
            style={{
              padding: '5px 12px',
              borderRadius: 7,
              border: 'none',
              background: '#1684fc',
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            筛选
          </button>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setMsgDraft({ q: '', sender: '', start: '', end: '' })
                setMsgFilters({ q: '', sender: '', start: '', end: '' })
                setHideNotifications(false)
              }}
              style={{
                padding: '5px 9px',
                borderRadius: 7,
                border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                background: 'transparent',
                color: 'inherit',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              清空
            </button>
          )}
        </form>
      )}

      {/* Chronological Chat Timeline */}
      <div
        ref={timelineScrollRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '16px 22px 20px',
        }}
      >
        {!contextAnchor && !globalSearchActive && messagesCursor && !messagesLoading && (
          <div style={{ textAlign: 'center', marginBottom: 14 }}>
            <button
              type="button"
              onClick={() => { void loadMessages(messagesCursor) }}
              style={{
                padding: '5px 14px',
                borderRadius: 999,
                border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                background: 'var(--arkme-surface-card, #ffffff)',
                color: '#1684fc',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              加载更早消息
            </button>
          </div>
        )}

        {(messagesLoading || contextLoading) && (
          <div style={{ padding: '12px 0', textAlign: 'center', fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
            正在加载消息…
          </div>
        )}

        {contextAnchor && contextError !== '' && (
          <div style={{ padding: 12, marginBottom: 12, borderRadius: 10, background: 'rgba(220, 38, 38, 0.08)', color: '#dc2626', fontSize: 12.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>{contextError}</span>
            <button
              type="button"
              onClick={() => { void loadContext(contextAnchor) }}
              style={{ border: 'none', background: 'none', color: '#dc2626', fontWeight: 600, cursor: 'pointer', fontSize: 12 }}
            >
              重试
            </button>
          </div>
        )}

        {!contextAnchor && messagesError !== '' && (
          <div style={{ padding: 12, marginBottom: 12, borderRadius: 10, background: 'rgba(220, 38, 38, 0.08)', color: '#dc2626', fontSize: 12.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>{messagesError}</span>
            <button
              type="button"
              onClick={() => { void loadMessages(messagesFailedCursor) }}
              style={{ border: 'none', background: 'none', color: '#dc2626', fontWeight: 600, cursor: 'pointer', fontSize: 12 }}
            >
              {messagesFailedCursor === undefined ? '从头刷新' : '重试'}
            </button>
          </div>
        )}

        {globalSearchActive && !contextAnchor ? (
          <>
            {messages.map(item => (
              <GlobalSearchHitCard
                key={messageKey(item)}
                item={item}
                onOpenContext={hit => {
                  if (onSelectTarget) {
                    onSelectTarget({
                      kind: 'chat',
                      chat: {
                        scope: hit.scope,
                        cid: hit.cid,
                        kind: hit.kind,
                        chat: hit.chat,
                        count: 0,
                        lastAt: hit.sentAt,
                      },
                      contextAround: hit.mid,
                    })
                  } else {
                    setContextAnchor({ scope: hit.scope, cid: hit.cid, around: hit.mid, chatName: hit.chat, kind: hit.kind })
                  }
                }}
              />
            ))}
            {!messagesLoading && messagesCursor && (
              <div style={{ textAlign: 'center', padding: '10px 0' }}>
                <button
                  type="button"
                  onClick={() => { void loadMessages(messagesCursor) }}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 8,
                    border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                    background: 'var(--arkme-surface-card, #ffffff)',
                    color: '#1684fc',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  加载更多结果
                </button>
              </div>
            )}
          </>
        ) : (
          chronologicalMessages.map((item, idx, list) => {
            const prev = idx > 0 ? list[idx - 1] : undefined
            const showTimeDivider = !prev
              || !sameCalendarDay(new Date(prev.sentAt), new Date(item.sentAt))
              || Math.abs(item.sentAt - prev.sentAt) >= TIME_DIVIDER_GAP_MS
            const highlighted = contextAnchor !== undefined
              && item.scope === contextAnchor.scope
              && item.cid === contextAnchor.cid
              && item.mid === contextAnchor.around
            const selfKey = effectiveSelfByScope[item.scope]
            const isSelf = Boolean(item.senderKey && selfKey && item.senderKey === selfKey)
            const isGroupLike = contextAnchor ? item.kind !== 'direct' : selectedChat?.kind !== 'direct'
            const showSender = isGroupLike || !selfKey || !item.senderKey
            return (
              <React.Fragment key={messageKey(item)}>
                {showTimeDivider && item.sentAt > 0 && (
                  <div style={{ textAlign: 'center', margin: '14px 0 12px' }}>
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '2px 9px',
                        borderRadius: 999,
                        background: 'rgba(15, 23, 42, 0.05)',
                        color: 'var(--arkme-text-secondary, #64748b)',
                        fontSize: 11,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatDividerTime(item.sentAt)}
                    </span>
                  </div>
                )}
                <ChatBubbleRow
                  item={item}
                  isSelf={isSelf}
                  showSender={showSender}
                  highlighted={highlighted}
                  showContextAction={!contextAnchor && hasFilters}
                  imageBlocksByKey={imageBlocksByKey}
                  onOpenImagePreview={handleOpenImagePreview}
                  onJumpContext={setContextAnchor}
                />
              </React.Fragment>
            )
          })
        )}

        {!contextAnchor && !messagesLoading && messagesError === '' && chronologicalMessages.length === 0 && !messagesCursor && (
          <div style={{ padding: 40, textAlign: 'center', fontSize: 13, color: 'var(--arkme-text-secondary, #64748b)' }}>
            {globalSearchActive || hasFilters
              ? '没有找到匹配的消息，请调整关键词或筛选条件。'
              : '该对话暂无已入库消息。'}
          </div>
        )}
      </div>

      {/* Bottom Read-Only Footer Bar */}
      <footer
        style={{
          height: 42,
          padding: '0 18px',
          borderTop: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
          background: 'var(--arkme-surface-card, #ffffff)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11.5,
          color: 'var(--arkme-text-secondary, #64748b)',
          flexShrink: 0,
        }}
      >
        🔒 钉钉私人归档 · 仅本人可见 · 只读查看
      </footer>

      {fallbackPreview !== undefined && (
        <ArkmeMediaPreview
          blocks={fallbackPreview.blocks}
          selected={fallbackPreview.selected}
          onSelect={next => setFallbackPreview(prev => (prev ? { ...prev, selected: next } : undefined))}
          onClose={() => setFallbackPreview(undefined)}
        />
      )}
    </section>
  )
}
