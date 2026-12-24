import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { createConnection } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { ArkmeService } from '../src/arkme-service.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import {
  parseStandaloneCoreCliArgs,
  startArkmeStandaloneCore,
  type StandaloneCoreHandle,
} from '../src/standalone-core.js'
import {
  buildWebCookieAad,
  createSignedWebSessionId,
  deriveWebCookieAesKey,
  encryptWebSessionCookie,
} from '../src/web-cookie-session-store.js'

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined = initial ? { ...initial } : undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

describe('Phase 3 Upright Architecture — Standalone Core HTTP + Proxy', () => {
  let tmpDir: string | undefined
  let core: StandaloneCoreHandle | undefined
  let mockDshServer: Server | undefined

  afterEach(async () => {
    if (core) {
      await core.close()
      core = undefined
    }
    if (mockDshServer) {
      await new Promise<void>(resolve => { mockDshServer!.close(() => { resolve() }) })
      mockDshServer = undefined
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  it('boots standalone core without DSH, serves shell assets & local API, and reverse-proxies DSH once connected', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-phase3-'))
    let assetDirectory: string | undefined
    if (!existsSync(join(process.cwd(), 'lib', 'standalone-shell.js'))) {
      assetDirectory = join(tmpDir, 'assets')
      mkdirSync(assetDirectory, { recursive: true })
      writeFileSync(join(assetDirectory, 'standalone-shell.js'), 'console.log("standalone-shell-fixture");\n', 'utf8')
      writeFileSync(join(assetDirectory, 'standalone-shell.css'), 'body{margin:0;}\n', 'utf8')
    }
    const controlToken = 'test-control-token-123'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      ...(assetDirectory ? { assetDirectory } : {}),
    })

    const baseUrl = core.url.replace(/\/+$/, '')

    // 1. Health endpoint shows standalone-core ready even before DSH starts.
    const healthBefore = await fetch(`${baseUrl}/arkme-standalone/health`).then(r => r.json()) as {
      ok: boolean
      mode: string
      dshConnected: boolean
      hasShellJs: boolean
      hasShellCss: boolean
    }
    expect(healthBefore.ok).toBe(true)
    expect(healthBefore.mode).toBe('standalone-core')
    expect(healthBefore.dshConnected).toBe(false)
    expect(healthBefore.hasShellJs).toBe(true)
    expect(healthBefore.hasShellCss).toBe(true)

    // 2. Shell HTML & JS/CSS assets are served directly from standalone-core.
    const htmlRes = await fetch(`${baseUrl}/`)
    expect(htmlRes.status).toBe(200)
    const html = await htmlRes.text()
    expect(html).toContain('/arkme-standalone/shell.js')
    expect(html).toContain('/arkme-standalone/shell.css')

    const jsRes = await fetch(`${baseUrl}/arkme-standalone/shell.js`, { method: 'HEAD' })
    expect(jsRes.status).toBe(200)
    const cssRes = await fetch(`${baseUrl}/arkme-standalone/shell.css`, { method: 'HEAD' })
    expect(cssRes.status).toBe(200)

    // 3. Pure Arkme API works without DSH.
    const localApiRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ operation: 'auth.status', payload: {} }),
    })
    expect(localApiRes.status).toBe(200)
    const localApiJson = await localApiRes.json() as { ok: boolean }
    expect(localApiJson.ok).toBe(true)

    // 4. DSH embed path cleanly returns 503 dsh-engine-not-ready before DSH connects.
    const embedBefore = await fetch(`${baseUrl}/arkme-self/harness-frame?arkme-harness-embed=1`)
    expect(embedBefore.status).toBe(503)
    const embedBeforeJson = await embedBefore.json() as { error: { code: string } }
    expect(embedBeforeJson.error.code).toBe('dsh-engine-not-ready')

    // 5. Engine target control endpoint rejects unauthorized requests.
    const unauth = await fetch(`${baseUrl}/_arkme-core/engine-target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-arkme-core-control-token': 'wrong' },
      body: JSON.stringify({ origin: 'http://127.0.0.1:12345' }),
    })
    expect(unauth.status).toBe(403)

    // 6. Spin up mock upstream DSH engine and attach it dynamically.
    const receivedCookies: string[] = []
    const receivedOps: string[] = []
    mockDshServer = createServer(async (req, res) => {
      if (typeof req.headers.cookie === 'string') receivedCookies.push(req.headers.cookie)
      if (req.url?.startsWith('/arkme-self/harness-frame')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Frame-Options': 'DENY',
        })
        res.end('<html><body>DSH_EMBED_OK</body></html>')
        return
      }
      if (req.url === '/arkme-self/api' && req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { operation?: string }
        if (parsed.operation) receivedOps.push(parsed.operation)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: { proxiedToDsh: true, op: parsed.operation } }))
        return
      }
      res.writeHead(404).end('not found')
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const addr = mockDshServer.address()
    const dshPort = typeof addr === 'object' && addr ? addr.port : 0
    const dshOrigin = `http://127.0.0.1:${String(dshPort)}`

    const attachRes = await fetch(`${baseUrl}/_arkme-core/engine-target`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-arkme-core-control-token': controlToken,
      },
      body: JSON.stringify({ origin: dshOrigin, cookieHeader: 'dsh_session=abc123' }),
    })
    expect(attachRes.status).toBe(200)
    expect((await attachRes.json() as { connected: boolean }).connected).toBe(true)

    // 7. Embedded DSH frame proxies same-origin with cookie injected and X-Frame-Options stripped.
    const embedAfter = await fetch(`${baseUrl}/arkme-self/harness-frame?arkme-harness-embed=1`)
    expect(embedAfter.status).toBe(200)
    expect(embedAfter.headers.get('x-frame-options')).toBeNull()
    expect(await embedAfter.text()).toContain('DSH_EMBED_OK')
    expect(receivedCookies.some(cookie => cookie.includes('dsh_session=abc123'))).toBe(true)

    // 8. DSH-specific operations (remote.*) forward to DSH while auth.status stays local.
    const remoteRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ operation: 'remote.status', payload: {} }),
    })
    expect(remoteRes.status).toBe(200)
    const remoteJson = await remoteRes.json() as { result: { proxiedToDsh: boolean } }
    expect(remoteJson.result.proxiedToDsh).toBe(true)
    expect(receivedOps).toEqual(['remote.status'])

    const stillLocalRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ operation: 'auth.status', payload: {} }),
    })
    expect(stillLocalRes.status).toBe(200)
    expect(receivedOps).toEqual(['remote.status'])
  })

  it('does not write state.json or hang when closed while startup recording-import recovery is waiting on session read', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-shutdown-race-'))
    const stateDir = join(tmpDir, 'state')
    mkdirSync(stateDir, { recursive: true })
    const now = Date.now()
    writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
      version: 2,
      uniqueCode: '11111111-1111-4111-8111-111111111111',
      pendingByUser: {},
      longArticleDraftsByUser: {},
      recordReeditDraftsByUser: {},
      recordReeditSubmissionsByUser: {},
      recordReeditDraftRevision: 0,
      recordingImportJobsByUser: {
        '42': {
          'job-missing-client-task-id': {
            jobId: 'job-missing-client-task-id',
            userId: 42,
            revision: 1,
            fileName: 'meeting.wav',
            mimeType: 'audio/wav',
            sha256: 'a'.repeat(64),
            sourceHandle: 'missing.wav',
            fileSize: 1024,
            durationMillis: 1000,
            startAtMillis: now,
            belongUserId: 42,
            uploadedBytes: 0,
            phase: 'prepared',
            createdAtMillis: now,
            updatedAtMillis: now,
          },
        },
      },
    }, undefined, 2), 'utf8')

    let markSessionReadEntered!: () => void
    const sessionReadEntered = new Promise<void>(resolve => { markSessionReadEntered = resolve })
    let releaseSessionRead!: (value: ArkmeSessionCredentials | undefined) => void
    const deferredSessionRead = new Promise<ArkmeSessionCredentials | undefined>(resolve => {
      releaseSessionRead = resolve
    })

    const gatedSessionStore: ArkmeSessionStore = {
      async read() {
        markSessionReadEntered()
        return await deferredSessionRead
      },
      async write() { /* no-op */ },
      async delete() { /* no-op */ },
    }

    const originalResume = ArkmeService.prototype.resumeRecordingImports
    let markResumeEntered!: () => void
    const resumeEntered = new Promise<void>(resolve => { markResumeEntered = resolve })
    let resumePromise: Promise<void> | undefined
    const resumeSpy = vi.spyOn(ArkmeService.prototype, 'resumeRecordingImports').mockImplementation(function (this: ArkmeService, signal?: AbortSignal) {
      markResumeEntered()
      resumePromise = originalResume.call(this, signal)
      return resumePromise
    })

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: stateDir,
        sessionStore: gatedSessionStore,
        pendingSessionStore: createMemorySessionStore(),
        fetchImpl: async () => new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      })

      // Deterministically wait until startup recovery has entered resumeRecordingImports()
      // and is parked on gatedSessionStore.read() via requireSession().
      await Promise.all([resumeEntered, sessionReadEntered])

      await core.close()
      core = undefined

      rmSync(stateDir, { recursive: true, force: true })
      expect(existsSync(stateDir)).toBe(false)

      // Resolving the pending session read after close() must NOT recreate stateDir or write state.json.
      releaseSessionRead({ accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 })
      expect(resumePromise).toBeDefined()
      await resumePromise

      expect(existsSync(stateDir)).toBe(false)
      expect(unhandled).toEqual([])
    } finally {
      resumeSpy.mockRestore()
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('resumes persisted recording import jobs on cold start when initial account auth completes after recovery starts', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-cold-resume-'))
    const stateDir = join(tmpDir, 'state')
    mkdirSync(stateDir, { recursive: true })
    const now = Date.now()
    writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
      version: 2,
      uniqueCode: '22222222-2222-4222-8222-222222222222',
      pendingByUser: {},
      longArticleDraftsByUser: {},
      recordReeditDraftsByUser: {},
      recordReeditSubmissionsByUser: {},
      recordReeditDraftRevision: 0,
      recordingImportJobsByUser: {
        '42': {
          'job-cold-start-resume': {
            jobId: 'job-cold-start-resume',
            userId: 42,
            revision: 1,
            fileName: 'cold-start.wav',
            mimeType: 'audio/wav',
            sha256: 'b'.repeat(64),
            sourceHandle: 'missing-cold-start.wav',
            fileSize: 2048,
            durationMillis: 2000,
            startAtMillis: now,
            belongUserId: 42,
            uploadedBytes: 0,
            phase: 'prepared',
            createdAtMillis: now,
            updatedAtMillis: now,
          },
        },
      },
    }, undefined, 2), 'utf8')

    let markSessionReadEntered!: () => void
    const sessionReadEntered = new Promise<void>(resolve => { markSessionReadEntered = resolve })
    let releaseSessionRead!: (value: ArkmeSessionCredentials | undefined) => void
    const deferredSessionRead = new Promise<ArkmeSessionCredentials | undefined>(resolve => {
      releaseSessionRead = resolve
    })
    let storedSession: ArkmeSessionCredentials | undefined
    const gatedSessionStore: ArkmeSessionStore = {
      async read() {
        markSessionReadEntered()
        if (storedSession !== undefined) return storedSession
        storedSession = await deferredSessionRead
        return storedSession
      },
      async write(creds) { storedSession = { ...creds } },
      async delete() { storedSession = undefined },
    }

    const originalResume = ArkmeService.prototype.resumeRecordingImports
    let markResumeEntered!: () => void
    const resumeEntered = new Promise<void>(resolve => { markResumeEntered = resolve })
    let resumePromise: Promise<void> | undefined
    const resumeSpy = vi.spyOn(ArkmeService.prototype, 'resumeRecordingImports').mockImplementation(function (this: ArkmeService, signal?: AbortSignal) {
      markResumeEntered()
      resumePromise = originalResume.call(this, signal)
      return resumePromise
    })

    try {
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: stateDir,
        sessionStore: gatedSessionStore,
        pendingSessionStore: createMemorySessionStore(),
        // Return 503 for remote task registration so prepareImportTask persists clientTaskId
        // and exits cleanly without attempting to upload the nonexistent fixture file.
        fetchImpl: async () => new Response(JSON.stringify({ ok: false }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      })

      await Promise.all([resumeEntered, sessionReadEntered])

      // Release first-time authentication AFTER resumeRecordingImports() has started.
      releaseSessionRead({ accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 })
      expect(resumePromise).toBeDefined()
      await resumePromise

      const persisted = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')) as {
        recordingImportJobsByUser?: Record<string, Record<string, { clientTaskId?: string }>>
      }
      expect(persisted.recordingImportJobsByUser?.['42']?.['job-cold-start-resume']?.clientTaskId).toBeTruthy()
    } finally {
      resumeSpy.mockRestore()
    }
  })

  it('parses preferredPort from env/CLI and falls back to ephemeral port on EADDRINUSE while keeping explicit port strict', async () => {
    expect(parseStandaloneCoreCliArgs([], { ARKME_CORE_PREFERRED_PORT: '43210' })).toMatchObject({ preferredPort: 43210 })
    expect(parseStandaloneCoreCliArgs(['--preferred-port', '43211'], {})).toMatchObject({ preferredPort: 43211 })
    expect(parseStandaloneCoreCliArgs(['--preferred-port=43212'], {})).toMatchObject({ preferredPort: 43212 })
    expect(parseStandaloneCoreCliArgs(['--preferred-port=99999'], {})).toEqual({})
    expect(() => parseStandaloneCoreCliArgs(['--port', '65536'], {})).toThrow(/Invalid --port/)
    expect(() => parseStandaloneCoreCliArgs(['--port=65536'], {})).toThrow(/Invalid --port/)
    expect(() => parseStandaloneCoreCliArgs([], { ARKME_CORE_PORT: '65536' })).toThrow(/Invalid ARKME_CORE_PORT/)
    expect(() => parseStandaloneCoreCliArgs([], { PORT: 'abc' })).toThrow(/Invalid PORT/)

    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-preferred-port-'))
    const holder = createServer((_req, res) => { res.writeHead(200).end('busy') })
    const occupiedPort = await new Promise<number>((resolve, reject) => {
      holder.once('error', reject)
      holder.listen(0, '127.0.0.1', () => {
        const addr = holder.address()
        resolve(typeof addr === 'object' && addr ? addr.port : 0)
      })
    })

    try {
      // Explicit port remains strict and fails fast when occupied.
      await expect(startArkmeStandaloneCore({
        environment: 'test',
        port: occupiedPort,
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-strict'),
        sessionStore: createMemorySessionStore(),
        pendingSessionStore: createMemorySessionStore(),
      })).rejects.toMatchObject({ code: 'EADDRINUSE' })

      // Preferred port falls back to an ephemeral port on EADDRINUSE.
      core = await startArkmeStandaloneCore({
        environment: 'test',
        preferredPort: occupiedPort,
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-fallback'),
        sessionStore: createMemorySessionStore(),
        pendingSessionStore: createMemorySessionStore(),
      })
      expect(core.port).toBeGreaterThan(0)
      expect(core.port).not.toBe(occupiedPort)
      await core.close()
      core = undefined
    } finally {
      await new Promise<void>(resolve => { holder.close(() => { resolve() }) })
    }

    // Once free, preferredPort is reused directly.
    core = await startArkmeStandaloneCore({
      environment: 'test',
      preferredPort: occupiedPort,
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state-reused'),
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    expect(core.port).toBe(occupiedPort)
  })

  it('exposes authenticated /_arkme-core/busy-status reflecting active realtime dictation and rejects webMode/unauthorized callers', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-busy-status-'))
    const controlToken = 'busy-control-token-xyz'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    const unauthRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': 'wrong-token' },
    })
    expect(unauthRes.status).toBe(403)

    const idleRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': controlToken },
    })
    expect(idleRes.status).toBe(200)
    expect(await idleRes.json()).toEqual({ ok: true, busy: false, reasons: [] })

    // Open a realtime dictation WebSocket session and verify busy-status reports it.
    const ws = new WebSocket(`ws://127.0.0.1:${String(core.port)}/arkme-self/api/dictation`, {
      headers: { origin: baseUrl },
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => { resolve() })
      ws.once('error', reject)
    })
    try {
      const busyRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(busyRes.status).toBe(200)
      expect(await busyRes.json()).toEqual({
        ok: true,
        busy: true,
        reasons: ['realtime-dictation'],
      })
    } finally {
      ws.close()
      await new Promise<void>(resolve => { ws.once('close', () => { resolve() }) })
    }

    await vi.waitFor(async () => {
      const afterCloseRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(await afterCloseRes.json()).toEqual({ ok: true, busy: false, reasons: [] })
    })

    // Web BFF mode must reject desktop control busy-status endpoint.
    const webCore = await startArkmeStandaloneCore({
      environment: 'test',
      webMode: true,
      cookieSecret: 'test-web-secret-0123456789abcdef',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'web-state'),
      controlToken,
    })
    try {
      const webRes = await fetch(`${webCore.url.replace(/\/+$/, '')}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(webRes.status).toBe(403)
      const webShutdownRes = await fetch(`${webCore.url.replace(/\/+$/, '')}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(webShutdownRes.status).toBe(403)
    } finally {
      await webCore.close()
    }
  })

  it('supports authenticated desktop /_arkme-core/shutdown with atomic onlyIfIdle check and 503 draining latch', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-shutdown-'))
    const controlToken = 'shutdown-control-token-xyz'
    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    const unauth = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
      method: 'POST',
      headers: { 'x-arkme-core-control-token': 'wrong' },
    })
    expect(unauth.status).toBe(403)

    // Atomic onlyIfIdle refuses with 409 while dictation WebSocket is active and leaves Core running.
    const ws = new WebSocket(`ws://127.0.0.1:${String(core.port)}/arkme-self/api/dictation`, {
      headers: { origin: baseUrl },
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => { resolve() })
      ws.once('error', reject)
    })
    try {
      const busyShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(busyShutdown.status).toBe(409)
      expect(await busyShutdown.json()).toEqual({
        ok: false,
        busy: true,
        reasons: ['realtime-dictation'],
      })
      // Core remains healthy after 409 rejection.
      const health = await fetch(`${baseUrl}/arkme-standalone/health`)
      expect(health.status).toBe(200)
    } finally {
      ws.close()
      await new Promise<void>(resolve => { ws.once('close', () => { resolve() }) })
    }

    await vi.waitFor(async () => {
      const idle = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      }).then(r => r.json()) as { busy: boolean }
      expect(idle.busy).toBe(false)
    })

    // Once idle, onlyIfIdle succeeds atomically and latches shutdown.
    const ok = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-arkme-core-control-token': controlToken,
      },
      body: JSON.stringify({ onlyIfIdle: true }),
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true, shuttingDown: true })
    await shutdownCalled

    // After graceful shutdown completes, the port is closed and released.
    await expect(fetch(`${baseUrl}/arkme-standalone/health`)).rejects.toThrow()
    core = undefined
  })

  it('reports recording-import as busy while a recording upload body is still streaming', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-upload-busy-'))
    const controlToken = 'upload-busy-token-xyz'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore({ accessToken: 'acc_1', refreshToken: 'ref_1', userId: 1 }),
      pendingSessionStore: createMemorySessionStore(),
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    const { request } = await import('node:http')
    const req = request(`${baseUrl}/arkme-self/api/recording/import`, {
      method: 'POST',
      headers: {
        origin: baseUrl,
        'content-type': 'audio/wav',
        'content-length': '64',
        'x-arkme-file-name': 'stream.wav',
        'x-arkme-start-at': String(Date.now()),
        'x-arkme-belong-user': '1',
      },
    })
    const responseDone = new Promise<void>(resolve => {
      req.on('response', res => { res.resume(); res.once('end', () => resolve()) })
      req.on('error', () => resolve())
    })
    req.write(Buffer.alloc(16))

    await vi.waitFor(async () => {
      const status = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      }).then(r => r.json()) as { busy: boolean; reasons: string[] }
      expect(status).toEqual({ ok: true, busy: true, reasons: ['recording-import'] })
    })

    req.destroy()
    await responseDone

    await vi.waitFor(async () => {
      const status = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      }).then(r => r.json()) as { busy: boolean; reasons: string[] }
      expect(status).toEqual({ ok: true, busy: false, reasons: [] })
    })
  })

  it('rejects onlyIfIdle shutdown with 409 active-request while a desktop handler is active and stays healthy (P1-5)', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-p1-5-active-'))
    const controlToken = 'p1-5-active-token-xyz'
    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    let enteredHandler!: () => void
    const handlerEntered = new Promise<void>(resolve => { enteredHandler = resolve })
    let releaseHandler!: () => void
    const handlerGate = new Promise<void>(resolve => { releaseHandler = resolve })
    const originalAuthStatus = ArkmeService.prototype.authStatus
    const authStatusSpy = vi.spyOn(ArkmeService.prototype, 'authStatus').mockImplementation(async function (this: ArkmeService) {
      enteredHandler()
      await handlerGate
      return await originalAuthStatus.call(this)
    })

    try {
      const inFlightApi = fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ operation: 'auth.status', params: {} }),
      })
      await handlerEntered

      const busyStatusRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(busyStatusRes.status).toBe(200)
      expect(await busyStatusRes.json()).toEqual({ ok: true, busy: true, reasons: ['active-request'] })

      const rejectedShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(rejectedShutdown.status).toBe(409)
      expect(await rejectedShutdown.json()).toEqual({
        ok: false,
        busy: true,
        reasons: ['active-request'],
      })

      // Core must NOT have latched shuttingDown or closed runtime after 409!
      const healthRes = await fetch(`${baseUrl}/arkme-standalone/health`)
      expect(healthRes.status).toBe(200)

      releaseHandler()
      const apiRes = await inFlightApi
      expect(apiRes.status).toBe(200)
      expect(authStatusSpy).toHaveBeenCalledTimes(1)

      // Once active handler completes, onlyIfIdle shutdown succeeds cleanly.
      const acceptedShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(acceptedShutdown.status).toBe(200)
      expect(await acceptedShutdown.json()).toEqual({ ok: true, shuttingDown: true })
      await shutdownCalled
      core = undefined
    } finally {
      releaseHandler()
      authStatusSpy.mockRestore()
    }
  })

  it('deterministically rejects delayed-body /arkme-self/api POST with HTTP 503 once shutdown latches without invoking business handlers (R5)', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-r5-drain-'))
    const controlToken = 'r5-drain-token-xyz'
    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    let enteredFirst!: () => void
    const firstEntered = new Promise<void>(resolve => { enteredFirst = resolve })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const originalAuthStatus = ArkmeService.prototype.authStatus
    const authStatusSpy = vi.spyOn(ArkmeService.prototype, 'authStatus').mockImplementation(async function (this: ArkmeService) {
      enteredFirst()
      await firstGate
      return await originalAuthStatus.call(this)
    })

    try {
      // Hold one active desktop handler so unconditional shutdown pauses in waitForDesktopHandlersToDrain()
      // while keeping the server socket open for deterministic 503 verification on the delayed-body request.
      const firstApi = fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ operation: 'auth.status', params: {} }),
      })
      await firstEntered

      const { request } = await import('node:http')
      const payload = JSON.stringify({ operation: 'auth.status', params: {} })
      const delayedReq = request(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          expect: '100-continue',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
        },
      })
      const serverEnteredHandler = new Promise<void>((resolve, reject) => {
        delayedReq.once('continue', () => { resolve() })
        delayedReq.once('error', reject)
      })
      const delayedResponsePromise = new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        delayedReq.on('response', res => {
          const chunks: Buffer[] = []
          res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
          res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
        })
        delayedReq.on('error', reject)
      })

      // Wait for HTTP 100-Continue proving Node's server already routed delayedReq past the initial
      // shuttingDown check (false) into readRequestBody(), then write the first 10 bytes deterministically.
      await serverEnteredHandler
      await new Promise<void>((resolve, reject) => {
        delayedReq.write(payload.slice(0, 10), err => (err ? reject(err) : resolve()))
      })

      // Trigger unconditional shutdown (app-quit path): latches shuttingDown=true and drains firstApi.
      const shutdownRes = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: false }),
      })
      expect(shutdownRes.status).toBe(200)
      expect(await shutdownRes.json()).toEqual({ ok: true, shuttingDown: true })

      // Complete delayedReq's body after shutdown latched -> MUST hit the post-readRequestBody
      // shuttingDown check, return real HTTP 503 JSON, and NEVER dispatch authStatus a second time!
      delayedReq.end(payload.slice(10))
      const delayedOutcome = await delayedResponsePromise
      expect(delayedOutcome.statusCode).toBe(503)
      expect(JSON.parse(delayedOutcome.body)).toMatchObject({
        ok: false,
        error: { code: 'standalone-core-shutting-down' },
      })
      expect(authStatusSpy).toHaveBeenCalledTimes(1)

      // Release firstApi so drain finishes cleanly and shutdown completes.
      releaseFirst()
      const firstRes = await firstApi
      expect(firstRes.status).toBe(200)
      await shutdownCalled
      expect(authStatusSpy).toHaveBeenCalledTimes(1)
      core = undefined
    } finally {
      releaseFirst()
      authStatusSpy.mockRestore()
    }
  })

  it('rejects onlyIfIdle shutdown with 409 active-request while a proxied DSH response is in flight (P1-5 proxy)', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-p1-5-proxy-'))
    const controlToken = 'p1-5-proxy-token-xyz'
    let dshEntered!: () => void
    const dshRequestArrived = new Promise<void>(resolve => { dshEntered = resolve })
    let releaseDsh!: () => void
    const dshGate = new Promise<void>(resolve => { releaseDsh = resolve })

    mockDshServer = createServer((_req, res) => {
      dshEntered()
      void dshGate.then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, data: { desktops: [] } }))
      })
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshAddr = mockDshServer.address() as { port: number }
    const dshOrigin = `http://127.0.0.1:${String(dshAddr.port)}`

    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      initialDshTarget: { origin: dshOrigin },
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    try {
      const proxiedRequest = fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ operation: 'remote.desktops.list', params: {} }),
      })
      await dshRequestArrived

      const busyShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(busyShutdown.status).toBe(409)
      expect(await busyShutdown.json()).toEqual({
        ok: false,
        busy: true,
        reasons: ['active-request'],
      })

      // Core stays healthy while proxied request completes.
      expect((await fetch(`${baseUrl}/arkme-standalone/health`)).status).toBe(200)

      releaseDsh()
      const proxiedRes = await proxiedRequest
      expect(proxiedRes.status).toBe(200)

      const idleShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(idleShutdown.status).toBe(200)
      expect(await idleShutdown.json()).toEqual({ ok: true, shuttingDown: true })
      await shutdownCalled
      core = undefined
    } finally {
      releaseDsh()
    }
  })

  it('does not block busy-status or onlyIfIdle shutdown on explicit background read polling (ai-letter.unread)', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-bg-read-'))
    const controlToken = 'bg-read-token-xyz'
    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    let enteredBg!: () => void
    const bgEntered = new Promise<void>(resolve => { enteredBg = resolve })
    let releaseBg!: () => void
    const bgGate = new Promise<void>(resolve => { releaseBg = resolve })
    const bgSpy = vi.spyOn(ArkmeService.prototype, 'aiLetterUnread').mockImplementation(async () => {
      enteredBg()
      await bgGate
      return { has_unread: false, unread_count: 0 }
    })

    try {
      const bgReq = fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ operation: 'ai-letter.unread', params: {} }),
      }).catch(() => undefined)
      await bgEntered

      const busyRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(busyRes.status).toBe(200)
      expect(await busyRes.json()).toEqual({ ok: true, busy: false, reasons: [] })

      const shutdownRes = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(shutdownRes.status).toBe(200)
      expect(await shutdownRes.json()).toEqual({ ok: true, shuttingDown: true })
      releaseBg()
      await Promise.all([bgReq, shutdownCalled])
      core = undefined
    } finally {
      releaseBg()
      bgSpy.mockRestore()
    }
  })

  it('does not block busy-status or onlyIfIdle shutdown on DSH GET/HEAD/OPTIONS pre-header requests or SSE streams while blocking non-SSE POSTs until headers/completion', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-dsh-sse-idle-'))
    const controlToken = 'dsh-sse-idle-token-xyz'
    const openUpstreamStreams: Array<{ end: () => void }> = []
    const methodArrived = new Map<string, () => void>()
    const methodGates = new Map<string, Promise<void>>()
    const methodReleases = new Map<string, () => void>()
    const methodReadyPromises = new Map<string, Promise<void>>()
    for (const method of ['GET', 'HEAD', 'OPTIONS'] as const) {
      methodReadyPromises.set(method, new Promise<void>(resolve => { methodArrived.set(method, resolve) }))
      methodGates.set(method, new Promise<void>(resolve => { methodReleases.set(method, resolve) }))
    }

    let postSseEntered!: () => void
    const postSseArrived = new Promise<void>(resolve => { postSseEntered = resolve })
    let releasePostSseHeaders!: () => void
    const postSseHeaderGate = new Promise<void>(resolve => { releasePostSseHeaders = resolve })

    let mutateEntered!: () => void
    const mutateArrived = new Promise<void>(resolve => { mutateEntered = resolve })
    let releaseMutate!: () => void
    const mutateGate = new Promise<void>(resolve => { releaseMutate = resolve })

    mockDshServer = createServer((req, res) => {
      if (req.url === '/api/pre-header' && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')) {
        methodArrived.get(req.method)?.()
        void methodGates.get(req.method)?.then(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ method: req.method }))
          }
        })
        return
      }
      if (req.url === '/api/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        res.write(': connected\n\n')
        openUpstreamStreams.push(res)
        req.on('close', () => {
          if (!res.writableEnded) res.end()
        })
        return
      }
      if (req.url === '/api/stream-post' && req.method === 'POST') {
        postSseEntered()
        void postSseHeaderGate.then(() => {
          if (res.writableEnded || res.destroyed) return
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
          })
          res.write('data: ready\n\n')
          openUpstreamStreams.push(res)
          req.on('close', () => {
            if (!res.writableEnded) res.end()
          })
        })
        return
      }
      if (req.url === '/api/mutate' && req.method === 'POST') {
        mutateEntered()
        void mutateGate.then(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
        })
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshAddr = mockDshServer.address() as { port: number }
    const dshOrigin = `http://127.0.0.1:${String(dshAddr.port)}`

    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      initialDshTarget: { origin: dshOrigin },
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    const getSseAbort = new AbortController()
    const postSseAbort = new AbortController()
    try {
      // 1. Verify GET / HEAD / OPTIONS are exempt by HTTP method even BEFORE upstream sends any headers.
      for (const method of ['GET', 'HEAD', 'OPTIONS'] as const) {
        const pendingReq = fetch(`${baseUrl}/api/pre-header`, { method })
        await methodReadyPromises.get(method)
        const preHeaderBusy = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
          headers: { 'x-arkme-core-control-token': controlToken },
        })
        expect(preHeaderBusy.status).toBe(200)
        expect(await preHeaderBusy.json()).toEqual({ ok: true, busy: false, reasons: [] })
        methodReleases.get(method)?.()
        expect((await pendingReq).status).toBe(200)
      }

      // 2. Open long-lived GET SSE stream proxied to DSH and read its initial heartbeat.
      const getSseRes = await fetch(`${baseUrl}/api/events`, { signal: getSseAbort.signal })
      expect(getSseRes.status).toBe(200)
      const getReader = getSseRes.body!.getReader()
      const firstGetChunk = await getReader.read()
      expect(new TextDecoder().decode(firstGetChunk.value)).toContain(': connected')

      // 3. POST returning text/event-stream blocks BEFORE SSE headers arrive, then releases immediately once headers arrive.
      const postSsePromise = fetch(`${baseUrl}/api/stream-post`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: postSseAbort.signal,
      })
      await postSseArrived
      const postPreHeaderBusy = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(await postPreHeaderBusy.json()).toEqual({ ok: true, busy: true, reasons: ['active-request'] })

      releasePostSseHeaders()
      const postSseRes = await postSsePromise
      expect(postSseRes.status).toBe(200)
      const postReader = postSseRes.body!.getReader()
      const firstPostChunk = await postReader.read()
      expect(new TextDecoder().decode(firstPostChunk.value)).toContain('data: ready')

      // Both long-lived SSE streams are open, yet busy-status must report idle.
      const idleStatusRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(idleStatusRes.status).toBe(200)
      expect(await idleStatusRes.json()).toEqual({ ok: true, busy: false, reasons: [] })

      // 4. A genuine in-flight non-SSE POST mutation to DSH must still report active-request and reject onlyIfIdle shutdown.
      const mutatePromise = fetch(`${baseUrl}/api/mutate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'save' }),
      })
      await mutateArrived

      const busyStatusRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(await busyStatusRes.json()).toEqual({ ok: true, busy: true, reasons: ['active-request'] })

      const busyShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(busyShutdown.status).toBe(409)
      expect(await busyShutdown.json()).toEqual({ ok: false, busy: true, reasons: ['active-request'] })

      // 5. Once the mutation finishes, onlyIfIdle shutdown succeeds even while both DSH SSE streams remain connected.
      releaseMutate()
      expect((await mutatePromise).status).toBe(200)

      const idleShutdown = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(idleShutdown.status).toBe(200)
      expect(await idleShutdown.json()).toEqual({ ok: true, shuttingDown: true })
      await shutdownCalled
      core = undefined
    } finally {
      for (const release of methodReleases.values()) release()
      releasePostSseHeaders()
      releaseMutate()
      getSseAbort.abort()
      postSseAbort.abort()
      for (const stream of openUpstreamStreams) {
        stream.end()
      }
    }
  })

  it('aborts downstream connection on mid-body upstream drop and releases active-request when a pipelined client disconnects', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-dsh-proxy-resilience-'))
    const controlToken = 'dsh-proxy-resilience-token-xyz'
    let partialSocketDestroy!: () => void
    let pipelinedGetArrived!: () => void
    const pipelinedGetReady = new Promise<void>(resolve => { pipelinedGetArrived = resolve })
    let pipelinedPostArrived!: () => void
    const pipelinedPostReady = new Promise<void>(resolve => { pipelinedPostArrived = resolve })
    let pipelinedGetClosed!: () => void
    const pipelinedGetClosedPromise = new Promise<void>(resolve => { pipelinedGetClosed = resolve })
    let pipelinedPostClosed!: () => void
    const pipelinedPostClosedPromise = new Promise<void>(resolve => { pipelinedPostClosed = resolve })

    mockDshServer = createServer((req, res) => {
      if (req.url === '/api/truncated' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"partial":true')
        partialSocketDestroy = () => {
          req.socket.destroy()
        }
        setTimeout(() => { partialSocketDestroy() }, 20)
        return
      }
      if (req.url === '/api/pipe-get' && req.method === 'GET') {
        pipelinedGetArrived()
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(': open\n\n')
        req.on('close', () => {
          pipelinedGetClosed()
          if (!res.writableEnded) res.end()
        })
        return
      }
      if (req.url === '/api/pipe-post' && req.method === 'POST') {
        pipelinedPostArrived()
        req.on('close', () => {
          pipelinedPostClosed()
          if (!res.writableEnded) res.end()
        })
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshAddr = mockDshServer.address() as { port: number }
    const dshOrigin = `http://127.0.0.1:${String(dshAddr.port)}`

    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      initialDshTarget: { origin: dshOrigin },
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    const baseUrl = core.url.replace(/\/+$/, '')
    const parsedBase = new URL(baseUrl)

    // 1. Mid-body upstream TCP reset must abort downstream response instead of terminating chunked body cleanly.
    const truncatedRes = await fetch(`${baseUrl}/api/truncated`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(truncatedRes.status).toBe(200)
    await expect(truncatedRes.text()).rejects.toThrow()

    // Busy counter must return to idle after the aborted stream.
    const afterTruncatedBusy = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': controlToken },
    })
    expect(await afterTruncatedBusy.json()).toEqual({ ok: true, busy: false, reasons: [] })

    // 2. HTTP/1.1 pipelined GET + POST on one TCP connection: destroying the client socket must destroy BOTH upstreams and clear active-request.
    const rawSocket = createConnection({ host: parsedBase.hostname, port: Number(parsedBase.port) })
    await new Promise<void>((resolve, reject) => {
      rawSocket.once('connect', () => { resolve() })
      rawSocket.once('error', reject)
    })
    rawSocket.write(
      'GET /api/pipe-get HTTP/1.1\r\n'
      + `Host: ${parsedBase.host}\r\n`
      + 'Connection: keep-alive\r\n\r\n'
      + 'POST /api/pipe-post HTTP/1.1\r\n'
      + `Host: ${parsedBase.host}\r\n`
      + 'Content-Type: application/json\r\n'
      + 'Content-Length: 2\r\n'
      + 'Connection: keep-alive\r\n\r\n'
      + '{}',
    )
    await Promise.all([pipelinedGetReady, pipelinedPostReady])

    // While pipelined POST is in flight, busy-status reports active-request.
    const duringPipeBusy = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': controlToken },
    })
    expect(await duringPipeBusy.json()).toEqual({ ok: true, busy: true, reasons: ['active-request'] })

    // Disconnect raw client socket abruptly.
    rawSocket.destroy()
    await Promise.all([pipelinedGetClosedPromise, pipelinedPostClosedPromise])

    // Busy counter must immediately settle back to idle (no leaked active-request from queued ServerResponse).
    const afterPipeBusy = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': controlToken },
    })
    expect(await afterPipeBusy.json()).toEqual({ ok: true, busy: false, reasons: [] })
  })

  it('does not block busy-status on DSH-forwarded background read and aborts upstream proxy when client disconnects', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-dsh-bg-read-'))
    const controlToken = 'dsh-bg-read-token-xyz'
    let dshEntered!: () => void
    const dshArrived = new Promise<void>(resolve => { dshEntered = resolve })
    let upstreamClosed!: () => void
    const upstreamClosedPromise = new Promise<void>(resolve => { upstreamClosed = resolve })

    mockDshServer = createServer((req, res) => {
      dshEntered()
      req.on('close', () => {
        upstreamClosed()
        if (!res.writableEnded) res.end()
      })
      res.on('close', () => {
        upstreamClosed()
      })
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshAddr = mockDshServer.address() as { port: number }
    const dshOrigin = `http://127.0.0.1:${String(dshAddr.port)}`

    let shutdownResolved!: () => void
    const shutdownCalled = new Promise<void>(resolve => { shutdownResolved = resolve })
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
      initialDshTarget: { origin: dshOrigin },
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      onShutdownRequest: () => { shutdownResolved() },
    })
    const baseUrl = core.url.replace(/\/+$/, '')

    const clientAbort = new AbortController()
    try {
      const bgReq = fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ operation: 'miniapps.notifications.summary', params: {} }),
        signal: clientAbort.signal,
      }).catch(() => undefined)
      await dshArrived

      const busyRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
        headers: { 'x-arkme-core-control-token': controlToken },
      })
      expect(busyRes.status).toBe(200)
      expect(await busyRes.json()).toEqual({ ok: true, busy: false, reasons: [] })

      // Aborting the client request tears down the upstream proxy request promptly.
      clientAbort.abort()
      await Promise.all([bgReq, upstreamClosedPromise])

      const shutdownRes = await fetch(`${baseUrl}/_arkme-core/shutdown`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ onlyIfIdle: true }),
      })
      expect(shutdownRes.status).toBe(200)
      expect(await shutdownRes.json()).toEqual({ ok: true, shuttingDown: true })
      await shutdownCalled
      core = undefined
    } finally {
      clientAbort.abort()
    }
  })

  it('attaches native local file opener in desktop standalone mode and refuses local open in webMode', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-local-open-'))
    const openedPaths: string[] = []
    const sessionStore = createMemorySessionStore()
    await sessionStore.write({ accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 })

    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state-desktop'),
      sessionStore,
      pendingSessionStore: createMemorySessionStore(),
      openLocalPath: async (targetPath: string) => {
        openedPaths.push(targetPath)
      },
    })

    const desktopBaseUrl = core.url.replace(/\/+$/, '')
    const stagedRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
      body: JSON.stringify({
        operation: 'files.stage-bytes',
        params: {
          fileName: 'report.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          contentBase64: Buffer.from('PK\x03\x04demo').toString('base64'),
        },
      }),
    })
    expect(stagedRes.status).toBe(200)
    const stagedJson = await stagedRes.json() as { ok: boolean; value: { fileRef: string } }
    expect(stagedJson.ok).toBe(true)

    const openRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
      body: JSON.stringify({ operation: 'files.local.open', params: { fileRef: stagedJson.value.fileRef } }),
    })
    expect(openRes.status).toBe(200)
    const openJson = await openRes.json() as { ok: boolean; value: { opened: boolean } }
    expect(openJson.ok).toBe(true)
    expect(openJson.value.opened).toBe(true)
    expect(openedPaths.length).toBe(1)
    expect(openedPaths[0]?.endsWith('report.xlsx')).toBe(true)

    const folderRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
      body: JSON.stringify({ operation: 'files.local.open-folder', params: { fileRef: stagedJson.value.fileRef } }),
    })
    expect(folderRes.status).toBe(200)
    const folderJson = await folderRes.json() as { ok: boolean; value: { folderOpened: boolean } }
    expect(folderJson.ok).toBe(true)
    expect(folderJson.value.folderOpened).toBe(true)
    expect(openedPaths.length).toBe(2)

    await core.close()
    core = undefined

    const webOpenedPaths: string[] = []
    const cookieSecret = 'test-web-cookie-secret-0123456789abcdef'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state-web'),
      webMode: true,
      cookieSecret,
      openLocalPath: async (targetPath: string) => {
        webOpenedPaths.push(targetPath)
      },
    })
    const webBaseUrl = core.url.replace(/\/+$/, '')
    const { sid, signedValue } = createSignedWebSessionId(cookieSecret)
    const sessionKey = deriveWebCookieAesKey(cookieSecret, 'session', 'arkme_web_session_test')
    const sessionCookie = encryptWebSessionCookie(
      { accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 },
      sessionKey,
      Date.now(),
      3600,
      buildWebCookieAad('session', 'arkme_web_session_test', sid),
    )
    const webCookieHeader = `arkme_web_sid_test=${signedValue}; arkme_web_session_test=${sessionCookie}`
    const webStagedRes = await fetch(`${webBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: webBaseUrl,
        cookie: webCookieHeader,
      },
      body: JSON.stringify({
        operation: 'files.stage-bytes',
        params: {
          fileName: 'web-report.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          contentBase64: Buffer.from('PK\x03\x04demo').toString('base64'),
        },
      }),
    })
    expect(webStagedRes.status).toBe(200)
    const webStagedJson = await webStagedRes.json() as { ok: boolean; value: { fileRef: string } }
    expect(webStagedJson.ok).toBe(true)

    const webOpenRes = await fetch(`${webBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: webBaseUrl,
        cookie: webCookieHeader,
      },
      body: JSON.stringify({ operation: 'files.local.open', params: { fileRef: webStagedJson.value.fileRef } }),
    })
    const webOpenJson = await webOpenRes.json() as { ok: boolean; error?: { code?: string } }
    expect(webOpenJson.ok).toBe(false)
    expect(webOpenJson.error?.code).toBe('file-open-failed')
    expect(webOpenedPaths).toEqual([])
  })

  it('activates pooled HTTP transport by default for desktop and webMode standalone cores and uses injected transport when fetchImpl is supplied', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-transport-'))
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    try {
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-desktop-pooled'),
        sessionStore: createMemorySessionStore(),
        pendingSessionStore: createMemorySessionStore(),
      })
      expect(core.transportMode).toBe('pooled')
      expect(infoSpy).toHaveBeenCalledWith(
        'dsh-arkme: standalone_core_transport',
        expect.objectContaining({ webMode: false, transport: 'pooled', pooled: true }),
      )
      await core.close()
      core = undefined

      const cookieSecret = 'test-web-cookie-secret-0123456789abcdef'
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-web-pooled'),
        webMode: true,
        cookieSecret,
      })
      expect(core.transportMode).toBe('pooled')
      expect(infoSpy).toHaveBeenCalledWith(
        'dsh-arkme: standalone_core_transport',
        expect.objectContaining({ webMode: true, transport: 'pooled', pooled: true }),
      )
      await core.close()
      core = undefined

      const customDispose = vi.fn()
      const customFetch = Object.assign(
        vi.fn(async () => new Response(JSON.stringify({ code: 0 }), { status: 200 })),
        { dispose: customDispose },
      )
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-injected'),
        sessionStore: createMemorySessionStore(),
        pendingSessionStore: createMemorySessionStore(),
        fetchImpl: customFetch as unknown as typeof fetch,
      })
      expect(core.transportMode).toBe('injected')
      expect(infoSpy).toHaveBeenCalledWith(
        'dsh-arkme: standalone_core_transport',
        expect.objectContaining({ webMode: false, transport: 'injected', pooled: false }),
      )
      // Repeated close() must be idempotent and never dispose an externally injected fetchImpl.
      await core.close()
      await core.close()
      expect(customDispose).not.toHaveBeenCalled()
      core = undefined

      // Startup failure on an already-bound strict port must cleanly reject without leaking the pool or server.
      const occupant = createServer((_req, res) => { res.end('ok') })
      await new Promise<void>(resolve => occupant.listen(0, '127.0.0.1', () => resolve()))
      const occupiedPort = (occupant.address() as { port: number }).port
      try {
        await expect(startArkmeStandaloneCore({
          environment: 'test',
          dshHome: tmpDir,
          stateDirectory: join(tmpDir, 'state-eaddrinuse'),
          sessionStore: createMemorySessionStore(),
          pendingSessionStore: createMemorySessionStore(),
          port: occupiedPort,
        })).rejects.toThrow()
      } finally {
        await new Promise<void>(resolve => occupant.close(() => resolve()))
      }
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('routes real standalone-core requests through shared pooled transport, keeps it alive across web sessions, and disposes exactly once on failure or close', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-keepalive-'))
    const { createArkmePooledFetch } = await import('../src/services/http-transport.js')
    const makeObservablePool = () => {
      const inner = createArkmePooledFetch()
      const poolCalls: Array<{ pool: string; url: string }> = []
      const disposeSpy = vi.fn(() => { inner.dispose() })
      const okResponse = (init?: RequestInit) => {
        const authHeader = init?.headers instanceof Headers
          ? init.headers.get('authorization') ?? ''
          : (init?.headers as Record<string, string> | undefined)?.authorization
            ?? (init?.headers as Record<string, string> | undefined)?.Authorization
            ?? ''
        const uid = authHeader.includes('acc_43') ? 43 : 42
        return Promise.resolve(new Response(JSON.stringify({
          code: 200,
          data: { id: uid, user_id: uid, nickname: `PooledUser${uid}`, avatar: '', jotmo_id: `pooled${uid}`, account_type: 1, created_at: 1 },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }))
      }
      const wrapped = Object.assign(
        (input: Parameters<typeof inner>[0], init?: Parameters<typeof inner>[1]) => {
          poolCalls.push({ pool: 'default', url: String(input) })
          return okResponse(init)
        },
        {
          isArkmePooledFetch: true as const,
          fetchPool: (pool: 'interactive' | 'background', input: Parameters<typeof inner>[0], init?: RequestInit) => {
            poolCalls.push({ pool, url: String(input) })
            return okResponse(init)
          },
          dispose: disposeSpy,
          stats: () => inner.stats(),
        },
      )
      return { wrapped, poolCalls, disposeSpy }
    }

    // 1. Desktop standalone core routes real API calls through shared pooled fetch and disposes once across repeated close().
    const desktopPool = makeObservablePool()
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state-live-pool'),
      sessionStore: createMemorySessionStore({ userId: 42, accessToken: 'tok-live', refreshToken: 'ref-live' }),
      pendingSessionStore: createMemorySessionStore(),
      createPooledFetch: () => desktopPool.wrapped as never,
    })
    expect(core.transportMode).toBe('pooled')
    const baseUrl = core.url.replace(/\/+$/, '')
    const res = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ operation: 'user.profile.refresh', params: {} }),
    })
    expect(res.status).toBe(200)
    expect(desktopPool.poolCalls.some(call => call.pool === 'interactive' && call.url.includes('/api/v1/auth/'))).toBe(true)
    expect(desktopPool.disposeSpy).not.toHaveBeenCalled()
    await core.close()
    await core.close()
    expect(desktopPool.disposeSpy).toHaveBeenCalledTimes(1)
    core = undefined

    // 2. Web mode shares the single pool across sessions: evicting session 1 must NOT dispose the pool used by session 2.
    const webPool = makeObservablePool()
    const cookieSecret = 'test-web-cookie-secret-0123456789abcdef'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state-web-shared-pool'),
      webMode: true,
      cookieSecret,
      maxWebSessions: 1,
      createPooledFetch: () => webPool.wrapped as never,
    })
    const webBaseUrl = core.url.replace(/\/+$/, '')
    const makeCookie = (uid: number) => {
      const { sid, signedValue } = createSignedWebSessionId(cookieSecret)
      const sessionKey = deriveWebCookieAesKey(cookieSecret, 'session', 'arkme_web_session_test')
      const sessionCookie = encryptWebSessionCookie(
        { accessToken: `acc_${uid}`, refreshToken: `ref_${uid}`, userId: uid },
        sessionKey,
        Date.now(),
        3600,
        buildWebCookieAad('session', 'arkme_web_session_test', sid),
      )
      return `arkme_web_sid_test=${signedValue}; arkme_web_session_test=${sessionCookie}`
    }
    const r1 = await fetch(`${webBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: webBaseUrl, cookie: makeCookie(42) },
      body: JSON.stringify({ operation: 'user.profile.refresh', params: {} }),
    })
    expect(r1.status).toBe(200)
    const countAfterFirst = webPool.poolCalls.length
    expect(countAfterFirst).toBeGreaterThan(0)
    // Second distinct web session evicts the first (webSessionMaxEntries=1); shared pool must remain live!
    const r2 = await fetch(`${webBaseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: webBaseUrl, cookie: makeCookie(43) },
      body: JSON.stringify({ operation: 'user.profile.refresh', params: {} }),
    })
    expect(r2.status).toBe(200)
    expect(webPool.poolCalls.length).toBeGreaterThan(countAfterFirst)
    expect(webPool.disposeSpy).not.toHaveBeenCalled()
    await core.close()
    expect(webPool.disposeSpy).toHaveBeenCalledTimes(1)
    core = undefined

    // 3. Startup failure on an occupied strict port disposes the newly created pool exactly once.
    const failedPool = makeObservablePool()
    const occupant = createServer((_req, res) => { res.end('ok') })
    await new Promise<void>(resolve => occupant.listen(0, '127.0.0.1', () => resolve()))
    const occupiedPort = (occupant.address() as { port: number }).port
    try {
      await expect(startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-eaddrinuse-dispose'),
        sessionStore: createMemorySessionStore(),
        pendingSessionStore: createMemorySessionStore(),
        port: occupiedPort,
        createPooledFetch: () => failedPool.wrapped as never,
      })).rejects.toThrow()
      expect(failedPool.disposeSpy).toHaveBeenCalledTimes(1)
    } finally {
      await new Promise<void>(resolve => occupant.close(() => resolve()))
    }
  })

  it('wires export directory picker bridge and folder opener in desktop standalone mode while refusing webMode', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-export-picker-'))
    const chosenDir = join(tmpDir, 'My Export Folder')
    mkdirSync(chosenDir, { recursive: true })
    const canonicalChosenDir = realpathSync(chosenDir)
    const backupRoot = join(canonicalChosenDir, '即我数据备份-测试')
    mkdirSync(backupRoot, { recursive: true })
    writeFileSync(join(backupRoot, '.arkme-backup.json'), JSON.stringify({ schema: 1, scope: 'test:42' }), 'utf8')

    const legacyChosenDir = join(tmpDir, 'Legacy Export Folder')
    mkdirSync(legacyChosenDir, { recursive: true })
    const canonicalLegacyChosenDir = realpathSync(legacyChosenDir)
    const legacyBackupRoot = join(canonicalLegacyChosenDir, '即我备份-test-42')
    mkdirSync(legacyBackupRoot, { recursive: true })
    writeFileSync(join(legacyBackupRoot, '.arkme-backup.json'), JSON.stringify({ schema: 1, scope: 'test:42' }), 'utf8')

    const bridgeToken = 'p'.repeat(48)
    const bridgeRequests: Array<{ method?: string; url?: string; token?: string | string[]; body: string }> = []
    let bridgeMode: 'pick' | 'pick-legacy' | 'cancel' | 'fail' = 'pick'
    const pickerBridgeServer = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', chunk => { chunks.push(Buffer.from(chunk)) })
      req.on('end', () => {
        bridgeRequests.push({
          method: req.method,
          url: req.url,
          token: req.headers['x-arkme-picker-token'],
          body: Buffer.concat(chunks).toString('utf8'),
        })
        if (req.method !== 'POST' || req.url !== '/choose-directory' || req.headers['x-arkme-picker-token'] !== bridgeToken) {
          res.writeHead(404).end()
          return
        }
        if (bridgeMode === 'fail') {
          res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'dialog failed' }))
          return
        }
        if (bridgeMode === 'cancel') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ canceled: true }))
          return
        }
        const selectedPath = bridgeMode === 'pick-legacy' ? legacyChosenDir : chosenDir
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ canceled: false, path: selectedPath }))
      })
    })
    await new Promise<void>(resolve => pickerBridgeServer.listen(0, '127.0.0.1', () => resolve()))
    const bridgePort = (pickerBridgeServer.address() as { port: number }).port
    const prevBridgeUrl = process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL
    const prevBridgeToken = process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN

    try {
      process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL = `http://127.0.0.1:${bridgePort}/choose-directory`
      process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN = bridgeToken

      const openedPaths: string[] = []
      const sessionStore = createMemorySessionStore()
      await sessionStore.write({ accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 })

      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-desktop-export'),
        sessionStore,
        pendingSessionStore: createMemorySessionStore(),
        openLocalPath: async (targetPath: string) => {
          openedPaths.push(targetPath)
        },
      })

      const desktopBaseUrl = core.url.replace(/\/+$/, '')

      // 1. Desktop standalone core picks a directory (with spaces) via the Electron bridge env vars.
      const pickRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(pickRes.status).toBe(200)
      const pickJson = await pickRes.json() as {
        ok: boolean
        value?: {
          accountScope: string
          canceled: boolean
          destinationRef?: string
          displayName?: string
          displayPath?: string
        }
      }
      expect(pickJson.ok).toBe(true)
      expect(pickJson.value).toMatchObject({
        accountScope: 'test:42',
        canceled: false,
        displayName: 'My Export Folder',
        displayPath: canonicalChosenDir,
      })
      expect(typeof pickJson.value?.destinationRef).toBe('string')
      expect(bridgeRequests).toHaveLength(1)
      expect(bridgeRequests[0]).toMatchObject({
        method: 'POST',
        url: '/choose-directory',
        token: bridgeToken,
      })
      expect(JSON.parse(bridgeRequests[0]!.body)).toEqual({ title: '选择导出文件夹' })

      // 2. Opening the picked export directory invokes the desktop standalone local file opener.
      const openDirRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.open',
          params: { expectedAccountScope: 'test:42', destinationRef: pickJson.value!.destinationRef },
        }),
      })
      expect(openDirRes.status).toBe(200)
      expect(openedPaths).toEqual([backupRoot])

      // 2b. Opening an existing legacy 即我备份-<env>-<uid> backup folder resolves and opens that legacy folder.
      bridgeMode = 'pick-legacy'
      const legacyPickRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(legacyPickRes.status).toBe(200)
      const legacyPickJson = await legacyPickRes.json() as { ok: boolean; value?: { destinationRef?: string } }
      expect(legacyPickJson.ok).toBe(true)
      const openLegacyDirRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.open',
          params: { expectedAccountScope: 'test:42', destinationRef: legacyPickJson.value!.destinationRef },
        }),
      })
      expect(openLegacyDirRes.status).toBe(200)
      expect(openedPaths).toEqual([backupRoot, legacyBackupRoot])

      // 3. Cancellation from the bridge is preserved cleanly.
      bridgeMode = 'cancel'
      const cancelRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(cancelRes.status).toBe(200)
      expect(await cancelRes.json()).toEqual({
        ok: true,
        value: { accountScope: 'test:42', canceled: true },
      })

      // 4. Bridge HTTP failures surface actionable error semantics instead of 500 internal-error.
      bridgeMode = 'fail'
      const failRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(failRes.status).toBe(502)
      const failJson = await failRes.json() as { ok: boolean; error?: { code?: string; message?: string; retryable?: boolean } }
      expect(failJson).toMatchObject({
        ok: false,
        error: { code: 'backup-directory-pick-failed', message: '桌面目录选择失败，请重试', retryable: true },
      })

      // 5. Missing bridge env in desktop mode preserves the exact capability error message.
      delete process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL
      delete process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN
      const noBridgeRes = await fetch(`${desktopBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: desktopBaseUrl },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(noBridgeRes.status).toBe(409)
      const noBridgeJson = await noBridgeRes.json() as { ok: boolean; error?: { code?: string; message?: string } }
      expect(noBridgeJson).toMatchObject({
        ok: false,
        error: { code: 'backup-directory-invalid', message: '当前宿主没有本机目录选择能力，请在桌面客户端导出' },
      })

      await core.close()
      core = undefined

      // 6. webMode never attaches the picker even when bridge env vars and pickExportDirectory are present.
      process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL = `http://127.0.0.1:${bridgePort}/choose-directory`
      process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN = bridgeToken
      bridgeMode = 'pick'
      const bridgeCallsBeforeWeb = bridgeRequests.length
      const webPickerSpy = vi.fn(async () => chosenDir)
      const cookieSecret = 'test-web-cookie-secret-0123456789abcdef'
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state-web-export'),
        webMode: true,
        cookieSecret,
        pickExportDirectory: webPickerSpy,
      })
      const webBaseUrl = core.url.replace(/\/+$/, '')
      const { sid, signedValue } = createSignedWebSessionId(cookieSecret)
      const sessionKey = deriveWebCookieAesKey(cookieSecret, 'session', 'arkme_web_session_test')
      const sessionCookie = encryptWebSessionCookie(
        { accessToken: 'acc_42', refreshToken: 'ref_42', userId: 42 },
        sessionKey,
        Date.now(),
        3600,
        buildWebCookieAad('session', 'arkme_web_session_test', sid),
      )
      const webCookieHeader = `arkme_web_sid_test=${signedValue}; arkme_web_session_test=${sessionCookie}`
      const webPickRes = await fetch(`${webBaseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: webBaseUrl, cookie: webCookieHeader },
        body: JSON.stringify({
          operation: 'data.export.directory.pick',
          params: { expectedAccountScope: 'test:42' },
        }),
      })
      expect(webPickRes.status).toBe(409)
      const webPickJson = await webPickRes.json() as { ok: boolean; error?: { code?: string; message?: string } }
      expect(webPickJson).toMatchObject({
        ok: false,
        error: { code: 'backup-directory-invalid', message: '当前宿主没有本机目录选择能力，请在桌面客户端导出' },
      })
      expect(webPickerSpy).not.toHaveBeenCalled()
      expect(bridgeRequests.length).toBe(bridgeCallsBeforeWeb)
    } finally {
      if (prevBridgeUrl === undefined) delete process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL
      else process.env.ARKME_DIRECTORY_PICKER_BRIDGE_URL = prevBridgeUrl
      if (prevBridgeToken === undefined) delete process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN
      else process.env.ARKME_DIRECTORY_PICKER_BRIDGE_TOKEN = prevBridgeToken
      await new Promise<void>(resolve => pickerBridgeServer.close(() => resolve()))
    }
  })
})
