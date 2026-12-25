// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import type { ArkmeSourceItem, ArkmeTimelinePage } from '../types.js'
import { ArkmeClientError, callArkme } from './api.js'
import { SerialIdlePrewarmScheduler } from './idle-cache-prewarm-core.js'

export const CONVERSATION_PREWARM_IDLE_MS = 8_000
export const CONVERSATION_PREWARM_STEP_MS = 400
export const CONVERSATION_PREWARM_LIMIT = 10

const FATAL_PREWARM_ERROR_CODES = new Set([
  'login-required',
  'login-expired',
  'auth-http-401',
  'read-account-changed',
  'arkme-network-error',
  'arkme-timeout',
])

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
  private readonly maxConversations: number
  private readonly scheduler: SerialIdlePrewarmScheduler<ArkmeSourceItem>

  constructor(deps: ConversationCachePrewarmDeps = {}) {
    const readLocalCache = deps.readLocalCache ?? defaultReadLocalCache
    const warmRemote = deps.warmRemote ?? defaultWarmRemote
    this.maxConversations = Math.max(0, deps.maxConversations ?? CONVERSATION_PREWARM_LIMIT)

    this.scheduler = new SerialIdlePrewarmScheduler<ArkmeSourceItem>({
      idleMs: deps.idleMs ?? CONVERSATION_PREWARM_IDLE_MS,
      stepMs: deps.stepMs ?? CONVERSATION_PREWARM_STEP_MS,
      maxEntries: this.maxConversations,
      ...(deps.isOnline === undefined ? {} : { isOnline: deps.isOnline }),
      ...(deps.isVisible === undefined ? {} : { isVisible: deps.isVisible }),
      ...(deps.isForegroundBusy === undefined ? {} : { isForegroundBusy: deps.isForegroundBusy }),
      ...(deps.scheduleTimer === undefined ? {} : { scheduleTimer: deps.scheduleTimer }),
      ...(deps.clearTimer === undefined ? {} : { clearTimer: deps.clearTimer }),
      getAttemptKey: source => source.sourceKey ?? source.sourceRef,
      isCandidateActive: (source, activeKey) => !isPrewarmCandidate(source, activeKey),
      executeStep: async (candidate, ctx) => {
        try {
          let needsRemote = false
          try {
            const local = await readLocalCache(candidate.sourceRef, ctx.signal)
            if (!local.unified?.events.length && !local.items.length) needsRemote = true
          } catch (error) {
            if (!ctx.isCurrent()) return true
            if (error instanceof ArkmeClientError && error.body.code === 'chat-timeline-cache-miss') {
              needsRemote = true
            } else {
              // Storage unavailable, restricted, or account changed: do not burn network budget.
              needsRemote = false
            }
          }
          if (!ctx.isCurrent()) return true
          if (needsRemote) {
            if (ctx.isForegroundBusy() || !ctx.isOnline() || !ctx.isVisible()) {
              return true
            }
            ctx.markAttempted(true)
            try {
              await warmRemote(candidate.sourceRef, ctx.signal)
            } finally {
              ctx.clearActiveAttempt()
            }
          } else {
            ctx.markAttempted(false)
          }
          return true
        } catch (error) {
          if (!ctx.isCurrent()) {
            ctx.unmarkAttempted()
            return true
          }
          // Stop immediately on auth/transport pressure rather than looping retries across 10 chats.
          if (error instanceof ArkmeClientError && FATAL_PREWARM_ERROR_CODES.has(error.body.code)) {
            return false
          }
          return true
        }
      },
    })
  }

  setAccount(accountKey: string | undefined): void {
    this.scheduler.setScope(accountKey)
  }

  setSources(sources: readonly ArkmeSourceItem[]): void {
    const candidates = [...sources]
      .filter(source => (source.kind === 'private_chat' || source.kind === 'group_chat') && source.accessKind !== 'team_delegation')
      .sort((a, b) => (b.activeAtMillis ?? 0) - (a.activeAtMillis ?? 0))
      .slice(0, this.maxConversations + 2)
    this.scheduler.setCandidates(candidates)
  }

  noteForegroundActivity(activeSourceKey?: string): void {
    this.scheduler.noteForegroundActivity(activeSourceKey)
  }

  noteEnvironmentChange(): void {
    this.scheduler.noteEnvironmentChange()
  }

  dispose(): void {
    this.scheduler.dispose()
  }
}
