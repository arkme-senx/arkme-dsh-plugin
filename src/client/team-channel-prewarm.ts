// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道 Top-6 受控串行空闲预热契约)
import type { TeamTimeline } from '../team-app-contract.js'
import type { TeamWorkspaceEntry } from '../team-group-contract.js'
import type { ArkmeTimelinePage } from '../types.js'
import { ArkmeClientError, callArkme } from './api.js'
import { readTeamTimelineCache, teamTimelineCacheGeneration, writeTeamTimelineCache } from './team-timeline-cache.js'

export const TEAM_CHANNEL_PREWARM_IDLE_MS = 1_500
export const TEAM_CHANNEL_PREWARM_STEP_MS = 350
export const TEAM_CHANNEL_PREWARM_LIMIT = 6

export type TeamChannelPrewarmTarget =
  | { kind: 'dm'; key: string; conversationRef: string; side: 'team' | 'external' }
  | { kind: 'group'; key: string; sourceRef: string }

export interface TeamChannelPrewarmDeps {
  readonly readLocalDm?: (accountKey: string, conversationRef: string, signal: AbortSignal) => Promise<TeamTimeline>
  readonly warmRemoteDm?: (accountKey: string, conversationRef: string, signal: AbortSignal) => Promise<TeamTimeline>
  readonly readLocalGroup?: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  readonly warmRemoteGroup?: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  readonly hasMemoryDm?: (accountKey: string, conversationKey: string, side: 'team' | 'external') => boolean
  readonly seedMemoryDm?: (accountKey: string, conversationKey: string, page: TeamTimeline, fromLocalCache: boolean, expectedGeneration: number) => void
  readonly getMemoryDmGeneration?: (accountKey: string, conversationKey: string) => number
  readonly isOnline?: () => boolean
  readonly isVisible?: () => boolean
  readonly scheduleTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  readonly idleMs?: number
  readonly stepMs?: number
  readonly maxEntries?: number
}

function defaultReadLocalDm(accountKey: string, conversationRef: string, signal: AbortSignal): Promise<TeamTimeline> {
  return callArkme<TeamTimeline>('team.app.timeline', {
    conversationRef,
    expectedAccountKey: accountKey,
    beforeSeq: 0,
    cacheOnly: true,
    background: true,
  }, signal, { priority: 'background' })
}

function defaultWarmRemoteDm(accountKey: string, conversationRef: string, signal: AbortSignal): Promise<TeamTimeline> {
  return callArkme<TeamTimeline>('team.app.timeline', {
    conversationRef,
    expectedAccountKey: accountKey,
    beforeSeq: 0,
    background: true,
  }, signal, { priority: 'background' })
}

function defaultReadLocalGroup(sourceRef: string, signal: AbortSignal): Promise<ArkmeTimelinePage> {
  return callArkme<ArkmeTimelinePage>('source.timeline', {
    sourceRef,
    limit: 40,
    background: true,
    cursor: { unified: { mode: 'initial', cacheOnly: true, optimisticDelegationPreview: true } },
  }, signal, { priority: 'background' })
}

function defaultWarmRemoteGroup(sourceRef: string, signal: AbortSignal): Promise<ArkmeTimelinePage> {
  return callArkme<ArkmeTimelinePage>('source.timeline', {
    sourceRef,
    limit: 40,
    background: true,
    deferBotProfiles: true,
    firstPaint: true,
  }, signal, { priority: 'background' })
}

function extractTargets(rows: readonly TeamWorkspaceEntry[], limit: number): TeamChannelPrewarmTarget[] {
  const targets: TeamChannelPrewarmTarget[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (targets.length >= limit + 2) break
    if (row.kind === 'customer') {
      const conversation = row.conversation
      if (conversation.sourceOnly === true || !conversation.key || !conversation.ref) continue
      const dedupeKey = `dm:${conversation.key}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      targets.push({ kind: 'dm', key: conversation.key, conversationRef: conversation.ref, side: conversation.side })
    } else if (row.kind === 'group') {
      const source = row.source
      if (source.privacyLocked === true || !source.sourceRef) continue
      const key = source.sourceKey ?? source.sourceRef
      const dedupeKey = `group:${key}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      targets.push({ kind: 'group', key, sourceRef: source.sourceRef })
    }
  }
  return targets
}

