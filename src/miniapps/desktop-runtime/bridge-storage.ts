// PARITY_SPEC: docs/feature-parity/miniapp-unified-cache.md (跨端对齐必读：mp.cache.* 零权限宿主桥与 strict_isolated 硬阻断)
import {
  MINIAPP_ID_RE,
  isPlainObject,
  type ArkmeDesktopMiniAppRuntimeOptions,
  type DesktopMiniAppSessionInternal,
  type LocalTeamCollectionBucket,
  type LocalTeamCollectionDoc,
} from './types.js'
import { extractStrictPositiveTeamId } from './open-policy.js'
import type { DesktopMiniAppLocalStorageManager } from './local-store.js'

export interface BridgeStorageHost {
  readonly options: Pick<ArkmeDesktopMiniAppRuntimeOptions, 'extensionPost'>
  readonly sessions: Map<string, DesktopMiniAppSessionInternal>
  readonly localTeamCollections: Map<string, LocalTeamCollectionBucket>
  readonly localStorageManager?: DesktopMiniAppLocalStorageManager
  readonly runtimeEnvironment?: string
  assertSessionArtifactMatchesInstallation?(session: DesktopMiniAppSessionInternal): void
}

export function handleLocalStoreMethod(
  hostOrSession: BridgeStorageHost | DesktopMiniAppSessionInternal,
  sessionOrMethod: DesktopMiniAppSessionInternal | string,
  methodOrParams: string | Record<string, unknown>,
  maybeParams?: Record<string, unknown>,
): { ok: true; data: unknown } | { ok: false; code: string; message: string } {
  const hasHost = typeof sessionOrMethod !== 'string'
  const host = hasHost ? (hostOrSession as BridgeStorageHost) : undefined
  const session = (hasHost ? sessionOrMethod : hostOrSession) as DesktopMiniAppSessionInternal
  const method = (hasHost ? methodOrParams : sessionOrMethod) as string
  const params = ((hasHost ? maybeParams : methodOrParams) ?? {}) as Record<string, unknown>

  const MAX_KEY_BYTES = 128
  const MAX_VALUE_BYTES = 64 * 1024
  const MAX_BATCH_KEYS = 20
  const MAX_BATCH_BYTES = 192 * 1024
  const MAX_TOTAL_KEYS = 500
  const MAX_TOTAL_BYTES = 2 * 1024 * 1024

  const env = host?.runtimeEnvironment ?? 'prod'
  const store = host?.localStorageManager
    ? host.localStorageManager.getLocalKVMap(env, session)
    : session.localOnlyKV
  const persistStore = (): void => {
    host?.localStorageManager?.persistLocalKVMap(env, session, store)
  }
  const isValidKey = (k: string): boolean => {
    if (!k || k.includes('\0')) return false
    const b = Buffer.byteLength(k, 'utf8')
    return b >= 1 && b <= MAX_KEY_BYTES
  }
  const bytesOfMap = (m: Map<string, string>): number => {
    let total = 0
    for (const [k, v] of m.entries()) total += Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v, 'utf8')
    return total
  }

  if (method === 'mp.local.get') {
    if (!Array.isArray(params.keys) || params.keys.length === 0) {
      return { ok: false, code: 'invalid_request', message: 'mp.local.get 需要非空 keys 数组' }
    }
    if (params.keys.length > MAX_BATCH_KEYS) {
      return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
    }
    const items: Record<string, string | null> = {}
    let responseBytes = 2
    for (const rawKey of params.keys) {
      if (typeof rawKey !== 'string' || !isValidKey(rawKey)) {
        return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
      }
      const val = store.get(rawKey) ?? null
      responseBytes += Buffer.byteLength(JSON.stringify(rawKey), 'utf8') + Buffer.byteLength(JSON.stringify(val), 'utf8') + 2
      if (responseBytes > MAX_BATCH_BYTES) {
        return { ok: false, code: 'payload_too_large', message: '单批本地存储读取总大小超过 192 KiB 上限' }
      }
      items[rawKey] = val
    }
    return { ok: true, data: { items } }
  }
  if (method === 'mp.local.set') {
    const rawItems = params.items
    if (!rawItems || typeof rawItems !== 'object' || Array.isArray(rawItems)) {
      return { ok: false, code: 'invalid_request', message: 'mp.local.set 需要非空 items 对象（Record<string, string>）' }
    }
    const entries = Object.entries(rawItems as Record<string, unknown>)
    if (entries.length === 0) {
      return { ok: false, code: 'invalid_request', message: 'mp.local.set 需要非空 items 对象（Record<string, string>）' }
    }
    if (entries.length > MAX_BATCH_KEYS) {
      return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
    }
    let batchBytes = 2
    const validated: Array<[string, string]> = []
    for (const [k, v] of entries) {
      if (!isValidKey(k)) {
        return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
      }
      if (typeof v !== 'string') {
        return { ok: false, code: 'invalid_request', message: 'mp.local.set 所有值必须为字符串（对象请先 JSON.stringify）' }
      }
      if (Buffer.byteLength(v, 'utf8') > MAX_VALUE_BYTES) {
        return { ok: false, code: 'payload_too_large', message: '单条本地存储值超过 64 KiB 上限' }
      }
      batchBytes += Buffer.byteLength(JSON.stringify(k), 'utf8') + Buffer.byteLength(JSON.stringify(v), 'utf8') + 2
      if (batchBytes > MAX_BATCH_BYTES) {
        return { ok: false, code: 'payload_too_large', message: '单批本地存储写入总大小超过 192 KiB 上限' }
      }
      validated.push([k, v])
    }
    // Atomic candidate check before mutating store
    const candidate = new Map(store)
    for (const [k, v] of validated) candidate.set(k, v)
    const nextBytes = bytesOfMap(candidate)
    if (candidate.size > MAX_TOTAL_KEYS || nextBytes > MAX_TOTAL_BYTES) {
      return { ok: false, code: 'quota_exceeded', message: '本地离线存储已达上限（2 MiB / 500 键）' }
    }
    for (const [k, v] of validated) store.set(k, v)
    persistStore()
    return {
      ok: true,
      data: { key_count: store.size, bytes_used: nextBytes, max_bytes: MAX_TOTAL_BYTES, max_keys: MAX_TOTAL_KEYS },
    }
  }
  if (method === 'mp.local.remove') {
    if (!Array.isArray(params.keys) || params.keys.length === 0) {
      return { ok: false, code: 'invalid_request', message: 'mp.local.remove 需要非空 keys 数组' }
    }
    if (params.keys.length > MAX_BATCH_KEYS) {
      return { ok: false, code: 'invalid_request', message: '单批本地存储读写键数必须在 1..20 之间' }
    }
    const validKeys: string[] = []
    for (const rawKey of params.keys) {
      if (typeof rawKey !== 'string' || !isValidKey(rawKey)) {
        return { ok: false, code: 'invalid_request', message: '本地存储键名不合法（1..128 字节且不含空字符）' }
      }
      validKeys.push(rawKey)
    }
    for (const k of validKeys) store.delete(k)
    persistStore()
    return { ok: true, data: { key_count: store.size, bytes_used: bytesOfMap(store) } }
  }
  if (method === 'mp.local.listKeys') {
    const prefix = typeof params.prefix === 'string' ? params.prefix : ''
    const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
    return { ok: true, data: { keys, key_count: store.size, bytes_used: bytesOfMap(store) } }
  }
  if (method === 'mp.local.getMeta') {
    return {
      ok: true,
      data: { key_count: store.size, bytes_used: bytesOfMap(store), max_bytes: MAX_TOTAL_BYTES, max_keys: MAX_TOTAL_KEYS },
    }
  }
  if (method === 'mp.local.clear') {
    store.clear()
    persistStore()
    return { ok: true, data: { cleared: true, key_count: 0, bytes_used: 0 } }
  }
  return { ok: false, code: 'method_not_found', message: `不支持的 local 存储方法: ${method}` }
}

