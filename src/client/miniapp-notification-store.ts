// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序通知中心 Store、轮询与 SSE 失效刷新)
import { useEffect, useSyncExternalStore } from 'react'
import type {
  ArkmeMiniAppNotification,
  ArkmeMiniAppNotificationPage,
  ArkmeMiniAppNotificationReadResult,
  ArkmeMiniAppNotificationSummary,
} from '../miniapp-notification-contract.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'

export interface MiniAppNotificationSnapshot {
  scope?: string | undefined
  items: ArkmeMiniAppNotification[]
  summary: ArkmeMiniAppNotificationSummary
  nextCursor: string
  loading: boolean
  foregroundLoading: boolean
  error?: string | undefined
  ready: boolean
  revision: number
}

const EMPTY: MiniAppNotificationSnapshot = {
  items: [],
  summary: { unreadCount: 0 },
  nextCursor: '',
  loading: false,
  foregroundLoading: false,
  ready: false,
  revision: 0,
}

function currentScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated'
    ? `${auth.environment}:${auth.userId}`
    : undefined
}

type ReadPriority = 'foreground' | 'background'

interface NotificationRead {
  controller: AbortController
  priority: ReadPriority
  promise: Promise<void>
}

export class MiniAppNotificationStore {
  private snapshot = EMPTY
  private listeners = new Set<() => void>()
  private controller = new AbortController()
  private inflight: NotificationRead | undefined
  private generation = 0
  private pending: ReadPriority | undefined
  private users = 0
  private pages = 1
  private timer: ReturnType<typeof setInterval> | undefined

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getSnapshot = () => this.snapshot

  private publish(next: MiniAppNotificationSnapshot) {
    this.snapshot = next
    for (const fn of this.listeners) fn()
  }

