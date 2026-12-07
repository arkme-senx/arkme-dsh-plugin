import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmeRemoteRealtimeTransport,
  dshRemoteFrameByteLengths,
  type DshRemoteSocketLike,
} from '../src/dsh-remote/realtime-transport.js'
import { DshSessionChannelHost } from '../src/dsh-remote/session-channel.js'
import { DshRemoteError } from '../src/dsh-remote/errors.js'
import type { DshRemoteRuntimeTarget } from '../src/dsh-remote/types.js'

const preRegistrationTarget: DshRemoteRuntimeTarget = {
  runtimeRef: 'runtime-test-01',
  hostProfileRef: 'profile-test',
  hostClientRef: 'host-client-test',
  hostLeaseGeneration: 0,
}
const target: DshRemoteRuntimeTarget = { ...preRegistrationTarget, hostLeaseGeneration: 29 }

class FakeSocket implements DshRemoteSocketLike {
  readyState = 0
  readonly sent: string[] = []
  sendFailure: Error | undefined
  terminated = false
  heartbeat: (() => void) | undefined
  subscribeHeartbeat(listener: () => void): () => void { this.heartbeat = listener; return () => { this.heartbeat = undefined } }
  terminate(): void { this.terminated = true; this.readyState = 3 }
  private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>()

  open(): void { this.readyState = 1; this.emit('open', {}) }
  send(data: string): void {
    if (this.sendFailure !== undefined) {
      const error = this.sendFailure
      this.sendFailure = undefined
      throw error
    }
    this.sent.push(data)
    const frame = JSON.parse(data) as Record<string, unknown>
    const requestId = frame.request_id
    if (frame.type === 'connection.open') this.reply({ type: 'connection.ready', connection_generation: 11 })
    else if (frame.type === 'service.register') this.reply({
      type: 'service.registered', request_id: requestId, namespace: 'dsh_remote', service: 'host',
      protocol: 'dsh.remote', protocol_major: 1, connection_generation: 11, service_lease_generation: 29,
    })
    else if (frame.type === 'service.unregister') this.reply({
      type: 'service.unregistered', request_id: requestId, namespace: 'dsh_remote', service: 'host',
      protocol: 'dsh.remote', protocol_major: 1,
    })
    else if (frame.type === 'channel.subscribe') this.reply({
      type: 'channel.subscribed', request_id: requestId, namespace: 'dsh_remote',
      channel_ref: frame.channel_ref, seq: 1,
    })
    else if (frame.type === 'channel.publish') this.reply({
      type: 'channel.published', request_id: requestId, namespace: 'dsh_remote',
      channel_ref: frame.channel_ref, seq: 2,
    })
  }
  remoteEvent(payload: Record<string, unknown>, generation = 29): void {
    this.serverFrame({
      type: 'channel.event', namespace: 'dsh_remote', channel_ref: target.runtimeRef, seq: 3,
      event: {
        channel_ref: target.runtimeRef, command_id: 'command-controller-01', seq: 3,
        sender_role: 'controller', runtime_ref: target.runtimeRef, accepted_at: 1_000,
        target_host_lease_generation: generation, payload, created_at: 1_000,
      },
    })
  }
  serverFrame(frame: Record<string, unknown>): void { this.emit('message', { data: JSON.stringify(frame) }) }
  close(): void { this.readyState = 3 }
  addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: { data?: unknown }) => void): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }
  removeEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: { data?: unknown }) => void): void {
    this.listeners.get(type)?.delete(listener)
  }
  private reply(frame: Record<string, unknown>): void { queueMicrotask(() => { this.serverFrame(frame) }) }
  private emit(type: string, event: { data?: unknown }): void { for (const listener of this.listeners.get(type) ?? []) listener(event) }
}

async function connectedTransport(): Promise<{
  socket: FakeSocket
  transport: ArkmeRemoteRealtimeTransport
  controller: AbortController
  signal: AbortSignal
}> {
  const socket = new FakeSocket()
  const transport = new ArkmeRemoteRealtimeTransport(() => socket)
  const controller = new AbortController()
  const connected = transport.connect({ profileRef: target.hostProfileRef, clientRef: target.hostClientRef, signal: controller.signal })
  setTimeout(() => { socket.open() }, 0)
  await connected
  return { socket, transport, controller, signal: controller.signal }
}

