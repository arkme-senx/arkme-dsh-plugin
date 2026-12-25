// PARITY_SPEC: docs/feature-parity/audio-source-traceability.md (跨端对齐必读：录音来源追溯 Host 加密令牌、脱敏与展示契约)
import {
  computePendantShortSuffixMap,
  type ArkmeRecordingOriginKind,
  type ArkmeRecordingOriginProvenance,
  type ArkmeRecordingOriginSummary,
  type ArkmeRecordingUploadChannel,
} from '../../recording-origin-shared.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'

export type RecordingOriginDisplayMode = 'none' | 'single' | 'multi'

export interface RecordingOriginVisual {
  origin: ArkmeRecordingOriginSummary
  /** Safe alphanumeric DOM token (`o0`, `o1`, ...) for zero-rerender CSS hover highlighting. */
  slot: string
  /** Label shown in the multi-source legend/filter bar. */
  pillLabel: string
  /** Ultra-compact label shown inside transcript bubbles (left of timestamp). */
  badgeLabel: string
  /** Theme-safe muted accent color (Morandi palette, orthogonal to solid speaker dots). */
  accent: string
  /** Subtle surface fill for active pills and badges. */
  surface: string
  /** Subtle border color for pills and badges. */
  border: string
}

/**
 * Muted Morandi hue anchors (explicitly desaturated so they never compete with
 * the bright solid speaker-identity dots).
 */
const MORANDI_HUES = [
  '#4A6B82', // Slate Blue
  '#4D7C6F', // Sage Teal
  '#7A6388', // Muted Plum
  '#8C6A4A', // Warm Ochre
  '#5C6F5A', // Olive Moss
  '#7D5B65', // Dusty Rose
] as const

export function resolveOriginDisplayMode(
  origins: readonly ArkmeRecordingOriginSummary[] | undefined,
): RecordingOriginDisplayMode {
  if (!origins || origins.length === 0) return 'none'
  return origins.length === 1 ? 'single' : 'multi'
}

export const RECORDING_ORIGIN_INDICATORS_STORAGE_KEY = 'arkme:recording-origin-indicators'

function originIndicatorsStorageKey(accountKey?: string): string {
  const normalized = accountKey?.trim()
  return normalized ? `${RECORDING_ORIGIN_INDICATORS_STORAGE_KEY}:${normalized}` : RECORDING_ORIGIN_INDICATORS_STORAGE_KEY
}

export function readOriginIndicatorsPreference(accountKey?: string): boolean {
  try {
    if (typeof window === 'undefined') return true
    const normalized = accountKey?.trim()
    const scoped = normalized ? window.localStorage.getItem(originIndicatorsStorageKey(normalized)) : null
    const value = scoped ?? window.localStorage.getItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY)
    return value === '0' ? false : true
  } catch {
    return true
  }
}

export function writeOriginIndicatorsPreference(visible: boolean, accountKey?: string): void {
  try {
    if (typeof window === 'undefined') return
    const normalized = accountKey?.trim()
    const key = originIndicatorsStorageKey(normalized)
    if (visible) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, '0')
    if (normalized) window.localStorage.removeItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY)
  } catch {
    // Ignore storage access failures in restricted browsing contexts.
  }
}

export function clearOriginIndicatorsPreference(
  accountKey?: string,
  storage?: Pick<Storage, 'removeItem'>,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    if (!target) return
    const normalized = accountKey?.trim()
    if (normalized) target.removeItem(originIndicatorsStorageKey(normalized))
    target.removeItem(RECORDING_ORIGIN_INDICATORS_STORAGE_KEY)
  } catch {
    // Ignore storage access failures in restricted browsing contexts.
  }
}

/**
 * Inline per-bubble origin badges and transition dividers only convey information when
 * at least 2 distinct origins are simultaneously visible in the active view.
 * Manually filtering a multi-source day down to 1 source hides redundant per-line markers.
 */
export function shouldShowInlineOriginBadges(params: {
  indicatorsVisible: boolean
  totalOriginCount: number
  selectedOriginKeys: readonly string[] | null
}): boolean {
  if (!params.indicatorsVisible) return false
  const effectiveCount = params.selectedOriginKeys === null
    ? params.totalOriginCount
    : params.selectedOriginKeys.length
  return effectiveCount >= 2
}

