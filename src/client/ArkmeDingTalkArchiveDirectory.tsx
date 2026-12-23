// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：侧边栏钉钉归档二级钻入目录)

import React, { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { CaretLeft } from '@phosphor-icons/react/dist/icons/CaretLeft'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import type {
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchiveTarget,
} from '../dingtalk-archive-contract.js'
import { ArkmeOverlayScrollArea } from './ArkmeOverlayScrollArea.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import {
  dingTalkArchiveDirectoryStore,
  dingTalkImportingPercent,
  isDingTalkImportStalled,
  useDingTalkArchiveDirectory,
  useDingTalkArchiveSummary,
} from './dingtalk-archive-store.js'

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

function formatChatPreview(chat: ArkmeDingTalkArchiveChat): string {
  const base = chat.lastText?.trim()
    || (chat.lastTyp && chat.lastTyp !== 'text' ? `[${TYPE_LABELS[chat.lastTyp] || '消息'}]` : '')
  if (base === '') {
    return `${chat.count.toLocaleString('zh-CN')} 条记录`
  }
  if (chat.kind === 'group' && chat.lastSender && chat.lastSender.trim() !== '') {
    return `${chat.lastSender.trim()}: ${base}`
  }
  return base
}

export function ArkmeDingTalkArchiveDirectory({
  accountKey,
  activeTarget,
  onBack,
  onSelectChat,
  onSearchAllMessages,
}: {
  accountKey: string
  activeTarget?: ArkmeDingTalkArchiveTarget | undefined
  onBack: () => void
  onSelectChat: (chat: ArkmeDingTalkArchiveChat) => void
  onSearchAllMessages: (query: string) => void
}) {
  const { summary, refresh: refreshSummary } = useDingTalkArchiveSummary(accountKey, true, true)
  const state = useDingTalkArchiveDirectory(accountKey, true)
  const [searchScope, setSearchScope] = useState<'chats' | 'messages'>('chats')
  const [searchDraft, setSearchDraft] = useState('')
  const [justCompleted, setJustCompleted] = useState(false)
  const wasImportingRef = useRef(false)

  useEffect(() => {
    setSearchScope('chats')
    setSearchDraft('')
    setJustCompleted(false)
    wasImportingRef.current = false
  }, [accountKey])

  useEffect(() => {
    if (summary?.state === 'importing') {
      wasImportingRef.current = true
      setJustCompleted(false)
    } else if (summary?.state === 'ready' && wasImportingRef.current) {
      wasImportingRef.current = false
      setJustCompleted(true)
      void dingTalkArchiveDirectoryStore.load(accountKey, {
        query: searchScope === 'chats' ? searchDraft.trim() : '',
        force: true,
      })
    }
  }, [accountKey, searchDraft, searchScope, summary?.state])

  useEffect(() => {
    if (searchScope !== 'chats') return
    const trimmed = searchDraft.trim()
    if (trimmed === state.query) return
    const timer = setTimeout(() => {
      void dingTalkArchiveDirectoryStore.load(accountKey, { query: trimmed, force: true })
    }, 220)
    return () => { clearTimeout(timer) }
  }, [accountKey, searchDraft, searchScope, state.query])

  const importing = summary?.state === 'importing'
  const pct = summary ? dingTalkImportingPercent(summary) : 0
  const stalled = summary ? isDingTalkImportStalled(summary) : false
  const activeChatKey = activeTarget?.kind === 'chat'
    ? `${activeTarget.chat.scope}:${activeTarget.chat.cid}`
    : undefined

  const handleRefresh = () => {
    void refreshSummary(true)
    void dingTalkArchiveDirectoryStore.load(accountKey, {
      query: searchScope === 'chats' ? searchDraft.trim() : '',
      force: true,
    })
  }

  const handleSubmitSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = searchDraft.trim()
    if (searchScope === 'messages') {
      if (trimmed !== '') onSearchAllMessages(trimmed)
      return
    }
    void dingTalkArchiveDirectoryStore.load(accountKey, { query: trimmed, force: true })
  }

  return (
    <section
      data-sensitive="true"
      data-sentry-block="true"
      data-arkme-dingtalk-archive-directory="true"
      aria-label={tr('钉钉归档')}
      style={styles.shell}
    >
      <header style={styles.header}>
        <button
          type="button"
          onClick={onBack}
          aria-label={tr('返回对话列表')}
          data-arkme-dingtalk-directory-back="true"
          style={styles.backButton}
        >
          <CaretLeft size={16} weight="bold" aria-hidden />
          <span style={styles.headerTitle}>{tr('钉钉归档')}</span>
        </button>
        <button
          type="button"
          onClick={handleRefresh}
          aria-label={tr('刷新钉钉归档列表')}
          title={tr('刷新')}
          style={styles.iconButton}
        >
          <ArrowClockwise size={15} aria-hidden />
        </button>
      </header>

      {importing && summary && (
        <div style={styles.importingBanner}>
          <div style={styles.importingTop}>
            <span style={{ fontWeight: 600, color: '#1684fc' }}>
              {summary.uploadingTotal > 0 ? `导入中 ${pct}%` : '导入中'}
            </span>
            <span style={{ color: arkmeTheme.secondary, fontVariantNumeric: 'tabular-nums' }}>
              {summary.uploadingTotal > 0
                ? `${summary.uploadingReceived.toLocaleString('zh-CN')} / ${summary.uploadingTotal.toLocaleString('zh-CN')} 条`
                : `已入库 ${summary.uploadingReceived.toLocaleString('zh-CN')} 条`}
            </span>
          </div>
          <div style={styles.progressTrack} aria-hidden>
            <div
              style={{
                height: '100%',
                width: `${Math.max(summary.uploadingReceived > 0 ? 3 : 0, pct)}%`,
                background: stalled ? '#f59e0b' : '#1684fc',
                borderRadius: 999,
                transition: 'width 260ms ease',
              }}
            />
          </div>
          {stalled && (
            <div style={{ fontSize: 11, color: '#b45309' }}>
              已超过 90 秒无新增，请保持导入页在线
            </div>
          )}
        </div>
      )}

      {justCompleted && (
        <div style={styles.completedBanner}>
          <span>导入已完成，原件与历史对话均已就绪。</span>
          <button
            type="button"
            onClick={() => setJustCompleted(false)}
            style={styles.dismissBtn}
          >
            知道了
          </button>
        </div>
      )}

      <div style={styles.controls}>
        <form onSubmit={handleSubmitSearch} style={styles.searchWrap}>
          <MagnifyingGlass size={14} style={{ color: arkmeTheme.tertiary, flex: 'none' }} aria-hidden />
          <input
            type="search"
            value={searchDraft}
            onChange={event => {
              const next = event.target.value
              setSearchDraft(next)
              if (next.trim() === '' && searchScope === 'messages') {
                setSearchScope('chats')
              }
            }}
            placeholder={searchScope === 'messages' ? tr('输入关键词后回车搜全部消息') : tr('搜索钉钉对话或消息')}
            aria-label={tr('搜索钉钉归档')}
            style={styles.searchInput}
          />
        </form>
        {searchDraft.trim() !== '' && (
          <div role="tablist" aria-label={tr('搜索范围')} style={styles.filterTabs}>
            <button
              type="button"
              role="tab"
              aria-selected={searchScope === 'chats'}
              onClick={() => {
                setSearchScope('chats')
                void dingTalkArchiveDirectoryStore.load(accountKey, { query: searchDraft.trim(), force: true })
              }}
              style={{ ...styles.filterTab, ...(searchScope === 'chats' ? styles.filterTabActive : {}) }}
            >
              {tr('找对话')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={searchScope === 'messages'}
              onClick={() => {
                setSearchScope('messages')
                onSearchAllMessages(searchDraft.trim())
              }}
              style={{ ...styles.filterTab, ...(searchScope === 'messages' ? styles.filterTabActive : {}) }}
            >
              {tr('搜全部消息')}
            </button>
          </div>
        )}
      </div>

      <ArkmeOverlayScrollArea style={styles.list} role="tree" aria-label={tr('钉钉归档会话列表')}>
        {state.status === 'loading' && state.chats.length === 0 && (
          <div style={styles.emptyState}>{tr('正在加载钉钉归档会话…')}</div>
        )}

        {state.error !== '' && (
          <div style={styles.emptyState}>
            <div style={{ color: '#c2413b' }}>{state.error}</div>
            <button
              type="button"
              onClick={() => {
                void dingTalkArchiveDirectoryStore.load(accountKey, {
                  query: searchScope === 'chats' ? searchDraft.trim() : '',
                  ...(state.stale ? {} : state.failedCursor ? { cursor: state.failedCursor } : {}),
                  force: true,
                })
              }}
              style={styles.retryButton}
            >
              {state.stale ? tr('从头刷新') : tr('重试')}
            </button>
          </div>
        )}

        {state.status === 'ready' && state.error === '' && state.chats.length === 0 && (
          <div style={styles.emptyState}>
            {importing
              ? tr('首批对话正在入库中，稍后点击刷新即可查看')
              : searchDraft.trim() !== ''
                ? tr('未找到匹配的钉钉对话')
                : tr('暂无钉钉归档对话')}
          </div>
        )}

        {state.chats.map(chat => {
          const chatKey = `${chat.scope}:${chat.cid}`
          const selected = activeChatKey === chatKey
          const title = chat.chat || tr('未命名对话')
          const isGroup = chat.kind === 'group'
          const timeText = formatListTime(chat.lastAt)
          return (
            <button
              key={chatKey}
              type="button"
              role="treeitem"
              aria-selected={selected}
              data-arkme-dingtalk-chat={chat.cid}
              onClick={() => onSelectChat(chat)}
              style={{ ...styles.conversationRow, ...(selected ? styles.rowActive : {}) }}
            >
              <span
                aria-hidden
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: isGroup ? 9 : 999,
                  background: isGroup ? '#0ea5a4' : avatarColor(chatKey),
                  color: '#ffffff',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 14,
                  fontWeight: 600,
                  flexShrink: 0,
                  userSelect: 'none',
                }}
              >
                {avatarInitial(title, isGroup ? '群' : '聊')}
              </span>
              <span style={styles.rowBody}>
                <span style={styles.rowTop}>
                  <span style={styles.rowName}>{title}</span>
                  {isGroup && <span style={styles.badge}>{tr('群')}</span>}
                  {timeText !== '' && <span style={styles.rowTime}>{timeText}</span>}
                </span>
                <span style={styles.rowSub}>{formatChatPreview(chat)}</span>
              </span>
            </button>
          )
        })}

        {state.cursor && state.status !== 'loading' && (
          <button
            type="button"
            disabled={state.loadingMore}
            data-arkme-dingtalk-load-more="true"
            onClick={() => {
              void dingTalkArchiveDirectoryStore.load(accountKey, {
                query: state.query,
                cursor: state.cursor,
              })
            }}
            style={styles.expandButton}
          >
            {state.loadingMore ? tr('正在加载更多…') : tr('加载更多对话')}
          </button>
        )}
      </ArkmeOverlayScrollArea>
    </section>
  )
}