describe('Realtime login-only remote transport wire', () => {
  it('correlates cursors, receipts, publish ACKs and heartbeats without message bodies', async () => {
    const socket = new FakeSocket()
    const rows: Array<Record<string, unknown>> = []
    let now = 60_000
    const transport = new ArkmeRemoteRealtimeTransport(() => socket, 10_000, {
      now: () => now, onDiagnostic: (phase, fields) => rows.push({ phase, ...fields }),
    })
    const signal = new AbortController().signal
    const connected = transport.connect({ profileRef: target.hostProfileRef, clientRef: target.hostClientRef, signal })
    setTimeout(() => { socket.open() }, 0)
    await connected
    await transport.subscribe({ target: preRegistrationTarget, afterSequence: 5861, onEvent: () => undefined, signal })
    await transport.registerHost({ runtimeRef: target.runtimeRef, capabilities: ['session.create'], signal })
    socket.remoteEvent({ operation: 'session.create', request_ref: 'create-01', body: { text: 'secret-text' } })
    await transport.publish({ target, commandId: 'reply-01', direction: 'response', payload: { operation: 'session.create', request_ref: 'create-01', result: { token: 'secret-token' } }, signal })
    socket.heartbeat?.()
    socket.heartbeat?.()
    expect(rows).toContainEqual(expect.objectContaining({ phase: 'wire_subscribe_finished', after_seq: 5861, server_seq: 1 }))
    expect(rows).toContainEqual(expect.objectContaining({ phase: 'wire_event_received', request_ref: 'create-01', transport_seq: 3, listener_ready: true, target_lease_generation: 29 }))
    expect(rows).toContainEqual(expect.objectContaining({ phase: 'wire_publish_ack', request_ref: 'create-01', command_id: 'reply-01', server_seq: 2 }))
    expect(rows.filter(row => row.phase === 'wire_heartbeat')).toHaveLength(1)
    now += 30_000
    socket.heartbeat?.()
    expect(rows.at(-1)).toMatchObject({ phase: 'wire_heartbeat', channel_count: 1, last_transport_seq: 3, last_channel_event_age_ms: 30_000 })
    expect(JSON.stringify(rows)).not.toMatch(/secret-text|secret-token/)
    await transport.disconnect()
  })

  it('fails a silent pre-open socket instead of blocking Host startup', async () => {
    const socket = new FakeSocket()
    const transport = new ArkmeRemoteRealtimeTransport(() => socket, 1_000)
    await expect(transport.connect({
      profileRef: target.hostProfileRef, clientRef: target.hostClientRef, signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_FAILED', retryable: true })
    expect(socket.readyState).toBe(3)
  })

  it('subscribes before registration and sends no Grant/authorization fields', async () => {
    const { socket, transport, signal } = await connectedTransport()
    await transport.subscribe({ target: preRegistrationTarget, onEvent: () => undefined, signal })
    await expect(transport.registerHost({ runtimeRef: target.runtimeRef, capabilities: ['session.list'], signal }))
      .resolves.toEqual({ serviceLeaseGeneration: 29 })
    const frames = socket.sent.map(value => JSON.parse(value) as Record<string, unknown>)
    const subscribe = frames.find(frame => frame.type === 'channel.subscribe')!
    const register = frames.find(frame => frame.type === 'service.register')!
    expect(frames.indexOf(subscribe)).toBeLessThan(frames.indexOf(register))
    expect(subscribe).toMatchObject({
      channel_ref: target.runtimeRef, runtime_ref: target.runtimeRef,
      host_profile_ref: target.hostProfileRef, host_client_ref: target.hostClientRef,
      host_lease_generation: 0,
    })
    expect(register).toMatchObject({ descriptor: { runtime_ref: target.runtimeRef, capabilities: ['session.list'] } })
    expect(JSON.stringify(frames)).not.toMatch(/grant|authorization_ref|remote_auth_epoch|credential_ref/)
  })

  it('publishes against the exact positive Host lease and enforces the complete 60 KiB frame', async () => {
    const { socket, transport, signal } = await connectedTransport()
    await expect(transport.publish({
      target, commandId: 'command-small', direction: 'response',
      payload: { blob: 'x'.repeat(40 * 1024) }, signal,
    })).resolves.toEqual({ sequence: 2 })
    expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
      runtime_ref: target.runtimeRef, host_profile_ref: target.hostProfileRef,
      host_client_ref: target.hostClientRef, host_lease_generation: 29,
    })
    await expect(transport.publish({
      target, commandId: 'command-large', direction: 'response',
      payload: { blob: 'x'.repeat(60 * 1024) }, signal,
    })).rejects.toThrow(/publish\/event frame.*60KiB/)
  })

  it('removes the response waiter when socket send fails before channel abort', async () => {
    const { socket, transport, controller, signal } = await connectedTransport()
    socket.sendFailure = new DshRemoteError('REMOTE_TRANSPORT_FAILED', 'socket send failed', true)

    await expect(transport.publish({
      target, commandId: 'command-send-failure', direction: 'response', payload: { text: 'test' }, signal,
    })).rejects.toMatchObject({ code: 'REMOTE_TRANSPORT_FAILED', message: 'socket send failed' })
    expect((transport as unknown as { waiters: Map<string, unknown> }).waiters.size).toBe(0)

    // A later channel shutdown must not reject an orphaned response Promise.
    controller.abort()
    await Promise.resolve()
  })

  it('keeps a maximum typed read projection inside publish and delivery wrappers', () => {
    const payload = {
      protocol: 'dsh.remote', protocol_major: 1, kind: 'response', request_ref: 'r'.repeat(128),
      status: 'completed', host_generation: Number.MAX_SAFE_INTEGER, issued_at: Number.MAX_SAFE_INTEGER,
      operation: 'snapshot.get', body: {}, result: { blob: '四'.repeat(13_000) },
    }
    const sizes = dshRemoteFrameByteLengths({
      target: { ...target, runtimeRef: 'r'.repeat(128), hostProfileRef: 'p'.repeat(128), hostClientRef: 'c'.repeat(128) },
      commandId: `response_${'r'.repeat(119)}`, direction: 'response', payload, senderRole: 'host',
    })
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(40 * 1024)
    expect(sizes.publish).toBeLessThanOrEqual(60 * 1024)
    expect(sizes.event).toBeLessThanOrEqual(60 * 1024)
  })

  it('accepts flattened trusted metadata and ACKs the outer sequence', async () => {
    const { socket, transport, signal } = await connectedTransport()
    const received: Array<{ payload: Record<string, unknown>; metadata: Record<string, unknown> }> = []
    await transport.subscribe({
      target: preRegistrationTarget,
      afterSequence: 2,
      onEvent: (payload, metadata) => { received.push({ payload, metadata }) },
      signal,
    })
    socket.remoteEvent({ protocol: 'dsh.remote', protocol_major: 1, kind: 'request' })
    expect(received).toEqual([{
      payload: { protocol: 'dsh.remote', protocol_major: 1, kind: 'request' },
      metadata: {
        senderRole: 'controller', runtimeRef: target.runtimeRef, acceptedAtMillis: 1_000,
        targetHostLeaseGeneration: 29, transportSequence: 3,
      },
    }])
    expect(socket.sent.map(value => JSON.parse(value))).toContainEqual(expect.objectContaining({
      type: 'channel.ack', channel_ref: target.runtimeRef, seq: 3,
    }))
  })

  it('fails the physical connection when Realtime replaces the same client', async () => {
    const { socket, transport } = await connectedTransport()
    const disconnected: Array<{ code?: string; retryable?: boolean }> = []
    transport.subscribeDisconnect(error => {
      disconnected.push(error instanceof DshRemoteError ? { code: error.code, retryable: error.retryable } : {})
    })
    socket.serverFrame({ type: 'connection.replaced', connection_generation: 12 })
    expect(socket.readyState).toBe(3)
    expect(disconnected).toEqual([{ code: 'CONNECTION_REPLACED', retryable: false }])
  })

  it('keeps the physical connection when an unrelated logical subscription reports an error', async () => {
    const { socket, transport } = await connectedTransport()
    const disconnected: Array<{ code?: string; retryable?: boolean }> = []
    transport.subscribeDisconnect(error => {
      disconnected.push(error instanceof DshRemoteError ? { code: error.code, retryable: error.retryable } : {})
    })

    socket.serverFrame({
      type: 'error', channel_ref: target.runtimeRef,
      code: 'REPLAY_GAP', message: 'live channel sequence gap detected', retryable: true,
    })

    expect(socket.readyState).toBe(1)
    expect(disconnected).toEqual([])
    await transport.disconnect()
  })
})


afterEach(() => { vi.useRealTimers() })

describe('remote transport liveness', () => {
  it('expires an OPEN socket without a close callback and releases its timers', async () => {
    vi.useFakeTimers()
    const pending = connectedTransport()
    await vi.advanceTimersByTimeAsync(0)
    const { transport, socket } = await pending
    const disconnected = vi.fn()
    transport.subscribeDisconnect(disconnected)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(socket.terminated).toBe(true)
    expect(disconnected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'REMOTE_TRANSPORT_FAILED', details: expect.objectContaining({ reason: 'liveness_expired' }) }))
    await transport.disconnect()
    expect(vi.getTimerCount()).toBe(0)
    expect(socket.heartbeat).toBeUndefined()
  })

  it('uses received server heartbeats rather than outgoing traffic as liveness', async () => {
    vi.useFakeTimers()
    const pending = connectedTransport()
    await vi.advanceTimersByTimeAsync(0)
    const { transport, socket } = await pending
    await vi.advanceTimersByTimeAsync(40_000)
    socket.heartbeat?.()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(socket.terminated).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(socket.terminated).toBe(true)
    await transport.disconnect()
  })
})


