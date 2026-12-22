// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import { isUnifiedTimelineWindowLimitError, refreshUnifiedTimelineWindow } from './unified-timeline-window.js'
import { unifiedTimelineEventMatchesAnchorId } from '../unified-chat-timeline.js'
import type { ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeTimelinePage } from '../types.js'
import { ArkmeClientError } from './api.js'
import { isArkmeTransientReadFailure } from './read-retry.js'
import { withArkmeReadDeadline } from './read-deadline.js'

const INITIAL_CACHE_BUDGET_MS = 120
const NEWER_CACHE_BUDGET_MS = 35

export function conversationEntryTracingEnabled(): boolean {
  try { return localStorage.getItem('arkme:conversation-entry-timing') === '1' }
  catch { return false }
}

/** No account, conversation, message, or cursor values enter the diagnostic output. */
export function traceConversationEntry(start: number, cache: 'memory' | 'cold') {
  const seen = new Set<string>()
  return (phase: 'local-start' | 'local-ready' | 'local-miss' | 'local-budget' | 'network-start' | 'network-ready' | 'first-paint' | 'failed') => {
    if (seen.has(phase)) return
    seen.add(phase)
    console.debug('arkme: conversation entry', { cache, phase, millis: Math.round(performance.now() - start) })
  }
}

// A retryable permission or stale-account response must not trigger local recovery.
export function invalidatesTimelineAccess(error: unknown, missingConversation = true): boolean {
  if (!(error instanceof ArkmeClientError)) return false
  const { code, reason } = error.body
  // An active member's missing single `around` anchor carries an explicit backend reason.
  if (code === 'arkme-code-2001' && reason === 'chat_timeline_anchor_not_found') return false
  // On conversation-scoped reads and updated around endpoints, bare 2001 covers an absent chat or membership.
  return missingConversation && code === 'arkme-code-2001' || ['arkme-code-1004', 'auth-http-401', 'auth-http-403',
    'login-required', 'login-expired', 'source-ref-invalid', 'read-account-changed', 'chat-timeline-source-invalid',
    'team-source-access-changed', 'team-account-changed'].includes(code)
}

export function isTimelineTransportFailure(error: unknown): boolean {
  return error instanceof ArkmeClientError
    ? !invalidatesTimelineAccess(error) && (error.body.failureKind === 'service_unavailable'
      || ['arkme-network-error', 'arkme-timeout'].includes(error.body.code)
      || error.body.retryable && ['arkme-http-error', 'arkme-code-1002'].includes(error.body.code))
    : isArkmeTransientReadFailure(error)
}

export interface InitialCacheRaceHandle<T> {
  readonly fastResult: Promise<T | undefined>
  readonly lateResult: Promise<T | undefined>
  cancel(): void
}

/**
 * Give local SQLite a short head-start without aborting it when the head-start window expires.
 * If the disk read takes slightly longer than `budgetMillis` while network is still pending,
 * `lateResult` still paints local cached messages and dismisses the skeleton early.
 */
export function raceInitialConversationCache<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  offline: boolean,
  budgetMillis = INITIAL_CACHE_BUDGET_MS,
): InitialCacheRaceHandle<T> {
  if (offline) {
    return {
      fastResult: withArkmeReadDeadline(read, signal),
      lateResult: Promise.resolve(undefined),
      cancel() {},
    }
  }
  const localController = new AbortController()
  const localSignal = AbortSignal.any([signal, localController.signal])
  let fastSettled = false
  let lateResolve!: (value: T | undefined) => void
  const lateResult = new Promise<T | undefined>(resolve => { lateResolve = resolve })
  const readPromise = withArkmeReadDeadline(read, localSignal)
  let timer: ReturnType<typeof setTimeout> | undefined
  let cleanupParentAbort: (() => void) | undefined
  const fastResult = new Promise<T | undefined>((resolve, reject) => {
    const onParentAbort = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      if (!fastSettled) {
        fastSettled = true
        reject(signal.reason)
      }
      lateResolve(undefined)
    }
    if (signal.aborted) {
      onParentAbort()
      return
    }
    signal.addEventListener('abort', onParentAbort, { once: true })
    cleanupParentAbort = () => signal.removeEventListener('abort', onParentAbort)
    timer = setTimeout(() => {
      timer = undefined
      if (!fastSettled) {
        fastSettled = true
        resolve(undefined)
      }
    }, budgetMillis)
    void readPromise.then(
      value => {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        cleanupParentAbort?.()
        if (!fastSettled) {
          fastSettled = true
          resolve(value)
          lateResolve(undefined)
        } else if (!localSignal.aborted) {
          lateResolve(value)
        } else {
          lateResolve(undefined)
        }
      },
      error => {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        cleanupParentAbort?.()
        if (!fastSettled) {
          fastSettled = true
          reject(error)
        }
        lateResolve(undefined)
      },
    )
  })
  return {
    fastResult,
    lateResult,
    cancel() {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      cleanupParentAbort?.()
      if (!localController.signal.aborted) localController.abort()
      lateResolve(undefined)
    },
  }
}

