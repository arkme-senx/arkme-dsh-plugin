// PARITY_SPEC: docs/feature-parity/desktop-dsh-login-path-and-miniapp-ux.md, docs/feature-parity/desktop-proxy-im-latency.md, docs/feature-parity/runtime-inplace-refresh.md, docs/feature-parity/desktop-restart-instant-restore.md, docs/feature-parity/team-codex-deprecation.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { validateSessionEventData, validateSurfaceMetadata } from '@deepseek-ai/dsh-session/surface'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import type { AntigravityRemoteDispatchController } from './antigravity-remote-dispatch.js'
import { isArkmePooledFetch, type ArkmePooledFetch } from './services/http-transport.js'
import {
  createArkmeAntigravityRemoteController,
  createArkmeDesktopMiniAppRuntime,
  createArkmeLocalHardwareOwners,
  createArkmeTransportFetch,
  projectProviderFeatureFlags,
  runArkmeRecordingImportRecovery,
} from './platform-runtime-factory.js'
import { setHarnessNodeModulesPath } from './services/sharp-loader.js'
import { AppMigrationManager, migrationStateRoot } from './app-migration.js'
import { DshAccountSessions } from './dsh-remote/account-sessions.js'
import { ArkmeCloudMarketClient } from './extensions/cloud-market-client.js'
import { createArkmeExtensionIconReadHandler } from './extensions/icon-routes.js'
import { createArkmeExtensionPreviewReadHandler } from './extensions/preview-routes.js'
import {
  ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
  resolveExtensionTrustedSigningKeys,
} from './extensions/trusted-signing-keys.js'
import { configurePersistentArkmeTrustedSigningKeys } from './extensions/trusted-signing-keys.js'
import { launchSystemBrowserUrl, type ArkmeDesktopMiniAppRuntime } from './miniapps/desktop-runtime.js'
import { createArkmeDocsSsoCompleteHandler } from './docs-sso-routes.js'
import { createDefaultDshRemoteSocket } from './dsh-remote/default-socket-factory.js'
import { ArkmeRemoteRealtimeTransport } from './dsh-remote/realtime-transport.js'
import { createGameAssetHandler } from './game-assets.js'
import { createArkmeHostApi, MAX_HOST_API_REQUEST_BYTES } from './host-api.js'
import { ARKME_RUNTIME_INSTANCE_ID } from './runtime-instance.js'
import { AVATAR_CACHE_BATCH_MAX_REFS } from './services/media-service.js'
import type { ArkmeAuthSnapshot, ArkmeClientConfig, ArkmeImagePayload, ArkmeSourceList } from './types.js'
import { pickDshHostDirectory, type DshServiceContextLike } from './dsh-host-capabilities.js'
import { createStandaloneLocalFileOpener } from './standalone-local-file-opener.js'
import { resolveHostPolicy } from './host-policy.js'
import { createArkmeSessionStore, type ArkmeSessionCredentials, type ArkmeSessionStore } from './keychain-store.js'
import { ArkmeLocalDatabase } from './local-database.js'
import { createLocalRecorderMediaHandler } from './local-recorder/routes.js'
import { createOutgoingCallAssetHandler } from './outgoing-call-assets.js'
import { supportsBackgroundRead } from './read-scheduling.js'
import { RealtimeDictationSocket } from './realtime-dictation-socket.js'
import { ArkmeRealtimeEvents } from './realtime-events.js'
import { createArkmeRecordingImportHandler } from './recording-import-routes.js'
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
import {
  runLegacyTeamCodexCleanup,
  shouldRunLegacyTeamCodexCleanupOnStartup,
} from './legacy-team-codex-cleanup.js'
import { createArkmeVoiceprintEnrollmentHandler } from './voiceprint-routes.js'
import { ARKME_HARNESS_EMBED_PATH } from './harness-embed-contract.js'
import {
  ArkmeWebCookieSessionStore,
  appendSetCookie,
  createSignedWebSessionId,
  formatHttpOnlyCookie,
  isOriginTrusted,
  isRequestSecure,
  normalizeAllowedOrigins,
  parseCookieHeader,
  runOutsideWebCookieContext,
  runWithWebCookieContext,
  verifySignedWebSessionId,
  verifyWebSessionCookie,
} from './web-cookie-session-store.js'
import type { ArkmeServiceConfig, FetchLike } from './services/service.js'
import type { TimelineCachePort } from './timeline-cache-port.js'

type HttpHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void

const EMPTY_DSH_SERVICE_CONTEXT: DshServiceContextLike = { get: () => undefined }

interface RegisteredRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler: HttpHandler
}

export interface DshEngineProxyTarget {
  origin: string
  cookieHeader?: string
}

export type StandaloneCoreBusyReason = 'recording-sync' | 'recording-import' | 'realtime-dictation' | 'device-firmware-upgrade' | 'active-request'

export interface StandaloneCoreBusyStatus {
  readonly busy: boolean
  readonly reasons: readonly StandaloneCoreBusyReason[]
}

export interface StandaloneCoreOptions {
  /** Existing account-scoped owner for desktop integration previews. Never shared by Web SIDs. */
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime
  /** Optional injected Antigravity remote dispatch controller for deterministic desktop testing. */
  antigravityRemoteController?: AntigravityRemoteDispatchController
  environment?: 'prod' | 'test'
  port?: number
  /** Preferred loopback port for in-place desktop refreshes; falls back to an ephemeral port on conflict. */
  preferredPort?: number
  host?: string
  dshHome?: string
  stateDirectory?: string
  appVersion?: string
  controlToken?: string
  initialDshTarget?: DshEngineProxyTarget
  /** Enable single-codebase Web BFF mode (per-SID isolated runtimes, encrypted HttpOnly cookies, origin allowlist, asset compression). */
  webMode?: boolean
  /** Allow non-loopback requests (defaults to true in webMode, false in desktop mode). */
  allowNonLoopback?: boolean
  /** Explicit origin allowlist for HTTPS/Web deployments (e.g. ["https://app.jiwo.cc"]). */
  allowedOrigins?: readonly string[]
  /** Secret used to derive AES-256-GCM keys and SID HMAC signatures for Web HttpOnly cookies. */
  cookieSecret?: string | Buffer
  /** Force Secure attribute on Web session cookies (auto-detected from HTTPS / X-Forwarded-Proto otherwise). */
  secureCookies?: boolean
  /** Enable lazy-cached br/gzip compression for standalone shell assets (defaults to webMode). */
  compressAssets?: boolean
  /** Maximum concurrent isolated browser-session runtimes in webMode (defaults to 32). */
  maxWebSessions?: number
  /** Idle eviction timeout in milliseconds for inactive browser-session runtimes in webMode (defaults to 30 minutes). */
  webSessionIdleTimeoutMs?: number
  /** Grace period in milliseconds before pausing upstream IM SSE after the last browser WS disconnects in webMode (defaults to 45 seconds). */
  webRealtimePauseIdleMs?: number
  /** Optional custom fetch implementation (primarily for deterministic testing). */
  fetchImpl?: FetchLike
  /** Optional pooled transport factory for lifecycle observability in tests (defaults to createArkmePooledFetch). */
  createPooledFetch?: () => ArkmePooledFetch
  /** Optional custom session store for desktop mode (primarily for cross-platform testing). */
  sessionStore?: ArkmeSessionStore
  /** Optional custom pending-binding session store for desktop mode testing. */
  pendingSessionStore?: ArkmeSessionStore
  /** Optional directory overriding where standalone-shell assets and chunks are loaded from. */
  assetDirectory?: string
  /** Optional hook invoked after an authenticated desktop `/_arkme-core/shutdown` request completes `close()`. */
  onShutdownRequest?: () => void
  /** Optional custom desktop local file/folder opener (primarily for deterministic testing). */
  openLocalPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Optional custom desktop export directory picker (primarily for deterministic testing). */
  pickExportDirectory?: (signal: AbortSignal) => Promise<string | null>
  /** Optional custom desktop external URL opener for trusted MiniApp links (defaults to OS opener). */
  openExternalUrl?: (url: string) => void | Promise<void>
  /** Optional timeline cache factory (defaults to TimelineCacheWorker; primarily for deterministic tests). */
  createTimelineCache?: (directory: string) => TimelineCachePort
  /** Optional override for legacy team-codex startup cleanup (disabled by default under VITEST). */
  legacyTeamCodexCleanup?: {
    enabled?: boolean
    codexHome?: string
    homeDir?: string
  }
}

export interface StandaloneCoreHandle {
  readonly port: number
  readonly url: string
  readonly controlToken: string
  readonly webMode: boolean
  readonly transportMode: 'pooled' | 'injected' | 'global'
  setDshEngineTarget(target: DshEngineProxyTarget | undefined): void
  getDshEngineTarget(): DshEngineProxyTarget | undefined
  close(): Promise<void>
}

interface DesktopStandaloneBootstrapPayload {
  readonly schemaVersion: 1
  readonly providerInstanceId: string
  readonly auth: ArkmeAuthSnapshot
  readonly config: ArkmeClientConfig
  readonly directory?: ArkmeSourceList
  readonly avatars?: Record<string, ArkmeImagePayload>
  readonly timings: {
    readonly coreStartedAtMillis: number
    readonly prewarmed: boolean
    readonly buildMs: number
  }
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function isLoopbackHostname(hostname: string): boolean {
  // Match repository-wide loopback origin contract (isOriginTrusted / host-api / docs-sso / miniapps).
  return hostname === '127.0.0.1' || hostname === 'localhost'
}

export type DesktopProxyTrustRejectionCode =
  | 'loopback-required'
  | 'host-rejected'
  | 'origin-required'
  | 'origin-invalid'
  | 'origin-rejected'

export type DesktopProxyTrustResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: DesktopProxyTrustRejectionCode; readonly message: string }

export interface DesktopProxyTrustOptions {
  readonly expectedPort: number
  readonly allowNonLoopback: boolean
  readonly allowedOrigins?: readonly string[]
  /** Optional non-wildcard listen host trusted together with expectedPort when allowNonLoopback=true. */
  readonly boundHost?: string
  /** When true (WebSocket upgrade), a missing Origin header is rejected with origin-required. */
  readonly requireOrigin?: boolean
}

const SENSITIVE_PROXY_HEADERS = new Set(['host', 'origin', 'sec-fetch-site', 'referer'])
const WILDCARD_BIND_HOSTS = new Set(['0.0.0.0', '::', '[::]', ''])
const HAS_FRAME_ANCESTORS_DIRECTIVE = /(?:^|[;,])\s*frame-ancestors(?:\s|;|,|$)/i

function rejectDesktopProxy(code: DesktopProxyTrustRejectionCode, message: string): DesktopProxyTrustResult {
  return { ok: false, code, message }
}

function hasDuplicateSensitiveHeader(req: IncomingMessage): boolean {
  const raw = req.rawHeaders
  if (!Array.isArray(raw)) return false
  const seen = new Set<string>()
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i]?.toLowerCase()
    if (!name || !SENSITIVE_PROXY_HEADERS.has(name)) continue
    if (seen.has(name)) return true
    seen.add(name)
  }
  return false
}

function parseNormalizedRequestHost(rawHost: string): {
  hostname: string
  port: number
  explicitPort: number | undefined
  host: string
} | undefined {
  if (rawHost === '' || rawHost !== rawHost.trim() || /[\s,@/\\?#]/.test(rawHost)) return undefined
  let parsed: URL
  try {
    parsed = new URL(`http://${rawHost}`)
  } catch {
    return undefined
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    return undefined
  }
  const hasExplicitPort = parsed.port !== '' || rawHost.endsWith(':80')
  const port = parsed.port === '' ? 80 : Number(parsed.port)
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) return undefined
  const lowerRaw = rawHost.toLowerCase()
  const parsedHost = parsed.host.toLowerCase()
  const parsedHostname = parsed.hostname.toLowerCase()
  if (lowerRaw !== parsedHost && !(port === 80 && lowerRaw === `${parsedHostname}:80`)) return undefined
  return {
    hostname: parsedHostname,
    port,
    explicitPort: hasExplicitPort ? port : undefined,
    host: parsedHost,
  }
}

function normalizeBoundHostname(boundHost: string | undefined): string | undefined {
  const trimmed = (boundHost ?? '').trim().toLowerCase()
  if (WILDCARD_BIND_HOSTS.has(trimmed) || /[\s,@/\\?#]/.test(trimmed)) return undefined
  const bracketed = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed
  try {
    const parsed = new URL(`http://${bracketed}`)
    if (
      parsed.username !== ''
      || parsed.password !== ''
      || parsed.port !== ''
      || parsed.pathname !== '/'
      || parsed.search !== ''
      || parsed.hash !== ''
    ) {
      return undefined
    }
    return parsed.hostname.toLowerCase()
  } catch {
    return undefined
  }
}

function isExplicitlyAllowedOrigin(originHeader: string, allowedOriginSet: ReadonlySet<string>): boolean {
  if (allowedOriginSet.size === 0) return false
  let parsed: URL
  try {
    parsed = new URL(originHeader)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  return allowedOriginSet.has(parsed.origin.toLowerCase())
}

function parseLoopbackHttpOrigin(
  originHeader: string,
  expectedPort: number,
): { ok: true; host: string } | { ok: false; code: 'origin-invalid' | 'origin-rejected'; message: string } {
  let parsed: URL
  try {
    parsed = new URL(originHeader)
  } catch {
    return { ok: false, code: 'origin-invalid', message: '请求来源无效' }
  }
  if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') {
    return { ok: false, code: 'origin-rejected', message: '请求来源不受信任' }
  }
  const port = parsed.port === '' ? 80 : Number(parsed.port)
  if (!isLoopbackHostname(parsed.hostname.toLowerCase()) || port !== expectedPort) {
    return { ok: false, code: 'origin-rejected', message: '请求来源不受信任' }
  }
  return { ok: true, host: parsed.host.toLowerCase() }
}

function createDesktopProxyTrustPolicy(
  options: Omit<DesktopProxyTrustOptions, 'requireOrigin'>,
): (req: IncomingMessage, callOptions?: { requireOrigin?: boolean }) => DesktopProxyTrustResult {
  const { expectedPort, allowNonLoopback, allowedOrigins } = options
  const allowedOriginSet = allowNonLoopback ? normalizeAllowedOrigins(allowedOrigins) : new Set<string>()
  const allowedTargets: Array<{ hostname: string; port: number }> = []
  for (const origin of allowedOriginSet) {
    try {
      const parsed = new URL(origin)
      const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
      allowedTargets.push({ hostname: parsed.hostname.toLowerCase(), port })
    } catch { /* normalized origins are already valid URLs */ }
  }
  const matchesAllowedHost = (parsedHost: { hostname: string; explicitPort: number | undefined }): boolean => (
    allowedTargets.some(target => target.hostname === parsedHost.hostname && (
      parsedHost.explicitPort !== undefined
        ? parsedHost.explicitPort === target.port
        : (target.port === 80 || target.port === 443)
    ))
  )
  const boundHostname = allowNonLoopback ? normalizeBoundHostname(options.boundHost) : undefined
  const originTrustOpts = {
    expectedPort,
    allowNonLoopback,
    ...(allowedOrigins ? { allowedOrigins } : {}),
  }

  return (req, callOptions) => {
    if (hasDuplicateSensitiveHeader(req)) {
      return rejectDesktopProxy('origin-rejected', '请求头包含重复来源字段')
    }
    if (!allowNonLoopback && !isLoopbackAddress(req.socket?.remoteAddress)) {
      return rejectDesktopProxy('loopback-required', 'Arkme 插件仅允许本机访问')
    }
    const rawHost = req.headers.host
    if (typeof rawHost !== 'string') {
      return rejectDesktopProxy('host-rejected', '请求 Host 无效')
    }
    const parsedHost = parseNormalizedRequestHost(rawHost)
    if (!parsedHost) {
      return rejectDesktopProxy('host-rejected', '请求 Host 无效')
    }
    const isLoopbackHost = expectedPort > 0
      && isLoopbackHostname(parsedHost.hostname)
      && parsedHost.port === expectedPort
    const isBoundHost = boundHostname !== undefined
      && expectedPort > 0
      && parsedHost.hostname === boundHostname
      && parsedHost.port === expectedPort
    if (!allowNonLoopback) {
      if (!isLoopbackHost) {
        return rejectDesktopProxy('host-rejected', '请求 Host 不受信任')
      }
    } else if (allowedOriginSet.size > 0) {
      if (!isLoopbackHost && !isBoundHost && !matchesAllowedHost(parsedHost)) {
        return rejectDesktopProxy('host-rejected', '请求 Host 不受信任')
      }
    } else if (boundHostname !== undefined && !isLoopbackHost && !isBoundHost) {
      return rejectDesktopProxy('host-rejected', '请求 Host 不受信任')
    }

    const rawOrigin = req.headers.origin
    if (Array.isArray(rawOrigin)) {
      return rejectDesktopProxy('origin-invalid', '请求来源无效')
    }
    const rawSecFetchSite = req.headers['sec-fetch-site']
    if (Array.isArray(rawSecFetchSite)) {
      return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
    }
    if (rawSecFetchSite !== undefined) {
      const site = rawSecFetchSite.trim().toLowerCase()
      if (site !== 'same-origin' && site !== 'none') {
        const explicitlyAllowedFetchSite = allowNonLoopback
          && (site === 'cross-site' || site === 'same-site')
          && typeof rawOrigin === 'string'
          && isExplicitlyAllowedOrigin(rawOrigin, allowedOriginSet)
        if (!explicitlyAllowedFetchSite) {
          return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
        }
      }
    }

    if (rawOrigin !== undefined) {
      if (!allowNonLoopback) {
        const parsedOrigin = parseLoopbackHttpOrigin(rawOrigin, expectedPort)
        if (!parsedOrigin.ok) {
          return rejectDesktopProxy(parsedOrigin.code, parsedOrigin.message)
        }
        if (parsedOrigin.host !== parsedHost.host) {
          return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
        }
        return { ok: true }
      }
      const trust = isOriginTrusted(rawOrigin, rawHost, originTrustOpts)
      if (trust === 'invalid') return rejectDesktopProxy('origin-invalid', '请求来源无效')
      if (trust !== 'ok') return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
      return { ok: true }
    }

    if (callOptions?.requireOrigin === true) {
      return rejectDesktopProxy('origin-required', 'WebSocket 连接缺少受信任来源')
    }

    const rawReferer = req.headers.referer
    if (Array.isArray(rawReferer)) {
      return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
    }
    if (rawReferer !== undefined && rawReferer.trim() !== '') {
      let refUrl: URL
      try {
        refUrl = new URL(rawReferer)
      } catch {
        return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
      }
      if (!allowNonLoopback) {
        if (
          refUrl.protocol !== 'http:'
          || refUrl.username !== ''
          || refUrl.password !== ''
          || refUrl.host.toLowerCase() !== parsedHost.host
        ) {
          return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
        }
      } else if (
        (refUrl.protocol !== 'http:' && refUrl.protocol !== 'https:')
        || isOriginTrusted(refUrl.origin, rawHost, originTrustOpts) !== 'ok'
      ) {
        return rejectDesktopProxy('origin-rejected', '请求来源不受信任')
      }
    }
    return { ok: true }
  }
}

export function evaluateDesktopProxyRequestTrust(
  req: IncomingMessage,
  options: DesktopProxyTrustOptions,
): DesktopProxyTrustResult {
  return createDesktopProxyTrustPolicy(options)(req, { requireOrigin: options.requireOrigin === true })
}

function writeInvalidProxyUrlRejection(res: ServerResponse): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ ok: false, error: { code: 'invalid-proxy-url', message: '无效的代理请求路径', retryable: false } }))
}