export function originUploadChannelLabel(channel: ArkmeRecordingUploadChannel): string {
  switch (channel) {
    case 'case_wifi': return tr('充电盒 Wi-Fi 自动同步')
    case 'mobile_ble': return tr('手机蓝牙同步')
    case 'pc_import': return tr('PC 端手动导入')
    case 'pc_direct': return tr('PC 端麦克风直录')
    case 'mobile_direct': return tr('手机端麦克风直录')
    case 'mobile_import': return tr('手机端手动导入')
    case 'unknown': return tr('历史同步通道')
  }
}

export function originUploadChannelLabelForOrigin(
  origin: Pick<ArkmeRecordingOriginSummary, 'uploadChannel' | 'provenance'>,
): string | undefined {
  if (origin.uploadChannel === 'unknown' && origin.provenance !== 'inferred_legacy') {
    return undefined
  }
  return originUploadChannelLabel(origin.uploadChannel)
}

export function formatOriginChannelAndProvenance(
  origin: Pick<ArkmeRecordingOriginSummary, 'uploadChannel' | 'provenance'>,
): string {
  const channel = originUploadChannelLabelForOrigin(origin)
  const provenance = originProvenanceLabel(origin.provenance)
  return channel ? `${channel} · ${provenance}` : provenance
}

export function originProvenanceLabel(provenance: ArkmeRecordingOriginProvenance): string {
  switch (provenance) {
    case 'verified_hardware': return tr('硬件身份已校验')
    case 'client_declared': return tr('客户端上报来源')
    case 'inferred_legacy': return tr('历史记录推断')
  }
}

function truncateRunes(value: string, maxRunes: number): string {
  const chars = Array.from(value.trim())
  if (chars.length <= maxRunes) return chars.join('')
  return `${chars.slice(0, Math.max(1, maxRunes - 1)).join('')}…`
}

export function distinctOriginSourceTag(origin: ArkmeRecordingOriginSummary): string | undefined {
  const tag = origin.sourceTag?.trim()
  if (!tag) return undefined
  const title = origin.displayName.trim()
  if (tag === title || title.includes(tag)) return undefined
  return tag
}

/** Structural equality check so polling refreshes with identical origin catalogs never cascade UI recomputations. */
export function recordingOriginsEqual(
  left: readonly ArkmeRecordingOriginSummary[] | undefined,
  right: readonly ArkmeRecordingOriginSummary[] | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!
    const b = right[i]!
    if (
      a.originKey !== b.originKey
      || a.originKind !== b.originKind
      || a.displayName !== b.displayName
      || a.hasCustomAlias !== b.hasCustomAlias
      || a.shortSuffix !== b.shortSuffix
      || a.uploadChannel !== b.uploadChannel
      || a.provenance !== b.provenance
      || a.platform !== b.platform
      || a.deviceModel !== b.deviceModel
      || a.deviceName !== b.deviceName
      || a.sourceTag !== b.sourceTag
      || a.sessionCount !== b.sessionCount
    ) {
      return false
    }
    const af = a.fileNames
    const bf = b.fileNames
    if ((af?.length ?? 0) !== (bf?.length ?? 0)) return false
    if (af && bf) {
      for (let j = 0; j < af.length; j++) {
        if (af[j] !== bf[j]) return false
      }
    }
  }
  return true
}

function pendantToken(origin: ArkmeRecordingOriginSummary): string {
  const hostSuffix = origin.shortSuffix?.trim() ?? ''
  if (hostSuffix !== '') return hostSuffix.toUpperCase()
  if (origin.hasCustomAlias === true) return ''
  const match = origin.displayName.match(/([A-Za-z0-9]{2,})$/)
  return match ? match[1]!.toUpperCase() : ''
}

function computePendantSuffixMap(origins: readonly ArkmeRecordingOriginSummary[]): Map<string, string> {
  return computePendantShortSuffixMap(
    origins.filter(o => o.originKind === 'pendant'),
    pendant => pendant.originKey,
    pendantToken,
    (pendant, token) => (pendant.shortSuffix?.trim() ? token.length : 2),
  )
}

