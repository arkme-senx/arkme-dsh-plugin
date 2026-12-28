// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：桌面播放器尺寸策略、日常/开发双态与单会话缩放)
import {
  classifyMiniAppViewportSizeClass,
  type MiniAppDisplayDeclaration,
  type MiniAppViewportSizeClass,
} from '../miniapps/types.js'
import { sanitizeUntrustedAuditText } from '../miniapps/audit-probe.js'

export type PlayerViewportPreset = '375' | '390' | '430'
export type MiniAppPlayerSizeMode = 'auto' | 'compact' | 'wide' | 'maximized'
export type PersistedMiniAppPlayerSizeMode = 'compact' | 'wide' | 'maximized'
export type MiniAppResolvedShellMode = 'compact' | 'landscape-compact' | 'wide' | 'maximized'

export interface MiniAppPersistedWindowBounds {
  width: number
  height: number
}

export const MINIAPP_PERSISTED_BOUNDS_MIN_WIDTH_PX = 360
export const MINIAPP_PERSISTED_BOUNDS_MIN_HEIGHT_PX = 480
export const MINIAPP_PERSISTED_BOUNDS_MAX_PX = 8192

export function miniAppPlayerSizeModeStorageKey(
  extensionId: string,
  accountKey?: string,
): string {
  const acct = accountKey?.trim() || 'default'
  return `arkme_miniapp_size_mode:v1:${acct}:${extensionId}`
}

export function miniAppPlayerWideBoundsStorageKey(
  extensionId: string,
  accountKey?: string,
): string {
  const acct = accountKey?.trim() || 'default'
  return `arkme_miniapp_wide_bounds:v1:${acct}:${extensionId}`
}

export function normalizePersistedMiniAppWideBounds(
  raw: unknown,
): MiniAppPersistedWindowBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.width !== 'number' || typeof rec.height !== 'number') return undefined
  if (!Number.isFinite(rec.width) || !Number.isFinite(rec.height)) return undefined
  const width = Math.round(rec.width)
  const height = Math.round(rec.height)
  if (
    width < MINIAPP_PERSISTED_BOUNDS_MIN_WIDTH_PX ||
    width > MINIAPP_PERSISTED_BOUNDS_MAX_PX ||
    height < MINIAPP_PERSISTED_BOUNDS_MIN_HEIGHT_PX ||
    height > MINIAPP_PERSISTED_BOUNDS_MAX_PX
  ) {
    return undefined
  }
  return { width, height }
}

export function readPersistedMiniAppWideBounds(
  session: { extensionId?: string | undefined },
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'removeItem'>>,
): MiniAppPersistedWindowBounds | undefined {
  const extId = session.extensionId?.trim() ?? ''
  if (!extId) return undefined
  const key = miniAppPlayerWideBoundsStorageKey(extId, accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const raw = store?.getItem(key)
    if (!raw) return undefined
    const parsed: unknown = JSON.parse(raw)
    const normalized = normalizePersistedMiniAppWideBounds(parsed)
    if (!normalized) {
      store?.removeItem?.(key)
      return undefined
    }
    return normalized
  } catch {
    try {
      const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
      store?.removeItem?.(key)
    } catch {
      // Ignore restricted storage environments.
    }
    return undefined
  }
}

export function writePersistedMiniAppWideBounds(
  session: { extensionId?: string | undefined },
  bounds: MiniAppPersistedWindowBounds,
  accountKey?: string,
  storage?: Pick<Storage, 'setItem'>,
): boolean {
  const extId = session.extensionId?.trim() ?? ''
  if (!extId) return false
  const normalized = normalizePersistedMiniAppWideBounds(bounds)
  if (!normalized) return false
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    store?.setItem(miniAppPlayerWideBoundsStorageKey(extId, accountKey), JSON.stringify(normalized))
    return true
  } catch {
    // Restricted environments may deny localStorage access.
    return false
  }
}