/** An optional local read must not postpone the only foreground network read. */
export async function readInitialConversationCache<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  offline: boolean,
  budgetMillis = INITIAL_CACHE_BUDGET_MS,
): Promise<T | undefined> {
  if (offline) return await withArkmeReadDeadline(read, signal)
  const budget = AbortSignal.timeout(budgetMillis)
  try {
    return await withArkmeReadDeadline(read, AbortSignal.any([signal, budget]))
  } catch (error) {
    signal.throwIfAborted()
    if (budget.aborted && error === budget.reason) return undefined
    throw error
  }
}

/** An exact committed history page can satisfy its remote cursor while it is current. */
export async function readConversationAdjacentPage(
  readLocal: (signal: AbortSignal) => Promise<ArkmeTimelinePage>,
  readRemote: () => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  offline: boolean,
  requestedCursor: string | undefined,
  direction: 'older' | 'newer',
  cacheDecision?: (result: string) => void,
  knownLatestSequence = 0,
): Promise<ArkmeTimelinePage> {
  if (offline) {
    const page = await withArkmeReadDeadline(readLocal, signal)
    signal.throwIfAborted()
    cacheDecision?.('offline')
    return page
  }
  try {
    const page = await readInitialConversationCache(readLocal, signal, false,
      direction === 'newer' ? NEWER_CACHE_BUDGET_MS : INITIAL_CACHE_BUDGET_MS)
    signal.throwIfAborted()
    const window = page?.unified
    const hasMore = direction === 'older' ? window?.olderHasMore : window?.newerHasMore
    const continuation = direction === 'older' ? window?.olderCursor : window?.newerCursor
    if (page?.cache?.origin === 'local' && page.cache.persistence === 'committed' && page.cache.stale === false
      && window?.complete && window.windowTokens.length
      && (direction !== 'newer' || hasMore || Math.max(0, ...window.events.flatMap(event =>
        event.kind === 'message' ? [event.item.sequence ?? 0] : [])) >= knownLatestSequence)
      && (!hasMore || continuation && continuation !== requestedCursor)) {
      cacheDecision?.('hit')
      return page
    }
    cacheDecision?.(!page ? 'budget-expired' : page.cache?.stale ? 'stale' : !window?.complete ? 'incomplete' : 'unusable-window')
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ArkmeClientError && ['read-account-changed', 'chat-timeline-source-invalid'].includes(error.body.code)) throw error
    cacheDecision?.(error instanceof ArkmeClientError && error.body.code === 'chat-timeline-cache-miss' ? 'miss' : 'read-error')
  }
  signal.throwIfAborted()
  return await readRemote()
}

/** The loaded read window, independent of cache storage and message enhancement state. */
export interface ConversationTimelineReadWindow {
  readonly unified?: import('../unified-chat-timeline.js').ArkmeUnifiedTimelineWindow | undefined
  readonly items: readonly ArkmeTimelineItem[]
  readonly mode?: 'latest' | 'around'
  readonly aroundSequenceRange?: { readonly minimumSequence: number; readonly maximumSequence: number }
}

export function maxContiguousUnreadSequence(
  sequences: readonly number[],
  through: number,
): number {
  const sorted = Array.from(new Set(sequences.filter(seq => Number.isSafeInteger(seq) && seq > through))).sort((a, b) => a - b)
  let cursor = through
  for (const seq of sorted) {
    if (seq === cursor + 1) cursor = seq
    else break
  }
  return cursor
}

export function isAuthoritativeUnreadCoverageWindow(
  unified: import('../unified-chat-timeline.js').ArkmeUnifiedTimelineWindow | undefined,
  cache: ArkmeTimelinePage['cache'] | undefined,
): boolean {
  return unified !== undefined
    && unified.windowTokens.length > 0
    && !cache?.stale
    && unified.sources.find(status => status.source === 'messages')?.status === 'ready'
}

