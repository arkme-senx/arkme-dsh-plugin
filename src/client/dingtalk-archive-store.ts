// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type {
  ArkmeDingTalkArchiveChat,
  ArkmeDingTalkArchivePage,
  ArkmeDingTalkArchiveSummary,
} from '../dingtalk-archive-contract.js'
import { callArkme } from './api.js'
import { localDirectoryPreferences, useLocalDirectoryPreferenceHydration } from './local-directory-preferences.js'

interface AccountSummaryCache {
  accountKey: string
  summary?: ArkmeDingTalkArchiveSummary
  fetchedAt: number
  disabled?: boolean
  malformed?: boolean
  retryAttempts: number
}

const POLL_IMPORTING_MS = 12_000
const IDLE_RECHECK_MS = 60_000
const INITIAL_RETRY_BACKOFF_MS = [15_000, 30_000, 60_000] as const

let currentCache: AccountSummaryCache | undefined
const subscribers = new Set<() => void>()
const pollConsumers = new Map<symbol, string>()
let activeFetchAccountKey: string | undefined
let activeFetchPromise: Promise<ArkmeDingTalkArchiveSummary | undefined> | undefined
let activeFetchController: AbortController | undefined
let pollTimer: ReturnType<typeof setTimeout> | undefined
let globalListenersAttached = false

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isValidActiveBatch(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const batch = value as Record<string, unknown>
  if (!isFiniteNumber(batch.createdAt)) return false
  if (batch.updatedAt !== undefined && !isFiniteNumber(batch.updatedAt)) return false
  return true
}

function isValidDingTalkArchiveSummary(value: unknown): value is ArkmeDingTalkArchiveSummary {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (
    record.state !== 'disabled'
    && record.state !== 'empty'
    && record.state !== 'importing'
    && record.state !== 'ready'
  ) {
    return false
  }
  return (
    typeof record.hasArchive === 'boolean'
    && isFiniteNumber(record.serverTime)
    && Array.isArray(record.activeBatches)
    && record.activeBatches.every(isValidActiveBatch)
    && isFiniteNumber(record.completedBatches)
    && isFiniteNumber(record.deletingBatches)
    && isFiniteNumber(record.completedMessages)
    && typeof record.completedMessagesExact === 'boolean'
    && isFiniteNumber(record.uploadingReceived)
    && isFiniteNumber(record.uploadingTotal)
    && isFiniteNumber(record.uploadingAdded)
    && typeof record.canReadProgressive === 'boolean'
  )
}

function notify(): void {
  for (const listener of subscribers) listener()
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true
}