/**
 * Bounded, strictly serial (concurrency=1) idle prewarmer for the visible top entries
 * inside an open Team Channel (both Team DMs and Team Delegated Group Chats).
 * Probes local SQLite first so already-cached conversations cost zero remote network calls,
 * and aborts immediately on foreground navigation, visibility hide, offline, or unmount.
 */
export class TeamChannelPrewarmer {
  private scopeKey: string | undefined
  private accountKey: string | undefined
  private activeKey: string | undefined
  private candidates: TeamChannelPrewarmTarget[] = []
  private readonly attempted = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private controller: AbortController | undefined
  private activeAttemptKey: string | undefined
  private running = false
  private disposed = false
  private epoch = 0
  private readonly readLocalDm: (accountKey: string, conversationRef: string, signal: AbortSignal) => Promise<TeamTimeline>
  private readonly warmRemoteDm: (accountKey: string, conversationRef: string, signal: AbortSignal) => Promise<TeamTimeline>
  private readonly readLocalGroup: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  private readonly warmRemoteGroup: (sourceRef: string, signal: AbortSignal) => Promise<ArkmeTimelinePage>
  private readonly hasMemoryDm: (accountKey: string, conversationKey: string, side: 'team' | 'external') => boolean
  private readonly seedMemoryDm: (accountKey: string, conversationKey: string, page: TeamTimeline, fromLocalCache: boolean, expectedGeneration: number) => void
  private readonly getMemoryDmGeneration: (accountKey: string, conversationKey: string) => number
  private readonly isOnline: () => boolean
  private readonly isVisible: () => boolean
  private readonly scheduleTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void
  private readonly idleMs: number
  private readonly stepMs: number
  private readonly maxEntries: number

  constructor(deps: TeamChannelPrewarmDeps = {}) {
    this.readLocalDm = deps.readLocalDm ?? defaultReadLocalDm
    this.warmRemoteDm = deps.warmRemoteDm ?? defaultWarmRemoteDm
    this.readLocalGroup = deps.readLocalGroup ?? defaultReadLocalGroup
    this.warmRemoteGroup = deps.warmRemoteGroup ?? defaultWarmRemoteGroup
    this.hasMemoryDm = deps.hasMemoryDm ?? ((accountKey, key, side) => readTeamTimelineCache(accountKey, key, side) !== undefined)
    this.seedMemoryDm = deps.seedMemoryDm ?? ((accountKey, key, page, fromLocalCache, expectedGeneration) => {
      writeTeamTimelineCache(accountKey, key, page, { fromLocalCache, expectedGeneration })
    })
    this.getMemoryDmGeneration = deps.getMemoryDmGeneration ?? teamTimelineCacheGeneration
    this.isOnline = deps.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.isVisible = deps.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
    this.scheduleTimer = deps.scheduleTimer ?? ((callback, ms) => setTimeout(callback, ms))
    this.clearTimer = deps.clearTimer ?? (timer => clearTimeout(timer))
    this.idleMs = deps.idleMs ?? TEAM_CHANNEL_PREWARM_IDLE_MS
    this.stepMs = deps.stepMs ?? TEAM_CHANNEL_PREWARM_STEP_MS
    this.maxEntries = Math.max(0, deps.maxEntries ?? TEAM_CHANNEL_PREWARM_LIMIT)
  }

  setScope(accountKey: string | undefined, channelScope: string | undefined): void {
    const nextScope = accountKey && channelScope ? `${accountKey}\u0000${channelScope}` : undefined
    if (this.scopeKey === nextScope) return
    this.scopeKey = nextScope
    this.accountKey = accountKey
    this.candidates = []
    this.attempted.clear()
    this.cancelWork()
  }

