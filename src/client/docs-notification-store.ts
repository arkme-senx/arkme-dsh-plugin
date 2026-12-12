// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import { useEffect, useSyncExternalStore } from 'react'
import type { ArkmeDocsNotification, ArkmeDocsNotificationPage, ArkmeDocsNotificationSummary } from '../types.js'
import { arkmeAuthStore } from './auth-store.js'
import { callArkme } from './api.js'

export interface DocsNotificationSnapshot {
  scope?: string | undefined
  ready: boolean
  loading: boolean
  foregroundLoading: boolean
  error?: string | undefined
  items: ArkmeDocsNotification[]
  hasMore: boolean
  summary: ArkmeDocsNotificationSummary
}

const EMPTY_SNAPSHOT: DocsNotificationSnapshot = {
  ready: false,
  loading: false,
  foregroundLoading: false,
  items: [],
  hasMore: false,
  summary: { unreadCount: 0 },
}

const INITIAL_LIMIT = 30
const LIMIT_STEP = 30
const MAX_LIMIT = 100

function accountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
}

function currentSummary(items: readonly ArkmeDocsNotification[], fallbackCount: number): ArkmeDocsNotificationSummary {
  const unreadItems = items.filter(item => !item.isRead)
  const latestUnread = unreadItems[0]
  return {
    unreadCount: Math.max(0, Math.trunc(fallbackCount)),
    ...(latestUnread ? { latest: latestUnread } : items[0] ? { latest: items[0] } : {}),
  }
}

export class DocsNotificationStore {
  private snapshot: DocsNotificationSnapshot = EMPTY_SNAPSHOT
  private listeners = new Set<() => void>()
  private controller: AbortController | undefined
  private inflight: Promise<void> | undefined
  private inflightLimit = 0
  private revision = 0
  private pendingRefresh = false
  private pendingForeground = false
  private limit = INITIAL_LIMIT
  private readonly scopes = new Map<string, number>()

