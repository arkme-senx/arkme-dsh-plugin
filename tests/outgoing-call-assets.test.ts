import { runInNewContext } from 'node:vm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createOutgoingCallAssetHandler } from '../src/outgoing-call-assets.js'

const assetDirectory = join(import.meta.dirname, '..', 'assets', 'desktop_call')

async function request(path: string, method = 'GET') {
  let status = 0
  let headers: Record<string, string | number | readonly string[]> = {}
  const chunks: Buffer[] = []
  const req = { method, url: path } as IncomingMessage
  const res = {
    writeHead(nextStatus: number, nextHeaders: Record<string, string | number | readonly string[]>) {
      status = nextStatus
      headers = nextHeaders
      return this
    },
    end(chunk?: string | Uint8Array) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk))
      return this
    },
  } as unknown as ServerResponse
  await createOutgoingCallAssetHandler({
    routePrefix: '/arkme-self/api/call',
    assetDirectory,
  })(req, res)
  return { status, headers, body: Buffer.concat(chunks) }
}

describe('outgoing call assets', () => {
  it('serves the playable onboarding utterance as packaged MPEG-4 audio', async () => {
    const audio = await request('/arkme-self/api/call/call-demo-utterance-v1.m4a')
    expect(audio.status).toBe(200)
    expect(audio.headers['Content-Type']).toBe('audio/mp4')
    expect(audio.body.subarray(4, 8).toString()).toBe('ftyp')
    expect(audio.body.byteLength).toBeGreaterThan(1000)
    const head = await request('/arkme-self/api/call/call-demo-utterance-v1.m4a', 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body).toHaveLength(0)
  })
  it.each(['call-outgoing-linear.svg', 'call-incoming-linear.svg', 'video-outgoing-linear.svg', 'video-incoming-linear.svg'])('serves the original desktop detail icon %s', async name => {
    const response = await request(`/arkme-self/api/call/${name}`)
    expect(response.status).toBe(200)
    expect(response.headers['Content-Type']).toBe('image/svg+xml; charset=utf-8')
    expect(response.body.toString()).toContain('<svg')
  })
  it('serves the iframe document with the script policy required by the pinned CallEngine bundle', async () => {
    const response = await request('/arkme-self/api/call/index.html')

    expect(response.status).toBe(200)
    expect(response.headers['Content-Type']).toBe('text/html; charset=utf-8')
    expect(response.headers['Cache-Control']).toBe('no-store')
    expect(response.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(response.headers['Content-Security-Policy']).toContain("script-src 'self' 'unsafe-inline'")
    expect(response.headers['Content-Security-Policy']).toContain("'unsafe-eval'")
    expect(response.headers['Content-Security-Policy']).toContain("connect-src 'self' https: wss: data:")
    expect(response.headers['Content-Security-Policy']).toContain("media-src 'self' blob: https:")
    expect(response.headers['Content-Security-Policy']).toContain("frame-ancestors 'self'")
    const document = response.body.toString('utf8')
    expect(document).toContain('<div id="app"></div>')
    expect(document).toContain('channel: "jotmo-desktop-call"')
    expect(document).toContain('const payload = typeof message === "string" ? message : JSON.stringify(message);')
    expect(document).toContain('message: payload')
    const { bundleSha256 } = JSON.parse(await readFile(join(assetDirectory, 'manifest.json'), 'utf8'))
    expect(document).toContain(`rel="modulepreload" href="./bundle.js?v=${bundleSha256}"`)
    expect(document).toContain('const bundleUrl = document.getElementById("call-engine-module").href;')
    expect(document).toContain('import(bundleUrl)')
    expect(document).toContain('message: error instanceof Error ? error.message : "呼叫界面加载失败"')
    expect(document).not.toContain('payload: { message: error')
  })

  it('serves the bundle, icon, and manifest with exact content types', async () => {
    const bundle = await request('/arkme-self/api/call/bundle.js')
    const icon = await request('/arkme-self/api/call/call-linear-strong.svg')
    const menuCallIcon = await request('/arkme-self/api/call/call-linear.svg')
    const menuVideoIcon = await request('/arkme-self/api/call/video-linear.svg')
    const manifest = await request('/arkme-self/api/call/manifest.json')
    const demoPeer = await request('/arkme-self/api/call/call-demo-peer.png')
    const demoSelf = await request('/arkme-self/api/call/call-demo-self.png')
    const demoVideoIcon = await request('/arkme-self/api/call/arkme-video-linear.svg')

    expect(bundle).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(icon).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(menuCallIcon).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(menuVideoIcon).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    // Git checkouts may use CRLF on Windows; compare the original SVG content with LF endings.
    expect(createHash('sha256').update(menuCallIcon.body.toString().replace(/\r\n/g, '\n')).digest('hex')).toBe('f9407702eb8b6086a71fac0c8b0d2a315d360abc3ea82700615082e47c99e989')
    expect(createHash('sha256').update(menuVideoIcon.body.toString().replace(/\r\n/g, '\n')).digest('hex')).toBe('1d034663d515141689b74c33f1ff189ca436cc2c0ad0c50c0bbb05a34ad31728')
    expect(manifest).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }) })
    const searchClose = await request('/arkme-self/api/call/close.svg')
    const searchBack = await request('/arkme-self/api/call/arrow_left.svg')
    expect(searchClose.status).toBe(200)
    expect(searchBack.status).toBe(200)
    expect(demoPeer).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(demoSelf).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(demoVideoIcon).toMatchObject({ status: 200, headers: expect.objectContaining({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    }) })
    expect(demoVideoIcon.body.toString('utf8')).toContain('M12.53 20.4201H6.21')
  })

  it('supports HEAD and rejects methods, unknown files, and traversal', async () => {
    const head = await request('/arkme-self/api/call/bundle.js', 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body).toHaveLength(0)
    expect((await request('/arkme-self/api/call/bundle.js', 'POST')).status).toBe(405)
    expect((await request('/arkme-self/api/call')).status).toBe(404)
    expect((await request('/arkme-self/api/call/unknown.js')).status).toBe(404)
    expect((await request('/arkme-self/api/call/../package.json')).status).toBe(404)
    expect((await request('/arkme-self/api/call/%2e%2e%2fpackage.json')).status).toBe(404)
  })

  it('pins the upstream frontend and verifies the incoming-capable derived bundle', async () => {
    const manifest = JSON.parse(await readFile(join(assetDirectory, 'manifest.json'), 'utf8')) as Record<string, unknown>
    const bundle = await readFile(join(assetDirectory, 'bundle.js'))
    const icon = await readFile(join(assetDirectory, 'call-linear-strong.svg'))

    expect(manifest).toMatchObject({
      upstreamRepository: 'jotmo_frontend',
      upstreamCommit: 'b8c3e8b4b5bfa346561193dce31d195970b8c3fa',
      callEnginePackage: '@trtc/call-engine-lite-js',
      callEngineRange: '^3.5.9',
      upstreamBundleSha256: '6ff59d3eb9ce4d7556ba4054bac0df22ae279a7bccc56ccbf5712b6f475c95ce',
      iconSha256: '583d7dbd34069c5b50ca294a071637bbd3beed913cecdb91a202c001004eed45',
      outgoingOnly: false,
      supportsIncoming: true,
    })
    expect(createHash('sha256').update(bundle).digest('hex')).toBe(manifest.bundleSha256)
    expect(createHash('sha256').update(icon).digest('hex')).toBe(manifest.iconSha256)
    expect(bundle.toString('utf8')).toContain('payload.outgoingOnly !== true')
  })

  it('keeps the local hangup fallback that closes the host overlay when the SDK omits ON_CALL_END', async () => {
    const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
    const hangup = bundle.slice(bundle.indexOf('async function hangupCall()'), bundle.indexOf('async function requestToggleFullscreen()'))

    expect(hangup).toContain('const engine = state.engine;')
    expect(hangup).toContain('const hangupSignalingPromise = invokeEngineHangupSignaling(engine, hangupSessionGen);')
    expect(hangup).toContain('HANGUP_SIGNALING_WAIT_MS')
    expect(hangup).toContain('postLocalTerminalToWebHost("end", "\\u901A\\u8BDD\\u5DF2\\u7ED3\\u675F");')
    expect(hangup).toContain('state.pendingLocalTerminalAction = "";')
    expect(hangup).toContain('await finalizeTerminalState("end", {}, "\\u901A\\u8BDD\\u5DF2\\u7ED3\\u675F");')
  })

  it('posts terminal events to the DSH web iframe parent when native bridges are unavailable', async () => {
    const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
    const bridge = bundle.slice(bundle.indexOf('function resolveWebHostCallRequestId()'), bundle.indexOf('function escapeHtml(value)'))
    const post = bundle.slice(bundle.indexOf('function postToFlutter('), bundle.indexOf('function setStatusText(text)'))

    expect(bridge).toContain('JSON.parse(String(window.name || "{}"))')
    expect(bridge).toContain('channel: "jotmo-desktop-call"')
    expect(bridge).toContain('window.parent.postMessage')
    expect(post).toContain('const postedToWebHost = postToWebHostBridge(payload);')
    expect(post).toContain('if (postedToWebHost) {')
    expect(post).toContain('return true;')
  })

  it('serializes web host bridge diagnostics with the same string envelope as terminal events', async () => {
    const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
    const bridge = bundle.slice(bundle.indexOf('function postToWebHostBridge(message)'), bundle.indexOf('function escapeHtml(value)'))

    expect(bridge).toContain('const payload = typeof message === "string" ? message : safeJsonStringify(message);')
    expect(bridge).toContain('message: payload')
  })

  it('keeps the iframe URL stable for the shared communication runtime', async () => {
    const host = await readFile(join(import.meta.dirname, '..', 'src', 'client', 'ArkmeOutgoingCallHost.tsx'), 'utf8')

    expect(host).toContain("const callFrameUrl = `${snapshot.assetBasePath}/index.html?callRequestId=${encodeURIComponent(snapshot.frameId || snapshot.callRequestId || 'idle')}`")
    expect(host).toContain('src={callFrameUrl}')
    expect(host).toContain('const attachCallFrame = useCallback(')
  })

  it('sends a web host terminal hint before video SDK cleanup can block hangup close', async () => {
    const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
    const hint = bundle.slice(bundle.indexOf('function postLocalTerminalToWebHost(type, message)'), bundle.indexOf('function setStatusText(text)'))

    expect(hint).toContain('phase: CALL_PHASE.ending')
    expect(hint).toContain('hasActiveCall: false')
    expect(hint).toContain('elapsedLabel: state.elapsedLabel')
    expect(hint).toContain('reason: "local_hangup_hint"')
    expect(hint).toContain('const posted = postToWebHostBridge(payload);')
    expect(hint).toContain('diagLog("local_terminal_web_host_hint"')
    expect(bundle).not.toContain('getElapsedLabel')
  })

  it('decouples outgoing engine.calls() from camera startup and bounds openCamera with taint recovery', async () => {
    const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
    const startOutgoing = bundle.slice(
      bundle.indexOf('async function startOutgoingCall('),
      bundle.indexOf('async function logout()'),
    )
    const ensureMedia = bundle.slice(
      bundle.indexOf('async function ensureLocalMediaActive('),
      bundle.indexOf('async function prepareIncomingVideoPreview('),
    )

    expect(startOutgoing).toContain('reason: "outgoing_preflight_mic"')
    expect(startOutgoing).toContain('withCamera: false')
    expect(startOutgoing).toContain('reason: "outgoing_async_camera"')
    expect(startOutgoing.indexOf('await state.engine.calls(')).toBeLessThan(
      startOutgoing.indexOf('reason: "outgoing_async_camera"'),
    )
    expect(ensureMedia).toContain('openCameraWithTimeout(LOCAL_VIDEO_ID, { opId })')
    expect(ensureMedia).toContain('if (allowCameraFailure)')
    expect(ensureMedia).toContain('markCameraPipelineTainted("camera_open_timeout"')
    expect(bundle).toContain('postToFlutter("media_tainted"')
    expect(bundle).toContain('cleanup_skip_close_camera_tainted')
    expect(bundle).toContain('invokeEngineHangupSignaling(')
  })
})


it('passes only explicit suppression to the vendor SDK while preserving push metadata', async () => {
  const bundle = await readFile(join(assetDirectory, 'bundle.js'), 'utf8')
  const source = bundle.slice(bundle.indexOf('function buildOfflinePushInfo('), bundle.indexOf('function resolveRoomId('))
  const build = runInNewContext(source + '; buildOfflinePushInfo', {
    safeString: (value: unknown) => typeof value === 'string' ? value : '',
    CALL_MEDIA: { audio: 'audio', video: 'video' }, IOS_OFFLINE_PUSH_TYPE_VOIP: 1,
  })
  for (const value of [undefined, false, true, 'true']) {
    const result = build({ offlinePushInfo: { isDisablePush: value, title: 'Caller', extension: 'context' } })
    expect(result.isDisablePush).toBe(value === true)
    expect(result.title).toBe('Caller')
    expect(result.extension).toBe('context')
    expect(result.iOSPushType).toBe(1)
  }
})
