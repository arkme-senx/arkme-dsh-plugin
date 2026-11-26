import { AsyncLocalStorage } from 'node:async_hooks'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from './keychain-store.js'

const COOKIE_VERSION_PREFIX = 'v2.'
const SID_VERSION_PREFIX = 'sid1.'
const DEFAULT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60 // 30 days
const MAX_COOKIE_VALUE_BYTES = 8 * 1024

export type WebSessionCookiePurpose = 'session' | 'pending-binding'

export interface WebCookieSessionStoreOptions {
  readonly cookieName: string
  readonly purpose?: WebSessionCookiePurpose
  readonly secret: string | Buffer
  /** Bind encrypted cookies to a specific signed browser session id (prevents cross-browser cookie transplant). */
  readonly boundSid?: string
  readonly maxAgeSeconds?: number
  readonly forceSecure?: boolean
  /**
   * Optional session-scoped callbacks used by per-SID Web BFF runtimes to start/stop
   * background realtime streams and disconnect WebSockets when credentials change.
   */
  readonly onSessionChanged?: (session: ArkmeSessionCredentials | undefined) => void
  /**
   * When true (only for per-SID isolated runtimes), allows background loops belonging
   * strictly to this SID (such as chatRealtime or token refresh) to read/refresh
   * this SID's active session outside an HTTP AsyncLocalStorage request.
   */
  readonly allowBackgroundSession?: boolean
}

interface WebCookieEnvelope {
  readonly accessToken: string
  readonly refreshToken: string
  readonly userId: number
  readonly exp: number
  readonly iat?: number
}

interface DecryptedWebSessionCookie {
  readonly credentials: ArkmeSessionCredentials
  readonly iat: number
}

interface WebCookieRequestState {
  readonly req: IncomingMessage
  readonly res?: ServerResponse
  readonly secure: boolean
  readonly cookies: Map<string, string>
  readonly overrides: Map<string, ArkmeSessionCredentials | null>
  ended: boolean
}

const requestStorage = new AsyncLocalStorage<WebCookieRequestState>()

export function deriveWebCookieAesKey(
  secret: string | Buffer,
  purpose: string,
  cookieName: string,
): Buffer {
  return createHash('sha256')
    .update(`arkme-web-cookie-session-v2\n${purpose}\n${cookieName}\n`)
    .update(secret)
    .digest()
}

function deriveSidSigningKey(secret: string | Buffer): Buffer {
  return createHash('sha256')
    .update('arkme-web-sid-hmac-v1\n')
    .update(secret)
    .digest()
}

export function buildWebCookieAad(purpose: string, cookieName: string, boundSid?: string): Buffer {
  return Buffer.from(`arkme-web-cookie-v2:${purpose}:${cookieName}:${boundSid ?? ''}`, 'utf8')
}

export function verifyWebSessionCookie(
  rawCookie: string | undefined,
  secret: string | Buffer,
  cookieName: string,
  purpose: WebSessionCookiePurpose,
  boundSid?: string,
  nowMillis = Date.now(),
): ArkmeSessionCredentials | undefined {
  const key = deriveWebCookieAesKey(secret, purpose, cookieName)
  const aad = buildWebCookieAad(purpose, cookieName, boundSid)
  return decryptWebSessionCookie(rawCookie, key, nowMillis, aad)
}

export function createSignedWebSessionId(secret: string | Buffer): { sid: string; signedValue: string } {
  const sid = randomBytes(18).toString('base64url')
  const key = deriveSidSigningKey(secret)
  const mac = createHmac('sha256', key).update(sid, 'utf8').digest('base64url')
  return { sid, signedValue: `${SID_VERSION_PREFIX}${sid}.${mac}` }
}

