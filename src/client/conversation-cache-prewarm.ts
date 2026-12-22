// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import type { ArkmeSourceItem, ArkmeTimelinePage } from '../types.js'
import { ArkmeClientError, callArkme } from './api.js'

export const CONVERSATION_PREWARM_IDLE_MS = 8_000
export const CONVERSATION_PREWARM_STEP_MS = 400
export const CONVERSATION_PREWARM_LIMIT = 10

export interface ConversationCachePrewarmDeps {
  readonly readLocalCache?: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  readonly warmRemote?: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  readonly isOnline?: () => boolean
  readonly isVisible?: () => boolean
  readonly isForegroundBusy?: () => boolean
  readonly scheduleTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  readonly idleMs?: number
  readonly stepMs?: number
  readonly maxConversations?: number
}

function defaultReadLocalCache(sourceRef: string, signal: AbortSignal): Promise<ArkmeTimelinePage> {
  return callArkme<ArkmeTimelinePage>('source.timeline', {
    sourceRef,
    limit: 40,
    cursor: { unified: { mode: 'initial', cacheOnly: true } },
  }, signal, { priority: 'background' })
}

function defaultWarmRemote(sourceRef: string, signal: AbortSignal): Promise<ArkmeTimelinePage> {
  return callArkme<ArkmeTimelinePage>('source.timeline', {
    sourceRef,
    limit: 40,
    deferBotProfiles: true,
    background: true,
  }, signal, { priority: 'background' })
}

function isPrewarmCandidate(source: ArkmeSourceItem, activeSourceKey: string | undefined): boolean {
  if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return false
  if (source.accessKind === 'team_delegation') return false
  const key = source.sourceKey ?? source.sourceRef
  if (!key || key === activeSourceKey) return false
  return true
}

/**
 * Bounded, strictly serial (concurrency=1) idle prewarmer for the top recently active chats.
 * Probes local SQLite (`cacheOnly`) first so already-cached chats cost zero network requests,
 * yields immediately on foreground conversation switches, and caps attempts per account session.
 */
export class ConversationCachePrewarmer {
  private accountKey: string | undefined
  private activeSourceKey: string | undefined
  private candidates: ArkmeSourceItem[] = []
  private readonly attempted = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private controller: AbortController | undefined
  private running = false
  private disposed = false
  private epoch = 0
  private readonly readLocalCache: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  private readonly warmRemote: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  private readonly isOnline: () => boolean
  private readonly isVisible: () => boolean
  private readonly isForegroundBusy: () => boolean
  private readonly scheduleTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void
  private readonly idleMs: number
  private readonly stepMs: number
  private readonly maxConversations: number

  constructor(deps: ConversationCachePrewarmDeps = {}) {
    this.readLocalCache = deps.readLocalCache ?? defaultReadLocalCache
    this.warmRemote = deps.warmRemote ?? defaultWarmRemote
    this.isOnline = deps.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.isVisible = deps.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
    this.isForegroundBusy = deps.isForegroundBusy ?? (() => false)
    this.scheduleTimer = deps.scheduleTimer ?? ((callback, ms) => setTimeout(callback, ms))
    this.clearTimer = deps.clearTimer ?? (timer => clearTimeout(timer))
    this.idleMs = deps.idleMs ?? CONVERSATION_PREWARM_IDLE_MS
    this.stepMs = deps.stepMs ?? CONVERSATION_PREWARM_STEP_MS
    this.maxConversations = Math.max(0, deps.maxConversations ?? CONVERSATION_PREWARM_LIMIT)
  }

  setAccount(accountKey: string | undefined): void {
    if (this.accountKey === accountKey) return
    this.accountKey = accountKey
    this.candidates = []
    this.attempted.clear()
    this.cancelWork()
  }

  setSources(sources: readonly ArkmeSourceItem[]): void {
    if (this.disposed || !this.accountKey) return
    this.candidates = [...sources]
      .filter(source => (source.kind === 'private_chat' || source.kind === 'group_chat') && source.accessKind !== 'team_delegation')
      .sort((a, b) => (b.activeAtMillis ?? 0) - (a.activeAtMillis ?? 0))
      .slice(0, this.maxConversations + 2)
    this.scheduleIfReady(this.idleMs)
  }

