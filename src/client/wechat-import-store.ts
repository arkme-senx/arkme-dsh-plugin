// PARITY_SPEC: docs/feature-parity/wechat-import-sidebar-entry.md (跨端对齐必读：侧边栏微信导入可见性计数与账号隔离缓存)
import { useEffect, useSyncExternalStore } from 'react'
import type {
  ArkmeWechatUiConversation,
  ArkmeWechatUiConversationPage,
} from '../wechat-import-contract.js'
import { callArkme } from './api.js'
import { localDirectoryPreferences, useLocalDirectoryPreferenceHydration } from './local-directory-preferences.js'

const CACHE_TTL_MS = 5 * 60_000
const INITIAL_PAGE_LIMIT = 200
const PIN_ENTRY_KEY = 'wechat_import'

export interface WechatImportDirectoryState {
  accountKey: string
  status: 'unknown' | 'loading' | 'ready' | 'error'
  conversations: readonly ArkmeWechatUiConversation[]
  total: number
  privateCount: number
  groupCount: number
  countsComplete: boolean
  hasMore: boolean
  nextCursor?: string
  loadingMore: boolean
  fetchedAtMillis: number
  lastActivatedAtMillis: number
  error?: string
}

function emptyState(accountKey: string): WechatImportDirectoryState {
  return {
    accountKey,
    status: 'unknown',
    conversations: [],
    total: 0,
    privateCount: 0,
    groupCount: 0,
    countsComplete: false,
    hasMore: false,
    loadingMore: false,
    fetchedAtMillis: 0,
    lastActivatedAtMillis: 0,
  }
}

function summarizeConversations(
  conversations: readonly ArkmeWechatUiConversation[],
  total: number,
  hasMore: boolean,
): { privateCount: number; groupCount: number; countsComplete: boolean; total: number } {
  let privateCount = 0
  let groupCount = 0
  for (const item of conversations) {
    if (item.isGroup) groupCount += 1
    else privateCount += 1
  }
  const normalizedTotal = Math.max(total, conversations.length)
  return {
    privateCount,
    groupCount,
    countsComplete: !hasMore,
    total: normalizedTotal,
  }
}

function dedupeConversations(
  existing: readonly ArkmeWechatUiConversation[],
  incoming: readonly ArkmeWechatUiConversation[],
): ArkmeWechatUiConversation[] {
  const byRef = new Map<string, ArkmeWechatUiConversation>()
  for (const item of existing) byRef.set(item.conversationRef, item)
  for (const item of incoming) byRef.set(item.conversationRef, item)
  return [...byRef.values()]
}

export function wechatImportSidebarSubtitle(state: WechatImportDirectoryState): string {
  if (state.total <= 0) return ''
  if (state.countsComplete) {
    return `已导入${String(state.privateCount)}个私聊，${String(state.groupCount)}个群聊`
  }
  return `已导入 ${String(state.total)} 个会话`
}

export class WechatImportDirectoryStore {
  private readonly states = new Map<string, WechatImportDirectoryState>()
  private readonly inflightRefresh = new Map<string, { epoch: number; controller: AbortController; promise: Promise<void> }>()
  private readonly inflightLoadMore = new Map<string, { epoch: number; controller: AbortController; promise: Promise<void> }>()
  private readonly epochs = new Map<string, number>()
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private epochFor(accountKey: string): number {
    return this.epochs.get(accountKey) ?? 0
  }

  private bumpEpoch(accountKey: string): number {
    const next = this.epochFor(accountKey) + 1
    this.epochs.set(accountKey, next)
    return next
  }

  snapshot(accountKey: string | undefined): WechatImportDirectoryState {
    if (!accountKey) return emptyState('')
    let state = this.states.get(accountKey)
    if (state === undefined) {
      state = emptyState(accountKey)
      this.states.set(accountKey, state)
    }
    return state
  }