it('does not let an old subscription cleanup remove a replacement connection subscription', async () => {
  const first = new FakeSocket()
  const second = new FakeSocket()
  let socket = first
  const transport = new ArkmeRemoteRealtimeTransport(() => socket)
  const input = { profileRef: target.hostProfileRef, clientRef: target.hostClientRef, signal: new AbortController().signal }
  let connecting = transport.connect(input)
  setTimeout(() => first.open(), 0)
  await connecting
  const oldUnsubscribe = await transport.subscribe({ target, onEvent: () => undefined, signal: input.signal })
  socket = second
  connecting = transport.connect(input)
  setTimeout(() => second.open(), 0)
  await connecting
  const received = vi.fn()
  await transport.subscribe({ target, onEvent: received, signal: input.signal })
  oldUnsubscribe()
  second.remoteEvent({ kind: 'test' })
  expect(received).toHaveBeenCalledOnce()
  expect(second.sent.some(x => JSON.parse(x).type === 'channel.unsubscribe')).toBe(false)
  await transport.disconnect()
})

it.each(['closing', 'send-race'])('releases a subscription safely during %s without leaking its listener', async mode => {
  const { transport, socket } = await connectedTransport()
  const controller = new AbortController(), received = vi.fn()
  const stop = await transport.subscribe({ target, onEvent: received, signal: controller.signal })
  if (mode === 'closing') socket.readyState = 2
  else socket.sendFailure = new Error('connection closed during send')
  controller.abort()
  expect(stop).not.toThrow()
  socket.remoteEvent({ kind: 'late' })
  expect(received).not.toHaveBeenCalled()
  expect(socket.sent.some(frame => JSON.parse(frame).type === 'channel.unsubscribe')).toBe(false)
  await transport.disconnect()
})