  noteForegroundActivity(activeSourceKey?: string): void {
    if (activeSourceKey !== undefined) this.activeSourceKey = activeSourceKey
    if (this.disposed) return
    this.cancelWork()
    this.scheduleIfReady(this.idleMs)
  }

  noteEnvironmentChange(): void {
    if (this.disposed) return
    if (!this.isOnline() || !this.isVisible()) {
      this.cancelWork()
      return
    }
    this.scheduleIfReady(this.idleMs)
  }

  dispose(): void {
    this.disposed = true
    this.candidates = []
    this.attempted.clear()
    this.cancelWork()
  }

  private cancelWork(): void {
    this.epoch++
    if (this.timer !== undefined) {
      this.clearTimer(this.timer)
      this.timer = undefined
    }
    if (this.controller !== undefined) {
      this.controller.abort()
      this.controller = undefined
    }
    this.running = false
  }

  private nextCandidate(): ArkmeSourceItem | undefined {
    if (this.attempted.size >= this.maxConversations) return undefined
    for (const source of this.candidates) {
      if (!isPrewarmCandidate(source, this.activeSourceKey)) continue
      const key = source.sourceKey ?? source.sourceRef
      if (!this.attempted.has(key)) return source
    }
    return undefined
  }

  private scheduleIfReady(delayMs: number): void {
    if (this.disposed || !this.accountKey || this.running || this.timer !== undefined) return
    if (!this.isOnline() || !this.isVisible() || !this.nextCandidate()) return
    const runEpoch = this.epoch
    this.timer = this.scheduleTimer(() => {
      this.timer = undefined
      if (this.disposed || runEpoch !== this.epoch) return
      void this.runStep(runEpoch)
    }, delayMs)
  }

  private async runStep(runEpoch: number): Promise<void> {
    if (this.disposed || runEpoch !== this.epoch || this.running) return
    if (!this.accountKey || !this.isOnline() || !this.isVisible()) return
    if (this.isForegroundBusy()) {
      this.scheduleIfReady(this.idleMs)
      return
    }
    const candidate = this.nextCandidate()
    if (!candidate) return
    const key = candidate.sourceKey ?? candidate.sourceRef
    const controller = new AbortController()
    this.controller = controller
    this.running = true
    let shouldContinue = true
    try {
      let needsRemote = false
      try {
        const local = await this.readLocalCache(candidate.sourceRef, controller.signal)
        if (!local.unified?.events.length && !local.items.length) needsRemote = true
      } catch (error) {
        if (controller.signal.aborted || runEpoch !== this.epoch) return
        if (error instanceof ArkmeClientError && error.body.code === 'chat-timeline-cache-miss') {
          needsRemote = true
        } else {
          // Storage unavailable, restricted, or account changed: do not burn network budget.
          needsRemote = false
        }
      }
      if (controller.signal.aborted || runEpoch !== this.epoch) return
      this.attempted.add(key)
      if (needsRemote) {
        if (this.isForegroundBusy() || !this.isOnline() || !this.isVisible()) {
          this.attempted.delete(key)
          return
        }
        await this.warmRemote(candidate.sourceRef, controller.signal)
      }
    } catch (error) {
      if (controller.signal.aborted || runEpoch !== this.epoch) {
        this.attempted.delete(key)
        return
      }
      // Stop immediately on auth/transport pressure rather than looping retries across 10 chats.
      if (error instanceof ArkmeClientError && ['login-required', 'login-expired', 'auth-http-401', 'read-account-changed', 'arkme-network-error', 'arkme-timeout'].includes(error.body.code)) {
        shouldContinue = false
      }
    } finally {
      if (this.controller === controller) this.controller = undefined
      if (runEpoch === this.epoch) this.running = false
    }
    if (shouldContinue && !this.disposed && runEpoch === this.epoch) {
      this.scheduleIfReady(this.stepMs)
    }
  }
}