function writeDesktopProxyRejection(
  res: ServerResponse,
  rejection: Extract<DesktopProxyTrustResult, { ok: false }>,
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({
    ok: false,
    error: { code: rejection.code, message: rejection.message, retryable: false },
  }))
}

function writeUpgradeRejection(socket: Duplex, statusLine = 'HTTP/1.1 403 Forbidden'): void {
  const destroySocket = () => {
    if (!socket.destroyed) socket.destroy()
  }
  socket.on('error', destroySocket)
  if (!socket.destroyed && socket.writable) {
    socket.end(`${statusLine}\r\nConnection: close\r\n\r\n`, destroySocket)
  } else {
    destroySocket()
  }
}

function ensureSelfFrameAncestorsCsp(existing: string | string[] | undefined): string | string[] {
  if (existing === undefined) return "frame-ancestors 'self'"
  const values = Array.isArray(existing) ? existing : [existing]
  const nonEmpty = values.map(value => value.trim()).filter(Boolean)
  if (nonEmpty.length === 0) return "frame-ancestors 'self'"
  if (nonEmpty.some(value => HAS_FRAME_ANCESTORS_DIRECTIVE.test(value))) {
    return existing
  }
  return [...nonEmpty, "frame-ancestors 'self'"]
}

const DESKTOP_BOOTSTRAP_MAX_AVATAR_ROWS = 25
const DESKTOP_BOOTSTRAP_AVATAR_BUDGET_BYTES = 768 * 1024
const DESKTOP_BOOTSTRAP_TEAM_AVATAR_BUDGET_BYTES = 384 * 1024
const DESKTOP_BOOTSTRAP_PREWARM_TTL_MS = 15_000

function collectFirstScreenAvatarRefs(
  directory: ArkmeSourceList,
  maxRows = DESKTOP_BOOTSTRAP_MAX_AVATAR_ROWS,
  maxRefs = AVATAR_CACHE_BATCH_MAX_REFS,
): string[] {
  const hiddenKeys = new Set(
    (directory.projection?.visibility ?? [])
      .filter(entry => entry.hidden === true)
      .map(entry => `${entry.entryKind}:${entry.entryRef}`),
  )
  const pinnedBotKeys = new Set(directory.projection?.botPinnedKeys ?? [])
  const candidates: Array<{ pinned: boolean; activeAt: number; refs: string[] }> = []
  for (const item of directory.items) {
    if (hiddenKeys.has(`source:${item.sourceRef}`)) continue
    const refs: string[] = []
    if (item.kind === 'group_chat') {
      if (item.groupAvatar?.slots !== undefined) {
        for (const slot of item.groupAvatar.slots.slice(0, 5)) {
          if (typeof slot.avatarRef === 'string' && slot.avatarRef.trim() !== '') refs.push(slot.avatarRef.trim())
        }
      } else if (item.avatarRefs !== undefined) {
        for (const ref of item.avatarRefs.slice(0, 5)) {
          if (typeof ref === 'string' && ref.trim() !== '') refs.push(ref.trim())
        }
      }
    } else if (typeof item.avatarRef === 'string' && item.avatarRef.trim() !== '') {
      refs.push(item.avatarRef.trim())
    }
    candidates.push({ pinned: item.isPinned === true, activeAt: item.activeAtMillis ?? 0, refs })
  }
  for (const bot of directory.projection?.bots ?? []) {
    if (hiddenKeys.has(`bot:${bot.botRef}`)) continue
    const refs = typeof bot.avatarRef === 'string' && bot.avatarRef.trim() !== '' ? [bot.avatarRef.trim()] : []
    const activeAt = Math.max(
      bot.createdAtMillis ?? 0,
      bot.latestMessageAtMillis ?? 0,
      bot.conversationListActivityAtMillis ?? 0,
    )
    const pinned = bot.directoryKey !== undefined && pinnedBotKeys.has(bot.directoryKey)
    candidates.push({ pinned, activeAt, refs })
  }
  candidates.sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
    return right.activeAt - left.activeAt
  })
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates.slice(0, maxRows)) {
    for (const ref of candidate.refs) {
      if (seen.has(ref)) continue
      seen.add(ref)
      ordered.push(ref)
      if (ordered.length >= maxRefs) return ordered
    }
  }
  return ordered
}

interface ArkmeCoreRuntime {
  readonly service: ArkmeService
  readonly realtimeEvents: ArkmeRealtimeEvents
  readonly cloudAccountSessions: DshAccountSessions
  readonly webSessionStore?: ArkmeWebCookieSessionStore
  readonly webPendingStore?: ArkmeWebCookieSessionStore
  hasAuthenticatedSession(): boolean
  reconcileWebRequest(): ArkmeSessionCredentials | undefined
  matchRoute(pathname: string): HttpHandler | undefined
  matchUpgrade(pathname: string): UpgradeHandler | undefined
  hasLocalMiniAppSession(sessionId: string): boolean
  hasLocalLatestMiniAppSession(): boolean
  isChatRealtimeRunning(): boolean
  busyStatus(): StandaloneCoreBusyStatus
  readDesktopBootstrap?(signal?: AbortSignal): Promise<DesktopStandaloneBootstrapPayload>
  setDshEngineConnected?(connected: boolean): void
  close(cleanupStateDir?: boolean): Promise<void>
}

const DSH_FORWARDED_OPERATIONS_PREFIXES = [
  'remote.',
  'extensions.',
  'miniapps.',
  'mcp.',
  'openclaw.',
  'records.import-manifest.',
  'external-ai.antigravity-remote.',
]

const FRAME_ANCESTOR_ORIGIN_HEADER = 'x-arkme-frame-ancestor-origin'

const CLOUD_FALLBACK_READ_OPERATIONS = new Set([
  'remote.desktops.list',
  'remote.sessions.list',
  'remote.session.read',
  'extensions.catalog.list',
  'extensions.catalog.detail',
  'extensions.classification.tree',
  'extensions.classification.items',
  'extensions.my-list',
  'miniapps.detail',
  'miniapps.team.list',
  'miniapps.team.manage-list',
  'miniapps.team.data-spaces.list',
  'miniapps.team.data-spaces.get',
  'miniapps.team.data-spaces.bindings.list',
  'miniapps.trash.list',
  'miniapps.recent.list',
  'miniapps.installers.list',
  'miniapps.conversation.resolve',
  'extensions.mine.list',
  'extensions.share.detail',
  'extensions.share.resolve',
  'extensions.share.resolve-target',
  'extensions.reviews.list',
])

const PRE_DELIVERY_CONNECT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOENT',
  'EHOSTUNREACH',
  'ENETUNREACH',
])

const DEFAULT_MAX_WEB_SESSIONS = 32
const DEFAULT_WEB_SESSION_IDLE_MS = 30 * 60_000
const DEFAULT_WEB_REALTIME_PAUSE_IDLE_MS = 45_000
const WEB_SID_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

function shouldForwardOperationToDsh(operation: unknown): boolean {
  if (typeof operation !== 'string') return false
  return DSH_FORWARDED_OPERATIONS_PREFIXES.some(prefix => operation.startsWith(prefix))
}

function canFallbackOperationToCloud(operation: unknown, error: NodeJS.ErrnoException): boolean {
  if (typeof operation !== 'string') return false
  if (CLOUD_FALLBACK_READ_OPERATIONS.has(operation)) return true
  // For mutating remote.session.command or local antigravity-remote bridge operations, only fall back if TCP connection never reached DSH.
  if (
    operation === 'remote.session.command'
    || operation === 'miniapps.conversation.hide'
    || operation === 'miniapps.team.publish'
    || operation === 'miniapps.team.data-spaces.adopt'
    || operation === 'miniapps.team.data-spaces.bindings.grant'
    || operation === 'miniapps.team.data-spaces.bindings.revoke'
    || operation === 'miniapps.visibility.publish'
    || operation === 'miniapps.visibility.unpublish'
    || operation === 'miniapps.trash'
    || operation === 'miniapps.trash.restore'
    || operation === 'miniapps.trash.purge'
    || operation === 'miniapps.metadata.update'
    || operation === 'miniapps.icon.regenerate'
    || operation.startsWith('external-ai.antigravity-remote.')
  ) {
    return typeof error.code === 'string' && PRE_DELIVERY_CONNECT_ERROR_CODES.has(error.code)
  }
  return false
}

async function queryDshAntigravityRemoteStatus(
  target: DshEngineProxyTarget,
  routePath: string,
  expectedAccountScope: string,
  signal?: AbortSignal,
): Promise<import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus | undefined> {
  if (signal?.aborted) return undefined
  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(target.origin)
  } catch {
    return undefined
  }
  if (parsedOrigin.protocol !== 'http:') return undefined
  const payload = Buffer.from(JSON.stringify({
    operation: 'external-ai.antigravity-remote.status',
    params: { expectedAccountScope },
  }), 'utf8')
  return await new Promise(resolve => {
    let settled = false
    const finish = (value: import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const req = httpRequest({
      hostname: parsedOrigin.hostname,
      port: parsedOrigin.port ? Number(parsedOrigin.port) : 80,
      path: routePath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(payload.byteLength),
        Origin: parsedOrigin.origin,
        ...(target.cookieHeader ? { Cookie: target.cookieHeader } : {}),
      },
    }, res => {
      if ((res.statusCode ?? 500) < 200 || (res.statusCode ?? 500) >= 300) {
        res.resume()
        finish(undefined)
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.byteLength
        if (bytes > 128 * 1024) {
          req.destroy()
          finish(undefined)
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        try {
          const env = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            ok?: boolean
            value?: import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus
          }
          finish(env?.ok && env.value ? env.value : undefined)
        } catch {
          finish(undefined)
        }
      })
      res.on('error', () => { finish(undefined) })
    })
    const onAbort = () => {
      req.destroy()
      finish(undefined)
    }
    const timer = setTimeout(onAbort, 2_500)
    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', () => { finish(undefined) })
    req.end(payload)
  })
}

interface PreparedStaticAsset {
  readonly raw: Buffer
  readonly contentType: string
  readonly hashTag: string
  br?: Buffer
  gzip?: Buffer
}

function prepareStaticAsset(raw: Buffer | undefined, contentType: string): PreparedStaticAsset | undefined {
  if (!raw) return undefined
  const hashTag = createHash('sha256').update(raw).digest('base64url').slice(0, 16)
  return { raw, contentType, hashTag }
}

function negotiateEncoding(acceptEncodingHeader: string | string[] | undefined): 'br' | 'gzip' | undefined {
  const raw = Array.isArray(acceptEncodingHeader) ? acceptEncodingHeader.join(',') : (acceptEncodingHeader ?? '')
  if (!raw.trim()) return undefined
  let brQuality = 0
  let gzipQuality = 0
  for (const part of raw.split(',')) {
    const [encRaw, ...params] = part.split(';').map(item => item.trim().toLowerCase())
    if (!encRaw) continue
    let q = 1
    for (const param of params) {
      if (param.startsWith('q=')) {
        const parsed = Number(param.slice(2))
        if (Number.isFinite(parsed)) q = parsed
      }
    }
    if (encRaw === 'br') brQuality = Math.max(brQuality, q)
    else if (encRaw === 'gzip') gzipQuality = Math.max(gzipQuality, q)
  }
  if (brQuality > 0 && brQuality >= gzipQuality) return 'br'
  if (gzipQuality > 0) return 'gzip'
  return undefined
}

function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header
  if (!raw) return false
  for (const token of raw.split(',')) {
    const trimmed = token.trim()
    if (trimmed === '*') return true
    const normalized = trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed
    if (normalized === etag) return true
  }
  return false
}

function serveStaticAsset(
  req: IncomingMessage,
  res: ServerResponse,
  asset: PreparedStaticAsset,
  compressEnabled: boolean,
  immutable = false,
): void {
  const encoding = compressEnabled ? negotiateEncoding(req.headers['accept-encoding']) : undefined
  const etag = encoding ? `"${asset.hashTag}-${encoding}"` : `"${asset.hashTag}"`
  const baseHeaders: Record<string, string | number> = {
    'Content-Type': asset.contentType,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
    ETag: etag,
    Vary: 'Accept-Encoding',
  }
  if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
    res.writeHead(304, baseHeaders).end()
    return
  }
  let body = asset.raw
  if (encoding === 'br') {
    if (!asset.br) {
      asset.br = brotliCompressSync(asset.raw, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
      })
    }
    body = asset.br
    baseHeaders['Content-Encoding'] = 'br'
  } else if (encoding === 'gzip') {
    if (!asset.gzip) {
      asset.gzip = gzipSync(asset.raw, { level: 6 })
    }
    body = asset.gzip
    baseHeaders['Content-Encoding'] = 'gzip'
  }
  baseHeaders['Content-Length'] = body.byteLength
  res.writeHead(200, baseHeaders).end(req.method === 'HEAD' ? undefined : body)
}

function defaultCoreConfig(
  environment: 'prod' | 'test',
  stateDirectory: string,
  appVersion?: string,
): ArkmeServiceConfig {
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
    deviceBaseUrl: isProd ? 'https://device.jotmo.cc' : 'https://jotmo-device.senguo.me',
    pushBaseUrl: isProd ? 'https://push.jotmo.cc' : 'https://jotmo-push.senguo.me',
    teamBaseUrl: isProd ? 'https://team.jotmo.cc' : 'https://jotmo-team.senguo.me',
    memoryCoreBaseUrl: isProd ? 'https://memory-core.jotmo.cc' : 'https://jotmo-memory-core.senguo.me',
    openApiBaseUrl: isProd ? 'https://openapi.jotmo.cc' : 'https://jotmo-openapi.senguo.me',
    docsBaseUrl: isProd ? 'https://docs.jotmo.cc' : 'https://jotmo-docs.senguo.me',
    docsApiBaseUrl: isProd ? 'https://docs-api.jotmo.cc' : 'https://jotmo-docs-api.senguo.me',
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

function readInstalledStandalonePluginVersion(): string | undefined {
  const raw = readOptionalAsset('../package.json')
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as { name?: unknown; version?: unknown }
    return parsed.name === '@senguoyun/dsh-arkme' && typeof parsed.version === 'string' && parsed.version.trim() !== ''
      ? parsed.version.trim()
      : undefined
  } catch {
    return undefined
  }
}

function readOptionalFileFromDir(dir: string | undefined, filename: string): Buffer | undefined {
  if (!dir) return undefined
  try {
    return readFileSync(join(dir, filename))
  } catch {
    return undefined
  }
}