  private stop() {
    this.generation++
    this.controller.abort()
    this.inflight?.controller.abort()
    this.inflight = undefined
    this.pending = undefined
    clearInterval(this.timer)
    this.timer = undefined
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.recover)
      window.removeEventListener('focus', this.recover)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.recover)
    }
  }

  acquire(scope?: string) {
    if (scope !== this.snapshot.scope || this.controller.signal.aborted) {
      this.stop()
      this.users = 0
      this.pages = 1
      this.controller = new AbortController()
      this.publish({ ...EMPTY, scope })
    }
    if (scope === undefined) return () => undefined
    this.users++
    if (this.users === 1) {
      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.recover)
        window.addEventListener('focus', this.recover)
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.recover)
      }
      this.timer = setInterval(
        this.recover,
        30_000 + Math.floor(Math.random() * 5_000),
      )
      void this.refresh('background')
    }
    return () => {
      if (this.snapshot.scope === scope && --this.users === 0) this.stop()
    }
  }

  private recover = () => {
    if (typeof document === 'undefined' || !document.hidden) void this.refresh('background')
  }

  invalidate(scope?: string, priority: ReadPriority = 'background') {
    if (scope !== this.snapshot.scope) return
    this.generation++
    this.pending = priority === 'foreground' || this.inflight?.priority === 'foreground'
      || this.pending === 'foreground' ? 'foreground' : 'background'
    if (!this.inflight || priority === 'foreground') void this.refresh(this.pending)
  }

  async refresh(priority: ReadPriority = 'foreground'): Promise<void> {
    if (this.inflight) {
      if (priority === 'background' || this.inflight.priority === 'foreground') return this.inflight.promise
      this.inflight.controller.abort()
    }
    const { scope } = this.snapshot
    const generation = this.generation
    const pages = this.pages
    if (!scope || this.controller.signal.aborted || scope !== currentScope()) return
    if (this.pending === 'foreground') priority = 'foreground'
    this.pending = undefined
    const controller = new AbortController()
    const signal = controller.signal
    const operation: NotificationRead = { controller, priority, promise: Promise.resolve() }
    const valid = () =>
      this.inflight === operation &&
      !signal.aborted &&
      generation === this.generation &&
      scope === this.snapshot.scope &&
      scope === currentScope()
    const unsubscribe = arkmeAuthStore.subscribe(() => {
      if (scope !== currentScope()) controller.abort()
    })
    const options = priority === 'background' ? { priority: 'background' as const } : undefined
    operation.promise = Promise.resolve().then(async () => {
      if (!valid()) return
      this.publish({
        ...this.snapshot,
        loading: true,
        foregroundLoading: priority === 'foreground',
        error: priority === 'foreground' ? undefined : this.snapshot.error,
      })
      try {
        const summaryPromise = callArkme<ArkmeMiniAppNotificationSummary>(
          'miniapps.notifications.summary',
          undefined,
          signal,
          options,
        )
        const pagePromise = (async () => {
          let cursor = ''
          const items: ArkmeMiniAppNotification[] = []
          const seen = new Set<string>()
          for (let page = 0; page < pages; page++) {
            const value = await callArkme<ArkmeMiniAppNotificationPage>(
              'miniapps.notifications.list',
              { ...(cursor ? { cursor } : {}), limit: 30 },
              signal,
              options,
            )
            if (!valid()) break
            const chunk = Array.isArray(value?.items) ? value.items : []
            for (const row of chunk) {
              if (row && typeof row.notificationUid === 'string' && !seen.has(row.notificationUid)) {
                seen.add(row.notificationUid)
                items.push(row)
              }
            }
            const next = typeof value?.nextCursor === 'string' ? value.nextCursor.trim() : ''
            if (!next || next === cursor) {
              cursor = ''
              break
            }
            cursor = next
          }
          return { items, nextCursor: cursor }
        })()
        const [rawSummary, page] = await Promise.all([summaryPromise, pagePromise])
        if (valid()) {
          const unreadCount = typeof rawSummary?.unreadCount === 'number' && Number.isFinite(rawSummary.unreadCount)
            ? Math.max(0, Math.trunc(rawSummary.unreadCount))
            : 0
          const summary: ArkmeMiniAppNotificationSummary = {
            unreadCount,
            ...(rawSummary?.latest ? { latest: rawSummary.latest } : {}),
          }
          this.publish({
            scope,
            summary,
            items: page.items,
            nextCursor: page.nextCursor,
            loading: false,
            foregroundLoading: false,
            ready: true,
            revision: this.snapshot.revision + 1,
          })
        }
      } catch (error) {
        if (valid()) {
          this.publish({
            ...this.snapshot,
            loading: false,
            foregroundLoading: false,
            ready: true,
            error: error instanceof Error ? error.message : '小程序通知暂时不可用',
          })
        }
      }
    }).finally(() => {
      unsubscribe()
      controller.abort()
      if (this.inflight === operation) {
        this.inflight = undefined
        if (this.pending) void this.refresh(this.pending)
        else if (this.snapshot.loading) {
          this.publish({ ...this.snapshot, loading: false, foregroundLoading: false })
        }
      }
    })
    this.inflight = operation
    await operation.promise
  }

  async more() {
    if (this.inflight?.priority === 'foreground' || !this.snapshot.nextCursor) return
    this.pages++
    await this.refresh('foreground')
  }

  async read(scope: string, notificationUids?: readonly string[]): Promise<void> {
    if (scope !== this.snapshot.scope || scope !== currentScope()) {
      throw new Error('账号已变化')
    }
    const signal = this.controller.signal
    this.generation++
    try {
      await callArkme<ArkmeMiniAppNotificationReadResult>(
        'miniapps.notifications.mark-read',
        {
          accountKey: scope,
          ...(notificationUids === undefined ? { all: true } : { notificationUids }),
        },
        signal,
      )
    } finally {
      if (!signal.aborted && scope === this.snapshot.scope) {
        this.invalidate(scope, 'foreground')
      }
    }
  }
}

export const miniAppNotifications = new MiniAppNotificationStore()

export function useMiniAppNotifications(scope?: string): MiniAppNotificationSnapshot {
  const stored = useSyncExternalStore(
    miniAppNotifications.subscribe,
    miniAppNotifications.getSnapshot,
    miniAppNotifications.getSnapshot,
  )
  useEffect(() => miniAppNotifications.acquire(scope), [scope])
  return stored.scope === scope ? stored : EMPTY
}
