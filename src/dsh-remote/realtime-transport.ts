import { randomUUID } from 'node:crypto'
import { asDshRemoteError, DshRemoteError } from './errors.js'
import type {
  DshRemoteCapability,
  DshRemotePublishDirection,
  DshRemoteRealtimePayload,
  DshRemoteRealtimeTransport,
  DshRemoteRuntimeTarget,
  DshRemoteTrustedEventMetadata,
} from './types.js'
import { DSH_REMOTE_MAX_FRAME_BYTES } from './types.js'

interface SocketEventLike { data?: unknown; code?: number }
export interface DshRemoteSocketLike {
  readonly readyState: number
  readonly diagnosticRequestId?: string
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate(): void
  subscribeHeartbeat(listener: () => void): () => void
  subscribeHandshakeFailure?(listener: (status: number) => void): () => void
  addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: SocketEventLike) => void): void
  removeEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: SocketEventLike) => void): void
}

export type DshRemoteSocketFactory = (
  input: { profileRef: string; clientRef: string; signal: AbortSignal },
) => DshRemoteSocketLike | Promise<DshRemoteSocketLike>

type ChannelListener = Parameters<DshRemoteRealtimeTransport['subscribe']>[0]
interface SharedChannel {
  ready: Promise<void>
  controller: AbortController
  listeners: Map<ChannelListener['onEvent'], ChannelListener['onError']>
  receive: (frame: ServerFrame) => void
  recover: () => void
}

interface ServerFrame extends Record<string, unknown> {
  type: string
  request_id?: string
}

const channelRef = (target: DshRemoteRuntimeTarget) => target.sessionChannel ? 'sessions_v1' : target.runtimeRef

const remoteDiagnosticsEnabled = process.env.ARKME_DSH_REMOTE_DIAGNOSTICS === '1'

function diagnosticRef(value: unknown): string {
  const normalized = typeof value === 'string' ? value : ''
  return normalized.length <= 8 ? normalized : normalized.slice(-8)
}

export interface DshRemoteFrameSizingInput {
  target: DshRemoteRuntimeTarget
  commandId: string
  direction: DshRemotePublishDirection
  payload: DshRemoteRealtimePayload
  senderRole: 'host' | 'controller'
}

/**
 * Mirrors jotmo-realtime's login-only channel.publish and channel.event
 * wrappers. Max-width sequence/timestamp values keep the check conservative.
 */
export function dshRemoteFrameByteLengths(input: DshRemoteFrameSizingInput): { publish: number; event: number } {
  const maxInt64 = 9_223_372_036_854_776_000
  const requestId = '00000000-0000-4000-8000-000000000000'
  const target = wireTarget(input.target)
  const publish = {
    type: 'channel.publish', namespace: 'dsh_remote', channel_ref: channelRef(input.target),
    ...target, direction: input.direction, command_id: input.commandId,
    payload: input.payload, request_id: requestId,
  }
  const event = {
    type: 'channel.event', namespace: 'dsh_remote', channel_ref: channelRef(input.target), seq: maxInt64,
    event: {
      channel_ref: channelRef(input.target), command_id: input.commandId, seq: maxInt64,
      sender_role: input.senderRole, runtime_ref: input.target.runtimeRef,
      accepted_at: maxInt64, target_host_lease_generation: input.target.hostLeaseGeneration,
      payload: input.payload, created_at: maxInt64,
    },
  }
  return {
    publish: Buffer.byteLength(JSON.stringify(publish)),
    event: Buffer.byteLength(JSON.stringify(event)),
  }
}

export function assertDshRemoteFramesFit(input: DshRemoteFrameSizingInput): void {
  const sizes = dshRemoteFrameByteLengths(input)
  if (sizes.publish > DSH_REMOTE_MAX_FRAME_BYTES || sizes.event > DSH_REMOTE_MAX_FRAME_BYTES) {
    throw new DshRemoteError(
      'REMOTE_REQUEST_INVALID',
      'Realtime publish/event frame 超过 60KiB',
      false,
      { frameTooLarge: true, publishBytes: sizes.publish, eventBytes: sizes.event },
    )
  }
}

const SERVER_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  'connection.ready': new Set(['type', 'connection_generation']),
  'connection.replaced': new Set(['type', 'connection_generation']),
  'service.registered': new Set(['type', 'request_id', 'namespace', 'service', 'protocol', 'protocol_major', 'connection_generation', 'service_lease_generation', 'duplicate']),
  'service.unregistered': new Set(['type', 'request_id', 'namespace', 'service', 'protocol', 'protocol_major', 'duplicate']),
  'channel.subscribed': new Set(['type', 'request_id', 'namespace', 'channel_ref', 'seq', 'duplicate']),
  'channel.unsubscribed': new Set(['type', 'request_id', 'namespace', 'channel_ref', 'duplicate']),
  'channel.published': new Set(['type', 'request_id', 'namespace', 'channel_ref', 'seq', 'duplicate']),
  'channel.event': new Set(['type', 'namespace', 'channel_ref', 'seq', 'event']),
  error: new Set(['type', 'request_id', 'channel_ref', 'code', 'message', 'retryable']),
}