  markActivated(accountKey: string | undefined): void {
    if (!accountKey) return
    const current = this.snapshot(accountKey)
    this.states.set(accountKey, { ...current, lastActivatedAtMillis: Date.now() })
    this.emit()
  }

  invalidate(accountKey?: string): void {
    if (accountKey === undefined) {
      for (const key of this.states.keys()) {
        this.bumpEpoch(key)
        this.inflightRefresh.get(key)?.controller.abort()
        this.inflightLoadMore.get(key)?.controller.abort()
      }
      this.inflightRefresh.clear()
      this.inflightLoadMore.clear()
      this.states.clear()
      this.emit()
      return
    }
    this.bumpEpoch(accountKey)
    this.inflightRefresh.get(accountKey)?.controller.abort()
    this.inflightLoadMore.get(accountKey)?.controller.abort()
    this.inflightRefresh.delete(accountKey)
    this.inflightLoadMore.delete(accountKey)
    this.states.delete(accountKey)
    this.emit()
  }

  async ensureLoaded(accountKey: string, options: { force?: boolean } = {}): Promise<void> {
    if (!accountKey) return
    const current = this.snapshot(accountKey)
    const now = Date.now()
    if (!options.force && current.status === 'ready' && now - current.fetchedAtMillis < CACHE_TTL_MS) {
      return
    }
    const existing = this.inflightRefresh.get(accountKey)
    if (existing !== undefined && !options.force) {
      return await existing.promise
    }
    if (existing !== undefined) {
      existing.controller.abort()
      this.inflightRefresh.delete(accountKey)
    }
    const loadMoreActive = this.inflightLoadMore.get(accountKey)
    if (loadMoreActive !== undefined) {
      loadMoreActive.controller.abort()
      this.inflightLoadMore.delete(accountKey)
    }

    const epoch = this.bumpEpoch(accountKey)
    const controller = new AbortController()
    const hadData = current.total > 0 || current.conversations.length > 0
    this.states.set(accountKey, {
      ...current,
      status: hadData ? current.status : 'loading',
      loadingMore: false,
    })
    this.emit()

    const promise = (async () => {
      try {
        const page = await callArkme<ArkmeWechatUiConversationPage>('wechat.query', {
          op: 'conversations',
          limit: INITIAL_PAGE_LIMIT,
          includeBound: true,
        }, controller.signal)
        if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
        const latest = this.snapshot(accountKey)
        const conversations = dedupeConversations([], page.conversations)
        const summary = summarizeConversations(conversations, page.total, page.hasMore)
        this.states.set(accountKey, {
          accountKey,
          status: 'ready',
          conversations,
          total: summary.total,
          privateCount: summary.privateCount,
          groupCount: summary.groupCount,
          countsComplete: summary.countsComplete,
          hasMore: page.hasMore && page.nextCursor !== undefined,
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
          loadingMore: false,
          fetchedAtMillis: Date.now(),
          lastActivatedAtMillis: latest.lastActivatedAtMillis,
        })
        this.emit()
      } catch (caught) {
        if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
        const latest = this.snapshot(accountKey)
        const message = caught instanceof Error ? caught.message : '微信导入列表加载失败'
        // Fail-open when cached positive data exists so weak networks do not hide the sidebar card.
        this.states.set(accountKey, {
          ...latest,
          status: latest.total > 0 ? 'ready' : 'error',
          loadingMore: false,
          error: message,
        })
        this.emit()
      } finally {
        if (this.inflightRefresh.get(accountKey)?.epoch === epoch) {
          this.inflightRefresh.delete(accountKey)
        }
      }
    })()

    this.inflightRefresh.set(accountKey, { epoch, controller, promise })
    return await promise
  }

