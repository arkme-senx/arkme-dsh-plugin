// PARITY_SPEC: docs/feature-parity/audio-source-traceability.md (跨端对齐必读：录音来源追溯 Host 加密令牌、脱敏与展示契约)
// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto'
import {
  clippedSerialSuffix,
  computePendantShortSuffixMap,
  MAX_RECORDING_ORIGIN_FILES,
  MAX_RECORDING_ORIGIN_FILTER_KEYS,
  MAX_RECORDING_ORIGIN_KEY_LEN,
  MAX_RECORDING_SOURCE_TAG_RUNES,
  mergeRecordingOriginSummaries,
  READ_RECORDING_UPLOAD_CHANNELS,
  sanitizeRecordingSourceTagInput,
  type ArkmeRecordingOriginKind,
  type ArkmeRecordingOriginProvenance,
  type ArkmeRecordingOriginSummary,
  type ArkmeRecordingUploadChannel,
} from './recording-origin-shared.js'
import { ArkmePluginError } from './services/service.js'

export {
  MAX_RECORDING_ORIGIN_FILES,
  MAX_RECORDING_ORIGIN_FILTER_KEYS,
  MAX_RECORDING_ORIGIN_KEY_LEN,
  MAX_RECORDING_SOURCE_TAG_RUNES,
  mergeRecordingOriginSummaries,
  READ_RECORDING_UPLOAD_CHANNELS,
  sanitizeRecordingSourceTagInput,
}
export type {
  ArkmeRecordingOriginKind,
  ArkmeRecordingOriginProvenance,
  ArkmeRecordingOriginSummary,
  ArkmeRecordingUploadChannel,
}

/** Wire projection returned by jotmo-audio; raw origin_key never leaves the Host. */
export interface RawAudioRecordingOrigin {
  origin_key: string
  origin_kind: ArkmeRecordingOriginKind
  display_name: string
  has_custom_alias?: boolean
  recorder_serial?: string
  upload_channel: ArkmeRecordingUploadChannel
  provenance: ArkmeRecordingOriginProvenance
  platform?: string
  device_model?: string
  device_name?: string
  source_tag?: string
  file_names?: string[]
  session_count?: number
}

export interface RecordingOriginBinding {
  viewerUserId: number
  environment: string
}

const ORIGIN_TOKEN_PREFIX = 'arkme-recording-origin-v1.'
const MAX_ORIGIN_FILTER_KEYS = MAX_RECORDING_ORIGIN_FILTER_KEYS
const MAX_ORIGIN_KEY_LEN = MAX_RECORDING_ORIGIN_KEY_LEN
const MAX_SOURCE_TAG_RUNES = MAX_RECORDING_SOURCE_TAG_RUNES
const MAX_ORIGIN_FILES = MAX_RECORDING_ORIGIN_FILES

const ORIGIN_KINDS = new Set<ArkmeRecordingOriginKind>([
  'pendant', 'legacy_hardware', 'desktop_mic', 'mobile_mic', 'manual_import', 'legacy_unknown',
])
const PROVENANCES = new Set<ArkmeRecordingOriginProvenance>([
  'verified_hardware', 'client_declared', 'inferred_legacy',
])

export function normalizeRecordingSourceTag(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new ArkmePluginError('recording-source-tag-invalid', '录音来源备注格式无效', false, 400)
  }
  const parsed = sanitizeRecordingSourceTagInput(raw)
  if (!parsed.valid) {
    throw new ArkmePluginError('recording-source-tag-invalid', `录音来源备注不能包含控制字符且最多 ${String(MAX_SOURCE_TAG_RUNES)} 个字符`, false, 400)
  }
  return parsed.value
}

/**
 * Derives a stable, one-way desktop device_uid from the Host's persisted uniqueCode.
 * Never exposes uniqueCode (which also anchors local HMAC sealing keys).
 */
