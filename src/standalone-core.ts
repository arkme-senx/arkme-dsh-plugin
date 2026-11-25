import { createHash } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import { AppMigrationManager, migrationStateRoot } from './app-migration.js'
import { DshAccountSessions } from './dsh-remote/account-sessions.js'
import { createDefaultDshRemoteSocket } from './dsh-remote/default-socket-factory.js'
import { ArkmeRemoteRealtimeTransport } from './dsh-remote/realtime-transport.js'
import { createGameAssetHandler } from './game-assets.js'
import { createArkmeHostApi } from './host-api.js'
import { resolveHostPolicy } from './host-policy.js'
import { createArkmeSessionStore } from './keychain-store.js'
import { ArkmeLocalDatabase } from './local-database.js'
import { LocalRecorderOwner } from './local-recorder/owner.js'
import { createLocalRecorderMediaHandler } from './local-recorder/routes.js'
import { createOutgoingCallAssetHandler } from './outgoing-call-assets.js'
import { RealtimeDictationSocket } from './realtime-dictation-socket.js'
import { ArkmeRealtimeEvents } from './realtime-events.js'
import { createArkmeRecordingImportHandler, scavengeRecordingImportTemporaryFiles } from './recording-import-routes.js'
import {
  createArkmeLocalFileHandler,
  createArkmeMediaHandler,
  createArkmeSelfRoleAvatarHandler,
  createArkmeTeamHistoryExportHandler,
  createArkmeTeamMediaHandler,
  createArkmeUploadHandler,
} from './rich-media-routes.js'
import { createScreenshotEditorRoutes } from './screenshot-editor-route.js'
import { TeamService } from './services/team-service.js'
import { ArkmeStateStore } from './state-store.js'
import { TeamCodexService } from './team-codex-service.js'
import { createArkmeVoiceprintEnrollmentHandler } from './voiceprint-routes.js'
import type { ArkmeServiceConfig } from './services/service.js'

type HttpHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void

interface RegisteredRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler: HttpHandler
}

export interface DshEngineProxyTarget {
  origin: string
  cookieHeader?: string
}

export interface StandaloneCoreOptions {
  environment?: 'prod' | 'test'
  port?: number
  host?: string
  dshHome?: string
  stateDirectory?: string
  appVersion?: string
  controlToken?: string
  initialDshTarget?: DshEngineProxyTarget
}

export interface StandaloneCoreHandle {
  readonly port: number
  readonly url: string
  readonly controlToken: string
  setDshEngineTarget(target: DshEngineProxyTarget | undefined): void
  getDshEngineTarget(): DshEngineProxyTarget | undefined
  close(): Promise<void>
}

const DSH_FORWARDED_OPERATIONS_PREFIXES = [
  'remote.',
  'extensions.',
  'mcp.',
  'openclaw.',
]

function shouldForwardOperationToDsh(operation: unknown): boolean {
  if (typeof operation !== 'string') return false
  return DSH_FORWARDED_OPERATIONS_PREFIXES.some(prefix => operation.startsWith(prefix))
}

