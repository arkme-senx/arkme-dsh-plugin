// PARITY_SPEC: docs/feature-parity/wechat-import-sidebar-entry.md (跨端对齐必读：微信导入只读会话详情、消息筛选、安全媒体渲染与衍生页)
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react/dist/icons/ArrowSquareOut'
import { DeviceMobile } from '@phosphor-icons/react/dist/icons/DeviceMobile'
import { DotsThree } from '@phosphor-icons/react/dist/icons/DotsThree'
import { Info } from '@phosphor-icons/react/dist/icons/Info'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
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
  ArkmeWechatUiConversationCommonGroups,
  ArkmeWechatUiConversationDetail,
  ArkmeWechatUiConversationPhonePage,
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
      onSelectConversationRef={onSelectConversationRef}
      {...(onBackToDirectory === undefined ? {} : { onBackToDirectory })}
    />
  )
}

type WechatInsightPanelKind = 'detail' | 'phones' | 'common-groups' | 'group-members'

function visibleWechatAlias(detail: ArkmeWechatUiConversationDetail): string | undefined {
  const alias = detail.wechatAlias?.trim() ?? ''
  if (alias === '' || alias.toLowerCase().startsWith('wxid_')) return undefined
  if (alias === detail.remark?.trim() || alias === detail.nickname?.trim() || alias === detail.name.trim()) {
    return undefined
  }
  return alias
}

function formatConfidenceLabel(confidence: number | undefined): string | undefined {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return undefined
  const pct = confidence <= 1 ? Math.round(confidence * 100) : Math.round(confidence)
  return `${String(Math.max(0, Math.min(100, pct)))}%`
}