/** Refresh the loaded records, not the navigation window. Apply only after all reads succeed. */
export async function readConversationTimelineWindow(
  snapshot: ConversationTimelineReadWindow,
  readPage: (cursor?: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
  followsLatest?: () => boolean,
  readingAnchor?: () => string | undefined,
): Promise<ArkmeTimelinePage> {
  // Following the live tail needs one bounded authoritative page. Re-reading
  // every previously visited page makes latency and response bytes grow forever.
  // Check again after I/O: a reader may have scrolled into history meanwhile.
  const messagesReadyWithAuxiliaryGap = snapshot.unified !== undefined
    && snapshot.mode !== 'around'
    && followsLatest?.() === true
    && snapshot.unified.windowTokens.length > 0
    && !snapshot.unified.complete
    && snapshot.unified.sources.find(status => status.source === 'messages')?.status === 'ready'
  if (snapshot.unified && snapshot.mode !== 'around' && followsLatest?.()) {
    if (!messagesReadyWithAuxiliaryGap) {
      signal.throwIfAborted()
      const latest = await readPage()
      signal.throwIfAborted()
      if (latest.unified && followsLatest() && (latest.unified.complete || snapshot.unified.windowTokens.length === 0)) return latest
    }
    // A partial source must not erase known events; retain the ordinary atomic
    // reconciliation, also when the user changed their reading intent.
  }
  if (snapshot.unified) {
    try {
      return await refreshUnifiedTimelineWindow(snapshot.unified, readPage, signal,
        snapshot.mode !== 'around' && (snapshot.unified.windowTokens.length > 0 || followsLatest?.() !== false), readingAnchor)
    } catch (error) {
      const isWindowLimit = isUnifiedTimelineWindowLimitError(error)
        || (error instanceof ArkmeClientError && error.body.code === 'chat-timeline-window-limit')
      if (messagesReadyWithAuxiliaryGap && isWindowLimit && followsLatest?.() === true) {
        signal.throwIfAborted()
        const rebuilt = await readPage()
        signal.throwIfAborted()
        if (followsLatest() === true) return rebuilt
      }
      throw error
    }
  }
  const records = snapshot.items.filter(item => item.status === 1 && item.awaitingTimelineProjection !== true)
  const aroundRange = snapshot.mode === 'around' ? snapshot.aroundSequenceRange : undefined
  const sequenced = aroundRange !== undefined || records.length > 0 && records.every(item => (item.sequence ?? 0) > 0)
  const oldest = records.reduce<typeof records[number] | undefined>((previous, item) => previous === undefined
    || (sequenced ? item.sequence! < previous.sequence! : item.sendAtMillis < previous.sendAtMillis
      || item.sendAtMillis === previous.sendAtMillis && item.itemUid < previous.itemUid) ? item : previous, undefined)
  const minimumSequence = aroundRange?.minimumSequence ?? oldest?.sequence ?? 0
  const maximumSequence = aroundRange?.maximumSequence ?? Math.max(...records.map(item => item.sequence ?? 0))
  let cursor: ArkmeTimelineCursor | undefined = snapshot.mode === 'around' && sequenced
    ? { beforeSequence: maximumSequence + 1 }
    : undefined
  const ids = new Set(snapshot.items.map(item => item.itemUid))
  const items = new Map<string, ArkmeTimelinePage['items'][number]>()
  const visited = new Set<string>()
  let first: ArkmeTimelinePage | undefined
  for (;;) {
    signal.throwIfAborted()
    if (visited.size >= 500 || items.size > 2000) throw new Error('消息列表刷新超过窗口上限，请重新定位')
    const key = JSON.stringify(cursor ?? null)
    if (visited.has(key)) throw new Error('消息列表刷新游标未推进')
    visited.add(key)
    const page = await readPage(cursor)
    signal.throwIfAborted()
    first ??= page
    for (const item of page.items) {
      if (aroundRange !== undefined && ((item.sequence ?? 0) < minimumSequence || (item.sequence ?? 0) > maximumSequence)) continue
      if (ids.has(item.itemUid) || oldest === undefined
        || (sequenced ? (item.sequence ?? 0) >= minimumSequence : item.sendAtMillis > oldest.sendAtMillis
          || item.sendAtMillis === oldest.sendAtMillis && item.itemUid >= oldest.itemUid)) {
        items.set(item.itemUid, item)
      }
    }
    const reachedBoundary = sequenced
      ? page.items.some(item => item.sequence === minimumSequence)
        || (page.nextCursor?.beforeSequence ?? Infinity) <= minimumSequence
      : oldest === undefined || page.items.some(item => item.itemUid === oldest.itemUid)
        || (page.nextCursor?.sendAtMillis ?? Infinity) < oldest.sendAtMillis
        || page.nextCursor?.sendAtMillis === oldest.sendAtMillis && page.nextCursor.itemUid !== undefined
          && page.nextCursor.itemUid <= oldest.itemUid
    if (reachedBoundary || !page.hasMore) return { ...first, items: [...items.values()] }
    if (page.nextCursor === undefined) throw new Error('消息列表刷新缺少分页游标')
    cursor = page.nextCursor
  }
}

export function conversationViewportAroundCursor(
  viewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot,
): ArkmeTimelineCursor | undefined {
  if (viewport.stickToBottom) return undefined
  const anchor = viewport.messageAnchor ?? (viewport.contextRef ? { contextRef: viewport.contextRef }
    : viewport.systemRef ? { systemRef: viewport.systemRef } : undefined)
  return anchor ? { unified: { mode: 'around', ...anchor } } : undefined
}

/** A missing disposable cache must not turn saved history into a latest-tail entry. */
export async function readConversationTimelineEntry(
  viewport: import('./conversation-memory-cache.js').ArkmeConversationViewportSnapshot,
  readPage: (cursor?: ArkmeTimelineCursor) => Promise<ArkmeTimelinePage>,
  signal: AbortSignal,
): Promise<ArkmeTimelinePage> {
  signal.throwIfAborted()
  const page = await readPage(conversationViewportAroundCursor(viewport))
  signal.throwIfAborted()
  if (!viewport.stickToBottom && viewport.anchorId && !page.unified?.events.some(event =>
    unifiedTimelineEventMatchesAnchorId(event, viewport.anchorId!))) {
    throw new Error('已保留阅读位置，暂时无法恢复该历史消息，请重试或重新定位')
  }
  return page
}