it('keeps one liveness timer across 24 simulated hours of idle server heartbeats', async () => {
  vi.useFakeTimers()
  const pending = connectedTransport()
  await vi.advanceTimersByTimeAsync(0)
  const { transport, socket } = await pending
  for (let tick = 0; tick < 24 * 60 * 3; tick++) {
    await vi.advanceTimersByTimeAsync(20_000)
    socket.heartbeat?.()
  }
  expect(socket.terminated).toBe(false)
  expect(vi.getTimerCount()).toBe(1)
  await transport.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})


it('an already-aborted request never writes a frame or creates a response waiter', async () => {
  const { transport, socket, controller, signal } = await connectedTransport()
  const before = socket.sent.length
  controller.abort(new Error('scope ended'))
  await expect(transport.registerHost({ runtimeRef: target.runtimeRef, capabilities: ['session.list'], signal })).rejects.toThrow('scope ended')
  expect(socket.sent).toHaveLength(before)
  await transport.disconnect()
})


it('receives session events from different Host leases on one account channel', async () => {
  const { transport, socket, signal } = await connectedTransport(), receive = vi.fn()
  const observer = { runtimeRef: 'sessions_v1', hostProfileRef: 'observer', hostClientRef: 'observer', hostLeaseGeneration: 0, sessionChannel: true }
  try {
    await transport.subscribe({ target: observer, onEvent: receive, signal })
    let sequence = 0
    for (const [runtime, epoch] of [['runtime-A', 3], ['runtime-B', 7]] as const) socket.serverFrame({
      type: 'channel.event', namespace: 'dsh_remote', channel_ref: 'sessions_v1', seq: ++sequence,
      event: { sender_role: 'host', runtime_ref: runtime, accepted_at: 1000, target_host_lease_generation: epoch, seq: sequence, payload: { sessionRef: 'same-session' } },
    })
    expect(receive).toHaveBeenCalledTimes(2)
    expect(receive.mock.calls.map(call => call[1].runtimeRef)).toEqual(['runtime-A', 'runtime-B'])
    await expect(transport.publish({ target: observer, commandId: 'send-without-owner', direction: 'request', payload: { sessionRef: 'same-session' }, signal })).resolves.toEqual({ sequence: 2 })
  } finally { await transport.disconnect() }
})


