import type { LookupAddress } from 'node:dns'
import { lookup as dnsLookup } from 'node:dns/promises'
import * as fsp from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { ARKME_UI_SCRIPT } from '../native-ui.generated.js'
import { buildDesktopBridgeScript, injectDesktopPreviewHead } from './bridge-script.js'
import { sanitizeRelativeEntryPath } from './bundle-store.js'
import {
  MIME_BY_EXT,
  PROXIED_ARCHIVE_MEDIA_PATH_RE,
  SESSION_ID_RE,
  isLoopback,
  sha256Hex,
  type ArkmeDesktopMiniAppRuntimeOptions,
  type DesktopBoundConversationStatsSnapshot,
  type DesktopMiniAppSessionInternal,
} from './types.js'

export interface AvatarProxyHost {
  readonly options: Pick<ArkmeDesktopMiniAppRuntimeOptions, 'avatarDnsLookup' | 'avatarPinnedTransport' | 'fetchAvatar' | 'fetchImpl'>
  readonly fetchImpl: typeof fetch
  readonly inFlightAvatarControls: WeakMap<
    Promise<{ data: Buffer; mimeType: string } | null>,
    { controller: AbortController; waiters: number; settled: boolean }
  >
  getIsolatedPort(): number
  sessionBaseUrl(session: DesktopMiniAppSessionInternal): string
}

export interface IsolatedAssetServerHost {
  readonly options: Pick<ArkmeDesktopMiniAppRuntimeOptions, 'currentUserId' | 'chatArchiveBridge' | 'webPort'>
  readonly sessions: Map<string, DesktopMiniAppSessionInternal>
  readonly extraFrameAncestors: Set<string>
  getIsolatedPort(): number
  hasBoundConversationChatRead(session: DesktopMiniAppSessionInternal): boolean
  getCachedBoundConversationStatsForSession?(
    session: DesktopMiniAppSessionInternal,
  ): Promise<DesktopBoundConversationStatsSnapshot | undefined>
  getBootCacheForSession?(session: DesktopMiniAppSessionInternal): Record<string, string>
  getBootCacheEpochForSession?(session: DesktopMiniAppSessionInternal): number | undefined
}

const BOOTSTRAP_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function sanitizeBootstrapChatStats(
  raw: DesktopBoundConversationStatsSnapshot | undefined,
): DesktopBoundConversationStatsSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  if (raw.session_kind !== 'direct' && raw.session_kind !== 'group' && raw.session_kind !== 'quick_note') {
    return undefined
  }
  if (!Array.isArray(raw.daily_data)) return undefined
  const dailyData: Array<{ date: string; count: number }> = []
  for (const item of raw.daily_data) {
    if (!item || typeof item !== 'object') continue
    const date = typeof item.date === 'string' ? item.date.trim() : ''
    const count = typeof item.count === 'number' && Number.isSafeInteger(item.count) && item.count >= 0 ? item.count : -1
    if (!BOOTSTRAP_DATE_RE.test(date) || count < 0) continue
    dailyData.push({ date, count })
  }
  const messageCount = typeof raw.message_count === 'number' && Number.isSafeInteger(raw.message_count) && raw.message_count >= 0
    ? raw.message_count
    : dailyData.reduce((acc, row) => acc + row.count, 0)
  const activeDays = typeof raw.active_days === 'number' && Number.isSafeInteger(raw.active_days) && raw.active_days >= 0
    ? raw.active_days
    : dailyData.filter((row) => row.count > 0).length
  const mutualActiveDays = typeof raw.mutual_active_days === 'number' && Number.isSafeInteger(raw.mutual_active_days) && raw.mutual_active_days >= 0
    ? raw.mutual_active_days
    : 0
  return {
    session_kind: raw.session_kind,
    message_count: messageCount,
    active_days: activeDays,
    mutual_active_days: mutualActiveDays,
    daily_data: dailyData,
  }
}

const AVATAR_PROXY_MAX_ENTRIES = 128
const AVATAR_PROXY_MAX_TOTAL_BYTES = 24 * 1024 * 1024
const AVATAR_FAILED_CACHE_MAX_ENTRIES = 512
const AVATAR_FAILURE_COOLDOWN_MS = 60_000
const AVATAR_FETCH_TIMEOUT_MS = 5_000
const AVATAR_BATCH_BUDGET_MS = 4_500
const AVATAR_FETCH_CONCURRENCY = 8
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const AVATAR_MAX_REDIRECTS = 3
const PROXIED_AVATAR_PATH_RE = /^_media\/(avatar_[A-Za-z0-9_-]{1,64})$/
const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);/i

const SAFE_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