export function deriveDesktopDeviceUid(uniqueCode: string): string {
  const digest = createHmac('sha256', uniqueCode)
    .update('arkme-recording-device-uid-v1')
    .digest('hex')
    .slice(0, 28)
  return `dsk-${digest}`
}

export function parseRawRecordingOrigin(value: unknown): RawAudioRecordingOrigin | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const originKey = typeof row.origin_key === 'string' ? row.origin_key.trim() : ''
  const originKind = row.origin_kind as ArkmeRecordingOriginKind
  const displayName = typeof row.display_name === 'string' ? row.display_name.trim() : ''
  const rawUploadChannel = typeof row.upload_channel === 'string' ? row.upload_channel.trim() : ''
  const provenance = row.provenance as ArkmeRecordingOriginProvenance
  if (
    originKey === '' || Buffer.byteLength(originKey, 'utf8') > MAX_ORIGIN_KEY_LEN
    || /[\u0000-\u001F\u007F\s]/u.test(originKey)
    || !ORIGIN_KINDS.has(originKind)
    || displayName === ''
    || rawUploadChannel === '' || rawUploadChannel.length > 64 || /[\u0000-\u001F\u007F\s]/u.test(rawUploadChannel)
    || !PROVENANCES.has(provenance)
  ) {
    return undefined
  }
  const uploadChannel: ArkmeRecordingUploadChannel = READ_RECORDING_UPLOAD_CHANNELS.has(rawUploadChannel as ArkmeRecordingUploadChannel)
    ? rawUploadChannel as ArkmeRecordingUploadChannel
    : 'unknown'
  const optionalString = (field: unknown, maxLen: number): string | undefined => {
    if (typeof field !== 'string') return undefined
    const clean = field.trim()
    return clean !== '' && clean.length <= maxLen ? clean : undefined
  }
  const recorderSerial = optionalString(row.recorder_serial, 32)
  const platform = optionalString(row.platform, 64)
  const deviceModel = optionalString(row.device_model, 256)
  const deviceName = optionalString(row.device_name, 256)
  const sourceTag = optionalString(row.source_tag, 160)
  const fileNames = Array.isArray(row.file_names)
    ? row.file_names
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      .map(entry => entry.trim())
      .slice(0, MAX_ORIGIN_FILES)
    : undefined
  const sessionCount = typeof row.session_count === 'number' && Number.isSafeInteger(row.session_count) && row.session_count > 0
    ? row.session_count
    : undefined
  const hasCustomAlias = row.has_custom_alias === true ? true : undefined
  return {
    origin_key: originKey,
    origin_kind: originKind,
    display_name: displayName,
    ...(hasCustomAlias === undefined ? {} : { has_custom_alias: hasCustomAlias }),
    ...(recorderSerial === undefined ? {} : { recorder_serial: recorderSerial }),
    upload_channel: uploadChannel,
    provenance,
    ...(platform === undefined ? {} : { platform }),
    ...(deviceModel === undefined ? {} : { device_model: deviceModel }),
    ...(deviceName === undefined ? {} : { device_name: deviceName }),
    ...(sourceTag === undefined ? {} : { source_tag: sourceTag }),
    ...(fileNames === undefined || fileNames.length === 0 ? {} : { file_names: fileNames }),
    ...(sessionCount === undefined ? {} : { session_count: sessionCount }),
  }
}

function originCipherKey(key: Buffer): Buffer {
  return createHmac('sha256', key).update('arkme-recording-origin-enc-v1').digest()
}

function originIvKey(key: Buffer): Buffer {
  return createHmac('sha256', key).update('arkme-recording-origin-iv-v1').digest()
}

function originAad(binding: RecordingOriginBinding): Buffer {
  return Buffer.from(`${binding.environment}\0${String(binding.viewerUserId)}`, 'utf8')
}

