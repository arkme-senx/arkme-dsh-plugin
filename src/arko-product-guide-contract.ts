import type { ArkmeArkoLocalEngineState, ArkmeEnvironment } from './types.js'

export interface ArkmeDesktopClientContext {
  platform: 'macos' | 'windows'
  form_factor: 'desktop'
  runtime_flavor: 'desktop_dsh'
  app_version?: string
  host_version?: string
  build_number?: number
  channel?: 'prod' | 'testflight' | 'beta' | 'internal' | 'debug'
  self_runtime_ref?: string
  local_engine_state?: ArkmeArkoLocalEngineState
}

export type ArkmeProductGuideMode = 'toc' | 'lookup' | 'whats_new'

export interface ArkmeProductGuideQuery {
  mode?: ArkmeProductGuideMode
  featureIds?: readonly string[]
  keyword?: string
  targetFlavor?: string
  limit?: number
}

const VALID_TARGET_FLAVORS = new Set([
  'native_ios',
  'flutter_android',
  'native_android',
  'desktop_dsh',
  'harmony_native',
  'web',
])

const VERSION_ASCII_PATTERN = /^[\x21-\x7e]{1,64}$/

function sanitizeVersion(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '' || !VERSION_ASCII_PATTERN.test(trimmed)) return undefined
  return trimmed
}

function parseBuildNumber(raw: number | string | undefined): number | undefined {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : undefined
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^[1-9][0-9]*$/.test(trimmed)) return undefined
    const parsed = Number.parseInt(trimmed, 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  return undefined
}

const RUNTIME_REF_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const VALID_LOCAL_ENGINE_STATES = new Set<ArkmeArkoLocalEngineState>([
  'ready',
  'idle',
  'starting',
  'not_installed',
  'downloading',
  'installing',
  'failed',
])

export function buildDesktopClientContext(options: {
  platform: NodeJS.Platform | string
  pluginVersion?: string | undefined
  hostVersion?: string | undefined
  buildNumber?: number | string | undefined
  environment?: ArkmeEnvironment | undefined
  selfRuntimeRef?: string | undefined
  localEngineState?: string | undefined
}): ArkmeDesktopClientContext | undefined {
  const mappedPlatform = options.platform === 'darwin'
    ? 'macos'
    : options.platform === 'win32'
      ? 'windows'
      : undefined
  if (mappedPlatform === undefined) return undefined
  const appVersion = sanitizeVersion(options.pluginVersion)
  const hostVersion = sanitizeVersion(options.hostVersion)
  const buildNumber = parseBuildNumber(options.buildNumber)
  const channel = options.environment === 'test' ? 'internal' : 'prod'
  const rawSelfRef = options.selfRuntimeRef?.trim() ?? ''
  const selfRuntimeRef = RUNTIME_REF_PATTERN.test(rawSelfRef) ? rawSelfRef : undefined
  const rawEngineState = options.localEngineState?.trim().toLowerCase() ?? ''
  const normalizedEngineState = rawEngineState === 'not-installed' ? 'not_installed' : rawEngineState
  const localEngineState = VALID_LOCAL_ENGINE_STATES.has(normalizedEngineState as ArkmeArkoLocalEngineState)
    ? (normalizedEngineState as ArkmeArkoLocalEngineState)
    : undefined
  return {
    platform: mappedPlatform,
    form_factor: 'desktop',
    runtime_flavor: 'desktop_dsh',
    ...(appVersion === undefined ? {} : { app_version: appVersion }),
    ...(hostVersion === undefined ? {} : { host_version: hostVersion }),
    ...(buildNumber === undefined ? {} : { build_number: buildNumber }),
    channel,
    ...(selfRuntimeRef === undefined ? {} : { self_runtime_ref: selfRuntimeRef }),
    ...(localEngineState === undefined ? {} : { local_engine_state: localEngineState }),
  }
}

const MAX_FEATURE_IDS = 5
const MAX_FEATURE_ID_BYTES = 128
const MAX_KEYWORD_BYTES = 256
const UTF8_ENCODER = new TextEncoder()

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength
}

export function normalizeProductGuideQueryPayload(
  query: ArkmeProductGuideQuery,
  clientContext: ArkmeDesktopClientContext | undefined,
): Record<string, unknown> {
  const mode = (query.mode ?? 'lookup').trim().toLowerCase()
  if (mode !== 'toc' && mode !== 'lookup' && mode !== 'whats_new') {
    throw new Error('mode 必须为 toc、lookup 或 whats_new')
  }
  const rawFeatureIds = query.featureIds ?? []
  if (rawFeatureIds.length > MAX_FEATURE_IDS) {
    throw new Error(`feature_ids 最多支持 ${MAX_FEATURE_IDS} 项`)
  }
  const seenFeatureIds = new Set<string>()
  const featureIds: string[] = []
  for (const rawId of rawFeatureIds) {
    const normalized = rawId.trim().toLowerCase()
    if (normalized === '') continue
    if (utf8ByteLength(normalized) > MAX_FEATURE_ID_BYTES) {
      throw new Error(`feature_ids 单项长度不能超过 ${MAX_FEATURE_ID_BYTES} 字节`)
    }
    if (seenFeatureIds.has(normalized)) continue
    seenFeatureIds.add(normalized)
    featureIds.push(normalized)
  }
  const keyword = (query.keyword ?? '').trim()
  if (utf8ByteLength(keyword) > MAX_KEYWORD_BYTES) {
    throw new Error(`keyword 长度不能超过 ${MAX_KEYWORD_BYTES} 字节`)
  }
  if (mode === 'lookup' && featureIds.length === 0 && keyword === '') {
    throw new Error('lookup 模式需要至少一个 feature_ids 或非空 keyword')
  }
  const targetFlavor = (query.targetFlavor ?? '').trim().toLowerCase()
  if (targetFlavor !== '' && !VALID_TARGET_FLAVORS.has(targetFlavor)) {
    throw new Error(`不支持的目标端标识：${targetFlavor}`)
  }
  let limit: number | undefined
  if (query.limit !== undefined) {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 5) {
      throw new Error('limit 必须是 1-5 之间的整数')
    }
    limit = query.limit
  }
  return {
    mode,
    ...(featureIds.length === 0 ? {} : { feature_ids: featureIds }),
    ...(keyword === '' ? {} : { keyword }),
    ...(targetFlavor === '' ? {} : { target_flavor: targetFlavor }),
    ...(limit === undefined ? {} : { limit }),
    ...(clientContext === undefined ? {} : { client_context: clientContext }),
  }
}