function clearPollTimer(): void {
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

function activePollAccountKey(): string | undefined {
  if (!currentCache) return undefined
  for (const key of pollConsumers.values()) {
    if (key === currentCache.accountKey) return key
  }
  return undefined
}

function scheduleModulePoll(): void {
  clearPollTimer()
  const accountKey = activePollAccountKey()
  if (!accountKey || currentCache?.accountKey !== accountKey) return
  if (currentCache.disabled || currentCache.malformed) return
  if (isDocumentHidden()) return
  let delayMs: number | undefined
  if (currentCache.summary?.state === 'importing') {
    delayMs = POLL_IMPORTING_MS
  } else if (
    currentCache.summary === undefined
    && currentCache.retryAttempts > 0
    && currentCache.retryAttempts <= INITIAL_RETRY_BACKOFF_MS.length
  ) {
    delayMs = INITIAL_RETRY_BACKOFF_MS[currentCache.retryAttempts - 1]
  }
  if (delayMs === undefined) return
  pollTimer = setTimeout(() => {
    pollTimer = undefined
    if (isDocumentHidden()) return
    const targetKey = activePollAccountKey()
    if (!targetKey || currentCache?.accountKey !== targetKey) return
    void refreshDingTalkArchiveSummary(targetKey, { force: true }).finally(() => {
      scheduleModulePoll()
    })
  }, delayMs)
}

function handleGlobalActivity(): void {
  if (isDocumentHidden()) {
    clearPollTimer()
    return
  }
  const accountKey = activePollAccountKey()
  if (!accountKey || currentCache?.accountKey !== accountKey || currentCache.disabled) return
  const state = currentCache.summary?.state
  if (state === 'importing') {
    clearPollTimer()
    void refreshDingTalkArchiveSummary(accountKey, { force: true }).finally(() => {
      scheduleModulePoll()
    })
    return
  }
  if (state === 'empty' || state === 'ready' || state === undefined) {
    const canRecheckUndefined = state === undefined
      && (!currentCache.malformed || Date.now() - currentCache.fetchedAt >= IDLE_RECHECK_MS)
    if (Date.now() - currentCache.fetchedAt >= IDLE_RECHECK_MS || canRecheckUndefined) {
      if (state === undefined) {
        currentCache = { ...currentCache, malformed: false, retryAttempts: 0 }
      }
      void refreshDingTalkArchiveSummary(accountKey, { force: true }).finally(() => {
        scheduleModulePoll()
      })
    }
  }
}

function ensureGlobalListeners(): void {
  if (globalListenersAttached) return
  globalListenersAttached = true
  if (typeof window !== 'undefined') window.addEventListener('focus', handleGlobalActivity)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleGlobalActivity)
}

function detachGlobalListenersIfIdle(): void {
  if (!globalListenersAttached || pollConsumers.size > 0) return
  globalListenersAttached = false
  clearPollTimer()
  if (typeof window !== 'undefined') window.removeEventListener('focus', handleGlobalActivity)
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleGlobalActivity)
}

function switchAccountScope(accountKey: string | undefined): void {
  if (accountKey === undefined) {
    if (currentCache === undefined && activeFetchController === undefined) return
    clearPollTimer()
    activeFetchController?.abort()
    activeFetchController = undefined
    activeFetchAccountKey = undefined
    activeFetchPromise = undefined
    currentCache = undefined
    notify()
    return
  }
  if (currentCache?.accountKey === accountKey) return
  clearPollTimer()
  activeFetchController?.abort()
  activeFetchController = undefined
  activeFetchAccountKey = undefined
  activeFetchPromise = undefined
  currentCache = { accountKey, fetchedAt: 0, retryAttempts: 0 }
  notify()
}

export function getCachedDingTalkArchiveSummary(accountKey: string | undefined): ArkmeDingTalkArchiveSummary | undefined {
  if (!accountKey || currentCache?.accountKey !== accountKey) return undefined
  return currentCache.summary
}

export async function refreshDingTalkArchiveSummary(
  accountKey: string | undefined,
  options: { force?: boolean } = {},
): Promise<ArkmeDingTalkArchiveSummary | undefined> {
  if (!accountKey) return undefined
  switchAccountScope(accountKey)
  if (!currentCache || currentCache.accountKey !== accountKey) return undefined
  if (!options.force) {
    if (currentCache.disabled) return currentCache.summary
    if (currentCache.malformed && Date.now() - currentCache.fetchedAt < IDLE_RECHECK_MS) {
      return undefined
    }
    const state = currentCache.summary?.state
    if ((state === 'empty' || state === 'ready') && Date.now() - currentCache.fetchedAt < IDLE_RECHECK_MS) {
      return currentCache.summary
    }
  }
  if (activeFetchPromise && activeFetchAccountKey === accountKey) {
    return await activeFetchPromise
  }
  const controller = new AbortController()
  activeFetchController = controller
  activeFetchAccountKey = accountKey
  const request = (async () => {
    try {
      const next = await callArkme<unknown>('dingtalk.archive.summary', {}, controller.signal)
      if (controller.signal.aborted || currentCache?.accountKey !== accountKey) return undefined
      if (!isValidDingTalkArchiveSummary(next)) {
        if (currentCache.summary !== undefined) {
          // Preserve last known valid summary on transient malformed responses; keep importing poll alive.
          scheduleModulePoll()
          return currentCache.summary
        }
        clearPollTimer()
        currentCache = {
          accountKey,
          fetchedAt: Date.now(),
          malformed: true,
          retryAttempts: 0,
        }
        notify()
        return undefined
      }
      currentCache = {
        accountKey,
        summary: next,
        fetchedAt: Date.now(),
        disabled: next.state === 'disabled',
        malformed: false,
        retryAttempts: 0,
      }
      notify()
      scheduleModulePoll()
      return next
    } catch {
      if (!controller.signal.aborted && currentCache?.accountKey === accountKey && currentCache.summary === undefined && !currentCache.disabled) {
        currentCache = {
          ...currentCache,
          retryAttempts: currentCache.retryAttempts + 1,
        }
        scheduleModulePoll()
      }
      return currentCache?.accountKey === accountKey ? currentCache.summary : undefined
    } finally {
      if (activeFetchController === controller) {
        activeFetchController = undefined
        activeFetchAccountKey = undefined
        activeFetchPromise = undefined
      }
    }
  })()
  activeFetchPromise = request
  return await request
}