export async function handleStorageMethod(
  host: BridgeStorageHost,
  
  session: DesktopMiniAppSessionInternal,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  if (MINIAPP_ID_RE.test(session.extensionId)) {
    const base = { installation_id: session.installationId, extension_id: session.extensionId }
    if (method === 'mp.storage.get') {
      const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
      const res = await host.options.extensionPost<{ values?: Record<string, string>; missing_keys?: string[] }>(
        '/api/v1/miniapps/storage/get',
        { ...base, keys },
        signal,
      )
      const items: Record<string, string | null> = {}
      for (const k of keys) {
        items[k] = res.values && Object.prototype.hasOwnProperty.call(res.values, k) ? res.values[k]! : null
      }
      return { items }
    }
    if (method === 'mp.storage.set') {
      const rawItems = params.items && typeof params.items === 'object' ? params.items as Record<string, unknown> : {}
      const items = Object.entries(rawItems).map(([key, value]) => ({ key, value: String(value) }))
      const res = await host.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
        '/api/v1/miniapps/storage/set',
        { ...base, client_schema_version: session.storageSchemaVersion, items },
        signal,
      )
      return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
    }
    if (method === 'mp.storage.remove') {
      const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
      const res = await host.options.extensionPost<{ key_count?: number; total_bytes?: number }>(
        '/api/v1/miniapps/storage/delete',
        { ...base, client_schema_version: session.storageSchemaVersion, keys },
        signal,
      )
      return { bytes_used: res.total_bytes ?? 0, key_count: res.key_count ?? 0 }
    }
    if (method === 'mp.storage.listKeys') {
      return await host.options.extensionPost('/api/v1/miniapps/storage/list-keys', {
        ...base,
        ...(typeof params.prefix === 'string' ? { prefix: params.prefix } : {}),
        ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
      }, signal)
    }
    if (method === 'mp.storage.getMeta') {
      return await host.options.extensionPost('/api/v1/miniapps/storage/meta', base, signal)
    }
    if (method === 'mp.storage.commitMigration') {
      const migrationToken = typeof params.migration_token === 'string' ? params.migration_token.trim() : ''
      if (!migrationToken) {
        throw new Error('migration_token is required')
      }
      return await host.options.extensionPost('/api/v1/miniapps/storage/migration/commit', {
        ...base,
        migration_token: migrationToken,
      }, signal)
    }
  }

  // Unpublished local directory preview -> ephemeral in-memory KV
  if (method === 'mp.storage.get') {
    const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
    const items: Record<string, string | null> = {}
    for (const k of keys) items[k] = session.localKV.get(k) ?? null
    return { items }
  }
  if (method === 'mp.storage.set') {
    const rawItems = params.items && typeof params.items === 'object' ? params.items as Record<string, unknown> : {}
    for (const [k, v] of Object.entries(rawItems)) session.localKV.set(k, String(v))
    let totalBytes = 0
    for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
    return { bytes_used: totalBytes, key_count: session.localKV.size }
  }
  if (method === 'mp.storage.remove') {
    const keys = Array.isArray(params.keys) ? params.keys.map(String) : []
    for (const k of keys) session.localKV.delete(k)
    let totalBytes = 0
    for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
    return { bytes_used: totalBytes, key_count: session.localKV.size }
  }
  if (method === 'mp.storage.listKeys') {
    const prefix = typeof params.prefix === 'string' ? params.prefix : ''
    const keys = [...session.localKV.keys()].filter((k) => k.startsWith(prefix)).sort()
    return { keys, has_more: false }
  }
  if (method === 'mp.storage.getMeta') {
    let totalBytes = 0
    for (const [k, v] of session.localKV.entries()) totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v)
    return { stored_schema_version: session.storageSchemaVersion, key_count: session.localKV.size, total_bytes: totalBytes }
  }
  throw new Error('本地未上架预览不支持 commitMigration')
}