export function readPersistedMiniAppSizeMode(
  session: { display?: MiniAppDisplayDeclaration | undefined; extensionId?: string | undefined },
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): MiniAppPlayerSizeMode {
  if (session.display?.layout !== 'responsive') return 'auto'
  const extId = session.extensionId?.trim() ?? ''
  if (!extId) return 'auto'
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const raw = store?.getItem(miniAppPlayerSizeModeStorageKey(extId, accountKey))
    if (raw === 'compact' || raw === 'wide' || raw === 'maximized') {
      return raw
    }
  } catch {
    // Restricted environments may deny localStorage access.
  }
  return 'auto'
}

export function writePersistedMiniAppSizeMode(
  session: { display?: MiniAppDisplayDeclaration | undefined; extensionId?: string | undefined },
  mode: PersistedMiniAppPlayerSizeMode,
  accountKey?: string,
  storage?: Pick<Storage, 'setItem'>,
): void {
  if (session.display?.layout !== 'responsive') return
  const extId = session.extensionId?.trim() ?? ''
  if (!extId) return
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    store?.setItem(miniAppPlayerSizeModeStorageKey(extId, accountKey), mode)
  } catch {
    // Restricted environments may deny localStorage access.
  }
}

export const VIEWPORT_PRESET_WIDTH: Record<PlayerViewportPreset, number> = {
  '375': 375,
  '390': 390,
  '430': 430,
}

export const DESKTOP_PLAYER_COMPACT_WIDTH_PX = 420
export const DESKTOP_PLAYER_COMPACT_HEIGHT_PX = 820
export const DESKTOP_PLAYER_LANDSCAPE_WIDTH_PX = 844
export const DESKTOP_PLAYER_LANDSCAPE_HEIGHT_PX = 540
export const DESKTOP_PLAYER_WIDE_WIDTH_PX = 1080
export const DESKTOP_PLAYER_WIDE_HEIGHT_PX = 760

export interface MiniAppPlayerGeometryInput {
  display?: MiniAppDisplayDeclaration | undefined
  sizeMode: MiniAppPlayerSizeMode
  devPreviewOpen: boolean
  viewportPreset: PlayerViewportPreset
  runtimeOrientation?: 'portrait' | 'landscape' | 'auto' | undefined
}

export interface MiniAppPlayerShellGeometry {
  resolvedMode: MiniAppResolvedShellMode
  hostSizeMode: 'compact' | 'wide' | 'maximized'
  widthCss: string
  heightCss: string
  borderRadiusPx: number
  isDeclaredResponsive: boolean
  isTryingWideOnCompact: boolean
  fallbackViewportWidth: number
  fallbackViewportHeight: number
}

export function classifyViewportSizeClass(widthPx: number): MiniAppViewportSizeClass {
  return classifyMiniAppViewportSizeClass(widthPx)
}

export function resolveInitialDevPreviewOpen(sourceKind: 'local' | 'cloud'): boolean {
  return sourceKind === 'local'
}

