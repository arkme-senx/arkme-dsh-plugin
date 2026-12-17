import { measureConversationReadPhase, noteConversationRead } from '../conversation-read-diagnostics.js'
import { isSystemTimelineAnchorSource, systemTimelineAnchorCodec } from './system-timeline-anchor.js'
import type { OfflineContextService } from './offline-context-service.js'
import { TimelineCacheWorker, type TimelineCachePort, type TimelineCacheCommand } from '../timeline-cache-port.js'
import { reconcileUnifiedTimeline } from '../unified-timeline-reconcile.js'
import { TIMELINE_CACHE_FILE } from '../unified-timeline-cache.js'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mergeLocalTimelinePage, type LocalWindowBookmark } from './local-timeline-window.js'
import { TimelineTokenCodec } from './timeline-token.js'
import { chatTimelineEventId } from './timeline-event-id.js'
import { createHmac, randomBytes } from 'node:crypto'
import type { ChatSyncCommand, ChatSyncDisplayEdge, ChatSyncLocalPage } from '../chat-message-sync.js'
import { recallChatCodec, recallPolicyEvent } from './conversation-recall-service.js'
import { recordOwnerId } from '../record-owner-id.js'
import type { ArkmeTimelinePage } from '../types.js'
import { CHAT_TIMELINE_SOURCES, compareUnifiedTimelineEvents, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineQuery, type ArkmeUnifiedTimelineWindow, type ArkmeTimelineSourceStatus } from '../unified-chat-timeline.js'
import type { ChatService } from './chat-service.js'
import type { InterwovenService } from './interwoven-service.js'
import type { SourceService } from './source-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, objectValue, stringValue, type ServiceRuntime } from './service.js'

import { isBackendRouteUnavailable } from './service-error.js'
type WireProtocol = 2 | 3
const route = (version: WireProtocol) => `/api/v1/chat/timeline/unified/v${version}`
function invalid(): ArkmePluginError { return new ArkmePluginError('chat-timeline-contract-invalid', '时间线响应不完整，请重试', true, 502) }

export function parseUnifiedTimelineResponse(raw: unknown, sessionUid: string, protocol: WireProtocol = 3) {
  const data = objectValue(raw)
  if (data.protocol_version !== protocol || data.chat_session_uid !== sessionUid || !Array.isArray(data.timeline_items)
    || data.timeline_items.length > 100 || !Array.isArray(data.sources) || typeof data.complete !== 'boolean'
    || typeof data.has_more !== 'boolean' || typeof data.older_has_more !== 'boolean' || typeof data.newer_has_more !== 'boolean'
    || typeof data.window_token !== 'string' || !data.window_token) throw invalid()
  const expectedSources = CHAT_TIMELINE_SOURCES.filter(source => protocol === 3 || source !== 'team_membership')
  const sources: ArkmeTimelineSourceStatus[] = data.sources.map(rawSource => {
    const source = objectValue(rawSource)
    if (!expectedSources.includes(source.source as never) || !['ready', 'not_applicable', 'gap'].includes(String(source.status))
      || !Number.isSafeInteger(source.item_count) || Number(source.item_count) < 0) throw invalid()
    return { source: source.source, status: source.status, itemCount: source.item_count } as ArkmeTimelineSourceStatus
  })
  if (sources.length !== expectedSources.length || new Set(sources.map(s => s.source)).size !== expectedSources.length) throw invalid()
  if (data.complete && sources.some(s => s.status === 'gap')) throw invalid()
  for (const [more, key] of [['has_more', 'next_cursor'], ['older_has_more', 'older_cursor'], ['newer_has_more', 'newer_cursor']]) {
    if (data[more!] && !stringValue(data[key!])) throw invalid()
  }
  const ids = new Set<string>()
  const events = data.timeline_items.map(rawEvent => {
    const event = objectValue(rawEvent)
    if (!stringValue(event.event_id) || ids.has(String(event.event_id)) || !expectedSources.includes(event.source as never)
      || !Number.isSafeInteger(event.occurred_at) || Number(event.occurred_at) <= 0
      || !stringValue(event.order_tie) || !['available', 'unavailable'].includes(String(event.content_status))
      || sources.find(s => s.source === event.source)?.status === 'not_applicable') throw invalid()
    ids.add(String(event.event_id))
    return event
  })
  return { data, sources, events }
}

interface PendingTicketBox {
  settled: boolean
  value: number | undefined
}
type InFlightTimelineMutation =
  | {
    readonly kind: 'deny-scope'
    readonly scope: string
    readonly sourceKey: string
    readonly identity: { account: string; sourceKey: string }
    readonly order: number
    readonly ticketBox: PendingTicketBox
    readonly ticketPromise: Promise<number | undefined> | undefined
  }
  | {
    readonly kind: 'retire-windows'
    readonly scope: string
    readonly generation?: string
    readonly ticketBox: PendingTicketBox
    readonly ticketPromise: Promise<number | undefined> | undefined
  }
type PersistedTimelineMutationCommand =
  | { readonly kind: 'deny-scope'; readonly scope: string; readonly ticket?: number; readonly identity?: { account: string; sourceKey: string } }
  | { readonly kind: 'revalidate-access'; readonly scope: string }
  | { readonly kind: 'retire-windows'; readonly scope: string; readonly ticket?: number; readonly generation?: string }
  | { readonly kind: 'invalidate'; readonly scope: string; readonly timelineItemKey?: string; readonly terminal?: boolean }
  | { readonly kind: 'invalidate-source'; readonly sourceKey: string; readonly timelineItemKey?: string; readonly terminal?: boolean }
interface PersistedPendingMutationsFile {
  readonly version: 1
  readonly invalidateAll: boolean
  readonly retireAll: boolean
  readonly commands: readonly PersistedTimelineMutationCommand[]
}
const PENDING_MUTATIONS_FILE_RE = /^timeline-pending-mutations(?:\.[a-f0-9]+)?\.json$/

function isPersistedTimelineMutationCommand(raw: unknown): raw is PersistedTimelineMutationCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const cmd = raw as Record<string, unknown>
  switch (cmd.kind) {
    case 'deny-scope':
      return typeof cmd.scope === 'string' && cmd.scope.length > 0
        && (cmd.ticket === undefined || (typeof cmd.ticket === 'number' && Number.isSafeInteger(cmd.ticket) && cmd.ticket > 0))
        && (cmd.identity === undefined || (typeof cmd.identity === 'object' && cmd.identity !== null
          && typeof (cmd.identity as Record<string, unknown>).account === 'string'
          && typeof (cmd.identity as Record<string, unknown>).sourceKey === 'string'))
    case 'revalidate-access':
      return typeof cmd.scope === 'string' && cmd.scope.length > 0
    case 'retire-windows':
      return typeof cmd.scope === 'string' && cmd.scope.length > 0
        && (cmd.ticket === undefined || (typeof cmd.ticket === 'number' && Number.isSafeInteger(cmd.ticket) && cmd.ticket > 0))
        && (cmd.generation === undefined || typeof cmd.generation === 'string')
    case 'invalidate':
      return typeof cmd.scope === 'string' && cmd.scope.length > 0
        && (cmd.timelineItemKey === undefined || typeof cmd.timelineItemKey === 'string')
        && (cmd.terminal === undefined || typeof cmd.terminal === 'boolean')
    case 'invalidate-source':
      return typeof cmd.sourceKey === 'string' && cmd.sourceKey.length > 0
        && (cmd.timelineItemKey === undefined || typeof cmd.timelineItemKey === 'string')
        && (cmd.terminal === undefined || typeof cmd.terminal === 'boolean')
    default:
      return false
  }
}