function validServerFrame(frame: ServerFrame): boolean {
  const allowed = SERVER_FIELDS[frame.type]
  if (allowed === undefined || Object.keys(frame).some(key => !allowed.has(key))) return false
  if (frame.type === 'connection.ready') return positiveInteger(frame.connection_generation)
  if (frame.type === 'connection.replaced') return true
  if (frame.type === 'error') {
    return (frame.request_id === undefined || validRef(frame.request_id))
      && typeof frame.code === 'string' && typeof frame.message === 'string'
      && typeof frame.retryable === 'boolean'
  }
  if (frame.type === 'channel.event') return frame.namespace === 'dsh_remote'
    && validRef(frame.channel_ref) && positiveInteger(frame.seq)
    && frame.event !== null && typeof frame.event === 'object' && !Array.isArray(frame.event)
  return validRef(frame.request_id)
}

function remoteError(frame: ServerFrame): DshRemoteError {
  const code = typeof frame.code === 'string' ? frame.code : 'REMOTE_TRANSPORT_FAILED'
  const supported = new Set([
    'REMOTE_LOGIN_REQUIRED', 'RUNTIME_OFFLINE', 'HOST_CHANNEL_NOT_READY',
    'CONNECTION_REPLACED', 'HOST_GENERATION_STALE', 'REMOTE_PROTOCOL_UNSUPPORTED',
    'REMOTE_REQUEST_INVALID', 'REMOTE_TRANSPORT_FAILED', 'REPLAY_GAP',
  ])
  return new DshRemoteError(
    (supported.has(code) ? code : 'REMOTE_TRANSPORT_FAILED') as ConstructorParameters<typeof DshRemoteError>[0],
    typeof frame.message === 'string' && frame.message.trim() !== '' ? frame.message : 'Realtime 远控操作失败',
    frame.retryable === true,
  )
}

function positive(frame: ServerFrame, key: string): number {
  const value = frame[key]
  if (!positiveInteger(value)) throw new DshRemoteError('REMOTE_TRANSPORT_FAILED', `Realtime ${key} 无效`, true)
  return value
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validRef(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value)
}

function validateTarget(target: DshRemoteRuntimeTarget, allowUnregisteredHost: boolean): void {
  if (!validRef(target.runtimeRef) || !validRef(target.hostProfileRef) || !validRef(target.hostClientRef)
    || !Number.isSafeInteger(target.hostLeaseGeneration) || target.hostLeaseGeneration < 0
    || (!allowUnregisteredHost && !target.sessionChannel && target.hostLeaseGeneration <= 0)) {
    throw new DshRemoteError('REMOTE_REQUEST_INVALID', 'Realtime Runtime 目标无效')
  }
}

function wireTarget(target: DshRemoteRuntimeTarget): Record<string, unknown> {
  return {
    runtime_ref: target.runtimeRef,
    host_profile_ref: target.hostProfileRef,
    host_client_ref: target.hostClientRef,
    host_lease_generation: target.hostLeaseGeneration,
  }
}

const DEFINITIVE_AUTH_REFRESH_ERROR_CODES = new Set([
  'login-expired',
  'login-required',
  'account-unavailable',
  'login-context-changed',
  'auth-http-401',
  'auth-http-403',
])

function isDefinitiveAuthRefreshError(error: unknown): boolean {
  if (error instanceof DshRemoteError) {
    return error.code === 'REMOTE_LOGIN_REQUIRED' && !error.retryable
  }
  if (typeof error !== 'object' || error === null) return false
  const source = error as { code?: unknown; retryable?: unknown; httpStatus?: unknown }
  if (typeof source.code === 'string' && DEFINITIVE_AUTH_REFRESH_ERROR_CODES.has(source.code)) {
    return true
  }
  return source.retryable === false && (source.httpStatus === 401 || source.httpStatus === 403)
}

/** Exact adapter for jotmo-realtime's login-only DSH Remote contract. */
export class ArkmeRemoteRealtimeTransport implements DshRemoteRealtimeTransport {
  private socket: DshRemoteSocketLike | undefined
  private connectionGeneration = 0
  private serviceLeaseGeneration = 0
  private readonly leaseListeners = new Set<(generation: number) => void>()
  private readonly waiters = new Map<string, { resolve: (frame: ServerFrame) => void; reject: (error: Error) => void }>()
  private readonly channelListeners = new Map<string, SharedChannel>()
  private readonly connectedListeners = new Set<() => void>()
  private readonly disconnectListeners = new Set<(error: Error) => void>()
  private onMessage: ((event: SocketEventLike) => void) | undefined
  private onClose: ((event: SocketEventLike) => void) | undefined
  private onError: ((event: SocketEventLike) => void) | undefined
  private stopHeartbeat: (() => void) | undefined
  private livenessTimer: ReturnType<typeof setTimeout> | undefined
  private lastReceivedAt = 0
  private lastChannelEventAt: number | undefined
  private lastChannelSequence = 0
  private lastHeartbeatDiagnosticAt = 0
  private lifecycleGeneration = 0
  private readonly recentPublishAt: number[] = []
  private publishCooldownUntil = 0
  private readonly publishQuotaPerWindow: number
  private readonly publishQuotaWindowMillis: number
  private readonly fragmentBackpressureRetryBaseMillis: number