function baseNonPendantBadgeLabel(origin: ArkmeRecordingOriginSummary, multiOfSameKind: boolean): string {
  switch (origin.originKind) {
    case 'legacy_hardware':
      return multiOfSameKind ? truncateRunes(localizedOriginDisplayName(origin), 8) : tr('硬件')
    case 'desktop_mic': {
      if (multiOfSameKind && origin.deviceName?.trim()) return truncateRunes(origin.deviceName.trim(), 8)
      return tr('电脑')
    }
    case 'mobile_mic': {
      if (multiOfSameKind && origin.deviceName?.trim()) return truncateRunes(origin.deviceName.trim(), 8)
      return tr('手机')
    }
    case 'manual_import': {
      if (origin.sourceTag?.trim()) return truncateRunes(origin.sourceTag.trim(), 8)
      if (origin.uploadChannel === 'pc_import') return tr('PC导入')
      if (origin.uploadChannel === 'mobile_import') return tr('手机导入')
      return tr('手动上传')
    }
    case 'legacy_unknown':
      return tr('历史')
    case 'pendant':
      return tr('吊坠')
  }
}

/**
 * Localizes backend default display names (when no custom alias / user device name is set)
 * while preserving user-chosen aliases, custom device names, and source tags verbatim.
 */
export function localizedOriginDisplayName(origin: ArkmeRecordingOriginSummary): string {
  const trimmed = origin.displayName.trim()
  if (origin.hasCustomAlias === true && trimmed !== '') {
    return trimmed
  }
  switch (origin.originKind) {
    case 'pendant': {
      if (trimmed.startsWith('吊坠 ')) {
        const tail = trimmed.slice('吊坠 '.length).trim()
        if (tail !== '') return tr('吊坠 {v0}', { v0: tail })
      }
      const suffix = origin.shortSuffix?.trim()
      if (suffix && trimmed === '') {
        return tr('吊坠 {v0}', { v0: suffix })
      }
      if (trimmed === '' || trimmed === '录音吊坠') {
        return tr('录音吊坠')
      }
      return trimmed
    }
    case 'legacy_hardware': {
      if (trimmed === '' || trimmed === '录音硬件') return tr('录音硬件')
      if (trimmed.startsWith('录音硬件 ')) return `${tr('录音硬件')} ${trimmed.slice('录音硬件 '.length)}`
      return trimmed
    }
    case 'desktop_mic':
      return trimmed === '' || trimmed === '电脑麦克风' ? tr('电脑麦克风') : trimmed
    case 'mobile_mic':
      return trimmed === '' || trimmed === '手机麦克风' ? tr('手机麦克风') : trimmed
    case 'manual_import': {
      if (origin.sourceTag?.trim()) return trimmed || origin.sourceTag.trim()
      if (origin.uploadChannel === 'pc_import') return tr('PC 手动上传')
      if (origin.uploadChannel === 'mobile_import') return tr('手机手动导入')
      return tr('手动上传')
    }
    case 'legacy_unknown':
      return trimmed === '' || trimmed === '客户端录音' ? tr('客户端录音') : trimmed
  }
}

/**
 * Localizes raw backend default display names when a timeline coverage range's
 * originKey is absent from the day's originVisualByKey map.
 */
export function localizeFallbackOriginDisplayName(displayName: string | undefined): string | undefined {
  const trimmed = displayName?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('吊坠 ')) {
    const tail = trimmed.slice('吊坠 '.length).trim()
    if (tail !== '') return tr('吊坠 {v0}', { v0: tail })
  }
  if (trimmed === '录音吊坠') return tr('录音吊坠')
  if (trimmed === '录音硬件') return tr('录音硬件')
  if (trimmed.startsWith('录音硬件 ')) return `${tr('录音硬件')} ${trimmed.slice('录音硬件 '.length)}`
  if (trimmed === '电脑麦克风') return tr('电脑麦克风')
  if (trimmed === '手机麦克风') return tr('手机麦克风')
  if (trimmed === 'PC 手动上传') return tr('PC 手动上传')
  if (trimmed === '手机手动导入') return tr('手机手动导入')
  if (trimmed === '手动上传') return tr('手动上传')
  if (trimmed === '客户端录音') return tr('客户端录音')
  return trimmed
}

function pillLabelForOrigin(
  origin: ArkmeRecordingOriginSummary,
  pendantSuffix: string | undefined,
): string {
  if (origin.originKind === 'pendant') {
    const trimmed = origin.displayName.trim()
    if (origin.hasCustomAlias === true && trimmed !== '') {
      return truncateRunes(trimmed, 16)
    }
    return pendantSuffix ? tr('吊坠 · {v0}', { v0: pendantSuffix }) : tr('录音吊坠')
  }
  return truncateRunes(localizedOriginDisplayName(origin), 18)
}