const AVATAR_BLOCKED_IPV4 = (() => {
  const bl = new BlockList()
  for (const [network, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    bl.addSubnet(network, prefix, 'ipv4')
  }
  return bl
})()

const AVATAR_BLOCKED_IPV6 = (() => {
  const bl = new BlockList()
  for (const [network, prefix] of [
    ['::', 96],
    ['::ffff:0:0:0', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const) {
    bl.addSubnet(network, prefix, 'ipv6')
  }
  return bl
})()

function stripHostBracketsAndZone(hostname: string): string {
  const unbracketed = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
  const zoneIdx = unbracketed.indexOf('%')
  const withoutZone = zoneIdx >= 0 ? unbracketed.slice(0, zoneIdx) : unbracketed
  return withoutZone.toLowerCase().replace(/\.+$/, '')
}

function parseIpv6Hextets(addr: string): number[] | null {
  const lower = addr.toLowerCase()
  const parts = lower.split('::')
  if (parts.length > 2) return null
  const parseSide = (side: string): number[] | null => {
    if (side === '') return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null
        const octets = tok.split('.').map(Number)
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(Number.parseInt(tok, 16))
      }
    }
    return out
  }
  const left = parseSide(parts[0] ?? '')
  const right = parts.length === 2 ? parseSide(parts[1] ?? '') : []
  if (!left || !right) return null
  if (parts.length === 1) return left.length === 8 ? left : null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

const AVATAR_FAKE_IP_IPV4 = (() => {
  const bl = new BlockList()
  // RFC 2544 benchmark block widely used by Clash / Mihomo / Shadowrocket / Surge / Loon / Stash Fake-IP TUN adapters.
  bl.addSubnet('198.18.0.0', 15, 'ipv4')
  return bl
})()

const AVATAR_FAKE_IP_IPV6 = (() => {
  const bl = new BlockList()
  // Dual-stack Fake-IP TUN block (strictly excludes fd00::/8 LAN ULA).
  bl.addSubnet('fc00::', 18, 'ipv6')
  return bl
})()

function isFakeIpTunAddress(address: string): boolean {
  const clean = stripHostBracketsAndZone(address)
  const family = isIP(clean)
  if (family === 4) return AVATAR_FAKE_IP_IPV4.check(clean, 'ipv4')
  if (family === 6) return AVATAR_FAKE_IP_IPV6.check(clean, 'ipv6')
  return false
}

function isBlockedAvatarIp(address: string, options?: { allowHttpsFakeIp?: boolean }): boolean {
  const clean = stripHostBracketsAndZone(address)
  const family = isIP(clean)
  if (family === 4) {
    if (options?.allowHttpsFakeIp && AVATAR_FAKE_IP_IPV4.check(clean, 'ipv4')) return false
    return AVATAR_BLOCKED_IPV4.check(clean, 'ipv4')
  }
  if (family === 6) {
    const hextets = parseIpv6Hextets(clean)
    if (!hextets) return true
    const isIpv4Mapped =
      hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0xffff
    const isWellKnownNat64 =
      hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0
    if (isIpv4Mapped || isWellKnownNat64) {
      const embeddedIpv4 = `${hextets[6]! >> 8}.${hextets[6]! & 0xff}.${hextets[7]! >> 8}.${hextets[7]! & 0xff}`
      return AVATAR_BLOCKED_IPV4.check(embeddedIpv4, 'ipv4')
    }
    if (options?.allowHttpsFakeIp && AVATAR_FAKE_IP_IPV6.check(clean, 'ipv6')) return false
    return AVATAR_BLOCKED_IPV6.check(clean, 'ipv6')
  }
  return true
}

function parseSafeRemoteAvatarUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim()
  if (trimmed === '' || trimmed.length > 4_096) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  const host = stripHostBracketsAndZone(parsed.hostname)
  if (host === '') return null
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return null
  }
  const family = isIP(host)
  if (family === 4 || family === 6) {
    if (isBlockedAvatarIp(host)) return null
  } else if (host.includes(':')) {
    return null
  }
  return parsed
}

