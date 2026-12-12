// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import type { ArkmeDocsLinkPreview, ArkmeDocsLinkTarget } from '../docs-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import { callArkme } from './api.js'

interface CacheEntry {
  preview: ArkmeDocsLinkPreview
  expiresAt: number
}

interface ActiveRequest {
  readonly scope: string
  readonly canonicalUrl: string
  readonly controller: AbortController
  holders: number
  settled: boolean
  readonly promise: Promise<ArkmeDocsLinkPreview | null>
  readonly waiters: Set<() => void>
}

interface PendingTask {
  readonly scope: string
  readonly key: string
  readonly canonicalUrl: string
  readonly entry: ActiveRequest
  run: () => void
  cancel: () => void
}

const MAX_CACHE_ENTRIES = 256
const MAX_CONCURRENT = 3
const POSITIVE_TTL_MS = 5 * 60_000
const NEGATIVE_TTL_MS = 30_000

export function docsPreviewAccountKey(): string {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
}

export class DocsLinkPreviewClient {
  private scope = docsPreviewAccountKey()
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, ActiveRequest>()
  private readonly queue: PendingTask[] = []
  private activeCount = 0

  setScope(nextScope: string): void {
    if (nextScope === this.scope) return
    this.scope = nextScope
    this.cache.clear()
    for (const task of this.queue.splice(0)) {
      task.cancel()
    }
    for (const entry of this.inflight.values()) {
      entry.controller.abort()
    }
    this.inflight.clear()
  }

  peekCached(target: Pick<ArkmeDocsLinkTarget, 'canonicalUrl'>): ArkmeDocsLinkPreview | undefined {
    const scope = docsPreviewAccountKey()
    if (!scope) return undefined
    this.setScope(scope)
    const key = `${scope}\0${target.canonicalUrl}`
    const cached = this.cache.get(key)
    if (!cached) return undefined
    if (cached.expiresAt <= Date.now()) {
      this.cache.delete(key)
      return undefined
    }
    return cached.preview
  }

  acquire(target: Pick<ArkmeDocsLinkTarget, 'canonicalUrl' | 'environment'>): {
    promise: Promise<ArkmeDocsLinkPreview | null>
    release: () => void
  } {
    const scope = docsPreviewAccountKey()
    this.setScope(scope)
    if (!scope) {
      return {
        promise: Promise.resolve(null),
        release() {},
      }
    }
    const authEnv = scope.split(':')[0]
    if (authEnv !== target.environment) {
      return {
        promise: Promise.resolve(null),
        release() {},
      }
    }

    const key = `${scope}\0${target.canonicalUrl}`
    const cached = this.cache.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return {
        promise: Promise.resolve(cached.preview),
        release() {},
      }
    }
    if (cached) {
      this.cache.delete(key)
    }

    let entry = this.inflight.get(key)
    if (!entry) {
      const controller = new AbortController()
      const waiters = new Set<() => void>()
      let settled = false
      let resolvePromise!: (value: ArkmeDocsLinkPreview | null) => void
      const promise = new Promise<ArkmeDocsLinkPreview | null>(resolve => {
        resolvePromise = resolve
      })

      entry = {
        scope,
        canonicalUrl: target.canonicalUrl,
        controller,
        holders: 0,
        settled: false,
        promise,
        waiters,
      }
      this.inflight.set(key, entry)

      const finish = (value: ArkmeDocsLinkPreview | null) => {
        if (settled) return
        settled = true
        entry!.settled = true
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key)
        }
        if (value && this.scope === scope && value.reason !== 'login_required') {
          this.setCached(key, value)
        }
        resolvePromise(value)
      }

      const execute = () => {
        if (controller.signal.aborted || this.scope !== scope) {
          finish(null)
          return
        }
        this.activeCount += 1
        void callArkme<ArkmeDocsLinkPreview | null>(
          'docs.link.preview',
          { url: target.canonicalUrl },
          controller.signal,
          { priority: 'background' },
        )
          .then(result => {
            if (controller.signal.aborted || this.scope !== scope) {
              finish(null)
              return
            }
            finish(result ?? null)
          })
          .catch(() => {
            finish(null)
          })
          .finally(() => {
            this.activeCount = Math.max(0, this.activeCount - 1)
            this.drain()
          })
      }

      if (this.activeCount < MAX_CONCURRENT) {
        execute()
      } else {
        const task: PendingTask = {
          scope,
          key,
          canonicalUrl: target.canonicalUrl,
          entry,
          run: execute,
          cancel: () => finish(null),
        }
        this.queue.push(task)
      }
    }

    entry.holders += 1
    let released = false
    const release = () => {
      if (released) return
      released = true
      entry!.holders = Math.max(0, entry!.holders - 1)
      if (entry!.holders === 0 && !entry!.settled) {
        entry!.controller.abort()
        const idx = this.queue.findIndex(item => item.entry === entry)
        if (idx >= 0) {
          const [removed] = this.queue.splice(idx, 1)
          removed?.cancel()
        }
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key)
        }
      }
    }

    return { promise: entry.promise, release }
  }

  private setCached(key: string, preview: ArkmeDocsLinkPreview): void {
    const ttl = preview.resolved && preview.available ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS
    if (this.cache.has(key)) {
      this.cache.delete(key)
    } else {
      while (this.cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value
        if (oldest === undefined) break
        this.cache.delete(oldest)
      }
    }
    this.cache.set(key, {
      preview,
      expiresAt: Date.now() + ttl,
    })
  }

  private drain(): void {
    while (this.activeCount < MAX_CONCURRENT && this.queue.length > 0) {
      const next = this.queue.shift()
      if (!next) break
      next.run()
    }
  }
}

export const docsLinkPreviewClient = new DocsLinkPreviewClient()
arkmeAuthStore.subscribe(() => {
  docsLinkPreviewClient.setScope(docsPreviewAccountKey())
})
