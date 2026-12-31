// PARITY_SPEC: docs/feature-parity/statistics-miniapp-platform.md (跨端对齐必读：官方即我统计小程序按账号单例窗口键与跨窗 launch.params/openEvidence 广播)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md (跨端对齐必读：桌面端小程序窗口键隔离与深链团队上下文透传)
// PARITY_SPEC: docs/feature-parity/im-unified-email.md (跨端对齐必读：即我邮箱系统小程序按账号单例独立新窗口与跨窗 launch.params/导航广播)
import type { MiniAppLaunchTeamHint } from '../miniapp-deeplink.js'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../types.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import { conversationWindowRequested } from './conversation-window.js'
import { tr } from './locale.js'
import { longArticleWindowRequested } from './long-article-window.js'
import {
  normalizePersistedMiniAppWideBounds,
  readPersistedMiniAppSizeMode,
  readPersistedMiniAppWideBounds,
  resolveInitialDevPreviewOpen,
  resolveMiniAppPlayerGeometry,
  type MiniAppPersistedWindowBounds,
  type MiniAppPlayerShellGeometry,
} from './miniapp-player-layout.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { isOfficialStatisticsMiniAppId } from './statistics-miniapp-config.js'
import { openDocsTarget } from './docs-open.js'
import { ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB } from '../miniapps/types.js'
import { arkmeUi } from './ui-controller.js'

export const MINIAPP_HOST_EVENTS_CHANNEL = 'arkme.miniapp.host-events.v1'

export interface OfficialStatsPendingLaunchParams {
  seq: number
  updatedAt: number
  windowKey: string
  accountKey: string
  extensionId: string
  systemSlug?: string
  launchParams: Record<string, string>
}

export type MiniAppHostBroadcastEvent =
  | {
      type: 'launch-params'
      accountKey: string
      extensionId: string
      systemSlug?: string
      launchParams: Record<string, string>
      windowKey?: string
      seq?: number
      updatedAt?: number
    }
  | {
      type: 'open-record-evidence'
      accountKey: string
      recordUid: string
    }
  | {
      type: 'open-miniapp'
      accountKey: string
      extensionId: string
      version?: string
      launchParams?: Record<string, string>
    }
  | {
      type: 'open-conversation-source'
      accountKey: string
      source: ArkmeSourceItem
      dismiss?: boolean
    }
  | {
      type: 'open-bot-conversation'
      accountKey: string
      bot: ArkmeBotSummary
    }
  | {
      type: 'open-contact-world'
      accountKey: string
      contactRef: string
      userId: number
      displayName: string
      avatarRef?: string
    }
  | {
      type: 'open-team-world'
      accountKey: string
      jotmoId?: string
      name?: string
    }
  | {
      type: 'cancel-window-session'
      accountKey: string
      sessionId: string
    }
  | {
      type: 'conversation-miniapps-changed'
      accountKey: string
      extensionId?: string
      action?: 'installed' | 'uninstalled' | 'dismissed' | 'restored'
    }
  | {
      type: 'team-data-changed'
      accountKey: string
    }

export type DesktopMiniAppOpenConversationContext =
  | { kind: 'direct'; sourceRef: string; titleHint?: string }
  | { kind: 'group'; sourceRef: string; titleHint?: string }
  | { kind: 'quick_note'; sourceRef: string; titleHint?: string }
  | { kind: 'team_channel'; conversationRef: string; teamSide?: 'team' | 'external'; titleHint?: string }

const conversationBoundWindowSessionIds = new Set<string>()
const CANCELLED_WINDOW_SESSIONS_STORAGE_KEY = 'arkme.miniapp.cancelled-window-sessions.v1'
const CANCELLED_WINDOW_SESSION_TTL_MS = 60_000
const MAX_CANCELLED_WINDOW_SESSIONS = 32
const cancelledWindowSessionsByKey = new Map<string, number>()

function pruneCancelledWindowSessions(now = Date.now()): void {
  for (const [key, expiresAt] of cancelledWindowSessionsByKey) {
    if (expiresAt <= now) cancelledWindowSessionsByKey.delete(key)
  }
  while (cancelledWindowSessionsByKey.size > MAX_CANCELLED_WINDOW_SESSIONS) {
    const oldest = cancelledWindowSessionsByKey.keys().next().value
    if (!oldest) break
    cancelledWindowSessionsByKey.delete(oldest)
  }
}

