export type ArkmeRequestLane = 'auth' | 'interactive-read' | 'background-read' | 'write' | 'image'

export type ArkmeRequestService =
  | 'auth'
  | 'chat'
  | 'team'
  | 'record'
  | 'data'
  | 'audio'
  | 'device'
  | 'world'
  | 'relation'
  | 'intelligent'
  | 'webrtc'
  | 'extension'
  | 'oss'
  | 'other'

export interface ArkmeRequestLimit {
  maxConcurrent: number
  /** Background reads leave capacity for active consumers of the same service. */
  maxBackgroundConcurrent?: number
  ratePerSecond: number
  burst: number
  maxQueued: number
}

export interface ArkmeRequestCoordinatorOptions {
  /** Aggregate transport budget; composite owners do not consume a second slot. */
  maxConcurrent?: number
  maxQueued?: number
  defaultRouteLimit?: Partial<ArkmeRequestLimit>
  routeLimits?: Readonly<Record<string, Partial<ArkmeRequestLimit>>>
  laneLimits?: Partial<Record<ArkmeRequestLane, Partial<ArkmeRequestLimit>>>
  serviceLimits?: Partial<Record<ArkmeRequestService, Partial<ArkmeRequestLimit>>>
  defaultServiceLimit?: Partial<ArkmeRequestLimit>
  now?: () => number
  random?: () => number
}

export interface ArkmeCoordinatedRequest<T> {
  scope: string
  lane: ArkmeRequestLane
  service: ArkmeRequestService
  /** Optional presence mutations yield to durable writes within the same budget. */
  deferToWrites?: boolean
  /** Composite owners retain their route budget; their child transports own lane/service admission. */
  admission?: 'transport' | 'route-only'
  /** Omit for mutations and other calls that must never be coalesced. */
  key?: string
  /** A background page whose predecessor has already completed. */
  continuation?: boolean
  /** Explicitly registered read route; never set for mutations. */
  route?: string
  cancelWhenUnobserved?: boolean
  recovery?: {
    maxAttempts: number
    deadlineMs: number
    delay(error: unknown, attempt: number): number | undefined
    coolsRoute?(error: unknown): boolean
    exhausted(error: unknown, attempts: number): Error
    timeout(): Error
  }
  cacheMs?: number
  failureCooldownMs?: number
  bypassCache?: boolean
  /** Skip joining an existing in-flight keyed read so a forced refresh starts a fresh transport. */
  bypassInFlight?: boolean
  signal?: AbortSignal
  clone?: (value: T) => T
  shouldCooldown?: (error: unknown) => boolean
  /** Optional service-wide cooldown, for example Retry-After from 429/503. */
  serviceCooldownMs?: (error: unknown) => number
  onQueue?: (event: 'enter' | 'start' | 'cancel' | 'join', detail: Record<string, string | number | boolean>) => void
  operation(signal: AbortSignal): Promise<T>
}

export interface ArkmeRequestStats {
  started: number
  joined: number
  cacheHits: number
  cooldownSkips: number
  staleDropped: number
  queueRejected: number
}

interface ResolvedLimit extends ArkmeRequestLimit {
  active: number
  backgroundActive: number
  tokens: number
  lastRefillAt: number
  cooldownUntil: number
}

interface QueuedPermit {
  lane: ArkmeRequestLane
  service: ArkmeRequestService
  transport: boolean
  continuation: boolean
  deferToWrites: boolean
  route?: ResolvedLimit
  sequence: number
  onQueue?: ArkmeCoordinatedRequest<unknown>['onQueue']
  queuedAt: number
  blockedBy?: Set<string>
  signal: AbortSignal
  resolve(release: () => void): void
  reject(error: unknown): void
  abort(): void
}

interface CacheEntry {
  value: unknown
  expiresAt: number
  epoch: number
}

interface FailureEntry {
  error: unknown
  retryAt: number
  epoch: number
}

