// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：云端设备中心 Owner、因果版本护栏、404 降级与账号隔离)
import { performance } from 'node:perf_hooks'
import type { CaseUsbEnvironment, LocalCaseDevice } from '../local-case/contract.js'
import { VALID_CASE_ID, sanitizeUserText } from '../local-case/state.js'
import { parseCaseStatusJson } from '../local-case/uart-client.js'
import type { LocalRecorderSnapshot } from '../local-recorder/contract.js'
import { ArkmePluginError, type ArkmeRemoteRequestOptions, type ServiceRuntime } from '../services/service.js'
import type {
  AdoptPendantResult,
  CloudBoundCaseEntry,
  CloudCaseTelemetryRecord,
  CloudHardwareEntry,
  CloudInventorySnapshot,
  CloudPendingAdoption,
  DeviceCenterOverview,
  DeviceSyncSettings,
  RemoveNowExpectedStates,
  RemoveNowResult,
} from './cloud-contract.js'
import {
  DISPLAY_OBSERVATION_MAX_AGE_S,
  MAX_REMOVE_NOW_DEVICES,
  projectDeviceCenterOverview,
  type LiveLocalCaseObservation,
} from './projection.js'

const MAX_CASE_STATUS_BATCH = 16
const REMOVED_VERSION_TTL_MS = 180_000
const SLEEP_CLOCK_JUMP_THRESHOLD_MS = 15_000
const CANONICAL_NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/

export interface CloudDeviceClock {
  nowWallMs(): number
  nowMonotonicMs(): number
}

const DEFAULT_CLOCK: CloudDeviceClock = {
  nowWallMs: () => Date.now(),
  nowMonotonicMs: () => performance.now(),
}

export interface LocalRecorderSnapshotPort {
  snapshot(): Promise<LocalRecorderSnapshot>
}

export interface LocalCaseSnapshotPort {
  hasActiveWork(): boolean
  snapshot(): Promise<{ supported: boolean; cases: LocalCaseDevice[]; casePortsPresent: boolean }>
  liveParsedStatusesForHost(): Promise<Map<string, LiveLocalCaseObservation>>
  revokeRemovedCases?(caseIds: readonly string[]): Promise<void>
}

export interface CloudDeviceOverviewOptions {
  refresh?: boolean | undefined
  bypassInFlight?: boolean | undefined
  background?: boolean | undefined
  expectedAccountKey?: string | undefined
  localRecorder?: LocalRecorderSnapshotPort | undefined
  localCase?: LocalCaseSnapshotPort | undefined
  signal?: AbortSignal | undefined
}

export interface CloudDeviceAdoptInput {
  caseId: string
  recorderId: string
  expectedExpiresAt?: number | undefined
}

export interface CloudDeviceMutationOptions {
  expectedAccountKey?: string | undefined
  localRecorder?: LocalRecorderSnapshotPort | undefined
  localCase?: LocalCaseSnapshotPort | undefined
  signal?: AbortSignal | undefined
}

export interface CloudDeviceRemoveNowInput {
  deviceIds: string[]
  expectedStates?: RemoveNowExpectedStates | undefined
}

export interface CloudDeviceSyncSettingsReadOptions {
  background?: boolean | undefined
  expectedAccountKey?: string | undefined
  signal?: AbortSignal | undefined
}

export interface CloudDeviceSyncSettingsPatch {
  autoSummaryEnabled?: boolean | undefined
  pushEnabled?: boolean | undefined
}

export interface CloudDeviceSyncSettingsWriteOptions {
  expectedAccountKey?: string | undefined
  signal?: AbortSignal | undefined
}

export interface CloudDeviceRuntimePort {
  readonly config: { readonly environment: 'prod' | 'test' }
  requireSession(): Promise<{ userId: number; accessToken: string }>
  authenticatedDeviceRead<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: undefined,
    signal?: AbortSignal,
    options?: ArkmeRemoteRequestOptions,
  ): Promise<T>
  authenticatedDevicePost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: undefined,
    signal?: AbortSignal,
    options?: ArkmeRemoteRequestOptions,
  ): Promise<T>
  authenticatedDevicePostBinary?<T>(
    path: string,
    body: Buffer,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T>
  authenticatedAudioPost<T>(
    path: string,
    body: Record<string, unknown>,
    initialSession?: undefined,
    signal?: AbortSignal,
    options?: ArkmeRemoteRequestOptions,
  ): Promise<T>
}

interface RawBoundDeviceItem {
  device_id?: unknown
  status?: unknown
  bound_at?: unknown
  uploading?: unknown
  can_unbind?: unknown
  binding_revision?: unknown
}

interface RawHardwareView {
  device_id?: unknown
  device_type?: unknown
  status?: unknown
  bound_at?: unknown
  binding_revision?: unknown
  case_id?: unknown
  access_generation?: unknown
  applied_generation?: unknown
  firmware_version?: unknown
}

interface RawAdoptionView {
  recorder_id?: unknown
  case_id?: unknown
  expires_at?: unknown
}

interface RawInventoryResponse {
  device_ls?: unknown
  devices?: unknown
  adoptions?: unknown
  snapshot_at_ms?: unknown
}

interface RawCaseStatusItem {
  case_id?: unknown
  binding_revision?: unknown
  reported_at?: unknown
  telemetry?: unknown
}

interface RawCaseStatusResponse {
  server_time?: unknown
  truncated?: unknown
  cases?: unknown
}