export function clearDingTalkArchiveSummaryCache(): void {
  switchAccountScope(undefined)
}

export function registerDingTalkArchivePollConsumer(accountKey: string): () => void {
  const token = Symbol('dingtalk-poll-consumer')
  pollConsumers.set(token, accountKey)
  ensureGlobalListeners()
  scheduleModulePoll()
  return () => {
    pollConsumers.delete(token)
    detachGlobalListenersIfIdle()
    if (pollConsumers.size > 0) scheduleModulePoll()
  }
}

export function dingTalkImportingPercent(summary: ArkmeDingTalkArchiveSummary): number {
  const total = typeof summary.uploadingTotal === 'number' && Number.isFinite(summary.uploadingTotal) ? summary.uploadingTotal : 0
  const received = typeof summary.uploadingReceived === 'number' && Number.isFinite(summary.uploadingReceived) ? summary.uploadingReceived : 0
  if (total <= 0) return 0
  return Math.min(99, Math.max(0, Math.floor((received / total) * 100)))
}

export function isDingTalkImportStalled(summary: ArkmeDingTalkArchiveSummary): boolean {
  if (!Array.isArray(summary.activeBatches) || typeof summary.serverTime !== 'number' || !Number.isFinite(summary.serverTime)) {
    return false
  }
  const latestUpdate = summary.activeBatches.reduce((max, item) => {
    if (typeof item !== 'object' || item === null) return max
    const updated = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) && item.updatedAt > 0
      ? item.updatedAt
      : 0
    const created = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0
      ? item.createdAt
      : 0
    return Math.max(max, updated > 0 ? updated : created)
  }, 0)
  return latestUpdate > 0 && summary.serverTime - latestUpdate >= 90_000
}

export function useDingTalkArchiveSummary(
  accountKey: string | undefined,
  enabled: boolean,
  pollWhenImporting = true,
): {
  summary: ArkmeDingTalkArchiveSummary | undefined
  refresh: (force?: boolean) => Promise<ArkmeDingTalkArchiveSummary | undefined>
} {
  const [, setTick] = useState(0)

  useEffect(() => {
    const listener = () => { setTick(value => value + 1) }
    subscribers.add(listener)
    return () => { subscribers.delete(listener) }
  }, [])

  useEffect(() => {
    if (!accountKey) {
      // Only clear global cache when signed out (no accountKey), never when a single surface toggles enabled=false.
      clearDingTalkArchiveSummaryCache()
      return
    }
    if (!enabled) return
    switchAccountScope(accountKey)
    void refreshDingTalkArchiveSummary(accountKey)
  }, [accountKey, enabled])

  useEffect(() => {
    if (!enabled || !accountKey || !pollWhenImporting) return
    return registerDingTalkArchivePollConsumer(accountKey)
  }, [accountKey, enabled, pollWhenImporting])

  const summary = accountKey ? getCachedDingTalkArchiveSummary(accountKey) : undefined

  const refresh = useCallback(
    async (force = true) => await refreshDingTalkArchiveSummary(accountKey, { force }),
    [accountKey],
  )

  return { summary, refresh }
}