interface InFlightEntry {
  promise: Promise<unknown>
  controller: AbortController
  epoch: number
  consumers: number
  foregroundConsumers: number
  cancelWhenUnobserved: boolean
  request: Pick<ArkmeCoordinatedRequest<unknown>, 'lane'>
}

const DEFAULT_LANE_LIMITS: Record<ArkmeRequestLane, ArkmeRequestLimit> = {
  auth: { maxConcurrent: 1, ratePerSecond: 4, burst: 4, maxQueued: 16 },
  'interactive-read': { maxConcurrent: 4, ratePerSecond: 6, burst: 10, maxQueued: 128 },
  'background-read': { maxConcurrent: 2, ratePerSecond: 2, burst: 4, maxQueued: 256 },
  write: { maxConcurrent: 4, ratePerSecond: 5, burst: 8, maxQueued: 128 },
  image: { maxConcurrent: 4, ratePerSecond: 8, burst: 12, maxQueued: 256 },
}

const DEFAULT_SERVICE_LIMIT: ArkmeRequestLimit = { maxConcurrent: 6, ratePerSecond: 8, burst: 12, maxQueued: 512 }

const LANE_PRIORITY: Record<ArkmeRequestLane, number> = {
  auth: 0,
  write: 1,
  'interactive-read': 2,
  'background-read': 3,
  image: 4,
}

function compareQueuedPermits(left: QueuedPermit, right: QueuedPermit): number {
  return LANE_PRIORITY[left.lane] - LANE_PRIORITY[right.lane]
    || Number(left.deferToWrites) - Number(right.deferToWrites)
    || left.sequence - right.sequence
}

export class ArkmeStaleRequestError extends Error {
  constructor() {
    super('Arkme request result belongs to a stale account generation')
    this.name = 'ArkmeStaleRequestError'
  }
}

export class ArkmeRequestQueueOverflowError extends Error {
  constructor(readonly lane: ArkmeRequestLane, readonly service: ArkmeRequestService) {
    super(`Arkme request queue is full for ${lane}:${service}`)
    this.name = 'ArkmeRequestQueueOverflowError'
  }
}

function positiveNumber(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Math.max(1, Math.trunc(positiveNumber(value, fallback)))
}

function resolveLimit(base: ArkmeRequestLimit, patch: Partial<ArkmeRequestLimit> | undefined, now: number): ResolvedLimit {
  const burst = positiveNumber(patch?.burst, base.burst)
  return {
    maxConcurrent: positiveInteger(patch?.maxConcurrent, base.maxConcurrent),
    maxBackgroundConcurrent: positiveInteger(patch?.maxBackgroundConcurrent, base.maxBackgroundConcurrent ?? Number.MAX_SAFE_INTEGER),
    ratePerSecond: positiveNumber(patch?.ratePerSecond, base.ratePerSecond),
    burst,
    maxQueued: positiveInteger(patch?.maxQueued, base.maxQueued),
    active: 0,
    backgroundActive: 0,
    tokens: burst,
    lastRefillAt: now,
    cooldownUntil: 0,
  }
}

function abortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error('Arkme request was aborted')
  error.name = 'AbortError'
  return error
}

function normalizedDuration(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.trunc(value))
}

function requestStatKey(lane: ArkmeRequestLane, service: ArkmeRequestService): string {
  return `${lane}:${service}`
}

/**
 * Host-owned request coalescing and admission control.
 *
 * It joins only explicitly keyed reads. Unkeyed mutations are independently
 * admitted through the same lane/service budgets and are never deduplicated.
 */