interface RawSyncSettingsResponse {
  auto_summary_enabled?: unknown
  push_enabled?: unknown
  updated_at?: unknown
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function asNullableString(v: unknown): string | null {
  const s = asString(v)
  return s === '' ? null : s
}

function asFiniteNumber(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function parseNumericRevision(rev: string | null | undefined): bigint | null {
  if (!rev || !CANONICAL_NON_NEG_INT_RE.test(rev.trim())) return null
  try {
    return BigInt(rev.trim())
  } catch {
    return null
  }
}

function isOlderOrEqualRevision(candidate: string | null, fence: string | null): boolean {
  if (fence === null) return true
  const candNum = parseNumericRevision(candidate)
  const fenceNum = parseNumericRevision(fence)
  if (candNum === null || fenceNum === null) return true
  return candNum <= fenceNum
}

function isStrictlyOlderRevision(candidate: string | null, current: string | null): boolean {
  const candNum = parseNumericRevision(candidate)
  const curNum = parseNumericRevision(current)
  if (candNum === null || curNum === null) return false
  return candNum < curNum
}

function parseBoundDeviceItems(raw: unknown): CloudBoundCaseEntry[] {
  if (!Array.isArray(raw)) return []
  const out: CloudBoundCaseEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as RawBoundDeviceItem
    const deviceId = asString(row.device_id)
    if (!deviceId) continue
    out.push({
      deviceId,
      status: Math.trunc(asFiniteNumber(row.status, 1)),
      boundAt: Math.trunc(asFiniteNumber(row.bound_at, 0)),
      uploading: row.uploading === true,
      canUnbind: row.can_unbind === true,
      bindingRevision: asNullableString(row.binding_revision),
    })
  }
  return out
}

function parseHardwareEntries(raw: unknown): CloudHardwareEntry[] {
  if (!Array.isArray(raw)) return []
  const out: CloudHardwareEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as RawHardwareView
    const deviceId = asString(row.device_id)
    const rawType = asString(row.device_type).toLowerCase()
    if (!deviceId || (rawType !== 'case' && rawType !== 'recorder')) continue
    const accGen =
      typeof row.access_generation === 'string'
        ? row.access_generation.trim()
        : typeof row.access_generation === 'number' && Number.isSafeInteger(row.access_generation)
          ? String(row.access_generation)
          : null
    const appGen =
      typeof row.applied_generation === 'string'
        ? row.applied_generation.trim()
        : typeof row.applied_generation === 'number' && Number.isSafeInteger(row.applied_generation)
          ? String(row.applied_generation)
          : null
    out.push({
      deviceId,
      deviceType: rawType,
      status: Math.trunc(asFiniteNumber(row.status, 1)),
      boundAt: Math.trunc(asFiniteNumber(row.bound_at, 0)),
      bindingRevision: asNullableString(row.binding_revision),
      caseId: asNullableString(row.case_id),
      accessGeneration: accGen,
      appliedGeneration: appGen,
      firmwareVersion: asNullableString(row.firmware_version),
    })
  }
  return out
}

function parseAdoptionEntries(raw: unknown): CloudPendingAdoption[] {
  if (!Array.isArray(raw)) return []
  const out: CloudPendingAdoption[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as RawAdoptionView
    const recorderId = asString(row.recorder_id)
    const caseId = asString(row.case_id)
    const expiresAt = Math.trunc(asFiniteNumber(row.expires_at, 0))
    if (!recorderId || !caseId) continue
    out.push({ recorderId, caseId, expiresAt })
  }
  return out
}

function isLegacyInventoryFallbackError(error: unknown): boolean {
  return (
    error instanceof ArkmePluginError &&
    (error.upstreamStatus === 404 || error.upstreamStatus === 405 || error.httpStatus === 404 || error.httpStatus === 405)
  )
}

function formatCloudErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ArkmePluginError) {
    if (error.code === 'auth-http-401' || error.code === 'auth-http-403') {
      return '登录状态已失效，请重新登录后重试'
    }
    if (error.code === 'arkme-code-40001') return '请求参数有误，请刷新设备状态后重试'
    if (error.code === 'arkme-code-40100') return '登录状态已失效或设备校验未通过，请刷新或重新登录后重试'
    if (error.code === 'arkme-code-40301') return '设备尚未绑定到当前账号'
    if (error.code === 'arkme-code-40302') return '该设备已归属其他账号，当前账号无权操作'
    if (error.code === 'arkme-code-40303') return '该设备已被停用，请联系售后处理'
    if (error.code === 'arkme-code-40306') return '设备当前状态不允许此操作，请刷新后重试'
    if (error.code === 'arkme-code-40307') return '当前账号暂不可访问该吊坠'
    if (error.code === 'arkme-code-40901' || error.code === 'arkme-code-40900' || error.upstreamStatus === 409) {
      return '设备状态已变化，请刷新设备列表后重试'
    }
    if (error.code === 'arkme-code-42900' || error.upstreamStatus === 429) return '查询过于频繁，请稍后再试'
    if (error.code === 'arkme-code-50001') return '服务暂时繁忙，请稍后重试'
    if (error.code === 'arkme-timeout') return '请求超时，请检查网络连接后重试'
    if (error.code === 'arkme-network-error') return '网络连接异常，请稍后重试'
    const clean = sanitizeUserText(error.message, fallback)
    // Never leak unmapped raw English upstream messages (e.g. "server busy" / "recorder access denied") to users.
    return /[\u4e00-\u9fff]/.test(clean) ? clean : fallback
  }
  return fallback
}