export function verifySignedWebSessionId(rawValue: string | undefined, secret: string | Buffer): string | undefined {
  if (!rawValue || !rawValue.startsWith(SID_VERSION_PREFIX) || rawValue.length > 256) return undefined
  const body = rawValue.slice(SID_VERSION_PREFIX.length)
  const dot = body.indexOf('.')
  if (dot <= 0 || dot >= body.length - 1) return undefined
  const sid = body.slice(0, dot)
  const providedMac = body.slice(dot + 1)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(sid)) return undefined
  const key = deriveSidSigningKey(secret)
  const expectedMac = createHmac('sha256', key).update(sid, 'utf8').digest('base64url')
  const a = Buffer.from(providedMac, 'utf8')
  const b = Buffer.from(expectedMac, 'utf8')
  if (a.byteLength !== b.byteLength) return undefined
  if (!timingSafeEqual(a, b)) return undefined
  return sid
}

export function parseCookieHeader(header: string | undefined): Map<string, string> {
  const result = new Map<string, string>()
  if (!header || header.trim() === '') return result
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    const rawValue = part.slice(eq + 1).trim()
    if (!name) continue
    try {
      result.set(name, decodeURIComponent(rawValue))
    } catch {
      result.set(name, rawValue)
    }
  }
  return result
}

export function isRequestSecure(req: IncomingMessage, forceSecure = false): boolean {
  if (forceSecure) return true
  const forwardedProto = req.headers['x-forwarded-proto']
  const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto
  if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') return true
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted)
}

export function appendSetCookie(res: ServerResponse, cookieLine: string): boolean {
  if (res.headersSent || res.writableEnded || res.destroyed) return false
  const existing = res.getHeader('Set-Cookie')
  if (existing === undefined) {
    res.setHeader('Set-Cookie', [cookieLine])
    return true
  }
  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieLine])
    return true
  }
  res.setHeader('Set-Cookie', [String(existing), cookieLine])
  return true
}

