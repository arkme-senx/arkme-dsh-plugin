// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：桌面端官方系统小程序 account-devices 宿主桥接与安全门禁)
// Host-side bridge for the verified `account-devices` System MiniApp (`mp.systemAccount.*`).
// Enforces authoritative target resolution, devices.Mutation (session_ref + revision + request_id),
// desktop self-lock / self-logout safety, bounded concurrency, and OAuth HTTP 204 / bare JSON handling.

import { createHash } from 'node:crypto'
import type {
  SystemAccountTransportRequest,
  SystemAccountTransportResponse,
} from '../services/login-devices-service.js'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const MAX_MUTE_QUERY_DESKTOPS = 8
const MAX_BATCH_CLIENT_IDS = 50
const MAX_BATCH_CONCURRENCY = 4
const MAX_RECOGNIZABLE_DEVICES = 180
const MAX_UNNAMED_DEVICES = 120
const MAX_AUDIT_LIMIT = 100
const MAX_EVENTS_RETURN = 120
const MAX_TRUSTED_RETURN = 250
const DEVICE_CONTROL_COMMAND_TTL_MS = 5 * 60 * 1000
const REF_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export interface SystemAccountServicePorts {
  systemAccountTransport(
    request: SystemAccountTransportRequest,
    signal?: AbortSignal,
  ): Promise<SystemAccountTransportResponse>
  extensionPost<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T>
  lockDevice(): Promise<unknown>
  logout(): Promise<unknown>
}

export interface SystemAccountSummaryPayload {
  total: number
  mobile: number
  desktop: number
  web: number
  onlineDesktops: number
  lockedDesktops: number
  pendingUnlocks: number
  headless: number
  headlessActive24h: number
  title: string
  subtitle?: string
  badgeText?: string
  serverTimeMs: number
}

export interface SystemAccountPreparedAction {
  kind:
    | 'controlDesktop'
    | 'logoutDevice'
    | 'logoutDevicesBatch'
    | 'forgetDevice'
    | 'forgetDevicesBatch'
    | 'revokeExternalCredential'
  title: string
  summary: string
  itemCount: number
  isDestructive: boolean
  /** Canonical fingerprint bound to the confirmation token (prevents parameter swap / TOCTOU). */
  bindingKey: string
  payload: Record<string, unknown>
}