function validateRemoveNowExpectedStates(
  deviceIds: readonly string[],
  expectedStates?: RemoveNowExpectedStates,
): RemoveNowExpectedStates | undefined {
  if (!expectedStates || Object.keys(expectedStates).length === 0) return undefined
  const allowed = new Set(deviceIds)
  const sanitized: RemoveNowExpectedStates = {}
  for (const [id, raw] of Object.entries(expectedStates)) {
    if (!allowed.has(id)) {
      throw new ArkmePluginError('invalid-params', '移除状态校验包含无关设备', false, 400)
    }
    const entry: RemoveNowExpectedStates[string] = {}
    if (raw.binding_revision !== undefined) {
      if (!CANONICAL_NON_NEG_INT_RE.test(raw.binding_revision)) {
        throw new ArkmePluginError('invalid-params', '设备状态校验参数无效', false, 400)
      }
      entry.binding_revision = raw.binding_revision
    }
    if (raw.case_id !== undefined) {
      if (raw.case_id !== '' && !VALID_CASE_ID.test(raw.case_id)) {
        throw new ArkmePluginError('invalid-params', '所属充电盒参数无效', false, 400)
      }
      entry.case_id = raw.case_id
    }
    if (raw.access_generation !== undefined) {
      if (!CANONICAL_NON_NEG_INT_RE.test(raw.access_generation)) {
        throw new ArkmePluginError('invalid-params', '设备状态校验参数无效', false, 400)
      }
      entry.access_generation = raw.access_generation
    }
    if (Object.keys(entry).length === 0) {
      throw new ArkmePluginError('invalid-params', '设备移除前置状态不能为空', false, 400)
    }
    sanitized[id] = entry
  }
  return sanitized
}

/**
 * Account- and environment-scoped owner for cloud hardware inventory,
 * charging-case telemetry reconciliation, safe cloud mutations (adopt / remove-now),
 * and account-level device-sync settings. Zero serial/USB dependencies (safe in webMode).
 */
export class CloudDeviceService {
  private activeAccountKey = ''
  private accountGeneration = 0
  private inventory: CloudInventorySnapshot | null = null
  private serverTimeMs: number | null = null
  private syncSettings: DeviceSyncSettings | null = null
  private readonly telemetryByCaseId = new Map<string, CloudCaseTelemetryRecord>()
  private readonly mutationGenByDeviceId = new Map<string, number>()
  private globalMutationGen = 0
  private readonly removedVersions = new Map<string, { bindingRevision: string | null; recordedAtWallMs: number }>()
  private readonly pendingRemovals = new Map<
    string,
    {
      submittedAtMs: number
      reconcileAfterMonoMs: number
      mutationGen: number
      expectedBindingRevision: string | null
      expectedAccessGeneration: string | null
    }
  >()
  private lastClockCheck: { wallMs: number; monotonicMs: number } | null = null

  constructor(
    private readonly runtime: CloudDeviceRuntimePort,
    private readonly clock: CloudDeviceClock = DEFAULT_CLOCK,
  ) {}

  static fromServiceRuntime(runtime: ServiceRuntime): CloudDeviceService {
    return new CloudDeviceService(runtime)
  }

  resetAccountState(): void {
    this.accountGeneration += 1
    this.activeAccountKey = ''
    this.inventory = null
    this.serverTimeMs = null
    this.syncSettings = null
    this.telemetryByCaseId.clear()
    this.mutationGenByDeviceId.clear()
    this.globalMutationGen = 0
    this.removedVersions.clear()
    this.pendingRemovals.clear()
    this.lastClockCheck = null
  }

  private environment(): CaseUsbEnvironment {
    return this.runtime.config.environment === 'prod' ? 'production' : 'test'
  }

  usbDeviceEnvironment(): CaseUsbEnvironment {
    return this.environment()
  }