  setRows(rows: readonly TeamWorkspaceEntry[]): void {
    if (this.disposed || !this.scopeKey) return
    this.candidates = extractTargets(rows, this.maxEntries)
    this.scheduleIfReady(this.idleMs)
  }

  noteForegroundActivity(activeKey?: string): void {
    if (activeKey !== undefined) this.activeKey = activeKey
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
    if (this.activeAttemptKey !== undefined) {
      this.attempted.delete(this.activeAttemptKey)
      this.activeAttemptKey = undefined
    }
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

  private nextCandidate(): TeamChannelPrewarmTarget | undefined {
    if (this.attempted.size >= this.maxEntries) return undefined
    for (const target of this.candidates) {
      if (target.key === this.activeKey) continue
      const attemptKey = `${target.kind}:${target.key}`
      if (!this.attempted.has(attemptKey)) return target
    }
    return undefined
  }

  private scheduleIfReady(delayMs: number): void {
    if (this.disposed || !this.scopeKey || this.running || this.timer !== undefined) return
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
    const accountKey = this.accountKey
    if (!accountKey || !this.scopeKey || !this.isOnline() || !this.isVisible()) return
    const candidate = this.nextCandidate()
    if (!candidate) return
    const attemptKey = `${candidate.kind}:${candidate.key}`
    const controller = new AbortController()
    this.controller = controller
    this.running = true
    let abortedMidFlight = false
    try {
      if (candidate.kind === 'dm') {
        if (this.hasMemoryDm(accountKey, candidate.key, candidate.side)) {
          this.attempted.add(attemptKey)
        } else {
          const dmGen = this.getMemoryDmGeneration(accountKey, candidate.key)
          let needsRemote = false
          try {
            const local = await this.readLocalDm(accountKey, candidate.conversationRef, controller.signal)
            if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
            this.seedMemoryDm(accountKey, candidate.key, local, local.cache?.origin === 'local', dmGen)
          } catch (error) {
            if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
            if (error instanceof ArkmeClientError && error.body.code === 'team-timeline-cache-miss') {
              needsRemote = true
            }
          }
          if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
          this.attempted.add(attemptKey)
          this.activeAttemptKey = attemptKey
          if (needsRemote) {
            try {
              const fresh = await this.warmRemoteDm(accountKey, candidate.conversationRef, controller.signal)
              if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
              this.seedMemoryDm(accountKey, candidate.key, fresh, false, dmGen)
            } catch {
              if (controller.signal.aborted || runEpoch !== this.epoch) abortedMidFlight = true
            }
          }
          if (!abortedMidFlight && this.activeAttemptKey === attemptKey) this.activeAttemptKey = undefined
        }
      } else {
        let needsRemote = false
        try {
          const local = await this.readLocalGroup(candidate.sourceRef, controller.signal)
          if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
          if (!local.unified?.events.length && !local.items.length) needsRemote = true
        } catch (error) {
          if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
          if (error instanceof ArkmeClientError && error.body.code === 'chat-timeline-cache-miss') {
            needsRemote = true
          }
        }
        if (controller.signal.aborted || runEpoch !== this.epoch) { abortedMidFlight = true; return }
        this.attempted.add(attemptKey)
        this.activeAttemptKey = attemptKey
        if (needsRemote) {
          try {
            await this.warmRemoteGroup(candidate.sourceRef, controller.signal)
          } catch {
            if (controller.signal.aborted || runEpoch !== this.epoch) abortedMidFlight = true
          }
        }
        if (!abortedMidFlight && this.activeAttemptKey === attemptKey) this.activeAttemptKey = undefined
      }
    } finally {
      if (abortedMidFlight || controller.signal.aborted || runEpoch !== this.epoch) {
        this.attempted.delete(attemptKey)
      }
      if (this.activeAttemptKey === attemptKey) this.activeAttemptKey = undefined
      if (this.controller === controller) this.controller = undefined
      if (runEpoch === this.epoch) {
        this.running = false
        this.scheduleIfReady(this.stepMs)
      }
    }
  }
}