  constructor() {
    arkmeAuthStore.subscribe(() => {
      const next = accountScope()
      if (this.snapshot.scope !== next) {
        this.resetForScope(next)
      }
    })
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = () => this.snapshot

  acquire(scope?: string): () => void {
    const active = scope?.trim() || accountScope()
    if (!active) return () => {}
    this.scopes.set(active, (this.scopes.get(active) ?? 0) + 1)
    if (this.snapshot.scope !== active) {
      this.resetForScope(active)
    }
    if (!this.snapshot.ready && !this.snapshot.loading) {
      void this.refresh(active, false)
    }
    return () => {
      const remaining = (this.scopes.get(active) ?? 1) - 1
      if (remaining <= 0) {
        this.scopes.delete(active)
      } else {
        this.scopes.set(active, remaining)
      }
    }
  }

  invalidate(scope?: string): void {
    const active = scope?.trim() || accountScope()
    if (!active || accountScope() !== active) return
    this.revision += 1
    if (this.inflight && !this.controller?.signal.aborted) {
      this.pendingRefresh = true
      return
    }
    void this.refresh(active, false)
  }

  async more(scope = this.snapshot.scope ?? accountScope()): Promise<void> {
    if (!scope || accountScope() !== scope) return
    this.limit = Math.min(MAX_LIMIT, this.limit + LIMIT_STEP)
    await this.refresh(scope, true)
  }

  async refresh(scope = this.snapshot.scope ?? accountScope(), foreground = true): Promise<void> {
    if (!scope || accountScope() !== scope) {
      this.resetForScope(accountScope())
      return
    }
    if (this.inflight && !this.controller?.signal.aborted) {
      if (this.limit > this.inflightLimit || foreground) {
        this.pendingRefresh = true
        this.pendingForeground = this.pendingForeground || foreground
      }
      await this.inflight
      if (this.pendingRefresh && accountScope() === scope) {
        const nextForeground = this.pendingForeground
        this.pendingRefresh = false
        this.pendingForeground = false
        return await this.refresh(scope, nextForeground)
      }
      return
    }
    const revisionAtStart = this.revision
    const requestedLimit = this.limit
    const controller = new AbortController()
    this.controller = controller
    this.inflightLimit = requestedLimit
    this.pendingRefresh = false
    this.pendingForeground = false
    this.publish({
      ...this.snapshot,
      scope,
      loading: true,
      foregroundLoading: foreground,
      error: undefined,
    })

    let scheduleFollowUp = false
    const op = (async () => {
      try {
        const [summaryResult, listResult] = await Promise.all([
          callArkme<ArkmeDocsNotificationSummary>(
            'docs.notifications.summary',
            { accountKey: scope },
            controller.signal,
            foreground ? undefined : { priority: 'background' },
          ),
          callArkme<ArkmeDocsNotificationPage>(
            'docs.notifications.list',
            { accountKey: scope, limit: requestedLimit },
            controller.signal,
            foreground ? undefined : { priority: 'background' },
          ),
        ])
        if (controller.signal.aborted || accountScope() !== scope) {
          return
        }
        if (this.revision !== revisionAtStart) {
          scheduleFollowUp = true
          return
        }
        const items = [...(listResult.items ?? [])].sort((a, b) => b.createdAtMillis - a.createdAtMillis)
        const count = Math.max(0, Math.trunc(summaryResult?.unreadCount ?? listResult?.unreadCount ?? 0))
        const hasMore = items.length >= requestedLimit && requestedLimit < MAX_LIMIT
        this.publish({
          scope,
          ready: true,
          loading: false,
          foregroundLoading: false,
          error: undefined,
          items,
          hasMore,
          summary: currentSummary(items, count),
        })
      } catch (error) {
        if (controller.signal.aborted || accountScope() !== scope) return
        this.publish({
          ...this.snapshot,
          scope,
          loading: false,
          foregroundLoading: false,
          error: error instanceof Error ? error.message : '文档通知加载失败',
        })
      } finally {
        if (this.controller === controller) {
          this.controller = undefined
          if (this.snapshot.scope === scope && this.snapshot.loading) {
            this.publish({
              ...this.snapshot,
              loading: false,
              foregroundLoading: false,
            })
          }
        }
      }
    })()

    this.inflight = op
    let followUpForeground = false
    let runFollowUp = false
    try {
      await op
    } finally {
      if (this.inflight === op) {
        this.inflight = undefined
        this.inflightLimit = 0
      }
      if ((scheduleFollowUp || this.pendingRefresh) && !controller.signal.aborted && accountScope() === scope) {
        runFollowUp = true
        followUpForeground = this.pendingForeground
        this.pendingRefresh = false
        this.pendingForeground = false
      }
    }
    if (runFollowUp) {
      await this.refresh(scope, followUpForeground)
    }
  }

  async read(
    scope: string,
    input: { notificationIds?: readonly string[]; threadId?: string; markAll?: boolean },
  ): Promise<void> {
    if (!scope || accountScope() !== scope) return
    const res = await callArkme<{ updatedCount: number }>('docs.notifications.mark-read', {
      accountKey: scope,
      ...(input.notificationIds?.length ? { notificationIds: [...input.notificationIds] } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.markAll ? { markAll: true } : {}),
    })
    if (accountScope() !== scope) return
    this.revision += 1
    if (this.inflight && !this.controller?.signal.aborted) {
      this.pendingRefresh = true
    }
    const idSet = new Set(input.notificationIds ?? [])
    const nextItems = this.snapshot.items.map(item => {
      if (input.markAll || idSet.has(item.id) || (input.threadId && item.threadId === input.threadId)) {
        return { ...item, isRead: true }
      }
      return item
    })
    const remainingUnread = nextItems.filter(item => !item.isRead).length
    const nextCount = input.markAll
      ? 0
      : Math.max(remainingUnread, Math.max(0, this.snapshot.summary.unreadCount - Math.max(0, res?.updatedCount ?? 0)))
    this.publish({
      ...this.snapshot,
      items: nextItems,
      summary: currentSummary(nextItems, nextCount),
    })
  }

  private resetForScope(scope: string | undefined): void {
    this.controller?.abort()
    this.controller = undefined
    this.inflight = undefined
    this.inflightLimit = 0
    this.pendingRefresh = false
    this.pendingForeground = false
    this.limit = INITIAL_LIMIT
    this.revision += 1
    this.publish({
      ...EMPTY_SNAPSHOT,
      ...(scope ? { scope } : {}),
    })
  }

  private publish(next: DocsNotificationSnapshot): void {
    this.snapshot = next
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const docsNotifications = new DocsNotificationStore()

export function useDocsNotifications(scope?: string): DocsNotificationSnapshot {
  useEffect(() => docsNotifications.acquire(scope), [scope])
  return useSyncExternalStore(
    docsNotifications.subscribe,
    docsNotifications.getSnapshot,
    docsNotifications.getSnapshot,
  )
}