async function resolveAndValidateAvatarHost(
  hostname: string,
  signal: AbortSignal,
  customLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
  options?: { protocol?: string },
): Promise<LookupAddress[] | null> {
  if (signal.aborted) return null
  const host = stripHostBracketsAndZone(hostname)
  if (host === '') return null
  const ipFamily = isIP(host)
  if (ipFamily !== 0) {
    // Direct IP literals NEVER qualify for Fake-IP TUN allowance.
    if (isBlockedAvatarIp(host)) return null
    return [{ address: host, family: ipFamily }]
  }
  // Only HTTPS DNS hostnames (where TLS SNI + system X.509 certificate/hostname validation are strictly enforced)
  // may connect through local Fake-IP TUN addresses (198.18.0.0/15, fc00::/18).
  const allowHttpsFakeIp = options?.protocol === 'https:'
  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<null>((resolve) => {
    if (signal.aborted) {
      resolve(null)
      return
    }
    onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const lookupPromise = Promise.resolve()
    .then(() => (customLookup ? customLookup(host) : dnsLookup(host, { all: true, verbatim: true })))
    .catch(() => null)
  try {
    const records = await Promise.race([lookupPromise, abortPromise])
    if (!Array.isArray(records) || records.length === 0 || signal.aborted) return null
    const validated: LookupAddress[] = []
    const seen = new Set<string>()
    for (const rec of records) {
      if (!rec || typeof rec.address !== 'string') return null
      const clean = stripHostBracketsAndZone(rec.address)
      const fam = isIP(clean)
      if (fam === 0 || isBlockedAvatarIp(clean, { allowHttpsFakeIp })) return null
      if (!seen.has(clean)) {
        seen.add(clean)
        validated.push({ address: clean, family: fam })
      }
    }
    // When Fake-IP TUN addresses are present alongside IPv6, prefer IPv4 addresses first
    // so deterministic primary connections and Happy Eyeballs try IPv4 Fake-IP before IPv6.
    if (allowHttpsFakeIp && validated.length > 1 && validated.some((a) => isFakeIpTunAddress(a.address))) {
      validated.sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1))
    }
    return validated
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

interface PinnedAvatarHttpResult {
  status: number
  contentType: string
  location: string
  body: Buffer | null
}

async function fetchAvatarWithPinnedTransport(
  url: URL,
  addresses: readonly LookupAddress[],
  signal: AbortSignal,
  transport?: {
    httpRequest?: typeof http.request
    httpsRequest?: typeof https.request
  },
): Promise<PinnedAvatarHttpResult | null> {
  const primary = addresses[0]
  if (!primary || signal.aborted) return null
  const pinnedLookup: LookupFunction = (_requestedHost, lookupOptions, callback) => {
    if (lookupOptions.all === true) {
      callback(null, addresses.map((a) => ({ address: a.address, family: a.family })))
    } else {
      callback(null, primary.address, primary.family)
    }
  }
  const hostWithoutBrackets = stripHostBracketsAndZone(url.hostname)
  const servername = url.protocol === 'https:' && isIP(hostWithoutBrackets) === 0 ? hostWithoutBrackets : undefined
  const doHttpsRequest = transport?.httpsRequest ?? https.request
  const doHttpRequest = transport?.httpRequest ?? http.request

  return await new Promise<PinnedAvatarHttpResult | null>((resolve) => {
    let settled = false
    let req: http.ClientRequest | undefined
    let activeResponse: IncomingMessage | undefined

    const onAbort = (): void => {
      activeResponse?.destroy()
      req?.destroy(new Error('avatar_fetch_aborted'))
      finish(null)
    }

    const finish = (value: PinnedAvatarHttpResult | null): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }

    signal.addEventListener('abort', onAbort, { once: true })

    const onResponse = (response: IncomingMessage): void => {
      activeResponse = response
      if (settled) {
        response.destroy()
        return
      }
      const status = response.statusCode ?? 0
      const rawCt = response.headers['content-type']
      const contentType = Array.isArray(rawCt) ? (rawCt[0] ?? '') : (rawCt ?? '')
      const rawLoc = response.headers.location
      const location = (Array.isArray(rawLoc) ? (rawLoc[0] ?? '') : (rawLoc ?? '')).trim()

      if (status >= 300 && status < 400) {
        response.destroy()
        finish({ status, contentType, location, body: null })
        return
      }
      if (status < 200 || status >= 300) {
        response.destroy()
        finish(null)
        return
      }
      if (!isAllowedAvatarDeclaredContentType(contentType)) {
        response.destroy()
        finish(null)
        return
      }
      const rawLen = response.headers['content-length']
      const lenStr = (Array.isArray(rawLen) ? (rawLen[0] ?? '') : (rawLen ?? '')).trim()
      if (lenStr !== '') {
        const parsedLen = Number(lenStr)
        if (Number.isFinite(parsedLen) && parsedLen > AVATAR_MAX_BYTES) {
          response.destroy()
          req?.destroy()
          finish(null)
          return
        }
      }

      const chunks: Buffer[] = []
      let total = 0
      response.on('data', (chunk: Buffer | string) => {
        if (settled) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.byteLength
        if (total > AVATAR_MAX_BYTES) {
          response.destroy()
          req?.destroy()
          finish(null)
          return
        }
        chunks.push(buf)
      })
      response.once('end', () => {
        if (settled) return
        if (!response.complete || total === 0) {
          finish(null)
          return
        }
        finish({
          status,
          contentType,
          location,
          body: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total),
        })
      })
      response.once('close', () => {
        if (settled) return
        if (response.complete && total > 0) {
          finish({
            status,
            contentType,
            location,
            body: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total),
          })
        } else {
          finish(null)
        }
      })
      response.once('aborted', () => finish(null))
      response.once('error', () => finish(null))
    }

    const commonHeaders = {
      Accept: 'image/png, image/jpeg, image/webp, image/gif',
      'Accept-Encoding': 'identity',
    }
    try {
      req = url.protocol === 'https:'
        ? doHttpsRequest(
            url,
            {
              method: 'GET',
              lookup: pinnedLookup,
              rejectUnauthorized: true,
              signal,
              ...(servername === undefined ? {} : { servername }),
              headers: commonHeaders,
            },
            onResponse,
          )
        : doHttpRequest(
            url,
            {
              method: 'GET',
              lookup: pinnedLookup,
              signal,
              headers: commonHeaders,
            },
            onResponse,
          )
      req.setTimeout?.(AVATAR_FETCH_TIMEOUT_MS, () => {
        activeResponse?.destroy()
        req?.destroy(new Error('avatar_fetch_timeout'))
        finish(null)
      })
      req.once('error', () => finish(null))
      req.end()
    } catch {
      finish(null)
    }
  })
}

function normalizeMimeHeader(raw: string | undefined): string {
  if (!raw) return ''
  const semi = raw.indexOf(';')
  const base = (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase()
  return base === 'image/jpg' ? 'image/jpeg' : base
}

function isAllowedAvatarDeclaredContentType(raw: string | undefined): boolean {
  const mime = normalizeMimeHeader(raw)
  if (mime === '') return true
  if (SAFE_RASTER_IMAGE_MIMES.has(mime)) return true
  return mime === 'application/octet-stream' || mime === 'binary/octet-stream'
}

function detectSafeRasterImageMime(data: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 &&
    data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    data.length >= 6 &&
    data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38 &&
    (data[4] === 0x37 || data[4] === 0x39) && data[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function normalizeValidatedAvatarPayload(
  payload: { data: Buffer; mimeType: string } | null | undefined,
): { data: Buffer; mimeType: string } | null {
  if (!payload || !Buffer.isBuffer(payload.data)) return null
  if (payload.data.length === 0 || payload.data.length > AVATAR_MAX_BYTES) return null
  if (!isAllowedAvatarDeclaredContentType(payload.mimeType)) return null
  const sniffed = detectSafeRasterImageMime(payload.data)
  if (!sniffed) return null
  return { data: payload.data, mimeType: sniffed }
}

async function readBoundedResponseBody(response: Response, maxBytes: number): Promise<Buffer | null> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const arrBuf = await response.arrayBuffer()
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > maxBytes) return null
    return Buffer.from(arrBuf)
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(Buffer.from(value))
    }
  } catch {
    await reader.cancel().catch(() => {})
    return null
  }
  if (total === 0) return null
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total)
}

function isTraversableJsonObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto === Object.prototype || proto === null) return true
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) {
    return false
  }
  return true
}

const CLOUD_PRESIGNED_MARKER_PARAMS: ReadonlySet<string> = new Set([
  'x-oss-signature',
  'ossaccesskeyid',
  'x-amz-signature',
  'q-signature',
])

const VOLATILE_PRESIGNED_AVATAR_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'x-oss-signature',
  'x-oss-date',
  'x-oss-expires',
  'x-oss-credential',
  'x-oss-security-token',
  'x-oss-signature-version',
  'x-oss-additional-headers',
  'ossaccesskeyid',
  'expires',
  'signature',
  'security-token',
  'x-amz-signature',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-algorithm',
  'x-amz-signedheaders',
  'q-sign-algorithm',
  'q-ak',
  'q-sign-time',
  'q-key-time',
  'q-header-list',
  'q-url-param-list',
  'q-signature',
])