const styles: Record<string, CSSProperties> = {
  shell: {
    position: 'relative',
    width: '100%',
    height: '100%',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
  },
  header: {
    flex: 'none',
    minHeight: 54,
    padding: '10px 12px 6px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    boxSizing: 'border-box',
  },
  backButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 6px',
    marginLeft: -6,
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    cursor: 'pointer',
    font: 'inherit',
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: 600,
    lineHeight: '22px',
  },
  iconButton: {
    width: 28,
    height: 28,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.secondary,
    cursor: 'pointer',
  },
  importingBanner: {
    flex: 'none',
    margin: '0 12px 8px',
    padding: '8px 10px',
    borderRadius: 9,
    background: 'rgba(22, 132, 252, 0.08)',
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
  },
  importingTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: 11.5,
  },
  progressTrack: {
    height: 4,
    borderRadius: 999,
    background: 'rgba(22, 132, 252, 0.16)',
    overflow: 'hidden',
  },
  completedBanner: {
    flex: 'none',
    margin: '0 12px 8px',
    padding: '7px 10px',
    borderRadius: 9,
    background: 'rgba(16, 185, 129, 0.12)',
    color: '#047857',
    fontSize: 11.5,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dismissBtn: {
    border: 0,
    background: 'transparent',
    color: '#047857',
    fontWeight: 600,
    fontSize: 11.5,
    cursor: 'pointer',
    padding: 0,
    flexShrink: 0,
  },
  controls: {
    flex: 'none',
    padding: '0 12px 8px',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  searchWrap: {
    height: 32,
    padding: '0 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.input,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: 'none',
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
  },
  filterTabs: {
    display: 'flex',
    gap: 4,
    padding: 3,
    borderRadius: 9,
    background: arkmeTheme.subtle,
  },
  filterTab: {
    flex: 1,
    height: 26,
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
  filterTabActive: {
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
  },
  list: {
    flex: 1,
    minHeight: 0,
    padding: '0 8px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  conversationRow: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 10px',
    border: 0,
    borderRadius: 10,
    background: 'transparent',
    color: arkmeTheme.text,
    textAlign: 'left',
    cursor: 'pointer',
    font: 'inherit',
    boxSizing: 'border-box',
  },
  rowActive: {
    background: arkmeTheme.active,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  rowTop: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  rowName: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 13,
    fontWeight: 500,
  },
  badge: {
    flex: 'none',
    fontSize: 10,
    padding: '1px 5px',
    borderRadius: 4,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  rowTime: {
    flex: 'none',
    fontSize: 11,
    color: arkmeTheme.tertiary,
    fontVariantNumeric: 'tabular-nums',
  },
  rowSub: {
    fontSize: 11.5,
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  emptyState: {
    padding: '24px 14px',
    textAlign: 'center',
    fontSize: 12.5,
    color: arkmeTheme.secondary,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 8,
  },
  retryButton: {
    padding: '5px 12px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  expandButton: {
    margin: '6px 4px',
    padding: '8px 12px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
    textAlign: 'center',
  },
}