function sealWithDerived(rawOriginKey: string, encKey: Buffer, ivKey: Buffer, aad: Buffer): string {
  const clean = rawOriginKey.trim()
  if (clean === '' || Buffer.byteLength(clean, 'utf8') > MAX_ORIGIN_KEY_LEN) {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源标识无效', false, 400)
  }
  const iv = createHmac('sha256', ivKey)
    .update(aad)
    .update('\0')
    .update(clean)
    .digest()
    .subarray(0, 12)
  const cipher = createCipheriv('aes-256-gcm', encKey, iv)
  cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const payload = Buffer.concat([iv, tag, ciphertext]).toString('base64url')
  return `${ORIGIN_TOKEN_PREFIX}${payload}`
}

export interface RecordingOriginSealer {
  seal(rawOriginKey: string): string
  projectSummary(raw: RawAudioRecordingOrigin, overrideShortSuffix?: string): ArkmeRecordingOriginSummary
  projectCatalog(rawOrigins: readonly RawAudioRecordingOrigin[] | undefined): ArkmeRecordingOriginSummary[] | undefined
}

/**
 * Per-request memoized origin sealer: derives encKey/ivKey/AAD once and caches sealed tokens
 * by raw origin_key so projecting 1,000+ transcript/timeline items executes AES-GCM once
 * per distinct origin instead of once per item.
 */
export function createRecordingOriginSealer(
  binding: RecordingOriginBinding,
  key: Buffer,
): RecordingOriginSealer {
  const encKey = originCipherKey(key)
  const ivKey = originIvKey(key)
  const aad = originAad(binding)
  const cache = new Map<string, string>()
  const seal = (rawOriginKey: string): string => {
    const clean = rawOriginKey.trim()
    const cached = cache.get(clean)
    if (cached !== undefined) return cached
    const sealed = sealWithDerived(clean, encKey, ivKey, aad)
    cache.set(clean, sealed)
    return sealed
  }
  const projectSummary = (raw: RawAudioRecordingOrigin, overrideShortSuffix?: string): ArkmeRecordingOriginSummary => {
    const shortSuffix = overrideShortSuffix ?? (
      raw.origin_kind === 'pendant' ? clippedSerialSuffix(rawPendantSerialTokens(raw), 2) || undefined : undefined
    )
    return {
      originKey: seal(raw.origin_key),
      originKind: raw.origin_kind,
      displayName: raw.display_name,
      ...(raw.has_custom_alias === true ? { hasCustomAlias: true } : {}),
      ...(shortSuffix === undefined ? {} : { shortSuffix }),
      uploadChannel: raw.upload_channel,
      provenance: raw.provenance,
      ...(raw.platform === undefined ? {} : { platform: raw.platform }),
      ...(raw.device_model === undefined ? {} : { deviceModel: raw.device_model }),
      ...(raw.device_name === undefined ? {} : { deviceName: raw.device_name }),
      ...(raw.source_tag === undefined ? {} : { sourceTag: raw.source_tag }),
      ...(raw.file_names === undefined || raw.file_names.length === 0 ? {} : { fileNames: [...raw.file_names] }),
      ...(raw.session_count === undefined ? {} : { sessionCount: raw.session_count }),
    }
  }
  const projectCatalog = (rawOrigins: readonly RawAudioRecordingOrigin[] | undefined): ArkmeRecordingOriginSummary[] | undefined => {
    if (!rawOrigins || rawOrigins.length === 0) return undefined
    const suffixes = computeRawPendantSuffixMap(rawOrigins)
    return rawOrigins.map(raw => projectSummary(raw, suffixes.get(raw.origin_key)))
  }
  return { seal, projectSummary, projectCatalog }
}

/**
 * Deterministic authenticated encryption (SIV-style AES-256-GCM):
 * - Opaque to Browser/Tools/SDK (never exposes raw origin_key or internal IDs).
 * - Account- & environment-bound (tampering or cross-account replay fails closed).
 * - Deterministic per (user, env, rawOriginKey) so transcript, timeline, coverage,
 *   and files tab match origins by simple string equality.
 */