function stableAvatarCacheIdentity(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return rawUrl
    }
    const entries = [...parsed.searchParams.entries()]
    if (entries.length === 0) return rawUrl
    // Require an explicit cloud presigned marker so generic `?signature=...` / `?expires=...` on arbitrary CDNs stay distinct.
    if (!entries.some(([k]) => CLOUD_PRESIGNED_MARKER_PARAMS.has(k.toLowerCase()))) {
      return rawUrl
    }
    const kept = entries
      .filter(([k]) => !VOLATILE_PRESIGNED_AVATAR_QUERY_PARAMS.has(k.toLowerCase()))
      .sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)))
    const clean = new URL(parsed.origin + parsed.pathname)
    for (const [k, v] of kept) {
      clean.searchParams.append(k, v)
    }
    return clean.href
  } catch {
    return rawUrl
  }
}

function computeTeamAgentAvatarToken(record: Record<string, unknown>, rawUrl: string): string {
  const urlHash = sha256Hex(Buffer.from(stableAvatarCacheIdentity(rawUrl), 'utf8'))
  const userId = record.user_id
  if (typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0) {
    return `ta_u${userId}_${urlHash.slice(0, 12)}`
  }
  return `ta_h${urlHash.slice(0, 16)}`
}

export function recordFailedAvatar(session: DesktopMiniAppSessionInternal, rawUrl: string, now: number): void {
  for (const [url, ts] of session.failedAvatarAt.entries()) {
    if (now - ts >= AVATAR_FAILURE_COOLDOWN_MS) {
      session.failedAvatarAt.delete(url)
    }
  }
  if (session.failedAvatarAt.has(rawUrl)) {
    session.failedAvatarAt.delete(rawUrl)
  } else if (session.failedAvatarAt.size >= AVATAR_FAILED_CACHE_MAX_ENTRIES) {
    const oldest = session.failedAvatarAt.keys().next().value
    if (oldest !== undefined) session.failedAvatarAt.delete(oldest)
  }
  session.failedAvatarAt.set(rawUrl, now)
}

export function registerProxiedAvatar(host: AvatarProxyHost, 
  session: DesktopMiniAppSessionInternal,
  token: string,
  rawUrl: string,
  sessionBase: string,
  payload: { data: Buffer; mimeType: string },
): string {
  const assetKey = `avatar_${token}`
  const handleUrl = `${sessionBase}_media/${assetKey}`
  const cacheKey = `${token}|${rawUrl}`
  const newSize = payload.data.length

  const existing = session.proxiedAvatars.get(assetKey)
  if (existing !== undefined) {
    session.proxiedAvatars.delete(assetKey)
    session.proxiedAvatarBytes = Math.max(0, session.proxiedAvatarBytes - existing.data.length)
  }

  while (
    session.proxiedAvatars.size > 0 &&
    (session.proxiedAvatars.size >= AVATAR_PROXY_MAX_ENTRIES ||
      session.proxiedAvatarBytes + newSize > AVATAR_PROXY_MAX_TOTAL_BYTES)
  ) {
    const evictedKey = session.proxiedAvatars.keys().next().value
    if (evictedKey === undefined) break
    const evictedEntry = session.proxiedAvatars.get(evictedKey)
    session.proxiedAvatars.delete(evictedKey)
    if (evictedEntry !== undefined) {
      session.proxiedAvatarBytes = Math.max(0, session.proxiedAvatarBytes - evictedEntry.data.length)
    }
    const evictedSuffix = `/_media/${evictedKey}`
    for (const [hKey, hVal] of session.proxiedAvatarHandles.entries()) {
      if (hVal.endsWith(evictedSuffix)) {
        session.proxiedAvatarHandles.delete(hKey)
      }
    }
  }

  session.proxiedAvatars.set(assetKey, payload)
  session.proxiedAvatarBytes += newSize

  for (const [hKey, hVal] of session.proxiedAvatarHandles.entries()) {
    if (hVal === handleUrl && hKey !== cacheKey) {
      session.proxiedAvatarHandles.delete(hKey)
    }
  }
  session.proxiedAvatarHandles.set(cacheKey, handleUrl)
  session.failedAvatarAt.delete(rawUrl)
  return handleUrl
}