function paletteForOrigin(originKind: ArkmeRecordingOriginKind, chromaticSlot: number): {
  accent: string
  surface: string
  border: string
} {
  if (originKind === 'manual_import' || originKind === 'legacy_unknown') {
    return {
      accent: arkmeTheme.secondary,
      surface: `color-mix(in srgb, ${arkmeTheme.text} 5%, ${arkmeTheme.base})`,
      border: `color-mix(in srgb, ${arkmeTheme.text} 16%, ${arkmeTheme.base})`,
    }
  }
  const hue = MORANDI_HUES[chromaticSlot % MORANDI_HUES.length]!
  return {
    accent: `color-mix(in srgb, ${hue} 65%, ${arkmeTheme.text})`,
    surface: `color-mix(in srgb, ${hue} 11%, ${arkmeTheme.base})`,
    border: `color-mix(in srgb, ${hue} 32%, ${arkmeTheme.base})`,
  }
}

export function buildOriginVisualMap(
  origins: readonly ArkmeRecordingOriginSummary[] | undefined,
): {
  list: RecordingOriginVisual[]
  byKey: Map<string, RecordingOriginVisual>
} {
  if (!origins || origins.length === 0) return { list: [], byKey: new Map() }
  const pendantSuffixes = computePendantSuffixMap(origins)
  const kindCounts = new Map<ArkmeRecordingOriginKind, number>()
  for (const origin of origins) {
    kindCounts.set(origin.originKind, (kindCounts.get(origin.originKind) ?? 0) + 1)
  }

  let chromaticSlot = 0
  const list: RecordingOriginVisual[] = origins.map((origin, index) => {
    const isNeutral = origin.originKind === 'manual_import' || origin.originKind === 'legacy_unknown'
    const colors = paletteForOrigin(origin.originKind, isNeutral ? 0 : chromaticSlot++)
    const suffix = pendantSuffixes.get(origin.originKey)
    const multiOfSameKind = (kindCounts.get(origin.originKind) ?? 0) > 1
    const badgeLabel = origin.originKind === 'pendant'
      ? (suffix || tr('吊坠'))
      : baseNonPendantBadgeLabel(origin, multiOfSameKind)
    const pillLabel = pillLabelForOrigin(origin, suffix)
    return {
      origin,
      slot: `o${String(index)}`,
      pillLabel,
      badgeLabel,
      ...colors,
    }
  })

  // Disambiguate colliding pillLabels (e.g. two iOS 16+ "iPhone" devices) via deviceModel or stable #1/#2 ordinals.
  const pillGroups = new Map<string, RecordingOriginVisual[]>()
  for (const item of list) {
    const group = pillGroups.get(item.pillLabel) ?? []
    group.push(item)
    pillGroups.set(item.pillLabel, group)
  }
  for (const group of pillGroups.values()) {
    if (group.length <= 1) continue
    const shortModels = group.map(item => {
      const raw = item.origin.deviceModel?.trim() ?? ''
      return raw === '' ? '' : truncateRunes(raw, 12)
    })
    const allHaveDistinctModel = shortModels.every(model => model !== '') && new Set(shortModels).size === group.length
    group.forEach((item, idx) => {
      if (allHaveDistinctModel) {
        const model = shortModels[idx]!
        item.pillLabel = `${truncateRunes(item.pillLabel, 11)} (${model})`
        item.badgeLabel = truncateRunes(model, 12)
      } else {
        const ordinal = `#${String(idx + 1)}`
        item.pillLabel = `${truncateRunes(item.pillLabel, 14)} ${ordinal}`
        item.badgeLabel = `${truncateRunes(item.badgeLabel, 7)} ${ordinal}`
      }
    })
  }

  // Final disambiguation guard if two distinct origins still collapsed to the same badgeLabel.
  const badgeGroups = new Map<string, RecordingOriginVisual[]>()
  for (const item of list) {
    const group = badgeGroups.get(item.badgeLabel) ?? []
    group.push(item)
    badgeGroups.set(item.badgeLabel, group)
  }
  for (const group of badgeGroups.values()) {
    if (group.length <= 1) continue
    const expanded = group.map(item => truncateRunes(item.pillLabel, 10))
    const uniqueExpanded = new Set(expanded).size === group.length
    group.forEach((item, idx) => {
      item.badgeLabel = uniqueExpanded
        ? expanded[idx]!
        : `${truncateRunes(item.badgeLabel, 7)} #${String(idx + 1)}`
    })
  }

  const byKey = new Map<string, RecordingOriginVisual>(list.map(item => [item.origin.originKey, item]))
  return { list, byKey }
}