  constructor(
    private readonly createSocket: DshRemoteSocketFactory,
    private readonly requestTimeoutMillis = 10_000,
    private readonly options: {
      livenessTimeoutMillis?: number
      now?: () => number
      onDiagnostic?: (event: string, fields: Record<string, unknown>) => void
      publishQuotaPerWindow?: number
      publishQuotaWindowMillis?: number
      fragmentBackpressureRetryBaseMillis?: number
      refreshAccessToken?: (context: { status: number; signal: AbortSignal }) => Promise<boolean>
    } = {},
  ) {
    if (options.livenessTimeoutMillis !== undefined && (!Number.isSafeInteger(options.livenessTimeoutMillis) || options.livenessTimeoutMillis < 1_000)) throw new TypeError('Invalid liveness timeout')
    if (!Number.isSafeInteger(requestTimeoutMillis) || requestTimeoutMillis < 1_000 || requestTimeoutMillis > 60_000) {
      throw new TypeError('Realtime request timeout must be between 1000 and 60000 milliseconds')
    }
    this.publishQuotaPerWindow = Math.max(1, options.publishQuotaPerWindow ?? 44)
    this.publishQuotaWindowMillis = Math.max(10, options.publishQuotaWindowMillis ?? 1_100)
    this.fragmentBackpressureRetryBaseMillis = Math.max(10, options.fragmentBackpressureRetryBaseMillis ?? 250)
  }