export async function defaultFetchAvatar(host: AvatarProxyHost, 
  rawUrl: string,
  signal?: AbortSignal,
): Promise<{ data: Buffer; mimeType: string } | null> {
  const parsedInitial = parseSafeRemoteAvatarUrl(rawUrl)
  if (!parsedInitial) return null

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error('avatar_fetch_timeout'))
  }, AVATAR_FETCH_TIMEOUT_MS)
  timer.unref?.()

  const onExternalAbort = (): void => {
    controller.abort(signal?.reason)
  }
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      return null
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const useCustomFetch = host.options.fetchImpl !== undefined && host.options.fetchImpl !== globalThis.fetch

  try {
    let currentUrl = parsedInitial
    for (let hop = 0; hop <= AVATAR_MAX_REDIRECTS; hop += 1) {
      // Always validate DNS resolution unconditionally on initial URL and every redirect hop.
      // Only enable HTTPS Fake-IP TUN allowance on the pinned TLS-verified default transport.
      const validatedAddresses = await resolveAndValidateAvatarHost(
        currentUrl.hostname,
        controller.signal,
        host.options.avatarDnsLookup,
        useCustomFetch ? undefined : { protocol: currentUrl.protocol },
      )
      if (!validatedAddresses || validatedAddresses.length === 0 || controller.signal.aborted) {
        return null
      }

      if (useCustomFetch) {
        const response = await host.fetchImpl(currentUrl.href, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            Accept: 'image/png, image/jpeg, image/webp, image/gif',
          },
          signal: controller.signal,
        })

        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => {})
          if (hop >= AVATAR_MAX_REDIRECTS) return null
          const location = response.headers.get('location')?.trim() ?? ''
          if (location === '') return null
          let nextUrl: URL
          try {
            nextUrl = new URL(location, currentUrl)
          } catch {
            return null
          }
          const safeNext = parseSafeRemoteAvatarUrl(nextUrl.href)
          if (!safeNext) return null
          currentUrl = safeNext
          continue
        }

        if (response.status < 200 || response.status >= 300) {
          await response.body?.cancel().catch(() => {})
          return null
        }

        const contentType = response.headers.get('content-type') ?? ''
        if (!isAllowedAvatarDeclaredContentType(contentType)) {
          await response.body?.cancel().catch(() => {})
          return null
        }

        const rawContentLength = response.headers.get('content-length')?.trim() ?? ''
        if (rawContentLength !== '') {
          const parsedLen = Number(rawContentLength)
          if (Number.isFinite(parsedLen) && parsedLen > AVATAR_MAX_BYTES) {
            await response.body?.cancel().catch(() => {})
            return null
          }
        }

        const data = await readBoundedResponseBody(response, AVATAR_MAX_BYTES)
        if (!data || data.length === 0) return null
        return normalizeValidatedAvatarPayload({ data, mimeType: contentType })
      }

      // Production default transport pins the socket to the already-validated DNS records to eliminate DNS rebinding TOCTOU.
      const pinnedRes = await fetchAvatarWithPinnedTransport(
        currentUrl,
        validatedAddresses,
        controller.signal,
        host.options.avatarPinnedTransport,
      )
      if (!pinnedRes) return null
      if (pinnedRes.status >= 300 && pinnedRes.status < 400) {
        if (hop >= AVATAR_MAX_REDIRECTS || pinnedRes.location === '') return null
        let nextUrl: URL
        try {
          nextUrl = new URL(pinnedRes.location, currentUrl)
        } catch {
          return null
        }
        const safeNext = parseSafeRemoteAvatarUrl(nextUrl.href)
        if (!safeNext) return null
        currentUrl = safeNext
        continue
      }
      if (!pinnedRes.body || pinnedRes.body.length === 0) return null
      return normalizeValidatedAvatarPayload({ data: pinnedRes.body, mimeType: pinnedRes.contentType })
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}

export async function fetchSingleAvatar(host: AvatarProxyHost, 
  rawUrl: string,
  signal?: AbortSignal,
): Promise<{ data: Buffer; mimeType: string } | null> {
  if (host.options.fetchAvatar) {
    return await host.options.fetchAvatar(rawUrl, signal)
  }
  return await defaultFetchAvatar(host, rawUrl, signal)
}

export async function fetchAvatarDeduplicated(host: AvatarProxyHost, 
  session: DesktopMiniAppSessionInternal,
  rawUrl: string,
  batchSignal: AbortSignal,
): Promise<{ data: Buffer; mimeType: string } | null> {
  if (batchSignal.aborted) return null

  const dedupKey = stableAvatarCacheIdentity(rawUrl)
  let shared = session.inFlightAvatars.get(dedupKey)
  let state = shared ? host.inFlightAvatarControls.get(shared) : undefined
  if (!shared || !state) {
    const fetchController = new AbortController()
    const newState = { controller: fetchController, waiters: 0, settled: false }
    const promise = Promise.resolve()
      .then(() => fetchSingleAvatar(host, rawUrl, fetchController.signal))
      .then((res) => normalizeValidatedAvatarPayload(res), () => null)
      .finally(() => {
        newState.settled = true
        if (session.inFlightAvatars.get(dedupKey) === promise) {
          session.inFlightAvatars.delete(dedupKey)
        }
      })
    host.inFlightAvatarControls.set(promise, newState)
    session.inFlightAvatars.set(dedupKey, promise)
    shared = promise
    state = newState
  }

  state.waiters += 1
  let onBatchAbort: (() => void) | undefined
  const batchAbortPromise = new Promise<null>((resolve) => {
    if (batchSignal.aborted) {
      resolve(null)
      return
    }
    onBatchAbort = () => resolve(null)
    batchSignal.addEventListener('abort', onBatchAbort, { once: true })
  })

  try {
    return await Promise.race([shared, batchAbortPromise])
  } finally {
    if (onBatchAbort) batchSignal.removeEventListener('abort', onBatchAbort)
    state.waiters = Math.max(0, state.waiters - 1)
    if (state.waiters === 0 && !state.settled && batchSignal.aborted) {
      state.controller.abort(batchSignal.reason)
      if (session.inFlightAvatars.get(dedupKey) === shared) {
        session.inFlightAvatars.delete(dedupKey)
      }
    }
  }
}