function defaultCoreConfig(environment: 'prod' | 'test', stateDirectory: string, appVersion?: string): ArkmeServiceConfig {
  const isProd = environment === 'prod'
  const hostPolicy = resolveHostPolicy()
  const base: ArkmeServiceConfig = {
    environment,
    routePath: '/arkme-self/api',
    authBaseUrl: isProd ? 'https://api.jotmo.cc' : 'https://jotmo.senguo.me',
    subjectBaseUrl: isProd ? 'https://subject.jotmo.cc' : 'https://jotmo-subject.senguo.me',
    recordBaseUrl: isProd ? 'https://record.jotmo.cc' : 'https://jotmo-record.senguo.me',
    dataBaseUrl: isProd ? 'https://data.jotmo.cc' : 'https://jotmo-data.senguo.me',
    chatBaseUrl: isProd ? 'https://chat.jotmo.cc' : 'https://jotmo-chat.senguo.me',
    botBaseUrl: isProd ? 'https://bot.jotmo.cc' : 'https://jotmo-bot.senguo.me',
    imBaseUrl: isProd ? 'https://im.jotmo.cc' : 'https://jotmo-im.senguo.me',
    webrtcBaseUrl: isProd ? 'https://webrtc.jiwo.cc' : 'https://jotmo-webrtc.senguo.me',
    worldBaseUrl: isProd ? 'https://world.jotmo.cc' : 'https://jotmo-world.senguo.me',
    relationBaseUrl: isProd ? 'https://relation.jotmo.cc' : 'https://jotmo-relation.senguo.me',
    intelligentBaseUrl: isProd ? 'https://intelligent.jotmo.cc' : 'https://jotmo-intelligent.senguo.me',
    audioBaseUrl: isProd ? 'https://audio.jotmo.cc' : 'https://jotmo-audio.senguo.me',
    teamBaseUrl: isProd ? 'https://team.jotmo.cc' : 'https://jotmo-team.senguo.me',
    memoryCoreBaseUrl: isProd ? 'https://memory-core.jotmo.cc' : 'https://jotmo-memory-core.senguo.me',
    openApiBaseUrl: isProd ? 'https://openapi.jotmo.cc' : 'https://jotmo-openapi.senguo.me',
    shareWebsite: isProd ? 'https://jiwo.cc' : 'https://jotmo-app.senguo.me',
    extensionPublishBaseUrl: isProd ? 'https://extension-publish.jotmo.cc' : '',
    dshRemoteRealtimeBaseUrl: isProd ? 'https://realtime.jotmo.cc' : 'https://jotmo-realtime.senguo.me',
    baiduMapBrowserAk: 'Ip6Lu6zYZjxPbZ81OS4zqiLUuiMplYvA',
    geetestCaptchaId: 'ec81315ab8b0f18a7bfa13602d01e307',
    requestTimeoutMs: 30_000,
    maxTextLength: 20_000,
    relatedRecordingsEnabled: true,
    interwovenMomentsEnabled: true,
    recordingWorkbenchEnabled: true,
    chatMemberJoinEventsEnabled: true,
    fileStateDirectory: join(stateDirectory, 'files'),
    recordingImportDirectory: join(stateDirectory, 'recording-imports'),
    ...(appVersion ? { appVersion } : {}),
  }
  void hostPolicy
  return base
}

function readOptionalAsset(relativePath: string): Buffer | undefined {
  try {
    return readFileSync(new URL(relativePath, import.meta.url))
  } catch {
    return undefined
  }
}

function renderStandaloneShellHtml(hasCss: boolean): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>即我</title>
  ${hasCss ? '<link rel="stylesheet" href="/arkme-standalone/shell.css" />' : ''}
</head>
<body>
  <div id="arkme-standalone-root"></div>
  <script src="/arkme-standalone/shell.js"></script>
