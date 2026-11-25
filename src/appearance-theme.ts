/**
 * Cross-platform Appearance Theme (`arkme.theme.v1`) & Message Card Layout (`arkme.message-card.v1`)
 * schema, presets, WCAG 2.x contrast validator/auto-repair, Arko client-action evaluator,
 * and share link parser — 100% protocol-compatible with iOS `AppearanceTheme.swift` & Camellia.
 */

export const APPEARANCE_THEME_SCHEMA = 'arkme.theme.v1' as const
export const MESSAGE_CARD_LAYOUT_SCHEMA = 'arkme.message-card.v1' as const
export const APPEARANCE_THEME_CAPABILITY = 'appearance_theme.v1' as const
export const APPEARANCE_THEME_CLIENT_ACTION_KIND = 'client.appearance.theme_preview.v1' as const
export const APPEARANCE_THEME_MAX_BYTES = 4096

export interface AppearanceColorPair {
  light: string
  dark: string
}

export interface AppearanceGradientStop {
  at: number
  light: string
  dark: string
}

export interface AppearanceGradient {
  angle: number
  stops: AppearanceGradientStop[]
}

export interface AppearanceSurface {
  fill: AppearanceColorPair
  fill_gradient?: AppearanceGradient
  text?: AppearanceColorPair
  link?: AppearanceColorPair
}

export interface AppearanceCorner {
  radius: number
  tail: number
}

export type AppearanceBorderStyle = 'solid' | 'dashed' | 'dotted'

export interface AppearanceBorder {
  width: number
  color: AppearanceColorPair
  style?: AppearanceBorderStyle
}

export interface AppearanceShadow {
  opacity: number
  radius: number
  y: number
}

export type AppearanceTimeStyle = 'inside' | 'above'
export type AppearanceWallpaperPattern = 'none' | 'water' | 'leaves' | 'paper' | 'stars'

export interface AppearanceWallpaper {
  pattern: AppearanceWallpaperPattern
  base: AppearanceColorPair
  base_end?: AppearanceColorPair
  ink?: AppearanceColorPair
  gradient?: AppearanceGradient
}

export interface AppearanceListStyle {
  rows: 'flat' | 'cards'
  avatar: 'circle' | 'rounded'
  density: 'compact' | 'standard' | 'comfortable'
  pin: 'corner' | 'highlight' | 'icon'
  badge: 'trailing' | 'avatar'
}

export interface AppearanceComposer {
  fill?: AppearanceColorPair
  fill_gradient?: AppearanceGradient
  text?: AppearanceColorPair
  border?: AppearanceBorder | null
  radius?: number
  send?: AppearanceColorPair
  send_gradient?: AppearanceGradient
}

export interface AppearanceWorldCard {
  fill?: AppearanceColorPair
  fill_gradient?: AppearanceGradient
  text?: AppearanceColorPair
  label?: AppearanceColorPair
  radius?: number
  media_radius?: number
  border?: AppearanceBorder | false
  shadow?: AppearanceShadow | false
}

export interface AppearanceTheme {
  schema: typeof APPEARANCE_THEME_SCHEMA
  name: string
  accent: AppearanceColorPair
  bubble: {
    outgoing: AppearanceSurface
    incoming: AppearanceSurface
    corner: AppearanceCorner
    border?: AppearanceBorder | null
    shadow?: AppearanceShadow | null
  }
  card?: AppearanceSurface | null
  time_style?: AppearanceTimeStyle
  wallpaper?: AppearanceWallpaper
  font?: string
  page?: AppearanceColorPair
  surface?: AppearanceColorPair
  page_gradient?: AppearanceGradient
  sidebar?: AppearanceColorPair
  sidebar_gradient?: AppearanceGradient
  list?: AppearanceListStyle
  composer?: AppearanceComposer
  world_card?: AppearanceWorldCard
}

export type MessageCardAvatarMount = 'outside' | 'straddleLeading' | 'straddleTop' | 'tucked' | 'above'
export type MessageCardCornerKind = 'round' | 'cut' | 'square'
export type MessageCardEdgeKind = 'straight' | 'notch' | 'perforation' | 'scallop' | 'zigzag'
export type MessageCardLayoutPreset = 'wrapped' | 'classic' | 'stacked'
export type MessageCardShapePreset = 'round' | 'cut' | 'ticket' | 'wave'

export interface MessageCardLayout {
  schema: typeof MESSAGE_CARD_LAYOUT_SCHEMA
  mount: { named: MessageCardAvatarMount; unnamed: MessageCardAvatarMount }
  avatar: { size: number; gap: number; fillet: number }
  corners: {
    topTrailing: { kind: MessageCardCornerKind; size: number }
    bottomTrailing: { kind: MessageCardCornerKind; size: number }
    bottomLeading: { kind: MessageCardCornerKind; size: number }
  }
  edges: {
    top: { kind: MessageCardEdgeKind; size: number }
    trailing: { kind: MessageCardEdgeKind; size: number }
    bottom: { kind: MessageCardEdgeKind; size: number }
    leading: { kind: MessageCardEdgeKind; size: number }
  }
  border: { width: number }
  fill: { opacity: number }
  lines: { card: number; collapse: number; preview: number }
  alignWrapped: boolean
}

export interface AppearanceThemeAdjustment {
  path: string
  kind: 'clamped' | 'contrast'
  from: string
  to: string
}

export interface AppearanceDerivedSurfaces {
  page: AppearanceColorPair
  surface: AppearanceColorPair
  primaryText: AppearanceColorPair
  secondaryText: AppearanceColorPair
  tertiaryText: AppearanceColorPair
  chip: AppearanceColorPair
  border: AppearanceColorPair
}

export interface AppearanceThemeValidationResult {
  theme: AppearanceTheme
  adjustments: AppearanceThemeAdjustment[]
  surfaces: AppearanceDerivedSurfaces
}

export interface AppearanceFontOption {
  readonly family: string
  readonly label: string
  readonly cssFamily: string
  readonly englishOnly?: boolean
}

export const APPEARANCE_FONTS: readonly AppearanceFontOption[] = [
  {
    family: 'system',
    label: '系统默认',
    cssFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif',
  },
  {
    family: 'SourceHanSansSC',
    label: '思源黑体',
    cssFamily: '"Source Han Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    family: 'SourceHanSerifSC',
    label: '思源宋体',
    cssFamily: '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", Georgia, serif',
  },
  {
    family: 'ZhanKuWenYiTi',
    label: '站酷文艺体',
    cssFamily: '"ZhanKuWenYiTi", "Kaiti SC", "STKaiti", "PingFang SC", cursive, sans-serif',
  },
  {
    family: 'Xiaolai',
    label: '小赖手写体',
    cssFamily: '"Xiaolai", "Xingkai SC", "Yuanti SC", "PingFang SC", cursive, sans-serif',
  },
  {
    family: 'NaikaiFontExtraLight',
    label: '内海极细体',
    cssFamily: '"NaikaiFontExtraLight", "PingFang SC", "Hiragino Sans GB", sans-serif',
  },
  {
    family: 'YomengScript',
    label: '有梦体',
    cssFamily: '"YomengScript", "Yuanti SC", "PingFang SC", cursive, sans-serif',
  },
  {
    family: 'FusionPixel12px',
    label: '缝合像素体',
    cssFamily: '"FusionPixel12px", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
  },
  {
    family: 'ChillBitmap16px',
    label: '寒蝉点阵体',
    cssFamily: '"ChillBitmap16px", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
  },
  {
    family: 'Inter',
    label: 'Inter',
    cssFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    englishOnly: true,
  },
  {
    family: 'Mulish',
    label: 'Mulish',
    cssFamily: '"Mulish", -apple-system, BlinkMacSystemFont, sans-serif',
    englishOnly: true,
  },
  {
    family: 'Montserrat',
    label: 'Montserrat',
    cssFamily: '"Montserrat", -apple-system, BlinkMacSystemFont, sans-serif',
    englishOnly: true,
  },
  {
    family: 'Poppins',
    label: 'Poppins',
    cssFamily: '"Poppins", -apple-system, BlinkMacSystemFont, sans-serif',
    englishOnly: true,
  },
] as const

export interface AppearancePresetDefinition {
  readonly token: string
  readonly title: string
  readonly theme: AppearanceTheme
}

function makePreset(
  token: string,
  title: string,
  accent: AppearanceColorPair,
  outgoingFill: AppearanceColorPair,
  outgoingDarkText = '#FFFFFF',
): AppearancePresetDefinition {
  return {
    token,
    title,
    theme: {
      schema: APPEARANCE_THEME_SCHEMA,
      name: title,
      accent,
      bubble: {
        outgoing: {
          fill: outgoingFill,
          text: { light: '#2B2B2B', dark: outgoingDarkText },
          link: { light: '#007BFF', dark: outgoingDarkText === '#000000' ? '#004E9E' : '#DCEEFF' },
        },
        incoming: {
          fill: { light: '#F6F6F6', dark: '#2B2B2B' },
          text: { light: '#2B2B2B', dark: '#D2D2D2' },
          link: { light: '#007BFF', dark: '#66B2FF' },
        },
        corner: { radius: 12, tail: 4 },
        border: null,
        shadow: null,
      },
      time_style: 'inside',
    },
  }
}