export function markMiniAppWindowSessionCancelled(accountKey: string, sessionId: string): void {
  const acct = accountKey.trim()
  const sid = sessionId.trim()
  if (!acct || !sid) return
  const now = Date.now()
  pruneCancelledWindowSessions(now)
  const entryKey = `${acct}:${sid}`
  cancelledWindowSessionsByKey.set(entryKey, now + CANCELLED_WINDOW_SESSION_TTL_MS)
  try {
    const raw = globalThis.localStorage?.getItem(CANCELLED_WINDOW_SESSIONS_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, number>) : {}
    const next: Record<string, number> = {}
    for (const [k, exp] of Object.entries(parsed && typeof parsed === 'object' ? parsed : {})) {
      if (typeof exp === 'number' && exp > now) next[k] = exp
    }
    next[entryKey] = now + CANCELLED_WINDOW_SESSION_TTL_MS
    const keys = Object.keys(next)
    if (keys.length > MAX_CANCELLED_WINDOW_SESSIONS) {
      for (const k of keys.slice(0, keys.length - MAX_CANCELLED_WINDOW_SESSIONS)) {
        delete next[k]
      }
    }
    globalThis.localStorage?.setItem(CANCELLED_WINDOW_SESSIONS_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore restricted WebStorage environments.
  }
}

export function isMiniAppWindowSessionCancelled(accountKey: string, sessionId: string): boolean {
  const acct = accountKey.trim()
  const sid = sessionId.trim()
  if (!acct || !sid) return false
  const now = Date.now()
  pruneCancelledWindowSessions(now)
  const entryKey = `${acct}:${sid}`
  const memExp = cancelledWindowSessionsByKey.get(entryKey)
  if (typeof memExp === 'number' && memExp > now) return true
  try {
    const raw = globalThis.localStorage?.getItem(CANCELLED_WINDOW_SESSIONS_STORAGE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as Record<string, number> | null
    const exp = parsed && typeof parsed === 'object' ? parsed[entryKey] : undefined
    if (typeof exp === 'number' && exp > now) {
      cancelledWindowSessionsByKey.set(entryKey, exp)
      return true
    }
  } catch {
    // Ignore parse/storage errors.
  }
  return false
}

export function cancelStaleMiniAppWindowSession(accountKey: string, sessionId: string): void {
  const acct = accountKey.trim()
  const sid = sessionId.trim()
  if (!sid) return
  conversationBoundWindowSessionIds.delete(sid)
  if (acct) {
    markMiniAppWindowSessionCancelled(acct, sid)
    publishMiniAppHostEvent({
      type: 'cancel-window-session',
      accountKey: acct,
      sessionId: sid,
    })
  }
  void callArkme('miniapps.desktop.close', { sessionId: sid })
    .catch(() => undefined)
    .finally(() => {
      void callArkme('miniapps.desktop.destroy-session', { sessionId: sid }).catch(() => undefined)
    })
}

export function registerConversationBoundWindowSession(sessionId: string): void {
  const clean = sessionId.trim()
  if (clean) conversationBoundWindowSessionIds.add(clean)
}

const OFFICIAL_STATS_LAUNCH_STORAGE_PREFIX = 'arkme.miniapp.official-stats-launch.v1:'
const latestOfficialStatsLaunchByWindowKey = new Map<string, OfficialStatsPendingLaunchParams>()
let officialStatsLaunchSeqCounter = 0

export function recordLatestOfficialStatsLaunchParams(input: {
  accountKey: string
  windowKey: string
  extensionId: string
  systemSlug?: string
  launchParams: Record<string, string>
}): OfficialStatsPendingLaunchParams {
  officialStatsLaunchSeqCounter += 1
  const updatedAt = Date.now()
  const seq = updatedAt * 1000 + (officialStatsLaunchSeqCounter % 1000)
  const cleanSlug = input.systemSlug?.trim() || undefined
  const entry: OfficialStatsPendingLaunchParams = {
    seq,
    updatedAt,
    windowKey: input.windowKey,
    accountKey: input.accountKey,
    extensionId: input.extensionId.trim(),
    ...(cleanSlug ? { systemSlug: cleanSlug } : {}),
    launchParams: { ...input.launchParams },
  }
  latestOfficialStatsLaunchByWindowKey.set(input.windowKey, entry)
  try {
    globalThis.localStorage?.setItem(
      `${OFFICIAL_STATS_LAUNCH_STORAGE_PREFIX}${input.windowKey}`,
      JSON.stringify(entry),
    )
  } catch {
    // Ignore restricted WebStorage environments.
  }
  return entry
}

export function readLatestOfficialStatsLaunchParams(
  windowKey: string,
  minUpdatedAtMs = 0,
): OfficialStatsPendingLaunchParams | undefined {
  let candidate = latestOfficialStatsLaunchByWindowKey.get(windowKey)
  try {
    const raw = globalThis.localStorage?.getItem(`${OFFICIAL_STATS_LAUNCH_STORAGE_PREFIX}${windowKey}`)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfficialStatsPendingLaunchParams> | null
      if (
        parsed &&
        parsed.windowKey === windowKey &&
        typeof parsed.seq === 'number' &&
        typeof parsed.updatedAt === 'number' &&
        typeof parsed.accountKey === 'string' &&
        typeof parsed.extensionId === 'string' &&
        parsed.launchParams &&
        typeof parsed.launchParams === 'object' &&
        !Array.isArray(parsed.launchParams)
      ) {
        const cleanLp = normalizeMiniAppLaunchParams(parsed.launchParams) ?? {}
        const cleanSlug = typeof parsed.systemSlug === 'string' && parsed.systemSlug.trim() !== ''
          ? parsed.systemSlug.trim()
          : undefined
        if (!candidate || parsed.seq > candidate.seq) {
          candidate = {
            seq: parsed.seq,
            updatedAt: parsed.updatedAt,
            windowKey,
            accountKey: parsed.accountKey,
            extensionId: parsed.extensionId,
            ...(cleanSlug ? { systemSlug: cleanSlug } : {}),
            launchParams: cleanLp,
          }
          latestOfficialStatsLaunchByWindowKey.set(windowKey, candidate)
        }
      }
    }
  } catch {
    // Ignore parse/storage errors.
  }
  if (!candidate || candidate.updatedAt < minUpdatedAtMs) {
    return undefined
  }
  return candidate
}

const localMiniAppHostEventListeners = new Set<(event: MiniAppHostBroadcastEvent) => void>()
const HOST_EVENT_SENDER_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export function publishMiniAppHostEvent(event: MiniAppHostBroadcastEvent): void {
  for (const listener of localMiniAppHostEventListeners) {
    try {
      listener(event)
    } catch {
      // Ignore listener errors.
    }
  }
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel(MINIAPP_HOST_EVENTS_CHANNEL)
    channel.postMessage({ __arkmeHostEventSender: HOST_EVENT_SENDER_ID, event })
    channel.close()
  } catch {
    // Restricted environments without BroadcastChannel fall back to in-process listeners.
  }
}

