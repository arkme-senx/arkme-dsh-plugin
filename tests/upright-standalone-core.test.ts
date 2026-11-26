import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'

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
    const controlToken = 'test-control-token-123'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken,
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
})