export interface DesktopMiniAppSystemAccountBridge {
  getSummary(expectedUserId?: number, signal?: AbortSignal): Promise<SystemAccountSummaryPayload>
  getSnapshot(input: { forceRefresh?: boolean; expectedUserId?: number }, signal?: AbortSignal): Promise<Record<string, unknown>>
  setDesktopMute(input: { desktopClientId: number; enabled: boolean; expectedUserId?: number }, signal?: AbortSignal): Promise<Record<string, unknown>>
  prepareControlDesktop(
    input: { instanceId: string; kind: 'lock' | 'unlock' | 'logout'; deviceName?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeControlDesktop(
    prepared: SystemAccountPreparedAction,
    requestId: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prepareLogoutDevice(
    input: { clientId: number; deviceName?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeLogoutDevice(
    prepared: SystemAccountPreparedAction,
    requestId: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prepareLogoutDevicesBatch(
    input: { clientIds: unknown; deviceName?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeLogoutDevicesBatch(
    prepared: SystemAccountPreparedAction,
    requestIdSeed: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prepareForgetDevice(
    input: { clientId: number; deviceName?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeForgetDevice(
    prepared: SystemAccountPreparedAction,
    requestId: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prepareForgetDevicesBatch(
    input: { clientIds: unknown; deviceName?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeForgetDevicesBatch(
    prepared: SystemAccountPreparedAction,
    requestIdSeed: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  prepareRevokeExternalCredential(
    input: { kind: string; credentialId: string; name?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<SystemAccountPreparedAction>
  executeRevokeExternalCredential(
    prepared: SystemAccountPreparedAction,
    requestId: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  listAccessAudit(
    input: { days?: number; clientId?: number; category?: string; limit?: number; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  listEvents(input: { limit?: number; expectedUserId?: number }, signal?: AbortSignal): Promise<Record<string, unknown>>
  listTrusted(input: { expectedUserId?: number }, signal?: AbortSignal): Promise<Record<string, unknown>>
}

export class SystemAccountBridgeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'SystemAccountBridgeError'
  }
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
}

function asStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return fallback
}

function asBool(value: unknown): boolean {
  return value === true
}

function deriveMutationRequestId(seed: string, suffix = ''): string {
  const hash = createHash('sha256').update(`sysacc:req:v1:${seed}:${suffix}`).digest('hex').slice(0, 32)
  return `dsh_${hash}`
}

function resolveAuthoritativeDeviceName(row: Record<string, unknown>, fallback?: string): string {
  const display = asStr(row.display_name)
  const name = asStr(row.name)
  const groupLabel = asStr(row.device_group_label)
  const hint = asStr(fallback)
  const generic = new Set(['', '设备', '未知设备', '未知', 'device', 'unknown'])
  if (name && !generic.has(name.toLowerCase())) return name
  if (display && !generic.has(display.toLowerCase())) return display
  if (groupLabel && !generic.has(groupLabel.toLowerCase())) return groupLabel
  if (hint) return hint
  const cid = asInt(row.client_id)
  return cid > 0 ? `设备 #${cid}` : '该设备'
}

/**
 * Pure session-classification policy matching iOS `AccountDeviceSessionPolicy.classifyDesktopEligibility`.
 * Explicitly recognizes raw (`cli_agent`, `dev_skill`, `headless_token`) and normalized (`cli`) headless kinds
 * so macOS CLI/script tokens are never misclassified as interactive desktops.
 */
export function classifyDesktopEligibility(input: {
  effectiveClientKind: string
  isHeadlessFlag: boolean
  platform: string
  hasDesktopControlPayload: boolean
}): { isHeadless: boolean; isDesktop: boolean } {
  const kind = input.effectiveClientKind.trim().toLowerCase()
  const plat = input.platform.trim().toLowerCase()
  const isHeadless =
    input.isHeadlessFlag ||
    kind === 'cli' ||
    kind === 'cli_agent' ||
    kind === 'dev_skill' ||
    kind === 'headless_token'
  if (isHeadless) {
    return { isHeadless: true, isDesktop: false }
  }
  const isDesktop =
    kind === 'desktop_app' ||
    plat === 'macos' ||
    plat === 'windows' ||
    plat === 'linux' ||
    input.hasDesktopControlPayload
  return { isHeadless: false, isDesktop }
}

/**
 * Limits per-desktop mobile-mute RPC fan-out to online desktops or desktops active within `recentWindowMs`.
 */
export function shouldQueryDesktopMute(
  isOnline: boolean,
  lastAccessAtMs: number,
  nowMs: number,
  recentWindowMs = SEVEN_DAYS_MS,
): boolean {
  if (isOnline) return true
  if (lastAccessAtMs <= 0 || nowMs <= 0) return false
  const normalizedLast = lastAccessAtMs < 10_000_000_000 ? lastAccessAtMs * 1000 : lastAccessAtMs
  const normalizedNow = nowMs < 10_000_000_000 ? nowMs * 1000 : nowMs
  return normalizedNow - normalizedLast <= recentWindowMs
}

/**
 * Normalizes, deduplicates, caps (`limit`), and strictly excludes the current device from batch mutations.
 */
export function normalizeBatchClientIds(
  raw: unknown,
  excludingCurrentClientId: number | undefined,
  limit = MAX_BATCH_CLIENT_IDS,
): number[] {
  if (!Array.isArray(raw) || limit <= 0) return []
  const seen = new Set<number>()
  const out: number[] = []
  for (const item of raw) {
    const cid = asInt(item)
    if (cid <= 0) continue
    if (excludingCurrentClientId !== undefined && excludingCurrentClientId > 0 && cid === excludingCurrentClientId) {
      continue
    }
    if (!seen.has(cid)) {
      seen.add(cid)
      out.push(cid)
      if (out.length >= limit) break
    }
  }
  return out
}

export async function runBoundedBatch<T>(
  items: readonly T[],
  maxConcurrent: number,
  operation: (item: T) => Promise<void>,
  shouldAbort?: (error: unknown) => boolean,
): Promise<{ succeeded: number; failedItems: T[] }> {
  if (items.length === 0) return { succeeded: 0, failedItems: [] }
  const limit = Math.max(1, Math.min(maxConcurrent, items.length))
  let nextIndex = 0
  let succeeded = 0
  let fatalError: unknown
  let hasFatalError = false
  const failedItems: T[] = []
  const worker = async () => {
    while (nextIndex < items.length && !hasFatalError) {
      const idx = nextIndex
      nextIndex += 1
      const target = items[idx]!
      try {
        await operation(target)
        succeeded += 1
      } catch (error) {
        if (shouldAbort?.(error)) {
          if (!hasFatalError) {
            hasFatalError = true
            fatalError = error
          }
          return
        }
        failedItems.push(target)
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()))
  if (hasFatalError) {
    throw fatalError
  }
  return { succeeded, failedItems }
}

/**
 * Normalizes backend `/api/v1/login-devices/overview` into the flat contract consumed by `account-devices`
 * (matching iOS `NativeSystemAccountBridgeHandler.getSnapshot` & v9 parity spec).
 */
export function normalizeOverviewSnapshot(input: {
  rawOverview: Record<string, unknown>
  apiKeys: Record<string, unknown>[]
  oauthGrants: Record<string, unknown>[]
  muteByClientId: ReadonlyMap<number, boolean>
  nowMs?: number
}): {
  snapshot: Record<string, unknown>
  muteCandidateClientIds: number[]
} {
  const overview: Record<string, unknown> = { ...input.rawOverview }
  const serverNowMs = asInt(overview.server_time) || (input.nowMs ?? Date.now())
  const rawDevices = Array.isArray(overview.devices)
    ? asArray(overview.devices)
    : Array.isArray(overview.items)
      ? asArray(overview.items)
      : undefined

  const muteCandidateClientIds: number[] = []

  if (rawDevices) {
    const normalizedObjs: Record<string, unknown>[] = []
    for (const item of rawDevices) {
      const obj: Record<string, unknown> = { ...item }
      const effKind = asStr(obj.effective_client_kind) || asStr(obj.client_kind)
      if (effKind) {
        obj.client_kind = effKind === 'cli_agent' ? 'cli' : effKind
      }
      if (obj.last_access_at === undefined && obj.last_seen_at !== undefined) {
        obj.last_access_at = obj.last_seen_at
      }
      if (obj.last_access_service === undefined && obj.last_service !== undefined) {
        obj.last_access_service = obj.last_service
      }
      if (obj.last_access_category === undefined && obj.last_category !== undefined) {
        obj.last_access_category = obj.last_category
      }
      if (obj.access_count_24h === undefined && obj.calls_today !== undefined) {
        obj.access_count_24h = obj.calls_today
      }

      const platformLower = asStr(obj.platform).toLowerCase()
      const dcRaw = obj.desktop_control
      const dc = dcRaw && typeof dcRaw === 'object' && !Array.isArray(dcRaw)
        ? (dcRaw as Record<string, unknown>)
        : undefined
      const { isDesktop } = classifyDesktopEligibility({
        effectiveClientKind: effKind,
        isHeadlessFlag: asBool(obj.is_headless),
        platform: platformLower,
        hasDesktopControlPayload: dc !== undefined,
      })

      if (isDesktop) {
        let dcSessionId = asStr(obj.desktop_instance_id)
        let dcOnline = asStr(obj.presence) === 'online'
        let dcLocked = false
        let dcPendingUnlock = false
        if (dc) {
          const sid = asStr(dc.session_id)
          if (sid) dcSessionId = sid
          if (dc.online === true || asStr(dc.session_state) === 'online') dcOnline = true
          if (asStr(dc.actual_lock) === 'locked') dcLocked = true
          if (dc.can_confirm === true) dcPendingUnlock = true
        }
        if (dcSessionId) {
          obj.desktop_instance_id = dcSessionId
        }
        obj.desktop_online = dcOnline
        obj.desktop_locked = dcLocked
        obj.desktop_pending_unlock = dcPendingUnlock
        const cid = asInt(obj.client_id)
        const lastAccessMs = asInt(obj.last_access_at)
        if (
          cid > 0 &&
          muteCandidateClientIds.length < MAX_MUTE_QUERY_DESKTOPS &&
          shouldQueryDesktopMute(dcOnline, lastAccessMs, serverNowMs)
        ) {
          muteCandidateClientIds.push(cid)
        }
      } else {
        delete obj.desktop_instance_id
        obj.desktop_online = false
        obj.desktop_locked = false
        obj.desktop_pending_unlock = false
        obj.desktop_mute_enabled = false
      }

      // Strip redundant / verbose wire keys so high-session accounts stay compact.
      delete obj.desktop_control
      delete obj.effective_client_kind
      delete obj.last_seen_at
      delete obj.last_active_at
      delete obj.last_service
      delete obj.last_category
      delete obj.last_route
      delete obj.calls_today
      delete obj.login_user_agent
      delete obj.login_ip
      delete obj.session_ref
      delete obj.revision
      delete obj.notifications_supported
      delete obj.presence
      if (asStr(obj.client_env)) {
        delete obj.last_user_agent
      }
      normalizedObjs.push(obj)
    }

    const boundedRecognizable: Record<string, unknown>[] = []
    const boundedUnnamed: Record<string, unknown>[] = []
    for (const obj of normalizedObjs) {
      const isLegacyOrUnnamed =
        (asBool(obj.is_unnamed_legacy) || asBool(obj.is_unclassified_legacy)) && !asBool(obj.is_current)
      if (isLegacyOrUnnamed) {
        if (boundedUnnamed.length < MAX_UNNAMED_DEVICES) boundedUnnamed.push(obj)
      } else {
        if (boundedRecognizable.length < MAX_RECOGNIZABLE_DEVICES) boundedRecognizable.push(obj)
      }
    }
    const selected = [...boundedRecognizable, ...boundedUnnamed].map((obj) => {
      const cid = asInt(obj.client_id)
      const muted = input.muteByClientId.get(cid)
      return muted === undefined ? obj : { ...obj, desktop_mute_enabled: muted }
    })

    delete overview.items
    overview.devices = selected
    const truncated = Math.max(0, normalizedObjs.length - selected.length)
    if (truncated > 0) {
      overview.truncated_device_count = truncated
    }
  }

  const manualApiKeyCount = input.apiKeys.filter((k) => k.is_managed !== true).length
  const counts = asObj(overview.counts)
  if (Object.keys(counts).length > 0) {
    const nextCounts: Record<string, unknown> = { ...counts }
    if (nextCounts.desktop_online === undefined && nextCounts.online_desktops !== undefined) {
      nextCounts.desktop_online = nextCounts.online_desktops
    }
    if (nextCounts.desktop_locked === undefined && nextCounts.locked_desktops !== undefined) {
      nextCounts.desktop_locked = nextCounts.locked_desktops
    }
    if (nextCounts.desktop_pending_unlock === undefined && nextCounts.pending_unlocks !== undefined) {
      nextCounts.desktop_pending_unlock = nextCounts.pending_unlocks
    }
    if (nextCounts.headless_active_24h === undefined && nextCounts.active_headless_count !== undefined) {
      nextCounts.headless_active_24h = nextCounts.active_headless_count
    }
    nextCounts.api_keys = manualApiKeyCount
    nextCounts.oauth_grants = input.oauthGrants.length
    overview.counts = nextCounts
  }

  overview.api_keys = input.apiKeys
  overview.oauth_grants = input.oauthGrants

  return { snapshot: overview, muteCandidateClientIds }
}

interface ResolvedMutationRow {
  clientId: number
  sessionRef: string
  revision: number
  isCurrent: boolean
  name: string
  desktopControl?: {
    sessionId: string
    lockCycle: string
    operationId: string
    canConfirm: boolean
    online: boolean
  }
}

function isFatalAuthOrAccountError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const rec = error as { code?: unknown; httpStatus?: unknown }
  if (rec.code === 'login-devices-account-changed' || rec.code === 'account_changed' || rec.code === 'auth_required') {
    return true
  }
  return rec.httpStatus === 401
}

function isDeviceControlActorFallbackError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if (isFatalAuthOrAccountError(error)) return false
  const rec = error as { name?: unknown; code?: unknown; httpStatus?: unknown }
  if (rec.name === 'AbortError' || rec.name === 'TimeoutError') return false
  const status = typeof rec.httpStatus === 'number' ? rec.httpStatus : undefined
  // Only fall back when the server explicitly rejects the desktop actor/instance with a 4xx business error
  // (e.g. unregistered desktop control actor or ended instance), never on timeouts, network failures, or 5xx.
  return status === 400 || status === 403 || status === 404
}

function extractOverviewRows(overviewData: Record<string, unknown>): ResolvedMutationRow[] {
  const raw = Array.isArray(overviewData.items)
    ? asArray(overviewData.items)
    : Array.isArray(overviewData.devices)
      ? asArray(overviewData.devices)
      : []
  const out: ResolvedMutationRow[] = []
  for (const row of raw) {
    const clientId = asInt(row.client_id)
    if (clientId <= 0) continue
    const dcRaw = asObj(row.desktop_control)
    const dcSessionId = asStr(dcRaw.session_id) || asStr(row.control_session_id) || asStr(row.desktop_instance_id)
    out.push({
      clientId,
      sessionRef: asStr(row.session_ref),
      revision: asInt(row.revision),
      isCurrent: asBool(row.is_current),
      name: resolveAuthoritativeDeviceName(row),
      ...(dcSessionId
        ? {
            desktopControl: {
              sessionId: dcSessionId,
              lockCycle: asStr(dcRaw.lock_cycle),
              operationId: asStr(asObj(dcRaw.operation).id),
              canConfirm: asBool(dcRaw.can_confirm),
              online: asStr(row.presence) === 'online' || asBool(dcRaw.online) || asStr(dcRaw.session_state) === 'online',
            },
          }
        : {}),
    })
  }
  return out
}

export function createDesktopSystemAccountBridge(
  ports: SystemAccountServicePorts,
): DesktopMiniAppSystemAccountBridge {
  const fetchOverview = async (expectedUserId?: number, signal?: AbortSignal) =>
    await ports.systemAccountTransport(
      {
        action: 'post',
        target: 'auth',
        path: '/api/v1/login-devices/overview',
        body: {},
        includeDeviceInstance: true,
        timeoutMs: 10_000,
        ...(expectedUserId !== undefined ? { expectedUserId } : {}),
      },
      signal,
    )

  const fetchTrustedRaw = async (expectedUserId?: number, signal?: AbortSignal) =>
    await ports.systemAccountTransport(
      {
        action: 'post',
        target: 'auth',
        path: '/api/v1/login-devices/trusted',
        body: {},
        timeoutMs: 10_000,
        ...(expectedUserId !== undefined ? { expectedUserId } : {}),
      },
      signal,
    )

  const fetchOpenApiKeys = async (
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<{ items: Record<string, unknown>[]; failed: boolean }> => {
    try {
      const res = await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'openapi',
          path: '/api/v1/platform/api-key/list',
          body: { cursor: '', limit: 50 },
          timeoutMs: 8_000,
          ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        },
        signal,
      )
      return { items: asArray(res.data.items), failed: false }
    } catch (error) {
      if (isFatalAuthOrAccountError(error)) throw error
      return { items: [], failed: true }
    }
  }

  const fetchOAuthGrants = async (
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<{ items: Record<string, unknown>[]; failed: boolean }> => {
    try {
      const res = await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'openapi',
          path: '/oauth/grants/list',
          body: {},
          rawJson: true,
          timeoutMs: 8_000,
          ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        },
        signal,
      )
      if (Array.isArray(res.data.grants)) return { items: asArray(res.data.grants), failed: false }
      const nested = asObj(res.data.data)
      if (Array.isArray(nested.grants)) return { items: asArray(nested.grants), failed: false }
      if (Array.isArray(res.data.items)) return { items: asArray(res.data.items), failed: false }
      return { items: [], failed: false }
    } catch (error) {
      if (isFatalAuthOrAccountError(error)) throw error
      return { items: [], failed: true }
    }
  }

  const getDesktopMute = async (
    desktopClientId: number,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<boolean | undefined> => {
    try {
      const res = await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'push',
          path: '/api/v1/emas/get-desktop-mute',
          body: { desktop_client_id: desktopClientId },
          timeoutMs: 6_000,
          ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        },
        signal,
      )
      return res.data.enabled === true || res.data.muted === true
    } catch (error) {
      if (isFatalAuthOrAccountError(error)) throw error
      // Preserve undefined on transient failure instead of misreporting a muted desktop as unmuted.
      return undefined
    }
  }

  const applyLoginDeviceMutation = async (
    kind: 'logout' | 'forget',
    target: { clientId: number; sessionRef: string; revision: number },
    requestId: string,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (target.clientId <= 0 || target.revision < 1 || !REF_PATTERN.test(target.sessionRef)) {
      throw new SystemAccountBridgeError('conflict', '设备状态已变化，请刷新后重试')
    }
    const safeRequestId = REF_PATTERN.test(requestId) ? requestId : deriveMutationRequestId(requestId, `${kind}:${target.clientId}`)
    try {
      await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'auth',
          path: `/api/v1/login-devices/${kind}`,
          body: {
            client_id: target.clientId,
            session_ref: target.sessionRef,
            revision: target.revision,
            request_id: safeRequestId,
          },
          timeoutMs: 10_000,
          ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        },
        signal,
      )
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus
      if (status === 409) {
        throw new SystemAccountBridgeError('conflict', '设备状态已变化，请刷新后重试')
      }
      throw error
    }
  }

  const logoutSelf = async (expectedUserId?: number, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    // Attempt server-side session revocation (with one transient retry) before clearing local credentials.
    // Even if server revocation fails due to network outage, always clear local credentials and surface
    // `server_revoked: false` so the MiniApp/user knows to revoke on another device if needed.
    let serverRevoked = false
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) {
        throw new SystemAccountBridgeError('aborted', '退出登录请求已取消')
      }
      try {
        await ports.systemAccountTransport(
          {
            action: 'post',
            target: 'auth',
            path: '/api/v1/auth/logout',
            body: {},
            timeoutMs: 8_000,
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          },
          signal,
        )
        serverRevoked = true
        break
      } catch (error) {
        if (signal?.aborted) {
          throw error
        }
        const rec = error as { name?: unknown; code?: unknown; httpStatus?: unknown }
        if (rec?.name === 'AbortError' || rec?.code === 'login-devices-account-changed') {
          throw error
        }
        if (rec?.httpStatus === 401) {
          serverRevoked = true
          break
        }
      }
    }
    await ports.logout()
    return {
      ok: true,
      is_current: true,
      server_revoked: serverRevoked,
      ...(serverRevoked
        ? {}
        : { warning: '本机已退出登录，但服务端会话吊销失败，请在手机端「登录设备与授权」再次确认下线' }),
    }
  }

  return {
    async getSummary(expectedUserId?: number, signal?: AbortSignal): Promise<SystemAccountSummaryPayload> {
      const res = await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'auth',
          path: '/api/v1/login-devices/summary',
          body: {},
          includeDeviceInstance: true,
          timeoutMs: 8_000,
          ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        },
        signal,
      )
      const counts = asObj(res.data.counts)
      const settings = asObj(res.data.settings_surface)
      const badges = asArray(settings.badges)
      const firstBadgeText = badges.length > 0 ? asStr(badges[0]?.text) : ''
      const badgeText = asStr(settings.value_text) || asStr(settings.badge_text) || firstBadgeText || undefined
      const subtitle = asStr(settings.subtitle) || undefined
      return {
        total: asInt(counts.total),
        mobile: asInt(counts.mobile),
        desktop: asInt(counts.desktop),
        web: asInt(counts.web),
        onlineDesktops: asInt(counts.online_desktops ?? counts.desktop_online),
        lockedDesktops: asInt(counts.locked_desktops ?? counts.desktop_locked),
        pendingUnlocks: asInt(counts.pending_unlocks ?? counts.desktop_pending_unlock),
        headless: asInt(counts.headless),
        headlessActive24h: asInt(counts.active_headless_count ?? counts.headless_active_24h),
        title: asStr(settings.title) || '登录设备与授权',
        ...(subtitle ? { subtitle } : {}),
        ...(badgeText ? { badgeText } : {}),
        serverTimeMs: asInt(res.data.server_time ?? res.data.server_time_ms),
      }
    },

    async getSnapshot(input, signal) {
      const [overviewRes, apiKeysRes, oauthGrantsRes] = await Promise.all([
        fetchOverview(input.expectedUserId, signal),
        fetchOpenApiKeys(input.expectedUserId, signal),
        fetchOAuthGrants(input.expectedUserId, signal),
      ])
      const sectionsFailed: string[] = []
      if (apiKeysRes.failed) sectionsFailed.push('api_keys')
      if (oauthGrantsRes.failed) sectionsFailed.push('oauth_grants')

      const firstPass = normalizeOverviewSnapshot({
        rawOverview: overviewRes.data,
        apiKeys: apiKeysRes.items,
        oauthGrants: oauthGrantsRes.items,
        muteByClientId: new Map(),
      })

      if (firstPass.muteCandidateClientIds.length === 0) {
        return sectionsFailed.length > 0
          ? { ...firstPass.snapshot, sections_failed: sectionsFailed }
          : firstPass.snapshot
      }

      const muteMap = new Map<number, boolean>()
      let anyMuteFailed = false
      await Promise.all(
        firstPass.muteCandidateClientIds.map(async (cid) => {
          const muted = await getDesktopMute(cid, input.expectedUserId, signal)
          if (muted === undefined) {
            anyMuteFailed = true
            return
          }
          muteMap.set(cid, muted)
        }),
      )
      if (anyMuteFailed) sectionsFailed.push('desktop_mute')

      const secondPass = normalizeOverviewSnapshot({
        rawOverview: overviewRes.data,
        apiKeys: apiKeysRes.items,
        oauthGrants: oauthGrantsRes.items,
        muteByClientId: muteMap,
      })
      return sectionsFailed.length > 0
        ? { ...secondPass.snapshot, sections_failed: sectionsFailed }
        : secondPass.snapshot
    },

    async setDesktopMute(input, signal) {
      if (!Number.isSafeInteger(input.desktopClientId) || input.desktopClientId <= 0) {
        throw new SystemAccountBridgeError('invalid_request', 'desktop_client_id 无效')
      }
      await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'push',
          path: '/api/v1/emas/set-desktop-mute',
          body: { desktop_client_id: input.desktopClientId, enabled: input.enabled === true },
          timeoutMs: 8_000,
          ...(input.expectedUserId !== undefined ? { expectedUserId: input.expectedUserId } : {}),
        },
        signal,
      )
      return { desktop_client_id: input.desktopClientId, enabled: input.enabled === true }
    },

    async prepareControlDesktop(input, signal) {
      const instanceId = input.instanceId.trim()
      if (!instanceId || !['lock', 'unlock', 'logout'].includes(input.kind)) {
        throw new SystemAccountBridgeError('invalid_request', '无效的电脑控制指令')
      }
      const overviewRes = await fetchOverview(input.expectedUserId, signal)
      const rows = extractOverviewRows(overviewRes.data)
      const target = rows.find((r) => r.desktopControl?.sessionId === instanceId)
      if (!target || !target.desktopControl) {
        throw new SystemAccountBridgeError('not_found', '未找到在线电脑会话，请刷新重试')
      }
      const isSelf =
        target.isCurrent ||
        (overviewRes.clientId > 0 && target.clientId === overviewRes.clientId) ||
        (overviewRes.deviceInstanceId !== undefined && overviewRes.deviceInstanceId === instanceId)

      if (isSelf && input.kind === 'unlock') {
        throw new SystemAccountBridgeError('not_supported', '当前电脑已处于使用中，如需解锁请在锁屏界面或手机端操作')
      }
      if (!isSelf && (input.kind === 'lock' || input.kind === 'unlock') && !overviewRes.deviceInstanceId) {
        throw new SystemAccountBridgeError('not_supported', '当前运行环境不支持远程锁屏/解锁，请在电脑客户端或手机端操作')
      }

      const devName = target.name || asStr(input.deviceName) || '该电脑'
      let title: string
      let summary: string
      let isDestructive = false
      if (input.kind === 'logout') {
        isDestructive = true
        title = isSelf ? '退出当前账号登录？' : '退出电脑登录？'
        summary = isSelf
          ? '退出后本机登录状态将立即清除，所有已打开的即我窗口将被关闭，并从服务器吊销当前会话。'
          : `退出「${devName}」后，该电脑及其关联托管密钥将立即失效，需重新登录。`
      } else if (input.kind === 'unlock') {
        title = '确认远程解锁电脑？'
        summary = `确认后将立即解除「${devName}」的锁屏保护。`
      } else {
        title = isSelf ? '确认锁定当前电脑？' : '确认远程锁定电脑？'
        summary = isSelf
          ? '确认后将立即锁定当前电脑，防止他人查看内容。'
          : `确认后将立即锁定「${devName}」，防止他人查看内容。`
      }

      return {
        kind: 'controlDesktop',
        title,
        summary,
        itemCount: 1,
        isDestructive,
        bindingKey: JSON.stringify({
          action: 'controlDesktop',
          kind: input.kind,
          instanceId,
          clientId: target.clientId,
          lockCycle: target.desktopControl.lockCycle,
          sessionRef: target.sessionRef,
          revision: target.revision,
          isSelf,
        }),
        payload: {
          kind: input.kind,
          instanceId,
          isSelf,
          clientId: target.clientId,
          lockCycle: target.desktopControl.lockCycle,
          operationId: target.desktopControl.operationId,
          canConfirm: target.desktopControl.canConfirm,
          sessionRef: target.sessionRef,
          revision: target.revision,
          hasLocalDeviceControl: Boolean(overviewRes.deviceInstanceId),
        },
      }
    },

    async executeControlDesktop(prepared, requestId, expectedUserId, signal) {
      const kind = asStr(prepared.payload.kind) as 'lock' | 'unlock' | 'logout'
      const instanceId = asStr(prepared.payload.instanceId)
      const isSelf = prepared.payload.isSelf === true
      const clientId = asInt(prepared.payload.clientId)
      const lockCycle = asStr(prepared.payload.lockCycle)
      const operationId = asStr(prepared.payload.operationId)
      const canConfirm = prepared.payload.canConfirm === true
      const sessionRef = asStr(prepared.payload.sessionRef)
      const revision = asInt(prepared.payload.revision)
      const hasLocalDeviceControl = prepared.payload.hasLocalDeviceControl === true

      if (isSelf) {
        if (kind === 'lock') {
          await ports.lockDevice()
          return { ok: true, is_current: true }
        }
        if (kind === 'logout') {
          return await logoutSelf(expectedUserId, signal)
        }
        throw new SystemAccountBridgeError('not_supported', '当前电脑不支持此操作')
      }

      if (!hasLocalDeviceControl) {
        if (kind === 'logout') {
          await applyLoginDeviceMutation('logout', { clientId, sessionRef, revision }, requestId, expectedUserId, signal)
          return { ok: true }
        }
        throw new SystemAccountBridgeError('not_supported', '当前运行环境不支持远程锁屏/解锁，请在电脑客户端或手机端操作')
      }

      const cmdId = REF_PATTERN.test(requestId) ? requestId : deriveMutationRequestId(requestId, `dc:${kind}:${clientId}`)
      const body: Record<string, unknown> = {
        client_id: clientId,
        session_id: instanceId,
        lock_cycle: lockCycle,
        request_id: kind === 'unlock' && canConfirm && operationId ? operationId : cmdId,
        kind,
        expires_at: Date.now() + DEVICE_CONTROL_COMMAND_TTL_MS,
      }
      if (kind === 'unlock' && canConfirm) {
        body.approve = true
        await ports.systemAccountTransport(
          {
            action: 'post',
            target: 'auth',
            path: '/api/v1/device-control/confirm',
            body,
            includeDeviceInstance: true,
            timeoutMs: 10_000,
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          },
          signal,
        )
        return { ok: true }
      }

      try {
        await ports.systemAccountTransport(
          {
            action: 'post',
            target: 'auth',
            path: '/api/v1/device-control/command',
            body,
            includeDeviceInstance: true,
            timeoutMs: 10_000,
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          },
          signal,
        )
        return { ok: true }
      } catch (error) {
        // Only fall back to login-devices/logout when device-control explicitly rejects the actor/session (400/403/404),
        // never on timeouts, network errors, or 5xx (avoids dual revocation side-effects and error masking).
        if (kind === 'logout' && sessionRef && revision >= 1 && isDeviceControlActorFallbackError(error)) {
          await applyLoginDeviceMutation('logout', { clientId, sessionRef, revision }, requestId, expectedUserId, signal)
          return { ok: true }
        }
        throw error
      }
    },

    async prepareLogoutDevice(input, signal) {
      if (!Number.isSafeInteger(input.clientId) || input.clientId <= 0) {
        throw new SystemAccountBridgeError('invalid_request', 'client_id 无效')
      }
      const overviewRes = await fetchOverview(input.expectedUserId, signal)
      const rows = extractOverviewRows(overviewRes.data)
      const target = rows.find((r) => r.clientId === input.clientId)
      const isCurrent =
        (target?.isCurrent === true) ||
        (overviewRes.clientId > 0 && overviewRes.clientId === input.clientId)
      if (!isCurrent && !target) {
        throw new SystemAccountBridgeError('not_found', '该设备会话已下线或不存在，请刷新查看')
      }
      const devName = target?.name || asStr(input.deviceName) || `设备 #${input.clientId}`
      return {
        kind: 'logoutDevice',
        title: isCurrent ? '退出当前账号登录？' : '退出设备登录？',
        summary: isCurrent
          ? '退出后本机登录状态将立即清除，所有已打开的即我窗口将被关闭，并从服务器吊销当前会话。'
          : `退出「${devName}」后，该设备的登录令牌将立即失效。`,
        itemCount: 1,
        isDestructive: true,
        bindingKey: JSON.stringify({
          action: 'logoutDevice',
          clientId: input.clientId,
          isCurrent,
          sessionRef: target?.sessionRef ?? '',
          revision: target?.revision ?? 0,
        }),
        payload: {
          clientId: input.clientId,
          isCurrent,
          sessionRef: target?.sessionRef ?? '',
          revision: target?.revision ?? 0,
        },
      }
    },

    async executeLogoutDevice(prepared, requestId, expectedUserId, signal) {
      if (prepared.payload.isCurrent === true) {
        return await logoutSelf(expectedUserId, signal)
      }
      await applyLoginDeviceMutation(
        'logout',
        {
          clientId: asInt(prepared.payload.clientId),
          sessionRef: asStr(prepared.payload.sessionRef),
          revision: asInt(prepared.payload.revision),
        },
        requestId,
        expectedUserId,
        signal,
      )
      return { ok: true, is_current: false }
    },

    async prepareLogoutDevicesBatch(input, signal) {
      const overviewRes = await fetchOverview(input.expectedUserId, signal)
      const rows = extractOverviewRows(overviewRes.data)
      const currentRow = rows.find((r) => r.isCurrent)
      const currentClientId = overviewRes.clientId > 0 ? overviewRes.clientId : currentRow?.clientId
      const targetIds = normalizeBatchClientIds(input.clientIds, currentClientId, MAX_BATCH_CLIENT_IDS)
      if (targetIds.length === 0) {
        throw new SystemAccountBridgeError('invalid_request', '没有可下线的目标会话')
      }
      const rowByCid = new Map(rows.map((r) => [r.clientId, r]))
      const resolvedTargets = targetIds
        .map((cid) => rowByCid.get(cid))
        .filter((r): r is ResolvedMutationRow => Boolean(r) && !r!.isCurrent && Boolean(r!.sessionRef) && r!.revision >= 1)
      if (resolvedTargets.length === 0) {
        throw new SystemAccountBridgeError('not_found', '目标会话已失效或不可操作，请刷新查看')
      }
      const label = resolvedTargets[0]!.name || asStr(input.deviceName) || '历史会话'
      return {
        kind: 'logoutDevicesBatch',
        title: `批量下线 ${resolvedTargets.length} 个会话？`,
        summary: `将立即吊销「${label}」下的 ${resolvedTargets.length} 个登录令牌，当前本机不受影响。`,
        itemCount: resolvedTargets.length,
        isDestructive: true,
        bindingKey: JSON.stringify({
          action: 'logoutDevicesBatch',
          targets: resolvedTargets.map((t) => [t.clientId, t.sessionRef, t.revision]),
        }),
        payload: {
          targets: resolvedTargets.map((t) => ({
            clientId: t.clientId,
            sessionRef: t.sessionRef,
            revision: t.revision,
          })),
        },
      }
    },

    async executeLogoutDevicesBatch(prepared, requestIdSeed, expectedUserId, signal) {
      const targets = asArray(prepared.payload.targets).map((t) => ({
        clientId: asInt(t.clientId),
        sessionRef: asStr(t.sessionRef),
        revision: asInt(t.revision),
      }))
      const { succeeded, failedItems } = await runBoundedBatch(
        targets,
        MAX_BATCH_CONCURRENCY,
        async (t) => {
          await applyLoginDeviceMutation(
            'logout',
            t,
            deriveMutationRequestId(requestIdSeed, `batch_logout:${t.clientId}`),
            expectedUserId,
            signal,
          )
        },
        isFatalAuthOrAccountError,
      )
      return {
        ok: succeeded > 0,
        revoked_count: succeeded,
        failed_count: failedItems.length,
        failed_client_ids: failedItems.map((t) => t.clientId),
      }
    },

    async prepareForgetDevice(input, signal) {
      if (!Number.isSafeInteger(input.clientId) || input.clientId <= 0) {
        throw new SystemAccountBridgeError('invalid_request', 'client_id 无效')
      }
      const trustedRes = await fetchTrustedRaw(input.expectedUserId, signal)
      let rows = extractOverviewRows(trustedRes.data)
      let target = rows.find((r) => r.clientId === input.clientId)
      if (!target) {
        const overviewRes = await fetchOverview(input.expectedUserId, signal)
        rows = extractOverviewRows(overviewRes.data)
        target = rows.find((r) => r.clientId === input.clientId)
      }
      if (!target) {
        throw new SystemAccountBridgeError('not_found', '未找到对应的可信设备，请刷新查看')
      }
      if (target.isCurrent || (trustedRes.clientId > 0 && target.clientId === trustedRes.clientId)) {
        throw new SystemAccountBridgeError('invalid_request', '不能移除当前正在使用的本机设备')
      }
      const devName = target.name || asStr(input.deviceName) || `设备 #${input.clientId}`
      return {
        kind: 'forgetDevice',
        title: '移除信任设备？',
        summary: `移除「${devName}」后，该设备需要重新验证登录。`,
        itemCount: 1,
        isDestructive: true,
        bindingKey: JSON.stringify({
          action: 'forgetDevice',
          clientId: target.clientId,
          sessionRef: target.sessionRef,
          revision: target.revision,
        }),
        payload: {
          clientId: target.clientId,
          sessionRef: target.sessionRef,
          revision: target.revision,
        },
      }
    },

    async executeForgetDevice(prepared, requestId, expectedUserId, signal) {
      await applyLoginDeviceMutation(
        'forget',
        {
          clientId: asInt(prepared.payload.clientId),
          sessionRef: asStr(prepared.payload.sessionRef),
          revision: asInt(prepared.payload.revision),
        },
        requestId,
        expectedUserId,
        signal,
      )
      return { ok: true }
    },

    async prepareForgetDevicesBatch(input, signal) {
      const trustedRes = await fetchTrustedRaw(input.expectedUserId, signal)
      const rows = extractOverviewRows(trustedRes.data)
      const currentRow = rows.find((r) => r.isCurrent)
      const currentClientId = trustedRes.clientId > 0 ? trustedRes.clientId : currentRow?.clientId
      const targetIds = normalizeBatchClientIds(input.clientIds, currentClientId, MAX_BATCH_CLIENT_IDS)
      if (targetIds.length === 0) {
        throw new SystemAccountBridgeError('invalid_request', '没有可移除的信任设备')
      }
      const rowByCid = new Map(rows.map((r) => [r.clientId, r]))
      const resolvedTargets = targetIds
        .map((cid) => rowByCid.get(cid))
        .filter((r): r is ResolvedMutationRow => Boolean(r) && !r!.isCurrent && Boolean(r!.sessionRef) && r!.revision >= 1)
      if (resolvedTargets.length === 0) {
        throw new SystemAccountBridgeError('not_found', '目标信任设备已失效，请刷新查看')
      }
      const label = resolvedTargets[0]!.name || asStr(input.deviceName) || '已信任设备'
      return {
        kind: 'forgetDevicesBatch',
        title: `批量移除 ${resolvedTargets.length} 条信任记录？`,
        summary: `移除「${label}」下的 ${resolvedTargets.length} 条信任记录后，这些会话将立即失效且需重新验证。`,
        itemCount: resolvedTargets.length,
        isDestructive: true,
        bindingKey: JSON.stringify({
          action: 'forgetDevicesBatch',
          targets: resolvedTargets.map((t) => [t.clientId, t.sessionRef, t.revision]),
        }),
        payload: {
          targets: resolvedTargets.map((t) => ({
            clientId: t.clientId,
            sessionRef: t.sessionRef,
            revision: t.revision,
          })),
        },
      }
    },

    async executeForgetDevicesBatch(prepared, requestIdSeed, expectedUserId, signal) {
      const targets = asArray(prepared.payload.targets).map((t) => ({
        clientId: asInt(t.clientId),
        sessionRef: asStr(t.sessionRef),
        revision: asInt(t.revision),
      }))
      const { succeeded, failedItems } = await runBoundedBatch(
        targets,
        MAX_BATCH_CONCURRENCY,
        async (t) => {
          await applyLoginDeviceMutation(
            'forget',
            t,
            deriveMutationRequestId(requestIdSeed, `batch_forget:${t.clientId}`),
            expectedUserId,
            signal,
          )
        },
        isFatalAuthOrAccountError,
      )
      return {
        ok: succeeded > 0,
        forgotten_count: succeeded,
        failed_count: failedItems.length,
        failed_client_ids: failedItems.map((t) => t.clientId),
      }
    },

    async prepareRevokeExternalCredential(input, signal) {
      const kind = input.kind.trim()
      const credentialId = input.credentialId.trim()
      if (!credentialId || !['api_key', 'oauth', 'session'].includes(kind)) {
        throw new SystemAccountBridgeError('invalid_request', '凭据参数无效')
      }

      // Default to credentialId (never trust renderer-supplied input.name over authoritative server lookup).
      let authoritativeName = credentialId
      let sessionTarget: { clientId: number; sessionRef: string; revision: number } | undefined

      if (kind === 'session') {
        const cid = asInt(credentialId)
        if (cid <= 0) throw new SystemAccountBridgeError('invalid_request', '无效的会话 ID')
        const overviewRes = await fetchOverview(input.expectedUserId, signal)
        const rows = extractOverviewRows(overviewRes.data)
        const target = rows.find((r) => r.clientId === cid)
        if (!target) {
          throw new SystemAccountBridgeError('not_found', '该外部会话已失效，请刷新查看')
        }
        if (target.isCurrent || (overviewRes.clientId > 0 && target.clientId === overviewRes.clientId)) {
          throw new SystemAccountBridgeError('invalid_request', '不能通过吊销外部授权接口退出本机')
        }
        authoritativeName = target.name || `会话 #${cid}`
        sessionTarget = { clientId: target.clientId, sessionRef: target.sessionRef, revision: target.revision }
      } else if (kind === 'api_key') {
        const keysRes = await fetchOpenApiKeys(input.expectedUserId, signal)
        const found = keysRes.items.find((k) => asStr(k.key_id) === credentialId)
        if (found) {
          authoritativeName = asStr(found.name) || credentialId
        } else if (keysRes.failed) {
          authoritativeName = `${credentialId}（名称未核验）`
        }
      } else if (kind === 'oauth') {
        const grantsRes = await fetchOAuthGrants(input.expectedUserId, signal)
        const found = grantsRes.items.find((g) => asStr(g.grant_id) === credentialId || asStr(g.id) === credentialId)
        if (found) {
          authoritativeName = asStr(found.client_name) || asStr(found.name) || credentialId
        } else if (grantsRes.failed) {
          authoritativeName = `${credentialId}（名称未核验）`
        }
      }

      return {
        kind: 'revokeExternalCredential',
        title: '立即吊销此授权？',
        summary: `吊销「${authoritativeName}」后，对应脚本或外部 AI 将无法再访问你的账号数据。`,
        itemCount: 1,
        isDestructive: true,
        bindingKey: JSON.stringify({
          action: 'revokeExternalCredential',
          kind,
          credentialId,
          ...(sessionTarget ? { sessionRef: sessionTarget.sessionRef, revision: sessionTarget.revision } : {}),
        }),
        payload: {
          kind,
          credentialId,
          ...(sessionTarget ?? {}),
        },
      }
    },

    async executeRevokeExternalCredential(prepared, requestId, expectedUserId, signal) {
      const kind = asStr(prepared.payload.kind)
      const credentialId = asStr(prepared.payload.credentialId)
      if (kind === 'session') {
        await applyLoginDeviceMutation(
          'logout',
          {
            clientId: asInt(prepared.payload.clientId),
            sessionRef: asStr(prepared.payload.sessionRef),
            revision: asInt(prepared.payload.revision),
          },
          requestId,
          expectedUserId,
          signal,
        )
        return { ok: true }
      }
      if (kind === 'api_key') {
        await ports.systemAccountTransport(
          {
            action: 'post',
            target: 'openapi',
            path: '/api/v1/platform/api-key/delete',
            body: { key_id: credentialId },
            timeoutMs: 8_000,
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          },
          signal,
        )
        return { ok: true }
      }
      if (kind === 'oauth') {
        // /oauth/grants/revoke returns HTTP 204 No Content on success (parity with iOS gotcha #1).
        await ports.systemAccountTransport(
          {
            action: 'post',
            target: 'openapi',
            path: '/oauth/grants/revoke',
            body: { id: credentialId },
            rawJson: true,
            timeoutMs: 8_000,
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          },
          signal,
        )
        return { ok: true }
      }
      throw new SystemAccountBridgeError('invalid_request', '不支持的凭据类型')
    },

    async listAccessAudit(input, signal) {
      const days = Math.max(1, Math.min(30, asInt(input.days, 30)))
      const clientId = Math.max(0, asInt(input.clientId, 0))
      const category = asStr(input.category) || 'all'
      const limit = Math.max(10, Math.min(MAX_AUDIT_LIMIT, asInt(input.limit, 60)))

      const includeSession = category === 'all' || category === 'dev_skill' || category === 'external_all'
      const includeExternal = clientId === 0 && (category === 'all' || category === 'external_api' || category === 'external_all')
      const includeMiniApp = clientId === 0 && (category === 'all' || category === 'miniapp')

      const sectionsFailed: string[] = []
      const [sessItems, extItems, mpItems] = await Promise.all([
        includeSession
          ? ports
              .systemAccountTransport(
                {
                  action: 'post',
                  target: 'auth',
                  path: '/api/v1/login-devices/access-audit',
                  body: {
                    days,
                    limit,
                    ...(clientId > 0 ? { client_id: clientId } : {}),
                    ...((category === 'dev_skill' || category === 'external_all') && clientId === 0 ? { headless_only: true } : {}),
                  },
                  timeoutMs: 10_000,
                  ...(input.expectedUserId !== undefined ? { expectedUserId: input.expectedUserId } : {}),
                },
                signal,
              )
              .then((res) => asArray(res.data.items))
              .catch((error) => {
                if (isFatalAuthOrAccountError(error)) throw error
                sectionsFailed.push('session_audit')
                return [] as Record<string, unknown>[]
              })
          : Promise.resolve([] as Record<string, unknown>[]),
        includeExternal
          ? ports
              .systemAccountTransport(
                {
                  action: 'post',
                  target: 'openapi',
                  path: '/api/v1/platform/access-audit/list',
                  body: { days, limit },
                  timeoutMs: 8_000,
                  ...(input.expectedUserId !== undefined ? { expectedUserId: input.expectedUserId } : {}),
                },
                signal,
              )
              .then((res) => asArray(res.data.items))
              .catch((error) => {
                if (isFatalAuthOrAccountError(error)) throw error
                sectionsFailed.push('external_audit')
                return [] as Record<string, unknown>[]
              })
          : Promise.resolve([] as Record<string, unknown>[]),
        includeMiniApp
          ? ports
              .extensionPost<Record<string, unknown>>('/api/v1/miniapps/audit/list', { limit: 30 }, signal)
              .then((res) => asArray(asObj(res).items))
              .catch((error) => {
                if (isFatalAuthOrAccountError(error)) throw error
                sectionsFailed.push('miniapp_audit')
                return [] as Record<string, unknown>[]
              })
          : Promise.resolve([] as Record<string, unknown>[]),
      ])

      const merged: Array<{ ts: number; row: Record<string, unknown> }> = []
      let seq = 0

      for (const o of sessItems) {
        const lastAt = asInt(o.last_at)
        const cid = asInt(o.client_id)
        const actor = asStr(o.device_name) || `会话 #${cid}`
        merged.push({
          ts: lastAt,
          row: {
            id: asStr(o.id) || `sess_${cid}_${lastAt}_${seq++}`,
            source_kind: 'session',
            actor_name: actor,
            client_id: cid,
            platform: asStr(o.platform),
            client_kind: asStr(o.client_kind),
            service: asStr(o.service),
            action_category: asStr(o.action_category) || '账号服务',
            detail: asStr(o.route),
            count: asInt(o.count, 1),
            client_ip: asStr(o.client_ip),
            user_agent: asStr(o.user_agent),
            client_env: asStr(o.client_env),
            client_hint: asStr(o.client_hint),
            device_group_key: asStr(o.device_group_key),
            device_group_label: asStr(o.device_group_label),
            is_unnamed_legacy: asBool(o.is_unnamed_legacy),
            is_unclassified_legacy: asBool(o.is_unclassified_legacy),
            first_at: asInt(o.first_at, lastAt),
            last_at: lastAt,
          },
        })
      }

      for (const o of extItems) {
        const lastAt = asInt(o.last_at)
        const credType = asStr(o.credential_type) || 'api_key'
        const actor = asStr(o.credential_name) || '外部凭据'
        merged.push({
          ts: lastAt,
          row: {
            id: asStr(o.id) || `ext_${lastAt}_${seq++}`,
            source_kind: credType,
            actor_name: actor,
            service: `jotmo-openapi (${asStr(o.protocol) || 'rest'})`,
            action_category: asStr(o.action_category) || '开放平台',
            detail: asStr(o.capability_id),
            count: asInt(o.count, 1),
            client_ip: asStr(o.client_ip),
            first_at: asInt(o.first_at, lastAt),
            last_at: lastAt,
          },
        })
      }

      for (const o of mpItems) {
        const at = asInt(o.created_at)
        const extId = asStr(o.extension_id) || '小程序'
        merged.push({
          ts: at,
          row: {
            id: asStr(o.audit_id) || `mp_${at}_${seq++}`,
            source_kind: 'miniapp',
            actor_name: `小程序 ${extId}`,
            service: 'miniapp-runtime',
            action_category: '小程序数据访问',
            detail: asStr(o.operation_id),
            count: 1,
            first_at: at,
            last_at: at,
          },
        })
      }

      merged.sort((a, b) => b.ts - a.ts)
      return {
        items: merged.slice(0, limit).map((item) => item.row),
        ...(sectionsFailed.length > 0 ? { sections_failed: sectionsFailed } : {}),
      }
    },

    async listEvents(input, signal) {
      const limit = Math.max(1, Math.min(100, asInt(input.limit, 50)))
      const res = await ports.systemAccountTransport(
        {
          action: 'post',
          target: 'auth',
          path: '/api/v1/login-devices/events',
          body: { limit },
          timeoutMs: 10_000,
          ...(input.expectedUserId !== undefined ? { expectedUserId: input.expectedUserId } : {}),
        },
        signal,
      )
      const out: Record<string, unknown> = { ...res.data }
      if (Array.isArray(out.items)) {
        out.items = asArray(out.items)
          .slice(0, MAX_EVENTS_RETURN)
          .map((entry) => {
            const next: Record<string, unknown> = { ...entry }
            if (next.device_name === undefined && next.name !== undefined) {
              next.device_name = next.name
            }
            if (asStr(next.client_env)) {
              delete next.user_agent
            }
            return next
          })
      }
      return out
    },

    async listTrusted(input, signal) {
      const res = await fetchTrustedRaw(input.expectedUserId, signal)
      const out: Record<string, unknown> = { ...res.data }
      if (Array.isArray(out.items)) {
        out.items = asArray(out.items)
          .slice(0, MAX_TRUSTED_RETURN)
          .map((entry) => {
            const next: Record<string, unknown> = { ...entry }
            if (next.last_seen_at === undefined && next.last_active_at !== undefined) {
              next.last_seen_at = next.last_active_at
            }
            delete next.login_user_agent
            delete next.login_ip
            delete next.session_ref
            delete next.revision
            delete next.notifications_supported
            if (asStr(next.client_env)) {
              delete next.last_user_agent
            }
            return next
          })
      }
      return out
    },
  }
}