const PIN_ENTRY_KEY = 'dingtalk_archive'

export class DingTalkArchiveDirectoryPinPreferences {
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

export const dingTalkArchivePinPreferences = new DingTalkArchiveDirectoryPinPreferences()

export function useDingTalkArchiveDirectoryPin(accountKey: string): boolean {
  useLocalDirectoryPreferenceHydration(accountKey)
  return useSyncExternalStore(
    dingTalkArchivePinPreferences.subscribe,
    () => dingTalkArchivePinPreferences.read(accountKey),
    () => false,
  )
}

export interface DingTalkArchiveDirectoryState {
  accountKey: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  query: string
  chats: readonly ArkmeDingTalkArchiveChat[]
  cursor?: string | undefined
  failedCursor?: string | undefined
  loadingMore: boolean
  error: string
  stale: boolean
  selfSenderByScope: Readonly<Record<string, string>>
  lastActivatedAtMillis: number
}

function emptyDirectoryState(accountKey: string): DingTalkArchiveDirectoryState {
  return {
    accountKey,
    status: 'idle',
    query: '',
    chats: [],
    loadingMore: false,
    error: '',
    stale: false,
    selfSenderByScope: {},
    lastActivatedAtMillis: 0,
  }
}

function mergeChats(
  existing: readonly ArkmeDingTalkArchiveChat[],
  incoming: readonly ArkmeDingTalkArchiveChat[],
): ArkmeDingTalkArchiveChat[] {
  const seen = new Set(existing.map(item => `${item.scope}:${item.cid}`))
  const next = [...existing]
  for (const item of incoming) {
    const key = `${item.scope}:${item.cid}`
    if (!seen.has(key)) {
      seen.add(key)
      next.push(item)
    }
  }
  return next
}

function safeDirectoryError(error: unknown): { message: string; stale: boolean } {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : ''
  if (error instanceof Error && error.message.trim() !== '') {
    const message = error.message.trim().slice(0, 160)
    return {
      message,
      stale: code === 'dingtalk-archive-stale' || message.includes('从头刷新') || message.includes('已变化'),
    }
  }
  return { message: '加载失败，请稍后重试', stale: code === 'dingtalk-archive-stale' }
}

export class DingTalkArchiveDirectoryStore {
  private readonly states = new Map<string, DingTalkArchiveDirectoryState>()
  private readonly epochs = new Map<string, number>()
  private readonly inflight = new Map<string, { epoch: number; controller: AbortController }>()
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