export async function proxyTeamAgentResponseAvatars(host: AvatarProxyHost, 
  session: DesktopMiniAppSessionInternal,
  result: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  if (result === null || typeof result !== 'object') return result

  const canServeProxied = host.getIsolatedPort() > 0
  const sessionBase = canServeProxied ? host.sessionBaseUrl(session) : ''

  interface AvatarCandidate {
    cacheKey: string
    stableUrl: string
    token: string
    rawUrl: string
  }

  const candidates = new Map<string, AvatarCandidate>()
  let foundAnyAvatarField = false

  // Iterative explicit-stack collection avoids stack overflow and never stops early at an arbitrary depth.
  {
    const walkSeen = new WeakSet<object>()
    const stack: unknown[] = [result]
    while (stack.length > 0) {
      const node = stack.pop()
      if (node === null || typeof node !== 'object') continue
      if (walkSeen.has(node)) continue
      walkSeen.add(node)
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i -= 1) {
          const item = node[i]
          if (item !== null && typeof item === 'object') stack.push(item)
        }
        continue
      }
      if (!isTraversableJsonObject(node)) continue
      for (const avatarKey of ['avatar_url', 'linked_avatar', 'avatar', 'sender_avatar_url'] as const) {
        const rawAvatar = node[avatarKey]
        if (typeof rawAvatar === 'string') {
          foundAnyAvatarField = true
          const trimmed = rawAvatar.trim()
          if (
            trimmed !== '' &&
            !trimmed.startsWith('phone_avatar://') &&
            !(sessionBase !== '' && trimmed.startsWith(sessionBase)) &&
            !SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)
          ) {
            const stableUrl = stableAvatarCacheIdentity(trimmed)
            const token = computeTeamAgentAvatarToken(node, trimmed)
            const cacheKey = `${token}|${stableUrl}`
            if (!candidates.has(cacheKey)) {
              candidates.set(cacheKey, { cacheKey, stableUrl, token, rawUrl: trimmed })
            }
          }
        }
      }
      const values = Object.values(node)
      for (let i = values.length - 1; i >= 0; i -= 1) {
        const val = values[i]
        if (val !== null && typeof val === 'object') stack.push(val)
      }
    }
  }

  if (!foundAnyAvatarField) return result

  const resolvedHandles = new Map<string, string>()

  const resolveRewrittenAvatarUrl = (record: Record<string, unknown>, rawVal: string): string => {
    const trimmed = rawVal.trim()
    if (trimmed === '') return ''
    if (sessionBase !== '' && trimmed.startsWith(sessionBase)) {
      const rel = trimmed.slice(sessionBase.length)
      const match = PROXIED_AVATAR_PATH_RE.exec(rel)
      if (match && !session.proxiedAvatars.has(match[1]!)) return ''
      return trimmed
    }
    if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return trimmed
    const token = computeTeamAgentAvatarToken(record, trimmed)
    const cacheKey = `${token}|${stableAvatarCacheIdentity(trimmed)}`
    const handle = resolvedHandles.get(cacheKey)
    if (!handle) return ''
    const assetKey = `avatar_${token}`
    if (session.proxiedAvatarHandles.get(cacheKey) !== handle || !session.proxiedAvatars.has(assetKey)) {
      return ''
    }
    return handle
  }

  // Iterative explicit-stack rewrite preserves DAG-shared references, handles Object.create(null), and never leaks deep avatar_url strings.
  const rewriteTree = (root: unknown): unknown => {
    if (root === null || typeof root !== 'object') return root
    const memo = new WeakMap<object, unknown>()
    const makeShell = (obj: object): unknown => {
      if (memo.has(obj)) return memo.get(obj)
      if (Array.isArray(obj)) {
        const out: unknown[] = new Array(obj.length)
        memo.set(obj, out)
        return out
      }
      if (isTraversableJsonObject(obj)) {
        const out: Record<string, unknown> = Object.getPrototypeOf(obj) === null ? Object.create(null) : {}
        memo.set(obj, out)
        return out
      }
      return obj
    }

    const rootOut = makeShell(root)
    if (rootOut === root) return root
    const visited = new WeakSet<object>()
    const stack: Array<{ src: object; dst: unknown }> = [{ src: root, dst: rootOut }]
    while (stack.length > 0) {
      const frame = stack.pop()!
      if (visited.has(frame.src)) continue
      visited.add(frame.src)
      if (Array.isArray(frame.src)) {
        const dstArr = frame.dst as unknown[]
        for (let i = 0; i < frame.src.length; i += 1) {
          const item = frame.src[i]
          if (item !== null && typeof item === 'object') {
            const childOut = makeShell(item)
            dstArr[i] = childOut
            if (childOut !== item && !visited.has(item)) {
              stack.push({ src: item, dst: childOut })
            }
          } else {
            dstArr[i] = item
          }
        }
      } else {
        const srcRec = frame.src as Record<string, unknown>
        const dstRec = frame.dst as Record<string, unknown>
        for (const [k, v] of Object.entries(srcRec)) {
          if ((k === 'avatar_url' || k === 'linked_avatar' || k === 'avatar' || k === 'sender_avatar_url') && typeof v === 'string') {
            dstRec[k] = v.trim().startsWith('phone_avatar://') ? '' : resolveRewrittenAvatarUrl(srcRec, v)
          } else if (v !== null && typeof v === 'object') {
            const childOut = makeShell(v)
            dstRec[k] = childOut
            if (childOut !== v && !visited.has(v)) {
              stack.push({ src: v, dst: childOut })
            }
          } else {
            dstRec[k] = v
          }
        }
      }
    }
    return rootOut
  }

  if (canServeProxied && candidates.size > 0) {
    const now = Date.now()
    const uncachedByUrl = new Map<string, AvatarCandidate[]>()

    for (const candidate of candidates.values()) {
      const assetKey = `avatar_${candidate.token}`
      const expectedHandle = `${sessionBase}_media/${assetKey}`
      const cachedHandle = session.proxiedAvatarHandles.get(candidate.cacheKey)
      const cachedBlob = session.proxiedAvatars.get(assetKey)
      if (cachedHandle === expectedHandle && cachedBlob !== undefined) {
        // Refresh LRU recency on hit
        session.proxiedAvatars.delete(assetKey)
        session.proxiedAvatars.set(assetKey, cachedBlob)
        resolvedHandles.set(candidate.cacheKey, cachedHandle)
        continue
      }
      if (cachedHandle !== undefined) {
        session.proxiedAvatarHandles.delete(candidate.cacheKey)
      }

      const failedAt = session.failedAvatarAt.get(candidate.stableUrl)
      if (failedAt !== undefined) {
        if (now - failedAt < AVATAR_FAILURE_COOLDOWN_MS) {
          continue
        }
        session.failedAvatarAt.delete(candidate.stableUrl)
      }

      if (!parseSafeRemoteAvatarUrl(candidate.rawUrl)) {
        recordFailedAvatar(session, candidate.stableUrl, now)
        continue
      }

      const existingGroup = uncachedByUrl.get(candidate.stableUrl)
      if (existingGroup) {
        existingGroup.push(candidate)
      } else {
        uncachedByUrl.set(candidate.stableUrl, [candidate])
      }
    }

    const fetchGroups = [...uncachedByUrl.entries()]
    if (fetchGroups.length > 0 && !signal?.aborted) {
      const batchController = new AbortController()
      let batchTimedOut = false
      let resolveBudget: (() => void) | undefined
      const budgetDonePromise = new Promise<void>((resolve) => {
        resolveBudget = resolve
      })
      const batchTimer = setTimeout(() => {
        batchTimedOut = true
        batchController.abort(new Error('avatar_batch_budget_exceeded'))
        resolveBudget?.()
      }, AVATAR_BATCH_BUDGET_MS)
      batchTimer.unref?.()

      const onParentAbort = (): void => {
        batchController.abort(signal?.reason)
        resolveBudget?.()
      }
      if (signal) {
        signal.addEventListener('abort', onParentAbort, { once: true })
      }

      const startedUrls = new Set<string>()
      const succeededUrls = new Set<string>()
      let nextIdx = 0
      let batchFinished = false

      const runWorker = async (): Promise<void> => {
        while (!batchFinished && !batchController.signal.aborted) {
          const idx = nextIdx
          nextIdx += 1
          if (idx >= fetchGroups.length) return
          const [stableUrl, group] = fetchGroups[idx]!
          const fetchUrl = group[0]!.rawUrl
          startedUrls.add(stableUrl)
          const validated = await fetchAvatarDeduplicated(host, session, fetchUrl, batchController.signal)
          if (batchFinished) return
          if (validated) {
            succeededUrls.add(stableUrl)
            for (const item of group) {
              const handleUrl = registerProxiedAvatar(host, session, item.token, item.stableUrl, sessionBase, validated)
              resolvedHandles.set(item.cacheKey, handleUrl)
            }
          } else if (!signal?.aborted) {
            recordFailedAvatar(session, stableUrl, Date.now())
          }
        }
      }

      const workerCount = Math.min(AVATAR_FETCH_CONCURRENCY, fetchGroups.length)
      const workersPromise = Promise.all(Array.from({ length: workerCount }, () => runWorker()))
      workersPromise.catch(() => {})

      try {
        await Promise.race([workersPromise, budgetDonePromise])
      } finally {
        batchFinished = true
        clearTimeout(batchTimer)
        if (signal) signal.removeEventListener('abort', onParentAbort)
      }

      if (batchTimedOut && !signal?.aborted) {
        const failTs = Date.now()
        for (const rawUrl of startedUrls) {
          if (!succeededUrls.has(rawUrl)) {
            recordFailedAvatar(session, rawUrl, failTs)
          }
        }
      }
    }
  }

  return rewriteTree(result)
}