export const APPEARANCE_PRESETS: readonly AppearancePresetDefinition[] = [
  makePreset('green', '绿色', { light: '#09B83E', dark: '#28B561' }, { light: '#EFFAF0', dark: '#28B561' }, '#000000'),
  makePreset('blue', '蓝色', { light: '#0E9DEC', dark: '#0E9DEC' }, { light: '#DBF0FC', dark: '#0D8DD4' }),
  makePreset('purple', '紫色', { light: '#9377FF', dark: '#8363FF' }, { light: '#ECE8FF', dark: '#765FCC' }),
  makePreset('pink', '粉色', { light: '#E04DAE', dark: '#E04DAE' }, { light: '#FAE4F3', dark: '#CA459D' }),
  makePreset('orange', '橙色', { light: '#C8630A', dark: '#FF9F45' }, { light: '#FFF0E3', dark: '#99501B' }),
  makePreset('red', '红色', { light: '#D93A40', dark: '#FF6961' }, { light: '#FCE8E9', dark: '#A33B42' }),
  makePreset('teal', '青色', { light: '#00877F', dark: '#4EC9BF' }, { light: '#E0F4F0', dark: '#25786F' }),
  makePreset('indigo', '靛蓝', { light: '#6056CC', dark: '#9290FF' }, { light: '#ECEBFA', dark: '#565194' }),
  makePreset('amber', '琥珀', { light: '#996D00', dark: '#EEC15B' }, { light: '#FFF4D6', dark: '#84601D' }),
  makePreset('graphite', '石墨', { light: '#536173', dark: '#AFB8C6' }, { light: '#E9EDF2', dark: '#4B596C' }),
] as const

export const DEFAULT_APPEARANCE_THEME: AppearanceTheme = APPEARANCE_PRESETS[0]!.theme

export const DEFAULT_MESSAGE_CARD_LAYOUT: MessageCardLayout = {
  schema: MESSAGE_CARD_LAYOUT_SCHEMA,
  mount: { named: 'straddleTop', unnamed: 'tucked' },
  avatar: { size: 36, gap: 3, fillet: 6 },
  corners: {
    topTrailing: { kind: 'round', size: 18 },
    bottomTrailing: { kind: 'round', size: 18 },
    bottomLeading: { kind: 'round', size: 18 },
  },
  edges: {
    top: { kind: 'straight', size: 0 },
    trailing: { kind: 'straight', size: 0 },
    bottom: { kind: 'straight', size: 0 },
    leading: { kind: 'straight', size: 0 },
  },
  border: { width: 0 },
  fill: { opacity: 1 },
  lines: { card: 3, collapse: 8, preview: 5 },
  alignWrapped: true,
}

export function messageCardLayoutFromPreset(preset: MessageCardLayoutPreset): MessageCardLayout {
  if (preset === 'classic') {
    return {
      ...DEFAULT_MESSAGE_CARD_LAYOUT,
      mount: { named: 'outside', unnamed: 'outside' },
      avatar: { size: 36, gap: 3, fillet: 6 },
      lines: { card: 0, collapse: 5, preview: 5 },
      alignWrapped: false,
    }
  }
  if (preset === 'stacked') {
    return {
      ...DEFAULT_MESSAGE_CARD_LAYOUT,
      mount: { named: 'above', unnamed: 'above' },
      avatar: { size: 32, gap: 3, fillet: 6 },
      lines: { card: 3, collapse: 8, preview: 5 },
      alignWrapped: true,
    }
  }
  return { ...DEFAULT_MESSAGE_CARD_LAYOUT }
}

export function applyMessageCardShape(layout: MessageCardLayout, shape: MessageCardShapePreset): MessageCardLayout {
  if (shape === 'cut') {
    return {
      ...layout,
      corners: {
        topTrailing: { kind: 'cut', size: 12 },
        bottomTrailing: { kind: 'cut', size: 12 },
        bottomLeading: { kind: 'cut', size: 12 },
      },
      edges: {
        top: { kind: 'straight', size: 0 },
        trailing: { kind: 'straight', size: 0 },
        bottom: { kind: 'straight', size: 0 },
        leading: { kind: 'straight', size: 0 },
      },
    }
  }
  if (shape === 'ticket') {
    return {
      ...layout,
      corners: {
        topTrailing: { kind: 'round', size: 10 },
        bottomTrailing: { kind: 'round', size: 10 },
        bottomLeading: { kind: 'round', size: 10 },
      },
      edges: {
        top: { kind: 'perforation', size: 3 },
        trailing: { kind: 'straight', size: 0 },
        bottom: { kind: 'perforation', size: 3 },
        leading: { kind: 'straight', size: 0 },
      },
    }
  }
  if (shape === 'wave') {
    return {
      ...layout,
      corners: {
        topTrailing: { kind: 'round', size: 14 },
        bottomTrailing: { kind: 'round', size: 14 },
        bottomLeading: { kind: 'round', size: 14 },
      },
      edges: {
        top: { kind: 'scallop', size: 3 },
        trailing: { kind: 'scallop', size: 3 },
        bottom: { kind: 'scallop', size: 3 },
        leading: { kind: 'scallop', size: 3 },
      },
    }
  }
  return {
    ...layout,
    corners: {
      topTrailing: { kind: 'round', size: 18 },
      bottomTrailing: { kind: 'round', size: 18 },
      bottomLeading: { kind: 'round', size: 18 },
    },
    edges: {
      top: { kind: 'straight', size: 0 },
      trailing: { kind: 'straight', size: 0 },
      bottom: { kind: 'straight', size: 0 },
      leading: { kind: 'straight', size: 0 },
    },
  }
}

export function detectMessageCardPreset(layout: MessageCardLayout): MessageCardLayoutPreset | 'custom' {
  if (layout.mount.named === 'outside' && layout.mount.unnamed === 'outside' && layout.lines.card === 0) return 'classic'
  if (layout.mount.named === 'above' && layout.mount.unnamed === 'above') return 'stacked'
  if (layout.mount.named === 'straddleTop' && layout.mount.unnamed === 'tucked') return 'wrapped'
  return 'custom'
}

export function detectMessageCardShape(layout: MessageCardLayout): MessageCardShapePreset {
  if (layout.edges.top.kind === 'perforation' || layout.edges.bottom.kind === 'perforation') return 'ticket'
  if (layout.edges.top.kind === 'scallop' || layout.edges.bottom.kind === 'scallop') return 'wave'
  if (layout.corners.topTrailing.kind === 'cut') return 'cut'
  return 'round'
}

// ---------------------------------------------------------------------------
// sRGB / WCAG 2.x Color Math (exact mirror of iOS AppearanceTheme.swift)
// ---------------------------------------------------------------------------

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export function parseHexColor(input: unknown): Rgba | undefined {
  if (typeof input !== 'string') return undefined
  const trimmed = input.trim()
  const match = HEX_COLOR_RE.exec(trimmed)
  if (!match?.[1]) return undefined
  const hex = match[1]
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255
  return { r, g, b, a }
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase()
}

export function formatHexColor(rgba: Rgba): string {
  const base = `#${toHexByte(rgba.r)}${toHexByte(rgba.g)}${toHexByte(rgba.b)}`
  const a = Math.max(0, Math.min(255, Math.round(rgba.a)))
  return a >= 255 ? base : `${base}${toHexByte(a)}`
}

export function mixRgba(from: Rgba, to: Rgba, t: number): Rgba {
  const ratio = Math.max(0, Math.min(1, t))
  return {
    r: Math.round(from.r + (to.r - from.r) * ratio),
    g: Math.round(from.g + (to.g - from.g) * ratio),
    b: Math.round(from.b + (to.b - from.b) * ratio),
    a: Math.round(from.a + (to.a - from.a) * ratio),
  }
}

export function mixHex(fromHex: string, toHex: string, t: number): string {
  const a = parseHexColor(fromHex) ?? { r: 255, g: 255, b: 255, a: 255 }
  const b = parseHexColor(toHex) ?? { r: 0, g: 0, b: 0, a: 255 }
  return formatHexColor(mixRgba(a, b, t))
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const alpha = Math.max(0, Math.min(1, fg.a / 255))
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
    a: 255,
  }
}