  async connect(input: { profileRef: string; clientRef: string; signal: AbortSignal }): Promise<void> {
    let authRetried = false
    for (;;) {
      await this.disconnect()
      if (input.signal.aborted) throw input.signal.reason
      const generation = this.lifecycleGeneration
      const socket = await this.createSocket(input)
      if (typeof socket.terminate !== 'function' || typeof socket.subscribeHeartbeat !== 'function') {
        socket.close()
        throw new DshRemoteError('CAPABILITY_UNSUPPORTED', '远控 Socket 缺少心跳检测或终止能力')
      }
      if (generation !== this.lifecycleGeneration || input.signal.aborted) {
        socket.terminate()
        throw input.signal.reason ?? new DshRemoteError('REMOTE_TRANSPORT_FAILED', '连接已被取消', true)
      }
      this.socket = socket
      this.diagnostic('transport_started', { request_id: socket.diagnosticRequestId })
      let handshakeFailureStatus: number | undefined
      let externalDisconnect = false
      const rejectHandshake = (status: number): DshRemoteError => (
        status === 401 || status === 403
          ? new DshRemoteError('REMOTE_LOGIN_REQUIRED', 'Realtime 鉴权失败，请重新登录', false, { status })
          : new DshRemoteError('REMOTE_TRANSPORT_FAILED', `Realtime 握手返回 HTTP ${status}`, true, { status })
      )
      const captureHandshakeFailure = socket.subscribeHandshakeFailure?.(status => {
        handshakeFailureStatus = status
      })
      this.onMessage = event => { if (this.socket === socket) this.receive(event.data) }
      this.onClose = event => {
        if (this.socket !== socket) return
        if (handshakeFailureStatus !== undefined) {
          this.failConnection(rejectHandshake(handshakeFailureStatus), true)
          return
        }
        this.failConnection(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 连接意外关闭', true, { reason: 'socket_closed', closeCode: event.code }), false)
      }
      this.onError = () => {
        if (this.socket !== socket) return
        if (handshakeFailureStatus !== undefined) {
          this.failConnection(rejectHandshake(handshakeFailureStatus), true)
          return
        }
        this.failConnection(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 连接失败', true, { reason: 'socket_error' }), false)
      }
      socket.addEventListener('error', this.onError)
      socket.addEventListener('message', this.onMessage)
      socket.addEventListener('close', this.onClose)
      try {
        await new Promise<void>((resolve, reject) => {
          const onOpen = () => { cleanup(); resolve() }
          const onError = () => {
            cleanup()
            reject(handshakeFailureStatus !== undefined
              ? rejectHandshake(handshakeFailureStatus)
              : new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 连接失败', true))
          }
          const onEarlyClose = () => {
            cleanup()
            reject(handshakeFailureStatus !== undefined
              ? rejectHandshake(handshakeFailureStatus)
              : new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 在握手前关闭', true))
          }
          const onHandshakeFailure = (status: number) => {
            handshakeFailureStatus = status
            cleanup()
            reject(rejectHandshake(status))
          }
          const onAbort = () => {
            externalDisconnect = true
            cleanup()
            socket.close(1000, 'aborted')
            reject(input.signal.reason)
          }
          const stopFailure = socket.subscribeHandshakeFailure?.(onHandshakeFailure)
          const cleanup = () => {
            clearTimeout(timer)
            stopFailure?.()
            socket.removeEventListener('open', onOpen)
            socket.removeEventListener('error', onError)
            socket.removeEventListener('close', onEarlyClose)
            input.signal.removeEventListener('abort', onAbort)
          }
          const timer = setTimeout(() => {
            cleanup()
            socket.close(1000, 'handshake timeout')
            reject(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 连接握手超时', true))
          }, this.requestTimeoutMillis)
          timer.unref()
          socket.addEventListener('open', onOpen)
          socket.addEventListener('error', onError)
          socket.addEventListener('close', onEarlyClose)
          input.signal.addEventListener('abort', onAbort, { once: true })
        })
        captureHandshakeFailure?.()
        input.signal.throwIfAborted()
        if (this.socket !== socket) throw new DshRemoteError('REMOTE_TRANSPORT_FAILED', '连接已失效', true)
        const ready = this.waitForType('connection.ready', input.signal)
        this.send({ type: 'connection.open', profile_ref: input.profileRef, client_ref: input.clientRef })
        this.connectionGeneration = positive(await ready, 'connection_generation')
        if (this.socket !== socket) throw new DshRemoteError('REMOTE_TRANSPORT_FAILED', '连接已被替换', true)
        this.stopHeartbeat = socket.subscribeHeartbeat(() => {
          if (this.socket !== socket) return
          this.touchLiveness()
          const now = (this.options.now ?? (() => performance.now()))()
          if (now - this.lastHeartbeatDiagnosticAt < 30_000) return
          this.lastHeartbeatDiagnosticAt = now
          this.diagnostic('wire_heartbeat', {
            connection_generation: this.connectionGeneration, lease_generation: this.serviceLeaseGeneration,
            channel_count: this.channelListeners.size, last_transport_seq: this.lastChannelSequence,
            ...(this.lastChannelEventAt === undefined ? {} : { last_channel_event_age_ms: Math.round(now - this.lastChannelEventAt) }),
          })
        })
        this.touchLiveness()
        for (const listener of this.connectedListeners) listener()
        this.diagnostic('transport_ready', { connection_generation: this.connectionGeneration, request_id: socket.diagnosticRequestId })
        return
      } catch (error) {
        captureHandshakeFailure?.()
        if (this.socket === socket) {
          this.failConnection(error instanceof DshRemoteError ? error : new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 握手失败', true), true)
        }
        const status = error instanceof DshRemoteError && typeof error.details.status === 'number'
          ? error.details.status
          : handshakeFailureStatus
        if (!authRetried
          && !externalDisconnect
          && (status === 401 || status === 403)
          && this.options.refreshAccessToken !== undefined
          && !input.signal.aborted
          && this.lifecycleGeneration === generation + 1) {
          authRetried = true
          const retryGeneration = this.lifecycleGeneration
          let refreshed = false
          try {
            refreshed = await this.options.refreshAccessToken({ status, signal: input.signal })
          } catch (refreshError) {
            if (isDefinitiveAuthRefreshError(refreshError)) throw error
            throw new DshRemoteError(
              'REMOTE_TRANSPORT_FAILED',
              refreshError instanceof Error && refreshError.message.trim() !== ''
                ? refreshError.message
                : 'Realtime 凭据续期暂时失败',
              true,
              { status, reason: 'auth_refresh_transient' },
              { cause: refreshError },
            )
          }
          if (refreshed && !input.signal.aborted && this.lifecycleGeneration === retryGeneration) {
            continue
          }
        }
        throw error
      }
    }
  }

  /** Revalidates after an OS resume without creating a second reconnect owner. */
  revalidate(): void {
    if (this.socket !== undefined) this.failConnection(new DshRemoteError('REMOTE_TRANSPORT_FAILED', '系统恢复后重新建立远控连接', true, { reason: 'system_resume' }), false)
  }

  private touchLiveness(): void {
    this.lastReceivedAt = (this.options.now ?? (() => performance.now()))()
    if (this.livenessTimer !== undefined) clearTimeout(this.livenessTimer)
    const socket = this.socket
    this.livenessTimer = setTimeout(() => {
      this.livenessTimer = undefined
      if (this.socket !== socket || socket === undefined) return
      this.failConnection(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 接收心跳超时', true, {
        reason: 'liveness_expired', last_receive_age_ms: Math.round((this.options.now ?? (() => performance.now()))() - this.lastReceivedAt),
      }), false)
    }, this.options.livenessTimeoutMillis ?? 45_000)
    this.livenessTimer.unref()
  }

  async disconnect(): Promise<void> {
    this.failConnection(new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 连接已关闭', true), true)
  }

  subscribeDisconnect(listener: (error: Error) => void): () => void {
    this.disconnectListeners.add(listener)
    return () => { this.disconnectListeners.delete(listener) }
  }

  subscribeHostLease(listener: (generation: number) => void): () => void {
    this.leaseListeners.add(listener)
    return () => { this.leaseListeners.delete(listener) }
  }

  async registerHost(input: { runtimeRef: string; capabilities: DshRemoteCapability[]; signal: AbortSignal }): Promise<{ serviceLeaseGeneration: number }> {
    if (!validRef(input.runtimeRef) || input.capabilities.some(capability => !/^[A-Za-z0-9._:-]{1,128}$/.test(capability))) {
      throw new DshRemoteError('REMOTE_REQUEST_INVALID', 'Realtime Host 服务描述无效')
    }
    const frame = await this.request({
      type: 'service.register', namespace: 'dsh_remote', service: 'host', protocol: 'dsh.remote', protocol_major: 1,
      descriptor: { runtime_ref: input.runtimeRef, capabilities: [...new Set(input.capabilities)].sort() },
    }, 'service.registered', input.signal)
    this.serviceLeaseGeneration = positive(frame, 'service_lease_generation')
    return { serviceLeaseGeneration: this.serviceLeaseGeneration }
  }

  async unregisterHost(signal?: AbortSignal): Promise<void> {
    if (this.socket === undefined) { this.serviceLeaseGeneration = 0; return }
    try {
      await this.request({
        type: 'service.unregister', namespace: 'dsh_remote', service: 'host', protocol: 'dsh.remote', protocol_major: 1,
      }, 'service.unregistered', signal ?? new AbortController().signal)
    } finally {
      this.serviceLeaseGeneration = 0
    }
  }

  /** Consumers wait for the account owner; they never create or close its socket. */
  async whenConnected(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.connectionGeneration > 0) return
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => { this.connectedListeners.delete(ready); stop(); signal.removeEventListener('abort', abort); error ? reject(error) : resolve() }
      const ready = () => finish()
      const abort = () => finish(signal.reason)
      const stop = this.subscribeDisconnect(finish)
      this.connectedListeners.add(ready)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }

  async subscribe(input: {
    target: DshRemoteRuntimeTarget
    afterSequence?: number
    onEvent: (payload: DshRemoteRealtimePayload, metadata: DshRemoteTrustedEventMetadata) => void
    onError?: (error: Error) => void
    signal: AbortSignal
  }): Promise<() => void> {
    validateTarget(input.target, true)
    if (input.afterSequence !== undefined && (!Number.isSafeInteger(input.afterSequence) || input.afterSequence < 0)) {
      throw new DshRemoteError('REMOTE_REQUEST_INVALID', 'Realtime after_seq 无效')
    }
    input.signal.throwIfAborted()
    const generation = this.lifecycleGeneration, ref = channelRef(input.target)
    let channel = this.channelListeners.get(ref)
    if (!channel) {
      const listeners = new Map<ChannelListener['onEvent'], ChannelListener['onError']>()
      const controller = new AbortController()
      let sequence = input.afterSequence ?? 0, replaying = false
      const pending = new Map<number, ServerFrame>()
      const subscribe = (afterSequence?: number) => this.request({ type: 'channel.subscribe', namespace: 'dsh_remote', channel_ref: ref,
        ...wireTarget(input.target), ...(afterSequence === undefined ? {} : { after_seq: afterSequence }),
      }, 'channel.subscribed', controller.signal)
      const failed = (error: Error) => { for (const listener of listeners.values()) listener?.(error) }
      const current: SharedChannel = channel = { listeners, controller, ready: Promise.resolve(), recover: () => {
        if (replaying || controller.signal.aborted) return
        replaying = true
        void (async () => {
          await this.request({ type: 'channel.unsubscribe', namespace: 'dsh_remote', channel_ref: ref }, 'channel.unsubscribed', controller.signal)
          try { await subscribe(sequence) }
          catch (error) {
            if (!(error instanceof DshRemoteError) || error.code !== 'REPLAY_GAP') throw error
            pending.clear(); sequence = 0
            failed(error) // Only logical consumers recover their active data.
            await subscribe()
          }
        })().catch(error => {
          if (controller.signal.aborted) return
          if (input.target.sessionChannel) {
            this.failConnection(asDshRemoteError(error), false)
          } else {
            failed(error)
          }
        }).finally(() => { replaying = false })
      }, receive: (frame: ServerFrame) => {
        const next = frame.seq as number
        if (next <= sequence) return
        if (sequence && next !== sequence + 1) {
          if (pending.size >= 256) { pending.clear(); sequence = next - 1; failed(new DshRemoteError('REPLAY_GAP', '会话增量积压超限，请恢复历史', true)) }
          else { pending.set(next, frame); current.recover(); return }
        }
        sequence = next

        const source = frame.event as Record<string, unknown>
        if (source.payload === null || typeof source.payload !== 'object' || Array.isArray(source.payload)
          || (source.sender_role !== 'host' && source.sender_role !== 'controller' && source.sender_role !== 'service')
          || (!input.target.sessionChannel && source.runtime_ref !== input.target.runtimeRef) || !validRef(source.runtime_ref)
          || !positiveInteger(source.accepted_at) || !Number.isSafeInteger(source.target_host_lease_generation)
          || (source.target_host_lease_generation as number) < 0) return
        const metadata: DshRemoteTrustedEventMetadata = {
          senderRole: source.sender_role, runtimeRef: source.runtime_ref, acceptedAtMillis: source.accepted_at,
          targetHostLeaseGeneration: source.target_host_lease_generation as number,
          ...(positiveInteger(source.seq) ? { transportSequence: source.seq } : {}),
        }
        for (const [listener, onError] of [...listeners]) {
          try { listener(source.payload as DshRemoteRealtimePayload, metadata) }
          catch (error) { onError?.(error instanceof Error ? error : new Error(String(error))) }
        }
        if (positiveInteger(source.seq)) this.send({ type: 'channel.ack', request_id: randomUUID(), namespace: 'dsh_remote', channel_ref: ref, seq: source.seq })
        const buffered = pending.get(sequence + 1)
        if (buffered) { pending.delete(sequence + 1); current.receive(buffered) }
      } }
      // Install before subscribing: replay frames can precede the subscribe ACK.
      this.channelListeners.set(ref, current)
      this.diagnostic('wire_subscribe_started', { runtime_ref: input.target.runtimeRef, after_seq: input.afterSequence })
      current.ready = subscribe(input.afterSequence).then(subscribed => {
        this.diagnostic('wire_subscribe_finished', { runtime_ref: input.target.runtimeRef, after_seq: input.afterSequence,
          server_seq: subscribed.seq, duplicate: subscribed.duplicate === true, connection_generation: this.connectionGeneration })
      }).catch(error => { if (this.channelListeners.get(ref) === current) this.channelListeners.delete(ref); throw error })
    }
    const current = channel
    current.listeners.set(input.onEvent, input.onError)
    let unsubscribed = false
    const unsubscribe = () => {
      if (unsubscribed) return
      unsubscribed = true
      input.signal.removeEventListener('abort', unsubscribe)
      current.listeners.delete(input.onEvent)
      if (generation !== this.lifecycleGeneration || this.channelListeners.get(ref) !== current || current.listeners.size) return
      this.channelListeners.delete(ref)
      current.controller.abort()
      try { if (this.socket?.readyState === 1) this.send({ type: 'channel.unsubscribe', request_id: randomUUID(), namespace: 'dsh_remote', channel_ref: ref }) }
      catch { /* Socket teardown owns disconnected resources. */ }
    }
    input.signal.addEventListener('abort', unsubscribe, { once: true })
    try {
      await current.ready
      input.signal.throwIfAborted()
      if (generation !== this.lifecycleGeneration) throw new DshRemoteError('REMOTE_TRANSPORT_FAILED', '订阅所属连接已失效', true)
      return unsubscribe
    } catch (error) { unsubscribe(); throw error }
  }

  async publish(input: {
    target: DshRemoteRuntimeTarget
    commandId: string
    direction: DshRemotePublishDirection
    payload: DshRemoteRealtimePayload
    signal: AbortSignal
  }): Promise<{ sequence: number }> {
    validateTarget(input.target, false)
    if (!validRef(input.commandId)) throw new DshRemoteError('REMOTE_REQUEST_INVALID', 'Realtime command_id 无效')
    const senderRole = input.target.hostProfileRef === '' ? 'controller' : 'host'
    assertDshRemoteFramesFit({
      target: input.target, commandId: input.commandId, direction: input.direction,
      payload: input.payload, senderRole,
    })
    const publishOnce = async (): Promise<ServerFrame> => {
      await this.reservePublishSlot(input.signal)
      return await this.request({
        type: 'channel.publish', namespace: 'dsh_remote', channel_ref: channelRef(input.target),
        ...wireTarget(input.direction !== 'request' && this.serviceLeaseGeneration > 0
          ? { ...input.target, hostLeaseGeneration: this.serviceLeaseGeneration } : input.target), direction: input.direction,
        command_id: input.commandId, payload: input.payload,
      }, 'channel.published', input.signal)
    }
    const isFragment = input.payload.protocol === 'dsh.remote-fragment' && input.payload.kind === 'fragment'
    const publish = async (): Promise<ServerFrame> => {
      const maxRetries = isFragment ? 6 : 0
      let attempt = 0
      while (true) {
        const connGen = this.connectionGeneration
        try { return await publishOnce() }
        catch (error) {
          const retryableBackpressure = isFragment
            && attempt < maxRetries
            && !input.signal.aborted
            && connGen > 0
            && this.connectionGeneration === connGen
            && this.socket !== undefined
            && error instanceof DshRemoteError
            && error.retryable
            && error.details.timeout !== true
            && (error.code === 'REMOTE_TRANSPORT_FAILED' || String(error.code) === 'BACKPRESSURE')
          if (!retryableBackpressure) throw error
          attempt += 1
          const backoff = Math.min(1_000, this.fragmentBackpressureRetryBaseMillis * attempt)
          const target = this.currentMillis() + backoff
          if (target > this.publishCooldownUntil) this.publishCooldownUntil = target
          await this.sleepWithAbort(backoff, input.signal)
        }
      }
    }
    const generation = this.serviceLeaseGeneration
    let frame: ServerFrame
    try { frame = await publish() }
    catch (error) {
      if (!(error instanceof DshRemoteError) || error.code !== 'HOST_GENERATION_STALE' || input.direction === 'request' || generation <= 0) throw error
      // Realtime rejected this publish before accepting it. Wait for its existing
      // lease pump, then reuse the command id; never resend an uncertain command.
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(this.requestTimeoutMillis)])
      await new Promise<void>((resolve, reject) => {
        const finish = (failure?: unknown) => { stopLease(); stopDisconnect(); signal.removeEventListener('abort', abort); failure ? reject(failure) : resolve() }
        const changed = (next: number) => { if (next !== generation) finish(next > 0 ? undefined : error) }
        const stopLease = this.subscribeHostLease(changed)
        const stopDisconnect = this.subscribeDisconnect(finish)
        const abort = () => finish(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort(); else changed(this.serviceLeaseGeneration)
      })
      frame = await publish()
    }
    const payload = input.payload
    if (payload.operation !== 'session.native' && payload.kind !== 'event' && payload.kind !== 'fragment') this.diagnostic('wire_publish_ack', {
      runtime_ref: input.target.runtimeRef, command_id: input.commandId,
      request_ref: payload.request_ref, operation: payload.operation,
      server_seq: frame.seq, duplicate: frame.duplicate === true,
      lease_generation: input.target.hostLeaseGeneration, connection_generation: this.connectionGeneration,
    })
    return { sequence: positive(frame, 'seq') }
  }

  private async request(frame: Record<string, unknown>, expectedType: string, signal: AbortSignal): Promise<ServerFrame> {
    signal.throwIfAborted()
    const requestId = randomUUID()
    const response = this.waitForRequest(requestId, expectedType, signal)
    try {
      this.send({ ...frame, request_id: requestId })
    } catch (error) {
      // The waiter must be installed before send because a test socket (and a
      // sufficiently fast in-process transport) may answer synchronously. If
      // send itself fails, however, leaving that waiter behind turns the next
      // channel abort into an unhandled rejection and can terminate DSH via
      // app-boot's fail-loud handler.
      const waiter = this.waiters.get(requestId)
      if (waiter !== undefined) {
        this.waiters.delete(requestId)
        waiter.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    try {
      return await response
    } catch (error) {
      this.diagnostic('wire_request_failed', {
        frame_type: frame.type, request_id: requestId, runtime_ref: frame.channel_ref,
        error_code: error instanceof DshRemoteError ? error.code : 'REMOTE_TRANSPORT_FAILED',
      })
      throw error
    }
  }

  private waitForRequest(requestId: string, expectedType: string, signal: AbortSignal): Promise<ServerFrame> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => { this.waiters.delete(requestId); cleanup(); reject(signal.reason) }
      const timer = setTimeout(() => {
        this.waiters.delete(requestId)
        cleanup()
        reject(new DshRemoteError('REMOTE_TRANSPORT_FAILED', `Realtime ${expectedType} 响应超时`, true, { timeout: true }))
      }, this.requestTimeoutMillis)
      timer.unref()
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.set(requestId, {
        resolve: frame => {
          cleanup()
          if (frame.type !== expectedType) reject(remoteError(frame))
          else resolve(frame)
        },
        reject: error => { cleanup(); reject(error) },
      })
    })
  }

  private waitForType(type: string, signal: AbortSignal): Promise<ServerFrame> {
    return this.waitForRequest(`@type:${type}`, type, signal)
  }

  private receive(data: unknown): void {
    let frame: ServerFrame
    try {
      const raw = typeof data === 'string' ? data : data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : String(data)
      if (Buffer.byteLength(raw) > DSH_REMOTE_MAX_FRAME_BYTES) return
      const parsed = JSON.parse(raw) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== 'string') return
      frame = parsed as ServerFrame
    } catch { return }
    if (remoteDiagnosticsEnabled) {
      console.info('dsh-arkme: remote_wire_frame', {
        type: frame.type,
        requestRef: diagnosticRef(frame.request_id),
        channelRef: diagnosticRef(frame.channel_ref),
        fields: Object.keys(frame).sort(),
      })
    }
    if (!validServerFrame(frame)) {
      this.diagnostic('wire_frame_rejected', { frame_type: frame.type, request_id: frame.request_id, reason: 'invalid_server_frame' })
      if (remoteDiagnosticsEnabled) {
        console.warn('dsh-arkme: remote_wire_frame_rejected', {
          type: frame.type,
          requestRef: diagnosticRef(frame.request_id),
          fields: Object.keys(frame).sort(),
        })
      }
      return
    }
    if (this.connectionGeneration > 0) this.touchLiveness()
    if (frame.type === 'connection.replaced') {
      this.failConnection(new DshRemoteError('CONNECTION_REPLACED', 'Realtime 连接已被同一客户端的新连接替换', false), false)
      return
    }
    const requestId = frame.request_id
    const waiterKey = typeof requestId === 'string' && this.waiters.has(requestId) ? requestId : `@type:${frame.type}`
    const waiter = this.waiters.get(waiterKey)
    if (waiter !== undefined) {
      this.waiters.delete(waiterKey)
      waiter.resolve(frame)
      return
    }
    if (frame.type === 'error') {
      this.diagnostic('wire_server_error', { request_id: requestId, runtime_ref: frame.channel_ref, error_code: frame.code })
      const channel = typeof frame.channel_ref === 'string' ? this.channelListeners.get(frame.channel_ref) : undefined
      if (channel) {
        if (frame.code === 'REPLAY_GAP') channel.recover()
        else for (const listener of channel.listeners.values()) listener?.(remoteError(frame))
      } else if (frame.channel_ref === undefined) this.failConnection(remoteError(frame), false)
      return
    }
    if ((frame.type === 'service.registered' || frame.type === 'service.unregistered')
      && frame.namespace === 'dsh_remote' && frame.service === 'host') {
      if (frame.type === 'service.registered' && !positiveInteger(frame.service_lease_generation)) return
      this.serviceLeaseGeneration = frame.type === 'service.registered' ? frame.service_lease_generation as number : 0
      for (const listener of this.leaseListeners) listener(this.serviceLeaseGeneration)
      return
    }
    if (frame.type === 'channel.event' && typeof frame.channel_ref === 'string') {
      this.lastChannelEventAt = (this.options.now ?? (() => performance.now()))()
      this.lastChannelSequence = frame.seq as number
      const listener = this.channelListeners.get(frame.channel_ref)
      const event = frame.event as Record<string, unknown>
      const payload = event.payload as Record<string, unknown> | undefined
      if ((event.sender_role !== 'host' && payload?.operation !== 'session.native') || listener === undefined) this.diagnostic('wire_event_received', {
        runtime_ref: frame.channel_ref, transport_seq: frame.seq,
        request_ref: payload?.request_ref, operation: payload?.operation,
        sender_role: event.sender_role, listener_ready: listener !== undefined,
        target_lease_generation: event.target_host_lease_generation, lease_generation: this.serviceLeaseGeneration,
      })
      listener?.receive(frame)
    }
  }

  private failConnection(error: DshRemoteError, expected: boolean): void {
    const socket = this.socket
    this.lifecycleGeneration += 1
    if (this.livenessTimer !== undefined) clearTimeout(this.livenessTimer)
    this.livenessTimer = undefined
    this.stopHeartbeat?.()
    this.stopHeartbeat = undefined
    if (!expected && socket !== undefined) this.diagnostic('transport_closed', {
      connection_generation: this.connectionGeneration, error_code: error.code, ...error.details,
    })
    if (socket !== undefined && this.onError !== undefined) socket.removeEventListener('error', this.onError)
    this.onError = undefined
    if (socket !== undefined && this.onMessage !== undefined) socket.removeEventListener('message', this.onMessage)
    if (socket !== undefined && this.onClose !== undefined) socket.removeEventListener('close', this.onClose)
    this.socket = undefined
    this.onMessage = undefined
    this.onClose = undefined
    this.connectionGeneration = 0
    this.serviceLeaseGeneration = 0
    try {
      if (!expected) socket?.terminate()
      else socket?.close(1000, 'remote host stopped')
    } catch { /* Already-invalid adapters cannot prevent local waiter cleanup. */ }
    for (const waiter of this.waiters.values()) waiter.reject(error)
    this.waiters.clear()
    for (const channel of this.channelListeners.values()) channel.controller.abort(error)
    this.channelListeners.clear()
    this.lastChannelEventAt = undefined
    this.lastChannelSequence = 0
    this.lastHeartbeatDiagnosticAt = 0
    this.recentPublishAt.length = 0
    this.publishCooldownUntil = 0
    if (!expected) for (const listener of this.disconnectListeners) listener(error)
  }

  private currentMillis(): number {
    return this.options.now ? this.options.now() : Date.now()
  }

  private async reservePublishSlot(signal: AbortSignal): Promise<void> {
    while (true) {
      signal.throwIfAborted()
      const now = this.currentMillis()
      if (this.publishCooldownUntil > now) {
        await this.sleepWithAbort(Math.max(10, this.publishCooldownUntil - now), signal)
        continue
      }
      while (this.recentPublishAt.length > 0 && now - this.recentPublishAt[0]! >= this.publishQuotaWindowMillis) {
        this.recentPublishAt.shift()
      }
      if (this.recentPublishAt.length < this.publishQuotaPerWindow) {
        this.recentPublishAt.push(now)
        return
      }
      const waitMs = Math.max(10, (this.recentPublishAt[0]! + this.publishQuotaWindowMillis) - now)
      await this.sleepWithAbort(waitMs, signal)
    }
  }

  private sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
      timer.unref()
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private send(frame: Record<string, unknown>): void {
    if (this.socket === undefined || this.socket.readyState !== 1) throw new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'Realtime 尚未连接', true)
    const encoded = JSON.stringify(frame)
    if (Buffer.byteLength(encoded) > DSH_REMOTE_MAX_FRAME_BYTES) throw new DshRemoteError('REMOTE_REQUEST_INVALID', 'Realtime frame 超过 60KiB')
    this.socket.send(encoded)
  }

  private diagnostic(event: string, fields: Record<string, unknown>): void {
    try { this.options.onDiagnostic?.(event, fields) } catch { /* Observability must not affect transport state. */ }
  }

}