const SAFE_STANDALONE_CHUNK_FILENAME = /^[A-Za-z0-9._-]+\.(js|css)$/

interface StandaloneChunkCatalog {
  readonly size: number
  names(): Iterable<string>
  get(chunkName: string): PreparedStaticAsset | undefined
}

function createStandaloneChunkCatalog(assetDirectory?: string): StandaloneChunkCatalog {
  let chunkDirUrl: URL | undefined
  const availableNames = new Set<string>()
  const candidateUrls: URL[] = assetDirectory
    ? (() => {
      const href = pathToFileURL(join(assetDirectory, 'standalone-chunks')).href
      return [new URL(href.endsWith('/') ? href : `${href}/`)]
    })()
    : ['./standalone-chunks/', '../lib/standalone-chunks/'].map(relativeDir => new URL(relativeDir, import.meta.url))
  for (const dirUrl of candidateUrls) {
    try {
      const entries = readdirSync(dirUrl, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile() || !SAFE_STANDALONE_CHUNK_FILENAME.test(entry.name)) continue
        availableNames.add(entry.name)
      }
      if (availableNames.size > 0) {
        chunkDirUrl = dirUrl
        break
      }
    } catch {
      // Directory not built yet or missing; try fallback path.
    }
  }
  const cache = new Map<string, PreparedStaticAsset>()
  return {
    get size() { return availableNames.size },
    names() { return availableNames.values() },
    get(chunkName: string): PreparedStaticAsset | undefined {
      if (!SAFE_STANDALONE_CHUNK_FILENAME.test(chunkName) || !availableNames.has(chunkName) || chunkDirUrl === undefined) {
        return undefined
      }
      const cached = cache.get(chunkName)
      if (cached !== undefined) return cached
      try {
        const contentType = chunkName.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'application/javascript; charset=utf-8'
        const asset = prepareStaticAsset(readFileSync(new URL(chunkName, chunkDirUrl)), contentType)
        if (asset !== undefined) cache.set(chunkName, asset)
        return asset
      } catch {
        return undefined
      }
    },
  }
}

const DESKTOP_PRELOAD_CHUNK_PATTERNS = [
  /^StandaloneAuthenticatedWorkspace-[A-Za-z0-9._-]+\.js$/,
  /^arkme-shell-slots-[A-Za-z0-9._-]+\.js$/,
  /^arkme-theme-[A-Za-z0-9._-]+\.js$/,
] as const

export function resolveDesktopPreloadChunks(chunkNames: Iterable<string>): string[] {
  const all = [...chunkNames]
  const selected: string[] = []
  for (const pattern of DESKTOP_PRELOAD_CHUNK_PATTERNS) {
    const match = all.find(name => pattern.test(name))
    if (match && !selected.includes(match)) selected.push(match)
  }
  return selected
}