export function formatHttpOnlyCookie(
  name: string,
  value: string,
  options: { maxAgeSeconds: number; secure: boolean },
): string {
  const secureFlag = options.secure ? '; Secure' : ''
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(options.maxAgeSeconds)}${secureFlag}`
}

export function encryptWebSessionCookie(
  credentials: ArkmeSessionCredentials,
  key: Buffer,
  nowMillis = Date.now(),
  maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS,
  aad?: Buffer,
): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  if (aad) cipher.setAAD(aad)
  const payload: WebCookieEnvelope = {
    accessToken: credentials.accessToken,
    refreshToken: credentials.refreshToken,
    userId: credentials.userId,
    exp: Math.floor(nowMillis / 1000) + maxAgeSeconds,
    iat: Math.trunc(nowMillis),
  }
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  const blob = Buffer.concat([iv, tag, encrypted]).toString('base64url')
  return `${COOKIE_VERSION_PREFIX}${blob}`
}

function decryptWebSessionCookieWithMeta(
  rawCookie: string | undefined,
  key: Buffer,
  nowMillis = Date.now(),
  aad?: Buffer,
): DecryptedWebSessionCookie | undefined {
  if (!rawCookie || !rawCookie.startsWith(COOKIE_VERSION_PREFIX)) return undefined
  if (rawCookie.length > MAX_COOKIE_VALUE_BYTES) return undefined
  try {
    const raw = Buffer.from(rawCookie.slice(COOKIE_VERSION_PREFIX.length), 'base64url')
    if (raw.byteLength <= 28) return undefined
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const ciphertext = raw.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    if (aad) decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(plaintext) as Partial<WebCookieEnvelope>
    if (
      typeof parsed.accessToken !== 'string' || parsed.accessToken === ''
      || typeof parsed.refreshToken !== 'string' || parsed.refreshToken === ''
      || typeof parsed.userId !== 'number' || !Number.isSafeInteger(parsed.userId) || parsed.userId <= 0
      || typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)
    ) {
      return undefined
    }
    if (parsed.exp <= Math.floor(nowMillis / 1000)) return undefined
    const iat = typeof parsed.iat === 'number' && Number.isFinite(parsed.iat) ? parsed.iat : 0
    return {
      credentials: {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        userId: parsed.userId,
      },
      iat,
    }
  } catch {
    return undefined
  }
}

export function decryptWebSessionCookie(
  rawCookie: string | undefined,
  key: Buffer,
  nowMillis = Date.now(),
  aad?: Buffer,
): ArkmeSessionCredentials | undefined {
  return decryptWebSessionCookieWithMeta(rawCookie, key, nowMillis, aad)?.credentials
}

/**
 * Executes a callback completely detached from any active HTTP request's AsyncLocalStorage
 * so background loops (e.g. chatRealtime, remote transport reconnects) never inherit stale
 * per-request cookies or closed ServerResponse references.
 */
export function runOutsideWebCookieContext<T>(fn: () => T): T {
  return requestStorage.exit(fn)
}

export function runWithWebCookieContext<T>(
  req: IncomingMessage,
  res: ServerResponse | undefined,
  fn: () => T,
  forceSecure = false,
): T {
  const cookieHeader = Array.isArray(req.headers.cookie)
    ? req.headers.cookie.join('; ')
    : req.headers.cookie
  const state: WebCookieRequestState = {
    req,
    ...(res ? { res } : {}),
    secure: isRequestSecure(req, forceSecure),
    cookies: parseCookieHeader(cookieHeader),
    overrides: new Map(),
    ended: false,
  }
  const markEnded = () => { state.ended = true }
  res?.once?.('finish', markEnded)
  res?.once?.('close', markEnded)
  return requestStorage.run(state, () => {
    try {
      const result = fn()
      if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
        return Promise.resolve(result).finally(markEnded) as unknown as T
      }
      markEnded()
      return result
    } catch (error) {
      markEnded()
      throw error
    }
  })
}

/**
 * Per-browser encrypted HttpOnly cookie session store for Web BFF mode.
 * Uses purpose- and cookieName-bound key derivation + AES-256-GCM AAD (optionally bound
 * to a signed browser SID), so pending-binding cookies can never be renamed into active
 * session cookies, and browser credentials never touch OS Keychain.
 */
export class ArkmeWebCookieSessionStore implements ArkmeSessionStore {
  private readonly key: Buffer
  private readonly aad: Buffer
  private readonly cookieName: string
  private readonly maxAgeSeconds: number
  private readonly forceSecure: boolean
  private readonly allowBackgroundSession: boolean
  private readonly onSessionChanged: ((session: ArkmeSessionCredentials | undefined) => void) | undefined
  private backgroundSession: ArkmeSessionCredentials | undefined
  private hasAuthority = false
  private authoritativeIssuedAt = 0

  constructor(options: WebCookieSessionStoreOptions) {
    const purpose = options.purpose ?? 'session'
    this.cookieName = options.cookieName
    this.key = deriveWebCookieAesKey(options.secret, purpose, options.cookieName)
    this.aad = buildWebCookieAad(purpose, options.cookieName, options.boundSid)
    this.maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS
    this.forceSecure = options.forceSecure === true
    this.allowBackgroundSession = options.allowBackgroundSession === true
    this.onSessionChanged = options.onSessionChanged
  }

  private activeRequestContext(): WebCookieRequestState | undefined {
    const ctx = requestStorage.getStore()
    if (!ctx || ctx.ended) return undefined
    return ctx
  }

  private canWriteCookieToContext(ctx: WebCookieRequestState | undefined): ctx is WebCookieRequestState & { res: ServerResponse } {
    return Boolean(ctx && !ctx.ended && ctx.res && !ctx.res.headersSent && !ctx.res.writableEnded && !ctx.res.destroyed)
  }

  /** Decrypts a raw cookie string directly using this store's purpose/name/SID key + AAD. */
  decryptRaw(rawCookie: string | undefined, nowMillis = Date.now()): ArkmeSessionCredentials | undefined {
    return decryptWebSessionCookie(rawCookie, this.key, nowMillis, this.aad)
  }

  hasBackgroundSession(): boolean {
    return this.backgroundSession !== undefined
  }

  /**
   * Reconciles the SID-local authoritative session with the incoming HTTP/WS request cookie.
   * - First request on a freshly created SID runtime hydrates from the verified browser cookie.
   * - For the same (userId, refreshToken), the server's newer refreshed accessToken ALWAYS wins
   *   over any number of concurrent/in-flight requests still carrying an older cookie, and each
   *   writable HTTP response receives Set-Cookie with the latest credentials.
   * - Older cookies minted before a login/account-switch (iat <= authoritativeIssuedAt) can never
   *   revert the SID back to an earlier account.
   */
  reconcileWithCurrentRequest(): ArkmeSessionCredentials | undefined {
    const ctx = this.activeRequestContext()
    if (!ctx) return undefined
    const raw = ctx.cookies.get(this.cookieName)
    const parsed = decryptWebSessionCookieWithMeta(raw, this.key, Date.now(), this.aad)
    const fromCookie = parsed?.credentials
    if (!this.allowBackgroundSession) return fromCookie

    if (!this.hasAuthority) {
      this.hasAuthority = true
      this.backgroundSession = fromCookie ? { ...fromCookie } : undefined
      this.authoritativeIssuedAt = parsed?.iat ?? 0
      if (this.backgroundSession) this.onSessionChanged?.({ ...this.backgroundSession })
      return this.backgroundSession ? { ...this.backgroundSession } : undefined
    }

    if (this.backgroundSession !== undefined) {
      if (
        fromCookie !== undefined
        && this.backgroundSession.userId === fromCookie.userId
        && this.backgroundSession.refreshToken === fromCookie.refreshToken
      ) {
        if (fromCookie.accessToken !== this.backgroundSession.accessToken) {
          // Server holds a newer accessToken for this same session; never downgrade to old cookie.
          const latest = { ...this.backgroundSession }
          ctx.overrides.set(this.cookieName, latest)
          if (this.canWriteCookieToContext(ctx)) {
            const encrypted = encryptWebSessionCookie(latest, this.key, this.authoritativeIssuedAt || Date.now(), this.maxAgeSeconds, this.aad)
            appendSetCookie(ctx.res, formatHttpOnlyCookie(this.cookieName, encrypted, {
              maxAgeSeconds: this.maxAgeSeconds,
              secure: this.forceSecure || ctx.secure,
            }))
          }
          return latest
        }
        return { ...this.backgroundSession }
      }
      // If a newer cookie was minted externally (iat > authoritativeIssuedAt), adopt it.
      if (parsed !== undefined && parsed.iat > this.authoritativeIssuedAt) {
        this.backgroundSession = { ...parsed.credentials }
        this.authoritativeIssuedAt = parsed.iat
        this.onSessionChanged?.({ ...this.backgroundSession })
        return { ...this.backgroundSession }
      }
      // Otherwise keep authoritative session (protects against parallel pre-switch/pre-login cookies).
      ctx.overrides.set(this.cookieName, { ...this.backgroundSession })
      return { ...this.backgroundSession }
    }

    // Currently logged out in this SID runtime; only adopt a cookie strictly newer than the last logout.
    if (parsed !== undefined && parsed.iat > this.authoritativeIssuedAt) {
      this.backgroundSession = { ...parsed.credentials }
      this.authoritativeIssuedAt = parsed.iat
      this.onSessionChanged?.({ ...this.backgroundSession })
      return { ...this.backgroundSession }
    }
    return undefined
  }

  clearBackgroundSession(): void {
    const hadSession = this.backgroundSession !== undefined
    this.backgroundSession = undefined
    this.hasAuthority = true
    this.authoritativeIssuedAt = Math.max(Date.now(), this.authoritativeIssuedAt + 1)
    if (hadSession) this.onSessionChanged?.(undefined)
  }

  async read(): Promise<ArkmeSessionCredentials | undefined> {
    if (this.allowBackgroundSession && this.hasAuthority) {
      // Per-SID authoritative truth: prevents stale in-flight request cookies from passing
      // ArkmeAccountSessionOwner.updateAccessToken / deleteIfCurrent checks after an account switch.
      return this.backgroundSession ? { ...this.backgroundSession } : undefined
    }
    const ctx = this.activeRequestContext()
    if (!ctx) {
      return this.allowBackgroundSession && this.backgroundSession
        ? { ...this.backgroundSession }
        : undefined
    }
    if (ctx.overrides.has(this.cookieName)) {
      const value = ctx.overrides.get(this.cookieName)
      return value ? { ...value } : undefined
    }
    const raw = ctx.cookies.get(this.cookieName)
    return decryptWebSessionCookie(raw, this.key, Date.now(), this.aad)
  }

  async write(session: ArkmeSessionCredentials): Promise<void> {
    const ctx = this.activeRequestContext()
    if (!ctx) {
      if (!this.allowBackgroundSession) {
        throw new Error('Web 会话上下文不可用，请刷新页面后重试')
      }
      // Guard against stale background refreshes resurrecting a logged-out or switched session.
      if (
        this.backgroundSession === undefined
        || this.backgroundSession.userId !== session.userId
        || this.backgroundSession.refreshToken !== session.refreshToken
      ) {
        return
      }
      const nextIssuedAt = Math.max(Date.now(), this.authoritativeIssuedAt + 1)
      this.hasAuthority = true
      this.authoritativeIssuedAt = nextIssuedAt
      this.backgroundSession = { ...session }
      this.onSessionChanged?.({ ...session })
      return
    }
    const nextIssuedAt = Math.max(Date.now(), this.authoritativeIssuedAt + 1)
    const encrypted = encryptWebSessionCookie(session, this.key, nextIssuedAt, this.maxAgeSeconds, this.aad)
    ctx.overrides.set(this.cookieName, { ...session })
    ctx.cookies.set(this.cookieName, encrypted)
    if (this.canWriteCookieToContext(ctx)) {
      appendSetCookie(ctx.res, formatHttpOnlyCookie(this.cookieName, encrypted, {
        maxAgeSeconds: this.maxAgeSeconds,
        secure: this.forceSecure || ctx.secure,
      }))
    }
    if (this.allowBackgroundSession) {
      this.hasAuthority = true
      this.authoritativeIssuedAt = nextIssuedAt
      this.backgroundSession = { ...session }
    }
    this.onSessionChanged?.({ ...session })
  }

  async delete(): Promise<void> {
    const ctx = this.activeRequestContext()
    if (this.allowBackgroundSession) {
      this.hasAuthority = true
      this.authoritativeIssuedAt = Math.max(Date.now(), this.authoritativeIssuedAt + 1)
      this.backgroundSession = undefined
    }
    if (ctx) {
      ctx.overrides.set(this.cookieName, null)
      ctx.cookies.delete(this.cookieName)
      if (this.canWriteCookieToContext(ctx)) {
        appendSetCookie(ctx.res, formatHttpOnlyCookie(this.cookieName, '', {
          maxAgeSeconds: 0,
          secure: this.forceSecure || ctx.secure,
        }))
      }
    }
    this.onSessionChanged?.(undefined)
  }
}

export function normalizeAllowedOrigins(rawOrigins: readonly string[] | undefined): ReadonlySet<string> {
  const result = new Set<string>()
  if (!rawOrigins) return result
  for (const item of rawOrigins) {
    const trimmed = item.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        result.add(parsed.origin.toLowerCase())
      }
    } catch {
      // Ignore malformed entries
    }
  }
  return result
}

export interface OriginTrustOptions {
  readonly expectedPort: number
  readonly allowNonLoopback: boolean
  readonly allowedOrigins?: readonly string[]
}

export function isOriginTrusted(
  originHeader: string,
  reqHost: string | undefined,
  options: OriginTrustOptions,
): 'ok' | 'invalid' | 'rejected' {
  let parsed: URL
  try {
    parsed = new URL(originHeader)
  } catch {
    return 'invalid'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'rejected'
  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
  const isLocalOrigin = ['127.0.0.1', 'localhost'].includes(parsed.hostname) && port === options.expectedPort
  if (isLocalOrigin) return 'ok'
  if (options.allowNonLoopback === true) {
    const allowedSet = normalizeAllowedOrigins(options.allowedOrigins)
    if (allowedSet.size > 0) {
      return allowedSet.has(parsed.origin.toLowerCase()) ? 'ok' : 'rejected'
    }
    const normalizedHost = (reqHost ?? '').trim().toLowerCase()
    if (normalizedHost !== '' && parsed.host.toLowerCase() === normalizedHost) {
      return 'ok'
    }
  }
  return 'rejected'
}