export async function handleCollectionMethod(
  host: BridgeStorageHost,
  
  session: DesktopMiniAppSessionInternal,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const actionMap: Record<string, { path: string; isWrite: boolean }> = {
    'mp.collection.upsert': { path: '/api/v1/miniapps/collection/upsert', isWrite: true },
    'mp.collection.delete': { path: '/api/v1/miniapps/collection/delete', isWrite: true },
    'mp.collection.query': { path: '/api/v1/miniapps/collection/query', isWrite: false },
    'mp.collection.sync': { path: '/api/v1/miniapps/collection/sync', isWrite: false },
    'mp.collection.beginMigration': { path: '/api/v1/miniapps/collection/migration/begin', isWrite: false },
    'mp.collection.commitMigration': { path: '/api/v1/miniapps/collection/migration/commit', isWrite: false },
    'mp.collection.abortMigration': { path: '/api/v1/miniapps/collection/migration/abort', isWrite: false },
  }
  const spec = actionMap[method]
  if (!spec) {
    throw new Error(`不支持的 collection 方法: ${method}`)
  }
  if (MINIAPP_ID_RE.test(session.extensionId)) {
    const payload: Record<string, unknown> = {
      ...params,
      installation_id: session.installationId,
      extension_id: session.extensionId,
    }
    if (spec.isWrite && typeof payload.client_schema_version !== 'number') {
      payload.client_schema_version = session.storageSchemaVersion
    }
    return await host.options.extensionPost(spec.path, payload, signal)
  }

  // Unpublished local directory preview -> ephemeral in-memory collection store
  if (method === 'mp.collection.upsert') {
    const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
    const results: Array<Record<string, unknown>> = []
    const now = Date.now()
    for (const item of items) {
      const col = String(item.collection ?? '')
      const docId = String(item.doc_id ?? '')
      const key = `${col}\0${docId}`
      const existing = session.localCollections.get(key)
      const curVer = existing?.version ?? 0
      const isActive = Boolean(existing && !existing.deleted)
      const expVer = typeof item.expected_version === 'number' ? item.expected_version : undefined
      if (expVer !== undefined) {
        if ((expVer === 0 && isActive) || (expVer > 0 && (!isActive || curVer !== expVer))) {
          results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
          continue
        }
      }
      session.localCollectionSeq += 1
      const nextVer = curVer + 1
      session.localCollections.set(key, {
        collection: col,
        doc_id: docId,
        version: nextVer,
        seq: session.localCollectionSeq,
        sort_key: typeof item.sort_key === 'string' ? item.sort_key : undefined,
        tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
        summary: typeof item.summary === 'string' ? item.summary : undefined,
        payload: (item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : {}),
        deleted: false,
        updated_at: now,
      })
      results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: session.localCollectionSeq })
    }
    return {
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: session.localCollectionSeq,
      doc_count: [...session.localCollections.values()].filter((d) => !d.deleted).length,
      total_bytes: 0,
      results,
    }
  }
  if (method === 'mp.collection.delete') {
    const items = Array.isArray(params.items) ? params.items as Array<Record<string, unknown>> : []
    const results: Array<Record<string, unknown>> = []
    const now = Date.now()
    for (const item of items) {
      const col = String(item.collection ?? '')
      const docId = String(item.doc_id ?? '')
      const key = `${col}\0${docId}`
      const existing = session.localCollections.get(key)
      if (!existing || existing.deleted) {
        results.push({ collection: col, doc_id: docId, status: 'applied', version: existing?.version ?? 0, seq: existing?.seq ?? 0 })
        continue
      }
      session.localCollectionSeq += 1
      const nextVer = existing.version + 1
      session.localCollections.set(key, { ...existing, version: nextVer, seq: session.localCollectionSeq, payload: undefined, deleted: true, updated_at: now })
      results.push({ collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: session.localCollectionSeq })
    }
    return {
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: session.localCollectionSeq,
      doc_count: [...session.localCollections.values()].filter((d) => !d.deleted).length,
      total_bytes: 0,
      results,
    }
  }
  if (method === 'mp.collection.query') {
    const col = String(params.collection ?? '')
    const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 50
    const desc = String(params.order ?? '').toLowerCase() === 'desc'
    const list = [...session.localCollections.values()]
      .filter((d) => d.collection === col && !d.deleted)
      .sort((a, b) => {
        const ka = a.sort_key ?? ''
        const kb = b.sort_key ?? ''
        const cmp = ka !== kb ? (ka < kb ? -1 : 1) : (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0)
        return desc ? -cmp : cmp
      })
    return {
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: session.localCollectionSeq,
      items: list.slice(0, limit),
      has_more: list.length > limit,
    }
  }
  if (method === 'mp.collection.sync') {
    const col = typeof params.collection === 'string' ? params.collection : ''
    const sinceSeq = typeof params.since_seq === 'number' ? params.since_seq : 0
    const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(params.limit, 100) : 100
    const list = [...session.localCollections.values()]
      .filter((d) => (!col || d.collection === col) && d.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq)
    return {
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: session.localCollectionSeq,
      min_available_seq: 1,
      items: list.slice(0, limit),
      has_more: list.length > limit,
      full_resync_required: false,
    }
  }
  throw new Error(`本地未上架预览不支持 ${method}`)
}