export class ArkmeRequestCoordinator {
  private readonly now: () => number
  private readonly random: () => number
  private readonly laneLimits = new Map<ArkmeRequestLane, ResolvedLimit>()
  private readonly serviceLimits = new Map<ArkmeRequestService, ResolvedLimit>()
  private readonly routeLimits = new Map<string, ResolvedLimit>()
  private readonly queue: QueuedPermit[] = []
  private readonly cache = new Map<string, CacheEntry>()
  private readonly failures = new Map<string, FailureEntry>()
  private readonly inFlight = new Map<string, InFlightEntry>()
  private readonly activeControllersByScope = new Map<string, Set<AbortController>>()
  private readonly epochs = new Map<string, number>()
  private readonly stats = new Map<string, ArkmeRequestStats>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private consecutiveContinuations = 0
  private sequence = 0
  private activeTransports = 0
  private readonly maxConcurrent: number
  private readonly maxQueued: number
  private readonly defaultRouteLimit: Partial<ArkmeRequestLimit> | undefined
  private readonly routeLimitOverrides: ArkmeRequestCoordinatorOptions['routeLimits']

  constructor(options: ArkmeRequestCoordinatorOptions = {}) {
    this.maxConcurrent = positiveInteger(options.maxConcurrent, Number.MAX_SAFE_INTEGER)
    this.maxQueued = positiveInteger(options.maxQueued, Number.MAX_SAFE_INTEGER)
    this.defaultRouteLimit = options.defaultRouteLimit
    this.routeLimitOverrides = options.routeLimits
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
    const now = this.now()
    for (const lane of Object.keys(DEFAULT_LANE_LIMITS) as ArkmeRequestLane[]) {
      this.laneLimits.set(lane, resolveLimit(DEFAULT_LANE_LIMITS[lane], options.laneLimits?.[lane], now))
    }
    for (const service of [
      'auth', 'chat', 'team', 'record', 'data', 'audio', 'device', 'world', 'relation', 'intelligent', 'webrtc', 'extension', 'oss', 'other',
    ] as ArkmeRequestService[]) {
      const base = {
        maxConcurrent: positiveInteger(options.defaultServiceLimit?.maxConcurrent, DEFAULT_SERVICE_LIMIT.maxConcurrent),
        maxBackgroundConcurrent: positiveInteger(options.defaultServiceLimit?.maxBackgroundConcurrent, Number.MAX_SAFE_INTEGER),
        ratePerSecond: positiveNumber(options.defaultServiceLimit?.ratePerSecond, DEFAULT_SERVICE_LIMIT.ratePerSecond),
        burst: positiveNumber(options.defaultServiceLimit?.burst, DEFAULT_SERVICE_LIMIT.burst),
        maxQueued: positiveInteger(options.defaultServiceLimit?.maxQueued, DEFAULT_SERVICE_LIMIT.maxQueued),
      }
      this.serviceLimits.set(service, resolveLimit(base, options.serviceLimits?.[service], now))
    }
  }

