// PARITY_SPEC: docs/feature-parity/wechat-import-sidebar-entry.md (跨端对齐必读：微信导入只读会话详情、消息筛选、安全媒体渲染与衍生页)
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react/dist/icons/ArrowSquareOut'
import { Info } from '@phosphor-icons/react/dist/icons/Info'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type {
  ArkmeSourceItem,
  ArkmeWechatCallFilter,
  ArkmeWechatMessageFilter,
  ArkmeWechatPhone,
  ArkmeWechatPhonePage,
} from '../types.js'
import type {
  ArkmeWechatOpenBoundChatResult,
  ArkmeWechatUiCommonGroupFriend,
  ArkmeWechatUiCommonGroupPage,
  ArkmeWechatUiConversation,
  ArkmeWechatUiConversationDetail,
  ArkmeWechatUiGroupMember,
  ArkmeWechatUiGroupMemberPage,
  ArkmeWechatUiMessage,
  ArkmeWechatUiMessagePage,
} from '../wechat-import-contract.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { arkmeContentMediaUrl } from './ArkmeRichContent.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import { useArkmeAvatarImage } from './use-arkme-avatar-image.js'
import {
  formatWechatDuration,
  formatWechatFullDateTime,
  formatWechatImportMessage,
} from './wechat-import-text.js'

export type ArkmeWechatImportTarget =
  | { kind: 'conversation'; conversation: ArkmeWechatUiConversation }
  | { kind: 'phones' }
  | { kind: 'common-groups' }

const MESSAGE_FILTERS: ReadonlyArray<{ id: ArkmeWechatMessageFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'emoji', label: '表情' },
  { id: 'voice', label: '语音' },
  { id: 'video', label: '视频' },
  { id: 'call', label: '通话' },
  { id: 'chat_record', label: '聊天记录' },
  { id: 'reply', label: '引用' },
  { id: 'location', label: '位置' },
]

function dedupeChronologicalMessages(
  olderIncomingDesc: readonly ArkmeWechatUiMessage[],
  existingAsc: readonly ArkmeWechatUiMessage[],
): ArkmeWechatUiMessage[] {
  // Backend returns orig_sa DESC per page; reverse only each incoming page and prepend to preserve server order.
  const olderAsc = [...olderIncomingDesc].reverse()
  const seen = new Set<string>()
  const result: ArkmeWechatUiMessage[] = []
  for (const item of olderAsc) {
    if (seen.has(item.recordId)) continue
    seen.add(item.recordId)
    result.push(item)
  }
  for (const item of existingAsc) {
    if (seen.has(item.recordId)) continue
    seen.add(item.recordId)
    result.push(item)
  }
  return result
}

function mediaUrlForRef(mediaRef: string): string {
  return arkmeContentMediaUrl({
    kind: 'file',
    mediaRef,
    fileName: 'wechat-media',
    mimeType: 'application/octet-stream',
    size: 0,
    sortOrder: 0,
  })
}

function WechatInlineImage({
  imageRef,
  alt,
  isEmoji,
  onPreview,
}: {
  imageRef: string
  alt: string
  isEmoji: boolean
  onPreview: (url: string, alt: string) => void
}) {
  const imageUrl = useArkmeAvatarImage(imageRef)
  const [failed, setFailed] = useState(false)
  if (failed) {
    return <span style={styles.mediaFallback}>{alt}</span>
  }
  if (imageUrl === undefined) {
    return <span style={styles.mediaPlaceholder}>{isEmoji ? tr('加载表情…') : tr('加载图片…')}</span>
  }
  return (
    <button
      type="button"
      onClick={() => onPreview(imageUrl, alt)}
      style={styles.imageButton}
      aria-label={tr('查看原图')}
    >
      <img
        src={imageUrl}
        alt={alt}
        onError={() => setFailed(true)}
        style={isEmoji ? styles.emojiImg : styles.messageImg}
      />
    </button>
  )
}

function WechatOnDemandMedia({
  kind,
  mediaRef,
  duration,
}: {
  kind: 'voice' | 'video'
  mediaRef?: string | undefined
  duration?: number | undefined
}) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const durLabel = formatWechatDuration(duration)
  if (!mediaRef) {
    return (
      <span style={styles.mediaFallback}>
        {kind === 'voice' ? `[语音${durLabel ? ` ${durLabel}` : ''}]` : `[视频${durLabel ? ` ${durLabel}` : ''}]`}
      </span>
    )
  }
  if (!loaded) {
    return (
      <button
        type="button"
        onClick={() => { setFailed(false); setLoaded(true) }}
        style={styles.onDemandButton}
      >
        <Play size={13} weight="fill" aria-hidden />
        <span>
          {kind === 'voice'
            ? `播放语音${durLabel ? ` (${durLabel})` : ''}`
            : `加载视频${durLabel ? ` (${durLabel})` : ''}`}
        </span>
      </button>
    )
  }
  if (failed) {
    return (
      <button
        type="button"
        onClick={() => { setFailed(false); setLoaded(true) }}
        style={styles.onDemandButton}
      >
        {tr('媒体加载失败，点击重试')}
      </button>
    )
  }
  const src = mediaUrlForRef(mediaRef)
  if (kind === 'voice') {
    return (
      <audio
        controls
        preload="none"
        src={src}
        onError={() => setFailed(true)}
        style={{ maxWidth: 260, height: 34 }}
      />
    )
  }
  return (
    <video
      controls
      preload="metadata"
      src={src}
      onError={() => setFailed(true)}
      style={{ maxWidth: 280, maxHeight: 220, borderRadius: 8, background: '#000' }}
    />
  )
}