export function subscribeMiniAppHostEvents(
  listener: (event: MiniAppHostBroadcastEvent) => void,
): () => void {
  localMiniAppHostEventListeners.add(listener)
  let channel: BroadcastChannel | undefined
  if (typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel(MINIAPP_HOST_EVENTS_CHANNEL)
      channel.onmessage = (msg: MessageEvent) => {
        const raw = msg.data as { __arkmeHostEventSender?: unknown; event?: MiniAppHostBroadcastEvent } | MiniAppHostBroadcastEvent | null
        if (!raw || typeof raw !== 'object') return
        if ('__arkmeHostEventSender' in raw) {
          if (raw.__arkmeHostEventSender === HOST_EVENT_SENDER_ID) return
          const wrapped = raw.event
          if (!wrapped || typeof wrapped !== 'object' || typeof wrapped.type !== 'string') return
          listener(wrapped)
          return
        }
        if (!('type' in raw) || typeof raw.type !== 'string') return
        listener(raw)
      }
    } catch {
      channel = undefined
    }
  }
  return () => {
    localMiniAppHostEventListeners.delete(listener)
    try {
      channel?.close()
    } catch {
      // Ignore close errors.
    }
  }
}

export const WINDOW_UNIFIED_HEADER_HEIGHT_PX = 36
export const WINDOW_NATIVE_HEADER_HEIGHT_PX = 34
const WINDOW_DEV_PREVIEW_CHROME_EXTRA_HEIGHT_PX = 76
const MAX_INLINE_PARAMS_KEY_LEN = 160
const LAUNCH_PARAM_KEY_RE = /^[a-zA-Z0-9_.-]+$/

export function clampMiniAppHeaderHeightPx(
  heightPx: number | undefined,
  fallbackPx = WINDOW_UNIFIED_HEADER_HEIGHT_PX,
): number {
  if (typeof heightPx === 'number' && Number.isFinite(heightPx) && heightPx >= 24 && heightPx <= 120) {
    return Math.round(heightPx)
  }
  return fallbackPx
}

const inFlightOpenByWindowKey = new Map<string, Promise<unknown>>()

export type MiniAppWindowPreferredChrome = 'unified-v1'

export interface MiniAppWindowResolvedChrome {
  mode: 'unified-mac' | 'unified-win' | 'native'
  heightPx: number
  trafficLightInsetPx?: number
  windowControlsOverlay?: boolean
  isFullScreen?: boolean
}

export interface MiniAppWindowChromeState {
  isFullScreen: boolean
}

export type MiniAppWindowCommand =
  | 'reload'
  | 'toggle-settings'
  | 'toggle-size-mode'
  | 'toggle-dev-preview'

export interface MiniAppWindowBoundsRequest {
  width?: number
  height?: number
  maximized?: boolean
}

export interface MiniAppWindowLiveBounds {
  width: number
  height: number
  maximized: boolean
  fullScreen: boolean
}

export interface MiniAppWindowTarget {
  accountKey: string
  windowKey: string
  sessionId: string
  extensionId: string
  title: string
  session: DesktopMiniAppSessionSummary
  shareUrl?: string
  initialBounds?: MiniAppWindowBoundsRequest
  preferredChrome?: MiniAppWindowPreferredChrome
  resolvedChrome?: MiniAppWindowResolvedChrome
  teamLabel?: string
  teamScene?: string
  teamAccentColor?: string
}

export interface MiniAppWindowClosedPayload {
  accountKey: string
  windowKey: string
  sessionId: string
  visitId?: string
  openedAtMs?: number
}

export interface MiniAppWindowPrefillArkoPayload {
  accountKey: string
  prompt: string
}

export interface MiniAppWindowBridge {
  version: 1
  account(account: string | null): Promise<boolean>
  focusExisting(accountKey: string, windowKey: string, expectedSessionId?: string): Promise<boolean>
  open(target: MiniAppWindowTarget): Promise<boolean>
  context(): Promise<MiniAppWindowTarget | null>
  active(): Promise<boolean>
  visitStarted(info: { sessionId: string; visitId: string; openedAtMs: number }): Promise<boolean>
  setTitle(title: string): Promise<boolean>
  setBounds(bounds: MiniAppWindowBoundsRequest): Promise<boolean>
  getBounds?(): Promise<MiniAppWindowLiveBounds | null>
  prefillArko(prompt: string): Promise<boolean>
  close(): Promise<void>
  onContextChanged(listener: (target: MiniAppWindowTarget) => void): () => void
  onInvalidated(listener: () => void): () => void
  onPrefillArko(listener: (payload: MiniAppWindowPrefillArkoPayload) => void): () => void
  onClosed(listener: (payload: MiniAppWindowClosedPayload) => void): () => void
  onChromeState?(listener: (state: MiniAppWindowChromeState) => void): () => void
  onCommand?(listener: (command: MiniAppWindowCommand) => void): () => void
}

export class MiniAppWindowOpenError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MiniAppWindowOpenError'
  }
}

