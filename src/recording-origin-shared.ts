// PARITY_SPEC: docs/feature-parity/recording-device-snapshot.md (跨端对齐必读：录音设备状态快照与无感工程诊断 Phase 1 契约)
export type ArkmeRecordingOriginKind =
  | 'pendant'
  | 'legacy_hardware'
  | 'desktop_mic'
  | 'mobile_mic'
  | 'manual_import'
  | 'legacy_unknown'

const RECORDING_ORIGIN_KINDS: ReadonlySet<ArkmeRecordingOriginKind> = new Set([
  'pendant',
  'legacy_hardware',
  'desktop_mic',
  'mobile_mic',
  'manual_import',
  'legacy_unknown',
])

export function parseOptionalRecordingOriginKind(raw: unknown): ArkmeRecordingOriginKind | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim() as ArkmeRecordingOriginKind
  return RECORDING_ORIGIN_KINDS.has(trimmed) ? trimmed : undefined
}

/**
 * Only hardware pendant origins (`pendant` / `legacy_hardware`) receive playback-side loudness
 * normalization; phone/PC microphones, manual imports, redacted shared copies, and unknown/missing
 * origins always bypass untouched.
 */
export function requiresPendantPlaybackLoudnessBoost(originKind: ArkmeRecordingOriginKind | undefined): boolean {
  return originKind === 'pendant' || originKind === 'legacy_hardware'
}

export type ArkmeRecordingUploadChannel =
  | 'case_wifi'
  | 'mobile_ble'
  | 'desktop_usb'
  | 'pc_import'
  | 'pc_direct'
  | 'mobile_direct'
  | 'mobile_import'
  | 'unknown'

export const READ_RECORDING_UPLOAD_CHANNELS: ReadonlySet<ArkmeRecordingUploadChannel> = new Set([
  'case_wifi',
  'mobile_ble',
  'desktop_usb',
  'pc_import',
  'pc_direct',
  'mobile_direct',
  'mobile_import',
  'unknown',
])

export type ArkmeRecordingOriginProvenance =
  | 'verified_hardware'
  | 'client_declared'
  | 'inferred_legacy'

/** Browser/Tool/SDK-safe origin summary. originKey is opaque and account/env bound; raw hardware SNs are never exposed here. */
export interface ArkmeRecordingOriginSummary {
  originKey: string
  originKind: ArkmeRecordingOriginKind
  displayName: string
  /** True when the user configured a custom device alias (distinct from the default auto-generated label). */
  hasCustomAlias?: boolean
  /** Collision-safe short display suffix computed by Host for pendants (2–8 chars, never the full 16-hex hardware SN). */
  shortSuffix?: string
  uploadChannel: ArkmeRecordingUploadChannel
  provenance: ArkmeRecordingOriginProvenance
  platform?: string
  deviceModel?: string
  deviceName?: string
  sourceTag?: string
  fileNames?: string[]
  sessionCount?: number
}

export const MAX_RECORDING_ORIGIN_FILTER_KEYS = 64
export const MAX_RECORDING_ORIGIN_KEY_LEN = 160
export const MAX_RECORDING_SOURCE_TAG_RUNES = 40
export const MAX_RECORDING_ORIGIN_FILES = 20

const PENDANT_SUFFIX_WIDTHS = [2, 4, 6, 8] as const

export function clippedSerialSuffix(serial: string, length: number): string {
  if (serial === '') return ''
  const capped = Math.min(length, PENDANT_SUFFIX_WIDTHS[PENDANT_SUFFIX_WIDTHS.length - 1]!)
  return serial.length <= capped ? serial : serial.slice(-capped)
}

/**
 * Shared collision-safe short display suffix solver for pendants (2 -> 4 -> 6 -> 8 chars
 * expanding only on suffix collision). Used by both Host (from full 16-hex SN) and Browser
 * (preserving Host widths while guarding synthetic/merged lists).
 */