  async run<T>(request: ArkmeCoordinatedRequest<T>): Promise<T> {
    if (request.signal?.aborted === true) throw abortError(request.signal.reason)
    if (request.admission === 'route-only' && !request.route?.trim()) {
      throw new TypeError('Composite owner reads require a bounded route')
    }
    const scope = request.scope.trim() || 'public'
    const epoch = this.epoch(scope)
    const key = request.key?.trim()
    if (key === undefined || key === '') {
      const controller = new AbortController()
      const abort = () => { controller.abort(request.signal?.reason) }
      request.signal?.addEventListener('abort', abort, { once: true })
      try {
        return await this.execute(request, scope, epoch, controller)
      } finally {
        request.signal?.removeEventListener('abort', abort)
      }
    }
    const fullKey = `${scope}\u0000${key}`
    const now = this.now()
    const clone = request.clone ?? ((value: T) => value)
    if (request.bypassCache === true) this.cache.delete(fullKey)
    const cached = this.cache.get(fullKey)
    if (request.bypassCache !== true && cached !== undefined && cached.epoch === epoch && cached.expiresAt > now) {
      this.bump(request, 'cacheHits')
      return clone(cached.value as T)
    }
    const failure = this.failures.get(fullKey)
    if (failure !== undefined && failure.epoch === epoch && failure.retryAt > now) {
      this.bump(request, 'cooldownSkips')
      throw failure.error
    }
    const existing = this.inFlight.get(fullKey)
    if (request.bypassInFlight !== true && existing !== undefined && existing.epoch === epoch && !existing.controller.signal.aborted) {
      this.bump(request, 'joined')
      request.onQueue?.('join', { lane: request.lane, service: request.service })
      return await this.joinFlight<T>(existing, request.signal, request.lane).then(clone)
    }
    const controller = new AbortController()
    const cacheMs = normalizedDuration(request.cacheMs)
    const failureCooldownMs = normalizedDuration(request.failureCooldownMs)
    const { signal: _callerSignal, ...sharedRequest } = request
    let promise: Promise<T>
    promise = this.execute(sharedRequest, scope, epoch, controller)
      .then(value => {
        if (this.epoch(scope) !== epoch) {
          this.bump(request, 'staleDropped')
          throw new ArkmeStaleRequestError()
        }
        if (this.inFlight.get(fullKey)?.promise !== promise) return value
        this.failures.delete(fullKey)
        if (cacheMs > 0) this.cache.set(fullKey, { value: clone(value), expiresAt: this.now() + cacheMs, epoch })
        return value
      })
      .catch(error => {
        if (this.epoch(scope) === epoch
          && this.inFlight.get(fullKey)?.promise === promise
          && failureCooldownMs > 0
          && (request.shouldCooldown?.(error) ?? true)) {
          const jitter = 0.9 + this.random() * 0.2
          this.failures.set(fullKey, {
            error,
            retryAt: this.now() + Math.max(1, Math.round(failureCooldownMs * jitter)),
            epoch,
          })
        }
        throw error
      })
      .finally(() => {
        if (this.inFlight.get(fullKey)?.promise === promise) this.inFlight.delete(fullKey)
      })
    const entry = { promise, controller, epoch, consumers: 0, foregroundConsumers: 0, cancelWhenUnobserved: request.cancelWhenUnobserved === true, request: sharedRequest }
    this.inFlight.set(fullKey, entry)
    return await this.joinFlight<T>(entry, request.signal, request.lane).then(clone)
  }

  /** Shared reads inherit priority from their remaining subscribers. */
  private updateSharedReadPriority(entry: InFlightEntry): void {
    if (entry.request.lane !== 'interactive-read' && entry.request.lane !== 'background-read') return
    const lane = entry.foregroundConsumers > 0 ? 'interactive-read' : 'background-read'
    if (lane === entry.request.lane) return
    // Keep the same transport, route budget, scope and deadline. Active transports
    // are not preempted; later recovery attempts use the remaining subscribers' priority.
    entry.request.lane = lane
    const queued = this.queue.find(item => item.signal === entry.controller.signal)
    if (queued === undefined) return
    queued.lane = lane
    this.queue.sort(compareQueuedPermits)
    this.drain()
  }

  /** A stream owns admission until EOF/cancel, not merely until headers arrive.
   * The operation must settle finished on abort even if nobody reads its body.
   * Streams are neither cached nor coalesced: each consumer owns its reader.
   */
  async runStream<T>(request: Pick<ArkmeCoordinatedRequest<T>, 'scope' | 'lane' | 'service' | 'signal'> & {
    operation(signal: AbortSignal): Promise<{ value: T; finished: Promise<void> }>
  }): Promise<T> {
    const response = Promise.withResolvers<T>()
    const scope = request.scope.trim() || 'public'
    const epoch = this.epoch(scope)
    void this.run({
      ...request,
      operation: async signal => {
        const transfer = await request.operation(signal)
        signal.throwIfAborted()
        if (this.epoch(scope) !== epoch) throw new ArkmeStaleRequestError()
        response.resolve(transfer.value)
        await transfer.finished
      },
    }).catch(response.reject)
    return await response.promise
  }

