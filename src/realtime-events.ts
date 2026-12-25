import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { ArkmeOutgoingCallBroker } from './outgoing-call-broker.js'
import { ARKME_RUNTIME_INSTANCE_ID } from './runtime-instance.js'
import type { ArkmeService } from './arkme-service.js'
import type { ArkmeChatClientEvent } from './types.js'
import { isOriginTrusted } from './web-cookie-session-store.js'

const HEARTBEAT_MS = 20_000

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function eventFrame(event: ArkmeChatClientEvent, extra?: Record<string, unknown>): string {
  return JSON.stringify({ ...event, providerInstanceId: ARKME_RUNTIME_INSTANCE_ID, ...extra })
}

function resolveOwnedOutgoingCallBroker(service: ArkmeService): ArkmeOutgoingCallBroker | undefined {
  const candidate = (service as unknown as { outgoingCall?: { broker?: unknown } }).outgoingCall?.broker
  return candidate instanceof ArkmeOutgoingCallBroker ? candidate : undefined
}

/** Host-owned, receive-only event transport; no business commands or credentials. */
export class ArkmeRealtimeEvents {
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false })
  private readonly awaitingPong = new Set<WebSocket>()
  private readonly unsubscribe: () => void
  private readonly unsubscribeCallIntents: () => void
  private readonly heartbeat: ReturnType<typeof setInterval>
  private closed = false

  constructor(
    private readonly service: ArkmeService,
    private readonly options: {
      expectedPort: number
      allowNonLoopback: boolean
      allowedOrigins?: readonly string[]
      authorizeUpgrade?: (req: IncomingMessage) => boolean | Promise<boolean>
      onClientsChanged?: (count: number) => void
      outgoingCallBroker?: ArkmeOutgoingCallBroker
    },
  ) {
    this.unsubscribe = service.subscribeChatRealtime(event => {
      const frame = eventFrame(event)
      for (const client of this.server.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(frame)
      }
    })
    const ownedBroker = options.outgoingCallBroker ?? resolveOwnedOutgoingCallBroker(service)
    this.unsubscribeCallIntents = ownedBroker === undefined
      ? () => undefined
      : ownedBroker.subscribeIntentCreated(({ userId }) => {
        if (this.closed || this.server.clients.size === 0) return
        const cachedUserId = (this.service as unknown as { lastAuthenticatedUserId?: unknown }).lastAuthenticatedUserId
        if (typeof cachedUserId === 'number') {
          if (cachedUserId !== userId) return
          const frame = JSON.stringify({ type: 'outgoing-call-intent', providerInstanceId: ARKME_RUNTIME_INSTANCE_ID })
          for (const client of this.server.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(frame)
          }
          return
        }
        if (typeof this.service.authStatus !== 'function') return
        void Promise.resolve(this.service.authStatus()).then(auth => {
          if (this.closed || auth.status !== 'authenticated' || auth.userId !== userId) return
          const frame = JSON.stringify({ type: 'outgoing-call-intent', providerInstanceId: ARKME_RUNTIME_INSTANCE_ID })
          for (const client of this.server.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(frame)
          }
        }).catch(() => undefined)
      })
    this.heartbeat = setInterval(() => {
      for (const client of this.server.clients) {
        if (this.awaitingPong.has(client)) { client.terminate(); continue }
        this.awaitingPong.add(client)
        client.ping()
      }
    }, HEARTBEAT_MS)
    this.heartbeat.unref()
  }

  readonly handler = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (req.method !== 'GET' || !this.allowed(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    const completeUpgrade = () => {
      if (socket.destroyed || this.closed) return
      this.server.handleUpgrade(req, socket, head, client => {
        client.on('error', () => { client.terminate() })
        client.on('pong', () => { this.awaitingPong.delete(client) })
        client.on('close', () => {
          this.awaitingPong.delete(client)
          this.options.onClientsChanged?.(this.server.clients.size)
        })
        client.on('message', () => { client.close(1008, 'Receive-only channel') })
        this.options.onClientsChanged?.(this.server.clients.size)
        client.send(eventFrame(this.service.chatRealtimeInitialEvent(), { outgoingCallIntentEvents: true }))
      })
    }
    if (this.options.authorizeUpgrade) {
      Promise.resolve(this.options.authorizeUpgrade(req)).then(ok => {
        if (!ok) {
          if (!socket.destroyed) socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          return
        }
        completeUpgrade()
      }).catch(() => {
        if (!socket.destroyed) socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      })
      return
    }
    completeUpgrade()
  }

  clientCount(): number {
    return this.server.clients.size
  }

  disconnectAll(code = 4001, reason = 'Session ended'): void {
    for (const client of this.server.clients) {
      try {
        if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
          client.close(code, reason)
        } else {
          client.terminate()
        }
      } catch {
        client.terminate()
      }
    }
    this.awaitingPong.clear()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.unsubscribeCallIntents()
    clearInterval(this.heartbeat)
    for (const client of this.server.clients) client.terminate()
    this.awaitingPong.clear()
    this.server.close()
  }

  private allowed(req: IncomingMessage): boolean {
    if (!this.options.allowNonLoopback && !isLoopback(req.socket.remoteAddress)) return false
    const origin = req.headers.origin
    if (origin === undefined) return true
    return isOriginTrusted(origin, req.headers.host, this.options) === 'ok'
  }
}