function linearChannel(channel255: number): number {
  const s = Math.max(0, Math.min(1, channel255 / 255))
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(rgba: Rgba): number {
  return 0.2126 * linearChannel(rgba.r) + 0.7152 * linearChannel(rgba.g) + 0.0722 * linearChannel(rgba.b)
}

export function contrastRatio(left: Rgba, right: Rgba): number {
  const l1 = relativeLuminance(left)
  const l2 = relativeLuminance(right)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 255 }
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 255 }
const DEFAULT_LIGHT_PAGE: Rgba = { r: 255, g: 255, b: 255, a: 255 }
const DEFAULT_DARK_PAGE: Rgba = { r: 21, g: 21, b: 21, a: 255 }
const LIGHT_SECONDARY_REF: Rgba = { r: 97, g: 97, b: 97, a: 255 } // #616161
const DARK_SECONDARY_REF: Rgba = { r: 164, g: 164, b: 164, a: 255 } // #A4A4A4

function worstContrastAgainstBackdrops(fg: Rgba, backdrops: readonly Rgba[]): number {
  let min = Number.POSITIVE_INFINITY
  for (const bg of backdrops) {
    const eff = compositeOver(fg, bg)
    const ratio = contrastRatio(eff, bg)
    if (ratio < min) min = ratio
  }
  return Number.isFinite(min) ? min : 21
}

function ensureMinContrast(
  initial: Rgba,
  backdrops: readonly Rgba[],
  minRatio: number,
  preferredTarget?: Rgba,
): Rgba {
  if (worstContrastAgainstBackdrops(initial, backdrops) >= minRatio) return initial
  const candidates: Rgba[] = preferredTarget
    ? [preferredTarget, preferredTarget === BLACK ? WHITE : BLACK]
    : [BLACK, WHITE]

  let best = initial
  let bestScore = worstContrastAgainstBackdrops(initial, backdrops)
  for (const target of candidates) {
    for (let step = 1; step <= 20; step += 1) {
      const mixed = mixRgba(initial, target, step / 20)
      mixed.a = initial.a
      const score = worstContrastAgainstBackdrops(mixed, backdrops)
      if (score >= minRatio) return mixed
      if (score > bestScore) {
        best = mixed
        bestScore = score
      }
    }
  }
  return best
}

function ensureBackdropContrast(initial: Rgba, isDark: boolean): Rgba {
  const refText = isDark ? DARK_SECONDARY_REF : LIGHT_SECONDARY_REF
  const target = isDark ? BLACK : WHITE
  const opaque: Rgba = { ...initial, a: 255 }
  if (contrastRatio(refText, opaque) >= 4.5) return opaque
  for (let step = 1; step <= 20; step += 1) {
    const mixed = mixRgba(opaque, target, step / 20)
    if (contrastRatio(refText, mixed) >= 4.5) return mixed
  }
  return target
}

function ensureMaxContrast(initial: Rgba, base: Rgba, maxRatio: number): Rgba {
  const opaque: Rgba = { ...initial, a: 255 }
  if (contrastRatio(opaque, base) <= maxRatio) return opaque
  for (let step = 1; step <= 20; step += 1) {
    const mixed = mixRgba(opaque, base, step / 20)
    if (contrastRatio(mixed, base) <= maxRatio) return mixed
  }
  return base
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function recordAdjustment(
  adjustments: AppearanceThemeAdjustment[],
  path: string,
  kind: 'clamped' | 'contrast',
  from: string,
  to: string,
): void {
  if (from === to) return
  adjustments.push({
    path,
    kind,
    from: from.slice(0, 32),
    to: to.slice(0, 32),
  })
}

function validateColorPair(
  raw: unknown,
  fallback: AppearanceColorPair,
  path: string,
  minAlpha: number,
  adjustments: AppearanceThemeAdjustment[],
): AppearanceColorPair {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
  const parseSide = (side: 'light' | 'dark'): string => {
    const candidate = obj?.[side]
    const parsed = parseHexColor(candidate)
    if (!parsed) return fallback[side]
    const minAlphaByte = Math.round(minAlpha * 255)
    if (parsed.a < minAlphaByte) {
      const fixed = formatHexColor({ ...parsed, a: minAlphaByte })
      recordAdjustment(adjustments, `${path}.${side}`, 'clamped', formatHexColor(parsed), fixed)
      return fixed
    }
    return formatHexColor(parsed)
  }
  return { light: parseSide('light'), dark: parseSide('dark') }
}

function validateGradient(
  raw: unknown,
  path: string,
  minAlpha: number,
  adjustments: AppearanceThemeAdjustment[],
): AppearanceGradient | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.stops) || obj.stops.length < 2) return undefined
  const rawAngle = typeof obj.angle === 'number' && Number.isFinite(obj.angle) ? obj.angle : 180
  const angle = ((Math.round(rawAngle) % 360) + 360) % 360
  const capped = obj.stops.slice(0, 5)
  const stops: AppearanceGradientStop[] = []
  capped.forEach((entry, index) => {
    const item = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : undefined
    const light = parseHexColor(item?.light)
    const dark = parseHexColor(item?.dark)
    if (!light || !dark) return
    const minAlphaByte = Math.round(minAlpha * 255)
    const lHex = formatHexColor(light.a < minAlphaByte ? { ...light, a: minAlphaByte } : light)
    const dHex = formatHexColor(dark.a < minAlphaByte ? { ...dark, a: minAlphaByte } : dark)
    const defaultAt = capped.length <= 1 ? 0 : index / (capped.length - 1)
    const rawAt = typeof item?.at === 'number' && Number.isFinite(item.at) ? item.at : defaultAt
    const at = Number(clamp(rawAt, 0, 1).toFixed(3))
    stops.push({ at, light: lHex, dark: dHex })
  })
  if (stops.length < 2) return undefined
  stops.sort((a, b) => a.at - b.at)
  void adjustments
  void path
  return { angle, stops }
}

export function gradientAverageColor(gradient: AppearanceGradient): AppearanceColorPair {
  const averageSide = (side: 'light' | 'dark'): string => {
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    let weightSum = 0
    for (let i = 0; i < gradient.stops.length; i += 1) {
      const curr = parseHexColor(gradient.stops[i]![side])!
      const prevAt = i === 0 ? 0 : gradient.stops[i - 1]!.at
      const nextAt = i === gradient.stops.length - 1 ? 1 : gradient.stops[i + 1]!.at
      const weight = Math.max(0.05, (nextAt - prevAt) / 2)
      r += curr.r * weight
      g += curr.g * weight
      b += curr.b * weight
      a += curr.a * weight
      weightSum += weight
    }
    return formatHexColor({
      r: r / weightSum,
      g: g / weightSum,
      b: b / weightSum,
      a: a / weightSum,
    })
  }
  return { light: averageSide('light'), dark: averageSide('dark') }
}

export function gradientToCss(gradient: AppearanceGradient, mode: 'light' | 'dark'): string {
  const stops = gradient.stops.map(stop => `${stop[mode]} ${Math.round(stop.at * 100)}%`).join(', ')
  return `linear-gradient(${String(gradient.angle)}deg, ${stops})`
}

