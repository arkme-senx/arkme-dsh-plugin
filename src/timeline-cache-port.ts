import { AsyncResource } from 'node:async_hooks'
import { conversationReadTracing, recordConversationReadPhase } from './conversation-read-diagnostics.js'
import { Worker } from 'node:worker_threads'
import type { ArkmeTimelinePage } from './types.js'
import type { TimelineCacheCommit } from './unified-timeline-cache.js'
import type { ChatSyncCommand } from './chat-message-sync.js'

export type TimelineCacheCommand = { kind: 'reserve' | 'close' | 'invalidate-all' | 'retire-all-windows' }
  | { kind: 'sync'; command: ChatSyncCommand }
  | { kind: 'read'; scope: string; request: string; anchorId?: string; latest?: boolean }
  | { kind: 'write'; scope: string; request: string; page: ArkmeTimelinePage; options: TimelineCacheCommit; readBack?: true }
  | { kind: 'deny-scope'; scope: string; ticket?: number; identity?: { account: string; sourceKey: string } }
  | { kind: 'revalidate-access'; scope: string }
  | { kind: 'retire-windows'; scope: string; ticket?: number; generation?: string }
  | { kind: 'confirm-access'; scope: string; ticket: number }
  | { kind: 'invalidate'; scope: string; timelineItemKey?: string; terminal?: boolean; refreshOnly?: boolean }
  | { kind: 'invalidate-source'; sourceKey: string; timelineItemKey?: string; terminal?: boolean; refreshOnly?: boolean }
export interface TimelineCachePort {
  /** False distinguishes a healthy worker's admission rejection from a dead worker. */
  readonly isClosed?: boolean
  call<T>(command: TimelineCacheCommand): Promise<T>
  /** Optional single-writer shutdown flush path that bypasses foreground admission caps before close. */
  flushOnClose?<T>(command: TimelineCacheCommand): Promise<T>
  close(): void
}
const unavailable = () => new Error('Timeline storage unavailable')
function commandBytes(command: TimelineCacheCommand): number {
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
  private readonly worker: Worker
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(reason: Error): void; timer: ReturnType<typeof setTimeout>; bytes: number; recordTiming?: (queue: number, sqlite: number) => void }>()
  private queuedBytes = 0
  private nextId = 0
  private closed = false
  private closing = false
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
      const request = this.pending.get(reply.id)
      if (!request) return
      this.pending.delete(reply.id); clearTimeout(request.timer)
      this.queuedBytes -= request.bytes
      if (!this.pending.size) this.worker.unref()
      if (reply.queue !== undefined && reply.sqlite !== undefined) request.recordTiming?.(reply.queue, reply.sqlite)
      if (reply.failed) request.reject(reply.code ? new Error(reply.code) : unavailable()); else request.resolve(reply.value)
    })
    this.worker.on('error', () => this.fail())
    this.worker.on('exit', () => this.fail())
  }
  call<T>(command: TimelineCacheCommand): Promise<T> {
    return this.enqueue<T>(command, false)
  }
  flushOnClose<T>(command: TimelineCacheCommand): Promise<T> {
    if (this.closing) return Promise.reject(unavailable())
    this.closed = true
    return this.enqueue<T>(command, true)
  }
  private enqueue<T>(command: TimelineCacheCommand, bypassAdmission: boolean): Promise<T> {
    if (this.closing || (!bypassAdmission && (this.closed || this.pending.size >= 32))) return Promise.reject(unavailable())
    let bytes: number
    try { bytes = commandBytes(command) } catch { return Promise.reject(unavailable()) }
    if (!bypassAdmission && this.queuedBytes + bytes > 64 * 1024 * 1024) return Promise.reject(unavailable())
    const id = ++this.nextId
    const sent = conversationReadTracing() ? Date.now() : undefined
    const recordTiming = sent === undefined ? undefined : AsyncResource.bind((queue: number, sqlite: number) => {
      recordConversationReadPhase('worker-queue', queue)
      recordConversationReadPhase('sqlite', sqlite)
    })
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        console.warn('arkme: timeline storage request timed out', { kind: command.kind, ...(command.kind === 'sync' ? { action: command.command.action } : {}), pending: this.pending.size })
        if (!this.initialized && !this.closing) {
          // Cold startup must not permanently disable offline reads. The caller
          // still falls back at 5s; retain admission accounting until the queued
          // reply arrives, or the bounded 30s startup deadline terminates it.
          reject(unavailable()); return
        }
        this.fail(); void this.worker.terminate()
      }, 5000)
      this.queuedBytes += bytes
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer, bytes, ...(recordTiming === undefined ? {} : { recordTiming }) })
      this.worker.ref()
      try { this.worker.postMessage({ id, command, sent }) } catch { this.fail(); void this.worker.terminate() }
    })
  }
  private fail(): void {
    this.closed = true; this.closing = true; clearTimeout(this.startupTimer)
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(unavailable()) }
    this.pending.clear()
    this.queuedBytes = 0
  }
  close(): void {
    if (this.closing) return
    this.closed = true
    // FIFO close drains already accepted commits and shutdown flushes; crash/timeout relies on recovery.
    const closing = this.enqueue({ kind: 'close' }, true)
    this.closing = true
    void closing.finally(() => { this.fail(); void this.worker.terminate() }).catch(() => undefined)
  }
}