it('updates a recovered service lease without replacing the account socket or subscriptions', async () => {
  const { socket, transport, signal } = await connectedTransport()
  const disconnected = vi.fn(), changed = vi.fn()
  transport.subscribeDisconnect(disconnected); transport.subscribeHostLease(changed)
  try {
    await transport.subscribe({ target: preRegistrationTarget, onEvent: () => undefined, signal })
    await transport.registerHost({ runtimeRef: target.runtimeRef, capabilities: ['session.list'], signal })
    socket.serverFrame({ type: 'service.registered', request_id: 'lease-recovered-30', namespace: 'dsh_remote', service: 'host',
      protocol: 'dsh.remote', protocol_major: 1, connection_generation: 11, service_lease_generation: 30 })
    await transport.publish({ target, commandId: 'recovered-reply', direction: 'event', payload: {}, signal })
    const frames = socket.sent.map(raw => JSON.parse(raw))
    expect(frames.filter(frame => frame.type === 'channel.subscribe')).toHaveLength(1)
    expect(frames.filter(frame => frame.type === 'connection.open')).toHaveLength(1)
    expect(frames.find(frame => frame.command_id === 'recovered-reply').host_lease_generation).toBe(30)
    expect(changed).toHaveBeenCalledWith(30)
    expect(disconnected).not.toHaveBeenCalled()
  } finally { await transport.disconnect() }
})


it('retries only a definitely rejected publish after lease recovery with the same command id', async () => {
  const { socket, transport, signal } = await connectedTransport()
  const disconnected = vi.fn(); transport.subscribeDisconnect(disconnected)
  try {
    await transport.registerHost({ runtimeRef: target.runtimeRef, capabilities: ['session.list'], signal })
    const send = socket.send.bind(socket)
    let rejected = false
    socket.send = data => {
      const frame = JSON.parse(data)
      if (frame.type === 'channel.publish' && !rejected) {
        rejected = true; socket.sent.push(data)
        socket.serverFrame({ type: 'error', request_id: frame.request_id, code: 'HOST_GENERATION_STALE', message: 'expired', retryable: true })
        setTimeout(() => socket.serverFrame({ type: 'service.registered', request_id: 'lease-recovered-30', namespace: 'dsh_remote', service: 'host',
          protocol: 'dsh.remote', protocol_major: 1, connection_generation: 11, service_lease_generation: 30 }), 0)
      } else send(data)
    }
    await expect(transport.publish({ target, commandId: 'stable-command', direction: 'event', payload: {}, signal })).resolves.toEqual({ sequence: 2 })
    const publishes = socket.sent.map(raw => JSON.parse(raw)).filter(frame => frame.type === 'channel.publish')
    expect(publishes.map(frame => frame.command_id)).toEqual(['stable-command', 'stable-command'])
    expect(publishes.map(frame => frame.host_lease_generation)).toEqual([29, 30])
    expect(disconnected).not.toHaveBeenCalled()
  } finally { await transport.disconnect() }
})