  snapshot(accountKey: string | undefined): DingTalkArchiveDirectoryState {
    if (!accountKey) return emptyDirectoryState('')
    let state = this.states.get(accountKey)
    if (state === undefined) {
      state = emptyDirectoryState(accountKey)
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

  recordSelfSender(accountKey: string | undefined, scope: string, senderKey: string): void {
    if (!accountKey || !scope || !senderKey) return
    const current = this.snapshot(accountKey)
    if (current.selfSenderByScope[scope] === senderKey) return
    this.states.set(accountKey, {
      ...current,
      selfSenderByScope: { ...current.selfSenderByScope, [scope]: senderKey },
    })
    this.emit()
  }

  invalidate(accountKey?: string): void {
    if (accountKey === undefined) {
      for (const key of new Set([...this.states.keys(), ...this.inflight.keys()])) {
        this.bumpEpoch(key)
        this.inflight.get(key)?.controller.abort()
        this.inflight.delete(key)
      }
      this.states.clear()
      this.emit()
      return
    }
    this.bumpEpoch(accountKey)
    this.inflight.get(accountKey)?.controller.abort()
    this.inflight.delete(accountKey)
    this.states.delete(accountKey)
    this.emit()
  }

  async load(
    accountKey: string,
    options: { query?: string | undefined; cursor?: string | undefined; force?: boolean | undefined } = {},
  ): Promise<void> {
    if (!accountKey) return
    const current = this.snapshot(accountKey)
    const nextQuery = options.query !== undefined ? options.query.trim() : current.query
    const isInitial = options.cursor === undefined
    if (isInitial && !options.force && current.status === 'ready' && current.query === nextQuery) {
      return
    }
    if (!isInitial && current.status === 'loading' && !current.loadingMore) {
      return
    }
    this.inflight.get(accountKey)?.controller.abort()
    const controller = new AbortController()
    const epoch = this.bumpEpoch(accountKey)
    this.inflight.set(accountKey, { epoch, controller })

    this.states.set(accountKey, {
      ...current,
      query: nextQuery,
      status: isInitial ? 'loading' : current.status === 'idle' ? 'loading' : current.status,
      loadingMore: !isInitial,
      error: '',
      stale: false,
      ...(isInitial ? { cursor: undefined, failedCursor: undefined } : {}),
      ...(isInitial && current.query !== nextQuery ? { chats: [] } : {}),
    })
    this.emit()

    try {
      const page = await callArkme<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveChat>>(
        'dingtalk.archive.chats',
        {
          includeUploading: true,
          ...(nextQuery !== '' ? { q: nextQuery } : {}),
          ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        },
        controller.signal,
      )
      if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
      const latest = this.snapshot(accountKey)
      const chats = isInitial ? page.items : mergeChats(latest.chats, page.items)
      const nextSelf = page.selfSenderByScope && Object.keys(page.selfSenderByScope).length > 0
        ? { ...latest.selfSenderByScope, ...page.selfSenderByScope }
        : latest.selfSenderByScope
      this.states.set(accountKey, {
        ...latest,
        query: nextQuery,
        status: 'ready',
        chats,
        ...(page.cursor ? { cursor: page.cursor } : { cursor: undefined }),
        failedCursor: undefined,
        loadingMore: false,
        error: '',
        stale: false,
        selfSenderByScope: nextSelf,
      })
      this.emit()
    } catch (caught) {
      if (controller.signal.aborted || this.epochFor(accountKey) !== epoch) return
      const latest = this.snapshot(accountKey)
      const { message, stale } = safeDirectoryError(caught)
      this.states.set(accountKey, {
        ...latest,
        status: latest.chats.length > 0 ? 'ready' : 'error',
        loadingMore: false,
        error: message,
        stale,
        ...(stale ? { cursor: undefined, failedCursor: undefined } : { failedCursor: options.cursor }),
      })
      this.emit()
    } finally {
      if (this.inflight.get(accountKey)?.epoch === epoch) {
        this.inflight.delete(accountKey)
      }
    }
  }
}

export const dingTalkArchiveDirectoryStore = new DingTalkArchiveDirectoryStore()

const EMPTY_DIR_SNAPSHOT = emptyDirectoryState('')

export function useDingTalkArchiveDirectory(
  accountKey: string | undefined,
  enabled: boolean,
): DingTalkArchiveDirectoryState {
  const state = useSyncExternalStore(
    dingTalkArchiveDirectoryStore.subscribe,
    () => (accountKey ? dingTalkArchiveDirectoryStore.snapshot(accountKey) : EMPTY_DIR_SNAPSHOT),
    () => EMPTY_DIR_SNAPSHOT,
  )
  useEffect(() => {
    if (!enabled || !accountKey) return
    void dingTalkArchiveDirectoryStore.load(accountKey)
  }, [accountKey, enabled])
  return state
}
