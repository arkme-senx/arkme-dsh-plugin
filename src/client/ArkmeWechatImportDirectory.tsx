// PARITY_SPEC: docs/feature-parity/wechat-import-sidebar-entry.md (跨端对齐必读：侧边栏微信导入二级钻入面板)
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { CaretLeft } from '@phosphor-icons/react/dist/icons/CaretLeft'
import { DeviceMobile } from '@phosphor-icons/react/dist/icons/DeviceMobile'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
import type { ArkmeWechatUiConversation } from '../wechat-import-contract.js'
import { ArkmeOverlayScrollArea } from './ArkmeOverlayScrollArea.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import { formatWechatTimeLabel } from './wechat-import-text.js'
import {
  useWechatImportDirectory,
  wechatImportDirectoryStore,
} from './wechat-import-store.js'

export type WechatImportDirectoryFilter = 'all' | 'private' | 'group'

const INITIAL_PREVIEW_COUNT = 6

export function ArkmeWechatImportDirectory({
  accountKey,
  activeConversationRef,
  activeToolView,
  onBack,
  onSelectConversation,
  onOpenPhones,
  onOpenCommonGroups,
}: {
  accountKey: string
  activeConversationRef?: string | undefined
  activeToolView?: 'phones' | 'common-groups' | undefined
  onBack: () => void
  onSelectConversation: (conversation: ArkmeWechatUiConversation) => void
  onOpenPhones: () => void
  onOpenCommonGroups: () => void
}) {
  const state = useWechatImportDirectory(accountKey, true)
  const [filter, setFilter] = useState<WechatImportDirectoryFilter>('all')
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    setFilter('all')
    setQuery('')
    setShowAll(false)
  }, [accountKey])

  const showFilterTabs = !state.countsComplete || (state.privateCount > 0 && state.groupCount > 0)

  useEffect(() => {
    if (!state.countsComplete) return
    if (filter === 'private' && state.privateCount === 0) setFilter('all')
    if (filter === 'group' && state.groupCount === 0) setFilter('all')
  }, [filter, state.countsComplete, state.privateCount, state.groupCount])

  const filteredConversations = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return state.conversations.filter(item => {
      if (filter === 'private' && item.isGroup) return false
      if (filter === 'group' && !item.isGroup) return false
      if (normalizedQuery === '') return true
      return item.name.toLowerCase().includes(normalizedQuery)
        || (item.remark?.toLowerCase().includes(normalizedQuery) ?? false)
        || (item.nickname?.toLowerCase().includes(normalizedQuery) ?? false)
    })
  }, [filter, query, state.conversations])

  const visibleConversations = useMemo(() => {
    if (showAll || query.trim() !== '' || filteredConversations.length <= INITIAL_PREVIEW_COUNT) {
      return filteredConversations
    }
    return filteredConversations.slice(0, INITIAL_PREVIEW_COUNT)
  }, [filteredConversations, query, showAll])

  const hasCollapsedItems = !showAll && query.trim() === '' && filteredConversations.length > INITIAL_PREVIEW_COUNT

  const expandLabel = filter === 'private'
    ? `查看全部 ${String(filteredConversations.length)} 个私聊`
    : filter === 'group'
      ? `查看全部 ${String(filteredConversations.length)} 个群聊`
      : `查看全部 ${String(filteredConversations.length)} 个会话`

  return (
    <section
      data-arkme-wechat-import-directory="true"
      aria-label={tr('微信导入')}
      style={styles.shell}
    >
      <header style={styles.header}>
        <button
          type="button"
          onClick={onBack}
          aria-label={tr('返回对话列表')}
          data-arkme-wechat-directory-back="true"
          style={styles.backButton}
        >
          <CaretLeft size={16} weight="bold" aria-hidden />
          <span style={styles.headerTitle}>{tr('微信导入')}</span>
        </button>
        <button
          type="button"
          onClick={() => { void wechatImportDirectoryStore.ensureLoaded(accountKey, { force: true }) }}
          aria-label={tr('刷新微信导入列表')}
          title={tr('刷新')}
          style={styles.iconButton}
        >
          <ArrowClockwise size={15} aria-hidden />
        </button>
      </header>

      <div style={styles.controls}>
        <div style={styles.searchWrap}>
          <MagnifyingGlass size={14} style={{ color: arkmeTheme.tertiary, flex: 'none' }} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={tr('筛选微信导入会话')}
            aria-label={tr('筛选微信导入会话')}
            style={styles.searchInput}
          />
        </div>
        {showFilterTabs && (
          <div role="tablist" aria-label={tr('会话分类')} style={styles.filterTabs}>
            {([
              { id: 'all', label: tr('全部') },
              { id: 'private', label: tr('私聊') },
              { id: 'group', label: tr('群聊') },
            ] as const).map(tab => {
              const selected = filter === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-arkme-wechat-filter={tab.id}
                  onClick={() => setFilter(tab.id)}
                  style={{ ...styles.filterTab, ...(selected ? styles.filterTabActive : {}) }}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <ArkmeOverlayScrollArea style={styles.list} role="tree" aria-label={tr('微信导入会话列表')}>
        <div style={styles.quickSection}>
          <button
            type="button"
            role="treeitem"
            aria-selected={activeToolView === 'phones'}
            data-arkme-wechat-quick-entry="phones"
            onClick={onOpenPhones}
            style={{ ...styles.quickRow, ...(activeToolView === 'phones' ? styles.rowActive : {}) }}
          >
            <span style={styles.quickIcon}><DeviceMobile size={16} aria-hidden /></span>
            <span style={styles.quickLabel}>{tr('手机号')}</span>
          </button>
          <button
            type="button"
            role="treeitem"
            aria-selected={activeToolView === 'common-groups'}
            data-arkme-wechat-quick-entry="common-groups"
            onClick={onOpenCommonGroups}
            style={{ ...styles.quickRow, ...(activeToolView === 'common-groups' ? styles.rowActive : {}) }}
          >
            <span style={styles.quickIcon}><UsersThree size={16} aria-hidden /></span>
            <span style={styles.quickLabel}>{tr('共同群好友')}</span>
          </button>
        </div>

        <div style={styles.divider} />

        {state.status === 'loading' && state.conversations.length === 0 && (
          <div style={styles.emptyState}>{tr('正在加载微信导入会话…')}</div>
        )}

        {state.status === 'error' && state.conversations.length === 0 && (
          <div style={styles.emptyState}>
            <div>{state.error || tr('加载失败，请重试')}</div>
            <button
              type="button"
              onClick={() => { void wechatImportDirectoryStore.ensureLoaded(accountKey, { force: true }) }}
              style={styles.retryButton}
            >
              {tr('重试')}
            </button>
          </div>
        )}

        {state.status === 'ready' && filteredConversations.length === 0 && (
          <div style={styles.emptyState}>
            <div>
              {state.hasMore
                ? tr('当前已加载页中暂无匹配会话，可继续加载后续页查找')
                : (query.trim() !== '' ? tr('未找到匹配的微信导入会话') : tr('暂无微信导入对象'))}
            </div>
            {state.hasMore && (
              <button
                type="button"
                disabled={state.loadingMore}
                onClick={() => { void wechatImportDirectoryStore.loadMore(accountKey) }}
                style={styles.retryButton}
              >
                {state.loadingMore ? tr('加载中…') : tr('继续查找')}
              </button>
            )}
          </div>
        )}

        {visibleConversations.map(conversation => {
          const selected = activeToolView === undefined && activeConversationRef === conversation.conversationRef
          const timeText = formatWechatTimeLabel(conversation.lastSendAtMillis)
          return (
            <button
              key={conversation.conversationRef}
              type="button"
              role="treeitem"
              aria-selected={selected}
              data-arkme-wechat-conversation={conversation.conversationRef}
              onClick={() => onSelectConversation(conversation)}
              style={{ ...styles.conversationRow, ...(selected ? styles.rowActive : {}) }}
            >
              <ArkmeUserAvatar
                avatarRef={conversation.avatarRef}
                lazy
                size={34}
                label={conversation.name}
                fallbackContent={
                  <span style={styles.avatarFallback}>
                    {(conversation.name.trim().slice(0, 1) || '微').toUpperCase()}
                  </span>
                }
              />
              <span style={styles.rowBody}>
                <span style={styles.rowTop}>
                  <span style={styles.rowName}>{conversation.name}</span>
                  {conversation.isGroup && <span style={styles.badge}>{tr('群聊')}</span>}
                  {conversation.isBound && <span style={styles.boundBadge}>{tr('已绑定')}</span>}
                  {timeText !== '' && <span style={styles.rowTime}>{timeText}</span>}
                </span>
                <span style={styles.rowSub}>
                  {`${String(Math.max(0, conversation.messageCount))} 条消息`}
                </span>
              </span>
            </button>
          )
        })}

        {hasCollapsedItems && (
          <button
            type="button"
            data-arkme-wechat-expand="true"
            onClick={() => setShowAll(true)}
            style={styles.expandButton}
          >
            {expandLabel}
          </button>
        )}

        {state.error !== undefined && state.error !== '' && state.conversations.length > 0 && (
          <div style={{ ...styles.emptyState, padding: '8px 12px', color: '#c2413b' }}>
            <div>{state.error}</div>
          </div>
        )}

        {state.hasMore && (showAll || query.trim() !== '' || filteredConversations.length <= INITIAL_PREVIEW_COUNT) && (
          <button
            type="button"
            disabled={state.loadingMore}
            data-arkme-wechat-load-more="true"
            onClick={() => { void wechatImportDirectoryStore.loadMore(accountKey) }}
            style={styles.expandButton}
          >
            {state.loadingMore ? tr('正在加载更多…') : tr('加载更多会话')}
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
  quickSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    paddingBottom: 6,
  },
  quickRow: {
    width: '100%',
    height: 36,
    padding: '0 10px',
    border: 0,
    borderRadius: 9,
    background: 'transparent',
    color: arkmeTheme.text,
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
  },
  quickIcon: {
    width: 22,
    height: 22,
    display: 'inline-grid',
    placeItems: 'center',
    color: arkmeTheme.secondary,
  },
  quickLabel: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  divider: {
    height: 1,
    margin: '2px 8px 6px',
    background: arkmeTheme.borderSoft,
    flex: 'none',
  },
  conversationRow: {
    width: '100%',
    padding: '8px 10px',
    border: 0,
    borderRadius: 10,
    background: 'transparent',
    color: arkmeTheme.text,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'left',
    boxSizing: 'border-box',
  },
  rowActive: {
    background: arkmeTheme.active,
  },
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
    fontSize: 13,
    fontWeight: 500,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  badge: {
    flex: 'none',
    fontSize: 10,
    lineHeight: '15px',
    padding: '0 5px',
    borderRadius: 4,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  boundBadge: {
    flex: 'none',
    fontSize: 10,
    lineHeight: '15px',
    padding: '0 5px',
    borderRadius: 4,
    background: 'rgba(7, 193, 96, 0.12)',
    color: '#07C160',
  },
  rowTime: {
    flex: 'none',
    fontSize: 11,
    color: arkmeTheme.tertiary,
  },
  rowSub: {
    fontSize: 11,
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  expandButton: {
    width: '100%',
    marginTop: 4,
    padding: '8px 10px',
    border: 0,
    borderRadius: 9,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
    textAlign: 'center',
  },
  emptyState: {
    padding: '28px 14px',
    color: arkmeTheme.secondary,
    fontSize: 12,
    textAlign: 'center',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 10,
  },
  retryButton: {
    padding: '5px 12px',
    borderRadius: 7,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
}