it('multiplexes concurrent consumers on one account socket and only the owner closes it', async () => {
  const socket = new FakeSocket(), factory = vi.fn(() => socket)
  const transport = new ArkmeRemoteRealtimeTransport(factory)
  const owner = new AbortController(), a = new AbortController(), b = new AbortController()
  const waiting = [a, b].map(consumer => transport.whenConnected(consumer.signal))
  const connected = transport.connect({ profileRef: target.hostProfileRef, clientRef: target.hostClientRef, signal: owner.signal })
  await new Promise(resolve => setTimeout(resolve, 0)); setTimeout(() => socket.open(), 0); await connected; await Promise.all(waiting)
  const first = vi.fn(), second = vi.fn()
  const openingA = transport.subscribe({ target, signal: a.signal, onEvent: first })
  const openingB = transport.subscribe({ target, signal: b.signal, onEvent: second })
  a.abort()
  await expect(openingA).rejects.toBeDefined(); const closeB = await openingB
  socket.remoteEvent({ kind: 'event' })
  expect(first).not.toHaveBeenCalled(); expect(second).toHaveBeenCalledOnce()
  const runtimeConsumers = await Promise.all(['history', 'native', 'typed', 'directory'].map(name => transport.subscribe({
    target: { ...target, runtimeRef: name }, signal: owner.signal, onEvent: vi.fn(),
  })))
  expect(factory).toHaveBeenCalledOnce()
  expect(socket.sent.map(value => JSON.parse(value)).filter(value => value.type === 'channel.subscribe' && value.channel_ref === target.runtimeRef)).toHaveLength(1)
  closeB(); runtimeConsumers.forEach(close => close())
  expect(socket.readyState).toBe(1)
  await transport.disconnect(); expect(socket.readyState).toBe(3)
})

it('replays a channel gap on the same socket before notifying consumers of data loss', async () => {
  const { transport, socket, signal } = await connectedTransport()
  const receive = vi.fn(), failure = vi.fn()
  const targetSession = { ...target, sessionChannel: true }
  await transport.subscribe({ target: targetSession, signal, onEvent: receive, onError: failure })
  const frame = (seq: number) => socket.serverFrame({ type: 'channel.event', namespace: 'dsh_remote', channel_ref: 'sessions_v1', seq,
    event: { channel_ref: 'sessions_v1', seq, runtime_ref: target.runtimeRef, sender_role: 'host', accepted_at: 1000, target_host_lease_generation: 1, payload: { seq } } })
  frame(10); frame(12)
  const unsubscribe = socket.sent.map(value => JSON.parse(value)).findLast(value => value.type === 'channel.unsubscribe')
  socket.serverFrame({ type: 'channel.unsubscribed', request_id: unsubscribe.request_id, namespace: 'dsh_remote', channel_ref: 'sessions_v1' })
  await vi.waitFor(() => expect(socket.sent.map(value => JSON.parse(value)).some(value => value.type === 'channel.subscribe' && value.after_seq === 10)).toBe(true))
  frame(11); frame(12)
  expect(receive.mock.calls.map(([value]) => value.seq)).toEqual([10, 11, 12])
  expect(failure).not.toHaveBeenCalled(); expect(socket.readyState).toBe(1)
  await transport.disconnect()
})