/** One remote structure read shared by UI, SDK and Tools. Content adapters never query structure. */
export class UnifiedChatTimelineService {
  onTimelineAccess?: (userId: number, sourceKey: string, access: 'restricted' | 'accessible', restored?: true) => void | Promise<void>
  private readonly ownerId = randomBytes(8).toString('hex')
  private cache: TimelineCachePort | undefined
  private epoch = 0
  private disposed = false
  private disposedAtEpoch: number | undefined
  private storageRetryAt = 0
  private storageFailures = 0
  private invalidateAll = 0
  private retireAllPending = 0
  private readOrder = 0
  private readonly knownSources = new Map<string, { scope: string; canonical?:string; userId: number; revision: number; refreshRevision: number; grantedAt: number; deniedAt: number }>()
  private readonly pendingInvalidations = new Map<string, { command: TimelineCacheCommand; order?: number; settle?: (accepted: boolean, provisional?: boolean) => void | Promise<void> }>()
  private readonly inFlightMutations = new Set<InFlightTimelineMutation>()
  private disposeRemainingInFlight: Set<InFlightTimelineMutation> | undefined
  private disposeKnownSnapshot: ReadonlyMap<string, { grantedAt: number }> | undefined
  private readonly absorbedPendingPaths = new Set<string>()
  private readonly retiredGenerations = new Set<string>()
  private invalidating: Promise<void> | undefined
  private disposing: Promise<void> | undefined
  private readonly unsubscribe: (() => void) | undefined
  whenDisposed(): Promise<void> { return this.disposing ?? Promise.resolve() }
  dispose(): void {
    if (this.disposed) return
    let cache = this.cache
    const existingDrain = this.invalidating
    const inFlight = [...this.inFlightMutations]
    const knownSnapshot = new Map(this.knownSources)
    this.disposed = true
    this.disposedAtEpoch = this.epoch
    this.epoch++
    this.knownSources.clear()
    this.retiredGenerations.clear()
    this.inFlightMutations.clear()
    this.disposeRemainingInFlight = new Set(inFlight)
    this.disposeKnownSnapshot = knownSnapshot
    this.unsubscribe?.()
    this.cache = undefined
    const persistedState = this.syncPendingMutationsFile(this.disposeRemainingInFlight, knownSnapshot)
    const hasAnyFlushWork = persistedState.hasPending || inFlight.length > 0 || this.pendingInvalidations.size > 0
      || this.invalidateAll > 0 || this.retireAllPending > 0
    if ((!cache || cache.isClosed === true) && hasAnyFlushWork && !persistedState.persisted
      && this.runtime.config.fileStateDirectory && this.resolveExistingTimelineDatabaseDirectory()) {
      // Old worker is already absent/closed and pending file could not be persisted;
      // open a single replacement worker to flush directly into SQLite before exiting.
      try { cache = this.createCache(join(this.runtime.config.fileStateDirectory, 'timeline')) }
      catch { /* Keep pending state in memory when both disk and SQLite are unavailable. */ }
    }
    if (!cache) return
    if (!existingDrain && !hasAnyFlushWork) {
      cache.close()
      return
    }
    this.disposing = this.drainOnDispose(cache, existingDrain, inFlight, knownSnapshot, persistedState.persisted)
  }
  reset(): void { this.epoch++; this.knownSources.clear() }
  constructor(private readonly runtime: ServiceRuntime, private readonly source: SourceService,
    private readonly chat: ChatService, private readonly interwoven: InterwovenService,
    private readonly createCache: (directory: string) => TimelineCachePort = directory => new TimelineCacheWorker(directory),
    private readonly offlineContexts?: Pick<OfflineContextService, 'timelineReference' | 'timelineAnchor' | 'messageAnchor' | 'messageReference'>) {
    this.unsubscribe = runtime.subscribeAccountScope?.(() => this.reset())
    this.loadPendingMutationsOnStartup()
  }

