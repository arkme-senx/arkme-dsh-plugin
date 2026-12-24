import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createArkmePooledFetch,
  extractTransportErrorCode,
  fetchOnArkmePool,
  isArkmePooledFetch,
  isTransientSocketResetError,
} from '../../src/services/http-transport.js'

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise(resolve => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
}

describe('ArkmePooledFetch (Node native dual-pool HTTP transport)', () => {
  const servers: http.Server[] = []
  const transports: Array<ReturnType<typeof createArkmePooledFetch>> = []

  afterEach(async () => {
    for (const transport of transports.splice(0)) transport.dispose()
    for (const server of servers.splice(0)) await closeServer(server)
  })

  it('reuses keep-alive sockets across consecutive requests and exposes stats', async () => {
    const clientPorts: number[] = []
    const server = http.createServer((req, res) => {
      clientPorts.push(req.socket.remotePort ?? 0)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, count: clientPorts.length }))
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({ idleSocketTimeoutMs: 5_000 })
    transports.push(transport)
    expect(isArkmePooledFetch(transport)).toBe(true)

    const r1 = await transport.fetchPool('interactive', `${baseUrl}/ping`, { method: 'POST', body: '{}' })
    expect(await r1.json()).toEqual({ ok: true, count: 1 })
    const r2 = await transport.fetchPool('interactive', `${baseUrl}/ping`, { method: 'POST', body: '{}' })
    expect(await r2.json()).toEqual({ ok: true, count: 2 })

    expect(clientPorts).toHaveLength(2)
    expect(clientPorts[0]).toBe(clientPorts[1])
    expect(transport.stats().interactive).toEqual({ requests: 2, reused: 1, staleRetries: 0 })
  })

  it('isolates interactive sockets from saturated background pool', async () => {
    let releaseBackground!: () => void
    const bgGate = new Promise<void>(resolve => { releaseBackground = resolve })
    let bgArrived!: () => void
    const bgStarted = new Promise<void>(resolve => { bgArrived = resolve })

    const server = http.createServer(async (req, res) => {
      if (req.url === '/bg') {
        bgArrived()
        await bgGate
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"lane":"bg"}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"lane":"fg"}')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 4,
      backgroundMaxSockets: 1,
    })
    transports.push(transport)

    const bg1 = transport.fetchPool('background', `${baseUrl}/bg`, { method: 'GET' })
    const bg2 = transport.fetchPool('background', `${baseUrl}/bg`, { method: 'GET' })
    await bgStarted

    // Interactive request must complete immediately even though background pool is completely saturated.
    const fg = await transport.fetchPool('interactive', `${baseUrl}/fg`, { method: 'GET' })
    expect(await fg.json()).toEqual({ lane: 'fg' })

    releaseBackground()
    expect(await (await bg1).json()).toEqual({ lane: 'bg' })
    expect(await (await bg2).json()).toEqual({ lane: 'bg' })
  })

  it('transparently decompresses gzip and brotli responses and strips encoding headers', async () => {
    const payload = JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => `msg-${i}`) })
    const server = http.createServer((req, res) => {
      expect(req.headers['accept-encoding']).toContain('gzip')
      if (req.url === '/gzip') {
        const compressed = gzipSync(Buffer.from(payload, 'utf8'))
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': String(compressed.byteLength),
        })
        res.end(compressed)
        return
      }
      const compressed = brotliCompressSync(Buffer.from(payload, 'utf8'))
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'br',
        'content-length': String(compressed.byteLength),
      })
      res.end(compressed)
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch()
    transports.push(transport)

    const gzipped = await transport.fetchPool('interactive', `${baseUrl}/gzip`, { method: 'POST', body: '{}' })
    expect(gzipped.headers.get('content-encoding')).toBeNull()
    expect(await gzipped.text()).toBe(payload)

    const brotli = await transport.fetchPool('interactive', `${baseUrl}/br`, { method: 'POST', body: '{}' })
    expect(brotli.headers.get('content-encoding')).toBeNull()
    expect(await brotli.text()).toBe(payload)
  })

  it('retries once on stale keep-alive reset for idempotent requests, but never retries non-idempotent writes', async () => {
    let attempts = 0
    const server = http.createServer((req, res) => {
      attempts += 1
      if (req.url === '/reset-second' && attempts === 2) {
        req.socket.destroy()
        return
      }
      if (req.url === '/reset-write' && attempts === 4) {
        req.socket.destroy()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ attempts }))
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch()
    transports.push(transport)

    // Warm the socket first.
    const warm = await transport.fetchPool('interactive', `${baseUrl}/reset-second`, {
      method: 'POST', body: '{}', retryOnStaleSocket: true,
    })
    expect(await warm.json()).toEqual({ attempts: 1 })

    // Second request hits socket reset on reused socket -> retries transparently and succeeds on attempt 3.
    const retried = await transport.fetchPool('interactive', `${baseUrl}/reset-second`, {
      method: 'POST', body: '{}', retryOnStaleSocket: true,
    })
    expect(await retried.json()).toEqual({ attempts: 3 })
    expect(transport.stats().interactive.staleRetries).toBe(1)

    // Fourth request is non-idempotent (retryOnStaleSocket: false) -> must NOT retry.
    await expect(transport.fetchPool('interactive', `${baseUrl}/reset-write`, {
      method: 'POST', body: '{}', retryOnStaleSocket: false,
    })).rejects.toThrow()
    expect(attempts).toBe(4)
    expect(transport.stats().interactive.staleRetries).toBe(1)
  })

  it('evicts idle keep-alive sockets after idleSocketTimeoutMs', async () => {
    const ports: number[] = []
    const server = http.createServer((req, res) => {
      ports.push(req.socket.remotePort ?? 0)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({ idleSocketTimeoutMs: 60 })
    transports.push(transport)

    await (await transport.fetchPool('interactive', `${baseUrl}/a`)).text()
    await new Promise(resolve => setTimeout(resolve, 140))
    await (await transport.fetchPool('interactive', `${baseUrl}/b`)).text()

    expect(ports).toHaveLength(2)
    expect(ports[0]).not.toBe(ports[1])
  })

  it('delegates SSE event-stream requests to fallbackFetch instead of pooling them', async () => {
    const fallback = vi.fn(async () => new Response('data: \n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }))
    const transport = createArkmePooledFetch({ fallbackFetch: fallback as unknown as typeof fetch })
    transports.push(transport)

    const res = await transport('https://im.example.test/api/v1/sse/chat/noty', {
      method: 'POST',
      headers: { Accept: 'text/event-stream' },
      body: '{}',
    })
    expect(res.status).toBe(200)
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(transport.stats().interactive.requests).toBe(0)
  })

  it('aborts in-flight requests promptly when AbortSignal triggers', async () => {
    const server = http.createServer((_req, _res) => {
      // Intentionally never respond.
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch()
    transports.push(transport)

    const controller = new AbortController()
    const pending = transport.fetchPool('interactive', `${baseUrl}/hang`, { signal: controller.signal })
    setTimeout(() => controller.abort(), 30)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('extracts nested transport error codes and identifies transient resets', () => {
    const err = new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) })
    expect(extractTransportErrorCode(err)).toBe('ECONNRESET')
    expect(isTransientSocketResetError(err)).toBe(true)
    expect(isTransientSocketResetError(new Error('socket hang up'))).toBe(true)
    expect(isTransientSocketResetError(new Error('invalid json'))).toBe(false)
  })

  it('reclaims sockets from unconsumed large responses after unconsumedBodyTimeoutMs without starving the pool', async () => {
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    const server = http.createServer((req, res) => {
      if (req.url === '/large') {
        res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(4 * 1024 * 1024) })
        let i = 0
        const push = () => {
          while (i < 64 && !res.destroyed) {
            i += 1
            if (!res.write(chunk)) { res.once('drain', push); return }
          }
          if (!res.destroyed) res.end()
        }
        push()
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 80,
      bodyIdleTimeoutMs: 5_000,
    })
    transports.push(transport)

    // Intentionally drop 2 large responses (> maxSockets) without reading or cancelling their bodies.
    await transport(`${baseUrl}/large`)
    await transport(`${baseUrl}/large`)

    // Once unconsumedBodyTimeoutMs elapses, both sockets must be reclaimed so subsequent requests succeed.
    await new Promise(resolve => setTimeout(resolve, 180))
    for (let i = 0; i < 3; i += 1) {
      const res = await transport(`${baseUrl}/ok`, { signal: AbortSignal.timeout(1_000) })
      expect(await res.text()).toBe('ok')
    }
  })

  it('releases sockets immediately when cancelling a gzip-compressed response without an AbortSignal', async () => {
    const raw = Buffer.alloc(2 * 1024 * 1024)
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 31 + (i >> 3)) & 0xff
    const compressed = gzipSync(raw)
    const server = http.createServer((req, res) => {
      if (req.url === '/gz-large') {
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-encoding': 'gzip',
          'content-length': String(compressed.byteLength),
        })
        res.end(compressed)
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    // Disable safety timers to verify cancel() itself deterministically tears down the raw socket.
    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 0,
      bodyIdleTimeoutMs: 0,
    })
    transports.push(transport)

    for (let i = 0; i < 4; i += 1) {
      const res = await transport(`${baseUrl}/gz-large`, { signal: AbortSignal.timeout(1_000) })
      await res.body?.cancel()
    }

    const okRes = await transport(`${baseUrl}/ok`, { signal: AbortSignal.timeout(1_000) })
    expect(await okRes.text()).toBe('ok')
  })

  it('reclaims sockets when an active body stalls mid-stream past bodyIdleTimeoutMs, while allowing steady progress', async () => {
    const timers: Array<ReturnType<typeof setInterval>> = []
    const server = http.createServer((req, res) => {
      if (req.url === '/stall') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '1048576' })
        res.write(Buffer.alloc(1024, 0x42))
        // Intentionally stall forever after the first chunk.
        return
      }
      if (req.url === '/steady') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '4096' })
        let sent = 0
        const iv = setInterval(() => {
          if (res.destroyed || sent >= 4) {
            clearInterval(iv)
            if (!res.destroyed) res.end()
            return
          }
          res.write(Buffer.alloc(1024, 0x43))
          sent += 1
        }, 35)
        timers.push(iv)
        req.on('close', () => clearInterval(iv))
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 5_000,
      bodyIdleTimeoutMs: 90,
    })
    transports.push(transport)

    try {
      // Steady progress (35ms intervals < 90ms idle budget) must complete cleanly even though total duration > 90ms.
      const steadyRes = await transport(`${baseUrl}/steady`)
      expect((await steadyRes.arrayBuffer()).byteLength).toBe(4096)

      // Two stalled streams must fail cleanly on idle timeout and release both pool slots.
      const stalledReads = [0, 1].map(async () => {
        const res = await transport(`${baseUrl}/stall`)
        await expect(res.arrayBuffer()).rejects.toThrow()
      })
      await Promise.all(stalledReads)

      // Pool must be completely healthy afterwards.
      for (let i = 0; i < 3; i += 1) {
        const res = await transport(`${baseUrl}/ok`, { signal: AbortSignal.timeout(1_000) })
        expect(await res.text()).toBe('ok')
      }
    } finally {
      for (const iv of timers) clearInterval(iv)
    }
  })

  it('destroys req and res promptly when AbortSignal triggers after response headers arrive', async () => {
    const chunk = Buffer.alloc(64 * 1024, 0x55)
    const server = http.createServer((req, res) => {
      if (req.url === '/stream') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(4 * 1024 * 1024) })
        let i = 0
        const push = () => {
          while (i < 64 && !res.destroyed) {
            i += 1
            if (!res.write(chunk)) { res.once('drain', push); return }
          }
          if (!res.destroyed) res.end()
        }
        push()
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 0,
      bodyIdleTimeoutMs: 0,
    })
    transports.push(transport)

    for (let i = 0; i < 4; i += 1) {
      const ac = new AbortController()
      const res = await transport(`${baseUrl}/stream`, { signal: ac.signal })
      ac.abort(new Error('client gone'))
      await expect(res.arrayBuffer()).rejects.toThrow()
    }

    const okRes = await transport(`${baseUrl}/ok`, { signal: AbortSignal.timeout(1_000) })
    expect(await okRes.text()).toBe('ok')
  })

  it('does not kill a paused downstream consumer under backpressure past bodyIdleTimeoutMs', async () => {
    const chunk = Buffer.alloc(64 * 1024, 0x44)
    const server = http.createServer((req, res) => {
      if (req.url === '/backpressure') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(8 * chunk.byteLength) })
        let i = 0
        const push = () => {
          while (i < 8 && !res.destroyed) {
            i += 1
            if (!res.write(chunk)) { res.once('drain', push); return }
          }
          if (!res.destroyed) res.end()
        }
        push()
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 5_000,
      bodyIdleTimeoutMs: 60,
    })
    transports.push(transport)

    const res = await transport(`${baseUrl}/backpressure`)
    const reader = res.body!.getReader()
    let total = 0
    const first = await reader.read()
    expect(first.done).toBe(false)
    total += first.value!.byteLength
    // Simulate a paused browser media player holding backpressure longer than bodyIdleTimeoutMs.
    await new Promise(resolve => setTimeout(resolve, 140))
    while (true) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
    }
    expect(total).toBe(8 * chunk.byteLength)
  })

  it('aborts mid-decompression reads on high-ratio gzip responses even after raw TCP reception finished', async () => {
    // 4 MiB of repeated bytes compresses to ~4 KiB, so raw res finishes before the consumer reads all decompressed chunks.
    const compressed = gzipSync(Buffer.alloc(4 * 1024 * 1024, 0x41))
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-encoding': 'gzip',
        'content-length': String(compressed.byteLength),
      })
      res.end(compressed)
    })
    servers.push(server)
    const baseUrl = await listen(server)

    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 5_000,
      bodyIdleTimeoutMs: 5_000,
    })
    transports.push(transport)

    const ac = new AbortController()
    const res = await transport(`${baseUrl}/high-ratio`, { signal: ac.signal })
    // Allow raw compressed payload to finish arriving in full on the socket.
    await new Promise(resolve => setTimeout(resolve, 40))
    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    ac.abort(new Error('cancel gzip'))
    await expect((async () => {
      while (true) {
        const part = await reader.read()
        if (part.done) break
      }
    })()).rejects.toThrow(/cancel gzip/i)
  })

  it('reclaims sockets when a large corrupt gzip response errors without being consumed or cancelled', async () => {
    const corruptPayload = Buffer.alloc(192 * 1024, 0xff)
    const server = http.createServer((req, res) => {
      if (req.url === '/corrupt-gz') {
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-encoding': 'gzip',
          'content-length': String(corruptPayload.byteLength),
        })
        res.end(corruptPayload)
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
      res.end('ok')
    })
    servers.push(server)
    const baseUrl = await listen(server)

    // Disable safety timers so the test strictly verifies decompress error/close socket reclamation.
    const transport = createArkmePooledFetch({
      interactiveMaxSockets: 2,
      interactiveMaxFreeSockets: 2,
      unconsumedBodyTimeoutMs: 0,
      bodyIdleTimeoutMs: 0,
    })
    transports.push(transport)

    for (let i = 0; i < 4; i += 1) {
      await transport(`${baseUrl}/corrupt-gz`, { signal: AbortSignal.timeout(1_000) })
    }
    await new Promise(resolve => setTimeout(resolve, 50))
    const okRes = await transport(`${baseUrl}/ok`, { signal: AbortSignal.timeout(1_000) })
    expect(await okRes.text()).toBe('ok')
  })

  it('routes fetchOnArkmePool to the chosen pool and strips pool-only flags for plain fetch mocks', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('pong')
    })
    servers.push(server)
    const baseUrl = await listen(server)
    const transport = createArkmePooledFetch()
    transports.push(transport)

    const bg = await fetchOnArkmePool(transport, 'background', `${baseUrl}/bg`, { method: 'GET', retryOnStaleSocket: true })
    expect(await bg.text()).toBe('pong')
    expect(transport.stats().background.requests).toBe(1)
    expect(transport.stats().interactive.requests).toBe(0)

    const plainMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('mock'))
    const plainRes = await fetchOnArkmePool(plainMock as unknown as typeof fetch, 'background', new URL('https://example.test/a'), {
      method: 'GET',
      redirect: 'error',
      retryOnStaleSocket: true,
    })
    expect(await plainRes.text()).toBe('mock')
    expect(plainMock).toHaveBeenCalledExactlyOnceWith(new URL('https://example.test/a'), { method: 'GET', redirect: 'error' })
  })

  it('reserves at least one background socket per origin for short reads while bulk streams hold the remaining slots until body settles', async () => {
    const bulkReleases: Array<() => void> = []
    let activeBulkOnServer = 0
    let peakBulkOnServer = 0
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/bulk/')) {
        activeBulkOnServer += 1
        peakBulkOnServer = Math.max(peakBulkOnServer, activeBulkOnServer)
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.write('chunk-1')
        const release = () => {
          if (!res.writableEnded) res.end('chunk-2')
        }
        res.once('close', () => { activeBulkOnServer -= 1 })
        bulkReleases.push(release)
        return
      }
      if (req.url === '/short-avatar') {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end('avatar-ok')
        return
      }
      if (req.method === 'PUT') {
        req.resume()
        req.once('end', () => {
          res.writeHead(200, { etag: '"ok"' })
          res.end()
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    servers.push(server)
    const baseUrl = await listen(server)
    const transport = createArkmePooledFetch({ interactiveMaxSockets: 4, backgroundMaxSockets: 4 })
    transports.push(transport)

    // Launch 4 concurrent bulk downloads against the same origin (e.g. 4 directory export workers).
    // Bulk limiter caps them at backgroundMaxSockets - 1 = 3 until each response body settles.
    const bulkResponses = Array.from({ length: 4 }, (_, i) =>
      transport.fetchPool('background', `${baseUrl}/bulk/${String(i)}`, { method: 'GET', backgroundPriority: 'bulk' }),
    )
    await vi.waitFor(() => expect(bulkReleases).toHaveLength(3))
    expect(peakBulkOnServer).toBe(3)

    // A short read (visible avatar / 8s thumbnail) on the SAME origin must succeed immediately via the 4th reserved socket.
    const shortRes = await transport.fetchPool('background', `${baseUrl}/short-avatar`, {
      method: 'GET',
      backgroundPriority: 'short',
      signal: AbortSignal.timeout(1_000),
    })
    expect(await shortRes.text()).toBe('avatar-ok')

    // An interactive PUT upload must also succeed immediately on the interactive pool.
    const putRes = await transport.fetchPool('interactive', `${baseUrl}/upload`, {
      method: 'PUT',
      body: 'payload',
      signal: AbortSignal.timeout(1_000),
    })
    expect(putRes.status).toBe(200)

    // Cancelling one open bulk response body releases its bulk origin permit so the 4th bulk download starts.
    const firstBulk = await bulkResponses[0]!
    await firstBulk.body?.cancel()
    await vi.waitFor(() => expect(bulkReleases).toHaveLength(4))

    for (const release of bulkReleases) release()
    const rest = await Promise.all(bulkResponses.slice(1))
    for (const res of rest) await res.text()
  })
})