function validateBorder(
  raw: unknown,
  path: string,
  adjustments: AppearanceThemeAdjustment[],
): AppearanceBorder | null {
  if (raw === null || raw === undefined || raw === false) return null
  if (typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const rawWidth = typeof obj.width === 'number' && Number.isFinite(obj.width) ? obj.width : 1
  const width = Number(clamp(rawWidth, 0, 2).toFixed(2))
  if (width !== rawWidth) recordAdjustment(adjustments, `${path}.width`, 'clamped', String(rawWidth), String(width))
  if (width <= 0) return null
  const color = validateColorPair(obj.color, { light: '#D8DCE3', dark: '#3A3F4B' }, `${path}.color`, 0.2, adjustments)
  const style: AppearanceBorderStyle = obj.style === 'dashed' || obj.style === 'dotted' ? obj.style : 'solid'
  return style === 'solid' ? { width, color } : { width, color, style }
}

function validateShadow(
  raw: unknown,
  path: string,
  adjustments: AppearanceThemeAdjustment[],
): AppearanceShadow | null {
  if (raw === null || raw === undefined || raw === false) return null
  if (typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const rawOpacity = typeof obj.opacity === 'number' && Number.isFinite(obj.opacity) ? obj.opacity : 0.08
  const opacity = Number(clamp(rawOpacity, 0, 0.25).toFixed(3))
  if (opacity <= 0) return null
  const rawRadius = typeof obj.radius === 'number' && Number.isFinite(obj.radius) ? obj.radius : 4
  const radius = Number(clamp(rawRadius, 0, 12).toFixed(1))
  const rawY = typeof obj.y === 'number' && Number.isFinite(obj.y) ? obj.y : 1
  const y = Number(clamp(rawY, -4, 6).toFixed(1))
  if (opacity !== rawOpacity) recordAdjustment(adjustments, `${path}.opacity`, 'clamped', String(rawOpacity), String(opacity))
  if (radius !== rawRadius) recordAdjustment(adjustments, `${path}.radius`, 'clamped', String(rawRadius), String(radius))
  if (y !== rawY) recordAdjustment(adjustments, `${path}.y`, 'clamped', String(rawY), String(y))
  return { opacity, radius, y }
}

function sampleGradientBackdrops(
  gradient: AppearanceGradient,
  pageBg: Rgba,
  side: 'light' | 'dark',
): Rgba[] {
  const stopColors = gradient.stops.map(stop => compositeOver(parseHexColor(stop[side])!, pageBg))
  if (stopColors.length <= 1) return stopColors
  const samples: Rgba[] = []
  for (let i = 0; i < stopColors.length - 1; i++) {
    const a = stopColors[i]!
    const b = stopColors[i + 1]!
    samples.push(a, mixRgba(a, b, 0.25), mixRgba(a, b, 0.5), mixRgba(a, b, 0.75))
  }
  samples.push(stopColors[stopColors.length - 1]!)
  return samples
}

function harmonizeGradientForTextContrast(
  gradient: AppearanceGradient,
  pageBg: Rgba,
  side: 'light' | 'dark',
  minContrast: number,
  path: string,
  adjustments: AppearanceThemeAdjustment[],
): { gradient: AppearanceGradient; anchorText: Rgba } {
  const darkText: Rgba = { r: 43, g: 43, b: 43, a: 255 }
  const lightText: Rgba = { r: 255, g: 255, b: 255, a: 255 }
  const initialSamples = sampleGradientBackdrops(gradient, pageBg, side)
  const darkWorst = worstContrastAgainstBackdrops(darkText, initialSamples)
  const lightWorst = worstContrastAgainstBackdrops(lightText, initialSamples)
  if (Math.max(darkWorst, lightWorst) >= minContrast) {
    return { gradient, anchorText: darkWorst >= lightWorst ? darkText : lightText }
  }

  // Gradient spans both dark and light extremes so no single foreground color
  // satisfies WCAG across all interpolated points. Harmonize offending stops
  // toward the safer polarity so every interpolated pixel meets minContrast.
  const avg = compositeOver(parseHexColor(gradientAverageColor(gradient)[side])!, pageBg)
  const preferDarkText = relativeLuminance(avg) >= 0.35
    || (relativeLuminance(avg) > 0.22 && side === 'light')
  const anchorText = preferDarkText ? darkText : lightText
  const targetBackdrop = preferDarkText ? WHITE : BLACK

  const nextStops = gradient.stops.map((stop, idx) => {
    const original = parseHexColor(stop[side])!
    if (contrastRatio(anchorText, compositeOver(original, pageBg)) >= minContrast) {
      return stop
    }
    let adjusted = original
    for (let step = 1; step <= 24; step++) {
      const candidate = mixRgba(original, targetBackdrop, step / 24)
      if (contrastRatio(anchorText, compositeOver(candidate, pageBg)) >= minContrast) {
        adjusted = candidate
        break
      }
      adjusted = candidate
    }
    const fixedHex = formatHexColor(adjusted)
    recordAdjustment(adjustments, `${path}.stops[${String(idx)}].${side}`, 'contrast', stop[side], fixedHex)
    return { ...stop, [side]: fixedHex }
  })

  return {
    gradient: { ...gradient, stops: nextStops },
    anchorText,
  }
}

function validateSurface(
  raw: unknown,
  fallback: AppearanceSurface,
  pageBackdrops: { light: Rgba; dark: Rgba },
  path: string,
  adjustments: AppearanceThemeAdjustment[],
): AppearanceSurface {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  let fillGradient = validateGradient(obj.fill_gradient, `${path}.fill_gradient`, 0.6, adjustments)
  if (fillGradient) {
    fillGradient = harmonizeGradientForTextContrast(
      fillGradient, pageBackdrops.light, 'light', 4.5, `${path}.fill_gradient`, adjustments,
    ).gradient
    fillGradient = harmonizeGradientForTextContrast(
      fillGradient, pageBackdrops.dark, 'dark', 4.5, `${path}.fill_gradient`, adjustments,
    ).gradient
  }
  const fill = fillGradient
    ? gradientAverageColor(fillGradient)
    : validateColorPair(obj.fill, fallback.fill, `${path}.fill`, 0.6, adjustments)

  const backdropsFor = (side: 'light' | 'dark'): Rgba[] => {
    const pageBg = pageBackdrops[side]
    if (fillGradient) {
      return sampleGradientBackdrops(fillGradient, pageBg, side)
    }
    return [compositeOver(parseHexColor(fill[side])!, pageBg)]
  }

  const defaultText = (side: 'light' | 'dark'): Rgba => {
    const bgs = backdropsFor(side)
    const darkText: Rgba = { r: 43, g: 43, b: 43, a: 255 }
    const lightText: Rgba = { r: 255, g: 255, b: 255, a: 255 }
    return worstContrastAgainstBackdrops(darkText, bgs) >= worstContrastAgainstBackdrops(lightText, bgs)
      ? darkText
      : lightText
  }

  const rawText = validateColorPair(
    obj.text,
    {
      light: formatHexColor(defaultText('light')),
      dark: formatHexColor(defaultText('dark')),
    },
    `${path}.text`,
    0.6,
    adjustments,
  )
  const fixText = (side: 'light' | 'dark'): string => {
    const parsed = parseHexColor(rawText[side])!
    const fixed = ensureMinContrast(parsed, backdropsFor(side), 4.5)
    const fixedHex = formatHexColor(fixed)
    recordAdjustment(adjustments, `${path}.text.${side}`, 'contrast', rawText[side], fixedHex)
    return fixedHex
  }
  const text: AppearanceColorPair = { light: fixText('light'), dark: fixText('dark') }

  const rawLink = validateColorPair(
    obj.link,
    fallback.link ?? { light: '#007BFF', dark: '#66B2FF' },
    `${path}.link`,
    1.0,
    adjustments,
  )
  const fixLink = (side: 'light' | 'dark'): string => {
    const parsed = parseHexColor(rawLink[side])!
    const fixed = ensureMinContrast(parsed, backdropsFor(side), 3.0)
    const fixedHex = formatHexColor(fixed)
    recordAdjustment(adjustments, `${path}.link.${side}`, 'contrast', rawLink[side], fixedHex)
    return fixedHex
  }
  const link: AppearanceColorPair = { light: fixLink('light'), dark: fixLink('dark') }

  return {
    fill,
    ...(fillGradient ? { fill_gradient: fillGradient } : {}),
    text,
    link,
  }
}

export function deriveAppearanceSurfaces(theme: AppearanceTheme): AppearanceDerivedSurfaces {
  const pageLight = parseHexColor(theme.page?.light) ?? DEFAULT_LIGHT_PAGE
  const pageDark = parseHexColor(theme.page?.dark) ?? DEFAULT_DARK_PAGE
  const surfaceLight = parseHexColor(theme.surface?.light) ?? mixRgba(pageLight, WHITE, 0.6)
  const surfaceDark = parseHexColor(theme.surface?.dark) ?? mixRgba(pageDark, WHITE, 0.06)

  const lightPrimary = ensureMinContrast({ r: 43, g: 43, b: 43, a: 255 }, [pageLight, surfaceLight], 4.5, BLACK)
  const darkPrimary = ensureMinContrast({ r: 210, g: 210, b: 210, a: 255 }, [pageDark, surfaceDark], 4.5, WHITE)
  const lightSecondary = ensureMinContrast(LIGHT_SECONDARY_REF, [pageLight, surfaceLight], 4.5, BLACK)
  const darkSecondary = ensureMinContrast(DARK_SECONDARY_REF, [pageDark, surfaceDark], 4.5, WHITE)
  const lightTertiary = ensureMinContrast({ r: 164, g: 164, b: 164, a: 255 }, [pageLight, surfaceLight], 2.2, BLACK)
  const darkTertiary = ensureMinContrast({ r: 136, g: 136, b: 136, a: 255 }, [pageDark, surfaceDark], 2.2, WHITE)

  return {
    page: { light: formatHexColor(pageLight), dark: formatHexColor(pageDark) },
    surface: { light: formatHexColor(surfaceLight), dark: formatHexColor(surfaceDark) },
    primaryText: { light: formatHexColor(lightPrimary), dark: formatHexColor(darkPrimary) },
    secondaryText: { light: formatHexColor(lightSecondary), dark: formatHexColor(darkSecondary) },
    tertiaryText: { light: formatHexColor(lightTertiary), dark: formatHexColor(darkTertiary) },
    chip: {
      light: formatHexColor(mixRgba(surfaceLight, lightPrimary, 0.05)),
      dark: formatHexColor(mixRgba(surfaceDark, darkPrimary, 0.12)),
    },
    border: {
      light: formatHexColor(mixRgba(pageLight, lightPrimary, 0.10)),
      dark: formatHexColor(mixRgba(pageDark, darkPrimary, 0.08)),
    },
  }
}

export function validateAppearanceTheme(
  raw: unknown,
  allowedFonts: readonly string[] = APPEARANCE_FONTS.map(font => font.family),
): AppearanceThemeValidationResult {
  const adjustments: AppearanceThemeAdjustment[] = []
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rawName = typeof obj.name === 'string' ? obj.name.trim() : ''
  const name = Array.from(rawName || '自定义').slice(0, 24).join('')

  // 1. Page & surface backdrops first (so accent & bubble contrast use real page backdrop)
  let page: AppearanceColorPair | undefined
  let pageGradient: AppearanceGradient | undefined
  let surface: AppearanceColorPair | undefined
  if (obj.page !== undefined || obj.page_gradient !== undefined) {
    const rawGrad = validateGradient(obj.page_gradient, 'page_gradient', 1.0, adjustments)
    if (rawGrad) {
      pageGradient = {
        angle: rawGrad.angle,
        stops: rawGrad.stops.map((stop, idx) => {
          const lFixed = formatHexColor(ensureBackdropContrast(parseHexColor(stop.light)!, false))
          const dFixed = formatHexColor(ensureBackdropContrast(parseHexColor(stop.dark)!, true))
          recordAdjustment(adjustments, `page_gradient.stops.${String(idx)}.light`, 'contrast', stop.light, lFixed)
          recordAdjustment(adjustments, `page_gradient.stops.${String(idx)}.dark`, 'contrast', stop.dark, dFixed)
          return { at: stop.at, light: lFixed, dark: dFixed }
        }),
      }
      page = gradientAverageColor(pageGradient)
    } else if (obj.page !== undefined) {
      const p = validateColorPair(obj.page, { light: '#FFFFFF', dark: '#151515' }, 'page', 1.0, adjustments)
      const lFixed = formatHexColor(ensureBackdropContrast(parseHexColor(p.light)!, false))
      const dFixed = formatHexColor(ensureBackdropContrast(parseHexColor(p.dark)!, true))
      recordAdjustment(adjustments, 'page.light', 'contrast', p.light, lFixed)
      recordAdjustment(adjustments, 'page.dark', 'contrast', p.dark, dFixed)
      page = { light: lFixed, dark: dFixed }
    }
    if (page && obj.surface !== undefined) {
      const s = validateColorPair(obj.surface, page, 'surface', 1.0, adjustments)
      const lFixed = formatHexColor(ensureBackdropContrast(parseHexColor(s.light)!, false))
      const dFixed = formatHexColor(ensureBackdropContrast(parseHexColor(s.dark)!, true))
      recordAdjustment(adjustments, 'surface.light', 'contrast', s.light, lFixed)
      recordAdjustment(adjustments, 'surface.dark', 'contrast', s.dark, dFixed)
      surface = { light: lFixed, dark: dFixed }
    }
  }

  const pageBackdrops = {
    light: parseHexColor(page?.light) ?? DEFAULT_LIGHT_PAGE,
    dark: parseHexColor(page?.dark) ?? DEFAULT_DARK_PAGE,
  }

  // 2. Accent (opaque + contrast >= 3.0 over page)
  const rawAccent = validateColorPair(obj.accent, DEFAULT_APPEARANCE_THEME.accent, 'accent', 1.0, adjustments)
  const accentLight = formatHexColor(ensureMinContrast(parseHexColor(rawAccent.light)!, [pageBackdrops.light], 3.0))
  const accentDark = formatHexColor(ensureMinContrast(parseHexColor(rawAccent.dark)!, [pageBackdrops.dark], 3.0))
  recordAdjustment(adjustments, 'accent.light', 'contrast', rawAccent.light, accentLight)
  recordAdjustment(adjustments, 'accent.dark', 'contrast', rawAccent.dark, accentDark)
  const accent: AppearanceColorPair = { light: accentLight, dark: accentDark }

  // 3. Bubble outgoing / incoming / corner / border / shadow
  const rawBubble = obj.bubble && typeof obj.bubble === 'object' ? (obj.bubble as Record<string, unknown>) : {}
  const outgoing = validateSurface(rawBubble.outgoing, DEFAULT_APPEARANCE_THEME.bubble.outgoing, pageBackdrops, 'bubble.outgoing', adjustments)
  const incoming = validateSurface(rawBubble.incoming, DEFAULT_APPEARANCE_THEME.bubble.incoming, pageBackdrops, 'bubble.incoming', adjustments)
  const rawCorner = rawBubble.corner && typeof rawBubble.corner === 'object' ? (rawBubble.corner as Record<string, unknown>) : {}
  const rawRadius = typeof rawCorner.radius === 'number' && Number.isFinite(rawCorner.radius) ? rawCorner.radius : 12
  const radius = Math.round(clamp(rawRadius, 0, 24))
  if (radius !== rawRadius) recordAdjustment(adjustments, 'bubble.corner.radius', 'clamped', String(rawRadius), String(radius))
  const rawTail = typeof rawCorner.tail === 'number' && Number.isFinite(rawCorner.tail) ? rawCorner.tail : Math.min(4, radius)
  const tail = Math.round(clamp(rawTail, 0, radius))
  if (tail !== rawTail) recordAdjustment(adjustments, 'bubble.corner.tail', 'clamped', String(rawTail), String(tail))
  const border = validateBorder(rawBubble.border, 'bubble.border', adjustments)
  const shadow = validateShadow(rawBubble.shadow, 'bubble.shadow', adjustments)

  // 4. Optional card surface
  const card = obj.card && typeof obj.card === 'object'
    ? validateSurface(obj.card, incoming, pageBackdrops, 'card', adjustments)
    : undefined

  // 5. Optional time_style
  const timeStyle: AppearanceTimeStyle | undefined = obj.time_style === 'above' ? 'above'
    : obj.time_style === 'inside' ? 'inside' : undefined

  // 6. Optional wallpaper
  let wallpaper: AppearanceWallpaper | undefined
  if (obj.wallpaper && typeof obj.wallpaper === 'object') {
    const wp = obj.wallpaper as Record<string, unknown>
    const pattern: AppearanceWallpaperPattern = wp.pattern === 'water' || wp.pattern === 'leaves' || wp.pattern === 'paper' || wp.pattern === 'stars'
      ? wp.pattern
      : 'none'
    const wpGrad = validateGradient(wp.gradient, 'wallpaper.gradient', 1.0, adjustments)
    let fixedGrad: AppearanceGradient | undefined
    if (wpGrad) {
      fixedGrad = {
        angle: wpGrad.angle,
        stops: wpGrad.stops.map(stop => ({
          at: stop.at,
          light: formatHexColor(ensureBackdropContrast(parseHexColor(stop.light)!, false)),
          dark: formatHexColor(ensureBackdropContrast(parseHexColor(stop.dark)!, true)),
        })),
      }
    }
    const rawBase = fixedGrad
      ? gradientAverageColor(fixedGrad)
      : validateColorPair(wp.base, { light: '#F4F7FA', dark: '#171C22' }, 'wallpaper.base', 1.0, adjustments)
    const base: AppearanceColorPair = {
      light: formatHexColor(ensureBackdropContrast(parseHexColor(rawBase.light)!, false)),
      dark: formatHexColor(ensureBackdropContrast(parseHexColor(rawBase.dark)!, true)),
    }
    const baseEnd = wp.base_end !== undefined
      ? (() => {
        const be = validateColorPair(wp.base_end, base, 'wallpaper.base_end', 1.0, adjustments)
        return {
          light: formatHexColor(ensureBackdropContrast(parseHexColor(be.light)!, false)),
          dark: formatHexColor(ensureBackdropContrast(parseHexColor(be.dark)!, true)),
        }
      })()
      : undefined
    const defaultInk: AppearanceColorPair = {
      light: mixHex(base.light, accent.light, 0.22),
      dark: mixHex(base.dark, accent.dark, 0.22),
    }
    const rawInk = validateColorPair(wp.ink, defaultInk, 'wallpaper.ink', 1.0, adjustments)
    const ink: AppearanceColorPair = {
      light: formatHexColor(ensureMaxContrast(parseHexColor(rawInk.light)!, parseHexColor(base.light)!, 1.8)),
      dark: formatHexColor(ensureMaxContrast(parseHexColor(rawInk.dark)!, parseHexColor(base.dark)!, 1.8)),
    }
    wallpaper = {
      pattern,
      base,
      ...(baseEnd ? { base_end: baseEnd } : {}),
      ink,
      ...(fixedGrad ? { gradient: fixedGrad } : {}),
    }
  }

  // 7. Optional font
  let font: string | undefined
  if (typeof obj.font === 'string' && obj.font.trim() !== '') {
    const requested = obj.font.trim()
    if (requested === 'system' || allowedFonts.includes(requested)) {
      font = requested
    } else {
      recordAdjustment(adjustments, 'font', 'clamped', requested, 'keep')
    }
  }

  // 8. Optional sidebar & list
  let sidebar: AppearanceColorPair | undefined
  let sidebarGradient: AppearanceGradient | undefined
  if (obj.sidebar !== undefined || obj.sidebar_gradient !== undefined) {
    const rawSbGrad = validateGradient(obj.sidebar_gradient, 'sidebar_gradient', 1.0, adjustments)
    if (rawSbGrad) {
      sidebarGradient = {
        angle: rawSbGrad.angle,
        stops: rawSbGrad.stops.map(stop => ({
          at: stop.at,
          light: formatHexColor(ensureBackdropContrast(parseHexColor(stop.light)!, false)),
          dark: formatHexColor(ensureBackdropContrast(parseHexColor(stop.dark)!, true)),
        })),
      }
      sidebar = gradientAverageColor(sidebarGradient)
    } else if (obj.sidebar !== undefined) {
      const sb = validateColorPair(obj.sidebar, { light: '#F6F7F9', dark: '#191C22' }, 'sidebar', 1.0, adjustments)
      sidebar = {
        light: formatHexColor(ensureBackdropContrast(parseHexColor(sb.light)!, false)),
        dark: formatHexColor(ensureBackdropContrast(parseHexColor(sb.dark)!, true)),
      }
    }
  }

  let list: AppearanceListStyle | undefined
  if (obj.list && typeof obj.list === 'object') {
    const l = obj.list as Record<string, unknown>
    list = {
      rows: l.rows === 'cards' ? 'cards' : 'flat',
      avatar: l.avatar === 'rounded' ? 'rounded' : 'circle',
      density: l.density === 'compact' || l.density === 'comfortable' ? l.density : 'standard',
      pin: l.pin === 'highlight' || l.pin === 'icon' ? l.pin : 'corner',
      badge: l.badge === 'avatar' ? 'avatar' : 'trailing',
    }
  }

  const pickReadableDefaultText = (backdrops: Rgba[]): string => {
    const darkT: Rgba = { r: 43, g: 43, b: 43, a: 255 }
    const lightT: Rgba = { r: 255, g: 255, b: 255, a: 255 }
    return worstContrastAgainstBackdrops(darkT, backdrops) >= worstContrastAgainstBackdrops(lightT, backdrops)
      ? '#2B2B2B'
      : '#FFFFFF'
  }

  // 9. Optional composer
  let composer: AppearanceComposer | undefined
  if (obj.composer && typeof obj.composer === 'object') {
    const c = obj.composer as Record<string, unknown>
    let fillGrad = validateGradient(c.fill_gradient, 'composer.fill_gradient', 0.6, adjustments)
    if (fillGrad) {
      fillGrad = harmonizeGradientForTextContrast(fillGrad, pageBackdrops.light, 'light', 4.5, 'composer.fill_gradient', adjustments).gradient
      fillGrad = harmonizeGradientForTextContrast(fillGrad, pageBackdrops.dark, 'dark', 4.5, 'composer.fill_gradient', adjustments).gradient
    }
    const fill = fillGrad
      ? gradientAverageColor(fillGrad)
      : c.fill !== undefined
      ? validateColorPair(c.fill, { light: '#FFFFFF', dark: '#20242C' }, 'composer.fill', 0.6, adjustments)
      : undefined
    const compBackdropsLight = fillGrad
      ? sampleGradientBackdrops(fillGrad, pageBackdrops.light, 'light')
      : [fill ? compositeOver(parseHexColor(fill.light)!, pageBackdrops.light) : pageBackdrops.light]
    const compBackdropsDark = fillGrad
      ? sampleGradientBackdrops(fillGrad, pageBackdrops.dark, 'dark')
      : [fill ? compositeOver(parseHexColor(fill.dark)!, pageBackdrops.dark) : pageBackdrops.dark]
    const text = (c.text !== undefined || fill !== undefined || fillGrad !== undefined)
      ? (() => {
        const fallbackText: AppearanceColorPair = {
          light: pickReadableDefaultText(compBackdropsLight),
          dark: pickReadableDefaultText(compBackdropsDark),
        }
        const rawT = c.text !== undefined
          ? validateColorPair(c.text, fallbackText, 'composer.text', 1.0, adjustments)
          : fallbackText
        const fixedLight = formatHexColor(ensureMinContrast(parseHexColor(rawT.light)!, compBackdropsLight, 4.5))
        const fixedDark = formatHexColor(ensureMinContrast(parseHexColor(rawT.dark)!, compBackdropsDark, 4.5))
        recordAdjustment(adjustments, 'composer.text.light', 'contrast', rawT.light, fixedLight)
        recordAdjustment(adjustments, 'composer.text.dark', 'contrast', rawT.dark, fixedDark)
        return { light: fixedLight, dark: fixedDark }
      })()
      : undefined
    const compBorder = c.border === undefined ? undefined : validateBorder(c.border, 'composer.border', adjustments)
    const compRadius = typeof c.radius === 'number' && Number.isFinite(c.radius)
      ? Math.round(clamp(c.radius, 0, 24))
      : undefined
    const sendGrad = validateGradient(c.send_gradient, 'composer.send_gradient', 1.0, adjustments)
    const send = sendGrad
      ? gradientAverageColor(sendGrad)
      : c.send !== undefined
      ? validateColorPair(c.send, accent, 'composer.send', 1.0, adjustments)
      : undefined
    composer = {
      ...(fill ? { fill } : {}),
      ...(fillGrad ? { fill_gradient: fillGrad } : {}),
      ...(text ? { text } : {}),
      ...(compBorder !== undefined ? { border: compBorder } : {}),
      ...(compRadius !== undefined ? { radius: compRadius } : {}),
      ...(send ? { send } : {}),
      ...(sendGrad ? { send_gradient: sendGrad } : {}),
    }
  }

  // 10. Optional world_card
  let worldCard: AppearanceWorldCard | undefined
  if (obj.world_card && typeof obj.world_card === 'object') {
    const wc = obj.world_card as Record<string, unknown>
    let fillGrad = validateGradient(wc.fill_gradient, 'world_card.fill_gradient', 0.6, adjustments)
    if (fillGrad) {
      fillGrad = harmonizeGradientForTextContrast(fillGrad, pageBackdrops.light, 'light', 4.5, 'world_card.fill_gradient', adjustments).gradient
      fillGrad = harmonizeGradientForTextContrast(fillGrad, pageBackdrops.dark, 'dark', 4.5, 'world_card.fill_gradient', adjustments).gradient
    }
    const fill = fillGrad
      ? gradientAverageColor(fillGrad)
      : wc.fill !== undefined
      ? validateColorPair(wc.fill, incoming.fill, 'world_card.fill', 0.6, adjustments)
      : undefined
    const wcBackdropsLight = fillGrad
      ? sampleGradientBackdrops(fillGrad, pageBackdrops.light, 'light')
      : [fill ? compositeOver(parseHexColor(fill.light)!, pageBackdrops.light) : pageBackdrops.light]
    const wcBackdropsDark = fillGrad
      ? sampleGradientBackdrops(fillGrad, pageBackdrops.dark, 'dark')
      : [fill ? compositeOver(parseHexColor(fill.dark)!, pageBackdrops.dark) : pageBackdrops.dark]
    const text = (wc.text !== undefined || fill !== undefined || fillGrad !== undefined)
      ? (() => {
        const fallbackText: AppearanceColorPair = {
          light: pickReadableDefaultText(wcBackdropsLight),
          dark: pickReadableDefaultText(wcBackdropsDark),
        }
        const rawT = wc.text !== undefined
          ? validateColorPair(wc.text, fallbackText, 'world_card.text', 0.6, adjustments)
          : fallbackText
        const fixedLight = formatHexColor(ensureMinContrast(parseHexColor(rawT.light)!, wcBackdropsLight, 4.5))
        const fixedDark = formatHexColor(ensureMinContrast(parseHexColor(rawT.dark)!, wcBackdropsDark, 4.5))
        recordAdjustment(adjustments, 'world_card.text.light', 'contrast', rawT.light, fixedLight)
        recordAdjustment(adjustments, 'world_card.text.dark', 'contrast', rawT.dark, fixedDark)
        return { light: fixedLight, dark: fixedDark }
      })()
      : undefined
    const label = wc.label !== undefined
      ? (() => {
        const rawL = validateColorPair(wc.label, accent, 'world_card.label', 1.0, adjustments)
        return {
          light: formatHexColor(ensureMinContrast(parseHexColor(rawL.light)!, wcBackdropsLight, 3.0)),
          dark: formatHexColor(ensureMinContrast(parseHexColor(rawL.dark)!, wcBackdropsDark, 3.0)),
        }
      })()
      : undefined
    worldCard = {
      ...(fill ? { fill } : {}),
      ...(fillGrad ? { fill_gradient: fillGrad } : {}),
      ...(text ? { text } : {}),
      ...(label ? { label } : {}),
      ...(typeof wc.radius === 'number' && Number.isFinite(wc.radius) ? { radius: Math.round(clamp(wc.radius, 0, 24)) } : {}),
      ...(typeof wc.media_radius === 'number' && Number.isFinite(wc.media_radius) ? { media_radius: Math.round(clamp(wc.media_radius, 0, 16)) } : {}),
      ...(wc.border === false ? { border: false } : wc.border && typeof wc.border === 'object' ? { border: validateBorder(wc.border, 'world_card.border', adjustments) ?? false } : {}),
      ...(wc.shadow === false ? { shadow: false } : wc.shadow && typeof wc.shadow === 'object' ? { shadow: validateShadow(wc.shadow, 'world_card.shadow', adjustments) ?? false } : {}),
    }
  }

  const theme: AppearanceTheme = {
    schema: APPEARANCE_THEME_SCHEMA,
    name,
    accent,
    bubble: {
      outgoing,
      incoming,
      corner: { radius, tail },
      border,
      shadow,
    },
    ...(card ? { card } : {}),
    ...(timeStyle ? { time_style: timeStyle } : {}),
    ...(wallpaper ? { wallpaper } : {}),
    ...(font ? { font } : {}),
    ...(page ? { page } : {}),
    ...(surface ? { surface } : {}),
    ...(pageGradient ? { page_gradient: pageGradient } : {}),
    ...(sidebar ? { sidebar } : {}),
    ...(sidebarGradient ? { sidebar_gradient: sidebarGradient } : {}),
    ...(list ? { list } : {}),
    ...(composer && Object.keys(composer).length > 0 ? { composer } : {}),
    ...(worldCard && Object.keys(worldCard).length > 0 ? { world_card: worldCard } : {}),
  }

  return {
    theme,
    adjustments,
    surfaces: deriveAppearanceSurfaces(theme),
  }
}

export function validateMessageCardLayout(raw: unknown): MessageCardLayout | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  if (obj.schema !== undefined && obj.schema !== MESSAGE_CARD_LAYOUT_SCHEMA) return undefined
  const validMount = (value: unknown, fallback: MessageCardAvatarMount): MessageCardAvatarMount =>
    value === 'outside' || value === 'straddleLeading' || value === 'straddleTop' || value === 'tucked' || value === 'above'
      ? value
      : fallback
  const validCorner = (value: unknown): { kind: MessageCardCornerKind; size: number } => {
    const c = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const kind: MessageCardCornerKind = c.kind === 'cut' || c.kind === 'square' ? c.kind : 'round'
    const size = typeof c.size === 'number' && Number.isFinite(c.size) ? Math.round(clamp(c.size, 0, 24)) : 18
    return { kind, size }
  }
  const validEdge = (value: unknown): { kind: MessageCardEdgeKind; size: number } => {
    const e = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const kind: MessageCardEdgeKind = e.kind === 'notch' || e.kind === 'perforation' || e.kind === 'scallop' || e.kind === 'zigzag'
      ? e.kind
      : 'straight'
    const size = typeof e.size === 'number' && Number.isFinite(e.size) ? Math.round(clamp(e.size, 0, 8)) : 0
    return { kind, size }
  }
  const mountObj = obj.mount && typeof obj.mount === 'object' ? (obj.mount as Record<string, unknown>) : {}
  const avatarObj = obj.avatar && typeof obj.avatar === 'object' ? (obj.avatar as Record<string, unknown>) : {}
  const cornersObj = obj.corners && typeof obj.corners === 'object' ? (obj.corners as Record<string, unknown>) : {}
  const edgesObj = obj.edges && typeof obj.edges === 'object' ? (obj.edges as Record<string, unknown>) : {}
  const borderObj = obj.border && typeof obj.border === 'object' ? (obj.border as Record<string, unknown>) : {}
  const fillObj = obj.fill && typeof obj.fill === 'object' ? (obj.fill as Record<string, unknown>) : {}
  const linesObj = obj.lines && typeof obj.lines === 'object' ? (obj.lines as Record<string, unknown>) : {}

  const cardLinesRaw = typeof linesObj.card === 'number' && Number.isFinite(linesObj.card) ? Math.round(linesObj.card) : 3
  const cardLines = cardLinesRaw === 0 ? 0 : Math.round(clamp(cardLinesRaw, 2, 8))
  const collapseRaw = typeof linesObj.collapse === 'number' && Number.isFinite(linesObj.collapse) ? Math.round(linesObj.collapse) : 8
  const collapse = collapseRaw === 0 ? 0 : Math.round(clamp(collapseRaw, 5, 40))
  const previewRaw = typeof linesObj.preview === 'number' && Number.isFinite(linesObj.preview) ? Math.round(linesObj.preview) : 5
  const preview = Math.round(clamp(previewRaw, 3, collapse > 0 ? Math.min(10, collapse) : 10))

  return {
    schema: MESSAGE_CARD_LAYOUT_SCHEMA,
    mount: {
      named: validMount(mountObj.named, 'straddleTop'),
      unnamed: validMount(mountObj.unnamed, 'tucked'),
    },
    avatar: {
      size: typeof avatarObj.size === 'number' && Number.isFinite(avatarObj.size) ? Math.round(clamp(avatarObj.size, 32, 40)) : 36,
      gap: typeof avatarObj.gap === 'number' && Number.isFinite(avatarObj.gap) ? Math.round(clamp(avatarObj.gap, 2, 6)) : 3,
      fillet: typeof avatarObj.fillet === 'number' && Number.isFinite(avatarObj.fillet) ? Math.round(clamp(avatarObj.fillet, 0, 10)) : 6,
    },
    corners: {
      topTrailing: validCorner(cornersObj.topTrailing),
      bottomTrailing: validCorner(cornersObj.bottomTrailing),
      bottomLeading: validCorner(cornersObj.bottomLeading),
    },
    edges: {
      top: validEdge(edgesObj.top),
      trailing: validEdge(edgesObj.trailing),
      bottom: validEdge(edgesObj.bottom),
      leading: validEdge(edgesObj.leading),
    },
    border: {
      width: typeof borderObj.width === 'number' && Number.isFinite(borderObj.width) ? Number(clamp(borderObj.width, 0, 2).toFixed(2)) : 0,
    },
    fill: {
      opacity: typeof fillObj.opacity === 'number' && Number.isFinite(fillObj.opacity) ? Number(clamp(fillObj.opacity, 0.6, 1).toFixed(2)) : 1,
    },
    lines: { card: cardLines, collapse, preview },
    alignWrapped: obj.alignWrapped !== false,
  }
}

export function serializeAppearanceTheme(theme: AppearanceTheme): string {
  return JSON.stringify(theme)
}

export function countThemeGradients(theme: AppearanceTheme): number {
  let count = 0
  if (theme.bubble.outgoing.fill_gradient) count += 1
  if (theme.bubble.incoming.fill_gradient) count += 1
  if (theme.card?.fill_gradient) count += 1
  if (theme.page_gradient) count += 1
  if (theme.sidebar_gradient) count += 1
  if (theme.wallpaper?.gradient) count += 1
  if (theme.composer?.fill_gradient) count += 1
  if (theme.composer?.send_gradient) count += 1
  if (theme.world_card?.fill_gradient) count += 1
  return count
}

export interface EvaluatedArkoThemePreview {
  ok: true
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  note?: string
  chatUid?: string
  chatName?: string
  adjustments: AppearanceThemeAdjustment[]
  clientResult: Record<string, unknown>
}

export interface RejectedArkoThemePreview {
  ok: false
  code: string
  clientResult: { status: 'rejected'; code: string }
}

function pairSummary(pair: AppearanceColorPair): string {
  return `${pair.light}/${pair.dark}`
}

/**
 * Evaluates a Camellia `client.appearance.theme_preview.v1` policy payload identically to iOS
 * `AppearanceThemePreview.evaluate(policy:)` and builds the exact `client_result` payload
 * expected by `POST /api/v1/agent/runs/client-action/result`.
 */
export function evaluateAppearanceThemePolicy(
  policy: Record<string, unknown>,
): EvaluatedArkoThemePreview | RejectedArkoThemePreview {
  const schema = policy.theme_schema
  if (schema !== undefined && schema !== APPEARANCE_THEME_SCHEMA) {
    return {
      ok: false,
      code: 'theme_unsupported_schema',
      clientResult: { status: 'rejected', code: 'theme_unsupported_schema' },
    }
  }
  const rawTheme = policy.theme
  if (!rawTheme || typeof rawTheme !== 'object' || Array.isArray(rawTheme)) {
    return {
      ok: false,
      code: 'theme_missing',
      clientResult: { status: 'rejected', code: 'theme_missing' },
    }
  }
  const rawBytes = new TextEncoder().encode(JSON.stringify(rawTheme)).byteLength
  if (rawBytes > APPEARANCE_THEME_MAX_BYTES) {
    return {
      ok: false,
      code: 'theme_too_large',
      clientResult: { status: 'rejected', code: 'theme_too_large' },
    }
  }

  const validated = validateAppearanceTheme(rawTheme)
  const chatUidRaw = typeof policy.chat_uid === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(policy.chat_uid.trim())
    ? policy.chat_uid.trim()
    : undefined
  const chatNameRaw = typeof policy.chat_name === 'string' && policy.chat_name.trim() !== ''
    ? Array.from(policy.chat_name.trim()).slice(0, 24).join('')
    : undefined
  const noteRaw = typeof policy.note === 'string' && policy.note.trim() !== ''
    ? Array.from(policy.note.trim()).slice(0, 120).join('')
    : undefined
  const cardLayout = chatUidRaw === undefined ? validateMessageCardLayout(policy.card_layout) : undefined

  const theme = validated.theme
  const gradients = countThemeGradients(theme)
  const fontLabel = theme.font
    ? (APPEARANCE_FONTS.find(item => item.family === theme.font)?.label ?? theme.font)
    : undefined
  const summary: Record<string, unknown> = {
    accent: pairSummary(theme.accent),
    outgoing: pairSummary(theme.bubble.outgoing.fill),
    incoming: pairSummary(theme.bubble.incoming.fill),
    radius: theme.bubble.corner.radius,
    border: theme.bubble.border !== null && theme.bubble.border !== undefined,
    shadow: theme.bubble.shadow !== null && theme.bubble.shadow !== undefined,
    ...(theme.bubble.border?.style && theme.bubble.border.style !== 'solid' ? { border_style: theme.bubble.border.style } : {}),
    ...(theme.wallpaper && theme.wallpaper.pattern !== 'none' ? { wallpaper: theme.wallpaper.pattern } : {}),
    ...(theme.wallpaper ? { wallpaper_base: pairSummary(theme.wallpaper.base) } : {}),
    ...(fontLabel ? { font: fontLabel } : {}),
    ...(theme.page ? { page: pairSummary(theme.page) } : {}),
    ...(gradients > 0 ? { gradients } : {}),
    ...(theme.sidebar || theme.list ? { sidebar: true } : {}),
    ...(theme.composer ? { composer: true } : {}),
    ...(theme.list?.badge === 'avatar' ? { list_badge: 'avatar' } : {}),
    ...(cardLayout ? { layout: detectMessageCardPreset(cardLayout) } : {}),
  }

  const clientResult: Record<string, unknown> = {
    status: 'previewed',
    theme_name: theme.name,
    ...(noteRaw ? { note: noteRaw } : {}),
    ...(chatNameRaw ? { chat_name: chatNameRaw } : {}),
    summary,
    ...(validated.adjustments.length > 0 ? { adjustments: validated.adjustments.slice(0, 8) } : {}),
  }

  return {
    ok: true,
    theme,
    ...(cardLayout ? { cardLayout } : {}),
    ...(noteRaw ? { note: noteRaw } : {}),
    ...(chatUidRaw ? { chatUid: chatUidRaw } : {}),
    ...(chatNameRaw ? { chatName: chatNameRaw } : {}),
    adjustments: validated.adjustments,
    clientResult,
  }
}

// ---------------------------------------------------------------------------
// Theme Share Link Parsing (mirrors iOS AppearanceThemeShareLink)
// ---------------------------------------------------------------------------

export interface ParsedThemeShareLink {
  readonly sid: string
  readonly url: string
  readonly caption: string
}

const SHARE_LINK_RE = /(https?:\/\/([A-Za-z0-9.-]+)\/s\/([A-Za-z0-9]{10,32}))(#theme)?\s*$/

function isTrustedArkmeShareHost(host: string, shareOrigin?: string): boolean {
  const lower = host.toLowerCase()
  if (shareOrigin) {
    try {
      if (new URL(shareOrigin).hostname.toLowerCase() === lower) return true
    } catch { /* ignore */ }
  }
  return lower === 'jiwo.cc' || lower.endsWith('.jiwo.cc')
    || lower === 'jotmo.cc' || lower.endsWith('.jotmo.cc')
    || lower === 'senguo.me' || lower.endsWith('.senguo.me')
}

export function parseAppearanceThemeShareLink(text: string, shareOrigin?: string): ParsedThemeShareLink | undefined {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 10_000) return undefined
  const match = SHARE_LINK_RE.exec(trimmed)
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  // Require `#theme` fragment and an Arkme share host when auto-detecting in chat messages.
  if (match[4] !== '#theme' || !isTrustedArkmeShareHost(match[2], shareOrigin)) return undefined
  const url = match[1]
  const sid = match[3]
  const caption = trimmed.slice(0, match.index).trim()
  return { sid, url, caption }
}

/**
 * Parses an explicit user-pasted theme share link or raw 16-char SID in the Import dialog
 * (accepts with or without `#theme`, plus `jotmo://action?type=openMessageCopyLink&sid=...`).
 */
export function parseAppearanceThemeImportInput(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^[A-Za-z0-9]{10,32}$/.test(trimmed)) return trimmed
  const pathMatch = /\/s\/([A-Za-z0-9]{10,32})(?:#theme)?(?:\?.*)?$/i.exec(trimmed)
  if (pathMatch?.[1]) return pathMatch[1]
  try {
    const parsed = new URL(trimmed)
    const sidParam = parsed.searchParams.get('sid')
    if (sidParam && /^[A-Za-z0-9]{10,32}$/.test(sidParam)) return sidParam
  } catch { /* ignore */ }
  return undefined
}

export function formatAppearanceThemeShareMessage(themeName: string, url: string): string {
  const cleanUrl = url.trim().replace(/#theme$/, '')
  return `分享了聊天主题「${themeName}」 ${cleanUrl}#theme`
}

export function appearanceThemeFeatureTags(
  theme: AppearanceTheme,
  cardLayout?: MessageCardLayout,
): string[] {
  const tags: string[] = ['配色', '气泡']
  if (theme.page || theme.page_gradient) tags.push('页面底色')
  if (theme.sidebar || theme.sidebar_gradient || theme.list) tags.push('侧边栏')
  if (theme.composer) tags.push('输入框')
  if (theme.wallpaper && theme.wallpaper.pattern !== 'none') tags.push('壁纸')
  if (theme.font && theme.font !== 'system') tags.push('字体')
  if (theme.world_card) tags.push('世界卡片')
  if (cardLayout && detectMessageCardPreset(cardLayout) !== 'wrapped') tags.push('卡片布局')
  else if (cardLayout && detectMessageCardShape(cardLayout) !== 'round') tags.push('卡片形状')
  return tags
}

export function wallpaperSvgDataUri(
  pattern: AppearanceWallpaperPattern,
  inkHex: string,
): string | undefined {
  if (pattern === 'none') return undefined
  const color = encodeURIComponent(inkHex)
  if (pattern === 'water') {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='60' viewBox='0 0 120 60'><path d='M0 20 Q 30 8 60 20 T 120 20 M0 46 Q 30 34 60 46 T 120 46' fill='none' stroke='${color}' stroke-width='1.5' opacity='0.55'/></svg>`
    return `url("data:image/svg+xml,${svg}")`
  }
  if (pattern === 'leaves') {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 96 96'><path d='M24 36 C24 18 42 16 46 34 C34 38 28 38 24 36 Z M66 72 C66 56 82 54 84 70 C74 74 70 74 66 72 Z' fill='none' stroke='${color}' stroke-width='1.4' opacity='0.5'/></svg>`
    return `url("data:image/svg+xml,${svg}")`
  }
  if (pattern === 'paper') {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'><circle cx='12' cy='16' r='0.9' fill='${color}' opacity='0.45'/><circle cx='44' cy='28' r='0.8' fill='${color}' opacity='0.35'/><circle cx='26' cy='50' r='0.9' fill='${color}' opacity='0.4'/><path d='M0 32 H64' stroke='${color}' stroke-width='0.5' opacity='0.18'/></svg>`
    return `url("data:image/svg+xml,${svg}")`
  }
  if (pattern === 'stars') {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='108' height='108' viewBox='0 0 108 108'><path d='M24 18 L26 24 L32 26 L26 28 L24 34 L22 28 L16 26 L22 24 Z' fill='${color}' opacity='0.48'/><circle cx='78' cy='30' r='1.3' fill='${color}' opacity='0.42'/><circle cx='64' cy='78' r='1.6' fill='${color}' opacity='0.38'/><circle cx='28' cy='84' r='1.1' fill='${color}' opacity='0.35'/></svg>`
    return `url("data:image/svg+xml,${svg}")`
  }
  return undefined
}