function renderStandaloneShellHtml(
  hasCss: boolean,
  webMode: boolean,
  desktopPreloadChunks: readonly string[] = [],
): string {
  const webModeScript = webMode ? '  <script>window.__ARKME_WEB_MODE__=true;</script>\n' : ''
  const preloadLinks = !webMode && desktopPreloadChunks.length > 0
    ? desktopPreloadChunks
      .map(chunk => `  <link rel="modulepreload" href="/arkme-standalone/standalone-chunks/${chunk}" />`)
      .join('\n') + '\n'
    : ''
  const desktopSkeletonCss = webMode
    ? ''
    : `
    html[data-arkme-boot-minimal="1"] #arkme-standalone-boot-skeleton .arkme-preboot-chrome{display:none;}
    .arkme-preboot-rail{width:64px;flex:0 0 64px;background:var(--arkme-preboot-surface);border-right:1px solid var(--arkme-preboot-border);display:flex;flex-direction:column;align-items:center;padding:52px 12px 16px;gap:14px;box-sizing:border-box;}
    .arkme-preboot-list{width:280px;flex:0 0 280px;background:var(--arkme-preboot-bg);border-right:1px solid var(--arkme-preboot-border);padding:20px 16px;display:flex;flex-direction:column;gap:14px;box-sizing:border-box;}
    .arkme-preboot-bar{height:12px;border-radius:6px;background:var(--arkme-preboot-bar);animation:arkmePrebootPulse 1.4s ease-in-out infinite;}
    .arkme-preboot-bar-soft{height:10px;border-radius:5px;background:var(--arkme-preboot-bar-soft);animation:arkmePrebootPulse 1.4s ease-in-out infinite;}
    .arkme-preboot-row{display:flex;align-items:center;gap:10px;padding:6px 0;}
    .arkme-preboot-avatar{width:36px;height:36px;border-radius:50%;flex:0 0 36px;background:var(--arkme-preboot-bar);}
    .arkme-preboot-lines{flex:1;display:flex;flex-direction:column;gap:7px;}
    @keyframes arkmePrebootPulse{0%,100%{opacity:.55;}50%{opacity:1;}}`
  const bootThemeStyle = `<style>
    :root{--arkme-preboot-bg:#ffffff;--arkme-preboot-surface:#f6f7f9;--arkme-preboot-panel:#ffffff;--arkme-preboot-border:rgba(15,23,42,.08);--arkme-preboot-bar:rgba(15,23,42,.08);--arkme-preboot-bar-soft:rgba(15,23,42,.05);--arkme-preboot-text:#17191c;--arkme-preboot-muted:#64748b;--arkme-preboot-accent:#2563eb;}
    @media(prefers-color-scheme:dark){html:not([data-arkme-boot-theme="light"]){--arkme-preboot-bg:#15171b;--arkme-preboot-surface:#1a1d23;--arkme-preboot-panel:#1f232b;--arkme-preboot-border:rgba(255,255,255,.08);--arkme-preboot-bar:rgba(255,255,255,.11);--arkme-preboot-bar-soft:rgba(255,255,255,.06);--arkme-preboot-text:#eceff4;--arkme-preboot-muted:#94a3b8;--arkme-preboot-accent:#60a5fa;}}
    html[data-arkme-boot-theme="dark"]{--arkme-preboot-bg:#15171b;--arkme-preboot-surface:#1a1d23;--arkme-preboot-panel:#1f232b;--arkme-preboot-border:rgba(255,255,255,.08);--arkme-preboot-bar:rgba(255,255,255,.11);--arkme-preboot-bar-soft:rgba(255,255,255,.06);--arkme-preboot-text:#eceff4;--arkme-preboot-muted:#94a3b8;--arkme-preboot-accent:#60a5fa;}
    html,body,#arkme-standalone-root{margin:0;padding:0;width:100%;height:100%;background:var(--dsw-alias-bg-base,var(--arkme-preboot-bg));color:var(--dsw-alias-label-primary,var(--arkme-preboot-text));font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;}
    html[data-arkme-boot-theme="dark"],html[data-arkme-boot-theme="dark"] body,html[data-arkme-boot-theme="dark"] #arkme-standalone-root{background:var(--dsw-alias-bg-base,#15171b);color:var(--dsw-alias-label-primary,#eceff4);}
    @media(prefers-color-scheme:dark){html:not([data-arkme-boot-theme="light"]),html:not([data-arkme-boot-theme="light"]) body,html:not([data-arkme-boot-theme="light"]) #arkme-standalone-root{background:var(--dsw-alias-bg-base,#15171b);color:var(--dsw-alias-label-primary,#eceff4);}}
    #arkme-standalone-boot-skeleton{width:100%;height:100%;box-sizing:border-box;display:flex;background:var(--arkme-preboot-bg);color:var(--arkme-preboot-text);}${desktopSkeletonCss}
    .arkme-preboot-main{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;box-sizing:border-box;}
    .arkme-preboot-dot{width:34px;height:34px;border-radius:10px;background:var(--arkme-preboot-bar);}
    .arkme-preboot-status{font-size:13px;color:var(--arkme-preboot-muted);letter-spacing:.01em;}
    .arkme-preboot-error-card{max-width:420px;width:100%;padding:24px 28px;border-radius:14px;border:1px solid var(--arkme-preboot-border);background:var(--arkme-preboot-panel);box-sizing:border-box;display:flex;flex-direction:column;gap:12px;text-align:center;align-items:center;}
    .arkme-preboot-title{font-size:16px;font-weight:600;color:var(--arkme-preboot-text);margin:0;}
    .arkme-preboot-detail{font-size:13px;line-height:1.5;color:var(--arkme-preboot-muted);margin:0;word-break:break-word;}
    .arkme-preboot-btn{margin-top:4px;padding:8px 18px;border-radius:8px;border:none;background:var(--arkme-preboot-accent);color:#ffffff;font-size:13px;font-weight:500;cursor:pointer;}
  </style>`
  const bootThemeScript = `<script>(function(){try{var p=localStorage.getItem('dsh:theme');var d=p==='dark'||(p!=='light'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-arkme-boot-theme',d?'dark':'light');document.documentElement.style.colorScheme=d?'dark':'light';if(/[?&](arkmeScreenshot|arkmeConversation|arkmeLongArticle|arkmeMiniApp)=1(?:&|$)/.test(window.location.search)){document.documentElement.setAttribute('data-arkme-boot-minimal','1');}}catch(e){}})();</script>`
  const bootSkeletonHtml = webMode
    ? `<div id="arkme-standalone-boot-skeleton" data-arkme-boot-skeleton="true" role="status" aria-live="polite"><div class="arkme-preboot-main"><div class="arkme-preboot-dot"></div><div class="arkme-preboot-status">正在打开即我…</div></div></div>`
    : `<div id="arkme-standalone-boot-skeleton" data-arkme-boot-skeleton="true" role="status" aria-live="polite"><div class="arkme-preboot-rail arkme-preboot-chrome"><div class="arkme-preboot-dot"></div><div class="arkme-preboot-dot"></div><div class="arkme-preboot-dot"></div></div><div class="arkme-preboot-list arkme-preboot-chrome"><div class="arkme-preboot-bar" style="width:48%"></div><div class="arkme-preboot-row"><div class="arkme-preboot-avatar"></div><div class="arkme-preboot-lines"><div class="arkme-preboot-bar" style="width:62%"></div><div class="arkme-preboot-bar-soft" style="width:86%"></div></div></div><div class="arkme-preboot-row"><div class="arkme-preboot-avatar"></div><div class="arkme-preboot-lines"><div class="arkme-preboot-bar" style="width:54%"></div><div class="arkme-preboot-bar-soft" style="width:78%"></div></div></div><div class="arkme-preboot-row"><div class="arkme-preboot-avatar"></div><div class="arkme-preboot-lines"><div class="arkme-preboot-bar" style="width:68%"></div><div class="arkme-preboot-bar-soft" style="width:72%"></div></div></div></div><div class="arkme-preboot-main"><div class="arkme-preboot-status">正在打开即我…</div></div></div>`
  const bootWatchdogScript = `<script>(function(){var shown=false;function cleanup(){window.removeEventListener('error',onErr,true);window.removeEventListener('unhandledrejection',onRej);clearTimeout(timer);}function fail(msg){var host=document.getElementById('arkme-standalone-boot-skeleton');if(!host||shown){cleanup();return;}shown=true;cleanup();host.textContent='';var wrap=document.createElement('div');wrap.className='arkme-preboot-main';var card=document.createElement('div');card.className='arkme-preboot-error-card';card.setAttribute('data-arkme-boot-error','true');var h=document.createElement('h2');h.className='arkme-preboot-title';h.textContent='即我界面加载异常';var p=document.createElement('p');p.className='arkme-preboot-detail';p.textContent=String(msg||'界面初始化失败，请点击重新加载。').slice(0,240);var btn=document.createElement('button');btn.type='button';btn.className='arkme-preboot-btn';btn.textContent='重新加载';btn.onclick=function(){window.location.reload();};card.appendChild(h);card.appendChild(p);card.appendChild(btn);wrap.appendChild(card);host.appendChild(wrap);}function onErr(ev){if(!document.getElementById('arkme-standalone-boot-skeleton')){cleanup();return;}var t=ev&&ev.target;if(t&&t.tagName==='SCRIPT'){fail('界面核心脚本加载失败，请点击重新加载。');return;}if(ev&&ev.message){fail(ev.message);}}function onRej(ev){if(!document.getElementById('arkme-standalone-boot-skeleton')){cleanup();return;}var r=ev&&ev.reason;fail((r&&r.message)?r.message:String(r||'界面初始化异常'));}var timer=setTimeout(function(){fail('界面启动超时，请点击重新加载。');},15000);window.__arkmeBootFail=fail;window.__arkmeBootCleanup=cleanup;window.addEventListener('error',onErr,true);window.addEventListener('unhandledrejection',onRej);})();</script>`
  const bootPrefetchScript = webMode
    ? ''
    : `  <script>(function(){try{if(/[?&](arkmeScreenshot|arkmeConversation|arkmeLongArticle|arkmeMiniApp|arkmeQuickArko)=1(?:&|$)/.test(window.location.search))return;window.__ARKME_BOOT_TIMING__={htmlT0:performance.now()};window.__ARKME_STANDALONE_BOOTSTRAP__=fetch('/arkme-standalone/bootstrap',{credentials:'same-origin',cache:'no-store',headers:{'x-arkme-bootstrap':'1'}}).then(function(r){return r.ok?r.json():null;}).catch(function(){return null;});}catch(e){}})();</script>\n`
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>即我</title>
  ${bootThemeStyle}
  ${bootThemeScript}
  ${hasCss ? '<link rel="stylesheet" href="/arkme-standalone/shell.css" />' : ''}
${preloadLinks}</head>
<body>
  <div id="arkme-standalone-root">${bootSkeletonHtml}</div>
${webModeScript}  ${bootWatchdogScript}
${bootPrefetchScript}  <script type="module" src="/arkme-standalone/shell.js"></script>
</body>
</html>
`
}

async function readRequestBody(req: IncomingMessage, maxBytes = MAX_HOST_API_REQUEST_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new ArkmePluginError('request-too-large', '请求内容过大', false, 413)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function isEventStreamHeaderValue(value: string | string[] | undefined): boolean {
  if (value === undefined) return false
  const first = Array.isArray(value) ? value[0] : value
  if (first === undefined) return false
  return first.split(';', 1)[0]!.trim().toLowerCase() === 'text/event-stream'
}

function shouldTrackDesktopHttpMethod(method: string | undefined): boolean {
  const normalized = (method ?? 'GET').toUpperCase()
  return normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS'
}

const PROXY_HTTP_CONNECT_TIMEOUT_MS = 10_000
const PROXY_UPGRADE_TIMEOUT_MS = 10_000

function resolveProxyTargetUrl(rawUrl: string | undefined, targetOrigin: string): URL | undefined {
  let base: URL
  try {
    base = new URL(targetOrigin)
  } catch {
    return undefined
  }
  const raw = rawUrl ?? '/'
  if (!raw.startsWith('/')) return undefined
  const safeReqUrl = raw.replace(/^\/+/, '/')
  let resolved: URL
  try {
    resolved = new URL(safeReqUrl, base.origin)
  } catch {
    return undefined
  }
  if (resolved.origin !== base.origin) return undefined
  return resolved
}

/**
 * Pure forwarding transport to the local DSH engine.
 * Callers handling untrusted HTTP requests MUST enforce `evaluateDesktopProxyRequestTrust`
 * before calling this function because it rewrites Host/Origin/Referer and injects `cookieHeader`.
 */
export function proxyHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: DshEngineProxyTarget,
  bufferedBody?: Buffer,
  onUpstreamError?: (error: NodeJS.ErrnoException) => boolean,
  extraHeaders?: Readonly<Record<string, string>>,
  onUpstreamResponse?: (upstreamRes: IncomingMessage) => void,
  headerTimeoutMs = 0,
  connectTimeoutMs = PROXY_HTTP_CONNECT_TIMEOUT_MS,
): void {
  const targetUrl = resolveProxyTargetUrl(req.url, target.origin)
  if (!targetUrl) {
    writeInvalidProxyUrlRejection(res)
    return
  }
  const headers: Record<string, string | string[] | undefined> = { ...req.headers }
  headers.host = targetUrl.host
  if (headers.origin) headers.origin = targetUrl.origin
  if (headers.referer) {
    try {
      const refUrl = new URL(String(headers.referer))
      if (refUrl.protocol === 'http:' || refUrl.protocol === 'https:') {
        headers.referer = `${targetUrl.origin}${refUrl.pathname}${refUrl.search}`
      } else {
        delete headers.referer
      }
    } catch {
      delete headers.referer
    }
  }
  if (target.cookieHeader) {
    const existing = typeof headers.cookie === 'string' && headers.cookie.trim() !== '' ? `${headers.cookie}; ` : ''
    headers.cookie = `${existing}${target.cookieHeader}`
  }
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers[key] = value
    }
  }
  if (bufferedBody !== undefined) {
    headers['content-length'] = String(bufferedBody.byteLength)
    delete headers['transfer-encoding']
  }

  const clientSocket = req.socket ?? undefined
  if (res.destroyed || res.writableEnded || clientSocket?.destroyed) {
    return
  }

  let clientAborted = false
  let timedOut = false
  let activeUpstreamRes: IncomingMessage | undefined
  let headerTimer: ReturnType<typeof setTimeout> | undefined
  let connectTimer: ReturnType<typeof setTimeout> | undefined
  let cleanupConnectListeners = () => {}
  let cleanupClientListeners = () => {}
  const clearHeaderTimer = () => {
    if (headerTimer !== undefined) {
      clearTimeout(headerTimer)
      headerTimer = undefined
    }
  }
  const clearConnectTimer = () => {
    if (connectTimer !== undefined) {
      clearTimeout(connectTimer)
      connectTimer = undefined
    }
    cleanupConnectListeners()
  }
  const abortClientResponse = () => {
    clearConnectTimer()
    clearHeaderTimer()
    cleanupClientListeners()
    if (!res.writableEnded && !res.destroyed) {
      res.destroy()
    }
  }
  const failWithTimeout = (message: string) => {
    if (clientAborted || timedOut || activeUpstreamRes !== undefined) return
    timedOut = true
    clearConnectTimer()
    clearHeaderTimer()
    cleanupClientListeners()
    if (bufferedBody === undefined) req.unpipe(upstream)
    upstream.destroy()
    if (!res.headersSent && !res.writableEnded && !res.destroyed) {
      res.writeHead(504, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'dsh-engine-timeout', message, retryable: true } }))
    } else {
      abortClientResponse()
    }
  }
  const upstream = httpRequest({
    protocol: targetUrl.protocol,
    hostname: targetUrl.hostname,
    port: targetUrl.port,
    method: req.method ?? 'GET',
    path: `${targetUrl.pathname}${targetUrl.search}`,
    headers,
  }, upstreamRes => {
    // Clear pre-response timers once response headers arrive so active SSE
    // streams and long-running DSH RPCs stay open for their full lifetime.
    clearConnectTimer()
    clearHeaderTimer()
    activeUpstreamRes = upstreamRes
    upstreamRes.on('error', () => {
      abortClientResponse()
    })
    upstreamRes.on('close', () => {
      if (!upstreamRes.complete) {
        abortClientResponse()
      }
    })
    if (clientAborted || timedOut || res.destroyed || res.writableEnded || clientSocket?.destroyed) {
      upstreamRes.destroy()
      return
    }
    onUpstreamResponse?.(upstreamRes)
    const responseHeaders: Record<string, string | string[] | undefined> = { ...upstreamRes.headers }
    if (targetUrl.pathname === ARKME_HARNESS_EMBED_PATH) {
      delete responseHeaders['x-frame-options']
      responseHeaders['content-security-policy'] = ensureSelfFrameAncestorsCsp(responseHeaders['content-security-policy'])
    }
    res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
    upstreamRes.pipe(res)
  })
  if (connectTimeoutMs > 0 && Number.isFinite(connectTimeoutMs)) {
    upstream.once('socket', sock => {
      if (!sock.connecting) return
      const onConnected = () => { clearConnectTimer() }
      cleanupConnectListeners = () => {
        sock.off('connect', onConnected)
        sock.off('close', onConnected)
        sock.off('error', onConnected)
      }
      sock.once('connect', onConnected)
      sock.once('close', onConnected)
      sock.once('error', onConnected)
      connectTimer = setTimeout(() => {
        connectTimer = undefined
        failWithTimeout('连接 DSH 引擎超时')
      }, connectTimeoutMs)
      connectTimer.unref?.()
    })
  }
  if (headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)) {
    headerTimer = setTimeout(() => {
      headerTimer = undefined
      failWithTimeout('DSH 引擎响应超时')
    }, headerTimeoutMs)
    headerTimer.unref?.()
  }
  const onClientClose = () => {
    if (res.writableFinished) return
    clientAborted = true
    clearConnectTimer()
    clearHeaderTimer()
    cleanupClientListeners()
    if (bufferedBody === undefined) req.unpipe(upstream)
    activeUpstreamRes?.destroy()
    if (!upstream.destroyed) upstream.destroy()
  }
  const onResponseFinish = () => {
    clearConnectTimer()
    clearHeaderTimer()
    cleanupClientListeners()
  }
  cleanupClientListeners = () => {
    res.off('close', onClientClose)
    res.off('finish', onResponseFinish)
    clientSocket?.off('close', onClientClose)
  }
  res.once('close', onClientClose)
  res.once('finish', onResponseFinish)
  clientSocket?.once('close', onClientClose)
  upstream.on('error', (error: NodeJS.ErrnoException) => {
    clearConnectTimer()
    clearHeaderTimer()
    if (clientAborted || timedOut) return
    if (!res.headersSent && !res.writableEnded && !res.destroyed) {
      if (onUpstreamError?.(error) === true) {
        cleanupClientListeners()
        return
      }
      cleanupClientListeners()
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'dsh-engine-unavailable', message: `DSH 引擎暂不可用：${error.message}`, retryable: true } }))
    } else {
      abortClientResponse()
    }
  })
  if (bufferedBody !== undefined) upstream.end(bufferedBody)
  else req.pipe(upstream)
}

/**
 * Pure WebSocket upgrade forwarding transport to the local DSH engine.
 * Callers handling untrusted upgrade requests MUST enforce `evaluateDesktopProxyRequestTrust`
 * with `requireOrigin: true` before calling this function because it rewrites Host/Origin and injects `cookieHeader`.
 */
export function proxyUpgradeRequest(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: DshEngineProxyTarget,
  handshakeTimeoutMs = PROXY_UPGRADE_TIMEOUT_MS,
): void {
  if (socket.destroyed || !socket.writable) return
  const targetUrl = resolveProxyTargetUrl(req.url, target.origin)
  if (!targetUrl) {
    writeUpgradeRejection(socket, 'HTTP/1.1 400 Bad Request')
    return
  }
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
  let settled = false
  let tornDown = false
  let activeUpstreamSocket: Duplex | undefined
  let upgradeTimer: ReturnType<typeof setTimeout> | undefined
  const clearUpgradeTimer = () => {
    if (upgradeTimer !== undefined) {
      clearTimeout(upgradeTimer)
      upgradeTimer = undefined
    }
  }
  const teardown = () => {
    if (tornDown) return
    tornDown = true
    settled = true
    clearUpgradeTimer()
    if (activeUpstreamSocket && !activeUpstreamSocket.destroyed) activeUpstreamSocket.destroy()
    if (!upstream.destroyed) upstream.destroy()
    if (!socket.destroyed) socket.destroy()
  }
  // Keep the downstream error listener attached even after 'close' so deferred
  // async stream errors during 504/non-101 teardown never go uncaught.
  const onSocketError = () => { teardown() }
  const onSocketClose = () => { teardown() }
  socket.on('error', onSocketError)
  socket.once('close', onSocketClose)
  if (handshakeTimeoutMs > 0 && Number.isFinite(handshakeTimeoutMs)) {
    upgradeTimer = setTimeout(() => {
      if (settled) return
      settled = true
      clearUpgradeTimer()
      if (!upstream.destroyed) upstream.destroy()
      if (!socket.destroyed && socket.writable) {
        socket.end('HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n', () => {
          teardown()
        })
      } else {
        teardown()
      }
    }, handshakeTimeoutMs)
    upgradeTimer.unref?.()
  }
  upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    clearUpgradeTimer()
    if (settled || socket.destroyed || !socket.writable) {
      upstreamSocket.destroy()
      upstream.destroy()
      return
    }
    settled = true
    activeUpstreamSocket = upstreamSocket
    upstreamSocket.once('error', teardown)
    upstreamSocket.once('close', teardown)
    const statusLine = `HTTP/1.1 ${String(upstreamRes.statusCode ?? 101)} ${upstreamRes.statusMessage ?? 'Switching Protocols'}\r\n`
    const headerLines = Object.entries(upstreamRes.headers)
      .flatMap(([key, value]) => value === undefined ? [] : Array.isArray(value) ? value.map(v => `${key}: ${v}`) : [`${key}: ${value}`])
      .join('\r\n')
    socket.write(`${statusLine}${headerLines}\r\n\r\n`)
    if (upstreamHead.byteLength > 0) socket.write(upstreamHead)
    if (head.byteLength > 0) upstreamSocket.write(head)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
  })
  upstream.on('response', upstreamRes => {
    clearUpgradeTimer()
    const statusCode = upstreamRes.statusCode ?? 502
    const statusMessage = upstreamRes.statusMessage || 'Bad Gateway'
    upstreamRes.on('error', () => undefined)
    upstreamRes.resume()
    upstreamRes.destroy()
    if (!upstream.destroyed) upstream.destroy()
    if (settled) return
    settled = true
    if (!socket.destroyed && socket.writable) {
      socket.end(`HTTP/1.1 ${String(statusCode)} ${statusMessage}\r\nConnection: close\r\n\r\n`, () => {
        teardown()
      })
    } else {
      teardown()
    }
  })
  upstream.on('error', () => {
    clearUpgradeTimer()
    teardown()
  })
  upstream.end()
}

function createArkmeCoreRuntime(params: {
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime
  environment: 'prod' | 'test'
  stateDirectory: string
  dshHome: string
  appVersion?: string
  keychainPrefix: string
  routePath: string
  boundPort: number
  allowNonLoopback: boolean
  allowedOrigins?: readonly string[]
  webMode: boolean
  webRealtimePauseIdleMs?: number
  boundSid?: string
  cookieSecret?: string | Buffer
  secureCookies: boolean
  screenshotEditor?: Buffer
  fetchImpl?: FetchLike
  sessionStore?: ArkmeSessionStore
  pendingSessionStore?: ArkmeSessionStore
  openLocalPath?: (path: string, signal: AbortSignal) => Promise<void>
  pickExportDirectory?: (signal: AbortSignal) => Promise<string | null>
  openExternalUrl?: (url: string) => void | Promise<void>
  createTimelineCache?: (directory: string) => TimelineCachePort
  legacyTeamCodexCleanup?: {
    enabled?: boolean
    codexHome?: string
    homeDir?: string
  }
  antigravityRemoteController?: AntigravityRemoteDispatchController
  initiallyDshConnected?: boolean
  queryPeerAntigravityRemoteStatus?: (
    expectedAccountScope: string,
    signal?: AbortSignal,
  ) => Promise<import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus | undefined>
}): ArkmeCoreRuntime {
  const {
    environment,
    stateDirectory,
    dshHome,
    appVersion,
    keychainPrefix,
    routePath,
    boundPort,
    allowNonLoopback,
    allowedOrigins,
    webMode,
    webRealtimePauseIdleMs,
    boundSid,
    cookieSecret,
    secureCookies,
    screenshotEditor,
    fetchImpl: providedFetchImpl,
  } = params

  const { fetchImpl, ownedPooledFetch } = createArkmeTransportFetch(providedFetchImpl)

  const stateStore = new ArkmeStateStore(stateDirectory)
  const localDatabase = new ArkmeLocalDatabase(stateDirectory, stateStore)

  let closed = false
  let stopChatRealtime: (() => void) | undefined
  let activeChatRealtimeUserId: number | undefined
  let webChatPausedForIdle = false
  let webChatPauseTimer: ReturnType<typeof setTimeout> | undefined
  let resetCloudRemoteConnection: () => void = () => undefined
  let realtimeEventsRef: ArkmeRealtimeEvents | undefined
  let serviceRef: ArkmeService | undefined

  const rawPauseIdleMs = webRealtimePauseIdleMs ?? DEFAULT_WEB_REALTIME_PAUSE_IDLE_MS
  const pauseIdleMs = Number.isFinite(rawPauseIdleMs)
    ? Math.max(0, Math.trunc(rawPauseIdleMs))
    : DEFAULT_WEB_REALTIME_PAUSE_IDLE_MS

  const clearWebChatPauseTimer = () => {
    if (webChatPauseTimer !== undefined) {
      clearTimeout(webChatPauseTimer)
      webChatPauseTimer = undefined
    }
  }

  const ensureWebChatRealtimeRunning = () => {
    if (closed || !webMode || activeChatRealtimeUserId === undefined || !serviceRef) return
    clearWebChatPauseTimer()
    webChatPausedForIdle = false
    if (!stopChatRealtime) {
      // Detach from any active HTTP AsyncLocalStorage so background polling/refresh loops
      // never inherit a finished request's cookies or closed ServerResponse.
      stopChatRealtime = runOutsideWebCookieContext(() => serviceRef!.startChatRealtime())
    }
  }

  const scheduleWebChatRealtimePause = () => {
    if (closed || !webMode || !stopChatRealtime) return
    if ((realtimeEventsRef?.clientCount() ?? 0) > 0) return
    clearWebChatPauseTimer()
    webChatPauseTimer = setTimeout(() => {
      webChatPauseTimer = undefined
      if (closed || !webMode) return
      if ((realtimeEventsRef?.clientCount() ?? 0) > 0) return
      webChatPausedForIdle = true
      if (stopChatRealtime) {
        stopChatRealtime()
        stopChatRealtime = undefined
      }
    }, pauseIdleMs)
    webChatPauseTimer.unref()
  }

  const syncWebSessionLifecycle = (session: ArkmeSessionCredentials | undefined) => {
    if (closed || !webMode) return
    if (session === undefined) {
      clearWebChatPauseTimer()
      webChatPausedForIdle = false
      if (stopChatRealtime) {
        stopChatRealtime()
        stopChatRealtime = undefined
      }
      activeChatRealtimeUserId = undefined
      resetCloudRemoteConnection()
      realtimeEventsRef?.disconnectAll(4001, 'Session ended')
      return
    }
    const accountChanged = activeChatRealtimeUserId !== session.userId
    if (activeChatRealtimeUserId !== undefined && accountChanged) {
      clearWebChatPauseTimer()
      webChatPausedForIdle = false
      if (stopChatRealtime) {
        stopChatRealtime()
        stopChatRealtime = undefined
      }
      resetCloudRemoteConnection()
      realtimeEventsRef?.disconnectAll(4002, 'Account switched')
    }
    activeChatRealtimeUserId = session.userId
    const hasWsClient = (realtimeEventsRef?.clientCount() ?? 0) > 0
    // Avoid bouncing an already idle-paused runtime back on during background HTTP token refreshes
    // when zero browser WS tabs are open; initial login or account switch still starts eagerly.
    if (hasWsClient || accountChanged || !webChatPausedForIdle) {
      ensureWebChatRealtimeRunning()
      if (!hasWsClient) {
        scheduleWebChatRealtimePause()
      }
    }
  }

  let sessionStore: ArkmeSessionStore
  let pendingSessionStore: ArkmeSessionStore
  let webSessionStore: ArkmeWebCookieSessionStore | undefined
  let webPendingStore: ArkmeWebCookieSessionStore | undefined

  if (webMode) {
    webSessionStore = new ArkmeWebCookieSessionStore({
      cookieName: `arkme_web_session_${environment}`,
      purpose: 'session',
      secret: cookieSecret!,
      ...(boundSid ? { boundSid } : {}),
      forceSecure: secureCookies,
      allowBackgroundSession: true,
      onSessionChanged: syncWebSessionLifecycle,
    })
    webPendingStore = new ArkmeWebCookieSessionStore({
      cookieName: `arkme_web_pending_${environment}`,
      purpose: 'pending-binding',
      secret: cookieSecret!,
      ...(boundSid ? { boundSid } : {}),
      forceSecure: secureCookies,
      allowBackgroundSession: false,
    })
    sessionStore = webSessionStore
    pendingSessionStore = webPendingStore
  } else {
    sessionStore = params.sessionStore ?? createArkmeSessionStore(`${keychainPrefix}.${environment}`)
    pendingSessionStore = params.pendingSessionStore ?? createArkmeSessionStore(`${keychainPrefix}.${environment}.pending-binding`)
  }

  const config = defaultCoreConfig(environment, stateDirectory, appVersion)
  const service = new ArkmeService(
    {
      ...config,
      runtimeCapabilities: () => projectProviderFeatureFlags({
        externalAiGrants: true,
        accountSessions: true,
        localRecorders: !webMode,
        teamService: true,
      }),
    },
    sessionStore,
    localDatabase,
    fetchImpl,
    pendingSessionStore,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    params.createTimelineCache,
  )
  if (!webMode) {
    service.attachLocalFileOpener(params.openLocalPath ?? createStandaloneLocalFileOpener())
    service.attachExportDirectoryPicker(
      params.pickExportDirectory ?? (signal => pickDshHostDirectory(EMPTY_DSH_SERVICE_CONTEXT, signal)),
    )
  }
  serviceRef = service

  const teamService = new TeamService(
    {
      invoke: async () => { throw new Error('DSH 引擎尚未启动，团队开放工具暂不可用') },
    } as unknown as import('./openapi-capability-gateway.js').HttpOpenApiCapabilityGateway,
    service,
    service.ownerReads,
  )
  service.attachTeamService(teamService)
  const legacyCodexCleanupEnabled = shouldRunLegacyTeamCodexCleanupOnStartup(
    process.env,
    params.legacyTeamCodexCleanup?.enabled,
  )
  if (!webMode && legacyCodexCleanupEnabled) {
    try {
      runLegacyTeamCodexCleanup({
        stateDirectory,
        ...(params.legacyTeamCodexCleanup?.codexHome !== undefined
          ? { codexHome: params.legacyTeamCodexCleanup.codexHome }
          : {}),
        ...(params.legacyTeamCodexCleanup?.homeDir !== undefined
          ? { homeDir: params.legacyTeamCodexCleanup.homeDir }
          : {}),
      })
    } catch {
      // Best-effort startup cleanup must never block desktop standalone startup.
    }
  }

  const hardwareOwners = webMode
    ? undefined
    : createArkmeLocalHardwareOwners({
      service,
      stateDirectory,
      environment,
      audioBaseUrl: config.audioBaseUrl,
      ...(config.deviceBaseUrl === undefined ? {} : { deviceBaseUrl: config.deviceBaseUrl }),
    })
  const localRecorder = hardwareOwners?.localRecorder
  const localCase = hardwareOwners?.localCase
  const stopRecorderScope = hardwareOwners?.unsubscribe ?? (() => undefined)
  const startupAbort = new AbortController()
  const runtimeStartedAtMillis = Date.now()
  let bootstrapEpoch = 0
  let bootstrapPrewarm: {
    readonly epoch: number
    readonly createdAtMillis: number
    readonly promise: Promise<DesktopStandaloneBootstrapPayload>
    consumed: boolean
  } | undefined
  let lastBootstrapScopeKey: string | undefined
  const currentBootstrapScopeKey = (): string | undefined => {
    if (!service.accountScope.ready()) return undefined
    const userId = service.accountScope.readyAccountUserId()
    return userId === undefined ? 'guest' : `account:${userId}`
  }
  const stopBootstrapScope = webMode ? () => undefined : service.accountScope.subscribe(() => {
    const next = currentBootstrapScopeKey()
    if (next === undefined) {
      if (lastBootstrapScopeKey !== undefined) {
        lastBootstrapScopeKey = '__unready__'
        bootstrapEpoch += 1
        bootstrapPrewarm = undefined
      }
      return
    }
    if (lastBootstrapScopeKey === undefined) {
      // Initial startup attestation establishes the first account scope; keep boot prewarm alive.
      lastBootstrapScopeKey = next
      return
    }
    if (lastBootstrapScopeKey !== next) {
      lastBootstrapScopeKey = next
      bootstrapEpoch += 1
      bootstrapPrewarm = undefined
    }
  })
  const buildDesktopBootstrap = async (
    epochAtStart: number,
    prewarmed: boolean,
    signal?: AbortSignal,
  ): Promise<DesktopStandaloneBootstrapPayload> => {
    const started = performance.now()
    signal?.throwIfAborted()
    const rawAuth = await service.authStatus()
    signal?.throwIfAborted()
    const auth: ArkmeAuthSnapshot = { ...rawAuth, providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
    const configSnapshot = service.clientConfig()
    if (auth.status !== 'authenticated' || auth.userId === undefined || epochAtStart !== bootstrapEpoch) {
      return {
        schemaVersion: 1,
        providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
        auth,
        config: configSnapshot,
        timings: {
          coreStartedAtMillis: runtimeStartedAtMillis,
          prewarmed,
          buildMs: Math.max(0, Math.round(performance.now() - started)),
        },
      }
    }
    const directory = await service.listSources('root', {
      limit: 50,
      localFirst: true,
      cacheOnly: true,
      ...(signal ? { signal } : {}),
    }).catch(() => undefined)
    signal?.throwIfAborted()
    const hasDirectory = directory !== undefined && directory.projection !== undefined
    let avatars: Record<string, ArkmeImagePayload> | undefined
    if (hasDirectory && epochAtStart === bootstrapEpoch) {
      const topRefs = collectFirstScreenAvatarRefs(directory)
      if (topRefs.length > 0) {
        const batch = await service.readCachedImages(topRefs, {
          thumbnail: true,
          maxBytes: DESKTOP_BOOTSTRAP_AVATAR_BUDGET_BYTES,
          ...(signal ? { signal } : {}),
        }).catch(() => [])
        signal?.throwIfAborted()
        const resolved: Record<string, ArkmeImagePayload> = {}
        for (let index = 0; index < topRefs.length; index += 1) {
          const item = batch[index]
          if (item === undefined || item === null) continue
          resolved[topRefs[index]!] = {
            mediaType: item.mediaType,
            bytes: item.bytes,
            dataBase64: Buffer.from(item.data).toString('base64'),
          }
        }
        if (Object.keys(resolved).length > 0) avatars = resolved
      }
    }
    let teamAvatars: Record<string, ArkmeImagePayload> | undefined
    if (epochAtStart === bootstrapEpoch) {
      const cachedTeamAvatars = await service.readCachedTeamBootstrapAvatars(
        signal,
        DESKTOP_BOOTSTRAP_TEAM_AVATAR_BUDGET_BYTES,
      ).catch(() => ({}))
      signal?.throwIfAborted()
      if (Object.keys(cachedTeamAvatars).length > 0) teamAvatars = cachedTeamAvatars
    }
    // Final session ownership check before returning cached account data.
    const verified = await service.authStatus().catch(() => undefined)
    if (verified?.status !== 'authenticated' || verified.userId !== auth.userId || epochAtStart !== bootstrapEpoch) {
      return {
        schemaVersion: 1,
        providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
        auth: verified ? { ...verified, providerInstanceId: ARKME_RUNTIME_INSTANCE_ID } : auth,
        config: configSnapshot,
        timings: {
          coreStartedAtMillis: runtimeStartedAtMillis,
          prewarmed,
          buildMs: Math.max(0, Math.round(performance.now() - started)),
        },
      }
    }
    return {
      schemaVersion: 1,
      providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
      auth,
      config: configSnapshot,
      ...(hasDirectory ? { directory: { ...directory, providerInstanceId: ARKME_RUNTIME_INSTANCE_ID } } : {}),
      ...(avatars === undefined ? {} : { avatars }),
      ...(teamAvatars === undefined ? {} : { teamAvatars }),
      timings: {
        coreStartedAtMillis: runtimeStartedAtMillis,
        prewarmed,
        buildMs: Math.max(0, Math.round(performance.now() - started)),
      },
    }
  }
  const readDesktopBootstrap = async (signal?: AbortSignal): Promise<DesktopStandaloneBootstrapPayload> => {
    signal?.throwIfAborted()
    const candidate = bootstrapPrewarm
    if (candidate !== undefined
      && !candidate.consumed
      && candidate.epoch === bootstrapEpoch
      && Date.now() - candidate.createdAtMillis <= DESKTOP_BOOTSTRAP_PREWARM_TTL_MS) {
      candidate.consumed = true
      bootstrapPrewarm = undefined
      try {
        const payload = await candidate.promise
        const currentUserId = service.accountScope.readyAccountUserId()
        const scopeMatches = payload.auth.status === 'authenticated'
          ? service.accountScope.ready() && currentUserId === payload.auth.userId
          : currentUserId === undefined
        if (candidate.epoch === bootstrapEpoch && scopeMatches) return payload
      } catch (error) {
        if (signal?.aborted || startupAbort.signal.aborted) throw error
      }
    }
    return await buildDesktopBootstrap(bootstrapEpoch, false, signal)
  }
  let startupScavengeTask: Promise<void> | undefined
  if (!webMode) {
    const initialEpoch = bootstrapEpoch
    const prewarmPromise = buildDesktopBootstrap(initialEpoch, true, startupAbort.signal)
    // Prevent unhandled rejection if aborted during early shutdown.
    void prewarmPromise.catch(() => undefined)
    bootstrapPrewarm = {
      epoch: initialEpoch,
      createdAtMillis: Date.now(),
      promise: prewarmPromise,
      consumed: false,
    }
    stopChatRealtime = service.startChatRealtime()
    void service.resumeRecordingPresence().catch(() => undefined)
    void runArkmeRecordingImportRecovery({
      stateStore,
      stateDirectory,
      service,
      signal: startupAbort.signal,
      isAborted: () => closed || startupAbort.signal.aborted,
      onScavengePromise: task => { startupScavengeTask = task },
    }).catch(() => undefined)
  }

  const migrationManager = new AppMigrationManager({
    enabled: false,
    currentVersion: appVersion ?? '',
    platform: process.platform,
    architecture: process.arch,
    stateDirectory: migrationStateRoot(dshHome, environment),
    serviceOrigin: config.authBaseUrl,
    artifactOrigin: 'https://d.jiwo.cc',
  })

  const desktopComputerName = process.env.ARKME_DESKTOP_COMPUTER_NAME?.trim()
  const standaloneProfileRef = webMode
    ? `web-${boundSid ?? 'session'}`
    : (process.env.ARKME_DSH_RUNTIME_SCOPE_REF?.trim() || process.env.DSH_PROFILE?.trim() || 'standalone')
  const standaloneControllerRef = `ctrl_${createHash('sha256').update(`dsh-remote-standalone-controller-v1\n${stateDirectory}\n${standaloneProfileRef}`).digest('base64url')}`
  let lastCloudRemoteSession: import('./keychain-store.js').ArkmeSessionCredentials | undefined
  const cloudRemoteRealtime = new ArkmeRemoteRealtimeTransport(async input => {
    await service.accountScope.start()
    const session = await service.accountScope.scopedSession()
    if (session === undefined) throw new Error('Arkme session is unavailable')
    lastCloudRemoteSession = session
    return await createDefaultDshRemoteSocket({
      realtimeBaseUrl: config.dshRemoteRealtimeBaseUrl ?? (environment === 'prod' ? 'https://realtime.jotmo.cc' : 'https://jotmo-realtime.senguo.me'),
      accessToken: session.accessToken,
      signal: input.signal,
    })
  }, 10_000, {
    refreshAccessToken: async ({ signal }) => {
      const previous = lastCloudRemoteSession
      if (previous === undefined) return false
      const refreshed = await service.refreshRealtimeAccessSession(previous, signal)
      const current = await service.accountScope.scopedSession()
      return current !== undefined
        && current.userId === previous.userId
        && current.refreshToken === previous.refreshToken
        && refreshed.accessToken !== previous.accessToken
    },
  })

  let cloudRemoteConnected = false
  let cloudRemoteAccountUserId: number | undefined
  let cloudRemoteConnectPromise: Promise<void> | undefined
  let cloudRemoteConnectAbort: AbortController | undefined
  const resetCloudRemote = () => {
    cloudRemoteConnected = false
    cloudRemoteAccountUserId = undefined
    cloudRemoteConnectPromise = undefined
    cloudRemoteConnectAbort?.abort()
    cloudRemoteConnectAbort = undefined
    cloudAccountSessions.close()
    void cloudRemoteRealtime.disconnect().catch(() => undefined)
  }
  resetCloudRemoteConnection = resetCloudRemote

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
      resetCloudRemote()
    }
    if (cloudRemoteConnected && cloudRemoteAccountUserId === session.userId) {
      await cloudRemoteRealtime.whenConnected(signal)
      return
    }
    if (cloudRemoteConnectPromise === undefined) {
      const controller = new AbortController()
      cloudRemoteConnectAbort = controller
      const targetUserId = session.userId
      const task = runOutsideWebCookieContext(() => cloudRemoteRealtime.connect({
        profileRef: standaloneProfileRef,
        clientRef: standaloneControllerRef,
        signal: controller.signal,
      })).then(() => {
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
      ...(desktopComputerName && !webMode ? { displayName: desktopComputerName } : {}),
      hostGeneration: 0,
      capabilities: [],
      revision: 0,
    }),
    transport: cloudRemoteRealtime,
    connected: signal => ensureCloudRemoteConnected(AbortSignal.any([signal, AbortSignal.timeout(30_000)])),
    cloudHistoryValidators: {
      validateSurfaceMetadata: event => { validateSurfaceMetadata(event as never) },
      validateSessionEventData: (event, subject) => { validateSessionEventData(event as never, subject) },
    },
  })
  const stopRemoteAccountScope = service.accountScope.subscribe(() => {
    resetCloudRemote()
  })

  const cloudMarketClient = new ArkmeCloudMarketClient(
    async <T>(
      path: string,
      body: Record<string, unknown>,
      signal?: AbortSignal,
      options?: { expectedUserId?: number },
    ) => await service.extensionPost<T>(path, body, signal, options),
    fetchImpl as typeof fetch,
  )
  configurePersistentArkmeTrustedSigningKeys(
    resolveExtensionTrustedSigningKeys(environment, ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS),
  )
  let ownedStandaloneMiniAppRuntime: ArkmeDesktopMiniAppRuntime | undefined
  let stopMiniAppAccountScope: (() => void) | undefined
  const getStandaloneMiniAppRuntime = (): ArkmeDesktopMiniAppRuntime | undefined => {
    if (webMode) return undefined
    if (params.miniAppDesktopRuntime) return params.miniAppDesktopRuntime
    if (ownedStandaloneMiniAppRuntime === undefined) {
      const handle = createArkmeDesktopMiniAppRuntime({
        service,
        sessionStore,
        webPort: boundPort,
        environment,
        stateDirectory,
        cacheOwner: 'standalone-core',
        trustedSigningKeysInput: ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
        ...(params.openExternalUrl === undefined ? {} : { openExternalUrl: params.openExternalUrl }),
        fetchImpl: fetchImpl as typeof fetch,
        getLocalHardwareOwners: () => ({
          ...(localCase ? { localCase } : {}),
          ...(localRecorder ? { localRecorder } : {}),
        }),
      })
      ownedStandaloneMiniAppRuntime = handle.runtime
      stopMiniAppAccountScope = handle.unsubscribe
    }
    return ownedStandaloneMiniAppRuntime
  }

  const ownedAntigravityRemoteController = webMode || params.antigravityRemoteController !== undefined
    ? undefined
    : createArkmeAntigravityRemoteController({
      environment,
      stateDirectory,
      teamBaseUrl: config.teamBaseUrl ?? (environment === 'prod' ? 'https://team.jotmo.cc' : 'https://jotmo-team.senguo.me'),
      allowNonLoopback,
      initiallyYieldedToPeer: params.initiallyDshConnected === true,
      fetchImpl: fetchImpl as typeof fetch,
      sessionStore,
      service,
    })
  const antigravityRemoteController = webMode
    ? undefined
    : (params.antigravityRemoteController ?? ownedAntigravityRemoteController)
  if (antigravityRemoteController && params.queryPeerAntigravityRemoteStatus) {
    antigravityRemoteController.setPeerStatusQuery(params.queryPeerAntigravityRemoteStatus)
  }
  if (antigravityRemoteController && params.initiallyDshConnected === true) {
    antigravityRemoteController.setYieldedToPeer(true)
  }
  const stopAntigravityRemoteScope = antigravityRemoteController
    ? service.accountScope.subscribe(() => {
      void antigravityRemoteController.reconcileActiveAccount().catch(() => undefined)
    })
    : () => undefined
  if (antigravityRemoteController && params.initiallyDshConnected !== true) {
    void antigravityRemoteController.reconcileActiveAccount().catch(() => undefined)
  }

  const hostApiHandler = createArkmeHostApi(service, {
    ...(!webMode ? { miniAppDesktopRuntime: getStandaloneMiniAppRuntime } : {}),
    cloudMarketClient: () => cloudMarketClient,
    ...(localRecorder ? { localRecorder } : {}),
    ...(localCase ? { localCase } : {}),
    ...(antigravityRemoteController ? { antigravityRemoteController } : {}),
    expectedPort: boundPort,
    allowNonLoopback,
    ...(allowedOrigins ? { allowedOrigins } : {}),
    migrationManager,
    accountSessions: () => cloudAccountSessions,
    remoteUnavailableReason: () => webMode ? 'Web 端仅支持连接已在线的远端电脑 DSH' : '本机 DSH 引擎尚未启动或暂不可用',
    teamService,
    ...(!webMode ? { openDocsExternalUrl: params.openExternalUrl ?? launchSystemBrowserUrl } : {}),
  })
  const richMediaOptions = {
    expectedPort: boundPort,
    allowNonLoopback,
    ...(allowedOrigins ? { allowedOrigins } : {}),
    temporaryDirectory: join(stateDirectory, 'uploads'),
    maxUploadBytes: 500 * 1024 * 1024,
    requestTimeoutMs: config.requestTimeoutMs,
  }
  const realtimeEvents = new ArkmeRealtimeEvents(service, {
    expectedPort: boundPort,
    allowNonLoopback,
    ...(allowedOrigins ? { allowedOrigins } : {}),
    ...(webSessionStore
      ? {
        authorizeUpgrade: async () => (await webSessionStore.read()) !== undefined,
        onClientsChanged: (count: number) => {
          if (count > 0) {
            ensureWebChatRealtimeRunning()
          } else {
            scheduleWebChatRealtimePause()
          }
        },
      }
      : {}),
  })
  realtimeEventsRef = realtimeEvents
  const dictationSocket = webMode ? undefined : new RealtimeDictationSocket(service.realtimeDictationOwner, boundPort)

  const routes: RegisteredRoute[] = [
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
    { kind: 'exact', path: `${routePath}/media`, handler: createArkmeMediaHandler(service, richMediaOptions) },
    { kind: 'exact', path: `${routePath}/voiceprint/enroll`, handler: createArkmeVoiceprintEnrollmentHandler(service, { expectedPort: boundPort, allowNonLoopback, ...(allowedOrigins ? { allowedOrigins } : {}) }) },
    { kind: 'exact', path: `${routePath}/extension-icon`, handler: createArkmeExtensionIconReadHandler({ expectedPort: boundPort, allowNonLoopback, ...(allowedOrigins ? { allowedOrigins } : {}), manager: () => cloudMarketClient }) },
    { kind: 'exact', path: `${routePath}/extension-preview`, handler: createArkmeExtensionPreviewReadHandler({ expectedPort: boundPort, allowNonLoopback, ...(allowedOrigins ? { allowedOrigins } : {}), manager: () => cloudMarketClient }) },
    ...(!webMode
      ? [{
        kind: 'exact' as const,
        path: `${routePath}/docs-sso/complete`,
        handler: createArkmeDocsSsoCompleteHandler(service, { expectedPort: boundPort, allowNonLoopback }),
      }]
      : []),
  ]
  let activeRecordingUploadRequests = 0
  if (localRecorder) {
    const rawRecordingImportHandler = createArkmeRecordingImportHandler(service, { expectedPort: boundPort, allowNonLoopback: false, temporaryDirectory: join(stateDirectory, 'recording-imports') })
    const trackedRecordingImportHandler: HttpHandler = async (req, res) => {
      activeRecordingUploadRequests += 1
      try {
        await rawRecordingImportHandler(req, res)
      } finally {
        activeRecordingUploadRequests = Math.max(0, activeRecordingUploadRequests - 1)
      }
    }
    routes.push(
      { kind: 'exact', path: `${routePath}/recording/local-audio`, handler: createLocalRecorderMediaHandler(localRecorder, boundPort) },
      { kind: 'exact', path: `${routePath}/recording/import`, handler: trackedRecordingImportHandler },
    )
  }
  if (screenshotEditor) {
    for (const route of createScreenshotEditorRoutes(screenshotEditor)) {
      routes.push({ kind: route.kind, path: route.path, handler: route.handler })
    }
  }

  const upgrades = new Map<string, UpgradeHandler>()
  upgrades.set(`${routePath}/events`, realtimeEvents.handler)
  if (dictationSocket) {
    upgrades.set(`${routePath}/dictation`, dictationSocket.handler)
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

  const close = async (cleanupStateDir = false): Promise<void> => {
    if (closed) return
    closed = true
    clearWebChatPauseTimer()
    startupAbort.abort()
    if (stopChatRealtime) {
      stopChatRealtime()
      stopChatRealtime = undefined
    }
    activeChatRealtimeUserId = undefined
    webSessionStore?.clearBackgroundSession()
    stopRecorderScope()
    stopAntigravityRemoteScope()
    ownedAntigravityRemoteController?.dispose()
    stopBootstrapScope()
    stopRemoteAccountScope()
    stopCloudRemoteDisconnect()
    resetCloudRemote()
    realtimeEvents.close()
    dictationSocket?.close()
    migrationManager.dispose()
    stopMiniAppAccountScope?.()
    if (ownedStandaloneMiniAppRuntime) await ownedStandaloneMiniAppRuntime.close().catch(() => undefined)
    if (localRecorder) await localRecorder.dispose().catch(() => undefined)
    if (localCase) await localCase.close().catch(() => undefined)
    await service.activityLedger.persistPending()
    service.dispose()
    ownedPooledFetch?.dispose()
    localDatabase.close()
    if (startupScavengeTask) await startupScavengeTask
    await stateStore.close().catch(() => undefined)
    if (cleanupStateDir && webMode) {
      try { rmSync(stateDirectory, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  return {
    service,
    realtimeEvents,
    cloudAccountSessions,
    ...(webSessionStore ? { webSessionStore } : {}),
    ...(webPendingStore ? { webPendingStore } : {}),
    hasAuthenticatedSession() {
      return webSessionStore ? webSessionStore.hasBackgroundSession() : true
    },
    reconcileWebRequest() {
      return webSessionStore?.reconcileWithCurrentRequest()
    },
    matchRoute,
    matchUpgrade(pathname: string) {
      return upgrades.get(pathname)
    },
    hasLocalMiniAppSession(sessionId: string) {
      return (params.miniAppDesktopRuntime?.hasSession(sessionId) ?? false)
        || (ownedStandaloneMiniAppRuntime?.hasSession(sessionId) ?? false)
    },
    hasLocalLatestMiniAppSession() {
      return (params.miniAppDesktopRuntime?.getLatestSession() ?? null) !== null
        || (ownedStandaloneMiniAppRuntime?.getLatestSession() ?? null) !== null
    },
    isChatRealtimeRunning() {
      return stopChatRealtime !== undefined
    },
    ...(webMode ? {} : {
      readDesktopBootstrap,
      setDshEngineConnected(connected: boolean) {
        antigravityRemoteController?.setYieldedToPeer(connected)
      },
    }),
    busyStatus(): StandaloneCoreBusyStatus {
      const reasons: StandaloneCoreBusyReason[] = []
      if (localRecorder?.hasActiveWork()) reasons.push('recording-sync')
      if (localCase?.hasActiveWork()) reasons.push('device-firmware-upgrade')
      if (activeRecordingUploadRequests > 0 || service.hasActiveRecordingImports()) reasons.push('recording-import')
      if (dictationSocket?.hasActiveSessions()) reasons.push('realtime-dictation')
      return { busy: reasons.length > 0, reasons }
    },
    close,
  }
}

export async function startArkmeStandaloneCore(options: StandaloneCoreOptions = {}): Promise<StandaloneCoreHandle> {
  const webMode = options.webMode === true
  if (webMode && options.miniAppDesktopRuntime) throw new Error('Desktop MiniApp owner cannot be shared across Web sessions')
  const allowNonLoopback = options.allowNonLoopback ?? webMode
  const allowedOrigins = options.allowedOrigins
  const compressAssets = options.compressAssets ?? webMode
  const secureCookies = options.secureCookies === true
  const environment = options.environment ?? (process.env.ARKME_CORE_ENV === 'test' ? 'test' : 'prod')
  const host = options.host ?? '127.0.0.1'
  const dshHome = options.dshHome ?? (process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
  const stateDirectory = options.stateDirectory ?? (process.env.ARKME_STATE_DIR?.trim() || join(dshHome, webMode ? 'arkme-web' : 'arkme-self', environment))
  const appVersion = options.appVersion ?? process.env.ARKME_APP_VERSION
  const hostPolicy = resolveHostPolicy()
  const keychainPrefix = hostPolicy.credentialServicePrefix ?? 'com.senqisi.dsh-arkme'
  const routePath = '/arkme-self/api'
  const controlToken = options.controlToken ?? (process.env.ARKME_CORE_CONTROL_TOKEN?.trim() || `core-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  const { ownedPooledFetch: sharedPooledFetch } = createArkmeTransportFetch(options.fetchImpl, options.createPooledFetch)
  const runtimeFetchImpl: FetchLike | undefined = options.fetchImpl ?? sharedPooledFetch
  const transportMode: 'pooled' | 'injected' | 'global' = options.fetchImpl !== undefined
    ? 'injected'
    : sharedPooledFetch !== undefined
      ? 'pooled'
      : 'global'
  console.info('dsh-arkme: standalone_core_transport', {
    environment,
    webMode,
    transport: transportMode,
    pooled: isArkmePooledFetch(runtimeFetchImpl),
    envProxyEnabled: process.env.NODE_USE_ENV_PROXY === '1',
  })
  const cookieSecret = webMode
    ? (options.cookieSecret ?? (process.env.ARKME_WEB_COOKIE_SECRET?.trim() || randomBytes(32)))
    : undefined
  const webSidCookieName = `arkme_web_sid_${environment}`
  const maxWebSessions = Math.max(1, Math.trunc(options.maxWebSessions ?? DEFAULT_MAX_WEB_SESSIONS))
  const webSessionIdleTimeoutMs = Math.max(10_000, Math.trunc(options.webSessionIdleTimeoutMs ?? DEFAULT_WEB_SESSION_IDLE_MS))
  let dshTarget: DshEngineProxyTarget | undefined = webMode ? undefined : options.initialDshTarget
  let standaloneLatestSupersededByDsh = false

  const startedAtMillis = Date.now()
  let server: Server | undefined
  let boundPort = 0
  let shuttingDown = false
  let activeDesktopHandlers = 0
  const desktopDrainWaiters = new Set<() => void>()

  const respondShuttingDown = (res: ServerResponse): void => {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    res.writeHead(503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    })
    res.end(JSON.stringify({
      ok: false,
      error: { code: 'standalone-core-shutting-down', message: '本地核心服务正在更新，请稍候', retryable: true },
    }))
  }

  const runTrackedDesktopHandler = async <T>(fn: () => Promise<T>): Promise<T> => {
    activeDesktopHandlers += 1
    try {
      return await fn()
    } finally {
      activeDesktopHandlers = Math.max(0, activeDesktopHandlers - 1)
      if (activeDesktopHandlers === 0) {
        for (const notify of desktopDrainWaiters) notify()
        desktopDrainWaiters.clear()
      }
    }
  }

  const trackProxiedDesktopResponse = (req: IncomingMessage, res: ServerResponse): (() => void) => {
    const clientSocket = req.socket ?? undefined
    if (res.writableEnded || res.destroyed || clientSocket?.destroyed) return () => {}
    activeDesktopHandlers += 1
    let settled = false
    const release = () => {
      if (settled) return
      settled = true
      res.off('finish', release)
      res.off('close', release)
      clientSocket?.off('close', release)
      activeDesktopHandlers = Math.max(0, activeDesktopHandlers - 1)
      if (activeDesktopHandlers === 0) {
        for (const notify of desktopDrainWaiters) notify()
        desktopDrainWaiters.clear()
      }
    }
    res.once('finish', release)
    res.once('close', release)
    clientSocket?.once('close', release)
    return release
  }

  const waitForDesktopHandlersToDrain = (timeoutMs = 1_500): Promise<boolean> => {
    if (activeDesktopHandlers === 0) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      let settled = false
      const finish = (drained: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        desktopDrainWaiters.delete(onDrained)
        resolve(drained)
      }
      const onDrained = () => { finish(true) }
      const timer = setTimeout(() => { finish(activeDesktopHandlers === 0) }, Math.max(1, timeoutMs))
      desktopDrainWaiters.add(onDrained)
    })
  }

  const shellJsRaw = options.assetDirectory
    ? readOptionalFileFromDir(options.assetDirectory, 'standalone-shell.js')
    : (readOptionalAsset('./standalone-shell.js') ?? readOptionalAsset('../lib/standalone-shell.js'))
  const shellCssRaw = options.assetDirectory
    ? (readOptionalFileFromDir(options.assetDirectory, 'standalone-shell.css')
      ?? readOptionalFileFromDir(options.assetDirectory, 'style.css'))
    : (readOptionalAsset('./standalone-shell.css')
      ?? readOptionalAsset('./style.css')
      ?? readOptionalAsset('../lib/standalone-shell.css')
      ?? readOptionalAsset('../lib/style.css'))
  const shellJsAsset = prepareStaticAsset(shellJsRaw, 'application/javascript; charset=utf-8')
  const shellCssAsset = prepareStaticAsset(shellCssRaw, 'text/css; charset=utf-8')
  const shellChunkAssets = createStandaloneChunkCatalog(options.assetDirectory)
  const desktopPreloadChunks = webMode ? [] : resolveDesktopPreloadChunks(shellChunkAssets.names())
  const screenshotEditor = readOptionalAsset('./screenshot-editor.js') ?? readOptionalAsset('../lib/screenshot-editor.js')
  const htmlBytes = Buffer.from(renderStandaloneShellHtml(shellCssAsset !== undefined, webMode, desktopPreloadChunks), 'utf8')
  const statelessWebRoutes: RegisteredRoute[] = webMode
    ? [
      { kind: 'prefix', path: `${routePath}/game`, handler: createGameAssetHandler(`${routePath}/game`) },
      { kind: 'prefix', path: `${routePath}/call`, handler: createOutgoingCallAssetHandler({ routePrefix: `${routePath}/call` }) },
      ...(screenshotEditor
        ? createScreenshotEditorRoutes(screenshotEditor).map(route => ({
          kind: route.kind,
          path: route.path,
          handler: route.handler,
        }))
        : []),
    ]
    : []
  const matchStatelessWebRoute = (pathname: string): HttpHandler | undefined => {
    for (const route of statelessWebRoutes) {
      if (route.kind === 'exact' && route.path === pathname) return route.handler
      if (route.kind === 'prefix' && (pathname === route.path || pathname.startsWith(`${route.path}/`))) {
        return route.handler
      }
    }
    return undefined
  }
  const statefulWebApiMethods = new Map<string, ReadonlySet<string>>([
    [routePath, new Set(['POST'])],
    [`${routePath}/upload`, new Set(['POST'])],
    [`${routePath}/self-role-avatar`, new Set(['POST'])],
    [`${routePath}/team/history/export`, new Set(['GET', 'HEAD'])],
    [`${routePath}/team/media`, new Set(['GET', 'HEAD'])],
    [`${routePath}/files/stage`, new Set(['POST'])],
    [`${routePath}/files/long-article-stage`, new Set(['POST'])],
    [`${routePath}/files/local`, new Set(['GET', 'HEAD'])],
    [`${routePath}/media`, new Set(['GET', 'HEAD'])],
    [`${routePath}/voiceprint/enroll`, new Set(['POST'])],
    [`${routePath}/extension-icon`, new Set(['GET', 'HEAD'])],
    [`${routePath}/extension-preview`, new Set(['GET', 'HEAD'])],
  ])

  let desktopRuntime: ArkmeCoreRuntime | undefined
  let desktopProxyTrust: ((req: IncomingMessage, callOptions?: { requireOrigin?: boolean }) => DesktopProxyTrustResult) | undefined
  interface WebSessionEntry {
    readonly sid: string
    readonly runtime: ArkmeCoreRuntime
    lastActiveAt: number
    inFlightRequests: number
  }
  const webRuntimes = new Map<string, WebSessionEntry>()
  const webSessionCookieName = `arkme_web_session_${environment}`
  const maxAnonymousWebSessions = Math.min(maxWebSessions, Math.max(2, Math.floor(maxWebSessions / 2)))
  const anonymousWebIdleTimeoutMs = Math.min(webSessionIdleTimeoutMs, 2 * 60_000)

  const isEntryAuthenticated = (entry: WebSessionEntry): boolean => (
    entry.runtime.hasAuthenticatedSession() || entry.runtime.realtimeEvents.clientCount() > 0
  )

  const evictIdleWebRuntimes = (nowMillis = Date.now()): void => {
    for (const [sid, entry] of webRuntimes) {
      if (entry.inFlightRequests > 0 || entry.runtime.realtimeEvents.clientCount() > 0) continue
      const ttl = entry.runtime.hasAuthenticatedSession() ? webSessionIdleTimeoutMs : anonymousWebIdleTimeoutMs
      if (nowMillis - entry.lastActiveAt > ttl) {
        webRuntimes.delete(sid)
        void entry.runtime.close(true).catch(() => undefined)
      }
    }
  }

  const evictOneEligibleWebRuntime = (allowEvictingIdleAuthenticated: boolean): boolean => {
    let anonCandidate: WebSessionEntry | undefined
    let authCandidate: WebSessionEntry | undefined
    for (const entry of webRuntimes.values()) {
      if (entry.inFlightRequests > 0 || entry.runtime.realtimeEvents.clientCount() > 0) continue
      if (!entry.runtime.hasAuthenticatedSession()) {
        if (!anonCandidate || entry.lastActiveAt < anonCandidate.lastActiveAt) anonCandidate = entry
      } else if (allowEvictingIdleAuthenticated) {
        if (!authCandidate || entry.lastActiveAt < authCandidate.lastActiveAt) authCandidate = entry
      }
    }
    const victim = anonCandidate ?? authCandidate
    if (!victim) return false
    webRuntimes.delete(victim.sid)
    void victim.runtime.close(true).catch(() => undefined)
    return true
  }

  const getOrCreateWebEntry = (sid: string, callerAuthenticated: boolean): WebSessionEntry | undefined => {
    const existing = webRuntimes.get(sid)
    if (existing) {
      existing.lastActiveAt = Date.now()
      return existing
    }
    evictIdleWebRuntimes(Date.now())
    if (!callerAuthenticated) {
      let anonymousCount = 0
      for (const entry of webRuntimes.values()) {
        if (!isEntryAuthenticated(entry)) anonymousCount += 1
      }
      if (anonymousCount >= maxAnonymousWebSessions || webRuntimes.size >= maxWebSessions) {
        // Anonymous callers may only reclaim idle anonymous runtimes; never evict authenticated users.
        if (!evictOneEligibleWebRuntime(false)) return undefined
      }
    } else if (webRuntimes.size >= maxWebSessions) {
      if (!evictOneEligibleWebRuntime(true)) return undefined
    }
    const runtime = createArkmeCoreRuntime({
      environment,
      stateDirectory: join(stateDirectory, 'sessions', sid),
      dshHome,
      ...(appVersion ? { appVersion } : {}),
      keychainPrefix,
      routePath,
      boundPort,
      allowNonLoopback,
      ...(allowedOrigins ? { allowedOrigins } : {}),
      webMode: true,
      ...(options.webRealtimePauseIdleMs !== undefined ? { webRealtimePauseIdleMs: options.webRealtimePauseIdleMs } : {}),
      boundSid: sid,
      cookieSecret: cookieSecret!,
      secureCookies,
      ...(screenshotEditor ? { screenshotEditor } : {}),
      ...(runtimeFetchImpl === undefined ? {} : { fetchImpl: runtimeFetchImpl }),
    })
    const entry: WebSessionEntry = { sid, runtime, lastActiveAt: Date.now(), inFlightRequests: 0 }
    webRuntimes.set(sid, entry)
    return entry
  }

  const readVerifiedWebSid = (req: IncomingMessage): { sid?: string; cookies: Map<string, string> } => {
    const cookieHeader = Array.isArray(req.headers.cookie) ? req.headers.cookie.join('; ') : req.headers.cookie
    const cookies = parseCookieHeader(cookieHeader)
    const sid = verifySignedWebSessionId(cookies.get(webSidCookieName), cookieSecret!)
    return { ...(sid ? { sid } : {}), cookies }
  }

  const resolveOrMintWebSid = (req: IncomingMessage, res?: ServerResponse): string | undefined => {
    const { sid: existingSid } = readVerifiedWebSid(req)
    if (existingSid) return existingSid
    if (!res) return undefined
    const minted = createSignedWebSessionId(cookieSecret!)
    appendSetCookie(res, formatHttpOnlyCookie(webSidCookieName, minted.signedValue, {
      maxAgeSeconds: WEB_SID_MAX_AGE_SECONDS,
      secure: isRequestSecure(req, secureCookies),
    }))
    return minted.sid
  }

  const parseRequestUrl = (rawUrl: string | undefined): URL => {
    const safeRaw = (rawUrl ?? '/').replace(/^\/+/, '/')
    try {
      return new URL(safeRaw, 'http://127.0.0.1')
    } catch {
      return new URL('/', 'http://127.0.0.1')
    }
  }

  const replayBodyToLocalHandler = async (
    runtime: ArkmeCoreRuntime,
    req: IncomingMessage,
    res: ServerResponse,
    rawBody: Buffer,
    pathname: string,
  ): Promise<boolean> => {
    const localHandler = runtime.matchRoute(pathname)
    if (!localHandler) return false
    const replayReq = Object.create(req) as IncomingMessage
    replayReq[Symbol.asyncIterator] = async function* () { yield rawBody }
    await localHandler(replayReq, res)
    return true
  }

  const currentDesktopBusyStatus = (): StandaloneCoreBusyStatus => {
    const status = desktopRuntime?.busyStatus() ?? { busy: false, reasons: [] }
    if (status.busy || status.reasons.length > 0) return status
    if (activeDesktopHandlers > 0) return { busy: true, reasons: ['active-request'] }
    return { busy: false, reasons: [] }
  }

  const handleHttpRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const parsedUrl = parseRequestUrl(req.url)
      const pathname = parsedUrl.pathname

      if (pathname === '/_arkme-core/shutdown' && req.method === 'POST') {
        if (webMode || req.headers['x-arkme-core-control-token'] !== controlToken) {
          res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
          return
        }
        let onlyIfIdle = false
        try {
          const rawBody = (await readRequestBody(req, 16 * 1024)).toString('utf8').trim()
          if (rawBody !== '') {
            const parsed = JSON.parse(rawBody) as { onlyIfIdle?: unknown } | null
            onlyIfIdle = parsed?.onlyIfIdle === true
          }
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
          return
        }
        if (!shuttingDown && onlyIfIdle) {
          const status = currentDesktopBusyStatus()
          if (status.busy || status.reasons.length > 0) {
            res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ ok: false, busy: true, reasons: [...status.reasons] }))
            return
          }
        }
        shuttingDown = true
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
        })
        res.end(JSON.stringify({ ok: true, shuttingDown: true }), () => {
          void close().finally(() => {
            options.onShutdownRequest?.()
          })
        })
        return
      }

      if (shuttingDown) {
        respondShuttingDown(res)
        return
      }

      if (pathname === '/_arkme-core/engine-target' && req.method === 'POST') {
        if (webMode || req.headers['x-arkme-core-control-token'] !== controlToken) {
          res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
          return
        }
        try {
          const body = JSON.parse((await readRequestBody(req, 64 * 1024)).toString('utf8')) as {
            origin?: string | null
            cookieHeader?: string
            harnessNodeModules?: string
          }
          if (typeof body.harnessNodeModules === 'string' && body.harnessNodeModules.trim() !== '') {
            setHarnessNodeModulesPath(body.harnessNodeModules)
          }
          if (typeof body.origin === 'string' && body.origin.trim() !== '') {
            dshTarget = {
              origin: body.origin.trim().replace(/\/+$/, ''),
              ...(typeof body.cookieHeader === 'string' && body.cookieHeader !== '' ? { cookieHeader: body.cookieHeader } : {}),
            }
          } else {
            dshTarget = undefined
          }
          desktopRuntime?.setDshEngineConnected?.(dshTarget !== undefined)
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, connected: dshTarget !== undefined }))
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
        }
        return
      }

      if (pathname === '/_arkme-core/busy-status' && req.method === 'GET') {
        if (webMode || req.headers['x-arkme-core-control-token'] !== controlToken) {
          res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false }))
          return
        }
        const status = currentDesktopBusyStatus()
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ ok: true, ...status }))
        return
      }

      if (pathname === '/arkme-standalone/health') {
        const pluginVersion = readInstalledStandalonePluginVersion()
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({
          ok: true,
          mode: webMode ? 'web-bff' : 'standalone-core',
          webMode,
          ...(pluginVersion ? { pluginVersion } : {}),
          dshConnected: dshTarget !== undefined,
          hasShellJs: shellJsAsset !== undefined,
          hasShellCss: shellCssAsset !== undefined,
          shellChunkCount: shellChunkAssets.size,
          compressAssets,
          uptimeSeconds: Math.floor((Date.now() - startedAtMillis) / 1000),
          ...(webMode ? { activeWebSessions: webRuntimes.size } : {}),
        }))
        return
      }

      if ((pathname === '/' || pathname === '/index.html') && parsedUrl.searchParams.get('arkme-harness-embed') !== '1') {
        if (webMode) {
          // Mint signed browser SID before shell.js fires parallel bootstrap API calls.
          resolveOrMintWebSid(req, res)
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': htmlBytes.byteLength,
          'Cache-Control': 'no-store',
        }).end(req.method === 'HEAD' ? undefined : htmlBytes)
        return
      }

      if (pathname === '/arkme-standalone/bootstrap') {
        if (webMode) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: { code: 'not-found', message: '请求的接口不存在', retryable: false },
          }))
          return
        }
        const method = (req.method ?? 'GET').toUpperCase()
        if (method !== 'GET') {
          res.writeHead(405, { Allow: 'GET', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: { code: 'method-not-allowed', message: '只允许 GET 请求', retryable: false },
          }))
          return
        }
        if (!allowNonLoopback && !isLoopbackAddress(req.socket.remoteAddress)) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: { code: 'loopback-required', message: 'Arkme 插件仅允许本机访问', retryable: false },
          }))
          return
        }
        const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string'
          ? req.headers['sec-fetch-site'].trim().toLowerCase()
          : undefined
        if (secFetchSite !== undefined && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: { code: 'origin-rejected', message: '请求来源不受信任', retryable: false },
          }))
          return
        }
        if (req.headers['x-arkme-bootstrap'] !== '1') {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: { code: 'bootstrap-header-required', message: '缺少启动握手请求头', retryable: false },
          }))
          return
        }
        if (req.headers.origin !== undefined) {
          const trust = isOriginTrusted(req.headers.origin, req.headers.host, {
            expectedPort: boundPort,
            allowNonLoopback,
            ...(allowedOrigins ? { allowedOrigins } : {}),
          })
          if (trust !== 'ok') {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
              ok: false,
              error: {
                code: trust === 'invalid' ? 'origin-invalid' : 'origin-rejected',
                message: trust === 'invalid' ? '请求来源无效' : '请求来源不受信任',
                retryable: false,
              },
            }))
            return
          }
        }
        if (shuttingDown || desktopRuntime?.readDesktopBootstrap === undefined) {
          respondShuttingDown(res)
          return
        }
        const requestAbort = new AbortController()
        res.once('close', () => {
          if (!res.writableEnded) requestAbort.abort()
        })
        let payload: DesktopStandaloneBootstrapPayload
        try {
          payload = await desktopRuntime.readDesktopBootstrap(requestAbort.signal)
        } catch (error) {
          if (res.writableEnded || res.destroyed || requestAbort.signal.aborted) return
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
            ok: false,
            error: {
              code: 'bootstrap-unavailable',
              message: error instanceof Error ? error.message : '启动恢复快照暂不可用',
              retryable: true,
            },
          }))
          return
        }
        if (res.writableEnded || res.destroyed) return
        const encoded = Buffer.from(JSON.stringify({ ok: true, result: payload }), 'utf8')
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': encoded.byteLength,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        }).end(encoded)
        return
      }

      if (pathname === '/arkme-standalone/shell.js' && shellJsAsset) {
        const method = (req.method ?? 'GET').toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }).end('Method Not Allowed')
          return
        }
        serveStaticAsset(req, res, shellJsAsset, compressAssets)
        return
      }

      if (pathname === '/arkme-standalone/shell.css' && shellCssAsset) {
        const method = (req.method ?? 'GET').toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }).end('Method Not Allowed')
          return
        }
        serveStaticAsset(req, res, shellCssAsset, compressAssets)
        return
      }

      if (pathname.startsWith('/arkme-standalone/standalone-chunks/')) {
        const method = (req.method ?? 'GET').toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }).end('Method Not Allowed')
          return
        }
        const chunkName = pathname.slice('/arkme-standalone/standalone-chunks/'.length)
        const chunkAsset = SAFE_STANDALONE_CHUNK_FILENAME.test(chunkName) ? shellChunkAssets.get(chunkName) : undefined
        if (chunkAsset) {
          serveStaticAsset(req, res, chunkAsset, compressAssets, true)
          return
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not Found')
        return
      }

      // Resolve runtime: single Desktop runtime or pre-validated per-SID isolated Web BFF runtime.
      let runtime: ArkmeCoreRuntime
      let webEntry: WebSessionEntry | undefined
      if (webMode) {
        const statelessHandler = matchStatelessWebRoute(pathname)
        if (statelessHandler) {
          await statelessHandler(req, res)
          return
        }
        const allowedMethods = statefulWebApiMethods.get(pathname)
        if (!allowedMethods) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
            ok: false,
            error: { code: 'not-found', message: '请求的接口不存在', retryable: false },
          }))
          return
        }
        const method = (req.method ?? 'GET').toUpperCase()
        if (!allowedMethods.has(method)) {
          res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
            ok: false,
            error: { code: 'method-not-allowed', message: '不允许的请求方法', retryable: false },
          }))
          return
        }
        if (req.headers.origin !== undefined) {
          const trust = isOriginTrusted(req.headers.origin, req.headers.host, {
            expectedPort: boundPort,
            allowNonLoopback,
            ...(allowedOrigins ? { allowedOrigins } : {}),
          })
          if (trust !== 'ok') {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
              ok: false,
              error: {
                code: trust === 'invalid' ? 'origin-invalid' : 'origin-rejected',
                message: trust === 'invalid' ? '请求来源无效' : '请求来源不受信任',
                retryable: false,
              },
            }))
            return
          }
        }
        const { sid: existingSid, cookies } = readVerifiedWebSid(req)
        const callerAuthenticated = existingSid !== undefined && verifyWebSessionCookie(
          cookies.get(webSessionCookieName),
          cookieSecret!,
          webSessionCookieName,
          'session',
          existingSid,
        ) !== undefined
        const minted = existingSid ? undefined : createSignedWebSessionId(cookieSecret!)
        const sid = existingSid ?? minted!.sid
        webEntry = getOrCreateWebEntry(sid, callerAuthenticated)
        if (!webEntry) {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '5' }).end(JSON.stringify({
            ok: false,
            error: { code: 'web-capacity-exceeded', message: '当前在线会话已达上限，请稍后重试', retryable: true },
          }))
          return
        }
        if (minted) {
          appendSetCookie(res, formatHttpOnlyCookie(webSidCookieName, minted.signedValue, {
            maxAgeSeconds: WEB_SID_MAX_AGE_SECONDS,
            secure: isRequestSecure(req, secureCookies),
          }))
        }
        runtime = webEntry.runtime
      } else {
        runtime = desktopRuntime!
      }

      const executeWithRuntime = async (): Promise<void> => {
        if (webMode) {
          runtime.reconcileWebRequest()
        }

        // Forward DSH-specific operations on /arkme-self/api to DSH engine in Desktop mode.
        if (!webMode && pathname === routePath && req.method === 'POST') {
          try {
            const rawBody = await readRequestBody(req)
            if (shuttingDown) {
              respondShuttingDown(res)
              return
            }
            let parsedOp: unknown
            let parsedParams: Record<string, unknown> | undefined
            let parsedSessionId = ''
            try {
              const parsedBody = JSON.parse(rawBody.toString('utf8')) as {
                operation?: unknown
                params?: unknown
              }
              parsedOp = parsedBody.operation
              if (parsedBody.params !== null && typeof parsedBody.params === 'object' && !Array.isArray(parsedBody.params)) {
                parsedParams = parsedBody.params as Record<string, unknown>
                if (typeof parsedParams.sessionId === 'string') {
                  parsedSessionId = parsedParams.sessionId.trim()
                }
              }
            } catch { /* fall through */ }
            const isBackgroundRead = typeof parsedOp === 'string' && supportsBackgroundRead(parsedOp, parsedParams)
            const invokeLocalReplay = () => isBackgroundRead
              ? replayBodyToLocalHandler(runtime, req, res, rawBody, pathname)
              : runTrackedDesktopHandler(() => replayBodyToLocalHandler(runtime, req, res, rawBody, pathname))
            if (typeof parsedOp === 'string' && parsedOp.startsWith('miniapps.desktop.')) {
              const pinnedToStandalone = options.miniAppDesktopRuntime !== undefined
                || (parsedSessionId !== '' && runtime.hasLocalMiniAppSession(parsedSessionId))
                || (parsedOp === 'miniapps.desktop.latest' && !standaloneLatestSupersededByDsh && runtime.hasLocalLatestMiniAppSession())
              if (pinnedToStandalone) {
                if (shuttingDown) {
                  respondShuttingDown(res)
                  return
                }
                if (parsedOp === 'miniapps.desktop.open') standaloneLatestSupersededByDsh = false
                if (await invokeLocalReplay()) return
              }
            }
            if (shouldForwardOperationToDsh(parsedOp)) {
              if (shuttingDown) {
                respondShuttingDown(res)
                return
              }
              if (dshTarget === undefined) {
                // Validate original request Origin on the unattached local fallback branch.
                if (req.headers.origin !== undefined) {
                  const trust = isOriginTrusted(req.headers.origin, req.headers.host, {
                    expectedPort: boundPort,
                    allowNonLoopback,
                    ...(allowedOrigins ? { allowedOrigins } : {}),
                  })
                  if (trust !== 'ok') {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
                      ok: false,
                      error: {
                        code: trust === 'invalid' ? 'origin-invalid' : 'origin-rejected',
                        message: trust === 'invalid' ? '请求来源无效' : '请求来源不受信任',
                        retryable: false,
                      },
                    }))
                    return
                  }
                }
                if (typeof parsedOp === 'string' && (
                  (
                    parsedOp.startsWith('miniapps.')
                    && !parsedOp.startsWith('miniapps.desktop.')
                    && !parsedOp.startsWith('miniapps.conversation.')
                    && !parsedOp.startsWith('miniapps.team.data-spaces.')
                    && parsedOp !== 'miniapps.detail'
                    && parsedOp !== 'miniapps.team.list'
                    && parsedOp !== 'miniapps.team.manage-list'
                    && parsedOp !== 'miniapps.team.publish'
                    && !parsedOp.startsWith('miniapps.visibility.')
                    && parsedOp !== 'miniapps.trash'
                    && !parsedOp.startsWith('miniapps.trash.')
                    && parsedOp !== 'miniapps.metadata.update'
                    && parsedOp !== 'miniapps.icon.regenerate'
                  )
                  || parsedOp.startsWith('records.import-manifest.')
                )) {
                  res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
                    ok: false,
                    error: {
                      code: 'dsh-engine-not-ready',
                      message: '本机电脑引擎（DSH）尚未启动，请先下载并启动本机引擎后再使用该功能',
                      retryable: true,
                    },
                  }))
                  return
                }
                if (typeof parsedOp === 'string' && parsedOp === 'miniapps.desktop.open') {
                  standaloneLatestSupersededByDsh = false
                }
                if (await invokeLocalReplay()) return
              } else {
                // Enforce a single authoritative trust policy and validate target URL BEFORE
                // mutating standaloneLatestSupersededByDsh or rewriting headers in proxyHttpRequest.
                const proxyTrust = desktopProxyTrust!(req)
                if (!proxyTrust.ok) {
                  writeDesktopProxyRejection(res, proxyTrust)
                  return
                }
                if (!resolveProxyTargetUrl(req.url, dshTarget.origin)) {
                  writeInvalidProxyUrlRejection(res)
                  return
                }
                if (typeof parsedOp === 'string' && parsedOp === 'miniapps.desktop.open') {
                  standaloneLatestSupersededByDsh = true
                }
                const extraHeaders = typeof parsedOp === 'string' && parsedOp.startsWith('miniapps.') && boundPort > 0
                  ? { [FRAME_ANCESTOR_ORIGIN_HEADER]: `http://127.0.0.1:${boundPort}` }
                  : undefined
                const releaseProxyTracking = isBackgroundRead ? undefined : trackProxiedDesktopResponse(req, res)
                proxyHttpRequest(req, res, dshTarget, rawBody, error => {
                  if (shuttingDown || !canFallbackOperationToCloud(parsedOp, error)) return false
                  if (typeof parsedOp === 'string' && parsedOp.startsWith('external-ai.antigravity-remote.')) {
                    desktopRuntime?.setDshEngineConnected?.(false)
                  }
                  const replayPromise = invokeLocalReplay()
                  releaseProxyTracking?.()
                  void replayPromise.catch(fallbackError => {
                    if (!res.headersSent && !res.writableEnded && !res.destroyed) {
                      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
                        ok: false,
                        error: {
                          code: 'standalone-core-error',
                          message: fallbackError instanceof Error ? fallbackError.message : '云端降级请求失败',
                          retryable: true,
                        },
                      }))
                    }
                  })
                  return true
                }, extraHeaders, upstreamRes => {
                  if (releaseProxyTracking && isEventStreamHeaderValue(upstreamRes.headers['content-type'])) {
                    releaseProxyTracking()
                  }
                })
                return
              }
            } else {
              if (shuttingDown) {
                respondShuttingDown(res)
                return
              }
              if (await invokeLocalReplay()) {
                return
              }
            }
          } catch (error) {
            if (!res.headersSent && !res.writableEnded && !res.destroyed) {
              if (error instanceof ArkmePluginError) {
                res.writeHead(error.httpStatus, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
                  ok: false,
                  error: { code: error.code, message: error.message, retryable: error.retryable },
                }))
              } else {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
                  ok: false,
                  error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '请求失败', retryable: true },
                }))
              }
            }
            return
          }
        }

        const matched = runtime.matchRoute(pathname)
        if (matched) {
          if (shuttingDown) {
            respondShuttingDown(res)
            return
          }
          try {
            if (!webMode && shouldTrackDesktopHttpMethod(req.method)) {
              await runTrackedDesktopHandler(() => Promise.resolve(matched(req, res)))
            } else {
              await matched(req, res)
            }
          } catch (error) {
            if (!res.headersSent && !res.writableEnded && !res.destroyed) {
              res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
                ok: false,
                error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '服务内部错误', retryable: true },
              }))
            }
          }
          return
        }

        if (!webMode && dshTarget !== undefined) {
          if (shuttingDown) {
            respondShuttingDown(res)
            return
          }
          const proxyTrust = desktopProxyTrust!(req)
          if (!proxyTrust.ok) {
            writeDesktopProxyRejection(res, proxyTrust)
            return
          }
          const releaseProxyTracking = shouldTrackDesktopHttpMethod(req.method)
            ? trackProxiedDesktopResponse(req, res)
            : undefined
          proxyHttpRequest(req, res, dshTarget, undefined, undefined, undefined, upstreamRes => {
            if (releaseProxyTracking && isEventStreamHeaderValue(upstreamRes.headers['content-type'])) {
              releaseProxyTracking()
            }
          })
          return
        }

        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
          ok: false,
          error: {
            code: 'dsh-engine-not-ready',
            message: webMode ? 'Web 端不支持本机 DSH 引擎，请选择远端电脑执行任务' : '本机 DSH 引擎尚未就绪',
            retryable: !webMode,
          },
        }))
      }

      if (webMode && webEntry) {
        webEntry.inFlightRequests += 1
        try {
          await runWithWebCookieContext(req, res, executeWithRuntime, secureCookies)
        } finally {
          webEntry.inFlightRequests = Math.max(0, webEntry.inFlightRequests - 1)
          webEntry.lastActiveAt = Date.now()
        }
      } else {
        await executeWithRuntime()
      }
    } catch (error) {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
          ok: false,
          error: { code: 'standalone-core-error', message: error instanceof Error ? error.message : '服务内部错误', retryable: true },
        }))
      } else if (!res.writableEnded && !res.destroyed) {
        res.end()
      }
    }
  }

  server = createServer((req, res) => {
    void handleHttpRequest(req, res)
  })

  const listenOnPort = (targetPort: number): Promise<number> => new Promise<number>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server!.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server!.off('error', onError)
      const addr = server!.address()
      resolve(typeof addr === 'object' && addr ? addr.port : 0)
    }
    server!.once('error', onError)
    server!.once('listening', onListening)
    server!.listen(targetPort, host)
  })

  try {
    if (options.port !== undefined) {
      boundPort = await listenOnPort(options.port)
    } else if (
      options.preferredPort !== undefined
      && Number.isSafeInteger(options.preferredPort)
      && options.preferredPort > 0
      && options.preferredPort <= 65_535
    ) {
      try {
        boundPort = await listenOnPort(options.preferredPort)
      } catch (error) {
        const code = error !== null && typeof error === 'object' && 'code' in error
          ? (error as NodeJS.ErrnoException).code
          : undefined
        if (code === 'EADDRINUSE' || code === 'EACCES') {
          boundPort = await listenOnPort(0)
        } else {
          throw error
        }
      }
    } else {
      boundPort = await listenOnPort(0)
    }

    if (!webMode) {
      desktopProxyTrust = createDesktopProxyTrustPolicy({
        expectedPort: boundPort,
        allowNonLoopback,
        boundHost: host,
        ...(allowedOrigins ? { allowedOrigins } : {}),
      })
      desktopRuntime = createArkmeCoreRuntime({
        ...(options.miniAppDesktopRuntime ? { miniAppDesktopRuntime: options.miniAppDesktopRuntime } : {}),
        environment,
        stateDirectory,
        dshHome,
        ...(appVersion ? { appVersion } : {}),
        keychainPrefix,
        routePath,
        boundPort,
        allowNonLoopback,
        ...(allowedOrigins ? { allowedOrigins } : {}),
        webMode: false,
        secureCookies: false,
        ...(screenshotEditor ? { screenshotEditor } : {}),
        ...(options.sessionStore ? { sessionStore: options.sessionStore } : {}),
        ...(options.pendingSessionStore ? { pendingSessionStore: options.pendingSessionStore } : {}),
        ...(options.openLocalPath ? { openLocalPath: options.openLocalPath } : {}),
        ...(options.pickExportDirectory ? { pickExportDirectory: options.pickExportDirectory } : {}),
        ...(options.openExternalUrl ? { openExternalUrl: options.openExternalUrl } : {}),
        ...(options.createTimelineCache ? { createTimelineCache: options.createTimelineCache } : {}),
        ...(options.legacyTeamCodexCleanup ? { legacyTeamCodexCleanup: options.legacyTeamCodexCleanup } : {}),
        ...(options.antigravityRemoteController ? { antigravityRemoteController: options.antigravityRemoteController } : {}),
        initiallyDshConnected: dshTarget !== undefined,
        queryPeerAntigravityRemoteStatus: async (expectedAccountScope, signal) => {
          const target = dshTarget
          if (!target) return undefined
          try {
            const parsed = new URL(target.origin)
            const targetPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
            if (boundPort > 0 && targetPort === boundPort && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
              return undefined
            }
          } catch {
            return undefined
          }
          return await queryDshAntigravityRemoteStatus(target, routePath, expectedAccountScope, signal)
        },
        ...(runtimeFetchImpl === undefined ? {} : { fetchImpl: runtimeFetchImpl }),
      })
    }
  } catch (error) {
    sharedPooledFetch?.dispose()
    if (server.listening) {
      await new Promise<void>(resolve => {
        server.close(() => { resolve() })
        server.closeAllConnections?.()
      })
    }
    throw error
  }

  const webSweepTimer = webMode
    ? setInterval(() => { evictIdleWebRuntimes(Date.now()) }, Math.min(60_000, webSessionIdleTimeoutMs))
    : undefined
  webSweepTimer?.unref()

  server.on('upgrade', (req, socket, head) => {
    if (shuttingDown) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const pathname = parseRequestUrl(req.url).pathname
    if (webMode) {
      if (pathname !== `${routePath}/events`) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
        return
      }
      if (req.headers.origin !== undefined && isOriginTrusted(req.headers.origin, req.headers.host, {
        expectedPort: boundPort,
        allowNonLoopback,
        ...(allowedOrigins ? { allowedOrigins } : {}),
      }) !== 'ok') {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      const { sid, cookies } = readVerifiedWebSid(req)
      if (!sid) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        return
      }
      const verifiedCreds = verifyWebSessionCookie(
        cookies.get(webSessionCookieName),
        cookieSecret!,
        webSessionCookieName,
        'session',
        sid,
      )
      if (!verifiedCreds) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        return
      }
      const entry = getOrCreateWebEntry(sid, true)
      if (!entry) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
        return
      }
      const runtime = entry.runtime
      const matched = runtime.matchUpgrade(pathname)
      if (!matched) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
        return
      }
      runWithWebCookieContext(req, undefined, () => {
        const creds = runtime.reconcileWebRequest()
        if (!creds) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          return
        }
        matched(req, socket, head)
      }, secureCookies)
      return
    }

    const matched = desktopRuntime!.matchUpgrade(pathname)
    if (matched) {
      matched(req, socket, head)
      return
    }
    if (dshTarget !== undefined) {
      const proxyTrust = desktopProxyTrust!(req, { requireOrigin: true })
      if (!proxyTrust.ok) {
        writeUpgradeRejection(socket)
        return
      }
      proxyUpgradeRequest(req, socket, head, dshTarget)
      return
    }
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  let closePromise: Promise<void> | undefined
  const close = (): Promise<void> => {
    shuttingDown = true
    if (closePromise) return closePromise
    closePromise = (async () => {
      if (webSweepTimer) clearInterval(webSweepTimer)
      if (!webMode) {
        await waitForDesktopHandlersToDrain(1_500)
      }
      if (desktopRuntime) {
        await desktopRuntime.close().catch(() => undefined)
        desktopRuntime = undefined
      }
      const entries = [...webRuntimes.values()]
      webRuntimes.clear()
      await Promise.all(entries.map(entry => entry.runtime.close().catch(() => undefined)))
      sharedPooledFetch?.dispose()
      await new Promise<void>(resolve => {
        server!.close(() => { resolve() })
        server!.closeAllConnections?.()
      })
    })()
    return closePromise
  }

  return {
    port: boundPort,
    url: `http://${host}:${String(boundPort)}/`,
    controlToken,
    webMode,
    transportMode,
    setDshEngineTarget(target) {
      if (webMode) return
      dshTarget = target
      desktopRuntime?.setDshEngineConnected?.(target !== undefined)
      if (target === undefined) standaloneLatestSupersededByDsh = false
    },
    getDshEngineTarget() { return dshTarget },
    close,
  }
}