  async loadMore(accountKey: string): Promise<void> {
    if (!accountKey) return
    const current = this.snapshot(accountKey)
    if (!current.hasMore || current.nextCursor === undefined || current.loadingMore) return
    const existing = this.inflightLoadMore.get(accountKey)
    if (existing !== undefined) return await existing.promise

    const epoch = this.epochFor(accountKey)
    const cursor = current.nextCursor
    const controller = new AbortController()
    const { error: _prevError, ...restCurrent } = current
    this.states.set(accountKey, { ...restCurrent, loadingMore: true })
    this.emit()

    const promise = (async () => {
      try {
        const page = await callArkme<ArkmeWechatUiConversationPage>('wechat.query', {
          op: 'conversations',
          limit: INITIAL_PAGE_LIMIT,
          cursor,
          includeBound: true,
        }, controller.signal)
        if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
        const latest = this.snapshot(accountKey)
        const merged = dedupeConversations(latest.conversations, page.conversations)
        const cursorAdvanced = page.nextCursor !== undefined && page.nextCursor !== cursor
        const nextHasMore = page.hasMore && cursorAdvanced && page.conversations.length > 0
        const summary = summarizeConversations(merged, Math.max(latest.total, page.total), nextHasMore)
        this.states.set(accountKey, {
          accountKey,
          status: 'ready',
          conversations: merged,
          total: summary.total,
          privateCount: summary.privateCount,
          groupCount: summary.groupCount,
          countsComplete: summary.countsComplete,
          hasMore: nextHasMore,
          ...(nextHasMore && page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          loadingMore: false,
          fetchedAtMillis: Date.now(),
          lastActivatedAtMillis: latest.lastActivatedAtMillis,
        })
        this.emit()
      } catch (caught) {
        if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
        const latest = this.snapshot(accountKey)
        this.states.set(accountKey, {
          ...latest,
          loadingMore: false,
          error: caught instanceof Error ? caught.message : '加载更多失败，请重试',
        })
        this.emit()
      } finally {
        if (this.inflightLoadMore.get(accountKey)?.epoch === epoch) {
          this.inflightLoadMore.delete(accountKey)
        }
      }
    })()

    this.inflightLoadMore.set(accountKey, { epoch, controller, promise })
    return await promise
  }
}

export const wechatImportDirectoryStore = new WechatImportDirectoryStore()

const EMPTY_SNAPSHOT = emptyState('')

export function useWechatImportDirectory(
  accountKey: string | undefined,
  enabled: boolean,
): WechatImportDirectoryState {
  const state = useSyncExternalStore(
    wechatImportDirectoryStore.subscribe,
    () => (accountKey ? wechatImportDirectoryStore.snapshot(accountKey) : EMPTY_SNAPSHOT),
    () => EMPTY_SNAPSHOT,
  )
  useEffect(() => {
    if (!enabled || !accountKey) return
    void wechatImportDirectoryStore.ensureLoaded(accountKey)
  }, [accountKey, enabled])
  return state
}

export class WechatImportDirectoryPinPreferences {
  private readonly listeners = new Set<() => void>()
  private subscribed = false
  private ensureSubscribed(): void {
    if (this.subscribed) return
    this.subscribed = true
    localDirectoryPreferences.subscribe(this.invalidate)
  }
  subscribe = (listener: () => void): (() => void) => {
    this.ensureSubscribed()
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  invalidate = (): void => {
    for (const listener of this.listeners) listener()
  }
  read = (accountKey: string): boolean => {
    if (!accountKey) return false
    return localDirectoryPreferences.read(accountKey)[PIN_ENTRY_KEY]?.pinned === true
  }
  pin(accountKey: string, pinned: boolean): void | Promise<void> {
    if (!accountKey) throw new Error('请先登录')
    return localDirectoryPreferences.set(accountKey, PIN_ENTRY_KEY, {
      pinned,
      pinnedAt: pinned ? Date.now() : 0,
    })
  }
}

export const wechatImportPinPreferences = new WechatImportDirectoryPinPreferences()

export function useWechatImportDirectoryPin(accountKey: string): boolean {
  useLocalDirectoryPreferenceHydration(accountKey)
  return useSyncExternalStore(
    wechatImportPinPreferences.subscribe,
    () => wechatImportPinPreferences.read(accountKey),
    () => false,
  )
}