const KNOWN_TEAM_COLLECTION_ERROR_CODES = new Set([
  'invalid_request',
  'permission_denied',
  'team_access_denied',
  'miniapp_team_write_forbidden',
  'miniapp_team_delete_forbidden',
  'team_data_space_schema_locked',
  'team_data_space_schema_incompatible',
  'team_data_space_conflict',
  'team_data_space_not_found',
  'team_data_space_adopt_disabled',
  'team_data_space_binding_not_found',
  'team_data_space_binding_conflict',
  'team_data_space_binding_revision_conflict',
  'team_data_space_collection_conflict',
  'team_data_space_collection_limit_exceeded',
  'team_data_space_policy_revision_conflict',
  'team_data_space_mount_read_only',
  'team_data_space_write_disabled',
  'team_data_space_mount_write_denied',
  'team_data_space_mount_action_denied',
  'team_data_space_mount_collection_reserved',
  'team_data_space_mount_not_bound',
  'team_data_space_mount_reapproval_required',
  'team_data_space_mount_collection_denied',
  'team_data_space_store_unavailable',
  'resync_truncated',
  'full_resync_required',
  'version_conflict',
  'quota_exceeded',
])
const DYNAMIC_TEAM_ERROR_CODE_RE = /^(?:team_data_space|miniapp_team)_[a-z0-9_]+$/

function extractSafeTeamCollectionMeta(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {}
  const meta: Record<string, unknown> = {}
  if (typeof raw.collection === 'string' && raw.collection.trim() !== '') meta.collection = raw.collection
  if (typeof raw.doc_id === 'string' && raw.doc_id.trim() !== '') meta.doc_id = raw.doc_id
  if (typeof raw.expected_version === 'number' && Number.isFinite(raw.expected_version)) meta.expected_version = raw.expected_version
  if (typeof raw.current_version === 'number' && Number.isFinite(raw.current_version)) meta.current_version = raw.current_version
  if (typeof raw.retry_after_ms === 'number' && Number.isFinite(raw.retry_after_ms) && raw.retry_after_ms >= 0) meta.retry_after_ms = raw.retry_after_ms
  return meta
}

export function mapTeamCollectionError(error: unknown): { code: string; message: string; meta: Record<string, unknown> } {
  const message = error instanceof Error ? error.message : String(error)
  if (error && typeof error === 'object') {
    const asRec = error as { data?: unknown; responseData?: unknown; code?: unknown }
    // `service.extensionPost` throws `ArkmeUpstreamResponseError` with `responseData`; mocks may use `data`.
    const maybeData = asRec.responseData !== undefined ? asRec.responseData : asRec.data
    const dataObj = maybeData && typeof maybeData === 'object' && !Array.isArray(maybeData)
      ? maybeData as Record<string, unknown>
      : undefined
    const meta = extractSafeTeamCollectionMeta(dataObj)
    const dataErrorCode = dataObj ? String(dataObj.error_code ?? '').trim() : ''
    if (dataErrorCode !== '') {
      return { code: dataErrorCode, message, meta }
    }
    const errCode = typeof asRec.code === 'string' ? asRec.code.trim() : ''
    if (KNOWN_TEAM_COLLECTION_ERROR_CODES.has(errCode) || DYNAMIC_TEAM_ERROR_CODE_RE.test(errCode)) {
      return { code: errCode, message, meta }
    }
  }
  return { code: 'upstream_unavailable', message, meta: {} }
}

export function getOrCreateLocalTeamCollectionBucket(
  host: BridgeStorageHost,
  
  session: DesktopMiniAppSessionInternal,
  teamId: number,
): LocalTeamCollectionBucket {
  const extKey = session.extensionId !== '' ? session.extensionId : session.rootDir
  const bucketKey = `${extKey}\0${teamId}`
  let bucket = host.localTeamCollections.get(bucketKey)
  if (!bucket) {
    bucket = { docs: new Map(), seq: 0, idempotency: new Map() }
    host.localTeamCollections.set(bucketKey, bucket)
  }
  return bucket
}