  /** Hard account/lifecycle invalidation. Old completions cannot populate the new scope. */
  invalidateScope(scopeInput: string): void {
    const scope = scopeInput.trim() || 'public'
    this.epochs.set(scope, this.epoch(scope) + 1)
    const prefix = `${scope}\u0000`
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.cache.delete(key)
    for (const key of this.failures.keys()) if (key.startsWith(prefix)) this.failures.delete(key)
    for (const [key, entry] of this.inFlight) {
      if (!key.startsWith(prefix)) continue
      entry.controller.abort(new ArkmeStaleRequestError())
      this.inFlight.delete(key)
    }
    for (const controller of this.activeControllersByScope.get(scope) ?? []) {
      controller.abort(new ArkmeStaleRequestError())
    }
    for (const key of this.routeLimits.keys()) if (key.startsWith(prefix)) this.routeLimits.delete(key)
  }

  invalidateKey(scopeInput: string, keyPrefix: string): void {
    const scope = scopeInput.trim() || 'public'
    const prefix = `${scope}\u0000${keyPrefix}`
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.cache.delete(key)
    for (const key of this.failures.keys()) if (key.startsWith(prefix)) this.failures.delete(key)
    // Detach rather than abort: existing callers keep their result while future callers start fresh.
    for (const key of this.inFlight.keys()) if (key.startsWith(prefix)) this.inFlight.delete(key)
  }

  snapshotStats(): Record<string, ArkmeRequestStats> {
    return Object.fromEntries([...this.stats].map(([key, value]) => [key, { ...value }]))
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    for (const entry of this.inFlight.values()) entry.controller.abort()
    this.inFlight.clear()
    for (const controllers of this.activeControllersByScope.values()) {
      for (const controller of controllers) controller.abort()
    }
    this.activeControllersByScope.clear()
    this.routeLimits.clear()
    for (const queued of this.queue.splice(0)) queued.abort()
  }

  private epoch(scope: string): number {
    return this.epochs.get(scope) ?? 0
  }

  private async execute<T>(
    request: ArkmeCoordinatedRequest<T>,
    scope: string,
    epoch: number,
    controller = new AbortController(),
  ): Promise<T> {
    const controllers = this.activeControllersByScope.get(scope) ?? new Set<AbortController>()
    controllers.add(controller)
    this.activeControllersByScope.set(scope, controllers)
    let release: (() => void) | undefined
    let route: ResolvedLimit | undefined
    if (request.route !== undefined) {
      const routeKey = `${scope}\u0000${request.route}`
      route = this.routeLimits.get(routeKey)
      if (route === undefined) {
        route = resolveLimit({ maxConcurrent: 1, ratePerSecond: 5, burst: 1, maxQueued: 128 },
          { ...this.defaultRouteLimit, ...this.routeLimitOverrides?.[request.route] }, this.now())
        this.routeLimits.set(routeKey, route)
      }
    }
    let attempts = 0
    let lastError: unknown
    const recovery = request.recovery
    const deadline = recovery === undefined ? undefined : setTimeout(() => controller.abort(recovery.timeout()), recovery.deadlineMs)
    deadline?.unref?.()
    try {
      while (true) {
        release = await this.acquire(request.lane, request.service, controller.signal, route, request.onQueue, request.admission, request.continuation, request.lane === 'write' && request.deferToWrites === true)
        if (controller.signal.aborted) throw abortError(controller.signal.reason)
        if (this.epoch(scope) !== epoch) throw new ArkmeStaleRequestError()
        let value: T
        try {
          attempts += 1
          value = await request.operation(controller.signal)
        } catch (error) {
          lastError = error
          const delay = recovery?.delay(error, attempts)
          if (delay !== undefined && route !== undefined && recovery?.coolsRoute?.(error) === true) {
            route.cooldownUntil = Math.max(route.cooldownUntil, this.now() + delay)
          }
          release()
          release = undefined
          if (delay !== undefined && recovery !== undefined && attempts < recovery.maxAttempts && !controller.signal.aborted) {
            await this.waitRetry(delay, controller.signal)
            continue
          }
          const cooldownMs = normalizedDuration(request.serviceCooldownMs?.(error))
          if (cooldownMs > 0 && request.admission !== 'route-only') {
            const service = this.serviceLimits.get(request.service)!
            service.cooldownUntil = Math.max(service.cooldownUntil, this.now() + cooldownMs)
          }
          throw error
        }
        if (this.epoch(scope) !== epoch) {
          this.bump(request, 'staleDropped')
          throw new ArkmeStaleRequestError()
        }
        return value
      }
    } catch (error) {
      if (recovery !== undefined && !(error instanceof ArkmeStaleRequestError)
        && (recovery.delay(error, attempts) !== undefined || (controller.signal.aborted && lastError !== undefined))) {
        throw recovery.exhausted(lastError ?? error, attempts)
      }
      throw error
    } finally {
      if (deadline !== undefined) clearTimeout(deadline)
      release?.()
      controllers.delete(controller)
      if (controllers.size === 0 && this.activeControllersByScope.get(scope) === controllers) {
        this.activeControllersByScope.delete(scope)
      }
    }
  }

