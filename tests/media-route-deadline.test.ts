import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeMediaHandler, createArkmeTeamMediaHandler } from '../src/rich-media-routes.js'

afterEach(() => { vi.useRealTimers() })

function fixture(requestTimeoutMs = 30_000) {
  let signal: AbortSignal | undefined
  let finish!: () => void
  const fetchMedia = vi.fn(async (_ref: string, _range: unknown, incoming: AbortSignal) => {
    signal = incoming
    await new Promise<void>((resolve, reject) => {
      finish = resolve
      incoming.addEventListener('abort', () => { reject(incoming.reason) }, { once: true })
    })
    return { response: new Response(null, { headers: { 'content-type': 'image/jpeg' } }),
      descriptor: { mimeType: 'image/jpeg', fileName: 'photo.jpg' } }
  })
  const response = Object.assign(new EventEmitter(), {
    headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
  })
  const handler = createArkmeMediaHandler({ fetchMedia } as never, {
    expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs,
  })
  const running = handler({ method: 'HEAD', url: '/media?ref=opaque', headers: {},
    socket: { remoteAddress: '127.0.0.1' } } as never, response as never)
  return { response, running, fetchMedia, signal: () => signal!, finish: () => { finish() } }
}

describe('authorized media response deadline', () => {
  it('allows a cold image response to take more than two seconds without surfacing a retry error', async () => {
    vi.useFakeTimers()
    const request = fixture()
    try {
      await vi.advanceTimersByTimeAsync(2_500)
      expect(request.signal().aborted).toBe(false)
      request.finish()
      await request.running
      expect(request.response.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ 'Content-Type': 'image/jpeg' }))
      expect(request.fetchMedia).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { request.finish(); await request.running }
  })

  it('still cancels a stalled response at the existing configured request deadline', async () => {
    vi.useFakeTimers()
    const request = fixture(5_000)
    try {
      await vi.advanceTimersByTimeAsync(5_000)
      expect(request.signal().aborted).toBe(true)
      await request.running
      expect(request.response.writeHead).toHaveBeenCalledWith(504, expect.any(Object))
      expect(JSON.parse(request.response.end.mock.calls[0]![0])).toMatchObject({ error: { code: 'media-read-timeout', retryable: true } })
      expect(vi.getTimerCount()).toBe(0)
    } finally { request.finish(); await request.running }
  })

  it('cancels immediately when the browser disconnects and removes the request timer', async () => {
    vi.useFakeTimers()
    const request = fixture()
    request.response.emit('close')
    await request.running
    expect(request.signal().aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels upstream response body if client disconnects right as fetchMedia resolves', async () => {
    const cancel = vi.fn(async () => undefined)
    let resolveFetch!: () => void
    const fetchMedia = vi.fn(async () => {
      await new Promise<void>(resolve => { resolveFetch = resolve })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])) },
        cancel,
      })
      return {
        response: new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
        descriptor: { mimeType: 'image/jpeg', fileName: 'photo.jpg' },
      }
    })
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
    })
    const handler = createArkmeMediaHandler({ fetchMedia } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs: 5_000,
    })
    const running = handler({ method: 'GET', url: '/media?ref=opaque', headers: {},
      socket: { remoteAddress: '127.0.0.1' } } as never, res as never)
    res.emit('close')
    resolveFetch()
    await running
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(res.writeHead).not.toHaveBeenCalled()
  })

  it('returns 504 JSON and cancels body when timeout fires before fetchMedia resolves for an online client', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn(async () => undefined)
    let resolveFetch!: () => void
    const fetchMedia = vi.fn(async () => {
      await new Promise<void>(resolve => { resolveFetch = resolve })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])) },
        cancel,
      })
      return {
        response: new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
        descriptor: { mimeType: 'image/jpeg', fileName: 'photo.jpg' },
      }
    })
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
    })
    const handler = createArkmeMediaHandler({ fetchMedia } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs: 5_000,
    })
    const running = handler({ method: 'GET', url: '/media?ref=opaque', headers: {},
      socket: { remoteAddress: '127.0.0.1' } } as never, res as never)
    await vi.advanceTimersByTimeAsync(5_000)
    resolveFetch()
    await running
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(res.writeHead).toHaveBeenCalledWith(504, expect.any(Object))
    expect(JSON.parse(res.end.mock.calls[0]![0])).toMatchObject({ error: { code: 'media-read-timeout', retryable: true } })
  })

  it('returns 502 JSON and cancels body when response-header timeout fires before fetchTeamMedia resolves for an online client', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn(async () => undefined)
    let resolveFetch!: () => void
    const fetchTeamMedia = vi.fn(async () => {
      await new Promise<void>(resolve => { resolveFetch = resolve })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])) },
        cancel,
      })
      return {
        response: new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
      }
    })
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
    })
    const handler = createArkmeTeamMediaHandler({ fetchTeamMedia } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1,
    })
    const running = handler({ method: 'GET', url: '/team/media?ref=opaque', headers: {},
      socket: { remoteAddress: '127.0.0.1' } } as never, res as never)
    await vi.advanceTimersByTimeAsync(35_000)
    resolveFetch()
    await running
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(res.writeHead).toHaveBeenCalledWith(502, expect.any(Object))
    expect(JSON.parse(res.end.mock.calls[0]![0])).toMatchObject({ error: { code: 'team-media-unavailable', retryable: true } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears the team media header timer once headers arrive so long body streaming is never killed', async () => {
    vi.useFakeTimers()
    const { PassThrough } = await import('node:stream')
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>
    let aborted = false
    const fetchTeamMedia = vi.fn(async (_ref: string, _range: unknown, signal: AbortSignal) => {
      signal.addEventListener('abort', () => { aborted = true }, { once: true })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controllerRef = controller },
      })
      return {
        response: new Response(stream, { status: 200, headers: { 'content-type': 'video/mp4' } }),
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
      }
    })
    const out = new PassThrough()
    const chunks: Buffer[] = []
    out.on('data', chunk => chunks.push(Buffer.from(chunk)))
    const res = Object.assign(out, {
      headersSent: false,
      writeHead: vi.fn(function (this: { headersSent: boolean }) { this.headersSent = true }),
    })
    const handler = createArkmeTeamMediaHandler({ fetchTeamMedia } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs: 5_000,
    })
    const running = handler({ method: 'GET', url: '/team/media?ref=opaque', headers: {},
      socket: { remoteAddress: '127.0.0.1' } } as never, res as never)
    await vi.waitFor(() => expect(res.writeHead).toHaveBeenCalledWith(200, expect.any(Object)))
    // Header timer must already be cleared; advancing far beyond 5s and 120s must not abort the active stream.
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(150_000)
    expect(aborted).toBe(false)
    controllerRef.enqueue(new Uint8Array([1, 2, 3, 4]))
    controllerRef.close()
    await running
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1, 2, 3, 4]))
  })

  it.each(['team-message', 'external-share'] as const)('aborts %s team media token refresh at the response-header deadline without cancelling sibling waiters', async mode => {
    vi.useFakeTimers()
    const { TeamAppService } = await import('../src/services/team-app-service.js')
    const { ServiceRuntime } = await import('../src/services/service.js')
    let resolveRefresh!: (response: Response) => void
    let refreshCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof URL ? input.href : String(input)
      if (url.includes('/api/public/v1/auth/new-short')) {
        refreshCalls += 1
        return await new Promise<Response>(resolve => { resolveRefresh = resolve })
      }
      if (url.includes('/api/v1/team/external-chats/page')) {
        return new Response(JSON.stringify({ code: 401, message: 'expired' }), { status: 401, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/v1/team/conversations/messages/media')) {
        return new Response(null, { status: 401 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as unknown as typeof fetch

    const session = { userId: 42, accessToken: 'old-token', refreshToken: 'shared-refresh' }
    const sessions = {
      async read() { return session },
      async write(next: typeof session) { session.accessToken = next.accessToken },
      async delete() {},
    }
    const runtime = new ServiceRuntime(
      {
        environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
        recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
        imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
        relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
        teamBaseUrl: 'https://team.test', routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test',
        requestTimeoutMs: 30_000, maxTextLength: 20_000, geetestCaptchaId: 'cap-test', interwovenMomentsEnabled: true,
      },
      sessions,
      { uniqueCode: async () => 'test-secret' } as never,
      fetchImpl,
    )
    const team = new TeamAppService(runtime, {} as never)
    const sealPayload = mode === 'external-share'
      ? { share_uid: 'share-1', seq: 1, record_version: 1, media_path: '0', file_asset_uid: 'fa-1', file_uid: 'f-1', file_name: 'a.png', mime_type: 'image/png', size: 10 }
      : { message_uid: 'm-1', side: 'team', file_asset_uid: 'fa-1', record_version: 1, file_name: 'a.png', mime_type: 'image/png', size: 10 }
    const sealedRef = await (team as unknown as { ref(kind: string, payload: Record<string, unknown>, userId: number): Promise<string> })
      .ref('media', sealPayload, 42)
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
    })
    const handler = createArkmeTeamMediaHandler({
      fetchTeamMedia: (ref: string, range: string | undefined, signal: AbortSignal) => team.fetchMedia(ref, range, signal),
    } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs: 5_000,
    })

    const running = handler({
      method: 'GET', url: `/team/media?ref=${encodeURIComponent(sealedRef)}`, headers: {},
      socket: { remoteAddress: '127.0.0.1' },
    } as never, res as never)

    await vi.waitFor(() => expect(refreshCalls).toBe(1))
    // A sibling caller joins the same shared token refresh flight.
    const siblingWaiter = runtime.refreshAccessToken(session)

    // Advancing to the 5s media response-header deadline must settle the route with 502 immediately.
    await vi.advanceTimersByTimeAsync(5_000)
    await running
    expect(res.writeHead).toHaveBeenCalledWith(502, expect.any(Object))
    expect(JSON.parse(res.end.mock.calls[0]![0])).toMatchObject({ error: { code: 'team-media-unavailable', retryable: true } })

    // Resolving the shared refresh must still fulfill the sibling waiter cleanly.
    resolveRefresh(new Response(JSON.stringify({ code: 200, data: { access_token: 'fresh-token' } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
    await expect(siblingWaiter).resolves.toMatchObject({ accessToken: 'fresh-token' })
    runtime.dispose()
  })

  it.each([
    { upstreamType: 'image/svg+xml', descriptorType: 'image/svg+xml', fileName: 'vector.svg', expectedDisposition: 'attachment' },
    { upstreamType: 'IMAGE/SVG+XML; charset=utf-8', descriptorType: 'application/octet-stream', fileName: 'vector.bin', expectedDisposition: 'attachment' },
    { upstreamType: 'application/octet-stream', descriptorType: 'image/svg+xml', fileName: 'vector.bin', expectedDisposition: 'attachment' },
    { upstreamType: 'image/png', descriptorType: 'image/png', fileName: 'evil.svg', expectedDisposition: 'attachment' },
    { upstreamType: 'image/png', descriptorType: 'image/png', fileName: 'photo.png', expectedDisposition: 'inline' },
  ])('unconditionally attaches sandbox CSP on non-sourceBound /media and forces SVG attachment: $fileName ($upstreamType)', async ({ upstreamType, descriptorType, fileName, expectedDisposition }) => {
    const fetchMedia = vi.fn(async () => ({
      response: new Response(null, { status: 200, headers: { 'content-type': upstreamType } }),
      descriptor: { mimeType: descriptorType, fileName, sourceBound: false },
    }))
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn(),
    })
    const handler = createArkmeMediaHandler({ fetchMedia } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '', maxUploadBytes: 1, requestTimeoutMs: 5_000,
    })
    await handler({ method: 'HEAD', url: '/media?ref=opaque', headers: {}, socket: { remoteAddress: '127.0.0.1' } } as never, res as never)
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': expect.stringMatching(new RegExp(`^${expectedDisposition};`)),
    }))
  })
})