function parseExplicitPort(raw: string, source: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${source}: ${raw}`)
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new Error(`Invalid ${source}: ${raw}`)
  }
  return parsed
}

export function parseStandaloneCoreCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): StandaloneCoreOptions {
  const result: StandaloneCoreOptions = {}
  const envWebMode = env.ARKME_WEB_MODE === '1' || env.ARKME_WEB_MODE === 'true'
  if (envWebMode) result.webMode = true
  if (env.ARKME_WEB_SECURE_COOKIES === '1' || env.ARKME_WEB_SECURE_COOKIES === 'true') {
    result.secureCookies = true
  }
  if (env.ARKME_CORE_HOST?.trim()) result.host = env.ARKME_CORE_HOST.trim()
  if (env.ARKME_CORE_PORT !== undefined && env.ARKME_CORE_PORT.trim() !== '') {
    result.port = parseExplicitPort(env.ARKME_CORE_PORT, 'ARKME_CORE_PORT')
  } else if (env.PORT !== undefined && env.PORT.trim() !== '') {
    result.port = parseExplicitPort(env.PORT, 'PORT')
  }
  const rawPreferredPortEnv = env.ARKME_CORE_PREFERRED_PORT?.trim()
  const preferredPortEnv = rawPreferredPortEnv && /^\d+$/.test(rawPreferredPortEnv) ? Number(rawPreferredPortEnv) : 0
  if (Number.isSafeInteger(preferredPortEnv) && preferredPortEnv > 0 && preferredPortEnv <= 65_535) {
    result.preferredPort = preferredPortEnv
  }
  if (env.ARKME_CORE_ENV === 'prod' || env.ARKME_CORE_ENV === 'test') {
    result.environment = env.ARKME_CORE_ENV
  }
  if (env.ARKME_WEB_ALLOWED_ORIGINS?.trim()) {
    result.allowedOrigins = env.ARKME_WEB_ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--web') {
      result.webMode = true
    } else if (arg === '--secure-cookies') {
      result.secureCookies = true
    } else if (arg === '--port') {
      const next = argv[++i]
      if (next === undefined) throw new Error('Invalid --port: missing value')
      result.port = parseExplicitPort(next, '--port')
    } else if (arg?.startsWith('--port=')) {
      result.port = parseExplicitPort(arg.slice('--port='.length), '--port')
    } else if (arg === '--preferred-port' && argv[i + 1]) {
      const raw = argv[++i]!.trim()
      const parsed = /^\d+$/.test(raw) ? Number(raw) : 0
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 65_535) result.preferredPort = parsed
    } else if (arg?.startsWith('--preferred-port=')) {
      const raw = arg.slice('--preferred-port='.length).trim()
      const parsed = /^\d+$/.test(raw) ? Number(raw) : 0
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 65_535) result.preferredPort = parsed
    } else if (arg === '--host' && argv[i + 1]) {
      result.host = argv[++i]!.trim()
    } else if (arg?.startsWith('--host=')) {
      result.host = arg.slice('--host='.length).trim()
    } else if (arg === '--env' && argv[i + 1]) {
      const val = argv[++i]!.trim()
      if (val === 'prod' || val === 'test') result.environment = val
    } else if (arg?.startsWith('--env=')) {
      const val = arg.slice('--env='.length).trim()
      if (val === 'prod' || val === 'test') result.environment = val
    } else if (arg === '--allowed-origins' && argv[i + 1]) {
      result.allowedOrigins = argv[++i]!.split(',').map(s => s.trim()).filter(Boolean)
    } else if (arg?.startsWith('--allowed-origins=')) {
      result.allowedOrigins = arg.slice('--allowed-origins='.length).split(',').map(s => s.trim()).filter(Boolean)
    }
  }
  return result
}

function isBrokenStdioStreamError(error: unknown): boolean {
  const code = error !== null && typeof error === 'object' && 'code' in error
    ? (error as NodeJS.ErrnoException).code
    : undefined
  return code === 'EIO' || code === 'EPIPE' || code === 'EBADF' || code === 'ERR_STREAM_DESTROYED' || code === 'ERR_STREAM_WRITE_AFTER_END'
}

function installBrokenStdioErrorGuard(): void {
  const handleStreamError = (error: NodeJS.ErrnoException): void => {
    if (isBrokenStdioStreamError(error)) return
    throw error
  }
  process.stdout?.on('error', handleStreamError)
  process.stderr?.on('error', handleStreamError)
}

function isStandaloneCoreEntrypoint(): boolean {
  const arg = process.argv[1]
  if (arg === undefined) return false
  const current = fileURLToPath(import.meta.url)
  if (current === arg) return true
  try {
    return realpathSync(current) === realpathSync(arg)
  } catch {
    return false
  }
}

const isEntrypoint = isStandaloneCoreEntrypoint()

if (isEntrypoint) {
  installBrokenStdioErrorGuard()
  const cliOptions = parseStandaloneCoreCliArgs(process.argv.slice(2), process.env)
  if (cliOptions.webMode && !process.env.ARKME_WEB_COOKIE_SECRET?.trim()) {
    process.stderr.write('[arkme-web] 未配置 ARKME_WEB_COOKIE_SECRET，本次使用随机临时密钥（重启后浏览器需重新登录）。\n')
  }
  startArkmeStandaloneCore({
    ...cliOptions,
    onShutdownRequest: () => { process.exit(0) },
  }).then(handle => {
    process.stdout.write(`ARKME_STANDALONE_CORE_READY ${JSON.stringify({ url: handle.url, port: handle.port, pid: process.pid, webMode: handle.webMode, inPlaceRefresh: !handle.webMode })}\n`)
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