export function sealRecordingOriginKey(
  rawOriginKey: string,
  binding: RecordingOriginBinding,
  key: Buffer,
): string {
  return sealWithDerived(rawOriginKey, originCipherKey(key), originIvKey(key), originAad(binding))
}

const CANONICAL_BASE64URL = /^[A-Za-z0-9_-]+$/

export function openRecordingOriginKey(
  sealed: string,
  binding: RecordingOriginBinding,
  key: Buffer,
): string {
  if (typeof sealed !== 'string' || !sealed.startsWith(ORIGIN_TOKEN_PREFIX) || sealed.length > 512) {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选标识无效', false, 400)
  }
  const encoded = sealed.slice(ORIGIN_TOKEN_PREFIX.length)
  if (!CANONICAL_BASE64URL.test(encoded)) {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选标识无效', false, 400)
  }
  let raw: Buffer
  try {
    raw = Buffer.from(encoded, 'base64url')
  } catch {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选标识无效', false, 400)
  }
  if (raw.length <= 28 || raw.toString('base64url') !== encoded) {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选标识无效', false, 400)
  }
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const ciphertext = raw.subarray(28)
  const encKey = originCipherKey(key)
  const aad = originAad(binding)
  try {
    const decipher = createDecipheriv('aes-256-gcm', encKey, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    if (plain === '' || Buffer.byteLength(plain, 'utf8') > MAX_ORIGIN_KEY_LEN) {
      throw new Error('invalid plaintext')
    }
    return plain
  } catch {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选标识无效或已过期', false, 400)
  }
}

export function openRecordingOriginKeys(
  originKeys: readonly string[] | undefined,
  binding: RecordingOriginBinding,
  key: Buffer,
): string[] | undefined {
  if (originKeys === undefined || originKeys.length === 0) return undefined
  if (!Array.isArray(originKeys) || originKeys.length > MAX_ORIGIN_FILTER_KEYS) {
    throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选数量无效', false, 400)
  }
  const seen = new Set<string>()
  const opened: string[] = []
  for (const token of originKeys) {
    const raw = openRecordingOriginKey(token, binding, key)
    if (!seen.has(raw)) {
      seen.add(raw)
      opened.push(raw)
    }
  }
  opened.sort()
  return opened
}

function rawPendantSerialTokens(raw: RawAudioRecordingOrigin): string {
  const sn = raw.recorder_serial?.trim() ?? ''
  if (sn !== '') return sn.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (raw.has_custom_alias === true) return ''
  const match = raw.display_name.match(/([A-Za-z0-9]{2,})$/)
  return match ? match[1]!.toUpperCase() : ''
}

/**
 * Computes collision-safe short display suffixes for pendants inside the Host
 * (2 chars normally, expanding to 4 -> 6 -> 8 only on suffix collision) so the
 * full 16-hex hardware SN never crosses the Host -> Browser/Tools/SDK boundary.
 */
function computeRawPendantSuffixMap(rawOrigins: readonly RawAudioRecordingOrigin[]): Map<string, string> {
  return computePendantShortSuffixMap(
    rawOrigins.filter(origin => origin.origin_kind === 'pendant'),
    pendant => pendant.origin_key,
    rawPendantSerialTokens,
  )
}

export function projectRecordingOriginSummary(
  raw: RawAudioRecordingOrigin,
  binding: RecordingOriginBinding,
  key: Buffer,
  overrideShortSuffix?: string,
): ArkmeRecordingOriginSummary {
  return createRecordingOriginSealer(binding, key).projectSummary(raw, overrideShortSuffix)
}

export function projectRecordingOriginCatalog(
  rawOrigins: readonly RawAudioRecordingOrigin[] | undefined,
  binding: RecordingOriginBinding,
  key: Buffer,
): ArkmeRecordingOriginSummary[] | undefined {
  return createRecordingOriginSealer(binding, key).projectCatalog(rawOrigins)
}
