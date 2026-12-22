// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import { AsyncResource } from 'node:async_hooks'
import { conversationReadTracing, recordConversationReadPhase } from './conversation-read-diagnostics.js'
import { Worker } from 'node:worker_threads'
import type { ArkmeTimelinePage } from './types.js'
import type { TimelineCacheCommit } from './unified-timeline-cache.js'
import type { ChatSyncCommand, ChatSyncDisplayEdge, ChatSyncLocalPage } from './chat-message-sync.js'

export interface TimelineReadLocalSyncQuery {
  limit: number
  anchorId?: string
  before?: number
  displayBefore?: true | ChatSyncDisplayEdge
  latestLocal?: boolean
  bookmarkRevision?: number
}

export interface TimelineReadLocalResult {
  cached?: ArkmeTimelinePage
  local?: ChatSyncLocalPage
  syncError?: string
}

export type TimelineCacheCommand = { kind: 'reserve' | 'close' | 'invalidate-all' }
  | { kind: 'sync'; command: ChatSyncCommand }
  | { kind: 'read'; scope: string; request: string; anchorId?: string; latest?: boolean }
  | { kind: 'read-local'; scope: string; request: string; anchorId?: string; latest?: boolean; sync?: TimelineReadLocalSyncQuery }
  | { kind: 'refresh-hints'; items: ReadonlyArray<{ scope?: string; sourceKey?: string }> }
  | { kind: 'write'; scope: string; request: string; page: ArkmeTimelinePage; options: TimelineCacheCommit; readBack?: true }
  | { kind: 'deny-scope'; scope: string; ticket?: number; identity?: { account: string; sourceKey: string } }
  | { kind: 'retire-windows'; scope: string; ticket?: number; generation?: string }
  | { kind: 'confirm-access'; scope: string; ticket: number }
  | { kind: 'invalidate'; scope: string; timelineItemKey?: string; terminal?: boolean; refreshOnly?: boolean }
  | { kind: 'invalidate-source'; sourceKey: string; timelineItemKey?: string; terminal?: boolean; refreshOnly?: boolean }
export interface TimelineCachePort {
  /** False distinguishes a healthy worker's admission rejection from a dead worker. */
  readonly isClosed?: boolean
  readonly supportsCombinedLocalRead?: boolean
  readonly supportsBatchRefreshHints?: boolean
  call<T>(command: TimelineCacheCommand): Promise<T>
  close(): void
}
const unavailable = () => new Error('Timeline storage unavailable')
const MAX_PENDING_COMMANDS = 32
const BACKGROUND_SYNC_ADMISSION_CAP = 24

function isPureReadCommand(command: TimelineCacheCommand): boolean {
  if (command.kind === 'read' || command.kind === 'read-local') return true
  return command.kind === 'sync'
    && (command.command.action === 'read' || command.command.action === 'restricted-sources' || command.command.action === 'directory-access')
}

function isBackgroundSyncWrite(command: TimelineCacheCommand): boolean {
  return command.kind === 'sync'
    && command.command.action !== 'read'
    && command.command.action !== 'restricted-sources'
    && command.command.action !== 'directory-access'
}

function isReadBarrierCommand(command: TimelineCacheCommand): boolean {
  return !isBackgroundSyncWrite(command) && command.kind !== 'refresh-hints'
}

function commandBytes(command: TimelineCacheCommand): number {
  if (command.kind === 'refresh-hints') {
    const bytes = 4096 + command.items.length * 160
    if (bytes > 8 * 1024 * 1024) throw unavailable()
    return bytes
  }
  if (command.kind !== 'write' && command.kind !== 'sync') return 4096
  if (command.kind === 'sync' && command.command.action === 'restricted-sources') {
    // One compact array of stable source keys; a 40k-row directory does not send timeline payloads.
    let bytes = 4096
    for (const key of command.command.sourceKeys) {
      bytes += Buffer.byteLength(key) + 32
      if (bytes > 8 * 1024 * 1024) throw unavailable()
    }
    return bytes
  }
  // Count before structuredClone admission without allocating another full JSON copy.
  const queue: unknown[] = [command]
  const seen = new Set<object>()
  let bytes = 0
  for (let index = 0; index < queue.length; index++) {
    const value = queue[index]
    if (typeof value === 'string') bytes += value.length * 3 + 8
    else if (value && typeof value === 'object' && !seen.has(value)) {
      seen.add(value); bytes += 32
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue
        bytes += key.length * 3 + 8; queue.push((value as Record<string, unknown>)[key])
        if (bytes > 8 * 1024 * 1024 || queue.length > 100000) throw unavailable()
      }
    } else bytes += 8
    if (bytes > 8 * 1024 * 1024 || queue.length > 100000) throw unavailable()
  }
  return bytes
}

