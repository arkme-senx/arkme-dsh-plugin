import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'
import type { FetchLike } from '../src/services/service.js'

class CookieJar {
  private readonly cookies = new Map<string, string>()

  ingest(setCookieHeader: string | string[] | undefined): void {
    const lines = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : []
    for (const line of lines) {
      const [pair] = line.split(';')
      if (!pair) continue
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (!value) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

function rawHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })
      })
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for condition')
}

describe('web-mode IM SSE idle pause when browser WS disconnects', () => {
  const handles: StandaloneCoreHandle[] = []
  const tempDirs: string[] = []

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close().catch(() => undefined)
    }
    while (tempDirs.length > 0) {
      try { rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })

  it('pauses upstream IM SSE after grace period with 0 browser WS clients and resumes immediately on reconnect', async () => {
    let sseOpenCount = 0
    let sseActiveCount = 0
    let sseAbortCount = 0

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/v1/sse/chat/noty')) {
        sseOpenCount += 1
        sseActiveCount += 1
        let closed = false
        const markClosed = () => {
          if (closed) return
          closed = true
          sseActiveCount -= 1
          sseAbortCount += 1
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': connected\n\n'))
            init?.signal?.addEventListener('abort', () => {
              markClosed()
              try { controller.close() } catch { /* ignore */ }
            }, { once: true })
          },
          cancel() {
            markClosed()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      if (url.includes('/api/public/v1/auth/verify-phone-code-login')) {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            ok: true,
            access_token: 'acc_user_501',
            refresh_token: 'ref_user_501',
            user_id: 501,
            client_id: 9501,
            rest_days_cancel: 0,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/v1/auth/get-user-info')) {
        return new Response(JSON.stringify({
          code: 200,
          data: { user_id: 501, nickname: 'Tester', phone: '13800138501', has_phone: true },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ code: 200, data: { items: [], sessions: [], list: [], has_more: false } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const dir = mkdtempSync(join(tmpdir(), 'arkme-web-pause-'))
    tempDirs.push(dir)
    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      webMode: true,
      allowedOrigins: ['https://web.jiwo.cc'],
      cookieSecret: 'test-pause-secret',
      webRealtimePauseIdleMs: 300,
      fetchImpl,
    })
    handles.push(handle)

    const jar = new CookieJar()
    const boot = await rawHttp(handle.url)
    jar.ingest(boot.headers['set-cookie'])

    const loginRes = await rawHttp(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://web.jiwo.cc',
        cookie: jar.header(),
      },
      body: JSON.stringify({ operation: 'auth.phone.verify', params: { phone: '13800138501', code: '123456' } }),
    })
    jar.ingest(loginRes.headers['set-cookie'])
    expect(loginRes.status).toBe(200)

    // Open browser WS -> keeps IM SSE running beyond the 120ms idle pause threshold.
    const openWs = () => new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/arkme-self/api/events`, {
        headers: { origin: 'https://web.jiwo.cc', cookie: jar.header() },
      })
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })

    const closeWs = (ws: WebSocket) => new Promise<void>(resolve => {
      if (ws.readyState === WebSocket.CLOSED) { resolve(); return }
      ws.once('close', () => resolve())
      ws.close()
    })

    const ws1 = await openWs()
    await waitFor(() => sseActiveCount === 1)
    const abortsAfterWsOpen = sseAbortCount
    await new Promise(resolve => setTimeout(resolve, 420))
    expect(sseActiveCount).toBe(1)
    expect(sseAbortCount).toBe(abortsAfterWsOpen)

    // Close the browser WS -> after 300ms grace period, IM SSE is aborted cleanly!
    await closeWs(ws1)
    await waitFor(() => sseActiveCount === 0 && sseAbortCount > abortsAfterWsOpen)
    const opensBeforeReconnect = sseOpenCount

    // Reconnect browser WS -> immediately resumes IM SSE!
    const ws2 = await openWs()
    await waitFor(() => sseActiveCount === 1 && sseOpenCount > opensBeforeReconnect)
    await closeWs(ws2)

    // Logout clears session and cancels pause timer cleanly.
    const logoutRes = await rawHttp(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://web.jiwo.cc',
        cookie: jar.header(),
      },
      body: JSON.stringify({ operation: 'auth.logout', params: {} }),
    })
    expect(logoutRes.status).toBe(200)
    await waitFor(() => sseActiveCount === 0)
  })
})