export function miniAppWindowBridge(): MiniAppWindowBridge | undefined {
  const bridge = (globalThis as typeof globalThis & { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp
  if (!bridge || bridge.version !== 1) return undefined
  return bridge
}

export function miniAppWindowRequested(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('arkmeMiniApp') === '1'
}

export function miniAppAccountKey(): string | null {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' && auth.userId !== undefined
    ? `${auth.environment}:${auth.userId}`
    : null
}

function deterministicStringCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function fnv1aHex64(input: string): string {
  // Two independent 32-bit FNV-1a lanes yield a deterministic 16-hex-char fingerprint
  // with zero Node crypto dependencies in browser bundles.
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= ch ^ ((i + 1) & 0xff)
    h2 = Math.imul(h2, 0x01000193) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

function stableSerializeRecord(record: Record<string, string>): string {
  const entries = Object.entries(record).sort(([a], [b]) => deterministicStringCompare(a, b))
  return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${JSON.stringify(val)}`).join(',')}}`
}

/**
 * Exact 1-to-1 mirror of `sanitizeLaunchParams` in `src/miniapps/desktop-runtime.ts`
 * so pre-check `focusExisting` keys and post-open `session.launchParams` keys always match.
 */
export function normalizeMiniAppLaunchParams(
  raw?: Record<string, unknown>,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break
    const key = k.trim()
    if (!key || key.length > 64 || !LAUNCH_PARAM_KEY_RE.test(key)) continue
    if (typeof v !== 'string') continue
    const val = v.trim()
    if (!val || val.length > 256) continue
    out[key] = val
    count += 1
  }
  return count > 0 ? out : undefined
}

export function canonicalMiniAppLaunchParamsKey(launchParams?: Record<string, unknown>): string {
  const normalized = normalizeMiniAppLaunchParams(launchParams)
  if (!normalized) return ''
  const serialized = stableSerializeRecord(normalized)
  if (serialized === '{}') return ''
  if (serialized.length <= MAX_INLINE_PARAMS_KEY_LEN) return serialized
  return `${serialized.slice(0, MAX_INLINE_PARAMS_KEY_LEN - 17)}#${fnv1aHex64(serialized)}`
}

function canonicalTeamScopeKey(
  launchParams?: Record<string, unknown>,
  teamHint?: MiniAppLaunchTeamHint,
  teamRef?: string,
): string {
  const paramJotmoId = typeof launchParams?.team_jotmo_id === 'string'
    ? launchParams.team_jotmo_id.trim().toLowerCase()
    : ''
  if (paramJotmoId !== '') {
    return `jotmo:${paramJotmoId}`
  }
  const hintJotmoId = teamHint?.teamJotmoId?.trim().toLowerCase() ?? ''
  if (hintJotmoId !== '') {
    return `jotmo:${hintJotmoId}`
  }
  if (teamHint?.teamId !== undefined && Number.isSafeInteger(teamHint.teamId) && teamHint.teamId > 0) {
    return `id:${String(teamHint.teamId)}`
  }
  if (teamRef && teamRef.trim() !== '') {
    return `ref:${fnv1aHex64(teamRef.trim())}`
  }
  return ''
}

export function buildMiniAppWindowKey(
  accountKey: string,
  input: {
    sourceKind?: 'local' | 'cloud'
    extensionId?: string
    systemSlug?: string
    version?: string
    launchParams?: Record<string, unknown>
    launchTeamHint?: MiniAppLaunchTeamHint
    launchTeamRef?: string
    shareRef?: string
    singleInstance?: boolean
    conversationKey?: string
  },
): string {
  const acct = accountKey.trim() || 'default'
  const slug = input.systemSlug?.trim() ?? ''
  const ext = slug !== '' ? `system:${slug}` : (input.extensionId?.trim() ?? '')
  const verSuffix = slug === '' && input.version?.trim() ? `@${input.version.trim()}` : ''
  const cleanShareRef = input.shareRef?.trim() ?? ''
  const shareScope = cleanShareRef === '' ? '' : `:share:${fnv1aHex64(cleanShareRef)}`
  const convKey = input.conversationKey?.trim() ?? ''
  if (input.sourceKind === 'local') {
    return `local:${acct}:${ext}${convKey ? `:conv:${convKey}` : ''}`.slice(0, 512)
  }
  if (slug === '' && isOfficialStatisticsMiniAppId(ext, acct) && !convKey) {
    return `cloud:${acct}:${ext}${verSuffix}${shareScope}`.slice(0, 512)
  }
  if (slug === 'mail' && !convKey) {
    return `cloud:${acct}:system:mail${shareScope}`.slice(0, 512)
  }
  const paramsKey = input.singleInstance === true ? '' : canonicalMiniAppLaunchParamsKey(input.launchParams)
  const teamScope = canonicalTeamScopeKey(input.launchParams, input.launchTeamHint, input.launchTeamRef)
  const baseSuffix = teamScope === '' ? paramsKey : `${teamScope}|${paramsKey}`
  const suffix = convKey === '' ? baseSuffix : `conv:${convKey}|${baseSuffix}`
  return `cloud:${acct}:${ext}${verSuffix}${shareScope}:${suffix}`.slice(0, 512)
}

function canonicalConversationWindowKey(ctx?: DesktopMiniAppOpenConversationContext): string {
  if (!ctx) return ''
  if (ctx.kind === 'direct' || ctx.kind === 'group' || ctx.kind === 'quick_note') {
    const ref = ctx.sourceRef.trim()
    return ref ? `${ctx.kind}:${fnv1aHex64(ref)}` : ''
  }
  const ref = ctx.conversationRef.trim()
  return ref ? `team_channel:${ctx.teamSide ?? ''}:${fnv1aHex64(ref)}` : ''
}

export function computeMiniAppWindowBoundsFromGeometry(
  geometry: Pick<MiniAppPlayerShellGeometry, 'resolvedMode' | 'fallbackViewportWidth' | 'fallbackViewportHeight'>,
  devPreviewOpen: boolean,
  headerChromeHeightPx = WINDOW_UNIFIED_HEADER_HEIGHT_PX,
  customWideBounds?: MiniAppPersistedWindowBounds,
): MiniAppWindowBoundsRequest {
  if (geometry.resolvedMode === 'maximized') {
    return { maximized: true }
  }
  if (geometry.resolvedMode === 'wide') {
    const normalizedCustom = normalizePersistedMiniAppWideBounds(customWideBounds)
    if (normalizedCustom) {
      return {
        width: normalizedCustom.width,
        height: normalizedCustom.height,
        maximized: false,
      }
    }
  }
  const safeHeaderPx = clampMiniAppHeaderHeightPx(headerChromeHeightPx, WINDOW_UNIFIED_HEADER_HEIGHT_PX)
  const extraHeight = safeHeaderPx
    + (devPreviewOpen ? WINDOW_DEV_PREVIEW_CHROME_EXTRA_HEIGHT_PX : 0)
  return {
    width: Math.max(380, Math.round(geometry.fallbackViewportWidth + 16)),
    height: Math.max(520, Math.round(geometry.fallbackViewportHeight + extraHeight)),
    maximized: false,
  }
}

export function computeInitialMiniAppWindowBounds(
  session: DesktopMiniAppSessionSummary,
  accountKey?: string,
): MiniAppWindowBoundsRequest {
  const sizeMode = readPersistedMiniAppSizeMode(session, accountKey)
  const devPreviewOpen = resolveInitialDevPreviewOpen(session.sourceKind)
  const geometry = resolveMiniAppPlayerGeometry({
    display: session.display,
    sizeMode,
    devPreviewOpen,
    viewportPreset: '390',
  })
  const customWideBounds = geometry.resolvedMode === 'wide'
    ? readPersistedMiniAppWideBounds(session, accountKey)
    : undefined
  return computeMiniAppWindowBoundsFromGeometry(geometry, devPreviewOpen, WINDOW_UNIFIED_HEADER_HEIGHT_PX, customWideBounds)
}

function isDetachedChildWindow(): boolean {
  return miniAppWindowRequested() || longArticleWindowRequested() || conversationWindowRequested()
}

function assertAccountMatchesMainHost(acct: string): void {
  if (isDetachedChildWindow()) return
  const current = miniAppAccountKey()
  if (current === null || current !== acct) {
    throw new MiniAppWindowOpenError('账号已切换或已退出，请重新登录后打开小程序')
  }
}

async function runSerializedByWindowKey<T>(
  windowKey: string,
  signal: AbortSignal | undefined,
  taskFn: () => Promise<T>,
): Promise<T> {
  while (true) {
    const prior = inFlightOpenByWindowKey.get(windowKey)
    if (!prior) break
    await prior.catch(() => undefined)
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
  }
  const task = taskFn()
  inFlightOpenByWindowKey.set(windowKey, task)
  try {
    return await task
  } finally {
    if (inFlightOpenByWindowKey.get(windowKey) === task) {
      inFlightOpenByWindowKey.delete(windowKey)
    }
  }
}

export type OpenMiniAppExperienceResult =
  | { mode: 'window'; reused: true }
  | { mode: 'window'; reused: false; session: DesktopMiniAppSessionSummary }
  | { mode: 'modal'; reused: false; session: DesktopMiniAppSessionSummary }

export async function openMiniAppInWindowOrFallback(input: {
  extensionId?: string
  systemSlug?: string
  version?: string
  shareRef?: string
  launchSource?: string
  launchTeamRef?: string
  launchTeamHint?: MiniAppLaunchTeamHint
  launchParams?: Record<string, unknown>
  conversationContext?: DesktopMiniAppOpenConversationContext
  singleInstance?: boolean
  accountKey?: string
  shareUrl?: string
  teamLabel?: string
  teamScene?: string
  teamAccentColor?: string
  signal?: AbortSignal
}): Promise<OpenMiniAppExperienceResult> {
  const cleanVersion = input.version?.trim()
  const cleanShareRef = input.shareRef?.trim()
  const openParams = {
    ...(input.extensionId === undefined ? {} : { extensionId: input.extensionId }),
    ...(input.systemSlug === undefined ? {} : { systemSlug: input.systemSlug }),
    ...(cleanVersion ? { version: cleanVersion } : {}),
    ...(cleanShareRef ? { shareRef: cleanShareRef } : {}),
    ...(input.launchSource === undefined ? {} : { launchSource: input.launchSource }),
    ...(input.launchTeamRef === undefined ? {} : { launchTeamRef: input.launchTeamRef }),
    ...(input.launchTeamHint === undefined ? {} : { launchTeamHint: input.launchTeamHint }),
    ...(input.launchParams === undefined ? {} : { launchParams: input.launchParams }),
    ...(input.conversationContext === undefined ? {} : { conversationContext: input.conversationContext }),
  }
  const invokeOpen = () => (
    input.signal === undefined
      ? callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.open', openParams)
      : callArkme<DesktopMiniAppSessionSummary>('miniapps.desktop.open', openParams, input.signal)
  )

  if (input.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  // First-party online system MiniApp (`system_slug="docs"`): always delegate to the dedicated
  // Docs singleton WebContentsView window (or browser per user setting), never the 127.0.0.1 sandbox iframe.
  if (input.systemSlug?.trim() === 'docs') {
    const requestedAcct = input.accountKey?.trim() || miniAppAccountKey()
    if (!requestedAcct) {
      throw new MiniAppWindowOpenError('请先登录后再打开小程序')
    }
    assertAccountMatchesMainHost(requestedAcct)
    const targetPath = typeof input.launchParams?.path === 'string' ? input.launchParams.path : undefined
    await openDocsTarget(targetPath ? { path: targetPath } : {}, {
      ...(input.signal ? { signal: input.signal } : {}),
      expectedAccountKey: requestedAcct,
    })
    if (input.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (!isDetachedChildWindow() && miniAppAccountKey() !== requestedAcct) {
      throw new MiniAppWindowOpenError('账号已切换或已退出，请重新登录后打开小程序')
    }
    return { mode: 'window', reused: true }
  }

  const bridge = miniAppWindowBridge()
  if (!bridge) {
    const session = await invokeOpen()
    if (input.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (session.executionModel === ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB && session.systemSlug === 'docs') {
      const requestedAcct = input.accountKey?.trim() || miniAppAccountKey()
      if (requestedAcct) assertAccountMatchesMainHost(requestedAcct)
      const targetPath = typeof input.launchParams?.path === 'string' ? input.launchParams.path : undefined
      await openDocsTarget(targetPath ? { path: targetPath } : {}, {
        ...(input.signal ? { signal: input.signal } : {}),
        ...(requestedAcct ? { expectedAccountKey: requestedAcct } : {}),
      })
      if (input.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      return { mode: 'window', reused: true }
    }
    return { mode: 'modal', reused: false, session }
  }

  const acct = input.accountKey?.trim() || miniAppAccountKey()
  if (!acct) {
    throw new MiniAppWindowOpenError('请先登录后再打开小程序')
  }
  assertAccountMatchesMainHost(acct)

  const normalizedLaunchParams = normalizeMiniAppLaunchParams(input.launchParams)
  const singleInstanceWithParams = input.singleInstance === true && normalizedLaunchParams !== undefined

  const convKey = canonicalConversationWindowKey(input.conversationContext)
  const initialWindowKey = buildMiniAppWindowKey(acct, {
    sourceKind: 'cloud',
    ...(input.extensionId === undefined ? {} : { extensionId: input.extensionId }),
    ...(input.systemSlug === undefined ? {} : { systemSlug: input.systemSlug }),
    ...(cleanVersion ? { version: cleanVersion } : {}),
    ...(input.launchParams === undefined ? {} : { launchParams: input.launchParams }),
    ...(input.launchTeamHint === undefined ? {} : { launchTeamHint: input.launchTeamHint }),
    ...(input.launchTeamRef === undefined ? {} : { launchTeamRef: input.launchTeamRef }),
    ...(cleanShareRef ? { shareRef: cleanShareRef } : {}),
    ...(input.singleInstance === true ? { singleInstance: true } : {}),
    ...(convKey ? { conversationKey: convKey } : {}),
  })

  return await runSerializedByWindowKey(initialWindowKey, input.signal, async () => {
    assertAccountMatchesMainHost(acct)
    if (!isDetachedChildWindow()) {
      const synced = await bridge.account(acct).catch(() => false)
      if (!synced) {
        throw new MiniAppWindowOpenError('无法同步桌面窗口账号状态，请重试')
      }
    }

    if (input.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const isOfficialStats = input.extensionId !== undefined && isOfficialStatisticsMiniAppId(input.extensionId, acct)
    const isMailSystem = input.systemSlug?.trim() === 'mail' && !convKey
    if (!cleanShareRef && (isOfficialStats || isMailSystem || !singleInstanceWithParams)) {
      const focused = await bridge.focusExisting(acct, initialWindowKey).catch(() => false)
      if (focused) {
        if (input.launchParams !== undefined && isOfficialStats && input.extensionId) {
          const cleanLp = normalizeMiniAppLaunchParams(input.launchParams) ?? {}
          const recorded = recordLatestOfficialStatsLaunchParams({
            accountKey: acct,
            windowKey: initialWindowKey,
            extensionId: input.extensionId.trim(),
            launchParams: cleanLp,
          })
          publishMiniAppHostEvent({
            type: 'launch-params',
            windowKey: initialWindowKey,
            seq: recorded.seq,
            updatedAt: recorded.updatedAt,
            accountKey: acct,
            extensionId: input.extensionId.trim(),
            launchParams: cleanLp,
          })
        } else if (isMailSystem) {
          const cleanLp = normalizeMiniAppLaunchParams(input.launchParams) ?? { route: 'home' }
          const recorded = recordLatestOfficialStatsLaunchParams({
            accountKey: acct,
            windowKey: initialWindowKey,
            extensionId: input.extensionId?.trim() ?? '',
            systemSlug: 'mail',
            launchParams: cleanLp,
          })
          publishMiniAppHostEvent({
            type: 'launch-params',
            windowKey: initialWindowKey,
            seq: recorded.seq,
            updatedAt: recorded.updatedAt,
            accountKey: acct,
            extensionId: input.extensionId?.trim() ?? '',
            systemSlug: 'mail',
            launchParams: cleanLp,
          })
        }
        return { mode: 'window', reused: true }
      }
    }

    if (input.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const discardUndeliveredSession = (sessionId: string) => {
      void callArkme('miniapps.desktop.close', { sessionId })
        .catch(() => undefined)
        .finally(() => {
          void callArkme('miniapps.desktop.destroy-session', { sessionId }).catch(() => undefined)
        })
    }

    const session = await invokeOpen()

    if (input.signal?.aborted) {
      if (session.executionModel !== ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB) {
        discardUndeliveredSession(session.sessionId)
      }
      throw new DOMException('Aborted', 'AbortError')
    }

    if (!isDetachedChildWindow() && miniAppAccountKey() !== acct) {
      if (session.executionModel !== ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB) {
        discardUndeliveredSession(session.sessionId)
      }
      throw new MiniAppWindowOpenError('账号已切换或已退出，请重新登录后打开小程序')
    }

    if (session.executionModel === ARKME_MINIAPP_EXECUTION_MODEL_ONLINE_WEB && session.systemSlug === 'docs') {
      const targetPath = typeof input.launchParams?.path === 'string' ? input.launchParams.path : undefined
      await openDocsTarget(targetPath ? { path: targetPath } : {}, {
        ...(input.signal ? { signal: input.signal } : {}),
        expectedAccountKey: acct,
      })
      if (input.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      if (!isDetachedChildWindow() && miniAppAccountKey() !== acct) {
        throw new MiniAppWindowOpenError('账号已切换或已退出，请重新登录后打开小程序')
      }
      return { mode: 'window', reused: true }
    }

    const finalWindowKey = buildMiniAppWindowKey(acct, {
      sourceKind: session.sourceKind,
      extensionId: session.extensionId,
      ...(cleanVersion ? { version: cleanVersion } : {}),
      ...(session.systemSlug ? { systemSlug: session.systemSlug } : input.systemSlug ? { systemSlug: input.systemSlug } : {}),
      ...((session.launchParams ?? input.launchParams) === undefined
        ? {}
        : { launchParams: session.launchParams ?? input.launchParams }),
      ...(input.launchTeamHint === undefined ? {} : { launchTeamHint: input.launchTeamHint }),
      ...(input.launchTeamRef === undefined ? {} : { launchTeamRef: input.launchTeamRef }),
      ...(cleanShareRef ? { shareRef: cleanShareRef } : {}),
      ...(input.singleInstance === true ? { singleInstance: true } : {}),
      ...(convKey ? { conversationKey: convKey } : {}),
    })

    const isResolvedMailSystem = session.trustTier === 'system' && session.systemSlug === 'mail' && !convKey
    if (!cleanShareRef && finalWindowKey !== initialWindowKey && (isResolvedMailSystem || !singleInstanceWithParams)) {
      const focusedByFinal = await bridge.focusExisting(acct, finalWindowKey).catch(() => false)
      if (focusedByFinal) {
        if ((session.launchParams ?? input.launchParams) !== undefined && isOfficialStatisticsMiniAppId(session.extensionId)) {
          const cleanLp = normalizeMiniAppLaunchParams(session.launchParams ?? input.launchParams) ?? {}
          const recorded = recordLatestOfficialStatsLaunchParams({
            accountKey: acct,
            windowKey: finalWindowKey,
            extensionId: session.extensionId,
            launchParams: cleanLp,
          })
          publishMiniAppHostEvent({
            type: 'launch-params',
            windowKey: finalWindowKey,
            seq: recorded.seq,
            updatedAt: recorded.updatedAt,
            accountKey: acct,
            extensionId: session.extensionId,
            launchParams: cleanLp,
          })
        } else if (isResolvedMailSystem) {
          const cleanLp = normalizeMiniAppLaunchParams(session.launchParams ?? input.launchParams) ?? { route: 'home' }
          const recorded = recordLatestOfficialStatsLaunchParams({
            accountKey: acct,
            windowKey: finalWindowKey,
            extensionId: session.extensionId,
            systemSlug: 'mail',
            launchParams: cleanLp,
          })
          publishMiniAppHostEvent({
            type: 'launch-params',
            windowKey: finalWindowKey,
            seq: recorded.seq,
            updatedAt: recorded.updatedAt,
            accountKey: acct,
            extensionId: session.extensionId,
            systemSlug: 'mail',
            launchParams: cleanLp,
          })
        }
        discardUndeliveredSession(session.sessionId)
        return { mode: 'window', reused: true }
      }
    }

    if (input.signal?.aborted) {
      discardUndeliveredSession(session.sessionId)
      throw new DOMException('Aborted', 'AbortError')
    }

    try {
      const opened = await bridge.open({
        accountKey: acct,
        windowKey: finalWindowKey,
        sessionId: session.sessionId,
        extensionId: session.extensionId,
        title: session.name,
        session,
        ...(input.shareUrl === undefined ? {} : { shareUrl: input.shareUrl }),
        ...(input.teamLabel ? { teamLabel: input.teamLabel } : {}),
        ...(input.teamScene ? { teamScene: input.teamScene } : {}),
        ...(input.teamAccentColor ? { teamAccentColor: input.teamAccentColor } : {}),
        initialBounds: computeInitialMiniAppWindowBounds(session, acct),
        preferredChrome: 'unified-v1',
      })
      if (!opened) {
        throw new Error('无法打开小程序新窗口，请稍后重试')
      }
    } catch (error) {
      discardUndeliveredSession(session.sessionId)
      const msg = error instanceof Error && error.message.trim() !== ''
        ? error.message
        : '无法打开小程序新窗口，请稍后重试'
      throw new MiniAppWindowOpenError(msg, { cause: error })
    }

    if (input.signal?.aborted) {
      cancelStaleMiniAppWindowSession(acct, session.sessionId)
      throw new DOMException('Aborted', 'AbortError')
    }

    if (cleanShareRef !== undefined || session.conversationKind !== undefined || input.conversationContext !== undefined) {
      // Share-ref sessions replace/re-verify in-place on reopen; destroy superseded ones on notifyClosed.
      registerConversationBoundWindowSession(session.sessionId)
    }

    return { mode: 'window', reused: false, session }
  })
}

export async function openPreloadedMiniAppSessionInWindowOrFallback(
  session: DesktopMiniAppSessionSummary,
  options?: { accountKey?: string; shareUrl?: string; teamLabel?: string; teamScene?: string; teamAccentColor?: string },
): Promise<{ mode: 'window' | 'modal'; reused?: boolean; session: DesktopMiniAppSessionSummary }> {
  const bridge = miniAppWindowBridge()
  if (!bridge) {
    return { mode: 'modal', session }
  }
  const acct = options?.accountKey?.trim() || miniAppAccountKey()
  if (!acct) {
    throw new MiniAppWindowOpenError('请先登录后再打开小程序')
  }
  assertAccountMatchesMainHost(acct)

  const convKey = session.conversationKind ? `${session.conversationKind}:${session.sessionId}` : ''
  const windowKey = buildMiniAppWindowKey(acct, {
    sourceKind: session.sourceKind,
    extensionId: session.extensionId,
    ...(session.launchParams === undefined ? {} : { launchParams: session.launchParams }),
    ...(convKey ? { conversationKey: convKey } : {}),
  })

  return await runSerializedByWindowKey(windowKey, undefined, async () => {
    assertAccountMatchesMainHost(acct)
    if (!isDetachedChildWindow()) {
      const synced = await bridge.account(acct).catch(() => false)
      if (!synced) {
        throw new MiniAppWindowOpenError('无法同步桌面窗口账号状态，请重试')
      }
    }
    const focused = await bridge.focusExisting(acct, windowKey, session.sessionId).catch(() => false)
    if (focused) {
      if (session.conversationKind !== undefined) {
        registerConversationBoundWindowSession(session.sessionId)
      }
      return { mode: 'window', reused: true, session }
    }
    try {
      const opened = await bridge.open({
        accountKey: acct,
        windowKey,
        sessionId: session.sessionId,
        extensionId: session.extensionId,
        title: session.name,
        session,
        ...(options?.shareUrl === undefined ? {} : { shareUrl: options.shareUrl }),
        ...(options?.teamLabel ? { teamLabel: options.teamLabel } : {}),
        ...(options?.teamScene ? { teamScene: options.teamScene } : {}),
        ...(options?.teamAccentColor ? { teamAccentColor: options.teamAccentColor } : {}),
        initialBounds: computeInitialMiniAppWindowBounds(session, acct),
        preferredChrome: 'unified-v1',
      })
      if (!opened) {
        throw new Error('无法打开小程序新窗口，请稍后重试')
      }
    } catch (error) {
      const msg = error instanceof Error && error.message.trim() !== ''
        ? error.message
        : '无法打开小程序新窗口，请稍后重试'
      throw new MiniAppWindowOpenError(msg, { cause: error })
    }
    if (session.conversationKind !== undefined) {
      registerConversationBoundWindowSession(session.sessionId)
    }
    return { mode: 'window', reused: false, session }
  })
}

export function bindMiniAppWindowMainHost(): () => void {
  const bridge = miniAppWindowBridge()
  if (!bridge) return () => {}

  const syncAccount = () => {
    void bridge.account(miniAppAccountKey()).catch(() => undefined)
  }
  syncAccount()
  const stopAuth = arkmeAuthStore.subscribe(syncAccount)

  const stopPrefill = bridge.onPrefillArko((payload) => {
    if (!payload || typeof payload.prompt !== 'string' || !payload.prompt.trim()) return
    const currentAccount = miniAppAccountKey()
    if (!currentAccount || payload.accountKey !== currentAccount) return
    const auth = arkmeAuthStore.getSnapshot().auth
    const draftKey = arkmeArkoComposerDraftKey(auth?.status === 'authenticated' ? auth.userId : undefined)
    if (draftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(draftKey, payload.prompt, [])
    }
    arkmeUi.showArkoWithPrefill(payload.prompt)
  })

  const stopClosed = bridge.onClosed((payload) => {
    if (!payload || typeof payload.sessionId !== 'string' || !payload.sessionId.trim()) return
    const currentAccount = miniAppAccountKey()
    if (currentAccount === null || (payload.accountKey && payload.accountKey !== currentAccount)) {
      return
    }
    const durationMs = typeof payload.openedAtMs === 'number' && Number.isFinite(payload.openedAtMs)
      ? Math.max(0, Date.now() - payload.openedAtMs)
      : undefined
    const shouldDestroyConversationSession = conversationBoundWindowSessionIds.delete(payload.sessionId)
    void callArkme('miniapps.desktop.close', {
      sessionId: payload.sessionId,
      ...(payload.visitId === undefined ? {} : { visitId: payload.visitId }),
      ...(durationMs === undefined ? {} : { durationMs }),
    })
      .catch(() => undefined)
      .finally(() => {
        if (shouldDestroyConversationSession) {
          void callArkme('miniapps.desktop.destroy-session', { sessionId: payload.sessionId }).catch(() => undefined)
        }
      })
  })

  const stopHostEvents = subscribeMiniAppHostEvents((event) => {
    const currentAccount = miniAppAccountKey()
    if (!currentAccount || event.accountKey !== currentAccount) return
    if (event.type === 'open-conversation-source') {
      if (event.source && typeof event.source === 'object' && typeof event.source.sourceRef === 'string' && event.source.sourceRef.trim() !== '') {
        arkmeContactsTab.clear()
        arkmeChatDirectory.publish(arkmePrependSourceByIdentity(event.source, arkmeChatDirectory.getSnapshot().sources))
        arkmeUi.selectSource(event.source)
      }
      return
    }
    if (event.type === 'open-bot-conversation') {
      if (event.bot && typeof event.bot === 'object' && typeof event.bot.botRef === 'string' && event.bot.botRef.trim() !== '') {
        arkmeContactsTab.clear()
        arkmeUi.openBotConversation(event.bot)
      }
      return
    }
    if (event.type === 'open-contact-world') {
      if (typeof event.contactRef === 'string' && event.contactRef.trim() !== '' && typeof event.userId === 'number' && Number.isSafeInteger(event.userId) && event.userId > 0) {
        arkmeUi.showContactWorld({
          contactRef: event.contactRef.trim(),
          userId: event.userId,
          displayName: typeof event.displayName === 'string' ? event.displayName : '',
          ...(typeof event.avatarRef === 'string' && event.avatarRef.trim() !== '' ? { avatarRef: event.avatarRef.trim() } : {}),
        })
      }
      return
    }
    if (event.type === 'open-team-world') {
      const jotmoId = typeof event.jotmoId === 'string' ? event.jotmoId.trim() : ''
      if (!jotmoId) {
        arkmeUi.showTeamHub({ tab: 'space' })
      } else {
        const name = typeof event.name === 'string' && event.name.trim() !== '' ? event.name.trim() : tr('团队')
        arkmeUi.showTeamWorld({ jotmoId, name })
      }
      return
    }
    if (event.type === 'open-record-evidence') {
      if (typeof event.recordUid === 'string' && event.recordUid.trim() !== '') {
        arkmeUi.openEvidenceRecord(event.recordUid.trim())
      }
      return
    }
    if (event.type === 'open-miniapp') {
      if (typeof event.extensionId === 'string' && /^mp-[0-9a-f]{32}$/.test(event.extensionId.trim())) {
        arkmeUi.openMiniApp({
          extensionId: event.extensionId.trim(),
          ...(event.version?.trim() ? { version: event.version.trim() } : {}),
          launchSource: 'miniapp',
          ...(event.launchParams ? { launchParams: event.launchParams } : {}),
        })
      }
    }
  })

  return () => {
    stopAuth()
    stopPrefill()
    stopClosed()
    stopHostEvents()
  }
}