export function computePendantShortSuffixMap<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  getToken: (item: T) => string,
  getInitialWidth?: (item: T, token: string) => number,
): Map<string, string> {
  const result = new Map<string, string>()
  if (items.length === 0) return result

  const tokens = new Map<string, string>()
  const assignedWidth = new Map<string, number>()
  for (const item of items) {
    const key = getKey(item)
    const token = getToken(item)
    tokens.set(key, token)
    const initial = getInitialWidth ? Math.max(PENDANT_SUFFIX_WIDTHS[0], getInitialWidth(item, token)) : PENDANT_SUFFIX_WIDTHS[0]
    assignedWidth.set(key, initial)
  }

  for (let step = 0; step < PENDANT_SUFFIX_WIDTHS.length - 1; step++) {
    const counts = new Map<string, number>()
    for (const item of items) {
      const key = getKey(item)
      const label = clippedSerialSuffix(tokens.get(key)!, assignedWidth.get(key)!)
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    let hadCollision = false
    for (const item of items) {
      const key = getKey(item)
      const token = tokens.get(key)!
      const width = assignedWidth.get(key)!
      const label = clippedSerialSuffix(token, width)
      if ((counts.get(label) ?? 0) > 1 && token.length > width) {
        const nextWidth = PENDANT_SUFFIX_WIDTHS.find(candidate => candidate > width) ?? token.length
        assignedWidth.set(key, nextWidth)
        hadCollision = true
      }
    }
    if (!hadCollision) break
  }

  for (const item of items) {
    const key = getKey(item)
    const suffix = clippedSerialSuffix(tokens.get(key)!, assignedWidth.get(key)!)
    if (suffix !== '') result.set(key, suffix)
  }
  return result
}

/** Pure validation helper usable in both browser UI and Node host. */
export function sanitizeRecordingSourceTagInput(raw: string): { value: string | undefined; valid: boolean } {
  const trimmed = raw.trim()
  if (trimmed === '') return { value: undefined, valid: true }
  if (/\p{Cc}/u.test(trimmed) || Array.from(trimmed).length > MAX_RECORDING_SOURCE_TAG_RUNES) {
    return { value: undefined, valid: false }
  }
  return { value: trimmed, valid: true }
}

/** Merge day-level origin catalogs across paginated transcript responses deterministically. */
export function mergeRecordingOriginSummaries(
  left: readonly ArkmeRecordingOriginSummary[] | undefined,
  right: readonly ArkmeRecordingOriginSummary[] | undefined,
): ArkmeRecordingOriginSummary[] | undefined {
  if (!left?.length && !right?.length) return undefined
  const byKey = new Map<string, ArkmeRecordingOriginSummary>()
  const ingest = (list: readonly ArkmeRecordingOriginSummary[] | undefined) => {
    for (const item of list ?? []) {
      const existing = byKey.get(item.originKey)
      if (!existing) {
        byKey.set(item.originKey, {
          ...item,
          ...(item.fileNames ? { fileNames: [...item.fileNames] } : {}),
        })
        continue
      }
      const files = new Set<string>([...(existing.fileNames ?? []), ...(item.fileNames ?? [])])
      const shortSuffix = existing.shortSuffix && item.shortSuffix
        ? (item.shortSuffix.length > existing.shortSuffix.length ? item.shortSuffix : existing.shortSuffix)
        : (existing.shortSuffix ?? item.shortSuffix)
      const hasCustomAlias = existing.hasCustomAlias === true || item.hasCustomAlias === true
      const displayName = item.hasCustomAlias === true && existing.hasCustomAlias !== true
        ? item.displayName
        : existing.displayName
      const mixedChannel = existing.uploadChannel !== item.uploadChannel
      const merged: ArkmeRecordingOriginSummary = {
        ...existing,
        displayName,
        uploadChannel: mixedChannel ? 'unknown' : existing.uploadChannel,
        ...(hasCustomAlias ? { hasCustomAlias: true } : {}),
        ...(shortSuffix ? { shortSuffix } : {}),
        ...(files.size > 0 ? { fileNames: [...files].sort().slice(0, MAX_RECORDING_ORIGIN_FILES) } : {}),
        ...(Math.max(existing.sessionCount ?? 0, item.sessionCount ?? 0) > 0
          ? { sessionCount: Math.max(existing.sessionCount ?? 0, item.sessionCount ?? 0) }
          : {}),
      }
      if (mixedChannel && merged.originKind === 'manual_import') {
        delete merged.platform
      }
      byKey.set(item.originKey, merged)
    }
  }
  ingest(left)
  ingest(right)
  return [...byKey.values()]
}
