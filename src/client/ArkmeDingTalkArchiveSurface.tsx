// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ArkmeDingTalkArchiveAttachment,
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveDownloadChunkResult,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchivePage,
} from '../dingtalk-archive-contract.js'
import { callArkme } from './api.js'
import {
  dingTalkImportingPercent,
  isDingTalkImportStalled,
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

function formatListTime(ts: number): string {
  if (ts <= 0) return ''
  const date = new Date(ts)
  const now = new Date()
  if (sameCalendarDay(date, now)) return clockFormatter.format(date)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameCalendarDay(date, yesterday)) return `昨天 ${clockFormatter.format(date)}`
  if (date.getFullYear() === now.getFullYear()) return shortMonthDayFormatter.format(date)
  return dayFormatter.format(date)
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
  for (let i = 0; i < seed.length; i++) {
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

function formatChatPreview(chat: ArkmeDingTalkArchiveChat): string {
  const base = chat.lastText?.trim()
    || (chat.lastTyp && chat.lastTyp !== 'text' ? `[${TYPE_LABELS[chat.lastTyp] || '消息'}]` : '')
  if (base === '') {
    return `${formatCount(chat.count)} 条记录`
  }
  if (chat.kind === 'group' && chat.lastSender && chat.lastSender.trim() !== '') {
    return `${chat.lastSender.trim()}: ${base}`
  }
  return base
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
  return error instanceof Error && (error.message.includes('从头刷新') || error.message.includes('已变化'))
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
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
      const digest = await sha256Hex(merged)
      if (controller.signal.aborted) return
      if (digest !== item.sha256) throw new Error('附件完整性校验失败，未保存')
      const blob = new Blob([merged], { type: 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = sanitizeFilename(item.name)
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
    } catch (err) {
      if (!controller.signal.aborted) setError(safeErrorText(err))
    } finally {
      if (!controller.signal.aborted) setDownloading(false)
    }
  }

  return (
    <div
      style={{
        marginTop: 8,
        padding: '8px 10px',
        borderRadius: 10,
        background: isSelf ? 'rgba(255, 255, 255, 0.72)' : 'rgba(15, 23, 42, 0.04)',
        border: '1px solid rgba(15, 23, 42, 0.07)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 210,
        maxWidth: 320,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span
          aria-hidden
          style={{
            width: 34,
            height: 34,
            borderRadius: 8,
            background: 'rgba(22, 132, 252, 0.12)',
            color: '#1684fc',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 15,
            flexShrink: 0,
          }}
        >
          📎
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--arkme-text-primary, #0f172a)' }}>
            {item.name}
          </div>
          <div style={{ fontSize: 11, color: 'var(--arkme-text-secondary, #64748b)', marginTop: 1 }}>
            {item.size > 0 ? formatSize(item.size) : '原件'}
            {!item.available && ` · ${item.reason || '未取得原件'}`}
          </div>
        </div>
        {item.available && (
          <button
            type="button"
            disabled={downloading}
            onClick={() => { void handleDownload() }}
            style={{
              padding: '3px 9px',
              borderRadius: 6,
              border: '1px solid rgba(22, 132, 252, 0.35)',
              background: '#ffffff',
              color: '#1684fc',
              fontSize: 11.5,
              fontWeight: 500,
              cursor: downloading ? 'wait' : 'pointer',
              flexShrink: 0,
            }}
          >
            {downloading ? '校验中…' : '下载原件'}
          </button>
        )}
      </div>
      {error !== '' && <div role="alert" style={{ fontSize: 11, color: '#dc2626' }}>{error}</div>}
    </div>
  )
}

function ChatBubbleRow({
  item,
  isSelf,
  showSender,
  highlighted,
  showContextAction,
  onJumpContext,
}: {
  item: ArkmeDingTalkArchiveMessage
  isSelf: boolean
  showSender: boolean
  highlighted: boolean
  showContextAction: boolean
  onJumpContext: (target: { scope: string; cid: string; around: string; chatName: string }) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const longText = item.text.length > 800 && !expanded
  const displayText = longText ? `${item.text.slice(0, 800)}…` : item.text
  const typeLabel = TYPE_LABELS[item.typ] || '消息'
  const senderLabel = item.sender || '未知发言人'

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
            ) : (
              <div style={{ fontSize: 13, color: 'var(--arkme-text-secondary, #64748b)' }}>
                [{typeLabel}]{item.display === 'placeholder' ? ' 仅保留消息类型' : ''}
              </div>
            )}

            {item.attachments.map((att, index) => (
              <AttachmentFileCard key={`${att.sha256 || att.name}-${index}`} item={att} isSelf={isSelf} />
            ))}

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
              {item.typ !== 'text' && item.typ !== 'file' && <span>{typeLabel}</span>}
              {item.forwardCount !== undefined && item.forwardCount > 0 && <span>转发 {formatCount(item.forwardCount)} 项</span>}
              {item.replyTo && (
                <button
                  type="button"
                  onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.replyTo!, chatName: item.chat })}
                  style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11 }}
                >
                  查看引用
                </button>
              )}
              {showContextAction && (
                <button
                  type="button"
                  onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.mid, chatName: item.chat })}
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
  onOpenContext: (target: { scope: string; cid: string; around: string; chatName: string }) => void
}) {
  const typeLabel = TYPE_LABELS[item.typ] || '消息'
  return (
    <button
      type="button"
      data-arkme-dingtalk-message={item.mid}
      onClick={() => onOpenContext({ scope: item.scope, cid: item.cid, around: item.mid, chatName: item.chat })}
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
}: {
  accountKey: string
  active: boolean
}) {
  const { summary, refresh: refreshSummary } = useDingTalkArchiveSummary(accountKey, active, active)

  // Left column: unified chronological conversation list (direct + group mixed by lastAt DESC)
  const [searchDraft, setSearchDraft] = useState('')
  const [searchScope, setSearchScope] = useState<'chats' | 'messages'>('chats')
  const [chatQuery, setChatQuery] = useState('')
  const [submittedGlobalQuery, setSubmittedGlobalQuery] = useState('')
  const [chats, setChats] = useState<ArkmeDingTalkArchiveChat[]>([])
  const [chatsCursor, setChatsCursor] = useState<string | undefined>(undefined)
  const [chatsFailedCursor, setChatsFailedCursor] = useState<string | undefined>(undefined)
  const [chatsLoading, setChatsLoading] = useState(false)
  const [chatsError, setChatsError] = useState('')
  const [selectedChat, setSelectedChat] = useState<ArkmeDingTalkArchiveChat | undefined>(undefined)
  const [selfSenderByScope, setSelfSenderByScope] = useState<Record<string, string>>({})

  // Right column: native chronological chat window (or global message search when searchScope==='messages')
  const [showChatSearch, setShowChatSearch] = useState(false)
  const [msgDraft, setMsgDraft] = useState({ q: '', sender: '', start: '', end: '' })
  const [msgFilters, setMsgFilters] = useState({ q: '', sender: '', start: '', end: '' })
  const [hideNotifications, setHideNotifications] = useState(false)
  const [messages, setMessages] = useState<ArkmeDingTalkArchiveMessage[]>([])
  const [messagesCursor, setMessagesCursor] = useState<string | undefined>(undefined)
  const [messagesFailedCursor, setMessagesFailedCursor] = useState<string | undefined>(undefined)
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [messagesError, setMessagesError] = useState('')

  const [contextAnchor, setContextAnchor] = useState<{ scope: string; cid: string; around: string; chatName: string } | undefined>(undefined)
  const [contextItems, setContextItems] = useState<ArkmeDingTalkArchiveMessage[]>([])
  const [contextLoading, setContextLoading] = useState(false)
  const [contextError, setContextError] = useState('')
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)

  const [justCompleted, setJustCompleted] = useState(false)
  const wasImportingRef = useRef(false)
  const chatsReqRef = useRef<AbortController | undefined>(undefined)
  const msgsReqRef = useRef<AbortController | undefined>(undefined)
  const ctxReqRef = useRef<AbortController | undefined>(undefined)
  const contextLoadedKeyRef = useRef<string | undefined>(undefined)
  const timelineScrollRef = useRef<HTMLDivElement | null>(null)
  const pendingScrollActionRef = useRef<'bottom' | { prevHeight: number; prevTop: number } | undefined>(undefined)

  const globalSearchActive = searchScope === 'messages' && submittedGlobalQuery !== ''
  const preserveNavigationRef = useRef(false)
  preserveNavigationRef.current = Boolean(contextAnchor || globalSearchActive)

  useEffect(() => {
    if (!summary) return
    if (wasImportingRef.current && summary.state === 'ready') setJustCompleted(true)
    wasImportingRef.current = summary.state === 'importing'
  }, [summary])

  const mergeSelfSenderByScope = useCallback((incoming: Readonly<Record<string, string>> | undefined) => {
    if (!incoming) return
    const entries = Object.entries(incoming).filter(([scope, key]) => scope !== '' && key !== '')
    if (entries.length === 0) return
    setSelfSenderByScope(prev => {
      let next: Record<string, string> | undefined
      for (const [scope, key] of entries) {
        if (prev[scope] !== key) {
          if (!next) next = { ...prev }
          next[scope] = key
        }
      }
      return next ?? prev
    })
  }, [])

  const loadChats = useCallback(async (cursor?: string) => {
    chatsReqRef.current?.abort()
    const controller = new AbortController()
    chatsReqRef.current = controller
    if (!cursor) {
      setChats([])
      setChatsCursor(undefined)
    }
    setChatsLoading(true)
    setChatsError('')
    setChatsFailedCursor(undefined)
    try {
      const page = await callArkme<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveChat>>(
        'dingtalk.archive.chats',
        {
          ...(chatQuery !== '' ? { q: chatQuery } : {}),
          ...(cursor ? { cursor } : {}),
          includeUploading: true,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      mergeSelfSenderByScope(page.selfSenderByScope)
      setChats(prev => {
        if (!cursor) return page.items
        const seen = new Set(prev.map(c => `${c.scope}:${c.cid}`))
        return [...prev, ...page.items.filter(c => !seen.has(`${c.scope}:${c.cid}`))]
      })
      if (!cursor && page.items.length > 0 && !preserveNavigationRef.current) {
        setSelectedChat(prev => {
          if (prev) {
            const updated = page.items.find(c => c.scope === prev.scope && c.cid === prev.cid)
            return updated ?? prev
          }
          return page.items[0]
        })
      }
      setChatsCursor(page.cursor)
    } catch (err) {
      if (!controller.signal.aborted) {
        setChatsError(safeErrorText(err))
        setChatsFailedCursor(isStaleError(err) ? undefined : cursor)
      }
    } finally {
      if (!controller.signal.aborted) setChatsLoading(false)
    }
  }, [chatQuery, mergeSelfSenderByScope])

  const effectiveScope = globalSearchActive ? undefined : selectedChat?.scope
  const effectiveCid = globalSearchActive ? undefined : selectedChat?.cid

  const loadMessages = useCallback(async (cursor?: string) => {
    if (!globalSearchActive && (!effectiveScope || !effectiveCid)) {
      msgsReqRef.current?.abort()
      pendingScrollActionRef.current = undefined
      setMessages([])
      setMessagesCursor(undefined)
      setMessagesError('')
      setMessagesLoading(false)
      return
    }
    msgsReqRef.current?.abort()
    const controller = new AbortController()
    msgsReqRef.current = controller
    if (!cursor) {
      setMessages([])
      setMessagesCursor(undefined)
      pendingScrollActionRef.current = undefined
    }
    setMessagesLoading(true)
    setMessagesError('')
    setMessagesFailedCursor(undefined)
    try {
      const effectiveQ = globalSearchActive ? submittedGlobalQuery : msgFilters.q.trim()
      const from = !globalSearchActive && msgFilters.start ? new Date(`${msgFilters.start}T00:00:00.000`).getTime() : undefined
      const to = !globalSearchActive && msgFilters.end ? new Date(`${msgFilters.end}T23:59:59.999`).getTime() : undefined
      const page = await callArkme<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>>(
        'dingtalk.archive.messages',
        {
          ...(!globalSearchActive && effectiveScope && effectiveCid ? { scope: effectiveScope, cid: effectiveCid } : {}),
          ...(effectiveQ ? { q: effectiveQ } : {}),
          ...(!globalSearchActive && msgFilters.sender.trim() ? { sender: msgFilters.sender.trim() } : {}),
          ...(from && Number.isFinite(from) ? { from } : {}),
          ...(to && Number.isFinite(to) ? { to } : {}),
          hideNotifications: !globalSearchActive && hideNotifications,
          includeUploading: true,
          ...(cursor ? { cursor } : {}),
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!globalSearchActive) {
        if (!cursor) {
          pendingScrollActionRef.current = 'bottom'
        } else if (timelineScrollRef.current) {
          pendingScrollActionRef.current = {
            prevHeight: timelineScrollRef.current.scrollHeight,
            prevTop: timelineScrollRef.current.scrollTop,
          }
        }
      }
      setMessages(prev => {
        if (!cursor) return page.items
        const seen = new Set(prev.map(messageKey))
        return [...prev, ...page.items.filter(m => !seen.has(messageKey(m)))]
      })
      setMessagesCursor(page.cursor)
    } catch (err) {
      if (!controller.signal.aborted) {
        pendingScrollActionRef.current = undefined
        setMessagesError(safeErrorText(err))
        setMessagesFailedCursor(isStaleError(err) ? undefined : cursor)
      }
    } finally {
      if (!controller.signal.aborted) setMessagesLoading(false)
    }
  }, [globalSearchActive, effectiveScope, effectiveCid, submittedGlobalQuery, msgFilters, hideNotifications])

  const loadContext = useCallback(async (anchor: { scope: string; cid: string; around: string; chatName: string }) => {
    ctxReqRef.current?.abort()
    const controller = new AbortController()
    ctxReqRef.current = controller
    const anchorKey = `${anchor.scope}/${anchor.cid}/${anchor.around}`
    if (contextLoadedKeyRef.current !== anchorKey) {
      contextLoadedKeyRef.current = undefined
      setContextItems([])
    }
    setContextLoading(true)
    setContextError('')
    try {
      const items = await callArkme<ArkmeDingTalkArchiveMessage[]>(
        'dingtalk.archive.context',
        {
          scope: anchor.scope,
          cid: anchor.cid,
          around: anchor.around,
          includeUploading: true,
        },
        controller.signal,
      )
      if (!controller.signal.aborted) {
        contextLoadedKeyRef.current = anchorKey
        setContextItems(items)
      }
    } catch (err) {
      if (!controller.signal.aborted) setContextError(safeErrorText(err))
    } finally {
      if (!controller.signal.aborted) setContextLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !hasLoadedOnce) setHasLoadedOnce(true)
  }, [active, hasLoadedOnce])

  useEffect(() => {
    if (!hasLoadedOnce) return
    void loadChats()
    return () => { chatsReqRef.current?.abort() }
  }, [hasLoadedOnce, loadChats])

  useEffect(() => {
    if (!hasLoadedOnce) return
    void loadMessages()
    return () => { msgsReqRef.current?.abort() }
  }, [hasLoadedOnce, loadMessages])

  useEffect(() => {
    if (!hasLoadedOnce) return
    if (!contextAnchor) {
      contextLoadedKeyRef.current = undefined
      setContextItems([])
      setContextError('')
      return
    }
    pendingScrollActionRef.current = undefined
    void loadContext(contextAnchor)
    return () => { ctxReqRef.current?.abort() }
  }, [hasLoadedOnce, contextAnchor, loadContext])

  // Chronological display order: oldest at top -> newest at bottom.
  // Server returns newest-first (sent DESC, _id DESC); reversing preserves exact pagination order on same-ms ties.
  const chronologicalMessages = useMemo(() => {
    const source = contextAnchor ? contextItems : messages
    return [...source].reverse()
  }, [contextAnchor, contextItems, messages])

  const directInferredSelf = useMemo(() => {
    if (globalSearchActive || !selectedChat || selectedChat.kind !== 'direct') return undefined
    if (selfSenderByScope[selectedChat.scope]) return undefined
    const inferred = inferDirectSelfSenderKey(selectedChat, messages)
    return inferred ? { scope: selectedChat.scope, key: inferred } : undefined
  }, [globalSearchActive, selectedChat, messages, selfSenderByScope])

  useEffect(() => {
    if (!directInferredSelf) return
    mergeSelfSenderByScope({ [directInferredSelf.scope]: directInferredSelf.key })
  }, [directInferredSelf, mergeSelfSenderByScope])

  const effectiveSelfByScope = useMemo(() => {
    if (!directInferredSelf) return selfSenderByScope
    return { ...selfSenderByScope, [directInferredSelf.scope]: directInferredSelf.key }
  }, [selfSenderByScope, directInferredSelf])

  // Keep chat anchored at bottom on initial chat load, and preserve scroll position when loading older messages.
  // Defer consumption while the surface is hidden (display:none -> scrollHeight === 0) until active layout returns.
  useLayoutEffect(() => {
    const el = timelineScrollRef.current
    const action = pendingScrollActionRef.current
    if (!active || !el || !action || contextAnchor || globalSearchActive) return
    if (chronologicalMessages.length === 0) return
    if (el.scrollHeight <= 0) return
    pendingScrollActionRef.current = undefined
    if (action === 'bottom') {
      el.scrollTop = el.scrollHeight
    } else {
      const delta = el.scrollHeight - action.prevHeight
      el.scrollTop = action.prevTop + Math.max(0, delta)
    }
  }, [active, chronologicalMessages, contextAnchor, globalSearchActive])

  const handleRefreshAll = () => {
    setJustCompleted(false)
    void refreshSummary(true)
    void loadChats()
    if (contextAnchor) void loadContext(contextAnchor)
    else void loadMessages()
  }

  const clearRightTimeline = useCallback((nextScroll: 'bottom' | undefined = undefined) => {
    msgsReqRef.current?.abort()
    setMessages([])
    setMessagesCursor(undefined)
    setMessagesError('')
    pendingScrollActionRef.current = nextScroll
  }, [])

  const handleSelectChat = (chat: ArkmeDingTalkArchiveChat) => {
    const changingChat = selectedChat?.scope !== chat.scope || selectedChat?.cid !== chat.cid
    const exitingGlobal = globalSearchActive || searchScope === 'messages'
    if (exitingGlobal) {
      setSearchScope('chats')
      setSubmittedGlobalQuery('')
    }
    if (changingChat || exitingGlobal) {
      clearRightTimeline('bottom')
    }
    setContextAnchor(undefined)
    setMsgDraft({ q: '', sender: '', start: '', end: '' })
    setMsgFilters({ q: '', sender: '', start: '', end: '' })
    setHideNotifications(false)
    setShowChatSearch(false)
    setSelectedChat(chat)
  }

  const invalidDate = msgDraft.start !== '' && msgDraft.end !== '' && msgDraft.start > msgDraft.end
  const hasFilters = !!(msgFilters.q || msgFilters.sender || msgFilters.start || msgFilters.end || hideNotifications)
  const pct = summary ? dingTalkImportingPercent(summary) : 0
  const stalled = summary ? isDingTalkImportStalled(summary) : false

  if (!active && !hasLoadedOnce) return null

  return (
    <section
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-surface="true"
      aria-label="钉钉聊天私人归档"
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(240px, 280px) minmax(0, 1fr)',
        width: '100%',
        height: '100%',
        minHeight: 0,
        background: 'var(--arkme-surface-bg, #f5f6f8)',
        color: 'var(--arkme-text-primary, #0f172a)',
      }}
    >
      {/* Left Column: Native Conversation Directory sorted strictly by latest message time */}
      <aside
        style={{
          borderRight: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
          background: 'var(--arkme-surface-card, #ffffff)',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
        }}
      >
        <div
          data-arkme-window-drag-region="conversation"
          style={{
            height: 54,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.06))',
            flexShrink: 0,
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span
              aria-hidden
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                background: '#1684fc',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              钉
            </span>
            <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              钉钉归档
            </h2>
            <span style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: 'rgba(100, 116, 139, 0.1)', color: 'var(--arkme-text-secondary, #64748b)', flexShrink: 0 }}>
              私密
            </span>
          </div>
          <button
            type="button"
            onClick={handleRefreshAll}
            style={{
              padding: '4px 9px',
              borderRadius: 7,
              border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.12))',
              background: 'transparent',
              color: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            刷新
          </button>
        </div>

        {/* Compact Importing Strip */}
        {summary?.state === 'importing' && (
          <div
            data-arkme-dingtalk-live-banner="importing"
            style={{
              margin: '8px 10px 0',
              padding: '8px 10px',
              borderRadius: 9,
              background: 'rgba(22, 132, 252, 0.07)',
              border: '1px solid rgba(22, 132, 252, 0.2)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, gap: 6 }}>
              <span style={{ fontWeight: 600, color: '#1684fc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                导入中 {pct}% · {formatCount(summary.uploadingReceived)}/{formatCount(summary.uploadingTotal)}
              </span>
              <button
                type="button"
                onClick={handleRefreshAll}
                style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 11, fontWeight: 600, padding: 0, flexShrink: 0 }}
              >
                刷新最新
              </button>
            </div>
            <div style={{ height: 3.5, borderRadius: 999, background: 'rgba(22, 132, 252, 0.16)', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(summary.uploadingReceived > 0 ? 3 : 0, pct)}%`,
                  background: stalled ? '#f59e0b' : '#1684fc',
                  transition: 'width 260ms ease',
                }}
              />
            </div>
            <span style={{ fontSize: 10.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
              {stalled ? '暂未检测到新增 · 已入库对话可提前查看' : '已入库对话可提前查看，原件核验后可下'}
            </span>
          </div>
        )}

        {justCompleted && summary?.state === 'ready' && (
          <div
            data-arkme-dingtalk-live-banner="completed"
            style={{
              margin: '8px 10px 0',
              padding: '7px 10px',
              borderRadius: 9,
              background: 'rgba(22, 163, 74, 0.08)',
              border: '1px solid rgba(22, 163, 74, 0.24)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11.5,
              flexShrink: 0,
            }}
          >
            <span style={{ color: '#15803d' }}>导入已完成，全部就绪</span>
            <button
              type="button"
              onClick={handleRefreshAll}
              style={{ border: 'none', background: 'none', color: '#15803d', cursor: 'pointer', fontSize: 11.5, fontWeight: 600, padding: 0 }}
            >
              刷新
            </button>
          </div>
        )}

        {/* Quiet Native Search Box */}
        <div style={{ padding: '10px 10px 6px', flexShrink: 0 }}>
          <form
            autoComplete="off"
            onSubmit={event => {
              event.preventDefault()
              const trimmed = searchDraft.trim()
              if (searchScope === 'chats') {
                setChatQuery(trimmed)
              } else {
                pendingScrollActionRef.current = undefined
                setContextAnchor(undefined)
                setSubmittedGlobalQuery(trimmed)
              }
            }}
          >
            <input
              type="search"
              placeholder="搜索对话或消息"
              aria-label="搜索对话或消息"
              maxLength={100}
              value={searchDraft}
              onChange={event => {
                const value = event.target.value
                setSearchDraft(value)
                if (value.trim() === '') {
                  setChatQuery('')
                  if (globalSearchActive || searchScope === 'messages') {
                    clearRightTimeline('bottom')
                    setContextAnchor(undefined)
                    setSubmittedGlobalQuery('')
                    setSearchScope('chats')
                  } else {
                    setSubmittedGlobalQuery('')
                  }
                }
              }}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '7px 11px',
                borderRadius: 9,
                border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.1))',
                background: 'var(--arkme-surface-subtle, rgba(15, 23, 42, 0.04))',
                color: 'inherit',
                fontSize: 12.5,
                outline: 'none',
              }}
            />
          </form>
          {searchDraft.trim() !== '' && (
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                aria-pressed={searchScope === 'chats'}
                onClick={() => {
                  if (globalSearchActive || searchScope === 'messages') {
                    clearRightTimeline('bottom')
                    setContextAnchor(undefined)
                  }
                  setSearchScope('chats')
                  setSubmittedGlobalQuery('')
                  setChatQuery(searchDraft.trim())
                }}
                style={{
                  flex: 1,
                  padding: '4px 0',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 11.5,
                  fontWeight: searchScope === 'chats' ? 600 : 400,
                  background: searchScope === 'chats' ? 'rgba(22, 132, 252, 0.12)' : 'rgba(15, 23, 42, 0.04)',
                  color: searchScope === 'chats' ? '#1684fc' : 'inherit',
                  cursor: 'pointer',
                }}
              >
                找对话
              </button>
              <button
                type="button"
                aria-pressed={searchScope === 'messages'}
                onClick={() => {
                  pendingScrollActionRef.current = undefined
                  setSearchScope('messages')
                  setContextAnchor(undefined)
                  setSubmittedGlobalQuery(searchDraft.trim())
                }}
                style={{
                  flex: 1,
                  padding: '4px 0',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 11.5,
                  fontWeight: searchScope === 'messages' ? 600 : 400,
                  background: searchScope === 'messages' ? 'rgba(22, 132, 252, 0.12)' : 'rgba(15, 23, 42, 0.04)',
                  color: searchScope === 'messages' ? '#1684fc' : 'inherit',
                  cursor: 'pointer',
                }}
              >
                搜全部消息
              </button>
            </div>
          )}
        </div>

        {/* Native Conversation Rows */}
        <div
          role="listbox"
          aria-label="钉钉归档对话列表"
          style={{ flex: 1, overflowY: 'auto', padding: '2px 8px 12px', display: 'flex', flexDirection: 'column', gap: 2 }}
        >
          {chats.map(chat => {
            const isSelected = !globalSearchActive && selectedChat?.scope === chat.scope && selectedChat?.cid === chat.cid
            const title = chat.chat || '未命名会话'
            return (
              <button
                key={`${chat.scope}:${chat.cid}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-arkme-dingtalk-chat-row={`${chat.scope}:${chat.cid}`}
                onClick={() => handleSelectChat(chat)}
                style={{
                  width: '100%',
                  height: 58,
                  padding: '9px 10px',
                  borderRadius: 12,
                  border: 'none',
                  background: isSelected ? 'var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.09))' : 'transparent',
                  color: 'inherit',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  textAlign: 'left',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'background 120ms ease',
                }}
              >
                <AvatarCircle label={title} seed={`${chat.scope}:${chat.cid}`} size={38} group={chat.kind === 'group'} />
                <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                      {title}
                    </span>
                    {chat.kind === 'group' && (
                      <span style={{ fontSize: 9.5, padding: '0 4px', borderRadius: 4, background: 'rgba(100, 116, 139, 0.12)', color: 'var(--arkme-text-secondary, #64748b)', flexShrink: 0 }}>
                        群
                      </span>
                    )}
                    <span style={{ fontSize: 10.5, color: 'var(--arkme-text-secondary, #94a3b8)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                      {formatListTime(chat.lastAt)}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {formatChatPreview(chat)}
                  </div>
                </div>
              </button>
            )
          })}

          {chatsLoading && (
            <div style={{ padding: 14, textAlign: 'center', fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
              加载对话中…
            </div>
          )}
          {chatsError !== '' && (
            <div role="alert" style={{ padding: 10, fontSize: 12, color: '#dc2626' }}>
              {chatsError}{' '}
              <button
                type="button"
                onClick={() => { void loadChats(chatsFailedCursor) }}
                style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer' }}
              >
                {chatsError.includes('从头刷新') ? '从头刷新' : '重试'}
              </button>
            </div>
          )}
          {!chatsLoading && chatsError === '' && chats.length === 0 && !chatsCursor && (
            <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
              {summary?.state === 'importing' ? '首批对话正在入库，稍后刷新查看。' : '没有匹配的对话。'}
            </div>
          )}
          {!chatsLoading && chatsCursor && (
            <button
              type="button"
              onClick={() => { void loadChats(chatsCursor) }}
              style={{
                marginTop: 6,
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.12))',
                background: 'transparent',
                color: '#1684fc',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              加载更多对话
            </button>
          )}
        </div>
      </aside>

      {/* Right Column: Native Chronological Chat Window */}
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
        {/* Chat Header */}
        <header
          data-arkme-window-drag-region="conversation"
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
            {selectedChat && !globalSearchActive && !contextAnchor && (
              <AvatarCircle
                label={selectedChat.chat || '未命名会话'}
                seed={`${selectedChat.scope}:${selectedChat.cid}`}
                size={28}
                group={selectedChat.kind === 'group'}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {contextAnchor
                  ? `${contextAnchor.chatName || '对话'} · 上下文`
                  : globalSearchActive
                    ? `搜索「${submittedGlobalQuery}」`
                    : selectedChat?.chat || '钉钉聊天归档'}
              </h3>
              {selectedChat && !globalSearchActive && !contextAnchor && (
                <div style={{ fontSize: 11, color: 'var(--arkme-text-secondary, #64748b)' }}>
                  {selectedChat.kind === 'group' ? '钉钉群聊' : '钉钉单聊'} · {formatCount(selectedChat.count)} 条已归档
                </div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {contextAnchor ? (
              <button
                type="button"
                onClick={() => setContextAnchor(undefined)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: '1px solid rgba(22, 132, 252, 0.35)',
                  background: 'rgba(22, 132, 252, 0.08)',
                  color: '#1684fc',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                ← 返回对话
              </button>
            ) : !globalSearchActive && selectedChat && (
              <button
                type="button"
                aria-pressed={showChatSearch}
                onClick={() => setShowChatSearch(prev => !prev)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.12))',
                  background: showChatSearch || hasFilters ? 'rgba(22, 132, 252, 0.1)' : 'transparent',
                  color: showChatSearch || hasFilters ? '#1684fc' : 'inherit',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                查找记录
              </button>
            )}
          </div>
        </header>

        {/* On-demand In-Chat Search & Filter Strip (hidden by default for immersive chat view) */}
        {showChatSearch && !contextAnchor && !globalSearchActive && selectedChat && (
          <form
            autoComplete="off"
            onSubmit={event => {
              event.preventDefault()
              if (!invalidDate) setMsgFilters({ ...msgDraft })
            }}
            style={{
              padding: '10px 18px',
              background: 'var(--arkme-surface-card, #ffffff)',
              borderBottom: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="search"
                placeholder="查找本对话关键词"
                aria-label="查找本对话关键词"
                maxLength={100}
                value={msgDraft.q}
                onChange={event => setMsgDraft(prev => ({ ...prev, q: event.target.value }))}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: 12.5,
                }}
              />
              {selectedChat.kind === 'group' && (
                <input
                  type="text"
                  placeholder="按发言人筛选"
                  maxLength={64}
                  value={msgDraft.sender}
                  onChange={event => setMsgDraft(prev => ({ ...prev, sender: event.target.value }))}
                  style={{
                    width: 130,
                    padding: '6px 9px',
                    borderRadius: 8,
                    border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 12.5,
                  }}
                />
              )}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', flexShrink: 0 }}>
                <input type="checkbox" checked={hideNotifications} onChange={event => setHideNotifications(event.target.checked)} />
                隐藏办公通知
              </label>
              <button
                type="submit"
                disabled={invalidDate}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#1684fc',
                  color: '#ffffff',
                  fontSize: 12,
                  cursor: invalidDate ? 'not-allowed' : 'pointer',
                  opacity: invalidDate ? 0.5 : 1,
                }}
              >
                搜索
              </button>
              {hasFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setMsgDraft({ q: '', sender: '', start: '', end: '' })
                    setMsgFilters({ q: '', sender: '', start: '', end: '' })
                    setHideNotifications(false)
                  }}
                  style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 12 }}
                >
                  清除
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>起始日期</span>
                <input
                  type="date"
                  aria-label="起始日期"
                  value={msgDraft.start}
                  onChange={event => setMsgDraft(prev => ({ ...prev, start: event.target.value }))}
                  style={{ padding: '3px 7px', borderRadius: 6, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'transparent', color: 'inherit', fontSize: 11.5 }}
                />
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>结束日期</span>
                <input
                  type="date"
                  aria-label="结束日期"
                  value={msgDraft.end}
                  onChange={event => setMsgDraft(prev => ({ ...prev, end: event.target.value }))}
                  style={{ padding: '3px 7px', borderRadius: 6, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'transparent', color: 'inherit', fontSize: 11.5 }}
                />
              </label>
            </div>
            {invalidDate && <div role="alert" style={{ fontSize: 11.5, color: '#dc2626' }}>结束日期应晚于或等于起始日期。</div>}
          </form>
        )}

        {/* Chat Message Timeline */}
        <div
          ref={timelineScrollRef}
          style={{
            flex: 1,
            overflowY: 'auto',
            minHeight: 0,
            padding: '16px 22px 20px',
          }}
        >
          {/* Load Older Messages button at TOP of chronological chat */}
          {!contextAnchor && !globalSearchActive && !messagesLoading && messagesCursor && (
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <button
                type="button"
                onClick={() => { void loadMessages(messagesCursor) }}
                style={{
                  padding: '5px 14px',
                  borderRadius: 999,
                  border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.1))',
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

          {(contextAnchor ? contextLoading : messagesLoading) && (
            <div style={{ padding: 14, textAlign: 'center', fontSize: 12.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
              加载消息中…
            </div>
          )}

          {!contextAnchor && messagesError !== '' && (
            <div role="alert" style={{ padding: 12, textAlign: 'center', fontSize: 12.5, color: '#dc2626' }}>
              {messagesError}{' '}
              <button
                type="button"
                onClick={() => { void loadMessages(messagesFailedCursor) }}
                style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer' }}
              >
                {messagesError.includes('从头刷新') ? '从头刷新' : '重试'}
              </button>
            </div>
          )}

          {contextAnchor && contextError !== '' && (
            <div role="alert" style={{ padding: 12, textAlign: 'center', fontSize: 12.5, color: '#dc2626' }}>
              {contextError}{' '}
              <button
                type="button"
                onClick={() => { void loadContext(contextAnchor) }}
                style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer' }}
              >
                重试
              </button>
            </div>
          )}

          {/* Global cross-chat search results */}
          {globalSearchActive && !contextAnchor ? (
            <>
              {messages.map(item => (
                <GlobalSearchHitCard key={messageKey(item)} item={item} onOpenContext={setContextAnchor} />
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
            /* Native chronological left/right chat bubbles */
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
                : !selectedChat
                  ? summary?.state === 'importing'
                    ? '首批对话正在入库中，稍后点击刷新即可查看。'
                    : '请在左侧选择一个钉钉对话查看聊天记录。'
                  : '该对话暂无已入库消息。'}
            </div>
          )}
        </div>

        {/* Bottom Read-Only Footer Bar (matches native chat composer height/anchor) */}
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
      </div>
    </section>
  )
}
