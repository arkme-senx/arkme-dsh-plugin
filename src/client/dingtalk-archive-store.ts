// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import { useCallback, useEffect, useState } from 'react'
import type { ArkmeDingTalkArchiveSummary } from '../dingtalk-archive-contract.js'
import { callArkme } from './api.js'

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