export async function handleIsolatedAssetRequest(
  host: IsolatedAssetServerHost,
  req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isLoopback(req.socket.remoteAddress)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Loopback access required')
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    res.end('Method Not Allowed')
    return
  }
  const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
  const prefix = '/miniapp-preview'
  if (!parsedUrl.pathname.startsWith(`${prefix}/`)) {
    res.writeHead(404)
    res.end('Not Found')
    return
  }
  const rest = parsedUrl.pathname.slice(prefix.length + 1)
  const slashIdx = rest.indexOf('/')
  const sessionId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
  const relAsset = slashIdx >= 0 ? rest.slice(slashIdx + 1) : ''

  if (!SESSION_ID_RE.test(sessionId)) {
    res.writeHead(404)
    res.end('Session not found')
    return
  }
  const session = host.sessions.get(sessionId)
  if (!session) {
    res.writeHead(404)
    res.end('Session expired')
    return
  }

  if (relAsset === '__arkme_native_ui__.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : ARKME_UI_SCRIPT)
    return
  }
  if (relAsset === '__arkme_desktop_mp_bridge__.js') {
    const convCtx = session.conversationContext
    const hasChatRead = convCtx ? host.hasBoundConversationChatRead(session) : false
    let bootstrapChatStats: DesktopBoundConversationStatsSnapshot | undefined
    if (
      convCtx &&
      hasChatRead &&
      session.privacyTier !== 'strict_isolated' &&
      (convCtx.kind === 'direct' || convCtx.kind === 'group' || convCtx.kind === 'quick_note') &&
      host.getCachedBoundConversationStatsForSession
    ) {
      try {
        bootstrapChatStats = sanitizeBootstrapChatStats(
          await host.getCachedBoundConversationStatsForSession(session),
        )
      } catch {
        bootstrapChatStats = undefined
      }
    }
    const bootstrap = convCtx
      ? {
          host: 'desktop',
          presentation_state: 'sidebar',
          conversation_kind: convCtx.kind,
          conversation_title: convCtx.title ?? convCtx.titleHint ?? '',
          ...(convCtx.readingDate && hasChatRead ? { reading_date: convCtx.readingDate } : {}),
          ...(bootstrapChatStats ? { chat_stats: bootstrapChatStats } : {}),
        }
      : undefined
    const bootCache = host.getBootCacheForSession?.(session)
    const bootCacheEpoch = host.getBootCacheEpochForSession?.(session)
    const js = buildDesktopBridgeScript(sessionId, session.launchParams, session.display, {
      isSystemApp: session.trustTier === 'system',
      ...(session.privacyTier ? { privacyTier: session.privacyTier } : {}),
      ...(bootstrap ? { bootstrap } : {}),
      ...(bootCache && Object.keys(bootCache).length > 0 ? { bootCache } : {}),
      ...(typeof bootCacheEpoch === 'number' ? { bootCacheEpoch } : {}),
    })
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : js)
    return
  }
  const proxiedAvatarMatch = PROXIED_AVATAR_PATH_RE.exec(relAsset)
  if (proxiedAvatarMatch) {
    const avatarKey = proxiedAvatarMatch[1]!
    const entry = session.proxiedAvatars.get(avatarKey)
    if (!entry) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : 'Not Found')
      return
    }
    // Refresh LRU recency on hit
    session.proxiedAvatars.delete(avatarKey)
    session.proxiedAvatars.set(avatarKey, entry)
    res.writeHead(200, {
      'Content-Type': entry.mimeType,
      'Content-Length': String(entry.data.length),
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    })
    res.end(req.method === 'HEAD' ? undefined : entry.data)
    return
  }
  const proxiedArchiveMatch = PROXIED_ARCHIVE_MEDIA_PATH_RE.exec(relAsset)
  if (proxiedArchiveMatch) {
    const archiveKey = proxiedArchiveMatch[1]!
    const mediaEntry = session.archiveMediaRefs.get(archiveKey)
    const liveUserId = await host.options.currentUserId().catch(() => undefined)
    if (
      session.destroyed ||
      host.sessions.get(sessionId) !== session ||
      !mediaEntry ||
      !host.options.chatArchiveBridge ||
      (session.userId !== undefined && liveUserId !== session.userId)
    ) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : 'Not Found')
      return
    }
    const ctrl = new AbortController()
    session.archiveMediaControllers.add(ctrl)
    try {
      const payload = await host.options.chatArchiveBridge.readArchiveMedia(mediaEntry.opaqueRef, ctrl.signal)
      if (ctrl.signal.aborted || session.destroyed || host.sessions.get(sessionId) !== session) {
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
          res.end(req.method === 'HEAD' ? undefined : 'Session expired')
        }
        return
      }
      if (!payload || payload.data.length === 0) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(req.method === 'HEAD' ? undefined : 'Not Found')
        return
      }
      res.writeHead(200, {
        'Content-Type': payload.mimeType,
        'Content-Length': String(payload.data.length),
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(req.method === 'HEAD' ? undefined : payload.data)
    } catch {
      if (ctrl.signal.aborted || session.destroyed || host.sessions.get(sessionId) !== session) {
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
          res.end(req.method === 'HEAD' ? undefined : 'Session expired')
        }
        return
      }
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : 'Media Unavailable')
    } finally {
      session.archiveMediaControllers.delete(ctrl)
    }
    return
  }

  let safeRel: string
  try {
    safeRel = sanitizeRelativeEntryPath(relAsset === '' ? session.entry : decodeURIComponent(relAsset))
  } catch {
    res.writeHead(400)
    res.end('Invalid asset path')
    return
  }

  // Reject direct top-level browser navigation to the MiniApp HTML entry (must be embedded in Desktop Player iframe).
  const secFetchDest = String(req.headers['sec-fetch-dest'] ?? '').trim().toLowerCase()
  if (safeRel === session.entry && secFetchDest !== '' && secFetchDest !== 'iframe') {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('MiniApp preview can only be opened inside the Arkme Desktop Player iframe')
    return
  }

  const sessionSignal = session.lifecycleController.signal
  const isSessionStillLive = (): boolean => !session.destroyed && !sessionSignal.aborted && host.sessions.get(sessionId) === session
  const sendSessionExpired = (): void => {
    if (res.writableEnded || res.destroyed) return
    res.writeHead(404)
    res.end('Session expired')
  }
  const fullPath = path.resolve(session.rootDir, safeRel)
  const relative = path.relative(session.rootDir, fullPath)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(404)
    res.end('Not Found')
    return
  }
  let realAsset: string
  try {
    const fileStat = await fsp.stat(fullPath)
    if (!isSessionStillLive()) { sendSessionExpired(); return }
    if (!fileStat.isFile()) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    realAsset = await fsp.realpath(fullPath)
    if (!isSessionStillLive()) { sendSessionExpired(); return }
  } catch {
    if (!isSessionStillLive()) { sendSessionExpired(); return }
    res.writeHead(404)
    res.end('Not Found')
    return
  }
  const realRel = path.relative(session.rootDir, realAsset)
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    res.writeHead(403)
    res.end('Forbidden')
    return
  }

  const ext = path.extname(safeRel).toLowerCase()
  const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream'
  const sessionBase = `http://127.0.0.1:${host.getIsolatedPort()}${prefix}/${sessionId}/`
  const frameAncestors = [...new Set([
    `http://127.0.0.1:${host.options.webPort}`,
    `http://localhost:${host.options.webPort}`,
    ...host.extraFrameAncestors,
  ])].join(' ')
  const csp = [
    `default-src ${sessionBase}`,
    `script-src ${sessionBase}`,
    `style-src 'unsafe-inline' ${sessionBase}`,
    `img-src data: blob: ${sessionBase}`,
    `font-src data: ${sessionBase}`,
    `connect-src ${sessionBase}`,
    "object-src 'none'",
    "base-uri 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ')

  if (safeRel === session.entry && (ext === '.html' || ext === '.htm')) {
    const themeParam = parsedUrl.searchParams.get('theme')
    const themeMode: 'light' | 'dark' =
      themeParam === 'dark'
        ? 'dark'
        : themeParam === 'light'
          ? 'light'
          : session.display?.theme === 'dark'
            ? 'dark'
            : 'light'
    let rawHtml: string
    try {
      rawHtml = await fsp.readFile(realAsset, { encoding: 'utf8', signal: sessionSignal })
    } catch {
      if (!isSessionStillLive()) { sendSessionExpired(); return }
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    if (!isSessionStillLive()) { sendSessionExpired(); return }
    const html = injectDesktopPreviewHead(rawHtml, session.display, themeMode, session.privacyTier)
    if (res.writableEnded || res.destroyed) return
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Security-Policy': csp,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : html)
    return
  }

  let body: Buffer
  try {
    body = await fsp.readFile(realAsset, { signal: sessionSignal })
  } catch {
    if (!isSessionStillLive()) { sendSessionExpired(); return }
    res.writeHead(404)
    res.end('Not Found')
    return
  }
  if (!isSessionStillLive()) { sendSessionExpired(); return }
  if (res.writableEnded || res.destroyed) return
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Security-Policy': csp,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}