  private legacyPendingRetirementsPath(): string | undefined {
    return this.runtime.config.fileStateDirectory ? join(this.runtime.config.fileStateDirectory, 'timeline-pending-retirements.json') : undefined
  }
  private projectionsCleanPath(): string | undefined {
    return this.runtime.config.fileStateDirectory ? join(this.runtime.config.fileStateDirectory, 'timeline-projections-clean') : undefined
  }
  private pendingMutationsFileName(): string {
    return `timeline-pending-mutations.${this.ownerId}.json`
  }
  private pendingMutationsDirs(): string[] {
    const dir = this.runtime.config.fileStateDirectory
    if (!dir) return []
    const dirs: string[] = []
    if (existsSync(dir)) dirs.push(dir)
    const nested = join(dir, 'timeline')
    if (existsSync(nested)) dirs.push(nested)
    return dirs
  }
  private resolveExistingTimelineDatabaseDirectory(): string | undefined {
    const dir = this.runtime.config.fileStateDirectory
    if (!dir) return undefined
    const nested = join(dir, 'timeline')
    if (existsSync(join(nested, TIMELINE_CACHE_FILE))) return nested
    if (existsSync(join(dir, TIMELINE_CACHE_FILE))) return dir
    return undefined
  }
  private noteRetiredGeneration(scope: string, generation: string): void {
    const key = JSON.stringify([scope, generation])
    this.retiredGenerations.delete(key)
    this.retiredGenerations.add(key)
    while (this.retiredGenerations.size > 512) {
      const oldest = this.retiredGenerations.values().next().value
      if (oldest === undefined) break
      this.retiredGenerations.delete(oldest)
    }
  }
  private isWindowGenerationRetired(scope: string, generation: string): boolean {
    if (this.retiredGenerations.has(JSON.stringify([scope, generation]))) return true
    for (const { command } of this.pendingInvalidations.values()) {
      if (command.kind === 'retire-windows' && command.scope === scope
        && (command.generation === undefined || command.generation === generation)) {
        return true
      }
    }
    return false
  }
  private isAuthoritativeCommand(command: TimelineCacheCommand): boolean {
    return command.kind === 'deny-scope' || command.kind === 'retire-windows' || command.kind === 'revalidate-access'
      || ((command.kind === 'invalidate' || command.kind === 'invalidate-source') && command.terminal === true)
  }
  private hasAuthoritativePendingInvalidations(): boolean {
    for (const { command } of this.pendingInvalidations.values()) {
      if (this.isAuthoritativeCommand(command)) return true
    }
    return false
  }
  private removeLegacyProjectionMarkers(): void {
    for (const filePath of [this.legacyPendingRetirementsPath(), this.projectionsCleanPath()]) {
      if (!filePath || !existsSync(filePath)) continue
      try { rmSync(filePath, { force: true }) } catch { /* Best-effort cleanup of retired marker files. */ }
    }
  }
  private removeOwnedAndAbsorbedPendingFiles(): void {
    const fileName = this.pendingMutationsFileName()
    for (const dir of this.pendingMutationsDirs()) {
      const owned = join(dir, fileName)
      if (existsSync(owned)) {
        try { rmSync(owned, { force: true }) } catch { /* Best-effort cleanup once confirmed in SQLite. */ }
      }
    }
    for (const filePath of [...this.absorbedPendingPaths]) {
      try {
        if (existsSync(filePath)) rmSync(filePath, { force: true })
        this.absorbedPendingPaths.delete(filePath)
      } catch { /* Retry cleanup on next confirmation. */ }
    }
    this.removeLegacyProjectionMarkers()
  }
  private loadPendingMutationsOnStartup(): void {
    const dir = this.runtime.config.fileStateDirectory
    if (!dir) return
    const scanDirs = this.pendingMutationsDirs()
    if (scanDirs.length === 0) return
    const hasDb = this.resolveExistingTimelineDatabaseDirectory() !== undefined
    // Remove any obsolete sentinel file from prior builds without invalidating confirmed SQLite windows.
    const legacyClean = this.projectionsCleanPath()
    if (legacyClean && existsSync(legacyClean)) {
      try { rmSync(legacyClean, { force: true }) } catch { /* Best-effort cleanup of retired sentinel file. */ }
    }
    // Preserve all confirmed offline windows across normal restarts; only revalidate all projections
    // when upgrading from a legacy crash that left `timeline-pending-retirements.json` behind.
    const legacyJournal = this.legacyPendingRetirementsPath()
    if (legacyJournal && existsSync(legacyJournal)) {
      if (hasDb) this.retireAllPending++
      else this.removeLegacyProjectionMarkers()
    }
    const pendingFilePaths: string[] = []
    for (const scanDir of scanDirs) {
      let entries: string[]
      try {
        entries = readdirSync(scanDir)
      } catch {
        if (hasDb) this.retireAllPending++
        continue
      }
      for (const name of entries.filter(name => PENDING_MUTATIONS_FILE_RE.test(name)).sort()) {
        pendingFilePaths.push(join(scanDir, name))
      }
    }
    for (const filePath of pendingFilePaths) {
      if (!hasDb) {
        try { rmSync(filePath, { force: true }) } catch { /* ignore */ }
        continue
      }
      this.absorbedPendingPaths.add(filePath)
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedPendingMutationsFile> | null
        if (!parsed || typeof parsed !== 'object' || parsed.version !== 1
          || typeof parsed.invalidateAll !== 'boolean' || typeof parsed.retireAll !== 'boolean'
          || !Array.isArray(parsed.commands) || parsed.commands.some(cmd => !isPersistedTimelineMutationCommand(cmd))) {
          this.retireAllPending++
          continue
        }
        if (parsed.invalidateAll) this.invalidateAll++
        if (parsed.retireAll) this.retireAllPending++
        for (const cmd of parsed.commands) {
          if (cmd.kind === 'retire-windows') {
            if (cmd.generation !== undefined) this.noteRetiredGeneration(cmd.scope, cmd.generation)
            const key = JSON.stringify(['retire-windows', cmd.scope, cmd.generation ?? null])
            const existing = this.pendingInvalidations.get(key)?.command
            const existingTicket = existing?.kind === 'retire-windows' ? existing.ticket : undefined
            const mergedTicket = existingTicket !== undefined && cmd.ticket !== undefined
              ? Math.max(existingTicket, cmd.ticket)
              : cmd.ticket ?? existingTicket
            this.pendingInvalidations.set(key, {
              command: {
                kind: 'retire-windows',
                scope: cmd.scope,
                ...(mergedTicket === undefined ? {} : { ticket: mergedTicket }),
                ...(cmd.generation === undefined ? {} : { generation: cmd.generation }),
              },
            })
          } else if (cmd.kind === 'deny-scope') {
            const key = JSON.stringify(['persisted-deny-scope', cmd.scope, cmd.ticket ?? null])
            this.pendingInvalidations.set(key, { command: cmd })
          } else if (cmd.kind === 'revalidate-access') {
            const key = JSON.stringify(['revalidate-access', cmd.scope])
            this.pendingInvalidations.set(key, { command: cmd })
          } else if (cmd.kind === 'invalidate') {
            const key = JSON.stringify(['persisted-invalidate', cmd.scope, cmd.timelineItemKey ?? '', cmd.terminal === true])
            this.pendingInvalidations.set(key, { command: cmd })
          } else {
            const key = JSON.stringify(['persisted-invalidate-source', cmd.sourceKey, cmd.timelineItemKey ?? '', cmd.terminal === true])
            this.pendingInvalidations.set(key, { command: cmd })
          }
        }
      } catch {
        this.retireAllPending++
      }
    }
  }
  private buildPendingMutationsSnapshot(
    inFlight: Iterable<InFlightTimelineMutation>,
    knownSnapshot: ReadonlyMap<string, { grantedAt: number }>,
  ): PersistedPendingMutationsFile | undefined {
    const invalidateAll = this.invalidateAll > 0
    const retireAll = this.retireAllPending > 0
    const commands: PersistedTimelineMutationCommand[] = []
    for (const { command } of this.pendingInvalidations.values()) {
      if (command.kind === 'deny-scope') {
        commands.push(command)
      } else if (command.kind === 'revalidate-access') {
        commands.push(command)
      } else if (command.kind === 'retire-windows') {
        commands.push(command)
      } else if ((command.kind === 'invalidate' || command.kind === 'invalidate-source') && command.terminal === true) {
        commands.push({
          ...command,
          terminal: true,
        })
      }
    }
    for (const mutation of inFlight) {
      if (mutation.kind === 'deny-scope') {
        const active = knownSnapshot.get(mutation.sourceKey)
        if (active && active.grantedAt >= mutation.order) continue
        if (mutation.ticketBox.settled && mutation.ticketBox.value !== undefined) {
          commands.push({
            kind: 'deny-scope',
            scope: mutation.scope,
            ticket: mutation.ticketBox.value,
            identity: mutation.identity,
          })
        } else {
          // Never degrade an unresolved/missing ticket into an unconditional ticketless deny-scope
          // that could overwrite a newer account-sync grant; fence offline reads for this scope instead.
          commands.push({ kind: 'revalidate-access', scope: mutation.scope })
        }
      } else {
        commands.push({
          kind: 'retire-windows',
          scope: mutation.scope,
          ...(mutation.ticketBox.settled && mutation.ticketBox.value !== undefined ? { ticket: mutation.ticketBox.value } : {}),
          ...(mutation.generation === undefined ? {} : { generation: mutation.generation }),
        })
      }
    }
    if (!invalidateAll && !retireAll && commands.length === 0) return undefined
    return { version: 1, invalidateAll, retireAll, commands }
  }
  private syncPendingMutationsFile(
    inFlight: Iterable<InFlightTimelineMutation> = this.inFlightMutations,
    knownSnapshot: ReadonlyMap<string, { grantedAt: number }> = this.knownSources,
  ): { readonly hasPending: boolean; readonly persisted: boolean } {
    const snapshot = this.buildPendingMutationsSnapshot(inFlight, knownSnapshot)
    const dirs = this.pendingMutationsDirs()
    if (snapshot === undefined) {
      if (dirs.length > 0) this.removeOwnedAndAbsorbedPendingFiles()
      return { hasPending: false, persisted: true }
    }
    if (dirs.length === 0) return { hasPending: true, persisted: false }
    const payload = JSON.stringify(snapshot)
    const fileName = this.pendingMutationsFileName()
    for (const dir of dirs) {
      const target = join(dir, fileName)
      const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
      try {
        writeFileSync(tmp, payload, { mode: 0o600 })
        renameSync(tmp, target)
        for (const other of dirs) {
          if (other === dir) continue
          const stale = join(other, fileName)
          try { if (existsSync(stale)) rmSync(stale, { force: true }) } catch { /* ignore */ }
        }
        return { hasPending: true, persisted: true }
      } catch {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
      }
    }
    return { hasPending: true, persisted: false }
  }
  private persistLateMutationAfterDispose(mutation: InFlightTimelineMutation): void {
    if (!this.disposed) return
    if (mutation.kind === 'deny-scope') {
      const active = this.disposeKnownSnapshot?.get(mutation.sourceKey)
      if (active && active.grantedAt >= mutation.order) return
    }
    const key = mutation.kind === 'deny-scope'
      ? JSON.stringify(['late-dispose-deny', mutation.scope, mutation.ticketBox.value ?? null])
      : JSON.stringify(['late-dispose-retire', mutation.scope, mutation.generation ?? null])
    const command: TimelineCacheCommand = mutation.kind === 'deny-scope'
      ? (mutation.ticketBox.settled && mutation.ticketBox.value !== undefined
        ? { kind: 'deny-scope', scope: mutation.scope, ticket: mutation.ticketBox.value, identity: mutation.identity }
        : { kind: 'revalidate-access', scope: mutation.scope })
      : {
        kind: 'retire-windows',
        scope: mutation.scope,
        ...(mutation.ticketBox.settled && mutation.ticketBox.value !== undefined ? { ticket: mutation.ticketBox.value } : {}),
        ...(mutation.generation === undefined ? {} : { generation: mutation.generation }),
      }
    this.pendingInvalidations.set(key, { command })
    this.syncPendingMutationsFile(this.disposeRemainingInFlight ?? [], this.disposeKnownSnapshot ?? this.knownSources)
  }
  private async drainOnDispose(
    cache: TimelineCachePort,
    existingDrain: Promise<void> | undefined,
    inFlight: ReadonlyArray<InFlightTimelineMutation>,
    knownSnapshot: ReadonlyMap<string, { grantedAt: number }>,
    initiallyPersisted: boolean,
  ): Promise<void> {
    const workerAlreadyClosed = cache.isClosed === true
    const send = <T>(command: TimelineCacheCommand): Promise<T> =>
      cache.flushOnClose ? cache.flushOnClose<T>(command) : cache.call<T>(command)
    const waitTicket = async (
      box: PendingTicketBox,
      promise: Promise<number | undefined> | undefined,
    ): Promise<number | undefined> => {
      if (box.settled || !promise || workerAlreadyClosed) return box.value
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          promise,
          new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), 2000)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    const drainPendingMap = async (): Promise<void> => {
      for (const [id, entry] of [...this.pendingInvalidations.entries()]) {
        const { command } = entry
        if (this.isAuthoritativeCommand(command)
          || ((command.kind === 'invalidate' || command.kind === 'invalidate-source') && !command.refreshOnly)) {
          await send(command)
          if (this.pendingInvalidations.get(id) === entry) this.pendingInvalidations.delete(id)
        } else {
          this.pendingInvalidations.delete(id)
        }
      }
    }
    let allConfirmed = true
    try {
      if (existingDrain) await existingDrain.catch(() => undefined)
      if (this.invalidateAll > 0) {
        const invalidation = this.invalidateAll
        await send({ kind: 'invalidate-all' })
        if (this.invalidateAll === invalidation) {
          this.invalidateAll = 0
          this.retireAllPending = 0
        }
      } else if (this.retireAllPending > 0) {
        const pendingAll = this.retireAllPending
        const snapshotRetirements = [...this.pendingInvalidations.entries()].filter(([, entry]) => entry.command.kind === 'retire-windows')
        await send({ kind: 'retire-all-windows' })
        if (this.retireAllPending === pendingAll) {
          this.retireAllPending = 0
          for (const [id, entry] of snapshotRetirements) {
            if (this.pendingInvalidations.get(id) === entry) this.pendingInvalidations.delete(id)
          }
        }
      }
      await drainPendingMap()
      for (const mutation of inFlight) {
        if (mutation.kind === 'deny-scope') {
          const active = knownSnapshot.get(mutation.sourceKey)
          if (active && active.grantedAt >= mutation.order) {
            this.disposeRemainingInFlight?.delete(mutation)
            continue
          }
          const ticket = await waitTicket(mutation.ticketBox, mutation.ticketPromise)
          if (ticket !== undefined) {
            await send({ kind: 'deny-scope', scope: mutation.scope, ticket, identity: mutation.identity })
          } else {
            await send({ kind: 'revalidate-access', scope: mutation.scope })
          }
        } else {
          const ticket = await waitTicket(mutation.ticketBox, mutation.ticketPromise)
          await send({
            kind: 'retire-windows',
            scope: mutation.scope,
            ...(ticket === undefined ? {} : { ticket }),
            ...(mutation.generation === undefined ? {} : { generation: mutation.generation }),
          })
        }
        this.disposeRemainingInFlight?.delete(mutation)
      }
      // Also flush any late authoritative mutations persisted while awaiting inFlight confirmations.
      if (this.pendingInvalidations.size > 0) await drainPendingMap()
    } catch {
      // Keep/refresh the pending-mutations file so the next startup replays only the
      // unconfirmed scopes through the single SQLite worker before opening offline reads.
      allConfirmed = false
      if (!initiallyPersisted) {
        this.syncPendingMutationsFile(this.disposeRemainingInFlight ?? [], knownSnapshot)
      }
    } finally {
      if (allConfirmed && this.invalidateAll === 0 && this.retireAllPending === 0
        && !this.hasAuthoritativePendingInvalidations()
        && (this.disposeRemainingInFlight?.size ?? 0) === 0) {
        this.removeOwnedAndAbsorbedPendingFiles()
      }
      cache.close()
    }
  }

  private storage(): TimelineCachePort | undefined {
    if (this.cache?.isClosed) this.failedStorage(this.cache)
    if (!this.cache && !this.disposed && Date.now() >= this.storageRetryAt && this.runtime.config.fileStateDirectory) {
      try { this.cache = this.createCache(join(this.runtime.config.fileStateDirectory, 'timeline')) }
      catch { this.backoffStorage() }
    }
    return this.cache
  }
  private backoffStorage(): void {
    this.storageRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(5, this.storageFailures++))
  }
  private failedStorage(cache: TimelineCachePort): void {
    // An old request must never tear down its replacement.
    if (this.cache !== cache) return
    this.cache = undefined; cache.close(); this.backoffStorage()
  }
  private async callStorage<T>(cache: TimelineCachePort, command: TimelineCacheCommand): Promise<T> {
    try {
      const value = await cache.call<T>(command)
      if (this.cache === cache) this.storageFailures = 0
      return value
    } catch (error) {
      if (cache.isClosed !== false) this.failedStorage(cache)
      throw error
    }
  }
  private hasSyncBlockingInvalidations(): boolean {
    if (this.invalidateAll) return true
    for (const { command } of this.pendingInvalidations.values()) {
      if (command.kind !== 'retire-windows') return true
    }
    return false
  }
  private async readyStorage(): Promise<TimelineCachePort | undefined> {
    await this.drainInvalidations()
    // No offline projection may bypass an undelivered revocation or window retirement.
    return this.invalidateAll || this.retireAllPending || this.pendingInvalidations.size ? undefined : this.storage()
  }
  private async readySyncStorage(): Promise<TimelineCachePort | undefined> {
    await this.drainInvalidations()
    // Window retirements only affect projections, never independently synced native message bodies.
    return this.hasSyncBlockingInvalidations() ? undefined : this.storage()
  }
  async sync<T>(command: ChatSyncCommand): Promise<T> {
    const storage = await this.readySyncStorage()
    if (!storage) throw new Error('message-sync-storage')
    return await this.callStorage<T>(storage, { kind: 'sync', command })
  }
  restrictedSources(userId: number, sourceKeys: readonly string[]): Promise<string[]> {
    if (!sourceKeys.length) return Promise.resolve([])
    return this.sync({ action: 'restricted-sources', account: `${this.runtime.config.environment}:${userId}`, sourceKeys })
  }
  async syncTicket(): Promise<number> {
    const storage = await this.readySyncStorage()
    if (!storage) throw new Error('message-sync-storage')
    return await this.callStorage<number>(storage, { kind: 'reserve' })
  }

  /** Directory arrivals request catch-up; they do not revoke a confirmed snapshot. */
  async refreshKnownWindows(): Promise<void> {
    for (const sourceKey of [...this.knownSources.keys()]) await this.refreshHint(sourceKey)
  }
  audienceAliases(sourceKey:string):string[] {
    return [...this.knownSources].flatMap(([key,state])=>state.canonical===sourceKey&&key!==sourceKey?[key]:[])
  }

  async refreshHint(sourceKey: string): Promise<void> {
    await this.queueInvalidation(sourceKey, undefined, false, true)
  }

  async invalidate(sourceKey: string, timelineItemKey?: string, terminal = false): Promise<void> {
    await this.queueInvalidation(sourceKey, timelineItemKey, terminal, false)
  }

  private async queueInvalidation(sourceKey: string, timelineItemKey: string | undefined, terminal: boolean, refreshOnly: boolean,
    denial?: { scope: string; userId: number; order: number; ticket: number | undefined; settle: (accepted: boolean, provisional?: boolean) => void | Promise<void> },
    retireWindow?: { scope: string; ticket: number | undefined; generation?: string }): Promise<void> {
    if (this.disposed) return
    const known = this.knownSources.get(sourceKey)
    if (known) {
      if (!refreshOnly && !denial && !retireWindow) known.revision++
      if (!retireWindow) known.refreshRevision++
      this.runtime.invalidateKey?.(this.runtime.requestScope(known.userId), 'unified-timeline:')
    }
    const key = retireWindow !== undefined
      ? JSON.stringify(['retire-windows', retireWindow.scope, retireWindow.generation ?? null])
      : denial && denial.ticket === undefined
        ? JSON.stringify(['revalidate-access', denial.scope])
        : JSON.stringify([sourceKey, timelineItemKey ?? '', terminal, refreshOnly, denial?.scope])
    if (!this.pendingInvalidations.has(key) && this.pendingInvalidations.size >= 512) {
      // Arrival hints can be coalesced away; they must not erase durable bodies
      // during a large directory burst. Revocations always take precedence.
      if (refreshOnly) return
      const hint = [...this.pendingInvalidations].find(([, { command }]) => 'refreshOnly' in command && command.refreshOnly)
      if (hint) this.pendingInvalidations.delete(hint[0])
      else {
        // Never serve potentially revoked data when revocations alone overflow.
        // A global projection reset cannot replace an authoritative membership denial.
        for (const [id, { command }] of this.pendingInvalidations) {
          if (command.kind !== 'deny-scope' && command.kind !== 'revalidate-access') this.pendingInvalidations.delete(id)
        }
        this.invalidateAll++; this.epoch++
      }
    }
    let command: TimelineCacheCommand
    if (denial) {
      command = denial.ticket !== undefined
        ? { kind: 'deny-scope', scope: denial.scope, ticket: denial.ticket, identity: { account: `${this.runtime.config.environment}:${denial.userId}`, sourceKey } }
        : { kind: 'revalidate-access', scope: denial.scope }
    } else if (retireWindow !== undefined) {
      if (retireWindow.generation !== undefined) this.noteRetiredGeneration(retireWindow.scope, retireWindow.generation)
      const existing = this.pendingInvalidations.get(key)?.command
      const existingTicket = existing?.kind === 'retire-windows' ? existing.ticket : undefined
      const mergedTicket = existingTicket !== undefined && retireWindow.ticket !== undefined
        ? Math.max(existingTicket, retireWindow.ticket)
        : retireWindow.ticket ?? existingTicket
      command = {
        kind: 'retire-windows',
        scope: retireWindow.scope,
        ...(mergedTicket === undefined ? {} : { ticket: mergedTicket }),
        ...(retireWindow.generation === undefined ? {} : { generation: retireWindow.generation }),
      }
    } else {
      command = { ...(known ? { kind: 'invalidate' as const, scope: known.scope } : { kind: 'invalidate-source' as const, sourceKey }),
        ...(timelineItemKey ? { timelineItemKey } : {}), terminal, ...(refreshOnly ? { refreshOnly: true } : {}) }
    }
    if (denial && (this.pendingInvalidations.get(key)?.order ?? 0) > denial.order) {
      await this.drainInvalidations()
      return
    }
    const queued = { command, ...(denial && command.kind === 'deny-scope' ? { order: denial.order, settle: denial.settle } : {}) }
    this.pendingInvalidations.set(key, queued)
    if (this.invalidateAll > 0 || this.isAuthoritativeCommand(command)) {
      this.syncPendingMutationsFile()
    }
    // A sessions delta can contain hundreds of sources. Coalesce duplicate hints
    // and drain sequentially instead of overflowing the shared Worker admission queue.
    await this.drainInvalidations()
    // Cover an unavailable worker immediately. A later retry can recognize a newer durable grant.
    if (this.pendingInvalidations.get(key) === queued) await queued.settle?.(true, true)
  }

  private async drainInvalidations(): Promise<void> {
    if (!this.invalidateAll && !this.retireAllPending && !this.pendingInvalidations.size) return
    this.invalidating ??= Promise.resolve().then(async () => {
      const notifications: Array<() => void | Promise<void>> = []
      try {
        while ((this.invalidateAll || this.retireAllPending || this.pendingInvalidations.size) && !this.disposed) {
          const cache = this.storage()
          if (!cache) return
          if (this.invalidateAll) {
            const invalidation = this.invalidateAll
            await this.callStorage(cache, { kind: 'invalidate-all' })
            if (this.invalidateAll === invalidation) {
              this.invalidateAll = 0
              this.retireAllPending = 0
              if (!this.disposed) this.syncPendingMutationsFile()
            }
            continue
          }
          if (this.retireAllPending) {
            const pendingAll = this.retireAllPending
            const snapshotRetirements = [...this.pendingInvalidations.entries()].filter(([, entry]) => entry.command.kind === 'retire-windows')
            await this.callStorage(cache, { kind: 'retire-all-windows' })
            if (this.retireAllPending === pendingAll) {
              this.retireAllPending = 0
              for (const [id, entry] of snapshotRetirements) {
                if (this.pendingInvalidations.get(id) === entry) this.pendingInvalidations.delete(id)
              }
              if (!this.disposed) this.syncPendingMutationsFile()
            }
            continue
          }
          const [id, queued] = this.pendingInvalidations.entries().next().value!
          const accepted = await this.callStorage(cache, queued.command)
          if (this.pendingInvalidations.get(id) === queued) {
            this.pendingInvalidations.delete(id)
            if (!this.disposed && (this.isAuthoritativeCommand(queued.command) || this.absorbedPendingPaths.size > 0)) {
              this.syncPendingMutationsFile()
            }
            if (queued.settle) notifications.push(() => queued.settle!(accepted !== false))
          }
        }
      } catch {
        // callStorage owns failure/replacement of the exact worker. Keep the pending backlog
        // fenced in memory and durable on disk until the single SQLite worker confirms commit.
        if (!this.disposed && (this.invalidateAll > 0 || this.retireAllPending > 0 || this.hasAuthoritativePendingInvalidations())) {
          this.syncPendingMutationsFile()
        }
      }
      finally {
        this.invalidating = undefined
        // A directory notification may read this same SQLite owner after the membership change.
        for (const notify of notifications) {
          const settled = notify()
          if (settled) await settled
        }
      }
    })
    await this.invalidating
  }

  async read(sourceRef: string, query: ArkmeUnifiedTimelineQuery = {}, signal?: AbortSignal, background = false, firstPaint = false, deferBotProfiles = false): Promise<ArkmeTimelinePage> {
    if (!query || typeof query !== 'object' || Array.isArray(query)) throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    const operation = (shared: AbortSignal) => this.readOwned(sourceRef, query,
      AbortSignal.any([shared, AbortSignal.timeout(Math.min(this.runtime.config.requestTimeoutMs ?? 30000, 30000))]), background, firstPaint, deferBotProfiles)
    // SQLite has its own bounded Worker admission and epoch/commit fences. It must
    // never wait behind an unrelated conversation's network/recovery deadline.
    return !query.cacheOnly && this.runtime.runCompositeOwnerRead
      ? await this.runtime.runCompositeOwnerRead('chat.timeline.window', { sourceRef, query, ...(firstPaint ? { firstPaint } : {}), ...(deferBotProfiles ? { deferBotProfiles } : {}) }, operation, signal,
        background || query.mode === 'refresh' ? 'background-read' : 'interactive-read')
      : await operation(signal ?? new AbortController().signal)
  }

  private async readOwned(sourceRef: string, query: ArkmeUnifiedTimelineQuery, signal: AbortSignal, background: boolean, firstPaint: boolean, deferBotProfiles: boolean): Promise<ArkmeTimelinePage> {
    if (!query || typeof query !== 'object') throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    const epoch = this.epoch
    const { session, source } = await measureConversationReadPhase('scope', async () => {
      const session = await this.runtime.requireSession()
      return { session, source: await this.source.openSourceRef(sourceRef, session.userId) }
    })
    signal?.throwIfAborted()
    if (this.disposed || this.epoch !== epoch) throw new ArkmePluginError('chat-timeline-stale', '账号状态已变化', false, 409)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('chat-timeline-source-invalid', '仅私聊和群聊支持统一时间线', false)
    const mode = query.mode ?? 'initial'
    if (!['initial', 'older', 'newer', 'around', 'refresh'].includes(mode)
      || query.cacheOnly !== undefined && typeof query.cacheOnly !== 'boolean'
      || query.anchorId !== undefined && (!query.cacheOnly || typeof query.anchorId !== 'string' || !query.anchorId || query.anchorId.length > 1024)
      || query.reconcile !== undefined && typeof query.reconcile !== 'boolean'
      || query.reconcile && (mode !== 'refresh' || query.cacheOnly || query.cursor !== undefined || !query.windowTokens?.length)
      || query.newerCursor !== undefined && (!query.reconcile || typeof query.newerCursor !== 'string' || !query.newerCursor || query.newerCursor.length > 32768)
      || query.limit !== undefined && (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100)
      || query.windowTokens !== undefined && (!Array.isArray(query.windowTokens) || query.windowTokens.length > 500
        || query.windowTokens.some(token => typeof token !== 'string' || !token || token.length > 32768))
      || query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor || query.cursor.length > 32768)
      || ['older', 'newer'].includes(mode) && !query.cursor
      || mode === 'refresh' && !query.cursor && !query.windowTokens?.length
      || (query.messageRef !== undefined || query.contextRef !== undefined) && !this.offlineContexts
      || query.systemRef !== undefined && (mode !== 'around' || typeof query.systemRef !== 'string' || !query.systemRef || query.systemRef.length > 32768 || query.contextRef !== undefined || query.messageRef !== undefined || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || query.messageRef !== undefined && (mode !== 'around' || typeof query.messageRef !== 'string' || !query.messageRef || query.messageRef.length > 32768 || query.contextRef !== undefined || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || query.contextRef !== undefined && (mode !== 'around' || typeof query.contextRef !== 'string' || !query.contextRef || query.contextRef.length > 32768 || query.itemUid !== undefined || query.recordOwnerUserId !== undefined)
      || mode === 'around' && !query.systemRef && !query.contextRef && !query.messageRef && (typeof query.itemUid !== 'string' || !query.itemUid.trim() || !recordOwnerId(query.recordOwnerUserId))) {
      throw new ArkmePluginError('chat-timeline-query-invalid', '时间线读取参数无效', false)
    }
    const key = await this.runtime.stateStore.uniqueCode()
    if (this.disposed || this.epoch !== epoch) throw new ArkmePluginError('chat-timeline-stale', '账号状态已变化', false, 409)
    const sourceItem = await this.source.sourceItem(source)
    const scope = JSON.stringify([this.runtime.config.environment, session.userId, source.ownerRef,...(source.groupDelegation?[sourceItem.sourceKey]:[])])
    const codec = new TimelineTokenCodec(key,scope)
    const sourceKey = sourceItem.sourceKey ?? sourceRef
    const state = this.knownSources.get(sourceKey) ?? { scope,...(source.groupDelegation?{canonical:await this.source.chatDirectorySourceKey(session.userId,source.ownerRef)}:{}), userId: session.userId, revision: 0, refreshRevision: 0, grantedAt: 0, deniedAt: 0 }
    this.knownSources.delete(sourceKey); this.knownSources.set(sourceKey, state)
    while (this.knownSources.size > 512) this.knownSources.delete(this.knownSources.keys().next().value!)
    const accessState = () => this.knownSources.get(sourceKey) ?? state
    const revision = state.revision
    const refreshRevision = state.refreshRevision
    const requestKey = createHmac('sha256', key).update('projection:7\0').update(JSON.stringify({ ...query, cacheOnly: undefined, anchorId: undefined })).digest('hex')
    const invalidating = this.invalidating
    if (invalidating) await new Promise<void>((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      invalidating.then(() => { signal.removeEventListener('abort', abort); resolve() }, error => {
        signal.removeEventListener('abort', abort); reject(error)
      })
      if (signal.aborted) abort()
    })
    const cache = await measureConversationReadPhase('storage-ready', () => this.readyStorage())
    const order = ++this.readOrder
    const assertCurrent = async () => {
      signal.throwIfAborted()
      const currentSession = await this.runtime.requireSession()
      if (this.disposed || this.epoch !== epoch || state.revision !== revision || Math.max(state.deniedAt, accessState().deniedAt) > order || currentSession.userId !== session.userId || currentSession.refreshToken !== session.refreshToken) throw new ArkmePluginError('chat-timeline-stale', '账号或会话状态已变化，请重试', true, 409)
      if(source.groupDelegation) await this.source.authorizeGroupDelegation(source,session,signal)
    }
    if (query.cacheOnly) {
      await measureConversationReadPhase('access', assertCurrent)
      const cacheMiss = () => new ArkmePluginError('chat-timeline-cache-miss', '没有已确认的本地时间线', false, 404)
      let bookmark: LocalWindowBookmark | undefined
      if (mode === 'older' && query.cursor) {
        try { bookmark = JSON.parse(codec.open(query.cursor, 'local-window')) as LocalWindowBookmark } catch { /* Single-source or remote cursor. */ }
      }
      let cached: ArkmeTimelinePage | undefined
      try { cached = cache ? await measureConversationReadPhase('projection', () => this.callStorage<ArkmeTimelinePage | undefined>(cache, { kind: 'read', scope, request: requestKey,
        ...(query.anchorId ? { anchorId: query.anchorId.replace(/^(message|moment|notice|external|world-public):/, '') } : {}),
        latest: Boolean(bookmark) || mode === 'initial' && !query.anchorId })) : undefined
        noteConversationRead('cache-result', !cache ? 'storage-unavailable' : !cached ? 'window-missing' : cached.cache?.stale ? 'window-stale' : 'window-found')
      } catch { noteConversationRead('cache-result', 'storage-error') }
      // Window coverage and synced bodies have independent commit clocks. An old
      // latest window must not hide a newer, already durable local message tail.
      const latestLocal = mode === 'initial' && !query.anchorId && !query.cursor
      const retiredMessages = cached?.unified?.sources.some(source => source.source === 'messages' && source.status === 'not_applicable')
      if (bookmark && (!cached?.unified?.events.length || cached.cache?.revision !== bookmark.windowRevision || retiredMessages)) throw cacheMiss()
      if (!cached || (latestLocal || bookmark) && !retiredMessages) {
        if (!['initial', 'around', 'older'].includes(mode)) throw cacheMiss()
        const anchor = query.anchorId ?? (mode === 'around' ? query.itemUid : undefined)
        let before: number | undefined
        let displayBefore: true | false | ChatSyncDisplayEdge | undefined = bookmark?.bodyBefore ?? (latestLocal || anchor ? true : undefined)
        if (query.cursor && !bookmark) {
          try {
            const value = codec.open(query.cursor, 'local-message')
            if (value.startsWith('[')) displayBefore = JSON.parse(value) as ChatSyncDisplayEdge
            else before = Number(value) // Previously issued sequence cursor.
          } catch { throw cacheMiss() } // A missing remote window must not become a local tail.
        }
        if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) throw invalid()
        const windowRevision = (bookmark || latestLocal) && cached?.unified?.events.length ? cached.cache?.revision : undefined
        const local = displayBefore === false ? undefined : await measureConversationReadPhase('message-bodies', () => this.sync<ChatSyncLocalPage | undefined>({
          action: 'read', scope, limit: query.limit ?? 40, ...(anchor === undefined ? {} : { anchorId: anchor.replace(/^(message|moment|notice|external|world-public):/, '') }),
          ...(before ? { before } : {}), ...(displayBefore ? { displayBefore } : {}), ...(windowRevision === undefined ? {} : { excludeWindowRevision: windowRevision }),
        })).catch(error => { if (bookmark) throw error; return undefined })
        if (windowRevision !== undefined && cached?.unified && (bookmark || local?.events.length)) {
          cached = mergeLocalTimelinePage(cached, local, query.limit ?? 40,
            bookmark ?? { windowRevision, bodyBefore: true },
            next => codec.seal(JSON.stringify(next), 'local-window'))
        } else if (local?.events.length) {
          const oldest = local.events[0]!
          const edge = displayBefore ? JSON.stringify([oldest.occurredAtMillis, oldest.orderTie, oldest.eventId]) : String(local.before)
          const cursor = local.before !== undefined ? codec.seal(edge, 'local-message') : undefined
          cached = { source: sourceItem, items: local.events.flatMap(e => e.kind === 'message' ? [e.item] : []),
            cache: { origin: 'local', persistence: 'committed', revision: local.revision, stale: true },
            unified: { protocolVersion: 2, events: local.events, sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'gap', itemCount: source === 'messages' ? local.events.length : 0 })),
              complete: false, windowTokens: [], olderHasMore: Boolean(cursor), newerHasMore: false, hasMore: Boolean(cursor), ...(cursor ? { olderCursor: cursor, nextCursor: cursor } : {}) },
            hasMore: Boolean(cursor), ...(cursor ? { nextCursor: { unified: { mode: 'older', cacheOnly: true, cursor } } } : {}) }
        }
      }
      if (!cached) throw new ArkmePluginError('chat-timeline-cache-miss', '没有已确认的本地时间线', false, 404)
      await measureConversationReadPhase('access', assertCurrent)
      return { ...cached, source: sourceItem, ...(cached.cache ? { cache: { ...cached.cache,
        stale: cached.cache.stale === true || state.refreshRevision !== refreshRevision } } : {}) }
    }
    const durable = mode !== 'refresh' || query.reconcile === true
    // Reserve before the remote read so a later removal can fence this result.
    // The worker acknowledgement can arrive while the network read is running.
    const confirmsAccess = mode === 'initial' || mode === 'refresh'
    const ticketSource = cache ?? this.storage()
    const ticketBox: PendingTicketBox = { settled: false, value: undefined }
    const ticketPromise = ticketSource && (durable || confirmsAccess)
      ? this.callStorage<number>(ticketSource, { kind: 'reserve' })
        .then(value => { ticketBox.settled = true; ticketBox.value = value; return value })
        .catch(() => { ticketBox.settled = true; ticketBox.value = undefined; return undefined })
      : undefined
    if (!ticketPromise) ticketBox.settled = true
    await assertCurrent()
    // A continuation belongs to the wire protocol and window generation that issued it.
    // Published v2 tokens contained the upstream string directly; legacy v3 tokens used a 3-tuple.
    const open = (token: string, purpose: string): { protocol: WireProtocol; token: string; generation?: string } => {
      const value = codec.open(token, purpose)
      let parsed: unknown
      try { parsed = JSON.parse(value) } catch { /* Opaque published v2 token. */ }
      if (Array.isArray(parsed) && parsed[0] === 'wire') {
        if ((parsed.length !== 3 && parsed.length !== 4)
          || ![2, 3].includes(parsed[1])
          || typeof parsed[2] !== 'string' || !parsed[2]
          || (parsed.length === 4 && (typeof parsed[3] !== 'string' || !parsed[3] || parsed[3].length > 64))) {
          throw invalid()
        }
        return { protocol: parsed[1] as WireProtocol, token: parsed[2], ...(parsed.length === 4 ? { generation: parsed[3] as string } : {}) }
      }
      return { protocol: source.groupDelegation ? 3 : 2, token: value }
    }
    let windowGeneration: string
    let retirementGeneration: string | undefined
    if (mode === 'initial' || mode === 'around') {
      windowGeneration = randomBytes(9).toString('base64url')
      retirementGeneration = undefined
    } else {
      const openedInputs = [
        ...(query.cursor ? [open(query.cursor, mode)] : []),
        ...(query.windowTokens?.map(token => open(token, 'window')) ?? []),
        ...(query.reconcile && query.newerCursor ? [open(query.newerCursor, 'newer')] : []),
      ]
      const generations = new Set(openedInputs.map(entry => entry.generation ?? ''))
      if (generations.size > 1) throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
      windowGeneration = [...generations][0] ?? ''
      retirementGeneration = windowGeneration
    }
    let joinProfileTimedOut = false
    const readPage = async (pageQuery: ArkmeUnifiedTimelineQuery): Promise<ArkmeTimelinePage> => {
    const mode = pageQuery.mode ?? 'initial'
    const cursor = pageQuery.cursor ? open(pageQuery.cursor, mode) : undefined
    const windows = pageQuery.windowTokens?.map(token => open(token, 'window'))
    const protocols = new Set([...(cursor ? [cursor.protocol] : []), ...(windows?.map(w => w.protocol) ?? [])])
    const pageGenerations = new Set([...(cursor ? [cursor.generation ?? ''] : []), ...(windows?.map(w => w.generation ?? '') ?? [])])
    if (protocols.size > 1 || source.groupDelegation && protocols.has(2)
      || pageGenerations.size > 1
      || pageGenerations.size === 1 && !pageGenerations.has(windowGeneration)) {
      throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
    }
    let protocol: WireProtocol = cursor?.protocol ?? windows?.[0]?.protocol ?? 3
    const body = { chat_session_uid: source.ownerRef, mode, limit: pageQuery.limit ?? 40,
      ...(cursor ? { cursor: cursor.token } : {}),
      ...(windows ? { window_tokens: windows.map(w => w.token) } : {}),
      ...(mode === 'around' && pageQuery.systemRef ? systemTimelineAnchorCodec(key, this.runtime.config.environment, session.userId, source.ownerRef, source.groupDelegation ? sourceItem.sourceKey : undefined).open(pageQuery.systemRef) : {}),
      ...(mode === 'around' && pageQuery.contextRef ? { anchor_source: 'offline_context', anchor_id: await this.offlineContexts?.timelineAnchor(pageQuery.contextRef, source.ownerRef) } : {}),
      ...(mode === 'around' && pageQuery.messageRef ? await this.offlineContexts?.messageAnchor(pageQuery.messageRef, source.ownerRef) : {}),
      ...(mode === 'around' && !pageQuery.systemRef && !pageQuery.contextRef && !pageQuery.messageRef ? { record_uid: pageQuery.itemUid, record_owner_user_id: recordOwnerId(pageQuery.recordOwnerUserId) } : {}) }
    const post = () => measureConversationReadPhase('upstream', () => this.runtime.authenticatedChatPost(route(protocol),
      protocol === 3 && !source.groupDelegation ? { ...body, recall_policy_cards: true } : body, session, signal, {
      ...(source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {}),
      ...(protocol === 3 ? { extraHeaders: { 'X-Jotmo-Team-Membership-Version': '2' } } : {}),
      chatMessageActionsV2: true,
      lane: background || mode === 'refresh' ? 'background-read' : 'interactive-read',
      key: `unified-timeline:v${protocol}:${JSON.stringify(body)}`, cancelWhenUnobserved: true,
    }))
    let raw: unknown
    try {
      try { raw = await post() }
      catch (error) {
        if (source.groupDelegation || protocols.size || !['initial', 'around'].includes(mode) || !isBackendRouteUnavailable(error)) throw error
        protocol = 2
        raw = await post()
      }
    } catch (error) {
      // The chat membership gate is authoritative on every conversation-scoped timeline read
      // (initial/refresh/older/newer and reconcile sub-requests). Only an `around` lookup can
      // return 2001 for an individual missing target, so only `around` is exempt from scope denial.
      if (error instanceof ArkmePluginError && mode !== 'around'
        && ['arkme-code-1004', 'arkme-code-2001'].includes(error.code)) {
        const denialMutation: InFlightTimelineMutation = {
          kind: 'deny-scope',
          scope,
          sourceKey,
          identity: { account: `${this.runtime.config.environment}:${session.userId}`, sourceKey },
          order,
          ticketBox,
          ticketPromise,
        }
        if (this.disposed && this.disposedAtEpoch === epoch && accessState().grantedAt < order) {
          this.persistLateMutationAfterDispose(denialMutation)
        }
        const pendingDenial: InFlightTimelineMutation | undefined = !this.disposed && this.epoch === epoch && accessState().grantedAt < order
          ? denialMutation
          : undefined
        if (pendingDenial) {
          this.inFlightMutations.add(pendingDenial)
          this.syncPendingMutationsFile()
        }
        try {
          const current = await this.runtime.requireSession().catch(() => undefined)
          if (!this.disposed && !signal.aborted && this.epoch === epoch && accessState().grantedAt < order
            && current?.userId === session.userId && current?.refreshToken === session.refreshToken) {
            const ticket = await ticketPromise
            if (!this.disposed && !signal.aborted && this.epoch === epoch && accessState().grantedAt < order) {
              if (pendingDenial) this.inFlightMutations.delete(pendingDenial)
              let provisional = false
              await this.queueInvalidation(sourceKey, undefined, true, false, { scope, ticket, order, userId: session.userId, settle: (accepted, pending) => {
                const active = accessState()
                if (this.disposed || this.epoch !== epoch || Math.max(active.grantedAt, active.deniedAt) > order) return
                if (accepted) {
                  state.deniedAt = active.deniedAt = order
                  const notify = !provisional
                  provisional = pending === true
                  if (notify) return this.onTimelineAccess?.(session.userId, sourceKey, 'restricted')
                } else if (provisional) {
                  state.deniedAt = active.deniedAt = 0
                  return this.onTimelineAccess?.(session.userId, sourceKey, 'accessible')
                }
              } })
            }
          }
        } finally {
          if (pendingDenial && this.inFlightMutations.delete(pendingDenial) && !this.disposed) {
            this.syncPendingMutationsFile()
          }
        }
      }
      if (error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-2002'
        && objectValue(error.responseData).reason === 'chat_timeline_window_invalid') {
        const retirementMutation: InFlightTimelineMutation = {
          kind: 'retire-windows',
          scope,
          ...(retirementGeneration === undefined ? {} : { generation: retirementGeneration }),
          ticketBox,
          ticketPromise,
        }
        if (this.disposed && this.disposedAtEpoch === epoch) {
          this.persistLateMutationAfterDispose(retirementMutation)
        }
        const pendingRetirement: InFlightTimelineMutation | undefined = !this.disposed && this.epoch === epoch
          ? retirementMutation
          : undefined
        if (pendingRetirement) {
          this.inFlightMutations.add(pendingRetirement)
          this.syncPendingMutationsFile()
        }
        try {
          const current = await this.runtime.requireSession().catch(() => undefined)
          if (!this.disposed && this.epoch === epoch
            && current?.userId === session.userId && current?.refreshToken === session.refreshToken) {
            const ticket = await ticketPromise
            if (!this.disposed && this.epoch === epoch) {
              if (pendingRetirement) this.inFlightMutations.delete(pendingRetirement)
              await this.queueInvalidation(sourceKey, undefined, false, false, undefined, {
                scope,
                ticket,
                ...(retirementGeneration === undefined ? {} : { generation: retirementGeneration }),
              })
            }
          }
        } finally {
          if (pendingRetirement && this.inFlightMutations.delete(pendingRetirement) && !this.disposed) {
            this.syncPendingMutationsFile()
          }
        }
        throw new ArkmePluginError('chat-timeline-window-invalid', '当前时间线窗口需要重新加载', false, 409)
      }
      throw error
    }
    const seal = (value: string, purpose: string) => codec.seal(JSON.stringify(windowGeneration ? ['wire', protocol, value, windowGeneration] : ['wire', protocol, value]), purpose)
    const { data, sources, events } = parseUnifiedTimelineResponse(raw, source.ownerRef, protocol)
    // Only missing/protected and recall are access verdicts; incomplete reads cannot replace a committed window.
    if (events.some(event => {
      if (event.source === 'messages' && event.kind === 'message_recalled') return false
      const status = objectValue(objectValue(event.payload).record).status
      return event.content_status === 'unavailable' && (status === 3 || event.source === 'messages' && status !== 2 && status !== 4)
        || event.source === 'messages' && event.kind === 'message' && status === 3
    })) {
      throw new ArkmePluginError('chat-timeline-content-pending', '消息加载失败，请重试', true, 503)
    }
    const eventId = (value: string) => chatTimelineEventId(key, session.userId, this.runtime.config.environment, source.ownerRef, value)
    const native = events.filter(event => event.source === 'messages' && event.kind !== 'message_recalled' && event.content_status === 'available')
    const groups = events.filter(event => event.source === 'interwoven' && event.content_status === 'available')
    const joins = events.filter(event => event.source === 'group_metadata' && event.kind === 'member_join' && event.content_status === 'available')
    const deferHumanAvatars = !source.groupDelegation && (firstPaint && (mode === 'initial' || mode === 'around') || mode === 'newer' || mode === 'older')
    const [messages, moments, joinPresentations] = await measureConversationReadPhase('network-projection', () => Promise.all([
      this.chat.projectChatTimelineItems(native.map(event => event.payload), source, session, signal,
        deferBotProfiles && !source.groupDelegation
          ? { deferBotProfiles: true, deferHumanAvatars }
          : deferHumanAvatars ? { deferHumanAvatars: true } : undefined),
      groups.length ? this.interwoven.projectUnifiedGroups({ groups: groups.map(e => e.payload), prepared_at: data.prepared_at }, source, session, 0, signal).then(page => page.moments) : [],
      joins.length ? this.chat.projectUnifiedMemberJoins(
        joins.map(event => ({ ...objectValue(event.payload), join_at: event.occurred_at })),
        source, session, signal,
        mode === 'newer' && !query.reconcile ? 30 : 400,
        () => { joinProfileTimedOut = true },
      ) : [],
    ]))
    const messageByRelation = new Map(messages.map(item => [item.timelineItemKey, item]))
    const momentById = new Map(moments.map(moment => [moment.momentId, moment]))
    const joinByEvent = new Map(joins.map((event, index) => [event.event_id, joinPresentations[index]!]))
    const systemAnchor = systemTimelineAnchorCodec(key, this.runtime.config.environment, session.userId,
      source.ownerRef, source.groupDelegation ? sourceItem.sourceKey : undefined)
    const recallScope = { kind: source.kind as 'private_chat' | 'group_chat', uid: source.ownerRef }
    const recallCodec = !source.groupDelegation ? recallChatCodec(key, this.runtime.config.environment, session.userId, source.ownerRef) : undefined
    const projected: ArkmeUnifiedTimelineEvent[] = []
    for (const event of events) {
      signal?.throwIfAborted()
      const payload = objectValue(event.payload)
      const recallRelation = event.source === 'messages' && event.kind === 'message_recalled' ? stringValue(payload.rel_uid) : ''
      // A recall and its original message occupy the same row identity.
      const id = recallRelation ? `message:${source.ownerRef}:${recallRelation}` : String(event.event_id)
      const order = { eventId: eventId(id), source: event.source as ArkmeTimelineSourceStatus['source'],
        occurredAtMillis: Number(event.occurred_at), orderTie: String(event.order_tie),
        contentStatus: event.content_status as 'available' | 'unavailable', windowToken: seal(String(data.window_token), 'window'),
        ...(event.content_status === 'available' && id.length <= 1024 && isSystemTimelineAnchorSource(String(event.source))
          ? { systemRef: systemAnchor.seal(event.source, id) } : {}) }
      if (event.source === 'offline_context') {
        if (!this.offlineContexts || !stringValue(payload.association_id) || !Number.isSafeInteger(payload.revision) || Number(payload.revision) < 1) throw invalid()
        projected.push({ ...order, kind: 'offline-context',
          entryRef: await this.offlineContexts.timelineReference(String(payload.association_id), source.ownerRef, source.kind as 'private_chat' | 'group_chat', source.displayName),
          revision: String(payload.revision), title: stringValue(payload.title), summary: stringValue(payload.summary) })
      } else if (event.source === 'messages' && event.kind === 'message_recalled') {
        const recallSender = source.kind === 'group_chat' && recordOwnerId(payload.sender_user_id)
          ? await this.chat.projectChatRecallSender(payload, source, session, key) : undefined
        const own = payload.own === true
        const timelineItemKey = recallRelation ? await this.source.chatTimelineItemKey(session.userId, source.ownerRef, recallRelation, key) : undefined
        const snapshotRef = own && payload.can_view_snapshot === true && recallRelation && recallCodec
          && String(recordOwnerId(payload.sender_user_id)) === String(session.userId) ? recallCodec.seal(recallRelation, 'snapshot') : undefined
        projected.push({ ...order, kind: 'notice',
          recall: { own, ...(timelineItemKey ? { timelineItemKey } : {}), ...(snapshotRef ? { snapshotRef } : {}) },
          text: payload.own === true ? '你撤回了一条消息' : recallSender ? `${recallSender.senderName}撤回了一条消息` : '对方撤回了一条消息',
          ...(recallSender ? { recallSender } : {}) })
      } else if (event.source === 'group_metadata' && event.kind === 'recall_policy') {
        if (recallCodec) projected.push({ ...order, kind: 'notice', text: '',
          recallPolicy: recallPolicyEvent(payload, recallScope, session.userId, recallCodec) })
      } else if (order.contentStatus === 'unavailable') {
        const relation = objectValue(payload.relation)
        const uid = stringValue(relation.record_uid)
        const status = objectValue(payload.record).status
        if (event.source !== 'messages' && status !== 2 && status !== 4) {
          sources.find(source => source.source === event.source)!.status = 'gap'
          projected.push({ ...order, kind: 'notice', text: '关联内容加载失败', retryable: true })
          continue
        }
        const protectedContent = status === 4
        const text = event.source === 'messages'
          ? protectedContent ? '此消息受隐私保护' : '原消息未找到'
          : protectedContent ? '关联内容受隐私保护' : '关联内容未找到'
        if (event.source === 'messages' && uid) {
          projected.push({ ...order, kind: 'message', item: {
            itemUid: uid, timelineEventId: order.eventId,
            timelineItemKey: await this.source.chatTimelineItemKey(session.userId, source.ownerRef, stringValue(relation.rel_uid), key),
            senderName: '', isMe: false, sendAtMillis: order.occurredAtMillis, title: '', textContent: text,
            status: 0, quickNoteDetailsSupported: false,
            ...(Number.isSafeInteger(relation.seq) ? { sequence: Number(relation.seq) } : {}),
          } })
        } else projected.push({ ...order, kind: 'notice', text, hidden: true })
      } else if (event.source === 'messages') {
        const relation = objectValue(payload.relation)
        const item = messageByRelation.get(await this.source.chatTimelineItemKey(session.userId, source.ownerRef, stringValue(relation.rel_uid), key))
        if (!item) throw invalid()
        const owner = recordOwnerId(relation.record_owner_user_id)
        const offlineContextMessageRef = owner && this.offlineContexts
          ? await this.offlineContexts.messageReference(source.ownerRef, stringValue(relation.rel_uid), item.itemUid, owner) : undefined
        projected.push({ ...order, kind: 'message', item: { ...item, timelineEventId: order.eventId, sendAtMillis: order.occurredAtMillis,
          ...(data.message_actions_v2 === true ? { messageActionsV2: true } : {}),
          ...(owner ? { recordOwnerUserId: owner } : {}),
          ...(offlineContextMessageRef ? { offlineContextMessageRef } : {}) } })
      } else if (event.source === 'interwoven') {
        const preview = Array.isArray(payload.group_preview_items) ? objectValue(payload.group_preview_items[0]) : {}
        const moment = momentById.get(await this.interwoven.interwovenStableMomentId(stringValue(preview.moment_id)))
        if (!moment) throw invalid()
        projected.push({ ...order, kind: 'moment', item: moment })
      } else if (event.source === 'member_left') {
        const id = stringValue(payload.event_id)
        if (!id || payload.chat_session_uid !== source.ownerRef || payload.event_type !== 'left') throw invalid()
        projected.push({ ...order, kind: 'member-event', item: { eventId: id, type: 'left', occurredAtMillis: order.occurredAtMillis,
          displayName: stringValue(payload.display_name_snapshot) || '群成员' } })
      } else if (event.source === 'group_metadata') {
        const join = joinByEvent.get(event.event_id)
        if (join) { projected.push({ ...order, kind: 'member-join', item: join }); continue }
        projected.push({ ...order, kind: 'notice', text: event.kind === 'group_invite' ? '群聊已创建'
          : '群成员加入了群聊' })
      } else if(event.source==='team_membership') {
        if(payload.chat_session_uid!==source.ownerRef)throw invalid()
        const kind=String(payload.kind??'')
        const teamName=stringValue(payload.team_name).trim()
        const actorName=stringValue(payload.actor_display_name).trim()
        const labels:Record<string,string>={joined:'加入了群聊',left:'退出了群聊',removed:'已被移出群聊'}
        if(kind==='owner_transferred_to_team') {
          projected.push({...order,kind:'notice',text:`群主已变更为「${teamName||'即我团队'}」团队`})
        } else if(kind==='owner_transferred_to_user') {
          const teamLabel=teamName?`「${teamName}」团队`:'原团队'
          projected.push({...order,kind:'notice',text:actorName?`群主已由${teamLabel}变更为 ${actorName}`:`群主已由${teamLabel}变更为个人群主`})
        } else if(labels[kind]) {
          if(!teamName)continue
          projected.push({...order,kind:'notice',text:`${teamName}团队${labels[kind]}`})
        } else {
          // Forward-compatible: silently ignore unrecognized future team_membership event kinds.
          continue
        }
      } else if (event.source === 'ai_polish') {
        const actor = stringValue(payload.actor_display_name_snapshot)
        const rule = stringValue(payload.rule_name) || stringValue(payload.rule_text)
        projected.push({ ...order, kind: 'notice', text: `${actor}${payload.notice_kind === 1 ? '开启了' : '修改了'} AI 润色：${rule}` })
      } else if (event.source === 'world_public') {
        const recordUid = stringValue(payload.record_uid)
        if (!recordUid) throw invalid()
        const worldCodec = new TimelineTokenCodec(key, JSON.stringify([this.runtime.config.environment, session.userId]))
        projected.push({ ...order, kind: 'world-public', recordRef: worldCodec.seal(recordUid, 'world-record'),
          authorName: stringValue(payload.nick_name) || source.displayName || '对方' })
      } else {
        projected.push({ ...order, kind: 'external', title: event.source === 'world_public' ? '公开快记' : '微信导入',
          text: (stringValue(payload.text_content) || stringValue(payload.content) || stringValue(payload.headline)).slice(0, 20000) })
      }
    }
    signal?.throwIfAborted()
    const unified: ArkmeUnifiedTimelineWindow = { protocolVersion: 2,
      ...(data.recall_policy_v1 === true && recallCodec ? { recallPolicyV1: true } : {}), events: projected.sort(compareUnifiedTimelineEvents), sources,
      complete: data.complete === true && sources.every(source => source.status !== 'gap'), windowTokens: [seal(String(data.window_token), 'window')],
      ...(stringValue(data.older_cursor) ? { olderCursor: seal(String(data.older_cursor), 'older') } : {}),
      ...(stringValue(data.newer_cursor) ? { newerCursor: seal(String(data.newer_cursor), 'newer') } : {}),
      ...(stringValue(data.next_cursor) ? { nextCursor: seal(String(data.next_cursor), mode === 'initial' || mode === 'around' ? 'older' : mode) } : {}),
      olderHasMore: data.older_has_more as boolean, newerHasMore: data.newer_has_more as boolean, hasMore: data.has_more as boolean }
    const result: ArkmeTimelinePage = { source: await this.source.sourceItem(source), items: projected.flatMap(event => event.kind === 'message' ? [event.item] : []),
      unified, hasMore: unified.hasMore, ...(unified.nextCursor ? { nextCursor: { unified: { mode: mode === 'initial' || mode === 'around' ? 'older' : mode, cursor: unified.nextCursor } } } : {}) }
    signal?.throwIfAborted()
    if (this.disposed || this.epoch !== epoch || (await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-timeline-stale', '账号或会话状态已变化', false, 409)
    return result
    }
    let result = query.reconcile ? await reconcileUnifiedTimeline(query, readPage, signal) : await readPage(query)
    const ticket = await ticketPromise
    await assertCurrent()
    if (this.isWindowGenerationRetired(scope, windowGeneration)) {
      throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
    }
    const persistPage = durable && !joinProfileTimedOut
    let committed = false, restored = false
    if (persistPage && cache && ticket !== undefined) {
      let persisted: ArkmeTimelinePage | { restoredAccess: true; page: ArkmeTimelinePage | undefined } | false | undefined
      try { persisted = await measureConversationReadPhase('cache-commit', () => this.callStorage<typeof persisted>(cache, { kind: 'write', scope, request: requestKey, page: result, readBack: true,
        options: { ticket, confirmAccess: confirmsAccess, latest: (mode === 'initial' || query.reconcile === true && !!query.newerCursor) && !result.unified!.newerHasMore,
          generation: windowGeneration,
          ...(query.reconcile ? { refreshTokens: query.windowTokens! } : {}) } })) } catch { /* The previous committed window survives. */ }
      if (persisted === false) throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
      if (persisted && 'restoredAccess' in persisted) {
        restored = true
        persisted = persisted.page
      }
      if (persisted) {
        committed = true
        result = persisted
      }
    }
    await assertCurrent()
    if (confirmsAccess) {
      if (!committed && cache && ticket !== undefined) {
        const accepted = await this.callStorage<boolean | 'restored'>(cache, { kind: 'confirm-access', scope, ticket }).catch(() => undefined)
        restored ||= accepted === 'restored'
        if (accepted === false) throw new ArkmePluginError('chat-timeline-stale', '会话已有更新，请重试', true, 409)
        await assertCurrent()
      }
      state.grantedAt = accessState().grantedAt = Math.max(order, accessState().grantedAt)
      const settled = restored ? this.onTimelineAccess?.(session.userId, sourceKey, 'accessible', true)
        : this.onTimelineAccess?.(session.userId, sourceKey, 'accessible')
      if (settled) await settled
    }
    return { ...result, cache: { origin: 'network', persistence: !persistPage ? 'deferred' : committed ? 'committed' : 'unavailable',
      ...(committed ? { revision: result.cache?.revision ?? ticket! } : {}),
      stale: joinProfileTimedOut || state.refreshRevision !== refreshRevision || result.cache?.stale === true || !result.unified!.complete,
      ...(joinProfileTimedOut ? { memberProfilesPending: true } : {}) } }
  }
}