  private async joinFlight<T>(entry: InFlightEntry, signal: AbortSignal | undefined, lane: ArkmeRequestLane): Promise<T> {
    entry.consumers += 1
    if (lane === 'interactive-read') entry.foregroundConsumers += 1
    this.updateSharedReadPriority(entry)
    try { return await this.joinCaller(entry.promise as Promise<T>, signal) }
    finally {
      entry.consumers -= 1
      if (lane === 'interactive-read') entry.foregroundConsumers -= 1
      if (entry.cancelWhenUnobserved && entry.consumers === 0) entry.controller.abort()
      else this.updateSharedReadPriority(entry)
    }
  }

  private async waitRetry(delay: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw abortError(signal.reason)
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(abortError(signal.reason)) }
      // Node 将超出 int32 的 timer 缩成 1ms；长提示由请求总 deadline 结束，不能形成忙循环。
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, Math.min(2_147_483_647, delay))
      timer.unref?.()
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  private async joinCaller<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal === undefined) return await promise
    if (signal.aborted) throw abortError(signal.reason)
    return await new Promise<T>((resolve, reject) => {
      const abort = () => { reject(abortError(signal.reason)) }
      signal.addEventListener('abort', abort, { once: true })
      void promise.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
    })
  }

  private acquire(
    lane: ArkmeRequestLane,
    service: ArkmeRequestService,
    signal: AbortSignal,
    route?: ResolvedLimit,
    onQueue?: ArkmeCoordinatedRequest<unknown>['onQueue'],
    admission: 'transport' | 'route-only' = 'transport',
    continuation = false,
    deferToWrites = false,
  ): Promise<() => void> {
    if (signal.aborted) return Promise.reject(abortError(signal.reason))
    const laneLimit = this.laneLimits.get(lane)!
    const serviceLimit = this.serviceLimits.get(service)!
    const transport = admission !== 'route-only'
    const laneQueued = this.queue.reduce((count, item) => count + (item.transport && item.lane === lane ? 1 : 0), 0)
    const serviceQueued = this.queue.reduce((count, item) => count + (item.transport && item.service === service ? 1 : 0), 0)
    const routeQueued = route === undefined ? 0 : this.queue.reduce((count, item) => count + (item.route === route ? 1 : 0), 0)
    const transportQueued = this.queue.reduce((count, item) => count + Number(item.transport), 0)
    if (transport ? transportQueued >= this.maxQueued || laneQueued >= laneLimit.maxQueued || serviceQueued >= serviceLimit.maxQueued
      : route !== undefined && routeQueued >= route.maxQueued) {
      const error = new ArkmeRequestQueueOverflowError(lane, service)
      const stats = this.stats.get(requestStatKey(lane, service))
        ?? { started: 0, joined: 0, cacheHits: 0, cooldownSkips: 0, staleDropped: 0, queueRejected: 0 }
      stats.queueRejected += 1
      this.stats.set(requestStatKey(lane, service), stats)
      return Promise.reject(error)
    }
    return new Promise((resolve, reject) => {
      let queued: QueuedPermit
      const abort = () => {
        const index = this.queue.indexOf(queued)
        if (index >= 0) this.queue.splice(index, 1)
        signal.removeEventListener('abort', abort)
        onQueue?.('cancel', { lane: queued.lane, service, queueWaitMs: this.now() - queued.queuedAt, blockedBy: [...(queued.blockedBy ?? [])].join(',') })
        reject(abortError(signal.reason))
      }
      queued = { lane, service, transport, continuation, deferToWrites, ...(route === undefined ? {} : { route }), sequence: this.sequence++, signal, resolve, reject, abort, queuedAt: this.now(), ...(onQueue ? { onQueue, blockedBy: new Set<string>() } : {}) }
      signal.addEventListener('abort', abort, { once: true })
      this.queue.push(queued)
      onQueue?.('enter', { lane, service, queueLength: this.queue.length, laneQueued, serviceQueued, laneActive: laneLimit.active, serviceActive: serviceLimit.active })

      this.queue.sort(compareQueuedPermits)
      this.drain()
    })
  }

  private drain(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    let selected = this.nextRunnableIndex()
    while (selected >= 0) {
      const [queued] = this.queue.splice(selected, 1)
      if (queued === undefined) break
      queued.signal.removeEventListener('abort', queued.abort)
      const lane = this.laneLimits.get(queued.lane)!
      const service = this.serviceLimits.get(queued.service)!
      if (queued.transport) {
        this.activeTransports += 1
        this.refill(lane)
        this.refill(service)
        lane.tokens = Math.max(0, lane.tokens - 1)
        service.tokens = Math.max(0, service.tokens - 1)
        lane.active += 1
        service.active += 1
        if (queued.lane === 'background-read') service.backgroundActive += 1
      }
      if (queued.route !== undefined) {
        this.refill(queued.route)
        queued.route.tokens = Math.max(0, queued.route.tokens - 1)
        queued.route.active += 1
      }
      if (queued.lane === 'background-read' && queued.transport) {
        this.consecutiveContinuations = queued.continuation ? Math.min(2, this.consecutiveContinuations + 1) : 0
      }
      this.bump(queued, 'started')
      queued.onQueue?.('start', { lane: queued.lane, service: queued.service, queueWaitMs: this.now() - queued.queuedAt, queueLength: this.queue.length, blockedBy: [...(queued.blockedBy ?? [])].join(',') })

      let released = false
      queued.resolve(() => {
        if (released) return
        released = true
        if (queued.transport) {
          this.activeTransports = Math.max(0, this.activeTransports - 1)
          lane.active = Math.max(0, lane.active - 1)
          service.active = Math.max(0, service.active - 1)
          if (queued.lane === 'background-read') service.backgroundActive = Math.max(0, service.backgroundActive - 1)
        }
        if (queued.route !== undefined) queued.route.active = Math.max(0, queued.route.active - 1)
        this.drain()
      })
      selected = this.nextRunnableIndex()
    }
    this.scheduleNextDrain()
  }

  private nextRunnableIndex(): number {
    let fallback = -1
    const preferContinuation = this.consecutiveContinuations < 2
    for (let index = 0; index < this.queue.length; index += 1) {
      const queued = this.queue[index]
      if (queued === undefined) continue
      if (queued.signal.aborted) {
        this.queue.splice(index, 1)
        index -= 1
        continue
      }
      const lane = this.laneLimits.get(queued.lane)!
      const service = this.serviceLimits.get(queued.service)!
      const poolBlocked = queued.transport && this.activeTransports >= this.maxConcurrent
      if (poolBlocked) queued.blockedBy?.add('pool-concurrency')
      const laneBlocked = queued.transport && this.blocked(lane, 'lane', queued.blockedBy)
      const serviceBlocked = queued.transport && this.blocked(service, 'service', queued.blockedBy, queued.lane === 'background-read')
      const routeBlocked = queued.route !== undefined && this.blocked(queued.route, 'route', queued.blockedBy)
      if (poolBlocked || laneBlocked || serviceBlocked || routeBlocked) continue
      if (queued.lane !== 'background-read') return fallback < 0 ? index : fallback
      if (queued.continuation === preferContinuation) return index
      if (fallback < 0) fallback = index
    }
    return fallback
  }

  private blocked(limit: ResolvedLimit, kind: string, reasons?: Set<string>, background = false): boolean {
    this.refill(limit)
    const concurrency = limit.active >= limit.maxConcurrent, rate = limit.tokens < 1, cooldown = this.now() < limit.cooldownUntil
    const backgroundConcurrency = background && limit.backgroundActive >= (limit.maxBackgroundConcurrent ?? limit.maxConcurrent)
    if (reasons) {
      if (concurrency) reasons.add(`${kind}-concurrency`)
      if (rate) reasons.add(`${kind}-rate`)
      if (cooldown) reasons.add(`${kind}-cooldown`)
      if (backgroundConcurrency) reasons.add(`${kind}-background-concurrency`)
    }
    return concurrency || rate || cooldown || backgroundConcurrency
  }

  private refill(limit: ResolvedLimit): void {
    const now = this.now()
    if (now <= limit.lastRefillAt) return
    limit.tokens = Math.min(limit.burst, limit.tokens + ((now - limit.lastRefillAt) / 1000) * limit.ratePerSecond)
    limit.lastRefillAt = now
  }

  private scheduleNextDrain(): void {
    if (this.queue.length === 0 || this.timer !== undefined) return
    let delay = Number.POSITIVE_INFINITY
    for (const queued of this.queue) {
      const lane = this.laneLimits.get(queued.lane)!
      const service = this.serviceLimits.get(queued.service)!
      this.refill(lane)
      this.refill(service)
      const route = queued.route
      if (route !== undefined) this.refill(route)
      if (route !== undefined && route.active >= route.maxConcurrent) continue
      if (queued.transport && (this.activeTransports >= this.maxConcurrent || lane.active >= lane.maxConcurrent || service.active >= service.maxConcurrent)) continue
      if (queued.transport && queued.lane === 'background-read' && service.backgroundActive >= (service.maxBackgroundConcurrent ?? service.maxConcurrent)) continue
      const now = this.now()
      delay = Math.min(delay, Math.max(
        queued.transport ? this.tokenDelay(lane) : 0,
        queued.transport ? this.tokenDelay(service) : 0,
        queued.transport ? lane.cooldownUntil - now : 0,
        queued.transport ? service.cooldownUntil - now : 0,
        route === undefined ? 0 : Math.max(this.tokenDelay(route), route.cooldownUntil - now),
      ))
    }
    if (!Number.isFinite(delay)) return
    const scheduledDelay = Math.min(2_147_483_647, Math.max(1, Math.ceil(delay)))
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.drain()
    }, scheduledDelay)
    this.timer.unref?.()
  }

  private tokenDelay(limit: ResolvedLimit): number {
    if (limit.tokens >= 1) return 0
    return ((1 - limit.tokens) / limit.ratePerSecond) * 1000
  }

  private bump(request: Pick<ArkmeCoordinatedRequest<unknown>, 'lane' | 'service'>, field: keyof ArkmeRequestStats): void {
    const key = requestStatKey(request.lane, request.service)
    const current = this.stats.get(key)
      ?? { started: 0, joined: 0, cacheHits: 0, cooldownSkips: 0, staleDropped: 0, queueRejected: 0 }
    current[field] += 1
    this.stats.set(key, current)
  }
}