it('closes the transport when it cannot restore the Host command channel', async () => {
  const { socket, transport, signal } = await connectedTransport()
  const failed = vi.fn()
  const disconnected = Promise.withResolvers<Error>()
  transport.subscribeDisconnect(disconnected.resolve)
  const host = new DshSessionChannelHost({
    transport, target: { ...preRegistrationTarget }, epoch: () => 1, native: vi.fn(), failed,
  })
  const original = socket.send.bind(socket)
  const failureReturned = Promise.withResolvers<void>()
  let serverSubscribed = true
  try {
    await host.start()
    vi.spyOn(socket, 'send').mockImplementation(raw => {
      const frame = JSON.parse(raw)
      if (frame.type === 'channel.unsubscribe') {
        serverSubscribed = false
        queueMicrotask(() => socket.serverFrame({ type: 'channel.unsubscribed', request_id: frame.request_id, namespace: 'dsh_remote', channel_ref: 'sessions_v1' }))
      } else if (frame.type === 'channel.subscribe') {
        queueMicrotask(() => {
          socket.serverFrame({ type: 'error', request_id: frame.request_id, code: 'REMOTE_TRANSPORT_FAILED', message: 'temporary subscribe failure', retryable: true })
          failureReturned.resolve()
        })
      } else original(raw)
    })
    const frame = (seq: number) => socket.serverFrame({
      type: 'channel.event', namespace: 'dsh_remote', channel_ref: 'sessions_v1', seq,
      event: { seq, runtime_ref: target.runtimeRef, accepted_at: 1000, target_host_lease_generation: 1,
        sender_role: 'service', payload: { kind: 'session.presence' } },
    })
    frame(1)
    frame(3)
    await failureReturned.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(serverSubscribed).toBe(false)
    expect(socket.readyState).toBe(3)
    await expect(disconnected.promise).resolves.toMatchObject({ code: 'REMOTE_TRANSPORT_FAILED', retryable: true })
  } finally {
    host.close()
    await transport.disconnect()
  }
})

it('paces fragmented publishes under the server namespace rate limit and retries transient backpressure with the same command id', async () => {
  const socket = new FakeSocket()
  const transport = new ArkmeRemoteRealtimeTransport(() => socket, 10_000, {
    publishQuotaPerWindow: 4,
    publishQuotaWindowMillis: 80,
    fragmentBackpressureRetryBaseMillis: 20,
  })
  const controller = new AbortController()
  const connecting = transport.connect({ profileRef: 'host-profile', clientRef: 'host-client', signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 0))
  socket.open()
  await connecting
  const originalSend = socket.send.bind(socket)
  let windowStart = 0, windowCount = 0, quotaViolations = 0, publishCount = 0
  const failOnPublish = new Set([2, 7])
  const failedCommandIds = new Set<string>()
  const retriedCommandIds: string[] = []
  socket.send = data => {
    const frame = JSON.parse(data)
    if (frame.type === 'channel.publish') {
      publishCount += 1
      if (failedCommandIds.delete(frame.command_id)) retriedCommandIds.push(frame.command_id)
      if (failOnPublish.delete(publishCount)) {
        failedCommandIds.add(frame.command_id)
        socket.sent.push(data)
        queueMicrotask(() => socket.serverFrame({
          type: 'error', request_id: frame.request_id,
          code: 'REMOTE_TRANSPORT_FAILED', message: 'namespace publish rate limit reached', retryable: true,
        }))
        return
      }
      const now = Date.now()
      if (windowStart === 0 || now - windowStart >= 60) {
        windowStart = now; windowCount = 1
      } else {
        windowCount += 1
        if (windowCount > 5) {
          quotaViolations += 1
          socket.sent.push(data)
          queueMicrotask(() => socket.serverFrame({
            type: 'error', request_id: frame.request_id,
            code: 'REMOTE_TRANSPORT_FAILED', message: 'rate limited', retryable: true,
          }))
          return
        }
      }
    }
    originalSend(data)
  }
  try {
    const fragment = (index: number) => ({
      protocol: 'dsh.remote-fragment',
      protocol_major: 1,
      kind: 'fragment',
      transfer_ref: 'tr-pace-1',
      fragment_index: index,
      fragment_count: 10,
      payload_bytes: 100,
      payload_sha256: 'abc',
      chunk: 'AAAA',
    })
    await Promise.all(Array.from({ length: 10 }, (_, idx) =>
      transport.publish({
        target,
        commandId: `frag-pace-${idx}`,
        direction: 'event',
        payload: fragment(idx),
        signal: controller.signal,
      })))
    expect(quotaViolations).toBe(0)
    expect(retriedCommandIds).toHaveLength(2)
  } finally {
    await transport.disconnect()
  }
})
