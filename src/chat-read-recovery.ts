import { randomUUID } from 'node:crypto'
import type { ChatReadIntent, ChatReadTarget, LocalChatReadIntents } from './local-chat-read-intents.js'
import { ArkmePluginError } from './services/service-error.js'

function transportFailure(error: unknown): boolean {
  return error instanceof ArkmePluginError && (error.code === 'arkme-timeout' || error.code === 'arkme-network-error'
    || ['arkme-code-1002', 'arkme-response-invalid', 'source-read-ack-invalid'].includes(error.code)
    || error.code === 'arkme-http-error' && [408, 429, 500, 502, 503, 504].includes(error.upstreamStatus ?? error.httpStatus))
}

type Deliver<T> = (intent: ChatReadIntent, signal: AbortSignal) => Promise<T>

export class ChatReadRecovery<T extends { effectiveReadSequence: number }> {
  private controller = new AbortController()
  private closed = false
  private timer?: ReturnType<typeof setTimeout>
  private backoff = 3000
  private lastRecovery = -Infinity
  private retryAfter = 0
  private authBlocked = false
  private recovering?: Promise<void> | undefined
  private readonly active = new Map<string, { sequence: number; requested: number; result: Promise<T> }>()

  constructor(private readonly store: LocalChatReadIntents, private readonly account: () => Promise<string | undefined>,
    private readonly deliver: Deliver<T>) {}

  async submit(target: ChatReadTarget, sequence: number, send = this.deliver, expectedAckId?: string): Promise<T> {
    const signal = this.controller.signal
    if (this.closed || await this.account() !== target.scope) throw new ArkmePluginError('source-read-account-changed', '账号已切换', false, 409)
    signal.throwIfAborted()
    const key = JSON.stringify([target.scope, target.chatUid])
    const saved = this.store.get(target.scope, target.chatUid)
    if (expectedAckId && saved?.ackId !== expectedAckId) throw new ArkmePluginError('source-read-superseded', '该阅读位置已处理', false)
    const active = this.active.get(key)
    // An ACK may already have removed its journal row while the shared result is settling.
    if (active && active.sequence >= sequence) return active.result
    // Commit the greatest visible frontier, including arrivals behind an older in-flight request.
    const intent = saved && saved.readSequence >= sequence ? saved : this.store.retain({
      ...target, readSequence: sequence, readAt: Date.now(), ackId: randomUUID(),
    })
    if (active) {
      active.requested = Math.max(active.requested, intent.readSequence)
      await active.result.catch(() => undefined)
      signal.throwIfAborted()
      return this.submit(target, active.requested, send, expectedAckId)
    }
    if (this.active.size >= 32) {
      this.schedule(this.backoff)
      throw new ArkmePluginError('source-read-pending', '已保留本次阅读位置，稍后确认', true, 503)
    }
    const result = this.attempt(intent, signal, send)
    this.active.set(key, { sequence: intent.readSequence, requested: intent.readSequence, result })
    try { return await result } finally { if (this.active.get(key)?.result === result) this.active.delete(key) }
  }

  private async attempt(intent: ChatReadIntent, signal: AbortSignal, send: Deliver<T>): Promise<T> {
    try {
      const result = await send(intent, signal)
      signal.throwIfAborted()
      this.store.remove(intent)
      if (this.authBlocked) { this.authBlocked = false; this.schedule() }
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof ArkmePluginError) {
        const status = error.upstreamStatus ?? error.httpStatus
        if (status === 401 || ['arkme-code-1000', 'login-required', 'login-expired'].includes(error.code)) {
          // Authentication is account-wide. Keep the authorized intent dormant until the account or connection recovers.
          this.authBlocked = true
          clearTimeout(this.timer); delete this.timer
          throw error
        }
        if (transportFailure(error)) {
          if (error.retryAfterMillis) this.retryAfter = Math.max(this.retryAfter, Date.now() + error.retryAfterMillis)
          if (!this.recovering) this.schedule(this.backoff)
          throw new ArkmePluginError('source-read-pending', '已保留本次阅读位置，联网后确认', true, 503)
        }
      }
      // Only a validated success or an explicit non-replayable error retires this exact attempt.
      this.store.remove(intent)
      throw error
    }
  }

  /** Multiple startup/realtime notifications share one bounded sequential pass. */
  recover(): Promise<void> {
    if (this.closed || this.authBlocked) return Promise.resolve()
    if (this.recovering) return this.recovering
    const signal = this.controller.signal
    const run = this.drain(signal).finally(() => { if (this.recovering === run) this.recovering = undefined })
    this.recovering = run
    return run
  }

  private async drain(signal: AbortSignal): Promise<void> {
    if (Date.now() < this.retryAfter) { this.schedule(this.retryAfter - Date.now()); return }
    this.lastRecovery = Date.now()
    const scope = await this.account()
    if (!scope || signal.aborted) return
    let blocked = false
    for (const row of this.store.list(scope)) {
      if (signal.aborted) return
      try { await this.submit(row, row.readSequence, this.deliver, row.ackId) }
      catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'source-read-superseded') continue
        if (signal.aborted) return
        if (this.store.get(scope, row.chatUid)) {
          // Rotate unresolved work so one expired session/response cannot starve other chats.
          this.store.tried(row)
          blocked = true
          break
        }
      }
    }
    if (this.store.list(scope).length) {
      this.backoff = blocked ? Math.min(300000, this.backoff * 2) : 3000
      this.schedule(this.backoff)
    } else this.backoff = 3000
  }

  reconnect(): void {
    if (this.closed || this.recovering) return
    this.authBlocked = false
    clearTimeout(this.timer)
    delete this.timer
    this.schedule(Math.max(0, 3000 - (Date.now() - this.lastRecovery)))
  }

  schedule(delay = 0): void {
    if (this.closed || this.timer || this.authBlocked) return
    this.timer = setTimeout(() => {
      delete this.timer
      void this.recover().catch(() => undefined)
    }, Math.min(2_147_483_647, Math.max(delay, this.retryAfter - Date.now())))
    this.timer.unref()
  }

  reset(scopes: readonly string[]): void {
    this.controller.abort()
    this.controller = new AbortController()
    this.active.clear()
    this.recovering = undefined
    clearTimeout(this.timer); delete this.timer
    this.backoff = 3000
    this.retryAfter = 0
    this.authBlocked = false
    for (const scope of scopes) this.store.clear(scope)
  }

  dispose(): void { this.closed = true; this.reset([]) }
}