export async function handleTeamCollectionMethod(
  host: BridgeStorageHost,
  
  session: DesktopMiniAppSessionInternal,
  method: string,
  teamId: number,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const actionMap: Record<string, { action: string; path: string; isWrite: boolean }> = {
    'mp.teamCollection.upsert': { action: 'upsert', path: '/api/v1/miniapps/team-collection/upsert', isWrite: true },
    'mp.teamCollection.delete': { action: 'delete', path: '/api/v1/miniapps/team-collection/delete', isWrite: true },
    'mp.teamCollection.query': { action: 'query', path: '/api/v1/miniapps/team-collection/query', isWrite: false },
    'mp.teamCollection.sync': { action: 'sync', path: '/api/v1/miniapps/team-collection/sync', isWrite: false },
    'mp.teamCollection.listMounts': { action: 'mounts', path: '/api/v1/miniapps/team-collection/mounts', isWrite: false },
    'mp.teamCollection.attendanceWifiCheck': { action: 'attendance/wifi-check', path: '/api/v1/miniapps/team-collection/attendance/wifi-check', isWrite: false },
    'mp.teamCollection.attendancePunch': { action: 'attendance/punch', path: '/api/v1/miniapps/team-collection/attendance/punch', isWrite: true },
    'mp.teamCollection.attendanceRemind': { action: 'attendance/remind', path: '/api/v1/miniapps/team-collection/attendance/remind', isWrite: false },
  }
  const spec = actionMap[method]
  if (!spec) {
    throw Object.assign(new Error(`不支持的 teamCollection 方法: ${method}`), { code: 'invalid_request' })
  }
  const extractOptionalMount = (): string | undefined => {
    if (params.mount === undefined || params.mount === null) return undefined
    if (typeof params.mount !== 'string') {
      throw Object.assign(new Error('mount 必须为字符串'), { code: 'invalid_request' })
    }
    const mount = params.mount.trim()
    if (mount === '') return undefined
    if (mount === 'default') {
      throw Object.assign(new Error('mount 不可使用保留名 default'), { code: 'invalid_request' })
    }
    return mount
  }
  if (MINIAPP_ID_RE.test(session.extensionId)) {
    // Fail closed if another window updated the shared installation_id to a newer artifact version/hash.
    host.assertSessionArtifactMatchesInstallation?.(session)
    let payload: Record<string, unknown>
    if (method === 'mp.teamCollection.listMounts') {
      // Strict allowlist for `/api/v1/miniapps/team-collection/mounts`: only server-authenticated
      // installation/extension/team fields are sent in JSON body; artifact identity rides in
      // host-exclusive HTTP headers (`X-Arkme-MiniApp-Version`, `X-Arkme-MiniApp-Web-SHA256`).
      payload = {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        team_id: teamId,
      }
    } else if (method === 'mp.teamCollection.attendanceWifiCheck') {
      const mount = extractOptionalMount()
      payload = {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        team_id: teamId,
        ...(mount ? { mount } : {}),
        ...(typeof params.wifi_bssid === 'string' && params.wifi_bssid.trim() !== '' ? { wifi_bssid: params.wifi_bssid.trim() } : {}),
        ...(typeof params.wifi_ssid === 'string' && params.wifi_ssid.trim() !== '' ? { wifi_ssid: params.wifi_ssid.trim() } : {}),
      }
    } else if (method === 'mp.teamCollection.attendancePunch') {
      const mount = extractOptionalMount()
      const punchType = typeof params.punch_type === 'string' ? params.punch_type.trim() : ''
      if (punchType !== 'wifi' && punchType !== 'field') {
        throw Object.assign(new Error('punch_type 仅支持 wifi 或 field'), { code: 'invalid_request' })
      }
      payload = {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        team_id: teamId,
        punch_type: punchType,
        client_schema_version: typeof params.client_schema_version === 'number'
          ? params.client_schema_version
          : session.storageSchemaVersion,
        ...(mount ? { mount } : {}),
      }
      if (typeof params.direction === 'string' && params.direction.trim() !== '') {
        const direction = params.direction.trim()
        if (direction !== 'in' && direction !== 'out' && direction !== 'auto') {
          throw Object.assign(new Error('direction 仅支持 in、out 或 auto'), { code: 'invalid_request' })
        }
        payload.direction = direction
      }
      if (typeof params.note === 'string') payload.note = params.note
      if (typeof params.field_location_label === 'string') payload.field_location_label = params.field_location_label
      if (isPlainObject(params.native_location)) payload.native_location = params.native_location
      if (typeof params.wifi_bssid === 'string' && params.wifi_bssid.trim() !== '') payload.wifi_bssid = params.wifi_bssid.trim()
      if (typeof params.wifi_ssid === 'string' && params.wifi_ssid.trim() !== '') payload.wifi_ssid = params.wifi_ssid.trim()
      if (typeof params.idempotency_key === 'string' && params.idempotency_key.trim() !== '') payload.idempotency_key = params.idempotency_key.trim()
    } else if (method === 'mp.teamCollection.attendanceRemind') {
      const mount = extractOptionalMount()
      const targetUserId = typeof params.target_user_id === 'number' && Number.isSafeInteger(params.target_user_id) && params.target_user_id > 0
        ? params.target_user_id
        : 0
      if (!targetUserId) {
        throw Object.assign(new Error('attendanceRemind 需要正整数 target_user_id'), { code: 'invalid_request' })
      }
      if (typeof session.userId === 'number' && session.userId > 0 && targetUserId === session.userId) {
        throw Object.assign(new Error('不能向本人发送打卡提醒'), { code: 'invalid_request' })
      }
      const dateStr = typeof params.date === 'string' ? params.date.trim() : ''
      const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
      if (!dateMatch) {
        throw Object.assign(new Error('date 必须为有效日期（YYYY-MM-DD）'), { code: 'invalid_request' })
      }
      const y = Number(dateMatch[1]), m = Number(dateMatch[2]), d = Number(dateMatch[3])
      const probe = new Date(Date.UTC(y, m - 1, d))
      if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== m || probe.getUTCDate() !== d) {
        throw Object.assign(new Error('date 必须为有效日期（YYYY-MM-DD）'), { code: 'invalid_request' })
      }
      const slot = typeof params.slot === 'string' ? params.slot.trim() : ''
      if (slot !== 'in' && slot !== 'out') {
        throw Object.assign(new Error('slot 仅支持 in 或 out'), { code: 'invalid_request' })
      }
      payload = {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        team_id: teamId,
        ...(mount ? { mount } : {}),
        target_user_id: targetUserId,
        date: dateStr,
        slot,
      }
      if (params.kind !== undefined && params.kind !== null) {
        if (typeof params.kind !== 'string') {
          throw Object.assign(new Error('kind 必须为字符串'), { code: 'invalid_request' })
        }
        const kind = params.kind.trim()
        if (kind !== '' && kind !== 'punch' && kind !== 'makeup') {
          throw Object.assign(new Error('kind 仅支持空字符串、punch 或 makeup'), { code: 'invalid_request' })
        }
        if (kind !== '') payload.kind = kind
      }
    } else {
      const reservedKeys = new Set([
        'installation_id',
        'extension_id',
        'team_id',
        'max_age_rating',
        'client_bridge_version',
        'client_version',
        'client_web_sha256',
        'owner_key',
      ])
      payload = {}
      for (const [k, v] of Object.entries(params)) {
        if (reservedKeys.has(k.trim().toLowerCase())) continue
        payload[k] = v
      }
      payload.team_id = teamId
      payload.installation_id = session.installationId
      payload.extension_id = session.extensionId
      if (spec.isWrite && typeof payload.client_schema_version !== 'number') {
        payload.client_schema_version = session.storageSchemaVersion
      }
    }
    const cleanVersion = typeof session.version === 'string' ? session.version.trim() : ''
    const cleanWebSha256 = typeof session.webSha256 === 'string' ? session.webSha256.trim().toLowerCase() : ''
    const headers: Record<string, string> = {
      'X-Arkme-MiniApp-Bridge': '1',
      ...(cleanVersion !== '' ? { 'X-Arkme-MiniApp-Version': cleanVersion } : {}),
      ...(cleanWebSha256 !== '' ? { 'X-Arkme-MiniApp-Web-SHA256': cleanWebSha256 } : {}),
    }
    return await host.options.extensionPost(
      spec.path,
      payload,
      signal,
      { headers },
    )
  }

  if (method === 'mp.teamCollection.listMounts') {
    return {
      team_id: teamId,
      mounts: [],
    }
  }
  if (
    method === 'mp.teamCollection.attendanceWifiCheck'
    || method === 'mp.teamCollection.attendancePunch'
    || method === 'mp.teamCollection.attendanceRemind'
  ) {
    throw Object.assign(new Error('本地未上架预览暂不支持云端考勤受控操作'), { code: 'upstream_unavailable' })
  }
  if (typeof params.mount === 'string' && params.mount.trim() !== '') {
    throw Object.assign(new Error('本地未上架预览未绑定共享数据空间挂载'), { code: 'team_data_space_mount_not_bound' })
  }

  // Unpublished local directory preview -> ephemeral in-memory team collection store isolated by (extensionId, team_id)
  const LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS = 50
  const LOCAL_TEAM_COLLECTION_MAX_DOC_PAYLOAD_BYTES = 64 * 1024
  const LOCAL_TEAM_COLLECTION_MAX_ACTIVE_DOCS = 2000
  const LOCAL_TEAM_COLLECTION_MAX_BUCKET_BYTES = 10 * 1024 * 1024
  const LOCAL_TEAM_COLLECTION_MAX_IDEMPOTENCY = 2048
  const bucket = getOrCreateLocalTeamCollectionBucket(host, session, teamId)
  const recordIdempotency = (idemKey: string, value: Record<string, unknown>): void => {
    if (!idemKey) return
    if (bucket.idempotency.has(idemKey)) {
      bucket.idempotency.delete(idemKey)
    } else {
      while (bucket.idempotency.size >= LOCAL_TEAM_COLLECTION_MAX_IDEMPOTENCY) {
        const oldestKey = bucket.idempotency.keys().next().value
        if (oldestKey === undefined) break
        bucket.idempotency.delete(oldestKey)
      }
    }
    bucket.idempotency.set(idemKey, value)
  }
  const calcBucketUsage = (): { activeDocs: number; totalBytes: number } => {
    let activeDocs = 0
    let totalBytes = 0
    for (const d of bucket.docs.values()) {
      if (!d.deleted) {
        activeDocs += 1
        if (d.payload) totalBytes += Buffer.byteLength(JSON.stringify(d.payload), 'utf8')
      }
    }
    return { activeDocs, totalBytes }
  }

  if (method === 'mp.teamCollection.upsert') {
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw Object.assign(new Error('mp.teamCollection.upsert 需要非空 items 数组'), { code: 'invalid_request' })
    }
    if (params.items.length > LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS) {
      throw Object.assign(new Error(`mp.teamCollection.upsert 单次最多写入 ${LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS} 条文档`), { code: 'invalid_request' })
    }
    const items = params.items as Array<Record<string, unknown>>
    const results: Array<Record<string, unknown>> = []
    const now = Date.now()
    let { activeDocs, totalBytes } = calcBucketUsage()
    for (const item of items) {
      const col = String(item.collection ?? '').trim()
      const docId = String(item.doc_id ?? '').trim()
      if (!col || !docId) {
        results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'invalid_request' })
        continue
      }
      const idemKey = typeof item.idempotency_key === 'string' && item.idempotency_key.trim() !== ''
        ? `upsert\0${col}\0${docId}\0${item.idempotency_key.trim()}`
        : ''
      if (idemKey) {
        const replay = bucket.idempotency.get(idemKey)
        if (replay) {
          results.push({ ...replay, idempotent_replay: true })
          continue
        }
      }
      const key = `${col}\0${docId}`
      const existing = bucket.docs.get(key)
      const curVer = existing?.version ?? 0
      const isActive = Boolean(existing && !existing.deleted)
      const expVer = typeof item.expected_version === 'number' ? item.expected_version : undefined
      if (expVer !== undefined) {
        if ((expVer === 0 && isActive) || (expVer > 0 && (!isActive || curVer !== expVer))) {
          results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
          continue
        }
      }
      const payloadObj = isPlainObject(item.payload) ? item.payload : {}
      const payloadBytes = Buffer.byteLength(JSON.stringify(payloadObj), 'utf8')
      if (payloadBytes > LOCAL_TEAM_COLLECTION_MAX_DOC_PAYLOAD_BYTES) {
        throw Object.assign(
          new Error(`团队集合文档 ${col}/${docId} payload 超过 64 KiB 上限（${payloadBytes} bytes）`),
          { code: 'quota_exceeded' },
        )
      }
      const prevBytes = isActive && existing?.payload
        ? Buffer.byteLength(JSON.stringify(existing.payload), 'utf8')
        : 0
      const nextActiveDocs = isActive ? activeDocs : activeDocs + 1
      const nextTotalBytes = totalBytes - prevBytes + payloadBytes
      if (nextActiveDocs > LOCAL_TEAM_COLLECTION_MAX_ACTIVE_DOCS) {
        throw Object.assign(
          new Error(`团队集合活跃文档数超过 ${LOCAL_TEAM_COLLECTION_MAX_ACTIVE_DOCS} 条上限`),
          { code: 'quota_exceeded' },
        )
      }
      if (nextTotalBytes > LOCAL_TEAM_COLLECTION_MAX_BUCKET_BYTES) {
        throw Object.assign(
          new Error('团队集合存储容量超过 10 MiB 上限'),
          { code: 'quota_exceeded' },
        )
      }
      bucket.seq += 1
      const nextVer = curVer + 1
      const doc: LocalTeamCollectionDoc = {
        collection: col,
        doc_id: docId,
        team_id: teamId,
        version: nextVer,
        seq: bucket.seq,
        sort_key: typeof item.sort_key === 'string' ? item.sort_key : undefined,
        tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
        summary: typeof item.summary === 'string' ? item.summary : undefined,
        payload: payloadObj,
        permissions: { can_edit: true, can_delete: true },
        deleted: false,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      }
      bucket.docs.set(key, doc)
      activeDocs = nextActiveDocs
      totalBytes = nextTotalBytes
      const itemRes = { collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: bucket.seq }
      recordIdempotency(idemKey, itemRes)
      results.push(itemRes)
    }
    return {
      team_id: teamId,
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: bucket.seq,
      doc_count: activeDocs,
      total_bytes: totalBytes,
      results,
    }
  }

  if (method === 'mp.teamCollection.delete') {
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw Object.assign(new Error('mp.teamCollection.delete 需要非空 items 数组'), { code: 'invalid_request' })
    }
    if (params.items.length > LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS) {
      throw Object.assign(new Error(`mp.teamCollection.delete 单次最多删除 ${LOCAL_TEAM_COLLECTION_MAX_BATCH_ITEMS} 条文档`), { code: 'invalid_request' })
    }
    const items = params.items as Array<Record<string, unknown>>
    const results: Array<Record<string, unknown>> = []
    const now = Date.now()
    for (const item of items) {
      const col = String(item.collection ?? '').trim()
      const docId = String(item.doc_id ?? '').trim()
      if (!col || !docId) {
        results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'invalid_request' })
        continue
      }
      const idemKey = typeof item.idempotency_key === 'string' && item.idempotency_key.trim() !== ''
        ? `delete\0${col}\0${docId}\0${item.idempotency_key.trim()}`
        : ''
      if (idemKey) {
        const replay = bucket.idempotency.get(idemKey)
        if (replay) {
          results.push({ ...replay, idempotent_replay: true })
          continue
        }
      }
      const key = `${col}\0${docId}`
      const existing = bucket.docs.get(key)
      const curVer = existing?.version ?? 0
      const expVer = typeof item.expected_version === 'number' ? item.expected_version : undefined
      if (!existing || existing.deleted) {
        if (expVer !== undefined && expVer > 0 && curVer !== expVer) {
          results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
          continue
        }
        // Match server behavior (miniapp_collection_memory.go): deleting a non-existent/already-deleted
        // doc succeeds idempotently WITHOUT writing to the idempotency cache.
        const itemRes = { collection: col, doc_id: docId, status: 'applied', version: curVer, seq: existing?.seq ?? 0 }
        results.push(itemRes)
        continue
      }
      if (expVer !== undefined && expVer > 0 && curVer !== expVer) {
        results.push({ collection: col, doc_id: docId, status: 'rejected', reason: 'version_changed', current_version: curVer })
        continue
      }
      bucket.seq += 1
      const nextVer = curVer + 1
      bucket.docs.set(key, {
        ...existing,
        version: nextVer,
        seq: bucket.seq,
        payload: undefined,
        deleted: true,
        updated_at: now,
      })
      const itemRes = { collection: col, doc_id: docId, status: 'applied', version: nextVer, seq: bucket.seq }
      recordIdempotency(idemKey, itemRes)
      results.push(itemRes)
    }
    const usageAfterDelete = calcBucketUsage()
    return {
      team_id: teamId,
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: bucket.seq,
      doc_count: usageAfterDelete.activeDocs,
      total_bytes: usageAfterDelete.totalBytes,
      results,
    }
  }

  if (method === 'mp.teamCollection.query') {
    const col = String(params.collection ?? '').trim()
    if (!col) {
      throw Object.assign(new Error('mp.teamCollection.query 需要非空 collection'), { code: 'invalid_request' })
    }
    const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 100) : 50
    const offset = typeof params.cursor === 'string' && /^\d+$/.test(params.cursor.trim())
      ? Number.parseInt(params.cursor.trim(), 10)
      : 0
    const desc = String(params.order ?? '').toLowerCase() === 'desc'
    const sortStart = typeof params.sort_start === 'string' && params.sort_start !== '' ? params.sort_start : undefined
    const sortEnd = typeof params.sort_end === 'string' && params.sort_end !== '' ? params.sort_end : undefined
    const filterTags = Array.isArray(params.tags)
      ? params.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
      : []
    const list = [...bucket.docs.values()]
      .filter((d) => {
        if (d.collection !== col || d.deleted) return false
        const sk = d.sort_key ?? ''
        if (sortStart !== undefined && sk < sortStart) return false
        if (sortEnd !== undefined && sk > sortEnd) return false
        if (filterTags.length > 0) {
          const docTags = d.tags ?? []
          if (!filterTags.every((t) => docTags.includes(t))) return false
        }
        return true
      })
      .sort((a, b) => {
        const ka = a.sort_key ?? ''
        const kb = b.sort_key ?? ''
        const cmp = ka !== kb ? (ka < kb ? -1 : 1) : (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0)
        return desc ? -cmp : cmp
      })
    const page = list.slice(offset, offset + limit)
    const hasMore = offset + page.length < list.length
    return {
      team_id: teamId,
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: bucket.seq,
      items: page,
      has_more: hasMore,
      ...(hasMore ? { next_cursor: String(offset + page.length) } : {}),
    }
  }

  if (method === 'mp.teamCollection.sync') {
    const col = typeof params.collection === 'string' ? params.collection.trim() : ''
    const sinceSeq = typeof params.since_seq === 'number' && Number.isFinite(params.since_seq)
      ? Math.max(0, Math.trunc(params.since_seq))
      : 0
    const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 100) : 100
    if (sinceSeq > bucket.seq) {
      return {
        team_id: teamId,
        stored_schema_version: session.storageSchemaVersion,
        latest_seq: bucket.seq,
        min_available_seq: 1,
        items: [],
        has_more: false,
        full_resync_required: true,
      }
    }
    const list = [...bucket.docs.values()]
      .filter((d) => (!col || d.collection === col) && d.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq)
    return {
      team_id: teamId,
      stored_schema_version: session.storageSchemaVersion,
      latest_seq: bucket.seq,
      min_available_seq: 1,
      items: list.slice(0, limit),
      has_more: list.length > limit,
      full_resync_required: false,
    }
  }

  throw Object.assign(new Error(`本地未上架预览不支持 ${method}`), { code: 'invalid_request' })
}