export function ArkmeWechatImportSurface({
  accountScope,
  target,
  onOpenBoundSource,
  onSelectConversationRef,
  onBackToDirectory,
}: {
  accountScope: string
  target?: ArkmeWechatImportTarget | undefined
  onOpenBoundSource: (source: ArkmeSourceItem) => void
  onSelectConversationRef: (conversation: ArkmeWechatUiConversation) => void
  onBackToDirectory?: () => void
}) {
  if (target === undefined) {
    return (
      <section data-arkme-wechat-surface="empty" style={styles.emptySurface}>
        <div style={styles.emptySurfaceTitle}>{tr('微信导入')}</div>
        <div style={styles.emptySurfaceHint}>{tr('请从左侧列表选择微信导入会话查看历史对话')}</div>
      </section>
    )
  }
  if (target.kind === 'phones') {
    return <WechatPhonesSurface key={`phones:${accountScope}`} accountScope={accountScope} />
  }
  if (target.kind === 'common-groups') {
    return (
      <WechatCommonGroupsSurface
        key={`common-groups:${accountScope}`}
        accountScope={accountScope}
        onOpenGroup={onSelectConversationRef}
      />
    )
  }
  return (
    <WechatConversationSurface
      key={`conv:${accountScope}:${target.conversation.conversationRef}`}
      conversation={target.conversation}
      onOpenBoundSource={onOpenBoundSource}
      {...(onBackToDirectory === undefined ? {} : { onBackToDirectory })}
    />
  )
}