/** One bounded worker per Host. SQL, JSON, cleanup and checkpoints never execute on the Host event loop. */
export class TimelineCacheWorker implements TimelineCachePort {
  readonly supportsCombinedLocalRead = true
  readonly supportsBatchRefreshHints = true
  private readonly worker: Worker
  private readonly pending = new Map<number, {
    command: TimelineCacheCommand
    sent?: number
    dispatched: boolean
    resolve(value: unknown): void
    reject(reason: Error): void
    timer: ReturnType<typeof setTimeout>
    bytes: number
    recordTiming?: (queue: number, sqlite: number) => void
  }>()
  private readonly readQueue: number[] = []
  private readonly writeQueue: number[] = []
  private inFlight = 0
  private queuedBytes = 0
  private nextId = 0
  private closed = false
  get isClosed(): boolean { return this.closed }
  private initialized = false
  private readonly startupTimer: ReturnType<typeof setTimeout>
  constructor(directory: string, workerUrl = new URL('./timeline-cache-worker.js', import.meta.url)) {
    this.worker = new Worker(workerUrl, { workerData: { directory } })
    this.worker.unref()
    this.startupTimer = setTimeout(() => { this.fail(); void this.worker.terminate() }, 30000)
    this.startupTimer.unref?.()
    this.worker.on('message', (reply: { ready?: boolean; id: number; value?: unknown; failed?: boolean; code?: string; queue?: number; sqlite?: number }) => {
      this.initialized = true; clearTimeout(this.startupTimer)
      if (reply.ready) return
      this.inFlight = Math.max(0, this.inFlight - 1)
      const request = this.pending.get(reply.id)
      if (!request) { this.pump(); return }
      this.pending.delete(reply.id); clearTimeout(request.timer)
      this.queuedBytes -= request.bytes
      if (reply.queue !== undefined && reply.sqlite !== undefined) request.recordTiming?.(reply.queue, reply.sqlite)
      if (reply.failed) request.reject(reply.code ? new Error(reply.code) : unavailable()); else request.resolve(reply.value)
      this.pump()
      if (!this.pending.size) this.worker.unref()
    })
    this.worker.on('error', () => this.fail())
    this.worker.on('exit', () => this.fail())
  }
  private nextQueuedId(): number | undefined {
    while (this.readQueue.length && !this.pending.has(this.readQueue[0]!)) this.readQueue.shift()
    while (this.writeQueue.length && !this.pending.has(this.writeQueue[0]!)) this.writeQueue.shift()
    if (!this.readQueue.length) return this.writeQueue.shift()
    if (!this.writeQueue.length) return this.readQueue.shift()
    const nextReadId = this.readQueue[0]!
    // Foreground local reads jump ahead of queued background P2.2 sync writes and refresh-only
    // hints, but never overtake any earlier security/structural barrier or foreground write.
    for (const writeId of this.writeQueue) {
      if (writeId > nextReadId) break
      const entry = this.pending.get(writeId)
      if (entry && isReadBarrierCommand(entry.command)) return this.writeQueue.shift()
    }
    return this.readQueue.shift()
  }
  private pump(): void {
    while (this.inFlight < 1) {
      const id = this.nextQueuedId()
      if (id === undefined) return
      const entry = this.pending.get(id)
      if (!entry) continue
      entry.dispatched = true
      this.inFlight++
      try {
        this.worker.postMessage({ id, command: entry.command, sent: entry.sent })
      } catch {
        this.fail(); void this.worker.terminate()
        return
      }
    }
  }
  call<T>(command: TimelineCacheCommand): Promise<T> {
    if (this.closed || this.pending.size >= MAX_PENDING_COMMANDS) return Promise.reject(unavailable())
    if (isBackgroundSyncWrite(command) && this.pending.size >= BACKGROUND_SYNC_ADMISSION_CAP) return Promise.reject(unavailable())
    let bytes: number
    try { bytes = commandBytes(command) } catch { return Promise.reject(unavailable()) }
    if (this.queuedBytes + bytes > 64 * 1024 * 1024) return Promise.reject(unavailable())
    const id = ++this.nextId
    const sent = conversationReadTracing() ? Date.now() : undefined
    const recordTiming = sent === undefined ? undefined : AsyncResource.bind((queue: number, sqlite: number) => {
      recordConversationReadPhase('worker-queue', queue)
      recordConversationReadPhase('sqlite', sqlite)
    })
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        console.warn('arkme: timeline storage request timed out', { kind: command.kind, ...(command.kind === 'sync' ? { action: command.command.action } : {}), pending: this.pending.size })
        if (!this.initialized) {
          // Cold startup must not permanently disable offline reads. The caller
          // still falls back at 5s; retain admission accounting until the queued
          // reply arrives, or the bounded 30s startup deadline terminates it.
          reject(unavailable()); return
        }
        this.fail(); void this.worker.terminate()
      }, 5000)
      this.queuedBytes += bytes
      this.pending.set(id, { command, dispatched: false, resolve: value => resolve(value as T), reject, timer, bytes, ...(sent === undefined ? {} : { sent }), ...(recordTiming === undefined ? {} : { recordTiming }) })
      if (isPureReadCommand(command)) this.readQueue.push(id)
      else this.writeQueue.push(id)
      this.worker.ref()
      this.pump()
    })
  }
  private fail(): void {
    this.closed = true; clearTimeout(this.startupTimer)
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(unavailable()) }
    this.pending.clear()
    this.readQueue.length = 0
    this.writeQueue.length = 0
    this.inFlight = 0
    this.queuedBytes = 0
  }
  close(): void {
    if (this.closed) return
    // FIFO close drains already accepted commits; crash/timeout relies on SQLite recovery.
    void this.call({ kind: 'close' }).finally(() => { this.fail(); void this.worker.terminate() }).catch(() => undefined)
    this.closed = true
  }
}