/**
 * Waits for lightweight cross-device `data.changed` notifications for a published MiniApp
 * (`POST /api/v1/miniapps/collection/events/wait`). Never carries private document payloads.
 */
export async function waitCollectionChanges(
  host: BridgeStorageHost,
  input: {
  sessionId: string
  lastKnownSeq: number
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<{ changed: boolean; latest_seq: number; collections?: string[]; full_resync_required?: boolean; active?: boolean }> {
  const session = host.sessions.get(input.sessionId)
  const safeLastKnownSeq = Number.isFinite(input.lastKnownSeq) && input.lastKnownSeq > 0 ? Math.trunc(input.lastKnownSeq) : 0
  if (!session || !MINIAPP_ID_RE.test(session.extensionId)) {
    return { changed: false, latest_seq: safeLastKnownSeq, active: false }
  }
  if (!session.grantsConfirmed || !session.grantedPermissions.some((g) => g.scope === 'storage:private')) {
    return { changed: false, latest_seq: safeLastKnownSeq, active: false }
  }
  const clampedTimeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? Math.min(25_000, Math.max(1_000, Math.trunc(input.timeoutMs)))
    : undefined
  const res = await host.options.extensionPost<{
    changed: boolean
    latest_seq: number
    collections?: string[]
    full_resync_required?: boolean
  }>(
    '/api/v1/miniapps/collection/events/wait',
    {
      installation_id: session.installationId,
      extension_id: session.extensionId,
      last_known_seq: safeLastKnownSeq,
      ...(clampedTimeoutMs !== undefined ? { timeout_ms: clampedTimeoutMs } : {}),
    },
    input.signal,
  )
  return { ...res, active: true }
}