export function formatOriginTooltip(
  origin: ArkmeRecordingOriginSummary,
  itemFileName?: string,
): string {
  const lines: string[] = []
  lines.push(localizedOriginDisplayName(origin))
  const channelLabel = originUploadChannelLabelForOrigin(origin)
  const provenanceLabel = originProvenanceLabel(origin.provenance)
  lines.push(channelLabel
    ? tr('来源：{v0} · {v1}', {
        v0: channelLabel,
        v1: provenanceLabel,
      })
    : tr('来源：{v0}', { v0: provenanceLabel }))
  const extraTag = distinctOriginSourceTag(origin)
  if (extraTag) lines.push(tr('备注：{v0}', { v0: extraTag }))
  if (itemFileName) {
    lines.push(tr('文件：{v0}', { v0: itemFileName }))
  } else if (origin.fileNames && origin.fileNames.length > 0) {
    const preview = origin.fileNames.slice(0, 5).join('、')
    const suffix = origin.fileNames.length > 5
      ? tr(' 等共 {v0} 个', { v0: String(origin.fileNames.length) })
      : ''
    lines.push(tr('包含文件：{v0}{v1}', { v0: preview, v1: suffix }))
  }
  if (!itemFileName && origin.sessionCount && origin.sessionCount > 1) {
    lines.push(tr('当天录音段数：{v0} 段', { v0: String(origin.sessionCount) }))
  }
  return lines.join('\n')
}

/**
 * Toggle visibility of a single origin key.
 * `null` represents "all origins visible".
 * Anti-blank rule: toggling off the last remaining visible origin resets to `null` (all visible).
 */
export function toggleOriginVisibility(
  selectedKeys: readonly string[] | null,
  allKeys: readonly string[],
  targetKey: string,
): readonly string[] | null {
  if (allKeys.length <= 1 || !allKeys.includes(targetKey)) return null
  const current = new Set(selectedKeys ?? allKeys)
  if (current.has(targetKey)) {
    current.delete(targetKey)
    if (current.size === 0) return null
  } else {
    current.add(targetKey)
    if (allKeys.every(key => current.has(key))) return null
  }
  return allKeys.filter(key => current.has(key))
}

/**
 * Solo a single origin key ("仅看"). If already solo'd on this exact origin, resets to `null` (all visible).
 */
export function soloOriginVisibility(
  selectedKeys: readonly string[] | null,
  allKeys: readonly string[],
  targetKey: string,
): readonly string[] | null {
  if (allKeys.length <= 1 || !allKeys.includes(targetKey)) return null
  if (selectedKeys && selectedKeys.length === 1 && selectedKeys[0] === targetKey) return null
  return [targetKey]
}

const CONCURRENT_SWITCH_WINDOW_MILLIS = 60_000

/**
 * Decide whether to show a subtle non-concurrent origin transition divider before `items[index]`.
 * Suppresses dividers during interleaved concurrent multi-device recording (ping-pong within 60s).
 */
export function isOriginTransitionBoundary(
  items: readonly { originKey?: string; startAtMillis: number }[],
  index: number,
): boolean {
  if (index <= 0 || index >= items.length) return false
  const prev = items[index - 1]
  const curr = items[index]
  if (!prev?.originKey || !curr?.originKey || prev.originKey === curr.originKey) return false

  // Suppress if either immediately preceding or next 2 items alternate back within 60s.
  const prev2 = items[index - 2]
  if (prev2?.originKey === curr.originKey && curr.startAtMillis - prev2.startAtMillis <= CONCURRENT_SWITCH_WINDOW_MILLIS) {
    return false
  }
  for (let offset = 1; offset <= 2; offset++) {
    const next = items[index + offset]
    if (!next) break
    if (next.startAtMillis - curr.startAtMillis > CONCURRENT_SWITCH_WINDOW_MILLIS) break
    if (next.originKey === prev.originKey) return false
  }
  return true
}