function WechatConversationSurface({
  conversation,
  onOpenBoundSource,
  onBackToDirectory,
}: {
  conversation: ArkmeWechatUiConversation
  onOpenBoundSource: (source: ArkmeSourceItem) => void
  onBackToDirectory?: () => void
}) {
  const [filter, setFilter] = useState<ArkmeWechatMessageFilter>('all')
  const [callFilter, setCallFilter] = useState<ArkmeWechatCallFilter>('all')
  const [messages, setMessages] = useState<ArkmeWechatUiMessage[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [detailOpen, setDetailOpen] = useState(false)
  const [detail, setDetail] = useState<ArkmeWechatUiConversationDetail | undefined>(undefined)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [members, setMembers] = useState<ArkmeWechatUiGroupMember[]>([])
  const [membersTotal, setMembersTotal] = useState(0)
  const [membersHasMore, setMembersHasMore] = useState(false)
  const [membersCursor, setMembersCursor] = useState<string | undefined>(undefined)
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersLoaded, setMembersLoaded] = useState(false)
  const [membersError, setMembersError] = useState('')
  const [membersAttempt, setMembersAttempt] = useState(0)
  const [openingBound, setOpeningBound] = useState(false)
  const [notice, setNotice] = useState('')
  const [previewImage, setPreviewImage] = useState<{ url: string; alt: string } | undefined>(undefined)

  const scrollRef = useRef<HTMLDivElement>(null)
  const generationRef = useRef(0)
  const olderAbortRef = useRef<AbortController | undefined>(undefined)
  const pendingAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | undefined>(undefined)
  const scrollToBottomPendingRef = useRef(false)

  useEffect(() => () => {
    olderAbortRef.current?.abort()
    olderAbortRef.current = undefined
  }, [])

  const loadInitialMessages = useCallback(async (
    nextFilter: ArkmeWechatMessageFilter,
    nextCallFilter: ArkmeWechatCallFilter,
    signal?: AbortSignal,
  ) => {
    const gen = ++generationRef.current
    olderAbortRef.current?.abort()
    olderAbortRef.current = undefined
    pendingAnchorRef.current = undefined
    setLoading(true)
    setLoadingMore(false)
    setError('')
    setMessages([])
    setNextCursor(undefined)
    setHasMore(false)
    try {
      const page = await callArkme<ArkmeWechatUiMessagePage>('wechat.query', {
        op: 'messages',
        conversationRef: conversation.conversationRef,
        limit: 50,
        messageType: nextFilter,
        ...(nextFilter === 'call' ? { callType: nextCallFilter } : {}),
      }, signal)
      if (signal?.aborted || generationRef.current !== gen) return
      scrollToBottomPendingRef.current = true
      setMessages(dedupeChronologicalMessages(page.messages, []))
      setTotal(page.total)
      setHasMore(page.hasMore && page.nextCursor !== undefined)
      setNextCursor(page.nextCursor)
    } catch (caught) {
      if (signal?.aborted || generationRef.current !== gen) return
      setError(caught instanceof Error ? caught.message : tr('微信导入消息加载失败'))
    } finally {
      if (generationRef.current === gen) setLoading(false)
    }
  }, [conversation.conversationRef])

  useEffect(() => {
    const controller = new AbortController()
    void loadInitialMessages(filter, callFilter, controller.signal)
    return () => { controller.abort() }
  }, [filter, callFilter, loadInitialMessages])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (scrollToBottomPendingRef.current) {
      scrollToBottomPendingRef.current = false
      el.scrollTop = el.scrollHeight
      return
    }
    if (pendingAnchorRef.current !== undefined) {
      const prev = pendingAnchorRef.current
      pendingAnchorRef.current = undefined
      el.scrollTop = Math.max(0, el.scrollHeight - prev.scrollHeight + prev.scrollTop)
    }
  }, [messages])

  const loadOlderMessages = async () => {
    if (!hasMore || nextCursor === undefined || loadingMore) return
    const gen = generationRef.current
    const cursor = nextCursor
    olderAbortRef.current?.abort()
    const controller = new AbortController()
    olderAbortRef.current = controller
    setLoadingMore(true)
    setError('')
    const scrollEl = scrollRef.current
    pendingAnchorRef.current = scrollEl ? { scrollHeight: scrollEl.scrollHeight, scrollTop: scrollEl.scrollTop } : undefined
    try {
      const page = await callArkme<ArkmeWechatUiMessagePage>('wechat.query', {
        op: 'messages',
        conversationRef: conversation.conversationRef,
        limit: 50,
        cursor,
        messageType: filter,
        ...(filter === 'call' ? { callType: callFilter } : {}),
      }, controller.signal)
      if (controller.signal.aborted || generationRef.current !== gen) return
      const cursorAdvanced = page.nextCursor !== undefined && page.nextCursor !== cursor
      setMessages(prev => dedupeChronologicalMessages(page.messages, prev))
      setTotal(page.total)
      setHasMore(page.hasMore && cursorAdvanced && page.messages.length > 0)
      setNextCursor(cursorAdvanced ? page.nextCursor : undefined)
    } catch (caught) {
      if (controller.signal.aborted || generationRef.current !== gen) return
      pendingAnchorRef.current = undefined
      setError(caught instanceof Error ? caught.message : tr('加载更早消息失败'))
    } finally {
      if (olderAbortRef.current === controller) olderAbortRef.current = undefined
      if (generationRef.current === gen) setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (!detailOpen || detail !== undefined) return
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError('')
    void (async () => {
      try {
        const res = await callArkme<ArkmeWechatUiConversationDetail>('wechat.query', {
          op: 'detail',
          conversationRef: conversation.conversationRef,
        }, controller.signal)
        if (controller.signal.aborted) return
        setDetail(res)
      } catch (caught) {
        if (controller.signal.aborted) return
        setDetailError(caught instanceof Error ? caught.message : tr('会话详情加载失败'))
      } finally {
        if (!controller.signal.aborted) {
          setDetailLoading(false)
        }
      }
    })()
    return () => { controller.abort() }
  }, [conversation.conversationRef, detail, detailAttempt, detailOpen])

  const shouldLoadGroupMembers = detailOpen && (detail?.isGroup === true || conversation.isGroup)
  useEffect(() => {
    if (!shouldLoadGroupMembers || membersLoaded) return
    const controller = new AbortController()
    setMembersLoading(true)
    setMembersError('')
    void (async () => {
      try {
        const m = await callArkme<ArkmeWechatUiGroupMemberPage>('wechat.query', {
          op: 'groupMembers',
          conversationRef: conversation.conversationRef,
          limit: 50,
        }, controller.signal)
        if (controller.signal.aborted) return
        setMembers(m.members)
        setMembersTotal(m.total)
        setMembersHasMore(m.hasMore && m.nextCursor !== undefined)
        setMembersCursor(m.nextCursor)
        setMembersLoaded(true)
      } catch (caught) {
        if (controller.signal.aborted) return
        setMembersError(caught instanceof Error ? caught.message : tr('群成员加载失败'))
      } finally {
        if (!controller.signal.aborted) {
          setMembersLoading(false)
        }
      }
    })()
    return () => { controller.abort() }
  }, [conversation.conversationRef, membersAttempt, membersLoaded, shouldLoadGroupMembers])

  const loadMoreMembers = async () => {
    if (!membersHasMore || membersCursor === undefined || membersLoading) return
    setMembersLoading(true)
    setMembersError('')
    try {
      const m = await callArkme<ArkmeWechatUiGroupMemberPage>('wechat.query', {
        op: 'groupMembers',
        conversationRef: conversation.conversationRef,
        limit: 50,
        cursor: membersCursor,
      })
      setMembers(prev => [...prev, ...m.members])
      setMembersTotal(m.total)
      const advanced = m.nextCursor !== undefined && m.nextCursor !== membersCursor
      setMembersHasMore(m.hasMore && advanced && m.members.length > 0)
      setMembersCursor(advanced ? m.nextCursor : undefined)
    } catch (caught) {
      setMembersError(caught instanceof Error ? caught.message : tr('加载更多群成员失败'))
    } finally {
      setMembersLoading(false)
    }
  }

  const handleOpenBoundChat = async () => {
    if (openingBound) return
    setOpeningBound(true)
    setNotice('')
    try {
      const result = await callArkme<ArkmeWechatOpenBoundChatResult>('wechat.query', {
        op: 'openBoundChat',
        conversationRef: conversation.conversationRef,
      })
      if (result.available) {
        onOpenBoundSource(result.source)
      } else {
        setNotice(result.reason)
      }
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : tr('暂无法打开关联的即我会话'))
    } finally {
      setOpeningBound(false)
    }
  }

  const showBoundJump = detail?.hasBoundChat ?? conversation.hasBoundChat

  return (
    <section data-arkme-wechat-surface="conversation" style={styles.surface}>
      <header style={styles.surfaceHeader}>
        <div style={styles.headerLeft}>
          <ArkmeUserAvatar
            avatarRef={detail?.avatarRef ?? conversation.avatarRef}
            size={34}
            label={conversation.name}
            fallbackContent={
              <span style={styles.avatarFallback}>
                {(conversation.name.trim().slice(0, 1) || '微').toUpperCase()}
              </span>
            }
          />
          <div style={styles.headerMeta}>
            <div style={styles.headerTitleLine}>
              <h2 style={styles.surfaceTitle}>{detail?.name ?? conversation.name}</h2>
              <span style={styles.readonlyPill}>{tr('微信导入 · 只读')}</span>
            </div>
            <div style={styles.headerSubtitle}>
              {conversation.isGroup ? tr('微信群聊') : tr('微信私聊')}
              {` · ${String(Math.max(conversation.messageCount, total))} 条记录`}
            </div>
          </div>
        </div>
        <div style={styles.headerActions}>
          {showBoundJump && (
            <button
              type="button"
              disabled={openingBound}
              data-arkme-wechat-open-bound="true"
              onClick={() => { void handleOpenBoundChat() }}
              style={styles.boundButton}
            >
              <ArrowSquareOut size={14} aria-hidden />
              <span>{openingBound ? tr('正在打开…') : tr('前往即我会话')}</span>
            </button>
          )}
          <button
            type="button"
            aria-expanded={detailOpen}
            data-arkme-wechat-detail-toggle="true"
            onClick={() => setDetailOpen(prev => !prev)}
            style={{ ...styles.actionButton, ...(detailOpen ? styles.actionButtonActive : {}) }}
          >
            <Info size={16} aria-hidden />
            <span>{tr('对话详情')}</span>
          </button>
        </div>
      </header>

      {notice !== '' && (
        <div role="status" style={styles.noticeBar}>
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} style={styles.noticeClose} aria-label={tr('关闭提示')}>
            <X size={13} aria-hidden />
          </button>
        </div>
      )}

      <div style={styles.filterBar} role="tablist" aria-label={tr('消息类型筛选')}>
        {MESSAGE_FILTERS.map(item => {
          const active = filter === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-arkme-wechat-msg-filter={item.id}
              onClick={() => {
                setFilter(item.id)
                if (item.id !== 'call') setCallFilter('all')
              }}
              style={{ ...styles.filterChip, ...(active ? styles.filterChipActive : {}) }}
            >
              {tr(item.label)}
            </button>
          )
        })}
        {filter === 'call' && (
          <div style={styles.callSubFilters}>
            {([
              { id: 'all', label: '全部通话' },
              { id: 'audio', label: '语音通话' },
              { id: 'video', label: '视频通话' },
            ] as const).map(sub => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setCallFilter(sub.id)}
                style={{ ...styles.subFilterChip, ...(callFilter === sub.id ? styles.filterChipActive : {}) }}
              >
                {tr(sub.label)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div style={styles.bodySplit}>
        <div ref={scrollRef} style={styles.timelineScroll} data-arkme-wechat-timeline="true">
          {hasMore && (
            <div style={styles.loadOlderWrap}>
              <button
                type="button"
                disabled={loadingMore}
                data-arkme-wechat-load-older="true"
                onClick={() => { void loadOlderMessages() }}
                style={styles.loadOlderButton}
              >
                {loadingMore ? tr('正在加载更早消息…') : tr('加载更早消息')}
              </button>
            </div>
          )}

          {loading && (
            <div style={styles.centeredState}>{tr('正在加载微信导入对话…')}</div>
          )}

          {!loading && error !== '' && (
            <div style={styles.centeredState}>
              <div style={{ color: '#c2413b' }}>{error}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => { void loadInitialMessages(filter, callFilter) }}
                  style={styles.retryButton}
                >
                  {tr('重试')}
                </button>
                {onBackToDirectory && (
                  <button type="button" onClick={onBackToDirectory} style={styles.retryButton}>
                    {tr('返回列表')}
                  </button>
                )}
              </div>
            </div>
          )}

          {!loading && error === '' && messages.length === 0 && (
            <div style={styles.centeredState}>
              {filter === 'all' ? tr('暂无导入消息记录') : tr('该筛选条件下暂无匹配消息')}
            </div>
          )}

          {!loading && messages.map(msg => {
            const formatted = formatWechatImportMessage({
              content: msg.content,
              msgTypeCode: msg.msgTypeCode,
              messageType: msg.messageType,
              ...(msg.mediaDuration === undefined ? {} : { mediaDuration: msg.mediaDuration }),
            })
            const timeText = formatWechatFullDateTime(msg.sentAtMillis)
            return (
              <article
                key={msg.recordId}
                data-arkme-wechat-message={msg.recordId}
                style={{
                  ...styles.messageRow,
                  flexDirection: msg.isMe ? 'row-reverse' : 'row',
                }}
              >
                <ArkmeUserAvatar
                  avatarRef={msg.senderAvatarRef}
                  lazy
                  size={32}
                  label={msg.senderName}
                  fallbackContent={
                    <span style={styles.avatarFallback}>
                      {(msg.senderName.trim().slice(0, 1) || '?').toUpperCase()}
                    </span>
                  }
                />
                <div
                  style={{
                    ...styles.messageColumn,
                    alignItems: msg.isMe ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div style={{ ...styles.messageMeta, flexDirection: msg.isMe ? 'row-reverse' : 'row' }}>
                    <span style={styles.senderName}>{msg.senderName}</span>
                    {timeText !== '' && <span style={styles.messageTime}>{timeText}</span>}
                  </div>
                  <div
                    style={{
                      ...styles.bubble,
                      ...(msg.isMe ? styles.bubbleMe : styles.bubblePeer),
                    }}
                  >
                    {formatted.kind === 'image' || formatted.kind === 'emoji' ? (
                      msg.imageRef ? (
                        <WechatInlineImage
                          imageRef={msg.imageRef}
                          alt={formatted.text}
                          isEmoji={formatted.kind === 'emoji'}
                          onPreview={(url, alt) => setPreviewImage({ url, alt })}
                        />
                      ) : (
                        <span style={styles.mediaFallback}>{formatted.text}</span>
                      )
                    ) : formatted.kind === 'voice' || formatted.kind === 'video' ? (
                      <WechatOnDemandMedia
                        kind={formatted.kind}
                        mediaRef={msg.mediaRef}
                        duration={msg.mediaDuration}
                      />
                    ) : formatted.kind === 'quote' ? (
                      <div style={styles.quoteBlock}>
                        {(formatted.quoteSender || formatted.quoteText) && (
                          <div style={styles.quoteBox}>
                            {formatted.quoteSender && <div style={styles.quoteSender}>{formatted.quoteSender}</div>}
                            {formatted.quoteText && <div style={styles.quoteText}>{formatted.quoteText}</div>}
                          </div>
                        )}
                        <div style={styles.plainText}>{formatted.text}</div>
                      </div>
                    ) : formatted.kind === 'location' || formatted.kind === 'chat_record' || formatted.kind === 'money_flow' || formatted.kind === 'card' ? (
                      <div style={styles.structuredCard}>
                        <div style={styles.structuredTitle}>{formatted.cardTitle ?? formatted.text}</div>
                        {formatted.cardSubtitle && (
                          <div style={styles.structuredSubtitle}>{formatted.cardSubtitle}</div>
                        )}
                      </div>
                    ) : (
                      <div style={styles.plainText}>{formatted.text}</div>
                    )}
                  </div>
                </div>
              </article>
            )
          })}

          {!loading && messages.length > 0 && !hasMore && (
            <div style={styles.endMarker}>{tr('已展示当前筛选下的全部历史消息')}</div>
          )}
        </div>

        {detailOpen && (
          <aside data-arkme-wechat-detail-drawer="true" style={styles.detailDrawer} aria-label={tr('对话详情')}>
            <div style={styles.detailHeader}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>{tr('对话详情')}</span>
              <button type="button" onClick={() => setDetailOpen(false)} style={styles.noticeClose} aria-label={tr('关闭详情')}>
                <X size={15} aria-hidden />
              </button>
            </div>
            {detailLoading && <div style={styles.detailHint}>{tr('正在加载详情…')}</div>}
            {detailError !== '' && (
              <div style={{ ...styles.detailHint, color: '#c2413b' }}>
                <div>{detailError}</div>
                <button
                  type="button"
                  onClick={() => setDetailAttempt(n => n + 1)}
                  style={{ ...styles.retryButton, marginTop: 6 }}
                >
                  {tr('重试')}
                </button>
              </div>
            )}
            {detail && (
              <div style={styles.detailBody}>
                <div style={styles.detailRow}><span>{tr('类型')}</span><span>{detail.isGroup ? tr('微信群聊') : tr('微信私聊')}</span></div>
                {detail.remark && <div style={styles.detailRow}><span>{tr('备注')}</span><span>{detail.remark}</span></div>}
                {detail.nickname && <div style={styles.detailRow}><span>{tr('昵称')}</span><span>{detail.nickname}</span></div>}
                {detail.wechatAlias && <div style={styles.detailRow}><span>{tr('微信号')}</span><span>{detail.wechatAlias}</span></div>}
                <div style={styles.detailRow}><span>{tr('总消息数')}</span><span>{detail.messageCount}</span></div>
                <div style={styles.detailRow}><span>{tr('图片 / 表情')}</span><span>{`${String(detail.imageCount)} / ${String(detail.emojiCount)}`}</span></div>
                <div style={styles.detailRow}><span>{tr('语音 / 视频')}</span><span>{`${String(detail.voiceCount)} / ${String(detail.videoCount)}`}</span></div>
                {detail.firstSendAtMillis !== undefined && (
                  <div style={styles.detailRow}><span>{tr('最早消息')}</span><span>{formatWechatFullDateTime(detail.firstSendAtMillis)}</span></div>
                )}
                {detail.lastSendAtMillis !== undefined && (
                  <div style={styles.detailRow}><span>{tr('最近消息')}</span><span>{formatWechatFullDateTime(detail.lastSendAtMillis)}</span></div>
                )}
                {detail.importedAtMillis !== undefined && (
                  <div style={styles.detailRow}><span>{tr('导入时间')}</span><span>{formatWechatFullDateTime(detail.importedAtMillis)}</span></div>
                )}
                {detail.groupOwnerName && (
                  <div style={styles.detailRow}><span>{tr('群主')}</span><span>{detail.groupOwnerName}</span></div>
                )}
                {detail.isGroup && (
                  <div style={styles.membersSection}>
                    <div style={styles.membersTitle}>
                      {tr('群成员')} ({membersTotal || detail.groupMemberCount || members.length})
                    </div>
                    {membersLoading && members.length === 0 && (
                      <div style={styles.detailHint}>{tr('正在加载群成员…')}</div>
                    )}
                    {membersError !== '' && (
                      <div style={{ ...styles.detailHint, color: '#c2413b' }}>
                        <div>{membersError}</div>
                        <button
                          type="button"
                          data-arkme-wechat-members-retry="true"
                          onClick={() => {
                            if (membersLoaded) void loadMoreMembers()
                            else setMembersAttempt(n => n + 1)
                          }}
                          style={{ ...styles.retryButton, marginTop: 6 }}
                        >
                          {tr('重试')}
                        </button>
                      </div>
                    )}
                    {members.map((member, index) => (
                      <div key={`${member.name}:${String(index)}`} style={styles.memberRow}>
                        <ArkmeUserAvatar
                          avatarRef={member.avatarRef}
                          lazy
                          size={24}
                          label={member.name}
                          fallbackContent={<span style={styles.avatarFallback}>{member.name.slice(0, 1) || '?'}</span>}
                        />
                        <span style={styles.memberName}>
                          {member.name}
                          {member.isOwner ? ` (${tr('群主')})` : ''}
                          {!member.isInGroup ? ` (${tr('已退群')})` : ''}
                        </span>
                        <span style={styles.memberCount}>{member.messageCount}</span>
                      </div>
                    ))}
                    {membersHasMore && (
                      <button
                        type="button"
                        disabled={membersLoading}
                        onClick={() => { void loadMoreMembers() }}
                        style={styles.retryButton}
                      >
                        {membersLoading ? tr('加载中…') : tr('加载更多成员')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      <footer style={styles.readonlyFooter}>
        {tr('微信导入历史对话仅支持只读浏览')}
      </footer>

      {previewImage !== undefined && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewImage.alt}
          onClick={() => setPreviewImage(undefined)}
          style={styles.lightboxBackdrop}
        >
          <img
            src={previewImage.url}
            alt={previewImage.alt}
            onClick={event => event.stopPropagation()}
            style={styles.lightboxImage}
          />
        </div>
      )}
    </section>
  )
}

function WechatPhonesSurface({ accountScope }: { accountScope: string }) {
  const [phones, setPhones] = useState<ArkmeWechatPhone[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void callArkme<ArkmeWechatPhonePage>('wechat.query', { op: 'phones', limit: 30 }, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return
        setPhones(page.phones)
        setTotal(page.total)
        setHasMore(page.hasMore && page.nextCursor !== undefined)
        setCursor(page.nextCursor)
      })
      .catch(caught => {
        if (controller.signal.aborted) return
        setError(caught instanceof Error ? caught.message : tr('手机号列表加载失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => { controller.abort() }
  }, [accountScope, attempt])

  const loadMore = async () => {
    if (!hasMore || cursor === undefined || loadingMore) return
    setLoadingMore(true)
    setError('')
    try {
      const page = await callArkme<ArkmeWechatPhonePage>('wechat.query', { op: 'phones', limit: 30, cursor })
      setPhones(prev => [...prev, ...page.phones])
      setTotal(page.total)
      const advanced = page.nextCursor !== undefined && page.nextCursor !== cursor
      setHasMore(page.hasMore && advanced && page.phones.length > 0)
      setCursor(advanced ? page.nextCursor : undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('加载更多手机号失败，请重试'))
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <section data-arkme-wechat-surface="phones" style={styles.surface}>
      <header style={styles.surfaceHeader}>
        <div style={styles.headerMeta}>
          <h2 style={styles.surfaceTitle}>{tr('微信导入 · 手机号')}</h2>
          <div style={styles.headerSubtitle}>{`共识别 ${String(total)} 个手机号`}</div>
        </div>
      </header>
      <div style={styles.timelineScroll}>
        {loading && <div style={styles.centeredState}>{tr('正在加载手机号…')}</div>}
        {!loading && error !== '' && (
          <div style={{ ...styles.centeredState, color: '#c2413b' }}>
            <div>{error}</div>
            {phones.length === 0 && (
              <button type="button" onClick={() => setAttempt(n => n + 1)} style={{ ...styles.retryButton, marginTop: 8 }}>
                {tr('重试')}
              </button>
            )}
          </div>
        )}
        {!loading && error === '' && phones.length === 0 && <div style={styles.centeredState}>{tr('暂无识别到的手机号')}</div>}
        <div style={styles.cardList}>
          {phones.map((item, idx) => (
            <div key={`${item.phone}:${String(idx)}`} style={styles.infoCard}>
              <div style={styles.infoCardTop}>
                <span style={styles.infoCardTitle}>{item.phone}</span>
                {item.likelyOwner && <span style={styles.boundBadge}>{item.likelyOwner}</span>}
                <span style={styles.infoCardMeta}>{`出现 ${String(item.occurrenceCount)} 次`}</span>
              </div>
              {item.reason && <div style={styles.infoCardSub}>{item.reason}</div>}
              {item.evidence.slice(0, 2).map((ev, evIdx) => (
                <div key={evIdx} style={styles.evidenceLine}>
                  {ev.content || ev.why}
                </div>
              ))}
            </div>
          ))}
        </div>
        {hasMore && (
          <div style={styles.loadOlderWrap}>
            <button type="button" disabled={loadingMore} onClick={() => { void loadMore() }} style={styles.loadOlderButton}>
              {loadingMore ? tr('加载中…') : tr('加载更多')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

function WechatCommonGroupsSurface({
  accountScope,
  onOpenGroup,
}: {
  accountScope: string
  onOpenGroup: (conversation: ArkmeWechatUiConversation) => void
}) {
  const [friends, setFriends] = useState<ArkmeWechatUiCommonGroupFriend[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void callArkme<ArkmeWechatUiCommonGroupPage>('wechat.query', { op: 'commonGroups', limit: 30 }, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return
        setFriends(page.friends)
        setTotal(page.total)
        setHasMore(page.hasMore && page.nextCursor !== undefined)
        setCursor(page.nextCursor)
      })
      .catch(caught => {
        if (controller.signal.aborted) return
        setError(caught instanceof Error ? caught.message : tr('共同群好友加载失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => { controller.abort() }
  }, [accountScope, attempt])

  const loadMore = async () => {
    if (!hasMore || cursor === undefined || loadingMore) return
    setLoadingMore(true)
    setError('')
    try {
      const page = await callArkme<ArkmeWechatUiCommonGroupPage>('wechat.query', { op: 'commonGroups', limit: 30, cursor })
      setFriends(prev => [...prev, ...page.friends])
      setTotal(page.total)
      const advanced = page.nextCursor !== undefined && page.nextCursor !== cursor
      setHasMore(page.hasMore && advanced && page.friends.length > 0)
      setCursor(advanced ? page.nextCursor : undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('加载更多共同群好友失败，请重试'))
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <section data-arkme-wechat-surface="common-groups" style={styles.surface}>
      <header style={styles.surfaceHeader}>
        <div style={styles.headerMeta}>
          <h2 style={styles.surfaceTitle}>{tr('微信导入 · 共同群好友')}</h2>
          <div style={styles.headerSubtitle}>{`共 ${String(total)} 位共同群好友`}</div>
        </div>
      </header>
      <div style={styles.timelineScroll}>
        {loading && <div style={styles.centeredState}>{tr('正在加载共同群好友…')}</div>}
        {!loading && error !== '' && (
          <div style={{ ...styles.centeredState, color: '#c2413b' }}>
            <div>{error}</div>
            {friends.length === 0 && (
              <button type="button" onClick={() => setAttempt(n => n + 1)} style={{ ...styles.retryButton, marginTop: 8 }}>
                {tr('重试')}
              </button>
            )}
          </div>
        )}
        {!loading && error === '' && friends.length === 0 && <div style={styles.centeredState}>{tr('暂无共同群好友记录')}</div>}
        <div style={styles.cardList}>
          {friends.map((friend, idx) => (
            <div key={`${friend.name}:${String(idx)}`} style={styles.infoCard}>
              <div style={styles.infoCardTop}>
                <ArkmeUserAvatar
                  avatarRef={friend.avatarRef}
                  lazy
                  size={30}
                  label={friend.name}
                  fallbackContent={<span style={styles.avatarFallback}>{friend.name.slice(0, 1) || '?'}</span>}
                />
                <span style={styles.infoCardTitle}>{friend.name}</span>
                <span style={styles.infoCardMeta}>{`${String(friend.commonGroupCount)} 个共同群`}</span>
              </div>
              {friend.sampleConversationRefs.length > 0 && (
                <div style={styles.sampleGroupRow}>
                  {friend.sampleConversationRefs.map((ref, gIdx) => {
                    const groupName = friend.sampleGroupNames[gIdx] || `微信群聊 ${String(gIdx + 1)}`
                    return (
                      <button
                        key={ref}
                        type="button"
                        onClick={() => onOpenGroup({
                          conversationRef: ref,
                          name: groupName,
                          isGroup: true,
                          messageCount: 0,
                          lastSendAtMillis: friend.lastSendAtMillis ?? 0,
                          isBound: false,
                          hasBoundChat: false,
                        })}
                        style={styles.sampleGroupPill}
                      >
                        {groupName}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
        {hasMore && (
          <div style={styles.loadOlderWrap}>
            <button type="button" disabled={loadingMore} onClick={() => { void loadMore() }} style={styles.loadOlderButton}>
              {loadingMore ? tr('加载中…') : tr('加载更多')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

const styles: Record<string, CSSProperties> = {
  emptySurface: {
    flex: 1,
    width: '100%',
    height: '100%',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    background: arkmeTheme.base,
    color: arkmeTheme.secondary,
  },
  emptySurfaceTitle: { fontSize: 16, fontWeight: 600, color: arkmeTheme.text },
  emptySurfaceHint: { fontSize: 13 },
  surface: {
    flex: 1,
    width: '100%',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
  },
  surfaceHeader: {
    flex: 'none',
    minHeight: 60,
    padding: '10px 20px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    boxSizing: 'border-box',
  },
  headerLeft: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 },
  headerMeta: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
  headerTitleLine: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  surfaceTitle: {
    margin: 0,
    fontSize: 16,
    fontWeight: 600,
    lineHeight: '22px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  readonlyPill: {
    flex: 'none',
    fontSize: 11,
    padding: '1px 7px',
    borderRadius: 999,
    background: 'rgba(7, 193, 96, 0.12)',
    color: '#07C160',
    fontWeight: 500,
  },
  headerSubtitle: { fontSize: 12, color: arkmeTheme.secondary },
  headerActions: { display: 'flex', alignItems: 'center', gap: 8, flex: 'none' },
  boundButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 11px',
    borderRadius: 8,
    border: '1px solid rgba(7, 193, 96, 0.35)',
    background: 'rgba(7, 193, 96, 0.10)',
    color: '#07C160',
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
  actionButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  actionButtonActive: { background: arkmeTheme.active },
  noticeBar: {
    flex: 'none',
    padding: '7px 16px',
    background: arkmeTheme.subtle,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: 12,
    color: arkmeTheme.secondary,
  },
  noticeClose: {
    border: 0,
    background: 'transparent',
    color: arkmeTheme.secondary,
    cursor: 'pointer',
    padding: 4,
    display: 'inline-flex',
    alignItems: 'center',
  },
  filterBar: {
    flex: 'none',
    padding: '8px 20px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  filterChip: {
    height: 26,
    padding: '0 10px',
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontFamily: 'inherit',
    fontSize: 12,
    fontWeight: 400,
    cursor: 'pointer',
  },
  filterChipActive: {
    background: arkmeTheme.active,
    borderColor: arkmeTheme.border,
    color: arkmeTheme.text,
    fontWeight: 500,
  },
  callSubFilters: { display: 'inline-flex', gap: 4, marginLeft: 8 },
  subFilterChip: {
    height: 24,
    padding: '0 8px',
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 11,
    cursor: 'pointer',
  },
  bodySplit: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' },
  timelineScroll: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto',
    padding: '16px 24px 24px',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  loadOlderWrap: { display: 'flex', justifyContent: 'center', paddingBottom: 4 },
  loadOlderButton: {
    padding: '6px 14px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  centeredState: {
    padding: '48px 16px',
    textAlign: 'center',
    color: arkmeTheme.secondary,
    fontSize: 13,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 10,
  },
  retryButton: {
    padding: '6px 14px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  messageRow: { display: 'flex', alignItems: 'flex-start', gap: 10, maxWidth: '100%' },
  messageColumn: { display: 'flex', flexDirection: 'column', gap: 4, maxWidth: '72%', minWidth: 0 },
  messageMeta: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: arkmeTheme.tertiary },
  senderName: { color: arkmeTheme.secondary, fontWeight: 500 },
  messageTime: { fontVariantNumeric: 'tabular-nums' },
  bubble: {
    padding: '9px 12px',
    borderRadius: 12,
    fontSize: 14,
    lineHeight: '21px',
    wordBreak: 'break-word',
    whiteSpace: 'pre-wrap',
    maxWidth: '100%',
  },
  bubblePeer: {
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
  },
  bubbleMe: {
    background: 'rgba(7, 193, 96, 0.14)',
    color: arkmeTheme.text,
  },
  plainText: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  quoteBlock: { display: 'flex', flexDirection: 'column', gap: 6 },
  quoteBox: {
    padding: '6px 8px',
    borderLeft: '2px solid rgba(7, 193, 96, 0.6)',
    borderRadius: 6,
    background: 'rgba(128, 128, 128, 0.08)',
    fontSize: 12,
  },
  quoteSender: { fontWeight: 500, color: arkmeTheme.secondary, marginBottom: 2 },
  quoteText: { color: arkmeTheme.secondary, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' },
  structuredCard: { display: 'flex', flexDirection: 'column', gap: 3 },
  structuredTitle: { fontWeight: 500, fontSize: 13 },
  structuredSubtitle: { fontSize: 12, color: arkmeTheme.secondary },
  imageButton: { border: 0, padding: 0, background: 'transparent', cursor: 'zoom-in', display: 'block' },
  messageImg: { maxWidth: 240, maxHeight: 240, borderRadius: 8, display: 'block', objectFit: 'contain' },
  emojiImg: { maxWidth: 112, maxHeight: 112, borderRadius: 6, display: 'block', objectFit: 'contain' },
  mediaPlaceholder: { fontSize: 12, color: arkmeTheme.secondary },
  mediaFallback: { fontSize: 13, color: arkmeTheme.secondary },
  onDemandButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  endMarker: { textAlign: 'center', fontSize: 11, color: arkmeTheme.tertiary, padding: '8px 0 4px' },
  detailDrawer: {
    width: 280,
    flex: 'none',
    borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
  },
  detailHeader: {
    padding: '12px 14px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detailHint: { padding: 14, fontSize: 12, color: arkmeTheme.secondary },
  detailBody: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 },
  detailRow: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 12,
    color: arkmeTheme.secondary,
  },
  membersSection: {
    marginTop: 8,
    paddingTop: 10,
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  membersTitle: { fontSize: 12, fontWeight: 600, color: arkmeTheme.text },
  memberRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 },
  memberName: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  memberCount: { flex: 'none', fontSize: 11, color: arkmeTheme.tertiary },
  readonlyFooter: {
    flex: 'none',
    padding: '8px 20px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    fontSize: 12,
    color: arkmeTheme.tertiary,
    textAlign: 'center',
  },
  lightboxBackdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 2000,
    background: 'rgba(0, 0, 0, 0.78)',
    display: 'grid',
    placeItems: 'center',
    padding: 24,
    cursor: 'zoom-out',
  },
  lightboxImage: { maxWidth: '90vw', maxHeight: '90vh', borderRadius: 10, objectFit: 'contain' },
  avatarFallback: {
    width: '100%',
    height: '100%',
    display: 'grid',
    placeItems: 'center',
    borderRadius: '50%',
    background: 'rgba(7, 193, 96, 0.14)',
    color: '#07C160',
    fontSize: 13,
    fontWeight: 600,
  },
  cardList: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 720, width: '100%', margin: '0 auto' },
  infoCard: {
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  infoCardTop: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  infoCardTitle: { fontSize: 14, fontWeight: 600, color: arkmeTheme.text },
  infoCardMeta: { fontSize: 12, color: arkmeTheme.tertiary, marginLeft: 'auto' },
  infoCardSub: { fontSize: 12, color: arkmeTheme.secondary },
  evidenceLine: {
    fontSize: 12,
    color: arkmeTheme.secondary,
    padding: '4px 8px',
    borderRadius: 6,
    background: arkmeTheme.base,
  },
  boundBadge: {
    fontSize: 11,
    padding: '1px 6px',
    borderRadius: 4,
    background: 'rgba(7, 193, 96, 0.12)',
    color: '#07C160',
  },
  sampleGroupRow: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  sampleGroupPill: {
    padding: '3px 9px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
}
