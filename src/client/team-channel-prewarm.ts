// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道 Top-6 受控串行空闲预热契约)
import type { TeamTimeline } from '../team-app-contract.js'
import type { TeamWorkspaceEntry } from '../team-group-contract.js'
import type { ArkmeTimelinePage } from '../types.js'
import { ArkmeClientError, callArkme } from './api.js'
import { SerialIdlePrewarmScheduler } from './idle-cache-prewarm-core.js'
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
  private accountKey: string | undefined
  private readonly maxEntries: number
  private readonly scheduler: SerialIdlePrewarmScheduler<TeamChannelPrewarmTarget>

  constructor(deps: TeamChannelPrewarmDeps = {}) {
    const readLocalDm = deps.readLocalDm ?? defaultReadLocalDm
    const warmRemoteDm = deps.warmRemoteDm ?? defaultWarmRemoteDm
    const readLocalGroup = deps.readLocalGroup ?? defaultReadLocalGroup
    const warmRemoteGroup = deps.warmRemoteGroup ?? defaultWarmRemoteGroup
    const hasMemoryDm = deps.hasMemoryDm ?? ((accountKey, key, side) => readTeamTimelineCache(accountKey, key, side) !== undefined)
    const seedMemoryDm = deps.seedMemoryDm ?? ((accountKey, key, page, fromLocalCache, expectedGeneration) => {
      writeTeamTimelineCache(accountKey, key, page, { fromLocalCache, expectedGeneration })
    })
    const getMemoryDmGeneration = deps.getMemoryDmGeneration ?? teamTimelineCacheGeneration
    this.maxEntries = Math.max(0, deps.maxEntries ?? TEAM_CHANNEL_PREWARM_LIMIT)

    this.scheduler = new SerialIdlePrewarmScheduler<TeamChannelPrewarmTarget>({
      idleMs: deps.idleMs ?? TEAM_CHANNEL_PREWARM_IDLE_MS,
      stepMs: deps.stepMs ?? TEAM_CHANNEL_PREWARM_STEP_MS,
      maxEntries: this.maxEntries,
      ...(deps.isOnline === undefined ? {} : { isOnline: deps.isOnline }),
      ...(deps.isVisible === undefined ? {} : { isVisible: deps.isVisible }),
      ...(deps.scheduleTimer === undefined ? {} : { scheduleTimer: deps.scheduleTimer }),
      ...(deps.clearTimer === undefined ? {} : { clearTimer: deps.clearTimer }),
      getAttemptKey: target => `${target.kind}:${target.key}`,
      isCandidateActive: (target, activeKey) => target.key === activeKey,
      executeStep: async (candidate, ctx) => {
        const accountKey = this.accountKey
        if (!accountKey) return true
        if (candidate.kind === 'dm') {
          if (hasMemoryDm(accountKey, candidate.key, candidate.side)) {
            ctx.markAttempted()
            return true
          }
          const dmGen = getMemoryDmGeneration(accountKey, candidate.key)
          let needsRemote = false
          try {
            const local = await readLocalDm(accountKey, candidate.conversationRef, ctx.signal)
            if (!ctx.isCurrent()) return true
            seedMemoryDm(accountKey, candidate.key, local, local.cache?.origin === 'local', dmGen)
          } catch (error) {
            if (!ctx.isCurrent()) return true
            if (error instanceof ArkmeClientError && error.body.code === 'team-timeline-cache-miss') {
              needsRemote = true
            }
          }
          if (!ctx.isCurrent()) return true
          ctx.markAttempted(true)
          if (needsRemote) {
            try {
              const fresh = await warmRemoteDm(accountKey, candidate.conversationRef, ctx.signal)
              if (!ctx.isCurrent()) return true
              seedMemoryDm(accountKey, candidate.key, fresh, false, dmGen)
            } catch {
              if (!ctx.isCurrent()) return true
            }
          }
          ctx.clearActiveAttempt()
          return true
        }

        let needsRemote = false
        try {
          const local = await readLocalGroup(candidate.sourceRef, ctx.signal)
          if (!ctx.isCurrent()) return true
          if (!local.unified?.events.length && !local.items.length) needsRemote = true
        } catch (error) {
          if (!ctx.isCurrent()) return true
          if (error instanceof ArkmeClientError && error.body.code === 'chat-timeline-cache-miss') {
            needsRemote = true
          }
        }
        if (!ctx.isCurrent()) return true
        ctx.markAttempted(true)
        if (needsRemote) {
          try {
            await warmRemoteGroup(candidate.sourceRef, ctx.signal)
          } catch {
            if (!ctx.isCurrent()) return true
          }
        }
        ctx.clearActiveAttempt()
        return true
      },
    })
  }

  setScope(accountKey: string | undefined, channelScope: string | undefined): void {
    const nextScope = accountKey && channelScope ? `${accountKey}\u0000${channelScope}` : undefined
    this.accountKey = accountKey
    this.scheduler.setScope(nextScope)
  }

  setRows(rows: readonly TeamWorkspaceEntry[]): void {
    this.scheduler.setCandidates(extractTargets(rows, this.maxEntries))
  }

  noteForegroundActivity(activeKey?: string): void {
    this.scheduler.noteForegroundActivity(activeKey)
  }

  noteEnvironmentChange(): void {
    this.scheduler.noteEnvironmentChange()
  }

  dispose(): void {
    this.scheduler.dispose()
  }
}
