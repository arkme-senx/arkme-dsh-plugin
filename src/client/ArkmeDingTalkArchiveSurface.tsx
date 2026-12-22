// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import React, { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ArkmeDingTalkArchiveAttachment,
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveDownloadChunkResult,
  ArkmeDingTalkArchiveMessage,
  ArkmeDingTalkArchivePage,
  ArkmeDingTalkChatKind,
} from '../dingtalk-archive-contract.js'
import { callArkme } from './api.js'
import {
  dingTalkImportingPercent,
  isDingTalkImportStalled,
  useDingTalkArchiveSummary,
} from './dingtalk-archive-store.js'

const CHUNK_SIZE = 512 * 1024
const MAX_IN_MEMORY_DOWNLOAD = 128 * 1024 * 1024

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

const dayFormatter = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const clockFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${formatCount(bytes)} B`
  const i = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** i).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`
}

function formatDate(ts: number): string {
  return ts > 0 ? dayFormatter.format(ts) : ''
}

function formatClock(ts: number): string {
  return ts > 0 ? clockFormatter.format(ts) : ''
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

function AttachmentCard({ item }: { item: ArkmeDingTalkArchiveAttachment }) {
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
        padding: '7px 10px',
        borderRadius: 8,
        background: 'rgba(22, 132, 252, 0.06)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        fontSize: 12.5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          📎 {item.name}{item.size > 0 ? ` (${formatSize(item.size)})` : ''}
        </span>
        {item.available ? (
          <button
            type="button"
            disabled={downloading}
            onClick={() => { void handleDownload() }}
            style={{
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid rgba(22, 132, 252, 0.4)',
              background: '#ffffff',
              color: '#1684fc',
              fontSize: 12,
              cursor: downloading ? 'wait' : 'pointer',
              flexShrink: 0,
            }}
          >
            {downloading ? '下载校验中…' : '下载原件'}
          </button>
        ) : (
          <span style={{ fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', flexShrink: 0 }}>
            {item.reason || '未取得原件'}
          </span>
        )}
      </div>
      {error !== '' && <div role="alert" style={{ fontSize: 11.5, color: '#dc2626' }}>{error}</div>}
    </div>
  )
}

function MessageCard({
  item,
  highlighted,
  showChat,
  onJumpContext,
}: {
  item: ArkmeDingTalkArchiveMessage
  highlighted: boolean
  showChat: boolean
  onJumpContext: (target: { scope: string; cid: string; around: string; chatName: string }) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const longText = item.text.length > 800 && !expanded
  const displayText = longText ? `${item.text.slice(0, 800)}…` : item.text
  const typeLabel = TYPE_LABELS[item.typ] || '消息'

  return (
    <article
      data-arkme-dingtalk-message={item.mid}
      style={{
        marginBottom: 10,
        padding: '11px 14px',
        borderRadius: 11,
        border: highlighted ? '1px solid #3b82f6' : '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
        background: highlighted ? 'rgba(59, 130, 246, 0.07)' : 'var(--arkme-surface-card, #ffffff)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
        <strong style={{ color: 'var(--arkme-text-primary, #1e293b)', fontWeight: 600 }}>
          {item.sender || '未知发言人'}
        </strong>
        {!item.senderKey && item.sender !== '' && <span style={{ fontSize: 11 }}>身份待核</span>}
        {showChat && (
          <span style={{ padding: '1px 6px', borderRadius: 6, background: 'rgba(100, 116, 139, 0.1)', fontSize: 11.5 }}>
            {item.chat || '未命名会话'}
          </span>
        )}
        <time style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>{formatClock(item.sentAt)}</time>
      </div>
      {item.text !== '' ? (
        <p style={{ margin: '7px 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.65, fontSize: 13.5, overflowWrap: 'anywhere' }}>
          {displayText}
          {longText && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              style={{ marginLeft: 6, border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 12.5 }}
            >
              展开全文
            </button>
          )}
        </p>
      ) : (
        <p style={{ margin: '7px 0 0', fontSize: 12.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
          [{typeLabel}]{item.display === 'placeholder' ? ' 仅保留消息类型' : ''}
        </p>
      )}
      {item.attachments.map((att, index) => <AttachmentCard key={`${att.sha256 || att.name}-${index}`} item={att} />)}
      <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
        {item.typ !== 'text' && <span>{typeLabel}</span>}
        {item.thread && <span>含话题</span>}
        {item.forwardCount !== undefined && item.forwardCount > 0 && <span>转发 {formatCount(item.forwardCount)} 项</span>}
        {item.replyTo && (
          <button
            type="button"
            onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.replyTo!, chatName: item.chat })}
            style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11.5 }}
          >
            查看引用
          </button>
        )}
        {!highlighted && (
          <button
            type="button"
            onClick={() => onJumpContext({ scope: item.scope, cid: item.cid, around: item.mid, chatName: item.chat })}
            style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11.5 }}
          >
            查看上下文
          </button>
        )}
      </div>
    </article>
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
  const [kind, setKind] = useState<'all' | ArkmeDingTalkChatKind>('all')
  const [chatSearchDraft, setChatSearchDraft] = useState('')
  const [chatQuery, setChatQuery] = useState('')
  const [chats, setChats] = useState<ArkmeDingTalkArchiveChat[]>([])
  const [chatsCursor, setChatsCursor] = useState<string | undefined>(undefined)
  const [chatsFailedCursor, setChatsFailedCursor] = useState<string | undefined>(undefined)
  const [chatsLoading, setChatsLoading] = useState(false)
  const [chatsError, setChatsError] = useState('')
  const [selectedChat, setSelectedChat] = useState<ArkmeDingTalkArchiveChat | undefined>(undefined)

  const [msgDraft, setMsgDraft] = useState({ q: '', sender: '', start: '', end: '' })
  const [msgFilters, setMsgFilters] = useState({ q: '', sender: '', start: '', end: '' })
  const [showAdvanced, setShowAdvanced] = useState(false)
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

  useEffect(() => {
    if (!summary) return
    if (wasImportingRef.current && summary.state === 'ready') setJustCompleted(true)
    wasImportingRef.current = summary.state === 'importing'
  }, [summary])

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
          ...(kind === 'all' ? {} : { kind }),
          ...(chatQuery !== '' ? { q: chatQuery } : {}),
          ...(cursor ? { cursor } : {}),
          includeUploading: true,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setChats(prev => {
        if (!cursor) return page.items
        const seen = new Set(prev.map(c => `${c.scope}:${c.cid}`))
        return [...prev, ...page.items.filter(c => !seen.has(`${c.scope}:${c.cid}`))]
      })
      setChatsCursor(page.cursor)
    } catch (err) {
      if (!controller.signal.aborted) {
        setChatsError(safeErrorText(err))
        setChatsFailedCursor(isStaleError(err) ? undefined : cursor)
      }
    } finally {
      if (!controller.signal.aborted) setChatsLoading(false)
    }
  }, [kind, chatQuery])

  const loadMessages = useCallback(async (cursor?: string) => {
    msgsReqRef.current?.abort()
    const controller = new AbortController()
    msgsReqRef.current = controller
    if (!cursor) {
      setMessages([])
      setMessagesCursor(undefined)
    }
    setMessagesLoading(true)
    setMessagesError('')
    setMessagesFailedCursor(undefined)
    try {
      const from = msgFilters.start ? new Date(`${msgFilters.start}T00:00:00.000`).getTime() : undefined
      const to = msgFilters.end ? new Date(`${msgFilters.end}T23:59:59.999`).getTime() : undefined
      const page = await callArkme<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>>(
        'dingtalk.archive.messages',
        {
          ...(selectedChat ? { scope: selectedChat.scope, cid: selectedChat.cid } : {}),
          ...(msgFilters.q.trim() ? { q: msgFilters.q.trim() } : {}),
          ...(msgFilters.sender.trim() ? { sender: msgFilters.sender.trim() } : {}),
          ...(from && Number.isFinite(from) ? { from } : {}),
          ...(to && Number.isFinite(to) ? { to } : {}),
          hideNotifications,
          includeUploading: true,
          ...(cursor ? { cursor } : {}),
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setMessages(prev => {
        if (!cursor) return page.items
        const seen = new Set(prev.map(messageKey))
        return [...prev, ...page.items.filter(m => !seen.has(messageKey(m)))]
      })
      setMessagesCursor(page.cursor)
    } catch (err) {
      if (!controller.signal.aborted) {
        setMessagesError(safeErrorText(err))
        setMessagesFailedCursor(isStaleError(err) ? undefined : cursor)
      }
    } finally {
      if (!controller.signal.aborted) setMessagesLoading(false)
    }
  }, [selectedChat, msgFilters, hideNotifications])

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
    setContextAnchor(undefined)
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
    void loadContext(contextAnchor)
    return () => { ctxReqRef.current?.abort() }
  }, [hasLoadedOnce, contextAnchor, loadContext])

  const handleRefreshAll = () => {
    setJustCompleted(false)
    void refreshSummary(true)
    void loadChats()
    if (contextAnchor) void loadContext(contextAnchor)
    else void loadMessages()
  }

  const invalidDate = msgDraft.start !== '' && msgDraft.end !== '' && msgDraft.start > msgDraft.end
  const hasFilters = !!(msgFilters.q || msgFilters.sender || msgFilters.start || msgFilters.end || hideNotifications)
  const pct = summary ? dingTalkImportingPercent(summary) : 0
  const stalled = summary ? isDingTalkImportStalled(summary) : false

  return (
    <section
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-surface="true"
      aria-label="钉钉聊天私人归档"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 0,
        background: 'var(--arkme-surface-bg, #f8fafc)',
        color: 'var(--arkme-text-primary, #0f172a)',
      }}
    >
      <header
        data-arkme-window-drag-region="conversation"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 18px',
          borderBottom: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
          background: 'var(--arkme-surface-card, #ffffff)',
          flexShrink: 0,
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            aria-hidden
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: '#1684fc',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            钉
          </span>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>钉钉聊天归档</h2>
          <span style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 999, background: 'rgba(22, 132, 252, 0.1)', color: '#1684fc' }}>
            🔒 仅本人可见 · 只读
          </span>
        </div>
        <button
          type="button"
          onClick={handleRefreshAll}
          style={{
            padding: '5px 11px',
            borderRadius: 8,
            border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.12))',
            background: 'transparent',
            color: 'inherit',
            fontSize: 12.5,
            cursor: 'pointer',
          }}
        >
          刷新
        </button>
      </header>

      {summary?.state === 'importing' && (
        <div
          data-arkme-dingtalk-live-banner="importing"
          style={{
            margin: '10px 16px 0',
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid rgba(22, 132, 252, 0.28)',
            background: 'rgba(22, 132, 252, 0.07)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
            <strong>
              正在导入钉钉聊天 · 已入库 {formatCount(summary.uploadingReceived)} / {formatCount(summary.uploadingTotal)} 条（{pct}%）
              {stalled ? ' · 暂未检测到新增（可能已暂停或核验中）' : ''}
            </strong>
            <button
              type="button"
              onClick={handleRefreshAll}
              style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}
            >
              刷新最新内容
            </button>
          </div>
          <div style={{ height: 5, borderRadius: 999, background: 'rgba(22, 132, 252, 0.16)', overflow: 'hidden' }}>
            <div
              style={{
                height: '100%',
                width: `${Math.max(summary.uploadingReceived > 0 ? 3 : 0, pct)}%`,
                background: stalled ? '#f59e0b' : '#1684fc',
                transition: 'width 260ms ease',
              }}
            />
          </div>
          <span style={{ fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
            已入库的会话和消息可提前查阅，搜索与计数在导入完成前尚不完整；原件随核验完成后可下载。
          </span>
        </div>
      )}

      {justCompleted && summary?.state === 'ready' && (
        <div
          data-arkme-dingtalk-live-banner="completed"
          style={{
            margin: '10px 16px 0',
            padding: '9px 14px',
            borderRadius: 10,
            border: '1px solid rgba(22, 163, 74, 0.28)',
            background: 'rgba(22, 163, 74, 0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 13,
            flexShrink: 0,
          }}
        >
          <span>钉钉聊天导入已完成，当前归档已全部核验就绪。</span>
          <button
            type="button"
            onClick={handleRefreshAll}
            style={{ border: 'none', background: 'none', color: '#15803d', cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}
          >
            刷新列表
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 270px) minmax(0, 1fr)', flex: 1, minHeight: 0 }}>
        {/* Left: Chat List */}
        <aside
          style={{
            borderRight: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.08))',
            background: 'var(--arkme-surface-card, #ffffff)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 12,
            minHeight: 0,
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4, padding: 3, borderRadius: 8, background: 'rgba(100, 116, 139, 0.09)' }}>
            {([['all', '全部'], ['direct', '单聊'], ['group', '群聊']] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={kind === value}
                onClick={() => setKind(value)}
                style={{
                  padding: '4px 0',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 12,
                  fontWeight: kind === value ? 600 : 400,
                  background: kind === value ? '#ffffff' : 'transparent',
                  color: kind === value ? '#1684fc' : 'inherit',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <form
            autoComplete="off"
            onSubmit={event => {
              event.preventDefault()
              setChatQuery(chatSearchDraft.trim())
            }}
            style={{ display: 'flex', gap: 6 }}
          >
            <input
              type="search"
              placeholder="查找会话"
              aria-label="查找会话"
              maxLength={100}
              value={chatSearchDraft}
              onChange={event => {
                setChatSearchDraft(event.target.value)
                if (event.target.value === '') setChatQuery('')
              }}
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 9px',
                borderRadius: 8,
                border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                background: 'transparent',
                color: 'inherit',
                fontSize: 12.5,
              }}
            />
          </form>
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
            <button
              type="button"
              aria-pressed={!selectedChat}
              onClick={() => setSelectedChat(undefined)}
              style={{
                textAlign: 'left',
                padding: '9px 10px',
                borderRadius: 8,
                border: 'none',
                background: !selectedChat ? 'rgba(22, 132, 252, 0.12)' : 'transparent',
                color: !selectedChat ? '#1684fc' : 'inherit',
                fontWeight: !selectedChat ? 600 : 500,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              全部消息
            </button>
            {chats.map(chat => {
              const isSelected = selectedChat?.scope === chat.scope && selectedChat?.cid === chat.cid
              return (
                <button
                  key={`${chat.scope}:${chat.cid}`}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedChat(chat)}
                  style={{
                    textAlign: 'left',
                    padding: '9px 10px',
                    borderRadius: 8,
                    border: 'none',
                    background: isSelected ? 'rgba(22, 132, 252, 0.12)' : 'transparent',
                    color: isSelected ? '#1684fc' : 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {chat.kind === 'group' ? '👥 ' : '👤 '}{chat.chat || '未命名会话'}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    {formatCount(chat.count)} 条{chat.lastAt > 0 ? ` · ${formatDate(chat.lastAt)}` : ''}
                  </div>
                </button>
              )
            })}
            {chatsLoading && <div style={{ padding: 12, textAlign: 'center', fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>加载会话中…</div>}
            {chatsError !== '' && (
              <div role="alert" style={{ padding: 10, fontSize: 12, color: '#dc2626' }}>
                {chatsError}{' '}
                <button type="button" onClick={() => { void loadChats(chatsFailedCursor) }} style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer' }}>
                  {chatsError.includes('从头刷新') ? '从头刷新' : '重试'}
                </button>
              </div>
            )}
            {!chatsLoading && chatsError === '' && chats.length === 0 && !chatsCursor && (
              <div style={{ padding: 16, textAlign: 'center', fontSize: 12, color: 'var(--arkme-text-secondary, #64748b)' }}>
                {summary?.state === 'importing' ? '首批会话正在入库，稍后刷新查看。' : '当前列表中没有会话。'}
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
                加载更多会话
              </button>
            )}
          </div>
        </aside>

        {/* Right: Messages */}
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {contextAnchor ? `${contextAnchor.chatName || '会话'} · 上下文` : selectedChat?.chat || '全部消息'}
            </h3>
            {contextAnchor ? (
              <button
                type="button"
                onClick={() => setContextAnchor(undefined)}
                style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', fontSize: 12.5, fontWeight: 500 }}
              >
                ← 返回列表
              </button>
            ) : (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, cursor: 'pointer', flexShrink: 0 }}>
                <input type="checkbox" checked={hideNotifications} onChange={event => setHideNotifications(event.target.checked)} />
                隐藏办公通知
              </label>
            )}
          </div>

          {!contextAnchor && (
            <form
              autoComplete="off"
              onSubmit={event => {
                event.preventDefault()
                if (!invalidDate) setMsgFilters({ ...msgDraft })
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}
            >
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="search"
                  placeholder="搜索消息关键词"
                  aria-label="搜索消息"
                  maxLength={100}
                  value={msgDraft.q}
                  onChange={event => setMsgDraft(prev => ({ ...prev, q: event.target.value }))}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                    background: 'var(--arkme-surface-card, #ffffff)',
                    color: 'inherit',
                    fontSize: 13,
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowAdvanced(prev => !prev)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                    background: showAdvanced ? 'rgba(22, 132, 252, 0.1)' : 'transparent',
                    color: showAdvanced ? '#1684fc' : 'inherit',
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  筛选
                </button>
                <button
                  type="submit"
                  disabled={invalidDate}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: '#1684fc',
                    color: '#ffffff',
                    fontSize: 12.5,
                    fontWeight: 500,
                    cursor: invalidDate ? 'not-allowed' : 'pointer',
                    opacity: invalidDate ? 0.5 : 1,
                  }}
                >
                  搜索
                </button>
              </div>
              {showAdvanced && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, fontSize: 12 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    发言人
                    <input
                      type="text"
                      maxLength={64}
                      placeholder="按昵称筛选"
                      value={msgDraft.sender}
                      onChange={event => setMsgDraft(prev => ({ ...prev, sender: event.target.value }))}
                      style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'var(--arkme-surface-card, #ffffff)', color: 'inherit' }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    起始日期
                    <input
                      type="date"
                      value={msgDraft.start}
                      onChange={event => setMsgDraft(prev => ({ ...prev, start: event.target.value }))}
                      style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'var(--arkme-surface-card, #ffffff)', color: 'inherit' }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    结束日期
                    <input
                      type="date"
                      value={msgDraft.end}
                      onChange={event => setMsgDraft(prev => ({ ...prev, end: event.target.value }))}
                      style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))', background: 'var(--arkme-surface-card, #ffffff)', color: 'inherit' }}
                    />
                  </label>
                </div>
              )}
              {invalidDate && <div role="alert" style={{ fontSize: 12, color: '#dc2626' }}>结束日期应晚于或等于起始日期。</div>}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)' }}>
                <span>按本地时间从新到旧排列 · 只读</span>
                <div style={{ display: 'flex', gap: 10 }}>
                  {selectedChat && (
                    <button type="button" onClick={() => setSelectedChat(undefined)} style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11.5 }}>
                      查看全部消息
                    </button>
                  )}
                  {hasFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setMsgDraft({ q: '', sender: '', start: '', end: '' })
                        setMsgFilters({ q: '', sender: '', start: '', end: '' })
                        setHideNotifications(false)
                      }}
                      style={{ border: 'none', background: 'none', color: '#1684fc', cursor: 'pointer', padding: 0, fontSize: 11.5 }}
                    >
                      清除筛选
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}

          <div style={{ flex: 1, overflowY: 'auto', minHeight: 0, paddingRight: 4 }}>
            {(contextAnchor ? contextItems : messages).map((item, idx, list) => {
              const day = formatDate(item.sentAt)
              const showDay = idx === 0 || day !== formatDate(list[idx - 1]!.sentAt)
              const highlighted = contextAnchor !== undefined
                && item.scope === contextAnchor.scope
                && item.cid === contextAnchor.cid
                && item.mid === contextAnchor.around
              return (
                <React.Fragment key={messageKey(item)}>
                  {showDay && (
                    <div style={{ textAlign: 'center', fontSize: 11.5, color: 'var(--arkme-text-secondary, #64748b)', padding: '10px 0 8px' }}>
                      {day}
                    </div>
                  )}
                  <MessageCard
                    item={item}
                    highlighted={highlighted}
                    showChat={!selectedChat && !contextAnchor}
                    onJumpContext={setContextAnchor}
                  />
                </React.Fragment>
              )
            })}

            {(contextAnchor ? contextLoading : messagesLoading) && (
              <div style={{ padding: 16, textAlign: 'center', fontSize: 12.5, color: 'var(--arkme-text-secondary, #64748b)' }}>加载消息中…</div>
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

            {!contextAnchor && !messagesLoading && messagesError === '' && messages.length === 0 && !messagesCursor && (
              <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--arkme-text-secondary, #64748b)' }}>
                {hasFilters || selectedChat
                  ? '当前已导入内容中没有匹配的消息，请调整筛选条件。'
                  : summary?.state === 'importing'
                    ? '消息正在入库中，稍后点击刷新即可查看。'
                    : '还没有可查阅的钉钉消息。'}
              </div>
            )}

            {!contextAnchor && !messagesLoading && messagesCursor && (
              <div style={{ textAlign: 'center', padding: '8px 0 18px' }}>
                <button
                  type="button"
                  onClick={() => { void loadMessages(messagesCursor) }}
                  style={{
                    padding: '6px 16px',
                    borderRadius: 8,
                    border: '1px solid var(--arkme-border-subtle, rgba(15, 23, 42, 0.14))',
                    background: 'var(--arkme-surface-card, #ffffff)',
                    color: '#1684fc',
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  加载更多
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
