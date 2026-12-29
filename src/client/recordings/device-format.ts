// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：设备中心共享格式化与状态指纹工具)
import type { RemoveNowExpectedStates } from '../../local-device/cloud-contract.js'
import { tr } from '../locale.js'

export function stableStatesKey(states: RemoveNowExpectedStates | null): string {
  if (!states) return ''
  return JSON.stringify(
    Object.keys(states)
      .sort()
      .map(key => [key, states[key]]),
  )
}

export function formatVersionTag(ver: string): string {
  const trimmed = ver.trim()
  return /^v?\d+\.\d+\.\d+/.test(trimmed) ? (trimmed.startsWith('v') ? trimmed : `v${trimmed}`) : trimmed
}

export function formatVisibleVersion(
  displayVersion: string | null | undefined,
  firmwareVersion: string | null | undefined,
  emptyLabel: string,
): string {
  if (displayVersion) return formatVersionTag(displayVersion)
  if (firmwareVersion === 'engineering') return tr('早期工程版本')
  if (firmwareVersion) return formatVersionTag(firmwareVersion)
  return tr(emptyLabel)
}

export function formatPackageBytes(sizeBytes: number | null): string | null {
  if (sizeBytes === null || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return null
  if (sizeBytes >= 1_000_000) return `${(sizeBytes / 1_000_000).toFixed(2)} MB`
  return `${Math.max(1, Math.round(sizeBytes / 1000))} KB`
}

export function formatStorageBytes(value: number): string {
  return value < 1_000_000 ? `${(value / 1000).toFixed(1)} KB` : `${(value / 1_000_000).toFixed(1)} MB`
}