  async postUsbDevice<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return await this.runtime.authenticatedDevicePost<T>(path, body, undefined, signal)
  }

  async postUsbDeviceBinary<T>(
    path: string,
    body: Buffer,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!this.runtime.authenticatedDevicePostBinary) {
      throw new ArkmePluginError('device-binary-unsupported', '当前运行环境不支持二进制块核验接口', false, 501)
    }
    return await this.runtime.authenticatedDevicePostBinary<T>(path, body, headers, signal)
  }

  private async ensureAccount(expectedAccountKey?: string): Promise<{
    accountKey: string
    rawAccountKey: string
    environment: CaseUsbEnvironment
    generation: number
  }> {
    const session = await this.runtime.requireSession()
    const rawAccountKey = `${this.runtime.config.environment}:${session.userId}`
    if (expectedAccountKey && expectedAccountKey !== rawAccountKey) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }
    const env = this.environment()
    const scopedKey = `${env}:${session.userId}`
    if (this.activeAccountKey !== scopedKey) {
      this.resetAccountState()
      this.activeAccountKey = scopedKey
    }
    this.detectClockJumpAndPrune()
    return { accountKey: scopedKey, rawAccountKey, environment: env, generation: this.accountGeneration }
  }

  private detectClockJumpAndPrune(): void {
    const nowWall = this.clock.nowWallMs()
    const nowMono = this.clock.nowMonotonicMs()
    if (this.lastClockCheck) {
      const deltaWall = nowWall - this.lastClockCheck.wallMs
      const deltaMono = nowMono - this.lastClockCheck.monotonicMs
      if (Math.abs(deltaWall - deltaMono) > SLEEP_CLOCK_JUMP_THRESHOLD_MS) {
        for (const [id, rec] of this.telemetryByCaseId) {
          this.telemetryByCaseId.set(id, { ...rec, clockJumpPendingRevalidation: true })
        }
      }
    }
    this.lastClockCheck = { wallMs: nowWall, monotonicMs: nowMono }
    for (const [id, fence] of this.removedVersions) {
      if (nowWall - fence.recordedAtWallMs > REMOVED_VERSION_TTL_MS) {
        this.removedVersions.delete(id)
      }
    }
  }

  private snapshotMutationGenerations(): Map<string, number> {
    return new Map(this.mutationGenByDeviceId)
  }

  private bumpMutationGenerations(deviceIds: readonly string[]): number {
    this.globalMutationGen += 1
    for (const id of deviceIds) {
      this.mutationGenByDeviceId.set(id, (this.mutationGenByDeviceId.get(id) ?? 0) + 1)
    }
    return this.globalMutationGen
  }

  private isSupersededByMutation(deviceId: string, snapshotGens: ReadonlyMap<string, number>): boolean {
    return (this.mutationGenByDeviceId.get(deviceId) ?? 0) !== (snapshotGens.get(deviceId) ?? 0)
  }

  async fetchInventory(options: {
    bypassInFlight?: boolean | undefined
    background?: boolean | undefined
    expectedAccountKey?: string | undefined
    signal?: AbortSignal | undefined
  } = {}): Promise<CloudInventorySnapshot> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const fetchStartGlobalGen = this.globalMutationGen
    const fetchStartMonoMs = this.clock.nowMonotonicMs()
    const mutationSnap = this.snapshotMutationGenerations()
    const readOptions: ArkmeRemoteRequestOptions = {
      lane: options.background ? 'background-read' : 'interactive-read',
      bypassCache: true,
      cacheMs: 0,
      ...(options.bypassInFlight ? { bypassInFlight: true } : {}),
    }

    let atomic = true
    let boundCases: CloudBoundCaseEntry[]
    let hardware: CloudHardwareEntry[]
    let adoptions: CloudPendingAdoption[]
    let snapshotAtMs = this.clock.nowWallMs()

    try {
      const raw = await this.runtime.authenticatedDeviceRead<RawInventoryResponse>(
        '/api/v1/device/hardware/inventory',
        {},
        undefined,
        options.signal,
        readOptions,
      )
      boundCases = parseBoundDeviceItems(raw.device_ls)
      hardware = parseHardwareEntries(raw.devices)
      adoptions = parseAdoptionEntries(raw.adoptions)
      const srvSnap = Math.trunc(asFiniteNumber(raw.snapshot_at_ms, 0))
      if (srvSnap > 0) snapshotAtMs = srvSnap
    } catch (error) {
      if (!isLegacyInventoryFallbackError(error)) {
        throw error
      }
      // Fallback ONLY on explicit HTTP 404/405: mark atomic=false so full-set removal stays disabled.
      atomic = false
      const [boundRes, hwRes] = await Promise.all([
        this.runtime.authenticatedDeviceRead<{ device_ls?: unknown }>(
          '/api/v1/device/get-bound-ls',
          {},
          undefined,
          options.signal,
          readOptions,
        ),
        this.runtime.authenticatedDeviceRead<{ devices?: unknown; adoptions?: unknown }>(
          '/api/v1/device/hardware/list',
          {},
          undefined,
          options.signal,
          readOptions,
        ),
      ])
      boundCases = parseBoundDeviceItems(boundRes.device_ls)
      hardware = parseHardwareEntries(hwRes.devices)
      adoptions = parseAdoptionEntries(hwRes.adoptions)
    }

    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }

    // Never allow an in-flight pre-mutation read to overwrite a newer post-mutation inventory snapshot.
    if (this.globalMutationGen !== fetchStartGlobalGen && this.inventory !== null) {
      return this.inventory
    }

    // Apply anti-resurrection removedVersions fence and mutation-generation isolation.
    const filterByFence = <T extends { deviceId: string; bindingRevision: string | null }>(items: T[]): T[] => {
      const out: T[] = []
      for (const item of items) {
        if (this.isSupersededByMutation(item.deviceId, mutationSnap)) {
          continue
        }
        const fence = this.removedVersions.get(item.deviceId)
        if (fence) {
          if (isOlderOrEqualRevision(item.bindingRevision, fence.bindingRevision)) {
            continue
          }
          // Strictly newer binding_revision proves a legitimate fresh rebind: clear old removal fence.
          this.removedVersions.delete(item.deviceId)
        }
        out.push(item)
      }
      return out
    }

    const filteredBound = filterByFence(boundCases)
    const filteredHw = filterByFence(hardware)
    const presentIds = new Set([...filteredBound.map(b => b.deviceId), ...filteredHw.map(h => h.deviceId)])

    // Reconcile pending ambiguous removals ONLY against an authoritative atomic inventory snapshot
    // started strictly AFTER the removal entered pending_reconcile (never pre-timeout reads or 404/405 fallbacks!).
    if (atomic) {
      for (const [pendingId, pendingInfo] of [...this.pendingRemovals.entries()]) {
        if (this.isSupersededByMutation(pendingId, mutationSnap)) continue
        if (fetchStartGlobalGen < pendingInfo.mutationGen || fetchStartMonoMs < pendingInfo.reconcileAfterMonoMs) {
          continue
        }
        if (!presentIds.has(pendingId)) {
          this.pendingRemovals.delete(pendingId)
          this.telemetryByCaseId.delete(pendingId)
          this.removedVersions.set(pendingId, {
            bindingRevision: pendingInfo.expectedBindingRevision,
            recordedAtWallMs: this.clock.nowWallMs(),
          })
        } else {
          // Fresh post-timeout atomic inventory proves either a new rebind or that the timed-out
          // request did not commit server-side: unblock remove so the user is never permanently locked out.
          this.pendingRemovals.delete(pendingId)
        }
      }
    }

    // Prune stale telemetry for cases no longer bound to this account.
    for (const cachedCaseId of [...this.telemetryByCaseId.keys()]) {
      if (!presentIds.has(cachedCaseId) && !this.isSupersededByMutation(cachedCaseId, mutationSnap)) {
        this.telemetryByCaseId.delete(cachedCaseId)
      }
    }

    const snapshot: CloudInventorySnapshot = {
      accountKey: ctx.accountKey,
      environment: ctx.environment,
      atomic,
      snapshotAtMs,
      fetchedAtMs: this.clock.nowWallMs(),
      boundCases: filteredBound,
      hardware: filteredHw,
      adoptions: adoptions.filter(a => presentIds.has(a.caseId) && !this.isSupersededByMutation(a.recorderId, mutationSnap)),
    }
    this.inventory = snapshot
    return snapshot
  }

  private async fetchCaseStatusBatch(
    ctx: { accountKey: string; environment: CaseUsbEnvironment; generation: number },
    batchIds: readonly string[] | undefined,
    mutationSnap: ReadonlyMap<string, number>,
    options: { bypassInFlight?: boolean | undefined; background?: boolean | undefined; signal?: AbortSignal | undefined },
  ): Promise<{ seenIds: Set<string>; truncated: boolean; serverTimeMs: number | null }> {
    const startMono = this.clock.nowMonotonicMs()
    const body: Record<string, unknown> =
      batchIds && batchIds.length > 0 ? { case_ids: [...batchIds] } : {}
    const res = await this.runtime.authenticatedDeviceRead<RawCaseStatusResponse>(
      '/api/v1/device/case/status',
      body,
      undefined,
      options.signal,
      {
        lane: options.background ? 'background-read' : 'interactive-read',
        bypassCache: true,
        cacheMs: 0,
        ...(options.bypassInFlight ? { bypassInFlight: true } : {}),
      },
    )
    const endMono = this.clock.nowMonotonicMs()
    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }

    const rttS = Math.max(0, (endMono - startMono) / 1000)
    const halfRttS = rttS / 2
    const serverTimeRaw = Math.trunc(asFiniteNumber(res.server_time, 0))
    const serverTimeMs = serverTimeRaw > 0 ? serverTimeRaw : this.clock.nowWallMs()
    this.serverTimeMs = serverTimeMs

    const seenIds = new Set<string>()
    const rawCases = Array.isArray(res.cases) ? (res.cases as RawCaseStatusItem[]) : []

    for (const item of rawCases) {
      if (!item || typeof item !== 'object') continue
      const caseId = asString(item.case_id)
      if (!caseId) continue
      seenIds.add(caseId)

      if (this.isSupersededByMutation(caseId, mutationSnap)) continue
      const cloudBindingRevision = asNullableString(item.binding_revision)
      const fence = this.removedVersions.get(caseId)
      if (fence && isOlderOrEqualRevision(cloudBindingRevision, fence.bindingRevision)) {
        continue
      }

      if (item.reported_at === null || item.reported_at === undefined) {
        this.telemetryByCaseId.delete(caseId)
        continue
      }
      const reportedAtMs = Math.trunc(asFiniteNumber(item.reported_at, 0))
      if (reportedAtMs <= 0 || !item.telemetry || typeof item.telemetry !== 'object') {
        continue
      }
      let parsed
      try {
        parsed = parseCaseStatusJson(item.telemetry as Record<string, unknown>, [], reportedAtMs)
      } catch {
        continue
      }
      if (parsed.caseId !== caseId) continue
      if (parsed.environment !== null && parsed.environment !== ctx.environment) continue

      const rawServerAgeS = Math.max(0, (serverTimeMs - reportedAtMs) / 1000)
      const displayAgeS = rawServerAgeS + halfRttS
      const conservativeAgeS = rawServerAgeS + rttS

      const existing = this.telemetryByCaseId.get(caseId)
      if (existing) {
        // Monotonic cloud binding_revision guard
        if (isStrictlyOlderRevision(cloudBindingRevision, existing.bindingRevision)) {
          continue
        }
        const sameBindingRev =
          cloudBindingRevision === null ||
          existing.bindingRevision === null ||
          cloudBindingRevision === existing.bindingRevision
        if (sameBindingRev) {
          if (existing.parsed.bootId && parsed.bootId && existing.parsed.bootId === parsed.bootId) {
            if (parsed.seq !== null && existing.parsed.seq !== null && parsed.seq < existing.parsed.seq) {
              continue
            }
            // Same (bootId, seq) is the SAME device telemetry snapshot: NEVER replace content or shorten observation age,
            // even if reported_at shifted slightly on the server.
            if (parsed.seq !== null && existing.parsed.seq !== null && parsed.seq === existing.parsed.seq) {
              const elapsedOldS = Math.max(0, (endMono - existing.receivedMonotonicMs) / 1000)
              const mergedDisplayAgeS = Math.max(existing.serverAgeAtReceiveS + elapsedOldS, displayAgeS)
              const mergedConservativeAgeS = Math.max(
                mergedDisplayAgeS,
                Math.min(existing.conservativeAgeAtReceiveS + elapsedOldS, conservativeAgeS),
              )
              this.telemetryByCaseId.set(caseId, {
                ...existing,
                serverAgeAtReceiveS: mergedDisplayAgeS,
                conservativeAgeAtReceiveS: mergedConservativeAgeS,
                requestRttS: rttS,
                receivedMonotonicMs: endMono,
                fetchedAtMonotonicMs: endMono,
                clockJumpPendingRevalidation: false,
              })
              continue
            }
          } else if (reportedAtMs < existing.reportedAtMs) {
            // Different boot_id: NEVER compare seq; compare reported_at instead.
            continue
          }
        }
      }

      this.telemetryByCaseId.set(caseId, {
        caseId,
        bindingRevision: cloudBindingRevision,
        reportedAtMs,
        serverAgeAtReceiveS: displayAgeS,
        conservativeAgeAtReceiveS: conservativeAgeS,
        requestRttS: rttS,
        receivedMonotonicMs: endMono,
        fetchedAtMonotonicMs: endMono,
        clockJumpPendingRevalidation: false,
      parsed,
      })
    }

    return { seenIds, truncated: res.truncated === true, serverTimeMs }
  }

  async fetchCaseStatus(
    caseIds?: readonly string[],
    options: {
      bypassInFlight?: boolean | undefined
      background?: boolean | undefined
      expectedAccountKey?: string | undefined
      signal?: AbortSignal | undefined
    } = {},
  ): Promise<ReadonlyMap<string, CloudCaseTelemetryRecord>> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const fetchStartGlobalGen = this.globalMutationGen
    const fetchStartMonoMs = this.clock.nowMonotonicMs()
    const mutationSnap = this.snapshotMutationGenerations()

    const uniqueIds = caseIds
      ? [...new Set(caseIds.map(id => id.trim()).filter(Boolean))]
      : []

    if (uniqueIds.length > 0) {
      for (let i = 0; i < uniqueIds.length; i += MAX_CASE_STATUS_BATCH) {
        const chunk = uniqueIds.slice(i, i + MAX_CASE_STATUS_BATCH)
        await this.fetchCaseStatusBatch(ctx, chunk, mutationSnap, options)
      }
      return this.telemetryByCaseId
    }

    // Unfiltered query first; if backend truncates (>16 cases), follow up in <=16 chunks for missing known bound cases.
    const first = await this.fetchCaseStatusBatch(ctx, undefined, mutationSnap, options)
    if (first.truncated && this.inventory) {
      const knownCaseIds = [
        ...new Set([
          ...this.inventory.boundCases.map(c => c.deviceId),
          ...this.inventory.hardware.filter(h => h.deviceType === 'case').map(h => h.deviceId),
        ]),
      ]
      const missing = knownCaseIds.filter(id => !first.seenIds.has(id))
      for (let i = 0; i < missing.length; i += MAX_CASE_STATUS_BATCH) {
        const chunk = missing.slice(i, i + MAX_CASE_STATUS_BATCH)
        await this.fetchCaseStatusBatch(ctx, chunk, mutationSnap, options)
      }
    }
    return this.telemetryByCaseId
  }

  async getSyncSettings(options: CloudDeviceSyncSettingsReadOptions = {}): Promise<DeviceSyncSettings> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    // Strictly send empty {} body — NEVER send Host/browser time_zone on read.
    const raw = await this.runtime.authenticatedAudioPost<RawSyncSettingsResponse>(
      '/api/v1/audio/device-sync/settings/get',
      {},
      undefined,
      options.signal,
      {
        lane: options.background ? 'background-read' : 'interactive-read',
        bypassCache: true,
        cacheMs: 0,
      },
    )
    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }
    const settings: DeviceSyncSettings = {
      autoSummaryEnabled: raw.auto_summary_enabled !== false,
      pushEnabled: raw.push_enabled !== false,
      updatedAt: Math.trunc(asFiniteNumber(raw.updated_at, 0)),
    }
    this.syncSettings = settings
    return settings
  }

  async setSyncSettings(
    patch: CloudDeviceSyncSettingsPatch,
    options: CloudDeviceSyncSettingsWriteOptions = {},
  ): Promise<DeviceSyncSettings> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const body: Record<string, unknown> = {}
    if (typeof patch.autoSummaryEnabled === 'boolean') {
      body.auto_summary_enabled = patch.autoSummaryEnabled
    }
    if (typeof patch.pushEnabled === 'boolean') {
      body.push_enabled = patch.pushEnabled
    }
    if (Object.keys(body).length === 0) {
      throw new ArkmePluginError('invalid-params', '请至少指定一项需要修改的同步设置', false, 400)
    }
    // Strictly omit time_zone when updating switches so user's mobile/cloud timezone is never overwritten.
    const raw = await this.runtime.authenticatedAudioPost<RawSyncSettingsResponse>(
      '/api/v1/audio/device-sync/settings/set',
      body,
      undefined,
      options.signal,
      { lane: 'write', bypassCache: true },
    )
    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }
    const settings: DeviceSyncSettings = {
      autoSummaryEnabled: raw.auto_summary_enabled !== false,
      pushEnabled: raw.push_enabled !== false,
      updatedAt: Math.trunc(asFiniteNumber(raw.updated_at, 0)),
    }
    this.syncSettings = settings
    return settings
  }

  async adoptPendant(
    input: CloudDeviceAdoptInput,
    options: CloudDeviceMutationOptions = {},
  ): Promise<AdoptPendantResult> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const caseId = input.caseId.trim()
    const recorderId = input.recorderId.trim()
    if (!VALID_CASE_ID.test(caseId) || !VALID_CASE_ID.test(recorderId)) {
      throw new ArkmePluginError('invalid-params', '设备标识无效', false, 400)
    }
    if (input.expectedExpiresAt !== undefined && input.expectedExpiresAt <= this.clock.nowWallMs()) {
      throw new ArkmePluginError('adoption-expired', '该待添加吊坠请求已过期，请将吊坠重新放回充电盒后刷新', false, 409)
    }

    this.bumpMutationGenerations([caseId, recorderId])
    // Strict body: { recorder_id, case_id } (no expected_states accepted by /hardware/adopt).
    const receipt = await this.runtime.authenticatedDevicePost<{ device_id?: string; case_id?: string }>(
      '/api/v1/device/hardware/adopt',
      { recorder_id: recorderId, case_id: caseId },
      undefined,
      options.signal,
      { trackWriteOutcome: true },
    )
    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }

    // Immediately re-fetch inventory bypassing in-flight coalescing so adopt result is causally fresh.
    await this.fetchInventory({
      bypassInFlight: true,
      expectedAccountKey: options.expectedAccountKey,
      signal: options.signal,
    }).catch(() => undefined)
    await this.fetchCaseStatus([caseId], {
      bypassInFlight: true,
      expectedAccountKey: options.expectedAccountKey,
      signal: options.signal,
    }).catch(() => undefined)

    const rec = this.telemetryByCaseId.get(caseId)
    const nowMono = this.clock.nowMonotonicMs()
    const caseOnline = Boolean(
      rec &&
        !rec.clockJumpPendingRevalidation &&
        rec.serverAgeAtReceiveS + Math.max(0, (nowMono - rec.receivedMonotonicMs) / 1000) <= DISPLAY_OBSERVATION_MAX_AGE_S,
    )
    const overview = await this.getOverview({
      refresh: false,
      expectedAccountKey: options.expectedAccountKey,
      localRecorder: options.localRecorder,
      localCase: options.localCase,
      signal: options.signal,
    }).catch(() => undefined)

    return {
      deviceId: receipt.device_id ?? recorderId,
      caseId: receipt.case_id ?? caseId,
      caseOnline,
      message: caseOnline
        ? '已添加到当前账号，充电盒将自动同步该吊坠的录音。'
        : '已添加到当前账号，将吊坠放回已联网的充电盒后即可生效。',
      ...(overview ? { overview } : {}),
    }
  }

  async removeHardwareNow(
    input: CloudDeviceRemoveNowInput,
    options: CloudDeviceMutationOptions = {},
  ): Promise<RemoveNowResult> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const uniqueIds = [...new Set(input.deviceIds.map(id => id.trim()).filter(Boolean))]
    if (uniqueIds.length < 1 || uniqueIds.length > MAX_REMOVE_NOW_DEVICES) {
      throw new ArkmePluginError(
        'invalid-params',
        `单次只能移除 1 到 ${MAX_REMOVE_NOW_DEVICES} 台设备`,
        false,
        400,
      )
    }
    for (const id of uniqueIds) {
      if (!VALID_CASE_ID.test(id)) {
        throw new ArkmePluginError('invalid-params', '待移除设备标识无效', false, 400)
      }
    }
    if (options.localCase?.hasActiveWork()) {
      throw new ArkmePluginError('device-upgrade-active', '当前正在执行固件升级或 USB 操作，请等待完成后再移除设备', false, 409)
    }
    const validatedExpected = validateRemoveNowExpectedStates(uniqueIds, input.expectedStates)

    const preRemovalRevs = new Map<string, string | null>()
    const preRemovalAccessGens = new Map<string, string | null>()
    for (const id of uniqueIds) {
      const bound = this.inventory?.boundCases.find(b => b.deviceId === id)
      const hw = this.inventory?.hardware.find(h => h.deviceId === id)
      preRemovalRevs.set(
        id,
        validatedExpected?.[id]?.binding_revision ?? hw?.bindingRevision ?? bound?.bindingRevision ?? null,
      )
      preRemovalAccessGens.set(
        id,
        validatedExpected?.[id]?.access_generation ?? hw?.accessGeneration ?? null,
      )
    }

    const removalMutationGen = this.bumpMutationGenerations(uniqueIds)
    const body: Record<string, unknown> = {
      device_ids: uniqueIds,
      ...(validatedExpected ? { expected_states: validatedExpected } : {}),
    }

    let removedIds: string[]
    try {
      const res = await this.runtime.authenticatedDevicePost<{ device_ids?: unknown }>(
        '/api/v1/device/hardware/remove-now',
        body,
        undefined,
        options.signal,
        { trackWriteOutcome: true },
      )
      removedIds = Array.isArray(res.device_ids)
        ? res.device_ids.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
        : uniqueIds
    } catch (error) {
      // On ambiguous write outcome (timeout/network drop after dispatch), NEVER fake success or auto-retry.
      if (
        error instanceof ArkmePluginError &&
        (error.writeOutcomeUnknown === true || error.code === 'arkme-timeout' || error.code === 'arkme-network-error')
      ) {
        // Advance generation & monotonic boundary AFTER entering pending_reconcile so any 5s poll
        // that started while remove-now was in flight CANNOT prematurely clear pendingRemovals.
        const postTimeoutGen = this.bumpMutationGenerations(uniqueIds)
        const submittedAtMs = this.clock.nowWallMs()
        const reconcileAfterMonoMs = this.clock.nowMonotonicMs()
        for (const id of uniqueIds) {
          this.pendingRemovals.set(id, {
            submittedAtMs,
            reconcileAfterMonoMs,
            mutationGen: postTimeoutGen,
            expectedBindingRevision: preRemovalRevs.get(id) ?? null,
            expectedAccessGeneration: preRemovalAccessGens.get(id) ?? null,
          })
        }
        const overview = await this.getOverview({
          refresh: false,
          expectedAccountKey: options.expectedAccountKey,
          localRecorder: options.localRecorder,
          localCase: options.localCase,
          signal: options.signal,
        }).catch(() => undefined)
        return {
          outcome: 'pending_reconcile',
          deviceIds: uniqueIds,
          message: '移除请求超时，暂无法确认云端结果，请稍后刷新设备列表核对。',
          ...(overview ? { overview } : {}),
        }
      }
      throw new ArkmePluginError(
        error instanceof ArkmePluginError ? error.code : 'device-remove-failed',
        formatCloudErrorMessage(error, '移除设备失败，请刷新列表后重试'),
        false,
        error instanceof ArkmePluginError ? error.httpStatus : 502,
        { cause: error },
      )
    }

    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }

    const nowWall = this.clock.nowWallMs()
    const removedSet = new Set(removedIds)
    for (const id of removedIds) {
      this.removedVersions.set(id, {
        bindingRevision: preRemovalRevs.get(id) ?? null,
        recordedAtWallMs: nowWall,
      })
      this.pendingRemovals.delete(id)
      this.telemetryByCaseId.delete(id)
    }
    // Atomically prune confirmed-removed devices from in-memory inventory AND local USB telemetry cache
    // immediately so an offline/cached USB case.json cannot resurface as an unredacted standalone card.
    if (this.inventory) {
      this.inventory = {
        ...this.inventory,
        boundCases: this.inventory.boundCases.filter(c => !removedSet.has(c.deviceId)),
        hardware: this.inventory.hardware.filter(h => !removedSet.has(h.deviceId)),
        adoptions: this.inventory.adoptions.filter(a => !removedSet.has(a.caseId) && !removedSet.has(a.recorderId)),
      }
    }
    await options.localCase?.revokeRemovedCases?.(removedIds).catch(() => undefined)

    await this.fetchInventory({
      bypassInFlight: true,
      expectedAccountKey: options.expectedAccountKey,
      signal: options.signal,
    }).catch(() => undefined)
    const overview = await this.getOverview({
      refresh: false,
      expectedAccountKey: options.expectedAccountKey,
      localRecorder: options.localRecorder,
      localCase: options.localCase,
      signal: options.signal,
    }).catch(() => undefined)

    return {
      outcome: 'removed',
      deviceIds: removedIds,
      message: removedIds.length > 1 ? '已从当前账号移除这套设备。' : '已从当前账号移除该设备。',
      ...(overview ? { overview } : {}),
    }
  }

  async getOverview(options: CloudDeviceOverviewOptions = {}): Promise<DeviceCenterOverview> {
    const ctx = await this.ensureAccount(options.expectedAccountKey)
    const shouldFetchCloud = options.refresh !== false || this.inventory === null

    let cloudError: string | null = null
    if (shouldFetchCloud) {
      try {
        const inv = await this.fetchInventory({
          bypassInFlight: options.bypassInFlight,
          background: options.background,
          expectedAccountKey: options.expectedAccountKey,
          signal: options.signal,
        })
        const caseIds = [
          ...new Set([
            ...inv.boundCases.map(c => c.deviceId),
            ...inv.hardware.filter(h => h.deviceType === 'case').map(h => h.deviceId),
          ]),
        ]
        if (caseIds.length > 0) {
          await this.fetchCaseStatus(caseIds.length > MAX_CASE_STATUS_BATCH ? caseIds : undefined, {
            bypassInFlight: options.bypassInFlight,
            background: options.background,
            expectedAccountKey: options.expectedAccountKey,
            signal: options.signal,
          }).catch(() => {
            /* Case status query failure must not hide the already-fetched bound device list. */
          })
        }
      } catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'device-account-changed') {
          throw error
        }
        cloudError = formatCloudErrorMessage(error, '云端设备列表暂时无法刷新')
      }
      if (!options.background && this.syncSettings === null) {
        await this.getSyncSettings({
          background: true,
          expectedAccountKey: options.expectedAccountKey,
          signal: options.signal,
        }).catch(() => undefined)
      }
    }

    // Passive-only local desktop USB snapshot (zero serial opens; omitted completely in webMode).
    let localSnapshot: LocalRecorderSnapshot | null = null
    let localLiveParsed = new Map<string, LiveLocalCaseObservation>()
    if (options.localRecorder || options.localCase) {
      try {
        const [recSnap, caseSnap, liveParsed] = await Promise.all([
          options.localRecorder ? options.localRecorder.snapshot() : Promise.resolve(null),
          options.localCase ? options.localCase.snapshot() : Promise.resolve(null),
          options.localCase ? options.localCase.liveParsedStatusesForHost() : Promise.resolve(new Map()),
        ])
        localLiveParsed = liveParsed
        localSnapshot = {
          supported: Boolean(recSnap?.supported || caseSnap?.supported),
          ...(recSnap?.reason ? { reason: recSnap.reason } : {}),
          devices: recSnap?.devices ?? [],
          cases: caseSnap?.cases ?? [],
          casePortsPresent: Boolean(caseSnap?.casePortsPresent),
          recorderPortsPresent: Boolean(recSnap?.recorderPortsPresent),
          recoveryPortsPresent: Boolean(recSnap?.recoveryPortsPresent),
          ...(recSnap?.presentRecorderSerials ? { presentRecorderSerials: recSnap.presentRecorderSerials } : {}),
          ...(recSnap?.pendantUsbBySerial ? { pendantUsbBySerial: recSnap.pendantUsbBySerial } : {}),
        }
      } catch {
        localSnapshot = null
      }
    }

    if (this.accountGeneration !== ctx.generation) {
      throw new ArkmePluginError('device-account-changed', '登录账号已变化，请重新打开设备页', false, 409)
    }

    return projectDeviceCenterOverview({
      accountKey: ctx.rawAccountKey,
      environment: ctx.environment,
      nowWallMs: this.clock.nowWallMs(),
      nowMonotonicMs: this.clock.nowMonotonicMs(),
      desktopUsbSupported: Boolean(localSnapshot?.supported),
      cloudInventory: this.inventory,
      cloudError,
      serverTimeMs: this.serverTimeMs,
      cloudTelemetryByCaseId: this.telemetryByCaseId,
      pendingRemovalIds: new Set(this.pendingRemovals.keys()),
      localSnapshot,
      localLiveParsedByCaseId: localLiveParsed,
      syncSettings: this.syncSettings,
    })
  }
}