function WechatConversationSurface({
  conversation,
  onOpenBoundSource,
  onSelectConversationRef,
  onBackToDirectory,
}: {
  conversation: ArkmeWechatUiConversation
  onOpenBoundSource: (source: ArkmeSourceItem) => void
  onSelectConversationRef: (conversation: ArkmeWechatUiConversation) => void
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
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [insightPanel, setInsightPanel] = useState<WechatInsightPanelKind | undefined>(undefined)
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
  const [convPhones, setConvPhones] = useState<ArkmeWechatUiConversationPhonePage | undefined>(undefined)
  const [convPhonesLoading, setConvPhonesLoading] = useState(false)
  const [convPhonesError, setConvPhonesError] = useState('')
  const [convPhonesAttempt, setConvPhonesAttempt] = useState(0)
  const [convCommonGroups, setConvCommonGroups] = useState<ArkmeWechatUiConversationCommonGroups | undefined>(undefined)
  const [convCommonGroupsLoading, setConvCommonGroupsLoading] = useState(false)
  const [convCommonGroupsError, setConvCommonGroupsError] = useState('')
  const [convCommonGroupsAttempt, setConvCommonGroupsAttempt] = useState(0)
  const [openingBound, setOpeningBound] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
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
    if (!moreMenuOpen || typeof document === 'undefined') return
    const onPointerDown = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreMenuOpen])

  const detailOpen = insightPanel === 'detail'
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

  const shouldLoadGroupMembers = (insightPanel === 'group-members' || insightPanel === 'detail') && (detail?.isGroup === true || conversation.isGroup)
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

  useEffect(() => {
    if (insightPanel !== 'phones' || convPhones !== undefined) return
    const controller = new AbortController()
    setConvPhonesLoading(true)
    setConvPhonesError('')
    void (async () => {
      try {
        const res = await callArkme<ArkmeWechatUiConversationPhonePage>('wechat.query', {
          op: 'conversationPhones',
          conversationRef: conversation.conversationRef,
        }, controller.signal)
        if (controller.signal.aborted) return
        setConvPhones(res)
      } catch (caught) {
        if (controller.signal.aborted) return
        setConvPhonesError(caught instanceof Error ? caught.message : tr('对话内手机号加载失败'))
      } finally {
        if (!controller.signal.aborted) setConvPhonesLoading(false)
      }
    })()
    return () => { controller.abort() }
  }, [conversation.conversationRef, convPhones, convPhonesAttempt, insightPanel])

  useEffect(() => {
    if (insightPanel !== 'common-groups' || conversation.isGroup || convCommonGroups !== undefined) return
    const controller = new AbortController()
    setConvCommonGroupsLoading(true)
    setConvCommonGroupsError('')
    void (async () => {
      try {
        const res = await callArkme<ArkmeWechatUiConversationCommonGroups>('wechat.query', {
          op: 'conversationCommonGroups',
          conversationRef: conversation.conversationRef,
        }, controller.signal)
        if (controller.signal.aborted) return
        setConvCommonGroups(res)
      } catch (caught) {
        if (controller.signal.aborted) return
        setConvCommonGroupsError(caught instanceof Error ? caught.message : tr('共同群聊加载失败'))
      } finally {
        if (!controller.signal.aborted) setConvCommonGroupsLoading(false)
      }
    })()
    return () => { controller.abort() }
  }, [conversation.conversationRef, conversation.isGroup, convCommonGroups, convCommonGroupsAttempt, insightPanel])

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
          <div ref={moreMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              aria-label={tr('更多功能')}
              title={tr('更多功能')}
              data-arkme-wechat-more-toggle="true"
              onClick={() => setMoreMenuOpen(prev => !prev)}
              style={{ ...styles.moreIconButton, ...(moreMenuOpen || insightPanel !== undefined ? styles.actionButtonActive : {}) }}
            >
              <DotsThree size={20} weight="bold" aria-hidden />
            </button>
            {moreMenuOpen && (
              <div
                role="menu"
                aria-label={tr('微信导入对话更多功能')}
                data-arkme-wechat-more-menu="true"
                style={styles.moreMenuPopover}
              >
                <button
                  type="button"
                  role="menuitem"
                  data-arkme-wechat-menu-item="detail"
                  onClick={() => { setMoreMenuOpen(false); setInsightPanel('detail') }}
                  style={styles.moreMenuItem}
                >
                  <Info size={15} aria-hidden />
                  <span>{tr('对话详情')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-arkme-wechat-menu-item="phones"
                  onClick={() => { setMoreMenuOpen(false); setInsightPanel('phones') }}
                  style={styles.moreMenuItem}
                >
                  <DeviceMobile size={15} aria-hidden />
                  <span>{tr('对话内手机号')}</span>
                </button>
                {conversation.isGroup ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-arkme-wechat-menu-item="group-members"
                    onClick={() => { setMoreMenuOpen(false); setInsightPanel('group-members') }}
                    style={styles.moreMenuItem}
                  >
                    <UsersThree size={15} aria-hidden />
                    <span>{tr('群成员列表')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    data-arkme-wechat-menu-item="common-groups"
                    onClick={() => { setMoreMenuOpen(false); setInsightPanel('common-groups') }}
                    style={styles.moreMenuItem}
                  >
                    <UsersThree size={15} aria-hidden />
                    <span>{tr('共同群聊')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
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

        {insightPanel !== undefined && (() => {
          const panelTitle = insightPanel === 'detail'
            ? tr('对话详情')
            : insightPanel === 'phones'
              ? tr('对话内手机号')
              : insightPanel === 'common-groups'
                ? tr('共同群聊')
                : tr('群成员列表')
          const activeMembers = members.filter(m => m.isInGroup)
          const inactiveMembers = members.filter(m => !m.isInGroup)
          return (
            <aside
              data-arkme-wechat-detail-drawer="true"
              data-arkme-wechat-insight-panel={insightPanel}
              style={styles.detailDrawer}
              aria-label={panelTitle}
            >
              <div style={styles.detailHeader}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>{panelTitle}</span>
                <button type="button" onClick={() => setInsightPanel(undefined)} style={styles.noticeClose} aria-label={tr('关闭详情')}>
                  <X size={15} aria-hidden />
                </button>
              </div>

              {insightPanel === 'detail' && (
                <>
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
                      <div style={styles.detailProfileCard}>
                        <ArkmeUserAvatar
                          avatarRef={detail.avatarRef ?? conversation.avatarRef}
                          size={36}
                          label={detail.name}
                          fallbackContent={<span style={styles.avatarFallback}>{detail.name.slice(0, 1) || '?'}</span>}
                        />
                        <span style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {detail.name}
                        </span>
                      </div>
                      <div style={styles.detailRow}><span>{tr('类型')}</span><span>{detail.isGroup ? tr('微信群聊') : tr('微信私聊')}</span></div>
                      {detail.remark && <div style={styles.detailRow}><span>{tr('备注')}</span><span>{detail.remark}</span></div>}
                      {detail.nickname && <div style={styles.detailRow}><span>{tr('昵称')}</span><span>{detail.nickname}</span></div>}
                      {visibleWechatAlias(detail) && (
                        <div style={styles.detailRow}><span>{tr('微信号')}</span><span>{visibleWechatAlias(detail)}</span></div>
                      )}
                      {!detail.isGroup && (
                        <div style={styles.detailRow}>
                          <span>{tr('共同群聊')}</span>
                          <button
                            type="button"
                            data-arkme-wechat-detail-common-groups-link="true"
                            onClick={() => setInsightPanel('common-groups')}
                            style={styles.detailLinkButton}
                          >
                            {`${String(detail.commonGroupCount ?? 0)} 个 ›`}
                          </button>
                        </div>
                      )}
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
                        <>
                          <div style={styles.detailRow}>
                            <span>{tr('群成员数')}</span>
                            <button
                              type="button"
                              onClick={() => setInsightPanel('group-members')}
                              style={styles.detailLinkButton}
                            >
                              {`${String(membersTotal || detail.groupMemberCount || members.length)} ›`}
                            </button>
                          </div>
                          {detail.groupCommonFriendCount !== undefined && (
                            <div style={styles.detailRow}><span>{tr('群内共同好友数')}</span><span>{detail.groupCommonFriendCount}</span></div>
                          )}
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
                            {members.slice(0, 10).map((member, index) => (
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
                            {(members.length > 10 || membersHasMore) && (
                              <button
                                type="button"
                                onClick={() => setInsightPanel('group-members')}
                                style={styles.retryButton}
                              >
                                {tr('查看全部群成员')}
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}

              {insightPanel === 'phones' && (
                <div style={styles.detailBody}>
                  {convPhonesLoading && <div style={styles.detailHint}>{tr('正在加载对话内手机号…')}</div>}
                  {convPhonesError !== '' && (
                    <div style={{ ...styles.detailHint, color: '#c2413b' }}>
                      <div>{convPhonesError}</div>
                      <button
                        type="button"
                        onClick={() => { setConvPhones(undefined); setConvPhonesAttempt(n => n + 1) }}
                        style={{ ...styles.retryButton, marginTop: 6 }}
                      >
                        {tr('重试')}
                      </button>
                    </div>
                  )}
                  {!convPhonesLoading && convPhonesError === '' && convPhones && convPhones.phones.length === 0 && (
                    <div style={styles.detailHint}>
                      <div>
                        {convPhones.truncated
                          ? tr('已扫描前 2000 条手机号记录，暂未发现本对话相关号码（可能存在未扫描数据）')
                          : tr('该对话暂无手机号记录')}
                      </div>
                      {convPhones.truncated && (
                        <button
                          type="button"
                          onClick={() => { setConvPhones(undefined); setConvPhonesAttempt(n => n + 1) }}
                          style={{ ...styles.retryButton, marginTop: 6 }}
                        >
                          {tr('重新扫描')}
                        </button>
                      )}
                    </div>
                  )}
                  {convPhones && convPhones.phones.map((item, idx) => {
                    const conf = formatConfidenceLabel(item.confidence)
                    return (
                      <div key={`${item.phone}:${String(idx)}`} style={styles.insightCard}>
                        <div style={styles.infoCardTop}>
                          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{item.phone}</span>
                          {item.likelyOwner && <span style={styles.boundBadge}>{item.likelyOwner}</span>}
                          {conf && <span style={styles.infoCardMeta}>{`置信度 ${conf}`}</span>}
                        </div>
                        {item.location && <div style={styles.infoCardSub}>{`归属地：${item.location}`}</div>}
                        {item.lastSeenAtMillis > 0 && (
                          <div style={styles.infoCardSub}>{`最近出现：${formatWechatFullDateTime(item.lastSeenAtMillis)}`}</div>
                        )}
                        {item.reason && <div style={styles.infoCardSub}>{item.reason}</div>}
                        {item.evidence.slice(0, 3).map((ev, evIdx) => (
                          <div key={evIdx} style={styles.evidenceLine}>
                            {ev.content || ev.why}
                          </div>
                        ))}
                      </div>
                    )
                  })}
                  {convPhones?.truncated && (
                    <div style={{ fontSize: 11, color: arkmeTheme.tertiary }}>
                      {tr('仅扫描了前 2000 条手机号记录，结果可能未完全涵盖')}
                    </div>
                  )}
                </div>
              )}

              {insightPanel === 'common-groups' && (
                <div style={styles.detailBody}>
                  {convCommonGroupsLoading && <div style={styles.detailHint}>{tr('正在加载共同群聊…')}</div>}
                  {convCommonGroupsError !== '' && (
                    <div style={{ ...styles.detailHint, color: '#c2413b' }}>
                      <div>{convCommonGroupsError}</div>
                      <button
                        type="button"
                        onClick={() => { setConvCommonGroups(undefined); setConvCommonGroupsAttempt(n => n + 1) }}
                        style={{ ...styles.retryButton, marginTop: 6 }}
                      >
                        {tr('重试')}
                      </button>
                    </div>
                  )}
                  {!convCommonGroupsLoading && convCommonGroupsError === '' && convCommonGroups && (
                    <>
                      <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>
                        {`共 ${String(convCommonGroups.totalCount)} 个共同群聊`}
                        {convCommonGroups.isPartial ? tr('（下方展示已导入示例）') : ''}
                      </div>
                      {convCommonGroups.groups.length === 0 ? (
                        <div style={styles.detailHint}>{tr('暂无可展示的共同群聊')}</div>
                      ) : (
                        convCommonGroups.groups.map((group, idx) => (
                          group.isImported && group.conversationRef ? (
                            <button
                              key={group.conversationRef}
                              type="button"
                              data-arkme-wechat-common-group-item={group.conversationRef}
                              onClick={() => {
                                onSelectConversationRef({
                                  conversationRef: group.conversationRef!,
                                  name: group.name,
                                  isGroup: true,
                                  messageCount: 0,
                                  lastSendAtMillis: group.lastSendAtMillis ?? 0,
                                  isBound: false,
                                  hasBoundChat: false,
                                })
                              }}
                              style={styles.commonGroupRowButton}
                            >
                              <UsersThree size={15} style={{ flex: 'none', color: arkmeTheme.secondary }} aria-hidden />
                              <span style={styles.memberName}>{group.name}</span>
                              <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>进入 ›</span>
                            </button>
                          ) : (
                            <div key={`unimported:${String(idx)}`} style={styles.commonGroupRowStatic}>
                              <UsersThree size={15} style={{ flex: 'none', color: arkmeTheme.tertiary }} aria-hidden />
                              <span style={styles.memberName}>{group.name}</span>
                              <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>{tr('未导入')}</span>
                            </div>
                          )
                        ))
                      )}
                    </>
                  )}
                </div>
              )}

              {insightPanel === 'group-members' && (
                <div style={styles.detailBody}>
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
                  {!membersLoading && membersError === '' && members.length === 0 && (
                    <div style={styles.detailHint}>{tr('暂无群成员发言记录')}</div>
                  )}
                  {activeMembers.length > 0 && (
                    <div style={styles.membersSection}>
                      <div style={styles.membersTitle}>{tr('群成员')} ({activeMembers.length})</div>
                      {activeMembers.map((member, index) => (
                        <div key={`active:${member.name}:${String(index)}`} style={styles.memberRow}>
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
                            {member.isMe ? ` (${tr('我')})` : ''}
                            {!member.isMe && member.isFriend ? ` (${tr('好友')})` : ''}
                          </span>
                          <span style={styles.memberCount}>{member.messageCount}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {inactiveMembers.length > 0 && (
                    <div style={styles.membersSection}>
                      <div style={styles.membersTitle}>{tr('已退群但发过言')} ({inactiveMembers.length})</div>
                      {inactiveMembers.map((member, index) => (
                        <div key={`inactive:${member.name}:${String(index)}`} style={styles.memberRow}>
                          <ArkmeUserAvatar
                            avatarRef={member.avatarRef}
                            lazy
                            size={24}
                            label={member.name}
                            fallbackContent={<span style={styles.avatarFallback}>{member.name.slice(0, 1) || '?'}</span>}
                          />
                          <span style={styles.memberName}>{member.name}</span>
                          <span style={styles.memberCount}>{member.messageCount}</span>
                        </div>
                      ))}
                    </div>
                  )}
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
            </aside>
          )
        })()}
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
    width: 300,
    flex: 'none',
    borderLeft: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
  },
  moreIconButton: {
    width: 32,
    height: 32,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    cursor: 'pointer',
  },
  moreMenuPopover: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    right: 0,
    minWidth: 152,
    padding: 4,
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.menu,
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.14)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    zIndex: 60,
  },
  moreMenuItem: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 10px',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
    cursor: 'pointer',
  },
  detailProfileCard: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 10px',
    borderRadius: 10,
    background: arkmeTheme.subtle,
  },
  detailLinkButton: {
    border: 0,
    padding: 0,
    background: 'transparent',
    color: '#07C160',
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
  insightCard: {
    padding: '10px 11px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
  },
  commonGroupRowButton: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '9px 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
    cursor: 'pointer',
  },
  commonGroupRowStatic: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '9px 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    fontSize: 13,
    boxSizing: 'border-box',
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