</body>
</html>
`
}

async function readRequestBody(req: IncomingMessage, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    total += buf.byteLength
    if (total > maxBytes) throw new Error('Request body too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function proxyHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: DshEngineProxyTarget,
  bufferedBody?: Buffer,
): void {
  const targetUrl = new URL(req.url ?? '/', target.origin)
  const headers: Record<string, string | string[] | undefined> = { ...req.headers }
  headers.host = targetUrl.host
  if (headers.origin) headers.origin = targetUrl.origin
  if (headers.referer) {
    try {
      const refUrl = new URL(String(headers.referer))
      headers.referer = `${targetUrl.origin}${refUrl.pathname}${refUrl.search}`
    } catch { /* keep */ }
  }
  if (target.cookieHeader) {
    const existing = typeof headers.cookie === 'string' && headers.cookie.trim() !== '' ? `${headers.cookie}; ` : ''
    headers.cookie = `${existing}${target.cookieHeader}`
  }
  if (bufferedBody !== undefined) {
    headers['content-length'] = String(bufferedBody.byteLength)
    delete headers['transfer-encoding']
  }

  const upstream = httpRequest({
    protocol: targetUrl.protocol,
    hostname: targetUrl.hostname,
    port: targetUrl.port,
    method: req.method ?? 'GET',
    path: `${targetUrl.pathname}${targetUrl.search}`,
    headers,
  }, upstreamRes => {
    const responseHeaders: Record<string, string | string[] | undefined> = { ...upstreamRes.headers }
    delete responseHeaders['x-frame-options']
    res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
    upstreamRes.pipe(res)
  })
  upstream.on('error', error => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'dsh-engine-unavailable', message: `DSH 引擎暂不可用：${error.message}`, retryable: true } }))
    } else {
      res.end()
    }
  })
  if (bufferedBody !== undefined) upstream.end(bufferedBody)
  else req.pipe(upstream)
}

function proxyUpgradeRequest(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: DshEngineProxyTarget,
): void {
  const targetUrl = new URL(req.url ?? '/', target.origin)
  const headers: Record<string, string | string[] | undefined> = { ...req.headers }
  headers.host = targetUrl.host
  if (headers.origin) headers.origin = targetUrl.origin
  if (target.cookieHeader) {
    const existing = typeof headers.cookie === 'string' && headers.cookie.trim() !== '' ? `${headers.cookie}; ` : ''
    headers.cookie = `${existing}${target.cookieHeader}`
  }
  const upstream = httpRequest({
    protocol: targetUrl.protocol,
    hostname: targetUrl.hostname,
    port: targetUrl.port,
    method: req.method ?? 'GET',
    path: `${targetUrl.pathname}${targetUrl.search}`,
    headers,
  })
  upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    const statusLine = `HTTP/1.1 ${String(upstreamRes.statusCode ?? 101)} ${upstreamRes.statusMessage ?? 'Switching Protocols'}\r\n`
    const headerLines = Object.entries(upstreamRes.headers)
      .flatMap(([key, value]) => value === undefined ? [] : Array.isArray(value) ? value.map(v => `${key}: ${v}`) : [`${key}: ${value}`])
      .join('\r\n')
    socket.write(`${statusLine}${headerLines}\r\n\r\n`)
    if (upstreamHead.byteLength > 0) socket.write(upstreamHead)
    if (head.byteLength > 0) upstreamSocket.write(head)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
    upstreamSocket.on('error', () => { socket.destroy() })
    socket.on('error', () => { upstreamSocket.destroy() })
  })
  upstream.on('response', upstreamRes => {
    socket.write(`HTTP/1.1 ${String(upstreamRes.statusCode ?? 502)} Bad Gateway\r\nConnection: close\r\n\r\n`)
    socket.destroy()
  })
  upstream.on('error', () => { socket.destroy() })
  upstream.end()
}

export async function startArkmeStandaloneCore(options: StandaloneCoreOptions = {}): Promise<StandaloneCoreHandle> {
  const environment = options.environment ?? (process.env.ARKME_CORE_ENV === 'test' ? 'test' : 'prod')
  const host = options.host ?? '127.0.0.1'
  const dshHome = options.dshHome ?? (process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
  const stateDirectory = options.stateDirectory ?? (process.env.ARKME_STATE_DIR?.trim() || join(dshHome, 'arkme-self', environment))
  const hostPolicy = resolveHostPolicy()
  const keychainPrefix = hostPolicy.credentialServicePrefix ?? 'com.senqisi.dsh-arkme'
  const routePath = '/arkme-self/api'
  const controlToken = options.controlToken ?? (process.env.ARKME_CORE_CONTROL_TOKEN?.trim() || `core-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  let dshTarget: DshEngineProxyTarget | undefined = options.initialDshTarget

  const stateStore = new ArkmeStateStore(stateDirectory)
  const localDatabase = new ArkmeLocalDatabase(stateDirectory, stateStore)
  const sessionStore = createArkmeSessionStore(`${keychainPrefix}.${environment}`)
  const pendingSessionStore = createArkmeSessionStore(`${keychainPrefix}.${environment}.pending-binding`)
  const config = defaultCoreConfig(environment, stateDirectory, options.appVersion ?? process.env.ARKME_APP_VERSION)
  const service = new ArkmeService(config, sessionStore, localDatabase, fetch, pendingSessionStore)

  const teamService = new TeamService(
    {
      invoke: async () => { throw new Error('DSH 引擎尚未启动，团队开放工具暂不可用') },
    } as unknown as import('./openapi-capability-gateway.js').HttpOpenApiCapabilityGateway,
    service,
    service.ownerReads,
  )
  const teamCodex = new TeamCodexService({
    directory: join(stateDirectory, 'team-codex'),
    currentUserId: async () => {
      await service.accountScope.start()
      return (await service.accountScope.scopedSession())?.userId
    },
    profile: () => service.cachedProfile(),
    teams: teamService,
    cloud: {
      post: <T>(owner: number, path: string, body: Record<string, unknown>, signal: AbortSignal) => service.teamCodexPost<T>(owner, path, body, signal),
      bytes: (owner, path, body, headers, signal) => service.teamCodexBytes(owner, path, body, headers, signal),
      selectedTeam: async (teamRef: string, signal: AbortSignal) => (await teamService.listMembers(teamRef, { limit: 1, signal })).team,
      memberAvatars: (userIds, signal) => service.publicAvatarPresentationsByUserIds(userIds, signal),
    },
  })
  service.setCodexWorkRecords(teamCodex)
  const stopTeamCodex = teamCodex.start()
  const stopCodexScope = service.accountScope.subscribe(() => { teamCodex.fence() })

  const localRecorder = new LocalRecorderOwner(
    join(stateDirectory, 'local-recorders'),
    service,
    undefined,
    undefined,
    `${environment}:${config.audioBaseUrl}`,
  )
  const stopRecorderScope = service.accountScope.subscribe(() => { localRecorder.cancelActive() })
  const stopChatRealtime = service.startChatRealtime()
  void service.resumeRecordingPresence().catch(() => undefined)
  void (async () => {
    const protectedPaths = new Set((await stateStore.listAllRecordingImportJobs())
      .filter(job => !['accepted', 'cancelled'].includes(job.phase) && job.sourceHandle !== '')
      .map(job => job.sourceHandle))
    await scavengeRecordingImportTemporaryFiles(join(stateDirectory, 'recording-imports'), Date.now(), undefined, protectedPaths).catch(() => undefined)
    await service.resumeRecordingImports().catch(() => undefined)
  })()

  const migrationManager = new AppMigrationManager({
    enabled: false,
    currentVersion: options.appVersion ?? process.env.ARKME_APP_VERSION ?? '',
    platform: process.platform,
    architecture: process.arch,
    stateDirectory: migrationStateRoot(dshHome, environment),
    serviceOrigin: config.authBaseUrl,
    artifactOrigin: 'https://d.jiwo.cc',
  })

  const routes: RegisteredRoute[] = []
  const upgrades = new Map<string, UpgradeHandler>()
  let server: Server | undefined
  let boundPort = 0

  const shellJs = readOptionalAsset('./standalone-shell.js') ?? readOptionalAsset('../lib/standalone-shell.js')
  const shellCss = readOptionalAsset('./standalone-shell.css')
    ?? readOptionalAsset('./style.css')
    ?? readOptionalAsset('../lib/standalone-shell.css')
    ?? readOptionalAsset('../lib/style.css')
  const screenshotEditor = readOptionalAsset('./screenshot-editor.js') ?? readOptionalAsset('../lib/screenshot-editor.js')
  const htmlBytes = Buffer.from(renderStandaloneShellHtml(shellCss !== undefined), 'utf8')

  const parseRequestUrl = (rawUrl: string | undefined): URL => {
    const safeRaw = (rawUrl ?? '/').replace(/^\/+/, '/')
    try {
      return new URL(safeRaw, 'http://127.0.0.1')
    } catch {
      return new URL('/', 'http://127.0.0.1')
    }
  }

  const matchRoute = (pathname: string): HttpHandler | undefined => {
    for (const route of routes) {
      if (route.kind === 'exact' && route.path === pathname) return route.handler
    }
    for (const route of routes) {
      if (route.kind === 'prefix' && (pathname === route.path || pathname.startsWith(`${route.path}/`))) {
        return route.handler
      }
    }
    return undefined
  }

  server = createServer(async (req, res) => {
    try {
    const parsedUrl = parseRequestUrl(req.url)
    const pathname = parsedUrl.pathname

    if (pathname === '/_arkme-core/engine-target' && req.method === 'POST') {
      if (req.headers['x-arkme-core-control-token'] !== controlToken) {
        res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
        return
      }
      try {
        const body = JSON.parse((await readRequestBody(req, 64 * 1024)).toString('utf8')) as {
          origin?: string | null
          cookieHeader?: string
        }
        if (typeof body.origin === 'string' && body.origin.trim() !== '') {
          dshTarget = {
            origin: body.origin.trim().replace(/\/+$/, ''),
            ...(typeof body.cookieHeader === 'string' && body.cookieHeader !== '' ? { cookieHeader: body.cookieHeader } : {}),
          }
        } else {
          dshTarget = undefined
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, connected: dshTarget !== undefined }))
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
      }
      return
    }

    if (pathname === '/arkme-standalone/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({
        ok: true,
        mode: 'standalone-core',
        dshConnected: dshTarget !== undefined,
        hasShellJs: shellJs !== undefined,
        hasShellCss: shellCss !== undefined,
      }))
      return
    }

    if ((pathname === '/' || pathname === '/index.html') && parsedUrl.searchParams.get('arkme-harness-embed') !== '1') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': htmlBytes.byteLength,
        'Cache-Control': 'no-store',
      }).end(req.method === 'HEAD' ? undefined : htmlBytes)
      return
    }

    if (pathname === '/arkme-standalone/shell.js' && shellJs) {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': shellJs.byteLength,
        'Cache-Control': 'no-cache',
      }).end(req.method === 'HEAD' ? undefined : shellJs)
      return
    }

    if (pathname === '/arkme-standalone/shell.css' && shellCss) {
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Content-Length': shellCss.byteLength,
        'Cache-Control': 'no-cache',
      }).end(req.method === 'HEAD' ? undefined : shellCss)
      return
    }

    // Forward DSH-specific operations on /arkme-self/api to DSH engine when connected.
    if (pathname === routePath && req.method === 'POST' && dshTarget !== undefined) {
      try {
        const rawBody = await readRequestBody(req)
        let parsedOp: unknown
        try {
          parsedOp = (JSON.parse(rawBody.toString('utf8')) as { operation?: unknown }).operation
        } catch { /* fall through */ }
        if (shouldForwardOperationToDsh(parsedOp)) {
          proxyHttpRequest(req, res, dshTarget, rawBody)
          return
        }
        // Re-feed buffered body to local host API handler cleanly.
        const replayReq = Object.create(req) as IncomingMessage
        replayReq[Symbol.asyncIterator] = async function* () { yield rawBody }
        const localHandler = matchRoute(pathname)
        if (localHandler) {
          await localHandler(replayReq, res)
          return
        }
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            ok: false,
            error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '请求失败', retryable: true },
          }))
        }
        return
      }
    }

    const matched = matchRoute(pathname)
    if (matched) {
      try {
        await matched(req, res)
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            ok: false,
            error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '服务内部错误', retryable: true },
          }))
        }
      }
      return
    }

    if (dshTarget !== undefined) {
      proxyHttpRequest(req, res, dshTarget)
      return
    }

    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
      ok: false,
      error: { code: 'dsh-engine-not-ready', message: '本机 DSH 引擎尚未就绪', retryable: true },
    }))
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
          ok: false,
          error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '服务内部错误', retryable: true },
        }))
      } else {
        res.end()
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(options.port ?? 0, host, () => {
      server!.off('error', reject)
      const addr = server!.address()
      boundPort = typeof addr === 'object' && addr ? addr.port : 0
      resolve()
    })
  })

  const desktopComputerName = process.env.ARKME_DESKTOP_COMPUTER_NAME?.trim()
  const standaloneProfileRef = process.env.ARKME_DSH_RUNTIME_SCOPE_REF?.trim() || process.env.DSH_PROFILE?.trim() || 'standalone'
  const standaloneControllerRef = `ctrl_${createHash('sha256').update(`dsh-remote-standalone-controller-v1\n${stateDirectory}\n${standaloneProfileRef}`).digest('base64url')}`
  const cloudRemoteRealtime = new ArkmeRemoteRealtimeTransport(async input => {
    await service.accountScope.start()
    const session = await service.accountScope.scopedSession()
    if (session === undefined) throw new Error('Arkme session is unavailable')
    return await createDefaultDshRemoteSocket({
      realtimeBaseUrl: config.dshRemoteRealtimeBaseUrl ?? (environment === 'prod' ? 'https://realtime.jotmo.cc' : 'https://jotmo-realtime.senguo.me'),
      accessToken: session.accessToken,
      signal: input.signal,
    })
  }, 10_000)

  let cloudRemoteConnected = false
  let cloudRemoteAccountUserId: number | undefined
  let cloudRemoteConnectPromise: Promise<void> | undefined
  let cloudRemoteConnectAbort: AbortController | undefined
  const resetCloudRemoteConnection = () => {
    cloudRemoteConnected = false
    cloudRemoteAccountUserId = undefined
    cloudRemoteConnectPromise = undefined
    cloudRemoteConnectAbort?.abort()
    cloudRemoteConnectAbort = undefined
    cloudAccountSessions.close()
    void cloudRemoteRealtime.disconnect().catch(() => undefined)
  }
  const stopCloudRemoteDisconnect = cloudRemoteRealtime.subscribeDisconnect(() => {
    cloudRemoteConnected = false
    cloudRemoteConnectPromise = undefined
  })
  const ensureCloudRemoteConnected = async (signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    await service.accountScope.start()
    const session = await service.accountScope.scopedSession()
    if (!service.accountScope.ready() || session === undefined) {
      throw new ArkmePluginError('login-required', '请先登录当前 Arkme 账号', false, 401)
    }
    if (cloudRemoteAccountUserId !== undefined && cloudRemoteAccountUserId !== session.userId) {
      resetCloudRemoteConnection()
    }
    if (cloudRemoteConnected && cloudRemoteAccountUserId === session.userId) {
      await cloudRemoteRealtime.whenConnected(signal)
      return
    }
    if (cloudRemoteConnectPromise === undefined) {
      const controller = new AbortController()
      cloudRemoteConnectAbort = controller
      const targetUserId = session.userId
      const task = cloudRemoteRealtime.connect({
        profileRef: standaloneProfileRef,
        clientRef: standaloneControllerRef,
        signal: controller.signal,
      }).then(() => {
        if (cloudRemoteConnectAbort === controller) {
          cloudRemoteConnected = true
          cloudRemoteAccountUserId = targetUserId
        }
      }).catch(error => {
        if (cloudRemoteConnectAbort === controller) {
          cloudRemoteConnected = false
          cloudRemoteConnectPromise = undefined
          cloudRemoteConnectAbort = undefined
        }
        throw error
      })
      cloudRemoteConnectPromise = task
    }
    const pending = cloudRemoteConnectPromise
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return }
      const onAbort = () => { reject(signal.reason) }
      signal.addEventListener('abort', onAbort, { once: true })
      void pending.then(
        () => { signal.removeEventListener('abort', onAbort); resolve() },
        error => { signal.removeEventListener('abort', onAbort); reject(error) },
      )
    })
    await cloudRemoteRealtime.whenConnected(signal)
  }

  const cloudAccountSessions = new DshAccountSessions({
    request: { post: async (path, body, signal) => await service.dshRemotePost<Record<string, unknown>>(path, body, signal) },
    requireAccount: async () => {
      await service.accountScope.start()
      const session = await service.accountScope.scopedSession()
      if (!service.accountScope.ready() || session === undefined) {
        throw new ArkmePluginError('login-required', '请先登录当前 Arkme 账号', false, 401)
      }
      return String(session.userId)
    },
    localStatus: () => ({
      contractVersion: 1,
      available: false,
      enabled: false,
      connected: false,
      ...(desktopComputerName ? { displayName: desktopComputerName } : {}),
      hostGeneration: 0,
      capabilities: [],
      revision: 0,
    }),
    transport: cloudRemoteRealtime,
    connected: signal => ensureCloudRemoteConnected(AbortSignal.any([signal, AbortSignal.timeout(30_000)])),
  })
  const stopRemoteAccountScope = service.accountScope.subscribe(() => {
    resetCloudRemoteConnection()
  })

  const hostApiHandler = createArkmeHostApi(service, {
    localRecorder,
    expectedPort: boundPort,
    allowNonLoopback: false,
    migrationManager,
    accountSessions: () => cloudAccountSessions,
    remoteUnavailableReason: () => '本机 DSH 引擎尚未启动或暂不可用',
    teamService,
    teamCodex,
  })
  const richMediaOptions = {
    expectedPort: boundPort,
    allowNonLoopback: false,
    temporaryDirectory: join(stateDirectory, 'uploads'),
    maxUploadBytes: 100 * 1024 * 1024,
    requestTimeoutMs: config.requestTimeoutMs,
  }
  const realtimeEvents = new ArkmeRealtimeEvents(service, {
    expectedPort: boundPort,
    allowNonLoopback: false,
  })
  const dictationSocket = new RealtimeDictationSocket(service.realtimeDictationOwner, boundPort)

  routes.push(
    { kind: 'exact', path: routePath, handler: hostApiHandler },
    { kind: 'prefix', path: `${routePath}/game`, handler: createGameAssetHandler(`${routePath}/game`) },
    { kind: 'prefix', path: `${routePath}/call`, handler: createOutgoingCallAssetHandler({ routePrefix: `${routePath}/call` }) },
    { kind: 'exact', path: `${routePath}/upload`, handler: createArkmeUploadHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/self-role-avatar`, handler: createArkmeSelfRoleAvatarHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/team/history/export`, handler: createArkmeTeamHistoryExportHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/team/media`, handler: createArkmeTeamMediaHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/files/stage`, handler: createArkmeUploadHandler(service, richMediaOptions, 'stage') },
    { kind: 'exact', path: `${routePath}/files/long-article-stage`, handler: createArkmeUploadHandler(service, richMediaOptions, 'long-article-stage') },
    { kind: 'exact', path: `${routePath}/files/local`, handler: createArkmeLocalFileHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/recording/local-audio`, handler: createLocalRecorderMediaHandler(localRecorder, boundPort) },
    { kind: 'exact', path: `${routePath}/recording/import`, handler: createArkmeRecordingImportHandler(service, { expectedPort: boundPort, allowNonLoopback: false, temporaryDirectory: join(stateDirectory, 'recording-imports') }) },
    { kind: 'exact', path: `${routePath}/media`, handler: createArkmeMediaHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/voiceprint/enroll`, handler: createArkmeVoiceprintEnrollmentHandler(service, { expectedPort: boundPort, allowNonLoopback: false }) },
  )
  if (screenshotEditor) {
    for (const route of createScreenshotEditorRoutes(screenshotEditor)) {
      routes.push({ kind: route.kind, path: route.path, handler: route.handler })
    }
  }

  upgrades.set(`${routePath}/events`, realtimeEvents.handler)
  upgrades.set(`${routePath}/dictation`, dictationSocket.handler)

  server.on('upgrade', (req, socket, head) => {
    const pathname = parseRequestUrl(req.url).pathname
    const matched = upgrades.get(pathname)
    if (matched) {
      matched(req, socket, head)
      return
    }
    if (dshTarget !== undefined) {
      proxyUpgradeRequest(req, socket, head, dshTarget)
      return
    }
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    stopChatRealtime()
    stopRecorderScope()
    stopCodexScope()
    stopRemoteAccountScope()
    stopCloudRemoteDisconnect()
    resetCloudRemoteConnection()
    stopTeamCodex()
    realtimeEvents.close()
    dictationSocket.close()
    migrationManager.dispose()
    await localRecorder.dispose().catch(() => undefined)
    service.dispose()
    localDatabase.close()
    await new Promise<void>(resolve => { server!.close(() => { resolve() }) })
  }

  return {
    port: boundPort,
    url: `http://${host}:${String(boundPort)}/`,
    controlToken,
    setDshEngineTarget(target) { dshTarget = target },
    getDshEngineTarget() { return dshTarget },
    close,
  }
}

const isEntrypoint = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === process.argv[1]

if (isEntrypoint) {
  const portEnv = process.env.ARKME_CORE_PORT ? Number(process.env.ARKME_CORE_PORT) : 0
  startArkmeStandaloneCore({
    ...(Number.isSafeInteger(portEnv) && portEnv > 0 ? { port: portEnv } : {}),
  }).then(handle => {
    process.stdout.write(`ARKME_STANDALONE_CORE_READY ${JSON.stringify({ url: handle.url, port: handle.port, pid: process.pid })}\n`)
    const shutdown = () => {
      void handle.close().finally(() => { process.exit(0) })
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  }).catch(error => {
    process.stderr.write(`ARKME_STANDALONE_CORE_ERROR ${error instanceof Error ? error.stack || error.message : String(error)}\n`)
    process.exit(1)
  })
}
