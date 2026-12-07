import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArkmeService } from '../src/arkme-service.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'
import {
  buildWebCookieAad,
  createSignedWebSessionId,
  deriveWebCookieAesKey,
  encryptWebSessionCookie,
} from '../src/web-cookie-session-store.js'

function createMemorySessionStore(): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined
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
})