export function resolveMiniAppPlayerGeometry(input: MiniAppPlayerGeometryInput): MiniAppPlayerShellGeometry {
  const isDeclaredResponsive = input.display?.layout === 'responsive'
  const declaredOrientation = input.display?.orientation ?? 'portrait'
  const effectiveOrientation =
    input.runtimeOrientation && input.runtimeOrientation !== 'auto'
      ? input.runtimeOrientation
      : declaredOrientation

  let resolvedMode: MiniAppResolvedShellMode
  if (input.sizeMode === 'maximized') {
    resolvedMode = 'maximized'
  } else if (input.sizeMode === 'wide') {
    resolvedMode = 'wide'
  } else if (input.sizeMode === 'compact') {
    resolvedMode = 'compact'
  } else if (isDeclaredResponsive) {
    resolvedMode = 'wide'
  } else if (effectiveOrientation === 'landscape') {
    resolvedMode = 'landscape-compact'
  } else {
    resolvedMode = 'compact'
  }

  if (resolvedMode === 'maximized') {
    return {
      resolvedMode,
      hostSizeMode: 'maximized',
      widthCss: 'calc(100vw - 32px)',
      heightCss: 'calc(100vh - 32px)',
      borderRadiusPx: 16,
      isDeclaredResponsive,
      isTryingWideOnCompact: !isDeclaredResponsive,
      fallbackViewportWidth: 1280,
      fallbackViewportHeight: 860,
    }
  }

  if (resolvedMode === 'wide') {
    return {
      resolvedMode,
      hostSizeMode: 'wide',
      widthCss: `min(${DESKTOP_PLAYER_WIDE_WIDTH_PX}px, calc(100vw - 48px))`,
      heightCss: `min(${DESKTOP_PLAYER_WIDE_HEIGHT_PX}px, calc(100vh - 48px))`,
      borderRadiusPx: 20,
      isDeclaredResponsive,
      isTryingWideOnCompact: !isDeclaredResponsive,
      fallbackViewportWidth: DESKTOP_PLAYER_WIDE_WIDTH_PX,
      fallbackViewportHeight: DESKTOP_PLAYER_WIDE_HEIGHT_PX,
    }
  }

  if (resolvedMode === 'landscape-compact') {
    return {
      resolvedMode,
      hostSizeMode: 'compact',
      widthCss: `min(${DESKTOP_PLAYER_LANDSCAPE_WIDTH_PX}px, calc(100vw - 48px))`,
      heightCss: `min(${DESKTOP_PLAYER_LANDSCAPE_HEIGHT_PX}px, calc(100vh - 48px))`,
      borderRadiusPx: 22,
      isDeclaredResponsive,
      isTryingWideOnCompact: false,
      fallbackViewportWidth: DESKTOP_PLAYER_LANDSCAPE_WIDTH_PX,
      fallbackViewportHeight: DESKTOP_PLAYER_LANDSCAPE_HEIGHT_PX,
    }
  }

  const compactWidth = input.devPreviewOpen
    ? VIEWPORT_PRESET_WIDTH[input.viewportPreset]
    : DESKTOP_PLAYER_COMPACT_WIDTH_PX
  return {
    resolvedMode: 'compact',
    hostSizeMode: 'compact',
    widthCss: `min(${compactWidth}px, calc(100vw - 32px))`,
    heightCss: `min(${DESKTOP_PLAYER_COMPACT_HEIGHT_PX}px, calc(100vh - 36px))`,
    borderRadiusPx: 22,
    isDeclaredResponsive,
    isTryingWideOnCompact: false,
    fallbackViewportWidth: compactWidth,
    fallbackViewportHeight: DESKTOP_PLAYER_COMPACT_HEIGHT_PX,
  }
}

export function buildResponsiveUpgradePrompt(input: {
  name: string
  extensionId: string
  version: string
}): string {
  const safeName = sanitizeUntrustedAuditText(input.name, 48) || sanitizeUntrustedAuditText(input.extensionId, 48) || '此小程序'
  const safeId = sanitizeUntrustedAuditText(input.extensionId, 64)
  const safeVersion = sanitizeUntrustedAuditText(input.version, 24)
  const target = safeId && safeVersion
    ? `「${safeName}」(ID: ${safeId}, 当前版本 v${safeVersion})`
    : `「${safeName}」`
  return [
    `请帮我将小程序${target}升级兼容「桌面端宽屏自适应布局」（responsive_layout_v1）：`,
    '1. 先拉取并读取当前版本的完整源码与 manifest.json，完整保留所有现有功能、数据结构、图标与已有权限；',
    '2. 在 manifest.json 的 display 中新增 "layout": "responsive"（保留已有 ui_kit/theme/orientation 等配置）；',
    '3. 保持 375–430px 手机竖屏单列无横溢的同时，在 >= 768px 宽屏下使用 .arkme-container / .arkme-grid / .arkme-kpi-grid / .arkme-split / .arkme-toolbar 或标准 @media (min-width: 768px) 实现多栏/网格舒适布局（兼容 iOS 15.5+，禁止 @container / :has() / color-mix()）；',
    '4. 如有图表或 Canvas，监听 mp.onEvent("layout.changed", ...) 与 window resize 自动重绘，经体检验证 390px 与 1080px 双视口通过后发布新版本。',
  ].join('\n')
}
